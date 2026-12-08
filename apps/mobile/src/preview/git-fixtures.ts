import type { GitDirtyStatus, WorktreeInfo } from '@superone/shared/agent-types'
import type { WorktreeSessionInfo } from '../ui/worktree-session-sections'
import type { ShellGitInfo } from '../project-types'

/**
 * One repository the whole preview agrees on, so the chips, the working
 * directory sheet and the branch sheet describe the same checkout. It has to
 * be rich enough to reach every state: a detached worktree, a branch that is
 * already checked out elsewhere (which blocks `attach`), and a dirty tree.
 */
export const PREVIEW_GIT_INFO: ShellGitInfo = {
  branch: 'feat/mobile-ui',
  ahead: 2,
  behind: 1,
  // Four-digit insertions on purpose: only then does the thousands separator show.
  dirty: { files: 27, insertions: 1231, deletions: 75 },
}

export const PREVIEW_WORKTREE_INFO: WorktreeInfo = {
  isWorktree: false,
  currentBranch: 'feat/mobile-ui',
  entries: [
    { path: '/workspace/super-one', branch: 'feat/mobile-ui', head: 'aa11bb22cc33dd44', isMain: true, isCurrent: true },
    { path: '/workspace/.worktrees/review', branch: 'review/pr-482', head: '4c8e0b19a7f3', isMain: false, isCurrent: false },
    { path: '/workspace/.worktrees/long', branch: 'feat/optimize-skill-and-prompt-for-agent-collaboration-handoff', head: '7d2e9a4c1b06', isMain: false, isCurrent: false },
    { path: '/workspace/.worktrees/detached', branch: '', head: '9f3c1d7e5a20', isMain: false, isCurrent: false },
  ],
}

/** Dirty worktrees carry a diff line; the clean detached one has no second line. */
export const PREVIEW_WORKTREE_DIRTY: Record<string, GitDirtyStatus> = {
  '/workspace/.worktrees/review': { files: 4, insertions: 128, deletions: 17 },
  '/workspace/.worktrees/long': { files: 67, insertions: 1843, deletions: 212 },
}

export const PREVIEW_BRANCHES = [
  'main', 'feat/mobile-ui', 'review/pr-482', 'release/1.4',
  'fix/pairing-timeout', 'chore/dependency-bump',
]

/** `release/1.4` is checked out in another worktree, so `attach` must refuse it. */
export const PREVIEW_CHECKED_OUT = ['feat/mobile-ui', 'review/pr-482', 'release/1.4']

/** Switching to a branch the dirty tree blocks, so the sheet's error path is reachable. */
export const PREVIEW_BLOCKED_BRANCH = 'main'

export async function previewSwitchBranch(branch: string): Promise<void> {
  if (branch === PREVIEW_BLOCKED_BRANCH) {
    throw new Error('error: Your local changes to "src/ui/git-chips.tsx" would be overwritten by checkout.')
  }
}

/**
 * Started worktree sessions: one on a branch whose handoff is refused (the main
 * checkout is dirty), one detached whose handoff also carries its commits.
 */
export function previewWorktreeSession(detached: boolean): WorktreeSessionInfo {
  const path = detached ? '/workspace/.worktrees/detached' : '/workspace/.worktrees/review'
  return {
    worktreePath: path,
    label: detached ? '9f3c1d7' : 'review/pr-482',
    detached,
    dirty: PREVIEW_WORKTREE_DIRTY[path] ?? { files: 0, insertions: 0, deletions: 0 },
    onAssignBranch: async (name) => ({ ok: true, branch: name }),
    loadHandoffPreview: async () => detached ? { files: 3, insertions: 42, deletions: 6 } : PREVIEW_WORKTREE_DIRTY[path] ?? null,
    onHandoff: async () => detached ? { ok: true } : { ok: false, reason: 'local-dirty' },
  }
}
