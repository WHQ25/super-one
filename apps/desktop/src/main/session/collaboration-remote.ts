/**
 * Collaboration with sessions on another machine. A spawn child or handoff is
 * created there through the environment gateway; a link binds a session that
 * already runs there. The mailbox stays here: a spawn child (created with an
 * external parent) and a linked peer send their mailbox tools back as Host
 * Actions, and this desktop reaches them with `session.send` under the
 * control lease it holds. A node session that launched through this desktop
 * (a grant's `remoteParent`) is reached the same way.
 */

import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { isEnvironment } from '@superone/shared/environment/client-view'
import type {
  RemoteAgentProfiles,
  SessionAgentLaunchConfig,
  SessionAgentProfile,
  SessionAgentRemoteLaunch,
  SessionAgentRemoteParent,
  SessionAgentRemotePeer,
} from '@superone/shared/agent-types'
import type { CollaborationGrantRow } from '@superone/runtime/collaboration'
import { describeLaunchedPeer, parseGrantConfig } from '@superone/runtime/collaboration'
import type { MessageDisplayFields } from '@superone/shared/message-display'
import type { ClonedProject, EnvironmentEventEnvelope, ProjectSnapshot } from '@superone/shared/environment'
import { DEFAULT_NODE_PROJECTS_DIR } from '@superone/shared/environment'
import { normalizeGitRemoteUrl, repoIdentityRemote } from '@superone/shared/git-remote-url'
import { gitRun } from '../git/git-run'
import log from '../logger'
import { collaborationStore } from './collaboration-mailbox'

/** A connected machine as collaboration sees it. */
export interface RemoteCollabEnvironment {
  environmentId: string
  connectionId: string
  label: string
  connected: boolean
  /** Session harnesses ready on that machine. */
  harnessIds: string[]
}

/** Remote session state the parent reads for retrieve and stall checks, and a link reads to describe its peer. */
export interface RemoteSessionState {
  status: string
  pendingInteraction: unknown
  title?: string | null
  projectId?: string
  harnessId?: string
  providerId?: string
  acpAgentId?: string | null
  /** Where the session runs on its machine; absent where the node does not say. */
  cwd?: string | null
}

/** What remote collaboration needs from the environment layer; production adapts EnvironmentHost. */
export interface RemoteCollaborationPort {
  listEnvironments(): Promise<RemoteCollabEnvironment[]>
  listProjects(connectionId: string): Promise<ProjectSnapshot[]>
  /** Where the node clones a repository it lacks. */
  projectsDir(connectionId: string): Promise<string>
  /**
   * Clone into `parentPath`; an unregistered checkout of the same origin
   * there is reused, any other folder of that name is cloned beside.
   */
  clone(connectionId: string, input: { remoteUrl: string; parentPath: string }): Promise<ClonedProject>
  /** Update the project's `origin` refs so a worktree starts from current code. */
  fetch(connectionId: string, projectId: string): Promise<void>
  activateWorktree(
    connectionId: string,
    projectId: string,
    input: {
      baseBranch: string
      mode: 'branch'
      branchName: string
      ifExists?: 'fail' | 'recreate-clean'
      /** Stable idempotency key. The same key joins an activate still running on the node. */
      commandKey?: string
    },
  ): Promise<{ path: string }>
  /**
   * Remove the checkout after session creation was rejected. Absent on a test
   * double; a node that does not serve it answers unsupported and is ignored.
   */
  rollbackWorktree?(
    connectionId: string,
    input: { projectId: string; path: string; branchName?: string; grantId: string; commandKey?: string },
  ): Promise<void>
  /** The node's launchable agent profiles; rejects with an unsupported error on a node that has none to list. */
  listProfiles(connectionId: string, force?: boolean): Promise<SessionAgentProfile[]>
  createSession(connectionId: string, input: {
    environmentId: string
    projectId: string
    providerId: string
    harnessId: string
    title: string
    cwd: string
    /** A spawn child's collaboration prompt; a handoff has none. */
    systemPromptAppend?: string
    /** A spawn child's parent here; a handoff has none. */
    externalParentSessionId?: string
    externalParentGrantId?: string
    options: Record<string, unknown>
    /** Stable idempotency key. A lost reply replays the first session. */
    commandKey?: string
  }): Promise<{ sessionId: string }>
  /** Start a turn under this desktop's lease; resolves once the node accepts it. */
  send(connectionId: string, input: {
    sessionId: string
    text: string
    clientMessageId?: string
    source?: 'task-notification'
    projectPath: string
    providerId?: string
    permissionMode?: string
    model?: string
    effort?: string
    apiProviderId?: string
    collaboration?: MessageDisplayFields['collaboration']
  }): Promise<void>
  getSession(connectionId: string, sessionId: string): Promise<RemoteSessionState | null>
  /**
   * `git` status of a node project at `cwd` with what is not pushed yet
   * (`git.status` with `divergence`). Absent on a test double that has none.
   */
  gitDivergence?(connectionId: string, projectId: string, cwd?: string): Promise<{
    upstream?: string | null
    unpushedCommits?: number
    porcelain?: string
  }>
  /**
   * Open the confirm card of the `session_collab_request` that `sessionId` on
   * that node forwarded here as Host Action `actionId`; resolves with the answer.
   */
  requestAgentsConfirm?(connectionId: string, input: {
    sessionId: string
    actionId: string
    launches: unknown[]
    profiles: unknown[]
  }): Promise<{ action: string; content?: Record<string, unknown> }>
  /**
   * `peerSessionId` here linked `sessionId` there: its mailbox tools come here
   * from now on. Rejects unsupported on a machine that cannot (a desktop node).
   */
  linkExternalPeer(connectionId: string, input: { sessionId: string; peerSessionId: string; grantId: string }): Promise<void>
  /** Head of the node's durable event log (inclusive). */
  eventHead(connectionId: string): Promise<string>
  /** Node events strictly after `afterSequence`, one page. */
  listEvents(connectionId: string, afterSequence: string): Promise<EnvironmentEventEnvelope[]>
  /** Calls `onEvent` as the node pushes each event of the session; resolves to the unwatch. */
  watchEvents(connectionId: string, sessionId: string, onEvent: () => void): Promise<() => void>
  /** Calls `listener` whenever a machine connects or disconnects. */
  onConnectionChange(listener: () => void): () => void
}

