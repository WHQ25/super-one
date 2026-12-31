import { listNodeLiveHarnessModels } from './harness-model-catalog'
/**
 * Credential-scoped Agent collaboration grants + mailbox (desktop parity).
 *
 * Ownership lives on the node SessionRuntime path: grants, messages, and
 * cursors are durable in state.sqlite and survive node restart. The rows,
 * authorization, and agent-facing text come from @superone/runtime/collaboration.
 */

import type { AgentEvent, SessionAgentProfile } from '@superone/shared/agent-types'
import { SESSION_DURABLE_EVENT } from '@superone/shared/environment'
import { BOT_PAUSE_INTERRUPTION, URGENT_MAIL_INTERRUPTION, isNodeRestartInterruption } from '@superone/shared/session-interruption'
import { takesInputMidTurn } from '@superone/runtime/session'
import {
  assertContinuable,
  BOT_PAUSE_STOP_STATUS,
  childStoppedWakeText,
  CollaborationError,
  CollaborationStore,
  CollaborationWakeDeferredError,
  CollaborationWakeQueue,
  continueCollaboration,
  listMailboxChannels,
  parseGrantConfig,
  type ContinuedSessionState,
} from '@superone/runtime/collaboration'
import type { CollaborationContext, CollaborationDeps } from './collaboration-context'
import {
  detachCollaborationChild,
  retrieveCollaborationMessages,
  sendCollaborationMessage,
  type CollaborationDetachInput,
  type CollaborationRetrieveInput,
  type CollaborationSendInput,
} from './collaboration-messaging'
import { launchedSessionPromptAppend, listCollaborationProfiles } from './collaboration-profiles'
import { requestCollaboration, type CollaborationRequestInput } from './collaboration-request'
import { startCollaboration, type CollaborationStartInput } from './collaboration-start'
import { suggestTask, suggestedTaskOptions, launchNodeSuggestedTask } from './suggested-task'
import { NodeBotPauses } from './bot-pauses'
import { NodeBotWorkRequests, workSessionAnswer } from './bot-work-requests'
import type { SuggestedTaskLaunchChoice } from '@superone/shared/suggested-task'

export type { CollaborationDeps } from './collaboration-context'

/**
 * Urgent mail for a running turn whose agent cannot take input mid-turn stops
 * that turn, so the wake runs next. Agents that can take it are left running:
 * `sendWithoutLease` steers the wake into their turn. A failed stop leaves the
 * wake for the turn's end, as ordinary mail.
 */
async function stopTurnForUrgentMail(deps: CollaborationDeps, sessionId: string): Promise<void> {
  const session = deps.sessions.get(sessionId)
  if (session?.status !== 'streaming' || takesInputMidTurn(session.harnessId)) return
  try {
    await deps.sessions.interruptWithoutLease(sessionId, URGENT_MAIL_INTERRUPTION)
  } catch (error) {
    throw new CollaborationWakeDeferredError(`Could not stop the turn for urgent mail: ${String(error)}`)
  }
}

/**
 * Same-environment Agent collaboration service.
 * Replaces the flat collaboration_messages mailbox with grant-scoped tables.
 */
export class CollaborationService {
  private readonly ctx: CollaborationContext
  private readonly unsubscribe: () => void
  /** A bot's work sessions hand what they wait for to the bot's session that started them. */
  private readonly botWork: NodeBotWorkRequests
  /** The bots their desktop has paused: read before the first wake is delivered. */
  private readonly botPauses: NodeBotPauses
  private readonly taskLaunches = new Map<string, Promise<{ sessionId: string }>>()
  private readonly pendingPredecessorSettles = new Set<string>()

