import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  sanitizeGitRef as sanitizeGitRefCore,
  gitErrorMessage,
  parseShortstat,
  parseWorktreePorcelain,
  ghRun,
  gitRun,
  fetchRemoteCommands,
  checkoutExistingBranch,
  readLocalBranchNames,
  getGitHubRefStates,
  listGitMentionRefs,
  parseGitHubOwnerRepo,
  probeGitMentionCapabilities,
  type GitHubRefStateInput,
  type GitMentionRunners,
  activateWorktree as activateWorktreeAt,
  rollbackCollabWorktree,
  assignBranch as assignBranchAt,
  handoffPreview as handoffPreviewAt,
  handoffToMain as handoffToMainAt,
  exportBranchBundle,
  applyIncomingBranch,
  branchRelations,
  checkoutHolding,
  discardUpload,
  readBranchTipsWithChanges,
  readBundleHaves,
  readAncestryPage,
  readGitRemotes,
  readRemoteBranches,
  presentCommits as commitsPresent,
  uploadedBundlePath,
  writeBundleChunk,
  samePath,
  worktreeGit,
  worktreeInfoFromPorcelain,
  type ActivateWorktreeInput,
  type ActivateWorktreeResult,
  type AssignBranchResult,
  type HandoffPreview,
  type HandoffResult,
  type GitRemote,
  type RemoteBranchTip,
  type WorktreeGit,
} from '@superone/runtime/git'
import type { WorkspaceProjects } from './workspace-projects'
import type { GitHubItemState, GitMentionCapabilities, GitMentionRefKind, GitMentionRefsResult } from '@superone/shared/git-mention-query'
import type { BranchImportConflictMode, BranchImportResult, BranchRelation, BranchTip, GitBundleExportResult, WorktreeInfo } from '@superone/shared/agent-types'

/** GitHub round-trips for `@gh`; a popup must never wait longer than this. */
const GH_TIMEOUT_MS = 15_000
/** Incoming tips one `git.branchRelations` call classifies. */
const MAX_RELATION_ITEMS = 200

export { parseShortstat } from '@superone/runtime/git'
export type { ActivateWorktreeInput, ActivateWorktreeResult, AssignBranchResult, HandoffPreview, HandoffResult }

export interface GitStatusResult {
  isRepo: boolean
  branch: string | null
  /** Commit label for a detached checkout. */
  head?: string
  dirty: boolean
  ahead: number
  behind: number
  porcelain: string
  /** Tracked diff shortstat (0 when clean / unavailable). */
  insertions?: number
  deletions?: number
  /** With `divergence`: the tracked ref (`origin/main`); null when the branch tracks none. */
  upstream?: string | null
  /** With `divergence`: commits not on `upstream`, or on no remote when there is none. */
  unpushedCommits?: number
}

export interface GitStatusOptions {
  /** Also report what the checkout has that its remote lacks (one more `git` call without an upstream). */
  divergence?: boolean
}

export interface GitDiffResult {
  diff: string
}

export interface WorktreeListEntry {
  path: string
  branch: string | null
  bare: boolean
  head?: string
}

export interface WorkspaceGitServiceOptions {
  /** Process runners; a host may wrap them (e.g. to spawn on its login-shell PATH). */
  gitRun?: typeof gitRun
  ghRun?: typeof ghRun
}

/** Reject flag injection; wrap core errors with invalid_argument for RPC. */
export function sanitizeGitRef(ref: string): string {
  try {
    return sanitizeGitRefCore(ref)
  } catch (err) {
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
      code: 'invalid_argument',
    })
  }
}

/** Git spawn failures stay `internal`. A refusal we raised keeps its code. */
function keptGitCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code
  return code === 'failed_precondition' || code === 'invalid_argument' || code === 'not_found' ? code : 'internal'
}

export class WorkspaceGitService {
  private readonly git: WorktreeGit
  private readonly runGh: typeof ghRun

  constructor(
    private readonly projects: WorkspaceProjects,
    opts: WorkspaceGitServiceOptions = {},
  ) {
    this.git = worktreeGit(opts.gitRun ?? gitRun)
    this.runGh = opts.ghRun ?? ghRun
  }

  private read(cwd: string, args: string[]): Promise<string> {
    return this.git.read(cwd, args)
  }

