import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import {
  decodeTunnelFrame,
  encodeTunnelFrame,
  TUNNEL_INITIAL_WINDOW,
  TunnelMux,
  type TunnelFrame,
  type TunnelResetReason,
  type TunnelStream,
} from '@superone/shared/environment/loopback-tunnel'
import { createLoopbackTunnelServer, pipeTunnelStream } from './loopback-tunnel'

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
})

async function listen(onConnection: (socket: Socket) => void, host = '127.0.0.1'): Promise<number> {
  const server = createServer({ allowHalfOpen: true }, onConnection)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, host, resolve))
  return (server.address() as AddressInfo).port
}

/** A controller mux wired straight to a node tunnel server, frames delivered asynchronously like a socket. */
function link(policy: { allowed?: () => boolean; blockedPorts?: () => number[] } = {}) {
  const later = (fn: () => void) => setImmediate(fn)
  const node = createLoopbackTunnelServer({
    send: (frame) => later(() => controller.receive(frame)),
    allowed: policy.allowed ?? (() => true),
    blockedPorts: policy.blockedPorts,
  })
  const controller: TunnelMux = new TunnelMux({ send: (frame) => later(() => node.receive(frame)) })
  return { controller, node }
}

/** Open `port`, send `request` then finish; resolves with everything the node sent back. */
function exchange(controller: TunnelMux, port: number, request: Uint8Array): Promise<{ body: Buffer; reason?: TunnelResetReason }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    const stream: TunnelStream = controller.open({ port }, {
      onOpened: () => {
        stream.write(request)
        stream.end()
      },
      onData: (chunk) => {
        chunks.push(Buffer.from(chunk))
        stream.consumed(chunk.length)
      },
      onClose: (reason) => resolve({ body: Buffer.concat(chunks), reason }),
    })!
  })
}

describe('pipeTunnelStream', () => {
  /** The socket events the pipe listens to, fired by hand. */
  function fakeSocket() {
    const emitter = new EventEmitter()
    const calls: string[] = []
    const socket = Object.assign(emitter, {
      write: () => true,
      end: () => { calls.push('end') },
      pause: () => { calls.push('pause') },
      resume: () => { calls.push('resume') },
      destroy: () => { calls.push('destroy') },
    })
    return { socket: socket as unknown as Socket, emit: (event: string, ...args: unknown[]) => emitter.emit(event, ...args), calls }
  }

  /** A stream on a controller mux whose peer end is driven by hand. */
  function openStream() {
    const sent: TunnelFrame[] = []
    const mux = new TunnelMux({ send: (frame) => sent.push(decodeTunnelFrame(frame)) })
    const closed: Array<TunnelResetReason | undefined> = []
    const stream = mux.open({ port: 1 }, {})!
    const dataBytes = () => sent.filter((f) => f.op === 'data').reduce((n, f) => n + f.payload.length, 0)
    const grant = (bytes: number) => {
      const credit = new Uint8Array(4)
      new DataView(credit.buffer).setUint32(0, bytes)
      mux.receive(encodeTunnelFrame('window', stream.id, credit))
    }
    return { mux, stream, sent, closed, dataBytes, grant }
  }

  it('keeps sending after a clean close while bytes still wait for the peer\'s window', () => {
    const { mux, stream, sent, closed, dataBytes, grant } = openStream()
    const { socket, emit, calls } = fakeSocket()
    pipeTunnelStream(stream, socket, { onClose: (reason) => closed.push(reason) })

    // More than one window: the tail is held back and the socket is paused.
    emit('data', Buffer.alloc(TUNNEL_INITIAL_WINDOW + 5000, 1))
    expect(calls).toContain('pause')
    expect(dataBytes()).toBe(TUNNEL_INITIAL_WINDOW)
    // Node emits `end` after the final chunk even while paused, then closes the
    // socket once the other direction has finished too.
    mux.receive(encodeTunnelFrame('end', stream.id))
    emit('end')
    emit('close', false)
    expect(sent.some((f) => f.op === 'reset')).toBe(false)
    expect(closed).toEqual([])

    grant(TUNNEL_INITIAL_WINDOW)
    expect(dataBytes()).toBe(TUNNEL_INITIAL_WINDOW + 5000)
    expect(sent.at(-1)?.op).toBe('end')
    expect(closed).toEqual([undefined])
  })

  it('resets the stream when the socket closes with an error or before it ended', () => {
    for (const fire of [
      (emit: (event: string, ...args: unknown[]) => void) => { emit('end'); emit('close', true) },
      (emit: (event: string, ...args: unknown[]) => void) => emit('close', false),
    ]) {
      const { stream, sent } = openStream()
      const { socket, emit } = fakeSocket()
      pipeTunnelStream(stream, socket)
      emit('data', Buffer.alloc(TUNNEL_INITIAL_WINDOW + 1, 1))
      fire(emit)
      expect(sent.at(-1)?.op).toBe('reset')
      expect(stream.isClosed).toBe(true)
    }
  })
})

describe('createLoopbackTunnelServer', () => {
  it('carries a request to a loopback port and the reply back, larger than one window', async () => {
    const reply = Buffer.alloc(900 * 1024, 'r')
    const received: Buffer[] = []
    const port = await listen((socket) => {
      socket.on('data', (chunk) => received.push(chunk))
      socket.on('end', () => socket.end(reply))
    })
    const { controller } = link()
    const result = await exchange(controller, port, Buffer.from('GET / HTTP/1.1\r\n\r\n'))
    expect(result.reason).toBeUndefined()
    expect(Buffer.concat(received).toString()).toBe('GET / HTTP/1.1\r\n\r\n')
    expect(result.body.equals(reply)).toBe(true)
  })

  it('falls back to ::1 for a server that listens on IPv6 only', async () => {
    let port: number
    try {
      port = await listen((socket) => socket.resume().end('six'), '::1')
    } catch {
      return // no IPv6 loopback on this machine
    }
    const { controller } = link()
    const result = await exchange(controller, port, Buffer.from('x'))
    expect(result.body.toString()).toBe('six')
  })

  it('reports a port nothing listens on', async () => {
    const port = await listen(() => {})
    await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()))
    const { controller } = link()
    expect((await exchange(controller, port, Buffer.from('x'))).reason).toBe('connection_refused')
  })

  it('refuses when the host policy says no, and for a blocked port, without dialing', async () => {
    let connections = 0
    const port = await listen(() => { connections += 1 })
    expect((await exchange(link({ allowed: () => false }).controller, port, Buffer.from('x'))).reason).toBe('forbidden')
    expect((await exchange(link({ blockedPorts: () => [port] }).controller, port, Buffer.from('x'))).reason).toBe('forbidden')
    expect(connections).toBe(0)
  })

  it('closes the target socket when the connection is lost', async () => {
    let closed!: () => void
    const targetClosed = new Promise<void>((resolve) => { closed = resolve })
    const port = await listen((socket) => {
      // Flowing, so the socket sees the peer go away; half-open, so it answers the FIN itself.
      socket.resume()
      socket.on('end', () => socket.end())
      socket.on('error', () => {})
      socket.on('close', closed)
    })
    const { controller, node } = link()
    await new Promise<void>((resolve) => {
      controller.open({ port }, { onOpened: resolve })
    })
    node.close()
    await targetClosed
  })
})
