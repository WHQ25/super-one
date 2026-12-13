import { computeHmacToken, computeRoomId, verifyTimestamp } from './auth'
import { isR2Configured, signPresignedDeleteUrl, signPresignedGetUrl, signPresignedPutUrl, type R2PresignEnv } from './r2-presign'
import { sendPushes, type PushEnv } from './push'
import {
  MAX_WEBHOOK_BODY_BYTES,
  MAX_WEBHOOK_SYNC_BATCH,
  isValidHookId,
  resolveRoutingSecret,
  sealWebhookToken,
  unsealWebhookToken,
  verifyMeshWebhookProof,
} from './webhook-token'

export { RelaySession } from './relay-session'
export { PairingSession } from './pairing-session'

interface Env extends Partial<R2PresignEnv>, PushEnv {
  RELAY_SESSION: DurableObjectNamespace
  PAIRING_SESSION: DurableObjectNamespace
  FILE_STAGING?: R2Bucket
  /** Matches the bucket's lifecycle rule; staged objects are reused only while it is set. */
  FILE_STAGING_MAX_AGE_HOURS?: string
  WEBHOOK_ROUTING_SECRET?: string
  WEBHOOK_OFFLINE_GRACE_SECONDS?: string
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/ws') return handleRelay(request, url, env)
    if (url.pathname === '/status') return handleStatus(url, env)
    if (url.pathname === '/pair') return handlePairing(request, url, env)
    if (url.pathname === '/health') return new Response('ok')
    if (url.pathname === '/files/upload-url') return handleFileUploadUrl(request, env)
    if (url.pathname === '/files/download-url') return handleFileDownloadUrl(request, env)
    if (url.pathname === '/files/delete-url') return handleFileDeleteUrl(request, env)
    if (url.pathname === '/push/send') return handlePushSend(request, env)
    if (url.pathname === '/.well-known/mcp-webhook-receiver.json' && request.method === 'GET') {
      return Response.json({ receivers: ['/hooks/'] })
    }
    if (url.pathname === '/hooks/tokens') return handleWebhookTokens(request, env)
    if (url.pathname.startsWith('/hooks/')) return handleWebhookIngress(request, url, env)

    return new Response('Not found', { status: 404 })
  },
}

async function handleRelay(request: Request, url: URL, env: Env): Promise<Response> {
  const room = url.searchParams.get('room')
  const role = url.searchParams.get('role')
  const ts = url.searchParams.get('ts')

  if (!room || !role || !ts) {
    return new Response('Missing params: room, role, ts', { status: 400 })
  }
  if (role !== 'desktop' && role !== 'mobile') {
    return new Response('Invalid role', { status: 400 })
  }
  if (!verifyTimestamp(ts)) {
    return new Response('Token expired', { status: 401 })
  }

  const id = env.RELAY_SESSION.idFromName(room)
  const stub = env.RELAY_SESSION.get(id)
  return stub.fetch(request)
}

async function handleStatus(url: URL, env: Env): Promise<Response> {
  const room = url.searchParams.get('room')
  const ts = url.searchParams.get('ts')

  if (!room || !ts) {
    return new Response('Missing params: room, ts', { status: 400 })
  }
  if (!verifyTimestamp(ts)) {
    return new Response('Token expired', { status: 401 })
  }

  const id = env.RELAY_SESSION.idFromName(room)
  const stub = env.RELAY_SESSION.get(id)
  const statusUrl = new URL(`https://internal/status`)
  return stub.fetch(statusUrl.toString())
}

interface RoomRequestBody {
  channelKey?: string
  role?: 'desktop' | 'mobile'
  ts?: string
  sig?: string
  key?: string
  contentType?: string
  contentLength?: number
  messages?: unknown
  roomId?: string
  publicKey?: string
  hookId?: string
  hookIds?: unknown
}

async function readJsonBody(request: Request): Promise<RoomRequestBody | null> {
  if (request.method !== 'POST') return null
  try {
    return (await request.json()) as RoomRequestBody
  } catch {
    return null
  }
}

/** A request signed with the host room's channel key, as file and push requests are. */
async function authenticateRoomRequest(
  body: RoomRequestBody,
  allowedRoles: ReadonlyArray<'desktop' | 'mobile'>,
): Promise<{ ok: true; channelKey: string; roomId: string } | { ok: false; status: number; message: string }> {
  if (!body.channelKey || !body.role || !body.ts || !body.sig) {
    return { ok: false, status: 400, message: 'Missing channelKey/role/ts/sig' }
  }
  if (!allowedRoles.includes(body.role)) {
    return { ok: false, status: 400, message: `role must be one of ${allowedRoles.join(',')}` }
  }
  if (!verifyTimestamp(body.ts)) {
    return { ok: false, status: 401, message: 'Token expired' }
  }
  const expectedSig = await computeHmacToken(body.channelKey, body.role, body.ts)
  if (expectedSig !== body.sig) {
    return { ok: false, status: 403, message: 'Invalid signature' }
  }
  const roomId = await computeRoomId(body.channelKey)
  return { ok: true, channelKey: body.channelKey, roomId }
}

