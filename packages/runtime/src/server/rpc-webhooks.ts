import { OPERATION_SCOPES } from '@superone/shared/environment'
import type {
  CreateWebhookRequest,
  UpdateWebhookRequest,
  WebhookTestRequest,
} from '@superone/shared/agent-types'
import { generateWebhookSecret, isValidWebhookSecretName } from '../webhooks/relay-client'
import type { NodeWebhookService } from '../webhooks/node-service'
import type { WebhookSecretStore } from '../webhooks/secret-store'
import type { WebhookStore } from '../webhooks/store'
import type { WebhookSendToSessionInput } from '../webhooks/types'
import type { AuthenticatedClient } from './auth-service'
import type { RpcResult } from './rpc-context'
import { asRecord, mapThrown, requireScopes } from './rpc-helpers'

export interface WebhookRpcContext {
  client: AuthenticatedClient
  webhooks: WebhookStore
  webhookSecrets: WebhookSecretStore
  webhookService: NodeWebhookService
}

export interface WebhookDispatchTargetContext {
  client: AuthenticatedClient
  sendToSession: (input: WebhookSendToSessionInput) => Promise<{
    status: 'started' | 'queued' | 'skipped' | 'error'
    reason?: string
    sessionId?: string
  }>
  isSessionActive: (sessionId: string) => boolean
}

function webhookIdFrom(payload: Record<string, unknown>): string {
  return String(payload.webhookId ?? payload.id ?? '').trim()
}

export function handleWebhookList(payload: unknown, ctx: WebhookRpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  let items = ctx.webhooks.list()
  if (typeof p.enabled === 'boolean') {
    items = items.filter((w) => w.enabled === p.enabled)
  }
  if (typeof p.query === 'string' && p.query.trim()) {
    const needle = p.query.trim().toLowerCase()
    items = items.filter(
      (w) => w.name.toLowerCase().includes(needle) || (w.description ?? '').toLowerCase().includes(needle),
    )
  }
  return {
    result: {
      webhooks: items.map((w) => ({
        ...w,
        webhookUrl: ctx.webhookService.getWebhookUrl(w.hookId),
      })),
      relayConnected: ctx.webhookService.isRelayConnected(),
    },
  }
}

export async function handleWebhookGet(payload: unknown, ctx: WebhookRpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const id = webhookIdFrom(asRecord(payload))
  if (!id) return { error: { code: 'invalid_argument', message: 'webhookId is required' } }
  try {
    const detail = await ctx.webhookService.getWebhookDetail(id)
    if (!detail) return { error: { code: 'not_found', message: `webhook not found: ${id}` } }
    return { result: detail }
  } catch (err) {
    return mapThrown(err)
  }
}

export async function handleWebhookCreate(payload: unknown, ctx: WebhookRpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload) as unknown as CreateWebhookRequest
  try {
    const created = typeof p.scaffoldName === 'string' && p.scaffoldName.trim()
      ? ctx.webhooks.scaffoldHostWebhook(p.scaffoldName, p.enabled !== false, p.script, p)
      : ctx.webhooks.create(p)
    void ctx.webhookService.syncRelayRoutes().catch(() => {})
    return { result: { webhook: created } }
  } catch (err) {
    return mapThrown(err)
  }
}

export async function handleWebhookUpdate(payload: unknown, ctx: WebhookRpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const id = webhookIdFrom(p)
  if (!id) return { error: { code: 'invalid_argument', message: 'webhookId is required' } }
  try {
    const updated = ctx.webhooks.update(id, p as unknown as UpdateWebhookRequest)
    if (!updated) return { error: { code: 'not_found', message: `webhook not found: ${id}` } }
    void ctx.webhookService.syncRelayRoutes().catch(() => {})
    return { result: { webhook: updated } }
  } catch (err) {
    return mapThrown(err)
  }
}

export async function handleWebhookDelete(payload: unknown, ctx: WebhookRpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const id = webhookIdFrom(asRecord(payload))
  if (!id) return { error: { code: 'invalid_argument', message: 'webhookId is required' } }
  try {
    const ok = ctx.webhooks.delete(id)
    if (!ok) return { error: { code: 'not_found', message: `webhook not found: ${id}` } }
    void ctx.webhookService.syncRelayRoutes().catch(() => {})
    return { result: { ok: true as const } }
  } catch (err) {
    return mapThrown(err)
  }
}

