import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPhoneDirectCalls, type PhoneCall, type PhoneDialedLink, type PhoneMeshProvider } from './mesh-direct-calls'

const MESH = 'mesh-1'
const D = { key: 'd'.repeat(64), publicKey: 'pub-d', environmentId: 'env-D' }
const DESKTOP = { key: 'a'.repeat(64), publicKey: 'pub-a', environmentId: 'env-A' }
const PHONE = 'f'.repeat(64)

const coded = (code: string, details?: Record<string, unknown>) => Object.assign(new Error(code), { code, ...(details ? { details } : {}) })
const step = (from: string, to: string, capability = 'agent') => ({ typ: 'delegation', meshId: MESH, from, to, capability, scope: null })
/** Let what a call started behind it finish. */
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve() }

/**
 * A phone on desktop A, which passes it D's sessions. `transport` is how the
 * phone reaches A; `chainLegs` what A says of its own route to D.
 */
function phone(options: {
  transport?: 'relay' | 'lan'
  chainLegs?: number
  meshId?: string | null
  members?: unknown[]
  chains?: unknown[]
  provider?: (method: string) => unknown
  desktop?: (method: string) => unknown
  dial?: () => Promise<void>
} = {}) {
  let clock = 1_000_000
  const asked: string[] = []
  const served: string[] = []
  const dialed: PhoneMeshProvider[] = []
  const links: Array<PhoneDialedLink & { closed: boolean; lost: boolean }> = []
  const answer = (value: unknown) => { if (value instanceof Error) throw value; return value }
  const direct = createPhoneDirectCalls({
    meshId: async () => options.meshId === undefined ? MESH : options.meshId,
    active: {
      rpc: (async (method: string) => {
        asked.push(method)
        if (method === 'mesh.roster') return { inMesh: true, meshId: MESH, members: options.members ?? [DESKTOP, { ...D, routes: [{ url: 'wss://relay.d' }] }] }
        if (method === 'mesh.offers') return { host: { chains: options.chains ?? [[step(D.key, DESKTOP.key), step(DESKTOP.key, PHONE)]] } }
        if (method === 'mesh.vouch') return { voucher: { stampedAt: clock }, countersigns: [], relayLegs: options.chainLegs ?? 0 }
        return answer(options.desktop?.(method) ?? 'through the desktop')
      }) as PhoneDialedLink['rpc'],
      relayLegs: () => (options.transport ?? 'relay') === 'relay' ? 1 : 0,
      environmentId: () => DESKTOP.environmentId,
    },
    dial: async (meshId, provider) => {
      expect(meshId).toBe(MESH)
      dialed.push(provider)
      await options.dial?.()
      const link = {
        closed: false,
        lost: false,
        rpc: (async (method: string) => {
          served.push(method)
          return answer(options.provider?.(method) ?? (method === 'mesh.chain' ? { remainingMs: 30_000 } : 'from the provider'))
        }) as PhoneDialedLink['rpc'],
        relayLegs: () => 1,
        open: () => !link.closed && !link.lost,
        close: () => { link.closed = true },
      }
      links.push(link)
      return link
    },
    keyOf: (publicKey) => publicKey === D.publicKey ? D.key : publicKey === DESKTOP.publicKey ? DESKTOP.key : null,
    now: () => clock,
  })
  const call = (method: string, environmentId: string | null = D.environmentId, payload: unknown = {}) => {
    const sent: PhoneCall = { method, payload, options: environmentId ? { environmentId } : {} }
    return direct.route(sent, async () => answer(options.desktop?.(method) ?? 'through the desktop'))
  }
  return { direct, call, asked, served, dialed, links, tick: (ms: number) => { clock += ms } }
}

afterEach(() => { vi.useRealTimers() })

