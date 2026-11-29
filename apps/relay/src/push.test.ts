import { afterEach, describe, expect, it, vi } from 'vitest'
import worker from './index'
import { computeHmacToken } from './auth'
import { EXPO_PUSH_URL, sendPushes } from './push'

const CHANNEL_KEY = 'b'.repeat(64)
const TOKEN = 'ExponentPushToken[abcdefghijklmnop]'
const message = { to: TOKEN, title: 'CI bot', body: 'Needs you — open SuperOne to reply.', data: { sessionId: 's1', route: 'pairing-1' } }

function env(overrides: Record<string, unknown> = {}) {
  return { RELAY_SESSION: {}, PAIRING_SESSION: {}, ...overrides } as never
}

async function pushBody(role: string, messages: unknown) {
  const ts = Date.now().toString()
  const sig = await computeHmacToken(CHANNEL_KEY, role, ts)
  return { channelKey: CHANNEL_KEY, role, ts, sig, messages }
}

function pushRequest(body: unknown) {
  return new Request('https://relay.test/push/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

afterEach(() => { vi.unstubAllGlobals() })

describe('relay /push/send', () => {
  it('forwards a signed desktop batch to Expo with the access token and maps tickets', async () => {
    const fetchMock = vi.fn(async () => Response.json({ data: [{ status: 'ok', id: 't1' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const res = await worker.fetch(pushRequest(await pushBody('desktop', [message])), env({ EXPO_ACCESS_TOKEN: 'expo-secret' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ tickets: [{ status: 'ok' }] })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(EXPO_PUSH_URL)
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer expo-secret')
    expect(JSON.parse(String(init.body))).toEqual([{ ...message, sound: 'default', priority: 'high' }])
  })

  it('refuses a phone, a bad signature and a malformed batch', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    expect((await worker.fetch(pushRequest(await pushBody('mobile', [message])), env())).status).toBe(400)
    expect((await worker.fetch(pushRequest({ ...(await pushBody('desktop', [message])), sig: '00' }), env())).status).toBe(403)
    expect((await worker.fetch(pushRequest(await pushBody('desktop', [{ ...message, to: 'not-a-token' }])), env())).status).toBe(400)
    expect((await worker.fetch(pushRequest(await pushBody('desktop', Array(11).fill(message))), env())).status).toBe(400)
    expect((await worker.fetch(pushRequest(await pushBody('desktop', [{ ...message, data: {} }])), env())).status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('sendPushes', () => {
  it('reports a token Expo no longer knows so the desktop can drop it', async () => {
    const fetchFn = vi.fn(async () => Response.json({ data: [{ status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }] }))
    const res = await sendPushes([message], {}, fetchFn as unknown as typeof fetch)
    expect(await res.json()).toEqual({ tickets: [{ status: 'error', error: 'DeviceNotRegistered', message: 'gone' }] })
    expect(((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>).authorization).toBeUndefined()
  })

  it('answers 502 when Expo fails', async () => {
    const res = await sendPushes([message], {}, (async () => new Response('down', { status: 500 })) as unknown as typeof fetch)
    expect(res.status).toBe(502)
  })
})