  constructor(private readonly deps: CollaborationDeps) {
    const pauses = new NodeBotPauses(deps.db)
    this.botPauses = pauses
    const wakes = new CollaborationWakeQueue(deps.db, {
      canAdmit: (sessionId, { urgent }) => {
        const session = deps.sessions.get(sessionId)
        if (!session) return true
        // A paused bot takes no turn of its own: what is queued for its sessions waits for the resume.
        if (session.botOwner && pauses.isPaused(session.botOwner.botId)) return false
        if (session.status === 'error' || session.pendingInteraction) return false
        // Urgent mail enters a running turn: `admit` steers it in or stops the turn first.
        if (session.status === 'streaming') return urgent
        if (session.status !== 'interrupted') return true
        // Reconciliation runs before this service subscribes. Recover its
        // durable reason without treating a human stop as a machine restart.
        const latest = deps.db.prepare(`SELECT payload_json FROM environment_events
          WHERE aggregate_type = 'session' AND aggregate_id = ? AND event_type = ?
          ORDER BY sequence DESC LIMIT 1`).get(sessionId, SESSION_DURABLE_EVENT.turnInterrupted) as { payload_json: string } | undefined
        if (!latest) return false
        try {
          const reason = JSON.parse(latest.payload_json)?.reason
          // A work session the pause stopped may hear from its bot again; one a person stopped may not.
          // A turn stopped for urgent mail goes on with that mail.
          return isNodeRestartInterruption(reason) || reason === BOT_PAUSE_INTERRUPTION || reason === URGENT_MAIL_INTERRUPTION
        } catch { return false }
      },
      admit: async (sessionId, text, requestId, onInputAccepted, beforeInput, admission) => {
        if (admission?.urgent) await stopTurnForUrgentMail(deps, sessionId)
        return deps.sessions.sendWithoutLease({ sessionId, text, requestId, source: 'task-notification' }, { onInputAccepted, beforeInput })
      },
      warn: (message) => console.warn(message),
    })
    this.ctx = {
      deps,
      store: new CollaborationStore(deps.db, { onMailboxChanged: deps.onMailboxChanged }),
      wakes,
      listProfiles: () => this.listProfiles(),
    }
    this.botWork = new NodeBotWorkRequests({ sessions: deps.sessions, store: this.ctx.store, wakes, paused: (botId) => pauses.isPaused(botId), warn: (message) => console.warn(message) })
    this.unsubscribe = deps.events.onAppend((event) => {
      if (event.aggregateType !== 'session') return
      this.botWork.observe(event.aggregateId, event.eventType, event.payload)
      const agentEvent = (event.payload as { event?: AgentEvent } | null)?.event
      if (agentEvent) {
        wakes.observe(event.aggregateId, agentEvent)
        if (agentEvent.type === 'content_delta' || agentEvent.type === 'message_complete') {
          this.settlePredecessorOnFirstReply(event.aggregateId)
        }
      }
      if (event.eventType === SESSION_DURABLE_EVENT.turnError) {
        wakes.observe(event.aggregateId, { type: 'message_error', messageId: '', error: 'turn failed' })
      } else if (event.eventType === SESSION_DURABLE_EVENT.turnInterrupted) {
        const reason = (event.payload as { reason?: string } | null)?.reason
        wakes.observe(event.aggregateId, { type: 'message_interrupted', messageId: '', reason })
      } else if (event.eventType === SESSION_DURABLE_EVENT.turnCompleted) {
        this.settlePredecessorOnFirstReply(event.aggregateId)
        wakes.observe(event.aggregateId, { type: 'message_complete', messageId: '' })
      }
      if (!event.ephemeral) wakes.start()
    })
    wakes.start()
  }

  dispose(): void { this.unsubscribe(); this.ctx.wakes.dispose() }

  /** Agent profiles from session_providers (+ ready-harness fallback). */
  isSpawnChild(sessionId: string): boolean { return this.ctx.store.isSpawnChild(sessionId) }

  listProfiles(): SessionAgentProfile[] {
    return listCollaborationProfiles(this.deps)
  }

