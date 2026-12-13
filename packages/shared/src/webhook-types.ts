export type WebhookMethod = 'POST' | 'GET' | 'PUT' | 'PATCH' | 'DELETE'

export type WebhookTargetConcurrency = 'skip' | 'queue-latest'

export interface WebhookTarget {
  key: string
  automationId: string
  concurrency?: WebhookTargetConcurrency
}

export interface Webhook {
  id: string
  hookId: string
  name: string
  description?: string
  enabled: boolean
  methods: WebhookMethod[]
  script: string
  secretNames: string[]
  targets: WebhookTarget[]
  timeoutMs: number
  cooldownSeconds: number
  createdAt: string
  updatedAt: string
}

export interface CreateWebhookRequest {
  name: string
  description?: string
  enabled?: boolean
  methods?: WebhookMethod[]
  script: string
  secretNames?: string[]
  targets?: WebhookTarget[]
  timeoutMs?: number
  cooldownSeconds?: number
  hookId?: string
}

export interface UpdateWebhookRequest {
  name?: string
  description?: string
  enabled?: boolean
  methods?: WebhookMethod[]
  script?: string
  secretNames?: string[]
  targets?: WebhookTarget[]
  timeoutMs?: number
  cooldownSeconds?: number
  rotateHookId?: boolean
}

export interface WebhookDeliveryTargetResult {
  automationId: string
  targetKey?: string
  status: 'started' | 'queued' | 'skipped' | 'error' | 'simulated'
  reason?: string
}

export type WebhookDeliveryStatus =
  | 'ok'
  | 'triggered'
  | 'ignored'
  | 'rejected'
  | 'deduplicated'
  | 'throttled'
  | 'error'

export interface WebhookDeliveryRecord {
  deliveryId: string
  webhookId: string
  hookId: string
  method: string
  status: WebhookDeliveryStatus
  httpStatus: number
  reason?: string
  summary?: string
  triggeredTargets?: WebhookDeliveryTargetResult[]
  logs?: string[]
  durationMs: number
  receivedAt: string
}

export interface WebhookDetail {
  webhook: Webhook
  webhookUrl: string | null
  relayConnected: boolean
  secretNames: string[]
  secrets: Record<string, string>
  recentDeliveries: WebhookDeliveryRecord[]
}

export interface WebhookTestRequest {
  webhookId?: string
  script?: string
  method?: WebhookMethod
  path?: string
  query?: Record<string, string>
  headers?: Record<string, string>
  body?: string
  testSecrets?: Record<string, string>
  targets?: WebhookTarget[]
  timeoutMs?: number
}

export interface WebhookTestResult {
  ok: boolean
  error?: string
  httpReply: {
    status: number
    headers?: Record<string, string>
    body?: string
  }
  triggeredTargets: Array<{
    automationId: string
    targetKey?: string
    summary?: string
    payload?: unknown
    dedupKey?: string
  }>
  logs: string[]
  durationMs: number
}

export type WebhookConfirmOperation = 'create' | 'update' | 'delete'

export interface WebhookConfirmTargetView {
  key: string
  automationId: string
  automationName?: string
  projectPath?: string
  concurrency?: WebhookTargetConcurrency
}

export interface WebhookConfirmItem {
  id?: string
  hookId?: string
  name: string
  description?: string
  enabled?: boolean
  methods?: WebhookMethod[]
  script?: string
  secretNames?: string[]
  targets?: WebhookConfirmTargetView[]
  webhookUrl?: string
  timeoutMs?: number
  cooldownSeconds?: number
}

export interface WebhookConfirmPayload {
  operation: WebhookConfirmOperation
  items: WebhookConfirmItem[]
  changes?: Array<{ field: string; from?: string; to?: string }>
}
