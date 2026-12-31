import {
  BotHomeRemoteConvergence,
  publishRemoteOutcomeToHome,
  resolveSettledAttribution,
} from './bot-home-remote-convergence'
import { BotDispatch, type BranchOptions } from './bot-dispatch'
import { behaviorPostInput, publishBotHomePost } from './bot-home-publication'
import { randomUUID } from 'node:crypto'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import type { BotSpec } from '@superone/shared/bot'
import type { BotHomeId, BotHomePrincipal, QualifiedSessionRef } from '@superone/shared/bot-home'
import type {
  BotDispatchHandle,
  BotMessageRoutedEvent,
  BotProgramRunHandle,
  BotRouterEvent,
  BotRuntimeCapabilityView,
  BotSessionSendTarget,
  BotSessionSettledEvent,
} from '@superone/shared/bot-program'
import { TaskBudgetController } from '@superone/runtime/bot'
import { estimateTokens } from '../decision/decide'
import { listBotSessionRoles, saveBotSessionRole } from '../db/db-bot-home'

import {
  resolveEffectiveRuntime,
  type BotRouterBotMeta,
  type EffectiveBotRuntime,
  type BotHomeRouterDeps,
  computeRuntimeRevision,
} from './bot-router-runtime'
export * from './bot-router-runtime'

export class BotHomeRouter {
  readonly tasks: BotDispatch
  private readonly internalHandoffs = new Set<string>()
  private readonly taskBudgets = new Map<string, TaskBudgetController>()
  private readonly pendingHomeQuestions = new Map<string, { taskId?: string; resolve: (answer: unknown) => void; reject: (err: Error) => void }>()
  private readonly activeRemoteRuns = new Map<string, BotRouterBotMeta>()
  private readonly activeRemoteInvocations = new Map<string, BotRouterBotMeta>()
  private readonly executedRuntimeByInvocation = new Map<string, EffectiveBotRuntime>()
  private readonly remote: BotHomeRemoteConvergence
  private readonly botIntakeQueues = new Map<string, Promise<unknown>>()

  constructor(private readonly deps: BotHomeRouterDeps) {
    this.tasks = new BotDispatch(deps, async (bot, { task, event, handle }, branch) => {
      try {
        return await this.executeAgentHandoff(bot, event, {
          branch, runtimeId: task.runtime, target: { kind: 'existing', sessionId: handle.sessionRef!.sessionId },
          requestedTarget: task.target, contextIds: task.contextIds,
        })
      } finally {
        this.executedRuntimeByInvocation.delete(event.invocationId)
      }
    })
    this.remote = new BotHomeRemoteConvergence(deps, this.activeRemoteRuns)
  }

  private serializeBotIntake<T>(botId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.botIntakeQueues.get(botId) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(fn)
    this.botIntakeQueues.set(botId, next)
    const cleanup = () => {
      if (this.botIntakeQueues.get(botId) === next) this.botIntakeQueues.delete(botId)
    }
    next.then(cleanup, cleanup)
    return next
  }

  private emitMessageRouted(input: {
    bot: BotRouterBotMeta
    homeId: BotHomeId
    requestId: string
    entryId: string
    sessionId: string
    reason: 'dispatch' | 'handoff'
    ownerGeneration: number
    previousSessionId?: string
    transferReason?: string
  }): void {
    const eventId = `evt_routed_${input.requestId}_g${input.ownerGeneration}_${input.sessionId}`
    try {
      const existing = this.deps.db()
        .prepare('SELECT 1 FROM bot_event_deliveries WHERE event_id = ?')
        .get(eventId)
      if (existing) return
    } catch { /* The dispatcher also checks the durable event ID. */ }
    const event: BotMessageRoutedEvent = {
      type: 'message_routed',
      eventId,
      botId: input.bot.botId,
      homeId: input.homeId,
      environmentId: input.bot.environmentId,
      occurredAt: new Date().toISOString(),
      sessionId: input.sessionId,
      role: 'home',
      correlationId: input.requestId,
      requestId: input.requestId,
      entryId: input.entryId,
      reason: input.reason,
      ...(input.previousSessionId ? { previousSessionId: input.previousSessionId } : {}),
      ...(input.transferReason ? { transferReason: input.transferReason } : {}),
    }
    this.deps.onMessageRouted?.(event)
  }

  deliverInteractionAnswer(questionId: string, answer: unknown): boolean {
    const waiter = this.pendingHomeQuestions.get(questionId)
    if (!waiter) return false
    this.pendingHomeQuestions.delete(questionId)
    waiter.resolve(answer)
    return true
  }

