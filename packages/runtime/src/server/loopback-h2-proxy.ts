import { Agent, request, type IncomingHttpHeaders, type OutgoingHttpHeaders } from 'node:http'
import { constants, createServer, type IncomingHttpHeaders as Http2Headers, type ServerHttp2Stream } from 'node:http2'
import type { Socket } from 'node:net'
import { Duplex } from 'node:stream'
import {
  isLoopbackHost,
  TUNNEL_INITIAL_WINDOW,
  TUNNEL_PROXY_WINDOW,
  type TunnelStream,
} from '@superone/shared/environment/loopback-tunnel'
import { dialLoopback, type LoopbackDial } from './loopback-dial'

/**
 * The node's HTTP/2 proxy on the loopback tunnel (`loopbackH2ProxyV1`). The
 * controller's browser uses it as its HTTPS proxy for loopback hosts: TLS ends
 * on the controller, and the cleartext HTTP/2 session rides one tunnel stream
 * here. Every request on it becomes an HTTP/1.1 request to a loopback port of
 * this host, on connections kept alive per port, so a plain-HTTP dev server is
 * no longer held to the few HTTP/1.1 connections a browser opens per host,
 * each waiting a round trip of a slow route per request. CONNECT (an HTTPS dev
 * server, a WebSocket) becomes a raw stream to the port.
 * Design: docs/features/browser-loopback-tunnel.md.
 */

export interface LoopbackH2ProxyOptions {
  /** Read for every request: a client revoked mid-session is refused from then on. */
  allowed(): boolean
  /** Ports never reached, as for plain tunnel streams. */
  blockedPorts?(): readonly number[]
  dial: LoopbackDial
}

export interface LoopbackH2Proxy {
  /** Serve an HTTP/2 session on a stream the controller opened as `{ proxy: 'h2c' }`. */
  serve(stream: TunnelStream): void
  close(): void
}

/** Requests the browser may run at once on one session; each holds a local connection at most. */
const MAX_CONCURRENT_STREAMS = 128
/** Receive window per request body (uploads); the session's matches the tunnel stream's. */
const UPLOAD_STREAM_WINDOW = 1024 * 1024
/** Idle keep-alive connections close before Node's default 5 s server keep-alive ends them first. */
const IDLE_SOCKET_TIMEOUT_MS = 4_000

/** Connection-specific headers, which HTTP/2 forbids and HTTP/1.1 keeps to one hop. */
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'http2-settings', 'host'])

/** `headers` without pseudo-headers and hop-by-hop headers, including those `Connection` names. */
function endToEnd(headers: IncomingHttpHeaders | Http2Headers): OutgoingHttpHeaders {
  const named = String(headers.connection ?? '').toLowerCase().split(',').map((name) => name.trim())
  const out: OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || name.startsWith(':') || HOP_HEADERS.has(name) || named.includes(name)) continue
    out[name] = value
  }
  return out
}

/** The port an `:authority` names on a loopback host; `null` for any other host. */
function loopbackPort(authority: string | undefined, defaultPort: number): number | null {
  if (!authority) return null
  try {
    const url = new URL(`http://${authority}`)
    if (!isLoopbackHost(url.hostname)) return null
    return url.port ? Number(url.port) : defaultPort
  } catch {
    return null
  }
}

/** A request the proxy will not carry: an HTTP answer, as a proxy gives. */
function refuse(h2: ServerHttp2Stream, status: number, message: string): void {
  if (h2.destroyed) return
  if (h2.headersSent) return unreachable(h2)
  h2.respond({ ':status': status, 'content-type': 'text/plain; charset=utf-8' })
  h2.end(message)
}

/**
 * The port did not answer, or dropped the request: reset the stream, which
 * Chromium reports as a network error, as it did for a direct connection. A
 * response (a 502) would resolve the `fetch` a dev client polls a restarting
 * server with, and reload the page onto the error. `REFUSED_STREAM` is not
 * used: Chromium retries it.
 */
function unreachable(h2: ServerHttp2Stream): void {
  if (!h2.destroyed) h2.close(constants.NGHTTP2_CONNECT_ERROR)
}

/**
 * A tunnel stream as a Node duplex, for a server that takes a socket. Credit
 * goes back to the peer once the reader has taken the bytes.
 */
