import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import { verifyPayload } from '../crypto/crypto-util'
import { openNodeDatabase } from '../db/database'
import { AuthService } from '../server/auth-service'
import { loadOrCreateIdentity } from '../server/identity'
import { startNodeServer, type NodeServerHandle } from '../server/node-server'
import type { NodeSocket } from '../server/node-socket'
import { RelayNodeHost } from '../server/relay-node-link'
import { startTestRelay } from '../server/test-relay'
import { dispatchRpc } from '../server/rpc-dispatch'
import type { HostRpcContext } from '../server/rpc-context'
import { createMeshChannelAccept } from './channel-accept'
import { meshOfferChains, writeMeshGrants } from './delegations'
import { listCapabilityActivity } from './grants'
import { meshRpcPort } from './index'
import { connectMeshMember, type MeshMemberConnection } from './member-client'
import { createMeshMemberLinks, orderMemberRoutes, relayRoutesOf, type MeshMemberLinks, type MeshMemberRoute } from './member-links'
import { createMemberRpcRouter } from './member-router'
import { watchMeshSteps } from './grant-watch'
import { meshHeldPaths, recordMeshPeerReport, resetMeshPeerLinksForTests } from './peer-links'
import { routedPaths } from './route-authority'
import { pemFromRawPublicKey, rawPublicKeyFromPem } from './sign'
import { addMeshMember, createMesh, installMeshDocument, meshStatus, readMeshDocument, removeMeshMember, syncMeshRecords } from './store'

beforeAll(() => { setCryptoBackend(nodeChannelCrypto()) })

const dirs: string[] = []
const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  relayUrl = null
  opens = 0
  for (const close of closers.splice(0).reverse()) await close()
  resetMeshPeerLinksForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The relay every member added after this is set names on its roster entry. */
let relayUrl: string | null = null

/** One mesh across real node homes: the first name creates it, every home holds the same roster. */
function mesh<const Names extends readonly string[]>(...names: Names) {
  const homes = names.map((name) => {
    const home = mkdtempSync(join(tmpdir(), `superone-links-${name}-`))
    dirs.push(home)
    const identity = loadOrCreateIdentity(home)
    return { name, home, identity, key: identity.publicKeyFingerprint, environmentId: identity.environmentId }
  })
  const [owner, ...rest] = homes
  createMesh(owner!.home, { name: owner!.name })
  for (const member of rest) {
    addMeshMember(owner!.home, {
      key: member.key,
      publicKey: Buffer.from(rawPublicKeyFromPem(member.identity.publicKeyPem)).toString('hex'),
      environmentId: member.environmentId,
      name: member.name,
      kind: member.name === 'phone' ? 'phone' : 'node',
      ...(relayUrl ? { routes: [{ url: relayUrl }] } : {}),
    })
  }
  for (const member of rest) installMeshDocument(member.home, readMeshDocument(owner!.home)!)
  return Object.fromEntries(homes.map((member) => [member.name, member])) as { [K in Names[number]]: (typeof homes)[number] }
}

type Member = ReturnType<typeof mesh>[string]

function sessionRow(sessionId: string, harnessId: string) {
  return {
    sessionId, projectId: 'p1', harnessId, providerId: harnessId, title: sessionId, status: 'idle', transcript: [],
    pendingInteraction: null, providerResume: null, cwd: null, createdAt: 1, updatedAt: 1, isPinned: true,
  }
}

/** Where each member's listener is, for the routes the tests hand out in place of relay rooms. */
const listeners = new Map<string, string>()
/** Sockets the tests' routes opened, to see when nothing dials. */
let opens = 0
const direct = (member: { key: string }): MeshMemberRoute[] => {
  const url = listeners.get(member.key)
  return url ? [{ id: `direct:${url}`, relayLegs: 0, open: () => { opens += 1; return new WebSocket(url) } }] : []
}

/**
 * A member running as a node does: a real listener that takes mesh channels,
 * `dispatchRpc` on its home, its own links to other members, and the member
 * router over those links.
 */
