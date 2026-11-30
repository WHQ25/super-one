import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { isGitRemoteName } from './fetch'
import type { WorktreeGit } from './worktree-ops'

export interface GitRemote {
  name: string
  url: string
}

/** A remote-tracking branch; `name` is relative to `refs/remotes/<remote>/`. */
export interface RemoteBranchTip {
  name: string
  head: string
  /** Committer date of the tip, in milliseconds. */
  updatedAt: number
}

/** Remote-tracking branches a checkout source lists; the newest first. */
export const MAX_REMOTE_BRANCHES = 100

/** The repository's remotes `git fetch` may take by name. */
export async function readGitRemotes(git: WorktreeGit, repoPath: string): Promise<GitRemote[]> {
  // Exits 1 when no remote is configured.
  const out = await git.read(repoPath, ['config', '--get-regexp', '^remote\\..*\\.url$']).catch(() => '')
  return out.split('\n').filter(Boolean).map((line) => {
    const space = line.indexOf(' ')
    const key = line.slice(0, space)
    return { name: key.slice('remote.'.length, -'.url'.length), url: line.slice(space + 1) }
  }).filter((remote) => isGitRemoteName(remote.name))
}

/** When the repository was last fetched: the mtime of FETCH_HEAD, which every fetch rewrites. */
async function lastFetchedAt(git: WorktreeGit, repoPath: string): Promise<number | undefined> {
  try {
    const path = (await git.read(repoPath, ['rev-parse', '--git-path', 'FETCH_HEAD'])).trim()
    return statSync(resolve(repoPath, path)).mtimeMs
  } catch {
    return undefined
  }
}

/** `remote`'s remote-tracking branches as of the last fetch, newest first. */
export async function readRemoteBranches(
  git: WorktreeGit,
  repoPath: string,
  remote: string,
): Promise<{ branches: RemoteBranchTip[]; fetchedAt?: number }> {
  if (!isGitRemoteName(remote)) throw new Error('invalid remote name')
  const prefix = `refs/remotes/${remote}/`
  const out = await git.read(repoPath, [
    'for-each-ref', '--sort=-committerdate', `--count=${MAX_REMOTE_BRANCHES + 1}`,
    '--format=%(refname)%00%(objectname)%00%(committerdate:unix)', prefix,
  ])
  const branches = out.split('\n').filter(Boolean).map((line) => line.split('\0')).flatMap(([ref = '', head = '', at = '']) => {
    const name = ref.slice(prefix.length)
    return name && name !== 'HEAD' ? [{ name, head, updatedAt: Number(at) * 1000 }] : []
  }).slice(0, MAX_REMOTE_BRANCHES)
  const fetchedAt = await lastFetchedAt(git, repoPath)
  return fetchedAt ? { branches, fetchedAt } : { branches }
}
