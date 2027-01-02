import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, describe, expect, it } from 'vitest'
import { DATABASE_SCHEMA_GENERATION, PROTOCOL_GENERATION } from '@superone/shared/environment'
import {
  deriveIssuedChannelSecret,
  issueChannelCredential,
  type ChannelCredential,
  type SecureChannel,
} from '@superone/relay-client/secure-channel'
import { generateEd25519KeyPair, signPayload, verifyPayload } from '../crypto/crypto-util'
import { openNodeDatabase } from '../db/database'
import { createMeshChannelAccept, type MeshChannelAccept } from '../mesh/channel-accept'
import { AuthService } from './auth-service'
import { loadOrCreateChannelRoot, loadOrCreateIdentity } from './identity'
import { startNodeServer, type NodeServerHandle } from './node-server'
import { establishSecureChannel, exchangeOnSecureChannel, secureChannelAuthRequest } from './secure-channel-client'
import { WireDecoder, WireEncoder, WIRE_FRAGMENT_BYTES } from '@superone/shared/environment/wire'
import { nodeWireCompression } from './wire-compression'

const dirs: string[] = []
const servers: NodeServerHandle[] = []
const sockets: WebSocket[] = []

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate()
  while (servers.length) await servers.pop()?.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function setup(opts: { mesh?: (nodeHome: string, privateKeyPem: string) => MeshChannelAccept } = {}) {
  const nodeHome = mkdtempSync(join(tmpdir(), 'superone-channel-'))
  dirs.push(nodeHome)
  const identity = loadOrCreateIdentity(nodeHome, 'channel-test')
  const auth = new AuthService(openNodeDatabase(join(nodeHome, 'state.sqlite')), identity)
  const root = loadOrCreateChannelRoot(nodeHome)
  const mesh = opts.mesh?.(nodeHome, identity.privateKeyPem)
  const server = await startNodeServer({
    identity,
    auth,
    bindHost: '127.0.0.1',
    bindPort: 0,
    dispatchRpc: async (method, payload) => ({ result: { method, payload } }),
    createRpcContext: () => ({}) as never,
    onClientDisconnected: () => {},
    verifyDeviceProof: verifyPayload,
    secureChannel: { resolveSecret: (keyId) => deriveIssuedChannelSecret(root, keyId), ...(mesh ? { mesh } : {}) },
  })
  servers.push(server)
  const pairing = auth.createPairingToken()
  // The pairing code carries the token and this credential; neither crosses the network in clear.
  const credential = issueChannelCredential(root, pairing.tokenId)
  return { identity, server, wsUrl: `${server.url.replace(/^http/, 'ws')}/ws`, pairing, credential }
}

async function openChannel(wsUrl: string, credential: ChannelCredential) {
  const ws = new WebSocket(wsUrl)
  sockets.push(ws)
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })
  const { channel, ready } = await establishSecureChannel(ws, credential, 5_000)
  expect(ready).toMatchObject({ type: 'channel_ready', inlineAuth: true })
  return { ws, channel }
}

function nextSealed(ws: WebSocket, channel: SecureChannel): Promise<Record<string, unknown>> {
  return new Promise((resolve) => ws.once('message', (data) => resolve(channel.open(data as Buffer) as Record<string, unknown>)))
}

function nextClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() })))
}