function validateKeyForChannel(key: string | undefined, roomId: string): { ok: true; key: string } | { ok: false; status: number; message: string } {
  if (!key || typeof key !== 'string') {
    return { ok: false, status: 400, message: 'Missing key' }
  }
  const expectedPrefix = `files/${roomId}/`
  if (!key.startsWith(expectedPrefix)) {
    return { ok: false, status: 403, message: `key must start with ${expectedPrefix}` }
  }
  if (key.includes('..') || key.length > 1024) {
    return { ok: false, status: 400, message: 'invalid key' }
  }
  return { ok: true, key }
}

/** Covers the download link a reused object is handed out with, and request latency. */
const STAGED_REUSE_MARGIN_MS = 5 * 60 * 1000

/** True when the key is already staged and outlives the download it would be reused for. */
async function isStagedReusable(env: Env, key: string): Promise<boolean> {
  const maxAgeMs = Number(env.FILE_STAGING_MAX_AGE_HOURS) * 3_600_000
  if (!env.FILE_STAGING || !(maxAgeMs > 0)) return false
  const object = await env.FILE_STAGING.head(key)
  return object !== null && object.uploaded.getTime() + maxAgeMs - STAGED_REUSE_MARGIN_MS > Date.now()
}

async function handleFileUploadUrl(request: Request, env: Env): Promise<Response> {
  if (!isR2Configured(env)) {
    return new Response('R2 not configured', { status: 503 })
  }
  const body = await readJsonBody(request)
  if (!body) return new Response('Bad request', { status: 400 })
  const auth = await authenticateRoomRequest(body, ['desktop'])
  if (!auth.ok) return new Response(auth.message, { status: auth.status })
  const keyCheck = validateKeyForChannel(body.key, auth.roomId)
  if (!keyCheck.ok) return new Response(keyCheck.message, { status: keyCheck.status })
  try {
    const presigned = await signPresignedPutUrl(env, keyCheck.key, {
      contentType: body.contentType,
      contentLength: typeof body.contentLength === 'number' ? body.contentLength : undefined,
    })
    const exists = await isStagedReusable(env, keyCheck.key).catch(() => false)
    return Response.json({ uploadUrl: presigned.url, expiresAt: presigned.expiresAt, ...(exists ? { exists } : {}) })
  } catch (err) {
    return new Response(`presign failed: ${(err as Error).message}`, { status: 500 })
  }
}

async function handleFileDownloadUrl(request: Request, env: Env): Promise<Response> {
  if (!isR2Configured(env)) {
    return new Response('R2 not configured', { status: 503 })
  }
  const body = await readJsonBody(request)
  if (!body) return new Response('Bad request', { status: 400 })
  const auth = await authenticateRoomRequest(body, ['desktop', 'mobile'])
  if (!auth.ok) return new Response(auth.message, { status: auth.status })
  const keyCheck = validateKeyForChannel(body.key, auth.roomId)
  if (!keyCheck.ok) return new Response(keyCheck.message, { status: keyCheck.status })
  try {
    const presigned = await signPresignedGetUrl(env, keyCheck.key)
    return Response.json({ downloadUrl: presigned.url, expiresAt: presigned.expiresAt })
  } catch (err) {
    return new Response(`presign failed: ${(err as Error).message}`, { status: 500 })
  }
}

async function handleFileDeleteUrl(request: Request, env: Env): Promise<Response> {
  if (!isR2Configured(env)) {
    return new Response('R2 not configured', { status: 503 })
  }
  const body = await readJsonBody(request)
  if (!body) return new Response('Bad request', { status: 400 })
  const auth = await authenticateRoomRequest(body, ['desktop'])
  if (!auth.ok) return new Response(auth.message, { status: auth.status })
  const keyCheck = validateKeyForChannel(body.key, auth.roomId)
  if (!keyCheck.ok) return new Response(keyCheck.message, { status: keyCheck.status })
  try {
    const presigned = await signPresignedDeleteUrl(env, keyCheck.key)
    return Response.json({ deleteUrl: presigned.url, expiresAt: presigned.expiresAt })
  } catch (err) {
    return new Response(`presign failed: ${(err as Error).message}`, { status: 500 })
  }
}

async function handlePushSend(request: Request, env: Env): Promise<Response> {
  const body = await readJsonBody(request)
  if (!body) return new Response('Bad request', { status: 400 })
  const auth = await authenticateRoomRequest(body, ['desktop'])
  if (!auth.ok) return new Response(auth.message, { status: auth.status })
  return sendPushes(body.messages, env)
}