export function handleWebhookSetSecret(payload: unknown, ctx: WebhookRpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const id = webhookIdFrom(p)
  if (!id) return { error: { code: 'invalid_argument', message: 'webhookId is required' } }
  const webhook = ctx.webhooks.get(id)
  if (!webhook) return { error: { code: 'not_found', message: `webhook not found: ${id}` } }
  const name = typeof p.name === 'string' ? p.name.trim() : ''
  if (!isValidWebhookSecretName(name)) {
    return { error: { code: 'invalid_argument', message: 'Secret name must use UPPER_SNAKE_CASE (e.g. GITHUB_SECRET)' } }
  }
  const generate = p.generate === true
  const value = generate ? generateWebhookSecret() : (typeof p.value === 'string' ? p.value : '')
  if (!value.trim()) {
    return { error: { code: 'invalid_argument', message: 'Secret value must be non-empty' } }
  }
  try {
    ctx.webhookSecrets.set(id, name, value)
    if (!webhook.secretNames.includes(name)) {
      ctx.webhooks.update(id, { secretNames: [...webhook.secretNames, name] })
    }
    return { result: { ok: true as const, name, ...(generate ? { value } : {}) } }
  } catch (err) {
    return mapThrown(err)
  }
}

export function handleWebhookDeleteSecret(payload: unknown, ctx: WebhookRpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const id = webhookIdFrom(p)
  if (!id) return { error: { code: 'invalid_argument', message: 'webhookId is required' } }
  if (!ctx.webhooks.get(id)) return { error: { code: 'not_found', message: `webhook not found: ${id}` } }
  const name = typeof p.name === 'string' ? p.name.trim() : ''
  if (!name) return { error: { code: 'invalid_argument', message: 'name is required' } }
  try {
    return { result: { ok: ctx.webhookSecrets.delete(id, name) } }
  } catch (err) {
    return mapThrown(err)
  }
}

export function handleWebhookListDeliveries(payload: unknown, ctx: WebhookRpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  const id = webhookIdFrom(p)
  if (!id) return { error: { code: 'invalid_argument', message: 'webhookId is required' } }
  if (!ctx.webhooks.get(id)) return { error: { code: 'not_found', message: `webhook not found: ${id}` } }
  const limit = typeof p.limit === 'number' && Number.isFinite(p.limit) ? p.limit : undefined
  const cursor = typeof p.cursor === 'string' ? p.cursor : undefined
  return { result: ctx.webhooks.listDeliveriesPage(id, { limit, cursor }) }
}

export async function handleWebhookTest(payload: unknown, ctx: WebhookRpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  try {
    const result = await ctx.webhookService.testWebhook(asRecord(payload) as unknown as WebhookTestRequest)
    return { result }
  } catch (err) {
    return mapThrown(err)
  }
}

export function handleWebhookListBindings(payload: unknown, ctx: WebhookRpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  const id = webhookIdFrom(p)
  if (!id) return { error: { code: 'invalid_argument', message: 'webhookId is required' } }
  if (!ctx.webhooks.get(id)) return { error: { code: 'not_found', message: `webhook not found: ${id}` } }
  const prefix = typeof p.prefix === 'string' ? p.prefix : undefined
  return { result: { bindings: ctx.webhooks.listSessionBindings(id, prefix) } }
}

export function handleWebhookUnbindSession(payload: unknown, ctx: WebhookRpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const id = webhookIdFrom(p)
  if (!id) return { error: { code: 'invalid_argument', message: 'webhookId is required' } }
  if (!ctx.webhooks.get(id)) return { error: { code: 'not_found', message: `webhook not found: ${id}` } }
  const key = typeof p.key === 'string' ? p.key.trim() : ''
  if (!key) return { error: { code: 'invalid_argument', message: 'key is required' } }
  return { result: { ok: true as const, removed: ctx.webhooks.unbindSession(id, key) } }
}

