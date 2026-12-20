import type { WebhookSendToSessionInput, WebhookTriggerInput } from './types'

export interface WebhookRemoteDispatchResult {
  status: 'started' | 'queued' | 'skipped' | 'error'
  reason?: string
  sessionId?: string
}

export interface WebhookRemoteDispatch {
  triggerAutomation: (environmentId: string, input: WebhookTriggerInput) => Promise<WebhookRemoteDispatchResult>
  sendToSession: (environmentId: string, input: WebhookSendToSessionInput) => Promise<WebhookRemoteDispatchResult>
  isSessionActive: (environmentId: string, sessionId: string) => Promise<boolean>
}

export interface WebhookRemoteRpcClient {
  rpc<T = unknown>(method: string, payload?: unknown, environmentId?: string): Promise<T>
}

export function isRemoteWebhookEnvironment(
  targetEnvironmentId: string | undefined,
  selfEnvironmentId?: string,
): targetEnvironmentId is string {
  const clean = targetEnvironmentId?.trim()
  if (!clean || clean === 'local') return false
  if (selfEnvironmentId && clean === selfEnvironmentId) return false
  return true
}

function formatRemoteError(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err)
  const code = (err as { code?: unknown }).code
  const message = err instanceof Error ? err.message : String(err)
  return typeof code === 'string' && code ? `${code}: ${message}` : message
}

const REMOTE_DISPATCH_TIMEOUT_MS = 8_000
const REMOTE_ACTIVE_TIMEOUT_MS = 3_000

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}_timeout`)), timeoutMs)
      timer.unref?.()
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

function normalizeRemoteResult(res: unknown): WebhookRemoteDispatchResult {
  if (!res || typeof res !== 'object') {
    return { status: 'error', reason: 'invalid_remote_response' }
  }
  const r = res as { status?: unknown; reason?: unknown; sessionId?: unknown }
  if (r.status !== 'started' && r.status !== 'queued' && r.status !== 'skipped' && r.status !== 'error') {
    return { status: 'error', reason: 'invalid_remote_response' }
  }
  return {
    status: r.status,
    ...(typeof r.reason === 'string' && r.reason ? { reason: r.reason } : {}),
    ...(typeof r.sessionId === 'string' && r.sessionId ? { sessionId: r.sessionId } : {}),
  }
}

export function createRemoteWebhookDispatch(
  linkFor: (environmentId: string) => Promise<WebhookRemoteRpcClient | null>,
): WebhookRemoteDispatch {
  const resolve = async (environmentId: string, timeoutMs: number): Promise<WebhookRemoteRpcClient | { error: string }> => {
    try {
      const client = await withTimeout(linkFor(environmentId), timeoutMs, 'remote_link')
      if (!client) return { error: `unreachable_environment: ${environmentId}` }
      return client
    } catch (err) {
      return { error: formatRemoteError(err) }
    }
  }

  return {
    async triggerAutomation(environmentId, input) {
      const client = await resolve(environmentId, REMOTE_DISPATCH_TIMEOUT_MS)
      if ('error' in client) return { status: 'error', reason: client.error }
      try {
        const res = await withTimeout(
          client.rpc<WebhookRemoteDispatchResult>('automation.triggerFromWebhook', input, environmentId),
          REMOTE_DISPATCH_TIMEOUT_MS,
          'remote_trigger',
        )
        return normalizeRemoteResult(res)
      } catch (err) {
        return { status: 'error', reason: formatRemoteError(err) }
      }
    },
    async sendToSession(environmentId, input) {
      const client = await resolve(environmentId, REMOTE_DISPATCH_TIMEOUT_MS)
      if ('error' in client) return { status: 'error', reason: client.error }
      try {
        const res = await withTimeout(
          client.rpc<WebhookRemoteDispatchResult>('webhook.sendToSession', input, environmentId),
          REMOTE_DISPATCH_TIMEOUT_MS,
          'remote_send',
        )
        return normalizeRemoteResult(res)
      } catch (err) {
        return { status: 'error', reason: formatRemoteError(err) }
      }
    },
    async isSessionActive(environmentId, sessionId) {
      const client = await resolve(environmentId, REMOTE_ACTIVE_TIMEOUT_MS)
      if ('error' in client) return true
      try {
        const res = await withTimeout(
          client.rpc<{ active?: boolean }>('webhook.isSessionActive', { sessionId }, environmentId),
          REMOTE_ACTIVE_TIMEOUT_MS,
          'remote_active',
        )
        return res?.active !== false
      } catch {
        return true
      }
    },
  }
}