let port: RemoteCollaborationPort | null = null

/** Tests replace the environment layer; production builds it from EnvironmentHost on first use. */
export function setRemoteCollaborationPort(next: RemoteCollaborationPort | null): void {
  port = next
}

export async function remotePort(): Promise<RemoteCollaborationPort> {
  if (!port) {
    const { environmentHostCollaborationPort } = await import('../environment/collaboration-port')
    port = environmentHostCollaborationPort()
  }
  return port
}

function failed(message: string): Error {
  return Object.assign(new Error(message), { code: 'failed_precondition' })
}

/** True when `environment` names this machine (omitted, `local`, or the local environmentId). */
export function isLocalEnvironment(environment: string | undefined, localEnvironmentId?: string): boolean {
  const id = environment?.trim()
  return !id || id === 'local' || id === localEnvironmentId
}

export async function connectedEnvironment(environmentId: string): Promise<RemoteCollabEnvironment> {
  const env = (await (await remotePort()).listEnvironments()).find((item) => isEnvironment(item, environmentId))
  if (!env) throw failed(`Unknown environment ${environmentId}. Pick one from session_collab_list_agents → environments[].`)
  if (!env.connected) throw failed(`${env.label} is not connected. Connect it in Settings → Environments, then request again.`)
  return env
}

/** The base profiles of `env`, or null when it is too old to list them. */
async function listBaseProfiles(env: RemoteCollabEnvironment, force = false): Promise<SessionAgentProfile[] | null> {
  try {
    const profiles = await (await remotePort()).listProfiles(env.connectionId, force)
    return (Array.isArray(profiles) ? profiles : []).filter((profile) => profile.id === remoteProviderId(profile.harnessId))
  } catch (error) {
    if (isUnsupported(error)) return null
    throw error
  }
}

/**
 * The agents a remote child can run on `environmentId`, with that machine's
 * models, efforts and provider key ids and labels. `supported: false` is a
 * node too old to list them; its children run on its own defaults.
 */
export async function remoteAgentProfiles(environmentId: string, force = false): Promise<RemoteAgentProfiles> {
  // A node session's launch on this desktop runs this desktop's own profiles.
  if (environmentId === (await localCollabEnvironment())?.environmentId) {
    const { listSessionAgentProfiles } = await import('./agent-profiles')
    return { supported: true, profiles: listSessionAgentProfiles() }
  }
  const profiles = await listBaseProfiles(await connectedEnvironment(environmentId), force)
  return profiles ? { supported: true, profiles } : { supported: false }
}

