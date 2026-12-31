import { randomUUID } from 'node:crypto'
import { botHomeIdFor } from '@superone/shared/bot-home'
import type { BotBehaviorEvent, BotUsageSnapshot } from '@superone/shared/bot-program'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { getDb } from '../db/database'
import { getBotSessionRole, recordBotSessionBackgroundActivity, recordBotSessionUserActivity, saveBotSessionRole } from '../db/db-bot-home'
import { getBotRow } from '../db/db-bots'
import { getEnvironmentHost } from '../environment/environment-host'
import type { SessionManager } from '../session/types'
import { prepareBotHomeAttachmentsForTurn, prepareNodeHomeAttachments } from './bot-home-attachments'
import { buildSelectedHomeContext } from './bot-home-context'
import { forkBotHomeSession } from './bot-home-fork'
import type { BotHomeService } from './bot-home-service'
import {
  observeActiveSessionAgentEvent,
  registerActiveHomeSessionTurn,
  supportsObservableSideEffectTracking,
} from './bot-home-side-effects'
import { botNodeId, ensureBotNodeSession, resolveBotNode } from './bot-node'
import { deliverNodeHostTurn } from './bot-node-turns'
import { isSessionCompatibleForReuse, resolveEffectiveRuntime, type BotHomeRouterDeps } from './bot-router-runtime'
import { isBotSessionRowSettled } from './bot-host-sessions'
import { isCancelledTurnReason } from './bot-work-turn-tracker'
import type { BotService } from './bot-service'

