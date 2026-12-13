import { isMeshRoomId, meshRoomId } from './mesh-owner'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const WEBHOOK_HOOK_ID_RE = /^whk_[A-Za-z0-9_-]{20,64}$/
export const WEBHOOK_SEALED_PREFIX = 'whk_'
export const MESH_WEBHOOK_DOMAIN = 'superone-mesh/v1|webhook-route'
export const MAX_WEBHOOK_SYNC_BATCH = 1000
export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024
export const DEFAULT_OFFLINE_GRACE_SECONDS = 600

export function isValidHookId(hookId: unknown): hookId is string {
  return typeof hookId === 'string' && WEBHOOK_HOOK_ID_RE.test(hookId)
}

export function resolveRoutingSecret(secret: string | undefined): string | null {
  const trimmed = secret?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : null
}

export function parseOfflineGraceMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_OFFLINE_GRACE_SECONDS * 1000
  const seconds = Number(raw)
  if (!Number.isFinite(seconds) || seconds < 0) return DEFAULT_OFFLINE_GRACE_SECONDS * 1000
  return Math.floor(seconds) * 1000
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4)
  try {
    const binary = atob(padded)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

async function deriveTokenKeys(secret: string): Promise<{ encKey: CryptoKey; ivKey: CryptoKey }> {
  const [encRaw, ivRaw] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(`superone-webhook-token-enc|${secret}`)),
    crypto.subtle.digest('SHA-256', encoder.encode(`superone-webhook-token-iv|${secret}`)),
  ])
  const [encKey, ivKey] = await Promise.all([
    crypto.subtle.importKey('raw', encRaw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']),
    crypto.subtle.importKey('raw', ivRaw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
  ])
  return { encKey, ivKey }
}

export async function sealWebhookToken(
  secret: string | undefined,
  roomId: string,
  hookId: string,
): Promise<string> {
  const resolved = resolveRoutingSecret(secret)
  if (!resolved) throw new Error('WEBHOOK_ROUTING_SECRET is not configured')
  const { encKey, ivKey } = await deriveTokenKeys(resolved)
  const plaintext = encoder.encode(`${roomId.toLowerCase()}|${hookId}`)
  const ivMac = new Uint8Array(await crypto.subtle.sign('HMAC', ivKey, plaintext))
  const iv = ivMac.slice(0, 12)
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, encKey, plaintext)
  const cipher = new Uint8Array(cipherBuf)
  const combined = new Uint8Array(iv.length + cipher.length)
  combined.set(iv, 0)
  combined.set(cipher, iv.length)
  return `${WEBHOOK_SEALED_PREFIX}${toBase64Url(combined)}`
}

export async function unsealWebhookToken(
  secret: string | undefined,
  token: string,
): Promise<{ roomId: string; hookId: string } | null> {
  const resolved = resolveRoutingSecret(secret)
  if (!resolved) return null
  if (!token.startsWith(WEBHOOK_SEALED_PREFIX)) return null
  const combined = fromBase64Url(token.slice(WEBHOOK_SEALED_PREFIX.length))
  if (!combined || combined.length <= 28) return null
  const iv = combined.slice(0, 12)
  const cipher = combined.slice(12)
  try {
    const { encKey } = await deriveTokenKeys(resolved)
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, encKey, cipher)
    const text = decoder.decode(plainBuf)
    const sep = text.indexOf('|')
    if (sep <= 0) return null
    const roomId = text.slice(0, sep)
    const hookId = text.slice(sep + 1)
    if (!/^[0-9a-f]{32,64}$/.test(roomId) || !isValidHookId(hookId)) return null
    return { roomId, hookId }
  } catch {
    return null
  }
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function meshWebhookMessage(roomId: string, action: string, hookIds: readonly string[], ts: string): Uint8Array {
  return encoder.encode(`${MESH_WEBHOOK_DOMAIN}|${roomId.toLowerCase()}|${action}|${hookIds.join(',')}|${ts}`)
}

export async function verifyMeshWebhookProof(input: {
  roomId: string
  action: 'tokens'
  hookIds: readonly string[]
  ts: string
  publicKeyHex: string
  signatureHex: string
}): Promise<boolean> {
  if (!isMeshRoomId(input.roomId)) return false
  const publicKey = hexToBytes(input.publicKeyHex)
  const signature = hexToBytes(input.signatureHex)
  if (!publicKey || publicKey.length !== 32 || !signature || signature.length !== 64) return false
  const derivedRoom = await meshRoomId(publicKey)
  if (derivedRoom !== input.roomId.toLowerCase()) return false
  try {
    const key = await crypto.subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify'])
    return crypto.subtle.verify(
      'Ed25519',
      key,
      signature,
      meshWebhookMessage(input.roomId, input.action, input.hookIds, input.ts),
    )
  } catch {
    return false
  }
}
