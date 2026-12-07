import { createHash, createPublicKey, verify } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { joinPairRoom, memoryKv, savePairings, type RelayClient, type SocketLike } from '@superone/relay-client'
import { meshSigningBytes } from '@superone/shared/mesh'
import { TEST_LINK } from '../../../packages/relay-client/src/test-host-link'
import { fakePairRoom } from '../../../packages/relay-client/src/test-pair-room'
import { createMobileRelayConnection } from './mobile-relay-connection'
import { PHONE_MESH_CHANNEL_KEY, phoneMeshCredentialFromStored, phoneMeshMemberKeyOf, storedPhoneMeshId } from './mesh-channel'
import { dialPhoneMeshMember } from './side-connection'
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
  const { signature, ...fields } = body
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

describe('phoneMeshCredentialFromStored', () => {
  it('stays null unless the experimental setting is on and the record is version 2', () => {
    const raw = JSON.stringify(credential)
    expect(phoneMeshCredentialFromStored(raw, false)).toBeNull()
    expect(phoneMeshCredentialFromStored(null, true)).toBeNull()
    expect(phoneMeshCredentialFromStored('{', true)).toBeNull()
    expect(phoneMeshCredentialFromStored(JSON.stringify({ ...credential, v: 1 }), true)).toBeNull()
    const decoded = phoneMeshCredentialFromStored(raw, true)
    expect(decoded?.meshId).toBe('mesh-1')
    expect(decoded?.serverPublicKey).toEqual(Uint8Array.from(Buffer.from(credential.serverPublicKey, 'hex')))
    expect(decoded?.chain).toEqual(credential.chain)
    expect(decoded?.rosterHead).toBeUndefined()
    expect(phoneMeshCredentialFromStored(JSON.stringify({ ...credential, rosterHead: 'head-1' }), true)?.rosterHead).toBe('head-1')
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

describe('a member this phone dials itself', () => {
  const publicKey = 'ef'.repeat(32)
  const key = createHash('sha256').update(Buffer.from(publicKey, 'hex')).digest('hex')
  const provider = { key, publicKey, environmentId: 'env-D', relayUrl: 'wss://relay.d.example' }
  const identity = { deviceId: 'phone-1', deviceName: 'Phone' }

  it('is named by the key its public key stands for, in the mesh the phone joined while the setting is on', async () => {
    expect(phoneMeshMemberKeyOf(publicKey)).toBe(key)
    expect(phoneMeshMemberKeyOf('ab')).toBeNull()
    expect(phoneMeshMemberKeyOf('not hex')).toBeNull()
    const kv = memoryKv()
    expect(await storedPhoneMeshId(kv)).toBeNull()
    await kv.set(PHONE_MESH_CHANNEL_KEY, JSON.stringify(credential))
    expect(await storedPhoneMeshId(kv)).toBeNull()
    await kv.set(EXPERIMENTAL_MESH_STORAGE_KEY, '1')
    expect(await storedPhoneMeshId(kv)).toBe('mesh-1')
    await kv.set(PHONE_MESH_CHANNEL_KEY, JSON.stringify({ ...credential, v: 1 }))
    expect(await storedPhoneMeshId(kv)).toBeNull()
  })

  it('is dialed in the relay room its key names with a version-2 hello, and not at all without a mesh credential', async () => {
    const urls: string[] = []
    const sockets: HelloSocket[] = []
    const openSocket = (url: string) => {
      urls.push(url)
      const socket = new HelloSocket()
      sockets.push(socket)
      queueMicrotask(() => socket.onopen?.())
      return socket
    }
    const kv = memoryKv()
    await expect(dialPhoneMeshMember({ meshId: 'mesh-1', provider, relayUrl: 'wss://relay.example', identity, kv, openSocket })).rejects.toThrow('no mesh credential')
    expect(urls).toEqual([])

    await kv.set(PHONE_MESH_CHANNEL_KEY, JSON.stringify(credential))
    await kv.set(EXPERIMENTAL_MESH_STORAGE_KEY, '1')
    const dialing = dialPhoneMeshMember({ meshId: 'mesh-1', provider, relayUrl: 'wss://relay.example', identity, kv, openSocket })
    await vi.waitFor(() => expect(sockets[0]?.sent.length).toBe(1))
    // The phone's own relay, since it uses no pairing on the one the entry names; the room its key names, and a hello for that member.
    expect(urls[0]).toContain('relay.example')
    expect(urls[0]).not.toContain('relay.d.example')
    expect(urls[0]).toContain(key)
    const hello = JSON.parse(sockets[0]!.sent[0]!).msg
    expect(hello).toMatchObject({ v: 2, meshId: 'mesh-1', to: key })
    expect(JSON.parse((await kv.get(PHONE_MESH_CHANNEL_KEY))!).targets[key]).toEqual({ to: key, serverPublicKey: publicKey })
    // The member does not answer: the dial fails and nothing is redialed.
    sockets[0]!.close()
    await expect(dialing).rejects.toThrow()
    expect(sockets).toHaveLength(1)

    // A relay one of the phone's pairings is on is used when the entry names it.
    await savePairings(kv, [{ id: 'other', relayUrl: 'wss://relay.d.example', secret: '', keyId: 'mesh:other', roomId: 'other' }])
    const again = dialPhoneMeshMember({ meshId: 'mesh-1', provider, relayUrl: 'wss://relay.example', identity, kv, openSocket })
    await vi.waitFor(() => expect(sockets[1]?.sent.length).toBe(1))
    expect(urls[1]).toContain('relay.d.example')
    sockets[1]!.close()
    await expect(again).rejects.toThrow()
  })
})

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
      meshChannel: async () => phoneMeshCredentialFromStored(JSON.stringify(credential), true),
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
      meshChannel: async () => phoneMeshCredentialFromStored(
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
