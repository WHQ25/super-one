import { generateKeyPairSync } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { sockets, MockWebSocket } = vi.hoisted(() => {
  const OPEN = 1
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- vi.hoisted runs before imports, so the module is required synchronously
  const { EventEmitter } = require('node:events') as typeof import('node:events')
  const sockets: Array<
    InstanceType<typeof EventEmitter> & {
      readyState: number
      send: ReturnType<typeof vi.fn>
      close: ReturnType<typeof vi.fn>
      url: string
    }
  > = []

  class MockWebSocket extends EventEmitter {
    static OPEN = OPEN
    readyState = 0
    send = vi.fn()
    close = vi.fn(() => {
      this.readyState = 3
    })
    constructor(
      public url: string,
      _opts?: { headers?: Record<string, string> },
    ) {
      super()
      sockets.push(this as (typeof sockets)[number])
      queueMicrotask(() => {
        this.readyState = OPEN
        this.emit('open')
      })
    }
  }

  return { sockets, MockWebSocket }
})

vi.mock('ws', () => ({ default: MockWebSocket }))

vi.mock('@superone/runtime/server/secure-channel-client', async () => {
  const actual = await vi.importActual<typeof import('@superone/runtime/server/secure-channel-client')>(
    '@superone/runtime/server/secure-channel-client',
  )
  return { ...actual, establishSecureChannel: vi.fn(actual.establishSecureChannel) }
})

import { establishSecureChannel, type SecureChannel } from '@superone/runtime/server/secure-channel-client'
import { NodeRpcClient } from './node-rpc-client'

function lastSocket() {
  const ws = sockets[sockets.length - 1]
  if (!ws) throw new Error('no socket')
  return ws
}

function generateEd25519Pem(): string {
  const { privateKey } = generateKeyPairSync('ed25519')
  return privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
}

async function connectClient(opts: {
  supervised?: boolean
  onUnexpectedDisconnect?: (error: string) => void
  heartbeatIntervalMs?: number
}) {
  const client = new NodeRpcClient({
    baseUrl: 'http://127.0.0.1:7788',
    devicePrivateKeyPem: generateEd25519Pem(),
    getWsTicket: async () => 'ticket.abc',
    expectedEnvironmentId: 'env-1',
    supervised: opts.supervised,
    onUnexpectedDisconnect: opts.onUnexpectedDisconnect,
    heartbeatIntervalMs: opts.heartbeatIntervalMs,
  })
  const connectPromise = client.connect()
  await new Promise((r) => setTimeout(r, 0))
  const ws = lastSocket()
  const sent = ws.send.mock.calls[0]?.[0] as string
  const hs = JSON.parse(sent) as { requestId: string }
  ws.emit(
    'message',
    Buffer.from(JSON.stringify({ type: 'handshake_ok', requestId: hs.requestId })),
  )
  await connectPromise
  return { client, ws }
}

/** Frames the client pushed on the socket, excluding the handshake. */
function sentFrames(ws: ReturnType<typeof lastSocket>): Array<{ type?: string; requestId?: string }> {
  return ws.send.mock.calls
    .map((c) => JSON.parse(c[0] as string) as { type?: string; requestId?: string })
    .filter((m) => m.type !== 'handshake')
}