  private acpDiscovery: Promise<void> | null = null
  private acpDiscoveredAt = 0
  private readonly liveDiscovery = new Map<string, Promise<void>>()
  private readonly liveDiscoveredAt = new Map<string, number>()

  /**
   * Cold catalog discovery for both the remote picker and the list-agents tool.
   * `force` is the model-list refresh: skip the 30s record and probe again.
   */
  async discoverProfiles(force = false): Promise<SessionAgentProfile[]> {
    await Promise.all([
      this.refreshAcpModels(force),
      this.refreshLiveModels('claude', force),
      this.refreshLiveModels('codex', force),
    ])
    return this.listProfiles()
  }

  private async refreshAcpModels(force = false): Promise<void> {
    if (!this.deps.harnesses.isSessionHarnessRunnable('acp')) return
    if (!force && this.acpDiscoveredAt !== 0 && Date.now() - this.acpDiscoveredAt <= 30000) return
    if (!force && this.acpDiscovery) return this.acpDiscovery
    const run = listNodeLiveHarnessModels({
      store: this.deps.providers, harness: 'acp', apiProviderId: null, harnesses: this.deps.harnesses, force,
    }).then(models => {
      this.deps.acpModels = models ?? []
      this.acpDiscoveredAt = Date.now()
    }).catch(error => { console.warn('[collaboration] ACP model discovery failed:', error) })
      .finally(() => { if (this.acpDiscovery === run) this.acpDiscovery = null })
    this.acpDiscovery = run
    await run
  }

  /**
   * Ask the harness what it serves. An empty probe leaves the offline slug
   * table in place and is remembered for 30s; a thrown probe is retried.
   * `force` skips that record and the catalog cache.
   */
  private async refreshLiveModels(harness: 'claude' | 'codex', force = false): Promise<void> {
    if (!this.deps.harnesses.isSessionHarnessRunnable(harness)) return
    const discoveredAt = this.liveDiscoveredAt.get(harness) ?? 0
    if (!force && this.liveDiscoveredAt.has(harness) && Date.now() - discoveredAt <= 30000) return
    if (!force) {
      const existing = this.liveDiscovery.get(harness)
      if (existing) return existing
    }
    const run = listNodeLiveHarnessModels({
      store: this.deps.providers,
      harness,
      apiProviderId: null,
      harnesses: this.deps.harnesses,
      options: { experimentalClaudeOpenAiChatEnabled: this.deps.experimentalClaudeOpenAiChatEnabled?.() ?? false },
      force,
    }).then(models => {
      this.deps.liveHarnessModels ??= {}
      if (models && models.length > 0) this.deps.liveHarnessModels[harness] = models
      else delete this.deps.liveHarnessModels[harness]
      this.liveDiscoveredAt.set(harness, Date.now())
    }).catch(error => { console.warn(`[collaboration] ${harness} model discovery failed:`, error) })
      .finally(() => { if (this.liveDiscovery.get(harness) === run) this.liveDiscovery.delete(harness) })
    this.liveDiscovery.set(harness, run)
    await run
  }

  /** `work_session_answer` from a bot's own session: what its work sessions wait for, or its decision for one request. */
  answerBotWork(sessionId: string, args: unknown) { return workSessionAnswer(this.botWork, sessionId, args) }

