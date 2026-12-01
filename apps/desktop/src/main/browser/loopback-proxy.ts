import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { createServer as createTlsServer } from 'node:tls'
import {
  isLoopbackHost,
  TUNNEL_INITIAL_WINDOW,
  TUNNEL_PROXY_WINDOW,
  type TunnelStream,
  type TunnelStreamHandlers,
} from '@superone/shared/environment/loopback-tunnel'
import { pipeTunnelStream } from '@superone/runtime/server/loopback-tunnel'
import { loopbackProxyCertificate } from './loopback-proxy-cert'

/**
 * A SOCKS5 listener on this machine's loopback that carries each connection to
 * a remote node's own loopback through the node connection. A browser
 * partition that targets the node points its proxy here for loopback hosts
 * only (`loopback-browser-route.ts`), so `http://localhost:3000` in such a tab
 * is the node's port 3000, with the page's origin unchanged.
 *
 * It only ever CONNECTs to loopback names: anything else is refused, never
 * dialed from here, so a failure cannot silently load this machine's own
 * `localhost`.
 *
 * A node with `loopbackH2ProxyV1` gets {@link startLoopbackH2Proxy} instead:
 * an HTTPS proxy, so Chromium multiplexes the partition's loopback requests on
 * one HTTP/2 session, which rides one tunnel stream to the node's proxy.
 */

export interface LoopbackProxyOptions {
  /** Open a tunnel stream to the node's loopback `port`; `null` while the node is unreachable. */
  openStream(port: number, handlers: TunnelStreamHandlers): TunnelStream | null
  /** Whether an accepted socket may use the proxy. Defaults to everyone (tests). */
  verifyPeer?(socket: Socket): Promise<boolean>
}

export interface LoopbackH2ProxyOptions {
  /** Open a stream to the node's HTTP/2 proxy; `null` while the node is unreachable. */
  openStream(handlers: TunnelStreamHandlers): TunnelStream | null
  /** Whether an accepted socket may use the proxy. Defaults to everyone (tests). */
  verifyPeer?(socket: Socket): Promise<boolean>
}

export interface LoopbackProxy {
  port: number
  close(): Promise<void>
}

const SOCKS_VERSION = 5
const CMD_CONNECT = 1
const ATYP_IPV4 = 1
const ATYP_DOMAIN = 3
const ATYP_IPV6 = 4
const REPLY = { ok: 0, failure: 1, notAllowed: 2, refused: 5, commandUnsupported: 7, addressUnsupported: 8 } as const
/** A greeting or request that has not completed by then is not a browser. */
const HANDSHAKE_TIMEOUT_MS = 10_000
const MAX_HANDSHAKE_BYTES = 512

function reply(code: number): Buffer {
  // Bound address 0.0.0.0:0 — the client does not use it for CONNECT.
  return Buffer.from([SOCKS_VERSION, code, 0, ATYP_IPV4, 0, 0, 0, 0, 0, 0])
}

type Parsed<T> = { done: true; value: T; rest: Buffer } | { done: false } | { error: number }

function parseGreeting(buf: Buffer): Parsed<null> {
  if (buf.length < 2) return { done: false }
  if (buf[0] !== SOCKS_VERSION) return { error: REPLY.failure }
  const end = 2 + buf[1]!
  if (buf.length < end) return { done: false }
  // 0x00: no authentication, the only method Chromium offers.
  if (!buf.subarray(2, end).includes(0)) return { error: 0xff }
  return { done: true, value: null, rest: buf.subarray(end) }
}

function parseRequest(buf: Buffer): Parsed<{ host: string; port: number }> {
  if (buf.length < 4) return { done: false }
  if (buf[0] !== SOCKS_VERSION) return { error: REPLY.failure }
  if (buf[1] !== CMD_CONNECT) return { error: REPLY.commandUnsupported }
  const atyp = buf[3]
  let host: string
  let offset: number
  if (atyp === ATYP_IPV4) {
    if (buf.length < 10) return { done: false }
    host = [...buf.subarray(4, 8)].join('.')
    offset = 8
  } else if (atyp === ATYP_DOMAIN) {
    if (buf.length < 5) return { done: false }
    const length = buf[4]!
    if (buf.length < 5 + length + 2) return { done: false }
    host = buf.subarray(5, 5 + length).toString('latin1')
    offset = 5 + length
  } else if (atyp === ATYP_IPV6) {
    if (buf.length < 22) return { done: false }
    const groups: string[] = []
    for (let i = 4; i < 20; i += 2) groups.push(buf.readUInt16BE(i).toString(16))
    // Only ::1 matters; anything else is refused by the loopback check below.
    host = groups.join(':') === '0:0:0:0:0:0:0:1' ? '::1' : groups.join(':')
    offset = 20
  } else {
    return { error: REPLY.addressUnsupported }
  }
  return { done: true, value: { host, port: buf.readUInt16BE(offset) }, rest: buf.subarray(offset + 2) }
}