  private write(cwd: string, args: string[]): Promise<string> {
    return this.git.write(cwd, args)
  }

  private async isGitWorktree(cwd: string): Promise<boolean> {
    try {
      await this.read(cwd, ['rev-parse', '--is-inside-work-tree'])
      return true
    } catch {
      return false
    }
  }

  private root(projectId: string): string {
    const p = this.projects.get(projectId)
    if (!p) throw Object.assign(new Error('project not found'), { code: 'not_found' })
    return p.path
  }

  async status(projectId: string, opts?: GitStatusOptions): Promise<GitStatusResult> {
    const cwd = this.root(projectId)
    const result = await this.statusForCwd(cwd, opts)
    if (result.isRepo) this.projects.touch(projectId)
    return result
  }

  /** Status for an arbitrary allowed worktree path of this project (or project root). */
  async statusAt(projectId: string, absolutePath?: string | null, opts?: GitStatusOptions): Promise<GitStatusResult> {
    if (!absolutePath) return this.status(projectId, opts)
    const cwd = await this.assertRepoWorktreePath(projectId, absolutePath)
    return this.statusForCwd(cwd, opts)
  }

  /**
   * Fast path for status-bar / file-tree: one `git status -b --porcelain` (no --ignored).
   * --ignored walks the whole tree of ignored paths and dominates remote latency.
   */
  private async statusForCwd(cwd: string, opts?: GitStatusOptions): Promise<GitStatusResult> {
    if (!existsSync(join(cwd, '.git')) && !(await this.isGitWorktree(cwd))) {
      return { isRepo: false, branch: null, dirty: false, ahead: 0, behind: 0, porcelain: '' }
    }
    try {
      // Single process: branch header + file lines. No --ignored (expensive on large trees).
      const raw = await this.read(cwd, ['status', '--porcelain=v1', '-b', '-uall'])
      const parsed = parseBranchPorcelain(raw)
      const dirty = parsed.porcelain.trim().length > 0
      // shortstat only when dirty — clean trees skip the extra git invocation.
      const shortstat = dirty ? await this.shortstatAt(cwd) : { insertions: 0, deletions: 0 }
      return {
        isRepo: true,
        branch: parsed.branch,
        ...(parsed.branch === null
          ? { head: (await this.read(cwd, ['rev-parse', '--short=7', 'HEAD'])).trim() }
          : {}),
        dirty,
        ahead: parsed.ahead,
        behind: parsed.behind,
        porcelain: parsed.porcelain,
        insertions: shortstat.insertions,
        deletions: shortstat.deletions,
        ...(opts?.divergence ? await this.divergenceAt(cwd, raw, parsed.ahead) : {}),
      }
    } catch (err) {
      // stderr carries the reason the desktop status bar shows (license,
      // dubious ownership…); the process error's message is just "Command failed".
      throw Object.assign(new Error(gitErrorMessage(err) || 'git status failed'), {
        code: 'internal',
      })
    }
  }

  /**
   * What the checkout has that its remote lacks: commits ahead of the tracked
   * ref, or, without one, commits on no remote at all. A failed count stays
   * unknown (absent) rather than reading as nothing unpushed.
   */
  private async divergenceAt(cwd: string, raw: string, ahead: number): Promise<{ upstream: string | null; unpushedCommits?: number }> {
    const upstream = parseBranchUpstream(raw)
    if (upstream) return { upstream, unpushedCommits: ahead }
    try {
      const count = Number((await this.read(cwd, ['rev-list', '--count', 'HEAD', '--not', '--remotes'])).trim())
      return { upstream: null, ...(Number.isSafeInteger(count) ? { unpushedCommits: count } : {}) }
    } catch {
      return { upstream: null }
    }
  }

  private async shortstatAt(cwd: string): Promise<{ insertions: number; deletions: number }> {
    try {
      return parseShortstat(await this.read(cwd, ['diff', 'HEAD', '--shortstat']))
    } catch {
      return { insertions: 0, deletions: 0 }
    }
  }