/** Pairs a device over the channel and returns a WebSocket ticket for it. */
async function pairOverChannel(setupResult: Awaited<ReturnType<typeof setup>>) {
  const { identity, wsUrl, pairing, credential, server } = setupResult
  const plainPair = await fetch(`${server.url}/v1/pair`, { method: 'POST', body: '{}' })
  expect(plainPair.status).toBe(403)
  expect(((await plainPair.json()) as { error: { code: string } }).error.code).toBe('channel_required')
  expect((await fetch(`${server.url}/health`)).status).toBe(200)

  const device = generateEd25519KeyPair()
  const paired = await secureChannelAuthRequest({
    wsUrl,
    credential,
    path: '/v1/pair',
    body: { pairingToken: pairing.token, devicePublicKeyPem: device.publicKeyPem, label: 'peer' },
    timeoutMs: 5_000,
  })
  expect(paired.status).toBe(200)
  const pairBody = paired.body as { clientSessionId: string; refreshToken: string; environmentId: string }
  expect(pairBody.environmentId).toBe(identity.environmentId)

  const proofPayload = `refresh:${pairBody.clientSessionId}:${Date.now()}`
  const token = await secureChannelAuthRequest({
    wsUrl,
    credential,
    path: '/v1/token',
    body: { refreshToken: pairBody.refreshToken, proofPayload, proofSignature: signPayload(device.privateKeyPem, proofPayload) },
    timeoutMs: 5_000,
  })
  expect(token.status).toBe(200)
  const ticketResponse = await secureChannelAuthRequest({
    wsUrl,
    credential,
    path: '/v1/ws-ticket',
    body: {},
    accessToken: (token.body as { accessToken: string }).accessToken,
    timeoutMs: 5_000,
  })
  const ticket = (ticketResponse.body as { ticket: string }).ticket

  return { device, ticket }
}

/** An attached channel with generation 3 agreed. */
async function framedChannel() {
  const setupResult = await setup()
  const { device, ticket } = await pairOverChannel(setupResult)
  const { ws, channel } = await openChannel(setupResult.wsUrl, setupResult.credential)
  const ticketId = ticket.split('.')[0]!
  ws.send(channel.seal({ type: 'attach', requestId: 'a1', ticket, proof: ticketId, sig: signPayload(device.privateKeyPem, ticketId) }))
  expect(await nextSealed(ws, channel)).toEqual({ type: 'attach_ok', requestId: 'a1' })
  ws.send(channel.seal({ type: 'handshake', requestId: 'h1', payload: { protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } } }))
  expect(await nextSealed(ws, channel)).toMatchObject({ type: 'handshake_ok', requestId: 'h1' })
  return { ws, channel, environmentId: setupResult.identity.environmentId }
}

/** The next whole message on a framed channel, with the frames that carried it. */
function nextFramed(ws: WebSocket, channel: SecureChannel, decoder: WireDecoder): Promise<{ message: Record<string, unknown>; frames: Uint8Array[] }> {
  const frames: Uint8Array[] = []
  return new Promise((resolve) => {
    const onMessage = (data: Buffer) => {
      const body = channel.openBytes(data)
      frames.push(body)
      const message = decoder.decode(body)
      if (message === undefined) return
      ws.off('message', onMessage)
      resolve({ message: message as Record<string, unknown>, frames })
    }
    ws.on('message', onMessage)
  })
}

