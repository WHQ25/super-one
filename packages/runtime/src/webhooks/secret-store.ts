import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isValidWebhookSecretName } from './relay-client'

interface StoredSecretEntry {
  valueEnc: string
  createdAt: number
  updatedAt: number
}

interface SecretStoreFile {
  version: 2
  webhooks: Record<string, Record<string, StoredSecretEntry>>
}

export interface WebhookSecretCodec {
  isAvailable: () => boolean
  encrypt: (plain: string) => string
  decrypt: (stored: string) => string
  isEncrypted?: (value: string) => boolean
}

export class WebhookSecretStore {
  private readonly checkEncrypted: (value: string) => boolean

  constructor(
    private readonly resolvePath: () => string,
    private readonly codec: WebhookSecretCodec,
  ) {
    this.checkEncrypted = codec.isEncrypted ?? ((value) => value.startsWith('enc:v1:'))
  }

  set(webhookId: string, name: string, value: string): void {
    const clean = name.trim()
    if (!isValidWebhookSecretName(clean)) {
      throw new Error(`Invalid webhook secret name: ${name}`)
    }
    if (!value) throw new Error('Webhook secret value must be non-empty.')
    if (!this.codec.isAvailable()) {
      throw new Error('Secure storage is unavailable; refusing to store webhook secret in plaintext.')
    }
    const encrypted = this.codec.encrypt(value)
    if (!this.checkEncrypted(encrypted)) {
      throw new Error('Refusing to store unencrypted webhook secret.')
    }

    const file = this.readFile()
    const now = Date.now()
    const bucket = Object.hasOwn(file.webhooks, webhookId) ? file.webhooks[webhookId]! : {}
    const prev = Object.hasOwn(bucket, clean) ? bucket[clean] : undefined
    bucket[clean] = {
      valueEnc: encrypted,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    }
    file.webhooks[webhookId] = bucket
    this.writeFile(file)
  }

  listNames(webhookId: string): string[] {
    const file = this.readFile()
    const bucket = Object.hasOwn(file.webhooks, webhookId) ? file.webhooks[webhookId] : undefined
    if (!bucket) return []
    return Object.keys(bucket).sort()
  }

  getAll(webhookId: string, names?: readonly string[]): Record<string, string> {
    const file = this.readFile()
    const bucket = Object.hasOwn(file.webhooks, webhookId) ? file.webhooks[webhookId] : undefined
    if (!bucket) return {}
    const filter = names ? new Set(names) : null
    const out: Record<string, string> = {}
    for (const [name, entry] of Object.entries(bucket)) {
      if (filter && !filter.has(name)) continue
      if (!entry || !this.checkEncrypted(entry.valueEnc)) continue
      try {
        const plain = this.codec.decrypt(entry.valueEnc)
        if (plain) out[name] = plain
      } catch {
        continue
      }
    }
    return out
  }

  delete(webhookId: string, name: string): boolean {
    const clean = name.trim()
    const file = this.readFile()
    const bucket = Object.hasOwn(file.webhooks, webhookId) ? file.webhooks[webhookId] : undefined
    if (!bucket || !Object.hasOwn(bucket, clean)) return false
    delete bucket[clean]
    if (Object.keys(bucket).length === 0) {
      delete file.webhooks[webhookId]
    }
    this.writeFile(file)
    return true
  }

  deleteAllForWebhook(webhookId: string): void {
    const file = this.readFile()
    if (!Object.hasOwn(file.webhooks, webhookId)) return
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
      throw new Error('Could not read webhook secret store.')
    }
    throw new Error('Invalid webhook secret store format.')
  }

  private writeFile(data: SecretStoreFile): void {
    const path = this.resolvePath()
    const dir = dirname(path)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmpPath = `${path}.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}.tmp`
    try {
      writeFileSync(tmpPath, JSON.stringify(data), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      renameSync(tmpPath, path)
    } catch (err) {
      try {
        unlinkSync(tmpPath)
      } catch {
        return
      }
      throw err
    }
  }
}
