/**
 * Disk use of SuperOne-created worktrees (`~/.worktrees/<repo>/<name>`) and
 * removal of the ones nothing points at any more. Async throughout: a
 * worktree with installed dependencies holds hundreds of thousands of files.
 * See docs/features/worktree-space.md.
 */

import { lstat, readdir, rmdir } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { removeWorktree, type WorktreeGit } from '@superone/runtime/git'
import type { StorageWorktree, StorageWorktreeRemoval } from '@superone/shared/desktop-storage'
import { StorageScanCancelledError } from './storage-fs'

export interface WorktreeStorageContext {
  root: string
  git: WorktreeGit
  referencedPaths: () => string[]
}

export interface WorktreeListOptions {
  signal?: AbortSignal
  measureDir?: (dir: string, signal?: AbortSignal) => Promise<number>
}

const STAT_CONCURRENCY = 16

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new StorageScanCancelledError()
}

function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

async function childDirectories(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => join(dir, entry.name)).sort()
  } catch {
    return []
  }
}

export async function directoryBytes(root: string, signal?: AbortSignal): Promise<number> {
  let total = 0
  const pending = [root]
  while (pending.length > 0) {
    throwIfAborted(signal)
    const dir = pending.pop()!
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    const files: string[] = []
    for (const entry of entries) {
      if (entry.isDirectory()) pending.push(join(dir, entry.name))
      else if (entry.isFile()) files.push(join(dir, entry.name))
    }
    for (let i = 0; i < files.length; i += STAT_CONCURRENCY) {
      throwIfAborted(signal)
      const batch = files.slice(i, i + STAT_CONCURRENCY)
      const sizes = await Promise.all(batch.map((file) => lstat(file).then((stat) => stat.size, () => 0)))
      for (const size of sizes) total += size
    }
  }
  return total
}

function isReferenced(worktree: string, referenced: string[]): boolean {
  return referenced.some((path) => path === worktree || path.startsWith(worktree + sep))
}

export async function listManagedWorktrees(
  ctx: WorktreeStorageContext,
  options: WorktreeListOptions = {},
): Promise<StorageWorktree[]> {
  const { signal, measureDir = directoryBytes } = options
  throwIfAborted(signal)
  const referenced = ctx.referencedPaths().map(canonical)
  const worktrees: StorageWorktree[] = []
  for (const repoDir of await childDirectories(ctx.root)) {
    throwIfAborted(signal)
    for (const path of await childDirectories(repoDir)) {
      throwIfAborted(signal)
      const [bytes, branch, status] = await Promise.all([
        measureDir(path, signal),
        ctx.git.read(path, ['symbolic-ref', '--short', '-q', 'HEAD'], undefined, { signal }).then((out) => out.trim() || null, () => null),
        ctx.git.read(path, ['status', '--porcelain'], undefined, { signal }).catch(() => ''),
      ])
      throwIfAborted(signal)
      worktrees.push({
        path,
        repo: repoDir.slice(ctx.root.length + 1),
        branch,
        bytes,
        inUse: isReferenced(canonical(path), referenced),
        dirty: status.trim().length > 0,
      })
    }
  }
  return worktrees
}

export async function listBotCheckouts(
  git: WorktreeGit,
  bots: ReadonlyArray<{ id: string; name: string; root: string }>,
  options: WorktreeListOptions = {},
): Promise<StorageWorktree[]> {
  const { signal, measureDir = directoryBytes } = options
  const out: StorageWorktree[] = []
  for (const bot of bots) {
    throwIfAborted(signal)
    for (const repoDir of await childDirectories(bot.root)) {
      throwIfAborted(signal)
      for (const path of await childDirectories(repoDir)) {
        throwIfAborted(signal)
        const [bytes, branch, status] = await Promise.all([
          measureDir(path, signal),
          git.read(path, ['symbolic-ref', '--short', '-q', 'HEAD'], undefined, { signal }).then((out) => out.trim() || null, () => null),
          git.read(path, ['status', '--porcelain'], undefined, { signal }).catch(() => ''),
        ])
        throwIfAborted(signal)
        out.push({ path, repo: repoDir.slice(bot.root.length + 1), branch, bytes, inUse: true, dirty: status.trim().length > 0, bot: { id: bot.id, name: bot.name } })
      }
    }
  }
  return out
}

/** Remove worktrees that sit directly under a repo directory of the managed root and are still unreferenced. */
export async function removeUnusedWorktrees(ctx: WorktreeStorageContext, paths: string[]): Promise<StorageWorktreeRemoval> {
  const root = canonical(ctx.root)
  const result: StorageWorktreeRemoval = { removed: [], failed: [] }
  for (const path of paths) {
    try {
      const target = canonical(path)
      if (dirname(dirname(target)) !== root) throw new Error('Not a SuperOne worktree')
      if (!(await lstat(target)).isDirectory()) throw new Error('Not a directory')
      // Read again: a session may have adopted the worktree since it was listed.
      if (isReferenced(target, ctx.referencedPaths().map(canonical))) throw new Error('Worktree is in use')
      await removeWorktree(ctx.git, target)
      await rmdir(dirname(target)).catch(() => {
        /* other worktrees of the repository remain */
      })
      result.removed.push(path)
    } catch (err) {
      result.failed.push({ path, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return result
}