async function handlePairing(request: Request, url: URL, env: Env): Promise<Response> {
  const channel = url.searchParams.get('channel')
  const role = url.searchParams.get('role')

  if (!channel || !role) {
    return new Response('Missing params: channel, role', { status: 400 })
  }
  if (role !== 'desktop' && role !== 'mobile') {
    return new Response('Invalid role', { status: 400 })
  }

  const id = env.PAIRING_SESSION.idFromName(channel)
  const stub = env.PAIRING_SESSION.get(id)
  return stub.fetch(request)
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

function parseHookIdsFromBody(body: RoomRequestBody): string[] | null {
  const raw = Array.isArray(body.hookIds)
    ? body.hookIds
    : typeof body.hookId === 'string'
      ? [body.hookId]
      : null
  if (!raw || raw.length === 0 || raw.length > MAX_WEBHOOK_SYNC_BATCH) return null
  const out: string[] = []
  for (const item of raw) {
    if (!isValidHookId(item)) return null
    if (!out.includes(item)) out.push(item)
  }
  return out
}

async function authenticateWebhookTokenOwner(
  body: RoomRequestBody,
  hookIds: readonly string[],
): Promise<{ ok: true; roomId: string } | { ok: false; status: number; message: string }> {
  if (typeof body.publicKey === 'string' && typeof body.roomId === 'string') {
    if (!body.ts || !body.sig) return { ok: false, status: 400, message: 'Missing ts/sig' }
    if (!verifyTimestamp(body.ts)) return { ok: false, status: 401, message: 'Token expired' }
    const valid = await verifyMeshWebhookProof({
      roomId: body.roomId,
      action: 'tokens',
      hookIds,
      ts: body.ts,
      publicKeyHex: body.publicKey,
      signatureHex: body.sig,
    })
    if (!valid) return { ok: false, status: 403, message: 'Invalid signature' }
    return { ok: true, roomId: body.roomId.toLowerCase() }
  }
  const auth = await authenticateRoomRequest(body, ['desktop'])
  if (!auth.ok) return auth
  return { ok: true, roomId: auth.roomId }
}

async function handleWebhookTokens(request: Request, env: Env): Promise<Response> {
  if (!resolveRoutingSecret(env.WEBHOOK_ROUTING_SECRET)) {
    return new Response('Webhook routing secret not configured', { status: 503 })
  }
  const body = await readJsonBody(request)
  if (!body) return new Response('Bad request', { status: 400 })
  const hookIds = parseHookIdsFromBody(body)
  if (!hookIds) return new Response('Invalid hookId or hookIds', { status: 400 })
  const auth = await authenticateWebhookTokenOwner(body, hookIds)
  if (!auth.ok) return new Response(auth.message, { status: auth.status })

  const tokens: Record<string, string> = {}
  for (const hookId of hookIds) {
    tokens[hookId] = await sealWebhookToken(env.WEBHOOK_ROUTING_SECRET, auth.roomId, hookId)
  }
  return Response.json({ ok: true, roomId: auth.roomId, tokens })
}

async function handleWebhookIngress(request: Request, url: URL, env: Env): Promise<Response> {
  if (!resolveRoutingSecret(env.WEBHOOK_ROUTING_SECRET)) {
    return new Response('Webhook routing secret not configured', { status: 503 })
  }
  if (request.method !== 'POST' && request.method !== 'GET' && request.method !== 'PUT') {
    return new Response('Method not allowed', { status: 405 })
  }

  const rest = url.pathname.slice('/hooks/'.length)
  const slashIdx = rest.indexOf('/')
  const sealedToken = slashIdx === -1 ? rest : rest.slice(0, slashIdx)
  const subPath = slashIdx === -1 ? '/' : rest.slice(slashIdx)
  const unsealed = await unsealWebhookToken(env.WEBHOOK_ROUTING_SECRET, sealedToken)
  if (!unsealed) return new Response('Not found', { status: 404 })

  const contentLength = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBHOOK_BODY_BYTES) {
    return new Response('Payload too large', { status: 413 })
  }

  const bodyBytes = request.method === 'GET' ? new Uint8Array(0) : new Uint8Array(await request.arrayBuffer())
  if (bodyBytes.byteLength > MAX_WEBHOOK_BODY_BYTES) {
    return new Response('Payload too large', { status: 413 })
  }

  const headers: Record<string, string> = {}
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value
  })
  const query: Record<string, string> = {}
  url.searchParams.forEach((value, key) => {
    query[key] = value
  })

  const sessionStub = env.RELAY_SESSION.get(env.RELAY_SESSION.idFromName(unsealed.roomId))
  return sessionStub.fetch(new Request('https://internal/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      deliveryId: crypto.randomUUID(),
      hookId: unsealed.hookId,
      method: request.method,
      path: subPath,
      query,
      headers,
      rawBodyBase64: bytesToBase64(bodyBytes),
      receivedAt: new Date().toISOString(),
    }),
  }))
}
