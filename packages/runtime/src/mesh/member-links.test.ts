import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCryptoBackend } from '@superone/relay-client'
import { createPhoneDirectCalls } from '@superone/relay-client/mesh-direct-calls'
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
import { createMeshMemberLinks, dialMeshMember, orderMemberRoutes, relayRoutesOf, type MeshMemberLinks, type MeshMemberRoute } from './member-links'
import { createMemberRpcRouter } from './member-router'
import { createMeshDirectCalls } from './direct-calls'
import { keepMeshWithdrawals, resetMeshVouchersForTests, type MeshUpstream } from './vouchers'
import { watchMeshSteps } from './grant-watch'
import { meshHeldPaths, recordMeshPeerReport, resetMeshPeerLinksForTests } from './peer-links'
import { routedPaths } from './route-authority'
import { acceptMeshRouteHints, knownMeshRouteHints, meshRouteAddressesOf, publishMeshRouteHints, resetMeshRouteHintsForTests } from './route-hints'
import { pemFromRawPublicKey, rawPublicKeyFromPem } from './sign'
import { addMeshMember, createMesh, installMeshDocument, meshStatus, readMeshDocument, removeMeshMember, syncMeshRecords } from './store'

beforeAll(() => { setCryptoBackend(nodeChannelCrypto()) })

const dirs: string[] = []
const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  relayUrl = null
  opens = 0
  offers = 0
  listenerOpens.length = 0
  addresses.clear()
  for (const close of closers.splice(0).reverse()) await close()
  resetMeshVouchersForTests()
  resetMeshPeerLinksForTests()
  resetMeshRouteHintsForTests()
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

/** The private addresses the tests' hints name, and the loopback listener each stands for. One that stands for none refuses the connection. */
const addresses = new Map<string, string>()
const listenerOpens: string[] = []
const openListener = (url: string) => {
  listenerOpens.push(url)
  return new WebSocket(addresses.get(url) ?? 'ws://127.0.0.1:1/ws')
}
/** A member says where its listener is. */
function publishListener(member: Member, address: string, answers = true) {
  const url = `ws://${address}:4870`
  if (answers) addresses.set(url, listeners.get(member.key)!)
  publishMeshRouteHints(member.home, [{ kind: 'lan', url }])
  return { kind: 'lan' as const, url }
}
/** `mesh.offers` calls every node of the test answered, to see an exchange settle. */
let offers = 0

/**
 * A member running as a node does: a real listener that takes mesh channels,
 * `dispatchRpc` on its home, its own links to other members, and the member
 * router over those links.
 */
