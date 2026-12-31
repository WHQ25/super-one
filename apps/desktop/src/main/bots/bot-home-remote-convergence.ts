import type { BotHomeArtifactRef, BotHomeEntry, BotHomeId, QualifiedSessionRef } from '@superone/shared/bot-home'
import type { BotProgramRunHandle, BotUsageSnapshot } from '@superone/shared/bot-program'
import {
  resolveEffectiveRuntime,
  type BotHomeRouterDeps,
  type BotRouterBotMeta,
  type EffectiveBotRuntime,
} from './bot-router-runtime'

export function extractRemoteOutcome(result: unknown): {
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

export function publishRemoteOutcomeToHome(
  deps: Pick<BotHomeRouterDeps, 'home'>,
  meta: { requestId: string; entryId: string; taskId: string; invocationId: string },
  result: unknown,
): void {
  if (deps.home.getInvocationStatus(meta.invocationId) === 'cancelled') return
  const extracted = extractRemoteOutcome(result)
  if (extracted.sessionRef) {
    deps.home.markInvocationHandoffAccepted(meta.invocationId, extracted.sessionRef)
    deps.home.linkTaskSession(meta.taskId, extracted.sessionRef, true)
  }
}

export function resolveSettledAttribution(input: {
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

export class BotHomeRemoteConvergence {
  private readonly eventCursors = new Map<string, number>()
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>()
  private readonly inFlight = new Set<string>()

  constructor(
    private readonly deps: BotHomeRouterDeps,
    private readonly activeRemoteRuns: Map<string, BotRouterBotMeta>,
  ) {}

  hasPendingRemoteWork(botId: string): boolean {
    return this.deps.home.listUncertainDispatches(botId).length > 0
      || this.deps.home.listPendingRemoteStops(botId).length > 0
  }

  schedule(botId: string, intervalMs = this.deps.remoteConvergenceIntervalMs ?? 1500): void {
    if (this.timers.has(botId)) return
    const timer = setInterval(() => {
      void this.catchUp(botId).then(() => {
        if (!this.hasPendingRemoteWork(botId)) {
          this.stop(botId)
        }
      }).catch(() => undefined)
    }, intervalMs)
    this.timers.set(botId, timer)
  }

  stop(botId: string): void {
    const timer = this.timers.get(botId)
    if (timer) {
      clearInterval(timer)
      this.timers.delete(botId)
    }
  }

  async catchUp(botId: string): Promise<{ processed: number; latestSeq: number }> {
    const bot = this.deps.resolveBot(botId)
    if (!bot || bot.environmentId === 'local') {
      this.stop(botId)
      return { processed: 0, latestSeq: 0 }
    }
    if (this.inFlight.has(botId)) {
      return { processed: 0, latestSeq: this.eventCursors.get(botId) ?? 0 }
    }
    this.inFlight.add(botId)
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
          } catch { /* The pending stop will be retried on the next poll. */ }
        }
      }
      if (!this.deps.pollRemoteEvents) {
        if (this.hasPendingRemoteWork(botId)) this.schedule(botId)
        return { processed, latestSeq: 0 }
      }
      const afterSeq = this.eventCursors.get(botId) ?? 0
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
          publishRemoteOutcomeToHome(
            this.deps,
            {
              requestId: invRow?.request_id ?? ev.invocationId,
              entryId: userEntry?.entryId ?? '',
              taskId: invRow?.task_id ?? ev.runId,
              invocationId: ev.invocationId,
            },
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
          publishRemoteOutcomeToHome(
            this.deps,
            {
              requestId: invRow?.request_id ?? ev.invocationId,
              entryId: userEntry?.entryId ?? '',
              taskId: invRow?.task_id ?? ev.runId,
              invocationId: ev.invocationId,
            },
            handle?.result,
          )
          const settledNow = this.deps.home.completeInvocation(ev.invocationId, finalStatus, {
            result: handle?.result,
            ...(finalStatus === 'failed' && handle?.error ? { error: handle.error } : {}),
          })
          if (settledNow && invRow?.home_id && invRow.task_id && invRow.request_id) {
            const attr = resolveSettledAttribution({ bot, finalStatus, run: handle })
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
        this.eventCursors.set(botId, lastAppliedSeq)
        await this.deps.pollRemoteEvents({ bot, ackSeq: lastAppliedSeq }).catch(() => undefined)
      }
      return { processed, latestSeq: polled.latestSeq }
    } finally {
      this.inFlight.delete(botId)
      if (this.hasPendingRemoteWork(botId)) {
        this.schedule(botId)
      } else {
        this.stop(botId)
      }
    }
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearInterval(timer)
    this.timers.clear()
  }
}
