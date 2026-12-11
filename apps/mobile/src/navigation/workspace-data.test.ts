import { describe, expect, it, vi } from 'vitest'
import type { RelayClient } from '@superone/relay-client'
import {
  findSession,
  readEnvironmentList,
  readEnvironmentProjects,
  readMeshName,
  readPinnedSessions,
  readProjectSessions,
  readSettledSessions,
  resolveMeshNameFromRoster,
  searchSessions,
  SESSION_PAGE_SIZE,
} from './workspace-data'
import { resolveTestProject } from '../project-rpc.test-fixtures'

function stubClient(reply: Record<string, unknown>): RelayClient {
  return { resolveProject: resolveTestProject, rpc: async () => reply } as unknown as RelayClient
}

const rows = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ sessionId: `s${index}`, title: `s${index}` }))

describe('readProjectSessions', () => {
  it('passes the host total through', async () => {
    const page = await readProjectSessions(stubClient({ sessions: rows(30), totalCount: 91 }), '/p')
    expect(page.totalCount).toBe(91)
    expect(page.sessions).toHaveLength(30)
  })

  it('surfaces a host error as a rejection', async () => {
    await expect(readProjectSessions(stubClient({ error: 'no such project' }), '/p'))
      .rejects.toThrow('no such project')
  })

  it('infers "there is more" from a full page when the host omits totalCount', async () => {
    const page = await readProjectSessions(stubClient({ sessions: rows(SESSION_PAGE_SIZE) }), '/p')
    expect(page.totalCount).toBeGreaterThan(SESSION_PAGE_SIZE)
  })

  it('ends the list on a short page from a host that omits totalCount', async () => {
    const page = await readProjectSessions(stubClient({ sessions: rows(4) }), '/p', { offset: 30 })
    expect(page.totalCount).toBe(34)
  })

  it('ends the list on an empty page', async () => {
    const page = await readProjectSessions(stubClient({ sessions: [] }), '/p', { offset: 30 })
    expect(page.totalCount).toBe(30)
  })
})

describe('readSettledSessions', () => {
  it('reads the settled page and its total', async () => {
    const page = await readSettledSessions(stubClient({ sessions: rows(2), totalCount: 9 }), '/p')
    expect(page).toEqual({ sessions: rows(2), totalCount: 9 })
  })

  it('treats a desktop that does not serve the method as an empty group', async () => {
    const client = {
      resolveProject: resolveTestProject,
      rpc: async () => {
        throw Object.assign(new Error('unknown method: sessionList.settled'), { code: 'not_found' })
      },
    } as unknown as RelayClient
    await expect(readSettledSessions(client, '/p')).resolves.toEqual({ sessions: [], totalCount: 0 })
  })
})

function makeMultiEnvClient(
  rpcImpl: (method: string, payload?: unknown, options?: Record<string, unknown>) => Promise<unknown>,
  environmentId = 'env-local',
): RelayClient {
  return {
    environmentId,
    rpc: vi.fn(rpcImpl),
    resolveProject: vi.fn(async (path: string) => ({ environmentId, projectId: `id:${path}` })),
  } as unknown as RelayClient
}

