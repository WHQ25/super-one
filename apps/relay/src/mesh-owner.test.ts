import { beforeAll, describe, expect, it } from 'vitest'
import { computeRoomId } from './auth'
import { meshOwnerMessage, meshRoomId, verifyMeshOwnerProof } from './mesh-owner'
import { RelaySession } from './relay-session'
import { createMockState, createMockWebSocket } from './test-durable-object'

beforeAll(() => {
  const RealResponse = globalThis.Response
  globalThis.Response = class extends RealResponse {
    constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
      const status = init?.status
      const rest = { ...(init ?? {}) }
      delete rest.webSocket
      super(body, status === 101 ? { ...rest, status: 200 } : rest)
      if (status === 101) Object.defineProperty(this, 'status', { value: 101 })
    }
  } as typeof Response
  const Pair = class {
    0: ReturnType<typeof createMockWebSocket>
    1: ReturnType<typeof createMockWebSocket>
    constructor() {
      this[0] = createMockWebSocket()
      this[1] = createMockWebSocket()
    }
  }
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = Pair
})

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function ownerKey() {
  const generated = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const pair = generated as CryptoKeyPair
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)
  return { raw, privateKey: pair.privateKey }
}

async function signOwner(privateKey: CryptoKey, roomId: string, nonceHex: string): Promise<string> {
  const signature = await crypto.subtle.sign('Ed25519', privateKey, meshOwnerMessage(roomId, nonceHex))
  return bytesToHex(new Uint8Array(signature))
}

describe('mesh owner admission', () => {
  it('verifies an Ed25519 signature with WebCrypto', async () => {
    const { raw, privateKey } = await ownerKey()
    const pubHex = bytesToHex(raw)
    const room = await meshRoomId(raw)
    expect(room).toHaveLength(64)
    expect(await computeRoomId(pubHex)).toHaveLength(32)
    const nonce = 'ab'.repeat(32)
    const sig = await signOwner(privateKey, room, nonce)
    expect(await verifyMeshOwnerProof({
      roomId: room,
      nonceHex: nonce,
      publicKeyHex: pubHex,
      signatureHex: sig,
    })).toBe(true)
    expect(await verifyMeshOwnerProof({
      roomId: room,
      nonceHex: nonce,
      publicKeyHex: pubHex,
      signatureHex: `${sig.startsWith('0') ? '1' : '0'}${sig.slice(1)}`,
    })).toBe(false)
    expect(await verifyMeshOwnerProof({
      roomId: 'f'.repeat(64),
      nonceHex: nonce,
      publicKeyHex: pubHex,
      signatureHex: sig,
    })).toBe(false)
  })

  it('admits the owner only after the challenge, enforces challenge without mesh=1 on 64-hex rooms, and rate-limits hellos', async () => {
    const state = createMockState()
    const session = new RelaySession(state as never, {} as never)
    const { raw, privateKey } = await ownerKey()
    const pubHex = bytesToHex(raw)
    const room = await meshRoomId(raw)
    const request = (forwarded?: string) => {
      const headers = new Headers({ Upgrade: 'websocket' })
      if (forwarded !== undefined) headers.set('x-forwarded-for', forwarded)
      return new Request(`https://relay.internal/ws?room=${room}&role=desktop&mesh=1`, { headers })
    }

    const pending = await session.fetch(request('203.0.113.5, 10.0.0.1'))
    expect(pending.status).toBe(101)
    const socket = state.acceptWebSocket.mock.calls.at(-1)?.[0] as ReturnType<typeof createMockWebSocket>
    expect(state.acceptWebSocket.mock.calls.at(-1)?.[1]).toEqual(['mesh-pending'])
    const challenge = JSON.parse(socket.send.mock.calls[0]![0] as string) as { type: string; nonce: string }
    expect(challenge.type).toBe('mesh_challenge')
    expect(await (await session.fetch(new Request('https://relay.internal/status'))).json()).toEqual({ desktop: false })

    await session.webSocketMessage(socket as never, JSON.stringify({
      type: 'mesh_proof',
      publicKey: pubHex,
      sig: await signOwner(privateKey, room, challenge.nonce),
    }))
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'mesh_owner' }))
    expect(await (await session.fetch(new Request('https://relay.internal/status'))).json()).toEqual({ desktop: true })

    const bypassAttempt = await session.fetch(new Request(`https://relay.internal/ws?room=${room}&role=desktop`, {
      headers: { Upgrade: 'websocket', 'cf-connecting-ip': '203.0.113.42' },
    }))
    expect(bypassAttempt.status).toBe(101)
    expect(state.acceptWebSocket.mock.calls.at(-1)?.[1]).toEqual(['mesh-pending'])
    expect(socket.close).not.toHaveBeenCalled()

    const stranger = await session.fetch(request('203.0.113.9'))
    expect(stranger.status).toBe(101)
    const strangerSocket = state.acceptWebSocket.mock.calls.at(-1)?.[0] as ReturnType<typeof createMockWebSocket>
    await session.webSocketMessage(strangerSocket as never, JSON.stringify({
      type: 'mesh_proof',
      publicKey: pubHex,
      sig: '00'.repeat(64),
    }))
    expect(strangerSocket.close).toHaveBeenCalledWith(1008, 'mesh_auth_failed')
    expect(await (await session.fetch(new Request('https://relay.internal/status'))).json()).toEqual({ desktop: true })

    const limited = createMockState()
    const limitedSession = new RelaySession(limited as never, {} as never)
    for (let i = 0; i < 8; i += 1) {
      const response = await limitedSession.fetch(request())
      expect(response.status).toBe(101)
    }
    expect((await limitedSession.fetch(request())).status).toBe(429)
    expect(limited.acceptWebSocket).toHaveBeenCalledTimes(8)

    const pairingRoom = await computeRoomId(pubHex)
    const paired = createMockState()
    const pairedSession = new RelaySession(paired as never, {} as never)
    const pairing = await pairedSession.fetch(new Request(`https://relay.internal/ws?room=${pairingRoom}&role=desktop`, {
      headers: { Upgrade: 'websocket' },
    }))
    expect(pairing.status).toBe(101)
    expect(paired.acceptWebSocket.mock.calls.at(-1)?.[1]).toEqual(['desktop'])
    expect(await (await pairedSession.fetch(new Request('https://relay.internal/status'))).json()).toEqual({ desktop: true })
  })
})
