import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALL_AUTH_SCOPES } from '@superone/shared/environment'
import { addMeshMember, createMesh, meshRpcPort, rawPublicKeyFromPem } from '@superone/runtime/mesh'
import { meshOfferChains, writeMeshGrants } from '@superone/runtime/mesh/delegations'
import { recordMeshPeerReport, resetMeshPeerLinksForTests } from '@superone/runtime/mesh/peer-links'
import { installMeshDocument, readMeshDocument } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { dispatchRpc } from '@superone/runtime/server/rpc-dispatch'
import type { HostRpcContext } from '@superone/runtime/server/rpc-context'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'

const state = vi.hoisted(() => ({
  /** Answers a call to a connected environment; absent ones are not connected. */
  connected: new Map<string, (method: string, payload: unknown) => Promise<unknown>>(),
  asked: [] as string[],
}))

vi.mock('../logger', () => ({ default: { warn: vi.fn() } }))
vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({
    async rpcInMesh(environmentId: string, _home: string, method: string, payload: unknown) {
      state.asked.push(environmentId)
      const answer = state.connected.get(environmentId)
      if (!answer) throw new Error('Remote environment is disconnected')
      return answer(method, payload)
    },
  }),
}))

import { nodeAgentLaunchCheck, type NodeAgentLaunchTarget } from './collaboration-mesh-check'

type Member = { home: string; key: string; environmentId: string }
type Grants = Array<{ capability: string; scope?: Record<string, unknown> }>

let root: string
/** This desktop, the node its session runs on, the desktop that passes that node on, and one more node. */
let desk: Member, node: Member, mini: Member, nuc: Member

const member = (name: string): Member => {
  const home = join(root, name)
  const identity = loadOrCreateIdentity(home)
  return { home, key: identity.publicKeyFingerprint, environmentId: identity.environmentId }
}
const grant = (from: Member, to: Member, grants: Grants, origin?: Member) =>
  expect(writeMeshGrants(from.home, { memberFingerprint: to.key, grants, ...(origin ? { originMember: origin.key } : {}) })).toEqual({ ok: true })
/** One direction of a `mesh.offers` exchange. */
const report = (from: Member, to: Member, granted = ['agent']) =>
  recordMeshPeerReport(to.home, from.key, { offered: ['agent'], granted, chains: meshOfferChains(from.home, to.key) })
/** `target` answers this desktop's calls with the real handlers, as a paired host does. */
const connect = (target: Member) => state.connected.set(target.environmentId, async (method, payload) => {
  const reply = await dispatchRpc(method, payload, {
    client: { clientSessionId: 'desk', scopes: [...ALL_AUTH_SCOPES], devicePublicKeyFingerprint: 'd', devicePublicKeyPem: 'p' },
    hooks: { experimentalMeshEnabled: () => true },
    mesh: meshRpcPort(target.home),
  } as HostRpcContext)
  if (reply.error) throw new Error(reply.error.message)
  return reply.result
})
const on = (target: Member | null, harness?: string): NodeAgentLaunchTarget =>
  ({ environmentId: target?.environmentId ?? null, ...(harness ? { harness } : {}) })
const decide = async (...launches: NodeAgentLaunchTarget[]) => (await nodeAgentLaunchCheck(node.environmentId))(launches)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'superone-launch-check-'))
  ;[desk, node, mini, nuc] = ['Desk', 'Node', 'Mini', 'Nuc'].map(member) as [Member, Member, Member, Member]
  createMesh(desk.home, { name: 'Desk', kind: 'desktop' })
  for (const [name, peer, kind] of [['Node', node, 'node'], ['Mini', mini, 'desktop'], ['Nuc', nuc, 'node']] as const) {
    addMeshMember(desk.home, {
      name, kind, key: peer.key, environmentId: peer.environmentId,
      publicKey: Buffer.from(rawPublicKeyFromPem(loadOrCreateIdentity(peer.home).publicKeyPem)).toString('hex'),
    })
  }
  for (const peer of [node, mini, nuc]) installMeshDocument(peer.home, readMeshDocument(desk.home)!)
  setActiveMeshDomain({ nodeHome: desk.home, memberFingerprint: desk.key, experimentalMeshEnabled: () => true, inMesh: () => true } as never)
  // This desktop may launch on both other machines and is connected to them.
  for (const peer of [mini, nuc]) {
    grant(peer, desk, [{ capability: 'agent' }])
    report(peer, desk)
    connect(peer)
  }
})