/**
 * Connected machines with the base profiles they can run, from their own
 * catalog where they serve it. `accepts` leaves out the machines it refuses.
 */
export async function listRemoteAgentEnvironments(
  localProfiles: SessionAgentProfile[],
  accepts: (environmentId: string) => boolean = () => true,
): Promise<Array<{
  environmentId: string
  label: string
  agents: Array<Pick<SessionAgentProfile, 'id' | 'name' | 'harnessId' | 'brandKey' | 'models' | 'efforts' | 'apiProviders'> & {
    /** Present only when the target served its own catalog. A local fallback must not advertise this machine's defaults. */
    defaultConfig?: SessionAgentProfile['defaultConfig']
  }>
}>> {
  let environments: RemoteCollabEnvironment[]
  try {
    environments = await (await remotePort()).listEnvironments()
  } catch {
    return []
  }
  return Promise.all(environments.filter((env) => env.connected && accepts(env.environmentId)).map(async (env) => {
    // A node that cannot list its catalog runs the harnesses it reports ready, on its own defaults.
    const remote = await listBaseProfiles(env).catch(() => null)
    const profiles = remote
      ?? localProfiles
        .filter((profile) => profile.id === remoteProviderId(profile.harnessId) && env.harnessIds.includes(profile.harnessId))
        .map((profile) => ({ ...profile, apiProviders: [] }))
    return {
      environmentId: env.environmentId,
      label: env.label,
      agents: profiles.map(({ id, name, harnessId, brandKey, models, efforts, apiProviders, defaultConfig }) => ({
        id, name, harnessId, brandKey, models, efforts, apiProviders,
        ...(remote ? { defaultConfig } : {}),
      })),
    }
  }))
}

/** A remote child runs on the target's base provider for its harness; local provider ids mean nothing there. */
export function remoteProviderId(harnessId: string, acpAgentId?: string | null): string {
  return baseSessionProviderId(harnessId, acpAgentId)
}

async function git(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await gitRun(cwd, args)).trim()
  } catch {
    return null
  }
}

/**
 * What a remote child needs of its parent's checkout: where to clone it from,
 * and the work there it will not see.
 */
export interface ParentRepoFacts {
  /** The checkout's `origin` URL; null without one. */
  cloneUrl: string | null
  /** The tracked ref (`origin/main`); null when the branch tracks none. */
  upstream: string | null
  unpushedCommits: number
  uncommittedChanges: number
}

/** Facts of a parent checkout on this machine. */
export async function localRepoFacts(cwd: string): Promise<ParentRepoFacts> {
  const [cloneUrl, status, upstream] = await Promise.all([
    git(cwd, ['config', '--get', 'remote.origin.url']),
    git(cwd, ['status', '--porcelain']),
    git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
  ])
  const ahead = upstream
    ? await git(cwd, ['rev-list', '--count', '@{u}..HEAD'])
    : await git(cwd, ['rev-list', '--count', 'HEAD', '--not', '--remotes'])
  return {
    cloneUrl: cloneUrl || null,
    upstream,
    unpushedCommits: Number(ahead) || 0,
    uncommittedChanges: status ? status.split('\n').filter(Boolean).length : 0,
  }
}

/**
 * Facts of a parent checkout on the node behind `connectionId`, from that
 * node: the project's `origin` identity and its `git` status at `cwd`.
 */
export async function nodeRepoFacts(
  connectionId: string,
  project: Pick<ProjectSnapshot, 'projectId' | 'repoIdentity'>,
  cwd?: string | null,
): Promise<ParentRepoFacts> {
  const p = await remotePort()
  if (!p.gitDivergence) throw failed('That machine cannot report its checkout; update SuperOne there.')
  const status = await p.gitDivergence(connectionId, project.projectId, cwd ?? undefined)
  const identity = project.repoIdentity
  if (typeof status.unpushedCommits !== 'number') {
    throw failed('That machine could not tell which commits are not pushed yet, so the launch cannot show what the child will miss.')
  }
  return {
    cloneUrl: identity?.startsWith('git:') ? identity.slice(4) : null,
    upstream: status.upstream ?? null,
    unpushedCommits: status.unpushedCommits,
    uncommittedChanges: status.porcelain ? status.porcelain.split('\n').filter(Boolean).length : 0,
  }
}

