import { webcrypto } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chunkedEnvelopeSize, computeHmacToken, computeRoomId, decryptBytesChunked, encryptBytesChunked } from './remote/remote-control-crypto'

const encoder = new TextEncoder()

/** Static keys from one phone's channel secret; staged files are sealed for that phone only. */
export interface RelayFileKeys {
  channelKeyHex: string
  aesKey: webcrypto.CryptoKey
}

export interface RelayFileUploadContext {
  /** The host room's channel key: authenticates presign requests and names the `files/<room>/` prefix. */
  roomKeyHex: string
  relayHttpUrl: string
  /** Needed only to seal or open file contents. */
  fileKeys?: Promise<RelayFileKeys>
}

async function fileKeysOf(context: RelayFileUploadContext): Promise<RelayFileKeys> {
  if (!context.fileKeys) throw new Error('relay file keys unavailable')
  return context.fileKeys
}

export interface RelayUploadEncryptionInfo {
  version: number
  format: 'chunked-v1'
  key: string
}

export interface RelayUploadResult {
  downloadUrl: string
  expiresAt: number
  key: string
  encryption: RelayUploadEncryptionInfo
}

export class RelayUploadError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message)
    this.name = 'RelayUploadError'
  }
}

function countingStream(data: Uint8Array, onProgress: (loadedFraction: number) => void): ReadableStream<Uint8Array> {
  const CHUNK = 64 * 1024
  const total = data.byteLength
  let offset = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= total) {
        controller.close()
        return
      }
      const end = Math.min(offset + CHUNK, total)
      controller.enqueue(data.subarray(offset, end))
      offset = end
      onProgress(total === 0 ? 1 : offset / total)
    },
  })
}

const stagingUploads = new Map<string, Promise<void>>()

/** Concurrent requests for one key share a single upload. */
function stageOnce(key: string, upload: () => Promise<void>): Promise<void> {
  const running = stagingUploads.get(key)
  if (running) return running
  const pending = upload().finally(() => stagingUploads.delete(key))
  stagingUploads.set(key, pending)
  return pending
}

export async function uploadFileToRelay(
  realPath: string,
  meta: { mimeType: string; size: number; modifiedAt: number },
  sessionId: string,
  context: RelayFileUploadContext,
  onProgress?: (loadedFraction: number) => void,
): Promise<RelayUploadResult> {
  const roomId = await computeRoomId(context.roomKeyHex)
  const fileKeys = await fileKeysOf(context)
  // One object per phone, conversation and file version: the relay reports it
  // while still staged, and a later upload overwrites it.
  const keyHash = await sha256Hex(`${fileKeys.channelKeyHex}:${sessionId}:${realPath}:${meta.size}:${meta.modifiedAt}`)
  const key = `files/${roomId}/${keyHash.slice(0, 32)}.bin`

  await stageOnce(key, async () => {
    const encryptedContentType = 'application/octet-stream'
    const { uploadUrl, exists } = await fetchUploadUrl({
      relayHttpUrl: context.relayHttpUrl,
      channelKeyHex: context.roomKeyHex,
      key,
      contentType: encryptedContentType,
      contentLength: chunkedEnvelopeSize(meta.size),
    })
    if (exists) return

    const fileBytes = await readFile(realPath)
    if (fileBytes.byteLength !== meta.size) throw new RelayUploadError('file changed while staging')
    const encrypted = await encryptBytesChunked(fileKeys.aesKey, fileBytes, key, fileKeys.channelKeyHex)
    const putBody: BodyInit = onProgress
      ? (countingStream(encrypted, onProgress) as unknown as BodyInit)
      : (encrypted as unknown as BodyInit)
    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      body: putBody,
      ...(onProgress ? { duplex: 'half' } : {}),
      headers: {
        'content-type': encryptedContentType,
        'content-length': String(encrypted.byteLength),
      },
    } as RequestInit)
    if (!putRes.ok) {
      const text = await safeText(putRes)
      throw new RelayUploadError(`R2 PUT failed: ${putRes.status} ${text}`, putRes.status)
    }
  })

  const downloadResult = await fetchDownloadUrl({
    relayHttpUrl: context.relayHttpUrl,
    channelKeyHex: context.roomKeyHex,
    key,
  })
  return {
    downloadUrl: downloadResult.url,
    expiresAt: downloadResult.expiresAt,
    key,
    encryption: { version: 1, format: 'chunked-v1', key },
  }
}