  async cancelActiveWork(input: { botId?: string; taskIds: string[]; runIds: string[]; invocationIds: string[] }): Promise<void> {
    const taskSet = new Set(input.taskIds)
    for (const taskId of input.taskIds) {
      this.tasks.cancel(taskId)
      this.taskBudgets.get(taskId)?.cancel('cancelled_by_user')
    }
    for (const [qId, waiter] of [...this.pendingHomeQuestions.entries()]) {
      if (!waiter.taskId || taskSet.has(waiter.taskId)) {
        this.pendingHomeQuestions.delete(qId)
        waiter.reject(Object.assign(new Error('Interaction cancelled'), { code: 'cancelled' }))
      }
    }
    const resolvedBot = input.botId ? this.deps.resolveBot(input.botId) : null
    const stoppedInvocations = new Set<string>()
    for (const runId of input.runIds) {
      const remoteBot = this.activeRemoteRuns.get(runId) ?? (resolvedBot && resolvedBot.environmentId !== 'local' ? resolvedBot : null)
      if (remoteBot && this.deps.stopOnRemote) {
        await this.deps.stopOnRemote({ bot: remoteBot, runId, reason: 'Cancelled from Home' }).catch(() => undefined)
        this.activeRemoteRuns.delete(runId)
      }
    }
    const resolveBotForInvocation = (invocationId: string): BotRouterBotMeta | null => {
      const fromMem = this.activeRemoteInvocations.get(invocationId)
      if (fromMem) return fromMem
      if (resolvedBot && resolvedBot.environmentId !== 'local') return resolvedBot
      const row = this.deps.db()
        .prepare('SELECT bot_id FROM bot_home_invocations WHERE invocation_id = ?')
        .get(invocationId) as { bot_id?: string } | undefined
      const found = row?.bot_id ? this.deps.resolveBot(row.bot_id) : null
      return found && found.environmentId !== 'local' ? found : null
    }
    for (const invocationId of input.invocationIds) {
      if (stoppedInvocations.has(invocationId)) continue
      stoppedInvocations.add(invocationId)
      const remoteBot = resolveBotForInvocation(invocationId)
      if (remoteBot && this.deps.stopOnRemote) {
        this.activeRemoteInvocations.delete(invocationId)
        this.deps.home.markPendingRemoteStop(invocationId, true)
        try {
          await this.deps.stopOnRemote({ bot: remoteBot, invocationId, reason: 'Cancelled from Home' })
          this.deps.home.markPendingRemoteStop(invocationId, false)
        } catch {
          this.scheduleRemoteConvergence(remoteBot.botId)
        }
      }
    }
  }

  isInternalHandoff(invocationId: string): boolean {
    return this.internalHandoffs.has(invocationId)
  }

  listRuntimeCapabilities(botId: string): BotRuntimeCapabilityView[] {
    const bot = this.deps.resolveBot(botId)
    if (!bot) return []
    const configs: Array<{ id: string; label: string; isDefault: boolean; enabled: boolean }> = [
      { id: 'default', label: 'Default', isDefault: true, enabled: true },
      ...(bot.spec.runtimes ?? []).map((r) => ({ id: r.id, label: r.label, isDefault: false, enabled: r.enabled !== false })),
    ]
    const roles = listBotSessionRoles(this.deps.db(), botId)
    return configs.map((entry) => {
      const effective = entry.enabled ? resolveEffectiveRuntime(bot, entry.id) : null
      const named = entry.isDefault ? null : bot.spec.runtimes?.find((r) => r.id === entry.id)
      const harnessId = effective?.harnessId ?? named?.harnessId ?? bot.spec.runtime.harnessId
      const caps = HARNESS_CAPABILITIES[harnessId]
      const check = effective && this.deps.isRuntimeAvailable
        ? this.deps.isRuntimeAvailable(bot, effective)
        : { available: entry.enabled, reason: entry.enabled ? ('ready' as const) : ('disabled' as const) }
      const activeSessions = roles.filter((r) => r.runtimeConfigId === entry.id).length
      return {
        id: entry.id,
        label: entry.label,
        harnessId: harnessId as BotRuntimeCapabilityView['harnessId'],
        ...(effective?.providerId ? { providerId: effective.providerId } : named?.providerId ? { providerId: named.providerId } : {}),
        ...(effective?.model ? { model: effective.model } : named?.model ? { model: named.model } : {}),
        isDefault: entry.isDefault,
        available: check.available,
        availabilityReason: check.reason,
        environmentId: bot.environmentId,
        modalities: caps?.supportsRealtimeVoice ? ['text', 'audio'] : ['text'],
        tools: bot.environmentId === 'local' ? ['files', 'bot_action'] : ['files'],
        permittedDestinations: effective?.permittedDestinations ?? named?.permittedDestinations ?? [bot.environmentId],
        contextWindow: null,
        activeSessions,
        revision: effective?.runtimeRevision ?? named?.revision ?? computeRuntimeRevision({
          harnessId: harnessId as BotSpec['runtime']['harnessId'],
          providerId: named?.providerId,
          model: named?.model,
        }),
      }
    })
  }

  async dispatchSessionSettled(input: {
    botId: string
    sessionId: string
    role: 'home' | 'work'
    status: BotSessionSettledEvent['status']
    summary?: string
  }): Promise<BotProgramRunHandle | null> {
    if (input.role !== 'home' && input.role !== 'work') return null
    const sessionId = input.sessionId.trim()
    if (!sessionId) return null
    const bot = this.deps.resolveBot(input.botId)
    if (!bot) return null
    if (bot.environmentId !== 'local') throw Object.assign(new Error('Remote learning is unavailable'), {code:'capability_unavailable'})
    const now = new Date().toISOString()
    const revision = await this.deps.onSessionSettled?.({
        botId: bot.botId,
        sessionId,
        role: input.role,
        status: input.status,
        ...(input.summary ? { summary: input.summary } : {}),
      })
    return {
      runId: `settled_${sessionId}`,
      botId: bot.botId,
      homeId: `bot-home:${bot.botId}` as BotHomeId,
      entry: 'behaviors/pipeline.json',
      codeRevision: revision || 'queued',
      status: 'completed',
      revision: 1,
      effects: [],
      artifacts: [],
      result: { kind: this.deps.onSessionSettled ? 'dispatched' : 'ignored' },
      startedAt: now,
      updatedAt: now,
      finishedAt: now,
    }
  }

