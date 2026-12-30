import { createReadStream } from 'node:fs'
import { execFile } from 'node:child_process'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  ReviewCommitInfo,
  ReviewDetail,
  ReviewFileContentsPair,
  ReviewFileDiff,
  ReviewRepoInfo,
  ReviewWorkspaceData,
  ReviewWorkspaceFilter,
} from '@superone/shared/review-types'
import { GIT_UTF8_PATHS_ARGS } from '@superone/runtime/git/run'
import { CHANGE_ARGS, gitOutput, gitStream, parseChanges, privateEnv } from './review-git'
import { binaryFile, emptyIndex, refreshIndex, type CaptureIndex } from './worktree-index'
import { ensureShellPath } from '../shell-path'
import { normalizePosixPath, sumFileDiffTotals } from './patch-utils'
import { patchPage, singleSidePatch } from './review-patch'

const GIT_MAX_BUFFER = 24 * 1024 * 1024
const MAX_LSP_BYTES = 2 * 1024 * 1024

export interface GitRepoInfo {
  repoRoot: string
  objectsDir: string
}

async function execGit(
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string>,
): Promise<{ stdout: string; stderr: string; ok: boolean }> {
  await ensureShellPath()
  return new Promise((res) => {
    execFile(
      'git',
      [...GIT_UTF8_PATHS_ARGS, ...args],
      {
        cwd,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...extraEnv },
        maxBuffer: GIT_MAX_BUFFER,
      },
      (err, stdout, stderr) => {
        if (err) {
          res({ stdout: stdout ?? '', stderr: stderr ?? err.message, ok: false })
          return
        }
        res({ stdout: stdout ?? '', stderr: stderr ?? '', ok: true })
      },
    )
  })
}

export async function canonicalDirectory(dir: string): Promise<string> {
  try {
    return await realpath(dir)
  } catch {
    return resolve(dir)
  }
}

export async function resolveGitRepoInfo(cwd: string): Promise<GitRepoInfo | null> {
  const top = await execGit(cwd, ['rev-parse', '--show-toplevel'])
  if (!top.ok || !top.stdout.trim()) return null
  const repoRoot = await canonicalDirectory(top.stdout.trim())
  const common = await execGit(repoRoot, ['rev-parse', '--git-common-dir'])
  if (!common.ok || !common.stdout.trim()) return null
  const rawCommon = common.stdout.trim()
  const commonDir = isAbsolute(rawCommon) ? rawCommon : resolve(repoRoot, rawCommon)
  return {
    repoRoot,
    objectsDir: join(commonDir, 'objects'),
  }
}

export async function capturePrivateTreeSnapshot(
  repo: GitRepoInfo,
  snapshotDir: string,
  index: CaptureIndex = emptyIndex(),
): Promise<string | null> {
  return refreshIndex(repo, snapshotDir, index)
}

export async function diffPrivateTrees(
  repo: GitRepoInfo,
  snapshotDir: string,
  beforeTree: string,
  afterTree: string,
): Promise<ReviewFileDiff[]> {
  if (beforeTree === afterTree) return []
  const raw = await gitOutput(repo.repoRoot, [
    'diff', ...CHANGE_ARGS, '--text', beforeTree, afterTree,
  ], privateEnv(repo, snapshotDir))
  return parseChanges(raw)
}

function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8000)
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return true
  }
  return false
}

interface PorcelainFlags {
  staged: boolean
  unstaged: boolean
  untracked: boolean
  path: string
}

function parsePorcelainFlags(raw: string): Map<string, PorcelainFlags> {
  const map = new Map<string, PorcelainFlags>()
  const rows = raw.split('\0')
  for (let i = 0; i < rows.length; i++) {
    const line = rows[i]
    const [x, y] = line
    const cleanPath = line.slice(3)
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++
    if (!cleanPath) continue
    const untracked = x === '?' && y === '?'
    map.set(cleanPath, {
      staged: !untracked && x !== ' ',
      unstaged: !untracked && y !== ' ',
      untracked,
      path: cleanPath,
    })
  }
  return map
}

const IGNORED_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  'target',
  '.turbo',
  '.cache',
  'out',
])

async function getBranchName(repoRoot: string): Promise<string | null> {
  const res = await execGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (!res.ok) return null
  const name = res.stdout.trim()
  return name && name !== 'HEAD' ? name : null
}

