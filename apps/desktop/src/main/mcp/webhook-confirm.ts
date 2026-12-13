import { HostConfirmRegistry } from '../session/host-confirm-registry'

export type WebhookConfirmOutcome = {
  action: 'accept' | 'decline' | 'cancel'
  webhookSecrets?: Record<string, string>
}

export const webhookConfirms = new HostConfirmRegistry<WebhookConfirmOutcome>({ idPrefix: 'whconfirm' })

export function resolveWebhookConfirm(
  requestId: string,
  action: string,
  content?: Record<string, unknown>,
): boolean {
  const rawSecrets = content?.webhookSecrets
  let webhookSecrets: Record<string, string> | undefined
  if (rawSecrets && typeof rawSecrets === 'object' && !Array.isArray(rawSecrets)) {
    const cleaned: Record<string, string> = {}
    for (const [k, v] of Object.entries(rawSecrets as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) cleaned[k] = v
    }
    if (Object.keys(cleaned).length > 0) webhookSecrets = cleaned
  }
  return webhookConfirms.settle(requestId, action === 'accept', {
    action: action as WebhookConfirmOutcome['action'],
    ...(webhookSecrets ? { webhookSecrets } : {}),
  })
}

export function rejectWebhookConfirm(requestId: string, reason: string): boolean {
  return webhookConfirms.fail(requestId, new Error(reason))
}

export function _resetWebhookConfirmsForTests(): void {
  webhookConfirms.clearForTests()
}
