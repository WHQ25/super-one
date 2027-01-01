import { randomUUID } from 'node:crypto'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { getEnvironmentHost } from '../environment/environment-host'
import { BOT_CHANNELS } from '@superone/shared/bot-management'
import { botHomeIdFor, resolveBotHomeHostCapabilities, type BotHomePrincipal } from '@superone/shared/bot-home'
import { BOT_GENERAL_CONTEXT_LIMIT, BOT_GENERAL_SESSION_KEY, type BotSessionRole } from '@superone/shared/bot-program'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { setBehaviorGitPathResolver } from '@superone/runtime/bot'
import { botMachineFile, botUserFile } from '@superone/runtime/fs/bot-home'
import { getDb } from '../db/database'
import { getBotKv, getBotSessionRole, markBotSessionRoleSettled, setBotKv } from '../db/db-bot-home'
import { getBotRow, getDeletedBotRow, newestBotSessionId, resetBotHomeUnread } from '../db/db-bots'
import { notifyBotList } from '../session/session-list-watch'
import { pinnedDesktopLayoutCall } from '../browser/browser-automation-bridge'
import { getHarnessManager } from '../harness/service'
import { setBotActionToolRuntime } from '../mcp/bot-action-tools'
import { setBotBehaviorToolRuntime } from '../mcp/bot-behavior-tools'
import { setBotHomeToolRuntime } from '../mcp/bot-home-tools'
import { executeSuperoneMcpTool } from '../mcp/superone-mcp-tool-surface'
import type { SessionManager } from '../session/types'
import { ensureShellPath } from '../shell-path'
import log from '../logger'
import { sanitizeAttachmentMetadataForDecision } from './bot-home-attachments'
import { BotBehaviorsService } from './bot-behaviors-service'
import { BotBehaviorAutoUpdater } from './bot-behavior-updater'
import { BotEventDispatcher } from './bot-event-dispatcher'
import { listPendingContextForSession, migrateLegacyBotHome } from './bot-home-context'
import { reconcilePriorBootLocalDispatch } from './bot-home-recovery'
import { BotHomeRouter } from './bot-home-router'
import { BotHomeService } from './bot-home-service'
import { createBotHostPublication } from './bot-host-publication'
import { createBotHostSessionAccess, runBotDecisionBoolean, runBotDecisionChoose } from './bot-host-sessions'
import { decisionMethods } from './bot-decisions'
import { createBotHostTurnRunner } from './bot-host-turns'
import { createBotReviews } from './bot-reviews'
import { redactText } from './bot-redaction'
import { readRecentReactionSummaries } from './bot-review-receipt'
import { botNodeId, interruptBotNodeSession, resolveBotNode } from './bot-node'
import type { BotService } from './bot-service'
import { setBotWorkControlChangeListener, type BotWorkControlChangeListener } from './bot-work'
import { createBotActivityTracker, type BotActivityTracker } from './bot-activity-tracker'
import { createWorkTurnTracker } from './bot-work-turn-tracker'
export { migrateLegacyBotHome } from './bot-home-context'

export interface BotRuntimeHost {
  home: BotHomeService
  router: BotHomeRouter
  behaviors: BotBehaviorsService
  autoUpdater: BotBehaviorAutoUpdater
  events: BotEventDispatcher
  recordEvidence: ReturnType<typeof createBotReviews>['evidence']
  resumeLearning: () => void
  notifySessionSettled: (input: {
    botId: string
    sessionId: string
    role: 'home' | 'work'
    status: 'completed' | 'failed' | 'cancelled' | 'rotated' | 'replaced' | 'retired'
    reason?: 'completed' | 'failed' | 'cancelled' | 'replaced' | 'retired'
    successorSessionId?: string
    summary?: string
  }) => Promise<void>
  dispose: () => void
}

let instance: BotRuntimeHost | null = null

export function getBotRuntimeHost(): BotRuntimeHost | null {
  return instance
}

