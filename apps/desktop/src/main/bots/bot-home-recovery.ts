import type { BotHomeRequest, BotInvocationRecord } from '@superone/shared/bot-home'

export interface PriorBootReconciliationAction {
  kind: 'mark_failed'
  invocationId: string
  requestId: string
  botId: string
  error: string
}

export function reconcilePriorBootLocalDispatch(params: {
  invocation: BotInvocationRecord
  request: BotHomeRequest
}): PriorBootReconciliationAction {
  const { invocation, request } = params
  return {
    kind: 'mark_failed',
    invocationId: invocation.invocationId,
    requestId: request.requestId,
    botId: request.botId,
    error: invocation.dispatchPhase === 'handoff_accepted'
      ? 'Host restarted while accepted Home turn was in flight. Review completed posts or actions before retrying.'
      : 'Bot execution interrupted. Check completed actions before retrying.',
  }
}
