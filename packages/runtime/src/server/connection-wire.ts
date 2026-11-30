import type { SecureChannel } from '@superone/relay-client/secure-channel'
import { encodePlainMessage, WireDecoder, WireEncoder } from '@superone/shared/environment/wire'
import { isTunnelFrame } from '@superone/shared/environment/loopback-tunnel'
import type { EventStreamFlow } from './event-stream'
import type { NodeSocket } from './node-socket'
import { nodeWireCompression } from './wire-compression'
import { WireOutbox } from './wire-outbox'

/** Held stream bytes per connection before a session's streaming events give way to `resnapshot`. */
export const STREAM_BUDGET_BYTES = 4 * 1024 * 1024

export interface ReplyOptions {
  /**
   * The reply changed state the queued stream frames were computed against
   * (a transcript window page and its holder's patches), so it must not
   * overtake them.
   */
  afterStream?: boolean
}

const replyLane = (opts: ReplyOptions | undefined) => (opts?.afterStream ? 'stream' : 'control')

/**
 * How one connection's messages become socket frames, either way. A plain
 * socket carries JSON text. A channel carries sealed frames: plain JSON until
 * the generation handshake, wire frames (`@superone/shared/environment/wire`)
 * after it. Frames are sealed as they leave the outbox, so channel sequence
 * numbers follow the socket order.
 */
export interface ConnectionWire {
  /**
   * RPC replies and control: ahead of stream frames, unless `afterStream`
   * keeps the reply behind the stream frames already queued.
   */
  reply(message: unknown, opts?: ReplyOptions): void
  /** Stream frames. */
  push(message: unknown): void
  /** One loopback tunnel frame, behind every reply and stream frame. */
  tunnel(frame: Uint8Array): void
  /** Generation 3 is agreed: later messages travel as wire frames. */
  startFraming(): void
  /**
   * The message a received frame completes; `undefined` while a message is
   * still in fragments. A loopback tunnel frame comes back as a {@link ReceivedTunnelFrame}.
   */
  read(data: Uint8Array, isBinary: boolean): unknown
  flow: EventStreamFlow
  close(): void
}

/** What `read` returns for a loopback tunnel frame: never a JSON message, which cannot hold bytes. */
export class ReceivedTunnelFrame {
  constructor(readonly bytes: Uint8Array) {}
}

export function createConnectionWire(ws: NodeSocket, channel: SecureChannel | null): ConnectionWire {
  if (!channel) {
    // A plain socket: JSON text both ways, never framed.
    const outbox = new WireOutbox({ write: (frame) => ws.send(frame), buffered: () => ws.bufferedAmount })
    return {
      reply: (message, opts) => outbox.send([JSON.stringify(message)], replyLane(opts)),
      push: (message) => outbox.send([JSON.stringify(message)], 'stream'),
      // Messages are text frames here, so a binary frame can only be a tunnel frame.
      tunnel: (frame) => outbox.send([frame], 'tunnel'),
      startFraming: () => {},
      read: (data, isBinary) => {
        if (!isBinary) return JSON.parse(Buffer.from(data).toString())
        if (!isTunnelFrame(data)) throw new Error('unexpected binary frame')
        return new ReceivedTunnelFrame(data)
      },
      flow: outboxFlow(outbox),
      close: () => outbox.close(),
    }
  }
  const wire = createFramedWire({
    write: (frame) => ws.send(channel.sealBytes(frame)),
    buffered: () => ws.bufferedAmount,
  })
  return {
    ...wire,
    read: (data, isBinary) => {
      if (!isBinary) throw new Error('expected a sealed binary frame')
      return wire.read(channel.openBytes(data), true)
    },
  }
}

/** Where a framed wire's frames go: a transport that seals each one for its channel. */
export interface FrameTransport {
  write(frame: Uint8Array): void
  /** Bytes the transport still holds, for the outbox's high-water mark. */
  buffered(): number
}

/**
 * A connection's wire over any sealed transport (a node channel, a phone
 * link): plain JSON messages until the generation handshake, wire frames
 * after it. `read` takes the opened bytes of one received frame.
 */
export function createFramedWire(transport: FrameTransport): ConnectionWire {
  const outbox = new WireOutbox({
    // A framed wire only ever queues bytes.
    write: (frame) => transport.write(frame as Uint8Array),
    buffered: transport.buffered,
  })
  const encoder = new WireEncoder(nodeWireCompression)
  const decoder = new WireDecoder(nodeWireCompression)
  let framing = false
  const encode = (message: unknown, push: boolean): Uint8Array[] =>
    framing ? encoder.encode(message, { push }) : [encodePlainMessage(message)]
  return {
    // A reply keeps its control encoding in either lane: the push history is never its dictionary.
    reply: (message, opts) => outbox.send(encode(message, false), replyLane(opts)),
    // The stream lane keeps its order, which the push history needs.
    push: (message) => outbox.send(encode(message, true), 'stream'),
    tunnel: (frame) => outbox.send([frame], 'tunnel'),
    startFraming: () => { framing = true },
    read: (data) => (isTunnelFrame(data) ? new ReceivedTunnelFrame(data) : decoder.decode(data)),
    flow: outboxFlow(outbox),
    close: () => outbox.close(),
  }
}

function outboxFlow(outbox: WireOutbox): EventStreamFlow {
  return {
    congested: () => outbox.congested(),
    onDrain: (listener) => outbox.onDrain(listener),
    budgetBytes: STREAM_BUDGET_BYTES,
  }
}