describe('NodeRpcClient disconnect signaling', () => {
  it('keeps an App provider RPC pending while user input exceeds the ordinary RPC budget', async () => {
    const { client } = await connectClient({ supervised: true })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const call = client.rpc('mcpApps.provider', { operation: 'callTool' })
      const rejection = expect(call).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(600_000)
      expect(client.connected).toBe(true)
      client.close()
      await rejection
      expect(sockets).toHaveLength(1)
    } finally { client.close(); vi.useRealTimers() }
  })
  it('assigns an idempotency key to a session settings mutation', async () => {
    const { client, ws } = await connectClient({ supervised: true })
    const request = client.rpc('session.patchSettings', { sessionId: 'new', settings: { model: 'sonnet' } })
    const rejection = expect(request).rejects.toThrow()
    const frame = JSON.parse(ws.send.mock.calls.at(-1)![0])
    expect(frame.idempotencyKey).toEqual(expect.any(String))
    client.close()
    await rejection
  })

  it.each([
    ['plugins.setEnabled', { projectId: 'p', key: 'a@m', enabled: false }, true],
    ['mcp.toggle', { projectId: 'p', name: 'x', enabled: true }, true],
    ['codex.setAuth', { projectId: 'p', mode: 'auto' }, true],
    ['session.modUi', { sessionId: 's', op: 'press', request: {} }, true],
    ['session.modUi', { sessionId: 's', op: 'render', request: {} }, false],
    ['plugins.list', { projectId: 'p' }, false],
  ])('keys %s exactly when the node requires it', async (method, payload, keyed) => {
    const { client, ws } = await connectClient({ supervised: true })
    const request = client.rpc(method, payload)
    const rejection = expect(request).rejects.toThrow()
    const frame = JSON.parse(ws.send.mock.calls.at(-1)![0])
    expect(typeof frame.idempotencyKey === 'string').toBe(keyed)
    client.close()
    await rejection
  })

  it('does not resend an App tool when the socket loses its completion reply', async () => {
    const { client, ws } = await connectClient({ supervised: false })
    const call = client.rpc('mcpApps.provider', { operation: 'callTool' })
    const rejection = expect(call).rejects.toThrow()
    ws.readyState = 3
    ws.emit('close')
    await rejection
    expect(sockets).toHaveLength(1)
    expect(sentFrames(ws)).toHaveLength(1)
    client.close()
  })

  afterEach(() => {
    sockets.length = 0
    vi.clearAllMocks()
    vi.mocked(establishSecureChannel).mockReset()
  })

  it('emits onUnexpectedDisconnect once when the promoted socket closes', async () => {
    const onUnexpectedDisconnect = vi.fn()
    const { client, ws } = await connectClient({
      supervised: true,
      onUnexpectedDisconnect,
    })
    expect(client.connected).toBe(true)
    ws.emit('close')
    expect(onUnexpectedDisconnect).toHaveBeenCalledTimes(1)
    expect(onUnexpectedDisconnect).toHaveBeenCalledWith('websocket closed')
    expect(client.connected).toBe(false)
  })

  it('does not emit on explicit close()', async () => {
    const onUnexpectedDisconnect = vi.fn()
    const { client } = await connectClient({
      supervised: true,
      onUnexpectedDisconnect,
    })
    client.close()
    expect(onUnexpectedDisconnect).not.toHaveBeenCalled()
  })

  it('supervised rpc does not self-dial after close', async () => {
    const { client, ws } = await connectClient({ supervised: true })
    ws.emit('close')
    await expect(client.rpc('environment.health')).rejects.toMatchObject({
      message: expect.stringMatching(/not connected|websocket closed/),
    })
    expect(sockets).toHaveLength(1)
  })

  it('setBaseUrl updates the target while idle', () => {
    const client = new NodeRpcClient({
      baseUrl: 'http://127.0.0.1:1111',
      devicePrivateKeyPem: generateEd25519Pem(),
      getWsTicket: async () => 'ticket.abc',
    })
    client.setBaseUrl('http://127.0.0.1:2222/')
    expect(client.getBaseUrl()).toBe('http://127.0.0.1:2222')
  })

  it('setBaseUrl throws while connected', async () => {
    const { client } = await connectClient({})
    expect(() => client.setBaseUrl('http://127.0.0.1:3333')).toThrow(/setBaseUrl/)
    client.close()
  })

  it('does not spend the handshake budget on an old-node ticket fetch', async () => {
    vi.useFakeTimers()
    const channel = {
      seal: (msg: unknown) => Buffer.from(JSON.stringify(msg)),
      open: (data: Buffer) => JSON.parse(Buffer.from(data).toString()),
      sealBytes: (data: Uint8Array) => Buffer.from(data),
      openBytes: (data: Buffer) => data,
    } as unknown as SecureChannel
    vi.mocked(establishSecureChannel).mockResolvedValueOnce({ channel, ready: { type: 'channel_ready', inlineAuth: false } })
    let releaseTicket: ((ticket: string) => void) | undefined
    let settled = false
    const client = new NodeRpcClient({
      baseUrl: 'http://127.0.0.1:7788',
      devicePrivateKeyPem: generateEd25519Pem(),
      channel: { keyId: 'k', secretHex: 'ab'.repeat(32) },
      heartbeatIntervalMs: 0,
      getWsTicket: () => new Promise((resolve) => { releaseTicket = resolve }),
      authorizeInline: async () => { throw new Error('old node must not use inline auth') },
    })
    try {
      void client.connect().then(() => { settled = true }, () => { settled = true })
      for (let i = 0; i < 20 && !releaseTicket; i++) await Promise.resolve()
      expect(releaseTicket).toBeTypeOf('function')
      await vi.advanceTimersByTimeAsync(16_000)
      expect(settled).toBe(false)
      releaseTicket!('ticket.abc')
      for (let i = 0; i < 10; i++) await Promise.resolve()
      await vi.advanceTimersByTimeAsync(13_000)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(settled).toBe(true)
    } finally {
      client.close()
      vi.useRealTimers()
    }
  })

  it('rejects a pending inline auth exchange when the connect fails', async () => {
    const channel = {
      seal: () => Buffer.from('sealed'),
      open: () => ({}),
      sealBytes: (data: Uint8Array) => Buffer.from(data),
      openBytes: (data: Buffer) => data,
    } as unknown as SecureChannel
    vi.mocked(establishSecureChannel).mockResolvedValueOnce({ channel, ready: { type: 'channel_ready', inlineAuth: true } })
    let exchangeStarted = false
    let exchangeDone = false
    const client = new NodeRpcClient({
      baseUrl: 'http://127.0.0.1:7788',
      devicePrivateKeyPem: generateEd25519Pem(),
      channel: { keyId: 'k', secretHex: 'ab'.repeat(32) },
      heartbeatIntervalMs: 0,
      getWsTicket: async () => { throw new Error('inline node must not fetch a header ticket') },
      authorizeInline: async (exchange) => {
        exchangeStarted = true
        try {
          await exchange({ path: '/v1/ws-ticket', body: {} })
          return 'ticket'
        } finally {
          exchangeDone = true
        }
      },
    })
    const connectPromise = client.connect()
    const rejection = expect(connectPromise).rejects.toThrow(/socket lost/)
    for (let i = 0; i < 20 && !exchangeStarted; i++) await Promise.resolve()
    expect(exchangeStarted).toBe(true)
    expect(exchangeDone).toBe(false)
    lastSocket().emit('error', new Error('socket lost'))
    await rejection
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(exchangeDone).toBe(true)
    client.close()
  })

  it('invalidateTransport drops the socket without firing unexpected disconnect', async () => {
    const onUnexpectedDisconnect = vi.fn()
    const { client, ws } = await connectClient({
      supervised: true,
      onUnexpectedDisconnect,
    })
    expect(client.connected).toBe(true)
    client.invalidateTransport('probe failed')
    expect(client.connected).toBe(false)
    expect(onUnexpectedDisconnect).not.toHaveBeenCalled()
    // After invalidate, setBaseUrl is allowed again.
    client.setBaseUrl('http://127.0.0.1:9999')
    expect(client.getBaseUrl()).toBe('http://127.0.0.1:9999')
    // Stale close event must not fire after listeners removed.
    ws.emit('close')
    expect(onUnexpectedDisconnect).not.toHaveBeenCalled()
    client.close()
  })
})

