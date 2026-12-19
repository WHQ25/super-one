import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import type Database from 'better-sqlite3'
import {
  getVerifierPresetScript,
  WEBHOOK_VERIFIER_PRESETS,
  type CreateWebhookRequest,
  type UpdateWebhookRequest,
  type Webhook,
  type WebhookDeliveryRecord,
  type WebhookDeliveriesPage,
  type WebhookMethod,
  type WebhookSource,
  type WebhookTarget,
  type WebhookVerifierConfig,
  type WebhookVerifierPreset,
} from '@superone/shared/agent-types'
import {
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  MAX_WEBHOOK_TIMEOUT_MS,
  MAX_WEBHOOK_SCRIPT_CHARS,
  generateWebhookHookId,
  isValidWebhookSecretName,
  isWebhookProjectDirectory,
  readWebhookDirectory,
  writeWebhookSource,
  writeWebhookVerifierSource,
} from '@superone/runtime/webhooks'
import { superoneHome } from '../superone-home'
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

const MAX_DELIVERIES_PER_WEBHOOK = 500
const VALID_METHODS = new Set<WebhookMethod>(['POST', 'GET', 'PUT', 'PATCH', 'DELETE'])
const VALID_VERIFIER_PRESETS = new Set<WebhookVerifierPreset>(WEBHOOK_VERIFIER_PRESETS)

interface DbWebhookRow {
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

interface DbWebhookDeliveryRow {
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

function parseJsonObject<T>(raw: string | null | undefined): T | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : undefined
  } catch {
    return undefined
  }
}

function projectPathById(projectId: string): string | null {
  const row = getDb().prepare('SELECT path FROM projects WHERE id = ?').get(projectId) as { path: string } | undefined
  return row?.path ?? null
}

function normalizeVerifier(raw: unknown): WebhookVerifierConfig {
  if (raw === undefined) return { preset: 'none' }
  if (!raw || typeof raw !== 'object') throw new Error('Invalid webhook verifier.')
  const obj = raw as Record<string, unknown>
  const preset = obj.preset as WebhookVerifierPreset
  if (!VALID_VERIFIER_PRESETS.has(preset)) throw new Error('Invalid webhook verifier preset.')
  const secretName = typeof obj.secretName === 'string' && obj.secretName.trim() ? obj.secretName.trim() : undefined
  const headerName = typeof obj.headerName === 'string' && obj.headerName.trim() ? obj.headerName.trim() : undefined
  const prefix = typeof obj.prefix === 'string' ? obj.prefix : undefined
  const encoding = obj.encoding === 'base64' ? 'base64' : obj.encoding === 'hex' ? 'hex' : undefined
  const toleranceSeconds = typeof obj.toleranceSeconds === 'number' && Number.isFinite(obj.toleranceSeconds)
    ? Math.max(10, Math.min(3600, Math.round(obj.toleranceSeconds)))
    : undefined
  return {
    preset,
    ...(secretName ? { secretName } : {}),
    ...(headerName ? { headerName } : {}),
    ...(prefix !== undefined && prefix !== '' ? { prefix } : {}),
    ...(encoding ? { encoding } : {}),
    ...(toleranceSeconds !== undefined ? { toleranceSeconds } : {}),
  }
}

interface WebhookConfig {
  name: string
  description?: string
  methods: WebhookMethod[]
  verifier: WebhookVerifierConfig
  secretNames: string[]
  targets: WebhookTarget[]
  timeoutMs: number
  cooldownSeconds: number
}

function cachedConfig(row: DbWebhookRow): WebhookConfig {
  return {
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    methods: normalizeMethods(parseJsonArray<WebhookMethod>(row.methods_json, ['POST'])),
    verifier: normalizeVerifier(JSON.parse(row.verifier_json)),
    secretNames: normalizeSecretNames(parseJsonArray<string>(row.secret_names_json, [])),
    targets: normalizeTargets(parseJsonArray<WebhookTarget>(row.targets_json, [])),
    timeoutMs: clampTimeoutMs(row.timeout_ms),
    cooldownSeconds: clampCooldownSeconds(row.cooldown_seconds),
  }
}

