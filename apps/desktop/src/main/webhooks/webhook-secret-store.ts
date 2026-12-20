import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { WebhookSecretStore, type WebhookSecretCodec } from '@superone/runtime/webhooks'
import { decryptSecret, encryptSecret, isEncryptedSecret } from '../crypto/secret-store'

export type SecretCodec = WebhookSecretCodec
export { WebhookSecretStore }

const defaultCodec: SecretCodec = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => encryptSecret(plain),
  decrypt: (stored) => decryptSecret(stored),
  isEncrypted: (value) => isEncryptedSecret(value),
}

const defaultStore = new WebhookSecretStore(
  () => join(app.getPath('userData'), 'webhook-secrets.json'),
  defaultCodec,
)

export function setWebhookSecret(webhookId: string, name: string, value: string): void {
  defaultStore.set(webhookId, name, value)
}

export function listWebhookSecretNames(webhookId: string): string[] {
  return defaultStore.listNames(webhookId)
}

export function getWebhookSecrets(webhookId: string, names?: readonly string[]): Record<string, string> {
  return defaultStore.getAll(webhookId, names)
}

export function deleteWebhookSecret(webhookId: string, name: string): boolean {
  return defaultStore.delete(webhookId, name)
}

export function deleteAllWebhookSecretsForWebhook(webhookId: string): void {
  defaultStore.deleteAllForWebhook(webhookId)
}
