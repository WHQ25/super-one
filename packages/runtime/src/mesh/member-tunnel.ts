import { EventEmitter } from 'node:events'
import { TUNNEL_PROXY_WINDOW, type TunnelStream } from '@superone/shared/environment/loopback-tunnel'
import { MAX_NODE_FRAME_BYTES, type NodeSocket } from '../server/node-socket'
import { recordCapabilityActivity } from './grants'
import { watchMeshSteps } from './grant-watch'
import type { MeshMemberConnection } from './member-client'
import { routedPaths } from './route-authority'

/**
 * A member's own connection to a provider it has no route to, carried by the
 * member between them.
 *
 * The consumer opens a tunnel stream on its link to the member in between and
 * runs its mesh channel to the provider through it: the handshake proves the
 * consumer's member key to the provider, and every later frame is sealed
 * between those two. The member in between opens the socket, moves frames and
 * closes it when its step ends. It holds no keys and no lease, and serves
 * nothing of the connection itself, so the consumer runs the same client as
 * over a route of its own.
 *
 * Socket frames keep their boundaries inside the stream: kind (u8), length
 * (u32 BE), payload.
 */

const HEADER_BYTES = 5
const KIND = { text: 0, binary: 1, close: 2 } as const
/** Bytes held for a slow consumer before the provider's socket is paused. */
const HIGH_WATER_BYTES = 4 * 1024 * 1024
/** Connections one member may have carried at a time. */
const MAX_CARRIED = 16
/** How often a provider's socket that is behind is looked at again. */
const DRAIN_POLL_MS = 20

const CONNECTING = 0
const OPEN = 1
const CLOSED = 3

/** One end of a socket carried in a tunnel stream. It behaves like a `ws` socket. */
export class TunnelSocket extends EventEmitter {
  readyState = CONNECTING
  private chunks: Uint8Array[] = []
  private size = 0
  private read = 0
  private stream: TunnelStream | null = null
  /** Returns the peer's credit for bytes received; the carrier holds it back while the far socket is behind. */
  credit = (bytes: number): void => { this.stream?.consumed(bytes) }

  attach(stream: TunnelStream): this {
    this.stream = stream
    stream.handlers = {
      onOpened: () => this.markOpen(),
      onData: (chunk) => {
        this.receive(chunk)
        this.credit(chunk.length)
      },
      onEnd: () => stream.end(),
      onDrain: () => this.emit('drain'),
      onClose: (reason) => this.finish(1006, reason ?? 'tunnel_closed'),
    }
    stream.grant(TUNNEL_PROXY_WINDOW)
    return this
  }

  get bufferedAmount(): number {
    return this.stream?.bufferedBytes ?? 0
  }

  /** What liveness checks read on a TCP socket: bytes that arrived, a partial frame included. */
  get _socket(): { bytesRead: number } {
    return { bytesRead: this.read }
  }

  asNodeSocket(): NodeSocket {
    return this as unknown as NodeSocket
  }

  markOpen(): void {
    if (this.readyState !== CONNECTING) return
    this.readyState = OPEN
    this.emit('open')
  }

  send(data: string | Uint8Array): void {
    if (this.readyState === CONNECTING) throw new Error('tunnel is not open yet')
    if (this.readyState !== OPEN) return
    if (typeof data === 'string') this.write(KIND.text, Buffer.from(data, 'utf8'))
    else this.write(KIND.binary, data)
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === CLOSED) return
    if (this.readyState === OPEN) this.write(KIND.close, Buffer.from(JSON.stringify({ code, reason }), 'utf8'))
    this.stream?.end()
    this.finish(code, reason)
  }

  private write(kind: number, payload: Uint8Array): void {
    const frame = Buffer.allocUnsafe(HEADER_BYTES + payload.length)
    frame[0] = kind
    frame.writeUInt32BE(payload.length, 1)
    frame.set(payload, HEADER_BYTES)
    this.stream?.write(frame)
  }

  private receive(chunk: Uint8Array): void {
    // Nothing is sent to a socket that is not open yet.
    if (this.readyState === CONNECTING) {
      this.stream?.reset('protocol')
      return
    }
    this.read += chunk.length
    this.chunks.push(chunk)
    this.size += chunk.length
    while (this.readyState !== CLOSED && this.size >= HEADER_BYTES) {
      if (this.chunks[0]!.length < HEADER_BYTES) this.chunks = [Buffer.concat(this.chunks)]
      const head = Buffer.from(this.chunks[0]!.buffer, this.chunks[0]!.byteOffset, HEADER_BYTES)
      const kind = head[0]
      const length = head.readUInt32BE(1)
      if (length > MAX_NODE_FRAME_BYTES || (kind !== KIND.text && kind !== KIND.binary && kind !== KIND.close)) {
        this.stream?.reset('protocol')
        return
      }
      if (this.size < HEADER_BYTES + length) return
      const all = this.chunks.length === 1 ? Buffer.from(this.chunks[0]!.buffer, this.chunks[0]!.byteOffset, this.chunks[0]!.length) : Buffer.concat(this.chunks)
      const payload = all.subarray(HEADER_BYTES, HEADER_BYTES + length)
      const rest = all.subarray(HEADER_BYTES + length)
      this.chunks = rest.length > 0 ? [rest] : []
      this.size = rest.length
      if (kind === KIND.close) {
        const { code, reason } = closeOf(payload)
        this.stream?.end()
        this.finish(code, reason)
        return
      }
      this.emit('message', payload, kind === KIND.binary)
    }
  }

  private finish(code: number, reason: string): void {
    if (this.readyState === CLOSED) return
    this.readyState = CLOSED
    this.chunks = []
    this.size = 0
    // `ws` reports close asynchronously; callers rely on that ordering.
    queueMicrotask(() => this.emit('close', code, Buffer.from(reason)))
  }
}

