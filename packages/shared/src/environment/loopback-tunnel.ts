/**
 * Loopback tunnel: TCP streams to a node's own `127.0.0.1`, multiplexed on the
 * node connection so the controller's built-in browser can load a dev server
 * that runs where the agent does. Gated by `loopbackTunnelV1`.
 *
 * A tunnel frame is binary and never JSON: flag, op (u8), stream id (u32 BE),
 * payload. On the encrypted channel it is the plaintext of one sealed frame;
 * on a plain ticketed socket it is one binary WebSocket message. The flag is
 * outside the wire framing flags (`wire.ts`), so either end tells the two apart
 * by the first byte.
 *
 * Streams are opened by the controller only. Each direction of a stream has a
 * credit window: a sender never has more than {@link TUNNEL_INITIAL_WINDOW}
 * unacknowledged bytes out, and the receiver returns credit once it has
 * flushed the bytes to its local socket. That bounds what either end queues
 * for a slow reader without stalling the other streams.
 * Format and security: docs/features/browser-loopback-tunnel.md.
 */

export const TUNNEL_FRAME_FLAG = 5
export const TUNNEL_HEADER_BYTES = 6
export const TUNNEL_INITIAL_WINDOW = 256 * 1024
/**
 * Window both ends grant an HTTP/2 proxy stream with {@link TunnelStream.grant}:
 * it carries every request of a page, and 256 KiB a round trip would cap a
 * distant node at a few hundred KiB/s.
 */
export const TUNNEL_PROXY_WINDOW = 4 * 1024 * 1024
export const TUNNEL_MAX_DATA_BYTES = 32 * 1024
/** Streams one connection may hold open; a page with HMR and many assets stays far below. */
export const TUNNEL_MAX_STREAMS = 256

const OPS = { open: 1, opened: 2, data: 3, window: 4, end: 5, reset: 6 } as const
export type TunnelOp = keyof typeof OPS
const OP_NAMES = new Map<number, TunnelOp>(Object.entries(OPS).map(([name, code]) => [code, name as TunnelOp]))

/** Why a stream ended early. Sent as the payload of a `reset`. */
export type TunnelResetReason =
  | 'forbidden'
  | 'invalid_target'
  | 'connection_refused'
  | 'too_many_streams'
  | 'protocol'
  | 'transport_closed'
  | 'closed'

export interface TunnelFrame {
  op: TunnelOp
  streamId: number
  payload: Uint8Array
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export function isTunnelFrame(bytes: Uint8Array): boolean {
  return bytes.length >= TUNNEL_HEADER_BYTES && bytes[0] === TUNNEL_FRAME_FLAG
}

export function encodeTunnelFrame(op: TunnelOp, streamId: number, payload?: Uint8Array): Uint8Array {
  const body = payload ?? new Uint8Array(0)
  const frame = new Uint8Array(TUNNEL_HEADER_BYTES + body.length)
  frame[0] = TUNNEL_FRAME_FLAG
  frame[1] = OPS[op]
  new DataView(frame.buffer).setUint32(2, streamId)
  frame.set(body, TUNNEL_HEADER_BYTES)
  return frame
}

export function decodeTunnelFrame(frame: Uint8Array): TunnelFrame {
  if (!isTunnelFrame(frame)) throw new Error('not a tunnel frame')
  const op = OP_NAMES.get(frame[1]!)
  if (!op) throw new Error(`unknown tunnel op: ${frame[1]}`)
  const streamId = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(2)
  return { op, streamId, payload: frame.subarray(TUNNEL_HEADER_BYTES) }
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value)
  return out
}

/**
 * What a stream asks the node's own loopback for: one port, or the node's
 * HTTP/2 proxy (`loopbackH2ProxyV1`), which reaches any loopback port per request.
 */
export type LoopbackTunnelTarget = { port: number } | { proxy: 'h2c' }

/**
 * Any target a stream may name. `member` is the environment of another mesh
 * member this host passes on: the stream then carries the
 * sealed frames of a mesh channel to it, which this host cannot read.
 */
export type TunnelTarget = LoopbackTunnelTarget | { member: string }

/** The target a stream asks for; `null` when the payload is not one. */
export function parseTunnelTarget(payload: Uint8Array): TunnelTarget | null {
  try {
    const target = JSON.parse(textDecoder.decode(payload)) as { port?: unknown; proxy?: unknown; member?: unknown } | null
    if (target?.proxy === 'h2c') return { proxy: 'h2c' }
    if (typeof target?.member === 'string') return target.member.length > 0 && target.member.length <= 128 ? { member: target.member } : null
    const port = target?.port
    return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535 ? { port } : null
  } catch {
    return null
  }
}