  async diff(projectId: string, opts?: { staged?: boolean; path?: string; cwd?: string }): Promise<GitDiffResult> {
    const cwd = opts?.cwd ? await this.assertRepoWorktreePath(projectId, opts.cwd) : this.root(projectId)
    const args = ['diff']
    if (opts?.staged) args.push('--cached')
    if (opts?.path) {
      if (opts.path.startsWith('/') || opts.path.includes('..')) {
        throw Object.assign(new Error('invalid diff path'), { code: 'invalid_argument' })
      }
      args.push('--', opts.path)
    }
    try {
      const diff = await this.read(cwd, args)
      this.projects.touch(projectId)
      return { diff }
    } catch (err) {
      throw Object.assign(new Error((err as Error).message || 'git diff failed'), { code: 'internal' })
    }
  }

  async branches(
    projectId: string,
    absolutePath?: string | null,
  ): Promise<{ current: string | null; branches: string[] }> {
    const cwd = absolutePath
      ? await this.assertRepoWorktreePath(projectId, absolutePath)
      : this.root(projectId)
    try {
      const branches = await readLocalBranchNames((args) => this.read(cwd, args))
      let current: string | null = null
      try {
        current = (await this.read(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
      } catch {
        current = null
      }
      return { current, branches }
    } catch (err) {
      throw Object.assign(new Error((err as Error).message || 'git branch failed'), { code: 'internal' })
    }
  }

  /** Checkout existing branch (or create with create=true). Operates at project root or allowed worktree. */
  async switchBranch(
    projectId: string,
    branch: string,
    opts?: { create?: boolean; absolutePath?: string | null },
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      const cwd = opts?.absolutePath
        ? await this.assertRepoWorktreePath(projectId, opts.absolutePath)
        : this.root(projectId)
      const safe = sanitizeGitRef(branch)
      if (opts?.create) {
        try {
          await this.read(cwd, ['rev-parse', '--verify', 'HEAD'])
        } catch {
          return {
            ok: false,
            error:
              'Cannot create a new branch before the first commit. Commit once, then create the branch.',
          }
        }
        await this.write(cwd, ['checkout', '-b', safe])
      } else {
        await checkoutExistingBranch((args) => this.write(cwd, args), branch)
      }
      this.projects.touch(projectId)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: gitErrorMessage(err) }
    }
  }

  /** `@git` / `@gh` popup rows; `absolutePath` narrows to a linked worktree of the project. */
  async mentionRefs(
    projectId: string,
    kind: GitMentionRefKind,
    query: string,
    absolutePath?: string | null,
  ): Promise<GitMentionRefsResult> {
    return listGitMentionRefs(kind, query, await this.mentionRunners(projectId, absolutePath))
  }

  /** What the `@git` / `@gh` portals may offer for the project (or one of its worktrees). */
  async mentionCapabilities(projectId: string, absolutePath?: string | null): Promise<GitMentionCapabilities> {
    return probeGitMentionCapabilities(await this.mentionRunners(projectId, absolutePath))
  }

  async refStates(
    projectId: string,
    repoIdentity: string | null | undefined,
    refs: readonly GitHubRefStateInput[],
    absolutePath?: string | null,
  ): Promise<Record<string, GitHubItemState>> {
    const repo = parseGitHubOwnerRepo(repoIdentity)
    if (!repo || refs.length === 0) return {}
    const { gh } = await this.mentionRunners(projectId, absolutePath)
    if (!gh) return {}
    return getGitHubRefStates(repo.owner, repo.name, refs, gh)
  }

  private async mentionRunners(projectId: string, absolutePath?: string | null): Promise<GitMentionRunners> {
    const cwd = absolutePath
      ? await this.assertRepoWorktreePath(projectId, absolutePath)
      : this.root(projectId)
    return {
      git: (args) => this.read(cwd, args),
      gh: (args) => this.runGh(cwd, args, GH_TIMEOUT_MS),
    }
  }

  /** `git init` at the project root. A folder that is already a repository is left as it is. */
  async init(projectId: string): Promise<{ ok: true }> {
    const folderPath = this.root(projectId)
    if (await this.isGitWorktree(folderPath)) return { ok: true }
    await this.write(folderPath, ['init'])
    this.projects.touch(projectId)
    return { ok: true }
  }

  async worktrees(projectId: string): Promise<WorktreeListEntry[]> {
    const cwd = this.root(projectId)
    try {
      return parseWorktreePorcelain(await this.read(cwd, ['worktree', 'list', '--porcelain']))
    } catch {
      return []
    }
  }

