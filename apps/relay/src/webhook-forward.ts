import {
  MAX_WEBHOOK_SYNC_BATCH,
  isValidHookId,
  parseOfflineGraceMs,
  resolveRoutingSecret,
  sealWebhookToken,
} from './webhook-token'

export interface RelayWebhookRequestPayload {
  deliveryId: string
  hookId: string
  method: string
  path: string
  query: Record<string, string>
  headers: Record<string, string>
  rawBodyBase64: string
  receivedAt: string
}

export interface RelayWebhookResponseFrame {
  type: 'webhook_response'
  deliveryId: string
  status?: number
  headers?: Record<string, string>
  body?: string
  bodyBase64?: string
}

export const WEBHOOK_FORWARD_TIMEOUT_MS = 10_000
export const MAX_INFLIGHT_WEBHOOKS = 32
const MAX_RESPONSE_BODY_BYTES = 128 * 1024

const FORBIDDEN_RESPONSE_HEADERS = new Set([
  'connection',
  'content-length',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

function buildWebhookHttpResponse(frame: RelayWebhookResponseFrame): Response {
  const status =
    typeof frame.status === 'number' && Number.isInteger(frame.status) && frame.status >= 200 && frame.status <= 599
      ? frame.status
      : 200
  const headers = new Headers()
  if (frame.headers && typeof frame.headers === 'object') {
    for (const [key, value] of Object.entries(frame.headers)) {
      if (typeof value !== 'string') continue
      const lower = key.toLowerCase()
      if (FORBIDDEN_RESPONSE_HEADERS.has(lower)) continue
      headers.set(key, value)
    }
  }
  if (status === 204 || status === 304) {
    return new Response(null, { status, headers })
  }
  if (typeof frame.bodyBase64 === 'string') {
    const bytes = decodeBase64(frame.bodyBase64)
    if (bytes.byteLength > MAX_RESPONSE_BODY_BYTES) {
      return Response.json({ error: 'response_too_large' }, { status: 502 })
    }
    return new Response(bytes as BodyInit, { status, headers })
  }
  const text = typeof frame.body === 'string' ? frame.body : ''
  if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BODY_BYTES) {
    return Response.json({ error: 'response_too_large' }, { status: 502 })
  }
  if (!headers.has('content-type') && text.length > 0) {
    headers.set('content-type', 'application/json; charset=utf-8')
  }
  return new Response(text, { status, headers })
}

export class PendingWebhookRegistry {
  private readonly pending = new Map<
    string,
    { resolve: (response: Response) => void; timer: ReturnType<typeof setTimeout> }
  >()

  constructor(private readonly timeoutMs = WEBHOOK_FORWARD_TIMEOUT_MS) {}

  forward(desktop: WebSocket, payload: RelayWebhookRequestPayload): Promise<Response> {
    if (this.pending.size >= MAX_INFLIGHT_WEBHOOKS) {
      return Promise.resolve(Response.json({ error: 'too_many_inflight_webhooks' }, { status: 429 }))
    }
    return new Promise<Response>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(payload.deliveryId)) return
        resolve(Response.json({ error: 'webhook_timeout' }, { status: 504 }))
      }, this.timeoutMs)
      this.pending.set(payload.deliveryId, { resolve, timer })
      try {
        desktop.send(JSON.stringify({ type: 'webhook_request', ...payload }))
      } catch {
        this.pending.delete(payload.deliveryId)
        clearTimeout(timer)
        resolve(Response.json({ error: 'node_offline' }, { status: 503 }))
      }
    })
  }

  complete(frame: RelayWebhookResponseFrame): boolean {
    const entry = this.pending.get(frame.deliveryId)
    if (!entry) return false
    this.pending.delete(frame.deliveryId)
    clearTimeout(entry.timer)
    let response: Response
    try {
      response = buildWebhookHttpResponse(frame)
    } catch {
      response = Response.json({ error: 'invalid_webhook_response' }, { status: 502 })
    }
    entry.resolve(response)
    return true
  }

  failAll(status = 503, error = 'node_offline'): void {
    for (const [deliveryId, entry] of this.pending) {
      this.pending.delete(deliveryId)
      clearTimeout(entry.timer)
      entry.resolve(Response.json({ error }, { status }))
    }
  }
}

export const WEBHOOK_GRACE_STORAGE_KEY = 'webhook_grace'

export interface WebhookGraceState {
  hookIds: string[]
  expiresAt: number
}

interface AttachableSocket {
  deserializeAttachment?: () => unknown
  serializeAttachment?: (value: unknown) => void
}

export function readSocketAttachmentObj(ws: WebSocket): Record<string, unknown> {
  const socket = ws as unknown as AttachableSocket
  if (typeof socket.deserializeAttachment !== 'function') return {}
  const value = socket.deserializeAttachment()
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {}
}

