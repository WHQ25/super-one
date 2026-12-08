/**
 * The checkout of a child that a session on a node launches on this desktop
 * (docs/architecture/remote-node-service.md §13.1). The node's project path
 * does not exist here, so the child runs in a fresh grant-owned worktree of
 * this desktop's checkout of the node's `origin`, cloned when missing, as a
 * launch on another machine does.
 */

import type { SessionAgentLaunchConfig, SessionAgentRemoteLaunch } from '@superone/shared/agent-types'
import type { CollaborationGrantRow } from '@superone/runtime/collaboration'
import type { ProjectSnapshot } from '@superone/shared/environment'
import { gitRun } from '../git/git-run'
import { activateWorktree } from '../git/worktree-ops'
import { collaborationStore } from './collaboration-mailbox'
import { collabWorktreeBranch, matchProject } from './collaboration-remote'

export interface DesktopCheckout {
  projectPath: string
  cwd: string
  branch: string | null
}

function failed(message: string): Error {
  return Object.assign(new Error(message), { code: 'failed_precondition' })
}

/**
 * Clone or fetch, then cut the grant's branch from the planned base. The
 * checkout is recorded on the grant before the session exists, so a retry
 * reuses it instead of cutting another.
 */
export async function prepareDesktopCheckout(
  grant: CollaborationGrantRow,
  config: SessionAgentLaunchConfig & { desktopCheckout: SessionAgentRemoteLaunch },
): Promise<DesktopCheckout> {
  const plan = config.desktopCheckout
  if (plan.cwd && plan.projectPath) return { projectPath: plan.projectPath, cwd: plan.cwd, branch: plan.branch ?? null }
  const { getEnvironmentHost } = await import('../environment/environment-host')
  const host = getEnvironmentHost()
  // Re-resolve: this desktop may have opened or cloned the repository since approval.
  let project: ProjectSnapshot | undefined = matchProject(await host.listProjects('local'), plan.repository)
  let cloned = false
  if (!project) {
    if (!plan.cloneInto) throw failed(`This desktop no longer has a checkout of ${plan.repository}`)
    const clone = await host.cloneRepository('local', { remoteUrl: plan.cloneUrl, parentPath: plan.cloneInto, ifExists: 'reuse-or-rename' })
    project = clone
    cloned = !clone.reused
  }
  if (!cloned) {
    // An existing checkout may predate the pushed work the child starts from.
    try {
      await gitRun(project.path, ['fetch', 'origin'])
    } catch (error) {
      throw failed(`Could not fetch origin in ${project.path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  let worktree: Awaited<ReturnType<typeof activateWorktree>>
  try {
    worktree = await activateWorktree(project.path, {
      baseBranch: plan.baseRef,
      mode: 'branch',
      branchName: collabWorktreeBranch(config, grant.grant_id),
      ifExists: 'recreate-clean',
    })
  } catch (error) {
    throw failed(`Could not create a worktree from ${plan.baseRef}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const checkout = { projectPath: project.path, cwd: worktree.path, branch: worktree.recordedBranch }
  Object.assign(plan, checkout)
  collaborationStore().updateConfig(grant.grant_id, config)
  return checkout
}
