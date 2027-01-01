import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALL_AUTH_SCOPES } from '@superone/shared/environment'
import type { AuthenticatedClient } from '../server/auth-service'
import { loadOrCreateIdentity } from '../server/identity'
import { dispatchRpc } from '../server/rpc-dispatch'
import type { HostRpcContext } from '../server/rpc-context'
import { meshAwayOrigins, meshOfferChains, meshPassedOnSteps, writeMeshGrants } from './delegations'
import { resetMeshOfferNoticesForTests, watchMeshGrants } from './grant-watch'
import { meshRpcPort } from './index'
import { setMeshMemberBlocks } from './local-limits'
import { admittedCapabilityGrants, recordPassedOnSteps, resetPassedOnStepsForTests } from './passed-on-grants'
import { bindMeshClient, dropMeshPeerPaths, recordMeshPeerReport, resetMeshPeerLinksForTests } from './peer-links'
import { rawPublicKeyFromPem } from './sign'
import { addMeshMember, createMesh, installMeshDocument, readMeshDocument } from './store'

const dirs: string[] = []
afterEach(() => {
  resetPassedOnStepsForTests()
  resetMeshPeerLinksForTests()
  resetMeshOfferNoticesForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type Grant = { capability: string; scope?: Record<string, unknown> }

/** A node that grants the desktop in between something, which that desktop passes on to a viewer. */
function mesh(held: Grant[] = [{ capability: 'agent' }]) {
  const [middle, server, viewer, other] = ['middle', 'server', 'viewer', 'other'].map((name) => {
    const home = mkdtempSync(join(tmpdir(), `superone-passed-${name}-`))
    dirs.push(home)
    const identity = loadOrCreateIdentity(home)
    return { name, home, identity, key: identity.publicKeyFingerprint }
  }) as [Member, Member, Member, Member]
  createMesh(middle.home, { name: 'middle', kind: 'desktop' })
  for (const member of [server, viewer, other]) {
    addMeshMember(middle.home, {
      key: member.key, name: member.name, kind: member === server ? 'node' : 'desktop', environmentId: member.identity.environmentId,
      publicKey: Buffer.from(rawPublicKeyFromPem(member.identity.publicKeyPem)).toString('hex'),
    })
  }
  for (const member of [server, viewer, other]) installMeshDocument(member.home, readMeshDocument(middle.home)!)
  expect(writeMeshGrants(server.home, { memberFingerprint: middle.key, grants: held })).toEqual({ ok: true })
  const report = () => recordMeshPeerReport(middle.home, server.key, { offered: ['agent'], granted: ['agent'], chains: meshOfferChains(server.home, middle.key) })
  report()
  const pass = (grants: Grant[], to = viewer) => expect(writeMeshGrants(middle.home, { memberFingerprint: to.key, originMember: server.key, grants })).toEqual({ ok: true })
  const tell = () => recordPassedOnSteps(server.home, middle.key, meshPassedOnSteps(middle.home, server.key))
  const admitted = (member = viewer) => admittedCapabilityGrants(server.home, member.key)
  return { middle, server, viewer, other, report, pass, tell, admitted }
}
type Member = { name: string; home: string; identity: ReturnType<typeof loadOrCreateIdentity>; key: string }

describe('members admitted by what another member passes on', () => {
  it('admits a receiver to the step, and nobody else', () => {
    const { pass, tell, admitted, other } = mesh()
    expect(admitted()).toEqual([])
    pass([{ capability: 'agent' }])
    tell()
    expect(admitted()).toEqual([{ capability: 'agent', scope: null }])
    expect(admitted(other)).toEqual([])
  })

  it('leaves the narrower of what the host grants and what the step says', () => {
    const { pass, tell, admitted, server, middle } = mesh()
    pass([{ capability: 'agent', scope: { harness: ['claude', 'codex'] } }])
    tell()
    expect(writeMeshGrants(server.home, { memberFingerprint: middle.key, grants: [{ capability: 'agent', scope: { harness: ['codex', 'cursor'] } }] })).toEqual({ ok: true })
    expect(admitted()).toEqual([{ capability: 'agent', scope: { harness: 'codex' } }])
  })

  it('admits nothing the host does not grant the member in between', () => {
    const { middle, server, viewer, admitted, pass, tell } = mesh([{ capability: '*' }])
    pass([{ capability: 'agent' }])
    tell()
    expect(admitted()).toEqual([{ capability: 'agent', scope: null }])
    // Everything does not include `access`, whatever a step says.
    const [step] = meshPassedOnSteps(middle.home, server.key)
    recordPassedOnSteps(server.home, middle.key, [{ ...step!, capability: 'access' }])
    expect(admittedCapabilityGrants(server.home, viewer.key)).toEqual([])
  })

  it('refuses a step that is altered, signed by another member, or for this host or its signer', () => {
    const { middle, server, viewer, other, pass, admitted } = mesh()
    pass([{ capability: 'agent' }])
    const [step] = meshPassedOnSteps(middle.home, server.key)
    for (const [from, forged] of [
      [middle.key, { ...step!, to: other.key }],
      [middle.key, { ...step!, sig: step!.sig.slice(0, -4) + 'AAAA' }],
      [middle.key, { ...step!, to: server.key }],
      [middle.key, { ...step!, meshId: 'another' }],
      [other.key, step!],
    ] as const) {
      recordPassedOnSteps(server.home, from, [forged])
      for (const member of [viewer, other, server]) expect(admitted(member)).toEqual([])
    }
    recordPassedOnSteps(server.home, middle.key, 'nonsense')
    expect(admitted()).toEqual([])
  })

  it('tells a receiver whose step ends or narrows, and only then', () => {
    const { server, viewer, middle, pass, tell } = mesh()
    const cut = vi.fn()
    watchMeshGrants(server.home, viewer.key, cut)
    pass([{ capability: 'agent' }])
    tell()
    tell()
    expect(cut).not.toHaveBeenCalled()
    pass([{ capability: 'agent', scope: { harness: 'claude' } }])
    tell()
    expect(cut).toHaveBeenCalledTimes(1)
    // What the host grants the member in between is the other half of it.
    expect(writeMeshGrants(server.home, { memberFingerprint: middle.key, grants: [] })).toEqual({ ok: true })
    expect(cut).toHaveBeenCalledTimes(2)
  })

  it('does not loop when two members pass the host on to each other', () => {
    const { server, middle, other, pass, tell, admitted } = mesh()
    expect(writeMeshGrants(server.home, { memberFingerprint: other.key, grants: [{ capability: 'agent' }] })).toEqual({ ok: true })
    recordMeshPeerReport(other.home, server.key, { offered: ['agent'], granted: ['agent'], chains: meshOfferChains(server.home, other.key) })
    expect(writeMeshGrants(other.home, { memberFingerprint: middle.key, originMember: server.key, grants: [{ capability: 'agent' }] })).toEqual({ ok: true })
    pass([{ capability: 'agent' }], other)
    tell()
    recordPassedOnSteps(server.home, other.key, meshPassedOnSteps(other.home, server.key))
    expect(writeMeshGrants(server.home, { memberFingerprint: middle.key, grants: [] })).toEqual({ ok: true })
    // A step admits only on what the host grants its signer itself, never on another step.
    expect(admitted(other)).toEqual([expect.objectContaining({ capability: 'agent' })])
    expect(admitted(middle).filter((grant) => grant.capability === 'agent')).toEqual([{ capability: 'agent', scope: null }])
  })

  it('applies this host\'s own block on the receiver', () => {
    const { server, viewer, pass, tell, admitted } = mesh()
    pass([{ capability: 'agent' }])
    tell()
    setMeshMemberBlocks(server.home, viewer.key, ['agent'])
    expect(admitted()).toEqual([])
  })

  it('takes steps only from a paired member, and drops them with its connection', async () => {
    const { server, middle, pass, admitted } = mesh()
    pass([{ capability: 'agent' }])
    const port = meshRpcPort(server.home)
    const client = { clientSessionId: 'pairing', scopes: [...ALL_AUTH_SCOPES], meshFingerprint: middle.key } as AuthenticatedClient
    const offer = (caller: AuthenticatedClient) => dispatchRpc('mesh.offers', { offered: [], granted: [], chains: [], passedOn: meshPassedOnSteps(middle.home, server.key) }, {
      client: caller, hooks: { experimentalMeshEnabled: () => true }, mesh: port,
    } as HostRpcContext)
    await offer({ ...client, mesh: true })
    expect(admitted()).toEqual([])
    bindMeshClient(server.home, client.clientSessionId, middle.key)
    await offer(client)
    expect(admitted()).toEqual([{ capability: 'agent', scope: null }])
    port.unbind(client.clientSessionId)
    expect(admitted()).toEqual([])
  })

  it('names an origin as away only while its link is closed', () => {
    const { middle, server, viewer, pass, report } = mesh()
    pass([{ capability: 'agent' }])
    expect(meshAwayOrigins(middle.home, viewer.key)).toEqual([])
    dropMeshPeerPaths(middle.home, server.key)
    expect(meshAwayOrigins(middle.home, viewer.key)).toEqual([server.key])
    report()
    expect(meshAwayOrigins(middle.home, viewer.key)).toEqual([])
    pass([])
    dropMeshPeerPaths(middle.home, server.key)
    expect(meshAwayOrigins(middle.home, viewer.key)).toEqual([])
  })
})
