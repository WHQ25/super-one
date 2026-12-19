import type {
  WebhookDeliveryStatus,
  WebhookDeliveryTargetResult,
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
  name?: string
  projectPath?: string
  enabled: boolean
  concurrency?: WebhookTargetConcurrency
}

export interface WebhookTriggerCallInput {
  target: string
  summary?: string
  payload?: unknown
  dedupKey?: string
}

export interface WebhookTriggerCallResult {
  automationId: string
  targetKey?: string
  status: 'started' | 'queued' | 'skipped' | 'error' | 'simulated'
  reason?: string
  sessionId?: string
}

export interface WebhookTriggerInput {
  automationId: string
  webhookId: string
  webhookName: string
  targetKey?: string
  concurrency?: WebhookTargetConcurrency
  deliveryId: string
  hookId: string
  receivedAt: string
  summary?: string
  payload?: unknown
  dedupKey?: string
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
  automationId: string
  targetKey?: string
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
