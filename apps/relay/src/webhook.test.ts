import { describe, it, expect, vi } from 'vitest'
import worker, { RelaySession } from './index'
import { computeHmacToken, computeRoomId } from './auth'
import { meshRoomId } from './mesh-owner'
import { WEBHOOK_GRACE_STORAGE_KEY } from './webhook-forward'
import { meshWebhookMessage } from './webhook-token'
import { asState, asWebSocket, createMockState, createMockWebSocket } from './test-durable-object'

const CHANNEL_KEY = 'b'.repeat(64)
const HOOK_ID = 'whk_test_hook_1234567890'
const OTHER_HOOK_ID = 'whk_other_hook_1234567890'
const ROUTING_SECRET = 'test-routing-secret-key'

function createSessionNamespace(envRef: { current: Record<string, unknown> }) {
  const map = new Map<string, RelaySession & { _state: ReturnType<typeof createMockState> }>()
  const getSpy = vi.fn((id: DurableObjectId) => {
    const key = String(id)
    let instance = map.get(key)
    if (!instance) {
      const state = createMockState()
      const session = new RelaySession(asState(state), envRef.current as never)
      instance = Object.assign(session, { _state: state })
      map.set(key, instance)
    }
    return instance as unknown as DurableObjectStub
  })
  return {
    idFromName: (name: string) => name as unknown as DurableObjectId,
    get: getSpy,
    _map: map,
    _getSpy: getSpy,
  }
}

function makeRelayEnv(overrides: Record<string, unknown> = {}) {
  const envRef: { current: Record<string, unknown> } = { current: {} }
  const sessions = createSessionNamespace(envRef)
  const env = {
    RELAY_SESSION: sessions,
    PAIRING_SESSION: {},
    WEBHOOK_ROUTING_SECRET: ROUTING_SECRET,
    WEBHOOK_OFFLINE_GRACE_SECONDS: '600',
    ...overrides,
  }
  envRef.current = env
  return { env: env as never, sessions }
}

async function mintToken(env: never, hookId: string, channelKey = CHANNEL_KEY): Promise<string> {
  const ts = Date.now().toString()
  const sig = await computeHmacToken(channelKey, 'desktop', ts)
  const res = await worker.fetch(
    new Request('https://relay.test/hooks/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channelKey, role: 'desktop', ts, sig, hookId }),
    }),
    env,
  )
  expect(res.status).toBe(200)
  const json = (await res.json()) as { tokens: Record<string, string> }
  return json.tokens[hookId]!
}

function bytesToHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

