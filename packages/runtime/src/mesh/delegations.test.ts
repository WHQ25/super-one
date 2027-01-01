import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ALL_AUTH_SCOPES } from '@superone/shared/environment'
import type { MeshDelegation } from '@superone/shared/mesh/roster'
import type { AuthenticatedClient } from '../server/auth-service'
import { createConnectionRpc } from '../server/connection-rpc'
import { loadOrCreateIdentity } from '../server/identity'
import { dispatchRpc } from '../server/rpc-dispatch'
import type { HostRpcContext } from '../server/rpc-context'
import { meshOfferChains, writeMeshGrants } from './delegations'
import { resetMeshOfferNoticesForTests, watchMeshGrants, watchMeshOffers, watchMeshSteps } from './grant-watch'
import { listCapabilityGrants, listPassedOnGrants } from './grants'
import { meshRpcPort } from './index'
import { setMeshMemberBlocks } from './local-limits'
import {
  bindMeshClient,
  dropMeshPeerPaths,
  meshHeldPaths,
  recordMeshPeerReport,
  resetMeshPeerLinksForTests,
  signMeshBind,
  unbindMeshClient,
  verifiedPaths,
} from './peer-links'
import { rawPublicKeyFromPem, signMeshRecord } from './sign'
import { addMeshMember, createMesh, installMeshDocument, readMeshDocument } from './store'

