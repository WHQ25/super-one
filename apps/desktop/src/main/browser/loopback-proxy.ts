import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { isLoopbackHost, type TunnelStream, type TunnelStreamHandlers } from '@superone/shared/environment/loopback-tunnel'
import { pipeTunnelStream } from '@superone/runtime/server/loopback-tunnel'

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
 */

export interface LoopbackProxyOptions {
  /** Open a tunnel stream to the node's loopback `port`; `null` while the node is unreachable. */
  openStream(port: number, handlers: TunnelStreamHandlers): TunnelStream | null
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

/** Start a proxy on an ephemeral loopback port. */
export async function startLoopbackProxy(opts: LoopbackProxyOptions): Promise<LoopbackProxy> {
  const server: Server = createServer({ allowHalfOpen: true, pauseOnConnect: true }, (socket) => {
    socket.setNoDelay(true)
    void (opts.verifyPeer?.(socket) ?? Promise.resolve(true)).then(
      (own) => {
        if (!own || socket.destroyed) {
          socket.destroy()
          return
        }
        serve(socket, opts)
        socket.resume()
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