async function node(member: Member, options: {
  routesOf?: (member: { key: string }) => MeshMemberRoute[]
  relay?: string
  connectInvocation?: (input: { capability: string; host: string }) => Promise<void>
  /** Send reads for a provider held through other members to the provider itself, as a CLI node does. */
  direct?: boolean
} = {}) {
  const auth = new AuthService(openNodeDatabase(join(member.home, 'state.sqlite')), member.identity)
  const rows = [sessionRow('claude-1', 'claude'), sessionRow('codex-1', 'codex')]
  const links = createMeshMemberLinks({
    nodeHome: member.home,
    enabled: () => true,
    offered: () => ['agent'],
    // With a relay, the routes are the production ones: the rooms the roster names and the listeners the hints name.
    ...(options.relay ? { openListener } : { routesOf: options.routesOf ?? direct }),
    intervalMs: 60_000,
    connectTimeoutMs: 5_000,
  })
  // This node's own link to a member, for a voucher it asks its granter for and a withdrawal it passes on.
  const upstream: MeshUpstream = (target) => {
    const link = links.link(target.environmentId)
    return { rpc: (method, payload) => link.client.rpc(method, payload), ...(link.relayLegs !== undefined ? { relayLegs: link.relayLegs } : {}) }
  }
  const directCalls = options.direct
    ? createMeshDirectCalls({ nodeHome: member.home, enabled: () => true, reach: (environmentId) => links.reach(environmentId), retryMs: 100 })
    : null
  closers.push(keepMeshWithdrawals({ nodeHome: member.home, enabled: () => true, upstream }))
  const router = createMemberRpcRouter((environmentId) => links.link(environmentId), {
    knows: (environmentId) => links.knows(environmentId),
    meshHome: () => member.home,
    ...(directCalls ? { direct: directCalls } : {}),
  })
  const server: NodeServerHandle = await startNodeServer<HostRpcContext>({
    identity: member.identity,
    auth,
    bindHost: '127.0.0.1',
    bindPort: 0,
    verifyDeviceProof: verifyPayload,
    dispatchRpc: (method, payload, ctx) => {
      if (method === 'mesh.offers') offers += 1
      return dispatchRpc(method, payload, ctx)
    },
    createRpcContext: () => ({
      hooks: { experimentalMeshEnabled: () => true, ...(options.connectInvocation ? { connectInvocation: options.connectInvocation } : {}) },
      mesh: meshRpcPort(member.home, { upstream }),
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
    directCalls?.stop()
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

  describe('a read for a provider held through other members', () => {
    /** A route to a member's listener that counts as one relay leg, as its relay room would. */
    const relayed = (member: { key: string }): MeshMemberRoute[] => direct(member).map((route) => ({ ...route, id: `relay:${route.id}`, relayLegs: 1 }))
    /** D grants B, B passes it to A, A to the phone narrowed to Codex. `toB` and `toD` are A's routes to those two. */
    async function chained(routes: { toB: typeof direct; toD: typeof direct }) {
      const members = mesh('D', 'B', 'A', 'phone')
      const { D, B, A, phone } = members
      const [provider, middle] = [await node(D), await node(B)]
      const near = await node(A, { direct: true, routesOf: (member) => member.key === B.key ? routes.toB(member) : member.key === D.key ? routes.toD(member) : direct(member) })
      expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
      await vi.waitFor(() => expect(linked(middle.links, D)).toBe(true), { timeout: 10_000 })
      expect(grant(B, A, [{ capability: 'agent' }], D)).toEqual({ ok: true })
      await vi.waitFor(() => expect(linked(near.links, B)).toBe(true), { timeout: 10_000 })
      await vi.waitFor(() => expect(holds(A, D)).toEqual([[D.key, B.key, A.key]]), { timeout: 10_000 })
      expect(grant(A, phone, [{ capability: 'agent', scope: { harness: 'codex' } }], D)).toEqual({ ok: true })
      const onPhone = await dial(phone, A)
      const list = () => onPhone.rpc('session.list', { limit: 10, offset: 0 }, D.environmentId)
      /** Who D served the phone's last read for. */
      const served = async () => {
        expect(ids(await list())).toEqual(['codex-1'])
        const [entry] = listCapabilityActivity(D.home, 1)
        return { caller: entry!.directCaller, reported: entry!.reported, verified: entry!.verified }
      }
      return { ...members, provider, middle, near, onPhone, list, served }
    }

    it('goes to the provider itself once the route through the chain crosses a relay, and back through the chain when a member withdraws', async () => {
      const { D, B, A, phone, near, onPhone, list, served } = await chained({ toB: relayed, toD: direct })
      // The first read goes from member to member; nothing waits for the direct route.
      expect(await served()).toEqual({ caller: B.key, reported: [phone.key, A.key], verified: [] })
      // A asked B for D's voucher, reached D with no relay leg, and presented the chain: D now serves A itself.
      await vi.waitFor(async () => expect(await served()).toEqual({ caller: A.key, reported: [phone.key], verified: [B.key] }), { timeout: 10_000 })
      expect(linked(near.links, D)).toBe(true)
      // A still enforces the step it passed to the phone: D served A's whole chain, the phone sees Codex only.
      expect(await refusal(onPhone.rpc('session.get', { sessionId: 'claude-1' }, D.environmentId))).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
      // What changes state still goes from member to member: D is asked by B, whatever it then makes of the call.
      const newest = () => listCapabilityActivity(D.home, 1)[0]!
      const read = newest().id
      await onPhone.rpc('session.create', { harnessId: 'codex', projectId: 'p1' }, D.environmentId, 'create-1').catch(() => {})
      expect(newest().id).toBeGreaterThan(read)
      expect(newest()).toMatchObject({ directCaller: B.key, reported: [phone.key, A.key], verified: [] })

      // B takes A's step back: D stops serving A at once, and through B the phone is refused too.
      expect(grant(B, A, [], D)).toEqual({ ok: true })
      await vi.waitFor(async () => expect(await refusal(list())).toMatchObject({ code: 'forbidden' }), { timeout: 10_000 })
      // Refused by B, the call never reaches D.
      const last = newest().id
      expect(await refusal(list())).toMatchObject({ code: 'forbidden' })
      expect(newest().id).toBe(last)

      // Granted again, A is served through B, asks for a new voucher, and is served directly again.
      expect(grant(B, A, [{ capability: 'agent' }], D)).toEqual({ ok: true })
      await vi.waitFor(() => expect(holds(A, D)).toEqual([[D.key, B.key, A.key]]), { timeout: 10_000 })
      await vi.waitFor(async () => expect((await served()).caller).toBe(A.key), { timeout: 10_000 })
    }, 60_000)

    it('lets a phone that reaches its desktop over a relay read from the provider on its own connection, until a member withdraws', async () => {
      // The members are on one LAN, so A sends on from member to member; only the phone's link to A crosses a relay.
      const members = await chained({ toB: direct, toD: direct })
      const { D, B, A, phone, onPhone } = members
      // The phone app's direct calls over the phone's own connections: the one to A, and one it opens to a provider.
      const dialed: string[] = []
      const calls = createPhoneDirectCalls({
        meshId: async () => meshStatus(phone.home).meshId ?? null,
        active: { rpc: (method, payload, options) => onPhone.rpc(method, payload, options?.environmentId), relayLegs: () => 1, environmentId: () => A.environmentId },
        dial: async (_meshId, provider) => {
          dialed.push(provider.key)
          const connection = await dial(phone, Object.values(members).find((member) => 'key' in member && member.key === provider.key) as Member)
          let open = true
          return { rpc: (method, payload, options) => connection.rpc(method, payload, options?.environmentId), relayLegs: () => 1, open: () => open, close: () => { open = false; connection.close() } }
        },
        keyOf: (publicKey) => createHash('sha256').update(Buffer.from(publicKey, 'hex')).digest('hex'),
        retryMs: 100,
      })
      closers.push(() => calls.stop())
      const call = <T = unknown>(method: string, payload: unknown, idempotencyKey?: string) => calls.route<T>(
        { method, payload, options: { environmentId: D.environmentId } },
        () => onPhone.rpc<T>(method, payload, D.environmentId, idempotencyKey),
      )
      const list = () => call('session.list', { limit: 10, offset: 0 })
      /** Who D served the phone's last read for. */
      const served = async () => {
        expect(ids(await list())).toEqual(['codex-1'])
        const [entry] = listCapabilityActivity(D.home, 1)
        return { caller: entry!.directCaller, reported: entry!.reported, verified: entry!.verified }
      }

      // The first read goes from member to member; nothing waits for the direct route.
      expect(await served()).toEqual({ caller: B.key, reported: [phone.key, A.key], verified: [] })
      // The phone asked A for its chain and for D's voucher, dialed D and presented both: D serves the phone itself,
      // on a chain it checked through B and A, and cuts it to Codex as A's step says.
      await vi.waitFor(async () => expect(await served()).toEqual({ caller: phone.key, reported: [], verified: [B.key, A.key] }), { timeout: 10_000 })
      expect(dialed).toEqual([D.key])
      expect(await refusal(call('session.get', { sessionId: 'claude-1' }))).toMatchObject({ code: 'forbidden' })
      // Both refused that read, so the phone still reads from D.
      expect((await served()).caller).toBe(phone.key)
      // What changes state still goes from member to member.
      const newest = () => listCapabilityActivity(D.home, 1)[0]!
      const read = newest().id
      await call('session.create', { harnessId: 'codex', projectId: 'p1' }, 'create-1').catch(() => {})
      expect(newest().id).toBeGreaterThan(read)
      expect(newest()).toMatchObject({ directCaller: B.key, reported: [phone.key, A.key], verified: [] })

      // B takes A's step back: D stops serving the phone at once, and through A and B it is refused too.
      expect(grant(B, A, [], D)).toEqual({ ok: true })
      await vi.waitFor(async () => expect(await refusal(list())).toMatchObject({ code: 'forbidden' }), { timeout: 10_000 })
      // The phone still asks D until its lease runs out, and D refuses it in its own name.
      expect(await refusal(list())).toMatchObject({ code: 'forbidden' })
      expect(newest()).toMatchObject({ directCaller: phone.key, outcome: 'denied' })
    }, 60_000)

    it('stays with the chain while that route crosses no relay, and while the provider cannot be reached directly', async () => {
      for (const routes of [{ toB: direct, toD: direct }, { toB: relayed, toD: () => [] }]) {
        const { B, A, phone, near, served } = await chained(routes)
        for (let i = 0; i < 4; i += 1) {
          expect(await served()).toEqual({ caller: B.key, reported: [phone.key, A.key], verified: [] })
          // Long enough for A to have asked for a voucher and looked at the route.
          await new Promise((resolve) => setTimeout(resolve, 150))
        }
        expect(linked(near.links, B)).toBe(true)
        for (const close of closers.splice(0).reverse()) await close()
        resetMeshVouchersForTests()
        resetMeshPeerLinksForTests()
      }
    }, 60_000)
  })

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

  it('never dials a member it reaches another way, and a dial it is asked for takes nothing from what is held over that', async () => {
    const { D, B } = mesh('D', 'B')
    await node(D)
    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    // B is paired with D, as a desktop is with its node: what D passes it was told over that connection.
    recordMeshPeerReport(B.home, D.key, { offered: ['agent'], granted: ['agent'], chains: meshOfferChains(D.home, B.key) })
    expect(holds(B, D)).toEqual([[D.key, B.key]])
    const paired = (routesOf: (member: { key: string }) => MeshMemberRoute[]) => {
      const links = createMeshMemberLinks({
        nodeHome: B.home, enabled: () => true, offered: () => ['agent'], routesOf,
        linked: (member) => member.key === D.key, intervalMs: 60_000, connectTimeoutMs: 2_000,
      })
      closers.push(() => links.stop())
      return links
    }

    // Held from D and with something to tell it, and still not dialed: neither to keep a link nor to be told.
    const unreachable = paired(() => [{ id: 'closed', relayLegs: 0, open: () => { opens += 1; return new WebSocket('ws://127.0.0.1:1/ws') } }])
    await unreachable.sync()
    expect(opens).toBe(0)
    expect(linked(unreachable, D)).toBe(false)
    // Asked for, the dial fails, and what the pairing carries stays.
    await expect(unreachable.reach(D.environmentId)).rejects.toMatchObject({ code: 'unavailable' })
    expect(opens).toBe(1)
    expect(holds(B, D)).toEqual([[D.key, B.key]])
    unreachable.stop()

    // Asked for and answered, the link is kept while it is asked for and no longer.
    const reachable = paired(direct)
    const link = await reachable.reach(D.environmentId)
    expect(ids(await link.client.rpc('session.list', { limit: 10, offset: 0 }))).toEqual(['claude-1', 'codex-1'])
    await reachable.sync()
    expect(linked(reachable, D)).toBe(true)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * 60_000 })
    try {
      await reachable.sync()
    } finally {
      vi.useRealTimers()
    }
    expect(linked(reachable, D)).toBe(false)
    expect(holds(B, D)).toEqual([[D.key, B.key]])
  }, 30_000)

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

  it('asks a member it holds a capability from to connect, and that member dials it back as itself', async () => {
    const { D, B } = mesh('O', 'D', 'B')
    const asked: Array<{ capability: string; host: string }> = []
    let back: MeshMemberConnection | null = null
    // D runs tools for other members: asked, it connects to the session host that asked.
    await node(D, {
      connectInvocation: async (input) => {
        asked.push(input)
        const host = meshStatus(D.home).members!.find((row) => row.key === input.host)!
        back = (await dialMeshMember({ nodeHome: D.home, member: host, routes: direct(host) })).connection
        closers.push(() => back?.close())
      },
    })
    const host = await node(B)
    grant(D, B, [{ capability: 'browser' }])
    await vi.waitFor(() => expect(linked(host.links, D)).toBe(true), { timeout: 10_000 })
    const link = host.links.link(D.environmentId)
    // D may still be on B for its own exchange of offers; it holds nothing from B and closes that link.
    await vi.waitFor(() => expect(host.server.connectedClients()).toEqual([]), { timeout: 10_000 })

    expect(await link.client.rpc('invocation.wake', { capability: 'browser' })).toEqual({ connected: true, capability: 'browser' })
    // D learned who asked from the channel the call came on, and is now connected to it.
    expect(asked).toEqual([{ capability: 'browser', host: B.key }])
    expect(back!.environmentId).toBe(B.environmentId)
    expect(host.server.connectedClients()).toHaveLength(1)

    // A capability D does not grant B opens nothing.
    expect(await refusal(link.client.rpc('invocation.wake', { capability: 'computer' }))).toMatchObject({ code: 'forbidden', message: 'not granted: computer' })
    expect(asked).toHaveLength(1)
  }, 30_000)

  it('answers a session host it cannot reach, or one where nothing runs tools for others, at once', async () => {
    const { D, B } = mesh('O', 'D', 'B')
    await node(D)
    const host = await node(B)
    grant(D, B, [{ capability: 'browser' }])
    await vi.waitFor(() => expect(linked(host.links, D)).toBe(true), { timeout: 10_000 })
    expect(await refusal(host.links.link(D.environmentId).client.rpc('invocation.wake', { capability: 'browser' }))).toMatchObject({ code: 'unavailable', message: 'this device runs no tools for other members' })
  }, 30_000)

  describe('with route hints', () => {
    async function relayed() {
      const relay = await startTestRelay()
      closers.push(() => relay.close())
      relayUrl = relay.url
      return relay
    }
    const legs = (links: MeshMemberLinks, to: Member) => { try { return links.link(to.environmentId).relayLegs } catch { return null } }
    const settle = async (...nodes: Array<{ links: MeshMemberLinks }>) => {
      for (let round = 0; round < 3; round += 1) {
        await Promise.all(nodes.map((item) => item.links.sync()))
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
    }

    it('moves a link from the relay to the member\'s listener once it learns the address, and loses nothing held over it', async () => {
      const relay = await relayed()
      const { D, B, phone } = mesh('O', 'D', 'B', 'phone')
      const provider = await node(D, { relay: relay.url })
      const middle = await node(B, { relay: relay.url })
      await vi.waitFor(() => expect(relay.hasDesktop(D.key) && relay.hasDesktop(B.key)).toBe(true), { timeout: 10_000 })
      grant(D, B, [{ capability: 'agent' }])
      await vi.waitFor(() => expect(legs(middle.links, D)).toBe(1), { timeout: 15_000 })
      grant(B, phone, [{ capability: 'agent' }], D)
      const onPhone = await dial(phone, B)
      expect(ids(await onPhone.rpc('session.list', { limit: 10, offset: 0 }, D.environmentId))).toEqual(['claude-1', 'codex-1'])

      const revoked: string[] = []
      closers.push(watchMeshSteps(B.home, 'anyone', (origin) => { revoked.push(String(origin)) }))
      const held: number[] = []
      const watch = setInterval(() => held.push(routedPaths(B.home, phone.key, D.environmentId).filter((path) => path.reachable).length), 5)
      closers.push(() => clearInterval(watch))
      // A call sent while the link moves is answered.
      publishListener(D, '10.0.0.4')
      const inFlight = onPhone.rpc('session.list', { limit: 10, offset: 0 }, D.environmentId)
      await vi.waitFor(() => expect(legs(middle.links, D)).toBe(0), { timeout: 15_000 })
      expect(ids(await inFlight)).toEqual(['claude-1', 'codex-1'])
      clearInterval(watch)

      expect(listenerOpens).toEqual(['ws://10.0.0.4:4870'])
      expect(holds(B, D)).toEqual([[D.key, B.key]])
      expect(revoked).toEqual([])
      expect(held.length).toBeGreaterThan(0)
      expect(held.every((count) => count === 1)).toBe(true)
      // Calls now leave over the listener: the relay carries none of them.
      await settle(provider, middle)
      const quiet = relay.seen.length
      expect(ids(await onPhone.rpc('session.list', { limit: 10, offset: 0 }, D.environmentId))).toEqual(['claude-1', 'codex-1'])
      expect(relay.seen.length).toBe(quiet)
    }, 60_000)

    it('learns from one member where another listens, dials it there first, and the exchange settles', async () => {
      const relay = await relayed()
      const { D, B, A } = mesh('O', 'D', 'B', 'A')
      const [provider, middle, near] = [await node(D, { relay: relay.url }), await node(B, { relay: relay.url }), await node(A, { relay: relay.url })]
      await vi.waitFor(() => expect([D, B, A].every((member) => relay.hasDesktop(member.key))).toBe(true), { timeout: 10_000 })
      const address = publishListener(D, '10.0.0.4')

      // B holds from D and learns D's address from D itself; A holds from B and is told it by B.
      grant(D, B, [{ capability: 'agent' }])
      await vi.waitFor(() => expect(legs(middle.links, D)).toBe(0), { timeout: 15_000 })
      grant(B, A, [{ capability: 'agent' }])
      await vi.waitFor(() => expect(legs(near.links, B)).toBe(1), { timeout: 15_000 })
      await vi.waitFor(() => expect(meshRouteAddressesOf(A.home, D.key)).toEqual([address]), { timeout: 10_000 })
      expect(provider.server.connectedClients().length).toBeGreaterThan(0)
      expect(listenerOpens.filter((url) => url === address.url)).toHaveLength(1)

      // A is granted by D: its first connection to D is to the listener, with no relay leg.
      grant(D, A, [{ capability: 'agent' }])
      await vi.waitFor(() => expect(legs(near.links, D)).toBe(0), { timeout: 15_000 })
      expect(ids(await near.links.link(D.environmentId).client.rpc('session.list', { limit: 10, offset: 0 }))).toEqual(['claude-1', 'codex-1'])

      // Nothing new to tell: nobody exchanges again.
      await settle(provider, middle, near)
      const settled = offers
      await settle(provider, middle, near)
      expect(offers).toBe(settled)
    }, 60_000)

    it('gives a listener that takes the connection and says nothing a few seconds, then links over the relay', async () => {
      const relay = await relayed()
      const { O, D, B } = mesh('O', 'D', 'B')
      await node(D, { relay: relay.url })
      // Something else answers at the address D names: it accepts and never speaks.
      const taken: Array<{ destroy(): void }> = []
      const silent = createServer((socket) => { taken.push(socket) })
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
      closers.push(() => new Promise<void>((resolve) => {
        for (const socket of taken) socket.destroy()
        silent.close(() => resolve())
      }))
      const address = publishListener(D, '10.0.0.9', false)
      addresses.set(address.url, `ws://127.0.0.1:${(silent.address() as { port: number }).port}/ws`)
      acceptMeshRouteHints(B.home, O.key, knownMeshRouteHints(D.home))
      const middle = await node(B, { relay: relay.url })
      await vi.waitFor(() => expect(relay.hasDesktop(D.key) && relay.hasDesktop(B.key)).toBe(true), { timeout: 10_000 })

      const startedAt = Date.now()
      grant(D, B, [{ capability: 'agent' }])
      await vi.waitFor(() => expect(legs(middle.links, D)).toBe(1), { timeout: 15_000 })
      expect(Date.now() - startedAt).toBeLessThan(6_000)
      expect(listenerOpens).toEqual([address.url])
    }, 60_000)

    it('does not wait on a listener that does not answer, leaves it alone for a while, and keeps the relay link', async () => {
      const relay = await relayed()
      const { O, D, B } = mesh('O', 'D', 'B')
      const provider = await node(D, { relay: relay.url })
      const dead = publishListener(D, '10.0.0.9', false)
      // B was told D's address by another member before it had a reason to dial D.
      expect(acceptMeshRouteHints(B.home, O.key, knownMeshRouteHints(D.home))).toBe(1)
      const middle = await node(B, { relay: relay.url })
      await vi.waitFor(() => expect(relay.hasDesktop(D.key) && relay.hasDesktop(B.key)).toBe(true), { timeout: 10_000 })
      const revoked: string[] = []
      closers.push(watchMeshSteps(B.home, 'anyone', (origin) => { revoked.push(String(origin)) }))

      grant(D, B, [{ capability: 'agent' }])
      await vi.waitFor(() => expect(legs(middle.links, D)).toBe(1), { timeout: 15_000 })
      await settle(provider, middle)
      await settle(provider, middle)
      expect(listenerOpens).toEqual([dead.url])
      expect(legs(middle.links, D)).toBe(1)
      expect(holds(B, D)).toEqual([[D.key, B.key]])
      expect(revoked).toEqual([])
    }, 60_000)
  })
})
