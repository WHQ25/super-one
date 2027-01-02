import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClaimHostActionResult } from '@superone/shared/environment'

const mesh = vi.hoisted(() => ({
  domain: null as { nodeHome: string; experimentalMeshEnabled: () => boolean } | null,
  members: [{ environmentId: 'env-peer', key: 'peer-key' }],
  envId: 'env-peer' as string | null,
  grants: vi.fn((_home?: string, _member?: string) => [{ capability: 'browser' }] as { capability: string }[]),
  record: vi.fn(),
  named: null as { capability: string; via: string; reported: string[] } | null,
  asked: [] as string[][],
  forgotten: [] as string[][],
}))

vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock('../node-host/mesh-domain-ref', () => ({ getActiveMeshDomain: () => mesh.domain }))
vi.mock('@superone/runtime/mesh/store', () => {
  const findMeshMembers = (home: string, matches: (member: { environmentId: string; key: string }) => boolean) =>
    mesh.members.filter(matches).map((member) => ({ home, member }))
  return {
    inAnyMesh: () => true,
    findMeshMembers,
    findMeshMember: (...args: Parameters<typeof findMeshMembers>) => findMeshMembers(...args)[0] ?? null,
  }
})
vi.mock('@superone/runtime/mesh/local-limits', () => ({ effectiveCapabilityGrants: mesh.grants }))
vi.mock('@superone/runtime/mesh/grants', () => ({ recordCapabilityActivity: mesh.record }))
vi.mock('./environment-host', () => ({
  getEnvironmentHost: () => ({
    environmentIdOf: () => mesh.envId,
    claimMemberInvocation: (host: string, actionId: string, digest: string) => { mesh.asked.push([host, actionId, digest]); return mesh.named },
    forgetMemberInvocation: (host: string, actionId: string) => { mesh.forgotten.push([host, actionId]) },
  }),
}))

import { invocationDigest } from '@superone/runtime/mesh/target'
import { checkLocalMeshPeerGrants, forgetMeshNamedAction } from './mesh-peer-grants'

function claimed(toolName: string, actionId = 'action-1'): ClaimHostActionResult {
  return { toolName, actionId } as ClaimHostActionResult
}

describe('checkLocalMeshPeerGrants', () => {
  beforeEach(() => {
    mesh.domain = { nodeHome: '/node', experimentalMeshEnabled: () => true }
    mesh.envId = 'env-peer'
    mesh.grants.mockReset().mockReturnValue([{ capability: 'browser' }])
    mesh.record.mockReset()
    mesh.named = null
    mesh.asked = []
    mesh.forgotten = []
  })

  it('runs for a member it grants nothing the one action a member it grants the capability asked for', async () => {
    // The session host is granted nothing here; the member that passes the browser on is.
    mesh.grants.mockImplementation((_home, member) => (member === 'between-key' ? [{ capability: 'browser' }] : []))
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({ ok: false, message: 'not granted: browser' })
    // Asked with what the action is, so the same id is not taken for another action later.
    expect(mesh.asked).toEqual([['peer-key', 'action-1', invocationDigest({ toolName: 'browser_snapshot' })]])

    mesh.named = { capability: 'browser', via: 'between-key', reported: ['peer-key'] }
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({ ok: true })
    // Logged as that member's call, with the session host it said asked first.
    expect(mesh.record).toHaveBeenLastCalledWith('/node', expect.objectContaining({ directCaller: 'between-key', reported: ['peer-key'], capability: 'browser', outcome: 'allowed' }))
    // Asked for the browser, it runs no tool of another capability.
    await expect(checkLocalMeshPeerGrants(claimed('computer_click'), 'conn')).resolves.toEqual({ ok: false, message: 'not granted: computer' })
    // What that member is granted is read now: taken from it, the action no longer runs.
    mesh.grants.mockReturnValue([])
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({ ok: false, message: 'not granted: browser' })
    expect(mesh.record).toHaveBeenLastCalledWith('/node', expect.objectContaining({ directCaller: 'peer-key', outcome: 'denied' }))

    // Answered, the action is no longer kept for the member the connection reaches.
    await forgetMeshNamedAction(claimed('browser_snapshot', 'action-2'), 'conn')
    expect(mesh.forgotten).toEqual([['peer-key', 'action-2']])
  })

  it('allows a granted tool and records the activity', async () => {
    await expect(checkLocalMeshPeerGrants(claimed('browser_snapshot'), 'conn')).resolves.toEqual({ ok: true })
    expect(mesh.record).toHaveBeenCalledWith('/node', expect.objectContaining({ directCaller: 'peer-key', outcome: 'allowed' }))
  })

  it('runs the terminal tools for a member granted agent narrowed to some harnesses, and no other agent tool', async () => {
    mesh.grants.mockReturnValue([{ capability: 'agent', scope: { harness: 'acp-antigravity' } }] as { capability: string }[])
    await expect(checkLocalMeshPeerGrants(claimed('terminal_tabs'), 'conn')).resolves.toEqual({ ok: true })
    expect(mesh.record).toHaveBeenLastCalledWith('/node', expect.objectContaining({ directCaller: 'peer-key', capability: 'agent', outcome: 'allowed' }))
    await expect(checkLocalMeshPeerGrants(claimed('miniapp_call'), 'conn')).resolves.toEqual({ ok: false, message: 'not granted: agent' })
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

  it('records a refusal with the member it refused', async () => {
    await checkLocalMeshPeerGrants(claimed('computer_click'), 'conn')
    expect(mesh.record).toHaveBeenCalledWith('/node', expect.objectContaining({ directCaller: 'peer-key', capability: 'computer', outcome: 'denied' }))
  })
})