  /** The project's checkouts as the working-directory picker lists them; a non-repository has none. */
  async worktreeInfo(projectId: string): Promise<WorktreeInfo> {
    const cwd = this.root(projectId)
    try {
      return worktreeInfoFromPorcelain(await this.read(cwd, ['worktree', 'list', '--porcelain']), cwd)
    } catch {
      return { isWorktree: false, currentBranch: '', entries: [] }
    }
  }

  async checkedOutBranches(projectId: string): Promise<string[]> {
    const branches: string[] = []
    for (const wt of await this.worktrees(projectId)) {
      if (wt.branch) branches.push(wt.branch)
    }
    return branches
  }

  /**
   * Ensure absolutePath is the project root or a git worktree of the same repo.
   */
  async assertRepoWorktreePath(projectId: string, worktreePath: string): Promise<string> {
    if (!worktreePath || typeof worktreePath !== 'string') {
      throw Object.assign(new Error('worktreePath required'), { code: 'invalid_argument' })
    }
    if (worktreePath.includes('\0') || worktreePath.includes('..')) {
      throw Object.assign(new Error('invalid worktree path'), { code: 'invalid_argument' })
    }
    const abs = resolve(worktreePath)
    const main = resolve(this.root(projectId))
    if (samePath(abs, main)) return existsSync(abs) ? realpathSync(abs) : abs

    const listed = await this.worktrees(projectId)
    for (const wt of listed) {
      if (samePath(abs, wt.path)) {
        return existsSync(abs) ? realpathSync(abs) : resolve(wt.path)
      }
    }

    // Fallback: same git-common-dir as project
    try {
      if (existsSync(abs) && (await this.isGitWorktree(abs))) {
        const commonA = resolve(abs, (await this.read(abs, ['rev-parse', '--git-common-dir'])).trim())
        const commonB = resolve(main, (await this.read(main, ['rev-parse', '--git-common-dir'])).trim())
        if (samePath(commonA, commonB)) {
          return realpathSync(abs)
        }
      }
    } catch {
      /* deny */
    }
    throw Object.assign(new Error('path is not a worktree of this project'), {
      code: 'invalid_argument',
    })
  }

  /** Whether cwd may be used for agent turns (project root or known worktree). */
  async isAllowedSessionCwd(projectId: string, cwd: string | null | undefined): Promise<boolean> {
    if (!cwd) return true
    try {
      await this.assertRepoWorktreePath(projectId, cwd)
      return true
    } catch {
      return false
    }
  }

  async activateWorktree(projectId: string, input: ActivateWorktreeInput): Promise<ActivateWorktreeResult> {
    const { mode, branchName, carryLocalChanges } = input
    if (mode === 'branch' && (!branchName || !branchName.trim())) {
      throw Object.assign(new Error('Branch name is required for branch mode'), {
        code: 'invalid_argument',
      })
    }
    const folderPath = this.root(projectId)
    if (!(await this.isGitWorktree(folderPath))) {
      throw Object.assign(new Error('project is not a git repository'), { code: 'failed_precondition' })
    }

    const baseBranch = sanitizeGitRef(input.baseBranch)
    const safeBranchName =
      mode === 'branch' ? sanitizeGitRef(branchName!.trim()) : undefined
    try {
      const result = await activateWorktreeAt(this.git, folderPath, {
        baseBranch,
        mode,
        branchName: safeBranchName,
        carryLocalChanges,
        ifExists: input.ifExists,
        isOccupied: input.isOccupied,
      })
      this.projects.touch(projectId)
      return result
    } catch (err) {
      throw Object.assign(new Error(gitErrorMessage(err) || 'git worktree add failed'), {
        code: keptGitCode(err),
      })
    }
  }

  /**
   * Remove a collaboration checkout and its branch after session creation was
   * rejected. The RPC handler clears the activate receipt.
   */
  async rollbackWorktree(
    projectId: string,
    input: { path: string; branchName?: string; isOccupied: (path: string) => boolean },
  ): Promise<void> {
    const folderPath = this.root(projectId)
    try {
      await rollbackCollabWorktree(this.git, folderPath, {
        path: input.path,
        branchName: input.branchName ? sanitizeGitRef(input.branchName) : undefined,
        isOccupied: input.isOccupied,
      })
    } catch (err) {
      throw Object.assign(new Error(gitErrorMessage(err) || 'git worktree rollback failed'), {
        code: keptGitCode(err),
      })
    }
  }