async function fetchUploadUrl(opts: {
  relayHttpUrl: string
  channelKeyHex: string
  key: string
  contentType: string
  contentLength?: number
}): Promise<{ uploadUrl: string; exists: boolean }> {
  const ts = Date.now().toString()
  const sig = await computeHmacToken(opts.channelKeyHex, 'desktop', ts)
  const res = await fetch(`${opts.relayHttpUrl}/files/upload-url`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      channelKey: opts.channelKeyHex,
      role: 'desktop',
      ts, sig,
      key: opts.key,
      contentType: opts.contentType,
      ...(typeof opts.contentLength === 'number' ? { contentLength: opts.contentLength } : {}),
    }),
  })
  if (!res.ok) {
    throw new RelayUploadError(`upload-url failed: ${res.status} ${await safeText(res)}`, res.status)
  }
  const json = (await res.json()) as { uploadUrl?: string; exists?: boolean }
  if (!json.uploadUrl) throw new RelayUploadError('upload-url response missing uploadUrl')
  return { uploadUrl: json.uploadUrl, exists: json.exists === true }
}

async function fetchDownloadUrl(opts: {
  relayHttpUrl: string
  channelKeyHex: string
  key: string
}): Promise<{ url: string; expiresAt: number }> {
  const ts = Date.now().toString()
  const sig = await computeHmacToken(opts.channelKeyHex, 'desktop', ts)
  const res = await fetch(`${opts.relayHttpUrl}/files/download-url`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      channelKey: opts.channelKeyHex,
      role: 'desktop',
      ts, sig,
      key: opts.key,
    }),
  })
  if (!res.ok) {
    throw new RelayUploadError(`download-url failed: ${res.status} ${await safeText(res)}`, res.status)
  }
  const json = (await res.json()) as { downloadUrl?: string; expiresAt?: number }
  if (!json.downloadUrl) throw new RelayUploadError('download-url response missing downloadUrl')
  return { url: json.downloadUrl, expiresAt: json.expiresAt ?? Date.now() + 60_000 }
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = encoder.encode(input)
  const buf = await webcrypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function safeText(res: Response): Promise<string> {
  try { return await res.text() } catch { return '' }
}

export async function computeRelayUploadKey(context: RelayFileUploadContext, name: string): Promise<string> {
  const roomId = await computeRoomId(context.roomKeyHex)
  const rand = webcrypto.getRandomValues(new Uint8Array(16))
  const hash = Array.from(rand).map((b) => b.toString(16).padStart(2, '0')).join('')
  void name
  return `files/${roomId}/${hash}.bin`
}

export async function signRelayUploadUrl(context: RelayFileUploadContext, key: string): Promise<string> {
  const { uploadUrl } = await fetchUploadUrl({
    relayHttpUrl: context.relayHttpUrl,
    channelKeyHex: context.roomKeyHex,
    key,
    contentType: 'application/octet-stream',
  })
  return uploadUrl
}

export async function downloadAndDecryptRelayFile(
  context: RelayFileUploadContext,
  key: string,
  onProgress?: (loadedFraction: number) => void,
): Promise<Buffer> {
  const { url } = await fetchDownloadUrl({
    relayHttpUrl: context.relayHttpUrl,
    channelKeyHex: context.roomKeyHex,
    key,
  })
  const res = await fetch(url)
  if (!res.ok) {
    throw new RelayUploadError(`R2 GET failed: ${res.status} ${await safeText(res)}`, res.status)
  }
  const encrypted = onProgress && res.body
    ? await readBodyWithProgress(res, onProgress)
    : new Uint8Array(await res.arrayBuffer())
  const fileKeys = await fileKeysOf(context)
  const decrypted = await decryptBytesChunked(fileKeys.aesKey, encrypted, key, fileKeys.channelKeyHex)
  return Buffer.from(decrypted)
}

async function readBodyWithProgress(
  res: Response,
  onProgress: (loadedFraction: number) => void,
): Promise<Uint8Array> {
  const total = Number(res.headers.get('content-length')) || 0
  const reader = res.body!.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    received += value.length
    onProgress(total > 0 ? received / total : 0)
  }
  const out = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  onProgress(1)
  return out
}

export async function deleteRelayFile(context: RelayFileUploadContext, key: string): Promise<void> {
  const ts = Date.now().toString()
  const sig = await computeHmacToken(context.roomKeyHex, 'desktop', ts)
  const res = await fetch(`${context.relayHttpUrl}/files/delete-url`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channelKey: context.roomKeyHex, role: 'desktop', ts, sig, key }),
  })
  if (!res.ok) {
    throw new RelayUploadError(`delete-url failed: ${res.status} ${await safeText(res)}`, res.status)
  }
  const json = (await res.json()) as { deleteUrl?: string }
  if (!json.deleteUrl) throw new RelayUploadError('delete-url response missing deleteUrl')
  const del = await fetch(json.deleteUrl, { method: 'DELETE' })
  if (!del.ok && del.status !== 404) {
    throw new RelayUploadError(`R2 DELETE failed: ${del.status} ${await safeText(del)}`, del.status)
  }
}

export function relayWsToHttp(url: string): string {
  if (url.startsWith('wss://')) return 'https://' + url.slice('wss://'.length)
  if (url.startsWith('ws://')) return 'http://' + url.slice('ws://'.length)
  return url
}