async function node(member: Member, options: { routesOf?: (member: { key: string }) => MeshMemberRoute[]; relay?: string } = {}) {
  const auth = new AuthService(openNodeDatabase(join(member.home, 'state.sqlite')), member.identity)
  const rows = [sessionRow('claude-1', 'claude'), sessionRow('codex-1', 'codex')]
  const links = createMeshMemberLinks({
    nodeHome: member.home,
    enabled: () => true,
    offered: () => ['agent'],
    // With a relay, the routes are the ones the roster names, opened by the production dialer.
    ...(options.relay ? {} : { routesOf: options.routesOf ?? direct }),
    intervalMs: 60_000,
    connectTimeoutMs: 5_000,
  })
  const router = createMemberRpcRouter((environmentId) => links.link(environmentId), {
    knows: (environmentId) => links.knows(environmentId),
    meshHome: () => member.home,
  })
  const server: NodeServerHandle = await startNodeServer<HostRpcContext>({
    identity: member.identity,
    auth,
    bindHost: '127.0.0.1',
    bindPort: 0,
    verifyDeviceProof: verifyPayload,
    dispatchRpc,
    createRpcContext: () => ({
      hooks: { experimentalMeshEnabled: () => true },
      mesh: meshRpcPort(member.home),
      identity: member.identity,
      projects: { list: () => [], get: () => null },
      sessions: { list: () => rows, get: (sessionId: string) => rows.find((row) => row.sessionId === sessionId) ?? null },
    }) as never,
    onClientDisconnected: () => {},
    meshChannel: createMeshChannelAccept({
      nodeHome: member.home,
      privateKeyPem: member.identity.privateKeyPem,
      enabled: () => true,
      hold: (fingerprint) => auth.meshSessionHold(fingerprint),
      onAccepted: (decision) => {
        const found = meshStatus(member.home).members?.find((row) => row.key === decision.fingerprint)
        if (found) auth.upsertMeshSession({ fingerprint: found.key, publicKeyPem: pemFromRawPublicKey(Buffer.from(found.publicKey, 'hex')), kind: found.kind })
      },
      onClientRoster: (roster) => { syncMeshRecords(member.home, roster as never) },
    }),
    openRoute: (client) => router.open(client),
  })
  listeners.set(member.key, `${server.url.replace(/^http/, 'ws')}/ws`)
  if (options.relay) {
    const room = new RelayNodeHost({ relayUrl: options.relay, roomId: member.key, onSocket: (socket) => server.acceptChannelSocket(socket), minDelayMs: 50 })
    room.start()
    closers.push(() => room.stop())
  }
  closers.push(async () => {
    links.stop()
    router.close()
    listeners.delete(member.key)
    await server.close()
  })
  return { member, links, server }
}

/** A member's own client to another member's listener, as a phone opens one. */
async function dial(from: Member, to: Member): Promise<MeshMemberConnection> {
  const connection = await connectMeshMember({ nodeHome: from.home, member: meshStatus(from.home).members!.find((row) => row.key === to.key)!, ...direct(to)[0]! })
  closers.push(() => connection.close())
  return connection
}

const grant = (from: Member, to: Member, grants: unknown[], origin?: Member) =>
  writeMeshGrants(from.home, { memberFingerprint: to.key, grants, ...(origin ? { originMember: origin.key } : {}) })
const holds = (member: Member, origin: Member) => meshHeldPaths(member.home).filter((path) => path.origin === origin.key).map((path) => path.path)
const refusal = (call: Promise<unknown>) => call.then(() => null, (error: { code?: string; message?: string }) => ({ code: error.code, message: error.message }))
const ids = (rows: unknown) => (rows as Array<{ sessionId: string }>).map((row) => row.sessionId)
const linked = (links: MeshMemberLinks, to: Member) => { try { links.link(to.environmentId); return true } catch { return false } }

describe('route order', () => {
  it('prefers fewer relay legs, then the route that answered faster, then the listed order', () => {
    const route = (id: string, relayLegs: number): MeshMemberRoute => ({ id, relayLegs, open: () => { throw new Error('unused') } })
    const routes = [route('relay-a', 1), route('relay-b', 1), route('lan', 0)]
    expect(orderMemberRoutes(routes, new Map()).map((item) => item.id)).toEqual(['lan', 'relay-a', 'relay-b'])
    expect(orderMemberRoutes(routes, new Map([['relay-b', 40], ['relay-a', 90]])).map((item) => item.id)).toEqual(['lan', 'relay-b', 'relay-a'])
    // A measured route goes before one never tried.
    expect(orderMemberRoutes(routes, new Map([['relay-b', 400]])).map((item) => item.id)).toEqual(['lan', 'relay-b', 'relay-a'])
  })

  it('reads a member\'s relay rooms from its roster entry: the room is its key, one leg each', () => {
    const dialed: Array<{ relayUrl: string; roomId: string }> = []
    const routes = relayRoutesOf(
      { key: 'ab'.repeat(32), routes: [{ url: 'wss://relay.example' }, { url: 'wss://relay.example' }, { url: 'file:///etc/passwd' }, { url: 'not a url' }] },
      (input) => { dialed.push(input); return {} as NodeSocket },
    )
    expect(routes.map((route) => [route.id, route.relayLegs])).toEqual([['relay:wss://relay.example', 1]])
    routes[0]!.open()
    expect(dialed).toEqual([{ relayUrl: 'wss://relay.example', roomId: 'ab'.repeat(32) }])
  })
})

