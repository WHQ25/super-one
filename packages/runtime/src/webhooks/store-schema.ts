import type { WebhookDeliveryRecord, WebhookSessionBinding } from '@superone/shared/agent-types'
import type { SqliteDatabase } from '../sqlite'

export interface DbWebhookRow {
  id: string
  hook_id: string
  name: string
  description: string | null
  enabled: number
  methods_json: string
  script: string
  verifier_json: string
  verifier_script: string | null
  secret_names_json: string
  targets_json: string
  timeout_ms: number
  cooldown_seconds: number
  created_at: string
  updated_at: string
  source_project_id: string | null
  source_path: string
}

export interface DbWebhookDeliveryRow {
  delivery_id: string
  webhook_id: string
  hook_id: string
  method: string
  status: WebhookDeliveryRecord['status']
  http_status: number
  reason: string | null
  summary: string | null
  request_json: string | null
  response_json: string | null
  triggered_targets_json: string | null
  logs_json: string | null
  duration_ms: number
  received_at: string
}

export interface DbWebhookSessionBindingRow {
  webhook_id: string
  binding_key: string
  session_id: string
  environment_id: string | null
  created_at: string
  updated_at: string
}

export type WebhookSqliteDb = SqliteDatabase & { exec?: (sql: string) => void }

function execSql(db: WebhookSqliteDb, sql: string): void {
  if (typeof db.exec === 'function') {
    db.exec(sql)
    return
  }
  for (const stmt of sql.split(';').map((s) => s.trim()).filter(Boolean)) {
    db.prepare(stmt).run()
  }
}

export function ensureWebhooksTables(db: WebhookSqliteDb): void {
  execSql(
    db,
    `
    CREATE TABLE IF NOT EXISTS webhooks (
      id TEXT PRIMARY KEY NOT NULL,
      hook_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      methods_json TEXT NOT NULL DEFAULT '["POST"]',
      script TEXT NOT NULL,
      verifier_json TEXT NOT NULL DEFAULT '{"preset":"none"}',
      verifier_script TEXT,
      secret_names_json TEXT NOT NULL DEFAULT '[]',
      targets_json TEXT NOT NULL DEFAULT '[]',
      timeout_ms INTEGER NOT NULL DEFAULT 10000,
      cooldown_seconds INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      source_project_id TEXT,
      source_path TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      delivery_id TEXT PRIMARY KEY NOT NULL,
      webhook_id TEXT NOT NULL,
      hook_id TEXT NOT NULL,
      method TEXT NOT NULL,
      status TEXT NOT NULL,
      http_status INTEGER NOT NULL,
      reason TEXT,
      summary TEXT,
      request_json TEXT,
      response_json TEXT,
      triggered_targets_json TEXT,
      logs_json TEXT,
      duration_ms INTEGER NOT NULL,
      received_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook
      ON webhook_deliveries(webhook_id, received_at DESC, delivery_id DESC);

    CREATE TABLE IF NOT EXISTS webhook_session_bindings (
      webhook_id TEXT NOT NULL,
      binding_key TEXT NOT NULL,
      session_id TEXT NOT NULL,
      environment_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (webhook_id, binding_key)
    );
    CREATE INDEX IF NOT EXISTS idx_webhook_session_bindings_session
      ON webhook_session_bindings(session_id);
  `,
  )
  const cols = db.prepare('PRAGMA table_info(webhook_session_bindings)').all() as Array<{ name: string }>
  if (!cols.some((c) => c.name === 'environment_id')) {
    execSql(db, 'ALTER TABLE webhook_session_bindings ADD COLUMN environment_id TEXT')
  }
}

export function parseJsonArray<T>(raw: string | null | undefined, fallback: T[]): T[] {
  if (!raw) return fallback
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : fallback
  } catch {
    return fallback
  }
}

export function parseJsonObject<T>(raw: string | null | undefined): T | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : undefined
  } catch {
    return undefined
  }
}

export function mapDeliveryRow(row: DbWebhookDeliveryRow): WebhookDeliveryRecord {
  const request = parseJsonObject<NonNullable<WebhookDeliveryRecord['request']>>(row.request_json)
  const response = parseJsonObject<NonNullable<WebhookDeliveryRecord['response']>>(row.response_json)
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
    ...(request ? { request } : {}),
    ...(response ? { response } : {}),
    ...(triggeredTargets.length > 0 ? { triggeredTargets } : {}),
    ...(logs.length > 0 ? { logs } : {}),
    durationMs: row.duration_ms,
    receivedAt: row.received_at,
  }
}

export function mapBindingRow(row: DbWebhookSessionBindingRow): WebhookSessionBinding {
  return {
    key: row.binding_key,
    sessionId: row.session_id,
    ...(row.environment_id ? { environmentId: row.environment_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function parseDeliveryCursor(cursor: string | undefined): { receivedAt: string; deliveryId: string } | null {
  if (!cursor) return null
  const sep = cursor.indexOf('|')
  if (sep <= 0 || sep >= cursor.length - 1) return null
  return { receivedAt: cursor.slice(0, sep), deliveryId: cursor.slice(sep + 1) }
}
