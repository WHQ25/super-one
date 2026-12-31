import { randomUUID } from 'node:crypto'
import { botHomeIdFor } from '@superone/shared/bot-home'
import type { BotBehaviorEvent } from '@superone/shared/bot-program'
import type { SessionManager } from '../session/types'
import type { BotService } from './bot-service'

export function isCancelledTurnReason(reason?: string): boolean {
  if (!reason) return false
  const normalized = reason.trim().toLowerCase()
  return normalized === 'cancelled' || normalized === 'canceled' || normalized === 'user_cancelled' || normalized === 'user_canceled'
}

interface ActiveWorkTurn {
  turnId: string
  botId: string
  startedAt: number
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  costUsd: number
  sawKnownCost: boolean
  sawUnknownCost: boolean
}

export function createWorkTurnTracker(deps: {
  sessions: SessionManager
  bots: BotService
  isReview: (botId: string, sessionId: string) => boolean
  emitEvent: (event: BotBehaviorEvent) => Promise<void>
}): { dispose: () => void } {
  const activeWorkTurns = new Map<string, ActiveWorkTurn>()

  const finishWorkTurn = (
    sessionId: string,
    outcome: 'completed' | 'failed' | 'interrupted' | 'cancelled',
    error?: string,
  ) => {
    const active = activeWorkTurns.get(sessionId)
    if (!active) return
    activeWorkTurns.delete(sessionId)
    const elapsedMs = Math.max(0, Date.now() - active.startedAt)
    const pricingKnown = active.sawKnownCost && !active.sawUnknownCost
    void deps.emitEvent({
      type: 'turn_finished',
      eventId: `evt_turn_finish_${active.turnId}`,
      botId: active.botId,
      homeId: botHomeIdFor(active.botId),
      environmentId: 'local',
      occurredAt: new Date().toISOString(),
      sessionId,
      role: 'work',
      turnId: active.turnId,
      requestIds: [],
      outcome,
      elapsedMs,
      usage: {
        inputTokens: active.inputTokens,
        outputTokens: active.outputTokens,
        cachedInputTokens: active.cachedInputTokens,
        costUsd: pricingKnown ? active.costUsd : null,
        pricingKnown,
        calls: 1,
        retries: 0,
        durationMs: elapsedMs,
      },
      ...(error ? { error } : {}),
    })
  }

  const stop = deps.sessions.onAny?.((sessionId, event, replay) => {
    if (replay) return
    if (
      event.type !== 'status_change'
      && event.type !== 'message_usage'
      && event.type !== 'message_error'
      && event.type !== 'message_interrupted'
    ) {
      return
    }
    if (event.type === 'status_change') {
      if (event.status === 'streaming') {
        if (activeWorkTurns.has(sessionId)) return
        const owner = deps.bots.sessionBot(sessionId)
        if (!owner || owner.review || owner.role !== 'work' || deps.isReview(owner.bot.id, sessionId)) return
        const turnId = `turn_${randomUUID()}`
        const startedAt = Date.now()
        activeWorkTurns.set(sessionId, {
          turnId,
          botId: owner.bot.id,
          startedAt,
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          costUsd: 0,
          sawKnownCost: false,
          sawUnknownCost: false,
        })
        void deps.emitEvent({
          type: 'turn_started',
          eventId: `evt_turn_start_${turnId}`,
          botId: owner.bot.id,
          homeId: botHomeIdFor(owner.bot.id),
          environmentId: 'local',
          occurredAt: new Date(startedAt).toISOString(),
          sessionId,
          role: 'work',
          turnId,
          trigger: 'host',
          requestIds: [],
        })
        return
      }
      if (!activeWorkTurns.has(sessionId)) return
      if (event.status === 'idle' || event.status === 'error') {
        finishWorkTurn(sessionId, event.status === 'error' ? 'failed' : 'completed')
      }
      return
    }

    const active = activeWorkTurns.get(sessionId)
    if (!active) return
    if (event.type === 'message_usage') {
      if (typeof event.inputTokens === 'number') active.inputTokens += event.inputTokens
      if (typeof event.outputTokens === 'number') active.outputTokens += event.outputTokens
      if (typeof event.cacheReadTokens === 'number') active.cachedInputTokens += event.cacheReadTokens
      if (typeof event.costUsd === 'number' && Number.isFinite(event.costUsd)) {
        active.costUsd += event.costUsd
        active.sawKnownCost = true
      } else {
        active.sawUnknownCost = true
      }
    } else if (event.type === 'message_interrupted') {
      const outcome = isCancelledTurnReason(event.reason) ? 'cancelled' : 'interrupted'
      finishWorkTurn(sessionId, outcome)
    } else if (event.type === 'message_error') {
      finishWorkTurn(sessionId, 'failed', event.error || 'Work turn failed')
    }
  })

  return {
    dispose: () => {
      stop?.()
      activeWorkTurns.clear()
    },
  }
}
