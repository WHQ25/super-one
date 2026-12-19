import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, safeStorage } from 'electron'
import { isValidWebhookSecretName } from '@superone/runtime/webhooks'
import { decryptSecret, encryptSecret, isEncryptedSecret } from '../crypto/secret-store'

interface StoredSecretEntry {
  valueEnc: string
  createdAt: number
  updatedAt: number
}

interface SecretStoreFile {
  version: 2
  webhooks: Record<string, Record<string, StoredSecretEntry>>
}

export interface SecretCodec {
  isAvailable: () => boolean
  encrypt: (plain: string) => string
  decrypt: (stored: string) => string
}

const defaultCodec: SecretCodec = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => encryptSecret(plain),
  decrypt: (stored) => decryptSecret(stored),
}

export class WebhookSecretStore {
  constructor(
    private readonly resolvePath: () => string,
    private readonly codec: SecretCodec = defaultCodec,
  ) {}

  set(webhookId: string, name: string, value: string): void {
    const clean = name.trim()
    if (!isValidWebhookSecretName(clean)) {
      throw new Error(`Invalid webhook secret name: ${name}`)
    }
    if (!value) throw new Error('Webhook secret value must be non-empty.')
    if (!this.codec.isAvailable()) {
      throw new Error('OS secure storage is unavailable; refusing to store webhook secret in plaintext.')
    }
    const encrypted = this.codec.encrypt(value)
    if (!isEncryptedSecret(encrypted)) {
      throw new Error('Refusing to store unencrypted webhook secret.')
    }

    const file = this.readFile()
    const now = Date.now()
    const bucket = file.webhooks[webhookId] ?? {}
    const prev = bucket[clean]
    bucket[clean] = {
      valueEnc: encrypted,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    }
    file.webhooks[webhookId] = bucket
    this.writeFile(file)
  }

  listNames(webhookId: string): string[] {
    const bucket = this.readFile().webhooks[webhookId]
    if (!bucket) return []
    return Object.keys(bucket).sort()
  }

  getAll(webhookId: string, names?: readonly string[]): Record<string, string> {
    const bucket = this.readFile().webhooks[webhookId]
    if (!bucket) return {}
    const filter = names ? new Set(names) : null
    const out: Record<string, string> = {}
    for (const [name, entry] of Object.entries(bucket)) {
      if (filter && !filter.has(name)) continue
      if (!entry || !isEncryptedSecret(entry.valueEnc)) continue
      try {
        const plain = this.codec.decrypt(entry.valueEnc)
        if (plain) out[name] = plain
      } catch {
        // An unreadable entry must not hide the remaining secrets.
        continue
      }
    }
    return out
  }

  delete(webhookId: string, name: string): boolean {
    const clean = name.trim()
    const file = this.readFile()
    const bucket = file.webhooks[webhookId]
    if (!bucket || !(clean in bucket)) return false
    delete bucket[clean]
    if (Object.keys(bucket).length === 0) {
      delete file.webhooks[webhookId]
    }
    this.writeFile(file)
    return true
  }

  deleteAllForWebhook(webhookId: string): void {
    const file = this.readFile()
    if (!(webhookId in file.webhooks)) return
    delete file.webhooks[webhookId]
    this.writeFile(file)
  }

  private readFile(): SecretStoreFile {
    const path = this.resolvePath()
    if (!existsSync(path)) return { version: 2, webhooks: {} }
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<SecretStoreFile>
      if (parsed && parsed.version === 2 && parsed.webhooks && typeof parsed.webhooks === 'object') {
        return { version: 2, webhooks: parsed.webhooks }
      }
    } catch {
      // Never expose the JSON parse error, which can include file contents.
      throw new Error('Could not read webhook secret store.')
    }
    throw new Error('Invalid webhook secret store format.')
  }

  private writeFile(data: SecretStoreFile): void {
    const path = this.resolvePath()
    const dir = dirname(path)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmpPath = `${path}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, JSON.stringify(data), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    renameSync(tmpPath, path)
  }
}

const defaultStore = new WebhookSecretStore(() => join(app.getPath('userData'), 'webhook-secrets.json'))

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
