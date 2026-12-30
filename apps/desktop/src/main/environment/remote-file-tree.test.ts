import { OFFICE_PREVIEW_MAX_BYTES } from '@superone/shared/file-preview'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const zoneState = vi.hoisted(() => ({ userData: '' }))
// The zone's delivery record: a table that cannot be read protects every zone file (R5).
vi.mock('../db/database', async () => (await import('../../test/fixtures/delivery-db')).deliveryDatabase())
vi.mock('electron', () => ({ app: { getPath: () => zoneState.userData } }))
import {
  resolveRemoteProjectContext,
  hostPathsEqual,
  listRemoteFileTreeDir,
  mapWorkspaceEntriesToFileTree,
  moveRemoteFile,
  normalizeHostPath,
  relativePathUnderRemoteProject,
  renameRemoteFile,
  deleteRemoteFile,
  copyLocalPathsIntoRemote,
  exportRemotePath,
  localCopyOfRemotePath,
  movePathsIntoRemote,
  MAX_MEDIA_TRANSFER_BYTES,
  readRemoteProjectFile,
  saveRemoteProjectFile,
  getRemoteGitInfo,
  getRemoteGitIsRepo,
  getRemoteGitStatusFiles,
  getRemoteGitBranches,
  getRemoteWorktreeInfo,
  getRemoteGitMentionCapabilities,
  invalidateRemoteGitReads,
  invalidateRemoteGitReadsForConnection,
  toRemoteRelativePath,
} from './remote-file-tree'
import type { WorkspaceEntry } from '@superone/shared/environment'
import type { EnvironmentHost } from './environment-host'
import { parseGitStatusOutput } from '@superone/runtime/git'
import { localFileUrlToPath } from '@superone/shared/path-display'
import { mediaFileGrants } from '../media/media-file-grants'
import { resetRemoteProjectFileCache } from './session-file-resolver'

describe('normalizeHostPath / hostPathsEqual', () => {
  it('strips trailing slashes and unifies separators', () => {
    expect(normalizeHostPath('/work/app/')).toBe('/work/app')
    expect(hostPathsEqual('/work/app', '/work/app/')).toBe(true)
    expect(hostPathsEqual('/work/app', '/work/other')).toBe(false)
    expect(hostPathsEqual('/var/folders/x/T/task', '/private/var/folders/x/T/task')).toBe(true)
    expect(hostPathsEqual('/tmp/task', '/private/tmp/task')).toBe(true)
    expect(hostPathsEqual('/private/home/a', '/home/a')).toBe(false)
  })
})

describe('toRemoteRelativePath', () => {
  it('strips the project host path from an absolute path', () => {
    expect(toRemoteRelativePath('/root/workspace/测试', '/root/workspace/测试/台账/取证.md'))
      .toBe('台账/取证.md')
    expect(toRemoteRelativePath('/work/app/', '/work/app/src/a.ts')).toBe('src/a.ts')
  })

  it('keeps relative paths as-is', () => {
    expect(toRemoteRelativePath('/work/app', 'src/a.ts')).toBe('src/a.ts')
    expect(toRemoteRelativePath('/work/app', 'src\\a.ts')).toBe('src/a.ts')
  })

  it('falls back to leading-slash stripping outside the project', () => {
    expect(toRemoteRelativePath('/work/app', '/etc/hosts')).toBe('etc/hosts')
  })
})

describe('mapWorkspaceEntriesToFileTree', () => {
  it('maps types, skips noise, sorts dirs first', () => {
    const entries: WorkspaceEntry[] = [
      { name: 'z.txt', path: 'z.txt', type: 'file' },
      { name: 'src', path: 'src', type: 'directory' },
      { name: '.git', path: '.git', type: 'directory' },
      { name: '.DS_Store', path: '.DS_Store', type: 'file' },
      { name: 'a.ts', path: 'a.ts', type: 'file' },
    ]
    const tree = mapWorkspaceEntriesToFileTree(entries)
    expect(tree.map((e) => e.name)).toEqual(['src', 'a.ts', 'z.txt'])
    expect(tree[0]).toMatchObject({
      name: 'src',
      path: 'src',
      isDirectory: true,
      gitIndex: null,
      gitWorktree: null,
    })
    expect(tree[1]?.isDirectory).toBe(false)
  })

  it('keeps nested relative paths from the project root', () => {
    const tree = mapWorkspaceEntriesToFileTree([
      { name: 'foo.ts', path: 'src/foo.ts', type: 'file' },
    ])
    expect(tree[0]?.path).toBe('src/foo.ts')
  })

  it('applies git status decorations when porcelain is provided', () => {
    const parsed = parseGitStatusOutput(' M a.ts\n?? b.ts\n')
    const tree = mapWorkspaceEntriesToFileTree(
      [
        { name: 'a.ts', path: 'a.ts', type: 'file' },
        { name: 'b.ts', path: 'b.ts', type: 'file' },
        { name: 'c.ts', path: 'c.ts', type: 'file' },
      ],
      parsed,
    )
    expect(tree.find((e) => e.name === 'a.ts')).toMatchObject({ gitWorktree: 'M' })
    expect(tree.find((e) => e.name === 'b.ts')).toMatchObject({ gitWorktree: '?' })
    expect(tree.find((e) => e.name === 'c.ts')).toMatchObject({
      gitIndex: null,
      gitWorktree: null,
    })
  })
})

