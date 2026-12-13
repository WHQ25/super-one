import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type {
  CreateWebhookRequest,
  UpdateWebhookRequest,
  Webhook,
  WebhookDeliveryRecord,
  WebhookMethod,
  WebhookTarget,
} from '@superone/shared/agent-types'
import {
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  MAX_WEBHOOK_TIMEOUT_MS,
  generateWebhookHookId,
} from '@superone/runtime/webhooks'
import {
  deleteAllWebhookSecretsForWebhook,
  deleteWebhookSecret,
  getWebhookSecrets,
  listWebhookSecretNames,
  setWebhookSecret,
} from '../webhooks/webhook-secret-store'
import { getDb } from './database'

export {
  deleteAllWebhookSecretsForWebhook,
  deleteWebhookSecret,
  getWebhookSecrets,
  listWebhookSecretNames,
  setWebhookSecret,
}

const MAX_DELIVERIES_PER_WEBHOOK = 50
const VALID_METHODS = new Set<WebhookMethod>(['POST', 'GET', 'PUT', 'PATCH', 'DELETE'])

interface DbWebhookRow {
  id: string
  hook_id: string
  name: string
  description: string | null
  enabled: number
  methods_json: string
  script: string
  secret_names_json: string
  targets_json: string
  timeout_ms: number
  cooldown_seconds: number
  created_at: string
  updated_at: string
}

interface DbWebhookDeliveryRow {
  delivery_id: string
  webhook_id: string
  hook_id: string
  method: string
  status: WebhookDeliveryRecord['status']
  http_status: number
  reason: string | null
  summary: string | null
  triggered_targets_json: string | null
  logs_json: string | null
  duration_ms: number
  received_at: string
}

function normalizeMethods(raw?: readonly WebhookMethod[]): WebhookMethod[] {
  if (!Array.isArray(raw) || raw.length === 0) return ['POST']
  const out: WebhookMethod[] = []
  for (const item of raw) {
    const upper = String(item).toUpperCase() as WebhookMethod
    if (VALID_METHODS.has(upper) && !out.includes(upper)) out.push(upper)
  }
  return out.length > 0 ? out : ['POST']
}

function normalizeSecretNames(raw?: readonly string[]): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    const clean = typeof item === 'string' ? item.trim() : ''
    if (clean && !out.includes(clean)) out.push(clean)
  }
  return out
}

function normalizeTargets(raw?: readonly WebhookTarget[]): WebhookTarget[] {
  if (!Array.isArray(raw)) return []
  const out: WebhookTarget[] = []
  const seenKeys = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const key = typeof item.key === 'string' ? item.key.trim() : ''
    const automationId = typeof item.automationId === 'string' ? item.automationId.trim() : ''
    if (!key || !automationId || seenKeys.has(key)) continue
    seenKeys.add(key)
    out.push({
      key,
      automationId,
      ...(item.concurrency === 'queue-latest' ? { concurrency: 'queue-latest' as const } : item.concurrency === 'skip' ? { concurrency: 'skip' as const } : {}),
    })
  }
  return out
}

function clampTimeoutMs(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_WEBHOOK_TIMEOUT_MS
  return Math.max(100, Math.min(Math.round(raw), MAX_WEBHOOK_TIMEOUT_MS))
}

function clampCooldownSeconds(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0
  return Math.max(0, Math.min(Math.round(raw), 86_400))
}

function parseJsonArray<T>(raw: string | null | undefined, fallback: T[]): T[] {
  if (!raw) return fallback
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : fallback
  } catch {
    return fallback
  }
}

