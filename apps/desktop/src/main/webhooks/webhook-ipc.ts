import { ipcMain } from 'electron'
import {
  AgentIpcChannels,
  type CreateWebhookRequest,
  type UpdateWebhookRequest,
  type WebhookTestRequest,
} from '@superone/shared/agent-types'
import { generateWebhookSecret, isValidWebhookSecretName } from '@superone/runtime/webhooks'
import {
  createWebhook,
  deleteWebhook,
  deleteWebhookSecret,
  getWebhook,
  listWebhookDeliveriesPage,
  listWebhooks,
  scaffoldHostWebhook,
  setWebhookSecret,
  updateWebhook,
} from '../db/db-webhooks'
import { getWebhookService, notifyWebhooksChanged, syncWebhookRoutes } from './webhook-service'

export function registerWebhookIpc(): void {
  ipcMain.handle(AgentIpcChannels.WEBHOOKS_LIST, () => {
    return listWebhooks()
  })

  ipcMain.handle(AgentIpcChannels.WEBHOOKS_GET, async (_e, id: string) => {
    const service = getWebhookService()
    if (!service) return null
    return service.getWebhookDetail(id)
  })

  ipcMain.handle(AgentIpcChannels.WEBHOOKS_CREATE, async (_e, data: CreateWebhookRequest) => {
    const created = data.scaffoldName?.trim()
      ? scaffoldHostWebhook(data.scaffoldName, data.enabled !== false)
      : createWebhook(data)
    notifyWebhooksChanged(created.id)
    void syncWebhookRoutes()
    return created
  })

  ipcMain.handle(AgentIpcChannels.WEBHOOKS_UPDATE, async (_e, id: string, data: UpdateWebhookRequest) => {
    const updated = updateWebhook(id, data)
    if (updated) {
      notifyWebhooksChanged(updated.id)
      void syncWebhookRoutes()
    }
    return updated
  })

  ipcMain.handle(AgentIpcChannels.WEBHOOKS_DELETE, async (_e, id: string) => {
    const ok = deleteWebhook(id)
    if (ok) {
      notifyWebhooksChanged(id)
      void syncWebhookRoutes()
    }
    return ok
  })

  ipcMain.handle(
    AgentIpcChannels.WEBHOOKS_SET_SECRET,
    async (_e, webhookId: string, name: string, value?: string, generate?: boolean) => {
      const webhook = getWebhook(webhookId)
      if (!webhook) throw new Error('Webhook not found')
      const cleanName = typeof name === 'string' ? name.trim() : ''
      if (!isValidWebhookSecretName(cleanName)) {
        throw new Error('Secret name must use UPPER_SNAKE_CASE (e.g. GITHUB_SECRET)')
      }
      const nextValue = generate ? generateWebhookSecret() : (typeof value === 'string' ? value : '')
      if (!nextValue.trim()) {
        throw new Error('Secret value must be non-empty')
      }
      if (!webhook.secretNames.includes(cleanName)) {
        updateWebhook(webhookId, { secretNames: [...webhook.secretNames, cleanName] })
      }
      setWebhookSecret(webhookId, cleanName, nextValue)
      notifyWebhooksChanged(webhookId)
      return { ok: true, name: cleanName, value: nextValue }
    },
  )

  ipcMain.handle(AgentIpcChannels.WEBHOOKS_DELETE_SECRET, async (_e, webhookId: string, name: string) => {
    const webhook = getWebhook(webhookId)
    if (!webhook) return false
    const cleanName = typeof name === 'string' ? name.trim() : ''
    const deleted = deleteWebhookSecret(webhookId, cleanName)
    notifyWebhooksChanged(webhookId)
    return deleted
  })

  ipcMain.handle(
    AgentIpcChannels.WEBHOOKS_LIST_DELIVERIES,
    (_e, webhookId: string, opts?: { limit?: number; cursor?: string }) => {
      return listWebhookDeliveriesPage(webhookId, opts)
    },
  )

  ipcMain.handle(AgentIpcChannels.WEBHOOKS_TEST, async (_e, input: WebhookTestRequest) => {
    const service = getWebhookService()
    if (!service) {
      return {
        ok: false,
        error: 'Webhook service unavailable',
        httpReply: { status: 500, body: JSON.stringify({ error: 'webhook_service_unavailable' }) },
        triggeredTargets: [],
        logs: [],
        durationMs: 0,
      }
    }
    return service.testWebhook(input)
  })
}
