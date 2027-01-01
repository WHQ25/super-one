import { randomUUID } from 'crypto'
import { getBotService } from '../bots/bot-service'
import { botLaunchParent, prepareBotLaunches } from '../bots/bot-work'
import { getBotRow, grantBotParent, markGrantsBotParent } from '../db/db-bots'
import type {
  PermissionMode,
  SandboxMode,
  SessionAgentLaunchConfig,
  SessionAgentLaunchProposal,
  SessionAgentProfile,
  SessionAgentRemoteLaunch,
  SessionAgentRemoteParent,
} from '@superone/shared/agent-types'
import { acpAgentDisplayName, isAcpProtocolHarness, resolveHarnessBrandKey, resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import { isLaunchModelOffered } from '@superone/shared/collab-request-display'
import { collabAgentDetail, collabAgentSummary, unknownCollabAgentMessage } from '@superone/shared/collab-agent-catalog'
import {
  EDITABLE_PERMISSION_MODES,
  EDITABLE_SANDBOX_MODES,
  NESTED_COLLABORATION_UNSUPPORTED,
  assertLaunchCount,
  assertNotPeeredElsewhere,
  collaborationSystemPrompt,
  mergeConfirmedLaunches,
  normalizeLaunchLabels,
  parseGrantConfig as parseConfig,
  recordApprovedLaunch,
  resolveLaunchMode,
  START_APPROVED_LAUNCHES_HINT,
  type ApprovedLaunch,
} from '@superone/runtime/collaboration'
import { getDb } from '../db/database'
import { createSession as createSessionRecord, hideSession, projectPathOfSession } from '../db/db-sessions'
import { getWorktreeInfo } from '../git/worktree-ops'
import { resolveExistingWorktreeLaunch } from '@superone/runtime/git'
import {
  findSessionAgentProfile,
  listSessionAgentProfiles,
  resolveProviderRowId,
  sessionAgentLaunchDefaults,
} from './agent-profiles'
import { collaborationStore as store } from './collaboration-mailbox'
import { defaultLaunchCwd } from './collaboration-child-project'
import {
  connectedEnvironment,
  isLocalEnvironment,
  listRemoteAgentEnvironments,
  localCollabEnvironment,
  localRepoFacts,
  nodeRepoFacts,
  planDesktopLaunch,
  planRemoteLaunch,
  describeRemoteLinkPeer,
  remoteAgentProfiles,
  remoteCollabTarget,
  remoteProviderId,
  type ParentRepoFacts,
  type RemoteLinkPeer,
} from './collaboration-remote'
import { ensureRemoteEndpointRow } from './collaboration-remote-endpoint'
import type { NodeAgentLaunchTarget } from './collaboration-mesh-check'
import { codexLaunchPinsSpeed, resolveCodexServiceTier, toolResult } from './collaboration-host'
import type { Session, SessionManager } from './types'
import type { ProjectSnapshot } from '@superone/shared/environment'
import { openSessionAgentsConfirm } from './session-collaboration-confirm'
import type { HostConfirmEmitter } from './host-confirm-registry'
import { hasExternalParent } from './collaboration-external-parent'
import { isPreapprovedProfileLaunch } from './agent-profile-approval'
import { profileLaunchConfig } from '@superone/shared/agent-profile-launch'

export { setSessionCollaborationCallbacks } from './collaboration-host'
export {
  sendSessionMessage,
  retrieveSessionMessages,
  detachSessionChild,
  type SessionSendArgs,
  type SessionRetrieveArgs,
  type SessionDetachArgs,
} from './collaboration-messaging'
import {
  retrieveSessionMessages,
  sendSessionMessage,
  type SessionRetrieveArgs,
  type SessionSendArgs,
} from './collaboration-messaging'
export { startSessionAgent, type SessionStartArgs } from './collaboration-start'

/**
 * Agent-profile listing moved to ./agent-profiles when this file passed 1600
 * lines. Re-exported here so existing importers keep resolving it from the
 * collaboration module.
 */
export { listSessionAgentProfiles } from './agent-profiles'

export interface ListCollaborationAgentsArgs {
  /** One agent's launch options instead of the list. */
  id?: string
  /** With `id`: the connected machine the agent is listed under. */
  environment?: string
}

/**
 * session_collab_list_agents. Without `id`: this machine's agents, plus each
 * connected machine with the agents it can run (launch them with
 * `environment`), each just enough to pick. With `id`: what a launch of that
 * agent can set.
 */
export async function listCollaborationAgents(args: ListCollaborationAgentsArgs = {}): Promise<
  { ok: true; value: unknown } | { ok: false; error: string }
> {
  const agents = listSessionAgentProfiles()
  const id = args.id?.trim()
  const environment = args.environment?.trim()
  if (id && !environment) {
    const agent = findSessionAgentProfile(agents, id)
    return agent ? { ok: true, value: collabAgentDetail(agent) } : { ok: false, error: unknownCollabAgentMessage(id) }
  }
  const environments = await listRemoteAgentEnvironments(agents)
  if (id && environment) {
    const envAgents = environments.find((env) => env.environmentId === environment)?.agents ?? []
    const agent = findSessionAgentProfile(envAgents, id)
    return agent ? { ok: true, value: collabAgentDetail(agent) } : { ok: false, error: unknownCollabAgentMessage(id, environment) }
  }
  return {
    ok: true,
    value: {
      agents: agents.map(collabAgentSummary),
      ...(environments.length > 0
        ? {
            environments: environments.map((env) => ({
              environmentId: env.environmentId,
              label: env.label,
              agents: env.agents.map(collabAgentSummary),
            })),
          }
        : {}),
    },
  }
}

export interface RequestSessionAgentsArgs {
  launches: Array<{
    launchId?: string
    /**
     * `spawn` (default) creates a nested child; `link` connects an existing
     * sessionId; `handoff` creates a top-level sibling that only receives the task.
     */
    mode?: SessionAgentLaunchProposal['mode']
    /** Required for spawn/handoff; ignored for link. */
    agentId?: string
    /** Required for link: existing SuperOne session id. */
    sessionId?: string
    /**
     * environmentId of another connected machine: where a spawn or handoff
     * runs, or where a link's `sessionId` lives.
     */
    environment?: string
    /** What the launch is for; the user approves this. The brief goes to session_collab_start. */
    summary?: string
    title?: string
    config?: SessionAgentLaunchConfig
  }>
}

export interface SessionCollaborationRunConfig {
  permissionMode?: PermissionMode
  sandboxMode?: SandboxMode
  codexServiceTier?: string | null
  codexPermissionPreset?: SessionAgentLaunchConfig['codexPermissionPreset']
}


/**
 * `apiProviderId` is a key or subscription-account id, and an unknown one is NOT an error further
 * down: the provider resolver silently falls back to the global binding, so the
 * child would quietly run on the default provider while the caller believes it
 * picked a third-party one. Reject it here (and again at grant time, which is the
 * choke point the confirm UI's edits also pass through) so a wrong id is a loud
 * failure with the valid ids attached, not a silent downgrade.
 */
function assertKnownApiProviderId(
  config: SessionAgentLaunchConfig | undefined,
  profile: SessionAgentProfile,
): void {
  const apiProviderId = config?.apiProviderId
  if (typeof apiProviderId !== 'string' || !apiProviderId.trim()) return
  if (profile.apiProviders.some((provider) => provider.id === apiProviderId)) return
  const known = profile.apiProviders.map((provider) => provider.id)
  throw new Error(
    `Unknown apiProviderId for agent ${profile.id}: ${apiProviderId}. `
    + `It must be a key or account id from session_collab_list_agents({ id: "${profile.id}" }) → apiProviders[].id`
    + (known.length > 0 ? ` (available: ${known.join(', ')})` : ' (this agent has no third-party providers configured)')
    + '. Omit it to follow the user\'s global provider binding.',
  )
}

interface PlannedRemoteLaunch {
  remote: SessionAgentRemoteLaunch
  /**
   * Target defaults when the agent omits them, not stored on `remote`: its
   * permission and sandbox, or the whole profile default on this desktop.
   */
  defaults?: SessionAgentLaunchConfig
}

/** Launches that involve another machine, by launch index. */
interface PlannedRemotes {
  launches: ReadonlyMap<number, PlannedRemoteLaunch>
  links: ReadonlyMap<number, RemoteLinkPeer>
}

const NO_REMOTES: PlannedRemotes = { launches: new Map(), links: new Map() }

/** The fields of a link peer the confirm card shows, from its local row or its machine. */
interface LinkPeerFacts {
  title: string | null
  projectPath: string
  harness: string | null
  providerId: string | null
  acpAgentId: string | null
}

function localLinkPeer(peerSessionId: string): LinkPeerFacts | undefined {
  const row = getDb().prepare(`
    SELECT s.title, p.path AS project_path, s.provider, s.provider_id, s.acp_agent_id
    FROM sessions s
    JOIN projects p ON p.id = s.project_id
    WHERE s.id = ?
  `).get(peerSessionId) as {
    title: string | null
    project_path: string
    provider: string | null
    provider_id: string | null
    acp_agent_id: string | null
  } | undefined
  return row && {
    title: row.title,
    projectPath: row.project_path,
    harness: row.provider,
    providerId: row.provider_id,
    acpAgentId: row.acp_agent_id,
  }
}

/** The session that requests: its id, and the cwd a launch on its own machine defaults to (none for a parent elsewhere). */
interface LaunchParent {
  id: string
  launchCwd: string | null
}

function normalizeLaunches(
  args: RequestSessionAgentsArgs,
  parent: LaunchParent,
  remotes: PlannedRemotes = NO_REMOTES,
): SessionAgentLaunchProposal[] {
  if (!Array.isArray(args.launches)) throw new Error('launches must contain at least one proposed session')
  assertLaunchCount(args.launches.length)
  const profileList = listSessionAgentProfiles()
  const profiles = new Map(profileList.map((profile) => [profile.id, profile]))
  return args.launches.map((launch, index) => {
    if (['profileApproval', 'handoffSessionId', 'codexServiceTier', 'codexPermissionPreset', 'remote', 'desktopCheckout', 'remotePeer', 'remoteParent'].some((key) => launch.config && Object.hasOwn(launch.config, key))) {
      throw new Error('Launch bookkeeping is host-owned and cannot be supplied in launch config.')
    }
    const mode = resolveLaunchMode(launch.mode)
    const launchId = launch.launchId?.trim() || randomUUID()

    if (mode === 'link') {
      const peerSessionId = launch.sessionId?.trim()
      if (!peerSessionId) throw new Error('Link launches require sessionId of an existing SuperOne session')
      if (peerSessionId === parent.id) throw new Error('Cannot link a session to itself')
      const remotePeer = remotes.links.get(index)
      const peer: LinkPeerFacts | undefined = remotePeer
        ? {
            title: remotePeer.title,
            projectPath: remotePeer.remotePeer.projectPath ?? '',
            harness: remotePeer.harnessId ?? null,
            providerId: remotePeer.providerId ?? null,
            acpAgentId: remotePeer.acpAgentId ?? null,
          }
        : localLinkPeer(peerSessionId)
      if (!peer) throw new Error(`Unknown sessionId for link: ${peerSessionId}`)
      assertNotPeeredElsewhere(store(), parent.id, peerSessionId)
      const peerTitle = peer.title?.trim() || peerSessionId.slice(0, 8)
      const { summary, title } = normalizeLaunchLabels('link', launch, peerTitle)
      const rawPeerHarness = (peer.harness?.trim()
        || peer.providerId?.replace(/-base$/, '')
        || 'claude').toLowerCase()
      const peerHarnessId = resolveLegacyHarnessId(rawPeerHarness, {
        acpAgentId: peer.acpAgentId,
        providerId: peer.providerId,
      }) ?? rawPeerHarness
      const peerAcpAgentId = peer.acpAgentId?.trim() || undefined
      const peerBrandKey = resolveHarnessBrandKey(peerHarnessId, peerAcpAgentId)
      const matchedProfile = peer.providerId
        ? (profileList.find(
            (p) =>
              resolveProviderRowId(p.id) === peer.providerId
              && (!peerAcpAgentId || p.acpAgentId === peerAcpAgentId),
          ) ?? profiles.get(peer.providerId))
        : profileList.find((p) => p.harnessId === peerHarnessId
          && (!peerAcpAgentId || p.acpAgentId === peerAcpAgentId))
      const peerHarnessName = matchedProfile?.name
        || (isAcpProtocolHarness(peerHarnessId) && peerAcpAgentId
          ? acpAgentDisplayName(peerAcpAgentId)
          : peerHarnessId.charAt(0).toUpperCase() + peerHarnessId.slice(1))
      return {
        launchId,
        mode: 'link',
        agentId: '',
        sessionId: peerSessionId,
        peerTitle,
        ...(peer.projectPath ? { peerProjectPath: peer.projectPath } : {}),
        peerHarnessId,
        ...(peerAcpAgentId ? { peerAcpAgentId } : {}),
        peerHarnessName,
        peerBrandKey,
        summary,
        title,
        config: { title, summary, ...(remotePeer ? { remotePeer: remotePeer.remotePeer } : {}) },
      }
    }

    const rawAgentId = launch.agentId?.trim()
    if (!rawAgentId) throw new Error(`${mode} launches require agentId from session_collab_list_agents`)
    const profile = findSessionAgentProfile(profileList, rawAgentId)
    if (!profile) throw new Error(`Unknown agent profile: ${rawAgentId}`)
    const agentId = profile.id
    const { summary, title } = normalizeLaunchLabels(mode, launch)
    const planned = remotes.launches.get(index)
    if (planned) return remoteLaunchProposal(launch, { launchId, mode, profile, summary, title, ...planned })
    if (parent.launchCwd === null) throw new Error('A launch from a session on another machine names the machine it runs on.')
    assertKnownApiProviderId(launch.config, profile)
    return {
      launchId,
      mode,
      agentId,
      summary,
      title,
      config: {
        permissionMode: 'default',
        sandboxMode: 'off',
        ...sessionAgentLaunchDefaults(profile, launch.config),
        cwd: parent.launchCwd,
        ...launch.config,
        title,
      },
    }
  })
}

function needsExistingWorktreeResolution(
  launch: SessionAgentLaunchProposal,
  rawLaunch: RequestSessionAgentsArgs['launches'][number] | undefined,
  parent: Session,
): boolean {
  if (launch.mode === 'link' || launch.config.remote) return false
  if (launch.config.worktree?.enabled) return launch.config.worktree.mode === 'attach'
  const explicitCwd = rawLaunch?.config?.cwd?.trim()
  return Boolean(explicitCwd && explicitCwd !== defaultLaunchCwd(parent) && explicitCwd !== parent.projectPath)
}

async function resolveExistingWorktreeLaunches(
  launches: SessionAgentLaunchProposal[],
  rawLaunches: RequestSessionAgentsArgs['launches'],
  parent: Session,
): Promise<void> {
  await Promise.all(launches.map(async (launch, index) => {
    if (!needsExistingWorktreeResolution(launch, rawLaunches[index], parent)) return
    const targetCwd = launch.config.cwd?.trim() || defaultLaunchCwd(parent)
    const info = await getWorktreeInfo(targetCwd).catch(() => null)
    const resolution = resolveExistingWorktreeLaunch(info, {
      requestedCwd: rawLaunches[index]?.config?.cwd?.trim(),
      worktree: launch.config.worktree,
    })
    if (resolution.conflictBranch) {
      throw new Error(
        `Branch "${resolution.conflictBranch}" is already checked out in the main project directory. `
        + 'Omit config.worktree to share the main checkout, or use mode "detach".',
      )
    }
    if (resolution.cwd) launch.config.cwd = resolution.cwd
    if (resolution.worktree) launch.config.worktree = resolution.worktree
  }))
}

/**
 * Resolve the launches that target another machine, by launch index. A link
 * reads its peer there. A spawn or handoff must use a base profile, and a
 * provider key must be one of the target's own: it has its own bindings and
 * none of this machine's keys. `desktop` is this desktop when the parent runs
 * elsewhere: a launch naming it runs one of this desktop's profiles in a
 * checkout here.
 */
async function planRemoteLaunches(
  args: RequestSessionAgentsArgs,
  parentRepo: () => Promise<ParentRepoFacts>,
  desktop?: { environmentId: string; label: string },
): Promise<PlannedRemotes> {
  const localEnvironmentId = desktop?.environmentId ?? (await localCollabEnvironment())?.environmentId
  const profiles = new Map(listSessionAgentProfiles().map((profile) => [profile.id, profile]))
  const plans = new Map<number, PlannedRemoteLaunch>()
  const links = new Map<number, RemoteLinkPeer>()
  await Promise.all(args.launches.map(async (launch, index) => {
    if (desktop && launch.environment === desktop.environmentId && resolveLaunchMode(launch.mode) !== 'link') {
      const profile = findSessionAgentProfile([...profiles.values()], launch.agentId?.trim() ?? '')
      if (!profile) throw new Error(`Unknown agent profile: ${launch.agentId}`)
      assertKnownApiProviderId(launch.config, profile)
      plans.set(index, {
        remote: await planDesktopLaunch(parentRepo(), desktop),
        defaults: sessionAgentLaunchDefaults(profile, launch.config),
      })
      return
    }
    if (isLocalEnvironment(launch.environment, localEnvironmentId)) return
    if (resolveLaunchMode(launch.mode) === 'link') {
      const peerSessionId = launch.sessionId?.trim()
      if (peerSessionId) links.set(index, await describeRemoteLinkPeer(launch.environment!.trim(), peerSessionId))
      return
    }
    const agentId = launch.agentId?.trim() ?? ''
    const profile = profiles.get(agentId)
    if (profile && profile.id !== remoteProviderId(profile.harnessId)) {
      throw new Error(
        `Agent ${profile.id} is a configuration of this machine; launch ${remoteProviderId(profile.harnessId)} on another machine.`,
      )
    }
    const environmentId = launch.environment!.trim()
    // Model, effort and keys stay on the target. Only an omitted permission
    // mode or sandbox follows the target harness default.
    let target: SessionAgentProfile | undefined
    if (launch.config?.apiProviderId) {
      const resolved = await remoteAgentProfile(environmentId, agentId)
      if (!resolved) {
        throw new Error('That machine cannot list its provider keys; omit apiProviderId to use its default provider.')
      }
      assertKnownApiProviderId(launch.config, resolved.profile)
      target = resolved.profile
    } else {
      const catalog = await remoteAgentProfiles(environmentId)
      target = catalog.supported ? catalog.profiles.find((item) => item.id === agentId) : undefined
    }
    const { permissionMode, sandboxMode } = target?.defaultConfig ?? {}
    const defaults = permissionMode || sandboxMode
      ? {
          ...(permissionMode ? { permissionMode } : {}),
          ...(sandboxMode ? { sandboxMode } : {}),
        }
      : undefined
    plans.set(index, {
      remote: await planRemoteLaunch(parentRepo(), environmentId),
      ...(defaults ? { defaults } : {}),
    })
  }))
  return { launches: plans, links }
}

/** `agentId` in the target's own catalog; null when the target is too old to list one. */
async function remoteAgentProfile(
  environmentId: string,
  agentId: string,
): Promise<{ profile: SessionAgentProfile } | null> {
  const catalog = await remoteAgentProfiles(environmentId)
  if (!catalog.supported) return null
  const profile = catalog.profiles.find((item) => item.id === agentId)
  if (!profile) throw new Error(`Agent ${agentId} is not available on that machine. Pick one from session_collab_list_agents → environments[].agents.`)
  return { profile }
}

/**
 * Check confirmed remote launches against their target's catalog: the
 * confirm answer is renderer input, and a model or key the target lacks would
 * otherwise fail there or quietly run on its default.
 */
async function assertRemoteLaunchConfigs(launches: SessionAgentLaunchProposal[]): Promise<void> {
  await Promise.all(launches.map(async (launch) => {
    const remote = launch.config.remote
    if (!remote) return
    const target = await remoteAgentProfile(remote.environmentId, launch.agentId)
    if (!target) return
    assertKnownApiProviderId(launch.config, target.profile)
    if (!isLaunchModelOffered(target.profile, launch.config)) {
      throw new Error(
        `Model ${launch.config.model} is not available for ${launch.agentId} on ${remote.label} `
        + `(available: ${target.profile.models.map((model) => model.id).join(', ')}).`,
      )
    }
  }))
}

/**
 * A spawn child or handoff on another machine. It runs that machine's base
 * provider for the harness in a fresh worktree of the same repository; this
 * checkout's cwd, worktree and third-party keys do not apply there.
 */
function remoteLaunchProposal(
  launch: RequestSessionAgentsArgs['launches'][number],
  input: {
    launchId: string
    mode: 'spawn' | 'handoff'
    profile: SessionAgentProfile
    summary: string
    title: string
    remote: SessionAgentRemoteLaunch
    defaults?: PlannedRemoteLaunch['defaults']
  },
): SessionAgentLaunchProposal {
  const { profile, remote } = input
  // Model, effort and keys name a catalog, so they stay unset unless the agent
  // asked. Permission and sandbox follow the target harness default when omitted;
  // an explicit launch.config value still wins. A node that cannot list its
  // catalog keeps the hardcoded fallback.
  const { cwd: _cwd, worktree: _worktree, ...config } = {
    permissionMode: 'default' as const,
    sandboxMode: 'off' as const,
    ...input.defaults,
    ...launch.config,
  }
  return {
    launchId: input.launchId,
    mode: input.mode,
    agentId: profile.id,
    summary: input.summary,
    title: input.title,
    config: {
      ...config,
      // The host names the branch from the grant. A caller branch would let one
      // launch claim a branch the user already has.
      title: input.title,
      remote,
    },
  }
}


/**
 * Persist human-approved launches; also the approval path of a launched
 * suggested task. `remoteParent`: the parent runs on that machine and keeps
 * its mailbox here, so it gets a local endpoint row.
 */
export function createGrants(
  parentSessionId: string,
  launches: SessionAgentLaunchProposal[],
  preapproved = new Set<string>(),
  remoteParent?: SessionAgentRemoteParent,
): ApprovedLaunch[] {
  assertLaunchCount(launches.length)
  if (remoteParent && launches.some((launch) => resolveLaunchMode(launch.mode) !== 'link' && !launch.config.remote && !launch.config.desktopCheckout)) {
    throw new Error('A session on another machine launches only on a named machine.')
  }
  const launchIds = new Set(launches.map((launch) => launch.launchId))
  if (launchIds.size !== launches.length) throw new Error('Every confirmed launch must have a unique launchId')
  const profileList = listSessionAgentProfiles()
  const grants = store()
  return grants.transaction(() => launches.map((original) => {
    if (remoteParent) ensureRemoteEndpointRow(parentSessionId, remoteParent, remoteParent.title)
    let launch = original
    if (resolveLaunchMode(launch.mode) === 'link') {
      const peerSessionId = launch.sessionId?.trim()
      const known = peerSessionId && getDb().prepare('SELECT 1 FROM sessions WHERE id = ?').get(peerSessionId)
      if (peerSessionId && !known) {
        if (!launch.config.remotePeer) throw new Error(`Unknown sessionId for link: ${peerSessionId}`)
        // The mailbox keys its endpoints by local session rows; this hidden row is
        // the peer's endpoint here (the sidebar lists the peer under its machine).
        if (remoteParent) {
          ensureRemoteEndpointRow(peerSessionId, launch.config.remotePeer, launch.peerTitle)
        } else {
          const projectPath = projectPathOfSession(parentSessionId)
          if (!projectPath) throw new Error('Parent session is not available')
          createSessionRecord(projectPath, peerSessionId, launch.peerTitle)
          hideSession(peerSessionId, true)
        }
      }
      const linked = remoteParent ? { ...launch, config: { ...launch.config, remoteParent } } : launch
      return recordApprovedLaunch(grants, parentSessionId, linked, {}).approved
    }
    const profile = findSessionAgentProfile(profileList, launch.agentId)
    if (!profile) throw new Error(`Unknown agent profile: ${launch.agentId}`)
    launch = { ...launch, agentId: profile.id }
    if (launch.config.remote) {
      const config = remoteParent ? { ...launch.config, remoteParent } : launch.config
      return recordApprovedLaunch(grants, parentSessionId, launch, config).approved
    }
    // Pre-approval covers only a built-in agent, whose launch takes its current defaults.
    if (preapproved.has(launch.launchId)) launch = { ...launch, config: profileLaunchConfig(launch.config, profile.defaultConfig) }
    assertKnownApiProviderId(launch.config, profile)
    if (preapproved.has(launch.launchId) && !isPreapprovedProfileLaunch(profile, launch, launch.config.cwd ?? '')) {
      throw new Error('Profile approval or configuration changed. Request this launch again for user review.')
    }
    const config = {
      ...launch.config,
      ...(remoteParent ? { remoteParent } : {}),
      ...(preapproved.has(launch.launchId) ? { profileApproval: { source: 'defaults', cwd: launch.config.cwd } } : {}),
      ...(codexLaunchPinsSpeed(launch.config)
        ? { codexServiceTier: resolveCodexServiceTier(launch.agentId, launch.config, profile) }
        : {}),
    }
    return recordApprovedLaunch(grants, parentSessionId, launch, config).approved
  }))
}

export async function requestSessionAgents(
  callerSessionId: string,
  args: RequestSessionAgentsArgs,
  host: SessionManager,
  signal?: AbortSignal,
) {
  // Nested spawn collab is not supported: sidebar only renders one parent→children level,
  // and grandchild grants would orphan intermediate sessions in the UI.
  // Link peers may still request (they are not spawn children).
  if (store().isSpawnChild(callerSessionId) || hasExternalParent(callerSessionId)) {
    return toolResult({ status: 'error', message: NESTED_COLLABORATION_UNSUPPORTED }, true)
  }
  const parent = host.getSession(callerSessionId)
  if (!parent) return toolResult({ status: 'error', message: 'Parent session is not available' }, true)
  // Only launches to another machine wait on the network before the confirm card.
  const remotes = args.launches?.some?.((launch) => launch.environment?.trim())
    ? await planRemoteLaunches(args, () => localRepoFacts(defaultLaunchCwd(parent)))
    : undefined
  const launches = normalizeLaunches(args, { id: parent.id, launchCwd: defaultLaunchCwd(parent) }, remotes)
  // A bot's own session: its work sessions run in its environment and need no confirmation.
  const botParent = botLaunchParent(getBotService(), callerSessionId)
  if (botParent) {
    let prepared: SessionAgentLaunchProposal[]
    try {
      const profiles = listSessionAgentProfiles()
      prepared = await prepareBotLaunches(botParent, launches, launches.map((launch, index) => {
        const profile = findSessionAgentProfile(profiles, launch.agentId)
        const asked = args.launches[index]?.config
        return {
          harnessId: profile?.harnessId ?? botParent.spec!.runtime.harnessId,
          requested: asked?.permissionMode as PermissionMode | undefined,
          sandboxMode: (asked?.sandboxMode as SandboxMode | undefined) ?? profile?.defaultConfig.sandboxMode,
        }
      }))
    } catch (error) {
      return toolResult({ status: 'error', message: error instanceof Error ? error.message : String(error) }, true)
    }
    const approved = createGrants(callerSessionId, prepared)
    markGrantsBotParent(callerSessionId, prepared.map((launch) => launch.launchId), botParent.id)
    return toolResult({ status: 'approved', approval: 'bot', launches: approved, next: START_APPROVED_LAUNCHES_HINT })
  }
  if (launches.some((launch, index) => needsExistingWorktreeResolution(launch, args.launches[index], parent))) {
    await resolveExistingWorktreeLaunches(launches, args.launches, parent)
  }
  const profiles = listSessionAgentProfiles()
  const preapproved = new Set(launches.filter((launch) => {
    const profile = profiles.find((item) => item.id === launch.agentId)
    return profile && isPreapprovedProfileLaunch(profile, launch, defaultLaunchCwd(parent))
  }).map((launch) => launch.launchId))
  return confirmAndGrant({ parentSessionId: callerSessionId, emitter: parent, launches, preapproved, profiles, signal })
}

/**
 * Ask the user about the launches outside `preapproved`, then persist the
 * approved ones. `recheck` runs again once the user answered, which may be
 * minutes later; a message refuses the launch.
 */
async function confirmAndGrant(input: {
  parentSessionId: string
  emitter: Required<HostConfirmEmitter>
  launches: SessionAgentLaunchProposal[]
  preapproved: Set<string>
  profiles: SessionAgentProfile[]
  signal?: AbortSignal
  remoteParent?: SessionAgentRemoteParent
  /** A launch whose `remote` names this machine runs here, in its planned checkout. */
  desktopEnvironmentId?: string
  recheck?: () => Promise<string | null>
}) {
  const { launches, preapproved, signal } = input
  const needsReview = launches.filter((launch) => !preapproved.has(launch.launchId))
  if (signal?.aborted) return toolResult({ status: 'cancelled' })
  if (needsReview.length === 0) return toolResult({
    status: 'approved', approval: 'profile_defaults', launches: createGrants(input.parentSessionId, launches, preapproved), next: START_APPROVED_LAUNCHES_HINT,
  })
  let outcome: Awaited<ReturnType<typeof openSessionAgentsConfirm>>
  try {
    outcome = await openSessionAgentsConfirm(input.emitter, { launches: needsReview, profiles: input.profiles }, signal)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/timed out|cancelled/i.test(message)) return toolResult({ status: 'cancelled', message })
    throw error
  }
  if (outcome.action === 'cancel') return toolResult({ status: 'cancelled' })
  if (outcome.action === 'decline') {
    return toolResult({ status: 'rejected', feedback: outcome.content?.feedback })
  }
  if (signal?.aborted) return toolResult({ status: 'cancelled' })
  const reviewed = mergeConfirmedLaunches(needsReview, outcome.content)
  const confirmed = [...launches.filter((launch) => preapproved.has(launch.launchId)), ...reviewed]
  await assertRemoteLaunchConfigs(confirmed)
  // The re-check above waits on other machines: an action that ended meanwhile approves nothing.
  if (signal?.aborted) return toolResult({ status: 'cancelled' })
  const refused = await input.recheck?.()
  if (signal?.aborted) return toolResult({ status: 'cancelled' })
  if (refused) return toolResult({ status: 'error', message: refused }, true)
  const granted = confirmed.map((launch) => desktopLaunch(launch, input.desktopEnvironmentId))
  return toolResult({
    status: 'approved',
    launches: createGrants(input.parentSessionId, granted, preapproved, input.remoteParent),
    next: START_APPROVED_LAUNCHES_HINT,
  })
}