function serve(socket: Socket, opts: LoopbackProxyOptions): void {
  let buffered: Buffer = Buffer.alloc(0)
  let phase: 'greeting' | 'request' | 'connecting' = 'greeting'
  let stream: TunnelStream | null = null
  const timer = setTimeout(() => socket.destroy(), HANDSHAKE_TIMEOUT_MS)
  const fail = (code?: number): void => {
    clearTimeout(timer)
    // Half-open is for tunnelled streams; a refused client is not waited on.
    if (code !== undefined && !socket.destroyed) socket.write(phase === 'greeting' ? Buffer.from([SOCKS_VERSION, code]) : reply(code), () => socket.destroy())
    else socket.destroy()
  }

  const connect = (target: { host: string; port: number }, early: Buffer): void => {
    phase = 'connecting'
    socket.off('data', onData)
    socket.pause()
    if (!isLoopbackHost(target.host) || target.port < 1) return fail(REPLY.notAllowed)
    let opened = false
    stream = opts.openStream(target.port, {
      onOpened: () => {
        opened = true
        clearTimeout(timer)
        if (socket.destroyed || !stream) return
        socket.write(reply(REPLY.ok))
        const live = stream
        pipeTunnelStream(live, socket)
        // A client may send its first bytes with the request; none is lost.
        if (early.length > 0) live.write(early)
        socket.resume()
      },
      onClose: (reason) => {
        if (!opened) fail(reason === 'forbidden' ? REPLY.notAllowed : reason === 'connection_refused' ? REPLY.refused : REPLY.failure)
      },
    })
    if (!stream) fail(REPLY.failure)
  }

  const onData = (chunk: Buffer): void => {
    buffered = buffered.length ? Buffer.concat([buffered, chunk]) : chunk
    if (buffered.length > MAX_HANDSHAKE_BYTES) return fail()
    if (phase === 'greeting') {
      const parsed = parseGreeting(buffered)
      if ('error' in parsed) return fail(parsed.error)
      if (!parsed.done) return
      buffered = parsed.rest
      socket.write(Buffer.from([SOCKS_VERSION, 0]))
      phase = 'request'
    }
    if (phase === 'request') {
      const parsed = parseRequest(buffered)
      if ('error' in parsed) return fail(parsed.error)
      if (!parsed.done) return
      connect(parsed.value, parsed.rest)
    }
  }

  socket.on('data', onData)
  socket.on('error', () => {})
  socket.on('close', () => {
    clearTimeout(timer)
    // Before the stream is piped nothing else tells the node to stop dialing.
    if (stream && !stream.isClosed) stream.reset('closed')
  })
}

/**
 * Listen on an ephemeral loopback port. A socket reaches `serveSocket` only
 * once `verifyPeer` accepted it, still paused, so no byte is read before.
 */
async function listenOnLoopback(verifyPeer: LoopbackProxyOptions['verifyPeer'], serveSocket: (socket: Socket) => void): Promise<LoopbackProxy> {
  const server: Server = createServer({ allowHalfOpen: true, pauseOnConnect: true }, (socket) => {
    socket.setNoDelay(true)
    void (verifyPeer?.(socket) ?? Promise.resolve(true)).then(
      (own) => {
        if (!own || socket.destroyed) {
          socket.destroy()
          return
        }
        serveSocket(socket)
      },
      () => socket.destroy(),
    )
  })
  const sockets = new Set<Socket>()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy()
        server.close(() => resolve())
      }),
  }
}

/** Start a SOCKS5 proxy on an ephemeral loopback port. */
export function startLoopbackProxy(opts: LoopbackProxyOptions): Promise<LoopbackProxy> {
  return listenOnLoopback(opts.verifyPeer, (socket) => {
    serve(socket, opts)
    socket.resume()
  })
}

/**
 * Start an HTTPS proxy on an ephemeral loopback port. TLS ends here, with
 * HTTP/2 the only protocol offered; the cleartext session goes unread to the
 * node's proxy, which answers every request on it.
 */
export function startLoopbackH2Proxy(opts: LoopbackH2ProxyOptions): Promise<LoopbackProxy> {
  const tls = createTlsServer({ ...loopbackProxyCertificate(), ALPNProtocols: ['h2'] }, (socket) => {
    const stream = opts.openStream({})
    if (!stream) {
      socket.destroy()
      return
    }
    stream.grant(TUNNEL_PROXY_WINDOW - TUNNEL_INITIAL_WINDOW)
    pipeTunnelStream(stream, socket)
  })
  return listenOnLoopback(opts.verifyPeer, (socket) => tls.emit('connection', socket))
}