function mockHost(overrides: Record<string, unknown> = {}): EnvironmentHost {
  return {
    connections: {
      listKnown: () => [{ connectionId: 'conn-1', environmentId: 'env-1' }],
    },
    listProjects: vi.fn().mockResolvedValue([
      { projectId: 'proj-1', path: '/work/app', name: 'app' },
    ]),
    openProject: vi.fn(),
    getGateway: vi.fn().mockReturnValue(null),
    workspace: () => ({
      listDir: vi.fn().mockResolvedValue([]),
      rename: vi.fn().mockResolvedValue({ from: 'a.ts', to: 'b.ts' }),
      move: vi.fn().mockResolvedValue({ from: 'a.ts', to: 'src/a.ts' }),
      delete: vi.fn().mockResolvedValue({ path: 'a.ts' }),
    }),
    ...overrides,
  } as unknown as EnvironmentHost
}

describe('remote worktree compatibility', () => {
  it('asks for a node upgrade instead of registering a checkout or reading the main project on an older node', async () => {
    const host = mockHost({ getGateway: () => ({
      gitStatus: vi.fn(),
      gitWorktrees: vi.fn().mockResolvedValue([{ path: '/work/task' }]),
      resolveWorkspaceCwd: vi.fn().mockRejectedValue(new Error('unknown method workspace.resolveCwd')),
    }) })
    await expect(resolveRemoteProjectContext(host, 'remote:conn-1:/work/task')).rejects.toThrow('Update the node')
    expect(host.openProject).not.toHaveBeenCalled()
  })
})

describe('listRemoteFileTreeDir', () => {
  it('returns null for local paths', async () => {
    expect(await listRemoteFileTreeDir(mockHost(), '/Users/me/app', '')).toBeNull()
  })

  it('lists via workspace RPC for remote project keys', async () => {
    const listDir = vi.fn().mockResolvedValue([
      { name: 'README.md', path: 'README.md', type: 'file' },
      { name: 'src', path: 'src', type: 'directory' },
    ] satisfies WorkspaceEntry[])
    const host = mockHost({
      workspace: () => ({ listDir }),
    })

    const tree = await listRemoteFileTreeDir(host, 'remote:conn-1:/work/app', '')
    expect(tree?.map((e) => e.name)).toEqual(['src', 'README.md'])
    expect(listDir).toHaveBeenCalledWith({
      project: { environmentId: 'env-1', projectId: 'proj-1' },
      relativePath: '.',
    })
  })
})

describe('remote file mutations', () => {
  it('rename / move / delete call workspace RPC', async () => {
    const rename = vi.fn().mockResolvedValue({ from: 'a.ts', to: 'b.ts' })
    const move = vi.fn().mockResolvedValue({ from: 'a.ts', to: 'src/a.ts' })
    const del = vi.fn().mockResolvedValue({ path: 'a.ts' })
    const host = mockHost({
      workspace: () => ({ rename, move, delete: del }),
    })

    expect(await renameRemoteFile(host, 'remote:conn-1:/work/app', 'a.ts', 'b.ts')).toEqual({
      ok: true,
    })
    expect(rename).toHaveBeenCalledWith({
      project: { environmentId: 'env-1', projectId: 'proj-1' },
      relativePath: 'a.ts',
      newName: 'b.ts',
    })

    expect(await moveRemoteFile(host, 'remote:conn-1:/work/app', 'a.ts', 'src')).toEqual({
      ok: true,
    })
    expect(move).toHaveBeenCalledWith({
      project: { environmentId: 'env-1', projectId: 'proj-1' },
      fromPath: 'a.ts',
      destDirPath: 'src',
    })

    expect(await deleteRemoteFile(host, 'remote:conn-1:/work/app', 'a.ts')).toEqual({ ok: true })
    expect(del).toHaveBeenCalledWith({
      project: { environmentId: 'env-1', projectId: 'proj-1' },
      relativePath: 'a.ts',
    })
  })

  it('returns null for local paths so IPC can use disk APIs', async () => {
    const host = mockHost()
    expect(await renameRemoteFile(host, '/local/app', 'a.ts', 'b.ts')).toBeNull()
    expect(await moveRemoteFile(host, '/local/app', 'a.ts', 'src')).toBeNull()
    expect(await deleteRemoteFile(host, '/local/app', 'a.ts')).toBeNull()
  })
})

describe('relativePathUnderRemoteProject', () => {
  const folder = 'remote:conn-1:/work/app'

  it('extracts rel path from remote keys', () => {
    expect(relativePathUnderRemoteProject(folder, 'remote:conn-1:/work/app/src/a.ts')).toBe(
      'src/a.ts',
    )
  })

  it('extracts rel path from folderPath-joined drag paths', () => {
    expect(relativePathUnderRemoteProject(folder, 'remote:conn-1:/work/app/src/a.ts')).toBe(
      'src/a.ts',
    )
    expect(relativePathUnderRemoteProject(folder, `${folder}/src/a.ts`)).toBe('src/a.ts')
  })

  it('rejects foreign connections and local paths', () => {
    expect(relativePathUnderRemoteProject(folder, 'remote:other:/work/app/a.ts')).toBeNull()
    expect(relativePathUnderRemoteProject(folder, '/work/app/a.ts')).toBeNull()
  })
})

describe('movePathsIntoRemote', () => {
  it('moves same-project remote paths via workspace.move', async () => {
    const move = vi.fn().mockResolvedValue({ from: 'a.ts', to: 'src/a.ts' })
    const host = mockHost({
      workspace: () => ({ move }),
    })
    const result = await movePathsIntoRemote(host, 'remote:conn-1:/work/app', 'src', [
      'remote:conn-1:/work/app/a.ts',
    ])
    expect(result).toEqual({ ok: true })
    expect(move).toHaveBeenCalledWith({
      project: { environmentId: 'env-1', projectId: 'proj-1' },
      fromPath: 'a.ts',
      destDirPath: 'src',
    })
  })
})

