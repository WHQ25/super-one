import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import type { BotSpec } from '@superone/shared/bot'
import type {
  BotHomeArtifactRef,
  BotHomeEntry,
  BotHomeId,
  BotHomePrincipal,
  QualifiedSessionRef,
} from '@superone/shared/bot-home'
import type {
  BotProgramRunHandle,
  BotRouterEvent,
  BotRuntimeCapabilityView,
  BotSessionSettledEvent,
  BotUsageSnapshot,
} from '@superone/shared/bot-program'
import { TaskBudgetController } from '@superone/runtime/bot'
import { estimateTokens } from '../decision/decide'
import { getBotKv, listBotSessionRoles, saveBotSessionRole, setBotKv } from '../db/db-bot-home'

import { resolveEffectiveRuntime, type BotRouterBotMeta, type EffectiveBotRuntime, type BotHomeRouterDeps, computeRuntimeRevision } from './bot-router-runtime'
export * from './bot-router-runtime'

export class BotHomeRouter {
  private readonly internalHandoffs = new Set<string>()
  private readonly taskBudgets = new Map<string, TaskBudgetController>()
  private readonly activeReplyWriters = new Map<string, { entryId: string; writerToken: string }>()
  private readonly pendingHomeQuestions = new Map<string, { taskId?: string; resolve: (answer: unknown) => void; reject: (err: Error) => void }>()
  private readonly activeRemoteRuns = new Map<string, BotRouterBotMeta>()
  private readonly activeRemoteInvocations = new Map<string, BotRouterBotMeta>()
  private readonly executedRuntimeByInvocation = new Map<string, EffectiveBotRuntime>()
  private readonly remoteEventCursors = new Map<string, number>()
  private readonly remoteConvergenceTimers = new Map<string, ReturnType<typeof setInterval>>()
  private readonly remoteCatchUpInFlight = new Set<string>()

  constructor(private readonly deps: BotHomeRouterDeps) {}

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
    if (!bot || !bot.reviewEnabled) return null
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

  private ensureReplyWriter(botId: string, event: Pick<BotRouterEvent, 'requestId' | 'entryId' | 'taskId' | 'invocationId'>): { entryId: string; writerToken: string } {
    const existing = this.activeReplyWriters.get(event.invocationId)
    if (existing) return existing
    const created = this.deps.home.beginReply({
      botId,
      requestId: event.requestId,
      replyToEntryId: event.entryId,
      taskId: event.taskId,
      invocationId: event.invocationId,
    })
    const pair = { entryId: created.entry.entryId, writerToken: created.writerToken }
    this.activeReplyWriters.set(event.invocationId, pair)
    return pair
  }

