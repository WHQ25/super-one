import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadOrCreateIdentity } from '../server/identity'
import { keepMeshRelayRoom, ownMeshRelayRoutes } from './relay-room'
import { rawPublicKeyFromPem } from './sign'
import { personalMeshHome, writePersonalMeshSettings } from './homes'
import { addMeshMember, createMesh, leaveMesh, meshStatus, readMeshDocument, replaceMeshDocument, setMeshMemberAdmin } from './store'
import { generateEd25519KeyPair } from '../crypto/crypto-util'

const hosts = vi.hoisted(() => [] as Array<{ relayUrl: string; connected: boolean; onStatus?: (connected: boolean) => void }>)
vi.mock('../server/relay-node-link', async (original) => ({
  ...await original<typeof import('../server/relay-node-link')>(),
  RelayNodeHost: class {
    relayUrl: string
    connected = false
    onStatus?: (connected: boolean) => void
    constructor(opts: { relayUrl: string; onStatus?: (connected: boolean) => void }) {
      this.relayUrl = opts.relayUrl
      this.onStatus = opts.onStatus
      hosts.push(this)
    }
    start() {}
    stop() {}
  },
}))

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'superone-relay-room-'))
  dirs.push(dir)
  return dir
}

describe('member entries', () => {
  it('carry the relay a node serves its room on, and a roster key the owner can promote', () => {
    const owner = home()
    const node = home()
    createMesh(owner, { name: 'owner' })
    const identity = loadOrCreateIdentity(node)
    const rosterKey = Buffer.from(generateEd25519KeyPair().publicKeyRaw).toString('hex')
    addMeshMember(owner, {
      key: identity.publicKeyFingerprint,
      publicKey: Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex'),
      environmentId: identity.environmentId,
      name: 'node',
      rosterKey,
      routes: [{ url: 'wss://relay.example' }],
    })
    replaceMeshDocument(node, readMeshDocument(owner)!)
    expect(ownMeshRelayRoutes(node)).toEqual(['wss://relay.example'])
    expect(ownMeshRelayRoutes(owner)).toEqual([])

    const member = () => meshStatus(owner).members!.find((row) => row.key === identity.publicKeyFingerprint)!
    expect(member()).toMatchObject({ admin: false, rosterKey })
    setMeshMemberAdmin(owner, identity.publicKeyFingerprint, true)
    expect(member()).toMatchObject({ admin: true, epoch: 2, routes: [{ url: 'wss://relay.example' }] })
    setMeshMemberAdmin(owner, identity.publicKeyFingerprint, false)
    expect(member()).toMatchObject({ admin: false, epoch: 3 })
  })
})

describe('the relay that serves webhooks', () => {
  it('is announced when a relay already connected takes over from one left', async () => {
    const node = home()
    const at = (relay: string) => {
      const owner = home()
      createMesh(owner, { name: 'owner' })
      const identity = loadOrCreateIdentity(node)
      addMeshMember(owner, {
        key: identity.publicKeyFingerprint, publicKey: Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex'),
        environmentId: identity.environmentId, name: 'node', routes: [{ url: relay }],
      })
      return readMeshDocument(owner)!
    }
    replaceMeshDocument(node, at('wss://one.example'))
    const second = personalMeshHome(node, 'ab'.repeat(32))
    replaceMeshDocument(second, at('wss://two.example'))
    writePersonalMeshSettings(second, { worker: true, left: false })
    const onStatus = vi.fn()
    const room = keepMeshRelayRoom({ nodeHome: node, identity: loadOrCreateIdentity(node), enabled: () => true, onSocket: () => {}, onStatus, intervalMs: 5 })
    try {
      expect(hosts.map((host) => host.relayUrl)).toEqual(['wss://one.example', 'wss://two.example'])
      for (const host of hosts) { host.connected = true; host.onStatus?.(true) }
      expect(onStatus.mock.calls).toEqual([[true]])
      leaveMesh(node)
      await vi.waitFor(() => expect(onStatus).toHaveBeenCalledTimes(2))
      expect(room.getRelayContext()).toEqual({ relayUrl: 'wss://two.example', connected: true })
    } finally {
      room.stop()
    }
  })
})