export function tunnelStreamDuplex(stream: TunnelStream): Duplex {
  let unread = 0
  let pendingWrite: (() => void) | null = null
  const returnCredit = (): void => {
    if (unread === 0) return
    stream.consumed(unread)
    unread = 0
  }
  const duplex = new Duplex({
    allowHalfOpen: true,
    read: returnCredit,
    write(chunk: Buffer, _encoding, callback) {
      // A held-back chunk is queued already; the writer waits for the window.
      if (stream.write(chunk)) callback()
      else pendingWrite = callback
    },
    final(callback) {
      stream.end()
      callback()
    },
    destroy(error, callback) {
      if (!stream.isClosed) stream.reset('closed')
      callback(error)
    },
  })
  stream.handlers = {
    onData: (chunk) => {
      unread += chunk.length
      if (duplex.push(chunk)) returnCredit()
    },
    onEnd: () => duplex.push(null),
    onDrain: () => {
      const callback = pendingWrite
      pendingWrite = null
      callback?.()
    },
    onClose: (reason) => {
      if (reason) duplex.destroy(new Error(`tunnel stream ${reason}`))
    },
  }
  return duplex
}

export function createLoopbackH2Proxy(opts: LoopbackH2ProxyOptions): LoopbackH2Proxy {
  const agent = new Agent({ keepAlive: true, timeout: IDLE_SOCKET_TIMEOUT_MS })
  // Node's agent takes the socket from the callback when nothing is returned.
  agent.createConnection = ((options: { port?: number | string | null }, callback: (error: Error | null, socket?: Socket) => void) => {
    dialLoopback(Number(options.port), opts.dial, (socket) => {
      if (socket) callback(null, socket)
      else callback(Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }))
    })
    return undefined
  }) as unknown as Agent['createConnection']

  const connectStream = (h2: ServerHttp2Stream, port: number): void => {
    const cancel = dialLoopback(port, opts.dial, (socket) => {
      if (!socket) return unreachable(h2)
      if (h2.destroyed) return void socket.destroy()
      h2.respond({ ':status': 200 })
      socket.on('error', () => h2.close(constants.NGHTTP2_CONNECT_ERROR))
      h2.on('close', () => socket.destroy())
      socket.pipe(h2).pipe(socket)
    })
    h2.on('close', cancel)
  }

  const forward = (h2: ServerHttp2Stream, headers: Http2Headers, port: number): void => {
    let complete = false
    const upstream = request({
      agent,
      host: '127.0.0.1',
      port,
      method: headers[':method'],
      path: headers[':path'],
      headers: { ...endToEnd(headers), host: headers[':authority'] },
    })
    upstream.on('response', (response) => {
      if (h2.destroyed) return void response.destroy()
      response.on('end', () => { complete = true })
      response.on('error', () => unreachable(h2))
      try {
        h2.respond({ ':status': response.statusCode ?? 502, ...endToEnd(response.headers) })
      } catch {
        // A header HTTP/2 cannot carry.
        response.destroy()
        return unreachable(h2)
      }
      response.pipe(h2)
    })
    upstream.on('error', () => unreachable(h2))
    // A request the browser dropped (a navigation away, an aborted fetch) stops upstream too.
    h2.on('close', () => { if (!complete) upstream.destroy() })
    h2.pipe(upstream)
  }

  const server = createServer({
    settings: { maxConcurrentStreams: MAX_CONCURRENT_STREAMS, initialWindowSize: UPLOAD_STREAM_WINDOW },
  })
  server.on('session', (session) => {
    session.on('error', () => {})
    session.setLocalWindowSize(TUNNEL_PROXY_WINDOW)
  })
  server.on('stream', (h2, headers) => {
    h2.on('error', () => {})
    const method = headers[':method']
    const port = loopbackPort(headers[':authority'], method === 'CONNECT' ? 443 : 80)
    if (port === null || !opts.allowed() || opts.blockedPorts?.().includes(port)) {
      return refuse(h2, 403, 'Only this node\'s loopback ports are reachable through the tunnel.')
    }
    if (method === 'CONNECT') return connectStream(h2, port)
    // `https:` arrives as CONNECT; a plain request names `http:`.
    if (headers[':scheme'] !== 'http') return refuse(h2, 400, 'Unsupported scheme.')
    try {
      forward(h2, headers, port)
    } catch {
      // `http.request` throws on what HTTP/1.1 cannot carry. nghttp2 refuses such
      // requests first, but a throw here would reach the node process.
      refuse(h2, 400, 'The request cannot be sent over HTTP/1.1.')
    }
  })

  return {
    serve(stream) {
      const socket = tunnelStreamDuplex(stream)
      stream.grant(TUNNEL_PROXY_WINDOW - TUNNEL_INITIAL_WINDOW)
      server.emit('connection', socket)
      stream.opened()
    },
    close() {
      agent.destroy()
    },
  }
}