  private budgetForTask(bot: BotRouterBotMeta, taskId: string): TaskBudgetController {
    let ctrl = this.taskBudgets.get(taskId)
    if (!ctrl) {
      ctrl = new TaskBudgetController(bot.spec.budget)
      this.taskBudgets.set(taskId, ctrl)
    }
    return ctrl
  }

  private async executeAgentHandoff(
    bot: BotRouterBotMeta,
    event: BotRouterEvent,
    options?: {
      branch?: BranchOptions
      taskId?: string
      runtimeId?: string
      target?: BotSessionSendTarget
      requestedTarget?: BotSessionSendTarget
      newContext?: boolean
      contextMode?: 'auto' | 'all' | 'none'
      contextIds?: string[]
      routedReason?: 'dispatch' | 'handoff'
      previousSessionId?: string
      transferReason?: string
      ownerGeneration?: number
    },
  ): Promise<{ kind: 'agent_handoff'; sessionRef: QualifiedSessionRef; invocationId: string; entryId: string; text?: string; forkFallbackUsed?: boolean }> {
    const capabilityCheck = await this.deps.checkExplicitHostCapability?.(bot)
    if (capabilityCheck && !capabilityCheck.supported) {
      throw Object.assign(
        new Error(capabilityCheck.reason || `Host ${bot.environmentId} does not support explicit Bot Home mode.`),
        { code: 'capability_unavailable' },
      )
    }
    const runtime = resolveEffectiveRuntime(bot, options?.runtimeId)
    this.executedRuntimeByInvocation.set(event.invocationId, runtime)
    const availability = this.deps.isRuntimeAvailable?.(bot, runtime)
    if (availability && !availability.available) {
      throw Object.assign(new Error(`Runtime '${runtime.runtimeConfigId}' is ${availability.reason}`), { code: 'capability_unavailable' })
    }
    const taskId = options?.taskId ?? event.taskId
    const budget = options?.branch?.budget ?? this.budgetForTask(bot, event.taskId)
    const signal = options?.branch?.signal ?? budget.signal
    const pricing = this.deps.estimateRuntimePricing
      ? this.deps.estimateRuntimePricing(bot, runtime)
      : { pricingKnown: false, estimatedCostUsd: null }
    const reserved = budget.reserve({ ...pricing, estimatedTokens: estimateTokens(event.text) })
    if (!reserved.ok) {
      throw Object.assign(new Error(reserved.reason), { code: reserved.code })
    }

    const expectedGeneration = options?.ownerGeneration ?? this.deps.home.getRequest(event.requestId)?.ownerGeneration ?? 1
    const isStillOwner = () => {
      const current = this.deps.home.getRequest(event.requestId)
      return !current || (current.ownerGeneration ?? 1) === expectedGeneration
    }

    const newContext = options?.newContext === true || event.newContext === true || event.text.trim() === '/new'
    const resolvedTarget: BotSessionSendTarget = options?.target ?? { kind: 'new' }
    this.internalHandoffs.add(event.invocationId)
    let completed = false
    let reportedError: string | null = null
    let assignedRecorded = false
    let acceptanceRecorded = false
    const recordAssignment = (sessionRef: QualifiedSessionRef) => {
      if (assignedRecorded || !isStillOwner()) return
      assignedRecorded = true
      this.deps.home.assignRequestSession(event.requestId, sessionRef)
      this.deps.home.linkTaskSession(taskId, sessionRef, true)
      this.emitMessageRouted({
        bot,
        homeId: event.homeId,
        requestId: event.requestId,
        entryId: event.entryId,
        sessionId: sessionRef.sessionId,
        reason: options?.routedReason ?? 'dispatch',
        ownerGeneration: expectedGeneration,
        ...(options?.previousSessionId ? { previousSessionId: options.previousSessionId } : {}),
        ...(options?.transferReason ? { transferReason: options.transferReason } : {}),
      })
    }
    const recordAcceptance = (sessionRef: QualifiedSessionRef) => {
      if (acceptanceRecorded || !isStillOwner()) return
      recordAssignment(sessionRef)
      acceptanceRecorded = true
      this.deps.home.markInvocationHandoffAccepted(event.invocationId, sessionRef)
      if (options?.branch && !event.entryId) return
      const userEntry = options?.branch ? this.deps.home.getHomeEntry(event.entryId) : this.deps.home.getUserEntryForRequest(event.requestId)
      this.deps.onDestinationAccepted?.({
        botId: bot.botId,
        sessionId: sessionRef.sessionId,
        targetKind: options?.requestedTarget?.kind ?? resolvedTarget.kind,
        ...(options?.requestedTarget?.kind === 'new' && options.requestedTarget.general === true ? { general: true } : {}),
        acceptedAt: new Date().toISOString(),
        isCorrection: options?.routedReason === 'handoff',
        requestId: event.requestId,
        entryPosition: userEntry?.position ?? 0,
        ...(options?.branch ? { dispatched: true } : {}),
        ownerGeneration: expectedGeneration,
      })
    }
    try {
      if (signal.aborted || this.deps.home.getInvocationStatus(event.invocationId) === 'cancelled') {
        throw Object.assign(new Error('Invocation cancelled'), { code: 'cancelled' })
      }
      const dispatchResult = await this.deps.dispatchToHarness({
        bot,
        event,
        runtime,
        target: resolvedTarget,
        newContext,
        ...(options?.contextMode ? { contextMode: options.contextMode } : {}),
        ...(options?.contextIds ? { contextIds: options.contextIds } : {}),
        ...(options?.routedReason ? { routedReason: options.routedReason } : {}),
        invocationId: event.invocationId,
        taskId,
        signal, privateResult: options?.branch?.privateResult,
        onSessionAssigned: recordAssignment,
        onHandoffAccepted: recordAcceptance,
        onDelta: () => {},
        onProgress: () => {},
        onComplete: (done) => {
          completed = true
          reserved.reservation.release(done.usage)
          recordAcceptance(done.sessionRef)
        },
        onError: (message) => {
          completed = true
          reportedError = message
          reserved.reservation.release()
        },
      })

      if (!isStillOwner()) {
        reserved.reservation.release(dispatchResult.usage ?? { pricingKnown: false, costUsd: null })
        return {
          kind: 'agent_handoff',
          sessionRef: dispatchResult.sessionRef,
          invocationId: event.invocationId,
          entryId: event.entryId,
        }
      }
      if (reportedError !== null) {
        throw Object.assign(new Error(reportedError), { code: 'turn_failed' })
      }
      if (signal.aborted || this.deps.home.getInvocationStatus(event.invocationId) === 'cancelled') {
        throw Object.assign(new Error('Invocation cancelled'), { code: 'cancelled' })
      }
      if (!completed) {
        recordAcceptance(dispatchResult.sessionRef)
        reserved.reservation.release(dispatchResult.usage ?? { pricingKnown: false, costUsd: null })
      }
      saveBotSessionRole(this.deps.db(), {
        sessionId: dispatchResult.sessionRef.sessionId,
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
      return {
        kind: 'agent_handoff',
        sessionRef: dispatchResult.sessionRef,
        invocationId: event.invocationId,
        entryId: event.entryId,
        ...(options?.branch && dispatchResult.text ? { text: dispatchResult.text } : {}),
        ...(dispatchResult.forkFallbackUsed ? { forkFallbackUsed: true } : {}),
      }
    } catch (err) {
      if (!completed) {
        reserved.reservation.release()
      }
      throw err
    } finally {
      this.internalHandoffs.delete(event.invocationId)
    }
  }

  private isRequestOwnerCurrent(requestId: string, expectedGeneration: number): boolean {
    const current = this.deps.home.getRequest(requestId)
    return !current || (current.ownerGeneration ?? 1) === expectedGeneration
  }

  async handoffRequest(input: {
    botId: string
    requestId: string
    fromSessionId: string
    target: BotSessionSendTarget
    reason: string
    contextIds?: string[]
  }): Promise<{ transferred: true; sessionRef: QualifiedSessionRef; forkFallbackUsed?: boolean }> {
    const bot = this.deps.resolveBot(input.botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${input.botId}`), { code: 'not_found' })
    const persistedRequest = this.deps.home.getRequest(input.requestId)
    if (!persistedRequest || persistedRequest.botId !== bot.botId) {
      throw Object.assign(new Error(`Request not found: ${input.requestId}`), { code: 'foreign_reference' })
    }
    if (persistedRequest.taskId && this.deps.home.getTask(persistedRequest.taskId)?.dispatch) {
      throw Object.assign(new Error('Dispatched tasks cannot be transferred. Return the result to the dispatching Behavior.'), { code: 'handoff_rejected' })
    }
    if (persistedRequest.state === 'cancelled' || (persistedRequest.invocationId && this.deps.home.getInvocationStatus(persistedRequest.invocationId) === 'cancelled')) {
      throw Object.assign(new Error('Request was cancelled'), { code: 'cancelled' })
    }
    if (
      !persistedRequest.assignedSessionRef
      || persistedRequest.assignedSessionRef.sessionId !== input.fromSessionId
      || persistedRequest.assignedSessionRef.environmentId !== bot.environmentId
    ) {
      throw Object.assign(new Error(`Session ${bot.environmentId}:${input.fromSessionId} does not own request ${input.requestId}.`), { code: 'handoff_rejected' })
    }
    if ((persistedRequest.transferHistory?.length ?? 0) >= 1) {
      throw Object.assign(new Error(`Request ${input.requestId} has already been transferred once.`), { code: 'already_transferred' })
    }
    if (
      persistedRequest.state !== 'accepted' && persistedRequest.state !== 'dispatched'
    ) {
      throw Object.assign(new Error(`Request ${input.requestId} is already ${persistedRequest.state}.`), { code: 'handoff_rejected' })
    }
    if (persistedRequest.invocationId) {
      const invStatus = this.deps.home.getInvocationStatus(persistedRequest.invocationId)
      if (invStatus === 'completed' || invStatus === 'failed' || invStatus === 'cancelled') {
        throw Object.assign(new Error(`Request ${input.requestId} invocation is already ${invStatus}.`), { code: 'handoff_rejected' })
      }
    }
    if (persistedRequest.sideEffectRecorded) {
      throw Object.assign(new Error(`Request ${input.requestId} already recorded side effects and cannot be transferred.`), { code: 'side_effect_recorded' })
    }
    const capabilityCheck = await this.deps.checkExplicitHostCapability?.(bot)
    if (capabilityCheck && !capabilityCheck.supported) {
      throw Object.assign(
        new Error(capabilityCheck.reason || `Host ${bot.environmentId} does not support explicit Bot Home mode.`),
        { code: 'capability_unavailable' },
      )
    }
    const runtime = resolveEffectiveRuntime(bot)
    const availability = this.deps.isRuntimeAvailable?.(bot, runtime)
    if (availability && !availability.available) {
      throw Object.assign(new Error(`Runtime '${runtime.runtimeConfigId}' is ${availability.reason}`), { code: 'capability_unavailable' })
    }

    let toSessionRef: QualifiedSessionRef
    let forkFallbackUsed = false
    if (this.deps.resolveSessionTarget) {
      const resolved = await this.deps.resolveSessionTarget({ bot, runtime, target: input.target, reason: 'handoff' })
      toSessionRef = resolved.sessionRef
      forkFallbackUsed = resolved.forkFallbackUsed === true
    } else if (input.target.kind === 'existing') {
      toSessionRef = { environmentId: bot.environmentId, sessionId: input.target.sessionId, projectPath: bot.homePath }
    } else {
      throw Object.assign(new Error('Session target resolver is unavailable for handoff.'), { code: 'failed_precondition' })
    }

    const { request } = this.deps.home.transferRequestOwnership({
      botId: bot.botId,
      requestId: persistedRequest.requestId,
      fromSessionId: input.fromSessionId,
      fromEnvironmentId: bot.environmentId,
      toSessionRef,
      reason: input.reason,
      actorSessionId: input.fromSessionId,
    })

    await this.deps.onInterruptSession?.(bot, {
      environmentId: bot.environmentId,
      sessionId: input.fromSessionId,
      projectPath: bot.homePath,
    }).catch(() => undefined)

    if (request.invocationId && this.deps.home.getInvocationStatus(request.invocationId) === 'cancelled') {
      throw Object.assign(new Error('Request was cancelled during transfer'), { code: 'cancelled' })
    }

    const userEntry = this.deps.home.getUserEntryForRequest(request.requestId)
    const handoffEvent: BotRouterEvent = {
      type: 'message_received',
      eventId: `evt_${randomUUID()}`,
      environmentId: bot.environmentId,
      occurredAt: new Date().toISOString(),
      requestId: request.requestId,
      homeId: request.homeId,
      botId: bot.botId,
      entryId: userEntry?.entryId ?? `entry_${request.requestId}`,
      taskId: request.taskId ?? `task_${request.requestId}`,
      invocationId: request.invocationId ?? `inv_${request.requestId}`,
      clientMessageId: request.clientMessageId,
      text: request.text,
      ...(request.attachments?.length ? { attachments: request.attachments } : {}),
      ...(request.replyToEntryId ? { replyToEntryId: request.replyToEntryId } : {}),
      ...(request.quoteText ? { quoteText: request.quoteText } : {}),
      source: request.source ?? 'user',
      ...(request.newContext ? { newContext: true } : {}),
      ...(request.suggestionId ? { suggestionId: request.suggestionId } : {}),
      ...(request.originEntryId ? { originEntryId: request.originEntryId } : {}),
      principal: { principalId: request.principalId, kind: 'host' },
      receivedAt: request.createdAt,
    }

    const nextGeneration = request.ownerGeneration ?? 2
    try {
      const result = await this.executeAgentHandoff(bot, handoffEvent, {
        target: { kind: 'existing', sessionId: toSessionRef.sessionId },
        requestedTarget: input.target,
        ...(input.contextIds?.length ? { contextIds: input.contextIds } : {}),
        routedReason: 'handoff',
        previousSessionId: input.fromSessionId,
        transferReason: input.reason,
        ownerGeneration: nextGeneration,
      })
      if (
        request.invocationId
        && this.isRequestOwnerCurrent(request.requestId, nextGeneration)
        && this.deps.home.getInvocationStatus(request.invocationId) !== 'cancelled'
      ) {
        this.deps.home.completeInvocation(request.invocationId, 'completed', { result })
      }
    } catch (err) {
      if (
        request.invocationId
        && this.isRequestOwnerCurrent(request.requestId, nextGeneration)
        && this.deps.home.getInvocationStatus(request.invocationId) !== 'cancelled'
      ) {
        this.deps.home.completeInvocation(request.invocationId, 'failed', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
      throw err
    }

    return {
      transferred: true,
      sessionRef: toSessionRef,
      ...(forkFallbackUsed ? { forkFallbackUsed: true } : {}),
    }
  }

  scheduleRemoteConvergence(botId: string, intervalMs?: number): void {
    this.remote.schedule(botId, intervalMs)
  }

  stopRemoteConvergence(botId: string): void {
    this.remote.stop(botId)
  }

  catchUpRemoteBot(botId: string) {
    return this.remote.catchUp(botId)
  }

  async dispatchHomeSend(input: {
    botId: string
    requestId: string
    invocationId: string
    principal: BotHomePrincipal
    newContext?: boolean
  }): Promise<BotProgramRunHandle | null> {
    const bot = this.deps.resolveBot(input.botId)
    if (!bot) throw Object.assign(new Error(`Bot not found: ${input.botId}`), { code: 'not_found' })

    const persistedRequest = this.deps.home.getRequest(input.requestId)
    if (!persistedRequest) {
      throw Object.assign(new Error(`Home request not found: ${input.requestId}`), { code: 'not_found' })
    }
    const userEntry = this.deps.home.getUserEntryForRequest(input.requestId)

    let activeRevision = bot.environmentId === 'local' ? 'pending' : 'remote'

    const claimed = this.deps.home.claimPendingDispatch(input.invocationId, activeRevision)
    if (!claimed) return null

    const event: BotRouterEvent = {
      requestId: persistedRequest.requestId,
      homeId: claimed.homeId,
      botId: bot.botId,
      entryId: userEntry?.entryId ?? `entry_${persistedRequest.requestId}`,
      taskId: claimed.taskId,
      invocationId: claimed.invocationId,
      clientMessageId: persistedRequest.clientMessageId,
      text: persistedRequest.text,
      ...(persistedRequest.attachments?.length ? { attachments: persistedRequest.attachments } : {}),
      ...(persistedRequest.replyToEntryId ? { replyToEntryId: persistedRequest.replyToEntryId } : {}),
      ...(persistedRequest.quoteText ? { quoteText: persistedRequest.quoteText } : {}),
      ...(persistedRequest.suggestionId ? { suggestionId: persistedRequest.suggestionId } : {}),
      ...(persistedRequest.originEntryId ? { originEntryId: persistedRequest.originEntryId } : {}),
      source: persistedRequest.source ?? 'user',
      ...(persistedRequest.newContext || input.newContext ? { newContext: true } : {}),
      principal: input.principal,
      receivedAt: persistedRequest.createdAt,
    }

    const initialOwnerGeneration = persistedRequest.ownerGeneration ?? 1
    const budget = this.budgetForTask(bot, claimed.taskId)
    const defaultRuntime = resolveEffectiveRuntime(bot)
    let trackedRemoteRunId: string | null = null
    try {
      let run: BotProgramRunHandle
      if (bot.environmentId !== 'local' && this.deps.routeOnRemote) {
        const runtimes = (bot.spec.runtimes ?? [])
          .filter((r) => r.enabled !== false)
          .map((r) => ({
            id: r.id,
            harnessId: r.harnessId,
            ...(r.providerId ? { providerId: r.providerId } : {}),
            ...(r.model ? { model: r.model } : {}),
            ...(r.effort ? { effort: r.effort } : {}),
            ...(r.permissionMode ? { permissionMode: r.permissionMode } : {}),
            ...(r.sandboxMode ? { sandboxMode: r.sandboxMode } : {}),
          }))
        this.activeRemoteInvocations.set(claimed.invocationId, bot)
        run = await this.deps.routeOnRemote({ bot, event, runtime: defaultRuntime, runtimes })
        if (run.runId) {
          trackedRemoteRunId = run.runId
          this.activeRemoteRuns.set(run.runId, bot)
          this.deps.home.attachInvocationRunId(claimed.invocationId, run.runId)
        }
      } else {
        let affected=false
        let handoffResult: unknown
        let replied = false
        const runHandoff = async (opts?: {
          runtimeId?: string
          taskId?: string
          target?: BotSessionSendTarget
          requestedTarget?: BotSessionSendTarget
          newContext?: boolean
          contextMode?: 'auto' | 'all' | 'none'
          contextIds?: string[]
          routedReason?: 'dispatch' | 'handoff'
          previousSessionId?: string
          transferReason?: string
        }) => {
          affected = true
          const handoff = await this.executeAgentHandoff(bot, event, {
            runtimeId: opts?.runtimeId,
            taskId: opts?.taskId,
            target: opts?.target,
            requestedTarget: opts?.requestedTarget,
            newContext: opts?.newContext === true || persistedRequest.newContext === true || input.newContext === true,
            contextMode: opts?.contextMode,
            contextIds: opts?.contextIds,
            ...(opts?.routedReason ? { routedReason: opts.routedReason } : {}),
            ...(opts?.previousSessionId ? { previousSessionId: opts.previousSessionId } : {}),
            ...(opts?.transferReason ? { transferReason: opts.transferReason } : {}),
            ownerGeneration: initialOwnerGeneration,
          })
          handoffResult = handoff
          return handoff
        }
        const remote = bot.environmentId !== 'local'
        const unsupported = remote && /^\/learn(?:\s|$)/i.test(event.text.trim())
        const batches: Promise<BotDispatchHandle[]>[] = []
        let pendingDispatch: Promise<unknown> | null = null
        let pipelineResult: { stopped: boolean; pipelineError?: boolean; error?: string }
        if (persistedRequest.assignedSessionRef) {
          pipelineResult = { stopped: false }
          const lastTransfer = persistedRequest.transferHistory?.at(-1)
          const isTransferReplay = Boolean(
            lastTransfer && lastTransfer.toSessionId === persistedRequest.assignedSessionRef.sessionId,
          )
          await runHandoff({
            target: { kind: 'existing', sessionId: persistedRequest.assignedSessionRef.sessionId },
            ...(isTransferReplay && lastTransfer
              ? {
                  routedReason: 'handoff',
                  previousSessionId: lastTransfer.fromSessionId,
                  transferReason: lastTransfer.reason,
                }
              : {}),
          })
        } else {
          pipelineResult = await this.serializeBotIntake(bot.botId, async () => {
          if (remote) {
            return {
              stopped: unsupported,
              error: unsupported ? 'Learning is unavailable on this execution environment.' : undefined,
            }
          }
          if (!this.deps.executeMessagePipeline) {
            return { stopped: false, pipelineError: true as const, error: 'Message behavior pipeline is not configured.' }
          }
          return this.deps.executeMessagePipeline({
            bot,
            event,
            trustedDirectUser: persistedRequest.trustedDirectUser === true,
            budget,
            onEffect: (durable) => {
              if (durable) this.deps.home.markInvocationEffectUncertain(claimed.invocationId)
              affected = true
            },
            onRevision: (revision) => {
              activeRevision = revision
              this.deps.db().prepare('UPDATE bot_home_invocations SET program_revision=? WHERE invocation_id=?').run(revision, claimed.invocationId)
              this.deps.home.setHomeRevisions(bot.botId, revision)
            },
            sessionsDispatch: async (payload, key, signal) => {
              affected = true
              return this.tasks.dispatch(bot.botId, payload, key, signal, {
                event, budget, track: done => {
                  batches.push(done)
                  void done.catch(() => undefined)
                },
              })
            },
            sessionsSend: async (payload) => {
              if (this.deps.checkExplicitHostCapability) {
                const cap = await this.deps.checkExplicitHostCapability(bot)
                if (!cap.supported) {
                  throw Object.assign(new Error(cap.reason || 'Remote host does not support explicit Bot Home tools.'), { code: 'capability_unavailable' })
                }
              }
              const target = payload?.target ?? { kind: 'new' as const }
              const runtime = resolveEffectiveRuntime(bot, typeof payload?.runtime === 'string' ? payload.runtime : undefined)
              let resolvedRef: QualifiedSessionRef | undefined
              let forkFallbackUsed = false
              if (this.deps.resolveSessionTarget) {
                const resolved = await this.deps.resolveSessionTarget({ bot, runtime, target, reason: 'dispatch' })
                resolvedRef = resolved.sessionRef
                forkFallbackUsed = resolved.forkFallbackUsed === true
                this.deps.home.assignRequestSession(persistedRequest.requestId, resolvedRef)
              }
              const effectiveTarget: BotSessionSendTarget = resolvedRef
                ? { kind: 'existing', sessionId: resolvedRef.sessionId }
                : target
              pendingDispatch = runHandoff({
                ...(typeof payload?.runtime === 'string' ? { runtimeId: payload.runtime } : {}),
                target: effectiveTarget,
                requestedTarget: target,
                ...(target.kind === 'new' ? { newContext: true } : {}),
                ...(Array.isArray(payload?.contextIds) ? { contextIds: payload.contextIds } : {}),
              })
              pendingDispatch.catch(() => undefined)
              if (!resolvedRef) {
                const awaited = await pendingDispatch as { sessionRef: QualifiedSessionRef; forkFallbackUsed?: boolean }
                resolvedRef = awaited.sessionRef
                forkFallbackUsed = awaited.forkFallbackUsed === true
              }
              return {
                accepted: true,
                sessionRef: resolvedRef,
                targetKind: target.kind,
                invocationId: claimed.invocationId,
                requestId: persistedRequest.requestId,
                ...(forkFallbackUsed ? { forkFallbackUsed: true } : {}),
              }
            },
            homePost: async (payload) => {
              budget.signal.throwIfAborted()
              const committed = await publishBotHomePost(
                this.deps.home,
                { ...behaviorPostInput(bot.botId, bot.environmentId, payload), requestId: persistedRequest.requestId },
                this.deps.prepareHomePost,
                { taskId: claimed.taskId, invocationId: claimed.invocationId },
                () => {
                  budget.signal.throwIfAborted()
                  affected = true
                  this.deps.home.markInvocationHandoffAccepted(claimed.invocationId)
                },
              )
              replied = true
              const suggestionId = committed.entry.widgets?.[0]?.suggestionId
              return {
                entryId: committed.entry.entryId,
                deduplicated: committed.deduplicated,
                ...(suggestionId ? { suggestionId } : {}),
              }
            },
          })
        })
        }
        const joined = await Promise.allSettled([...batches, ...(pendingDispatch ? [pendingDispatch] : [])])
        const rejected = joined.find(item => item.status === 'rejected')
        if (rejected) throw rejected.reason
        if (batches.length) {
          const tasks = (await Promise.all(batches)).flat().map(handle => ({
            ...handle, status: this.deps.home.getInvocationStatus(handle.invocationId),
          }))
          handoffResult = { kind: 'dispatch', tasks }
          const failed = tasks.filter(t => t.status !== 'completed')
          if (failed.length) pipelineResult.error ??= failed.length + ' of ' + tasks.length + ' dispatched tasks did not complete'
        }
        let fallbackFromError: string | undefined
        if (!affected && !pipelineResult.stopped && !budget.signal.aborted) {
          if (pipelineResult.error) {
            fallbackFromError = pipelineResult.error
          }
          await runHandoff({
            target: { kind: 'new' },
            ...(persistedRequest.replyToEntryId ? { contextIds: [persistedRequest.replyToEntryId] } : {}),
          })
        }
        const cancelled = this.deps.home.getInvocationStatus(claimed.invocationId) === 'cancelled'
        const failure = budget.signal.aborted && !cancelled
          ? String(budget.signal.reason)
          : fallbackFromError ? undefined : pipelineResult.error
        const now = new Date().toISOString()
        run = {
          runId: `pipeline_${claimed.invocationId}`,
          botId: bot.botId,
          homeId: claimed.homeId,
          taskId: claimed.taskId,
          invocationId: claimed.invocationId,
          entry: 'behaviors/pipeline.json',
          exportName: 'run',
          codeRevision: activeRevision,
          revision: 1,
          effects: [],
          artifacts: [],
          status: cancelled ? 'cancelled' : failure ? 'failed' : 'completed',
          ...(fallbackFromError ? {fallbackFromError} : {}),
          ...(handoffResult !== undefined
            ? { result: handoffResult }
            : replied
              ? { result: { kind: 'local_reply' } }
              : { result: { kind: 'ignored', ...(pipelineResult.stopped ? { reason: 'stopped' } : {}) } }),
          ...(failure ? { error: failure } : {}),
          startedAt: now,
          updatedAt: now,
          finishedAt: now,
        }
      }
      if (!this.isRequestOwnerCurrent(persistedRequest.requestId, initialOwnerGeneration)) {
        return null
      }
      const alreadyCancelled = this.deps.home.getInvocationStatus(claimed.invocationId) === 'cancelled'
      const finalStatus = alreadyCancelled
        ? 'cancelled'
        : run.status === 'completed'
          ? 'completed'
          : run.status === 'cancelled'
            ? 'cancelled'
            : 'failed'
      if (bot.environmentId !== 'local' && this.deps.routeOnRemote) {
        if (!alreadyCancelled) {
          publishRemoteOutcomeToHome(
            this.deps,
            {
              requestId: persistedRequest.requestId,
              entryId: event.entryId,
              taskId: claimed.taskId,
              invocationId: claimed.invocationId,
            },
            run.result,
          )
        }
        if (trackedRemoteRunId) this.activeRemoteRuns.delete(trackedRemoteRunId)
        this.activeRemoteInvocations.delete(claimed.invocationId)
      }
      if (!this.isRequestOwnerCurrent(persistedRequest.requestId, initialOwnerGeneration)) {
        return run
      }
      const settledNow = !alreadyCancelled && this.deps.home.completeInvocation(claimed.invocationId, finalStatus, {
        result: run.result,
        ...(finalStatus === 'failed' && run.error ? { error: run.error } : {}),
      })
      const executedRuntime = this.executedRuntimeByInvocation.get(claimed.invocationId)
      const attr = resolveSettledAttribution({
        bot,
        finalStatus,
        run,
        localUsage: budget.snapshot(),
        executedRuntime,
      })
      if (settledNow) {
        await this.deps.onTaskSettled?.({
          botId: bot.botId,
          homeId: claimed.homeId,
          taskId: claimed.taskId,
          requestId: persistedRequest.requestId,
          invocationId: claimed.invocationId,
          codeRevision: run.codeRevision,
          status: finalStatus,
          usage: attr.usage,
          requestText: persistedRequest.text,
          routeKind: attr.routeKind,
          ...(attr.runtimeModel ? { runtimeModel: attr.runtimeModel } : {}),
          ...(run.fallbackFromError ? { fallbackFromError: run.fallbackFromError } : {}),
          ...(finalStatus === 'failed' && run.error ? { error: run.error } : {}),
        })
      }
      return run
    } catch (err) {
      if (trackedRemoteRunId) this.activeRemoteRuns.delete(trackedRemoteRunId)
      this.activeRemoteInvocations.delete(claimed.invocationId)
      const error = err instanceof Error ? err.message : String(err)
      const errCode = (err as { code?: string })?.code
      const isDeterministicRejection = errCode === 'capability_unavailable'
        || errCode === 'not_found'
        || errCode === 'invalid_argument'
        || errCode === 'budget_exceeded'
        || errCode === 'budget_unavailable'
      if (bot.environmentId !== 'local' && this.deps.routeOnRemote && !isDeterministicRejection) {
        this.deps.home.markInvocationEffectUncertain(claimed.invocationId)
        this.scheduleRemoteConvergence(bot.botId)
        throw err
      }
      if (!this.isRequestOwnerCurrent(persistedRequest.requestId, initialOwnerGeneration)) {
        return null
      }
      const alreadyCancelled = this.deps.home.getInvocationStatus(claimed.invocationId) === 'cancelled'
      const executedRuntime = this.executedRuntimeByInvocation.get(claimed.invocationId) ?? defaultRuntime
      const settledNow = !alreadyCancelled && this.deps.home.completeInvocation(claimed.invocationId, 'failed', { error })
      if (settledNow) {
        await this.deps.onTaskSettled?.({
          botId: bot.botId,
          homeId: claimed.homeId,
          taskId: claimed.taskId,
          requestId: persistedRequest.requestId,
          invocationId: claimed.invocationId,
          codeRevision: activeRevision,
          status: 'failed',
          usage: budget.snapshot(),
          requestText: persistedRequest.text,
          routeKind: 'failed',
          runtimeModel: executedRuntime.model ?? executedRuntime.harnessId,
          error,
        })
      }
      throw err
    } finally {
      this.executedRuntimeByInvocation.delete(claimed.invocationId)
      budget.dispose()
      this.taskBudgets.delete(claimed.taskId)
    }
  }

  dispose(): void {
    for (const budget of this.taskBudgets.values()) budget.cancel('Host stopped')
    this.taskBudgets.clear()
    this.tasks.dispose()
    this.remote.dispose()
  }
}