function assertMethods(raw: readonly WebhookMethod[]): WebhookMethod[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('methods must be a non-empty array.')
  const out: WebhookMethod[] = []
  for (const item of raw) {
    const upper = String(item).toUpperCase() as WebhookMethod
    if (!VALID_METHODS.has(upper)) throw new Error(`Unsupported HTTP method: ${String(item)}`)
    if (!out.includes(upper)) out.push(upper)
  }
  return out
}

function assertSecretNames(raw: readonly string[]): string[] {
  const names = normalizeSecretNames(raw)
  for (const name of names) {
    if (!isValidWebhookSecretName(name)) throw new Error(`Invalid secret name: ${name}`)
  }
  return names
}

function assertTargets(raw: readonly WebhookTarget[]): WebhookTarget[] {
  if (!Array.isArray(raw)) throw new Error('targets must be an array.')
  const out: WebhookTarget[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') throw new Error('Each target must be an object with key and automationId.')
    const key = typeof item.key === 'string' ? item.key.trim() : ''
    const automationId = typeof item.automationId === 'string' ? item.automationId.trim() : ''
    if (!key || !automationId) throw new Error('Each target requires non-empty key and automationId.')
    if (seen.has(key)) throw new Error(`Duplicate target key: ${key}`)
    seen.add(key)
    if (item.concurrency !== undefined && item.concurrency !== 'skip' && item.concurrency !== 'queue-latest') {
      throw new Error(`Invalid target concurrency for ${key}.`)
    }
    out.push({
      key,
      automationId,
      ...(item.concurrency === 'skip' || item.concurrency === 'queue-latest' ? { concurrency: item.concurrency } : {}),
    })
  }
  return out
}

function locateSource(row: DbWebhookRow): { directory: string; path: string; projectId?: string; missingRoot: boolean } {
  if (row.source_project_id && row.source_path) {
    const root = projectPathById(row.source_project_id)
    if (!root || !isWebhookProjectDirectory(root, join(root, row.source_path))) {
      return { directory: '', path: row.source_path, projectId: row.source_project_id, missingRoot: true }
    }
    return { directory: join(root, row.source_path), path: row.source_path, projectId: row.source_project_id, missingRoot: false }
  }
  return { directory: row.source_path, path: row.source_path, missingRoot: false }
}

