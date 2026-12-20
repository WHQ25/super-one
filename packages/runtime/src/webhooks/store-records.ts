import type {
  WebhookDeliveriesPage,
  WebhookDeliveryRecord,
  WebhookSessionBinding,
} from '@superone/shared/agent-types'
import {
  mapBindingRow,
  mapDeliveryRow,
  parseDeliveryCursor,
  type DbWebhookDeliveryRow,
  type DbWebhookSessionBindingRow,
  type WebhookSqliteDb,
} from './store-schema'

const MAX_DELIVERIES_PER_WEBHOOK = 500

export function createWebhookRecordsStore(
  db: WebhookSqliteDb,
  inTx: <R>(fn: () => R) => R,
  isSessionActive?: (sessionId: string) => boolean,
) {
  const recordDelivery = (entry: WebhookDeliveryRecord): void => {
    inTx(() => {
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
    })
  }

  const listDeliveriesPage = (
    webhookId: string,
    opts?: { limit?: number; cursor?: string },
  ): WebhookDeliveriesPage => {
    const capped = Math.max(1, Math.min(opts?.limit ?? 30, 100))
    const parsedCursor = parseDeliveryCursor(opts?.cursor)
    const rows = (
      parsedCursor
        ? db
            .prepare(`
              SELECT * FROM webhook_deliveries
              WHERE webhook_id = ?
                AND (received_at < ? OR (received_at = ? AND delivery_id < ?))
              ORDER BY received_at DESC, delivery_id DESC
              LIMIT ?
            `)
            .all(webhookId, parsedCursor.receivedAt, parsedCursor.receivedAt, parsedCursor.deliveryId, capped + 1)
        : db
            .prepare(`
              SELECT * FROM webhook_deliveries
              WHERE webhook_id = ?
              ORDER BY received_at DESC, delivery_id DESC
              LIMIT ?
            `)
            .all(webhookId, capped + 1)
    ) as DbWebhookDeliveryRow[]

    const hasMore = rows.length > capped
    const slice = hasMore ? rows.slice(0, capped) : rows
    const last = slice[slice.length - 1]
    return {
      items: slice.map(mapDeliveryRow),
      nextCursor: hasMore && last ? `${last.received_at}|${last.delivery_id}` : null,
      hasMore,
    }
  }

  const listDeliveries = (webhookId: string, limit = 20): WebhookDeliveryRecord[] => {
    const capped = Math.max(1, Math.min(limit, 100))
    const rows = db
      .prepare(`
        SELECT * FROM webhook_deliveries
        WHERE webhook_id = ?
        ORDER BY received_at DESC, delivery_id DESC
        LIMIT ?
      `)
      .all(webhookId, capped) as DbWebhookDeliveryRow[]
    return rows.map(mapDeliveryRow)
  }

  const getSessionBinding = (webhookId: string, key: string): WebhookSessionBinding | undefined => {
    const cleanKey = key.trim()
    if (!cleanKey) return undefined
    const row = db
      .prepare('SELECT * FROM webhook_session_bindings WHERE webhook_id = ? AND binding_key = ?')
      .get(webhookId, cleanKey) as DbWebhookSessionBindingRow | undefined
    return row ? mapBindingRow(row) : undefined
  }

  const listSessionBindings = (webhookId: string, prefix?: string): WebhookSessionBinding[] => {
    const rows = (
      prefix
        ? db
            .prepare(`
              SELECT * FROM webhook_session_bindings
              WHERE webhook_id = ? AND instr(binding_key, ?) = 1
              ORDER BY updated_at DESC, binding_key ASC
            `)
            .all(webhookId, prefix)
        : db
            .prepare(`
              SELECT * FROM webhook_session_bindings
              WHERE webhook_id = ?
              ORDER BY updated_at DESC, binding_key ASC
            `)
            .all(webhookId)
    ) as DbWebhookSessionBindingRow[]
    return rows.map(mapBindingRow)
  }

  const bindSession = (
    webhookId: string,
    key: string,
    sessionId: string,
    environmentId?: string,
  ): { ok: true; binding: WebhookSessionBinding } | { ok: false; reason: string; existingSessionId?: string } => {
    const cleanKey = key.trim()
    const cleanSessionId = sessionId.trim()
    const cleanEnvId = environmentId?.trim() || undefined
    if (!cleanKey || !cleanSessionId) return { ok: false, reason: 'invalid_binding' }
    if (!cleanEnvId && isSessionActive && !isSessionActive(cleanSessionId)) {
      return { ok: false, reason: 'session_not_found' }
    }
    return inTx(() => {
      const now = new Date().toISOString()
      const existing = db
        .prepare('SELECT * FROM webhook_session_bindings WHERE webhook_id = ? AND binding_key = ?')
        .get(webhookId, cleanKey) as DbWebhookSessionBindingRow | undefined
      if (existing) {
        if (existing.session_id === cleanSessionId && (existing.environment_id ?? undefined) === cleanEnvId) {
          db.prepare('UPDATE webhook_session_bindings SET updated_at = ? WHERE webhook_id = ? AND binding_key = ?')
            .run(now, webhookId, cleanKey)
          return { ok: true as const, binding: { ...mapBindingRow(existing), updatedAt: now } }
        }
        const existingActive = existing.environment_id
          ? true
          : isSessionActive
            ? isSessionActive(existing.session_id)
            : true
        if (existingActive) {
          return { ok: false as const, reason: 'already_bound', existingSessionId: existing.session_id }
        }
        db.prepare(`
          UPDATE webhook_session_bindings
          SET session_id = ?, environment_id = ?, created_at = ?, updated_at = ?
          WHERE webhook_id = ? AND binding_key = ?
        `).run(cleanSessionId, cleanEnvId ?? null, now, now, webhookId, cleanKey)
        return {
          ok: true as const,
          binding: {
            key: cleanKey,
            sessionId: cleanSessionId,
            ...(cleanEnvId ? { environmentId: cleanEnvId } : {}),
            createdAt: now,
            updatedAt: now,
          },
        }
      }
      db.prepare(`
        INSERT INTO webhook_session_bindings (webhook_id, binding_key, session_id, environment_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(webhookId, cleanKey, cleanSessionId, cleanEnvId ?? null, now, now)
      return {
        ok: true as const,
        binding: {
          key: cleanKey,
          sessionId: cleanSessionId,
          ...(cleanEnvId ? { environmentId: cleanEnvId } : {}),
          createdAt: now,
          updatedAt: now,
        },
      }
    })
  }

  const unbindSession = (webhookId: string, key: string): boolean => {
    const cleanKey = key.trim()
    if (!cleanKey) return false
    return db
      .prepare('DELETE FROM webhook_session_bindings WHERE webhook_id = ? AND binding_key = ?')
      .run(webhookId, cleanKey).changes > 0
  }

  const deleteSessionBindingsForSession = (sessionId: string): number =>
    db.prepare('DELETE FROM webhook_session_bindings WHERE session_id = ? AND environment_id IS NULL').run(sessionId).changes

  const deleteSessionBindingsForSessions = (sessionIds: readonly string[]): number => {
    if (sessionIds.length === 0) return 0
    return inTx(() => {
      let total = 0
      for (let i = 0; i < sessionIds.length; i += 500) {
        const chunk = sessionIds.slice(i, i + 500)
        const placeholders = chunk.map(() => '?').join(',')
        total += db
          .prepare(`DELETE FROM webhook_session_bindings WHERE environment_id IS NULL AND session_id IN (${placeholders})`)
          .run(...chunk).changes
      }
      return total
    })
  }

  return {
    recordDelivery,
    listDeliveries,
    listDeliveriesPage,
    getSessionBinding,
    listSessionBindings,
    bindSession,
    unbindSession,
    deleteSessionBindingsForSession,
    deleteSessionBindingsForSessions,
  }
}
