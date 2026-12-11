import type { AgentEvent } from '@superone/shared/agent-types'
import { applySeqToMessage, isReplayedEventForMessage } from '@superone/shared/event-seq-utils'
import { messageUsageMetadata } from '@superone/shared/usage-stats'
import { accumulateCodexFooterTokens, getCodexContextTokens } from './codex-pure'
import type { ChatCoreSession } from './types'
import { defaultChatCorePorts, type ChatCorePorts } from './ports'

type UsageEvent = Extract<AgentEvent, {
  type: 'message_usage' | 'status_indicator' | 'rate_limit' | 'api_retry'
}>

export function reduceUsage(
  session: ChatCoreSession,
  event: UsageEvent,
  ports: ChatCorePorts = defaultChatCorePorts,
): Partial<ChatCoreSession> {
  switch (event.type) {
    case 'message_usage': {
      const usageTarget = session.messages.find((m) => m.id === event.messageId)
      if (usageTarget && isReplayedEventForMessage(event, usageTarget)) {
        return { lastEventAt: ports.now() }
      }
      const messagesWithSeq = usageTarget
        ? session.messages.map((m) => (m.id === event.messageId ? { ...m, ...applySeqToMessage(event) } : m))
        : session.messages
      if (event.codexUsage) {
        const nextStreamingTokens = accumulateCodexFooterTokens(session.streamingTokens, event.codexUsage, session.codexTurnLastUsage)
        return {
          lastEventAt: ports.now(),
          streamingTokens: nextStreamingTokens,
          contextTokens: (() => {
            const total = getCodexContextTokens(event.codexUsage)
            return total > 0 ? total : session.contextTokens
          })(),
          contextWindow: event.codexUsage.contextWindow > 0 ? event.codexUsage.contextWindow : session.contextWindow,
          codexUsageSnapshot: event.codexUsage,
          codexTurnLastUsage: event.codexUsage,
          messages: messagesWithSeq,
        }
      }
      // The turn's usage and model on the message, as the desktop persists them.
      const usageMetadata = usageTarget ? messageUsageMetadata(usageTarget.metadata, event) : null
      const patch: Partial<ChatCoreSession> = {
        lastEventAt: ports.now(),
        messages: usageMetadata
          ? messagesWithSeq.map((m) => (m.id === event.messageId ? { ...m, metadata: usageMetadata } : m))
          : messagesWithSeq,
      }
      // Context-only updates (input/output both 0) must not wipe footer turn tokens.
      if (event.inputTokens > 0 || event.outputTokens > 0) {
        patch.streamingTokens = { input: event.inputTokens, output: event.outputTokens }
      }
      if (typeof event.contextTokens === 'number' && event.contextTokens > 0) {
        patch.contextTokens = event.contextTokens
      }
      if (typeof event.contextWindow === 'number' && event.contextWindow > 0) {
        patch.contextWindow = event.contextWindow
      }
      if (typeof event.costUsd === 'number' && event.costUsd >= 0) {
        patch.totalCostUsd = event.costUsd
      }
      return patch
    }

    case 'status_indicator': {
      if (event.indicator === 'compacting') {
        return {
          isCompacting: true,
          // Backends re-emit the indicator for every status frame of the same
          // compaction, so only the transition starts the clock.
          ...(session.isCompacting && session.compactingStartedAt ? {} : { compactingStartedAt: ports.now() }),
          compactError: null,
        }
      }
      if (event.compactResult === 'failed') {
        return {
          isCompacting: false,
          compactingStartedAt: null,
          compactError: event.compactError || 'Compaction failed',
          // An automatic summary can fail while `/compact` is still parked.
          ...(event.compactTrigger === 'auto' ? {} : {
            _pendingCompactUserId: '',
            _pendingSlashCommand: '',
          }),
        }
      }
      return { isCompacting: false, compactingStartedAt: null }
    }

    case 'rate_limit':
      return {
        rateLimitInfo: event.status === 'allowed'
          ? null
          : { status: event.status, resetsAt: event.resetsAt, rateLimitType: event.rateLimitType, utilization: event.utilization, errorCode: event.errorCode, canUserPurchaseCredits: event.canUserPurchaseCredits, hasChargeableSavedPaymentMethod: event.hasChargeableSavedPaymentMethod },
      }

    case 'api_retry':
      return {
        apiRetry: {
          attempt: event.attempt,
          delayMs: event.delayMs,
          phase: event.phase ?? 'retrying',
          ...(event.maxRetries === undefined ? {} : { maxRetries: event.maxRetries }),
          ...(event.message === undefined ? {} : { message: event.message }),
        },
      }
  }
}
