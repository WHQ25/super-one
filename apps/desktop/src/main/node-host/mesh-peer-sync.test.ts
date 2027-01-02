import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateEd25519KeyPair } from '@superone/runtime/crypto/crypto-util'
import { ALL_AUTH_SCOPES, type ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { addMeshMember, createMesh, meshRpcPort, rawPublicKeyFromPem } from '@superone/runtime/mesh'
import { createPersonalMesh, installMeshDocument, meshStatus, readMeshDocument } from '@superone/runtime/mesh/store'
import { boundMeshClient, meshHeldPaths, meshPeerReport, meshTargetMembers, resetMeshPeerLinksForTests } from '@superone/runtime/mesh/peer-links'
import type { AuthenticatedClient } from '@superone/runtime/server/auth-service'
import { publishMeshRouteHints, resetMeshRouteHintsForTests } from '@superone/runtime/mesh/route-hints'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { dispatchRpc } from '@superone/runtime/server/rpc-dispatch'
import type { HostRpcContext } from '@superone/runtime/server/rpc-context'
import { setActiveMeshDomain } from './mesh-domain-ref'
import { resetMeshOfferNoticesForTests } from '@superone/runtime/mesh/grant-watch'
import { meshPeerDisconnected, resetMeshPeerSyncForTests, syncMeshPeer, watchLocalMeshOffers, type MeshPeerLink } from './mesh-peer-sync'

vi.mock('../logger', () => ({ default: { warn: vi.fn() } }))

const dirs: string[] = []
afterEach(() => {
  setActiveMeshDomain(null)
  resetMeshPeerSyncForTests()
  resetMeshOfferNoticesForTests()
  resetMeshPeerLinksForTests()
  resetMeshRouteHintsForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** This desktop in a mesh with one node member, granting that node Agent. */
function desktopWithNode() {
  const nodeHome = mkdtempSync(join(tmpdir(), 'superone-peer-sync-'))
  dirs.push(nodeHome)
  createMesh(nodeHome, { name: 'desktop', kind: 'desktop' })
  const node = generateEd25519KeyPair()
  addMeshMember(nodeHome, { key: node.fingerprint, publicKey: node.publicKeyRaw.toString('hex'), environmentId: 'env-node', name: 'node', kind: 'node' })
  meshRpcPort(nodeHome).setGrants({ memberFingerprint: node.fingerprint, grants: [{ capability: 'agent' }] })
  setActiveMeshDomain({
    nodeHome,
    memberFingerprint: loadOrCreateIdentity(nodeHome).publicKeyFingerprint,
    experimentalMeshEnabled: () => true,
    inMesh: () => true,
    offered: () => ['agent', 'browser'],
  })
  return { nodeHome, nodeKey: node.fingerprint }
}

function link(nodeKey: string, descriptorMembers: ExecutionEnvironmentDescriptor['members']) {
  const rpc = vi.fn(async () => ({}))
  const value: MeshPeerLink = {
    nodeKey,
    clientSessionId: 'paired-1',
    rpc,
    refreshDescriptor: async () => ({ members: descriptorMembers } as ExecutionEnvironmentDescriptor),
  }
  return { value, rpc }
}

describe('syncMeshPeer', () => {
  it('binds, records what the node grants this desktop, and reports what this desktop grants it', async () => {
    const { nodeHome, nodeKey } = desktopWithNode()
    const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
    // Where this desktop's node host says it listens, published for the same home.
    publishMeshRouteHints(nodeHome, [{ kind: 'lan', url: 'ws://192.168.1.20:4870' }])
    const { value, rpc } = link(nodeKey, [
      { environmentId: 'env-node', name: 'node', kind: 'node', key: nodeKey, offered: ['agent', 'browser'], callerGrants: ['agent'] },
    ])

    await expect(syncMeshPeer(value)).resolves.toBe(true)

    expect(rpc).toHaveBeenNthCalledWith(1, 'mesh.bind', {
      proof: expect.objectContaining({ typ: 'bind', member: self, host: nodeKey, client: 'paired-1', sig: expect.any(String) }),
    })
    expect(meshPeerReport(nodeHome, nodeKey)).toEqual({ offered: ['agent', 'browser'], granted: ['agent'], held: [] })
    // The report carries the signed step of the grant, and the route hints this desktop holds.
    expect(rpc).toHaveBeenNthCalledWith(2, 'mesh.offers', {
      offered: ['agent', 'browser'],
      granted: ['agent'],
      chains: [[expect.objectContaining({ typ: 'delegation', from: self, to: nodeKey, capability: 'agent' })]],
      passedOn: [],
      routes: [expect.objectContaining({ typ: 'routes', issuer: self, routes: [{ kind: 'lan', url: 'ws://192.168.1.20:4870' }], sig: expect.any(String) })],
    }, undefined, meshStatus(nodeHome).meshId)
  })

  it('syncs the other meshes when the node refuses one', async () => {
    const { nodeHome, nodeKey } = desktopWithNode()
    const member = readMeshDocument(nodeHome)!.records.find((row) => row.typ === 'entry' && row.key === nodeKey) as { publicKey: string }
    for (const meshName of ['A', 'B']) {
      const { home } = createPersonalMesh(nodeHome, { meshName })
      addMeshMember(home, { key: nodeKey, publicKey: member.publicKey, environmentId: 'env-node', name: 'node', kind: 'node' })
    }
    const { value, rpc } = link(nodeKey, [])
    let binds = 0
    rpc.mockImplementation((async (method: string) => {
      if (method === 'mesh.bind' && ++binds === 2) throw new Error('bind proof names another mesh')
      return {}
    }) as never)
    await expect(syncMeshPeer(value)).resolves.toBe(true)
    expect(binds).toBe(3)
    // Each call names its mesh, so the two that are left are told apart.
    const told = (rpc.mock.calls as unknown[][]).filter(([method]) => method === 'mesh.offers').map((call) => call[3])
    expect(new Set(told).size).toBe(2)
    rpc.mockRejectedValue(new Error('gone'))
    await expect(syncMeshPeer(value)).rejects.toThrow('gone')
  })

  it('exchanges again, once, when what this desktop offers changes', async () => {
    vi.useFakeTimers()
    try {
      const { nodeHome, nodeKey } = desktopWithNode()
      const resync = vi.fn()
      watchLocalMeshOffers(resync)
      const port = meshRpcPort(nodeHome)
      port.setGrants({ memberFingerprint: nodeKey, grants: [{ capability: 'agent' }, { capability: 'browser' }] })
      port.setGrants({ memberFingerprint: nodeKey, grants: [{ capability: 'browser' }] })
      expect(resync).not.toHaveBeenCalled()
      // Changes that follow one another in a moment are told together, a moment later.
      await vi.advanceTimersByTimeAsync(700)
      expect(resync).toHaveBeenCalledTimes(1)
      expect(resync).toHaveBeenCalledWith(undefined)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(resync).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves an environment outside the mesh alone', async () => {
    desktopWithNode()
    const { value, rpc } = link('ee'.repeat(32), [])
    await expect(syncMeshPeer(value)).resolves.toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('does nothing while the mesh is off', async () => {
    const { nodeKey } = desktopWithNode()
    setActiveMeshDomain(null)
    const { value, rpc } = link(nodeKey, [])
    await expect(syncMeshPeer(value)).resolves.toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('syncMeshPeer against a real node host', () => {
  it('binds on the node, reads its grant from its descriptor, and leaves the node a report it routes by', async () => {
    const desktopHome = mkdtempSync(join(tmpdir(), 'superone-peer-sync-desktop-'))
    const nodeHome = mkdtempSync(join(tmpdir(), 'superone-peer-sync-node-'))
    dirs.push(desktopHome, nodeHome)
    createMesh(desktopHome, { name: 'desktop', kind: 'desktop' })
    const node = loadOrCreateIdentity(nodeHome)
    addMeshMember(desktopHome, {
      key: node.publicKeyFingerprint,
      publicKey: Buffer.from(rawPublicKeyFromPem(node.publicKeyPem)).toString('hex'),
      environmentId: node.environmentId,
      name: 'node',
      kind: 'node',
    })
    installMeshDocument(nodeHome, readMeshDocument(desktopHome)!)
    const desktop = loadOrCreateIdentity(desktopHome)
    // Each side grants the other one capability.
    meshRpcPort(desktopHome).setGrants({ memberFingerprint: node.publicKeyFingerprint, grants: [{ capability: 'browser' }] })
    meshRpcPort(nodeHome).setGrants({ memberFingerprint: desktop.publicKeyFingerprint, grants: [{ capability: 'agent' }] })
    setActiveMeshDomain({
      nodeHome: desktopHome,
      memberFingerprint: desktop.publicKeyFingerprint,
      experimentalMeshEnabled: () => true,
      inMesh: () => true,
      offered: () => ['agent', 'browser'],
    })

    // The desktop's pairing on the node: every scope, not a mesh channel.
    const paired: AuthenticatedClient = { clientSessionId: 'paired-1', scopes: [...ALL_AUTH_SCOPES], devicePublicKeyFingerprint: 'device-key', devicePublicKeyPem: 'pem' }
    const nodeCtx = {
      client: paired,
      mesh: meshRpcPort(nodeHome),
      identity: { environmentId: node.environmentId, label: 'node', publicKeyFingerprint: node.publicKeyFingerprint },
      capabilities: { coldSessionResume: false, turnReattach: false, hostActionV1: false },
      hooks: { experimentalMeshEnabled: () => true, resolveReleaseVersion: () => 'test' },
    } as unknown as HostRpcContext
    const call = async (method: string, payload?: unknown) => {
      const reply = await dispatchRpc(method, payload ?? {}, nodeCtx)
      if (reply.error) throw new Error(`${method}: ${reply.error.message}`)
      return reply.result
    }

    await expect(syncMeshPeer({
      nodeKey: node.publicKeyFingerprint,
      clientSessionId: 'paired-1',
      rpc: call,
      refreshDescriptor: async () => (await call('environment.descriptor')) as ExecutionEnvironmentDescriptor,
    })).resolves.toBe(true)

    // The desktop learned the node's grant to it from the node's own row; as the mesh owner it also holds `access` there.
    expect(meshPeerReport(desktopHome, node.publicKeyFingerprint)?.granted).toEqual(['agent', 'access'])
    expect(meshPeerReport(desktopHome, node.publicKeyFingerprint)?.offered).toContain('agent')
    // The node routes the desktop's targeted actions to the pairing, and sees Browser granted.
    expect(boundMeshClient(nodeHome, desktop.publicKeyFingerprint)).toBe('paired-1')
    expect(meshTargetMembers(nodeHome, node.publicKeyFingerprint)).toEqual([
      { id: desktop.environmentId, key: desktop.publicKeyFingerprint, offers: ['agent', 'browser'], grantsCaller: ['browser'] },
    ])
    // Each side holds the other's grant as a chain it verified.
    expect(meshHeldPaths(nodeHome).map((path) => [path.origin, path.capability])).toEqual([[desktop.publicKeyFingerprint, 'browser']])
    expect(meshHeldPaths(desktopHome).map((path) => [path.origin, path.capability]))
      .toEqual([[node.publicKeyFingerprint, 'agent'], [node.publicKeyFingerprint, 'access']])

    // The connection closes: what the node passed to this desktop is unreachable until it is back.
    meshPeerDisconnected(node.publicKeyFingerprint)
    expect(meshHeldPaths(desktopHome)).toEqual([])
  })
})
