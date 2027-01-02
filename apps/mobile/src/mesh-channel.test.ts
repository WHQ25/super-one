import { createHash, createPublicKey, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ed25519Key, joinPairRoom, memoryKv, type RelayClient, type SocketLike } from '@superone/relay-client'
import { meshSigningBytes } from '@superone/shared/mesh'
import { TEST_LINK } from '../../../packages/relay-client/src/test-host-link'
import { fakePairRoom } from '../../../packages/relay-client/src/test-pair-room'
import { createMobileRelayConnection } from './mobile-relay-connection'
import {
  addPhoneMeshTargets,
  loadPhoneMeshes,
  persistPhoneMeshJoin,
  PHONE_MESH_CHANNEL_KEY,
  readStoredPhoneMeshKeyPair,
  removePhoneMesh,
  renamePhoneMesh,
  storedCredentials,
  storedPhoneMeshCredential,
  storedPhoneMeshes,
  updatePhoneMeshMetadata,
} from './mesh-channel'
import { parsePhoneMeshJoinQr, startPhoneMeshJoin } from './mesh-join'
import { EXPERIMENTAL_MESH_STORAGE_KEY, experimentalMeshFromStored } from './mesh-setting'

const ROOM_KEY = 'ab'.repeat(32)
const SERVER_KEY = 'cd'.repeat(32)

function meshQr(meshId = 'mesh-joined'): string {
  return `superone://mesh?channel=c0ffee&key=${ROOM_KEY}&relay=${encodeURIComponent('wss://relay.example')}&mesh=${meshId}&to=desk&server=${SERVER_KEY}&code=482913`
}

/** The same check `acceptMeshJoin` uses: fingerprint, then Ed25519 over the join transcript. */
function joinSignatureVerifies(body: Record<string, unknown>): boolean {
  if (typeof body.signature !== 'string' || typeof body.publicKey !== 'string' || typeof body.key !== 'string') return false
  const raw = Buffer.from(body.publicKey, 'hex')
  if (createHash('sha256').update(raw).digest('hex') !== body.key) return false
  const { signature, meshTypes: _meshTypes, ...fields } = body
  const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw])
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' })
  return verify(null, Buffer.from(meshSigningBytes({ typ: 'join', ...fields })), key, Buffer.from(signature, 'base64url'))
}

const credential = {
  v: 2 as const,
  meshId: 'mesh-1',
  to: 'desk',
  serverPublicKey: 'ab'.repeat(32),
  clientPrivateKey: 'cd'.repeat(32),
  chain: [{ meshId: 'mesh-1' }],
}

const credentialFrom = (...stored: Parameters<typeof storedCredentials>) => storedCredentials(...stored)[0] ?? null

describe('storedCredentials', () => {
  it('stays null unless the experimental setting is on and the record is version 2', () => {
    const raw = JSON.stringify(credential)
    expect(credentialFrom(raw, false)).toBeNull()
    expect(credentialFrom(null, true)).toBeNull()
    expect(credentialFrom('{', true)).toBeNull()
    expect(credentialFrom(JSON.stringify({ ...credential, v: 1 }), true)).toBeNull()
    const decoded = credentialFrom(raw, true)
    expect(decoded?.meshId).toBe('mesh-1')
    expect(decoded?.serverPublicKey).toEqual(Uint8Array.from(Buffer.from(credential.serverPublicKey, 'hex')))
    expect(decoded?.chain).toEqual(credential.chain)
    expect(decoded?.rosterHead).toBeUndefined()
    expect(credentialFrom(JSON.stringify({ ...credential, rosterHead: 'head-1' }), true)?.rosterHead).toBe('head-1')
  })
})

