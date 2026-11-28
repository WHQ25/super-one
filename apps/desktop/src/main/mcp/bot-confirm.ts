/**
 * Host confirm for bot_apply / bot_delete. No deadline: a bot's confirm card
 * waits for the user however long it takes (docs/features/bots.md). Kept apart
 * from the handlers so Session can resolve it without loading them.
 */

import { BOT_DRAFT_FIELD } from '@superone/shared/bot'
import { HostConfirmRegistry } from '../session/host-confirm-registry'

export type BotConfirmOutcome = {
  action: 'accept' | 'decline' | 'cancel'
  feedback?: string
  /** The card's edited runtime (`AgentProfileDraft` JSON), checked by the handler. */
  draftJson?: string
}

export const botConfirms = new HostConfirmRegistry<BotConfirmOutcome>({ idPrefix: 'botconfirm' })

export function resolveBotConfirm(requestId: string, action: string, content?: Record<string, unknown>): boolean {
  const feedback = typeof content?.feedback === 'string' && content.feedback.trim() ? content.feedback.trim() : undefined
  const draftJson = action === 'accept' && typeof content?.[BOT_DRAFT_FIELD] === 'string' ? content[BOT_DRAFT_FIELD] : undefined
  return botConfirms.settle(requestId, action === 'accept', {
    action: action as BotConfirmOutcome['action'],
    ...(feedback ? { feedback } : {}),
    ...(draftJson ? { draftJson } : {}),
  })
}

export function rejectBotConfirm(requestId: string, reason: string): boolean {
  return botConfirms.fail(requestId, new Error(reason))
}

export function _resetBotConfirmsForTests(): void {
  botConfirms.clearForTests()
}
