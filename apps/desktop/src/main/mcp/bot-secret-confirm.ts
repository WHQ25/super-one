import { HostConfirmRegistry } from '../session/host-confirm-registry'

export type BotSecretConfirmOutcome = {
  action: 'accept' | 'decline' | 'cancel'
  content?: Record<string, unknown>
}

export const botSecretConfirms = new HostConfirmRegistry<BotSecretConfirmOutcome>({ idPrefix: 'botsecret' })

export function resolveBotSecretConfirm(requestId: string, action: string, content?: Record<string, unknown>): boolean {
  return botSecretConfirms.settle(requestId, action === 'accept', {
    action: action as BotSecretConfirmOutcome['action'],
    content,
  })
}

export function rejectBotSecretConfirm(requestId: string, reason: string): boolean {
  return botSecretConfirms.fail(requestId, new Error(reason))
}

export function _resetBotSecretConfirmsForTests(): void {
  botSecretConfirms.clearForTests()
}