describe('workspace-data multi-environment helpers', () => {
  it('reads environment list and per-environment projects', async () => {
    const client = makeMultiEnvClient(async (method, _payload, options) => {
      if (method === 'environment.list') {
        return {
          environmentId: 'env-local',
          environments: [{ connectionId: 'local', environmentId: 'env-local', label: 'Mac', kind: 'local', state: 'connected', endpointProfiles: [] }],
        }
      }
      if (method === 'project.list') {
        return [{ projectId: 'p1', path: '/srv/repo', name: 'repo', ...(options?.environmentId ? { repoIdentity: `env:${options.environmentId}` } : {}) }]
      }
      return null
    })

    const envResult = await readEnvironmentList(client)
    expect(envResult.environmentId).toBe('env-local')
    expect(envResult.environments).toHaveLength(1)

    const projects = await readEnvironmentProjects(client, 'env-remote')
    expect(projects).toHaveLength(1)
    expect(client.rpc).toHaveBeenCalledWith('project.list', {}, { timeoutMs: 12_000, environmentId: 'env-remote' })
  })

  it('reads one row past a remote page, so a refresh of every loaded row does not claim one more', async () => {
    const stored = Array.from({ length: 40 }, (_, i) => ({ sessionId: `s${i}`, title: `S${i}`, harnessId: 'codex' }))
    const client = makeMultiEnvClient(async (method, payload) => {
      if (method === 'project.list') return [{ projectId: 'proj-r1', path: '/srv/app', name: 'app' }]
      if (method === 'session.list') {
        const { limit, offset } = payload as { limit: number; offset: number }
        return stored.slice(offset, offset + limit)
      }
      return null
    })
    const read = (limit: number, offset = 0) => readProjectSessions(client, 'remote:c1:/srv/app', { environmentId: 'env-remote', limit, offset })

    const first = await read(30)
    expect(first.sessions).toHaveLength(30)
    expect(first.totalCount).toBe(31)
    // A refresh asks for exactly the 40 rows already loaded: none follow.
    const refreshed = await read(40)
    expect(refreshed.sessions).toHaveLength(40)
    expect(refreshed.totalCount).toBe(40)
    const last = await read(30, 30)
    expect(last).toMatchObject({ totalCount: 40 })
  })

  it('uses sessionList.* on local host and universal session.* RPCs on remote environment', async () => {
    const client = makeMultiEnvClient(async (method, payload, options) => {
      if (method === 'sessionList.page') {
        return { sessions: [{ sessionId: 's-local', title: 'Local' }], totalCount: 1 }
      }
      if (method === 'project.list' && options?.environmentId === 'env-remote') {
        return [{ projectId: 'proj-r1', path: '/srv/app', name: 'app' }]
      }
      if (method === 'session.list' && options?.environmentId === 'env-remote') {
        expect(payload).toEqual({ projectId: 'proj-r1', limit: 31, offset: 0, listedOnly: true })
        return [{ sessionId: 's-remote', title: 'Remote', harnessId: 'codex', updatedAt: 1700000000000, unread: true }]
      }
      if (method === 'session.listSettled' && options?.environmentId === 'env-remote') {
        return { sessions: [{ sessionId: 's-settled', title: 'Done', harnessId: 'claude', isSettled: true }], total: 1 }
      }
      if (method === 'session.listPinned' && options?.environmentId === 'env-remote') {
        return [{ sessionId: 's-pin', title: 'Pinned', harnessId: 'claude', isPinned: true, projectPath: '/srv/app', projectName: 'app' }]
      }
      if (method === 'session.searchTitle' && options?.environmentId === 'env-remote') {
        return [{ sessionId: 's-hit', title: 'Deploy', harnessId: 'codex', projectPath: '/srv/app', projectName: 'app' }]
      }
      if (method === 'session.get' && options?.environmentId === 'env-remote') {
        return { sessionId: 's-hit', title: 'Deploy', harnessId: 'codex' }
      }
      return null
    })

    const localPage = await readProjectSessions(client, '/local/app')
    expect(localPage.sessions[0]!.sessionId).toBe('s-local')

    const remotePage = await readProjectSessions(client, 'remote:c1:/srv/app', { environmentId: 'env-remote' })
    expect(remotePage.sessions[0]).toMatchObject({
      sessionId: 's-remote',
      title: 'Remote',
      provider: 'codex',
      isUnseen: true,
    })

    const settled = await readSettledSessions(client, 'remote:c1:/srv/app', { environmentId: 'env-remote' })
    expect(settled.totalCount).toBe(1)
    expect(settled.sessions[0]!.sessionId).toBe('s-settled')

    const pinned = await readPinnedSessions(client, 'env-remote')
    expect(pinned[0]).toMatchObject({ sessionId: 's-pin', projectPath: '/srv/app', projectName: 'app' })

    const searched = await searchSessions(client, 'deploy', 20, ['/srv/app'], 'env-remote')
    expect(searched[0]).toMatchObject({ sessionId: 's-hit', provider: 'codex', projectPath: '/srv/app' })

    const found = await findSession(client, 's-hit', 'env-remote')
    expect(found?.sessionId).toBe('s-hit')
  })
})

describe('mesh name resolution', () => {
  it('prefers explicit meshName or name from roster reply', () => {
    expect(resolveMeshNameFromRoster({ inMesh: true, meshName: '  Studio Mesh  ', name: 'Ignored' })).toBe('Studio Mesh')
    expect(resolveMeshNameFromRoster({ inMesh: true, name: 'Lab Mesh' })).toBe('Lab Mesh')
  })

  it('derives localized mesh label from roster owner when no explicit mesh name is set', () => {
    const roster = {
      inMesh: true,
      meshId: 'aa'.repeat(32),
      ownerFingerprint: 'k-owner',
      members: [
        { key: 'k-other', name: 'Linux Box', owner: false },
        { key: 'k-owner', name: 'Office Mac', owner: true },
      ],
    }
    expect(resolveMeshNameFromRoster(roster, 'en')).toBe("Office Mac's mesh")
    expect(resolveMeshNameFromRoster(roster, 'zh')).toBe('Office Mac 的 Mesh')
  })

  it('matches ownerFingerprint when owner flag is omitted', () => {
    expect(resolveMeshNameFromRoster({
      inMesh: true,
      ownerFingerprint: 'AA11',
      members: [{ key: 'aa11', name: 'Mac Studio' }],
    })).toBe("Mac Studio's mesh")
  })

  it('returns null when not in a mesh or owner has no name', () => {
    expect(resolveMeshNameFromRoster({ inMesh: false })).toBeNull()
    expect(resolveMeshNameFromRoster({ inMesh: true, members: [{ key: 'k1', name: '  ', owner: true }] })).toBeNull()
    expect(resolveMeshNameFromRoster(null)).toBeNull()
  })

  it('reads mesh name via mesh.roster RPC and falls back to null when unserved', async () => {
    const okClient = makeMultiEnvClient(async (method) => {
      if (method === 'mesh.roster') {
        return {
          inMesh: true,
          meshId: 'bb'.repeat(32),
          members: [{ key: 'k1', name: 'Mac Studio', owner: true }],
        }
      }
      return null
    })
    await expect(readMeshName(okClient)).resolves.toBe("Mac Studio's mesh")

    const unservedClient = makeMultiEnvClient(async () => {
      throw Object.assign(new Error('unknown method: mesh.roster'), { code: 'not_found' })
    })
    await expect(readMeshName(unservedClient)).resolves.toBeNull()
  })
})