export function createBotHostTurnRunner(deps: {
  bots: BotService
  sessions: SessionManager
  home: BotHomeService
  createOrEnsureHomeSession: (botId: string) => { sessionId: string; projectPath: string }
  serializeSessionTurn: <T>(sessionId: string, fn: () => Promise<T>) => Promise<T>
  memoryUpdate: (botId: string, sessionId: string) => { text: string; ack: () => void } | undefined
  emitEvent: (event: BotBehaviorEvent) => Promise<void> | undefined
}): Pick<BotHomeRouterDeps, 'resolveSessionTarget' | 'dispatchToHarness' | 'runConsultation'> {
  const resolveSessionTarget: NonNullable<BotHomeRouterDeps['resolveSessionTarget']> = async ({ bot, runtime, target, reason }) => {
    if (bot.environmentId !== 'local') {
      const row = getBotRow(bot.botId)
      if (!row) throw Object.assign(new Error(`Bot not found: ${bot.botId}`), { code: 'not_found' })
      const thread = await ensureBotNodeSession(row, 'home', {
        superoneHome: deps.bots.superoneHome(),
        ...(target.kind === 'existing' ? { targetSessionId: target.sessionId } : { fresh: true }),
      })
      return {
        sessionRef: { environmentId: thread.environmentId, sessionId: thread.sessionId, projectPath: thread.projectPath },
        ...(target.kind === 'fork' ? { forkFallbackUsed: true } : {}),
        ...(target.kind !== 'existing' ? { created: true } : {}),
      }
    }
    if (target.kind === 'fork') {
      const owner = deps.bots.sessionBot(target.sourceSessionId)
      if (!owner || owner.bot.id !== bot.botId || owner.role !== 'home' || owner.review || isBotSessionRowSettled(target.sourceSessionId)) {
        throw Object.assign(new Error('Fork source must be an active Home session of this bot.'), { code: 'foreign_reference' })
      }
    }
    if (target.kind === 'existing') {
      const owner = deps.bots.sessionBot(target.sessionId)
      const binding = getBotSessionRole(getDb(), target.sessionId)
      if (!owner || owner.bot.id !== bot.botId || owner.role !== 'home' || owner.review) {
        throw Object.assign(new Error(`Target session ${target.sessionId} is not an eligible Home session of bot ${bot.botId}.`), { code: 'foreign_reference' })
      }
      if (binding?.settledAt || isBotSessionRowSettled(target.sessionId)) {
        throw Object.assign(new Error(`Target session ${target.sessionId} is already settled.`), { code: 'failed_precondition' })
      }
      if (binding && !isSessionCompatibleForReuse(binding, { botId: bot.botId, role: 'home', runtime, accessScope: bot.environmentId })) {
        throw Object.assign(new Error(`Target session ${target.sessionId} is incompatible with the requested runtime.`), { code: 'failed_precondition' })
      }
      const wasLoaded = Boolean(deps.sessions.getSession(target.sessionId))
      const live = deps.sessions.getSession(target.sessionId)
        ?? await deps.sessions.resumeSession(target.sessionId, { passive: true })
      if (!live) {
        throw Object.assign(new Error(`Target session ${target.sessionId} could not be resumed.`), { code: 'failed_precondition' })
      }
      if (!wasLoaded) {
        void deps.emitEvent({
          type: 'session_resumed',
          eventId: `evt_${randomUUID()}`,
          botId: bot.botId,
          homeId: botHomeIdFor(bot.botId),
          environmentId: bot.environmentId,
          occurredAt: new Date().toISOString(),
          sessionId: live.id,
          role: 'home',
          previousActivityAt: binding?.lastUserActivityAt ?? binding?.lastBackgroundActivityAt ?? null,
          reason: reason ?? 'dispatch',
        })
      }
      return {
        sessionRef: { environmentId: 'local', sessionId: live.id, projectPath: live.projectPath || bot.homePath },
        resumed: !wasLoaded,
      }
    }
    if (target.kind === 'fork') {
      const forked = await forkBotHomeSession({
        db: getDb(),
        sessions: deps.sessions,
        botId: bot.botId,
        homePath: bot.homePath,
        environmentId: bot.environmentId,
        sourceSessionId: target.sourceSessionId,
        runtime,
      })
      if (forked.ok) {
        void deps.emitEvent({
          type: 'session_created',
          eventId: `evt_${randomUUID()}`,
          botId: bot.botId,
          homeId: botHomeIdFor(bot.botId),
          environmentId: bot.environmentId,
          occurredAt: new Date().toISOString(),
          sessionId: forked.sessionId,
          role: 'home',
          reason: 'fork',
          forkSourceSessionId: target.sourceSessionId,
        })
        return {
          sessionRef: { environmentId: 'local', sessionId: forked.sessionId, projectPath: bot.homePath },
          created: true,
        }
      }
      if (!forked.unsupported) {
        throw Object.assign(new Error(forked.reason), { code: 'failed_precondition' })
      }
      const fresh = deps.createOrEnsureHomeSession(bot.botId)
      return {
        sessionRef: { environmentId: 'local', sessionId: fresh.sessionId, projectPath: fresh.projectPath },
        forkFallbackUsed: true,
        created: true,
      }
    }
    const defaultRuntime = resolveEffectiveRuntime(bot)
    const needsIsolated = runtime.runtimeConfigId !== 'default' || runtime.runtimeRevision !== defaultRuntime.runtimeRevision
    if (needsIsolated) {
      const created = deps.sessions.createSession({
        projectPath: bot.homePath,
        providerId: baseSessionProviderId(runtime.harnessId, runtime.acpAgentId),
        botId: bot.botId,
        ...(runtime.acpAgentId ? { acpAgentId: runtime.acpAgentId } : {}),
        ...(runtime.providerId ? { apiProviderId: runtime.providerId } : {}),
        ...(runtime.model ? { model: runtime.model } : {}),
        ...(runtime.effort ? { effort: runtime.effort as never } : {}),
        ...(runtime.harnessId === 'codex' && runtime.serviceTier !== undefined ? { codexServiceTier: runtime.serviceTier } : {}),
        ...(runtime.permissionMode ? { permissionMode: runtime.permissionMode as never } : {}),
        ...(runtime.sandboxMode ? { sandboxMode: runtime.sandboxMode as never } : {}),
      })
      saveBotSessionRole(getDb(), {
        sessionId: created.id,
        botId: bot.botId,
        role: 'home',
        runtimeConfigId: runtime.runtimeConfigId,
        runtimeRevision: runtime.runtimeRevision,
        harnessId: runtime.harnessId,
        providerId: runtime.providerId,
        modelId: runtime.model,
        accessScope: bot.environmentId,
        createdAt: new Date().toISOString(),
      })
      void deps.emitEvent({
        type: 'session_created',
        eventId: `evt_${randomUUID()}`,
        botId: bot.botId,
        homeId: botHomeIdFor(bot.botId),
        environmentId: bot.environmentId,
        occurredAt: new Date().toISOString(),
        sessionId: created.id,
        role: 'home',
        reason: 'new',
      })
      return {
        sessionRef: { environmentId: 'local', sessionId: created.id, projectPath: bot.homePath },
        created: true,
      }
    }
    const fresh = deps.createOrEnsureHomeSession(bot.botId)
    return {
      sessionRef: { environmentId: 'local', sessionId: fresh.sessionId, projectPath: fresh.projectPath },
      created: true,
    }
  }

  const dispatchToHarness: BotHomeRouterDeps['dispatchToHarness'] = async (input) => {
    const attachmentInput = {
      db: getDb(),
      botId: input.bot.botId,
      botHomePath: input.bot.homePath,
      targetEnvironmentId: input.bot.environmentId,
      text: input.event.text,
      attachments: input.event.attachments,
    }
    const assignSession = (sessionRef: { environmentId: string; sessionId: string; projectPath: string }) => {
      const { sessionId } = sessionRef
      if (!getBotSessionRole(getDb(), sessionId)) {
        saveBotSessionRole(getDb(), {
          sessionId,
          botId: input.bot.botId,
          role: 'home',
          runtimeConfigId: input.runtime.runtimeConfigId,
          runtimeRevision: input.runtime.runtimeRevision,
          harnessId: input.runtime.harnessId,
          providerId: input.runtime.providerId,
          modelId: input.runtime.model,
          accessScope: input.bot.environmentId,
          createdAt: new Date().toISOString(),
        })
      }
      input.onSessionAssigned?.(sessionRef)
      if (input.privateResult === undefined) {
        recordBotSessionUserActivity(getDb(), sessionId, { text: input.event.text })
      } else if (input.event.entryId) {
        const original = deps.home.getHomeEntry(input.event.entryId)
        recordBotSessionUserActivity(getDb(), sessionId, { text: original?.text })
      } else {
        recordBotSessionBackgroundActivity(getDb(), sessionId)
      }
    }
    const assertCanExecute = (sessionId: string) => {
      if (input.signal.aborted || deps.home.getInvocationStatus(input.invocationId) === 'cancelled') {
        throw Object.assign(new Error('Invocation cancelled before execution'), { code: 'cancelled' })
      }
      if (input.privateResult !== undefined) {
        const owner = deps.bots.sessionBot(sessionId)
        const binding = getBotSessionRole(getDb(), sessionId)
        if (!owner || owner.bot.id !== input.bot.botId || owner.role !== 'home' || owner.review
          || binding?.settledAt || isBotSessionRowSettled(sessionId)
          || !isSessionCompatibleForReuse(binding, { botId: input.bot.botId, role: 'home', runtime: input.runtime, accessScope: input.bot.environmentId })) {
          throw new Error('Dispatch destination is no longer eligible')
        }
      }
      const currentReq = deps.home.getRequest(input.event.requestId)
      if (
        currentReq
        && currentReq.assignedSessionRef
        && (currentReq.assignedSessionRef.sessionId !== sessionId || currentReq.assignedSessionRef.environmentId !== input.bot.environmentId)
      ) {
        throw Object.assign(new Error('Request ownership changed before execution'), { code: 'handoff_rejected' })
      }
    }
    const composeMessage = (body: string, memory?: string) => {
      const context = buildSelectedHomeContext({
        botId: input.bot.botId,
        contextIds: input.contextIds,
        replyToEntryId: input.event.replyToEntryId,
        quoteText: input.event.quoteText,
      })
      const entry = input.event.entryId ? ' | entry ' + input.event.entryId : ''
      const request = `[Bot Home request ${input.event.requestId}${entry}]`
      const resultMode = input.privateResult
        ? 'This is an internal task. Return the result as final assistant text to the calling Behavior. Do not post to Home or transfer the task.'
        : undefined
      return [memory, context, request, resultMode, body].filter(Boolean).join('\n\n')
    }

    if (input.bot.environmentId !== 'local') {
      const { botId, environmentId } = input.bot
      const row = getBotRow(botId)
      if (!row || botNodeId(row) !== environmentId) throw new Error('Bot execution environment changed.')
      const quote = input.event.replyToEntryId && !input.newContext
        ? deps.home.resolveQuote(botId, input.event.replyToEntryId, input.event.quoteText) : null
      const targetSessionId = input.target?.kind === 'existing' ? input.target.sessionId
        : quote?.sessionEligibility === 'eligible' ? quote.sessionId : undefined
      const thread = await ensureBotNodeSession(row, 'home', {
        superoneHome: deps.bots.superoneHome(),
        targetSessionId,
        fresh: input.newContext || quote?.sessionEligibility === 'settled',
      })
      const { sessionId, projectPath } = thread
      const binding = getBotSessionRole(getDb(), sessionId)
      if (thread.environmentId !== environmentId || binding?.settledAt || (binding && !isSessionCompatibleForReuse(binding, {
        botId, role: 'home', runtime: input.runtime, accessScope: environmentId,
      }))) throw new Error('Incompatible node Home session.')
      const sessionRef = { environmentId, sessionId, projectPath }
      assignSession(sessionRef)
      return deps.serializeSessionTurn(JSON.stringify([environmentId, sessionId]), async () => {
        assertCanExecute(sessionId)
        const node = await resolveBotNode(row, environmentId)
        const { connectionId } = node.env
        const prepared = await prepareNodeHomeAttachments(attachmentInput, node, input.signal)
        const text = composeMessage(prepared.content)
        const requestId = input.event.requestId
        const ownerGeneration = deps.home.getRequest(requestId)?.ownerGeneration ?? 1
        let unregister: (() => void) | undefined
        try {
          const turn = await deliverNodeHostTurn(node.p, connectionId, sessionId, projectPath,
            text, input.event.clientMessageId, 2 ** 31 - 1, async () => {
              assertCanExecute(sessionId)
              unregister = registerActiveHomeSessionTurn({
                botId, requestId, environmentId, sessionId, ownerGeneration,
                assertAndRecordSideEffect: () => deps.home.recordRequestSideEffect(requestId, {
                  environmentId, sessionId, expectedGeneration: ownerGeneration,
                }),
              })
              input.onHandoffAccepted?.(sessionRef)
              await getEnvironmentHost().sendSessionMessage(connectionId, {
                sessionId, text, projectPath,
                clientMessageId: input.event.clientMessageId,
                ...(prepared.images ? { images: prepared.images } : {}),
                ...(input.runtime.model ? { model: input.runtime.model } : {}),
                ...(input.runtime.effort ? { effort: input.runtime.effort } : {}),
              })
            }, input.signal)
          const result = await turn.done
          if (result.outcome !== 'idle') throw new Error('Remote Bot turn ' + result.outcome)
          return { sessionRef, usage: { pricingKnown: false, costUsd: null } }
        } finally {
          unregister?.()
        }
      })
    }

    const target = input.target ?? { kind: 'new' as const }
    let sessionId: string
    let projectPath = input.bot.homePath
    let session: ReturnType<SessionManager['getSession']> = null
    let forkFallbackUsed = false

    if (target.kind === 'existing') {
      const owner = deps.bots.sessionBot(target.sessionId)
      const binding = getBotSessionRole(getDb(), target.sessionId)
      if (!owner || owner.bot.id !== input.bot.botId || owner.role !== 'home' || owner.review || binding?.settledAt) {
        throw Object.assign(new Error(`Home session ${target.sessionId} is not eligible.`), { code: 'failed_precondition' })
      }
      sessionId = target.sessionId
      const wasLoaded = Boolean(deps.sessions.getSession(sessionId))
      session = deps.sessions.getSession(sessionId)
        ?? await deps.sessions.resumeSession(sessionId, { passive: true })
      if (!wasLoaded && session) {
        void deps.emitEvent({
          type: 'session_resumed',
          eventId: `evt_${randomUUID()}`,
          botId: input.bot.botId,
          homeId: input.event.homeId,
          environmentId: input.bot.environmentId,
          occurredAt: new Date().toISOString(),
          sessionId,
          role: 'home',
          correlationId: input.event.requestId,
          previousActivityAt: binding?.lastUserActivityAt ?? binding?.lastBackgroundActivityAt ?? null,
          reason: input.routedReason === 'handoff' ? 'handoff' : 'dispatch',
        })
      }
      projectPath = session?.projectPath || input.bot.homePath
    } else if (target.kind === 'fork') {
      const forked = await forkBotHomeSession({
        db: getDb(),
        sessions: deps.sessions,
        botId: input.bot.botId,
        homePath: input.bot.homePath,
        environmentId: input.bot.environmentId,
        sourceSessionId: target.sourceSessionId,
        runtime: input.runtime,
      })
      if (forked.ok) {
        session = forked.session
        sessionId = forked.sessionId
        void deps.emitEvent({
          type: 'session_created',
          eventId: `evt_${randomUUID()}`,
          botId: input.bot.botId,
          homeId: input.event.homeId,
          environmentId: input.bot.environmentId,
          occurredAt: new Date().toISOString(),
          sessionId,
          role: 'home',
          correlationId: input.event.requestId,
          reason: 'fork',
          forkSourceSessionId: target.sourceSessionId,
        })
      } else if (forked.unsupported) {
        forkFallbackUsed = true
        const fresh = deps.createOrEnsureHomeSession(input.bot.botId)
        sessionId = fresh.sessionId
        projectPath = fresh.projectPath
        session = deps.sessions.getSession(sessionId)
          ?? await deps.sessions.resumeSession(sessionId, { passive: true })
      } else {
        throw Object.assign(new Error(forked.reason), { code: 'failed_precondition' })
      }
    } else {
      const defaultRuntime = resolveEffectiveRuntime(input.bot)
      const needsIsolated = input.runtime.runtimeConfigId !== 'default'
        || input.runtime.runtimeRevision !== defaultRuntime.runtimeRevision
      if (needsIsolated) {
        session = deps.sessions.createSession({
          projectPath: input.bot.homePath,
          providerId: baseSessionProviderId(input.runtime.harnessId, input.runtime.acpAgentId),
          botId: input.bot.botId,
          ...(input.runtime.acpAgentId ? { acpAgentId: input.runtime.acpAgentId } : {}),
          ...(input.runtime.providerId ? { apiProviderId: input.runtime.providerId } : {}),
          ...(input.runtime.model ? { model: input.runtime.model } : {}),
          ...(input.runtime.effort ? { effort: input.runtime.effort as never } : {}),
          ...(input.runtime.harnessId === 'codex' && input.runtime.serviceTier !== undefined
            ? { codexServiceTier: input.runtime.serviceTier }
            : {}),
          ...(input.runtime.permissionMode ? { permissionMode: input.runtime.permissionMode as never } : {}),
          ...(input.runtime.sandboxMode ? { sandboxMode: input.runtime.sandboxMode as never } : {}),
        })
        sessionId = session.id
        void deps.emitEvent({
          type: 'session_created',
          eventId: `evt_${randomUUID()}`,
          botId: input.bot.botId,
          homeId: input.event.homeId,
          environmentId: input.bot.environmentId,
          occurredAt: new Date().toISOString(),
          sessionId,
          role: 'home',
          correlationId: input.event.requestId,
          reason: 'new',
        })
      } else {
        const fresh = deps.createOrEnsureHomeSession(input.bot.botId)
        sessionId = fresh.sessionId
        projectPath = fresh.projectPath
        session = deps.sessions.getSession(sessionId)
          ?? await deps.sessions.resumeSession(sessionId, { passive: true })
      }
    }

    if (!session) {
      throw Object.assign(new Error(`Home session unavailable: ${sessionId}`), { code: 'failed_precondition' })
    }

    const activeSession = session
    const sessionRef = {
      environmentId: input.bot.environmentId,
      sessionId,
      projectPath,
    }
    assignSession(sessionRef)
    return deps.serializeSessionTurn(sessionId, async () => {
      assertCanExecute(sessionId)
      const prepared = prepareBotHomeAttachmentsForTurn(attachmentInput)
      let settled = false
      let resultText = ''
      let streamError: string | null = null
      const interruption: { reason?: string } = {}
      let inputTokens = 0
      let outputTokens = 0
      let cachedInputTokens = 0
      let costUsd = 0
      let sawKnownCost = false
      let sawUnknownCost = false
      const onAbort = () => {
        void activeSession.interrupt().catch(() => undefined)
      }
      input.signal.addEventListener('abort', onAbort, { once: true })
      const ownerGeneration = deps.home.getRequest(input.event.requestId)?.ownerGeneration ?? 1
      const assertAndRecordSideEffect = () => {
        deps.home.recordRequestSideEffect(input.event.requestId, {
          environmentId: input.bot.environmentId,
          sessionId,
          expectedGeneration: ownerGeneration,
        })
      }
      if (!supportsObservableSideEffectTracking(input.runtime.harnessId)) {
        assertAndRecordSideEffect()
      }
      const unregisterActiveTurn = registerActiveHomeSessionTurn({
        botId: input.bot.botId,
        requestId: input.event.requestId,
        privateResult: input.privateResult,
        environmentId: input.bot.environmentId,
        sessionId,
        ownerGeneration,
        assertAndRecordSideEffect,
        onObservationFailure: () => {
          void activeSession.interrupt().catch(() => undefined)
        },
      })
      const stopListening = deps.sessions.onAny((sid, event, replay) => {
        if (replay || sid !== sessionId || settled) return
        observeActiveSessionAgentEvent(sessionId, event)
        if (input.privateResult !== undefined && event.type === 'content_delta' && event.delta.type === 'text' && !event.delta.parentToolUseId) {
          resultText = (resultText + event.delta.text).slice(-64_000)
        } else if (input.privateResult !== undefined && event.type === 'message_complete' && event.metadata?.resultText) {
          resultText = event.metadata.resultText.slice(-64_000)
        }
        if (event.type === 'permission_request') {
          deps.home.raiseInteraction({
            botId: input.bot.botId,
            taskId: input.taskId,
            ownerKind: 'session',
            ownerId: sessionId,
            ownerRevision: 1,
            replyTarget: sessionId,
            interactionKind: 'permission',
            toolName: event.request.toolName,
            questionId: event.request.requestId,
            prompt: event.request.decisionReason || `Allow ${event.request.toolName}?`,
            options: event.request.allowAlwaysAllow ? ['allow', 'allow_always', 'deny'] : ['allow', 'deny'],
          })
        } else if (event.type === 'ask_user_question') {
          deps.home.raiseInteraction({
            botId: input.bot.botId,
            taskId: input.taskId,
            ownerKind: 'session',
            ownerId: sessionId,
            ownerRevision: 1,
            replyTarget: sessionId,
            interactionKind: 'question',
            questionId: event.request.requestId,
            prompt: event.request.questions.map((q) => q.question).join('\n'),
            options: event.request.questions.length === 1 ? event.request.questions[0]?.options?.map((o) => o.label) : undefined,
            questions: event.request.questions.map((q) => ({
              question: q.question,
              ...(q.header ? { header: q.header } : {}),
              ...(q.options?.length ? { options: q.options.map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })) } : {}),
              ...(q.multiSelect ? { multiSelect: true } : {}),
            })),
          })
        } else if (event.type === 'plan_approval') {
          deps.home.raiseInteraction({
            botId: input.bot.botId,
            taskId: input.taskId,
            ownerKind: 'session',
            ownerId: sessionId,
            ownerRevision: 1,
            replyTarget: sessionId,
            interactionKind: 'plan_approval',
            questionId: event.request.requestId,
            prompt: event.request.planContent || 'Approve execution plan?',
            options: ['approve', 'reject'],
          })
        } else if (event.type === 'message_usage') {
          if (typeof event.inputTokens === 'number') inputTokens += event.inputTokens
          if (typeof event.outputTokens === 'number') outputTokens += event.outputTokens
          if (typeof event.cacheReadTokens === 'number') cachedInputTokens += event.cacheReadTokens
          if (typeof event.costUsd === 'number' && Number.isFinite(event.costUsd)) {
            costUsd += event.costUsd
            sawKnownCost = true
          } else {
            sawUnknownCost = true
          }
        } else if (event.type === 'message_interrupted') {
          settled = true
          interruption.reason = event.reason ?? ''
        } else if (event.type === 'message_error') {
          settled = true
          streamError = event.error || 'Harness turn failed'
          input.onError(streamError)
        }
      })
      const turnId = `turn_${randomUUID()}`
      const turnStartedAt = Date.now()
      let turnStartedEmitted = false
      let turnOutcome: 'completed' | 'failed' | 'interrupted' | 'cancelled' | 'handoff' = 'completed'
      let turnError: string | undefined
      try {
        if (input.signal.aborted || deps.home.getInvocationStatus(input.invocationId) === 'cancelled') {
          throw Object.assign(new Error('Invocation cancelled before send'), { code: 'cancelled' })
        }
        const memory = deps.memoryUpdate(input.bot.botId, sessionId)
        const contentToSend = composeMessage(prepared.content, memory?.text)
        input.onHandoffAccepted?.(sessionRef)
        turnStartedEmitted = true
        void deps.emitEvent({
          type: 'turn_started',
          eventId: `evt_turn_start_${turnId}`,
          botId: input.bot.botId,
          homeId: input.event.homeId,
          environmentId: input.bot.environmentId,
          occurredAt: new Date(turnStartedAt).toISOString(),
          sessionId,
          role: 'home',
          correlationId: input.event.requestId,
          turnId,
          trigger: input.routedReason === 'handoff' ? 'handoff' : 'message',
          requestIds: [input.event.requestId],
        })
        await activeSession.send({
          content: contentToSend,
          clientMessageId: input.event.clientMessageId,
          ...(prepared.images ? { images: prepared.images } : {}),
          ...(input.runtime.model ? { model: input.runtime.model } : {}),
          ...(input.runtime.effort ? { effort: input.runtime.effort as never } : {}),
        })
        settled = true
        const latestReqAfterSend = deps.home.getRequest(input.event.requestId)
        const handedOffAfterSend = Boolean(latestReqAfterSend && (latestReqAfterSend.ownerGeneration ?? 1) !== ownerGeneration)
        if (handedOffAfterSend) {
          turnOutcome = 'handoff'
          const pricingKnown = sawKnownCost && !sawUnknownCost
          return {
            sessionRef,
            usage: { inputTokens, outputTokens, cachedInputTokens, costUsd: pricingKnown ? costUsd : null, pricingKnown },
            ...(forkFallbackUsed ? { forkFallbackUsed: true } : {}),
          }
        }
        if (streamError !== null) {
          throw Object.assign(new Error(streamError), { code: 'turn_failed' })
        }
        if (interruption.reason !== undefined) {
          const cancelled = deps.home.getInvocationStatus(input.invocationId) === 'cancelled'
            || isCancelledTurnReason(interruption.reason)
          throw Object.assign(new Error(cancelled ? 'Turn cancelled' : 'Turn interrupted'), {
            code: cancelled ? 'cancelled' : 'interrupted',
          })
        }
        input.signal.throwIfAborted()
        memory?.ack()
        const pricingKnown = sawKnownCost && !sawUnknownCost
        const usage: Partial<BotUsageSnapshot> = {
          inputTokens,
          outputTokens,
          cachedInputTokens,
          costUsd: pricingKnown ? costUsd : null,
          pricingKnown,
        }
        return { sessionRef, usage, ...(resultText ? { text: resultText } : {}), ...(forkFallbackUsed ? { forkFallbackUsed: true } : {}) }
      } catch (err) {
        const latestReq = deps.home.getRequest(input.event.requestId)
        const handedOff = Boolean(latestReq && (latestReq.ownerGeneration ?? 1) !== ownerGeneration)
        const errCode = (err as { code?: string })?.code
        if (handedOff) {
          turnOutcome = 'handoff'
        } else if (
          deps.home.getInvocationStatus(input.invocationId) === 'cancelled'
          || errCode === 'cancelled'
          || isCancelledTurnReason(interruption.reason)
        ) {
          turnOutcome = 'cancelled'
        } else if (input.signal.aborted || errCode === 'interrupted' || interruption.reason !== undefined) {
          turnOutcome = 'interrupted'
        } else {
          turnOutcome = 'failed'
          turnError = err instanceof Error ? err.message : String(err)
        }
        throw err
      } finally {
        input.signal.removeEventListener('abort', onAbort)
        unregisterActiveTurn()
        stopListening()
        if (turnStartedEmitted) {
          const latestReq = deps.home.getRequest(input.event.requestId)
          if (turnOutcome === 'completed' && latestReq && (latestReq.ownerGeneration ?? 1) !== ownerGeneration) {
            turnOutcome = 'handoff'
          }
          const elapsedMs = Math.max(0, Date.now() - turnStartedAt)
          const pricingKnown = sawKnownCost && !sawUnknownCost
          void deps.emitEvent({
            type: 'turn_finished',
            eventId: `evt_turn_finish_${turnId}`,
            botId: input.bot.botId,
            homeId: input.event.homeId,
            environmentId: input.bot.environmentId,
            occurredAt: new Date().toISOString(),
            sessionId,
            role: 'home',
            correlationId: input.event.requestId,
            turnId,
            requestIds: [input.event.requestId],
            outcome: turnOutcome,
            elapsedMs,
            usage: {
              inputTokens,
              outputTokens,
              cachedInputTokens,
              costUsd: pricingKnown ? costUsd : null,
              pricingKnown,
              calls: 1,
              retries: 0,
              durationMs: elapsedMs,
            },
            ...(turnError ? { error: turnError } : {}),
          })
        }
      }
    })
  }

  const runConsultation: BotHomeRouterDeps['runConsultation'] = async (input) => {
    const existing = input.reuseSessionId ? deps.sessions.getSession(input.reuseSessionId) : null
    const toolsConstraint = input.tools !== undefined
      ? (input.tools.length === 0
          ? 'Consultation tool guidance: do NOT invoke any tools; answer solely from the provided prompt and data.'
          : `Consultation tool guidance: limit tool use to [${input.tools.join(', ')}].`)
      : undefined
    const session = existing ?? deps.sessions.createSession({
      id: input.binding.sessionId,
      projectPath: input.bot.homePath,
      providerId: baseSessionProviderId(input.runtime.harnessId, input.runtime.acpAgentId),
      botId: input.bot.botId,
      ephemeral: !input.reuseSessionId,
      ...(input.runtime.acpAgentId ? { acpAgentId: input.runtime.acpAgentId } : {}),
      ...(toolsConstraint ? { systemPromptAppend: toolsConstraint } : {}),
      ...(input.runtime.providerId ? { apiProviderId: input.runtime.providerId } : {}),
      ...(input.runtime.model ? { model: input.runtime.model } : {}),
      ...(input.runtime.effort ? { effort: input.runtime.effort as never } : {}),
      ...(input.runtime.permissionMode ? { permissionMode: input.runtime.permissionMode as never } : {}),
      ...(input.runtime.sandboxMode ? { sandboxMode: input.runtime.sandboxMode as never } : {}),
    })
    const sid = session.id
    const promptParts = [
      input.prompt,
      ...(input.data !== undefined ? ['', 'Data:', JSON.stringify(input.data)] : []),
      ...(input.artifacts?.length ? ['', 'Artifacts:', JSON.stringify(input.artifacts)] : []),
    ].join('\n')

    return deps.serializeSessionTurn(sid, async () => {
      let collected = ''
      let streamError: string | null = null
      let inputTokens = 0
      let outputTokens = 0
      const stopListening = deps.sessions.onAny((id, event, replay) => {
        if (replay || id !== sid) return
        if (event.type === 'content_delta' && event.delta.type === 'text' && typeof event.delta.text === 'string') {
          collected += event.delta.text
        } else if (event.type === 'message_usage') {
          if (typeof event.inputTokens === 'number') inputTokens += event.inputTokens
          if (typeof event.outputTokens === 'number') outputTokens += event.outputTokens
        } else if (event.type === 'message_error') {
          streamError = event.error || 'Consultation turn failed'
        }
      })
      try {
        await session.send({
          content: promptParts,
          clientMessageId: `consult_${randomUUID()}`,
          ...(input.runtime.model ? { model: input.runtime.model } : {}),
          ...(input.runtime.effort ? { effort: input.runtime.effort as never } : {}),
        })
        if (streamError !== null) {
          throw Object.assign(new Error(streamError), { code: 'turn_failed' })
        }
        return {
          sessionRef: { environmentId: input.bot.environmentId, sessionId: sid, projectPath: input.bot.homePath },
          text: collected,
          usage: { inputTokens, outputTokens, costUsd: null, pricingKnown: false },
        }
      } finally {
        stopListening()
        if (!input.reuseSessionId) {
          await deps.sessions.disposeSession(sid).catch(() => undefined)
        }
      }
    })
  }

  return {
    resolveSessionTarget,
    dispatchToHarness,
    runConsultation,
  }
}
