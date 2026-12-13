import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

export type HashAlgorithm = 'sha256' | 'sha1' | 'sha512'
export type DigestEncoding = 'hex' | 'base64'

export function normalizeHashAlgorithm(raw: unknown): HashAlgorithm {
  if (raw === 'sha1' || raw === 'sha512') return raw
  return 'sha256'
}

export function normalizeDigestEncoding(raw: unknown): DigestEncoding {
  return raw === 'base64' ? 'base64' : 'hex'
}

export function computeHash(algorithm: HashAlgorithm, data: string, encoding: DigestEncoding = 'hex'): string {
  return createHash(algorithm).update(data, 'utf8').digest(encoding)
}

export function computeHmac(
  algorithm: HashAlgorithm,
  secret: string | Buffer,
  data: string,
  encoding: DigestEncoding = 'hex',
): string {
  return createHmac(algorithm, secret).update(data, 'utf8').digest(encoding)
}

export function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    const hashA = createHash('sha256').update(bufA).digest()
    const hashB = createHash('sha256').update(bufB).digest()
    timingSafeEqual(hashA, hashB)
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

export function verifyHmacSignature(input: {
  secret: string
  algorithm?: HashAlgorithm
  payload: string
  signature: string | undefined
  prefix?: string
  encoding?: DigestEncoding
}): boolean {
  if (!input.secret || typeof input.signature !== 'string' || !input.signature) return false
  const algorithm = input.algorithm ?? 'sha256'
  const encoding = input.encoding ?? 'hex'
  const prefix = input.prefix ?? ''
  let candidate = input.signature.trim()
  if (prefix) {
    if (!candidate.startsWith(prefix)) return false
    candidate = candidate.slice(prefix.length)
  }
  const expected = computeHmac(algorithm, input.secret, input.payload, encoding)
  if (encoding === 'hex') {
    return safeStringEqual(candidate.toLowerCase(), expected.toLowerCase())
  }
  return safeStringEqual(candidate, expected)
}

export function verifyBearerToken(secret: string, headerValue: string | undefined): boolean {
  if (!secret || typeof headerValue !== 'string') return false
  const trimmed = headerValue.trim()
  const match = /^Bearer\s+(.+)$/i.exec(trimmed)
  const token = match ? match[1]!.trim() : trimmed
  return safeStringEqual(token, secret)
}

export function decodeStandardWebhookSecret(secret: string): Buffer {
  if (secret.startsWith('whsec_')) {
    return Buffer.from(secret.slice('whsec_'.length), 'base64')
  }
  return Buffer.from(secret, 'utf8')
}

export function verifyStandardWebhook(input: {
  secret: string
  id: string | undefined
  timestamp: string | undefined
  signature: string | undefined
  rawBody: string
  toleranceSeconds?: number
  nowMs?: number
}): boolean {
  if (!input.secret || !input.id || !input.timestamp || !input.signature) return false
  const tsSeconds = Number.parseInt(input.timestamp, 10)
  if (!Number.isFinite(tsSeconds)) return false
  const tolerance = input.toleranceSeconds ?? 300
  const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000)
  if (Math.abs(nowSeconds - tsSeconds) > tolerance) return false

  const keyBytes = decodeStandardWebhookSecret(input.secret)
  if (keyBytes.length === 0) return false
  const signedContent = `${input.id}.${input.timestamp}.${input.rawBody}`
  const expected = computeHmac('sha256', keyBytes, signedContent, 'base64')

  const parts = input.signature.trim().split(/\s+/)
  for (const part of parts) {
    const commaIdx = part.indexOf(',')
    if (commaIdx === -1) continue
    const version = part.slice(0, commaIdx)
    const sig = part.slice(commaIdx + 1)
    if (version === 'v1' && safeStringEqual(sig, expected)) return true
  }
  return false
}