export function patchSocketAttachment(ws: WebSocket, patch: Record<string, unknown>): void {
  const socket = ws as unknown as AttachableSocket
  if (typeof socket.serializeAttachment !== 'function') return
  socket.serializeAttachment({ ...readSocketAttachmentObj(ws), ...patch })
}

export const WEBHOOK_ACTIVE_HOOKS_STORAGE_KEY = 'webhook_active_hooks'

export function readSocketWebhookHooks(ws: WebSocket): string[] {
  const raw = readSocketAttachmentObj(ws).webhookHooks
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is string => isValidHookId(item))
}

export async function readActiveWebhookHooks(ws: WebSocket, storage: DurableObjectStorage): Promise<string[]> {
  const stored = await storage.get<unknown>(WEBHOOK_ACTIVE_HOOKS_STORAGE_KEY)
  if (Array.isArray(stored)) {
    return stored.filter((item): item is string => isValidHookId(item))
  }
  return readSocketWebhookHooks(ws)
}

export function sanitizeWebhookSyncIds(raw: unknown): { hookIds: string[]; truncated: boolean; total: number } {
  if (!Array.isArray(raw)) return { hookIds: [], truncated: false, total: 0 }
  const out: string[] = []
  for (const item of raw) {
    if (!isValidHookId(item)) continue
    if (!out.includes(item)) out.push(item)
  }
  if (out.length > MAX_WEBHOOK_SYNC_BATCH) {
    return {
      hookIds: out.slice(0, MAX_WEBHOOK_SYNC_BATCH),
      truncated: true,
      total: out.length,
    }
  }
  return { hookIds: out, truncated: false, total: out.length }
}

export async function handleDesktopWebhookSync(input: {
  ws: WebSocket
  hookIds: unknown
  storage: DurableObjectStorage
  routingSecret?: string
}): Promise<void> {
  const { hookIds, truncated, total } = sanitizeWebhookSyncIds(input.hookIds)
  if (truncated) {
    try {
      input.ws.send(JSON.stringify({
        type: 'webhook_sync_error',
        error: 'too_many_hooks',
        max: MAX_WEBHOOK_SYNC_BATCH,
        count: total,
      }))
    } catch {
      return
    }
    return
  }
  await input.storage.put(WEBHOOK_ACTIVE_HOOKS_STORAGE_KEY, hookIds)
  patchSocketAttachment(input.ws, { webhookHooks: undefined })
  await input.storage.delete(WEBHOOK_GRACE_STORAGE_KEY).catch(() => {})
  const room = readSocketAttachmentObj(input.ws).room
  const tokens: Record<string, string> = {}
  if (typeof room === 'string' && room && resolveRoutingSecret(input.routingSecret)) {
    for (const hookId of hookIds) {
      tokens[hookId] = await sealWebhookToken(input.routingSecret, room, hookId)
    }
  }
  try {
    input.ws.send(JSON.stringify({ type: 'webhook_synced', hookIds, tokens }))
  } catch {
    return
  }
}

export async function startWebhookOfflineGrace(input: {
  hookIds: string[]
  storage: DurableObjectStorage
  graceSecondsRaw?: string
  nowMs?: number
}): Promise<number | null> {
  const graceMs = parseOfflineGraceMs(input.graceSecondsRaw)
  if (input.hookIds.length === 0 || graceMs <= 0) {
    await input.storage.delete(WEBHOOK_GRACE_STORAGE_KEY).catch(() => {})
    return null
  }
  const expiresAt = (input.nowMs ?? Date.now()) + graceMs
  await input.storage.put<WebhookGraceState>(WEBHOOK_GRACE_STORAGE_KEY, {
    hookIds: input.hookIds,
    expiresAt,
  })
  return expiresAt
}

export async function checkWebhookOfflineGrace(input: {
  hookId: string
  storage: DurableObjectStorage
  nowMs?: number
}): Promise<'grace_503' | 'expired_404'> {
  const grace = await input.storage.get<WebhookGraceState>(WEBHOOK_GRACE_STORAGE_KEY)
  if (!grace) return 'expired_404'
  const now = input.nowMs ?? Date.now()
  if (now >= grace.expiresAt) {
    await input.storage.delete(WEBHOOK_GRACE_STORAGE_KEY).catch(() => {})
    return 'expired_404'
  }
  return grace.hookIds.includes(input.hookId) ? 'grace_503' : 'expired_404'
}

export async function pruneExpiredWebhookGrace(
  storage: DurableObjectStorage,
  nowMs = Date.now(),
): Promise<void> {
  const grace = await storage.get<WebhookGraceState>(WEBHOOK_GRACE_STORAGE_KEY)
  if (grace && nowMs >= grace.expiresAt) {
    await storage.delete(WEBHOOK_GRACE_STORAGE_KEY).catch(() => {})
  }
}
