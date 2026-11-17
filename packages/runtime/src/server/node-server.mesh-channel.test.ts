import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import type { MeshChannelCredential } from '@superone/relay-client/mesh-channel'
import { generateEd25519KeyPair, verifyPayload } from '../crypto/crypto-util'
import { openNodeDatabase } from '../db/database'
import {
  addMeshMember,
  createMesh,
  createMeshChannelAccept,
  meshStatus,
  readMeshDocument,
  pemFromRawPublicKey,
  rawPrivateKeyFromPem,
  rawPublicKeyFromPem,
  removeMeshMember,
} from '../mesh'
import { AuthService } from './auth-service'
import { loadOrCreateIdentity } from './identity'
import { startNodeServer, type NodeServerHandle } from './node-server'
import { establishSecureChannel } from './secure-channel-client'

const dirs: string[] = []
const servers: NodeServerHandle[] = []
const sockets: WebSocket[] = []

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate()
  while (servers.length) await servers.pop()?.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function setup() {
  setCryptoBackend(nodeChannelCrypto())
  const nodeHome = mkdtempSync(join(tmpdir(), 'superone-mesh-channel-'))
  dirs.push(nodeHome)
  createMesh(nodeHome, { name: 'owner' })
  const identity = loadOrCreateIdentity(nodeHome, 'owner')
  const auth = new AuthService(openNodeDatabase(join(nodeHome, 'state.sqlite')), identity)
  const member = generateEd25519KeyPair()
  addMeshMember(nodeHome, {
    key: member.fingerprint,
    publicKey: member.publicKeyRaw.toString('hex'),
    environmentId: 'env-member',
    name: 'phone',
    kind: 'phone',
  })
  const clientRosters: unknown[][] = []
  const server = await startNodeServer({
    identity,
    auth,
    bindHost: '127.0.0.1',
    bindPort: 0,
    dispatchRpc: async () => ({ result: { ok: true } }),
    createRpcContext: () => ({}) as never,
    onClientDisconnected: () => {},
    verifyDeviceProof: verifyPayload,
    secureChannel: {
      resolveSecret: () => null,
      mesh: createMeshChannelAccept({
        nodeHome,
        privateKeyPem: identity.privateKeyPem,
        enabled: () => true,
        hold: (fingerprint) => auth.meshSessionHold(fingerprint),
        onAccepted: (decision) => {
          if (decision.fingerprint !== member.fingerprint) return
          auth.upsertMeshSession({
            fingerprint: member.fingerprint,
            publicKeyPem: member.publicKeyPem,
            kind: 'phone',
          })
        },
        onClientRoster: (roster) => { clientRosters.push(roster) },
      }),
    },
  })
  servers.push(server)
  const credential: MeshChannelCredential = {
    v: 2,
    meshId: meshStatus(nodeHome).meshId!,
    to: identity.publicKeyFingerprint,
    serverPublicKey: rawPublicKeyFromPem(identity.publicKeyPem),
    clientPrivateKey: rawPrivateKeyFromPem(member.privateKeyPem),
    chain: [],
  }
  return { nodeHome, auth, member, server, credential, clientRosters }
}

async function handshake(url: string, credential: MeshChannelCredential) {
  const ws = new WebSocket(url)
  sockets.push(ws)
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })
  const binary: Uint8Array[] = []
  const send = ws.send.bind(ws)
  ws.send = ((data: unknown, ...rest: unknown[]) => {
    if (data instanceof Uint8Array) binary.push(data)
    return send(data as never, ...(rest as []))
  }) as typeof ws.send
  const ready = await establishSecureChannel(ws, credential, 5_000)
  return { ...ready, binary }
}

describe('node mesh channel', () => {
  it('accepts a roster member, exchanges rosters only when hashes differ, then reports suspended and removed', async () => {
    const { nodeHome, auth, member, server, credential, clientRosters } = await setup()
    const wsUrl = `${server.url.replace(/^http/, 'ws')}/ws`
    const records = readMeshDocument(nodeHome)!.records
    const hash = meshStatus(nodeHome).rosterHash!
    const ready = await handshake(wsUrl, credential)
    expect(ready.ready).toMatchObject({ type: 'channel_ready', status: 'ok', rosterHead: hash })
    expect(ready.ready.roster).toEqual(records)
    expect(ready.binary).toHaveLength(0)
    const row = auth.meshSessionHold(member.fingerprint)
    expect(row).toEqual({ suspended: false, paused: false })

    const matched = await handshake(wsUrl, { ...credential, rosterHead: hash, roster: [{ key: 'local' }] })
    expect(matched.ready.status).toBe('ok')
    expect(matched.ready.roster).toBeUndefined()
    expect(matched.binary).toHaveLength(0)

    const offered = [{ key: 'from-client' }]
    const differ = await handshake(wsUrl, { ...credential, rosterHead: 'other-hash', roster: offered })
    expect(differ.ready.roster).toEqual(records)
    expect(differ.binary).toHaveLength(1)
    await vi.waitFor(() => expect(clientRosters).toEqual([offered]))

    const stranger = generateEd25519KeyPair()
    const unknown = await handshake(wsUrl, {
      ...credential,
      clientPrivateKey: rawPrivateKeyFromPem(stranger.privateKeyPem),
    })
    expect(unknown.ready.status).toBe('unknown_member')
    expect(unknown.ready.roster).toBeUndefined()

    auth.setMeshSessionHold(member.fingerprint, { suspended: true })
    const suspended = await handshake(wsUrl, credential)
    expect(suspended.ready.status).toBe('suspended')
    expect(suspended.ready.roster).toBeUndefined()

    auth.setMeshSessionHold(member.fingerprint, { suspended: false, paused: true })
    const paused = await handshake(wsUrl, credential)
    expect(paused.ready.status).toBe('paused')
    expect(paused.ready.roster).toBeUndefined()

    auth.setMeshSessionHold(member.fingerprint, { paused: false })
    removeMeshMember(nodeHome, { key: member.fingerprint, epoch: 1 })
    await expect(handshake(wsUrl, { ...credential, verifyRemoval: () => true })).rejects.toThrow(/mesh member removed/)

    const kept = await handshake(wsUrl, { ...credential, verifyRemoval: () => false })
    expect(kept.ready.status).toBe('removed')
    expect(kept.ready.removal).toBeTruthy()
    expect(kept.ready.roster).toBeUndefined()
    expect(clientRosters).toEqual([offered])
    expect(pemFromRawPublicKey(member.publicKeyRaw)).toContain('PUBLIC KEY')
  })
})