  private async executeAgentHandoff(
    bot: BotRouterBotMeta,
    event: BotRouterEvent,
    options?: { taskId?: string; runtimeId?: string; newContext?: boolean; contextMode?: 'auto' | 'all' | 'none'; contextIds?: string[] },
  ): Promise<{ kind: 'agent_handoff'; sessionRef: QualifiedSessionRef; invocationId: string; entryId: string; text?: string }> {
    const runtime = resolveEffectiveRuntime(bot, options?.runtimeId)
    this.executedRuntimeByInvocation.set(event.invocationId, runtime)
    const availability = this.deps.isRuntimeAvailable?.(bot, runtime)
    if (availability && !availability.available) {
      throw Object.assign(new Error(`Runtime '${runtime.runtimeConfigId}' is ${availability.reason}`), { code: 'capability_unavailable' })
    }
    const taskId = options?.taskId ?? event.taskId
    const budget = this.budgetForTask(bot, event.taskId)
    const pricing = this.deps.estimateRuntimePricing
      ? this.deps.estimateRuntimePricing(bot, runtime)
      : { pricingKnown: false, estimatedCostUsd: null }
    const reserved = budget.reserve({ ...pricing, estimatedTokens: estimateTokens(event.text) })
    if (!reserved.ok) {
      throw Object.assign(new Error(reserved.reason), { code: reserved.code })
    }

    const writer = this.ensureReplyWriter(bot.botId, event)
    const newContext = options?.newContext === true || event.newContext === true || event.text.trim() === '/new'
    this.internalHandoffs.add(event.invocationId)
    let completed = false
    let reportedError: string | null = null
    try {
      if (budget.signal.aborted || this.deps.home.getInvocationStatus(event.invocationId) === 'cancelled') {
        throw Object.assign(new Error('Invocation cancelled'), { code: 'cancelled' })
      }
      const dispatchResult = await this.deps.dispatchToHarness({
        bot,
        event,
        runtime,
        newContext,
        ...(options?.contextMode ? { contextMode: options.contextMode } : {}),
        ...(options?.contextIds ? { contextIds: options.contextIds } : {}),
        invocationId: event.invocationId,
        taskId,
        writerToken: writer.writerToken,
        replyEntryId: writer.entryId,
        signal: budget.signal,
        onHandoffAccepted: (sessionRef) => {
          this.deps.home.markInvocationHandoffAccepted(event.invocationId, sessionRef)
        },
        onDelta: (delta) => {
          this.deps.home.updateReply({
            entryId: writer.entryId,
            writerToken: writer.writerToken,
            appendDelta: delta,
          })
        },
        onProgress: (progress) => {
          this.deps.home.updateReply({
            entryId: writer.entryId,
            writerToken: writer.writerToken,
            progress,
          })
        },
        onComplete: (done) => {
          completed = true
          reserved.reservation.release(done.usage)
          this.deps.home.finishReply({
            entryId: writer.entryId,
            writerToken: writer.writerToken,
            status: 'completed',
            ...(done.text !== undefined ? { text: done.text } : {}),
            ...(done.artifacts?.length ? { artifacts: done.artifacts } : {}),
          })
          this.deps.home.linkTaskSession(taskId, done.sessionRef, true)
        },
        onError: (message) => {
          completed = true
          reportedError = message
          reserved.reservation.release()
          this.deps.home.finishReply({
            entryId: writer.entryId,
            writerToken: writer.writerToken,
            status: 'failed',
            text: message,
          })
        },
      })

      if (reportedError !== null) {
        throw Object.assign(new Error(reportedError), { code: 'turn_failed' })
      }
      if (budget.signal.aborted || this.deps.home.getInvocationStatus(event.invocationId) === 'cancelled') {
        throw Object.assign(new Error('Invocation cancelled'), { code: 'cancelled' })
      }
      if (!completed) {
        this.deps.home.markInvocationHandoffAccepted(event.invocationId, dispatchResult.sessionRef)
        reserved.reservation.release(dispatchResult.usage ?? { pricingKnown: false, costUsd: null })
        this.deps.home.finishReply({
          entryId: writer.entryId,
          writerToken: writer.writerToken,
          status: 'completed',
          ...(dispatchResult.text !== undefined ? { text: dispatchResult.text } : {}),
        })
        this.deps.home.linkTaskSession(taskId, dispatchResult.sessionRef, true)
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
        entryId: writer.entryId,
        ...(dispatchResult.text !== undefined ? { text: dispatchResult.text } : {}),
      }
    } catch (err) {
      const cancelled = this.deps.home.getInvocationStatus(event.invocationId) === 'cancelled'
        || (err as { code?: string })?.code === 'cancelled'
      if (!completed) {
        reserved.reservation.release()
        this.deps.home.finishReply({
          entryId: writer.entryId,
          writerToken: writer.writerToken,
          status: cancelled ? 'cancelled' : 'failed',
          ...(cancelled ? {} : { text: err instanceof Error ? err.message : String(err) }),
        })
      }
      throw err
    } finally {
      this.internalHandoffs.delete(event.invocationId)
    }
  }

  private extractRemoteOutcome(result: unknown): {
    text?: string
    sessionRef?: QualifiedSessionRef
    widgets?: BotHomeEntry['widgets']
    artifacts?: BotHomeArtifactRef[]
  } {
    if (typeof result === 'string') return { text: result }
    if (!result || typeof result !== 'object') return {}
    const obj = result as Record<string, unknown>
    const sessionRef = obj.sessionRef && typeof obj.sessionRef === 'object'
      ? (obj.sessionRef as QualifiedSessionRef)
      : undefined
    const text = typeof obj.text === 'string' ? obj.text : undefined
    const widgets = Array.isArray(obj.widgets) ? (obj.widgets as BotHomeEntry['widgets']) : undefined
    const artifacts = Array.isArray(obj.artifacts) ? (obj.artifacts as BotHomeArtifactRef[]) : undefined
    return {
      ...(text !== undefined ? { text } : {}),
      ...(sessionRef ? { sessionRef } : {}),
      ...(widgets ? { widgets } : {}),
      ...(artifacts ? { artifacts } : {}),
    }
  }