  /**
   * The desktop a bot lives on says the bot is paused or resumed
   * (`bot.setPaused`, docs/features/bots.md §Pausing a bot). The state is what
   * is told, so telling it again does nothing: only the change to paused stops
   * the bot's running work sessions, and only the change back hands their
   * mail and their open requests to the bot again.
   */
  async setBotPaused(input: { botId: string; paused: boolean }): Promise<{ stoppedWorkSessions: number }> {
    if (!this.botPauses.set(input.botId, input.paused)) return { stoppedWorkSessions: 0 }
    const work = this.deps.sessions.list().filter((session) => session.botOwner?.botId === input.botId && session.botOwner.role === 'work')
    if (!input.paused) {
      for (const session of work) {
        // The pause stopped them, which also stopped their mail: the bot may message them again.
        this.ctx.wakes.resume(session.sessionId)
        // What they wait for goes back to the bot.
        this.botWork.rescan(session.sessionId)
      }
      // And what was held for the bot's own sessions is delivered.
      this.ctx.wakes.start()
      return { stoppedWorkSessions: 0 }
    }
    const at = this.botPauses.pausedAt(input.botId)
    let stopped = 0
    for (const session of work) {
      try {
        if (!(await this.deps.sessions.interruptWithoutLease(session.sessionId, BOT_PAUSE_INTERRUPTION))) continue
      } catch (err) {
        console.warn(`[bots] could not stop work session ${session.sessionId} of paused ${input.botId}: ${String(err)}`)
        continue
      }
      stopped++
      // An interrupted run wakes nobody on its own: say it, for the bot to read once it is resumed.
      const parentSessionId = this.ctx.store.spawnGrantForChild(session.sessionId)?.parent_session_id
      if (parentSessionId) {
        this.ctx.wakes.enqueue(parentSessionId, `collab-stop:${session.sessionId}:pause:${at}`, childStoppedWakeText({
          sessionId: session.sessionId,
          title: session.title?.trim() || session.sessionId.slice(0, 8),
          status: BOT_PAUSE_STOP_STATUS,
        }))
      }
    }
    return { stoppedWorkSessions: stopped }
  }

  suggestTask(sessionId: string, args: unknown) { return suggestTask(this.ctx, sessionId, args) }
  suggestedTaskLaunchOptions(sessionId: string, taskId: string, force = false) {
    return suggestedTaskOptions(this.ctx, sessionId, taskId, { force })
  }
  launchSuggestedTask(sessionId: string, taskId: string, choice: SuggestedTaskLaunchChoice | undefined, assertControl: () => void, controllerClientSessionId: string) {
    assertControl()
    const key = `${sessionId}:${taskId}`
    const active = this.taskLaunches.get(key)
    if (active) return active
    const run = launchNodeSuggestedTask(this.ctx, sessionId, taskId, choice, assertControl, controllerClientSessionId).finally(() => this.taskLaunches.delete(key))
    this.taskLaunches.set(key, run)
    return run
  }

  request(input: CollaborationRequestInput) {
    return requestCollaboration(this.ctx, input)
  }

  start(input: CollaborationStartInput) {
    return startCollaboration(this.ctx, input)
  }

  send(input: CollaborationSendInput) {
    return sendCollaborationMessage(this.ctx, input)
  }

  retrieve(input: CollaborationRetrieveInput) {
    return retrieveCollaborationMessages(this.ctx, input)
  }

  detach(input: CollaborationDetachInput) {
    return detachCollaborationChild(this.ctx, input)
  }

  /**
   * `collaboration.linkExternalPeer`: a session on the controlling machine
   * linked `sessionId`, and its mailbox moves there. Refused while the session
   * has channels here, whose mail would then go unread.
   */
  linkExternalPeer(input: { sessionId: string; peerSessionId: string; grantId: string }): { sessionId: string } {
    const session = this.deps.sessions.get(input.sessionId)
    if (!session) throw new CollaborationError(`Unknown session: ${input.sessionId}`, 'not_found')
    if (session.botOwner) {
      throw new CollaborationError('A bot\'s session cannot be linked from another machine.', 'failed_precondition')
    }
    const alreadyExternal = session.externalParent || session.externalLinks?.length || session.mailboxHost
    if (!alreadyExternal && this.ctx.store.channelsFor(input.sessionId).length > 0) {
      throw new CollaborationError(
        `Session ${input.sessionId} already collaborates with sessions on its own machine; `
        + 'link it from one of them, or from a session there.',
        'failed_precondition',
      )
    }
    this.deps.sessions.addExternalLink(input.sessionId, { sessionId: input.peerSessionId, grantId: input.grantId })
    return { sessionId: input.sessionId }
  }