export async function handleWebhookSendToSession(
  payload: unknown,
  ctx: WebhookDispatchTargetContext,
): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '').trim()
  const webhookId = String(p.webhookId ?? '').trim()
  const deliveryId = String(p.deliveryId ?? '').trim()
  if (!sessionId || !webhookId || !deliveryId) {
    return { error: { code: 'invalid_argument', message: 'sessionId, webhookId, and deliveryId are required' } }
  }
  try {
    const input: WebhookSendToSessionInput = {
      sessionId,
      webhookId,
      webhookName: typeof p.webhookName === 'string' && p.webhookName.trim() ? p.webhookName.trim() : 'Webhook',
      deliveryId,
      hookId: typeof p.hookId === 'string' ? p.hookId : '',
      receivedAt: typeof p.receivedAt === 'string' && p.receivedAt ? p.receivedAt : new Date().toISOString(),
      ...(typeof p.sessionKey === 'string' && p.sessionKey ? { sessionKey: p.sessionKey } : {}),
      ...(typeof p.prompt === 'string' ? { prompt: p.prompt.slice(0, 32_768) } : {}),
      ...(typeof p.summary === 'string' && p.summary ? { summary: p.summary } : {}),
      ...(p.payload !== undefined ? { payload: p.payload } : {}),
      ...(typeof p.dedupKey === 'string' && p.dedupKey ? { dedupKey: p.dedupKey } : {}),
      ...(p.concurrency === 'queue' || p.concurrency === 'skip' || p.concurrency === 'queue-latest'
        ? { concurrency: p.concurrency }
        : {}),
    }
    const result = await ctx.sendToSession(input)
    return { result }
  } catch (err) {
    return mapThrown(err)
  }
}

export function handleWebhookIsSessionActive(
  payload: unknown,
  ctx: WebhookDispatchTargetContext,
): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '').trim()
  if (!sessionId) return { error: { code: 'invalid_argument', message: 'sessionId is required' } }
  return { result: { active: ctx.isSessionActive(sessionId) } }
}

const WEBHOOK_DISPATCH_HANDLERS: Readonly<Record<string, (payload: unknown, ctx: WebhookDispatchTargetContext) => RpcResult | Promise<RpcResult>>> = {
  'webhook.sendToSession': (payload, ctx) => handleWebhookSendToSession(payload, ctx),
  'webhook.isSessionActive': (payload, ctx) => handleWebhookIsSessionActive(payload, ctx),
}

export const WEBHOOK_DISPATCH_RPC_METHODS: ReadonlySet<string> = new Set(Object.keys(WEBHOOK_DISPATCH_HANDLERS))

export function dispatchWebhookDispatchRpc(
  method: string,
  payload: unknown,
  ctx: WebhookDispatchTargetContext,
): RpcResult | Promise<RpcResult> | null {
  const handler = Object.hasOwn(WEBHOOK_DISPATCH_HANDLERS, method) ? WEBHOOK_DISPATCH_HANDLERS[method] : undefined
  return handler ? handler(payload, ctx) : null
}

const WEBHOOK_HANDLERS: Readonly<Record<string, (payload: unknown, ctx: WebhookRpcContext) => RpcResult | Promise<RpcResult>>> = {
  'webhook.list': (payload, ctx) => handleWebhookList(payload, ctx),
  'webhook.get': (payload, ctx) => handleWebhookGet(payload, ctx),
  'webhook.create': (payload, ctx) => handleWebhookCreate(payload, ctx),
  'webhook.update': (payload, ctx) => handleWebhookUpdate(payload, ctx),
  'webhook.delete': (payload, ctx) => handleWebhookDelete(payload, ctx),
  'webhook.setSecret': (payload, ctx) => handleWebhookSetSecret(payload, ctx),
  'webhook.deleteSecret': (payload, ctx) => handleWebhookDeleteSecret(payload, ctx),
  'webhook.listDeliveries': (payload, ctx) => handleWebhookListDeliveries(payload, ctx),
  'webhook.test': (payload, ctx) => handleWebhookTest(payload, ctx),
  'webhook.listBindings': (payload, ctx) => handleWebhookListBindings(payload, ctx),
  'webhook.unbindSession': (payload, ctx) => handleWebhookUnbindSession(payload, ctx),
  'webhook.sendToSession': (payload, ctx) => handleWebhookSendToSession(payload, {
    client: ctx.client,
    sendToSession: (input) => ctx.webhookService.sendToSessionLocal(input),
    isSessionActive: (sessionId) => ctx.webhookService.isSessionActiveLocal(sessionId),
  }),
  'webhook.isSessionActive': (payload, ctx) => handleWebhookIsSessionActive(payload, {
    client: ctx.client,
    sendToSession: (input) => ctx.webhookService.sendToSessionLocal(input),
    isSessionActive: (sessionId) => ctx.webhookService.isSessionActiveLocal(sessionId),
  }),
}

export const WEBHOOK_RPC_METHODS: ReadonlySet<string> = new Set(Object.keys(WEBHOOK_HANDLERS))

export function dispatchWebhookRpc(
  method: string,
  payload: unknown,
  ctx: WebhookRpcContext,
): RpcResult | Promise<RpcResult> | null {
  const handler = Object.hasOwn(WEBHOOK_HANDLERS, method) ? WEBHOOK_HANDLERS[method] : undefined
  return handler ? handler(payload, ctx) : null
}
