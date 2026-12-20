export type WebhookMethod = 'POST' | 'GET' | 'PUT' | 'PATCH' | 'DELETE'

export type WebhookTargetConcurrency = 'skip' | 'queue-latest'

export type WebhookSessionConcurrency = 'queue' | 'skip' | 'queue-latest'

export interface WebhookSessionBinding {
  key: string
  sessionId: string
  environmentId?: string
  createdAt: string
  updatedAt: string
}

export type WebhookVerifierPreset =
  | 'none'
  | 'github'
  | 'stripe'
  | 'slack'
  | 'shopify'
  | 'linear'
  | 'standard-webhook'
  | 'bearer'
  | 'header-token'
  | 'hmac-sha256'
  | 'custom'

export interface WebhookVerifierConfig {
  preset: WebhookVerifierPreset
  secretName?: string
  headerName?: string
  prefix?: string
  encoding?: 'hex' | 'base64'
  toleranceSeconds?: number
}

export interface WebhookTarget {
  key: string
  automationId: string
  environmentId?: string
  concurrency?: WebhookTargetConcurrency
}

/** Linked source directory. File edits remain drafts until saved or explicitly redeployed. */
export interface WebhookSource {
  /** Set when the directory is linked from a project checkout. */
  projectId?: string
  /** Project-relative path, or an absolute host directory when projectId is absent. */
  path: string
  directory: string
  handlerFile: string
  verifierFile?: string
  status: 'ok' | 'missing'
  reason?: string
}

export interface Webhook {
  id: string
  hookId: string
  name: string
  description?: string
  enabled: boolean
  methods: WebhookMethod[]
  /** Deployed handler source. */
  script: string
  verifier?: WebhookVerifierConfig
  /** Deployed verifier source. */
  verifierScript?: string
  draftScript?: string
  draftVerifierScript?: string
  secretNames: string[]
  targets: WebhookTarget[]
  timeoutMs: number
  cooldownSeconds: number
  source?: WebhookSource
  createdAt: string
  updatedAt: string
}

export interface CreateWebhookRequest {
  /** Host scaffold passes the folder id so the row and directory match. */
  id?: string
  /** Existing directory containing a handler file. */
  directory?: string
  /** Project that owns the directory. Omit for a host-owned folder. */
  projectId?: string
  /** Path relative to that project's checkout. Required with projectId. */
  relativePath?: string
  name?: string
  description?: string
  methods?: WebhookMethod[]
  script?: string
  verifier?: WebhookVerifierConfig
  verifierScript?: string
  secretNames?: string[]
  targets?: WebhookTarget[]
  timeoutMs?: number
  cooldownSeconds?: number
  enabled?: boolean
  hookId?: string
  /** Host scaffold only. The UI creates a folder under the SuperOne home. */
  scaffoldName?: string
}

export interface UpdateWebhookRequest {
  name?: string
  description?: string
  methods?: WebhookMethod[]
  script?: string
  verifier?: WebhookVerifierConfig
  verifierScript?: string
  secretNames?: string[]
  targets?: WebhookTarget[]
  timeoutMs?: number
  cooldownSeconds?: number
  enabled?: boolean
  rotateHookId?: boolean
  /** Move the link to another directory that already contains a handler. */
  directory?: string
  projectId?: string | null
  relativePath?: string | null
}

export interface WebhookDeliveryTargetResult {
  kind?: 'automation' | 'session'
  automationId: string
  targetKey?: string
  environmentId?: string
  sessionKey?: string
  status: 'started' | 'queued' | 'skipped' | 'error' | 'simulated'
  reason?: string
  sessionId?: string
}

export type WebhookDeliveryStatus =
  | 'ok'
  | 'triggered'
  | 'ignored'
  | 'rejected'
  | 'deduplicated'
  | 'throttled'
  | 'error'

export interface WebhookDeliveryRequest {
  method: string
  path: string
  query?: Record<string, string>
  headers?: Record<string, string>
  body?: string
}

export interface WebhookDeliveryResponse {
  status: number
  headers?: Record<string, string>
  body?: string
}

export interface WebhookDeliveryRecord {
  deliveryId: string
  webhookId: string
  hookId: string
  method: string
  status: WebhookDeliveryStatus
  httpStatus: number
  reason?: string
  summary?: string
  request?: WebhookDeliveryRequest
  response?: WebhookDeliveryResponse
  triggeredTargets?: WebhookDeliveryTargetResult[]
  logs?: string[]
  durationMs: number
  receivedAt: string
}

export interface WebhookDeliveriesPage {
  items: WebhookDeliveryRecord[]
  nextCursor: string | null
  hasMore: boolean
}

export type WebhookUrlStatus =
  | 'ready'
  | 'relay_offline'
  | 'remote_unconfigured'
  | 'relay_unconfigured'
  | 'relay_unsupported'
  | 'mint_failed'

export interface WebhookDetail {
  webhook: Webhook
  webhookUrl: string | null
  relayConnected: boolean
  webhookUrlStatus?: WebhookUrlStatus
  webhookUrlError?: string
  secretNames: string[]
  secrets?: Record<string, string>
  secretStatus?: Record<string, 'configured' | 'missing'>
  bindings?: WebhookSessionBinding[]
  recentDeliveries: WebhookDeliveryRecord[]
}

export interface WebhookTestRequest {
  webhookId?: string
  script?: string
  verifier?: WebhookVerifierConfig
  verifierScript?: string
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
    kind?: 'automation' | 'session'
    automationId: string
    targetKey?: string
    environmentId?: string
    sessionKey?: string
    sessionId?: string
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
  environmentId?: string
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
  sourcePath?: string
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