/**
 * An SSH-forwarded socket can die without ever emitting 'close' (the tunnel is
 * gone but readyState stays OPEN). Without these signals the supervisor stays in
 * `connected` forever and every send silently times out.
 */
describe('NodeRpcClient half-open transport detection', () => {
  afterEach(() => {
    sockets.length = 0
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  it('rejects one rpc on deadline and drops the socket only after the liveness probe', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onUnexpectedDisconnect = vi.fn()
    const { client, ws } = await connectClient({
      supervised: true,
      onUnexpectedDisconnect,
      heartbeatIntervalMs: 0,
    })
    expect(client.connected).toBe(true)

    // Server never answers — exactly what a dead tunnel looks like to the client.
    const pending = client.rpc('environment.health').catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(16_000)
    const err = (await pending) as Error & { transport?: boolean }

    expect(err.message).toMatch(/rpc timeout/)
    expect(err.transport).toBe(false)
    expect(onUnexpectedDisconnect).not.toHaveBeenCalled()
    expect(client.connected).toBe(true)
    expect(sentFrames(ws).filter((frame) => frame.type === 'ping')).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(onUnexpectedDisconnect).toHaveBeenCalledTimes(1)
    expect(client.connected).toBe(false)
  })

  it('keeps the socket when any frame answers the timeout probe', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onUnexpectedDisconnect = vi.fn()
    const { client, ws } = await connectClient({
      supervised: true,
      onUnexpectedDisconnect,
      heartbeatIntervalMs: 0,
    })
    const pending = client.rpc('environment.health').catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(16_000)
    expect((await pending).message).toMatch(/rpc timeout/)
    const ping = sentFrames(ws).find((frame) => frame.type === 'ping')
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'pong', requestId: ping?.requestId })))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(onUnexpectedDisconnect).not.toHaveBeenCalled()
    expect(client.connected).toBe(true)
    client.close()
  })

  it('does not drop an unsupervised socket when one rpc times out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { client } = await connectClient({ supervised: false, heartbeatIntervalMs: 0 })
    const pending = client.rpc('environment.health').catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(16_000)
    const err = (await pending) as Error & { transport?: boolean }
    expect(err.transport).toBe(false)
    expect(client.connected).toBe(true)
    expect(sockets).toHaveLength(1)
    client.close()
  })

  it('gives an omitSessions snapshot and git.fetch more than the short read budget', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { client } = await connectClient({ supervised: true, heartbeatIntervalMs: 0 })
    let headSettled = false
    let fetchSettled = false
    const head = client.rpc('session.snapshot', { omitSessions: true }).then(() => { headSettled = true }, () => { headSettled = true })
    const fetch = client.rpc('git.fetch', { projectId: 'p1' }).then(() => { fetchSettled = true }, () => { fetchSettled = true })
    await vi.advanceTimersByTimeAsync(16_000)
    expect(headSettled).toBe(false)
    expect(fetchSettled).toBe(false)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(headSettled).toBe(true)
    expect(fetchSettled).toBe(false)
    client.close()
    await head
    await fetch
  })

  it('gives a member\'s confirmation no deadline: it ends with the connection, not with a timer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { client } = await connectClient({ supervised: true, heartbeatIntervalMs: 0 })
    let settled: unknown = null
    const asked = client.rpc('invocation.raiseInteraction', { actionId: 'a1', question: 'Run?' }).then(
      () => { settled = 'answered' },
      (error: Error) => { settled = error.message },
    )
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(settled).toBeNull()
    client.close()
    await asked
    expect(settled).not.toBeNull()
    expect(String(settled)).not.toMatch(/timeout/)
  })

  it('does not report dead when a stale socket times out after replacement', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onUnexpectedDisconnect = vi.fn()
    const { client } = await connectClient({ supervised: true, onUnexpectedDisconnect })
    const pending = client.rpc('environment.health').catch((e: Error) => e)
    // Supervisor swaps the transport before the timeout lands.
    client.invalidateTransport('replaced')
    await vi.advanceTimersByTimeAsync(16_000)
    await pending
    expect(onUnexpectedDisconnect).not.toHaveBeenCalled()
  })

  it('sends periodic heartbeats while the socket is idle', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { client, ws } = await connectClient({ supervised: true, heartbeatIntervalMs: 1_000 })

    await vi.advanceTimersByTimeAsync(1_000)
    const pings = sentFrames(ws).filter((m) => m.type === 'ping')
    expect(pings).toHaveLength(1)

    // Answering keeps the socket healthy across further ticks.
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'pong', requestId: pings[0]!.requestId })))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(client.connected).toBe(true)
    client.close()
  })

  it('declares the transport dead after consecutive unanswered heartbeats', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onUnexpectedDisconnect = vi.fn()
    const { client } = await connectClient({
      supervised: true,
      onUnexpectedDisconnect,
      heartbeatIntervalMs: 1_000,
    })

    // Tick 1 pings; ticks 2 and 3 find it unanswered — two misses is the ceiling.
    await vi.advanceTimersByTimeAsync(3_100)

    expect(onUnexpectedDisconnect).toHaveBeenCalledTimes(1)
    expect(onUnexpectedDisconnect.mock.calls[0]?.[0]).toMatch(/heartbeat/i)
    expect(client.connected).toBe(false)
  })

  it('keeps a slow socket that is still receiving a large frame', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onUnexpectedDisconnect = vi.fn()
    const { client, ws } = await connectClient({
      supervised: true,
      onUnexpectedDisconnect,
      heartbeatIntervalMs: 1_000,
    })
    // No whole frame (so no pong) arrives, but the TCP socket keeps reading.
    const tcp = { bytesRead: 0 }
    Object.assign(ws, { _socket: tcp })
    for (let tick = 0; tick < 6; tick++) {
      tcp.bytesRead += 4_096
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(onUnexpectedDisconnect).not.toHaveBeenCalled()
    expect(client.connected).toBe(true)

    // Once bytes stop too, the usual two misses declare it dead.
    await vi.advanceTimersByTimeAsync(2_100)
    expect(onUnexpectedDisconnect).toHaveBeenCalledTimes(1)
    expect(client.connected).toBe(false)
  })

  it('keeps the socket when bytes arrive during the timeout probe', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onUnexpectedDisconnect = vi.fn()
    const { client, ws } = await connectClient({
      supervised: true,
      onUnexpectedDisconnect,
      heartbeatIntervalMs: 0,
    })
    const tcp = { bytesRead: 100 }
    Object.assign(ws, { _socket: tcp })
    const pending = client.rpc('environment.health').catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(16_000)
    expect((await pending).message).toMatch(/rpc timeout/)
    tcp.bytesRead += 8_192
    await vi.advanceTimersByTimeAsync(5_000)
    expect(onUnexpectedDisconnect).not.toHaveBeenCalled()
    expect(client.connected).toBe(true)
    client.close()
  })

  it('stops heartbeats after close so a disposed client never fires disconnect', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onUnexpectedDisconnect = vi.fn()
    const { client } = await connectClient({
      supervised: true,
      onUnexpectedDisconnect,
      heartbeatIntervalMs: 1_000,
    })
    client.close()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(onUnexpectedDisconnect).not.toHaveBeenCalled()
  })
})

it('preserves successful receipt evidence from a server RPC error', async () => {
  const { client, ws } = await connectClient({ supervised: true })
  const request = client.rpc('session.send', { sessionId: 's1', text: 'continue' })
  const rejection = expect(request).rejects.toMatchObject({ code: 'idempotency_conflict', details: { receiptStored: true }, transport: false })
  await Promise.resolve()
  const sent = JSON.parse(ws.send.mock.calls.at(-1)![0] as string)
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'rpc_error', requestId: sent.requestId, error: { code: 'idempotency_conflict', message: 'different payload', details: { receiptStored: true } } })))
  await rejection
  client.close()
})