describe('a phone in several meshes', () => {
  const join = (meshId: string, to: string) => {
    const { secretKey, publicKey } = ed25519Key().keygen()
    return { meshId, to, serverPublicKey: new Uint8Array(32).fill(1), clientPrivateKey: secretKey, publicKey, chain: [{ meshId }] }
  }

  it('keeps each mesh it joined and dials a desktop with the credential of its mesh', async () => {
    const kv = memoryKv()
    const first = join('mesh-1', 'desk')
    await persistPhoneMeshJoin(first, kv)
    await persistPhoneMeshJoin(join('mesh-2', 'friend'), kv)
    await addPhoneMeshTargets('mesh-1', [{ key: 'mini', publicKey: 'ab'.repeat(32) }], kv)

    const meshOf = async (target?: string) => credentialFrom(await kv.get(PHONE_MESH_CHANNEL_KEY), true, target)?.meshId
    expect(await Promise.all(['desk', 'mini', 'friend', undefined, 'unknown'].map(meshOf))).toEqual(['mesh-1', 'mesh-1', 'mesh-2', 'mesh-2', undefined])
    expect((await readStoredPhoneMeshKeyPair('mesh-1', kv))?.publicKey).toEqual(first.publicKey)

    // Joining one again replaces its record and keeps the other.
    await persistPhoneMeshJoin(join('mesh-1', 'desk'), kv)
    expect(await Promise.all(['mini', 'friend', undefined].map(meshOf))).toEqual(['mesh-1', 'mesh-2', 'mesh-1'])
  })

  it('tries the other mesh it shares with a desktop when one is not accepted, and stays with the one that is', async () => {
    const kv = memoryKv()
    await persistPhoneMeshJoin(join('mesh-old', 'shared-desk'), kv)
    await persistPhoneMeshJoin(join('mesh-new', 'shared-desk'), kv)
    const dial = async () => (await storedPhoneMeshCredential(kv, TEST_LINK, 'shared-desk'))!
    const first = await dial()
    expect(first.meshId).toBe('mesh-new')
    expect(first.verifyRemoval?.([])).toBe(false)
    const second = await dial()
    expect(second.meshId).toBe('mesh-old')
    second.onAccepted?.()
    expect((await dial()).meshId).toBe('mesh-old')
    // Neither answers, as with the desktop away: both are tried again in turn.
    expect((await dial()).meshId).toBe('mesh-new')
  })

  it('dials a desktop in several meshes in the one the user chose, every time', async () => {
    const kv = memoryKv()
    await persistPhoneMeshJoin(join('mesh-old', 'shared-desk'), kv)
    await persistPhoneMeshJoin(join('mesh-new', 'shared-desk'), kv)
    const dial = async (meshId: string) => (await storedPhoneMeshCredential(kv, TEST_LINK, 'shared-desk', meshId))!
    for (const meshId of ['mesh-old', 'mesh-old', 'mesh-new', 'mesh-old']) expect((await dial(meshId)).meshId).toBe(meshId)
    expect((await dial('mesh-old')).verifyRemoval?.([])).toBe(false)
  })

  it('lists, renames, updates metadata, and removes stored meshes cleanly', async () => {
    const kv = memoryKv()
    await persistPhoneMeshJoin({
      ...join('mesh-1', 'desk-a'),
      meshName: 'Home',
      ownerName: 'Mac Studio',
    }, kv)
    await addPhoneMeshTargets('mesh-1', [{ key: 'desk-b', publicKey: 'ab'.repeat(32) }], kv)
    await persistPhoneMeshJoin({
      ...join('mesh-2', 'desk-c'),
      chain: [{ typ: 'entry', meshId: 'mesh-2', key: 'mesh-2', name: 'Office Mac', epoch: 1, meshName: 'Office' }],
    }, kv)

    const initial = await loadPhoneMeshes(kv)
    expect(initial).toEqual([
      { meshId: 'mesh-2', meshName: 'Office', ownerName: 'Office Mac', primaryTargetId: 'desk-c', targetIds: ['desk-c'] },
      { meshId: 'mesh-1', meshName: 'Home', ownerName: 'Mac Studio', primaryTargetId: 'desk-a', targetIds: ['desk-a', 'desk-b'] },
    ])

    const renamed = await renamePhoneMesh('mesh-1', 'Studio Mesh', kv)
    expect(renamed.find((row) => row.meshId === 'mesh-1')?.name).toBe('Studio Mesh')

    await persistPhoneMeshJoin({ ...join('mesh-1', 'desk-a') }, kv)
    const afterRejoin = await loadPhoneMeshes(kv)
    expect(afterRejoin.find((row) => row.meshId === 'mesh-1')).toMatchObject({
      name: 'Studio Mesh',
      meshName: 'Home',
      ownerName: 'Mac Studio',
    })

    const unchanged = await updatePhoneMeshMetadata('mesh-1', { meshName: 'Home' }, kv)
    expect(unchanged).toBeNull()
    const updated = await updatePhoneMeshMetadata('mesh-1', { meshName: 'Home Lab' }, kv)
    expect(updated?.find((row) => row.meshId === 'mesh-1')?.meshName).toBe('Home Lab')

    const afterOneRemoved = await removePhoneMesh('mesh-1', kv)
    expect(afterOneRemoved.map((row) => row.meshId)).toEqual(['mesh-2'])

    const afterAllRemoved = await removePhoneMesh('mesh-2', kv)
    expect(afterAllRemoved).toEqual([])
    expect(storedPhoneMeshes(await kv.get(PHONE_MESH_CHANNEL_KEY))).toEqual([])
  })
})

