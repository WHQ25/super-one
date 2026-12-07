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
import { meshOfferChains, writeMeshGrants } from '@superone/runtime/mesh/delegations'
import { meshChainFor, recordMeshPeerReport, resetMeshPeerLinksForTests } from '@superone/runtime/mesh/peer-links'
import { installMeshDocument, readMeshDocument } from '@superone/runtime/mesh/store'
import type { MeshUpstream } from '@superone/runtime/mesh/vouchers'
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
async function setup(options: { paired?: boolean; upstream?: MeshUpstream } = {}) {
  const desktop = home('desktop')
  const studio = home('studio')
  const between = home('node')
  createMesh(desktop.home, { name: 'desktop', kind: 'desktop' })
  for (const [member, name, kind] of [[studio, 'studio', 'desktop'], [between, 'node', 'node']] as const) {
    addMeshMember(desktop.home, {
      key: member.key, publicKey: Buffer.from(rawPublicKeyFromPem(member.identity.publicKeyPem)).toString('hex'),
      environmentId: member.environmentId, name, kind,
    })
  }
  installMeshDocument(studio.home, readMeshDocument(desktop.home)!)
  installMeshDocument(between.home, readMeshDocument(desktop.home)!)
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
    upstream: options.upstream ?? (() => null),
    routesOf: (member) => member.key !== studio.key ? [] : [{ id: 'listener', relayLegs: 0, open: () => { opens += 1; return new WebSocket(`${server.url.replace(/^http/, 'ws')}/ws`) } }],
  })
  closers.push(() => links.stop())
  return { desktop, studio, between, server, calls, links, opens: () => opens, disable: () => { enabled = false } }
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

    await links.wake(studio, 'browser', false)
    expect(calls.at(-1)).toMatchObject({ method: 'invocation.wake', payload: { capability: 'browser' }, caller: desktop.key, mesh: true })
    // The link asked for is kept for a while, and is this desktop's way to that member.
    expect(server.connectedClients()).toHaveLength(1)
    const before = opens()
    await links.wake(studio, 'browser', false)
    expect(opens()).toBe(before)
    await links.open(studio.environmentId)!.rpc('mesh.vouch', { chain: [] })
    expect(calls.at(-1)).toMatchObject({ method: 'mesh.vouch', caller: desktop.key })
  })

  it('show a member this desktop holds through a node the chain with that node\'s voucher before asking it', async () => {
    const vouched: unknown[] = []
    const { desktop, studio, between, calls, links } = await setup({
      upstream: (member) => member.key !== between.key ? null : {
        rpc: async (method, payload) => { vouched.push({ method, payload }); return { voucher: 'voucher', countersigns: [] } },
      },
    })
    // The studio grants the node its browser, and the node passes it on to this desktop.
    expect(writeMeshGrants(studio.home, { memberFingerprint: between.key, grants: [{ capability: 'browser' }] })).toEqual({ ok: true })
    recordMeshPeerReport(between.home, studio.key, { offered: ['browser'], granted: ['browser'], chains: meshOfferChains(studio.home, between.key) })
    expect(writeMeshGrants(between.home, { memberFingerprint: desktop.key, grants: [{ capability: 'browser' }], originMember: studio.key })).toEqual({ ok: true })
    recordMeshPeerReport(desktop.home, between.key, { offered: [], granted: [], chains: meshOfferChains(between.home, desktop.key) })
    const held = meshChainFor(desktop.home, studio.key, 'browser')
    expect(held?.path).toEqual([studio.key, between.key, desktop.key])

    const asked = () => calls.filter((call) => call.method === 'mesh.chain' || call.method === 'invocation.wake')
    await links.wake(studio, 'browser', false)
    expect(vouched).toEqual([{ method: 'mesh.vouch', payload: { chain: held!.chain } }])
    expect(asked()).toEqual([
      { method: 'mesh.chain', payload: { chain: held!.chain, voucher: 'voucher', countersigns: [] }, caller: desktop.key, mesh: true },
      { method: 'invocation.wake', payload: { capability: 'browser' }, caller: desktop.key, mesh: true },
    ])
    // Connected and shown a moment ago: the next action asks for nothing.
    await links.wake(studio, 'browser', true)
    expect(vouched).toHaveLength(1)
    expect(asked()).toHaveLength(2)
    // A capability the chain does not give is asked for by name alone, and the studio decides.
    await links.wake(studio, 'computer', false)
    expect(vouched).toHaveLength(1)
    expect(asked().at(-1)).toMatchObject({ method: 'invocation.wake', payload: { capability: 'computer' } })
  })

  it('never dial a member this desktop is paired with, and close with the mesh setting', async () => {
    const paired = await setup({ paired: true })
    await paired.links.current()!.sync()
    expect(paired.opens()).toBe(0)
    expect(paired.calls).toEqual([])

    const { links, studio, server, disable } = await setup()
    await links.wake(studio, 'browser', false)
    expect(server.connectedClients()).toHaveLength(1)
    disable()
    expect(links.current()).toBeNull()
    await expect(links.wake(studio, 'browser', false)).rejects.toMatchObject({ code: 'unavailable' })
    expect(links.open(studio.environmentId)).toBeNull()
  })
})