describe('copyLocalPathsIntoRemote', () => {
  it('returns null for local project roots', async () => {
    expect(await copyLocalPathsIntoRemote(mockHost(), '/local/app', '', ['/tmp/x'])).toBeNull()
  })
})

describe('drops onto a taken remote name', () => {
  it('refuses the whole drop before writing anything, like the local handlers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'remote-taken-'))
    const a = join(dir, 'a.ts')
    const b = join(dir, 'b.ts')
    writeFileSync(a, 'a')
    writeFileSync(b, 'b')
    const writeFile = vi.fn()
    const listDir = vi.fn(async () => [{ name: 'b.ts', path: 'src/b.ts', type: 'file' }])
    const host = mockHost({ workspace: () => ({ listDir, writeFile, mkdir: vi.fn() }) })
    try {
      const refused = { ok: false, error: 'Target already exists: b.ts' }
      expect(await copyLocalPathsIntoRemote(host, 'remote:conn-1:/work/app', 'src', [a, b])).toEqual(refused)
      expect(await movePathsIntoRemote(host, 'remote:conn-1:/work/app', 'src', [a, b])).toEqual(refused)
      expect(listDir).toHaveBeenCalledWith({ project: { environmentId: 'env-1', projectId: 'proj-1' }, relativePath: 'src' })
      expect(writeFile).not.toHaveBeenCalled()
      expect(existsSync(a) && existsSync(b)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('drops between remote projects', () => {
  it('refuses to copy or move a row of another remote project', async () => {
    const move = vi.fn()
    const host = mockHost({ workspace: () => ({ move }) })
    const foreign = 'remote:conn-1:/work/other/a.ts'
    const refused = { ok: false, error: 'moving files between remote projects is not supported' }
    expect(await copyLocalPathsIntoRemote(host, 'remote:conn-1:/work/app', '', [foreign])).toEqual(refused)
    expect(await movePathsIntoRemote(host, 'remote:conn-1:/work/app', '', [foreign])).toEqual(refused)
    expect(move).not.toHaveBeenCalled()
  })
})

describe('getRemoteGitInfo / isRepo / branches', () => {
  beforeEach(() => {
    invalidateRemoteGitReads()
  })

  it('maps node git.status into status-bar GitInfo', async () => {
    const gitStatus = vi.fn().mockResolvedValue({
      isRepo: true,
      branch: 'main',
      dirty: true,
      porcelain: ' M a.ts\n?? b.ts\n',
      insertions: 12,
      deletions: 3,
    })
    const host = mockHost({
      getGateway: () => ({ gitStatus }),
    })
    const info = await getRemoteGitInfo(host, 'remote:conn-1:/work/app')
    expect(info).toEqual({
      branch: 'main',
      dirty: { files: 2, insertions: 12, deletions: 3 },
    })
    expect(await getRemoteGitIsRepo(host, 'remote:conn-1:/work/app')).toBe(true)
  })

  it('forwards stats: false and isolates fast and full status caches', async () => {
    const gitStatus = vi.fn().mockImplementation(async (_projectId: string, opts?: { stats?: boolean }) => ({
      isRepo: true,
      branch: 'main',
      dirty: true,
      porcelain: ' M a.ts\n',
      insertions: opts?.stats === false ? 0 : 9,
      deletions: opts?.stats === false ? 0 : 2,
    }))
    const host = mockHost({
      getGateway: () => ({ gitStatus }),
    })
    const fast = await getRemoteGitInfo(host, 'remote:conn-1:/work/app', { stats: false })
    const full = await getRemoteGitInfo(host, 'remote:conn-1:/work/app')
    expect(fast).toEqual({ branch: 'main', dirty: { files: 1, insertions: 0, deletions: 0 } })
    expect(full).toEqual({ branch: 'main', dirty: { files: 1, insertions: 9, deletions: 2 } })
    expect(gitStatus).toHaveBeenNthCalledWith(1, 'proj-1', { stats: false })
    expect(gitStatus).toHaveBeenNthCalledWith(2, 'proj-1', undefined)
  })

  it('reads worktree statistics under the owning project without registering another project', async () => {
    const gitStatus = vi.fn().mockResolvedValue({
      isRepo: true,
      branch: 'task/review',
      dirty: true,
      porcelain: ' M a.ts\n?? b.ts\n',
      insertions: 12,
      deletions: 3,
    })
    const host = mockHost({ getGateway: () => ({ gitStatus }) })

    expect(await getRemoteGitInfo(host, 'remote:conn-1:/work/task')).toEqual({
      branch: 'task/review',
      dirty: { files: 2, insertions: 12, deletions: 3 },
    })
    expect(gitStatus).toHaveBeenCalledWith('proj-1', { cwd: '/work/task' })
    expect(host.openProject).not.toHaveBeenCalled()
  })

  it('parses git status files for remote projects and worktrees', async () => {
    const gitStatus = vi.fn().mockResolvedValue({
      isRepo: true,
      branch: 'main',
      dirty: true,
      porcelain: ' M src/a.ts\n?? b.ts\nA  docs/new.md\n',
    })
    const host = mockHost({ getGateway: () => ({ gitStatus }) })

    expect(await getRemoteGitStatusFiles(host, '/local/app')).toBeNull()
    expect(await getRemoteGitStatusFiles(host, 'remote:conn-1:/work/app')).toEqual([
      { path: 'src/a.ts', status: 'M', staged: false },
      { path: 'b.ts', status: '?', staged: false },
      { path: 'docs/new.md', status: 'A', staged: true },
    ])
    expect(await getRemoteGitStatusFiles(host, 'remote:conn-1:/work/task')).toEqual([
      { path: 'src/a.ts', status: 'M', staged: false },
      { path: 'b.ts', status: '?', staged: false },
      { path: 'docs/new.md', status: 'A', staged: true },
    ])
  })

  it('returns empty status files when remote repo is clean or not a repo', async () => {
    const gitStatus = vi.fn()
      .mockResolvedValueOnce({ isRepo: true, branch: 'main', dirty: false, porcelain: '' })
      .mockResolvedValueOnce({ isRepo: false })
    const host = mockHost({ getGateway: () => ({ gitStatus }) })

    expect(await getRemoteGitStatusFiles(host, 'remote:conn-1:/work/app')).toEqual([])
    invalidateRemoteGitReads()
    expect(await getRemoteGitStatusFiles(host, 'remote:conn-1:/work/app')).toEqual([])
  })

  it('lists local branches at the host path', async () => {
    const gitBranches = vi.fn().mockResolvedValue({
      current: 'main',
      branches: ['main', 'feat'],
    })
    const host = mockHost({
      getGateway: () => ({ gitStatus: vi.fn(), gitBranches }),
    })
    expect(await getRemoteGitBranches(host, 'remote:conn-1:/work/app')).toEqual({
      local: ['main', 'feat'],
    })
    expect(gitBranches).toHaveBeenCalledWith('proj-1', { cwd: '/work/app' })
  })

  it('returns an error when the branch read is rejected', async () => {
    const gitBranches = vi.fn().mockRejectedValue(new Error('timed out'))
    const host = mockHost({
      getGateway: () => ({ gitStatus: vi.fn(), gitBranches }),
    })
    expect(await getRemoteGitBranches(host, 'remote:conn-1:/work/app')).toEqual({
      local: [],
      error: 'timed out',
    })
  })

  it('lists branches of a worktree that is not its own project and reuses that owner', async () => {
    const gitBranches = vi.fn(async (projectId: string) => {
      if (projectId !== 'proj-1') throw new Error('not this repo')
      return { branches: ['main'] }
    })
    const host = mockHost({
      getGateway: () => ({ gitStatus: vi.fn(), gitBranches }),
      listProjects: vi.fn().mockResolvedValue([
        { projectId: 'other', path: '/work/other', name: 'other' },
        { projectId: 'proj-1', path: '/work/app', name: 'app' },
      ]),
    })
    const folder = 'remote:conn-1:/work/app/.worktrees/feat'
    expect(await getRemoteGitBranches(host, folder)).toEqual({ local: ['main'] })
    expect(gitBranches).toHaveBeenCalledWith('proj-1', { cwd: '/work/app/.worktrees/feat' })
    const probes = gitBranches.mock.calls.filter((call) => call[0] === 'other')
    expect(probes).toHaveLength(1)
    expect(await getRemoteGitBranches(host, folder)).toEqual({ local: ['main'] })
    expect(gitBranches.mock.calls.filter((call) => call[0] === 'other')).toHaveLength(1)
  })

  it('probes candidate projects together', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const gitBranches = vi.fn(async (projectId: string) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 20))
      inFlight -= 1
      if (projectId !== 'proj-1') throw new Error('not this repo')
      return { branches: ['main'] }
    })
    const host = mockHost({
      getGateway: () => ({ gitStatus: vi.fn(), gitBranches }),
      listProjects: vi.fn().mockResolvedValue([
        { projectId: 'other', path: '/work/other', name: 'other' },
        { projectId: 'proj-1', path: '/work/app', name: 'app' },
      ]),
    })
    expect(await getRemoteGitBranches(host, 'remote:conn-1:/work/app/.worktrees/feat')).toEqual({ local: ['main'] })
    expect(maxInFlight).toBe(2)
  })

  it('reports a gateway that is not connected', async () => {
    expect(await getRemoteGitBranches(mockHost(), 'remote:conn-1:/work/app')).toEqual({
      local: [],
      error: 'environment is not connected',
    })
  })

  it('returns null for local paths', async () => {
    expect(await getRemoteGitInfo(mockHost(), '/local/app')).toBeNull()
    expect(await getRemoteGitIsRepo(mockHost(), '/local/app')).toBeNull()
    expect(await getRemoteGitBranches(mockHost(), '/local/app')).toBeNull()
  })
})

describe('getRemoteWorktreeInfo', () => {
  beforeEach(() => {
    invalidateRemoteGitReads()
  })

  it('synthesizes a main worktree entry so WorkDirIndicator can show Local', async () => {
    const gitStatus = vi.fn().mockResolvedValue({
      isRepo: true,
      branch: 'main',
      porcelain: '',
    })
    const gitWorktrees = vi.fn().mockResolvedValue([
      { path: '/work/app', branch: 'main', bare: false },
    ])
    const host = mockHost({
      getGateway: () => ({ gitStatus, gitWorktrees }),
    })
    const info = await getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app')
    expect(info).toMatchObject({
      isWorktree: false,
      currentBranch: 'main',
    })
    expect(info?.entries).toEqual([
      {
        path: '/work/app',
        branch: 'main',
        head: '',
        isMain: true,
        isCurrent: true,
      },
    ])
  })

  it('returns null when not a git repo', async () => {
    const gitStatus = vi.fn().mockResolvedValue({ isRepo: false })
    const host = mockHost({
      getGateway: () => ({ gitStatus }),
    })
    expect(await getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app')).toBeNull()
  })

  it('reuses one worktree list until a git read is invalidated', async () => {
    const gitStatus = vi.fn().mockResolvedValue({ isRepo: true, branch: 'main', porcelain: '' })
    const gitWorktrees = vi.fn().mockResolvedValue([{ path: '/work/app', branch: 'main', bare: false }])
    const host = mockHost({ getGateway: () => ({ gitStatus, gitWorktrees }) })
    await Promise.all([
      getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app'),
      getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app'),
    ])
    expect(gitWorktrees).toHaveBeenCalledTimes(1)
    await getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app')
    expect(gitWorktrees).toHaveBeenCalledTimes(1)
    invalidateRemoteGitReads('remote:conn-1:/work/app')
    await getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app')
    expect(gitWorktrees).toHaveBeenCalledTimes(2)
  })

  it('does not cache a missing repo', async () => {
    const gitStatus = vi.fn().mockResolvedValue({ isRepo: false })
    const gitWorktrees = vi.fn().mockResolvedValue([])
    const host = mockHost({ getGateway: () => ({ gitStatus, gitWorktrees }) })
    expect(await getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app')).toBeNull()
    expect(await getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app')).toBeNull()
    expect(gitWorktrees).toHaveBeenCalledTimes(2)
  })

  it('drops one connection without touching another', async () => {
    const gitStatus = vi.fn().mockResolvedValue({ isRepo: true, branch: 'main', porcelain: '' })
    const gitWorktrees = vi.fn().mockResolvedValue([{ path: '/work/app', branch: 'main', bare: false }])
    const host = mockHost({
      connections: {
        listKnown: () => [
          { connectionId: 'conn-1', environmentId: 'env-1' },
          { connectionId: 'conn-2', environmentId: 'env-2' },
        ],
      },
      listProjects: vi.fn(async () => [{ projectId: 'proj-1', path: '/work/app', name: 'app' }]),
      getGateway: () => ({ gitStatus, gitWorktrees }),
    })
    await getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app')
    await getRemoteWorktreeInfo(host, 'remote:conn-2:/work/app')
    invalidateRemoteGitReadsForConnection('conn-1')
    await getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app')
    await getRemoteWorktreeInfo(host, 'remote:conn-2:/work/app')
    expect(gitWorktrees).toHaveBeenCalledTimes(3)
  })

  it('re-reads a worktree list after 30s', async () => {
    vi.useFakeTimers()
    try {
      const gitStatus = vi.fn().mockResolvedValue({ isRepo: true, branch: 'main', porcelain: '' })
      const gitWorktrees = vi.fn().mockResolvedValue([{ path: '/work/app', branch: 'main', bare: false }])
      const host = mockHost({ getGateway: () => ({ gitStatus, gitWorktrees }) })
      await getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app')
      await getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app')
      expect(gitWorktrees).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(30_000)
      await getRemoteWorktreeInfo(host, 'remote:conn-1:/work/app')
      expect(gitWorktrees).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('getRemoteGitMentionCapabilities', () => {
  beforeEach(() => {
    invalidateRemoteGitReads()
  })

  it('does not cache not-repo and does cache a ready answer', async () => {
    const gitMentionCapabilities = vi.fn()
      .mockResolvedValueOnce({ repo: 'not-repo', github: false })
      .mockResolvedValueOnce({ repo: 'not-repo', github: false })
      .mockResolvedValue({ repo: 'ready', github: true })
    const host = mockHost({
      getGateway: () => ({ gitStatus: vi.fn(), gitMentionCapabilities }),
    })
    expect(await getRemoteGitMentionCapabilities(host, 'remote:conn-1:/work/app')).toEqual({ repo: 'not-repo', github: false })
    expect(await getRemoteGitMentionCapabilities(host, 'remote:conn-1:/work/app')).toEqual({ repo: 'not-repo', github: false })
    expect(await getRemoteGitMentionCapabilities(host, 'remote:conn-1:/work/app')).toEqual({ repo: 'ready', github: true })
    expect(await getRemoteGitMentionCapabilities(host, 'remote:conn-1:/work/app')).toEqual({ repo: 'ready', github: true })
    expect(gitMentionCapabilities).toHaveBeenCalledTimes(3)
  })
})

/** `workspace.readFile` of a current node over an in-memory project: conditional on blob ids, capped at 10 MiB a read. */
function nodeWorkspace(files: Record<string, Buffer>) {
  let mtimeMs = 1_700_000_000_000
  const readOnlyFiles = new Set<string>()
  const blobOid = (bytes: Buffer) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
  let sent = 0
  const readFile = vi.fn(async (input: { relativePath: string; ifNoneMatch?: string[]; offset?: number; limit?: number }) => {
    const bytes = files[input.relativePath]
    if (!bytes) throw Object.assign(new Error('file not found'), { code: 'not_found' })
    const stamp = { size: bytes.length, mtimeMs, ...(readOnlyFiles.has(input.relativePath) ? { readOnly: true } : {}) }
    const answer = (content: Buffer, extra: object = {}) => { sent += content.length; return { content, ...stamp, ...extra } }
    if (input.limit !== undefined) return answer(bytes.subarray(input.offset ?? 0, (input.offset ?? 0) + input.limit))
    const oid = blobOid(bytes)
    if (input.ifNoneMatch?.includes(oid)) return answer(Buffer.alloc(0), { oid, notModified: true })
    if (bytes.length > 10 * 1024 * 1024) return answer(Buffer.alloc(0), { oid, tooLarge: true })
    return answer(bytes, { oid })
  })
  return {
    readFile,
    host: mockHost({ workspace: () => ({ readFile }) }),
    sent: () => sent,
    oid: (relativePath: string) => blobOid(files[relativePath]!),
    write: (relativePath: string, bytes: Buffer) => { files[relativePath] = bytes; mtimeMs += 0.25 },
    setReadOnly: (relativePath: string, value: boolean) => {
      if (value) readOnlyFiles.add(relativePath)
      else readOnlyFiles.delete(relativePath)
    },
    remove: (relativePath: string) => { delete files[relativePath] },
  }
}

describe('readRemoteProjectFile / saveRemoteProjectFile', () => {
  const copies = new Set<string>()
  const project = { environmentId: 'env-1', projectId: 'proj-1' }
  beforeEach(() => resetRemoteProjectFileCache())
  afterEach(() => {
    for (const path of copies) rmSync(path, { force: true })
    copies.clear()
  })

  /** Read a project file, and the local copy a media answer points at. */
  async function read(host: EnvironmentHost, filePath: string) {
    const result = await readRemoteProjectFile(host, 'remote:conn-1:/work/app', filePath)
    const local = localFileUrlToPath(result?.content)
    if (local) copies.add(local)
    return { result, local }
  }

  it('reads text with one conditional workspace.readFile', async () => {
    const node = nodeWorkspace({ 'src/a.ts': Buffer.from('export const x = 1\n') })
    const { result } = await read(node.host, 'src/a.ts')
    expect(result).toMatchObject({
      path: 'src/a.ts',
      content: 'export const x = 1\n',
      language: 'typescript',
    })
    expect(node.readFile).toHaveBeenCalledTimes(1)
    expect(node.readFile).toHaveBeenCalledWith({ project, relativePath: 'src/a.ts', ifNoneMatch: [] })
  })

  it('reads an unchanged file again without its content crossing the network', async () => {
    const node = nodeWorkspace({ 'src/a.ts': Buffer.from('export const x = 1\n') })
    await read(node.host, 'src/a.ts')
    const sent = node.sent()
    const { result } = await read(node.host, 'src/a.ts')
    expect(result).toMatchObject({ content: 'export const x = 1\n' })
    expect(node.readFile).toHaveBeenLastCalledWith({ project, relativePath: 'src/a.ts', ifNoneMatch: [node.oid('src/a.ts')] })
    expect(node.sent()).toBe(sent)

    node.write('src/a.ts', Buffer.from('export const x = 2\n'))
    expect((await read(node.host, 'src/a.ts')).result).toMatchObject({ content: 'export const x = 2\n' })
  })

  it('propagates readOnly from the remote node on initial and conditional notModified reads', async () => {
    const node = nodeWorkspace({ 'src/frozen.ts': Buffer.from('export const frozen = true\n') })
    node.setReadOnly('src/frozen.ts', true)
    expect((await read(node.host, 'src/frozen.ts')).result).toMatchObject({
      content: 'export const frozen = true\n',
      readOnly: true,
    })

    const sent = node.sent()
    expect((await read(node.host, 'src/frozen.ts')).result).toMatchObject({
      content: 'export const frozen = true\n',
      readOnly: true,
    })
    expect(node.sent()).toBe(sent)

    node.setReadOnly('src/frozen.ts', false)
    expect((await read(node.host, 'src/frozen.ts')).result?.readOnly).toBeUndefined()
  })

  it('surfaces a read failure instead of returning it as empty text, even with a cached copy', async () => {
    const node = nodeWorkspace({ 'src/a.ts': Buffer.from('x') })
    await read(node.host, 'src/a.ts')
    node.readFile.mockRejectedValue(new Error('node unreachable'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { result } = await read(node.host, 'src/a.ts')
    expect(result).toMatchObject({ content: '', error: 'node unreachable' })
    expect(warn).toHaveBeenCalled()
  })

  it('reports a file the node deleted as missing, not as its cached copy', async () => {
    const node = nodeWorkspace({ 'src/a.ts': Buffer.from('x') })
    await read(node.host, 'src/a.ts')
    node.remove('src/a.ts')
    expect((await read(node.host, 'src/a.ts')).result).toMatchObject({ content: '', error: 'missing' })
  })

  it('refuses text past the transfer cap without fetching it', async () => {
    const node = nodeWorkspace({ 'logs/huge.log': Buffer.alloc(10 * 1024 * 1024 + 1, 0x61) })
    expect((await read(node.host, 'logs/huge.log')).result).toMatchObject({ content: '', language: 'too-large' })
    expect(node.sent()).toBe(0)
  })

  it('relativizes a host-absolute path against the project root', async () => {
    // Chat file chips cite the agent's absolute path; it must not be resolved
    // against the project root a second time.
    const node = nodeWorkspace({ 'docs/a.md': Buffer.from('# hi\n') })
    await read(node.host, '/work/app/docs/a.md')
    expect(node.readFile).toHaveBeenCalledWith({ project, relativePath: 'docs/a.md', ifNoneMatch: [] })
  })

  describe('project media', () => {
    // File grants resolve against the app's data directory.
    beforeEach(() => { zoneState.userData = mkdtempSync(join(tmpdir(), 'rft-media-')) })
    afterEach(() => rmSync(zoneState.userData, { recursive: true, force: true }))

    it('answers with a granted local copy for preview and file actions, not a data URI', async () => {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])
      const docx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])
      const node = nodeWorkspace({ 'output/pic.png': png, 'docs/report.docx': docx })
      const image = await read(node.host, '/work/app/output/pic.png')
      expect(image.result?.language).toBe('image')
      expect(readFileSync(image.local!)).toEqual(png)
      expect(mediaFileGrants().has(image.local!)).toBe(true)

      const office = await read(node.host, 'docs/report.docx')
      expect(office.result?.language).toBe('office')
      expect(readFileSync(office.local!)).toEqual(docx)
    })

    it('reuses an unchanged image and refreshes a same-size edit within one millisecond', async () => {
      const node = nodeWorkspace({ 'output/pic.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]) })
      const first = await read(node.host, 'output/pic.png')
      const again = await read(node.host, 'output/pic.png')
      expect(again.local).toBe(first.local)
      expect(node.sent()).toBe(8)

      const edited = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 1, 1, 1])
      node.write('output/pic.png', edited)
      const changed = await read(node.host, 'output/pic.png')
      expect(changed.local).toBe(first.local)
      expect(readFileSync(changed.local!)).toEqual(edited)
    })

    it('fetches a video past the single-read cap in windows', async () => {
      const video = Buffer.alloc(11 * 1024 * 1024, 7)
      const node = nodeWorkspace({ 'media/run.mp4': video })
      const { result, local } = await read(node.host, 'media/run.mp4')
      expect(result?.language).toBe('video')
      expect(readFileSync(local!).equals(video)).toBe(true)
      expect(node.readFile.mock.calls.filter(([input]) => input.limit !== undefined)).toHaveLength(3)
    })

    it('refuses media past the transfer budget without fetching it', async () => {
      const readFile = vi.fn(async () => ({ content: Buffer.alloc(0), size: MAX_MEDIA_TRANSFER_BYTES + 1, mtimeMs: 1, tooLarge: true }))
      const { result, local } = await read(mockHost({ workspace: () => ({ readFile }) }), 'media/film.mp4')
      expect(result).toMatchObject({ content: '', language: 'too-large' })
      expect(local).toBeNull()
      expect(readFile).toHaveBeenCalledTimes(1)
    })

    it('does not fall back to a cached image when the node is offline or deleted it', async () => {
      const node = nodeWorkspace({ 'output/pic.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]) })
      await read(node.host, 'output/pic.png')
      node.readFile.mockRejectedValueOnce(new Error('node offline'))
      const offline = await read(node.host, 'output/pic.png')
      expect(offline.result).toMatchObject({ content: '', error: 'node offline' })
      expect(offline.local).toBeNull()

      node.remove('output/pic.png')
      expect((await read(node.host, 'output/pic.png')).result).toMatchObject({ content: '', error: 'missing' })
    })
  })

  describe('session sync zone', () => {
    beforeEach(() => { zoneState.userData = mkdtempSync(join(tmpdir(), 'rft-zone-')) })
    afterEach(() => rmSync(zoneState.userData, { recursive: true, force: true }))

    it('serves a node zone artifact from the desktop mirror instead of splicing it into the project', async () => {
      const readFile = vi.fn()
      const report = Buffer.from('# written on the node')
      const host = mockHost({
        workspace: () => ({ readFile }),
        getSyncZone: () => ({ syncRoot: '/home/node/.superone/node/sync', os: 'linux' }),
        artifactStat: async () => ({ exists: true, size: report.length, mtimeMs: 1_700_000_000_000 }),
        artifactGet: async () => ({ chunk: report.toString('base64'), total: report.length, mtimeMs: 1_700_000_000_000, eof: true }),
      })
      const result = await readRemoteProjectFile(host, 'remote:conn-1:/work/app', '/home/node/.superone/node/sync/s1/agent/report.md')
      expect(result).toMatchObject({ content: '# written on the node', language: 'markdown' })
      expect(readFile).not.toHaveBeenCalled()
    })

    it('serves zone media as a local-file URL to the mirror, whatever its size, instead of a capped data URI', async () => {
      // A data URI carries the whole file through IPC and into the DOM, so it
      // had a 10 MiB cap — and a screen recording clears that easily. The
      // mirror is a real file under a root the local-file protocol already
      // serves with range requests; the renderer only needs its URL.
      const video = Buffer.alloc(12 * 1024 * 1024, 7)
      const host = mockHost({
        workspace: () => ({ readFile: vi.fn() }),
        getSyncZone: () => ({ syncRoot: '/home/node/.superone/node/sync', os: 'linux' }),
        artifactStat: async () => ({ exists: true, size: video.length, mtimeMs: 1_700_000_000_000 }),
        artifactGet: async (_c: string, req: { offset: number; maxBytes: number }) => {
          const slice = video.subarray(req.offset, req.offset + req.maxBytes)
          return { chunk: slice.toString('base64'), total: video.length, mtimeMs: 1_700_000_000_000, eof: req.offset + slice.length >= video.length }
        },
      })
      const result = await readRemoteProjectFile(host, 'remote:conn-1:/work/app', '/home/node/.superone/node/sync/s1/recording/run.mp4')
      const mirror = join(zoneState.userData, 'sync', 's1', 'recording', 'run.mp4')
      expect(result).toEqual({ path: '/home/node/.superone/node/sync/s1/recording/run.mp4', content: `local-file://${mirror}`, language: 'video' })
      expect(existsSync(mirror)).toBe(true)
    })

    it('serves a zone docx as the mirror local-file URL', async () => {
      const docx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])
      const host = mockHost({
        workspace: () => ({ readFile: vi.fn() }),
        getSyncZone: () => ({ syncRoot: '/home/node/.superone/node/sync', os: 'linux' }),
        artifactStat: async () => ({ exists: true, size: docx.length, mtimeMs: 1_700_000_000_000 }),
        artifactGet: async () => ({ chunk: docx.toString('base64'), total: docx.length, mtimeMs: 1_700_000_000_000, eof: true }),
      })
      const result = await readRemoteProjectFile(host, 'remote:conn-1:/work/app', '/home/node/.superone/node/sync/s1/agent/notes.docx')
      expect(result?.language).toBe('office')
      expect(result?.content.startsWith('local-file://')).toBe(true)
    })

    it('does not mirror a zone office file past the preview cap', async () => {
      const artifactGet = vi.fn()
      const host = mockHost({
        workspace: () => ({ readFile: vi.fn() }),
        getSyncZone: () => ({ syncRoot: '/home/node/.superone/node/sync', os: 'linux' }),
        artifactStat: async () => ({ exists: true, size: OFFICE_PREVIEW_MAX_BYTES + 1, mtimeMs: 1 }),
        artifactGet,
      })
      const path = '/home/node/.superone/node/sync/s1/agent/deck.pptx'
      const result = await readRemoteProjectFile(host, 'remote:conn-1:/work/app', path)
      expect(result).toEqual({ path, content: '', language: 'too-large' })
      expect(artifactGet).not.toHaveBeenCalled()
    })

    it('reports a zone file neither side has as missing, not as an empty editor', async () => {
      const host = mockHost({
        workspace: () => ({ readFile: vi.fn() }),
        getSyncZone: () => ({ syncRoot: '/home/node/.superone/node/sync', os: 'linux' }),
        artifactStat: async () => ({ exists: false, size: 0, mtimeMs: 0 }),
        artifactGet: async () => { throw new Error('unreachable') },
      })
      const result = await readRemoteProjectFile(host, 'remote:conn-1:/work/app', '/home/node/.superone/node/sync/s1/agent/none.md')
      expect(result).toMatchObject({ content: '', error: 'missing' })
    })
  })

  it('saves text via workspace.writeFile', async () => {
    const writeFile = vi.fn().mockResolvedValue({ hash: 'abc' })
    const host = mockHost({
      workspace: () => ({ writeFile }),
    })
    expect(
      await saveRemoteProjectFile(host, 'remote:conn-1:/work/app', 'a.ts', 'hello'),
    ).toEqual({ ok: true })
    expect(writeFile).toHaveBeenCalledWith({
      project: { environmentId: 'env-1', projectId: 'proj-1' },
      relativePath: 'a.ts',
      content: 'hello',
    })
  })
})

describe('exportRemotePath', () => {
  const dirs: string[] = []
  beforeEach(() => resetRemoteProjectFileCache())
  afterEach(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs.length = 0
  })

  function exportHost() {
    const node = nodeWorkspace({ 'docs/a.md': Buffer.from('A'), 'docs/sub/b.txt': Buffer.from('B') })
    const tree: Record<string, WorkspaceEntry[]> = {
      '.': [{ name: 'docs', path: 'docs', type: 'directory' }],
      docs: [
        { name: 'a.md', path: 'docs/a.md', type: 'file' },
        { name: 'sub', path: 'docs/sub', type: 'directory' },
        { name: '.git', path: 'docs/.git', type: 'directory' },
      ],
      'docs/sub': [{ name: 'b.txt', path: 'docs/sub/b.txt', type: 'file' }],
    }
    const listDir = vi.fn(async (input: { relativePath: string }) => tree[input.relativePath] ?? [])
    return { node, host: mockHost({ workspace: () => ({ readFile: node.readFile, listDir }) }) }
  }

  it('copies a remote directory to disk through the preview cache', async () => {
    const { node, host } = exportHost()
    const dest = mkdtempSync(join(tmpdir(), 'remote-export-'))
    dirs.push(dest)

    await exportRemotePath(host, 'remote:conn-1:/work/app/docs', join(dest, 'docs'))
    expect(readFileSync(join(dest, 'docs/a.md'), 'utf8')).toBe('A')
    expect(readFileSync(join(dest, 'docs/sub/b.txt'), 'utf8')).toBe('B')
    expect(existsSync(join(dest, 'docs/.git'))).toBe(false)

    const sent = node.sent()
    await exportRemotePath(host, 'remote:conn-1:/work/app/docs/a.md', join(dest, 'again.md'))
    expect(readFileSync(join(dest, 'again.md'), 'utf8')).toBe('A')
    expect(node.sent()).toBe(sent)
  })

  it('rejects a path outside every registered project', async () => {
    const { host } = exportHost()
    await expect(exportRemotePath(host, 'remote:conn-1:/elsewhere/a.md', join(tmpdir(), 'never'))).rejects.toThrow('not in a remote project')
  })

  it('resolves a path under nested projects to the innermost one', async () => {
    const { node } = exportHost()
    const listDir = vi.fn(async (input: { project: { projectId: string }; relativePath: string }) =>
      input.project.projectId === 'proj-1' && input.relativePath === 'docs' ? [{ name: 'a.md', path: 'docs/a.md', type: 'file' }] : [])
    const host = mockHost({
      listProjects: vi.fn().mockResolvedValue([
        { projectId: 'outer', path: '/work', name: 'work' },
        { projectId: 'proj-1', path: '/work/app', name: 'app' },
      ]),
      workspace: () => ({ readFile: node.readFile, listDir }),
    })
    const dest = mkdtempSync(join(tmpdir(), 'remote-nested-'))
    dirs.push(dest)
    await exportRemotePath(host, 'remote:conn-1:/work/app/docs/a.md', join(dest, 'a.md'))
    expect(readFileSync(join(dest, 'a.md'), 'utf8')).toBe('A')
    expect(node.readFile).toHaveBeenCalledWith(expect.objectContaining({ relativePath: 'docs/a.md' }))
  })

  it('exports a folder beside the preview cache for a drop target', async () => {
    const { host } = exportHost()
    const copy = await localCopyOfRemotePath(host, 'remote:conn-1:/work/app/docs')
    dirs.push(dirname(copy))
    expect(copy.endsWith('/docs')).toBe(true)
    expect(readFileSync(join(copy, 'sub/b.txt'), 'utf8')).toBe('B')
  })
})
