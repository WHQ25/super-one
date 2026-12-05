import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { NewSessionWorktreeSelection } from '@superone/shared/session-location'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { activateWorktree, worktreeGit, type WorktreeGit } from '../git/worktree-ops'
import { sanitizeGitRef } from '../git/sanitize-ref'

export interface ResolvedAutomationWorktree {
  cwd: string
  isWorktree: boolean
  worktreePath: string | null
  gitBranch: string | null
}

function slugifyAutomationName(name?: string): string {
  const cleaned = (name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return cleaned || 'auto'
}

async function branchRefExists(git: WorktreeGit, folderPath: string, branchName: string): Promise<boolean> {
  try {
    await git.read(folderPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branchName}`])
    return true
  } catch {
    return false
  }
}

async function allocateBranchName(
  git: WorktreeGit,
  folderPath: string,
  requested: string,
  automationName?: string,
): Promise<string> {
  const trimmed = requested.trim()
  const base = trimmed ? sanitizeGitRef(trimmed) : sanitizeGitRef(`auto/${slugifyAutomationName(automationName)}`)
  if (trimmed && !(await branchRefExists(git, folderPath, base))) {
    return base
  }
  const stamp = Math.floor(Date.now() / 1000).toString(36)
  for (let i = 0; i < 20; i++) {
    const candidate = i === 0 ? `${base}-${stamp}` : `${base}-${stamp}-${i + 1}`
    if (!(await branchRefExists(git, folderPath, candidate))) {
      return candidate
    }
  }
  return `${base}-${stamp}-${randomUUID().slice(0, 6)}`
}

export async function resolveAutomationWorktree(
  projectPath: string,
  worktree: NewSessionWorktreeSelection | undefined,
  options?: {
    git?: WorktreeGit
    automationName?: string
  },
): Promise<ResolvedAutomationWorktree> {
  if (!worktree || worktree.kind === 'local') {
    return {
      cwd: projectPath,
      isWorktree: false,
      worktreePath: null,
      gitBranch: null,
    }
  }

  const git = options?.git ?? worktreeGit()

  if (worktree.kind === 'existing') {
    const hostPath = (parseRemoteProjectKey(worktree.path)?.path ?? worktree.path).trim()
    if (!hostPath || !existsSync(hostPath)) {
      throw Object.assign(
        new Error(`Worktree path does not exist: ${hostPath || '(empty)'}`),
        { code: 'failed_precondition' },
      )
    }
    const explicitBranch = worktree.branch?.trim() || null
    const detectedBranch = explicitBranch
      ?? await git.read(hostPath, ['symbolic-ref', '--short', 'HEAD']).then((s) => s.trim() || null, () => null)
    return {
      cwd: hostPath,
      isWorktree: true,
      worktreePath: hostPath,
      gitBranch: detectedBranch,
    }
  }

  const baseBranch = sanitizeGitRef(worktree.baseBranch.trim() || 'HEAD')
  if (worktree.mode === 'branch') {
    const branchName = await allocateBranchName(git, projectPath, worktree.branchName, options?.automationName)
    const activated = await activateWorktree(git, projectPath, {
      baseBranch,
      mode: 'branch',
      branchName,
      carryLocalChanges: worktree.carryLocalChanges,
    })
    return {
      cwd: activated.path,
      isWorktree: true,
      worktreePath: activated.path,
      gitBranch: activated.recordedBranch,
    }
  }

  if (worktree.mode === 'attach') {
    const activated = await activateWorktree(git, projectPath, {
      baseBranch,
      mode: 'attach',
      carryLocalChanges: worktree.carryLocalChanges,
      ifExists: 'reuse',
    })
    return {
      cwd: activated.path,
      isWorktree: true,
      worktreePath: activated.path,
      gitBranch: activated.recordedBranch,
    }
  }

  const activated = await activateWorktree(git, projectPath, {
    baseBranch,
    mode: 'detach',
    carryLocalChanges: worktree.carryLocalChanges,
  })
  return {
    cwd: activated.path,
    isWorktree: true,
    worktreePath: activated.path,
    gitBranch: activated.recordedBranch,
  }
}
