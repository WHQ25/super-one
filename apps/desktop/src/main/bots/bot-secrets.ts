import type Database from 'better-sqlite3'
import type { McpServerConfig } from '@superone/shared/agent-types'
import {
  BOT_SECRET_NAME_RE,
  botSecretRef,
  substituteBotMcpSecrets,
  substituteBotSecretRefs,
} from '@superone/runtime/fs/bot-tools'
import { decryptSecret, encryptSecret } from '../crypto/secret-store'
import { getDb } from '../db/database'

export { BOT_SECRET_NAME_RE, botSecretRef }

export interface BotSecretMeta {
  name: string
  label: string
  description?: string
  createdAt: number
  updatedAt: number
}

export function ensureBotSecretsSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_secrets (
      bot_id TEXT NOT NULL,
      name TEXT NOT NULL,
      label TEXT NOT NULL,
      description TEXT,
      value_enc TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (bot_id, name)
    );
  `)
}

export function isValidBotSecretName(name: string): boolean {
  return BOT_SECRET_NAME_RE.test(name)
}

function assertSecretName(name: string): void {
  if (!isValidBotSecretName(name)) {
    throw new Error(`Invalid secret name: ${name}`)
  }
}

export function listBotSecretMeta(botId: string): BotSecretMeta[] {
  const rows = getDb()
    .prepare('SELECT name, label, description, created_at, updated_at FROM bot_secrets WHERE bot_id = ? ORDER BY name ASC')
    .all(botId) as Array<{ name: string; label: string; description: string | null; created_at: number; updated_at: number }>
  return rows.map((row) => ({
    name: row.name,
    label: row.label,
    ...(row.description ? { description: row.description } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }))
}

export function hasBotSecret(botId: string, name: string): boolean {
  if (!isValidBotSecretName(name)) return false
  const row = getDb()
    .prepare('SELECT 1 FROM bot_secrets WHERE bot_id = ? AND name = ?')
    .get(botId, name)
  return Boolean(row)
}

export function setBotSecret(
  botId: string,
  name: string,
  label: string,
  value: string,
  description?: string,
): void {
  assertSecretName(name)
  const cleanLabel = label.trim()
  if (!cleanLabel) throw new Error('Secret label must be a non-empty string.')
  if (!value) throw new Error('Secret value must be non-empty.')
  const encrypted = encryptSecret(value)
  const now = Date.now()
  const cleanDesc = description?.trim() || null
  getDb()
    .prepare(`
      INSERT INTO bot_secrets (bot_id, name, label, description, value_enc, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(bot_id, name) DO UPDATE SET
        label = excluded.label,
        description = excluded.description,
        value_enc = excluded.value_enc,
        updated_at = excluded.updated_at
    `)
    .run(botId, name, cleanLabel, cleanDesc, encrypted, now, now)
}

export function deleteBotSecret(botId: string, name: string): boolean {
  if (!isValidBotSecretName(name)) return false
  const result = getDb()
    .prepare('DELETE FROM bot_secrets WHERE bot_id = ? AND name = ?')
    .run(botId, name)
  return result.changes > 0
}

export function deleteAllBotSecrets(botId: string): void {
  getDb().prepare('DELETE FROM bot_secrets WHERE bot_id = ?').run(botId)
}

export function getBotSecretValue(botId: string, name: string): string | null {
  if (!isValidBotSecretName(name)) return null
  const row = getDb()
    .prepare('SELECT value_enc FROM bot_secrets WHERE bot_id = ? AND name = ?')
    .get(botId, name) as { value_enc: string } | undefined
  if (!row) return null
  const plain = decryptSecret(row.value_enc)
  return plain || null
}

export function listBotSecretValues(botId: string): Record<string, string> {
  const rows = getDb()
    .prepare('SELECT name, value_enc FROM bot_secrets WHERE bot_id = ? ORDER BY name ASC')
    .all(botId) as Array<{ name: string; value_enc: string }>
  const out: Record<string, string> = {}
  for (const row of rows) {
    const plain = decryptSecret(row.value_enc)
    if (plain) out[row.name] = plain
  }
  return out
}

export function resolveBotSecretRefs(botId: string, value: string): { value: string; missing: string[] } {
  return substituteBotSecretRefs(value, (name) => getBotSecretValue(botId, name))
}

export function botSecretRevision(botId: string, names: readonly string[]): string {
  if (names.length === 0) return ''
  const rows = getDb()
    .prepare('SELECT name, updated_at FROM bot_secrets WHERE bot_id = ?')
    .all(botId) as Array<{ name: string; updated_at: number }>
  const updatedByName = new Map(rows.map((r) => [r.name, r.updated_at]))
  return [...new Set(names)].sort().map((n) => `${n}=${updatedByName.get(n) ?? 'missing'}`).join('|')
}

export function resolveBotMcpSecrets(
  botId: string,
  configs: readonly McpServerConfig[],
): {
  configs: McpServerConfig[]
  missingSecrets: string[]
  missingSecretsByServer: Map<string, string[]>
} {
  return substituteBotMcpSecrets(configs, (name) => getBotSecretValue(botId, name))
}