  async fetch(projectId: string, remote: string): Promise<void> {
    const folderPath = this.root(projectId)
    const { fetch, setHead } = fetchRemoteCommands(remote)
    try {
      await this.write(folderPath, fetch)
    } catch (err) {
      throw Object.assign(new Error(gitErrorMessage(err) || 'git fetch failed'), { code: 'failed_precondition' })
    }
    try {
      await this.write(folderPath, setHead)
    } catch {
      /* the remote may have no default branch to point at */
    }
  }

  /** Best-effort cleanup after a failed session.fork worktree path. */
  async removeWorktree(projectId: string, worktreePath: string): Promise<void> {
    const folderPath = this.root(projectId)
    try {
      await this.write(folderPath, ['worktree', 'remove', '--force', worktreePath])
    } catch {
      /* ignore — caller already failed for another reason */
    }
  }

  async assignBranch(projectId: string, worktreePath: string, rawName: string): Promise<AssignBranchResult> {
    const wt = await this.assertRepoWorktreePath(projectId, worktreePath)
    return assignBranchAt(this.git, wt, rawName)
  }

  async handoffPreview(projectId: string, worktreePath: string): Promise<HandoffPreview | null> {
    try {
      return await handoffPreviewAt(this.git, await this.assertRepoWorktreePath(projectId, worktreePath))
    } catch {
      return null
    }
  }

  async handoffToMain(projectId: string, worktreePath: string): Promise<HandoffResult> {
    try {
      return await handoffToMainAt(this.git, await this.assertRepoWorktreePath(projectId, worktreePath))
    } catch (err) {
      return { ok: false, reason: 'error', error: gitErrorMessage(err) }
    }
  }

  /**
   * Bundle a branch for another machine; `haves` are commits the receiver
   * already has. A named branch is read from the checkout that has it, so its
   * uncommitted work can ride along; otherwise the checkout's current branch.
   */
  async exportBundle(
    projectId: string,
    input: { absolutePath?: string | null; branch?: string; haves: string[]; includeWorkingTree: boolean },
  ): Promise<GitBundleExportResult> {
    const root = this.root(projectId)
    const cwd = input.absolutePath
      ? await this.assertRepoWorktreePath(projectId, input.absolutePath)
      : input.branch ? await checkoutHolding(this.git, root, input.branch) : root
    return exportBranchBundle(this.git, cwd, {
      haves: input.haves,
      includeWorkingTree: input.includeWorkingTree,
      ...(input.branch ? { branch: input.branch } : {}),
    })
  }

  /** Recent local branches, with the uncommitted work of the checkouts that have them. */
  async branchTips(projectId: string): Promise<{ branches: BranchTip[] }> {
    return { branches: await readBranchTipsWithChanges(this.git, this.root(projectId)) }
  }

  /** Remotes a controller may fetch and list branches from. */
  async remotes(projectId: string): Promise<{ remotes: GitRemote[] }> {
    return { remotes: await readGitRemotes(this.git, this.root(projectId)) }
  }

  /** `remote`'s remote-tracking branches as of the last fetch. */
  async remoteBranches(projectId: string, remote: string): Promise<{ branches: RemoteBranchTip[]; fetchedAt?: number }> {
    return readRemoteBranches(this.git, this.root(projectId), remote)
  }

  /** Commits this repository already has, for a sender to bundle against. */
  async bundleHaves(projectId: string): Promise<{ haves: string[] }> {
    return { haves: await readBundleHaves(this.git, this.root(projectId)) }
  }

  /** One newest-first page of commits on `branch`, for finding a shared ancestor. */
  async revList(projectId: string, branch: string, skip: number, maxCount: number): Promise<{ commits: string[] }> {
    const root = this.root(projectId)
    const cwd = await checkoutHolding(this.git, root, branch)
    return { commits: await readAncestryPage(this.git, cwd, branch, skip, maxCount) }
  }

  /** Which of `commits` this repository has. */
  async presentCommits(projectId: string, commits: string[]): Promise<{ present: string[] }> {
    return { present: await commitsPresent(this.git, this.root(projectId), commits) }
  }