describe('reads a phone sends to a provider itself', () => {
  it('go through the desktop until the chain is served, then to the provider on the phone\'s own connection', async () => {
    const { call, asked, served, dialed } = phone()
    // The first read asks the desktop for its chains behind it; the second finds them and asks for the voucher.
    expect(await call('session.list')).toBe('through the desktop')
    await settle()
    expect(await call('session.list')).toBe('through the desktop')
    await settle()
    expect(asked).toEqual(['mesh.roster', 'mesh.offers', 'mesh.vouch'])
    expect(dialed).toEqual([{ ...D, relayUrl: 'wss://relay.d' }])
    expect(served).toEqual(['mesh.chain'])
    expect(await call('session.list')).toBe('from the provider')
    expect(await call('session.get', D.environmentId, { sessionId: 's1' })).toBe('from the provider')
    expect(served).toEqual(['mesh.chain', 'session.list', 'session.get'])
  })

  it('leave with the desktop what changes state, what it streams, and its own environment', async () => {
    const { call, served, asked } = phone()
    await call('session.list')
    await settle()
    await call('session.list')
    await settle()
    const before = served.length
    expect(await call('session.create', D.environmentId, { projectPath: '/p' })).toBe('through the desktop')
    expect(await call('session.unsubscribeDetail', D.environmentId, { sessionId: 's1', subscriptionId: 'x' })).toBe('through the desktop')
    expect(await call('topic.unsubscribe', D.environmentId, { subscriptionId: 'x' })).toBe('through the desktop')
    expect(await call('session.list', DESKTOP.environmentId)).toBe('through the desktop')
    expect(await call('session.list', null)).toBe('through the desktop')
    expect(await call('session.list', 'env-other')).toBe('through the desktop')
    expect(served.length).toBe(before)
    expect(asked.filter((method) => method === 'mesh.offers')).toHaveLength(1)
  })

  it('stay with the desktop while the route through it crosses no relay, and go direct when a member behind it reports one', async () => {
    const near = phone({ transport: 'lan' })
    await near.call('session.list')
    await settle()
    await near.call('session.list')
    await settle()
    expect(near.asked).toContain('mesh.vouch')
    expect(near.dialed).toEqual([])
    expect(await near.call('session.list')).toBe('through the desktop')

    const far = phone({ transport: 'lan', chainLegs: 1 })
    await far.call('session.list')
    await settle()
    await far.call('session.list')
    await settle()
    expect(await far.call('session.list')).toBe('from the provider')
  })

  it('ask nothing with the mesh off, and dial no member whose entry names a key that is not its own', async () => {
    const off = phone({ meshId: null })
    await off.call('session.list')
    await settle()
    await off.call('session.list')
    await settle()
    expect(off.asked).toEqual([])
    expect(off.dialed).toEqual([])

    // The entry of D carries another member's public key: nothing is dialed for it.
    const forged = phone({ members: [DESKTOP, { ...D, publicKey: DESKTOP.publicKey }] })
    await forged.call('session.list')
    await settle()
    expect(await forged.call('session.list')).toBe('through the desktop')
    await settle()
    expect(forged.asked).toEqual(['mesh.roster', 'mesh.offers'])
    expect(forged.dialed).toEqual([])

    // What the desktop grants of its own is one step: there is no provider behind it to call.
    const own = phone({ chains: [[step(DESKTOP.key, PHONE)]] })
    await own.call('session.list')
    await settle()
    await own.call('session.list')
    await settle()
    expect(own.asked).toEqual(['mesh.roster', 'mesh.offers'])

    // A chain for another capability serves no session read.
    const other = phone({ chains: [[step(D.key, DESKTOP.key, 'browser'), step(DESKTOP.key, PHONE, 'browser')]] })
    await other.call('session.list')
    await settle()
    await other.call('session.list')
    await settle()
    expect(other.dialed).toEqual([])
  })

  it('send the read through the desktop when the provider does not serve it, and dial again after the connection is lost', async () => {
    let refuse = true
    const { call, served, links, dialed, tick } = phone({ provider: (method) => method === 'mesh.chain' ? { remainingMs: 30_000 } : refuse ? coded('unavailable') : 'from the provider' })
    await call('session.list')
    await settle()
    await call('session.list')
    await settle()
    expect(await call('session.list')).toBe('through the desktop')
    // The direct route is left alone for a while.
    const before = served.length
    expect(await call('session.list')).toBe('through the desktop')
    expect(served.length).toBe(before)
    refuse = false
    links[0]!.lost = true
    tick(30_000)
    await call('session.list')
    await settle()
    expect(dialed).toHaveLength(2)
    expect(await call('session.list')).toBe('from the provider')
  })

  it('stay with the desktop when the provider cannot be dialed, and ask and dial less often each time', async () => {
    const { call, dialed, asked, tick } = phone({ dial: () => Promise.reject(new Error('offline')) })
    const read = async () => { const answer = await call('session.list'); await settle(); return answer }
    const vouchers = () => asked.filter((method) => method === 'mesh.vouch').length
    await read()
    await read()
    expect(dialed).toHaveLength(1)
    expect(await read()).toBe('through the desktop')
    // Nothing is asked of the chain while the member is left alone: again after a minute, then two.
    tick(30_000)
    await read()
    expect([dialed.length, vouchers()]).toEqual([1, 1])
    tick(30_000)
    await read()
    expect([dialed.length, vouchers()]).toEqual([2, 2])
    tick(60_000)
    await read()
    expect([dialed.length, vouchers()]).toEqual([2, 2])
    tick(60_000)
    expect(await read()).toBe('through the desktop')
    expect([dialed.length, vouchers()]).toEqual([3, 3])
  })

  it('keep the direct route when the caller gives a read up', async () => {
    const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' })
    let abort = true
    const { call, served } = phone({ provider: (method) => method === 'mesh.chain' ? { remainingMs: 30_000 } : abort ? aborted : 'from the provider' })
    await call('session.list')
    await settle()
    await call('session.list')
    await settle()
    await expect(call('session.list')).rejects.toBe(aborted)
    abort = false
    expect(await call('session.list')).toBe('from the provider')
    expect(served.filter((method) => method === 'session.list')).toHaveLength(2)
  })

  it('close the connection to a provider no read used for a while, and every one when stopped', async () => {
    vi.useFakeTimers()
    const idle = phone()
    await idle.call('session.list')
    await settle()
    await idle.call('session.list')
    await settle()
    expect(idle.links).toHaveLength(1)
    idle.tick(2 * 60_000)
    vi.advanceTimersByTime(2 * 60_000)
    expect(idle.links[0]!.closed).toBe(true)

    const stopped = phone()
    await stopped.call('session.list')
    await settle()
    await stopped.call('session.list')
    await settle()
    stopped.direct.stop()
    expect(stopped.links[0]!.closed).toBe(true)
    expect(await stopped.call('session.list')).toBe('through the desktop')
  })
})