describe('node server encrypted channel', () => {
  it('pairs, refreshes, attaches and serves RPC entirely inside the channel', async () => {
    const setupResult = await setup()
    const { identity, wsUrl, credential } = setupResult
    const { device, ticket } = await pairOverChannel(setupResult)

    const { ws, channel } = await openChannel(wsUrl, credential)
    // Sealed frames are ciphertext; deflating them again would only cost time.
    expect(ws.extensions).toBe('')
    const ticketId = ticket.split('.')[0]!
    ws.send(channel.seal({ type: 'rpc', requestId: 'early', method: 'environment.health' }))
    expect(await nextSealed(ws, channel)).toMatchObject({ type: 'rpc_error', error: { code: 'unauthorized' } })

    ws.send(channel.seal({ type: 'attach', requestId: 'a1', ticket, proof: ticketId, sig: signPayload(device.privateKeyPem, ticketId) }))
    expect(await nextSealed(ws, channel)).toEqual({ type: 'attach_ok', requestId: 'a1' })

    ws.send(
      channel.seal({
        type: 'handshake',
        requestId: 'h1',
        payload: { protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } },
      }),
    )
    expect(await nextSealed(ws, channel)).toMatchObject({ type: 'handshake_ok', requestId: 'h1' })

    const rpcFrame = channel.seal({
      type: 'rpc',
      requestId: 'r1',
      method: 'environment.health',
      environmentId: identity.environmentId,
      protocolVersion: PROTOCOL_GENERATION.current,
    })
    ws.send(rpcFrame)
    // Replies after the generation handshake are wire frames.
    expect((await nextFramed(ws, channel, new WireDecoder(nodeWireCompression))).message)
      .toEqual({ type: 'rpc_result', requestId: 'r1', result: { method: 'environment.health' } })

    // A captured frame replayed on the same connection closes it.
    const closed = nextClose(ws)
    ws.send(rpcFrame)
    expect(await closed).toEqual({ code: 4401, reason: 'channel_replay' })
  })

  it('rejects a wrong secret, an unknown key id, and a ticket outside the channel', async () => {
    const { wsUrl, credential } = await setup()

    const wrongSecret = { keyId: credential.keyId, secretHex: 'ab'.repeat(32) }
    await expect(openChannel(wsUrl, wrongSecret)).rejects.toMatchObject({ code: 'unauthorized' })
    await expect(openChannel(wsUrl, { keyId: 'unknown-key-id', secretHex: 'ab'.repeat(32) })).rejects.toMatchObject({
      code: 'unauthorized',
    })

    const ticketed = new WebSocket(wsUrl, { headers: { 'x-superone-ws-ticket': 'whatever' } })
    sockets.push(ticketed)
    await expect(
      new Promise((resolve, reject) => {
        ticketed.once('open', resolve)
        ticketed.once('error', reject)
      }),
    ).rejects.toThrow(/401/)
  })

  it('refreshes, issues a ticket, and attaches on one socket', async () => {
    const setupResult = await setup()
    const { wsUrl, pairing, credential, server } = setupResult
    const health = (await (await fetch(`${server.url}/health`)).json()) as { inlineAuth?: boolean }
    expect(health.inlineAuth).toBe(true)
    const device = generateEd25519KeyPair()
    const paired = await secureChannelAuthRequest({
      wsUrl,
      credential,
      path: '/v1/pair',
      body: { pairingToken: pairing.token, devicePublicKeyPem: device.publicKeyPem, label: 'peer' },
      timeoutMs: 5_000,
    })
    const pairBody = paired.body as { clientSessionId: string; refreshToken: string }
    const proofPayload = `refresh:${pairBody.clientSessionId}:${Date.now()}`
    const { ws, channel } = await openChannel(wsUrl, credential)
    const refreshed = await exchangeOnSecureChannel(ws, channel, {
      path: '/v1/token',
      body: {
        refreshToken: pairBody.refreshToken,
        proofPayload,
        proofSignature: signPayload(device.privateKeyPem, proofPayload),
        issueTicket: true,
      },
      timeoutMs: 5_000,
    })
    expect(refreshed.status).toBe(200)
    const body = refreshed.body as { accessToken: string; refreshToken: string; expiresAt: number; ticket: string; ticketExpiresAt: number }
    expect(body.accessToken).toEqual(expect.any(String))
    expect(body.refreshToken).not.toBe(pairBody.refreshToken)
    expect(body.ticket).toEqual(expect.any(String))
    expect(body.ticketExpiresAt).toBeLessThan(body.expiresAt)
    const ticketId = body.ticket.split('.')[0]!
    ws.send(channel.seal({ type: 'attach', requestId: 'a1', ticket: body.ticket, proof: ticketId, sig: signPayload(device.privateKeyPem, ticketId) }))
    expect(await nextSealed(ws, channel)).toEqual({ type: 'attach_ok', requestId: 'a1' })
    ws.send(channel.seal({
      type: 'handshake',
      requestId: 'h1',
      payload: { protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } },
    }))
    expect(await nextSealed(ws, channel)).toMatchObject({ type: 'handshake_ok', requestId: 'h1' })
  })

  it('answers a mesh roster frame on a version-1 channel as any pre-attach frame while the mesh is off', async () => {
    const rosters: unknown[][] = []
    const { wsUrl, credential } = await setup({
      mesh: (nodeHome, privateKeyPem) => Object.assign(createMeshChannelAccept({
        nodeHome,
        privateKeyPem,
        enabled: () => false,
      }), { onClientRoster: (roster: unknown[]) => { rosters.push(roster) } }),
    })
    const { ws, channel } = await openChannel(wsUrl, credential)
    const replies: Array<Record<string, unknown>> = []
    const last = new Promise<void>((resolve) => ws.on('message', (data) => {
      const reply = channel.open(data as Buffer) as Record<string, unknown>
      replies.push(reply)
      if (reply.requestId === 'after') resolve()
    }))
    ws.send(channel.seal({ type: 'mesh_roster', requestId: 'roster', roster: [{ key: 'forged' }] }))
    ws.send(channel.seal({ type: 'rpc', requestId: 'after' }))
    await last
    expect(rosters).toEqual([])
    expect(replies.map((reply) => [reply.type, reply.requestId])).toEqual([['rpc_error', 'roster'], ['rpc_error', 'after']])
  })

  it('closes a socket that sends a tampered frame', async () => {
    const { wsUrl, credential } = await setup()
    const { ws, channel } = await openChannel(wsUrl, credential)
    const frame = channel.seal({ type: 'auth', requestId: 'x', path: '/v1/ws-ticket', body: {} })
    frame[frame.length - 1] ^= 0xff
    const closed = nextClose(ws)
    ws.send(frame)
    expect(await closed).toEqual({ code: 4401, reason: 'channel_decrypt' })
  })

  it('frames messages after the handshake: compressed, fragmented, and read either way', async () => {
    const { ws, channel, environmentId } = await framedChannel()
    const encoder = new WireEncoder(nodeWireCompression)
    const decoder = new WireDecoder(nodeWireCompression)
    // Random text barely compresses, so the echo needs several fragments.
    const text = Array.from({ length: 3 * WIRE_FRAGMENT_BYTES / 8 }, () => Math.random().toString(36).slice(2, 10)).join('')
    const request = { type: 'rpc', requestId: 'big', method: 'workspace.writeFile', environmentId, protocolVersion: PROTOCOL_GENERATION.current, payload: { text } }
    const sent = encoder.encode(request)
    expect(sent.length).toBeGreaterThan(1)
    const reply = nextFramed(ws, channel, decoder)
    for (const frame of sent) ws.send(channel.sealBytes(frame))
    const { message, frames } = await reply
    expect(message).toEqual({ type: 'rpc_result', requestId: 'big', result: { method: 'workspace.writeFile', payload: { text } } })
    expect(frames.length).toBeGreaterThan(1)

    const small = nextFramed(ws, channel, decoder)
    ws.send(channel.sealBytes(encoder.encode({ type: 'rpc', requestId: 'zip', method: 'm', environmentId, protocolVersion: PROTOCOL_GENERATION.current, payload: { text: 'a'.repeat(4000) } })[0]!))
    const compressed = await small
    expect(compressed.frames[0]![0]).toBe(4)
    expect(compressed.frames[0]!.length).toBeLessThan(500)
  })

  it('refuses a generation 2 peer in plain JSON it can read', async () => {
    const setupResult = await setup()
    const { device, ticket } = await pairOverChannel(setupResult)
    const { ws, channel } = await openChannel(setupResult.wsUrl, setupResult.credential)
    const ticketId = ticket.split('.')[0]!
    ws.send(channel.seal({ type: 'attach', requestId: 'a1', ticket, proof: ticketId, sig: signPayload(device.privateKeyPem, ticketId) }))
    await nextSealed(ws, channel)
    const closed = nextClose(ws)
    ws.send(channel.seal({ type: 'handshake', requestId: 'h2', payload: { protocol: { current: 2, min: 2, max: 2 }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } } }))
    expect(await nextSealed(ws, channel)).toMatchObject({ type: 'rpc_error', error: { code: 'protocol_incompatible', message: expect.stringContaining('local 3-3, remote 2-2') } })
    expect((await closed).code).toBe(4002)
  })
})