export interface TunnelStreamHandlers {
  /** The node connected to the target port. Controller side only. */
  onOpened?(): void
  onData?(chunk: Uint8Array): void
  /** The peer finished writing; the other direction stays open. */
  onEnd?(): void
  /** The stream is gone. `reason` is absent when both directions ended normally. */
  onClose?(reason?: TunnelResetReason): void
  /** A `write` that returned false has been sent in full. */
  onDrain?(): void
}

/** One TCP stream inside the tunnel. Created by {@link TunnelMux}. */
export class TunnelStream {
  handlers: TunnelStreamHandlers = {}
  private sendWindow = TUNNEL_INITIAL_WINDOW
  private recvWindow = TUNNEL_INITIAL_WINDOW
  private pendingCredit = 0
  private readonly queue: Uint8Array[] = []
  private queuedBytes = 0
  private blocked = false
  private localEnding = false
  private localEnded = false
  private remoteEnded = false
  private closed = false

  constructor(
    readonly id: number,
    private readonly send: (frame: Uint8Array) => void,
    private readonly forget: (stream: TunnelStream) => void,
  ) {}

  get isClosed(): boolean {
    return this.closed
  }

  /** Bytes written that the peer's window still holds back. */
  get bufferedBytes(): number {
    return this.queuedBytes
  }

  /** False when bytes are held back by the peer's window: wait for `onDrain`. */
  write(chunk: Uint8Array): boolean {
    if (this.closed || this.localEnding || chunk.length === 0) return !this.blocked
    this.queue.push(chunk)
    this.queuedBytes += chunk.length
    this.flush()
    this.blocked = this.queuedBytes > 0
    return !this.blocked
  }

  /** Finish this direction once queued bytes are out. */
  end(): void {
    if (this.closed || this.localEnding) return
    this.localEnding = true
    this.flush()
  }

  /** Bytes from `onData` that reached the local socket: returns their credit to the peer. */
  consumed(bytes: number): void {
    if (this.closed || this.remoteEnded || bytes <= 0) return
    this.pendingCredit += bytes
    if (this.pendingCredit < TUNNEL_INITIAL_WINDOW / 4) return
    this.recvWindow += this.pendingCredit
    this.send(encodeTunnelFrame('window', this.id, u32(this.pendingCredit)))
    this.pendingCredit = 0
  }

  /** Let the peer send `bytes` beyond the initial window before it waits for credit. */
  grant(bytes: number): void {
    if (this.closed || this.remoteEnded || bytes <= 0) return
    this.recvWindow += bytes
    this.send(encodeTunnelFrame('window', this.id, u32(bytes)))
  }

  /** Tell the controller the target is connected. Node side. */
  opened(): void {
    if (!this.closed) this.send(encodeTunnelFrame('opened', this.id))
  }

  /** Abort both directions and tell the peer why. */
  reset(reason: TunnelResetReason): void {
    if (this.closed) return
    this.send(encodeTunnelFrame('reset', this.id, textEncoder.encode(reason)))
    this.finish(reason)
  }

  /** @internal The transport is gone: nothing can be sent. */
  abandon(reason: TunnelResetReason): void {
    this.finish(reason)
  }

  /** @internal */
  receive(frame: TunnelFrame): void {
    if (this.closed) return
    switch (frame.op) {
      case 'opened':
        this.handlers.onOpened?.()
        return
      case 'data':
        if (this.remoteEnded || frame.payload.length > this.recvWindow) {
          this.reset('protocol')
          return
        }
        this.recvWindow -= frame.payload.length
        this.handlers.onData?.(frame.payload)
        return
      case 'window': {
        if (frame.payload.length !== 4) {
          this.reset('protocol')
          return
        }
        this.sendWindow += new DataView(frame.payload.buffer, frame.payload.byteOffset, 4).getUint32(0)
        this.flush()
        if (this.blocked && this.queuedBytes === 0) {
          this.blocked = false
          this.handlers.onDrain?.()
        }
        return
      }
      case 'end':
        if (this.remoteEnded) return
        this.remoteEnded = true
        this.handlers.onEnd?.()
        if (this.localEnded) this.finish()
        return
      case 'reset':
        this.finish(resetReason(frame.payload))
        return
      default:
        this.reset('protocol')
    }
  }

