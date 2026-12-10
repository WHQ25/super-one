import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateEd25519KeyPair } from '@superone/runtime/crypto/crypto-util'
import { addMeshMember, createMesh, meshStatus } from '@superone/runtime/mesh'
import { recordMeshPeerReport, resetMeshPeerLinksForTests } from '@superone/runtime/mesh/peer-links'
import { dispatchRpc, type RpcContext } from './handlers'

describe('headless mention catalog', () => {
  const dirs: string[] = []
  afterEach(() => {
    resetMeshPeerLinksForTests()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  const context = (scopes: string[], mesh?: { nodeHome: string; environmentId: string; selfKey: string; enabled: boolean }) => ({
    client: { scopes },
    identity: { environmentId: mesh?.environmentId ?? 'node-b', label: 'Build node', nodeHome: mesh?.nodeHome ?? '/nonexistent', publicKeyFingerprint: mesh?.selfKey ?? '' },
    hooks: { experimentalMeshEnabled: () => mesh?.enabled ?? false },
    projects: { get: (id: string) => id === 'p1' ? { projectId: id, path: '/repo' } : null },
  }) as unknown as RpcContext

  /** This node in a mesh with two desktops, two nodes and a phone; `granted` lists the ones that grant it something. */
  function meshNode() {
    const nodeHome = mkdtempSync(join(tmpdir(), 'sroe-mention-mesh-'))
    dirs.push(nodeHome)
    createMesh(nodeHome, { name: 'Build node' })
    const self = meshStatus(nodeHome).members![0]!
    const add = (environmentId: string, name: string, kind: string, granted: string[]) => {
      const key = generateEd25519KeyPair()
      addMeshMember(nodeHome, { key: key.fingerprint, publicKey: key.publicKeyRaw.toString('hex'), environmentId, name, kind })
      if (granted.length > 0) recordMeshPeerReport(nodeHome, key.fingerprint, { offered: granted, granted })
    }
    add('env-mbp', 'MacBook Pro', 'desktop', ['browser', 'agent'])
    add('env-mini', 'Mac mini', 'desktop', [])
    add('env-lab', 'Lab node', 'node', ['agent'])
    add('env-gpu', 'GPU node', 'node', [])
    add('env-phone', 'Phone', 'phone', ['device'])
    return { nodeHome, environmentId: self.environmentId, selfKey: self.key }
  }

  it('advertises its own environment and widget, but no controller desktop apps or gated capabilities', async () => {
    expect(await dispatchRpc('workspace.mentionCatalog', { projectId: 'p1' }, context(['workspace:read']))).toEqual({ result: {
      capabilityIds: ['widget'], controllerCapabilityIds: ['computer', 'browser'], apps: [], environments: [{ role: 'local', id: 'node-b', label: 'Build node', status: 'connected' }],
    } })
  })
  it('lists only the desktops and nodes that grant it something, with no connection state it cannot know', async () => {
    const mesh = meshNode()
    const res = await dispatchRpc('workspace.mentionCatalog', { projectId: 'p1' }, context(['workspace:read'], { ...mesh, enabled: true }))
    expect((res.result as { environments: unknown[] }).environments).toEqual([
      { role: 'local', id: mesh.environmentId, label: 'Build node', status: 'connected' },
      { role: 'cli-node', id: 'env-lab', label: 'Lab node' },
      { role: 'remote-desktop', id: 'env-mbp', label: 'MacBook Pro' },
    ])
  })
  it('keeps mesh members out while the mesh setting is off', async () => {
    const mesh = meshNode()
    const res = await dispatchRpc('workspace.mentionCatalog', { projectId: 'p1' }, context(['workspace:read'], { ...mesh, enabled: false }))
    expect((res.result as { environments: unknown[] }).environments).toEqual([
      { role: 'local', id: mesh.environmentId, label: 'Build node', status: 'connected' },
    ])
  })
  it('requires workspace:read access', async () => {
    expect(await dispatchRpc('workspace.mentionCatalog', { projectId: 'p1' }, context([]))).toMatchObject({ error: { code: 'forbidden' } })
  })
})
