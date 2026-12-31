import { getBotRow, grantBotParent, markBotSession } from '../db/db-bots'
import { getBotService } from '../bots/bot-service'
import { isBotCheckoutPath } from '../bots/bot-checkouts'
import { notifyBotList, notifySessionList } from './session-list-watch'
/**
 * session_collab_start: create (spawn/handoff) or bind (link) the approved
 * session and deliver its opening task.
 */

import { existsSync } from 'fs'
import { randomUUID } from 'crypto'
import { resolve } from 'path'
import type {
  EffortLevel,
  PermissionMode,
  SandboxMode,
  SessionAgentLaunchConfig,
  SessionAgentRemoteLaunch,
} from '@superone/shared/agent-types'
import {
  HANDOFF_NOTE,
  collaborationSessionTitle,
  collaborationSystemPrompt,
  deriveCollaborationName,
  describeLaunchedPeer,
  handoffTaskContent,
  parseGrantConfig as parseConfig,
  prepareLaunchStart,
  readOnlyTargetMessage as collaborationTargetReadOnlyMessage,
  type CollaborationGrantRow as GrantRow,
} from '@superone/runtime/collaboration'
import type { NodeSessionSettings } from '@superone/runtime/session'
import { activateWorktree, getWorktreeInfo, rollbackUnusedDesktopWorktree } from '../git/worktree-ops'
import { getDb } from '../db/database'
import { localSessionEnvironmentId } from '../environment/session-identity'
import { createSession as createSessionRecord, hideSession } from '../db/db-sessions'
import log from '../logger'
import { applyDesktopSessionSettings } from '../node-host/desktop-session-mutations'
import { findSessionAgentProfile, listSessionAgentProfiles, resolveProviderRowId } from './agent-profiles'
import { collaborationStore as store, notifyCollaborationMailboxChanged } from './collaboration-mailbox'
import { ensureChildProject, isManagedWorktreePath, resolveBotWorkProjectPath, resolveCwd } from './collaboration-child-project'
import { ensureRemoteEndpointRow } from './collaboration-remote-endpoint'
import { prepareDesktopCheckout, type DesktopCheckout } from './collaboration-desktop-checkout'
import {
  bindRemoteLinkPeer,
  sendToRemoteChild,
  sendToRemoteSession,
  startRemoteChild,
  type StartedRemoteChild,
} from './collaboration-remote'
import {
  codexLaunchPinsSpeed,
  errorResult,
  isCollaborationTargetReadOnly,
  notifyCollaborationSessionsChanged,
  resolveCodexServiceTier,
  resolveLiveSession,
  toolResult,
  wakeLinkPeer,
} from './collaboration-host'
import type { Session, SessionManager } from './types'
import { isAgentProfileApproved } from './agent-profile-approval'
import { profileLaunchConfig } from '@superone/shared/agent-profile-launch'

/** Title (null while untitled) and project of the session that launched `grant`. */
function parentSessionInfo(grant: GrantRow): { title: string | null; projectPath: string | null } {
  const row = getDb().prepare(`
    SELECT s.title, p.path AS project_path
    FROM sessions s
    LEFT JOIN projects p ON p.id = s.project_id
    WHERE s.id = ?
  `).get(grant.parent_session_id) as { title: string | null; project_path: string | null } | undefined
  return { title: row?.title?.trim() || null, projectPath: row?.project_path ?? null }
}

function initialTaskContent(grant: GrantRow): string {
  if (grant.kind !== 'handoff') return grant.task
  return handoffTaskContent({
    parentSessionId: grant.parent_session_id,
    parentTitle: parentSessionInfo(grant).title,
    task: grant.task,
  })
}