afterEach(() => {
  setActiveMeshDomain(null)
  resetMeshPeerLinksForTests()
  state.connected.clear()
  state.asked = []
  rmSync(root, { recursive: true, force: true })
})

describe('a node session launching through this desktop', () => {
  it('reaches the machines its node may use when this desktop grants the node nothing, and not this desktop', async () => {
    grant(mini, node, [{ capability: 'agent' }])
    expect(await decide(on(mini))).toEqual({ ok: true })
    expect(await decide(on(null))).toMatchObject({ ok: false, message: expect.stringMatching(/This desktop has not granted Node Agent/) })
    expect(await decide(on(nuc))).toMatchObject({ ok: false, message: expect.stringMatching(/Nuc has not granted Node Agent, directly or passed on/) })
    // The caller's own node needs no grant, and no launch at all only asks whether it is a member.
    expect(await decide(on(node))).toEqual({ ok: true })
    expect(await decide()).toEqual({ ok: true })
  })

  it('counts a capability passed on to the node, until it is taken back', async () => {
    grant(nuc, mini, [{ capability: '*' }])
    report(nuc, mini)
    grant(mini, node, [{ capability: 'agent' }], nuc)
    expect(await decide(on(nuc))).toEqual({ ok: true })
    // Passing another machine on does not grant the one in between.
    expect((await decide(on(mini))).ok).toBe(false)
    grant(mini, node, [], nuc)
    expect((await decide(on(nuc))).ok).toBe(false)
  })

  it('takes this desktop\'s own grant for every machine it can launch on, without asking them', async () => {
    grant(desk, node, [{ capability: 'agent' }])
    expect(await decide(on(null), on(mini), on(nuc))).toEqual({ ok: true })
    expect(state.asked).toEqual([])
  })

  it('admits on each machine only the harnesses granted for it', async () => {
    grant(desk, node, [{ capability: 'agent', scope: { harness: ['claude'] } }])
    grant(mini, node, [{ capability: 'agent', scope: { harness: ['codex'] } }])
    expect(await decide(on(null, 'claude'), on(mini, 'claude'), on(mini, 'codex'))).toEqual({ ok: true })
    expect(await decide(on(null, 'codex'))).toMatchObject({ ok: false, message: expect.stringMatching(/not granted Node Agent for codex/) })
    expect((await decide(on(nuc, 'codex'))).ok).toBe(false)
  })

  it('needs the machine to let this desktop use Agent too, since this desktop launches there', async () => {
    grant(mini, node, [{ capability: 'agent' }])
    grant(mini, desk, [])
    report(mini, desk, [])
    expect(await decide(on(mini))).toMatchObject({ ok: false, message: expect.stringMatching(/does not offer agent/) })
    grant(desk, node, [{ capability: 'agent' }])
    expect((await decide(on(mini))).ok).toBe(false)
  })

  it('counts no grant but Agent or everything, and none of a machine that does not answer or forges one', async () => {
    grant(desk, node, [{ capability: 'browser' }, { capability: 'access' }])
    grant(mini, node, [{ capability: 'browser' }])
    expect((await decide(on(null))).ok).toBe(false)
    expect((await decide(on(mini, 'claude'))).ok).toBe(false)
    grant(nuc, node, [{ capability: 'agent' }])
    const chains = meshOfferChains(nuc.home, node.key)
    state.connected.delete(nuc.environmentId)
    expect((await decide(on(nuc))).ok).toBe(false)
    // A chain counts only from the member that signed its last step.
    state.connected.set(mini.environmentId, async () => ({ chains }))
    expect((await decide(on(nuc))).ok).toBe(false)
  })

  it('is refused outside a mesh and for a caller that is not a member', async () => {
    expect((await nodeAgentLaunchCheck('env-x'))([])).toMatchObject({ ok: false, message: expect.stringMatching(/member of this desktop's mesh/) })
    expect((await nodeAgentLaunchCheck(null))([]).ok).toBe(false)
    setActiveMeshDomain(null)
    expect(await decide()).toMatchObject({ ok: false, message: expect.stringMatching(/experimental mesh/) })
  })
})