function closeOf(payload: Buffer): { code: number; reason: string } {
  try {
    const body = JSON.parse(payload.toString('utf8')) as { code?: unknown; reason?: unknown }
    return { code: typeof body.code === 'number' ? body.code : 1006, reason: typeof body.reason === 'string' ? body.reason : '' }
  } catch {
    return { code: 1006, reason: '' }
  }
}

/** A code `ws` lets a caller close with; the reserved ones only report how a socket ended. */
function sendableCode(code: number): number {
  return code === 1000 || (code >= 3000 && code <= 4999) ? code : 1011
}

/** Consumer side: a socket to `environmentId`, carried by the member at the other end of `connection`. Throws `unavailable` when it carries none. */
export function dialThroughMember(connection: MeshMemberConnection, environmentId: string): NodeSocket {
  const socket = new TunnelSocket()
  const stream = connection.closed ? null : connection.openTunnel?.({ member: environmentId }, {}) ?? null
  if (!stream) throw Object.assign(new Error('the member that passes this on is not connected'), { code: 'unavailable', transport: true })
  return socket.attach(stream).asNodeSocket()
}

const carried = new Map<string, number>()

/**
 * The member in between: carry one stream of `caller` to a provider whose
 * capability this host passes on to it. `dial` opens a socket to the provider
 * once the provider knows the steps this host passes on.
 */
export function carryMemberTunnel(input: {
  nodeHome: string
  caller: string
  environmentId: string
  stream: TunnelStream
  dial(environmentId: string): Promise<NodeSocket>
}): void {
  const { nodeHome, caller, environmentId, stream } = input
  // One hop: this host is connected to the provider itself and holds the capability from it.
  const path = () => routedPaths(nodeHome, caller, environmentId).find((item) => item.targetKey !== null && item.reachable && item.hops === 1)
  const provider = path()?.targetKey
  if (!provider) return stream.reset('forbidden')
  const slot = `${nodeHome}\0${caller}`
  if ((carried.get(slot) ?? 0) >= MAX_CARRIED) return stream.reset('too_many_streams')
  carried.set(slot, (carried.get(slot) ?? 0) + 1)

  const near = new TunnelSocket().attach(stream)
  let far: (NodeSocket & { pause?(): void; resume?(): void }) | null = null
  let ended = false
  const end = (code: number, reason: string) => {
    if (ended) return
    ended = true
    stopWatch()
    const left = (carried.get(slot) ?? 1) - 1
    if (left > 0) carried.set(slot, left)
    else carried.delete(slot)
    if (near.readyState === CONNECTING) stream.reset('connection_refused')
    else near.close(code, reason)
    try { far?.close(sendableCode(code), reason) } catch { /* already closed */ }
  }
  const stopWatch = watchMeshSteps(nodeHome, caller, (origin) => {
    if (origin === null || origin === provider) end(4003, 'grant_revoked')
  })
  near.on('close', (code: number, reason: Buffer) => end(code, reason.toString()))

  void input.dial(environmentId).then((socket) => {
    far = socket
    socket.on('error', () => end(1006, 'connection_failed'))
    socket.on('close', (code: number, reason: Buffer) => end(code, reason.toString()))
    if (ended || !path()) {
      end(4003, 'grant_revoked')
      // `end` may have run before the socket was known.
      try { socket.close() } catch { /* already closed */ }
      return
    }
    near.on('message', (data: Buffer, binary: boolean) => socket.send(binary ? data : data.toString('utf8')))
    near.on('drain', () => far?.resume?.())
    // Credit goes back once the provider's socket took the bytes, so a fast consumer cannot fill this host's memory.
    let owed = 0
    let draining: ReturnType<typeof setTimeout> | null = null
    const settle = () => {
      draining = null
      if (ended) return
      if (socket.bufferedAmount > HIGH_WATER_BYTES) {
        draining = setTimeout(settle, DRAIN_POLL_MS)
        return
      }
      const bytes = owed
      owed = 0
      stream.consumed(bytes)
    }
    near.credit = (bytes) => {
      owed += bytes
      if (!draining) settle()
    }
    socket.on('message', (data, binary) => {
      near.send(binary ? data as Buffer : data.toString())
      if (near.bufferedAmount > HIGH_WATER_BYTES) far?.pause?.()
    })
    const open = () => {
      near.markOpen()
      stream.opened()
      recordCapabilityActivity(nodeHome, { capability: 'agent', directCaller: caller, originMember: provider, outcome: 'ok' })
    }
    if (socket.readyState === OPEN) open()
    else socket.once('open', open)
  }).catch(() => end(1006, 'connection_failed'))
}