describe('members that dial each other', () => {
  it('learn what they are passed, link to the member that passes it, and send a call on hop by hop over real connections', async () => {
    const { D, B, A, phone } = mesh('D', 'B', 'A', 'phone')
    const [provider, middle, near] = [await node(D), await node(B), await node(A)]

    // D grants B: D tells B over a connection of its own, and B dials D because it now holds something from it.
    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    await vi.waitFor(() => expect(linked(middle.links, D)).toBe(true), { timeout: 10_000 })
    expect(holds(B, D)).toEqual([[D.key, B.key]])
    // D owns the mesh, so it holds `access` on B from its role and keeps a link of its own to B.
    await vi.waitFor(() => expect(linked(provider.links, B)).toBe(true), { timeout: 10_000 })
    // A grants B nothing and B grants A nothing yet: neither keeps a link to the other.
    expect(linked(near.links, B)).toBe(false)
    expect(linked(middle.links, A)).toBe(false)

    expect(grant(B, A, [{ capability: 'agent', scope: { harness: 'codex' } }], D)).toEqual({ ok: true })
    await vi.waitFor(() => expect(holds(A, D)).toEqual([[D.key, B.key, A.key]]), { timeout: 10_000 })
    await vi.waitFor(() => expect(linked(near.links, B)).toBe(true), { timeout: 10_000 })
    expect(grant(A, phone, [{ capability: 'agent', scope: { harness: 'codex' } }], D)).toEqual({ ok: true })

    const onPhone = await dial(phone, A)
    expect(ids(await onPhone.rpc('session.list', { limit: 10, offset: 0 }, D.environmentId))).toEqual(['codex-1'])
    expect(await refusal(onPhone.rpc('session.get', { sessionId: 'claude-1' }, D.environmentId))).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    expect(listCapabilityActivity(D.home).filter((entry) => entry.reported.length > 0)[0]).toMatchObject({ directCaller: B.key, reported: [phone.key, A.key] })
    // An environment that is no member of the mesh is still not this node.
    expect(await refusal(onPhone.rpc('session.list', {}, 'env-elsewhere'))).toMatchObject({ code: 'environment_mismatch' })

    // D withdraws: B's link is closed for it, B asks again at once, and the capability is gone behind B.
    expect(grant(D, B, [])).toEqual({ ok: true })
    await vi.waitFor(() => expect(holds(A, D)).toEqual([]), { timeout: 10_000 })
    expect(await refusal(onPhone.rpc('session.list', { limit: 10, offset: 0 }, D.environmentId))).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    expect(linked(middle.links, D)).toBe(false)

    // Settled: looking again dials nobody, though the owner's implicit steps are signed anew on every read.
    await Promise.all([provider.links.sync(), middle.links.sync(), near.links.sync()])
    await Promise.all([provider.links.sync(), middle.links.sync(), near.links.sync()])
    const settled = opens
    await Promise.all([provider.links.sync(), middle.links.sync(), near.links.sync()])
    await Promise.all([provider.links.sync(), middle.links.sync(), near.links.sync()])
    expect(opens).toBe(settled)
  }, 60_000)

  it('links to a member whose roster did not have it yet: the first dial hands the roster over, the next one is taken', async () => {
    const { O, D } = mesh('O', 'D')
    // B joins after D last heard from the mesh.
    const home = mkdtempSync(join(tmpdir(), 'superone-links-B-'))
    dirs.push(home)
    const identity = loadOrCreateIdentity(home)
    const B = { name: 'B', home, identity, key: identity.publicKeyFingerprint, environmentId: identity.environmentId }
    addMeshMember(O.home, { key: B.key, publicKey: Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex'), environmentId: B.environmentId, name: 'B', kind: 'node' })
    installMeshDocument(B.home, readMeshDocument(O.home)!)
    expect(meshStatus(D.home).members!.some((member) => member.key === B.key)).toBe(false)

    await node(D)
    const logs: string[] = []
    const links = createMeshMemberLinks({
      nodeHome: B.home, enabled: () => true, offered: () => ['agent'], routesOf: direct, intervalMs: 60_000, connectTimeoutMs: 5_000,
      log: { info: (message) => logs.push(message), warn: (message) => logs.push(message) },
    })
    closers.push(() => links.stop())
    await links.sync()
    expect(logs).toEqual([expect.stringContaining('does not take this device: unknown_member')])
    await vi.waitFor(() => expect(meshStatus(D.home).members!.some((member) => member.key === B.key)).toBe(true), { timeout: 5_000 })
    // D now knows B and grants it something: B is tried again and links.
    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    await vi.waitFor(() => expect(linked(links, D)).toBe(true), { timeout: 15_000 })
  }, 60_000)

  it('reaches a member through its relay room: the room is its key, the link counts one relay leg, and the relay reads nothing', async () => {
    const relay = await startTestRelay()
    closers.push(() => relay.close())
    relayUrl = relay.url
    const { O, D, B } = mesh('O', 'D', 'B')
    await node(D, { relay: relay.url })
    const middle = await node(B, { relay: relay.url })
    await vi.waitFor(() => expect(relay.hasDesktop(D.key) && relay.hasDesktop(B.key)).toBe(true), { timeout: 10_000 })

    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    await vi.waitFor(() => expect(linked(middle.links, D)).toBe(true), { timeout: 15_000 })
    const link = middle.links.link(D.environmentId)
    expect(link.relayLegs).toBe(1)
    expect(ids(await link.client.rpc('session.list', { limit: 10, offset: 0 }))).toEqual(['claude-1', 'codex-1'])
    const crossed = relay.seen.join('\n')
    for (const secret of ['session.list', 'claude-1', 'mesh.offers', '"delegation"']) expect(crossed).not.toContain(secret)

    // The transport drops: nothing was withdrawn, calls are unavailable, and the link comes back after the backoff.
    const revoked: string[] = []
    closers.push(watchMeshSteps(B.home, 'anyone', (origin) => { revoked.push(String(origin)) }))
    relay.dropClients()
    await vi.waitFor(() => expect(linked(middle.links, D)).toBe(false), { timeout: 10_000 })
    expect(holds(B, D)).toEqual([])
    expect(routedPaths(B.home, O.key, D.environmentId)).toEqual([])
    await vi.waitFor(() => expect(linked(middle.links, D)).toBe(true), { timeout: 15_000 })
    expect(holds(B, D)).toEqual([[D.key, B.key]])
    expect(revoked).toEqual([])
  }, 60_000)

  it('does not send a call on for a capability it was told of but has no link of its own to reach', async () => {
    const { D, A, phone } = mesh('D', 'A', 'phone')
    // A cannot reach D: D names no route A can open.
    const near = await node(A, { routesOf: () => [] })
    const provider = await node(D)
    grant(D, A, [{ capability: 'agent' }])
    // D's report reaches A over D's connection, so A knows what it holds.
    await vi.waitFor(() => expect(holds(A, D)).toEqual([[D.key, A.key]]), { timeout: 10_000 })
    expect(linked(near.links, D)).toBe(false)
    grant(A, phone, [{ capability: 'agent' }], D)
    const onPhone = await dial(phone, A)
    const before = listCapabilityActivity(D.home).length
    expect(await refusal(onPhone.rpc('session.list', { limit: 10, offset: 0 }, D.environmentId))).toMatchObject({ code: 'unavailable' })
    expect(listCapabilityActivity(D.home)).toHaveLength(before)
    expect(provider.server.connectedClients()).toEqual([])
  }, 30_000)

  it('stops dialing a member that no longer takes it, until its own roster changes', async () => {
    const { D, B } = mesh('D', 'B')
    await node(D)
    grant(D, B, [{ capability: 'agent' }])
    const chains = meshOfferChains(D.home, B.key)
    // D removed B; B has not heard of it and still believes it holds D's capability.
    removeMeshMember(D.home, { key: B.key, epoch: 1 })
    recordMeshPeerReport(B.home, D.key, { offered: ['agent'], granted: [], chains })
    let dials = 0
    const logs: string[] = []
    const links = createMeshMemberLinks({
      nodeHome: B.home,
      enabled: () => true,
      offered: () => ['agent'],
      routesOf: (member) => direct(member).map((route) => ({ ...route, open: () => { dials += 1; return route.open() } })),
      intervalMs: 60_000,
      connectTimeoutMs: 5_000,
      log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    })
    closers.push(() => links.stop())
    await links.sync()
    await links.sync()
    await links.sync()
    expect(dials).toBe(1)
    expect(logs).toEqual([expect.stringContaining('does not take this device: removed')])
    expect(linked(links, D)).toBe(false)
    // What D passed is set aside, not reachable.
    expect(holds(B, D)).toEqual([])
  }, 30_000)
})
