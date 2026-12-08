import type {
  SessionAgentLaunchConfig,
  SessionAgentLaunchProposal,
  SessionAgentProfile,
  SessionAgentWorktreeConfig,
} from './agent-types'

/**
 * Pure label derivations for the "request agents collaboration" confirm UI. Desktop
 * and Remote Control render the same proposal, so what a launch is *called* has one
 * source — a phone that invented its own tab label would drift from the desktop the
 * moment a naming rule changed there.
 */

export function isLinkLaunch(launch: SessionAgentLaunchProposal): boolean {
  return launch.mode === 'link'
}

/**
 * Handoff shares spawn's card (agent profile, editable model/permission), so the
 * header prefix is the only thing telling the user this launch is one-way and
 * lands as a top-level sibling rather than a child they can keep talking to.
 */
export function isHandoffLaunch(launch: SessionAgentLaunchProposal): boolean {
  return launch.mode === 'handoff'
}

export function pathBasename(path: string): string {
  const segments = path.split(/[\\/]/).filter(Boolean)
  return segments[segments.length - 1] ?? path
}

/**
 * Tab labels always show harness (Claude / Grok / …), including link launches
 * (peer session harness). Duplicate harnesses get a 1-based suffix.
 */
export function buildLaunchTabLabels(launches: SessionAgentLaunchProposal[], profiles: SessionAgentProfile[]): string[] {
  const harnessOf = (launch: SessionAgentLaunchProposal): string => {
    if (isLinkLaunch(launch)) {
      return (launch.peerHarnessName?.trim() || launch.peerHarnessId || 'Agent')
    }
    return profiles.find((profile) => profile.id === launch.agentId)?.name ?? launch.agentId
  }
  const totals = new Map<string, number>()
  for (const launch of launches) totals.set(harnessOf(launch), (totals.get(harnessOf(launch)) ?? 0) + 1)
  const seen = new Map<string, number>()
  return launches.map((launch) => {
    const label = harnessOf(launch)
    if ((totals.get(label) ?? 0) < 2) return label
    const index = (seen.get(label) ?? 0) + 1
    seen.set(label, index)
    return `${label} ${index}`
  })
}

export function launchNameRoleLine(launch: SessionAgentLaunchProposal): string {
  return (launch.title ?? launch.config.title ?? launch.name ?? launch.config.name)?.trim() || 'Agent'
}

export function peerSessionTitle(launch: SessionAgentLaunchProposal): string {
  return (launch.peerTitle || launch.title || launch.name || launch.sessionId || 'session').trim()
}

/**
 * The machine a link's peer runs on. A host links only its own sessions unless it
 * names the peer's machine (`remotePeer`), so otherwise the peer shares the
 * requesting session's machine, `hostLabel` as the viewer knows it.
 */
export function linkPeerMachine(launch: SessionAgentLaunchProposal, hostLabel: string | null | undefined): string | null {
  return launch.config.remotePeer?.label || hostLabel || null
}

/**
 * Where a launch will run, in the status bar's *pending* vocabulary: a launch always
 * describes a worktree that does not exist yet, and no worktree means the session runs
 * in its cwd.
 */
export type LaunchWorkDir =
  | { kind: 'local' }
  | { kind: 'activeBranch'; name: string }
  | { kind: 'activeDetached'; hash: string }
  | { kind: 'createFrom'; base: string }
  | { kind: 'attachTo'; base: string }
  | { kind: 'createBranch'; name: string }

export function launchWorkDir(worktree: SessionAgentWorktreeConfig | null | undefined): LaunchWorkDir {
  if (!worktree?.enabled) return { kind: 'local' }
  if (worktree.existing) {
    return worktree.existingHead
      ? { kind: 'activeDetached', hash: worktree.existingHead }
      : { kind: 'activeBranch', name: worktree.baseBranch }
  }
  if (worktree.mode === 'detach') return { kind: 'createFrom', base: worktree.baseBranch }
  if (worktree.mode === 'attach') return { kind: 'attachTo', base: worktree.baseBranch }
  return { kind: 'createBranch', name: worktree.branchName ?? '' }
}

/**
 * Whether `profile` offers the launch's model. A profile's `models` is the
 * catalog of the default provider, so a launch on a provider key and a profile
 * without a listed catalog are not checked here.
 */
export function isLaunchModelOffered(
  profile: SessionAgentProfile,
  config: Pick<SessionAgentLaunchConfig, 'model' | 'apiProviderId'>,
): boolean {
  if (!config.model || config.apiProviderId || profile.models.length === 0) return true
  return profile.models.some((model) => model.id === config.model)
}
