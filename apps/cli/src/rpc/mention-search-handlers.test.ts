import { describe, expect, it, vi } from 'vitest'
import { CLI_EXTENSION_METHODS, dispatchRpc, type RpcContext } from './handlers'

function context(scopes: string[] = ['workspace:read']) {
  const listFiles = vi.fn((_projectId: string, opts?: { relativePath?: string }) => opts?.relativePath === 'src'
    ? [{ path: 'src/app.ts', isDirectory: false }]
    : [{ path: 'src', isDirectory: true }, { path: 'src/app.ts', isDirectory: false }, { path: 'README.md', isDirectory: false }])
  const worktreeListFiles = vi.fn(() => [{ path: 'wt-only.ts', isDirectory: false }])
  const atRoot = vi.fn(() => ({ listFiles: worktreeListFiles }))
  const isAllowedSessionCwd = vi.fn(async (_projectId: string, cwd: string) => cwd === '/repo-wt')
  const ctx = {
    client: { scopes },
    identity: { environmentId: 'node-b', label: 'Build node' },
    projects: { get: (id: string) => id === 'p1' ? { projectId: id, path: '/repo' } : null },
    sessions: { get: (id: string) => id === 's1' ? { sessionId: id, projectId: 'p1', cwd: '/repo-wt' } : null },
    workspaceFs: { listFiles, atRoot },
    workspaceGit: { isAllowedSessionCwd, mentionCapabilities: async () => ({ available: true }) },
  } as unknown as RpcContext
  return { ctx, listFiles, worktreeListFiles, atRoot }
}

const search = (ctx: RpcContext, payload: Record<string, unknown>) =>
  dispatchRpc('workspace.searchMentions', { projectId: 'p1', ...payload }, ctx) as Promise<{ result?: Record<string, unknown>; error?: { code: string } }>

describe('node mention search', () => {
  it('ranks files of the project checkout in the desktop reply shape and reuses the inventory', async () => {
    const { ctx, listFiles } = context()
    const { result } = await search(ctx, { query: 'app', iconsById: true })
    expect(result).toMatchObject({ cwd: '/repo', gitMention: { available: true }, capabilityIds: ['widget'],
      appliedOptions: { scopeDir: false, additionalDirs: false, iconsById: true } })
    expect(result?.items).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'src/app.ts' })]))
    await search(ctx, { query: 'read' })
    expect(listFiles).toHaveBeenCalledTimes(1)
  })

  it("searches the asking session's worktree and confines a scoped search", async () => {
    const { ctx, atRoot, worktreeListFiles, listFiles } = context()
    const { result } = await search(ctx, { query: 'wt', sessionId: 's1' })
    expect(atRoot).toHaveBeenCalledWith('p1', '/repo-wt')
    expect(worktreeListFiles).toHaveBeenCalled()
    expect(result).toMatchObject({ cwd: '/repo-wt' })
    const scoped = await search(ctx, { query: '', scopeDir: 'src/' })
    expect(listFiles).toHaveBeenCalledWith('p1', expect.objectContaining({ relativePath: 'src' }))
    expect(scoped.result).toMatchObject({ appliedOptions: { scopeDir: true } })
  })

  it('refuses a checkout outside the project, an unknown project and a reader without workspace access', async () => {
    const { ctx } = context()
    expect(await search(ctx, { query: '', worktreePath: '/elsewhere' })).toMatchObject({ error: { code: 'invalid_argument' } })
    expect(await dispatchRpc('workspace.searchMentions', { projectId: 'nope' }, ctx)).toMatchObject({ error: { code: 'not_found' } })
    expect(await search(context([]).ctx, { query: '' })).toMatchObject({ error: { code: 'forbidden' } })
  })
})

describe('node file search', () => {
  const files = (ctx: RpcContext, payload: Record<string, unknown>) =>
    dispatchRpc('files.search', { projectId: 'p1', ...payload }, ctx) as Promise<{ result?: { results: Array<{ path: string; matchIndices: number[] }> }; error?: { code: string } }>

  it("answers the phone's file search with fuzzy paths and shares the mention inventory", async () => {
    expect(CLI_EXTENSION_METHODS.has('files.search')).toBe(true)
    const { ctx, listFiles } = context()
    const { result } = await files(ctx, { query: 'app', limit: 40 })
    expect(result?.results[0]).toMatchObject({ path: 'src/app.ts', isDirectory: false, matchIndices: expect.any(Array) })
    expect(result?.results.some((hit) => hit.path === 'README.md')).toBe(false)
    await search(ctx, { query: 'read' })
    expect(listFiles).toHaveBeenCalledTimes(1)
  })

  it('refuses an unknown project and a reader without workspace access', async () => {
    expect(await files(context().ctx, { projectId: 'nope', query: 'a' })).toMatchObject({ error: { code: 'not_found' } })
    expect(await files(context([]).ctx, { query: 'a' })).toMatchObject({ error: { code: 'forbidden' } })
  })
})