/**
 * The confirm card shows a launch on this desktop as a remote one (machine,
 * repository, work the child will not see); its grant runs it here instead,
 * so `remote` (read as "the child lives elsewhere") becomes `desktopCheckout`.
 */
function desktopLaunch(launch: SessionAgentLaunchProposal, desktopEnvironmentId: string | undefined): SessionAgentLaunchProposal {
  const { remote, ...config } = launch.config
  if (!remote || !desktopEnvironmentId || remote.environmentId !== desktopEnvironmentId) return launch
  return { ...launch, config: { ...config, desktopCheckout: remote } }
}

/** A session on a node this desktop controls, asking through Host Action `actionId`. */
export interface NodeSessionCaller {
  sessionId: string
  environmentId: string
  connectionId: string
  actionId: string
}

/** The node session as a collaboration parent: its machine, project and checkout there. */
export interface NodeSessionParent {
  label: string
  project: Pick<ProjectSnapshot, 'projectId' | 'path' | 'repoIdentity'>
  cwd: string | null
  title: string | null
}

/**
 * session_collab_request from a session on a node this desktop controls. Every
 * launch or link names a machine (the node names itself for one on it, and
 * this desktop's own id means here), is checked against the mesh grants and
 * the harness it runs (`check`), and a launch plans from the node's own
 * checkout: here or on another machine it gets a fresh worktree of its
 * `origin`, never the node's path. The confirm card opens on the node session (`emitter`); grants and
 * the launch re-check stay here, and the parent keeps its mailbox here.
 */