  private flush(): void {
    while (this.queue.length > 0 && this.sendWindow > 0) {
      const head = this.queue[0]!
      const size = Math.min(head.length, TUNNEL_MAX_DATA_BYTES, this.sendWindow)
      this.send(encodeTunnelFrame('data', this.id, head.subarray(0, size)))
      if (this.closed) return
      this.sendWindow -= size
      this.queuedBytes -= size
      if (size === head.length) this.queue.shift()
      else this.queue[0] = head.subarray(size)
    }
    if (this.localEnding && !this.localEnded && this.queue.length === 0) {
      this.localEnded = true
      this.send(encodeTunnelFrame('end', this.id))
      if (this.remoteEnded) this.finish()
    }
  }

  private finish(reason?: TunnelResetReason): void {
    if (this.closed) return
    this.closed = true
    this.queue.length = 0
    this.queuedBytes = 0
    this.forget(this)
    this.handlers.onClose?.(reason)
  }
}

const RESET_REASONS = new Set<TunnelResetReason>([
  'forbidden', 'invalid_target', 'connection_refused', 'too_many_streams', 'protocol', 'transport_closed', 'closed',
])

function resetReason(payload: Uint8Array): TunnelResetReason {
  const text = textDecoder.decode(payload) as TunnelResetReason
  return RESET_REASONS.has(text) ? text : 'closed'
}

export interface TunnelMuxOptions {
  /** Hands one frame to the connection. Must not throw. */
  send(frame: Uint8Array): void
  /**
   * Node side: decide an `open`. Return a refusal reason, or set the stream's
   * handlers, dial the port and call `opened()` or `reset()`.
   */
  accept?(stream: TunnelStream, target: TunnelTarget): TunnelResetReason | void
}

/** The tunnel streams of one connection. */
export class TunnelMux {
  private readonly streams = new Map<number, TunnelStream>()
  private nextId = 1
  private closed = false

  constructor(private readonly opts: TunnelMuxOptions) {}

  get size(): number {
    return this.streams.size
  }

  /** Controller side: ask the node for `target`. `null` at the stream limit or after close. */
  open(target: TunnelTarget, handlers: TunnelStreamHandlers): TunnelStream | null {
    if (this.closed || this.streams.size >= TUNNEL_MAX_STREAMS) return null
    let id = this.nextId
    while (this.streams.has(id)) id = (id % 0xffffffff) + 1
    this.nextId = (id % 0xffffffff) + 1
    const stream = this.create(id)
    stream.handlers = handlers
    this.opts.send(encodeTunnelFrame('open', id, textEncoder.encode(JSON.stringify(target))))
    return stream
  }

  /** A frame from the connection; `isTunnelFrame` must hold. Malformed frames are dropped. */
  receive(bytes: Uint8Array): void {
    if (this.closed) return
    let frame: TunnelFrame
    try {
      frame = decodeTunnelFrame(bytes)
    } catch {
      return
    }
    const existing = this.streams.get(frame.streamId)
    if (frame.op !== 'open') {
      // A frame for a stream this end already dropped needs no answer.
      existing?.receive(frame)
      return
    }
    const refuse = (reason: TunnelResetReason) =>
      this.opts.send(encodeTunnelFrame('reset', frame.streamId, textEncoder.encode(reason)))
    if (existing) {
      existing.reset('protocol')
      return
    }
    if (!this.opts.accept) return refuse('forbidden')
    const target = parseTunnelTarget(frame.payload)
    if (!target) return refuse('invalid_target')
    if (this.streams.size >= TUNNEL_MAX_STREAMS) return refuse('too_many_streams')
    const stream = this.create(frame.streamId)
    const refused = this.opts.accept(stream, target)
    if (refused) stream.reset(refused)
  }

  /** The connection is gone: every stream ends without a frame. */
  close(): void {
    if (this.closed) return
    this.closed = true
    for (const stream of [...this.streams.values()]) stream.abandon('transport_closed')
    this.streams.clear()
  }

  private create(id: number): TunnelStream {
    const stream = new TunnelStream(id, this.opts.send, (gone) => {
      if (this.streams.get(gone.id) === gone) this.streams.delete(gone.id)
    })
    this.streams.set(id, stream)
    return stream
  }
}

/**
 * `localhost`, a loopback address, or the unspecified address a dev server
 * prints for "every interface" (the browser sends that one to `localhost`).
 */
export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname
    return isLoopbackHost(host) || host === '0.0.0.0' || host === '[::]'
  } catch {
    return false
  }
}

/** Hosts a tunnel never reaches anything but: the node's own loopback. */
export function isLoopbackHost(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (name === 'localhost' || name.endsWith('.localhost') || name === '::1' || name === '0:0:0:0:0:0:0:1') return true
  return /^127(\.\d{1,3}){3}$/.test(name)
}