async function detectBaseBranch(repoRoot: string): Promise<string | null> {
  const sym = await execGit(repoRoot, ['symbolic-ref', 'refs/remotes/origin/HEAD'])
  if (sym.ok && sym.stdout.trim()) {
    const ref = sym.stdout.trim().replace(/^refs\/remotes\/origin\//, '')
    if (ref) return ref
  }
  for (const candidate of ['main', 'master']) {
    const check = await execGit(repoRoot, ['rev-parse', '--verify', candidate])
    if (check.ok) return candidate
  }
  return null
}

async function getRecentCommits(repoRoot: string): Promise<ReviewCommitInfo[]> {
  const res = await execGit(repoRoot, ['log', '-n', '15', '--format=%H%x09%h%x09%s%x09%cr'])
  if (!res.ok || !res.stdout.trim()) return []
  const commits: ReviewCommitInfo[] = []
  for (const line of res.stdout.split('\n')) {
    if (!line.trim()) continue
    const [sha, shortSha, subject, relativeTime] = line.split('\t')
    if (sha && shortSha) {
      commits.push({ sha, shortSha, subject: subject ?? '', relativeTime: relativeTime ?? '' })
    }
  }
  return commits
}

async function discoverWorkspaceRepos(
  folderPath: string,
  mainRepo: GitRepoInfo | null,
): Promise<ReviewRepoInfo[]> {
  const repos: ReviewRepoInfo[] = []
  const seenRoots = new Set<string>()
  const canonicalFolder = await canonicalDirectory(folderPath)

  if (mainRepo) {
    seenRoots.add(mainRepo.repoRoot)
    repos.push({
      path: mainRepo.repoRoot,
      name: basename(mainRepo.repoRoot) || mainRepo.repoRoot,
      branch: await getBranchName(mainRepo.repoRoot),
      isMain: true,
    })
  }

  const scan = async (dir: string, depth: number) => {
    if (depth > 2) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || IGNORED_SCAN_DIRS.has(entry.name) || entry.name.startsWith('.')) {
        continue
      }
      const subDir = join(dir, entry.name)
      try {
        await stat(join(subDir, '.git'))
        const subRepo = await resolveGitRepoInfo(subDir)
        if (subRepo && !seenRoots.has(subRepo.repoRoot)) {
          seenRoots.add(subRepo.repoRoot)
          repos.push({
            path: subRepo.repoRoot,
            name: relative(canonicalFolder, subRepo.repoRoot) || basename(subRepo.repoRoot),
            branch: await getBranchName(subRepo.repoRoot),
            isMain: false,
          })
        }
      } catch {
        if (depth < 2) await scan(subDir, depth + 1)
      }
    }
  }

  await scan(canonicalFolder, 1)
  return repos
}

const summaries = new Map<string, { revision: string; isBinary: boolean; additions: number }>()

async function untrackedSummary(path: string, revision: string) {
  const cached = summaries.get(path)
  if (cached?.revision === revision) return cached
  const isBinary = await binaryFile(path)
  let additions = 0
  if (!isBinary) {
    let last = 10
    for await (const chunk of createReadStream(path)) {
      for (let i = 0; i < chunk.length; i++) if (chunk[i] === 10) additions++
      last = chunk[chunk.length - 1]
    }
    if (last !== 10) additions++
  }
  const summary = { revision, isBinary, additions }
  summaries.set(path, summary)
  if (summaries.size > 10000) summaries.delete(summaries.keys().next().value!)
  return summary
}

async function workingFile(path: string) {
  try {
    const info = await lstat(path, { bigint: true })
    return { info, revision: [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].join(':') }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return null
  }
}

export async function getWorkspaceFullDiff(
  folderPath: string,
  filter?: ReviewWorkspaceFilter,
): Promise<ReviewWorkspaceData> {
  const repo = await resolveGitRepoInfo(folderPath)
  const repos = await discoverWorkspaceRepos(folderPath, repo)
  if (!repo) {
    return {
      root: folderPath,
      isRepo: false,
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      repos,
    }
  }

  const mode = filter?.mode ?? 'uncommitted'
  const [currentBranch, baseBranch, recentCommits] = await Promise.all([
    getBranchName(repo.repoRoot),
    detectBaseBranch(repo.repoRoot),
    getRecentCommits(repo.repoRoot),
  ])

  const includeUntracked = mode === 'unstaged' || mode === 'uncommitted'
  const [status, args] = await Promise.all([
    mode === 'commit' || mode === 'branch' ? '' :
      gitOutput(repo.repoRoot, ['status', '--porcelain=v1', '-z', '-uall']),
    workspaceArgs(repo.repoRoot, filter ?? {}, baseBranch),
  ])
  const flagsByPath = parsePorcelainFlags(status)
  const raw = await gitOutput(repo.repoRoot, [...args, ...CHANGE_ARGS, '--'])
  const files: ReviewFileDiff[] = parseChanges(raw).map(({ versions, ...file }) => {
    const flags = flagsByPath.get(file.path)
    return {
      ...file, staged: !!flags?.staged, unstaged: !!flags?.unstaged, source: 'workspace-git',
      detail: file.isBinary ? undefined : {
        root: repo.repoRoot, path: file.path, oldPath: file.oldPath, filter: filter ?? {},
        revision: [versions?.before, versions?.after, versions?.oldMode, versions?.newMode].join(':'),
      },
    }
  })
  if (includeUntracked) {
    const seen = new Set(files.map((file) => file.path))
    const untracked = [...flagsByPath.values()].filter((entry) => entry.untracked && !seen.has(entry.path))
    const inspect = [...files.filter(file => file.status !== 'deleted'), ...untracked]
    let next = 0
    await Promise.all(Array.from({ length: Math.min(16, inspect.length) }, async () => {
      while (next < inspect.length) {
        const entry = inspect[next++]
        const { path } = entry
        const full = resolve(repo.repoRoot, path)
        const stat = await workingFile(full)
        if (!stat) continue
        const { info, revision } = stat
        if ('status' in entry) {
          if (entry.detail) entry.detail.revision += ':' + revision
          if (entry.isBinary) entry.size = Number(info.size)
          continue
        }
        if (!info.isFile() || await realpath(full) !== full) continue
        const { additions, isBinary } = await untrackedSummary(full, revision)
        files.push({
          path, status: 'added', additions, deletions: 0, isBinary, size: Number(info.size),
          patch: '', untracked: true, source: 'workspace-git',
          detail: isBinary ? undefined : {
            root: repo.repoRoot, path, untracked: true, filter: filter ?? {}, revision,
          },
        })
      }
    }))
  }
  if (!filter?.summaryOnly) {
    for (const file of files) {
      if (file.detail && 'root' in file.detail) file.patch = (await workspacePatch(file.detail, 0)).patch
    }
  }

  files.sort((a, b) => a.path.localeCompare(b.path))
  const totals = sumFileDiffTotals(files)
  return {
    root: repo.repoRoot,
    isRepo: true,
    files,
    totalAdditions: totals.additions,
    totalDeletions: totals.deletions,
    currentBranch,
    baseBranch,
    repos,
    recentCommits,
  }
}