function toWebhook(row: DbWebhookRow): Webhook {
  return {
    id: row.id,
    hookId: row.hook_id,
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    enabled: row.enabled === 1,
    methods: normalizeMethods(parseJsonArray<WebhookMethod>(row.methods_json, ['POST'])),
    script: row.script,
    secretNames: normalizeSecretNames(parseJsonArray<string>(row.secret_names_json, [])),
    targets: normalizeTargets(parseJsonArray<WebhookTarget>(row.targets_json, [])),
    timeoutMs: clampTimeoutMs(row.timeout_ms),
    cooldownSeconds: clampCooldownSeconds(row.cooldown_seconds),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function ensureWebhookStorageSchema(db: Database.Database): void {
  const deliveryCols = db.prepare("PRAGMA table_info('webhook_deliveries')").all() as Array<{ name: string }>
  if (deliveryCols.length > 0 && !deliveryCols.some((col) => col.name === 'webhook_id')) {
    db.exec('DROP TABLE IF EXISTS webhook_deliveries;')
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS webhooks (
      id TEXT PRIMARY KEY NOT NULL,
      hook_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      methods_json TEXT NOT NULL DEFAULT '["POST"]',
      script TEXT NOT NULL,
      secret_names_json TEXT NOT NULL DEFAULT '[]',
      targets_json TEXT NOT NULL DEFAULT '[]',
      timeout_ms INTEGER NOT NULL DEFAULT 10000,
      cooldown_seconds INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_webhooks_hook_id ON webhooks(hook_id);

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      delivery_id TEXT PRIMARY KEY NOT NULL,
      webhook_id TEXT NOT NULL,
      hook_id TEXT NOT NULL,
      method TEXT NOT NULL,
      status TEXT NOT NULL,
      http_status INTEGER NOT NULL,
      reason TEXT,
      summary TEXT,
      triggered_targets_json TEXT,
      logs_json TEXT,
      duration_ms INTEGER NOT NULL,
      received_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook
      ON webhook_deliveries(webhook_id, received_at DESC);
  `)
}

export function listWebhooks(): Webhook[] {
  const rows = getDb()
    .prepare('SELECT * FROM webhooks ORDER BY created_at DESC')
    .all() as DbWebhookRow[]
  return rows.map(toWebhook)
}

export function getWebhook(id: string): Webhook | undefined {
  const row = getDb().prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as DbWebhookRow | undefined
  return row ? toWebhook(row) : undefined
}

export function findWebhookByHookId(hookId: string): Webhook | undefined {
  const row = getDb().prepare('SELECT * FROM webhooks WHERE hook_id = ?').get(hookId) as DbWebhookRow | undefined
  return row ? toWebhook(row) : undefined
}

export function listEnabledWebhookHookIds(): string[] {
  const rows = getDb()
    .prepare('SELECT hook_id FROM webhooks WHERE enabled = 1')
    .all() as Array<{ hook_id: string }>
  return rows.map((r) => r.hook_id).filter(Boolean)
}

export function listWebhooksForAutomation(automationId: string): Webhook[] {
  return listWebhooks().filter((wh) => wh.targets.some((t) => t.automationId === automationId))
}

export function createWebhook(data: CreateWebhookRequest): Webhook {
  const db = getDb()
  const id = randomUUID()
  const hookId = data.hookId?.trim() || generateWebhookHookId()
  const now = new Date().toISOString()
  const methods = normalizeMethods(data.methods)
  const secretNames = normalizeSecretNames(data.secretNames)
  const targets = normalizeTargets(data.targets)
  const timeoutMs = clampTimeoutMs(data.timeoutMs)
  const cooldownSeconds = clampCooldownSeconds(data.cooldownSeconds)

  db.prepare(`
    INSERT INTO webhooks (
      id, hook_id, name, description, enabled, methods_json, script,
      secret_names_json, targets_json, timeout_ms, cooldown_seconds, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    hookId,
    data.name.trim(),
    data.description?.trim() || null,
    data.enabled === false ? 0 : 1,
    JSON.stringify(methods),
    data.script,
    JSON.stringify(secretNames),
    JSON.stringify(targets),
    timeoutMs,
    cooldownSeconds,
    now,
    now,
  )

  return getWebhook(id)!
}

export function updateWebhook(id: string, data: UpdateWebhookRequest): Webhook | undefined {
  const existing = getWebhook(id)
  if (!existing) return undefined

  const db = getDb()
  const now = new Date().toISOString()
  const hookId = data.rotateHookId ? generateWebhookHookId() : existing.hookId
  const name = data.name !== undefined ? data.name.trim() : existing.name
  const description = data.description !== undefined ? (data.description.trim() || null) : (existing.description ?? null)
  const enabled = data.enabled ?? existing.enabled
  const methods = data.methods !== undefined ? normalizeMethods(data.methods) : existing.methods
  const script = data.script !== undefined ? data.script : existing.script
  const secretNames = data.secretNames !== undefined ? normalizeSecretNames(data.secretNames) : existing.secretNames
  const targets = data.targets !== undefined ? normalizeTargets(data.targets) : existing.targets
  const timeoutMs = data.timeoutMs !== undefined ? clampTimeoutMs(data.timeoutMs) : existing.timeoutMs
  const cooldownSeconds = data.cooldownSeconds !== undefined ? clampCooldownSeconds(data.cooldownSeconds) : existing.cooldownSeconds

  db.prepare(`
    UPDATE webhooks SET
      hook_id = ?, name = ?, description = ?, enabled = ?, methods_json = ?,
      script = ?, secret_names_json = ?, targets_json = ?, timeout_ms = ?,
      cooldown_seconds = ?, updated_at = ?
    WHERE id = ?
  `).run(
    hookId,
    name,
    description,
    enabled ? 1 : 0,
    JSON.stringify(methods),
    script,
    JSON.stringify(secretNames),
    JSON.stringify(targets),
    timeoutMs,
    cooldownSeconds,
    now,
    id,
  )

  return getWebhook(id)
}

export function deleteWebhook(id: string): boolean {
  const db = getDb()
  const deleted = db.prepare('DELETE FROM webhooks WHERE id = ?').run(id).changes > 0
  if (deleted) {
    try {
      deleteAllWebhookSecretsForWebhook(id)
    } catch {
    }
    db.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ?').run(id)
  }
  return deleted
}

export function pruneAutomationFromWebhookTargets(automationId: string): boolean {
  const affected = listWebhooksForAutomation(automationId)
  if (affected.length === 0) return false
  for (const wh of affected) {
    updateWebhook(wh.id, {
      targets: wh.targets.filter((t) => t.automationId !== automationId),
    })
  }
  return true
}

export function recordWebhookDelivery(entry: WebhookDeliveryRecord): void {
  const db = getDb()
  db.prepare(`
    INSERT OR REPLACE INTO webhook_deliveries (
      delivery_id, webhook_id, hook_id, method, status, http_status,
      reason, summary, triggered_targets_json, logs_json, duration_ms, received_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.deliveryId,
    entry.webhookId,
    entry.hookId,
    entry.method,
    entry.status,
    entry.httpStatus,
    entry.reason ?? null,
    entry.summary ?? null,
    entry.triggeredTargets?.length ? JSON.stringify(entry.triggeredTargets) : null,
    entry.logs?.length ? JSON.stringify(entry.logs) : null,
    Math.max(0, Math.round(entry.durationMs)),
    entry.receivedAt,
  )
  db.prepare(`
    DELETE FROM webhook_deliveries
    WHERE webhook_id = ?
      AND delivery_id NOT IN (
        SELECT delivery_id FROM webhook_deliveries
        WHERE webhook_id = ?
        ORDER BY received_at DESC
        LIMIT ?
      )
  `).run(entry.webhookId, entry.webhookId, MAX_DELIVERIES_PER_WEBHOOK)
}

export function listWebhookDeliveries(webhookId: string, limit = 20): WebhookDeliveryRecord[] {
  const capped = Math.max(1, Math.min(limit, MAX_DELIVERIES_PER_WEBHOOK))
  const rows = getDb()
    .prepare(`
      SELECT * FROM webhook_deliveries
      WHERE webhook_id = ?
      ORDER BY received_at DESC
      LIMIT ?
    `)
    .all(webhookId, capped) as DbWebhookDeliveryRow[]

  return rows.map((row) => {
    const triggeredTargets = parseJsonArray<NonNullable<WebhookDeliveryRecord['triggeredTargets']>[number]>(row.triggered_targets_json, [])
    const logs = parseJsonArray<string>(row.logs_json, [])
    return {
      deliveryId: row.delivery_id,
      webhookId: row.webhook_id,
      hookId: row.hook_id,
      method: row.method,
      status: row.status,
      httpStatus: row.http_status,
      ...(row.reason ? { reason: row.reason } : {}),
      ...(row.summary ? { summary: row.summary } : {}),
      ...(triggeredTargets.length > 0 ? { triggeredTargets } : {}),
      ...(logs.length > 0 ? { logs } : {}),
      durationMs: row.duration_ms,
      receivedAt: row.received_at,
    }
  })
}