  /** True while `sessionId` has a mailbox channel on this node. */
  hasChannels(sessionId: string): boolean {
    return this.ctx.store.channelsFor(sessionId).length > 0
  }

  /** True when `peerSessionId`, or the session it continued in, is a peer of `sessionId` in this node's mailbox. */
  hasPeer(sessionId: string, peerSessionId: string): boolean {
    const peer = this.ctx.store.currentSessionFor(peerSessionId.trim())
    return listMailboxChannels(this.ctx.store, sessionId, () => null).some((channel) => channel.peer.sessionId === peer)
  }

  /** True when this node approved `launchId` for `sessionId`. */
  hasLaunch(sessionId: string, launchId: string): boolean {
    return this.ctx.store.grantForLaunch(sessionId, launchId.trim()) !== null
  }

  /** The session `sessionId` was continued in; null when it was not. */
  successorOf(sessionId: string): string | null { return this.ctx.store.successorOf(sessionId) }

  /** Throws when `from` cannot be continued in a new session now. */
  assertContinuable(from: string): void {
    assertContinuable(this.ctx.store, this.ctx.wakes, from, this.continuedState(from))
  }

  /**
   * `to` was just created to continue `from`: it takes over `from`'s channels
   * and wakes, and the child prompt moves with a spawn grant.
   */
  continueSession(from: string, to: string): void {
    continueCollaboration(this.ctx.store, this.ctx.wakes, from, to, this.continuedState(from))
    this.deps.sessions.recordContinuation(from, to)
    this.pendingPredecessorSettles.add(to)
    // A child of a session on another machine: that machine holds the channel and moves it.
    this.deps.sessions.moveExternalChannels(from, to)
    const grant = this.ctx.store.spawnGrantForChild(to)
    if (grant) {
      this.deps.sessions.setSystemPromptAppend(to, launchedSessionPromptAppend(grant))
      this.deps.sessions.setSystemPromptAppend(from, null)
    }
  }

  /** The person took `sessionId` back before its successor's first reply. */
  releasePredecessorSettle(sessionId: string): void {
    const to = this.successorOf(sessionId)
    if (to) this.pendingPredecessorSettles.delete(to)
  }

  private settlePredecessorOnFirstReply(successorId: string): void {
    if (!this.pendingPredecessorSettles.delete(successorId)) return
    const from = this.ctx.store.predecessorOf(successorId)
    if (!from) return
    const session = this.deps.sessions.get(from)
    if (!session || session.isSettled) return
    try {
      this.deps.sessions.setUiFlags(from, { isSettled: true })
    } catch (error) {
      console.warn(`[collaboration] could not settle predecessor ${from}: ${String(error)}`)
    }
  }

  private continuedState(sessionId: string): ContinuedSessionState | null {
    const session = this.deps.sessions.get(sessionId)
    return session ? { busy: session.status === 'streaming' || session.pendingInteraction != null } : null
  }

  /** Reconstruct the system-prompt append of launched sessions after restart (never link). */
  rehydrateSystemPrompts(): void {
    const launched = [
      ...this.ctx.store.startedSpawnGrants().map((grant) => ({ grant, sessionId: grant.child_session_id })),
      ...this.ctx.store.startedHandoffGrants().map((grant) => ({
        grant,
        sessionId: parseGrantConfig<{ handoffSessionId?: string }>(grant.config_json).handoffSessionId,
      })),
    ]
    for (const { grant, sessionId } of launched) {
      if (!sessionId || !this.deps.sessions.get(sessionId)) continue
      this.deps.sessions.setSystemPromptAppend(sessionId, launchedSessionPromptAppend(grant))
    }
  }
}

/** @deprecated Use CollaborationService. Kept as a type alias for gradual migration. */
export type CollaborationMailbox = CollaborationService