/** A launch's harness options as session settings; Cursor model parameters ride the first turn instead. */
function launchOptionSettings(options: SessionAgentLaunchConfig['options']): NodeSessionSettings {
  const { ultracode, contextWindow, mode, agent, agentPreset } = options ?? {}
  return {
    ...(ultracode !== undefined ? { ultracode } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(mode !== undefined ? { mode } : {}),
    ...(agent !== undefined ? { agent } : {}),
    ...(agentPreset !== undefined ? { agentPreset } : {}),
  }
}

/**
 * Deliver the approved launch task and resolve once the child agent has begun
 * replying (assistant message_start). The remainder of the turn continues in
 * the background so session_start is not blocked for the full first turn.
 */
async function deliverInitialTask(grant: GrantRow, child: Session): Promise<void> {
  if (grant.task_sent === 1) return
  const config = parseConfig(grant.config_json)
  const parent = parentSessionInfo(grant)
  const botId = grantBotParent(grant.grant_id)
  const bot = botId ? getBotRow(botId) : null
  const fromBot = bot
    ? {
        id: bot.id,
        name: bot.name,
        ...(bot.spec?.avatar?.emoji ? { emoji: bot.spec.avatar.emoji } : {}),
        ...(bot.spec?.avatar ? { avatar: bot.spec.avatar } : {}),
      }
    : undefined

  // Use a box so TS control-flow does not treat the cleanup as always-null
  // (assignment happens inside the Promise executor, which CFA does not track).
  const cleanup = { off: null as null | (() => void) }
  const replyStarted = new Promise<void>((resolve, reject) => {
    // Already mid-turn (e.g. retry while first send is still streaming).
    if (child.isStreaming()) {
      resolve()
      return
    }
    cleanup.off = child.on((event) => {
      if (event.type === 'message_start' && event.message.role === 'assistant') {
        resolve()
        return
      }
      if (event.type === 'message_error') {
        reject(new Error(event.error || 'Child agent failed before reply started'))
      }
    })
  })

  const sendPromise = child.send({
    content: initialTaskContent(grant),
    model: config.model,
    effort: config.effort as EffortLevel | undefined,
    // Cursor takes model parameters per turn and keeps the last ones it was given.
    ...(config.options?.modelParams ? { cursor: { params: config.options.modelParams } } : {}),
    ...(config.codexPermissionPreset ? { codex: { permissionPreset: config.codexPermissionPreset } } : {}),
    clientMessageId: `collaboration-task-${grant.grant_id.slice(0, 16)}`,
    source: 'collaboration',
    collaboration: {
      kind: 'initial_task',
      fromSessionId: grant.parent_session_id,
      fromSessionTitle: parent.title ?? undefined,
      // A parent on another machine is named and linked as that machine's session.
      ...(config.remoteParent
        ? { fromEnvironmentId: config.remoteParent.environmentId, fromProjectPath: config.remoteParent.projectPath }
        : { fromProjectPath: parent.projectPath ?? undefined }),
      ...(fromBot ? { fromBot } : {}),
      direction: 'inbound',
    },
  })

  try {
    // Success as soon as the assistant starts replying — or the turn finishes
    // so fast that send resolves first. Fail if send errors before either.
    await Promise.race([replyStarted, sendPromise])
  } catch (error) {
    cleanup.off?.()
    void sendPromise.catch((err) => {
      log.warn(
        '[session-collaboration] initial task turn failed sid=%s: %s',
        child.id,
        err instanceof Error ? err.message : String(err),
      )
    })
    throw error
  }

  cleanup.off?.()
  // Detach the rest of the turn; session_start must not wait for completion.
  void sendPromise.catch((err) => {
    log.warn(
      '[session-collaboration] initial task turn failed after reply started sid=%s: %s',
      child.id,
      err instanceof Error ? err.message : String(err),
    )
  })

  store().markTaskSent(grant.grant_id)
}


export interface SessionStartArgs {
  launchId: string
  /** Full Markdown brief. Required for spawn/handoff; a link's optional opening message. */
  task?: string
}

const starting = new Map<string, ReturnType<typeof startSessionAgentImpl>>()

/** Share simultaneous retries before asynchronous project/worktree preparation. */
export function startSessionAgent(
  callerSessionId: string,
  args: SessionStartArgs,
  host: SessionManager,
  assertControl: () => void = () => {},
) {
  assertControl()
  const key = `${callerSessionId}:${typeof args.launchId === 'string' ? args.launchId.trim() : ''}`
  const existing = starting.get(key)
  if (existing) return existing
  const pending = startSessionAgentImpl(callerSessionId, args, host, assertControl).finally(() => starting.delete(key))
  starting.set(key, pending)
  return pending
}

async function startSessionAgentImpl(
  callerSessionId: string,
  args: SessionStartArgs,
  host: SessionManager,
  assertControl: () => void = () => {},
) {
  assertControl()
  let grant: GrantRow
  try {
    grant = prepareLaunchStart(store(), callerSessionId, args)
  } catch (error) {
    return errorResult(error)
  }
  // A pre-approved default launch is rechecked after request, before any
  // worktree, runtime creation or undelivered task. A completed retry has no new effect.
  const approvedConfig = parseConfig(grant.config_json) as SessionAgentLaunchConfig & {
    profileApproval?: { source?: 'defaults'; cwd: string }
    launchId?: string; summary?: string; codexServiceTier?: unknown; handoffSessionId?: string
  }
  const originalAssertControl = assertControl
  assertControl = () => {
    originalAssertControl()
    if (approvedConfig.profileApproval && grant.task_sent !== 1) {
      // A grant from a retired saved Profile carries no `source`: it asks again.
      const profile = findSessionAgentProfile(listSessionAgentProfiles(), grant.agent_id)
      if (approvedConfig.profileApproval.source !== 'defaults' || !profile || !isAgentProfileApproved(profile)) {
        throw new Error('Profile approval or configuration changed. Request this launch again for user review.')
      }
    }
  }
  try { assertControl() } catch (error) { return errorResult(error) }

  // --- link: bind existing peer, turn-inject only (never system prompt) ---
  if (grant.kind === 'link') {
    if (!grant.child_session_id) {
      return toolResult({ status: 'error', message: 'Link grant is missing peer session id' }, true)
    }
    const peerSessionId = grant.child_session_id
    const peerRow = getDb().prepare('SELECT title FROM sessions WHERE id = ?')
      .get(peerSessionId) as { title: string | null } | undefined
    if (!peerRow) {
      return toolResult({ status: 'error', message: `Peer session no longer exists: ${peerSessionId}` }, true)
    }
    const alreadyStarted = Boolean(grant.started_at)
    const remotePeer = parseConfig(grant.config_json).remotePeer
    if (remotePeer) {
      // Before any mail: from here on the peer's machine sends its mailbox tools here.
      try {
        await bindRemoteLinkPeer(grant, remotePeer)
      } catch (error) {
        return errorResult(error)
      }
    }
    const livePeer = remotePeer ? null : host.getSession(peerSessionId)
    if (!remotePeer && isCollaborationTargetReadOnly(peerSessionId, livePeer)) {
      return toolResult({
        status: 'error',
        message: collaborationTargetReadOnlyMessage(peerSessionId),
      }, true)
    }
    if (!alreadyStarted) store().markStarted(grant.grant_id)
    const opening = grant.task?.trim() ?? ''
    const hasOpening = opening.length > 0 && !alreadyStarted
    if (hasOpening) {
      // Deliver opening as a mailbox message (not system prompt).
      await deliverLinkOpening(grant, host)
    } else if (!alreadyStarted) {
      // No opening body — still wake the peer so it learns about the link.
      void wakeLinkPeer(host, peerSessionId, grant, false)
      store().markTaskSent(grant.grant_id)
    } else {
      // Idempotent retry: re-wake without duplicating mailbox.
      void wakeLinkPeer(host, peerSessionId, grant, false)
    }
    const peer = describeLaunchedPeer(grant)
    return toolResult({
      status: 'linked',
      mode: 'link',
      sessionId: peerSessionId,
      peerSessionId,
      ...(remotePeer ? { environmentId: remotePeer.environmentId, machine: remotePeer.label } : {}),
      reused: alreadyStarted,
      title: peer.title,
      config: peer.config,
    })
  }

  // --- spawn + handoff: both create a session and deliver the task. They differ
  // in nesting, in whether the new session gets a mailbox, and in where the new
  // session id is recorded.
  //
  // A handoff session is deliberately *not* written to child_session_id: that column
  // holds channel endpoints (spawn children, link peers), and a handoff sibling is
  // neither. The created id lives in config_json instead. ---
  const isHandoff = grant.kind === 'handoff'
  const existingHandoffSessionId = isHandoff
    ? (parseConfig(grant.config_json) as { handoffSessionId?: string }).handoffSessionId
    : undefined
  const remote = parseConfig(grant.config_json).remote
  if (remote && isHandoff) return startRemoteHandoff(grant, host)
  if (existingHandoffSessionId) {
    // Unlike a spawn child, a handoff session is not FK-linked to the grant, so
    // deleting it leaves this row behind. resolveLiveSession swallows the resume
    // failure; report it instead of throwing out of the tool call.
    const existing = resolveLiveSession(host, existingHandoffSessionId)
    if (!existing) {
      return toolResult({
        status: 'error',
        message: `The handoff session no longer exists: ${existingHandoffSessionId}`,
      }, true)
    }
    if (isCollaborationTargetReadOnly(existingHandoffSessionId, existing)) {
      return toolResult({
        status: 'error',
        message: collaborationTargetReadOnlyMessage(existingHandoffSessionId),
      }, true)
    }
    await deliverInitialTask(grant, existing)
    const peer = describeLaunchedPeer(grant)
    return toolResult({
      status: 'started',
      mode: 'handoff',
      sessionId: existingHandoffSessionId,
      reused: true,
      note: HANDOFF_NOTE,
      title: peer.title,
      config: peer.config,
    })
  }
  if (remote && grant.kind === 'spawn') return startRemoteSpawn(grant, callerSessionId, host)
  if (grant.child_session_id) {
    const liveChild = host.getSession(grant.child_session_id)
    if (isCollaborationTargetReadOnly(grant.child_session_id, liveChild)) {
      return toolResult({
        status: 'error',
        message: collaborationTargetReadOnlyMessage(grant.child_session_id),
      }, true)
    }
    const existing = liveChild
      ?? host.resumeSession(grant.child_session_id, { passive: true })
    if (existing) await deliverInitialTask(grant, existing)
    const peer = describeLaunchedPeer(grant)
    return toolResult({
      status: 'started',
      mode: grant.kind,
      sessionId: grant.child_session_id,
      reused: true,
      ...(isHandoff ? { note: HANDOFF_NOTE } : {}),
      title: peer.title,
      config: peer.config,
    })
  }

  let config: typeof approvedConfig = parseConfig(grant.config_json)
  // A parent on another machine has no session here: its child runs in a checkout cut for it.
  let desktopCheckout: DesktopCheckout | null = null
  if (config.desktopCheckout && config.remoteParent) {
    try {
      desktopCheckout = await prepareDesktopCheckout(grant, { ...config, desktopCheckout: config.desktopCheckout })
    } catch (error) {
      return errorResult(error)
    }
  }
  const parent = desktopCheckout ? null : host.getSession(callerSessionId)
  if (!desktopCheckout && !parent) return toolResult({ status: 'error', message: 'Parent session is not available' }, true)
  let cwd = desktopCheckout?.cwd ?? resolveCwd(config, parent!)
  // A bot's work session lives in the bot's home project, whatever checkout it works in.
  const parentBotId = grantBotParent(grant.grant_id)
  const parentBot = parentBotId ? getBotRow(parentBotId) : null
  if (parentBotId && !parentBot?.homePath) return toolResult({ status: 'error', message: 'The bot that approved this launch no longer exists.' }, true)
  const worktreeEnabled = !parentBot && !!config.worktree?.enabled
  // Attribute before worktree activation so the child files under the source
  // project / main checkout, not under ~/.worktrees/<new-wt>.
  let projectPath = desktopCheckout
    ? desktopCheckout.projectPath
    : parentBot
      ? (isBotCheckoutPath(parentBot, cwd) ? await resolveBotWorkProjectPath(cwd, parentBot.homePath!) : parentBot.homePath!)
      : await ensureChildProject(cwd, parent!.projectPath)
  assertControl()
  // Defense in depth: never file a collab child under a managed worktree leaf.
  if (parent && !parentBot && isManagedWorktreePath(projectPath)) projectPath = parent.projectPath
  const sourceCwd = cwd
  let createdWorktree = false
  const rollbackWorktree = () => createdWorktree ? rollbackUnusedDesktopWorktree(sourceCwd, cwd, config.worktree!).catch(error => log.warn('[collaboration] worktree rollback failed:', error)) : Promise.resolve()
  let gitBranch: string | null = desktopCheckout?.branch ?? null
  if (worktreeEnabled) {
    if (config.worktree!.existing && config.worktree!.worktreePath && existsSync(config.worktree!.worktreePath)) {
      cwd = resolve(config.worktree!.worktreePath)
      const info = await getWorktreeInfo(cwd).catch(() => null)
      const entry = info?.entries.find((e) => resolve(e.path) === cwd)
      gitBranch = entry ? (entry.branch || null) : (config.worktree!.existingHead ? null : config.worktree!.baseBranch || null)
    } else {
      const worktree = await activateWorktree(cwd, {
        baseBranch: config.worktree!.baseBranch || 'HEAD',
        mode: config.worktree!.mode,
        branchName: config.worktree!.branchName,
        carryLocalChanges: config.worktree!.carryLocalChanges,
        ifExists: config.worktree!.mode === 'attach' ? 'reuse' : undefined,
      })
      cwd = worktree.path
      gitBranch = worktree.recordedBranch
      createdWorktree = worktree.created !== false
    }
  } else if (resolve(cwd) !== resolve(projectPath)) {
    const info = await getWorktreeInfo(cwd).catch(() => null)
    const entry = info?.entries.find((e) => !e.isMain && resolve(e.path) === resolve(cwd))
    if (entry) gitBranch = entry.branch || null
  }
  try { assertControl() } catch (error) { await rollbackWorktree(); throw error }

  if (approvedConfig.profileApproval?.source === 'defaults') {
    const profile = findSessionAgentProfile(listSessionAgentProfiles(), grant.agent_id)!
    config = {
      ...profileLaunchConfig(config, profile.defaultConfig),
      profileApproval: approvedConfig.profileApproval,
      launchId: approvedConfig.launchId,
      summary: approvedConfig.summary,
      ...(codexLaunchPinsSpeed(profile.defaultConfig) ? { codexServiceTier: resolveCodexServiceTier(grant.agent_id, profile.defaultConfig, profile) } : {}),
    }
    store().updateConfig(grant.grant_id, config)
    grant = { ...grant, config_json: JSON.stringify(config) }
  }

  const childSessionId = randomUUID()
  const agentId = grant.agent_id
  const providerRowId = resolveProviderRowId(agentId)
  const profile = findSessionAgentProfile(listSessionAgentProfiles(), agentId)
  const codexServiceTier = resolveCodexServiceTier(agentId, config)
  const title = collaborationSessionTitle(deriveCollaborationName({ title: config.title, name: config.name }))
  const isWorktreeSession = worktreeEnabled || resolve(cwd) !== resolve(projectPath)
  const worktreePath = isWorktreeSession ? cwd : undefined
  createSessionRecord(projectPath, childSessionId, title, isWorktreeSession, gitBranch ?? undefined, worktreePath, providerRowId)
  if (parentBot) {
    markBotSession(childSessionId, { botId: parentBot.id, role: 'work' })
    getBotService()?.recordWorkSessionCreated({
      bot: parentBot,
      sessionId: childSessionId,
      parentSessionId: grant.parent_session_id,
      title,
      ...(config.apiProviderId ? { providerId: config.apiProviderId } : {}),
      ...(config.model ? { modelId: config.model } : {}),
    })
  }
  let child: Session
  const previousActiveId = host.getActiveSession(projectPath)?.id ?? null
  try {
    child = host.createSession({
      id: childSessionId,
      projectPath,
      cwd,
      gitBranch,
      providerId: providerRowId,
      model: config.model,
      effort: config.effort as EffortLevel | undefined,
      codexServiceTier,
      codexPermissionPreset: config.codexPermissionPreset,
      apiProviderId: config.apiProviderId,
      permissionMode: config.permissionMode as PermissionMode | undefined,
      sandboxMode: config.sandboxMode as SandboxMode | undefined,
      acpAgentId: profile?.acpAgentId ?? null,
      ...(parentBot ? { botId: parentBot.id } : {}),
      ...(isHandoff
        ? {}
        : { systemPromptAppend: collaborationSystemPrompt(grant.parent_session_id, parentBot ? { name: parentBot.name } : undefined) }),
    })
    if (previousActiveId && previousActiveId !== childSessionId) {
      try {
        host.setActiveSession(projectPath, previousActiveId)
      } catch (err) {
        log.warn(
          '[session-collaboration] failed to restore previous active session sid=%s: %s',
          previousActiveId,
          err instanceof Error ? err.message : String(err),
        )
        host.clearActiveSession(projectPath)
      }
    } else if (!previousActiveId) {
      host.clearActiveSession(projectPath)
    }
    child.setTitle(title, 'agent')
    const optionSettings = { ...launchOptionSettings(config.options), ...(config.claudeFastMode !== undefined ? { claudeFastMode: config.claudeFastMode } : {}) }
    if (Object.keys(optionSettings).length) await applyDesktopSessionSettings(child, optionSettings)
    assertControl()
    getDb().prepare(`
      UPDATE sessions
      SET provider_id = ?, provider = ?, acp_agent_id = COALESCE(?, acp_agent_id), title = ?,
          api_provider_id = ?, selected_model = ?, selected_effort = ?
      WHERE id = ?
    `).run(
      providerRowId,
      profile?.harnessId ?? null,
      profile?.acpAgentId ?? null,
      title,
      config.apiProviderId ?? null,
      config.model ?? null,
      config.effort ?? null,
      childSessionId,
    )
    store().bindStartedSession(grant, childSessionId, config)
  } catch (error) {
    await host.disposeSession(childSessionId).catch(() => {})
    getDb().prepare('DELETE FROM sessions WHERE id = ?').run(childSessionId)
    await rollbackWorktree()
    throw error
  }

  grant = isHandoff ? grant : { ...grant, child_session_id: childSessionId }
  notifyCollaborationSessionsChanged()
  notifySessionList(projectPath, childSessionId)
  if (parentBot) notifyBotList()
  await deliverInitialTask(grant, child)
  return toolResult({
    status: 'started',
    mode: grant.kind,
    sessionId: childSessionId,
    // A parent on another machine reads `cwd` as a path on this desktop.
    ...(config.desktopCheckout ? { environmentId: config.desktopCheckout.environmentId, machine: config.desktopCheckout.label } : {}),
    reused: false,
    ...(isHandoff ? { note: HANDOFF_NOTE } : {}),
    title,
    config: {
      model: config.model,
      effort: config.effort,
      fastMode: config.fastMode,
      permissionMode: config.permissionMode,
      sandboxMode: config.sandboxMode,
      cwd,
      apiProviderId: config.apiProviderId ?? null,
      title,
      ...(config.worktree ? { worktree: config.worktree } : {}),
    },
  })
}

/** The machine the parent of a remote launch runs on: this desktop, unless it keeps the mailbox of a parent elsewhere. */
function parentEnvironmentId(config: SessionAgentLaunchConfig): string {
  return config.remoteParent?.environmentId ?? localSessionEnvironmentId()
}

/**
 * A spawn child on another machine: created there through the gateway (clone,
 * worktree, session), then given its task under this desktop's lease. A retry
 * after the child exists only redelivers an undelivered task.
 */
async function startRemoteSpawn(grant: GrantRow, callerSessionId: string, host: SessionManager) {
  const config = parseConfig(grant.config_json) as SessionAgentLaunchConfig & { remote: SessionAgentRemoteLaunch }
  const peer = describeLaunchedPeer(grant)
  const reused = Boolean(grant.child_session_id)
  let childSessionId = grant.child_session_id
  let started: StartedRemoteChild | null = null
  if (!childSessionId) {
    // A parent on another machine has no session here; its endpoint row is enough.
    const parent = config.remoteParent ? null : host.getSession(callerSessionId)
    if (!parent && !config.remoteParent) {
      return toolResult({ status: 'error', message: 'Parent session is not available' }, true)
    }
    try {
      started = await startRemoteChild({
        grant,
        config,
        harnessId: listSessionAgentProfiles().find((item) => item.id === grant.agent_id)?.harnessId
          ?? grant.agent_id.replace(/-base$/, ''),
        title: peer.title,
        systemPromptAppend: collaborationSystemPrompt(grant.parent_session_id),
      })
    } catch (error) {
      return errorResult(error)
    }
    childSessionId = started.sessionId
    // The mailbox keys its endpoints by local session rows; this hidden row is
    // the child's endpoint here (the sidebar lists the child under its machine).
    if (parent) {
      createSessionRecord(parent.projectPath, childSessionId, peer.title)
      hideSession(childSessionId, true)
    } else {
      ensureRemoteEndpointRow(childSessionId, config.remote, peer.title)
    }
    // Record where it landed: retries and wakes route by this, not by the plan.
    const landed = {
      ...config,
      remote: {
        ...config.remote,
        projectPath: started.projectPath,
        eventCursor: started.eventCursor,
        cwd: started.cwd,
        branch: started.branch,
      },
    }
    store().bindStartedSession(grant, childSessionId, landed)
    store().updateConfig(grant.grant_id, landed)
    notifyCollaborationSessionsChanged()
  }
  if (grant.task_sent !== 1) {
    const parentTitle = parentSessionInfo(grant).title
    try {
      await sendToRemoteChild(childSessionId, grant.task, {
        clientMessageId: `collaboration-task-${grant.grant_id.slice(0, 16)}`,
        // Named and linked as the parent's machine's session: the child's host is not where it lives.
        collaboration: {
          kind: 'initial_task',
          fromSessionId: grant.parent_session_id,
          fromEnvironmentId: parentEnvironmentId(config),
          ...(parentTitle ? { fromSessionTitle: parentTitle } : {}),
        },
      })
    } catch (error) {
      return errorResult(error)
    }
    store().markTaskSent(grant.grant_id)
  }
  const cwd = started?.cwd ?? config.remote.cwd
  const branch = started ? started.branch : config.remote.branch
  return toolResult({
    status: 'started',
    mode: 'spawn',
    sessionId: childSessionId,
    environmentId: config.remote.environmentId,
    machine: config.remote.label,
    reused,
    title: peer.title,
    config: {
      model: config.model,
      effort: config.effort,
      permissionMode: config.permissionMode,
      sandboxMode: config.sandboxMode,
      ...(cwd ? { cwd } : {}),
      ...(branch ? { branch } : {}),
      title: peer.title,
    },
  })
}

/**
 * A handoff on another machine: created there like a spawn child, but without
 * a parent or collaboration prompt, and it gets only its task. A retry after
 * the session exists only redelivers an undelivered task.
 */
async function startRemoteHandoff(grant: GrantRow, host: SessionManager) {
  let config = parseConfig(grant.config_json) as SessionAgentLaunchConfig & {
    remote: SessionAgentRemoteLaunch
    handoffSessionId?: string
  }
  const peer = describeLaunchedPeer(grant)
  const reused = Boolean(config.handoffSessionId)
  let sessionId = config.handoffSessionId
  if (!sessionId) {
    if (!config.remoteParent && !host.getSession(grant.parent_session_id)) {
      return toolResult({ status: 'error', message: 'Parent session is not available' }, true)
    }
    let started: StartedRemoteChild
    try {
      started = await startRemoteChild({
        grant,
        config,
        harnessId: listSessionAgentProfiles().find((item) => item.id === grant.agent_id)?.harnessId
          ?? grant.agent_id.replace(/-base$/, ''),
        title: peer.title,
      })
    } catch (error) {
      return errorResult(error)
    }
    sessionId = started.sessionId
    config = {
      ...config,
      remote: { ...config.remote, projectPath: started.projectPath, cwd: started.cwd, branch: started.branch },
    }
    store().bindStartedSession(grant, sessionId, config)
    config = { ...config, handoffSessionId: sessionId }
    notifyCollaborationSessionsChanged()
  }
  if (grant.task_sent !== 1) {
    const parentTitle = parentSessionInfo(grant).title
    try {
      await sendToRemoteSession(
        { environmentId: config.remote.environmentId, label: config.remote.label, projectPath: config.remote.projectPath, providerId: grant.agent_id },
        sessionId,
        initialTaskContent(grant),
        {
          clientMessageId: `collaboration-task-${grant.grant_id.slice(0, 16)}`,
          collaboration: {
            kind: 'initial_task',
            fromSessionId: grant.parent_session_id,
            fromEnvironmentId: parentEnvironmentId(config),
            ...(parentTitle ? { fromSessionTitle: parentTitle } : {}),
          },
        },
      )
    } catch (error) {
      return errorResult(error)
    }
    store().markTaskSent(grant.grant_id)
  }
  return toolResult({
    status: 'started',
    mode: 'handoff',
    sessionId,
    environmentId: config.remote.environmentId,
    machine: config.remote.label,
    reused,
    note: HANDOFF_NOTE,
    title: peer.title,
    config: {
      model: config.model,
      effort: config.effort,
      permissionMode: config.permissionMode,
      sandboxMode: config.sandboxMode,
      ...(config.remote.cwd ? { cwd: config.remote.cwd } : {}),
      ...(config.remote.branch ? { branch: config.remote.branch } : {}),
      title: peer.title,
    },
  })
}

/**
 * Deliver link opening via mailbox + turn wake. Never touches system prompt.
 */
async function deliverLinkOpening(grant: GrantRow, host: SessionManager): Promise<void> {
  if (grant.task_sent === 1) return
  if (!grant.child_session_id) return
  const content = grant.task.trim()
  if (!content) {
    store().markTaskSent(grant.grant_id)
    return
  }
  const recipientSessionId = grant.child_session_id
  store().appendLinkOpening(grant, recipientSessionId, content)
  notifyCollaborationMailboxChanged(recipientSessionId)
  void wakeLinkPeer(host, recipientSessionId, grant, true)
}