export function matchProject(projects: ProjectSnapshot[], repository: string): ProjectSnapshot | undefined {
  return projects.find((project) => repoIdentityRemote(project.repoIdentity) === repository)
}

/** This desktop as a collaboration target: its environmentId and name. Undefined before its gateway is up. */
export async function localCollabEnvironment(): Promise<{ environmentId: string; label: string } | undefined> {
  try {
    const { getEnvironmentHost } = await import('../environment/environment-host')
    const host = getEnvironmentHost()
    const [descriptor, label] = await Promise.all([host.getLocalGateway().getDescriptor(), host.localLabel()])
    return { environmentId: descriptor.environmentId, label: label || 'This desktop' }
  } catch {
    return undefined
  }
}

/**
 * Resolve where a spawn child of a parent checkout (`facts`) runs on
 * `environmentId`: the target's checkout of the same origin, or a clone into
 * its projects directory. A project without an origin remote cannot run
 * elsewhere.
 */
export async function planRemoteLaunch(facts: Promise<ParentRepoFacts>, environmentId: string): Promise<SessionAgentRemoteLaunch> {
  const env = await connectedEnvironment(environmentId)
  const p = await remotePort()
  return planCheckout(facts, env, () => p.listProjects(env.connectionId), () => p.projectsDir(env.connectionId))
}

/**
 * Resolve where a child that a parent on another machine launches on this
 * desktop runs: this desktop's checkout of the parent's origin, or a clone
 * into the default projects directory. Never the parent's own path.
 */
export async function planDesktopLaunch(
  facts: Promise<ParentRepoFacts>,
  desktop: { environmentId: string; label: string },
): Promise<SessionAgentRemoteLaunch> {
  const { getEnvironmentHost } = await import('../environment/environment-host')
  return planCheckout(facts, desktop, () => getEnvironmentHost().listProjects('local'), async () => DEFAULT_NODE_PROJECTS_DIR)
}

async function planCheckout(
  facts: Promise<ParentRepoFacts>,
  target: { environmentId: string; label: string },
  listProjects: () => Promise<ProjectSnapshot[]>,
  projectsDir: () => Promise<string>,
): Promise<SessionAgentRemoteLaunch> {
  const parent = await facts
  const cloneUrl = parent.cloneUrl
  const repository = normalizeGitRemoteUrl(cloneUrl)
  if (!cloneUrl || !repository) {
    throw failed(
      'This project has no origin remote, so another machine cannot get its code. '
      + 'Push it to a remote first, or launch the child on its own machine.',
    )
  }
  const project = matchProject(await listProjects(), repository)
  // The child sees what is pushed: the branch's upstream, else the remote's default branch.
  const baseRef = parent.upstream?.startsWith('origin/') ? parent.upstream : 'origin/HEAD'
  return {
    environmentId: target.environmentId,
    label: target.label,
    repository,
    cloneUrl,
    ...(project
      ? { projectId: project.projectId, projectPath: project.path }
      : { cloneInto: await projectsDir() }),
    baseRef,
    unpushedCommits: parent.unpushedCommits,
    uncommittedChanges: parent.uncommittedChanges,
  }
}

function branchSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'agent'
}

/** The grant-owned branch of a child's fresh worktree: the full grant id, never a caller branch or an 8-character prefix. */
export function collabWorktreeBranch(config: Pick<SessionAgentLaunchConfig, 'title' | 'name'>, grantId: string): string {
  return `superone/${branchSlug(config.title ?? config.name ?? 'agent')}-${grantId}`
}

function isUnsupported(error: unknown): boolean {
  return (error as { details?: { unsupported?: unknown } } | null)?.details?.unsupported === true
}

/**
 * A harness or argument rejection. A deadline has `transport: false` and no
 * `rpcError`, and a dropped socket has `transport: true`: neither means the
 * node refused the call, so neither may delete the checkout.
 */
function isDefiniteBusinessRejection(error: unknown): boolean {
  const err = error as { rpcError?: unknown; transport?: unknown; details?: { unsupported?: unknown } } | null
  return err?.rpcError === true && err.transport === false && err.details?.unsupported !== true
}