async function workspaceArgs(root: string, filter: ReviewWorkspaceFilter, base?: string | null): Promise<string[]> {
  if (filter.mode === 'staged') return ['diff', '--cached']
  if (filter.mode === 'unstaged') return ['diff']
  if (filter.mode === 'commit' && filter.commitSha && /^[0-9a-f]{4,64}$/i.test(filter.commitSha)) {
    return ['show', '--format=', filter.commitSha]
  }
  if (filter.mode === 'branch') {
    const branch = base === undefined ? await detectBaseBranch(root) : base
    if (branch && !branch.startsWith('-')) return ['diff', branch + '...HEAD']
  }
  const head = await execGit(root, ['rev-parse', '--verify', 'HEAD'])
  if (head.ok) return ['diff', 'HEAD']
  // A repository without a commit can already have staged and unstaged edits.
  const empty = await gitOutput(root, ['hash-object', '-t', 'tree', '--stdin'], {}, '')
  return ['diff', empty.trim()]
}

export async function workspacePatch(detail: Extract<ReviewDetail, { root: string }>, offset: number) {
  const { root, path, oldPath, filter } = detail
  const full = resolveSafePath(root, path)
  if (!full || oldPath && !resolveSafePath(root, oldPath)) throw new Error('Invalid review path')
  if (detail.untracked || filter.mode === 'unstaged' || filter.mode === 'uncommitted' || !filter.mode) {
    const stat = await workingFile(full)
    if (stat && !detail.revision.endsWith(stat.revision)) throw new Error('Review has changed')
  }
  if (detail.untracked) {
    if ((await realpath(full)) !== full || !(await lstat(full)).isFile() || await binaryFile(full)) {
      throw new Error('Review path unavailable')
    }
    return patchPage(singleSidePatch(createReadStream(full), '+'), path, offset)
  }
  const args = await workspaceArgs(root, filter)
  const names = oldPath ? [oldPath, path] : [path]
  return patchPage(gitStream(root, ['--literal-pathspecs', ...args, '-M', '-U3', '--no-color',
    '--no-ext-diff', '--no-textconv', '--', ...names]), path, offset, oldPath)
}

function resolveSafePath(rootDir: string, relPath: string): string | null {
  const absRoot = resolve(rootDir)
  const target = resolve(absRoot, relPath)
  const rel = relative(absRoot, target)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    return null
  }
  return target
}

export async function getLocalFileContentsPair(
  folderPath: string,
  filePath: string,
  diskOnly = false,
): Promise<ReviewFileContentsPair> {
  const repo = diskOnly ? null : await resolveGitRepoInfo(folderPath)
  const baseRoot = repo?.repoRoot ?? folderPath
  const safePath = resolveSafePath(baseRoot, filePath)
  if (!safePath) return { oldContent: null, newContent: null, matchesDisk: false }

  let newContent: string | null = null
  try {
    const info = await lstat(safePath)
    if (info.isFile() && info.size <= MAX_LSP_BYTES && await realpath(safePath) === safePath) {
      const buf = await readFile(safePath)
      if (!isBinaryBuffer(buf)) newContent = buf.toString('utf-8')
    }
  } catch {
    newContent = null
  }

  let oldContent: string | null = null
  if (repo) {
    const normalized = normalizePosixPath(filePath)
    const showRes = await execGit(repo.repoRoot, ['show', `HEAD:${normalized}`])
    if (showRes.ok) oldContent = showRes.stdout
  }

  return { oldContent, newContent, matchesDisk: newContent !== null }
}
