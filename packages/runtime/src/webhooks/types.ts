import type {
  WebhookDeliveryStatus,
  WebhookDeliveryTargetResult,
  WebhookSessionConcurrency,
  WebhookTargetConcurrency,
} from '@superone/shared/agent-types'

export interface WebhookIncomingRequest {
  deliveryId: string
  hookId: string
  method: string
  path: string
  query: Record<string, string>
  headers: Record<string, string>
  rawBody: string
  receivedAt: string
}

export interface WebhookHttpReply {
  status: number
  headers?: Record<string, string>
  body?: string
}

export interface WebhookResolvedTarget {
  key: string
  automationId: string
  environmentId?: string
  name?: string
  projectPath?: string
  enabled: boolean
  concurrency?: WebhookTargetConcurrency
}

export interface WebhookTriggerCallInput {
  target: string
  environmentId?: string
  summary?: string
  payload?: unknown
  dedupKey?: string
  sessionKey?: string
}

export interface WebhookTriggerCallResult {
  kind?: 'automation' | 'session'
  automationId: string
  targetKey?: string
  environmentId?: string
  sessionKey?: string
  status: 'started' | 'queued' | 'skipped' | 'error' | 'simulated'
  reason?: string
  sessionId?: string
}

export interface WebhookTriggerInput {
  automationId: string
  environmentId?: string
  webhookId: string
  webhookName: string
  targetKey?: string
  sessionKey?: string
  concurrency?: WebhookTargetConcurrency
  deliveryId: string
  hookId: string
  receivedAt: string
  summary?: string
  payload?: unknown
  dedupKey?: string
}

export interface WebhookSessionBindingInfo {
  key: string
  sessionId: string
  environmentId?: string
  createdAt?: string
  updatedAt?: string
}

export type WebhookBindSessionResult =
  | { ok: true; binding: WebhookSessionBindingInfo; simulated?: boolean }
  | { ok: false; reason: string; existingSessionId?: string }

export interface WebhookUnbindSessionResult {
  ok: boolean
  removed: boolean
  simulated?: boolean
}

export type WebhookSessionActionInput =
  | {
      action: 'send'
      target: string
      environmentId?: string
      prompt?: string
      summary?: string
      payload?: unknown
      dedupKey?: string
      concurrency?: WebhookSessionConcurrency
    }
  | {
      action: 'bind'
      key: string
      sessionId: string
      environmentId?: string
    }
  | {
      action: 'unbind'
      key: string
    }
  | {
      action: 'list'
      prefix?: string
    }

export type WebhookSessionActionResult =
  | WebhookTriggerCallResult
  | WebhookBindSessionResult
  | WebhookUnbindSessionResult
  | WebhookSessionBindingInfo[]

export interface WebhookSendToSessionInput {
  sessionId: string
  environmentId?: string
  sessionKey?: string
  webhookId: string
  webhookName: string
  deliveryId: string
  hookId: string
  receivedAt: string
  prompt?: string
  summary?: string
  payload?: unknown
  dedupKey?: string
  concurrency?: WebhookSessionConcurrency
}

export interface WebhookSessionBindingStore {
  get: (webhookId: string, key: string) => WebhookSessionBindingInfo | undefined
  list: (webhookId: string, prefix?: string) => WebhookSessionBindingInfo[]
  bind: (webhookId: string, key: string, sessionId: string, environmentId?: string) => WebhookBindSessionResult
  unbind: (webhookId: string, key: string) => boolean
}

export interface WebhookScriptOptions {
  mode?: 'handler' | 'verifier'
  timeoutMs?: number
  nowMs?: number
  dryRun?: boolean
  targets?: readonly WebhookResolvedTarget[]
  verified?: unknown
}

export interface WebhookSimulatedTrigger {
  kind?: 'automation' | 'session'
  automationId: string
  targetKey?: string
  environmentId?: string
  sessionKey?: string
  sessionId?: string
  summary?: string
  payload?: unknown
  dedupKey?: string
}

export type WebhookScriptExecutionResult =
  | {
      ok: true
      reply: WebhookHttpReply
      status: WebhookDeliveryStatus
      reason?: string
      summary?: string
      dedupKey?: string
      triggeredTargets: WebhookDeliveryTargetResult[]
      simulatedTriggers: WebhookSimulatedTrigger[]
      logs: string[]
      durationMs: number
      verifiedData?: unknown
    }
  | {
      ok: false
      error: string
      reply: WebhookHttpReply
      triggeredTargets: WebhookDeliveryTargetResult[]
      simulatedTriggers: WebhookSimulatedTrigger[]
      logs: string[]
      durationMs: number
      verifiedData?: unknown
    }

export const DEFAULT_WEBHOOK_TIMEOUT_MS = 10_000
export const MAX_WEBHOOK_TIMEOUT_MS = 30_000
export const MAX_WEBHOOK_SCRIPT_CHARS = 64 * 1024
export const MAX_WEBHOOK_SUMMARY_CHARS = 1_000
export const MAX_WEBHOOK_PAYLOAD_CHARS = 32 * 1024
export const MAX_WEBHOOK_RESPONSE_BODY_CHARS = 128 * 1024
export const MAX_WEBHOOK_LOGS = 50
export const MAX_WEBHOOK_LOG_LINE_CHARS = 1_000