function webhookFromConfig(
  row: DbWebhookRow,
  config: WebhookConfig,
  script: string,
  source: WebhookSource,
  verifierScript?: string,
  draftScript?: string,
  draftVerifierScript?: string,
): Webhook {
  return {
    id: row.id,
    hookId: row.hook_id,
    name: config.name,
    ...(config.description ? { description: config.description } : {}),
    enabled: row.enabled === 1,
    methods: config.methods,
    script,
    verifier: config.verifier,
    ...(verifierScript !== undefined ? { verifierScript } : {}),
    ...(draftScript !== undefined ? { draftScript } : {}),
    ...(draftVerifierScript !== undefined ? { draftVerifierScript } : {}),
    secretNames: config.secretNames,
    targets: config.targets,
    timeoutMs: config.timeoutMs,
    cooldownSeconds: config.cooldownSeconds,
    source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toWebhook(row: DbWebhookRow): Webhook {
  const located = locateSource(row)
  const config = cachedConfig(row)
  const baseSource = {
    ...(located.projectId ? { projectId: located.projectId } : {}),
    path: located.path,
    directory: located.directory,
  }
  if (located.missingRoot || !located.directory) {
    return webhookFromConfig(row, config, '', {
      ...baseSource,
      handlerFile: '',
      status: 'missing',
      reason: 'Webhook directory is missing or outside its project.',
    })
  }
  const read = readWebhookDirectory(located.directory)
  if (!read.ok) {
    return webhookFromConfig(row, { ...config, name: config.name || 'Webhook' }, '', {
      ...baseSource,
      handlerFile: read.handlerFile ?? '',
      status: 'missing',
      reason: read.error,
    })
  }
  return webhookFromConfig(
    row,
    config,
    row.script,
    {
      ...baseSource,
      handlerFile: read.handlerFile,
      ...(read.verifierFile ? { verifierFile: read.verifierFile } : {}),
      status: 'ok',
    },
    row.verifier_script ?? undefined,
    read.script,
    read.verifierScript,
  )
}

function cacheColumns(config: WebhookConfig, script: string) {
  return {
    name: config.name,
    description: config.description ?? null,
    methods: JSON.stringify(config.methods),
    script,
    verifier: JSON.stringify(config.verifier),
    secretNames: JSON.stringify(config.secretNames),
    targets: JSON.stringify(config.targets),
    timeoutMs: config.timeoutMs,
    cooldownSeconds: config.cooldownSeconds,
  }
}

export function ensureWebhookStorageSchema(db: Database.Database): void {
  db.exec(`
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

export function scaffoldHostWebhook(name: string, enabled = true): Webhook {
  const id = randomUUID()
  const directory = join(superoneHome(), 'webhooks', id)
  const cleanName = name.trim() || 'New Webhook'
  writeWebhookSource(directory)
  return createWebhook({ id, directory, enabled, name: cleanName })
}

function assertScript(script: string | undefined, name: string): asserts script is string {
  if (!script?.trim()) throw new Error(`Webhook ${name} is empty or missing.`)
  if (script.length > MAX_WEBHOOK_SCRIPT_CHARS) throw new Error(`Webhook ${name} exceeds ${MAX_WEBHOOK_SCRIPT_CHARS} characters.`)
}

function deployVerifier(
  directory: string,
  config: WebhookVerifierConfig,
  file: string | undefined,
  previous?: WebhookVerifierConfig,
  edited?: string,
): string | null {
  if (config.preset === 'none') return null
  const generated = getVerifierPresetScript(config)
  const source = edited ?? (config.preset === 'custom' ? file : generated)
  assertScript(source, 'verifier')
  if (source !== file) {
    if (edited === undefined && file !== undefined && (!previous || previous.preset === 'custom'
      || file !== getVerifierPresetScript(previous))) {
      throw new Error('Existing verifier has custom edits. Use the custom preset or explicitly save the replacement in the editor.')
    }
    writeWebhookVerifierSource(directory, source, true)
  }
  return source
}

export function createWebhook(data: CreateWebhookRequest): Webhook {
  const directory = data.directory?.trim()
  if (!directory) throw new Error('Webhook directory is required.')
  if (data.projectId) {
    const root = projectPathById(data.projectId)
    if (!root || !data.relativePath || !isWebhookProjectDirectory(root, directory)) {
      throw new Error('Webhook directory is missing or outside its project.')
    }
  }
  const read = readWebhookDirectory(directory)
  if (!read.ok) throw new Error(read.error)
  const db = getDb()
  const id = data.id?.trim() || randomUUID()
  const hookId = data.hookId?.trim() || generateWebhookHookId()
  const now = new Date().toISOString()
  const verifier = normalizeVerifier(data.verifier)
  const cache = cacheColumns({
    name: data.name?.trim() || basename(directory) || 'New Webhook',
    ...(data.description?.trim() ? { description: data.description.trim() } : {}),
    methods: data.methods ? assertMethods(data.methods) : ['POST'],
    verifier,
    secretNames: data.secretNames ? assertSecretNames(data.secretNames) : [],
    targets: data.targets ? assertTargets(data.targets) : [],
    timeoutMs: clampTimeoutMs(data.timeoutMs),
    cooldownSeconds: clampCooldownSeconds(data.cooldownSeconds),
  }, read.script)
  const verifierScript = deployVerifier(directory, verifier, read.verifierScript)
  const sourcePath = data.projectId && data.relativePath ? data.relativePath : directory

  db.prepare(`
    INSERT INTO webhooks (
      id, hook_id, name, description, enabled, methods_json, script, verifier_json, verifier_script,
      secret_names_json, targets_json, timeout_ms, cooldown_seconds, created_at, updated_at,
      source_project_id, source_path
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    hookId,
    cache.name,
    cache.description,
    data.enabled === false ? 0 : 1,
    cache.methods,
    cache.script,
    cache.verifier,
    verifierScript,
    cache.secretNames,
    cache.targets,
    cache.timeoutMs,
    cache.cooldownSeconds,
    now,
    now,
    data.projectId ?? null,
    sourcePath,
  )

  return getWebhook(id)!
}

export function updateWebhook(id: string, data: UpdateWebhookRequest): Webhook | undefined {
  const row = getDb().prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as DbWebhookRow | undefined
  if (!row) return undefined

  const sourceProjectId = data.directory ? data.projectId ?? null : row.source_project_id
  const sourcePath = data.directory
    ? (sourceProjectId && data.relativePath ? data.relativePath : data.directory)
    : row.source_path
  const current = cachedConfig(row)
  const nextVerifier = data.verifier !== undefined ? normalizeVerifier(data.verifier) : current.verifier
  const nextSecretNames = data.secretNames !== undefined ? assertSecretNames(data.secretNames) : current.secretNames
  const methods = data.methods ? assertMethods(data.methods) : current.methods
  const targets = data.targets ? assertTargets(data.targets) : current.targets
  const verifierChanged = JSON.stringify(nextVerifier) !== JSON.stringify(current.verifier)
  let script = row.script
  let verifierScript = row.verifier_script
  if (data.directory || data.script !== undefined || data.verifierScript !== undefined || verifierChanged) {
    const { directory } = locateSource({ ...row, source_project_id: sourceProjectId, source_path: sourcePath })
    if (!directory) throw new Error('Webhook project is missing.')
    const read = readWebhookDirectory(directory)
    if (!read.ok) throw new Error(read.error)
    script = data.script ?? (data.directory ? read.script : row.script)
    assertScript(script, 'handler')
    if (data.directory || data.verifierScript !== undefined || verifierChanged) {
      verifierScript = deployVerifier(directory, nextVerifier, read.verifierScript, current.verifier, data.verifierScript)
    }
    if (data.script !== undefined && script !== read.script) writeWebhookSource(directory, script, true)
  }

  if (data.secretNames !== undefined) {
    const nextSet = new Set(nextSecretNames)
    for (const oldName of current.secretNames) {
      if (!nextSet.has(oldName)) deleteWebhookSecret(id, oldName)
    }
  }

  const cache = cacheColumns({
    name: data.name !== undefined ? (data.name.trim() || current.name) : current.name,
    description: data.description !== undefined ? (data.description.trim() || undefined) : current.description,
    methods,
    verifier: nextVerifier,
    secretNames: nextSecretNames,
    targets,
    timeoutMs: data.timeoutMs !== undefined ? clampTimeoutMs(data.timeoutMs) : current.timeoutMs,
    cooldownSeconds: data.cooldownSeconds !== undefined ? clampCooldownSeconds(data.cooldownSeconds) : current.cooldownSeconds,
  }, script)

  const db = getDb()
  const now = new Date().toISOString()
  const hookId = data.rotateHookId ? generateWebhookHookId() : row.hook_id
  const enabled = data.enabled ?? row.enabled === 1

  db.prepare(`
    UPDATE webhooks SET
      hook_id = ?, name = ?, description = ?, enabled = ?, methods_json = ?,
      script = ?, verifier_json = ?, verifier_script = ?, secret_names_json = ?, targets_json = ?, timeout_ms = ?,
      cooldown_seconds = ?, updated_at = ?, source_project_id = ?, source_path = ?
    WHERE id = ?
  `).run(
    hookId,
    cache.name,
    cache.description,
    enabled ? 1 : 0,
    cache.methods,
    cache.script,
    cache.verifier,
    verifierScript,
    cache.secretNames,
    cache.targets,
    cache.timeoutMs,
    cache.cooldownSeconds,
    now,
    sourceProjectId,
    sourcePath,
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
      // The row is already gone. A missing secret store should not resurrect it.
    }
    db.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ?').run(id)
  }
  return deleted
}

export function pruneAutomationFromWebhookTargets(automationId: string): boolean {
  const affected = listWebhooksForAutomation(automationId)
  if (affected.length === 0) return false
  const db = getDb()
  const now = new Date().toISOString()
  const update = db.prepare('UPDATE webhooks SET targets_json = ?, updated_at = ? WHERE id = ?')
  for (const wh of affected) {
    const nextTargets = wh.targets.filter((target) => target.automationId !== automationId)
    update.run(JSON.stringify(nextTargets), now, wh.id)
  }
  return true
}

export function recordWebhookDelivery(entry: WebhookDeliveryRecord): void {
  const db = getDb()
  db.prepare(`
    INSERT OR REPLACE INTO webhook_deliveries (
      delivery_id, webhook_id, hook_id, method, status, http_status,
      reason, summary, request_json, response_json, triggered_targets_json, logs_json, duration_ms, received_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.deliveryId,
    entry.webhookId,
    entry.hookId,
    entry.method,
    entry.status,
    entry.httpStatus,
    entry.reason ?? null,
    entry.summary ?? null,
    entry.request ? JSON.stringify(entry.request) : null,
    entry.response ? JSON.stringify(entry.response) : null,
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
        ORDER BY received_at DESC, delivery_id DESC
        LIMIT ?
      )
  `).run(entry.webhookId, entry.webhookId, MAX_DELIVERIES_PER_WEBHOOK)
}

function mapDeliveryRow(row: DbWebhookDeliveryRow): WebhookDeliveryRecord {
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

function parseDeliveryCursor(cursor: string | undefined): { receivedAt: string; deliveryId: string } | null {
  if (!cursor) return null
  const sep = cursor.indexOf('|')
  if (sep <= 0 || sep >= cursor.length - 1) return null
  return { receivedAt: cursor.slice(0, sep), deliveryId: cursor.slice(sep + 1) }
}

export function listWebhookDeliveriesPage(
  webhookId: string,
  opts?: { limit?: number; cursor?: string },
): WebhookDeliveriesPage {
  const capped = Math.max(1, Math.min(opts?.limit ?? 30, 100))
  const parsedCursor = parseDeliveryCursor(opts?.cursor)
  const rows = (
    parsedCursor
      ? getDb()
          .prepare(`
            SELECT * FROM webhook_deliveries
            WHERE webhook_id = ?
              AND (received_at < ? OR (received_at = ? AND delivery_id < ?))
            ORDER BY received_at DESC, delivery_id DESC
            LIMIT ?
          `)
          .all(webhookId, parsedCursor.receivedAt, parsedCursor.receivedAt, parsedCursor.deliveryId, capped + 1)
      : getDb()
          .prepare(`
            SELECT * FROM webhook_deliveries
            WHERE webhook_id = ?
            ORDER BY received_at DESC, delivery_id DESC
            LIMIT ?
          `)
          .all(webhookId, capped + 1)
  ) as DbWebhookDeliveryRow[]

  const hasMore = rows.length > capped
  const pageRows = hasMore ? rows.slice(0, capped) : rows
  const items = pageRows.map(mapDeliveryRow)
  const last = items[items.length - 1]
  return {
    items,
    nextCursor: hasMore && last ? `${last.receivedAt}|${last.deliveryId}` : null,
    hasMore,
  }
}

export function listWebhookDeliveries(webhookId: string, limit = 20): WebhookDeliveryRecord[] {
  const capped = Math.max(1, Math.min(limit, MAX_DELIVERIES_PER_WEBHOOK))
  const rows = getDb()
    .prepare(`
      SELECT * FROM webhook_deliveries
      WHERE webhook_id = ?
      ORDER BY received_at DESC, delivery_id DESC
      LIMIT ?
    `)
    .all(webhookId, capped) as DbWebhookDeliveryRow[]

  return rows.map(mapDeliveryRow)
}
