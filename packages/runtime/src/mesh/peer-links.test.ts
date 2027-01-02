import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ALL_AUTH_SCOPES } from '@superone/shared/environment'
import { meshDescriptorMembers } from '@superone/shared/environment/mesh-tool-schema'
import { generateEd25519KeyPair } from '../crypto/crypto-util'
import type { AuthenticatedClient } from '../server/auth-service'
import { loadOrCreateIdentity } from '../server/identity'
import { dispatchRpc } from '../server/rpc-dispatch'
import type { HostRpcContext } from '../server/rpc-context'
import { watchMeshGrants } from './grant-watch'
import { listCapabilityGrants } from './grants'
import { addMeshMember, createMesh, meshRpcPort } from './index'
import {
  MESH_BIND_TTL_MS,
  bindMeshClient,
  boundMeshClient,
  grantedToMember,
  meshMemberConnected,
  meshTargetMembers,
  recordMeshPeerReport,
  resetMeshPeerLinksForTests,
  signMeshBind,
  unbindMeshClient,
  verifyMeshBind,
} from './peer-links'

const dirs: string[] = []
afterEach(() => {
  resetMeshPeerLinksForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A host in a mesh with one desktop member, whose identity key the test holds. */
function meshHost() {
  const nodeHome = mkdtempSync(join(tmpdir(), 'superone-peer-links-'))
  dirs.push(nodeHome)
  createMesh(nodeHome, { name: 'node' })
  const desktop = generateEd25519KeyPair()
  addMeshMember(nodeHome, {
    key: desktop.fingerprint,
    publicKey: desktop.publicKeyRaw.toString('hex'),
    environmentId: 'env-desktop',
    name: 'desktop',
    kind: 'desktop',
  })
  const hostKey = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  return { nodeHome, desktop, hostKey }
}

/** A paired controller: all scopes, not a mesh channel. */
function pairedClient(clientSessionId = 'paired-1'): AuthenticatedClient {
  return {
    clientSessionId,
    scopes: [...ALL_AUTH_SCOPES],
    devicePublicKeyFingerprint: 'paired-device-key',
    devicePublicKeyPem: 'pem',
  }
}

function ctxFor(nodeHome: string, client: AuthenticatedClient): HostRpcContext {
  return { client, hooks: { experimentalMeshEnabled: () => true }, mesh: meshRpcPort(nodeHome) } as HostRpcContext
}

describe('mesh member bind proof', () => {
  it('accepts a fresh proof for this host and client, and refuses every other', () => {
    const { nodeHome, desktop, hostKey } = meshHost()
    const proof = signMeshBind(desktop.privateKeyPem, { member: desktop.fingerprint, host: hostKey, client: 'paired-1' })
    expect(verifyMeshBind(nodeHome, proof, 'paired-1')).toBe(desktop.fingerprint)

    expect(() => verifyMeshBind(nodeHome, proof, 'paired-2')).toThrow(/another client session/)
    expect(() => verifyMeshBind(nodeHome, proof, 'paired-1', proof.issuedAt + MESH_BIND_TTL_MS + 1)).toThrow(/expired/)
    const otherHost = signMeshBind(desktop.privateKeyPem, { member: desktop.fingerprint, host: 'ff'.repeat(32), client: 'paired-1' })
    expect(() => verifyMeshBind(nodeHome, otherHost, 'paired-1')).toThrow(/another host/)
    const stranger = generateEd25519KeyPair()
    const notMember = signMeshBind(stranger.privateKeyPem, { member: stranger.fingerprint, host: hostKey, client: 'paired-1' })
    expect(() => verifyMeshBind(nodeHome, notMember, 'paired-1')).toThrow(/no member/)
    // Signed with another key while naming the desktop.
    const forged = signMeshBind(stranger.privateKeyPem, { member: desktop.fingerprint, host: hostKey, client: 'paired-1' })
    expect(() => verifyMeshBind(nodeHome, forged, 'paired-1')).toThrow(/signature failed/)
  })
})

describe('mesh.bind and mesh.offers over a paired connection', () => {
  it('binds the pairing to its member, keeps its authorization, and builds the member view from the report', async () => {
    const { nodeHome, desktop, hostKey } = meshHost()
    const client = pairedClient()
    const ctx = ctxFor(nodeHome, client)

    // Before any report the desktop offers this host nothing.
    expect(meshTargetMembers(nodeHome, hostKey)).toEqual([
      { id: 'env-desktop', key: desktop.fingerprint, offers: [], grantsCaller: [] },
    ])
    expect((await dispatchRpc('mesh.offers', { offered: ['browser'], granted: ['browser'] }, ctx)).error)
      .toMatchObject({ code: 'failed_precondition' })

    const forged = signMeshBind(generateEd25519KeyPair().privateKeyPem, { member: desktop.fingerprint, host: hostKey, client: client.clientSessionId })
    expect((await dispatchRpc('mesh.bind', { proof: forged }, ctx)).error).toMatchObject({ code: 'forbidden' })
    expect(client.meshFingerprint).toBeUndefined()

    const proof = signMeshBind(desktop.privateKeyPem, { member: desktop.fingerprint, host: hostKey, client: client.clientSessionId })
    expect((await dispatchRpc('mesh.bind', { proof }, ctx)).result).toEqual({ member: desktop.fingerprint })
    expect(client.meshFingerprint).toBe(desktop.fingerprint)
    expect(client.mesh).toBeUndefined()
    expect(boundMeshClient(nodeHome, desktop.fingerprint)).toBe(client.clientSessionId)

    const reported = await dispatchRpc('mesh.offers', { offered: ['agent', 'browser', 'computer', 'not-a-capability'], granted: ['browser', 'device', 'browser'] }, ctx)
    expect(reported.error).toBeUndefined()
    // Unknown ids are dropped; granted but not offered (device) is not usable.
    expect(meshTargetMembers(nodeHome, hostKey)).toEqual([
      { id: 'env-desktop', key: desktop.fingerprint, offers: ['agent', 'browser', 'computer'], grantsCaller: ['browser'] },
    ])

    // The pairing keeps its own authorization: no mesh grant is needed for session calls.
    expect((await dispatchRpc('session.list', { limit: 1, offset: 0 }, ctx)).error?.message).not.toBe('not granted: agent')
  })

  it('names what this host grants the bound member in its descriptor row', async () => {
    const { nodeHome, desktop, hostKey } = meshHost()
    const client = pairedClient()
    const ctx = ctxFor(nodeHome, client)
    expect(ctx.mesh?.setGrants({ memberFingerprint: desktop.fingerprint, grants: [{ capability: 'agent' }] })).toMatchObject({ ok: true })
    expect(grantedToMember(nodeHome, desktop.fingerprint)).toEqual(['agent'])

    const proof = signMeshBind(desktop.privateKeyPem, { member: desktop.fingerprint, host: hostKey, client: client.clientSessionId })
    await dispatchRpc('mesh.bind', { proof }, ctx)
    // The descriptor builds its rows with the bound member as caller.
    const rows = meshDescriptorMembers({
      members: meshTargetMembers(nodeHome, 'none').map((member) => ({ environmentId: member.id, name: member.id, kind: 'node', key: member.key })),
      grants: listCapabilityGrants(nodeHome),
      hostKey,
      hostOffered: ['agent', 'browser'],
      callerKey: client.meshFingerprint,
    })
    expect(rows.find((member) => member.key === hostKey)).toMatchObject({ offered: ['agent', 'browser'], callerGrants: ['agent'] })
  })

  it('counts a member as connected only while a connection of it is open', () => {
    const { nodeHome, desktop } = meshHost()
    const connected = () => meshMemberConnected(nodeHome, desktop.fingerprint)
    expect(connected()).toBe(false)
    bindMeshClient(nodeHome, 'paired', desktop.fingerprint)
    expect(connected()).toBe(true)
    unbindMeshClient(nodeHome, 'paired')
    // Its last report may still be known; that is no connection.
    recordMeshPeerReport(nodeHome, desktop.fingerprint, { offered: ['agent'], granted: [], chains: [] })
    expect(connected()).toBe(false)
    const stop = watchMeshGrants(nodeHome, desktop.fingerprint, () => {})
    expect(connected()).toBe(true)
    stop()
    expect(connected()).toBe(false)
  })

  it('refuses mesh.bind on a mesh channel, which is bound by its handshake', async () => {
    const { nodeHome, desktop, hostKey } = meshHost()
    const client = { ...pairedClient(), mesh: true, meshFingerprint: desktop.fingerprint }
    const proof = signMeshBind(desktop.privateKeyPem, { member: desktop.fingerprint, host: hostKey, client: client.clientSessionId })
    expect((await dispatchRpc('mesh.bind', { proof }, ctxFor(nodeHome, client))).error).toMatchObject({ code: 'failed_precondition' })
  })
})
