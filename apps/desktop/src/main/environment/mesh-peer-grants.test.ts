import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClaimHostActionResult } from '@superone/shared/environment'

const mesh = vi.hoisted(() => ({
  domain: null as { nodeHome: string; experimentalMeshEnabled: () => boolean } | null,
  members: [{ environmentId: 'env-peer', key: 'peer-key' }],
  envId: 'env-peer' as string | null,
  grants: vi.fn(() => [{ capability: 'browser' }] as { capability: string }[]),
  leases: vi.fn(() => [] as { capability: string; scope?: Record<string, unknown>; path: string[] }[]),
  record: vi.fn(),
}))

vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock('../node-host/mesh-domain-ref', () => ({ getActiveMeshDomain: () => mesh.domain }))
vi.mock('@superone/runtime/mesh/store', () => ({
  meshStatus: () => ({ inMesh: true, members: mesh.members }),
}))
vi.mock('@superone/runtime/mesh/local-limits', () => ({ effectiveCapabilityGrants: mesh.grants }))
vi.mock('@superone/runtime/mesh/vouchers', () => ({ meshMemberLeaseGrants: mesh.leases }))
vi.mock('@superone/runtime/mesh/grants', () => ({ recordCapabilityActivity: mesh.record }))
vi.mock('./environment-host', () => ({
  getEnvironmentHost: () => ({ environmentIdOf: () => mesh.envId }),
}))

import { checkLocalMeshPeerGrants } from './mesh-peer-grants'

function claimed(toolName: string): ClaimHostActionResult {
  return { toolName } as ClaimHostActionResult
}

describe('checkLocalMeshPeerGrants', () => {
  beforeEach(() => {
    mesh.domain = { nodeHome: '/node', experimentalMeshEnabled: () => true }
    mesh.envId = 'env-peer'
    mesh.grants.mockReset().mockReturnValue([{ capability: 'browser' }])
    mesh.leases.mockReset().mockReturnValue([])
    mesh.record.mockReset()
  })

  it('allows a granted tool and records the activity', async () => {
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({ ok: true })
    expect(mesh.record).toHaveBeenCalledWith('/node', expect.objectContaining({ directCaller: 'peer-key', outcome: 'allowed' }))
  })

  it('refuses a tool the local limits do not grant', async () => {
    await expect(checkLocalMeshPeerGrants(claimed('computer_click'), 'conn')).resolves.toEqual({
      ok: false,
      message: 'not granted: computer',
    })
  })

  it('refuses when the local grants cannot be read', async () => {
    mesh.grants.mockImplementation(() => {
      throw new Error('grant store unavailable')
    })
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({
      ok: false,
      message: 'mesh grant check failed',
    })
    expect(mesh.record).not.toHaveBeenCalled()
  })

  it('still allows a granted tool when recording the activity fails', async () => {
    mesh.record.mockImplementation(() => {
      throw new Error('activity log unavailable')
    })
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({ ok: true })
  })

  it('refuses outside an active mesh and for a connection to no member of it', async () => {
    mesh.domain = null
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({ ok: false, message: 'this device takes no calls from mesh members' })
    mesh.domain = { nodeHome: '/node', experimentalMeshEnabled: () => false }
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({ ok: false, message: 'this device takes no calls from mesh members' })
    mesh.domain = { nodeHome: '/node', experimentalMeshEnabled: () => true }
    mesh.envId = null
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({ ok: false, message: 'the caller is no member of this mesh' })
    mesh.envId = 'env-elsewhere'
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({ ok: false, message: 'the caller is no member of this mesh' })
    expect(mesh.grants).not.toHaveBeenCalled()
    expect(mesh.record).not.toHaveBeenCalled()
  })

  it('runs a tool on a chain the member presented, and records the members in between', async () => {
    mesh.grants.mockReturnValue([])
    mesh.leases.mockReturnValue([{ capability: 'browser', path: ['own-key', 'between-key', 'peer-key'] }])
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({ ok: true })
    expect(mesh.leases).toHaveBeenCalledWith('/node', 'peer-key')
    expect(mesh.record).toHaveBeenCalledWith('/node', expect.objectContaining({ directCaller: 'peer-key', verified: ['between-key'], outcome: 'allowed' }))
    // The chain is for one capability, and a chain that narrows it covers no tool.
    await expect(checkLocalMeshPeerGrants(claimed('computer_click'), 'conn')).resolves.toEqual({ ok: false, message: 'not granted: computer' })
    mesh.leases.mockReturnValue([{ capability: 'browser', scope: { profile: 'work' }, path: ['own-key', 'between-key', 'peer-key'] }])
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toMatchObject({ ok: false })
  })

  it('records a refusal with the member it refused', async () => {
    await checkLocalMeshPeerGrants(claimed('computer_click'), 'conn')
    expect(mesh.record).toHaveBeenCalledWith('/node', expect.objectContaining({ directCaller: 'peer-key', capability: 'computer', outcome: 'denied' }))
  })
})
