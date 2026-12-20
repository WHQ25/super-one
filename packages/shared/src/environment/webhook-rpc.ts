import type {
  CreateWebhookRequest,
  UpdateWebhookRequest,
  Webhook,
  WebhookDeliveriesPage,
  WebhookDetail,
  WebhookSessionBinding,
  WebhookTestRequest,
  WebhookTestResult,
} from '../webhook-types'

export interface WebhookListRequest {
  enabled?: boolean
  query?: string
}

export interface WebhookListResult {
  webhooks: Array<Webhook & { webhookUrl?: string | null }>
  relayConnected: boolean
}

export interface WebhookGetRequest {
  webhookId: string
}

export interface WebhookCreateResult {
  webhook: Webhook
}

export interface WebhookUpdateRequest extends UpdateWebhookRequest {
  webhookId: string
}

export interface WebhookUpdateResult {
  webhook: Webhook
}

export interface WebhookDeleteRequest {
  webhookId: string
}

export interface WebhookDeleteResult {
  ok: true
}

export interface WebhookSetSecretRequest {
  webhookId: string
  name: string
  value?: string
  generate?: boolean
}

export interface WebhookSetSecretResult {
  ok: true
  name: string
  value?: string
}

export interface WebhookDeleteSecretRequest {
  webhookId: string
  name: string
}

export interface WebhookDeleteSecretResult {
  ok: boolean
}

export interface WebhookListDeliveriesRequest {
  webhookId: string
  limit?: number
  cursor?: string
}

export interface WebhookListBindingsRequest {
  webhookId: string
  prefix?: string
}

export interface WebhookListBindingsResult {
  bindings: WebhookSessionBinding[]
}

export interface WebhookUnbindSessionRequest {
  webhookId: string
  key: string
}

export interface WebhookUnbindSessionResult {
  ok: true
  removed: boolean
}

export interface WebhookCallMethods {
  'webhook.list': { input: WebhookListRequest; result: WebhookListResult }
  'webhook.get': { input: WebhookGetRequest; result: WebhookDetail }
  'webhook.create': { input: CreateWebhookRequest; result: WebhookCreateResult }
  'webhook.update': { input: WebhookUpdateRequest; result: WebhookUpdateResult }
  'webhook.delete': { input: WebhookDeleteRequest; result: WebhookDeleteResult }
  'webhook.setSecret': { input: WebhookSetSecretRequest; result: WebhookSetSecretResult }
  'webhook.deleteSecret': { input: WebhookDeleteSecretRequest; result: WebhookDeleteSecretResult }
  'webhook.listDeliveries': { input: WebhookListDeliveriesRequest; result: WebhookDeliveriesPage }
  'webhook.test': { input: WebhookTestRequest; result: WebhookTestResult }
  'webhook.listBindings': { input: WebhookListBindingsRequest; result: WebhookListBindingsResult }
  'webhook.unbindSession': { input: WebhookUnbindSessionRequest; result: WebhookUnbindSessionResult }
}

export type WebhookCallMethod = keyof WebhookCallMethods

export const WEBHOOK_CALL_METHODS: ReadonlySet<string> = new Set([
  'webhook.list',
  'webhook.get',
  'webhook.create',
  'webhook.update',
  'webhook.delete',
  'webhook.setSecret',
  'webhook.deleteSecret',
  'webhook.listDeliveries',
  'webhook.test',
  'webhook.listBindings',
  'webhook.unbindSession',
])
