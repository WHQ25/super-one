/**
 * `@git` / `@gh` mention rows for any project key the renderer holds — a local
 * folder (or worktree) runs git / gh here; a remote node key asks the node over
 * RPC. Both the IPC handler and the phone's `list_git_mention_refs` command go
 * through this so the two surfaces cannot drift.
 */
import { homedir } from 'node:os'
import {
  filterRankGitMentionRefs,
  getGitHubRefStates,
  gitMentionRefsFailure,
  listGitMentionRefs,
  parseGitHubOwnerRepo,
  probeGitMentionCapabilities,
  scanGitMentionRefs,
  type GitHubRefStateInput,
  type GitMentionRunners,
  type GitMentionScanKind,
  type GitRunOptions,
} from '@superone/runtime/git'
import { ghRun, gitRun } from './git-run'
import {
  GIT_MENTION_CAPABILITIES_UNKNOWN,
  GIT_MENTION_REF_LIMIT,
  loadGitMentionRefsForKinds,
  type GitHubItemState,
  type GitMentionCapabilities,
  type GitMentionRefKind,
  type GitMentionRefsResult,
} from '@superone/shared/git-mention-query'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { cachedLocalGitMentionCapabilities, cachedLocalGitMentionRefScan, invalidateLocalGitReads } from './git-read-cache'

const GIT_READ_OPTS: GitRunOptions = { timeoutMs: 20_000 }
/** GitHub round-trips; long enough for a slow API, short enough that a popup never hangs. */
const GH_TIMEOUT_MS = 15_000

function localRunners(folderPath: string): GitMentionRunners {
  return {
    git: (args) => gitRun(folderPath, args, undefined, GIT_READ_OPTS),
    gh: (args) => ghRun(folderPath, args, GH_TIMEOUT_MS),
  }
}

function isScanKind(kind: GitMentionRefKind): kind is GitMentionScanKind {
  return kind === 'branch' || kind === 'tag' || kind === 'worktree'
}

export async function resolveGitMentionRefs(
  folderPath: string,
  kind: GitMentionRefKind,
  query: string,
): Promise<GitMentionRefsResult> {
  if (parseRemoteProjectKey(folderPath)) {
    const { getEnvironmentHost } = await import('../environment')
    const { getRemoteGitMentionRefs } = await import('../environment/remote-file-tree')
    return getRemoteGitMentionRefs(getEnvironmentHost(), folderPath, kind, query)
  }
  // Branch, tag, and worktree lists do not depend on the needle. Cache the
  // scan and rank in memory. Commits and GitHub kinds stay a fresh read.
  if (isScanKind(kind)) {
    try {
      const scanned = await cachedLocalGitMentionRefScan(folderPath, kind, () => scanGitMentionRefs(kind, localRunners(folderPath)))
      return { ok: true, refs: filterRankGitMentionRefs(scanned, query, GIT_MENTION_REF_LIMIT) }
    } catch (err) {
      return gitMentionRefsFailure(err)
    }
  }
  return listGitMentionRefs(kind, query, localRunners(folderPath))
}

export async function resolveGitMentionRefsForKinds(
  folderPath: string,
  kinds: readonly GitMentionRefKind[],
  query: string,
  perKindLimit?: number,
): Promise<GitMentionRefsResult> {
  return loadGitMentionRefsForKinds(
    kinds,
    query,
    (kind, refQuery) => resolveGitMentionRefs(folderPath, kind, refQuery),
    perKindLimit !== undefined ? { perKindLimit } : undefined,
  )
}

/**
 * The `gh` half of a capability probe is a network round-trip (`gh repo view`)
 * that the popup would otherwise repeat on every open. Whether gh is installed,
 * signed in and the remote points at GitHub does not change while the app
 * runs, so that half is kept per folder for the process lifetime. The combined
 * answer is also kept until a git mutation, the file watcher, or a manual
 * recheck drops it. `git init` invalidates that cache and the repo half is
 * read again.
 */
const githubProbeByFolder = new Map<string, Promise<{ github: boolean; githubRepo?: string }>>()

/** Forget a remembered `gh repo view`. Omit the folder to drop every one (tests). */
export function clearGitHubMentionProbe(folderPath?: string): void {
  if (folderPath) githubProbeByFolder.delete(folderPath)
  else githubProbeByFolder.clear()
}

/**
 * What the `@git` / `@gh` portals may offer for a cwd — probed up front so a
 * portal is disabled in the popup instead of failing after the user typed into
 * it. Remote keys ask the node; a node that cannot answer reports `unsupported`.
 * `refresh` drops the remembered answer first, for the recheck control on a
 * disabled portal row.
 */
export async function resolveGitMentionCapabilities(
  folderPath: string,
  options?: { refresh?: boolean },
): Promise<GitMentionCapabilities> {
  const remote = parseRemoteProjectKey(folderPath)
  if (options?.refresh) {
    if (remote) {
      const { invalidateRemoteGitReads } = await import('../environment/remote-file-tree')
      invalidateRemoteGitReads(folderPath)
    } else {
      clearGitHubMentionProbe(folderPath)
      invalidateLocalGitReads(folderPath)
    }
  }
  if (remote) {
    const { getEnvironmentHost } = await import('../environment')
    const { getRemoteGitMentionCapabilities } = await import('../environment/remote-file-tree')
    return getRemoteGitMentionCapabilities(getEnvironmentHost(), folderPath)
  }
  // `unsupported` is not stored. The next popup tries again.
  return cachedLocalGitMentionCapabilities(folderPath, () => probeLocalGitMentionCapabilities(folderPath))
}

async function probeLocalGitMentionCapabilities(folderPath: string): Promise<GitMentionCapabilities> {
  try {
    const runners = localRunners(folderPath)
    const { repo } = await probeGitMentionCapabilities({ git: runners.git })
    if (repo !== 'ready') return { repo, github: false }
    let github = githubProbeByFolder.get(folderPath)
    if (!github) {
      github = probeGitMentionCapabilities(runners).then((caps) => ({
        github: caps.github,
        ...(caps.githubRepo ? { githubRepo: caps.githubRepo } : {}),
      }))
      githubProbeByFolder.set(folderPath, github)
      // A probe that threw (not a gh "no") must not be remembered as "no".
      github.catch(() => githubProbeByFolder.delete(folderPath))
    }
    return { repo, ...(await github) }
  } catch {
    return GIT_MENTION_CAPABILITIES_UNKNOWN
  }
}

export async function resolveGitHubRefStates(
  folderPath: string,
  repoIdentity: string | null | undefined,
  refs: readonly GitHubRefStateInput[],
): Promise<Record<string, GitHubItemState>> {
  const repo = parseGitHubOwnerRepo(repoIdentity)
  if (!repo || refs.length === 0) return {}
  if (parseRemoteProjectKey(folderPath)) {
    const { getEnvironmentHost } = await import('../environment')
    const { getRemoteGitHubRefStates } = await import('../environment/remote-file-tree')
    const remoteStates = await getRemoteGitHubRefStates(getEnvironmentHost(), folderPath, repoIdentity, refs)
    if (remoteStates !== null) return remoteStates
    return getGitHubRefStates(repo.owner, repo.name, refs, (args) => ghRun(homedir(), args, GH_TIMEOUT_MS))
  }
  return getGitHubRefStates(repo.owner, repo.name, refs, (args) => ghRun(folderPath, args, GH_TIMEOUT_MS))
}
