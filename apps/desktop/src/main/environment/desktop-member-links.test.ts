import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import { verifyPayload } from '@superone/runtime/crypto/crypto-util'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { addMeshMember, createMesh, createMeshChannelAccept, meshStatus, pemFromRawPublicKey, rawPublicKeyFromPem } from '@superone/runtime/mesh'
import { resetMeshPeerLinksForTests } from '@superone/runtime/mesh/peer-links'
import { installMeshDocument, readMeshDocument } from '@superone/runtime/mesh/store'
import { AuthService } from '@superone/runtime/server/auth-service'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { startNodeServer } from '@superone/runtime/server/node-server'
import type { HostRpcContext } from '@superone/runtime/server/rpc-context'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import { DesktopMemberLinks } from './desktop-member-links'

beforeAll(() => { setCryptoBackend(nodeChannelCrypto()) })

const dirs: string[] = []
const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  setActiveMeshDomain(null)
  for (const close of closers.splice(0).reverse()) await close()
  resetMeshPeerLinksForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function home(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `superone-desktop-links-${name}-`))
  dirs.push(dir)
  const identity = loadOrCreateIdentity(dir)
  return { home: dir, identity, key: identity.publicKeyFingerprint, environmentId: identity.environmentId }
}

/**
 * This desktop and another desktop in one mesh, with no pairing between
 * them. The other is a real listener that takes mesh channels and records
 * who called what.
 */
async function setup(options: { paired?: boolean } = {}) {
  const desktop = home('desktop')
  const studio = home('studio')
  createMesh(desktop.home, { name: 'desktop', kind: 'desktop' })
  addMeshMember(desktop.home, {
    key: studio.key, publicKey: Buffer.from(rawPublicKeyFromPem(studio.identity.publicKeyPem)).toString('hex'),
    environmentId: studio.environmentId, name: 'studio', kind: 'desktop',
  })
  installMeshDocument(studio.home, readMeshDocument(desktop.home)!)
  let enabled = true
  setActiveMeshDomain({ nodeHome: desktop.home, memberFingerprint: desktop.key, experimentalMeshEnabled: () => enabled, inMesh: () => true, offered: () => ['agent'] })

  const auth = new AuthService(openNodeDatabase(join(studio.home, 'state.sqlite')), studio.identity)
  const calls: Array<{ method: string; payload: unknown; caller: string | undefined; mesh: boolean }> = []
  const server = await startNodeServer<HostRpcContext>({
    identity: studio.identity,
    auth,
    bindHost: '127.0.0.1',
    bindPort: 0,
    verifyDeviceProof: verifyPayload,
    dispatchRpc: async (method, payload, ctx) => {
      calls.push({ method, payload, caller: ctx.client.meshFingerprint, mesh: ctx.client.mesh === true })
      if (method === 'mesh.offers') return { result: { offered: [], granted: [], accepted: 0, host: { chains: [], routes: [] } } }
      if (method === 'environment.descriptor') return { result: { environmentId: studio.environmentId, members: [] } }
      return { result: { connected: true } }
    },
    createRpcContext: () => ({ hooks: { experimentalMeshEnabled: () => true }, identity: studio.identity }) as never,
    onClientDisconnected: () => {},
    meshChannel: createMeshChannelAccept({
      nodeHome: studio.home,
      privateKeyPem: studio.identity.privateKeyPem,
      enabled: () => true,
      hold: (fingerprint) => auth.meshSessionHold(fingerprint),
      onAccepted: (decision) => {
        const found = meshStatus(studio.home).members?.find((row) => row.key === decision.fingerprint)
        if (found) auth.upsertMeshSession({ fingerprint: found.key, publicKeyPem: pemFromRawPublicKey(Buffer.from(found.publicKey, 'hex')), kind: found.kind })
      },
    }),
  })
  closers.push(() => server.close())

  let opens = 0
  const links = new DesktopMemberLinks({
    paired: () => options.paired === true,
    routesOf: () => [{ id: 'listener', relayLegs: 0, open: () => { opens += 1; return new WebSocket(`${server.url.replace(/^http/, 'ws')}/ws`) } }],
  })
  closers.push(() => links.stop())
  return { desktop, studio, server, calls, links, opens: () => opens, disable: () => { enabled = false } }
}

describe('a desktop\'s own links to members of its mesh', () => {
  it('dial a member it has no pairing with as itself, to tell it what it offers and to ask it to run a session\'s tools', async () => {
    const { desktop, studio, calls, links, server, opens } = await setup()
    // Started on first use, the links tell the member what this desktop offers, as a node's do.
    await links.current()!.sync()
    expect(calls.map((call) => call.method)).toContain('mesh.offers')
    expect(new Set(calls.map((call) => `${call.caller}:${call.mesh}`))).toEqual(new Set([`${desktop.key}:true`]))
    // Nothing is held from it, so no link is kept, and none is open for a call that must not wait.
    await vi.waitFor(() => expect(server.connectedClients()).toHaveLength(0))
    expect(links.open(studio.environmentId)).toBeNull()

    await links.wake(studio.environmentId, 'browser')
    expect(calls.at(-1)).toMatchObject({ method: 'invocation.wake', payload: { capability: 'browser' }, caller: desktop.key, mesh: true })
    // The link asked for is kept for a while, and is this desktop's way to that member.
    expect(server.connectedClients()).toHaveLength(1)
    const before = opens()
    await links.wake(studio.environmentId, 'browser')
    expect(opens()).toBe(before)
    await links.open(studio.environmentId)!.rpc('mesh.vouch', { chain: [] })
    expect(calls.at(-1)).toMatchObject({ method: 'mesh.vouch', caller: desktop.key })
  })

  it('never dial a member this desktop is paired with, and close with the mesh setting', async () => {
    const paired = await setup({ paired: true })
    await paired.links.current()!.sync()
    expect(paired.opens()).toBe(0)
    expect(paired.calls).toEqual([])

    const { links, studio, server, disable } = await setup()
    await links.wake(studio.environmentId, 'browser')
    expect(server.connectedClients()).toHaveLength(1)
    disable()
    expect(links.current()).toBeNull()
    await expect(links.wake(studio.environmentId, 'browser')).rejects.toMatchObject({ code: 'unavailable' })
    expect(links.open(studio.environmentId)).toBeNull()
  })
})
