import type { webcrypto } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { uploadFileToRelay, type RelayFileUploadContext } from './relay-file-uploader'

vi.mock('node:fs/promises', () => ({ readFile: vi.fn(async () => Buffer.from('file')) }))
vi.mock('./remote/remote-control-crypto', () => ({
  chunkedEnvelopeSize: (length: number) => length,
  computeRoomId: vi.fn(async () => 'room'),
  computeHmacToken: vi.fn(async () => 'sig'),
  encryptBytesChunked: vi.fn(async (_key: unknown, bytes: Uint8Array) => bytes),
  decryptBytesChunked: vi.fn(),
}))

const meta = { mimeType: 'video/mp4', size: 4, modifiedAt: 1 }
const contextFor = (channelKeyHex = 'phone-a'): RelayFileUploadContext => ({
  roomKeyHex: 'host',
  relayHttpUrl: 'https://relay',
  fileKeys: Promise.resolve({ channelKeyHex, aesKey: {} as webcrypto.CryptoKey }),
})

let putStatus = 200
const staged = new Set<string>()
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) as { key: string } : null
  if (url.endsWith('/files/upload-url')) {
    return Response.json({ uploadUrl: `https://r2/put/${body!.key}`, ...(staged.has(body!.key) ? { exists: true } : {}) })
  }
  if (url.endsWith('/files/download-url')) return Response.json({ downloadUrl: 'https://r2/get', expiresAt: 9 })
  if (putStatus === 200) staged.add(url.slice('https://r2/put/'.length))
  return new Response(null, { status: putStatus })
})
const puts = () => fetchMock.mock.calls.filter(([url]) => url.startsWith('https://r2/put/')).length

let session = 0
let sessionId = ''
beforeEach(() => {
  putStatus = 200
  sessionId = `s${++session}`
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockClear()
  vi.mocked(readFile).mockClear()
})

describe('uploadFileToRelay', () => {
  it('stages one object per file version in a conversation', async () => {
    const [a, b] = await Promise.all([
      uploadFileToRelay('/f', meta, sessionId, contextFor()),
      uploadFileToRelay('/f', meta, sessionId, contextFor()),
    ])
    const c = await uploadFileToRelay('/f', meta, sessionId, contextFor())
    expect(puts()).toBe(1)
    expect(readFile).toHaveBeenCalledTimes(1)
    expect(new Set([a.key, b.key, c.key]).size).toBe(1)
    expect(a.key).toMatch(/^files\/room\/[0-9a-f]{32}\.bin$/)
    expect(c.downloadUrl).toBe('https://r2/get')
  })

  it('stages separately for a new file version, conversation or phone', async () => {
    const base = await uploadFileToRelay('/f', meta, sessionId, contextFor())
    const keys = await Promise.all([
      uploadFileToRelay('/f', { ...meta, modifiedAt: 2 }, sessionId, contextFor()),
      uploadFileToRelay('/f', meta, `${sessionId}-other`, contextFor()),
      uploadFileToRelay('/f', meta, sessionId, contextFor('phone-b')),
    ])
    expect(new Set([base.key, ...keys.map((r) => r.key)]).size).toBe(4)
    expect(puts()).toBe(4)
  })

  it('uploads again to the same key when the relay no longer has it', async () => {
    const first = await uploadFileToRelay('/f', meta, sessionId, contextFor())
    staged.clear()
    const second = await uploadFileToRelay('/f', meta, sessionId, contextFor())
    expect(second.key).toBe(first.key)
    expect(puts()).toBe(2)
  })

  it('retries after a failed upload', async () => {
    putStatus = 500
    await expect(uploadFileToRelay('/f', meta, sessionId, contextFor())).rejects.toThrow('R2 PUT failed')
    putStatus = 200
    await uploadFileToRelay('/f', meta, sessionId, contextFor())
    expect(puts()).toBe(2)
  })

  it('refuses a file that changed after it was measured', async () => {
    await expect(uploadFileToRelay('/f', { ...meta, size: 5 }, sessionId, contextFor())).rejects.toThrow('file changed')
    expect(puts()).toBe(0)
  })
})
