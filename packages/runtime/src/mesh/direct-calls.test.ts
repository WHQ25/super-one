import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MeshDelegation, MeshHeldPath } from '@superone/shared/mesh/roster'
import { loadOrCreateIdentity } from '../server/identity'
import { createMeshDirectCalls } from './direct-calls'
import type { MemberLink } from './member-router'
import { rawPublicKeyFromPem } from './sign'
import { addMeshMember, createMesh } from './store'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const coded = (code: string, details?: Record<string, unknown>) => Object.assign(new Error(code), { code, ...(details ? { details } : {}) })

/** A link that records what is called over it and answers from `answer`. */
function link(name: string, relayLegs: number, answer: (method: string) => unknown) {
  const calls: string[] = []
  const made: MemberLink = {
    environmentId: name,
    relayLegs,
    client: {
      rpc: (async (method: string) => {
        calls.push(method)
        const value = answer(method)
        if (value instanceof Error) throw value
        return value
      }) as MemberLink['client']['rpc'],
      subscribeDetail: () => Promise.reject(new Error('unused')),
      unsubscribeDetail: async () => {},
    },
    follow: () => Promise.reject(new Error('unused')),
  }
  return { link: made, calls }
}

/** This host (A) holds D's capability through B. Nothing here is verified: the provider and the members do that. */
function holding(options: { throughLegs?: number; chainLegs?: number; directLegs?: number; remainingMs?: number; answerMs?: number; provider?: (method: string) => unknown; chain?: (method: string) => unknown } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'superone-direct-'))
  dirs.push(home)
  createMesh(home, { name: 'A' })
  const other = mkdtempSync(join(tmpdir(), 'superone-direct-D-'))
  dirs.push(other)
  const identity = loadOrCreateIdentity(other)
  addMeshMember(home, { key: identity.publicKeyFingerprint, publicKey: Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex'), environmentId: 'env-D', name: 'D', kind: 'node' })
  const step = (from: string, to: string) => ({ typ: 'delegation', from, to, capability: 'agent', scope: null }) as unknown as MeshDelegation
  const held: MeshHeldPath = {
    origin: identity.publicKeyFingerprint, capability: 'agent', scope: null,
    path: [identity.publicKeyFingerprint, 'b', 'a'], chain: [step(identity.publicKeyFingerprint, 'b'), step('b', 'a')],
  }
  let clock = 1_000_000
  const through = link('env-B', options.throughLegs ?? 1, (method) => method === 'mesh.vouch'
    ? { voucher: { stamped: clock }, countersigns: [], relayLegs: options.chainLegs ?? 0 }
    : options.chain?.(method) ?? 'through the chain')
  const provider = link('env-D', options.directLegs ?? 0, (method) => options.provider?.(method)
    ?? (method === 'mesh.chain' ? { remainingMs: options.remainingMs ?? 30_000 } : 'from the provider'))
  const reach = vi.fn(async (environmentId: string) => {
    if (environmentId !== 'env-D') throw coded('unavailable')
    return provider.link
  })
  const direct = createMeshDirectCalls({ nodeHome: home, enabled: () => true, reach, now: () => clock, retryMs: 30_000, ...(options.answerMs ? { answerMs: options.answerMs } : {}) })
  const read = () => direct.linkFor(held, through.link).client.rpc('session.list', {})
  /** Let the voucher and the presentation that a call started finish. */
  const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() }
  return { direct, held, through, provider, reach, read, settle, tick: (ms: number) => { clock += ms } }
}