describe('relay stateless webhook tokens and offline grace', () => {
  it('serves /.well-known/mcp-webhook-receiver.json', async () => {
    const { env } = makeRelayEnv()
    const res = await worker.fetch(new Request('https://relay.test/.well-known/mcp-webhook-receiver.json'), env)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ receivers: ['/hooks/'] })
  })

  it('rejects forged or malformed tokens at the Worker edge with zero DO calls', async () => {
    const { env, sessions } = makeRelayEnv()
    const res1 = await worker.fetch(
      new Request('https://relay.test/hooks/whk_forged_not_valid_ciphertext_123456', { method: 'POST', body: '{}' }),
      env,
    )
    expect(res1.status).toBe(404)
    expect(sessions._getSpy).not.toHaveBeenCalled()
  })

  it('mints deterministic opaque tokens without exposing roomId', async () => {
    const { env, sessions } = makeRelayEnv()
    const roomId = await computeRoomId(CHANNEL_KEY)
    const token1 = await mintToken(env, HOOK_ID)
    const token2 = await mintToken(env, HOOK_ID)
    expect(token1).toBe(token2)
    expect(token1).toMatch(/^whk_/)
    expect(token1).not.toContain(roomId)
    expect(sessions._getSpy).not.toHaveBeenCalled()
  })

  it('forwards synced active hooks over WS and returns 404 for unsynced hooks while online', async () => {
    const { env, sessions } = makeRelayEnv()
    const roomId = await computeRoomId(CHANNEL_KEY)
    const token = await mintToken(env, HOOK_ID)
    const inactiveToken = await mintToken(env, OTHER_HOOK_ID)

    const session = sessions.get(sessions.idFromName(roomId)) as unknown as RelaySession & {
      _state: ReturnType<typeof createMockState>
    }
    const desktopWs = createMockWebSocket()
    session._state.acceptWebSocket(desktopWs, ['desktop'])
    desktopWs.serializeAttachment({ room: roomId })

    await session.webSocketMessage(
      asWebSocket(desktopWs),
      JSON.stringify({ type: 'webhook_sync', hookIds: [HOOK_ID] }),
    )
    const syncedFrame = JSON.parse(desktopWs.send.mock.calls[0]![0] as string) as {
      type: string
      tokens: Record<string, string>
    }
    expect(syncedFrame.type).toBe('webhook_synced')
    expect(syncedFrame.tokens[HOOK_ID]).toBe(token)

    desktopWs.send.mockReset()
    const inactiveRes = await worker.fetch(
      new Request(`https://relay.test/hooks/${inactiveToken}`, { method: 'POST', body: '{}' }),
      env,
    )
    expect(inactiveRes.status).toBe(404)
    expect(desktopWs.send).not.toHaveBeenCalled()

    desktopWs.send.mockImplementation((raw: string) => {
      const msg = JSON.parse(raw) as {
        type: string
        deliveryId: string
        hookId: string
        query: Record<string, string>
        headers: Record<string, string>
        rawBodyBase64: string
      }
      expect(msg.type).toBe('webhook_request')
      expect(msg.hookId).toBe(HOOK_ID)
      expect(msg.query).toEqual({ source: 'github' })
      expect(msg.headers['x-hub-signature-256']).toBe('sha256=abc')
      expect(atob(msg.rawBodyBase64)).toBe('{"action":"opened"}')

      void session.webSocketMessage(
        asWebSocket(desktopWs),
        JSON.stringify({
          type: 'webhook_response',
          deliveryId: msg.deliveryId,
          status: 202,
          headers: { 'x-superone-test': 'ok', 'set-cookie': 'blocked=1' },
          body: JSON.stringify({ challenge: 'echoed' }),
        }),
      )
    })

    const res = await worker.fetch(
      new Request(`https://relay.test/hooks/${token}?source=github`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=abc' },
        body: '{"action":"opened"}',
      }),
      env,
    )
    expect(res.status).toBe(202)
    expect(res.headers.get('x-superone-test')).toBe('ok')
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(await res.json()).toEqual({ challenge: 'echoed' })
  })

  it('returns 503 during offline grace window and auto-revokes to 404 after expiry', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-13T00:00:00.000Z'))
      const { env, sessions } = makeRelayEnv({ WEBHOOK_OFFLINE_GRACE_SECONDS: '300' })
      const roomId = await computeRoomId(CHANNEL_KEY)
      const token = await mintToken(env, HOOK_ID)

      const session = sessions.get(sessions.idFromName(roomId)) as unknown as RelaySession & {
        _state: ReturnType<typeof createMockState>
      }
      const desktopWs = createMockWebSocket()
      session._state.acceptWebSocket(desktopWs, ['desktop'])
      desktopWs.serializeAttachment({ room: roomId })

      await session.webSocketMessage(
        asWebSocket(desktopWs),
        JSON.stringify({ type: 'webhook_sync', hookIds: [HOOK_ID] }),
      )

      desktopWs.readyState = WebSocket.CLOSING
      await session.webSocketClose(asWebSocket(desktopWs))
      expect(session._state._kv.has(WEBHOOK_GRACE_STORAGE_KEY)).toBe(true)

      vi.advanceTimersByTime(120_000)
      const duringGrace = await worker.fetch(
        new Request(`https://relay.test/hooks/${token}`, { method: 'POST', body: '{}' }),
        env,
      )
      expect(duringGrace.status).toBe(503)
      expect(await duringGrace.json()).toEqual({ error: 'node_offline' })

      vi.advanceTimersByTime(181_000)
      const afterGrace = await worker.fetch(
        new Request(`https://relay.test/hooks/${token}`, { method: 'POST', body: '{}' }),
        env,
      )
      expect(afterGrace.status).toBe(404)
      expect(session._state._kv.has(WEBHOOK_GRACE_STORAGE_KEY)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('immediately revokes on disconnect when grace window is 0', async () => {
    const { env, sessions } = makeRelayEnv({ WEBHOOK_OFFLINE_GRACE_SECONDS: '0' })
    const roomId = await computeRoomId(CHANNEL_KEY)
    const token = await mintToken(env, HOOK_ID)
    const session = sessions.get(sessions.idFromName(roomId)) as unknown as RelaySession & {
      _state: ReturnType<typeof createMockState>
    }
    const desktopWs = createMockWebSocket()
    session._state.acceptWebSocket(desktopWs, ['desktop'])
    desktopWs.serializeAttachment({ room: roomId })
    await session.webSocketMessage(
      asWebSocket(desktopWs),
      JSON.stringify({ type: 'webhook_sync', hookIds: [HOOK_ID] }),
    )
    desktopWs.readyState = WebSocket.CLOSING
    await session.webSocketClose(asWebSocket(desktopWs))

    const res = await worker.fetch(
      new Request(`https://relay.test/hooks/${token}`, { method: 'POST', body: '{}' }),
      env,
    )
    expect(res.status).toBe(404)
    expect(session._state._kv.has(WEBHOOK_GRACE_STORAGE_KEY)).toBe(false)
  })

  it('rejects oversized webhook payloads with 413 before hitting DO', async () => {
    const { env, sessions } = makeRelayEnv()
    const token = await mintToken(env, HOOK_ID)
    const res = await worker.fetch(
      new Request(`https://relay.test/hooks/${token}`, {
        method: 'POST',
        body: 'x'.repeat(256 * 1024 + 1),
      }),
      env,
    )
    expect(res.status).toBe(413)
    expect(sessions._getSpy).not.toHaveBeenCalled()
  })

  it('supports Ed25519 mesh owner token minting', async () => {
    const { env } = makeRelayEnv()
    const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair
    const rawPub = new Uint8Array((await crypto.subtle.exportKey('raw', keyPair.publicKey)) as ArrayBuffer)
    const roomId = await meshRoomId(rawPub)
    const publicKey = bytesToHex(rawPub.buffer)
    const ts = Date.now().toString()
    const sigBytes = await crypto.subtle.sign(
      'Ed25519',
      keyPair.privateKey,
      meshWebhookMessage(roomId, 'tokens', [HOOK_ID], ts),
    )

    const res = await worker.fetch(
      new Request('https://relay.test/hooks/tokens', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          roomId,
          publicKey,
          ts,
          sig: bytesToHex(sigBytes),
          hookIds: [HOOK_ID],
        }),
      }),
      env,
    )
    expect(res.status).toBe(200)
    const json = (await res.json()) as { tokens: Record<string, string> }
    expect(json.tokens[HOOK_ID]).toMatch(/^whk_/)
  })

  it('rejects token minting and webhook ingress with 503 when WEBHOOK_ROUTING_SECRET is missing', async () => {
    const { env } = makeRelayEnv({ WEBHOOK_ROUTING_SECRET: undefined })
    const ts = Date.now().toString()
    const sig = await computeHmacToken(CHANNEL_KEY, 'desktop', ts)
    const tokenRes = await worker.fetch(
      new Request('https://relay.test/hooks/tokens', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channelKey: CHANNEL_KEY, role: 'desktop', ts, sig, hookId: HOOK_ID }),
      }),
      env,
    )
    expect(tokenRes.status).toBe(503)

    const ingressRes = await worker.fetch(
      new Request('https://relay.test/hooks/whk_any_token_123456', { method: 'POST', body: '{}' }),
      env,
    )
    expect(ingressRes.status).toBe(503)
  })

  it('returns 502 instead of hanging when webhook_response has invalid headers', async () => {
    const { env, sessions } = makeRelayEnv()
    const roomId = await computeRoomId(CHANNEL_KEY)
    const token = await mintToken(env, HOOK_ID)
    const session = sessions.get(sessions.idFromName(roomId)) as unknown as RelaySession & {
      _state: ReturnType<typeof createMockState>
    }
    const desktopWs = createMockWebSocket()
    session._state.acceptWebSocket(desktopWs, ['desktop'])
    desktopWs.serializeAttachment({ room: roomId })

    await session.webSocketMessage(
      asWebSocket(desktopWs),
      JSON.stringify({ type: 'webhook_sync', hookIds: [HOOK_ID] }),
    )

    desktopWs.send.mockImplementation((raw: string) => {
      const msg = JSON.parse(raw) as { type: string; deliveryId: string }
      if (msg.type !== 'webhook_request') return
      void session.webSocketMessage(
        asWebSocket(desktopWs),
        JSON.stringify({
          type: 'webhook_response',
          deliveryId: msg.deliveryId,
          status: 200,
          headers: { 'x-bad-header': 'bad\r\nvalue' },
          body: 'ok',
        }),
      )
    })

    const res = await worker.fetch(
      new Request(`https://relay.test/hooks/${token}`, { method: 'POST', body: '{}' }),
      env,
    )
    expect(res.status).toBe(502)
  })
})
