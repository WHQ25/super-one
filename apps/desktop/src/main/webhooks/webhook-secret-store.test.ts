import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, afterEach } from 'vitest'
import { WebhookSecretStore, type SecretCodec } from './webhook-secret-store'

const dirs: string[] = []

function makeTempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'superone-wh-secrets-'))
  dirs.push(dir)
  return join(dir, 'webhook-secrets.json')
}

const mockEncryptedCodec: SecretCodec = {
  isAvailable: () => true,
  encrypt: (plain) => `enc:v1:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (stored) => Buffer.from(stored.slice('enc:v1:'.length), 'base64').toString('utf8'),
}

describe('WebhookSecretStore', () => {
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('writes encrypted-only secrets to a dedicated 0600 file and supports CRUD', () => {
    const filePath = makeTempPath()
    const store = new WebhookSecretStore(() => filePath, mockEncryptedCodec)

    store.set('auto-1', 'GITHUB_SECRET', 'top-secret-value-123')
    expect(store.listNames('auto-1')).toEqual(['GITHUB_SECRET'])
    expect(store.getAll('auto-1')).toEqual({ GITHUB_SECRET: 'top-secret-value-123' })

    expect(store.getAll('auto-1', [])).toEqual({})

    const raw = readFileSync(filePath, 'utf8')
    expect(raw).not.toContain('top-secret-value-123')
    expect(raw).toContain('enc:v1:')

    if (process.platform !== 'win32') {
      expect(statSync(filePath).mode & 0o777).toBe(0o600)
    }

    expect(store.delete('auto-1', 'GITHUB_SECRET')).toBe(true)
    expect(store.listNames('auto-1')).toEqual([])
  })

  it('does not overwrite an unreadable store or expose its contents', () => {
    const filePath = makeTempPath()
    const store = new WebhookSecretStore(() => filePath, mockEncryptedCodec)
    writeFileSync(filePath, 'broken-store')
    expect(() => store.set('auto-1', 'TOKEN', 'new')).toThrow(/^Could not read webhook secret store\.$/)
    expect(readFileSync(filePath, 'utf8')).toBe('broken-store')
  })

  it('refuses to store plaintext when OS secure storage is unavailable', () => {
    const filePath = makeTempPath()
    const unavailableCodec: SecretCodec = {
      isAvailable: () => false,
      encrypt: (plain) => plain,
      decrypt: (stored) => stored,
    }
    const store = new WebhookSecretStore(() => filePath, unavailableCodec)
    expect(() => store.set('auto-1', 'TOKEN', 'plain-secret')).toThrow(/refusing to store/i)
  })

  it('refuses to store if codec returns unencrypted plaintext', () => {
    const filePath = makeTempPath()
    const badCodec: SecretCodec = {
      isAvailable: () => true,
      encrypt: (plain) => plain,
      decrypt: (stored) => stored,
    }
    const store = new WebhookSecretStore(() => filePath, badCodec)
    expect(() => store.set('auto-1', 'TOKEN', 'plain-secret')).toThrow(/unencrypted/i)
  })

  it('deletes all secrets for a removed automation', () => {
    const filePath = makeTempPath()
    const store = new WebhookSecretStore(() => filePath, mockEncryptedCodec)
    store.set('auto-1', 'A_SECRET', 'val-a')
    store.set('auto-1', 'B_SECRET', 'val-b')
    store.set('auto-2', 'C_SECRET', 'val-c')

    store.deleteAllForWebhook('auto-1')
    expect(store.listNames('auto-1')).toEqual([])
    expect(store.getAll('auto-2')).toEqual({ C_SECRET: 'val-c' })
  })
})