describe('reads sent to the provider itself', () => {
  it('go through the chain until the chain is presented, then to the provider, with a newer voucher every 10 s of use', async () => {
    const { through, provider, read, settle, tick } = holding()
    expect(await read()).toBe('through the chain')
    await settle()
    expect(through.calls).toEqual(['mesh.vouch', 'session.list'])
    expect(provider.calls).toEqual(['mesh.chain'])
    expect(await read()).toBe('from the provider')
    // In use and under 10 s old: nothing is asked again.
    tick(9_000)
    expect(await read()).toBe('from the provider')
    await settle()
    expect(through.calls.filter((method) => method === 'mesh.vouch')).toHaveLength(1)
    // At 10 s a newer voucher is asked for and presented, while calls go on.
    tick(1_000)
    expect(await read()).toBe('from the provider')
    await settle()
    expect(through.calls.filter((method) => method === 'mesh.vouch')).toHaveLength(2)
    expect(provider.calls.filter((method) => method === 'mesh.chain')).toHaveLength(2)
    // Left unused past the lease, the next read goes through the chain and presents again.
    tick(29_000)
    expect(await read()).toBe('through the chain')
    await settle()
    expect(await read()).toBe('from the provider')
  })

  it('stay with the chain while that route crosses no relay, and look again later', async () => {
    const { through, provider, reach, read, settle, tick } = holding({ throughLegs: 0, chainLegs: 0 })
    expect(await read()).toBe('through the chain')
    await settle()
    expect(await read()).toBe('through the chain')
    await settle()
    // The voucher told the route; the provider was not dialed for it, and it is not asked again at once.
    expect(through.calls.filter((method) => method === 'mesh.vouch')).toHaveLength(1)
    expect(reach).not.toHaveBeenCalled()
    expect(provider.calls).toEqual([])
    tick(30_000)
    await read()
    await settle()
    expect(through.calls.filter((method) => method === 'mesh.vouch')).toHaveLength(2)
  })

  it('count a relay leg a member further along reports, and stay with the chain when the provider is two relay legs away', async () => {
    const far = holding({ throughLegs: 0, chainLegs: 1 })
    await far.read()
    await far.settle()
    expect(await far.read()).toBe('from the provider')
    const relayed = holding({ throughLegs: 1, directLegs: 2 })
    await relayed.read()
    await relayed.settle()
    expect(await relayed.read()).toBe('through the chain')
    expect(relayed.provider.calls).toEqual([])
  })

  it('fall back to the chain when the provider does not serve the call, and leave its own answer about the thing asked for alone', async () => {
    for (const failure of [coded('forbidden', { reason: 'not_granted' }), coded('unavailable'), coded('not_found', { unsupported: true }), new Error('socket closed')]) {
      const { through, read, settle } = holding({ provider: (method) => method === 'mesh.chain' ? { remainingMs: 30_000 } : failure })
      await read()
      await settle()
      const before = through.calls.length
      // The same read is answered through the chain, and the direct route is left alone for a while.
      expect(await read()).toBe('through the chain')
      expect(await read()).toBe('through the chain')
      await settle()
      expect(through.calls.slice(before)).toEqual(['session.list', 'session.list'])
    }
    for (const failure of [coded('not_found'), coded('invalid_argument')]) {
      const { through, read, settle } = holding({ provider: (method) => method === 'mesh.chain' ? { remainingMs: 30_000 } : failure })
      await read()
      await settle()
      const before = through.calls.length
      await expect(read()).rejects.toBe(failure)
      expect(through.calls.slice(before)).toEqual([])
    }
  })

  it('keep the direct route when the chain refuses the same read: the refusal was about the call', async () => {
    const outOfScope = coded('forbidden', { reason: 'not_granted' })
    const { through, direct, held, settle } = holding({
      provider: (method) => method === 'mesh.chain' ? { remainingMs: 30_000 } : method === 'session.get' ? outOfScope : 'from the provider',
      chain: (method) => method === 'session.get' ? outOfScope : undefined,
    })
    const call = (method: string) => direct.linkFor(held, through.link).client.rpc(method, {})
    await call('session.list')
    await settle()
    // Both refuse it, and the next read still goes to the provider.
    await expect(call('session.get')).rejects.toBe(outOfScope)
    expect(await call('session.list')).toBe('from the provider')
    // The chain serves what the provider refused: the provider no longer serves the chain, so the route is left alone.
    const refused = holding({ provider: (method) => method === 'mesh.chain' ? { remainingMs: 30_000 } : outOfScope })
    await refused.read()
    await refused.settle()
    expect(await refused.read()).toBe('through the chain')
    const before = refused.provider.calls.length
    expect(await refused.read()).toBe('through the chain')
    expect(refused.provider.calls.length).toBe(before)
  })

  it('reach the other methods of a link whose client is an object of a class', async () => {
    class Client {
      private readonly name = 'through'
      rpc = (async (method: string) => method === 'mesh.vouch' ? { voucher: {}, countersigns: [], relayLegs: 0 } : this.name) as MemberLink['client']['rpc']
      subscribeDetail(): Promise<never> { return Promise.reject(new Error(`${this.name}: no streams`)) }
      async unsubscribeDetail(): Promise<void> {}
      onControlLost(): () => void { return () => { void this.name } }
    }
    const { direct, held, settle } = holding()
    const followed: unknown[] = []
    const through: MemberLink = { environmentId: 'env-B', relayLegs: 1, client: new Client(), follow: async (input) => { followed.push(input); return { close() {}, update: async () => {} } } }
    await direct.linkFor(held, through).client.rpc('session.list', {})
    await settle()
    const link = direct.linkFor(held, through)
    expect(link).not.toBe(through)
    expect(await link.client.rpc('session.list', {})).toBe('from the provider')
    await expect(link.client.subscribeDetail({ sessionId: 's', detailRef: 'd', subscriptionId: 'x' }, () => {})).rejects.toThrow('through: no streams')
    await link.client.unsubscribeDetail({ sessionId: 's', subscriptionId: 'x' })
    expect(typeof link.client.onControlLost!(() => {})).toBe('function')
    await link.follow({ topics: [] } as never, {} as never)
    expect(followed).toHaveLength(1)
  })

  it('are not held up by a provider that went quiet: the read goes through the chain after a short wait', async () => {
    const { through, read, settle } = holding({ answerMs: 20, provider: (method) => method === 'mesh.chain' ? { remainingMs: 30_000 } : new Promise(() => {}) })
    await read()
    await settle()
    const before = through.calls.length
    expect(await read()).toBe('through the chain')
    expect(await read()).toBe('through the chain')
    expect(through.calls.slice(before)).toEqual(['session.list', 'session.list'])
  })

  it('stay with the chain when a member does not vouch, the provider is not reached, or it refuses the chain', async () => {
    const refused = holding({ provider: (method) => method === 'mesh.chain' ? coded('forbidden', { reason: 'withdrawn' }) : 'from the provider' })
    await refused.read()
    await refused.settle()
    expect(await refused.read()).toBe('through the chain')
    expect(refused.provider.calls).toEqual(['mesh.chain'])

    const unreached = holding()
    unreached.reach.mockRejectedValue(coded('unavailable'))
    await unreached.read()
    await unreached.settle()
    expect(await unreached.read()).toBe('through the chain')
  })

  it('send a capability held from the provider itself, or with the mesh off, the way it always went', async () => {
    const { direct, held, through, settle } = holding()
    const own = { ...held, path: held.path.slice(0, 2), chain: held.chain.slice(0, 1) }
    expect(direct.linkFor(own, through.link)).toBe(through.link)
    direct.stop()
    expect(direct.linkFor(held, through.link)).toBe(through.link)
    await settle()
    expect(through.calls).toEqual([])
  })
})
