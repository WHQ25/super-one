import { describe, expect, it } from 'vitest'
import {
  decodeTunnelFrame,
  encodeTunnelFrame,
  isLoopbackHost,
  isTunnelFrame,
  parseTunnelTarget,
  TUNNEL_INITIAL_WINDOW,
  TUNNEL_MAX_DATA_BYTES,
  TUNNEL_MAX_STREAMS,
  TunnelMux,
  type TunnelResetReason,
  type TunnelStream,
  type TunnelTarget,
} from './loopback-tunnel'

const bytes = (size: number, fill = 7) => new Uint8Array(size).fill(fill)

/** A controller and a node mux joined by queues the test pumps by hand. */
function pair(accept?: (stream: TunnelStream, target: TunnelTarget) => TunnelResetReason | void) {
  const toNode: Uint8Array[] = []
  const toController: Uint8Array[] = []
  const controller = new TunnelMux({ send: (frame) => toNode.push(frame) })
  const node = new TunnelMux({ send: (frame) => toController.push(frame), accept })
  const pump = () => {
    while (toNode.length || toController.length) {
      const up = toNode.shift()
      if (up) node.receive(up)
      const down = toController.shift()
      if (down) controller.receive(down)
    }
  }
  return { controller, node, toNode, toController, pump }
}

describe('tunnel frames', () => {
  it('round-trips a frame and is distinct from JSON and wire flags', () => {
    const frame = encodeTunnelFrame('data', 0xfffffffe, bytes(3))
    expect(isTunnelFrame(frame)).toBe(true)
    expect(decodeTunnelFrame(frame)).toEqual({ op: 'data', streamId: 0xfffffffe, payload: bytes(3) })
    expect(isTunnelFrame(new TextEncoder().encode('{"type":"rpc"}'))).toBe(false)
    for (const flag of [0, 1, 2, 3, 4]) expect(isTunnelFrame(new Uint8Array([flag, 0, 0, 0, 0, 0, 0]))).toBe(false)
  })

  it('rejects an unknown op', () => {
    expect(() => decodeTunnelFrame(new Uint8Array([5, 99, 0, 0, 0, 1]))).toThrow(/unknown tunnel op/)
  })
})