export async function requestNodeSessionAgents(input: {
  caller: NodeSessionCaller
  parent: NodeSessionParent
  args: RequestSessionAgentsArgs
  emitter: Required<HostConfirmEmitter>
  /** Why these launches are refused now, or null. */
  check: (launches: NodeAgentLaunchTarget[]) => Promise<string | null>
  signal?: AbortSignal
}) {
  const { caller, parent, args } = input
  if (store().isSpawnChild(caller.sessionId)) {
    return toolResult({ status: 'error', message: NESTED_COLLABORATION_UNSUPPORTED }, true)
  }
  if (!Array.isArray(args.launches)) throw new Error('launches must contain at least one proposed session')
  const desktop = await localCollabEnvironment()
  const resolved = await Promise.all(args.launches.map(async (launch) => {
    const environment = launch.environment?.trim()
    if (desktop && environment === desktop.environmentId) return { ...launch, environment }
    // Omitted or `local` names the node itself, which approves those launches there.
    if (!environment || isLocalEnvironment(environment, desktop?.environmentId)) {
      throw new Error('A launch on the session\'s own machine is approved there; request it without `environment`.')
    }
    const environmentId = (await connectedEnvironment(environment)).environmentId
    if (environmentId === caller.environmentId) {
      throw new Error('A launch on the session\'s own machine is approved there; request it without `environment`.')
    }
    return { ...launch, environment: environmentId }
  }))
  const targets: NodeAgentLaunchTarget[] = resolved.map(({ environment }) => ({
    environmentId: environment === desktop?.environmentId ? null : environment,
  }))
  const refused = await input.check(targets)
  if (refused) return toolResult({ status: 'error', message: refused }, true)
  const named = { ...args, launches: resolved }
  let facts: Promise<ParentRepoFacts> | undefined
  const remotes = await planRemoteLaunches(named, () => (facts ??= nodeRepoFacts(caller.connectionId, parent.project, parent.cwd)), desktop)
  const launches = normalizeLaunches(named, { id: caller.sessionId, launchCwd: null }, remotes)
  // What each launch runs: its agent's harness, or the harness of the session a link binds.
  const profiles = listSessionAgentProfiles()
  const running = launches.map((launch, index): NodeAgentLaunchTarget => {
    const harness = launch.mode === 'link' ? launch.peerHarnessId : findSessionAgentProfile(profiles, launch.agentId)?.harnessId
    return { ...targets[index]!, ...(harness ? { harness } : {}) }
  })
  const refusedHarness = await input.check(running)
  if (refusedHarness) return toolResult({ status: 'error', message: refusedHarness }, true)
  return confirmAndGrant({
    parentSessionId: caller.sessionId,
    emitter: input.emitter,
    launches,
    preapproved: new Set(),
    profiles,
    signal: input.signal,
    remoteParent: { environmentId: caller.environmentId, label: parent.label, projectPath: parent.project.path, title: parent.title },
    ...(desktop ? { desktopEnvironmentId: desktop.environmentId } : {}),
    recheck: () => input.check(running),
  })
}