  private hasPublishedBotReply(invocationId: string): boolean {
    const row = this.deps.db()
      .prepare(`SELECT 1 FROM bot_home_entries WHERE invocation_id = ? AND author_kind != 'user' LIMIT 1`)
      .get(invocationId)
    return Boolean(row)
  }

  private publishRemoteOutcomeToHome(
    bot: BotRouterBotMeta,
    meta: { requestId: string; entryId: string; taskId: string; invocationId: string },
    status: 'completed' | 'failed' | 'cancelled',
    result: unknown,
    error?: string,
  ): void {
    if (this.deps.home.getInvocationStatus(meta.invocationId) === 'cancelled') return
    const extracted = this.extractRemoteOutcome(result)
    if (extracted.sessionRef) {
      this.deps.home.markInvocationHandoffAccepted(meta.invocationId, extracted.sessionRef)
      this.deps.home.linkTaskSession(meta.taskId, extracted.sessionRef, true)
    }
    if (this.hasPublishedBotReply(meta.invocationId)) return
    const text = status === 'failed'
      ? (error ?? extracted.text ?? 'Remote bot run failed')
      : extracted.text
    if (text === undefined && !extracted.widgets?.length && !extracted.artifacts?.length) return
    const writer = this.ensureReplyWriter(bot.botId, meta)
    this.deps.home.finishReply({
      entryId: writer.entryId,
      writerToken: writer.writerToken,
      status,
      text: text ?? '',
      ...(extracted.widgets ? { widgets: extracted.widgets } : {}),
      ...(extracted.artifacts ? { artifacts: extracted.artifacts } : {}),
    })
  }

  private resolveSettledAttribution(input: {
    bot: BotRouterBotMeta
    finalStatus: 'completed' | 'failed' | 'cancelled'
    run?: BotProgramRunHandle | null
    localUsage?: BotUsageSnapshot
    executedRuntime?: EffectiveBotRuntime
  }): {
    routeKind: 'agent_handoff' | 'local_reply' | 'remote' | 'failed'
    runtimeModel?: string
    usage: BotUsageSnapshot
  } {
    const telemetry = input.run?.telemetry
    if (telemetry) {
      return {
        routeKind: input.finalStatus === 'failed' ? 'failed' : telemetry.routeKind,
        ...(telemetry.runtimeModel ? { runtimeModel: telemetry.runtimeModel } : {}),
        usage: telemetry.usage,
      }
    }
    const isRemote = input.bot.environmentId !== 'local'
    if (isRemote) {
      const unknownUsage: BotUsageSnapshot = input.run?.usage ?? {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        costUsd: null,
        pricingKnown: false,
        calls: 0,
        retries: 0,
        durationMs: 0,
      }
      const isHandoffResult = input.run?.result && typeof input.run.result === 'object' && (input.run.result as { kind?: string }).kind === 'agent_handoff'
      const defaultRt = resolveEffectiveRuntime(input.bot)
      return {
        routeKind: input.finalStatus === 'failed' ? 'failed' : isHandoffResult ? 'agent_handoff' : 'remote',
        ...(isHandoffResult ? { runtimeModel: defaultRt.model ?? defaultRt.harnessId } : {}),
        usage: unknownUsage,
      }
    }
    const usage = input.localUsage ?? {
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      costUsd: null,
      pricingKnown: false,
      calls: 0,
      retries: 0,
      durationMs: 0,
    }
    const isHandoffResult = input.run?.result && typeof input.run.result === 'object' && (input.run.result as { kind?: string }).kind === 'agent_handoff'
    const routeKind: 'agent_handoff' | 'local_reply' | 'failed' = input.finalStatus === 'failed'
      ? 'failed'
      : (isHandoffResult || input.executedRuntime)
        ? 'agent_handoff'
        : 'local_reply'
    const runtimeModel = input.executedRuntime
      ? (input.executedRuntime.model ?? input.executedRuntime.harnessId)
      : (usage.calls > 0 ? (resolveEffectiveRuntime(input.bot).model ?? resolveEffectiveRuntime(input.bot).harnessId) : undefined)
    return {
      routeKind,
      ...(runtimeModel ? { runtimeModel } : {}),
      usage,
    }
  }

