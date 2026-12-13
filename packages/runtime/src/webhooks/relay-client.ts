import { createHash, createHmac, createPublicKey, randomBytes, sign } from 'node:crypto'

export const WEBHOOK_HOOK_ID_PREFIX = 'whk_'
export const WEBHOOK_SECRET_PREFIX = 'whsec_'
export const WEBHOOK_SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/
export const MESH_WEBHOOK_DOMAIN = 'superone-mesh/v1|webhook-route'

export function generateWebhookHookId(): string {
  return `${WEBHOOK_HOOK_ID_PREFIX}${randomBytes(18).toString('base64url')}`
}

export function generateWebhookSecret(): string {
  return `${WEBHOOK_SECRET_PREFIX}${randomBytes(32).toString('base64')}`
}

export function isValidWebhookSecretName(name: string): boolean {
  return WEBHOOK_SECRET_NAME_RE.test(name)
}

export function relayWsToHttpUrl(relayUrl: string): string {
  const trimmed = relayUrl.trim().replace(/\/+$/, '')
  if (trimmed.startsWith('wss://')) return `https://${trimmed.slice('wss://'.length)}`
  if (trimmed.startsWith('ws://')) return `http://${trimmed.slice('ws://'.length)}`
  return trimmed
}

export function buildRelayWebhookUrl(relayUrl: string, tokenOrHookId: string): string {
  const base = relayWsToHttpUrl(relayUrl)
  if (!base || !tokenOrHookId) return ''
  return `${base}/hooks/${tokenOrHookId}`
}

export type RelayWebhookAuth =
  | { kind: 'channelKey'; channelKeyHex: string }
  | { kind: 'meshIdentity'; publicKeyPem: string; privateKeyPem: string }

function buildSignedTokenBody(
  auth: RelayWebhookAuth,
  hookIds: readonly string[],
): Record<string, unknown> {
  const ts = Date.now().toString()
  if (auth.kind === 'channelKey') {
    const sig = createHmac('sha256', Buffer.from(auth.channelKeyHex, 'hex'))
      .update(`desktop:${ts}`)
      .digest('hex')
    return {
      channelKey: auth.channelKeyHex,
      role: 'desktop',
      ts,
      sig,
      hookIds: [...hookIds],
    }
  }
  const spki = createPublicKey(auth.publicKeyPem).export({ format: 'der', type: 'spki' })
  const rawPub = spki.subarray(spki.length - 32)
  const roomId = createHash('sha256').update(rawPub).digest('hex')
  const publicKey = rawPub.toString('hex')
  const message = `${MESH_WEBHOOK_DOMAIN}|${roomId}|tokens|${hookIds.join(',')}|${ts}`
  const sig = sign(null, Buffer.from(message, 'utf8'), auth.privateKeyPem).toString('hex')
  return {
    roomId,
    publicKey,
    ts,
    sig,
    hookIds: [...hookIds],
  }
}

export async function mintRelayWebhookTokens(input: {
  relayUrl: string
  auth: RelayWebhookAuth
  hookIds: readonly string[]
  fetchFn?: typeof fetch
}): Promise<{ ok: true; tokens: Record<string, string> } | { ok: false; status: number; message: string }> {
  const ids = [...new Set(input.hookIds.filter(Boolean))]
  if (ids.length === 0) return { ok: true, tokens: {} }
  const base = relayWsToHttpUrl(input.relayUrl)
  if (!base) return { ok: false, status: 0, message: 'Relay URL is not configured' }
  const fetchFn = input.fetchFn ?? fetch
  const endpoint = `${base}/hooks/tokens`
  const tokens: Record<string, string> = {}

  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100)
    const body = buildSignedTokenBody(input.auth, batch)
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText)
      return { ok: false, status: res.status, message: text || `HTTP ${res.status}` }
    }
    const json = (await res.json().catch(() => null)) as { tokens?: Record<string, string> } | null
    if (json?.tokens && typeof json.tokens === 'object') {
      for (const [k, v] of Object.entries(json.tokens)) {
        if (typeof v === 'string' && v) tokens[k] = v
      }
    }
  }
  return { ok: true, tokens }
}
