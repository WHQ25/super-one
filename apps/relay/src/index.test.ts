import { describe, it, expect } from 'vitest'
import worker from './index'
import { computeHmacToken, computeRoomId } from './auth'

const R2_ENV = {
  R2_ACCOUNT_ID: 'acct',
  R2_BUCKET_NAME: 'bucket',
  R2_ACCESS_KEY_ID: 'akid',
  R2_SECRET_ACCESS_KEY: 'secret',
} as const

const CHANNEL_KEY = 'a'.repeat(64)

function makeEnv(overrides: Record<string, unknown> = {}) {
  return { ...R2_ENV, RELAY_SESSION: {}, PAIRING_SESSION: {}, ...overrides } as never
}

async function deleteUrlRequest(body: Record<string, unknown>) {
  return new Request('https://relay.test/files/delete-url', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('relay /files/delete-url', () => {
  it('returns a presigned DELETE url for a valid desktop request', async () => {
    const ts = Date.now().toString()
    const sig = await computeHmacToken(CHANNEL_KEY, 'desktop', ts)
    const roomId = await computeRoomId(CHANNEL_KEY)
    const key = `files/${roomId}/abcdef.bin`

    const res = await worker.fetch(await deleteUrlRequest({ channelKey: CHANNEL_KEY, role: 'desktop', ts, sig, key }), makeEnv())
    expect(res.status).toBe(200)
    const json = (await res.json()) as { deleteUrl?: string }
    expect(json.deleteUrl).toMatch(/^https:\/\/acct\.r2\.cloudflarestorage\.com\/bucket\/files\//)
    expect(json.deleteUrl).toMatch(/X-Amz-Signature=/)
  })

  it('rejects the mobile role', async () => {
    const ts = Date.now().toString()
    const sig = await computeHmacToken(CHANNEL_KEY, 'mobile', ts)
    const roomId = await computeRoomId(CHANNEL_KEY)
    const key = `files/${roomId}/abcdef.bin`

    const res = await worker.fetch(await deleteUrlRequest({ channelKey: CHANNEL_KEY, role: 'mobile', ts, sig, key }), makeEnv())
    expect(res.status).toBe(400)
  })

  it('rejects a key outside the channel room prefix', async () => {
    const ts = Date.now().toString()
    const sig = await computeHmacToken(CHANNEL_KEY, 'desktop', ts)
    const res = await worker.fetch(
      await deleteUrlRequest({ channelKey: CHANNEL_KEY, role: 'desktop', ts, sig, key: 'files/other-room/abcdef.bin' }),
      makeEnv(),
    )
    expect(res.status).toBe(403)
  })

  it('returns 503 when R2 is not configured', async () => {
    const ts = Date.now().toString()
    const sig = await computeHmacToken(CHANNEL_KEY, 'desktop', ts)
    const roomId = await computeRoomId(CHANNEL_KEY)
    const key = `files/${roomId}/abcdef.bin`
    const env = makeEnv({ R2_ACCOUNT_ID: '', R2_BUCKET_NAME: '', R2_ACCESS_KEY_ID: '', R2_SECRET_ACCESS_KEY: '' })
    const res = await worker.fetch(await deleteUrlRequest({ channelKey: CHANNEL_KEY, role: 'desktop', ts, sig, key }), env)
    expect(res.status).toBe(503)
  })
})

describe('relay /files/upload-url', () => {
  const HOUR = 3_600_000

  async function uploadUrl(env: Record<string, unknown>) {
    const ts = Date.now().toString()
    const sig = await computeHmacToken(CHANNEL_KEY, 'desktop', ts)
    const key = `files/${await computeRoomId(CHANNEL_KEY)}/abcdef.bin`
    const res = await worker.fetch(new Request('https://relay.test/files/upload-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channelKey: CHANNEL_KEY, role: 'desktop', ts, sig, key }),
    }), makeEnv(env))
    expect(res.status).toBe(200)
    return (await res.json()) as { uploadUrl?: string; exists?: boolean }
  }
  const bucketWith = (ageMs: number | null) => ({
    head: async () => (ageMs === null ? null : { uploaded: new Date(Date.now() - ageMs) }),
  })

  it('reports a staged object that outlives its download', async () => {
    const json = await uploadUrl({ FILE_STAGING: bucketWith(HOUR), FILE_STAGING_MAX_AGE_HOURS: '24' })
    expect(json).toMatchObject({ exists: true, uploadUrl: expect.stringMatching(/X-Amz-Signature=/) })
  })

  it.each([
    ['missing object', { FILE_STAGING: bucketWith(null), FILE_STAGING_MAX_AGE_HOURS: '24' }],
    ['object near expiry', { FILE_STAGING: bucketWith(24 * HOUR - 60_000), FILE_STAGING_MAX_AGE_HOURS: '24' }],
    ['unset max age', { FILE_STAGING: bucketWith(HOUR) }],
    ['failing bucket', { FILE_STAGING: { head: async () => { throw new Error('down') } }, FILE_STAGING_MAX_AGE_HOURS: '24' }],
  ])('asks for an upload on %s', async (_case, env) => {
    const json = await uploadUrl(env)
    expect(json.exists).toBeUndefined()
    expect(json.uploadUrl).toMatch(/X-Amz-Signature=/)
  })
})