type RemoteChildInput = {
  grant: CollaborationGrantRow
  config: SessionAgentLaunchConfig & { remote: SessionAgentRemoteLaunch }
}

/** Persist the checkout before the session exists, so a lost reply retries the same one. */
function rememberRemote(
  input: RemoteChildInput,
  patch: { eventCursor?: string; cwd?: string; branch?: string | null },
): void {
  const remote = input.config.remote
  if (patch.eventCursor) remote.eventCursor = patch.eventCursor
  if (patch.cwd) remote.cwd = patch.cwd
  if ('branch' in patch) remote.branch = patch.branch
  collaborationStore().updateConfig(input.grant.grant_id, input.config)
}

function forgetRemoteCheckout(input: RemoteChildInput): void {
  delete input.config.remote.cwd
  delete input.config.remote.branch
  collaborationStore().updateConfig(input.grant.grant_id, input.config)
}

export interface StartedRemoteChild {
  sessionId: string
  /** Node event head before the child existed: its events all come after it. */
  eventCursor: string
  connectionId: string
  projectPath: string
  cwd: string
  branch: string | null
}

/**
 * Create the approved remote session: clone when the target still lacks the
 * repository, cut a grant-owned worktree branch, and create the session. A
 * spawn child gets the collaboration prompt and its external parent; a handoff
 * gets neither. The task is sent separately. A retry of the same grant joins
 * the checkout already recorded on the grant.
 */