const dirs: string[] = []
afterEach(() => {
  resetMeshPeerLinksForTests()
  resetMeshOfferNoticesForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** One mesh across real node homes: the first name creates it, every home holds the same roster. */
function mesh<const Names extends readonly string[]>(...names: Names) {
  const homes = names.map((name) => {
    const home = mkdtempSync(join(tmpdir(), `superone-delegation-${name}-`))
    dirs.push(home)
    return { name, home, identity: loadOrCreateIdentity(home), key: loadOrCreateIdentity(home).publicKeyFingerprint }
  })
  const [owner, ...rest] = homes
  createMesh(owner!.home, { name: owner!.name })
  for (const member of rest) {
    addMeshMember(owner!.home, {
      key: member.key,
      publicKey: Buffer.from(rawPublicKeyFromPem(member.identity.publicKeyPem)).toString('hex'),
      environmentId: member.identity.environmentId,
      name: member.name,
      kind: 'node',
    })
  }
  for (const member of rest) installMeshDocument(member.home, readMeshDocument(owner!.home)!)
  return Object.fromEntries(homes.map((member) => [member.name, member])) as { [K in Names[number]]: (typeof homes)[number] }
}

type Member = ReturnType<typeof mesh>[string]

/** `from` tells `to` what it offers it, as one direction of a `mesh.offers` exchange. */
function report(from: Member, to: Member) {
  return recordMeshPeerReport(to.home, from.key, { offered: ['agent', 'browser'], granted: [], chains: meshOfferChains(from.home, to.key) })
}

describe('passing a capability on with signed steps', () => {
  it('signs and stores a step with each grant, and offers it as a chain', () => {
    const { provider, middle } = mesh('provider', 'middle')
    expect(writeMeshGrants(provider.home, { memberFingerprint: middle.key, grants: [{ capability: 'agent', scope: { harness: ['codex', 'claude'] } }] }))
      .toEqual({ ok: true })
    const stored = listCapabilityGrants(provider.home, middle.key)[0]!.delegation
    expect(stored).toMatchObject({
      typ: 'delegation', from: provider.key, to: middle.key, issuer: provider.key, capability: 'agent', scope: { harness: ['codex', 'claude'] },
    })
    // The offer carries the stored step, not a new signature.
    expect(meshOfferChains(provider.home, middle.key)).toEqual([[stored]])

    expect(report(provider, middle).held).toEqual([{
      origin: provider.key, capability: 'agent', scope: { harness: ['claude', 'codex'] }, path: [provider.key, middle.key], chain: [stored],
    }])
  })

  it('passes on only what it holds, and the receiver verifies every step', () => {
    const { provider, middle, consumer } = mesh('provider', 'middle', 'consumer')
    writeMeshGrants(provider.home, { memberFingerprint: middle.key, grants: [{ capability: 'agent', scope: { harness: ['codex', 'claude'] } }] })
    const onward = (grants: Array<{ capability: string; scope?: Record<string, unknown> }>) =>
      writeMeshGrants(middle.home, { memberFingerprint: consumer.key, originMember: provider.key, grants })

    // Before the provider's chain arrives the middle member holds nothing to pass on.
    expect(onward([{ capability: 'agent', scope: { harness: 'codex' } }])).toEqual({ ok: false, reason: 'not_held' })
    report(provider, middle)
    expect(onward([{ capability: 'agent' }])).toEqual({ ok: false, reason: 'not_held' })
    expect(onward([{ capability: 'agent', scope: { harness: 'gemini' } }])).toEqual({ ok: false, reason: 'not_held' })
    expect(onward([{ capability: 'browser' }])).toEqual({ ok: false, reason: 'not_held' })
    expect(onward([{ capability: 'agent', scope: { harness: 'codex' } }])).toEqual({ ok: true })
    expect(listPassedOnGrants(middle.home, consumer.key)[0]!.delegation).toMatchObject({ from: middle.key, to: consumer.key, scope: { harness: 'codex' } })

    const chains = meshOfferChains(middle.home, consumer.key)
    expect(chains).toHaveLength(1)
    expect(chains[0]!.map((step) => [step.from, step.to])).toEqual([[provider.key, middle.key], [middle.key, consumer.key]])
    expect(report(middle, consumer).held).toEqual([expect.objectContaining({
      origin: provider.key, capability: 'agent', scope: { harness: 'codex' }, path: [provider.key, middle.key, consumer.key],
    })])

    // A step the provider did not sign, a widened step, and a chain through the receiver are all ignored.
    const [first, last] = chains[0] as [MeshDelegation, MeshDelegation]
    const invented = signMeshRecord(middle.identity.privateKeyPem, { ...first, sig: undefined, scope: null })
    const widened = signMeshRecord(middle.identity.privateKeyPem, { ...last, sig: undefined, scope: null })
    const through = signMeshRecord(consumer.identity.privateKeyPem, {
      typ: 'delegation' as const, meshId: first.meshId, issuer: consumer.key, issuedAt: 1, from: consumer.key, to: middle.key, capability: 'agent', scope: null,
    })
    const offered = (chain: MeshDelegation[]) => recordMeshPeerReport(consumer.home, middle.key, { chains: [chain] }).held
    expect(offered([invented, last])).toEqual([])
    expect(offered([first, widened])).toEqual([])
    expect(offered([through, last])).toEqual([])
    // A chain offered by a member that did not sign its last step.
    expect(recordMeshPeerReport(consumer.home, provider.key, { chains: [chains[0]] }).held).toEqual([])
    expect(offered(chains[0]!)).toHaveLength(1)
  })

  it('passes a named capability on from "everything", and `access` only by name', () => {
    const { provider, middle, consumer } = mesh('provider', 'middle', 'consumer')
    writeMeshGrants(provider.home, { memberFingerprint: middle.key, grants: [{ capability: '*' }] })
    report(provider, middle)
    const onward = (capability: string) =>
      writeMeshGrants(middle.home, { memberFingerprint: consumer.key, originMember: provider.key, grants: [{ capability }] })
    expect(onward('access')).toEqual({ ok: false, reason: 'not_held' })
    expect(onward('agent')).toEqual({ ok: true })
    expect(report(middle, consumer).held).toEqual([expect.objectContaining({ origin: provider.key, capability: 'agent', scope: null })])
  })

  it('withdraws what is behind a step that is narrowed, removed, or blocked on the device', () => {
    const { provider, middle, consumer } = mesh('provider', 'middle', 'consumer')
    const give = (scope: Record<string, unknown> | null) =>
      writeMeshGrants(provider.home, { memberFingerprint: middle.key, grants: scope === undefined ? [] : [{ capability: 'agent', scope }] })
    give({ harness: ['codex', 'claude'] })
    report(provider, middle)
    writeMeshGrants(middle.home, { memberFingerprint: consumer.key, originMember: provider.key, grants: [{ capability: 'agent', scope: { harness: 'codex' } }] })
    const revoked: string[] = []
    const changes: Array<string | undefined> = []
    const closed: string[] = []
    watchMeshSteps(middle.home, consumer.key, (_origin, reason) => revoked.push(reason))
    watchMeshGrants(middle.home, consumer.key, (reason) => closed.push(reason))
    watchMeshOffers(middle.home, (except) => changes.push(except))
    // Changes that follow one another in a moment are told together; each step here is told by itself.
    resetMeshOfferNoticesForTests()

    // The same report again changes nothing.
    report(provider, middle)
    expect(changes).toEqual([])

    // The provider narrows below the step: the consumer's streams end and the step is no longer offered.
    give({ harness: 'claude' })
    resetMeshOfferNoticesForTests()
    report(provider, middle)
    expect(revoked).toEqual(['grant revoked'])
    expect(changes).toEqual([provider.key])
    expect(meshOfferChains(middle.home, consumer.key)).toEqual([])

    // Widened again, the stored step is offered again without being rewritten.
    give({ harness: ['codex', 'claude'] })
    report(provider, middle)
    expect(meshOfferChains(middle.home, consumer.key)).toHaveLength(1)
    expect(revoked).toHaveLength(1)

    // The device's own block on the consumer covers the passed-on step.
    setMeshMemberBlocks(middle.home, consumer.key, ['agent'])
    expect(meshOfferChains(middle.home, consumer.key)).toEqual([])
    expect(revoked).toEqual(['grant revoked', 'limited on this device'])
    setMeshMemberBlocks(middle.home, consumer.key, [])
    expect(meshOfferChains(middle.home, consumer.key)).toHaveLength(1)

    // The link to the provider closes: the step is no longer offered, and no stream is ended for it.
    dropMeshPeerPaths(middle.home, provider.key)
    expect(meshHeldPaths(middle.home)).toEqual([])
    expect(meshOfferChains(middle.home, consumer.key)).toEqual([])
    expect(revoked).toHaveLength(2)
    // Back with the same chain, nothing was withdrawn.
    report(provider, middle)
    expect(meshOfferChains(middle.home, consumer.key)).toHaveLength(1)
    expect(revoked).toHaveLength(2)

    // The provider removes the step while the link is down: the consumer is cut off when it reports again.
    dropMeshPeerPaths(middle.home, provider.key)
    writeMeshGrants(provider.home, { memberFingerprint: middle.key, grants: [] })
    report(provider, middle)
    expect(meshOfferChains(middle.home, consumer.key)).toEqual([])
    expect(revoked).toEqual(['grant revoked', 'limited on this device', 'grant revoked'])
    // Only the device's own block ended the consumer's connection; a withdrawn step ends what it reached.
    expect(closed).toEqual(['limited on this device'])
  })

  it('drops what a member passed when its bound client session closes, unless a newer one is bound', () => {
    const { provider, middle } = mesh('provider', 'middle')
    writeMeshGrants(provider.home, { memberFingerprint: middle.key, grants: [{ capability: 'agent' }] })
    bindMeshClient(middle.home, 'session-1', provider.key)
    report(provider, middle)
    bindMeshClient(middle.home, 'session-2', provider.key)
    unbindMeshClient(middle.home, 'session-1')
    expect(meshHeldPaths(middle.home)).toHaveLength(1)
    unbindMeshClient(middle.home, 'session-2')
    expect(meshHeldPaths(middle.home)).toEqual([])
  })

  it('exchanges chains both ways over mesh.offers', async () => {
    const { provider, middle } = mesh('provider', 'middle')
    writeMeshGrants(provider.home, { memberFingerprint: middle.key, grants: [{ capability: 'agent' }] })
    writeMeshGrants(middle.home, { memberFingerprint: provider.key, grants: [{ capability: 'browser' }] })
    const client: AuthenticatedClient = { clientSessionId: 'paired-1', scopes: [...ALL_AUTH_SCOPES], devicePublicKeyFingerprint: 'device', devicePublicKeyPem: 'pem' }
    const ctx = { client, hooks: { experimentalMeshEnabled: () => true }, mesh: meshRpcPort(middle.home) } as HostRpcContext
    const proof = signMeshBind(provider.identity.privateKeyPem, { member: provider.key, host: middle.key, client: client.clientSessionId })
    await dispatchRpc('mesh.bind', { proof }, ctx)

    const reply = await dispatchRpc('mesh.offers', { offered: ['agent'], granted: ['agent'], chains: meshOfferChains(provider.home, middle.key) }, ctx)
    expect(reply.error).toBeUndefined()
    const result = reply.result as { accepted: number; host: { chains: MeshDelegation[][] } }
    expect(result.accepted).toBe(1)
    expect(meshHeldPaths(middle.home)).toEqual([expect.objectContaining({ origin: provider.key, capability: 'agent' })])
    // The reply is what the middle member offers the provider, which the provider verifies in turn:
    // the grant, and `access` from the provider's role as the mesh owner.
    expect(recordMeshPeerReport(provider.home, middle.key, { chains: result.host.chains }).held.map((path) => [path.origin, path.capability]))
      .toEqual([[middle.key, 'browser'], [middle.key, 'access']])
  })

  it('tells a member what another member holds through it, as the grants stand now', async () => {
    const { provider, middle, consumer } = mesh('provider', 'middle', 'consumer')
    writeMeshGrants(provider.home, { memberFingerprint: middle.key, grants: [{ capability: 'agent' }] })
    report(provider, middle)
    writeMeshGrants(middle.home, { memberFingerprint: consumer.key, originMember: provider.key, grants: [{ capability: 'agent' }] })
    const ask = async (client: Partial<AuthenticatedClient>) => dispatchRpc('mesh.chainsFor', { member: consumer.key }, {
      client: { clientSessionId: 'c', scopes: [...ALL_AUTH_SCOPES], devicePublicKeyFingerprint: 'device', devicePublicKeyPem: 'pem', ...client },
      hooks: { experimentalMeshEnabled: () => true }, mesh: meshRpcPort(middle.home),
    } as HostRpcContext)
    const held = async () => verifiedPaths(provider.home, middle.key, ((await ask({})).result as { chains: unknown }).chains, consumer.key)
    expect(await held()).toMatchObject([{ origin: provider.key, capability: 'agent', path: [provider.key, middle.key, consumer.key] }])
    // A chain for one member is none for another.
    expect(verifiedPaths(provider.home, middle.key, ((await ask({})).result as { chains: unknown }).chains)).toEqual([])

    writeMeshGrants(middle.home, { memberFingerprint: consumer.key, originMember: provider.key, grants: [] })
    expect(await held()).toEqual([])
    // Only a member this host lets use `agent` may ask.
    expect((await ask({ mesh: true, meshFingerprint: consumer.key })).error).toMatchObject({ code: 'forbidden' })
  })

  it('tells a bound paired client when its offers change, and drops its paths when the connection closes', () => {
    const { provider, middle, consumer } = mesh('provider', 'middle', 'consumer')
    writeMeshGrants(provider.home, { memberFingerprint: middle.key, grants: [{ capability: 'agent' }] })
    const pushed: unknown[] = []
    // The provider dialed the middle member over its pairing and bound its member key.
    const client: AuthenticatedClient = {
      clientSessionId: 'paired-1', scopes: [...ALL_AUTH_SCOPES], devicePublicKeyFingerprint: 'device', devicePublicKeyPem: 'pem', meshFingerprint: provider.key,
    }
    bindMeshClient(middle.home, client.clientSessionId, provider.key)
    const connection = createConnectionRpc({
      identity: { environmentId: 'env-middle', aliases: [] },
      client,
      wire: {
        reply() {},
        push: (message) => { pushed.push(message) },
        startFraming() {},
        tunnel() {},
        read: () => undefined,
        flow: { congested: () => false, onDrain: () => () => {}, budgetBytes: 1024 },
        close() {},
      },
      route: 'lan',
      surface: 'desktop',
      context: { hooks: { experimentalMeshEnabled: () => true }, mesh: meshRpcPort(middle.home) } as never,
      dispatch: dispatchRpc,
      isRevoked: () => false,
      close() {},
    })

    // Its own report changes what the middle member holds, not what it is offered.
    resetMeshOfferNoticesForTests()
    report(provider, middle)
    expect(pushed).toEqual([])
    // A grant to another member may change what this one is offered.
    resetMeshOfferNoticesForTests()
    writeMeshGrants(middle.home, { memberFingerprint: consumer.key, originMember: provider.key, grants: [{ capability: 'agent' }] })
    expect(pushed).toEqual([{ type: 'client', event: { type: 'mesh_offers_changed' } }])

    connection.dispose()
    expect(meshHeldPaths(middle.home)).toEqual([])
    writeMeshGrants(middle.home, { memberFingerprint: consumer.key, grants: [{ capability: 'browser' }] })
    expect(pushed).toHaveLength(1)
  })
})
