import { describe, expect, it, vi } from 'vitest'
import type { RelayClient } from '@superone/relay-client'
import { resolveTestProject } from '../project-rpc.test-fixtures'
import { fetchShellDetails } from './shell-details'

function stubClient() {
  const request = vi.fn(async (method: string) => {
    if (method === 'harness.systemInfo') return { models: [], defaults: { effort: 'high' } }
    if (method === 'harness.projectResources') return { workspaceDirs: [] }
    return null
  })
  return { client: { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient, request }
}

const systemInfoCalls = (request: { mock: { calls: [string, ...unknown[]][] } }) =>
  request.mock.calls.filter(([method]) => method === 'harness.systemInfo').length

describe('fetchShellDetails', () => {
  it('serves the harness catalog from the per-connection cache by default', async () => {
    const { client, request } = stubClient()

    await fetchShellDetails(client, '/repo', 'claude')
    await fetchShellDetails(client, '/repo', 'claude')

    expect(systemInfoCalls(request)).toBe(1)
  })

  /**
   * The catalog carries the desktop's configured defaults and the cache has no
   * TTL, so a default changed on the desktop would never reach a phone that
   * stayed connected. Configuring a new session is where those defaults are read.
   */
  it('re-fetches the catalog when the caller is about to read the host defaults', async () => {
    const { client, request } = stubClient()

    await fetchShellDetails(client, '/repo', 'claude')
    await fetchShellDetails(client, '/repo', 'claude', true)

    expect(systemInfoCalls(request)).toBe(2)
  })

  it('leaves the other project resources on the cache when the catalog refreshes', async () => {
    const { client, request } = stubClient()

    await fetchShellDetails(client, '/repo', 'claude')
    await fetchShellDetails(client, '/repo', 'claude', true)

    const resourceCalls = request.mock.calls
      .filter(([method]) => method === 'harness.projectResources').length
    expect(resourceCalls).toBe(1)
  })

  it('reads linked worktree dirty stats via the owning project with cwd', async () => {
    const resolveProject = vi.fn(async (path: string) => {
      if (path !== '/repo') throw new Error('Project is no longer registered')
      return { environmentId: 'desktop', projectId: 'p' }
    })
    const request = vi.fn(async (method: string, payload?: Record<string, unknown>) => {
      if (method === 'git.worktreeInfo') {
        return {
          isWorktree: false,
          currentBranch: 'main',
          entries: [
            { path: '/repo', branch: 'main', head: '1111111', isMain: true, isCurrent: true },
            { path: '/wt/feat', branch: 'feat', head: '2222222', isMain: false, isCurrent: false },
          ],
        }
      }
      if (method === 'git.status') {
        return payload?.cwd === '/wt/feat'
          ? { branch: 'feat', porcelain: ' M a.ts\n?? b.ts\n', insertions: 15, deletions: 2 }
          : { branch: 'main', porcelain: '', insertions: 0, deletions: 0 }
      }
      return null
    })
    const client = { rpc: request, resolveProject } as unknown as RelayClient

    const details = await fetchShellDetails(client, '/repo', 'claude', false, true)

    expect(details.worktreeDirty['/wt/feat']).toEqual({ files: 2, insertions: 15, deletions: 2 })
    expect(request).toHaveBeenCalledWith('git.status', { projectId: 'p', cwd: '/wt/feat' }, { environmentId: 'desktop' })
  })
})