export async function startRemoteChild(input: RemoteChildInput & {
  harnessId: string
  title: string
  /** Spawn only: the child's collaboration prompt. Its parent is the grant's. */
  systemPromptAppend?: string
}): Promise<StartedRemoteChild> {
  const { remote } = input.config
  const env = await connectedEnvironment(remote.environmentId)
  const p = await remotePort()
  const grantId = input.grant.grant_id
  // Re-resolve: the target may have opened or cloned the repository since approval.
  let project: ProjectSnapshot | undefined = matchProject(await p.listProjects(env.connectionId), remote.repository)
  let cloned = false
  if (!project) {
    if (!remote.cloneInto) throw failed(`${env.label} no longer has a checkout of ${remote.repository}`)
    const clone = await p.clone(env.connectionId, { remoteUrl: remote.cloneUrl, parentPath: remote.cloneInto })
    project = clone
    cloned = !clone.reused
  }
  if (!cloned) {
    // An existing checkout may predate the pushed work the child starts from.
    try {
      await p.fetch(env.connectionId, project.projectId)
    } catch (error) {
      if (!isUnsupported(error)) {
        throw failed(`Could not fetch origin on ${env.label}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  // Taken before the worktree: a cursor read after the session exists would skip
  // its events. Once a checkout is stored, keep the cursor already saved with it.
  // Only a spawn child is followed from the event log.
  let eventCursor = remote.eventCursor
  if (input.systemPromptAppend && !eventCursor && !remote.cwd) {
    eventCursor = await p.eventHead(env.connectionId)
    rememberRemote(input, { eventCursor })
  }
  const branchName = collabWorktreeBranch(input.config, grantId)
  let cwd = remote.cwd
  let branch: string | null = remote.branch ?? null
  if (!cwd) {
    branch = branchName
    try {
      cwd = (await p.activateWorktree(env.connectionId, project.projectId, {
        baseBranch: remote.baseRef,
        mode: 'branch',
        branchName,
        ifExists: 'recreate-clean',
        commandKey: `collab-wt:${grantId}`,
      })).path
    } catch (error) {
      // A node that cannot cut worktrees runs the child in its checkout.
      if (!isUnsupported(error)) {
        throw failed(
          `Could not create a worktree from ${remote.baseRef} on ${env.label}: `
          + `${error instanceof Error ? error.message : String(error)}`,
        )
      }
      cwd = project.path
      branch = null
    }
    rememberRemote(input, { cwd, branch })
  }
  let sessionId: string
  try {
    sessionId = (await p.createSession(env.connectionId, {
      environmentId: remote.environmentId,
      projectId: project.projectId,
      // Remote launches only use base profiles, whose id is the same on every machine.
      providerId: input.grant.agent_id,
      harnessId: input.harnessId,
      title: input.title,
      cwd,
      ...(input.systemPromptAppend
        ? {
            systemPromptAppend: input.systemPromptAppend,
            externalParentSessionId: input.grant.parent_session_id,
            externalParentGrantId: grantId,
          }
        : {}),
      commandKey: `collab-session:${grantId}`,
      options: {
        harnessId: input.harnessId,
        ...(input.config.model ? { model: input.config.model } : {}),
        ...(input.config.effort ? { effort: input.config.effort } : {}),
        ...(input.config.apiProviderId ? { apiProviderId: input.config.apiProviderId } : {}),
        ...(input.config.permissionMode ? { permissionMode: input.config.permissionMode } : {}),
        ...(input.config.claudeFastMode !== undefined ? { claudeFastMode: input.config.claudeFastMode } : {}),
        ...(input.config.sandboxMode ? { sandboxMode: input.config.sandboxMode } : {}),
      },
    })).sessionId
  } catch (error) {
    if (isDefiniteBusinessRejection(error) && branch && cwd !== project.path) {
      await rollbackRejectedWorktree(p, env.connectionId, input, project.projectId, cwd, branch)
    }
    throw error
  }
  return {
    sessionId,
    eventCursor: eventCursor ?? '',
    connectionId: env.connectionId,
    projectPath: project.path,
    cwd,
    branch,
  }
}

/** The node refused to create the session. A timeout or a missing RPC leaves the checkout for the retry. */
async function rollbackRejectedWorktree(
  p: RemoteCollaborationPort,
  connectionId: string,
  input: RemoteChildInput,
  projectId: string,
  cwd: string,
  branchName: string,
): Promise<void> {
  if (!p.rollbackWorktree) return
  try {
    await p.rollbackWorktree(connectionId, {
      projectId,
      path: cwd,
      branchName,
      grantId: input.grant.grant_id,
      // A successful rollback stays live (the path is gone). The next checkout
      // is a different path, so the key has to name this one or the retry conflicts.
      commandKey: `collab-wt-rollback:${input.grant.grant_id}:${cwd}`,
    })
    forgetRemoteCheckout(input)
  } catch (error) {
    if (!isUnsupported(error)) log.warn('[collaboration] remote worktree rollback failed:', error)
  }
}

/** Where a collaboration endpoint on another machine lives, and the provider a spawn child runs. */
export interface RemoteCollabTarget {
  environmentId: string
  label: string
  projectPath?: string
  /** A spawn child's provider; a link peer keeps its own. */
  providerId?: string
}

/** The remote target of a spawn child, or null for a local child or any other session. */
export function remoteChildTarget(childSessionId: string): SessionAgentRemoteLaunch | null {
  const grant = collaborationStore().spawnGrantForChild(childSessionId)
  return grant ? parseGrantConfig(grant.config_json).remote ?? null : null
}

/** The link grants that bind `sessionId`, a peer on another machine. */
function remoteLinkGrants(sessionId: string): Array<{ grant: CollaborationGrantRow; peer: SessionAgentRemotePeer }> {
  return collaborationStore().channelsFor(sessionId).flatMap((grant) => {
    const peer = grant.kind === 'link' && grant.child_session_id === sessionId
      ? parseGrantConfig(grant.config_json).remotePeer
      : undefined
    return peer ? [{ grant, peer }] : []
  })
}

/**
 * The machine of `sessionId` when it is a parent that runs there and keeps its
 * mailbox here (any grant it holds, started or not); null otherwise.
 */
export function remoteParentOf(sessionId: string): SessionAgentRemoteParent | null {
  const grant = collaborationStore().latestParentGrantWith(sessionId, 'remoteParent')
  return grant ? parseGrantConfig(grant.config_json).remoteParent ?? null : null
}

/**
 * Where `sessionId` runs when it is a collaboration endpoint on another
 * machine (a spawn child launched there, a linked peer, or a parent there
 * that keeps its mailbox here); null otherwise.
 */
export function remoteCollabTarget(sessionId: string): RemoteCollabTarget | null {
  const grant = collaborationStore().spawnGrantForChild(sessionId)
  const remote = grant ? parseGrantConfig(grant.config_json).remote : undefined
  if (grant && remote) {
    return { environmentId: remote.environmentId, label: remote.label, projectPath: remote.projectPath, providerId: grant.agent_id }
  }
  const peer = remoteLinkGrants(sessionId)[0]?.peer ?? remoteParentOf(sessionId)
  return peer ? { environmentId: peer.environmentId, label: peer.label, projectPath: peer.projectPath } : null
}

export function remoteChildLabel(childSessionId: string): string | null {
  const grant = collaborationStore().spawnGrantForChild(childSessionId)
  const remote = grant ? parseGrantConfig(grant.config_json).remote : undefined
  return grant && remote ? `${describeLaunchedPeer(grant).title} · ${remote.label}` : null
}

type RemoteSendOptions = {
  clientMessageId?: string
  source?: 'task-notification'
  collaboration?: MessageDisplayFields['collaboration']
}

/** Start a turn in `sessionId` on `target` under this desktop's lease, on the session's live settings. */
export async function sendToRemoteSession(
  target: RemoteCollabTarget,
  sessionId: string,
  text: string,
  options: RemoteSendOptions = {},
): Promise<void> {
  const env = await connectedEnvironment(target.environmentId)
  const { remoteProjectKey } = await import('@superone/shared/remote-resource-key')
  await (await remotePort()).send(env.connectionId, {
    sessionId,
    text,
    ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
    ...(options.source ? { source: options.source } : {}),
    ...(options.collaboration ? { collaboration: options.collaboration } : {}),
    projectPath: remoteProjectKey(env.connectionId, target.projectPath ?? ''),
    ...(target.providerId ? { providerId: target.providerId } : {}),
    // No launch settings: createSession stored them, and the node falls back to
    // the session's current ones, so a mode the user switched there stays.
  })
}

/** Start a turn in a remote collaboration endpoint (its task or a wake) under this desktop's lease. */
export async function sendToRemoteChild(
  sessionId: string,
  text: string,
  options: RemoteSendOptions = {},
): Promise<void> {
  const target = remoteCollabTarget(sessionId)
  if (!target) throw failed(`${sessionId} is not a remote collaboration session`)
  await sendToRemoteSession(target, sessionId, text, options)
}

/** A link peer on another machine as the confirm card and the link grant show it. */
export interface RemoteLinkPeer {
  remotePeer: SessionAgentRemotePeer
  title: string | null
  harnessId?: string
  providerId?: string
  acpAgentId?: string | null
}

/** Read the session a link names on `environmentId`; throws when that machine does not have it. */
export async function describeRemoteLinkPeer(environmentId: string, sessionId: string): Promise<RemoteLinkPeer> {
  const env = await connectedEnvironment(environmentId)
  const p = await remotePort()
  const session = await p.getSession(env.connectionId, sessionId)
  if (!session) throw failed(`Unknown sessionId for link on ${env.label}: ${sessionId}`)
  const project = session.projectId
    ? (await p.listProjects(env.connectionId)).find((item) => item.projectId === session.projectId)
    : undefined
  return {
    remotePeer: { environmentId, label: env.label, ...(project?.path ? { projectPath: project.path } : {}) },
    title: session.title ?? null,
    ...(session.harnessId ? { harnessId: session.harnessId } : {}),
    ...(session.providerId ? { providerId: session.providerId } : {}),
    ...(session.acpAgentId ? { acpAgentId: session.acpAgentId } : {}),
  }
}

/**
 * Move the mailbox of the linked peer to this desktop: the peer's machine
 * forwards its mailbox tools here from now on. Idempotent per grant.
 */
export async function bindRemoteLinkPeer(grant: CollaborationGrantRow, peer: SessionAgentRemotePeer): Promise<void> {
  if (!grant.child_session_id) throw failed('Link grant is missing peer session id')
  const env = await connectedEnvironment(peer.environmentId)
  try {
    await (await remotePort()).linkExternalPeer(env.connectionId, {
      sessionId: grant.child_session_id,
      peerSessionId: grant.parent_session_id,
      grantId: grant.grant_id,
    })
  } catch (error) {
    if (isUnsupported(error)) {
      throw failed(`${env.label} cannot link its sessions to another machine's; update SuperOne there, or link from a session on ${env.label}.`)
    }
    throw error
  }
}

/** Status of a remote collaboration endpoint as its node reports it; null when the node cannot be reached. */
export async function remoteChildState(childSessionId: string): Promise<RemoteSessionState | null> {
  const target = remoteCollabTarget(childSessionId)
  if (!target) return null
  try {
    const env = await connectedEnvironment(target.environmentId)
    return await (await remotePort()).getSession(env.connectionId, childSessionId)
  } catch {
    return null
  }
}