  /** Where incoming tips stand against this repository's branches. */
  async branchRelations(
    projectId: string,
    items: Array<{ localName: string; head: string }>,
  ): Promise<{ relations: Array<{ relation: BranchRelation; behind?: number; ahead?: number }> }> {
    const root = this.root(projectId)
    const valid = items.slice(0, MAX_RELATION_ITEMS)
      .filter((item) => typeof item.localName === 'string' && item.localName && typeof item.head === 'string')
    return { relations: await branchRelations(this.git, root, valid) }
  }

  /** One chunk of a bundle a controller sends for {@link applyIncomingBranch}. */
  uploadBundle(projectId: string, input: { uploadId: string; offset: number; chunk: string }): { size: number } {
    this.root(projectId)
    return writeBundleChunk(input.uploadId, input.offset, Buffer.from(input.chunk, 'base64'))
  }

  /** Land an uploaded bundle (or commits already here) as a branch of the project. */
  async applyIncomingBranch(projectId: string, input: {
    upload?: { uploadId: string; size: number } | null
    localName: string
    head: string
    snapshot: string | null
    onDiverged?: BranchImportConflictMode
    createOnly?: boolean
    upstream?: { remote: string; ref: string }
  }): Promise<BranchImportResult> {
    const root = this.root(projectId)
    try {
      const bundlePath = input.upload ? uploadedBundlePath(input.upload.uploadId, input.upload.size) : null
      const result = await applyIncomingBranch(this.git, root, {
        bundlePath,
        localName: input.localName,
        head: input.head,
        snapshot: input.snapshot,
        ...(input.onDiverged ? { onDiverged: input.onDiverged } : {}),
        ...(input.createOnly ? { createOnly: true } : {}),
        ...(input.upstream ? { upstream: input.upstream } : {}),
      })
      if (result.ok) this.projects.touch(projectId)
      return result
    } finally {
      if (input.upload) discardUpload(input.upload.uploadId)
    }
  }

  repoIdentity(projectId: string): string | null {
    return this.projects.get(projectId)?.repoIdentity ?? null
  }

  async resolveHeadTarget(projectId: string, absolutePath?: string | null): Promise<{ dir: string; file: string } | null> {
    const cwd = absolutePath ? await this.assertRepoWorktreePath(projectId, absolutePath) : this.root(projectId)
    try {
      const raw = (await this.read(cwd, ['rev-parse', '--git-path', 'HEAD'])).trim()
      if (!raw) return null
      const full = resolve(cwd, raw)
      return { dir: dirname(full), file: basename(full) }
    } catch {
      return null
    }
  }
}

/**
 * Parse `git status --porcelain=v1 -b` output into branch metadata + file lines.
 * Header examples:
 *   ## main
 *   ## main...origin/main [ahead 1, behind 2]
 *   ## HEAD (no branch)
 */
/** `origin/main` of a `## main...origin/main [ahead 1]` status header; null when the branch tracks none. */
export function parseBranchUpstream(raw: string): string | null {
  const header = raw.startsWith('## ') ? raw.slice(3, raw.indexOf('\n') === -1 ? undefined : raw.indexOf('\n')) : ''
  const upstream = header.split('...')[1]?.split(/\s+/)[0]
  return upstream || null
}

export function parseBranchPorcelain(raw: string): {
  branch: string | null
  ahead: number
  behind: number
  porcelain: string
} {
  const lines = raw.length === 0 ? [] : raw.split('\n')
  if (lines.length === 0 || !lines[0]!.startsWith('## ')) {
    return { branch: null, ahead: 0, behind: 0, porcelain: raw }
  }
  const header = lines[0]!.slice(3).trim()
  let branch: string | null = null
  if (header.startsWith('HEAD') || header.includes('(no branch)')) {
    branch = null
  } else {
    // Take the local ref before "..." (upstream) or first whitespace/bracket.
    const cut = header.split('...')[0] ?? header
    branch = cut.split(/\s+/)[0] || null
  }
  const aheadM = header.match(/ahead (\d+)/)
  const behindM = header.match(/behind (\d+)/)
  const ahead = aheadM ? Number(aheadM[1]) || 0 : 0
  const behind = behindM ? Number(behindM[1]) || 0 : 0
  const porcelain = lines.slice(1).join('\n')
  return { branch, ahead, behind, porcelain }
}
