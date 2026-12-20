import type {
  CreateWebhookRequest,
  UpdateWebhookRequest,
  Webhook,
  WebhookDeliveriesPage,
  WebhookDetail,
  WebhookTestRequest,
  WebhookTestResult,
} from '@superone/shared/agent-types'

const changedEvent = 'superone:connection-webhooks-changed'

export interface ConnectionWebhooksChangedDetail {
  connectionId: string
  deletedId?: string
}

function emitChanged(connectionId: string, deletedId?: string) {
  window.dispatchEvent(new CustomEvent<ConnectionWebhooksChangedDetail>(changedEvent, { detail: { connectionId, deletedId } }))
}

export function onConnectionWebhooksChanged(
  listener: (detail: ConnectionWebhooksChangedDetail) => void,
): () => void {
  const handler = (event: Event) => listener((event as CustomEvent<ConnectionWebhooksChangedDetail>).detail)
  window.addEventListener(changedEvent, handler)
  return () => window.removeEventListener(changedEvent, handler)
}

export async function fetchWebhooksForConnection(connectionId: string): Promise<{
  webhooks: Webhook[]
  unsupported?: boolean
  error?: string
}> {
  if (connectionId === 'local') {
    if (!window.app?.listWebhooks) return { webhooks: [] }
    try {
      const list = await window.app.listWebhooks()
      return { webhooks: Array.isArray(list) ? list : [] }
    } catch (err) {
      return { webhooks: [], error: err instanceof Error ? err.message : String(err) }
    }
  }
  if (!window.environment?.callWebhook) {
    return { webhooks: [], unsupported: true }
  }
  try {
    const res = await window.environment.callWebhook(connectionId, 'webhook.list', {})
    return { webhooks: Array.isArray(res?.webhooks) ? res.webhooks : [] }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const unsupported = /unsupported_method|unknown method|not supported/i.test(msg)
    return { webhooks: [], ...(unsupported ? { unsupported: true } : {}), error: msg }
  }
}

export async function listWebhooksForConnection(connectionId: string): Promise<Webhook[]> {
  const res = await fetchWebhooksForConnection(connectionId)
  return res.webhooks
}

export async function getWebhookForConnection(connectionId: string, webhookId: string): Promise<WebhookDetail | null> {
  if (connectionId === 'local') {
    return (await window.app?.getWebhook?.(webhookId).catch(() => null)) ?? null
  }
  if (!window.environment?.callWebhook) return null
  const detail = await window.environment.callWebhook(connectionId, 'webhook.get', { webhookId }).catch(() => null)
  if (!detail) return null
  return { ...detail, secrets: detail.secrets ?? {} }
}

export async function createWebhookForConnection(connectionId: string, data: CreateWebhookRequest): Promise<Webhook> {
  if (connectionId === 'local') {
    if (!window.app?.createWebhook) throw new Error('Webhook creation is unavailable.')
    return window.app.createWebhook(data)
  }
  if (!window.environment?.callWebhook) throw new Error('Remote webhook creation is unavailable.')
  const { webhook } = await window.environment.callWebhook(connectionId, 'webhook.create', data)
  emitChanged(connectionId)
  return webhook
}

export async function updateWebhookForConnection(
  connectionId: string,
  webhookId: string,
  data: UpdateWebhookRequest,
): Promise<Webhook | undefined> {
  if (connectionId === 'local') {
    if (!window.app?.updateWebhook) throw new Error('Webhook update is unavailable.')
    return window.app.updateWebhook(webhookId, data)
  }
  if (!window.environment?.callWebhook) throw new Error('Remote webhook update is unavailable.')
  const { webhook } = await window.environment.callWebhook(connectionId, 'webhook.update', { webhookId, ...data })
  emitChanged(connectionId)
  return webhook
}

export async function deleteWebhookForConnection(connectionId: string, webhookId: string): Promise<boolean> {
  if (connectionId === 'local') {
    if (!window.app?.deleteWebhook) throw new Error('Webhook deletion is unavailable.')
    return window.app.deleteWebhook(webhookId)
  }
  if (!window.environment?.callWebhook) throw new Error('Remote webhook deletion is unavailable.')
  const { ok } = await window.environment.callWebhook(connectionId, 'webhook.delete', { webhookId })
  emitChanged(connectionId, webhookId)
  return ok
}

export async function setWebhookSecretForConnection(
  connectionId: string,
  webhookId: string,
  name: string,
  value?: string,
  generate?: boolean,
): Promise<{ ok: boolean; name: string; value?: string }> {
  if (connectionId === 'local') {
    if (!window.app?.setWebhookSecret) throw new Error('Webhook secret storage is unavailable.')
    return window.app.setWebhookSecret(webhookId, name, value, generate)
  }
  if (!window.environment?.callWebhook) throw new Error('Remote webhook secret storage is unavailable.')
  const res = await window.environment.callWebhook(connectionId, 'webhook.setSecret', {
    webhookId,
    name,
    ...(value !== undefined ? { value } : {}),
    ...(generate ? { generate: true } : {}),
  })
  emitChanged(connectionId)
  return res
}

export async function deleteWebhookSecretForConnection(
  connectionId: string,
  webhookId: string,
  name: string,
): Promise<boolean> {
  if (connectionId === 'local') {
    if (!window.app?.deleteWebhookSecret) throw new Error('Webhook secret storage is unavailable.')
    return window.app.deleteWebhookSecret(webhookId, name)
  }
  if (!window.environment?.callWebhook) throw new Error('Remote webhook secret storage is unavailable.')
  const { ok } = await window.environment.callWebhook(connectionId, 'webhook.deleteSecret', { webhookId, name })
  emitChanged(connectionId)
  return ok
}

export async function listWebhookDeliveriesForConnection(
  connectionId: string,
  webhookId: string,
  opts?: { limit?: number; cursor?: string },
): Promise<WebhookDeliveriesPage> {
  if (connectionId === 'local') {
    if (!window.app?.listWebhookDeliveries) return { items: [], nextCursor: null, hasMore: false }
    return window.app.listWebhookDeliveries(webhookId, opts)
  }
  if (!window.environment?.callWebhook) return { items: [], nextCursor: null, hasMore: false }
  return window.environment.callWebhook(connectionId, 'webhook.listDeliveries', {
    webhookId,
    ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
    ...(opts?.cursor ? { cursor: opts.cursor } : {}),
  })
}

export async function testWebhookForConnection(
  connectionId: string,
  input: WebhookTestRequest,
): Promise<WebhookTestResult> {
  if (connectionId === 'local') {
    if (!window.app?.testWebhook) throw new Error('Webhook test runner is unavailable.')
    return window.app.testWebhook(input)
  }
  if (!window.environment?.callWebhook) throw new Error('Remote webhook test runner is unavailable.')
  return window.environment.callWebhook(connectionId, 'webhook.test', input)
}