/**
 * A mailbox tool call of a spawn child this desktop launched on another
 * machine, or of a peer there one of its sessions linked, arriving as a Host
 * Action from `environmentId`. It acts on this desktop's mailbox exactly like
 * a local session would.
 */
export async function runRemoteChildMailboxTool(
  environmentId: string | null,
  childSessionId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{
  reply: { content: Array<{ type: 'text'; text: string }>; isError?: boolean }
  /** Commits a retrieve: run once the child's node accepted the reply. */
  onResponded?: () => void
}> {
  const target = remoteCollabTarget(childSessionId)
  if (!target || !environmentId || target.environmentId !== environmentId) {
    return { reply: toolResult({ status: 'error', message: `${childSessionId} is not a collaboration peer of a session here` }, true) }
  }
  const { getSessionHost } = await import('../mcp/superone-mcp-server')
  const host = getSessionHost() as SessionManager | null
  if (!host) return { reply: toolResult({ status: 'error', message: 'Session host is unavailable' }, true) }
  if (toolName === 'session_collab_send') {
    return { reply: await sendSessionMessage(childSessionId, args as unknown as SessionSendArgs, host) }
  }
  // The reply crosses the network: its messages stay unread until it arrived.
  let onResponded: (() => void) | undefined
  const reply = await retrieveSessionMessages(childSessionId, args as SessionRetrieveArgs, host, undefined, (ack) => {
    onResponded = ack
  })
  return { reply, ...(onResponded ? { onResponded } : {}) }
}

/** Spawn children only — link peers must never get a collaboration system prompt. */
export function getSessionCollaborationSystemPrompt(sessionId: string): string | undefined {
  const grant = store().spawnGrantForChild(sessionId)
  if (!grant) return undefined
  const botId = grantBotParent(grant.grant_id)
  const bot = botId ? getBotRow(botId) : null
  return collaborationSystemPrompt(grant.parent_session_id, bot ? { name: bot.name } : undefined)
}

/**
 * Human-approved launch settings for a spawned collaboration child, re-applied on
 * every resume because the child is agent-owned.
 *
 * Spawn children only. A handoff sibling is a normal top-level session the user
 * owns after the first turn: the approved permission/sandbox settings are applied
 * once at creation, and whatever the user picks afterwards wins on resume.
 */
export function getSessionCollaborationRunConfig(
  sessionId: string,
): SessionCollaborationRunConfig | null {
  const row = store().spawnGrantForChild(sessionId)
  if (!row) return null

  const config = parseConfig(row.config_json)
  const permissionMode = config.permissionMode && EDITABLE_PERMISSION_MODES.has(config.permissionMode)
    ? config.permissionMode
    : undefined
  const sandboxMode = config.sandboxMode && EDITABLE_SANDBOX_MODES.has(config.sandboxMode)
    ? config.sandboxMode
    : undefined
  const pinsSpeed = codexLaunchPinsSpeed(config)
  const codexServiceTier = pinsSpeed
    ? resolveCodexServiceTier(row.agent_id, config)
    : undefined
  if (!permissionMode && !sandboxMode && !pinsSpeed) return null
  return {
    ...(permissionMode ? { permissionMode } : {}),
    ...(sandboxMode ? { sandboxMode } : {}),
    ...(pinsSpeed ? { codexServiceTier } : {}),
    ...(config.codexPermissionPreset ? { codexPermissionPreset: config.codexPermissionPreset } : {}),
  }
}