export function initBotRuntimeHost(deps: {
  bots: BotService
  sessions: SessionManager
  sendIpc: (channel: string, ...args: unknown[]) => void
  wakeSession?: (sessionId: string, notificationId: string, text: string) => void
  cancelSessionWakes?: (sessionId: string, prefix: string) => void
}): BotRuntimeHost {
  setBehaviorGitPathResolver(() => ensureShellPath())
  const sessionTurnQueues = new Map<string, Promise<unknown>>()
  const serializeSessionTurn = <T>(sessionId: string, fn: () => Promise<T>): Promise<T> => {
    const prev = sessionTurnQueues.get(sessionId) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(fn)
    sessionTurnQueues.set(sessionId, next)
    const cleanup = () => {
      if (sessionTurnQueues.get(sessionId) === next) sessionTurnQueues.delete(sessionId)
    }
    next.then(cleanup, cleanup)
    return next
  }

  const resolveBotMeta = (botId: string) => {
    const row = getBotRow(botId)
    if (!row?.spec || !row.homePath) return null
    const envId = botNodeId(row) ?? 'local'
    return {
      botId: row.id,
      homePath: row.homePath,
      environmentId: envId,
      spec: row.spec,
      paused: Boolean(row.pausedAt),
    }
  }

  let routerRef: BotHomeRouter | null = null
  let behaviorsRef: BotBehaviorsService | null = null
  let eventDispatcherRef: BotEventDispatcher | null = null
  let reviewsRef: ReturnType<typeof createBotReviews> | null = null
  let activityTrackerRef: BotActivityTracker | null = null
  let autoUpdaterRef: BotBehaviorAutoUpdater | null = null

  const home = new BotHomeService({
    db: getDb,
    resolveBot: (botId) => {
      const row = getBotRow(botId)
      if (row?.spec && row.homePath) {
        const summary = deps.bots.get(botId)
        const envId = botNodeId(row) ?? 'local'
        const environmentKind = row.spec.computer.kind === 'host' ? 'local' : row.spec.computer.kind
        const gateway = environmentKind === 'local' ? null : getEnvironmentHost().getGateway(envId)
        const descriptor = gateway && 'cachedDescriptor' in gateway
          ? gateway.cachedDescriptor as { capabilities?: { botExplicitHome?: boolean } } | null : null
        return {
          botId: row.id,
          projectPath: row.homePath,
          environmentId: envId,
          environmentKind,
          capabilities: resolveBotHomeHostCapabilities({
            environmentKind,
            harnessSupportsFork: environmentKind === 'local' && HARNESS_CAPABILITIES[row.spec.runtime.harnessId]?.supportsFork === true,
            remoteConnected: Boolean(descriptor),
            remoteSupportsExplicitHome: descriptor?.capabilities?.botExplicitHome === true,
          }),
          runtime: row.spec.runtime,
          paused: Boolean(row.pausedAt),
          harnessDisabled: deps.bots.harnessDisabled?.(row) ?? false,
          deleted: false,
          legacySessionId: summary?.homeSessionId ?? null,
        }
      }
      const deleted = getDeletedBotRow(botId)
      if (deleted) {
        return {
          botId: deleted.id,
          projectPath: deleted.homePath ?? '',
          environmentId: 'local',
          deleted: true,
        }
      }
      return null
    },
    authorize: (principal, botId, op) => {
      if (!deps.bots.isEnabled()) return false
      if (!principal.principalId) return false
      if (principal.kind === 'desktop_window' || principal.kind === 'host') return true
      if (principal.kind === 'paired_phone' || principal.kind === 'controller_desktop') {
        const row = getBotRow(botId)
        if (!row) return false
        return op === 'read' || Boolean(principal.deviceId || principal.connectionId)
      }
      return false
    },
    verifySessionControl: async ({ interaction }) => {
      const live = deps.sessions.getSession(interaction.ownerId)
      if (!live) {
        throw Object.assign(new Error(`Session ${interaction.ownerId} is unavailable`), { code: 'interaction_unavailable' })
      }
      live.lease.assertMutation()
      return () => {
        const current = deps.sessions.getSession(interaction.ownerId)
        if (!current) {
          throw Object.assign(new Error(`Session ${interaction.ownerId} is no longer active`), { code: 'interaction_unavailable' })
        }
        current.lease.assertMutation()
      }
    },
    onInteractionAnswered: async (interaction) => {
      if (interaction.ownerKind === 'run') {
        const delivered = routerRef?.deliverInteractionAnswer(interaction.questionId, interaction.answer)
        if (delivered) return
        throw Object.assign(new Error(`Run interaction ${interaction.questionId} is no longer pending`), { code: 'stale_interaction' })
      }
      if (interaction.ownerKind === 'session') {
        const live = deps.sessions.getSession(interaction.ownerId)
        if (!live) {
          throw Object.assign(new Error(`Session ${interaction.ownerId} is unavailable`), { code: 'interaction_unavailable' })
        }
        const pending = live.getPendingInteractions().find((p) => {
          if (p.type === 'permission_request' || p.type === 'ask_user_question' || p.type === 'plan_approval') {
            return p.request.requestId === interaction.questionId
          }
          return false
        })
        if (!pending) {
          throw Object.assign(new Error(`Interaction ${interaction.questionId} is no longer pending in session ${interaction.ownerId}`), { code: 'stale_interaction' })
        }
        if (pending.type === 'permission_request') {
          let allow: boolean
          let alwaysAllow = false
          const ans = interaction.answer
          if (ans === true || ans === 'allow' || ans === 'Approve') {
            allow = true
          } else if (ans === 'allow_always') {
            allow = true
            alwaysAllow = true
          } else if (ans === false || ans === 'deny' || ans === 'Deny' || ans === 'Reject') {
            allow = false
          } else if (ans && typeof ans === 'object' && typeof (ans as { decision?: unknown }).decision === 'string') {
            const dec = (ans as { decision: string }).decision
            if (dec === 'allow' || dec === 'allow_always') {
              allow = true
              alwaysAllow = dec === 'allow_always'
            } else if (dec === 'deny') {
              allow = false
            } else {
              throw Object.assign(new Error(`Invalid permission decision: ${dec}`), { code: 'invalid_argument' })
            }
          } else {
            throw Object.assign(new Error('Invalid permission answer format; expected allow, allow_always, deny, or boolean'), { code: 'invalid_argument' })
          }
          const handled = live.respondToPermission(interaction.questionId, allow, alwaysAllow)
          if (!handled) {
            throw Object.assign(new Error(`Session ${interaction.ownerId} rejected permission response ${interaction.questionId}`), { code: 'interaction_unavailable' })
          }
        } else if (pending.type === 'ask_user_question') {
          let answerMap: Record<string, string>
          if (interaction.answer && typeof interaction.answer === 'object' && !Array.isArray(interaction.answer)) {
            answerMap = Object.fromEntries(
              Object.entries(interaction.answer as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]),
            )
          } else if (typeof interaction.answer === 'string' && pending.request.questions.length === 1) {
            answerMap = { [pending.request.questions[0]!.question]: interaction.answer }
          } else {
            throw Object.assign(new Error('Invalid question answer format; expected key-value answers object'), { code: 'invalid_argument' })
          }
          live.respondToQuestion(interaction.questionId, answerMap)
        } else if (pending.type === 'plan_approval') {
          let approved: boolean
          let feedback: string | undefined
          const ans = interaction.answer
          if (ans === true || ans === 'Approve' || ans === 'approve') {
            approved = true
          } else if (ans === false || ans === 'Reject' || ans === 'reject') {
            approved = false
          } else if (ans && typeof ans === 'object' && typeof (ans as { approved?: unknown }).approved === 'boolean') {
            approved = (ans as { approved: boolean }).approved
            if (typeof (ans as { feedback?: unknown }).feedback === 'string') {
              feedback = (ans as { feedback: string }).feedback
            }
          } else {
            throw Object.assign(new Error('Invalid plan approval answer format; expected approve, reject, or boolean'), { code: 'invalid_argument' })
          }
          live.respondToPlanApproval(interaction.questionId, approved, feedback)
        }
      }
    },
    onLegacyMigrate: (botId, service) => {
      try {
        migrateLegacyBotHome(botId, service)
        return true
      } catch (err) {
        log.warn('[bots] legacy Home migration for %s failed: %s', botId, String(err))
        return false
      }
    },
    onRemoteCatchUp: (botId) => {
      void routerRef?.catchUpRemoteBot(botId).catch((err: unknown) =>
        log.warn('[bots] remote catch-up for %s failed: %s', botId, String(err)),
      )
    },
    getActiveActivities: (botId, activeTasks) => activityTrackerRef?.listForBot(botId, activeTasks) ?? [],
    onPostCommitted: ({ botId, homeId, environmentId, entry }) => {
      void eventDispatcherRef?.emit({
        type: 'message_posted',
        eventId: `evt_posted_${entry.entryId}`,
        botId,
        homeId,
        environmentId,
        occurredAt: entry.createdAt,
        ...(entry.sourceRef?.sessionId ? { sessionId: entry.sourceRef.sessionId } : {}),
        ...(entry.sourceRef?.role ? { role: entry.sourceRef.role as BotSessionRole } : {}),
        ...(entry.requestId ? { correlationId: entry.requestId } : {}),
        entryId: entry.entryId,
        authorKind: entry.authorKind,
        authorId: entry.authorId,
        requestId: entry.requestId,
        ...(entry.replyToEntryId ? { replyToEntryId: entry.replyToEntryId } : {}),
        ...(entry.sourceRef?.sessionId ? { sourceSessionId: entry.sourceRef.sessionId } : {}),
        hasText: entry.text.trim().length > 0,
        hasWidget: Boolean(entry.widgets?.length),
        ...(entry.widgets?.[0]?.template ? { widgetTemplate: entry.widgets[0].template } : {}),
        artifactIds: (entry.artifacts ?? []).map((a) => a.artifactId),
        ...(entry.appView?.viewId ? { appViewId: entry.appView.viewId } : {}),
      })
    },
    onChange: (event) => {
      deps.sendIpc(BOT_CHANNELS.homeChanged, event.botId)
      if (event.kind === 'read_position' || (event.kind === 'entry_upsert' && event.entry?.authorKind === 'user')) {
        const homeSessionId = newestBotSessionId(event.botId, 'home')
        if (homeSessionId) deps.bots.markSessionSeen?.(homeSessionId)
        resetBotHomeUnread(event.botId)
        notifyBotList()
        return
      }
      if (event.kind === 'entry_upsert' && event.entry && event.entry.authorKind !== 'user' && event.entry.status === 'completed') {
        notifyBotList()
        return
      }
      if (event.kind === 'task_upsert' && event.task?.dispatch && ['completed', 'cancelled', 'failed'].includes(event.task.status)) {
        void eventDispatcherRef?.flushPending(event.botId).catch(err => log.warn('[bots] Dispatch event failed: %s', String(err)))
      }
      if (event.kind === 'task_upsert' || event.kind === 'interaction_upsert') {
        notifyBotList()
      }
    },
    onCancelWork: async ({ botId, runIds, taskIds, invocationIds, sessionRefs }) => {
      if (routerRef) {
        await routerRef.cancelActiveWork({ botId, runIds, taskIds, invocationIds })
      }
      for (const ref of sessionRefs) {
        if (ref.environmentId === 'local') {
          await deps.sessions.getSession(ref.sessionId)?.interrupt().catch(() => undefined)
        } else {
          await interruptBotNodeSession(ref.environmentId, ref.sessionId).catch(() => undefined)
        }
      }
    },
  })

  const createOrEnsureHomeSession = (botId: string) =>
    typeof deps.bots.createHomeSession === 'function'
      ? deps.bots.createHomeSession(botId)
      : deps.bots.ensureHomeThread(botId)

  const publication = createBotHostPublication({
    bots: deps.bots,
    sessions: deps.sessions,
    home,
    resolveBotMeta,
    isReview: (botId, sessionId) => Boolean(reviewsRef?.isReview(botId, sessionId)),
  })

  const reviews = createBotReviews({
    ...deps,
    home,
    behaviors: () => behaviorsRef!,
    homePost: (botId, payload) => publication.commitBehaviorHomePost(botId, payload),
    serializeSessionTurn,
  })
  reviewsRef = reviews

  const notifySessionSettled: BotRuntimeHost['notifySessionSettled'] = async (input) => {
    if (reviews.isReview(input.botId, input.sessionId)) return
    const existingBinding = getBotSessionRole(getDb(), input.sessionId)
    if (existingBinding && !existingBinding.settledAt) {
      markBotSessionRoleSettled(getDb(), input.sessionId, {
        reason: input.reason ?? (input.status === 'rotated' ? 'replaced' : input.status),
        successorSessionId: input.successorSessionId,
      })
    }
    const row = getBotRow(input.botId)
    if (row?.spec?.computer.kind === 'host') {
      await reviews.queue.enqueue(input)
      return
    }
    const settledAt = new Date().toISOString()
    await eventDispatcherRef?.emit({
      type: 'session_settled',
      eventId: `evt_settled_${input.sessionId}`,
      botId: input.botId,
      homeId: botHomeIdFor(input.botId),
      environmentId: row ? (botNodeId(row) ?? 'local') : 'local',
      occurredAt: settledAt,
      sessionId: input.sessionId,
      role: input.role,
      status: input.status,
      reason: input.reason ?? (input.status === 'rotated' ? 'replaced' : input.status),
      ...(input.successorSessionId ? { successorSessionId: input.successorSessionId } : {}),
      ...(input.summary ? { summary: input.summary } : {}),
      settledAt,
    })
  }

  const sessionAccess = createBotHostSessionAccess({
    bots: deps.bots,
    sessions: deps.sessions,
    resolveBotMeta,
    isReview: (botId, sessionId) => reviews.isReview(botId, sessionId),
    listActiveReviews: (botId) => reviews.listActiveReviews(botId),
    assertCanRun: (botId) => reviews.assertCanRun(botId),
    readEvidence: (botId, sessionId) => reviews.readEvidence(botId, sessionId),
  })

  const turnRunner = createBotHostTurnRunner({
    bots: deps.bots,
    sessions: deps.sessions,
    home,
    createOrEnsureHomeSession,
    serializeSessionTurn,
    memoryUpdate: (botId, sessionId) => reviews.memoryUpdate(botId, sessionId),
    emitEvent: (event) => eventDispatcherRef?.emit(event),
  })

  const router = new BotHomeRouter({
    db: getDb,
    home,
    resolveBot: resolveBotMeta,
    onMessageRouted: (event) => {
      void eventDispatcherRef?.emit(event)
    },
    prepareHomePost: publication.preparePostForBot,
    onDestinationAccepted: ({ botId, sessionId, targetKind, general, acceptedAt, isCorrection, requestId, entryPosition, ownerGeneration, dispatched }) => {
      try {
        const db = getDb()
        const replaced = db.transaction(() => {
          const req = home.getRequest(requestId)
          if (req && ((req.ownerGeneration ?? 1) !== ownerGeneration || req.state === 'cancelled')) return
          const prev = getBotKv(db, botId, 'router.lastAcceptedMeta') as {
            entryPosition?: number
            sessionIds?: string[]
            ownerGeneration?: number
            requestId?: string
          } | null
          const prevPos = typeof prev?.entryPosition === 'number' ? prev.entryPosition : -1
          const prevGen = typeof prev?.ownerGeneration === 'number' ? prev.ownerGeneration : 0
          if (entryPosition < prevPos) return
          if (entryPosition === prevPos && ownerGeneration < prevGen) return
          if (dispatched) {
            const earlier = entryPosition === prevPos && Array.isArray(prev?.sessionIds) ? prev.sessionIds : []
            setBotKv(db, botId, 'router.lastAcceptedMeta', {
              entryPosition, ownerGeneration, sessionIds: [...new Set([...earlier, sessionId])],
            })
            return
          }
          setBotKv(db, botId, 'router.lastAcceptedSessionId', sessionId)
          setBotKv(db, botId, 'router.lastAcceptedAt', acceptedAt)
          setBotKv(db, botId, 'router.lastAcceptedMeta', { entryPosition, ownerGeneration, requestId, isCorrection })
          const previous = getBotKv(db, botId, BOT_GENERAL_SESSION_KEY)
          if (general && !isCorrection) {
            setBotKv(db, botId, BOT_GENERAL_SESSION_KEY, sessionId)
            if (typeof previous !== 'string' || previous === sessionId) return
            const old = sessionAccess.inspectBotSession(botId, previous)
            if (!old?.eligibleForDispatch || old.busy || old.hasPendingInteractions ||
                old.workerSessionIds.length || old.contextTokens < BOT_GENERAL_CONTEXT_LIMIT) return
            markBotSessionRoleSettled(db, previous, { reason: 'replaced', successorSessionId: sessionId })
            return previous
          }
          if (previous !== sessionId && (targetKind !== 'fork' || isCorrection)) {
            setBotKv(db, botId, 'router.primaryTaskSessionId', sessionId)
          }
        })()
        if (replaced) {
          void notifySessionSettled({
            botId, sessionId: replaced, role: 'home', status: 'rotated', successorSessionId: sessionId,
          }).catch((err) => log.warn('[bots] General rotation notification failed: %s', String(err)))
        }
      } catch (err) {
        log.warn('[bots] recording accepted destination for %s failed: %s', botId, String(err))
      }
    },
    checkExplicitHostCapability: async (bot) => {
      if (bot.environmentId === 'local') {
        return { supported: true }
      }
      const row = getBotRow(bot.botId)
      if (!row?.spec) {
        return { supported: false, reason: `Bot ${bot.botId} is unavailable.` }
      }
      try {
        const node = await resolveBotNode(row, bot.environmentId)
        const caps = resolveBotHomeHostCapabilities({
          environmentKind: row.spec.computer.kind === 'sandbox' ? 'sandbox' : 'remote',
          remoteSupportsExplicitHome: node.env.explicitHome === true,
          remoteConnected: true,
        })
        if (!caps.explicitPost) {
          return {
            supported: false,
            reason: caps.unsupportedReason || `Remote host ${node.env.label} does not support explicit Bot Home tools yet. Upgrade the node host before sending Home messages.`,
          }
        }
        return { supported: true }
      } catch (err) {
        return { supported: false, reason: err instanceof Error ? err.message : String(err) }
      }
    },
    resolveSessionTarget: turnRunner.resolveSessionTarget,
    onInterruptSession: async (_bot, sessionRef) => {
      if (sessionRef.environmentId === 'local') {
        await deps.sessions.getSession(sessionRef.sessionId)?.interrupt().catch(() => undefined)
      } else {
        await interruptBotNodeSession(sessionRef.environmentId, sessionRef.sessionId).catch(() => undefined)
      }
    },
    dispatchToHarness: turnRunner.dispatchToHarness,
    runConsultation: turnRunner.runConsultation,
    listPendingContext: ({ botId, sessionId, currentInvocationId, limit }) => {
      const targetSessionId = sessionId ?? newestBotSessionId(botId, 'home')
      if (!targetSessionId) return []
      return listPendingContextForSession({
        botId,
        sessionId: targetSessionId,
        currentInvocationId,
        limit,
      })
    },
    inspectSession: async (botId, sessionId) => sessionAccess.inspectBotSession(botId, sessionId),
    isRuntimeAvailable: (bot, runtime) => {
      if (bot.environmentId === 'local') {
        const enabled = getHarnessManager().get(runtime.harnessId).enabled
        if (!enabled) return { available: false, reason: 'disabled' }
      }
      return { available: true, reason: 'ready' }
    },
    listHostCapabilities: (bot) => {
      return bot.environmentId === 'local'
        ? ['files', 'bot_action', 'layout', 'decision']
        : ['files', 'bot_action']
    },
    layoutSnapshot: async (bot) => {
      if (bot.environmentId !== 'local') {
        throw Object.assign(new Error('Layout control is only available for local desktop bots'), { code: 'capability_unavailable' })
      }
      return pinnedDesktopLayoutCall('layoutSnapshot', {})
    },
    layoutAct: async (bot, request, signal) => {
      if (bot.environmentId !== 'local') {
        throw Object.assign(new Error('Layout control is only available for local desktop bots'), { code: 'capability_unavailable' })
      }
      return pinnedDesktopLayoutCall('layoutAct', { request }, { signal })
    },
    callHostTool: async (bot, name, args) => {
      const sessionId = deps.bots.get(bot.botId)?.homeSessionId
      if (!sessionId) {
        throw Object.assign(new Error(`No active session for host tool ${name}`), { code: 'failed_precondition' })
      }
      return executeSuperoneMcpTool(sessionId, name, args)
    },
    decisionChoose: runBotDecisionChoose,
    decisionBoolean: runBotDecisionBoolean,
    executeMessagePipeline: async ({ bot, event, trustedDirectUser, sessionsSend, sessionsDispatch, homePost, budget, onEffect, onRevision }) => {
      if (!behaviorsRef) {
        return { stopped: false, pipelineError: true, error: 'Bot behaviors service is not initialized.' }
      }
      const row = getBotRow(bot.botId)
      if (!row?.spec || !row.homePath || row.spec.computer.kind !== 'host') {
        return { stopped: false, pipelineError: true, error: 'Bot programs are unavailable on this execution environment.' }
      }
      if (deps.bots.isEnabled?.() === false || deps.bots.harnessDisabled?.(row)) {
        return { stopped: false, pipelineError: true, error: 'Bot harness is disabled.' }
      }
      if (row.pausedAt && !trustedDirectUser) {
        return { stopped: false, pipelineError: true, error: 'Bot is paused.' }
      }
      if (trustedDirectUser) {
        const directive = behaviorsRef.applyUserMessageDirective(bot.botId, {
          text: event.text,
          entryId: event.entryId,
          requestId: event.requestId,
          principal: event.principal,
          source: event.source,
          trustedDirectUser: true,
        })
        if (directive.matched && directive.command) {
          if (directive.summary) await homePost({ text: directive.summary })
          return { stopped: true }
        }
      }
      const quote = event.replyToEntryId
        ? home.resolveQuote(bot.botId, event.replyToEntryId, event.quoteText)
        : null
      const sanitizedAttachments = sanitizeAttachmentMetadataForDecision(event.attachments)
      const fullEvent = {
        eventId: event.eventId ?? `evt_${randomUUID()}`,
        environmentId: bot.environmentId,
        occurredAt: event.occurredAt ?? event.receivedAt,
        ...event,
        ...(sanitizedAttachments ? { attachments: sanitizedAttachments } : {}),
        ...(quote ? { quote } : {}),
        type: 'message_received' as const,
      }
      return behaviorsRef.executePipeline(bot.botId, 'message_received', fullEvent, {
        sessionsSend,
        sessionsDispatch,
        homePost,
        budget,
        signal: budget.signal,
        invocationId: event.invocationId,
        onEffect,
        onRevision,
      }).catch((error) => ({ stopped: false, pipelineError: true, error: redactText(String(error)) }))
    },
    onSessionSettled: async (input) => {
      await notifySessionSettled(input)
      return reviews.queue.revisionOf(input.botId, input.sessionId)
    },
    getCurrentHomeSessionId: (botId) => newestBotSessionId(botId, 'home'),
    onTaskSettled: reviews.taskSettled,
  })
  routerRef = router

  const behaviors = new BotBehaviorsService({
    db: getDb,
    resolveBot: (botId) => {
      const meta = resolveBotMeta(botId)
      if (!meta) return null
      if (meta.environmentId !== 'local') throw Object.assign(new Error('Bot programs are unavailable on this execution environment'), { code: 'capability_unavailable' })
      const superoneHome = typeof deps.bots.superoneHome === 'function' ? deps.bots.superoneHome() : null
      return {
        botId: meta.botId,
        homePath: meta.homePath,
        spec: meta.spec,
        ...(superoneHome ? {
          userPath: botUserFile(superoneHome),
          machinePath: botMachineFile(superoneHome, meta.spec.computer),
        } : {}),
      }
    },
    decisionChoose: runBotDecisionChoose,
    decisionBoolean: runBotDecisionBoolean,
    decisionMethods,
    taskAccess: botId => router.tasks.access(botId),
    dispatchTasks: (botId, payload, key, signal) => {
      reviews.assertCanRun(botId)
      return router.tasks.dispatch(botId, payload, key, signal)
    },
    checkActivation: reviews.checkActivation,
    onPublishing: reviews.onPublishing,
    onVerification: reviews.onVerification,
    homeRead: ({ bot, limit }) => {
      try {
        const page = home.readHome({ botId: bot.botId, limit: limit ?? 12 }, { principalId: `bot:${bot.botId}`, kind: 'host' })
        const entries = page.entries
          .filter((entry) => entry.authorKind !== 'system' && (entry.text.trim().length > 0 || Boolean(entry.attachments?.length) || Boolean(entry.widgets?.length) || Boolean(entry.artifacts?.length)))
          .map((entry) => ({
            entryId: entry.entryId,
            authorKind: entry.authorKind,
            role: entry.authorKind === 'user' ? 'user' : 'assistant',
            text: redactText(entry.text.trim()).slice(0, 400),
            ...(entry.replyToEntryId ? { replyToEntryId: entry.replyToEntryId } : {}),
            ...(entry.quoteText ? { quoteText: redactText(entry.quoteText.trim()).slice(0, 200) } : {}),
            ...(entry.assignedSessionId ? { assignedSessionId: entry.assignedSessionId } : {}),
            ...(entry.sourceRef?.sessionId ? { sourceRef: { sessionId: entry.sourceRef.sessionId, environmentId: entry.sourceRef.environmentId } } : {}),
            ...(entry.attachments?.length ? { attachments: sanitizeAttachmentMetadataForDecision(entry.attachments) } : {}),
            ...(entry.widgets?.length
              ? { widgets: entry.widgets.map((w) => ({ id: w.id, ...(w.template ? { template: w.template } : {}), ...(w.title ? { title: w.title } : {}) })) }
              : {}),
            ...(entry.artifacts?.length
              ? { artifacts: entry.artifacts.map((a) => ({ artifactId: a.artifactId, kind: a.kind, label: a.label, ...(a.mimeType ? { mimeType: a.mimeType } : {}) })) }
              : {}),
            createdAt: entry.createdAt,
          }))
        const homeSessionId = botHomeIdFor(bot.botId)
        const reactions = readRecentReactionSummaries(bot.botId, homeSessionId)
        return reactions.length > 0 ? { entries, reactions } : { entries }
      } catch {
        return { entries: [] }
      }
    },
    homePost: async ({ bot, payload }) => publication.commitBehaviorHomePost(bot.botId, payload),
    sessionsList: ({ bot, ...options }) => sessionAccess.listBotSessions({ botId: bot.botId, ...options }),
    sessionSettle: (botId, sessionId, minIdleMs, readyToSettleAt) => {
      if (!sessionAccess.canSettle(botId, sessionId, minIdleMs, readyToSettleAt)) return false
      if (getBotKv(getDb(), botId, BOT_GENERAL_SESSION_KEY) === sessionId) return false
      void notifySessionSettled({ botId, sessionId, role: 'home', status: 'completed' })
        .catch(err => log.warn('[bots] Home settlement notification failed: %s', String(err)))
      return true
    },
    sessionInspect: async ({ bot, sessionId }) => sessionAccess.inspectBotSession(bot.botId, sessionId),
    sessionRead: ({ bot, sessionId, roles, limit, includeFirst }) =>
      sessionAccess.readBotSession({ botId: bot.botId, sessionId, roles, limit, includeFirst, checkActivation: true }),
    sessionSpawn: reviews.spawn,
    sessionNotify: reviews.notifySession,
    startRebaseSession: async ({ bot, prompt }) => {
      reviews.assertCanRun(bot.botId)
      const meta = resolveBotMeta(bot.botId)
      if (!meta) throw Object.assign(new Error(`Bot not found: ${bot.botId}`), { code: 'not_found' })
      const session = deps.sessions.createSession({
        projectPath: meta.homePath,
        providerId: baseSessionProviderId(meta.spec.runtime.harnessId, meta.spec.runtime.acpAgentId),
        botId: meta.botId,
        ...(meta.spec.runtime.acpAgentId ? { acpAgentId: meta.spec.runtime.acpAgentId } : {}),
        ...(meta.spec.runtime.model ? { model: meta.spec.runtime.model } : {}),
      })
      await session.send({ content: prompt, clientMessageId: `rebase_${randomUUID()}` })
      return { sessionId: session.id }
    },
    onChanged: (botId) => {
      deps.sendIpc?.(BOT_CHANNELS.homeChanged, botId)
      notifyBotList()
    },
  })
  behaviorsRef = behaviors

  const eventDispatcher = new BotEventDispatcher({
    home,
    behaviors,
    resolveBotState: (botId) => {
      const row = getBotRow(botId)
      if (row?.spec && row.homePath) {
        const local = row.spec.computer.kind === 'host'
        const paused = Boolean(row.pausedAt)
        const enabled = deps.bots.isEnabled?.() !== false
        const disabled = deps.bots.harnessDisabled?.(row) === true
        return {
          exists: true,
          local,
          paused,
          archived: false,
          canRun: local && !paused && enabled && !disabled,
        }
      }
      const deleted = getDeletedBotRow(botId)
      if (deleted) {
        return {
          exists: true,
          local: deleted.spec?.computer.kind === 'host',
          paused: false,
          archived: true,
          canRun: false,
        }
      }
      return null
    },
    commitHomePost: publication.commitBehaviorHomePost,
  })
  eventDispatcherRef = eventDispatcher

  const emitControlChange: BotWorkControlChangeListener = (info) => {
    const row = getBotRow(info.botId)
    void eventDispatcher.emit({
      type: 'session_control_changed',
      eventId: `evt_${randomUUID()}`,
      botId: info.botId,
      homeId: botHomeIdFor(info.botId),
      environmentId: row ? (botNodeId(row) ?? 'local') : 'local',
      occurredAt: new Date().toISOString(),
      sessionId: info.sessionId,
      role: 'work',
      previousController: info.previousController,
      newController: info.newController,
      previousParentSessionId: info.previousParentSessionId,
      newParentSessionId: info.newParentSessionId,
      reason: info.reason,
    })
  }

  deps.bots.setLifecycleListener?.({
    forwardHome: async ({ botId, content }) => {
      const principal: BotHomePrincipal = { principalId: 'desktop:owner', kind: 'desktop_window' }
      const sent = home.sendHome({ botId, clientMessageId: randomUUID(), text: content, source: 'forward' }, principal)
      if (!sent.deduplicated) {
        await router.dispatchHomeSend({
          botId,
          requestId: sent.request.requestId,
          invocationId: sent.invocation.invocationId,
          principal,
        })
      }
      const latest = home.getRequest(sent.request.requestId)
      return {
        sessionId: latest?.assignedSessionRef?.sessionId ?? null,
        entryId: sent.entry.entryId,
        requestId: sent.request.requestId,
      }
    },
    onBotCreated: ({ bot, configRevision }) => {
      void eventDispatcher.emit({
        type: 'bot_created',
        eventId: `evt_bot_created_${bot.id}_${configRevision}`,
        botId: bot.id,
        homeId: botHomeIdFor(bot.id),
        environmentId: botNodeId(bot) ?? 'local',
        occurredAt: bot.createdAt || new Date().toISOString(),
        configRevision,
      })
    },
    onBotUpdated: ({ bot, changedFields, configRevision }) => {
      void eventDispatcher.emit({
        type: 'bot_updated',
        eventId: `evt_${randomUUID()}`,
        botId: bot.id,
        homeId: botHomeIdFor(bot.id),
        environmentId: botNodeId(bot) ?? 'local',
        occurredAt: bot.updatedAt || new Date().toISOString(),
        changedFields,
        configRevision,
      })
      autoUpdaterRef?.scheduleReconcile(0)
    },
    onBotPaused: ({ bot, pausedAt }) => {
      void eventDispatcher.emit({
        type: 'bot_paused',
        eventId: `evt_${randomUUID()}`,
        botId: bot.id,
        homeId: botHomeIdFor(bot.id),
        environmentId: botNodeId(bot) ?? 'local',
        occurredAt: pausedAt,
        pausedAt,
      })
    },
    onBotResumed: ({ bot, pausedAt, resumedAt, pauseDurationMs }) => {
      void eventDispatcher.emit({
        type: 'bot_resumed',
        eventId: `evt_${randomUUID()}`,
        botId: bot.id,
        homeId: botHomeIdFor(bot.id),
        environmentId: botNodeId(bot) ?? 'local',
        occurredAt: resumedAt,
        pausedAt,
        resumedAt,
        pauseDurationMs,
      })
      autoUpdaterRef?.scheduleReconcile(0)
    },
    onBotArchived: ({ bot, archivedAt }) => {
      void eventDispatcher.emit({
        type: 'bot_archived',
        eventId: `evt_${randomUUID()}`,
        botId: bot.id,
        homeId: botHomeIdFor(bot.id),
        environmentId: botNodeId(bot) ?? 'local',
        occurredAt: archivedAt,
        archivedAt,
      })
    },
    onBotRestored: ({ bot, archivedAt, restoredAt, archiveDurationMs, configRevision }) => {
      void eventDispatcher.emit({
        type: 'bot_restored',
        eventId: `evt_${randomUUID()}`,
        botId: bot.id,
        homeId: botHomeIdFor(bot.id),
        environmentId: botNodeId(bot) ?? 'local',
        occurredAt: restoredAt,
        archivedAt,
        restoredAt,
        archiveDurationMs,
        configRevision,
      })
      autoUpdaterRef?.scheduleReconcile(0)
    },
    onBotPurged: ({ botId }) => {
      eventDispatcher.onBotPurged(botId)
    },
    onSessionCreated: ({ bot, sessionId, role, reason, forkSourceSessionId, supervisingParentSessionId, predecessorSessionId }) => {
      void eventDispatcher.emit({
        type: 'session_created',
        eventId: `evt_session_created_${sessionId}`,
        botId: bot.id,
        homeId: botHomeIdFor(bot.id),
        environmentId: botNodeId(bot) ?? 'local',
        occurredAt: new Date().toISOString(),
        sessionId,
        role,
        reason,
        ...(forkSourceSessionId ? { forkSourceSessionId } : {}),
        ...(supervisingParentSessionId ? { supervisingParentSessionId } : {}),
        ...(predecessorSessionId ? { predecessorSessionId } : {}),
      })
    },
    onSessionControlChanged: emitControlChange,
  })

  setBotWorkControlChangeListener(emitControlChange)

  const resolveBotForSession = (sessionId: string) => {
    const owner = deps.bots.sessionBot(sessionId)
    if (!owner?.bot.homePath || owner.bot.spec?.computer.kind !== 'host') return null
    const signal = reviews.checkActivation(owner.bot.id, sessionId)
    return { botId: owner.bot.id, homePath: owner.bot.homePath, role: owner.role, signal }
  }

  setBotActionToolRuntime({ db: getDb, resolveBotForSession })
  setBotBehaviorToolRuntime({ behaviors, resolveBotForSession })
  setBotHomeToolRuntime({
    home,
    router,
    preparePost: publication.preparePostForBot,
    listSessions: sessionAccess.listBotSessions,
    readSession: (input) => sessionAccess.readBotSession({ ...input, checkActivation: false }),
  })

  const workTurnTracker = createWorkTurnTracker({
    sessions: deps.sessions,
    bots: deps.bots,
    isReview: (botId, sessionId) => reviews.isReview(botId, sessionId),
    emitEvent: (event) => eventDispatcher.emit(event),
  })

  const activityTracker = createBotActivityTracker({
    sessions: deps.sessions,
    bots: deps.bots,
    onActivityChanged: (botId) => {
      deps.sendIpc(BOT_CHANNELS.homeChanged, botId)
    },
  })
  activityTrackerRef = activityTracker

  const autoUpdater = new BotBehaviorAutoUpdater({
    listBots: () =>
      deps.bots.list().map((summary) => {
        const row = getBotRow(summary.id)
        return {
          botId: summary.id,
          computerKind: row?.spec?.computer.kind ?? 'remote',
          paused: Boolean(row?.pausedAt),
        }
      }),
    applyUpdate: (botId, options) => behaviors.applyAutomaticUpdate(botId, options),
    maxConcurrency: 2,
    onError: (botId, err) => {
      log.warn('[bots] background behavior auto-update for %s failed: %s', botId, String(err))
    },
  })
  autoUpdaterRef = autoUpdater

  instance = {
    home,
    router,
    behaviors,
    autoUpdater,
    events: eventDispatcher,
    notifySessionSettled,
    resumeLearning: () => {
      reviews.queue.resume()
      autoUpdater.scheduleReconcile(0)
    },
    recordEvidence: reviews.evidence,
    dispose: () => {
      autoUpdater.dispose()
      activityTracker.dispose()
      workTurnTracker.dispose()
      deps.bots.setLifecycleListener?.(null)
      setBotWorkControlChangeListener(null)
      eventDispatcher.dispose()
      reviews.dispose()
      router.dispose()
      setBotActionToolRuntime(null)
      setBotBehaviorToolRuntime(null)
      setBotHomeToolRuntime(null)
    },
  }

  reviews.start()
  if (deps.bots.isEnabled()) {
    autoUpdater.scheduleReconcile(0)
  }
  for (const botId of home.listBotsWithPendingBehaviorEvents()) {
    void eventDispatcher.flushPending(botId).catch((err: unknown) => {
      log.warn('[bots] startup flush of pending behavior events for %s failed: %s', botId, String(err))
    })
  }
  for (const pending of home.reconcilePendingDispatches()) {
    const principal: BotHomePrincipal = { principalId: pending.request.principalId, kind: 'host' }
    void router.dispatchHomeSend({
      botId: pending.request.botId,
      requestId: pending.request.requestId,
      invocationId: pending.invocation.invocationId,
      principal,
      newContext: pending.request.newContext === true,
    }).catch((err: unknown) => {
      log.warn('[bots] reconciling pending dispatch %s failed: %s', pending.invocation.invocationId, String(err))
    })
  }

  const remoteBotsToCatchUp = new Set<string>()
  for (const uncertain of home.listUncertainDispatches()) {
    const meta = resolveBotMeta(uncertain.request.botId)
    if (meta && meta.environmentId !== 'local') {
      remoteBotsToCatchUp.add(meta.botId)
    } else if (
      meta
      && (uncertain.invocation.dispatchPhase === 'effect_uncertain' || uncertain.invocation.dispatchPhase === 'handoff_accepted')
      && uncertain.invocation.bootId !== home.bootId
    ) {
      const action = reconcilePriorBootLocalDispatch({
        invocation: uncertain.invocation,
        request: uncertain.request,
      })
      home.completeInvocation(action.invocationId, 'failed', { error: action.error })
    }
  }
  for (const pendingStop of home.listPendingRemoteStops()) {
    const meta = resolveBotMeta(pendingStop.botId)
    if (meta && meta.environmentId !== 'local') {
      remoteBotsToCatchUp.add(meta.botId)
    }
  }
  for (const botId of remoteBotsToCatchUp) {
    void router.catchUpRemoteBot(botId).catch((err: unknown) => {
      log.warn('[bots] startup remote catch-up for %s failed: %s', botId, String(err))
    })
  }

  return instance
}