  private hasPendingRemoteWork(botId: string): boolean {
    return this.deps.home.listUncertainDispatches(botId).length > 0
      || this.deps.home.listPendingRemoteStops(botId).length > 0
  }

  scheduleRemoteConvergence(botId: string, intervalMs = this.deps.remoteConvergenceIntervalMs ?? 1500): void {
    if (this.remoteConvergenceTimers.has(botId)) return
    const timer = setInterval(() => {
      void this.catchUpRemoteBot(botId).then(() => {
        if (!this.hasPendingRemoteWork(botId)) {
          this.stopRemoteConvergence(botId)
        }
      }).catch(() => undefined)
    }, intervalMs)
    this.remoteConvergenceTimers.set(botId, timer)
  }

  stopRemoteConvergence(botId: string): void {
    const timer = this.remoteConvergenceTimers.get(botId)
    if (timer) {
      clearInterval(timer)
      this.remoteConvergenceTimers.delete(botId)
    }
  }

  async catchUpRemoteBot(botId: string): Promise<{ processed: number; latestSeq: number }> {
    const bot = this.deps.resolveBot(botId)
    if (!bot || bot.environmentId === 'local') {
      this.stopRemoteConvergence(botId)
      return { processed: 0, latestSeq: 0 }
    }
    if (this.remoteCatchUpInFlight.has(botId)) {
      return { processed: 0, latestSeq: this.remoteEventCursors.get(botId) ?? 0 }
    }
    this.remoteCatchUpInFlight.add(botId)
    try {
      let processed = 0
      if (this.deps.stopOnRemote) {
        for (const pendingStop of this.deps.home.listPendingRemoteStops(botId)) {
          try {
            await this.deps.stopOnRemote({
              bot,
              ...(pendingStop.runId ? { runId: pendingStop.runId } : {}),
              invocationId: pendingStop.invocationId,
              reason: 'Cancelled from Home',
            })
            this.deps.home.markPendingRemoteStop(pendingStop.invocationId, false)
            processed += 1
          } catch { /* Keep the stop pending for the next reconnect. */ }
        }
      }
      if (!this.deps.pollRemoteEvents) {
        if (this.hasPendingRemoteWork(botId)) this.scheduleRemoteConvergence(botId)
        return { processed, latestSeq: 0 }
      }
      const afterSeq = this.remoteEventCursors.get(botId) ?? 0
      const polled = await this.deps.pollRemoteEvents({ bot, afterSeq })
      for (const ev of polled.events) {
        if (ev.kind === 'reply' && ev.invocationId) {
          const invRow = this.deps.db()
            .prepare(`
              SELECT i.task_id, r.request_id
              FROM bot_home_invocations i
              LEFT JOIN bot_home_requests r ON r.invocation_id = i.invocation_id
              WHERE i.invocation_id = ?
            `)
            .get(ev.invocationId) as { task_id?: string; request_id?: string } | undefined
          const userEntry = invRow?.request_id ? this.deps.home.getUserEntryForRequest(invRow.request_id) : null
          this.publishRemoteOutcomeToHome(
            bot,
            {
              requestId: invRow?.request_id ?? ev.invocationId,
              entryId: userEntry?.entryId ?? '',
              taskId: invRow?.task_id ?? ev.runId,
              invocationId: ev.invocationId,
            },
            'completed',
            ev.payload,
          )
          processed += 1
        } else if ((ev.kind === 'completed' || ev.kind === 'failed') && ev.invocationId) {
          const payload = (ev.payload && typeof ev.payload === 'object' ? ev.payload : {}) as { handle?: BotProgramRunHandle }
          const handle = payload.handle
          const invRow = this.deps.db()
            .prepare(`
              SELECT i.home_id, i.task_id, i.status, r.request_id, r.text AS request_text
              FROM bot_home_invocations i
              LEFT JOIN bot_home_requests r ON r.invocation_id = i.invocation_id
              WHERE i.invocation_id = ?
            `)
            .get(ev.invocationId) as { home_id?: string; task_id?: string; request_id?: string; request_text?: string; status?: string } | undefined
          const finalStatus: 'completed' | 'failed' | 'cancelled' = handle?.status === 'completed'
            ? 'completed'
            : handle?.status === 'cancelled'
              ? 'cancelled'
              : 'failed'
          const userEntry = invRow?.request_id ? this.deps.home.getUserEntryForRequest(invRow.request_id) : null
          this.publishRemoteOutcomeToHome(
            bot,
            {
              requestId: invRow?.request_id ?? ev.invocationId,
              entryId: userEntry?.entryId ?? '',
              taskId: invRow?.task_id ?? ev.runId,
              invocationId: ev.invocationId,
            },
            finalStatus,
            handle?.result,
            handle?.error,
          )
          const settledNow = this.deps.home.completeInvocation(ev.invocationId, finalStatus, {
            result: handle?.result,
            ...(finalStatus === 'failed' && handle?.error ? { error: handle.error } : {}),
          })
          if (settledNow && invRow?.home_id && invRow.task_id && invRow.request_id) {
            const attr = this.resolveSettledAttribution({
              bot,
              finalStatus,
              run: handle,
            })
            await this.deps.onTaskSettled?.({
              botId: bot.botId,
              homeId: invRow.home_id as BotHomeId,
              taskId: invRow.task_id,
              requestId: invRow.request_id,
              invocationId: ev.invocationId,
              codeRevision: handle?.codeRevision ?? 'remote',
              status: finalStatus,
              usage: attr.usage,
              requestText: invRow.request_text ?? '',
              routeKind: attr.routeKind,
              ...(attr.runtimeModel ? { runtimeModel: attr.runtimeModel } : {}),
              ...(handle?.fallbackFromError ? { fallbackFromError: handle.fallbackFromError } : {}),
              ...(finalStatus === 'failed' && handle?.error ? { error: handle.error } : {}),
            })
          }
          this.activeRemoteRuns.delete(ev.runId)
          processed += 1
        }
      }
      const lastAppliedSeq = polled.events.at(-1)?.seq ?? afterSeq
      if (lastAppliedSeq > afterSeq) {
        this.remoteEventCursors.set(botId, lastAppliedSeq)
        await this.deps.pollRemoteEvents({ bot, ackSeq: lastAppliedSeq }).catch(() => undefined)
      }
      return { processed, latestSeq: polled.latestSeq }
    } finally {
      this.remoteCatchUpInFlight.delete(botId)
      if (this.hasPendingRemoteWork(botId)) {
        this.scheduleRemoteConvergence(botId)
      } else {
        this.stopRemoteConvergence(botId)
      }
    }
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
      source: persistedRequest.source ?? 'user',
      ...(persistedRequest.newContext || input.newContext ? { newContext: true } : {}),
      principal: input.principal,
      receivedAt: persistedRequest.createdAt,
    }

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
          newContext?: boolean
          contextMode?: 'auto' | 'all' | 'none'
          contextIds?: string[]
        }) => {
          affected=true
          const shouldRotate = opts?.newContext === true || persistedRequest.newContext === true || input.newContext === true
          const previousHomeSessionId = shouldRotate ? (this.deps.getCurrentHomeSessionId?.(bot.botId) ?? null) : null
          const existingTopic = getBotKv(this.deps.db(), bot.botId, 'currentTopic')
          const handoff = await this.executeAgentHandoff(bot, event, {
            runtimeId: opts?.runtimeId,
            taskId: opts?.taskId,
            newContext: shouldRotate,
            contextMode: opts?.contextMode,
            contextIds: opts?.contextIds,
          })
          if (persistedRequest.text.trim() && (shouldRotate || typeof existingTopic !== 'string' || !existingTopic.trim())) {
            setBotKv(this.deps.db(), bot.botId, 'currentTopic', persistedRequest.text.trim().slice(0, 240))
          }
          if (previousHomeSessionId && previousHomeSessionId !== handoff.sessionRef.sessionId) {
            void this.dispatchSessionSettled({
              botId: bot.botId,
              sessionId: previousHomeSessionId,
              role: 'home',
              status: 'rotated',
              summary: typeof existingTopic === 'string' ? existingTopic : undefined,
            }).catch(() => undefined)
          }
          handoffResult = handoff
          return handoff
        }
        const remote = bot.environmentId !== 'local'
        const unsupported = remote && /^\/learn(?:\s|$)/i.test(event.text.trim())
        const pipelineResult = remote
          ? {stopped:unsupported,error:unsupported ? 'Learning is unavailable on this execution environment.' : undefined}
          : this.deps.executeMessagePipeline
          ? await this.deps.executeMessagePipeline({
              bot,
              event,
              budget,
              onEffect: (durable) => {
                if (durable) this.deps.home.markInvocationEffectUncertain(claimed.invocationId)
                affected = true
              },
              onRevision: revision => {
                activeRevision=revision
                this.deps.db().prepare('UPDATE bot_home_invocations SET program_revision=? WHERE invocation_id=?').run(revision,claimed.invocationId)
                this.deps.home.setHomeRevisions(bot.botId,revision)
              },
              homeSend: async (payload) => {
                const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
                const contextMode = p.context === 'auto' || p.context === 'all' || p.context === 'none' ? p.context : undefined
                const contextIds = Array.isArray(p.contextIds) ? p.contextIds.filter((id): id is string => typeof id === 'string') : undefined
                return runHandoff({
                  ...(typeof p.runtime === 'string' ? { runtimeId: p.runtime } : {}),
                  ...(typeof p.taskId === 'string' ? { taskId: p.taskId } : {}),
                  ...(p.newSession === true ? { newContext: true } : {}),
                  ...(contextMode ? { contextMode } : {}),
                  ...(contextIds ? { contextIds } : {}),
                })
              },
              homeReply: async (payload) => {
                budget.signal.throwIfAborted()
                affected=true
                this.deps.home.markInvocationHandoffAccepted(claimed.invocationId)
                const text = typeof payload === 'string'
                  ? payload
                  : payload && typeof payload === 'object' && typeof (payload as Record<string, unknown>).text === 'string'
                    ? String((payload as Record<string, unknown>).text)
                    : ''
                const started = this.deps.home.beginReply({
                  botId: bot.botId,
                  homeId: claimed.homeId,
                  requestId: persistedRequest.requestId,
                  replyToEntryId: event.entryId,
                  taskId: claimed.taskId,
                  invocationId: claimed.invocationId,
                  initialText: text,
                })
                this.deps.home.finishReply({
                  entryId: started.entry.entryId,
                  writerToken: started.writerToken,
                  status: 'completed',
                  text,
                })
                replied = true
                return { entryId: started.entry.entryId }
              },
            })
          : { stopped: false, pipelineError: true as const, error: 'Message behavior pipeline is not configured.' }
        let fallbackFromError:string|undefined
        if (!affected && !pipelineResult.stopped && !budget.signal.aborted) {
          fallbackFromError=pipelineResult.error
          await runHandoff()
        }
        const cancelled = this.deps.home.getInvocationStatus(claimed.invocationId) === 'cancelled'
        const failure = budget.signal.aborted && !cancelled
          ? String(budget.signal.reason)
          : fallbackFromError ? undefined : pipelineResult.error
        if (failure && !cancelled && !this.activeReplyWriters.has(claimed.invocationId)) {
          const writer=this.ensureReplyWriter(bot.botId,event)
          this.deps.home.finishReply({...writer,status:'failed',text:unsupported
            ? 'Learning is unavailable on this execution environment.'
            : 'Bot behavior failed. Check the run log and any completed actions before retrying.'})
        }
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
          this.publishRemoteOutcomeToHome(
            bot,
            {
              requestId: persistedRequest.requestId,
              entryId: event.entryId,
              taskId: claimed.taskId,
              invocationId: claimed.invocationId,
            },
            finalStatus,
            run.result,
            run.error,
          )
        }
        if (trackedRemoteRunId) this.activeRemoteRuns.delete(trackedRemoteRunId)
        this.activeRemoteInvocations.delete(claimed.invocationId)
      }
      const settledNow = !alreadyCancelled && this.deps.home.completeInvocation(claimed.invocationId, finalStatus, {
        result: run.result,
        ...(finalStatus === 'failed' && run.error ? { error: run.error } : {}),
      })
      const executedRuntime = this.executedRuntimeByInvocation.get(claimed.invocationId)
      const attr = this.resolveSettledAttribution({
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
      this.activeReplyWriters.delete(claimed.invocationId)
      this.executedRuntimeByInvocation.delete(claimed.invocationId)
      budget.dispose()
      this.taskBudgets.delete(claimed.taskId)
    }
  }

  dispose(): void {
    for (const budget of this.taskBudgets.values()) budget.cancel('Host stopped')
    this.taskBudgets.clear()
    for (const timer of this.remoteConvergenceTimers.values()) clearInterval(timer)
    this.remoteConvergenceTimers.clear()
  }
}