class HelloSocket implements SocketLike {
  sent: string[] = []
  onopen: SocketLike['onopen'] = null
  onmessage: SocketLike['onmessage'] = null
  onclose: SocketLike['onclose'] = null
  onerror: SocketLike['onerror'] = null
  send(data: string) { this.sent.push(data) }
  close() { this.onclose?.() }
}

describe('mobile mesh dial', () => {
  it('sends a version-2 hello only when the dial hook returns a credential', async () => {
    const sockets: HelloSocket[] = []
    const hooks = {
      onEvents: () => {}, onTerminal: () => {}, onShutdown: () => {}, onStatus: () => {}, onConnection: () => {},
      restore: async (client: RelayClient) => client.buffer.epoch,
      currentEpoch: () => 1,
      endpoint: { relayUrl: 'wss://relay.example', link: TEST_LINK, identity: { deviceId: 'phone-1', deviceName: 'Phone' } },
      resolveLan: async () => null,
      suppressDisconnect: () => true,
      openSocket: () => {
        const socket = new HelloSocket()
        sockets.push(socket)
        queueMicrotask(() => socket.onopen?.())
        return socket
      },
    }
    const plain = createMobileRelayConnection(hooks)
    await plain.dial(null)
    expect(JSON.parse(sockets[0]!.sent[0]!).msg.type).toBe('channel_hello')
    plain.client.disconnect()

    const mesh = createMobileRelayConnection({
      ...hooks,
      meshChannel: async () => credentialFrom(JSON.stringify(credential), true),
    })
    await mesh.dial(null)
    const hello = JSON.parse(sockets[1]!.sent[0]!).msg
    expect(hello.v).toBe(2)
    expect(hello.meshId).toBe('mesh-1')
    expect(hello.type).toBeUndefined()
    mesh.client.disconnect()
  })

  it('stores a join from the signed roster and the next dial sends a version-2 hello', async () => {
    const kv = memoryKv()
    const sockets: HelloSocket[] = []
    const hooks = {
      onEvents: () => {}, onTerminal: () => {}, onShutdown: () => {}, onStatus: () => {}, onConnection: () => {},
      restore: async (client: RelayClient) => client.buffer.epoch,
      currentEpoch: () => 1,
      endpoint: { relayUrl: 'wss://relay.example', link: TEST_LINK, identity: { deviceId: 'phone-1', deviceName: 'Phone' } },
      resolveLan: async () => null,
      suppressDisconnect: () => true,
      openSocket: () => {
        const socket = new HelloSocket()
        sockets.push(socket)
        queueMicrotask(() => socket.onopen?.())
        return socket
      },
      meshChannel: async () => credentialFrom(
        await kv.get(PHONE_MESH_CHANNEL_KEY),
        experimentalMeshFromStored(await kv.get(EXPERIMENTAL_MESH_STORAGE_KEY)),
      ),
    }
    const mesh = createMobileRelayConnection(hooks)
    await mesh.dial(null)
    expect(JSON.parse(sockets[0]!.sent[0]!).msg.type).toBe('channel_hello')

    const relay = fakePairRoom()
    let request: Record<string, unknown> | undefined
    const desktop = joinPairRoom<void>({
      relayUrl: 'wss://relay.example',
      channelId: 'c0ffee',
      tempKeyHex: ROOM_KEY,
      role: 'desktop',
      openSocket: relay.open,
      timeoutMs: 2_000,
      onFrame: (frame, settle) => {
        if (frame.type !== 'mesh_join' || !frame.body) return
        request = frame.body
        desktop.send('mesh_roster', {
          document: {
            meshId: 'mesh-joined',
            records: [{ typ: 'entry', meshId: 'mesh-joined', key: frame.body.key, publicKey: frame.body.publicKey, sig: 'signed-entry' }],
          },
          adminFingerprint: 'admin',
          rosterHead: 'head-1',
        })
        settle({ ok: true, value: undefined })
      },
    })
    relay.sockets.desktop!.onopen?.()
    const phone = await startPhoneMeshJoin({
      qr: parsePhoneMeshJoinQr(meshQr()),
      openSocket: relay.open,
      kv,
      name: 'Phone',
      environmentId: 'phone-1',
      timeoutMs: 2_000,
    })
    relay.sockets.mobile!.onopen?.()
    await phone.done

    expect(joinSignatureVerifies(request!)).toBe(true)
    // Without it a personal mesh refuses the phone as one too old to read its roster.
    expect(request!.meshTypes).toContain('personal')
    expect(request).toMatchObject({ meshId: 'mesh-joined', code: '482913', kind: 'phone', name: 'Phone', environmentId: 'phone-1' })
    const stored = JSON.parse((await kv.get(PHONE_MESH_CHANNEL_KEY))!) as Record<string, unknown>
    expect(stored.v).toBe(2)
    expect(stored.meshId).toBe('mesh-joined')
    expect(stored.to).toBe('desk')
    expect(stored.roster).toBeUndefined()
    expect(stored.rosterHead).toBe('head-1')
    expect(stored.clientPrivateKey).toMatch(/^[0-9a-f]{64}$/)
    expect(stored.publicKey).toBe(request!.publicKey)
    // The phone offers a roster key, so the owner can make it an admin; the secret stays in the store.
    expect(request!.rosterKey).toMatch(/^[0-9a-f]{64}$/)
    expect(stored.rosterPublicKey).toBe(request!.rosterKey)
    expect(stored.rosterPrivateKey).toMatch(/^[0-9a-f]{64}$/)
    expect(stored.chain).toEqual([{ typ: 'entry', meshId: 'mesh-joined', key: request!.key, publicKey: request!.publicKey, sig: 'signed-entry' }])
    expect(await kv.get(EXPERIMENTAL_MESH_STORAGE_KEY)).toBe('1')

    await mesh.dial(null)
    const hello = JSON.parse(sockets[1]!.sent[0]!).msg
    expect(hello.v).toBe(2)
    expect(hello.meshId).toBe('mesh-joined')
    expect(hello.rosterHead).toBe('head-1')
    expect(hello.type).toBeUndefined()
    mesh.client.disconnect()
  })

  it('does not store a credential when the roster has no signed entry', async () => {
    const kv = memoryKv()
    const relay = fakePairRoom()
    const desktop = joinPairRoom<void>({
      relayUrl: 'wss://relay.example',
      channelId: 'c0ffee',
      tempKeyHex: ROOM_KEY,
      role: 'desktop',
      openSocket: relay.open,
      timeoutMs: 2_000,
      onFrame: (frame, settle) => {
        if (frame.type !== 'mesh_join' || !frame.body) return
        desktop.send('mesh_roster', {
          document: { meshId: 'mesh-joined', records: [{ typ: 'entry', meshId: 'mesh-joined', publicKey: frame.body.publicKey }] },
          adminFingerprint: 'admin',
        })
        settle({ ok: true, value: undefined })
      },
    })
    relay.sockets.desktop!.onopen?.()
    const phone = await startPhoneMeshJoin({ qr: parsePhoneMeshJoinQr(meshQr()), openSocket: relay.open, kv, timeoutMs: 2_000 })
    relay.sockets.mobile!.onopen?.()
    await expect(phone.done).rejects.toThrow(/roster was not signed/)
    expect(await kv.get(PHONE_MESH_CHANNEL_KEY)).toBeNull()
    expect(await kv.get(EXPERIMENTAL_MESH_STORAGE_KEY)).toBeNull()
  })

  it('prefers reachable LAN over relay when joining mesh and returns lanHostPort', async () => {
    const kv = memoryKv()
    const relay = fakePairRoom()
    const dialedUrls: string[] = []
    const desktop = joinPairRoom<void>({
      relayUrl: 'ws://192.168.1.50:8443',
      channelId: 'c0ffee',
      tempKeyHex: ROOM_KEY,
      role: 'desktop',
      openSocket: relay.open,
      timeoutMs: 2_000,
      onFrame: (frame, settle) => {
        if (frame.type !== 'mesh_join' || !frame.body) return
        desktop.send('mesh_roster', {
          document: {
            meshId: 'mesh-joined',
            records: [{ typ: 'entry', meshId: 'mesh-joined', key: frame.body.key, publicKey: frame.body.publicKey, sig: 'signed-entry' }],
          },
          adminFingerprint: 'admin',
        })
        settle({ ok: true, value: undefined })
      },
    })
    relay.sockets.desktop!.onopen?.()
    const qr = parsePhoneMeshJoinQr(`${meshQr()}&lan=192.168.1.50%3A8443`)
    const phone = await startPhoneMeshJoin({
      qr,
      kv,
      timeoutMs: 2_000,
      checkLan: async (host, port) => host === '192.168.1.50' && port === 8443,
      openSocket: (url) => {
        dialedUrls.push(url)
        return relay.open(url)
      },
    })
    relay.sockets.mobile!.onopen?.()
    const result = await phone.done
    expect(dialedUrls[0]).toMatch(/^ws:\/\/192\.168\.1\.50:8443\/pair\?/)
    expect(result.lanHostPort).toBe('192.168.1.50:8443')
  })

  it('falls back from unreachable LAN to Tailscale before Relay', async () => {
    const kv = memoryKv()
    const relay = fakePairRoom()
    const dialedUrls: string[] = []
    const desktop = joinPairRoom<void>({
      relayUrl: 'ws://100.64.0.2:8443',
      channelId: 'c0ffee',
      tempKeyHex: ROOM_KEY,
      role: 'desktop',
      openSocket: relay.open,
      timeoutMs: 2_000,
      onFrame: (frame, settle) => {
        if (frame.type !== 'mesh_join' || !frame.body) return
        desktop.send('mesh_roster', {
          document: {
            meshId: 'mesh-joined',
            records: [{ typ: 'entry', meshId: 'mesh-joined', key: frame.body.key, publicKey: frame.body.publicKey, sig: 'signed-entry' }],
          },
          adminFingerprint: 'admin',
        })
        settle({ ok: true, value: undefined })
      },
    })
    relay.sockets.desktop!.onopen?.()
    const qr = parsePhoneMeshJoinQr(`${meshQr()}&lan=192.168.1.50%3A8443&tailscale=100.64.0.2%3A8443`)
    const phone = await startPhoneMeshJoin({
      qr,
      kv,
      timeoutMs: 2_000,
      checkLan: async (host) => host === '100.64.0.2',
      openSocket: (url) => {
        dialedUrls.push(url)
        return relay.open(url)
      },
    })
    relay.sockets.mobile!.onopen?.()
    const result = await phone.done
    expect(dialedUrls[0]).toMatch(/^ws:\/\/100\.64\.0\.2:8443\/pair\?/)
    expect(result.lanHostPort).toBe('100.64.0.2:8443')
  })

  it('parses and joins a LAN-only mesh QR without any relay parameter', async () => {
    const kv = memoryKv()
    const relay = fakePairRoom()
    const dialedUrls: string[] = []
    const desktop = joinPairRoom<void>({
      relayUrl: 'ws://192.168.1.50:8443',
      channelId: 'c0ffee',
      tempKeyHex: ROOM_KEY,
      role: 'desktop',
      openSocket: relay.open,
      timeoutMs: 2_000,
      onFrame: (frame, settle) => {
        if (frame.type !== 'mesh_join' || !frame.body) return
        desktop.send('mesh_roster', {
          document: {
            meshId: 'mesh-joined',
            records: [{ typ: 'entry', meshId: 'mesh-joined', key: frame.body.key, publicKey: frame.body.publicKey, sig: 'signed-entry' }],
          },
          adminFingerprint: 'admin',
        })
        settle({ ok: true, value: undefined })
      },
    })
    relay.sockets.desktop!.onopen?.()
    const qrNoRelay = `superone://mesh?channel=c0ffee&key=${ROOM_KEY}&mesh=mesh-joined&to=${'aa'.repeat(32)}&server=${'bb'.repeat(32)}&code=482910&lan=192.168.1.50%3A8443`
    const parsed = parsePhoneMeshJoinQr(qrNoRelay)
    expect(parsed.relayUrl).toBe('')
    const phone = await startPhoneMeshJoin({
      qr: parsed,
      kv,
      timeoutMs: 2_000,
      checkLan: async () => true,
      openSocket: (url) => {
        dialedUrls.push(url)
        return relay.open(url)
      },
    })
    relay.sockets.mobile!.onopen?.()
    const result = await phone.done
    expect(dialedUrls).toHaveLength(1)
    expect(dialedUrls[0]).toMatch(/^ws:\/\/192\.168\.1\.50:8443\/pair\?/)
    expect(result.lanHostPort).toBe('192.168.1.50:8443')
  })
})
