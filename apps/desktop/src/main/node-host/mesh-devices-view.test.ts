import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateEd25519KeyPair } from '@superone/runtime/crypto/crypto-util'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { meshOfferChains, writeMeshGrants } from '@superone/runtime/mesh/delegations'
import { dropMeshPeerPaths, meshMemberConnected, recordMeshPeerReport, resetMeshPeerLinksForTests, setMeshMemberOutbound } from '@superone/runtime/mesh/peer-links'
import { rawPublicKeyFromPem } from '@superone/runtime/mesh/sign'
import { addMeshMember, createMesh, createPersonalMesh, installMeshDocument, readMeshDocument } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { readMeshDevicesView } from './mesh-devices-view'

const homes: string[] = []

afterEach(() => {
  resetMeshPeerLinksForTests()
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-devices-view-'))
  homes.push(dir)
  return dir
}

describe('readMeshDevicesView', () => {
  it('lists only this device when the home is not in a mesh', () => {
    const view = readMeshDevicesView(home(), 'Studio')
    expect(view.roster).toEqual([])
    expect(view.grants).toEqual([])
    expect(view.dictation).toEqual([
      { id: 'local', name: 'Studio', kind: 'local', available: true },
    ])
  })

  it('shows only what a mesh-only desktop grants this device and removes revoked access', () => {
    const nodeHome = home()
    createMesh(nodeHome, { name: 'Studio', kind: 'desktop' })
    const pc = generateEd25519KeyPair()
    addMeshMember(nodeHome, {
      key: pc.fingerprint,
      publicKey: pc.publicKeyRaw.toString('hex'),
      environmentId: 'env-pc',
      name: 'PC',
      kind: 'desktop',
    })
    const capabilities = () => readMeshDevicesView(nodeHome, 'Studio').roster
      .find((device) => device.key === pc.fingerprint)?.offeredCapabilities
    const offered = ['agent', 'browser', 'computer']
    recordMeshPeerReport(nodeHome, pc.fingerprint, { offered, granted: ['agent', 'browser', 'device'] })
    expect(capabilities()).toEqual(['agent', 'browser'])

    recordMeshPeerReport(nodeHome, pc.fingerprint, { offered, granted: [] })
    expect(capabilities()).toEqual([])
  })

  it('marks a member unavailable until that member grants speech.transcribe', () => {
    const nodeHome = home()
    createMesh(nodeHome, { name: 'Studio', kind: 'desktop' })
    const identity = loadOrCreateIdentity(nodeHome)
    const member = generateEd25519KeyPair()
    addMeshMember(nodeHome, {
      key: member.fingerprint,
      publicKey: member.publicKeyRaw.toString('hex'),
      environmentId: 'env-phone',
      name: 'Phone',
      kind: 'phone',
    })
    const before = readMeshDevicesView(nodeHome, 'Studio')
    expect(before.roster.map((device) => device.name)).toEqual(['Studio', 'Phone'])
    expect(before.dictation).toEqual([
      { id: 'local', name: 'Studio', kind: 'local', available: true },
      { id: 'env-phone', name: 'Phone', kind: 'member', available: false, reason: 'grant removed' },
    ])

    const db = openNodeDatabase(`${nodeHome}/state.sqlite`)
    db.prepare(
      `INSERT INTO capability_grants (member_fingerprint, origin_member, capability_id, scope_json, written_by) VALUES (?, ?, 'speech.transcribe', NULL, 'admin')`,
    ).run(identity.publicKeyFingerprint, member.fingerprint)
    db.close()
    const granted = readMeshDevicesView(nodeHome, 'Studio')
    expect(granted.dictation).toContainEqual({
      id: 'env-phone', name: 'Phone', kind: 'member', available: true,
    })
  })

  it('lists what this device holds from another member and names the path of each step it passes on', () => {
    const [desk, node, phone] = ['Studio', 'GPU Node', 'Phone'].map((name) => {
      const dir = home()
      const identity = loadOrCreateIdentity(dir)
      return { name, home: dir, identity, key: identity.publicKeyFingerprint }
    }) as [Member, Member, Member]
    createMesh(desk.home, { name: desk.name, kind: 'desktop' })
    for (const [member, kind] of [[node, 'node'], [phone, 'phone']] as const) {
      addMeshMember(desk.home, {
        key: member.key,
        publicKey: Buffer.from(rawPublicKeyFromPem(member.identity.publicKeyPem)).toString('hex'),
        environmentId: member.identity.environmentId,
        name: member.name,
        kind,
      })
    }
    installMeshDocument(node.home, readMeshDocument(desk.home)!)
    const report = () => recordMeshPeerReport(desk.home, node.key, { offered: ['agent'], granted: [], chains: meshOfferChains(node.home, desk.key) })

    // Nothing held: nothing to pass on.
    expect(readMeshDevicesView(desk.home, desk.name).held).toBeUndefined()

    writeMeshGrants(node.home, { memberFingerprint: desk.key, grants: [{ capability: 'agent', scope: { harness: ['codex', 'claude'] } }] })
    report()
    // The mesh owner also holds `access` on the node from its role; it is listed, and passed on only by name.
    const held = () => readMeshDevicesView(desk.home, desk.name).held ?? []
    expect(held().map((row) => row.capability).sort()).toEqual(['access', 'agent'])
    expect(held().find((row) => row.capability === 'agent')).toEqual({
      origin: 'GPU Node', originKey: node.key, capability: 'agent', scope: JSON.stringify({ harness: ['claude', 'codex'] }),
      path: ['GPU Node', 'Studio'], pathKeys: [node.key, desk.key], reachable: true,
    })

    expect(writeMeshGrants(desk.home, { memberFingerprint: phone.key, originMember: node.key, grants: [{ capability: 'agent', scope: { harness: 'codex' } }] })).toEqual({ ok: true })
    const step = () => readMeshDevicesView(desk.home, desk.name).grants.find((grant) => grant.passedOn)?.passedOn
    expect(step()).toEqual({ origin: 'GPU Node', originKey: node.key, path: 'GPU Node → Studio → Phone', held: true })

    // The link closes: still held, not reachable.
    dropMeshPeerPaths(desk.home, node.key)
    expect(held().map((row) => row.reachable)).toEqual([false, false])
    expect(step()).toMatchObject({ held: true })

    // The node narrows its grant below the step: the step is no longer covered.
    writeMeshGrants(node.home, { memberFingerprint: desk.key, grants: [{ capability: 'agent', scope: { harness: 'claude' } }] })
    report()
    expect(step()).toEqual({ origin: 'GPU Node', originKey: node.key, path: 'GPU Node → Studio → Phone', held: false })
  })

  it('reports a controller-only personal mesh peer online while its outbound link is open', () => {
    const nodeHome = home()
    const { home: personalHome } = createPersonalMesh(nodeHome, { meshName: 'Home', name: 'Studio' })
    const peer = generateEd25519KeyPair()
    const peerRoster = generateEd25519KeyPair()
    addMeshMember(personalHome, {
      key: peer.fingerprint,
      publicKey: peer.publicKeyRaw.toString('hex'),
      environmentId: 'env-peer',
      name: 'Mac mini',
      kind: 'desktop',
      controller: true,
      rosterKey: peerRoster.publicKeyRaw.toString('hex'),
    })
    const presence = () => readMeshDevicesView(personalHome, 'Studio', (member) => meshMemberConnected(personalHome, member.key))
      .roster.find((device) => device.key === peer.fingerprint)?.presence
    expect(presence()).toBe('offline')
    setMeshMemberOutbound(personalHome, peer.fingerprint, true)
    expect(presence()).toBe('online')
    setMeshMemberOutbound(personalHome, peer.fingerprint, false)
    expect(presence()).toBe('offline')
  })
})

interface Member { name: string; home: string; identity: ReturnType<typeof loadOrCreateIdentity>; key: string }
