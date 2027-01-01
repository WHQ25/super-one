import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TunnelMux } from '@superone/shared/environment/loopback-tunnel'
import type { NodeSocket } from '../server/node-socket'
import { createLoopbackTunnelServer } from '../server/loopback-tunnel'
import type { MeshMemberConnection } from './member-client'

const route = vi.hoisted(() => ({ paths: [] as unknown[] }))
vi.mock('./route-authority', () => ({ routedPaths: () => route.paths }))
vi.mock('./grants', async (original) => ({ ...await original<object>(), recordCapabilityActivity: vi.fn() }))

import { notifyMeshStepsRevoked } from './grant-watch'
import { carryMemberTunnel, dialThroughMember, type TunnelSocket } from './member-tunnel'

/** The provider's socket as the member in between holds it. */
class FarSocket extends EventEmitter {
  readyState = 0
  bufferedAmount = 0
  readonly sent: Array<string | Buffer> = []
  readonly closed: unknown[][] = []
  paused = false
  send(data: string | Buffer) { this.sent.push(data) }
  close(...args: unknown[]) { this.closed.push(args); this.readyState = 3 }
  pause() { this.paused = true }
  resume() { this.paused = false }
  open() { this.readyState = 1; this.emit('open') }
}

const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)) }

function carry(options: { member?: boolean; dial?: () => Promise<NodeSocket> } = {}) {
  const far = new FarSocket()
  const dial = vi.fn(options.dial ?? (async () => far as unknown as NodeSocket))
  const middle = createLoopbackTunnelServer({
    send: (frame) => setImmediate(() => viewer.receive(frame)),
    // A member holds no grant on the loopback of the host in between.
    allowed: () => false,
    ...(options.member === false ? {} : { member: (stream, environmentId) => carryMemberTunnel({ nodeHome: '/middle', caller: 'viewer', environmentId, stream, dial }) }),
  })
  const viewer: TunnelMux = new TunnelMux({ send: (frame) => setImmediate(() => middle.receive(frame)) })
  const connection = { closed: false, openTunnel: viewer.open.bind(viewer) } as unknown as MeshMemberConnection
  const near = dialThroughMember(connection, 'build') as unknown as TunnelSocket
  const received: Array<string | Buffer> = []
  const closes: Array<[number, string]> = []
  near.on('message', (data: Buffer, binary: boolean) => received.push(binary ? Buffer.from(data) : data.toString()))
  near.on('close', (code: number, reason: Buffer) => closes.push([code, reason.toString()]))
  return { far, dial, near, received, closes, viewer }
}

beforeEach(() => { route.paths = [{ targetKey: 'server', reachable: true, hops: 1 }] })

describe('a connection carried by the member in between', () => {
  it('keeps frame kinds and boundaries both ways, at any size', async () => {
    const { far, near, received } = carry()
    const opened = vi.fn()
    near.on('open', opened)
    await settle()
    expect(opened).not.toHaveBeenCalled()
    far.open()
    await settle()
    expect(opened).toHaveBeenCalledTimes(1)
    const large = Buffer.alloc(3 * 1024 * 1024, 7)
    near.send('{"hello":1}')
    near.send(Buffer.from([1, 2, 3]))
    near.send(Buffer.alloc(0))
    near.send(large)
    far.emit('message', Buffer.from('text'), false)
    far.emit('message', large, true)
    far.emit('message', Buffer.from([9]), true)
    await settle()
    await vi.waitFor(() => expect(far.sent).toHaveLength(4))
    expect(far.sent.slice(0, 3)).toEqual(['{"hello":1}', Buffer.from([1, 2, 3]), Buffer.alloc(0)])
    expect(large.equals(far.sent[3] as Buffer)).toBe(true)
    await vi.waitFor(() => expect(received).toHaveLength(3))
    expect(received[0]).toBe('text')
    expect(large.equals(received[1] as Buffer)).toBe(true)
    expect(received[2]).toEqual(Buffer.from([9]))
    expect(near._socket.bytesRead).toBeGreaterThan(large.length)
  })

  it('passes the provider\'s close code on, and the consumer\'s close to the provider', async () => {
    const one = carry()
    await settle()
    one.far.open()
    await settle()
    one.far.emit('close', 4003, Buffer.from('grant_revoked'))
    await settle()
    expect(one.closes).toEqual([[4003, 'grant_revoked']])
    expect(one.viewer.size).toBe(0)

    const two = carry()
    await settle()
    two.far.open()
    await settle()
    two.near.close(1000)
    await settle()
    expect(two.far.closed).toEqual([[1000, '']])
    expect(two.viewer.size).toBe(0)
  })

  it.each([
    ['a host that carries nothing', { member: false }, [{ targetKey: 'server', reachable: true, hops: 1 }]],
    ['an environment that is not passed on', {}, []],
    ['a provider that is away', {}, [{ targetKey: 'server', reachable: false, hops: 1 }]],
    ['a provider behind a further member', {}, [{ targetKey: 'server', reachable: true, hops: 2 }]],
    ['an environment outside the mesh', {}, [{ targetKey: null, reachable: true, hops: 1 }]],
  ])('refuses %s without opening a socket', async (_name, options, paths) => {
    route.paths = paths
    const { dial, closes } = carry(options)
    await settle()
    expect(closes).toEqual([[1006, 'forbidden']])
    expect(dial).not.toHaveBeenCalled()
  })

  it('ends when the step ends, also while the provider is still being dialed', async () => {
    const live = carry()
    await settle()
    live.far.open()
    await settle()
    notifyMeshStepsRevoked('/middle', 'viewer', 'another')
    await settle()
    expect(live.closes).toEqual([])
    notifyMeshStepsRevoked('/middle', 'viewer', 'server')
    await settle()
    expect(live.closes).toEqual([[4003, 'grant_revoked']])
    expect(live.far.closed).toHaveLength(1)

    const pending = Promise.withResolvers<NodeSocket>()
    const dialing = carry({ dial: () => pending.promise })
    await settle()
    notifyMeshStepsRevoked('/middle', 'viewer', null)
    pending.resolve(dialing.far as unknown as NodeSocket)
    await settle()
    expect(dialing.closes).toEqual([[1006, 'connection_refused']])
    expect(dialing.far.closed.length).toBeGreaterThan(0)
  })

  it('reports a provider that cannot be reached, and frees its place', async () => {
    for (let i = 0; i < 20; i += 1) {
      const { closes } = carry({ dial: () => Promise.reject(new Error('down')) })
      await settle()
      expect(closes).toEqual([[1006, 'connection_refused']])
    }
  })

  it('pauses the provider while the consumer is behind, and holds the consumer back while the provider is', async () => {
    const { far, near, received } = carry()
    await settle()
    far.open()
    await settle()
    for (let i = 0; i < 12; i += 1) far.emit('message', Buffer.alloc(1024 * 1024), true)
    expect(far.paused).toBe(true)
    await vi.waitFor(() => expect(received).toHaveLength(12))
    expect(far.paused).toBe(false)

    far.bufferedAmount = 64 * 1024 * 1024
    for (let i = 0; i < 12; i += 1) near.send(Buffer.alloc(1024 * 1024))
    await settle()
    expect(far.sent.length).toBeLessThan(8)
    expect(near.bufferedAmount).toBeGreaterThan(0)
    far.bufferedAmount = 0
    await vi.waitFor(() => expect(far.sent).toHaveLength(12))
  })
})