describe('TunnelMux', () => {
  it('opens a stream, carries data both ways and closes after both ends finish', () => {
    const nodeGot: number[] = []
    let nodeStream!: TunnelStream
    const { controller, node, pump } = pair((stream, target) => {
      expect(target).toEqual({ port: 3000 })
      nodeStream = stream
      stream.handlers = {
        onData: (chunk) => nodeGot.push(chunk.length),
        onEnd: () => stream.end(),
      }
      stream.opened()
    })
    const events: string[] = []
    const got: number[] = []
    const stream = controller.open({ port: 3000 }, {
      onOpened: () => events.push('opened'),
      onData: (chunk) => got.push(chunk.length),
      onEnd: () => events.push('end'),
      onClose: (reason) => events.push(`close:${reason ?? 'ok'}`),
    })!
    pump()
    expect(events).toEqual(['opened'])

    expect(stream.write(bytes(10))).toBe(true)
    nodeStream.write(bytes(20))
    pump()
    expect(nodeGot).toEqual([10])
    expect(got).toEqual([20])

    stream.end()
    pump()
    expect(events).toEqual(['opened', 'end', 'close:ok'])
    expect(controller.size).toBe(0)
    expect(node.size).toBe(0)
  })

  it('holds a sender at the window until the reader returns credit', () => {
    let nodeStream!: TunnelStream
    let received = 0
    const { controller, pump, toNode } = pair((stream) => {
      nodeStream = stream
      stream.handlers = { onData: (chunk) => { received += chunk.length } }
      stream.opened()
    })
    let drained = 0
    const stream = controller.open({ port: 1 }, { onDrain: () => { drained += 1 } })!
    pump()

    expect(stream.write(bytes(TUNNEL_INITIAL_WINDOW + 1000))).toBe(false)
    expect(toNode.every((frame) => decodeTunnelFrame(frame).payload.length <= TUNNEL_MAX_DATA_BYTES)).toBe(true)
    pump()
    expect(received).toBe(TUNNEL_INITIAL_WINDOW)
    expect(drained).toBe(0)

    nodeStream.consumed(TUNNEL_INITIAL_WINDOW)
    pump()
    expect(received).toBe(TUNNEL_INITIAL_WINDOW + 1000)
    expect(drained).toBe(1)
    expect(stream.write(bytes(1))).toBe(true)
  })

  it('lets a receiver grant more than the initial window', () => {
    let received = 0
    const { controller, pump } = pair((stream, target) => {
      expect(target).toEqual({ proxy: 'h2c' })
      stream.handlers = { onData: (chunk) => { received += chunk.length } }
      stream.grant(TUNNEL_INITIAL_WINDOW)
      stream.opened()
    })
    const stream = controller.open({ proxy: 'h2c' }, {})!
    pump()
    expect(stream.write(bytes(2 * TUNNEL_INITIAL_WINDOW))).toBe(true)
    pump()
    expect(received).toBe(2 * TUNNEL_INITIAL_WINDOW)
  })

  it('resets a sender that ignores the window', () => {
    const closed: Array<TunnelResetReason | undefined> = []
    const { node, toController } = pair((stream) => {
      stream.handlers = { onClose: (reason) => closed.push(reason) }
    })
    node.receive(encodeTunnelFrame('open', 9, new TextEncoder().encode('{"port":80}')))
    for (let sent = 0; sent <= TUNNEL_INITIAL_WINDOW; sent += TUNNEL_MAX_DATA_BYTES) {
      node.receive(encodeTunnelFrame('data', 9, bytes(TUNNEL_MAX_DATA_BYTES)))
    }
    expect(closed).toEqual(['protocol'])
    expect(decodeTunnelFrame(toController.at(-1)!).op).toBe('reset')
  })

  it('names another member as a target, and refuses a name that is empty or too long', () => {
    const read = (member: unknown) => parseTunnelTarget(new TextEncoder().encode(JSON.stringify({ member })))
    expect(read('env-node')).toEqual({ member: 'env-node' })
    for (const bad of ['', 'x'.repeat(129), 7]) expect(read(bad)).toBeNull()
  })

  it('refuses a bad target, a refused accept and streams past the limit', () => {
    const reasons: string[] = []
    const { controller, pump } = pair((_stream, target) => ('port' in target && target.port === 22 ? 'forbidden' : undefined))
    const open = (port: number) => controller.open({ port }, { onClose: (reason) => reasons.push(String(reason)) })
    open(22)
    pump()
    expect(reasons).toEqual(['forbidden'])

    const { node, toController } = pair(() => undefined)
    node.receive(encodeTunnelFrame('open', 1, new TextEncoder().encode('{"port":70000}')))
    expect(new TextDecoder().decode(decodeTunnelFrame(toController[0]!).payload)).toBe('invalid_target')

    for (let id = 2; id < 2 + TUNNEL_MAX_STREAMS; id++) {
      node.receive(encodeTunnelFrame('open', id, new TextEncoder().encode('{"port":80}')))
    }
    expect(node.size).toBe(TUNNEL_MAX_STREAMS)
    node.receive(encodeTunnelFrame('open', 9999, new TextEncoder().encode('{"port":80}')))
    expect(new TextDecoder().decode(decodeTunnelFrame(toController.at(-1)!).payload)).toBe('too_many_streams')
  })

  it('never lets the node side open a stream', () => {
    const { controller, toNode } = pair()
    controller.receive(encodeTunnelFrame('open', 5, new TextEncoder().encode('{"port":80}')))
    expect(new TextDecoder().decode(decodeTunnelFrame(toNode[0]!).payload)).toBe('forbidden')
    expect(controller.size).toBe(0)
  })

  it('ends every stream without a frame when the connection is lost', () => {
    const reasons: string[] = []
    const { controller, toNode } = pair()
    controller.open({ port: 1 }, { onClose: (reason) => reasons.push(String(reason)) })
    toNode.length = 0
    controller.close()
    expect(reasons).toEqual(['transport_closed'])
    expect(toNode).toEqual([])
    expect(controller.open({ port: 1 }, {})).toBeNull()
  })
})

describe('isLoopbackHost', () => {
  it('accepts loopback names and addresses only', () => {
    for (const host of ['localhost', 'LOCALHOST.', 'app.localhost', '127.0.0.1', '127.8.9.1', '::1', '[::1]']) {
      expect(isLoopbackHost(host)).toBe(true)
    }
    for (const host of ['0.0.0.0', '10.0.0.1', '169.254.169.254', 'localhost.evil.com', 'example.com', '::', '128.0.0.1']) {
      expect(isLoopbackHost(host)).toBe(false)
    }
  })
})
