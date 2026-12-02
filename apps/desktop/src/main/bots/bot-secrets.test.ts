import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { BotSpec } from '@superone/shared/bot'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock, safeStorageState } = vi.hoisted(() => ({
  getDbMock: vi.fn(),
  safeStorageState: { available: true },
}))

vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => safeStorageState.available,
    encryptString: (plain: string) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf: Buffer) => {
      const raw = buf.toString('utf8')
      if (!raw.startsWith('enc:')) throw new Error('bad ciphertext')
      return Buffer.from(raw.slice(4), 'base64').toString('utf8')
    },
  },
}))

import { ensureBotsSchema, insertBotRow, archiveBotRow, purgeDeletedBotRow } from '../db/db-bots'
import { SecureStorageUnavailableError } from '../crypto/secret-store'
import { exportBotHome } from '@superone/runtime/fs/bot-archive'
import {
  botSecretRef,
  deleteAllBotSecrets,
  deleteBotSecret,
  ensureBotSecretsSchema,
  getBotSecretValue,
  hasBotSecret,
  listBotSecretMeta,
  listBotSecretValues,
  resolveBotMcpSecrets,
  resolveBotSecretRefs,
  setBotSecret,
} from './bot-secrets'

const spec: BotSpec = {
  version: 1,
  name: 'SecBot',
  description: 'Secret test bot',
  runtime: { harnessId: 'claude' },
  computer: { kind: 'host' },
}

let db: Database.Database
let tmpDir: string
const originalPlatform = process.platform

function setPlatform(value: string): void {
  Object.defineProperty(process, 'platform', { value })
}

beforeEach(() => {
  safeStorageState.available = true
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  ensureBotSecretsSchema(db)
  ensureBotSecretsSchema(db)
  getDbMock.mockReturnValue(db)
  tmpDir = mkdtempSync(join(tmpdir(), 'bot-secrets-'))
})

afterEach(() => {
  setPlatform(originalPlatform)
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('bot-secrets', () => {
  it('stores encrypted secrets and never exposes plaintext in metadata or database rows', () => {
    setBotSecret('b1', 'github_token', 'GitHub Token', 'ghp_super_secret_123', 'Read repo access')
    expect(hasBotSecret('b1', 'github_token')).toBe(true)
    expect(hasBotSecret('b1', 'missing')).toBe(false)

    const meta = listBotSecretMeta('b1')
    expect(meta).toHaveLength(1)
    expect(meta[0]).toMatchObject({
      name: 'github_token',
      label: 'GitHub Token',
      description: 'Read repo access',
    })
    expect(JSON.stringify(meta)).not.toContain('ghp_super_secret_123')

    const row = db.prepare('SELECT value_enc FROM bot_secrets WHERE bot_id = ? AND name = ?').get('b1', 'github_token') as { value_enc: string }
    expect(row.value_enc).not.toContain('ghp_super_secret_123')

    expect(getBotSecretValue('b1', 'github_token')).toBe('ghp_super_secret_123')
    expect(listBotSecretValues('b1')).toEqual({ github_token: 'ghp_super_secret_123' })

    setBotSecret('b1', 'github_token', 'GitHub Token v2', 'ghp_rotated_456')
    expect(getBotSecretValue('b1', 'github_token')).toBe('ghp_rotated_456')

    expect(deleteBotSecret('b1', 'github_token')).toBe(true)
    expect(hasBotSecret('b1', 'github_token')).toBe(false)
  })

  it('fails closed when OS encryption is unavailable on macOS', () => {
    setPlatform('darwin')
    safeStorageState.available = false
    expect(() => setBotSecret('b1', 'api_key', 'API Key', 'sk-123')).toThrow(SecureStorageUnavailableError)
  })

  it('resolves secret placeholders across env and headers (not args) and reports missing keys', () => {
    setBotSecret('b1', 'github_token', 'GitHub', 'ghp_abc')
    setBotSecret('b1', 'tenant_id', 'Tenant', 't-42')

    const refRes = resolveBotSecretRefs('b1', `Bearer ${botSecretRef('github_token')}`)
    expect(refRes).toEqual({ value: 'Bearer ghp_abc', missing: [] })

    const mcpRes = resolveBotMcpSecrets('b1', [
      {
        name: 'github',
        scope: 'project',
        type: 'stdio',
        command: 'gh-mcp',
        args: ['--tenant', botSecretRef('tenant_id')],
        env: { GITHUB_TOKEN: botSecretRef('github_token'), MISSING_ENV: botSecretRef('missing_env') },
      },
      {
        name: 'remote',
        scope: 'project',
        type: 'http',
        url: 'https://api.example.com/mcp',
        headers: {
          'X-Tenant': botSecretRef('tenant_id'),
          Authorization: `Bearer ${botSecretRef('remote_token')}`,
        },
      },
    ])

    expect(mcpRes.missingSecrets).toEqual(['missing_env', 'remote_token'])
    expect(mcpRes.missingSecretsByServer.get('github')).toEqual(['missing_env'])
    expect(mcpRes.missingSecretsByServer.get('remote')).toEqual(['remote_token'])
    expect(mcpRes.configs[0]).toMatchObject({
      args: ['--tenant', botSecretRef('tenant_id')],
      env: { GITHUB_TOKEN: 'ghp_abc', MISSING_ENV: botSecretRef('missing_env') },
    })
    expect(mcpRes.configs[1]).toMatchObject({
      headers: {
        'X-Tenant': 't-42',
        Authorization: `Bearer ${botSecretRef('remote_token')}`,
      },
    })
  })

  it('purges bot secrets when a deleted bot is purged and never writes secrets into exported archives', async () => {
    const botHome = join(tmpDir, 'bot-home')
    mkdirSync(botHome, { recursive: true })
    writeFileSync(
      join(botHome, '.mcp.json'),
      JSON.stringify({ mcpServers: { github: { command: 'gh-mcp', env: { TOKEN: botSecretRef('github_token') } } } }),
      'utf8',
    )
    const bot = insertBotRow({ id: 'b-del', slug: 'b-del', name: 'SecBot', isMain: false, spec, homePath: botHome })
    setBotSecret(bot.id, 'github_token', 'GitHub Token', 'ghp_never_export')

    const zipPath = join(tmpDir, 'export.tar.gz')
    await exportBotHome(botHome, zipPath)
    const rawZip = readFileSync(zipPath)
    expect(rawZip.includes(Buffer.from('ghp_never_export'))).toBe(false)

    archiveBotRow(bot.id, '2026-12-03T00:00:00.000Z')
    expect(purgeDeletedBotRow(bot.id)).toMatchObject({ deletedSessionIds: [] })
    expect(listBotSecretMeta(bot.id)).toEqual([])

    setBotSecret('b-other', 'k1', 'K1', 'v1')
    deleteAllBotSecrets('b-other')
    expect(listBotSecretMeta('b-other')).toEqual([])
  })
})
