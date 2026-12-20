import { join } from 'node:path'
import type Database from 'better-sqlite3'
import type {
  CreateWebhookRequest,
  UpdateWebhookRequest,
  Webhook,
  WebhookDeliveriesPage,
  WebhookDeliveryRecord,
  WebhookSessionBinding,
} from '@superone/shared/agent-types'
import { createWebhookStore, ensureWebhooksTables, type WebhookStore } from '@superone/runtime/webhooks'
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

const stores = new WeakMap<Database.Database, WebhookStore>()

export function isWebhookSessionActive(sessionId: string): boolean {
  const row = getDb()
    .prepare('SELECT is_settled FROM sessions WHERE id = ?')
    .get(sessionId) as { is_settled: number | null } | undefined
  return Boolean(row && row.is_settled !== 1)
}

function getStore(): WebhookStore {
  const db = getDb()
  let store = stores.get(db)
  if (!store) {
    store = createWebhookStore(db, {
      resolveProjectPath: (projectId) => {
        const row = db.prepare('SELECT path FROM projects WHERE id = ?').get(projectId) as { path: string } | undefined
        return row?.path ?? null
      },
      webhooksDir: join(superoneHome(), 'webhooks'),
      restrictHostDirectory: false,
      isSessionActive: isWebhookSessionActive,
      onDeleteSecret: (id, name) => deleteWebhookSecret(id, name),
      onDeleteAllSecrets: (id) => deleteAllWebhookSecretsForWebhook(id),
    })
    stores.set(db, store)
  }
  return store
}

export function ensureWebhookStorageSchema(db: Database.Database): void {
  ensureWebhooksTables(db)
}

export function listWebhooks(): Webhook[] {
  return getStore().list()
}

export function getWebhook(id: string): Webhook | undefined {
  return getStore().get(id)
}

export function findWebhookByHookId(hookId: string): Webhook | undefined {
  return getStore().findByHookId(hookId)
}

export function listEnabledWebhookHookIds(): string[] {
  return getStore().listEnabledHookIds()
}

export function listWebhooksForAutomation(automationId: string): Webhook[] {
  return getStore().listForAutomation(automationId)
}

export function scaffoldHostWebhook(name: string, enabled = true): Webhook {
  return getStore().scaffoldHostWebhook(name, enabled)
}

export function createWebhook(data: CreateWebhookRequest): Webhook {
  return getStore().create(data)
}

export function updateWebhook(id: string, data: UpdateWebhookRequest): Webhook | undefined {
  return getStore().update(id, data)
}

export function deleteWebhook(id: string): boolean {
  return getStore().delete(id)
}

export function pruneAutomationFromWebhookTargets(automationId: string): boolean {
  return getStore().pruneAutomationFromTargets(automationId)
}

export function recordWebhookDelivery(entry: WebhookDeliveryRecord): void {
  getStore().recordDelivery(entry)
}

export function listWebhookDeliveriesPage(
  webhookId: string,
  opts?: { limit?: number; cursor?: string },
): WebhookDeliveriesPage {
  return getStore().listDeliveriesPage(webhookId, opts)
}

export function listWebhookDeliveries(webhookId: string, limit = 20): WebhookDeliveryRecord[] {
  return getStore().listDeliveries(webhookId, limit)
}

export function getWebhookSessionBinding(webhookId: string, key: string): WebhookSessionBinding | undefined {
  return getStore().getSessionBinding(webhookId, key)
}

export function listWebhookSessionBindings(webhookId: string, prefix?: string): WebhookSessionBinding[] {
  return getStore().listSessionBindings(webhookId, prefix)
}

export function bindWebhookSession(
  webhookId: string,
  key: string,
  sessionId: string,
  environmentId?: string,
): { ok: true; binding: WebhookSessionBinding } | { ok: false; reason: string; existingSessionId?: string } {
  return getStore().bindSession(webhookId, key, sessionId, environmentId)
}

export function unbindWebhookSession(webhookId: string, key: string): boolean {
  return getStore().unbindSession(webhookId, key)
}

export function deleteWebhookSessionBindingsForSession(sessionId: string): number {
  return getStore().deleteSessionBindingsForSession(sessionId)
}

export function deleteWebhookSessionBindingsForSessions(sessionIds: readonly string[]): number {
  return getStore().deleteSessionBindingsForSessions(sessionIds)
}
