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
import { keepMeshWithdrawals, meshMemberLeaseGrants, resetMeshVouchersForTests, type MeshUpstream } from './vouchers'
import { resetMeshOfferNoticesForTests, watchMeshSteps } from './grant-watch'
import Database from 'better-sqlite3'
import { HostActionChannel } from '../session/host-action-channel'
import { createSqliteHostActionStore } from '../session/host-action-store'
import { effectiveCapabilityGrants, setMeshMemberBlocks } from './local-limits'
import { bindMeshClient, meshHeldPaths, meshTargetMembers, recordMeshPeerReport, resetMeshPeerLinksForTests, resolveMeshTarget, unbindMeshClient } from './peer-links'
import { runMemberTool } from './target'
import { createMeshTargetWake } from './target-wake'
import { routedPaths } from './route-authority'
import { acceptMeshRouteHints, knownMeshRouteHints, meshRouteAddressesOf, publishMeshRouteHints, resetMeshRouteHintsForTests } from './route-hints'
import { pemFromRawPublicKey, rawPublicKeyFromPem, signMeshRecord } from './sign'
import { addMeshMember, createMesh, installMeshDocument, meshStatus, readMeshDocument, removeMeshMember, syncMeshRecords } from './store'

beforeAll(() => { setCryptoBackend(nodeChannelCrypto()) })

const dirs: string[] = []
const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  relayUrl = null
  opens = 0
  offers = 0
  vouches = 0
  listenerOpens.length = 0
  addresses.clear()
  for (const close of closers.splice(0).reverse()) await close()
  resetMeshVouchersForTests()
  resetMeshPeerLinksForTests()
  resetMeshRouteHintsForTests()
  resetMeshOfferNoticesForTests()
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
/** `mesh.vouch` calls every node of the test answered, to see when a voucher is asked for. */
let vouches = 0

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
  /** The action queue of the sessions this member hosts, served to a member that connected to run their tools. */
  hostActions?: () => HostActionChannel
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
      if (method === 'mesh.vouch') vouches += 1
      return dispatchRpc(method, payload, ctx)
    },
    createRpcContext: () => ({
      hooks: { experimentalMeshEnabled: () => true, ...(options.connectInvocation ? { connectInvocation: options.connectInvocation } : {}) },
      mesh: meshRpcPort(member.home, { upstream }),
      identity: member.identity,
      idempotency: { payloadHash: () => 'hash', runExclusive: (_client: string, _method: string, _key: string, _hash: string, run: () => Promise<unknown>) => run() },
      projects: { list: () => [], get: () => null },
      sessions: {
        list: () => rows,
        get: (sessionId: string) => rows.find((row) => row.sessionId === sessionId) ?? null,
        ...(options.hostActions ? {
          pollHostActions: (input: Parameters<HostActionChannel['poll']>[0]) => options.hostActions!().poll(input),
          claimHostAction: (input: Parameters<HostActionChannel['claim']>[0]) => options.hostActions!().claim(input),
          respondHostAction: (input: Parameters<HostActionChannel['respond']>[0]) => options.hostActions!().respond(input),
        } : {}),
      },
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
    // A test may have closed it already, to take the member away.
    await server.close().catch(() => {})
  })
  return { member, links, server, auth, upstream }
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

  it('tells a member\'s hints on once, not each time that member signs the same addresses anew', async () => {
    const { D, B, A, X } = mesh('D', 'B', 'A', 'X')
    const [provider, middle, near] = [await node(D), await node(B), await node(A)]
    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    await vi.waitFor(() => expect(holds(B, D)).toEqual([[D.key, B.key]]), { timeout: 10_000 })
    expect(grant(B, A, [{ capability: 'agent' }], D)).toEqual({ ok: true })
    await vi.waitFor(() => expect(holds(A, D)).toEqual([[D.key, B.key, A.key]]), { timeout: 10_000 })
    await vi.waitFor(() => expect(linked(near.links, B) && linked(middle.links, D) && linked(provider.links, B)).toBe(true), { timeout: 10_000 })
    const quiet = async () => {
      for (let round = 0; round < 3; round += 1) {
        await Promise.all([provider, middle, near].map((item) => item.links.sync()))
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }

    // X, which holds nothing and grants nothing, tells B where it listens. B tells the members it talks to.
    const onX = await dial(X, B)
    const meshId = meshStatus(X.home).meshId!
    const start = Date.now()
    const hint = (address: string, issuedAt: number) =>
      signMeshRecord(X.identity.privateKeyPem, { typ: 'routes' as const, meshId, issuer: X.key, issuedAt, routes: [{ kind: 'lan' as const, url: `ws://${address}:4870` }] })
    const say = (address: string, issuedAt: number) => onX.rpc('mesh.offers', { offered: [], granted: [], chains: [], routes: [hint(address, issuedAt)] })
    await say('10.0.0.9', start)
    await vi.waitFor(() => expect(meshRouteAddressesOf(D.home, X.key)).toEqual([{ kind: 'lan', url: 'ws://10.0.0.9:4870' }]), { timeout: 10_000 })
    await quiet()

    // The same address signed anew twenty times is twenty calls from X, and no exchange between the others.
    const before = offers
    for (let index = 1; index <= 20; index += 1) await say('10.0.0.9', start + index)
    await quiet()
    expect(offers - before).toBe(20)

    // Addresses that do change are all taken, and what X says last is what the others end up knowing.
    await say('10.0.0.10', start + 21)
    await say('10.0.0.11', start + 22)
    expect(meshRouteAddressesOf(B.home, X.key)).toEqual([{ kind: 'lan', url: 'ws://10.0.0.11:4870' }])
    await vi.waitFor(() => expect(meshRouteAddressesOf(D.home, X.key)).toEqual([{ kind: 'lan', url: 'ws://10.0.0.11:4870' }]), { timeout: 20_000 })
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

  describe('a tool asked of a provider held through another member', () => {
    /**
     * A studio S grants node A its browser, and A passes it to M, which hosts
     * a session. M is a real session host: the action queue, the target
     * rules and the wake are the ones a node and a desktop run. S connects
     * to M when asked and answers each action with the decision a desktop
     * makes before it runs a tool.
     */
    async function hosted() {
      const members = mesh('S', 'A', 'M')
      const { S, A, M } = members
      const db = new Database(':memory:')
      closers.push(() => { db.close() })
      const actions = createSqliteHostActionStore(db)
      const ref = {} as { channel: HostActionChannel }

      // S, asked by a session host, dials it as itself and serves what is queued for it.
      let consumer: MeshMemberConnection | null = null
      const decisions: Array<{ ok: boolean; verified?: string[]; message?: string }> = []
      const studio = await node(S, { connectInvocation: async ({ host }) => {
        if (consumer && !consumer.closed) return
        consumer = await dial(S, Object.values(members).find((member) => member.key === host)!)
      } })
      /** S's consumer takes every action queued for it: it claims, decides as a desktop does before it runs a tool, and answers. */
      const serve = async () => {
        const polled = await consumer!.rpc<{ outstanding: Array<{ actionId: string; version: number }> }>('session.hostActionsPoll', { waitMs: 0, limit: 10 })
        for (const action of polled.outstanding) {
          const claim = await consumer!.rpc<{ claimToken: string; toolName: string }>('session.claimHostAction', { actionId: action.actionId, expectedVersion: action.version }, undefined, `claim-${action.actionId}`)
          const decision = runMemberTool({
            tool: claim.toolName,
            grants: effectiveCapabilityGrants(S.home, M.key),
            leases: meshMemberLeaseGrants(S.home, M.key),
          })
          decisions.push(decision)
          await consumer!.rpc('session.respondHostAction', decision.ok
            ? { actionId: action.actionId, claimToken: claim.claimToken, outcome: 'succeeded', result: { ran: claim.toolName } }
            : { actionId: action.actionId, claimToken: claim.claimToken, outcome: 'failed', error: { code: 'forbidden', message: decision.message } },
          undefined, `respond-${action.actionId}`)
        }
      }

      const middle = await node(A)
      const host = await node(M, { hostActions: () => ref.channel })
      const wake = createMeshTargetWake({ nodeHome: M.home, reach: (environmentId) => host.links.reach(environmentId), upstream: host.upstream })
      const channel: HostActionChannel = ref.channel = new HostActionChannel({
        store: actions,
        session: () => ({ controllerClientSessionId: 'local', hostActionCapabilityVersion: 1, hostActionToolGroups: ['browser'], closed: false, streaming: true }),
        meshTargets: {
          sessionHostId: M.environmentId,
          resolve: (member) => resolveMeshTarget({
            nodeHome: M.home, selfKey: M.key, member, auth: host.auth,
            // As a session host knows it: the member is connected, and something on its connections asks for its actions.
            connected: (clientSessionId) => host.server.connectedClients().some((client) => client.clientSessionId === clientSessionId) && ref.channel.consumerPolling(clientSessionId),
            wake,
          }),
          members: () => meshTargetMembers(M.home, M.key),
        },
      })
      closers.push(() => channel.shutdown('test'))

      expect(grant(S, A, [{ capability: 'browser' }])).toEqual({ ok: true })
      await vi.waitFor(() => expect(linked(middle.links, S)).toBe(true), { timeout: 10_000 })
      expect(grant(A, M, [{ capability: 'browser' }], S)).toEqual({ ok: true })
      await vi.waitFor(() => expect(holds(M, S)).toEqual([[S.key, A.key, M.key]]), { timeout: 10_000 })
      // M's own link to A: the voucher is asked for over it.
      await vi.waitFor(() => expect(linked(host.links, A)).toBe(true), { timeout: 10_000 })
      const snapshot = () => channel.request({ sessionId: 's1', toolName: 'browser_snapshot', toolGroup: 'browser', args: { environmentId: S.environmentId } })
      return { ...members, studio, middle, host, channel, snapshot, serve, decisions, connected: () => consumer !== null && !consumer.closed }
    }
    const settled = (pending: Promise<unknown>) => pending.then((value) => value, (error: { code?: string; message?: string }) => ({ code: error.code, message: error.message }))

    it('is run on the chain the session host presents, and no longer once the member in between takes its step back', async () => {
      const { S, A, M, snapshot, serve, decisions, connected, host } = await hosted()
      // S grants M nothing itself, and M lists it for the browser by the chain it holds.
      expect(effectiveCapabilityGrants(S.home, M.key)).toEqual([])
      expect(meshTargetMembers(M.home, M.key).find((member) => member.key === S.key)).toMatchObject({ offers: expect.arrayContaining(['browser']), grantsCaller: ['browser'] })

      // M shows S the chain with A's voucher, asks it to connect, and queues the action once it has.
      const first = snapshot()
      await vi.waitFor(() => expect(connected()).toBe(true), { timeout: 10_000 })
      expect(vouches).toBe(2)
      await serve()
      expect(await first).toMatchObject({ state: 'succeeded', result: { ran: 'browser_snapshot' } })
      expect(decisions).toEqual([{ ok: true, capability: 'browser', verified: [A.key] }])

      // The next action finds S connected and the voucher fresh: nothing is asked again.
      const second = snapshot()
      await vi.waitFor(async () => { await serve(); expect(decisions).toHaveLength(2) })
      expect(await second).toMatchObject({ state: 'succeeded' })
      expect(vouches).toBe(2)

      // A takes M's step back while an action is queued: S is told at once and refuses it.
      const third = snapshot()
      await vi.waitFor(() => expect(host.server.connectedClients().length).toBeGreaterThan(0))
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(grant(A, M, [], S)).toEqual({ ok: true })
      await vi.waitFor(() => expect(meshMemberLeaseGrants(S.home, M.key)).toEqual([]), { timeout: 10_000 })
      await serve()
      expect(await settled(third)).toMatchObject({ state: 'failed', error: { code: 'forbidden', message: 'not granted: browser' } })
      // M learns of it and no longer names S for the browser.
      await vi.waitFor(async () => expect(await settled(snapshot())).toMatchObject({ code: 'forbidden' }), { timeout: 10_000 })
      expect(meshTargetMembers(M.home, M.key).find((member) => member.key === S.key)).toMatchObject({ grantsCaller: [] })
    }, 60_000)

    it('stops when the member in between is gone: no new voucher, and the last one runs out', async () => {
      const { S, M, middle, host, snapshot, serve, connected } = await hosted()
      const first = snapshot()
      await vi.waitFor(() => expect(connected()).toBe(true), { timeout: 10_000 })
      await serve()
      expect(await first).toMatchObject({ state: 'succeeded' })
      const served = meshMemberLeaseGrants(S.home, M.key)
      expect(served).toHaveLength(1)

      // Paired with M as well, S is addressed over the pairing and is still shown the chain; it is not asked to connect.
      const ask = vi.fn(async () => {})
      bindMeshClient(M.home, 'paired-session', S.key)
      const bound = resolveMeshTarget({ nodeHome: M.home, selfKey: M.key, member: S.environmentId, auth: host.auth, connected: () => false, wake: ask })
      expect(bound).toMatchObject({ clientSessionId: 'paired-session' })
      await bound!.wake!('browser')
      expect(ask).toHaveBeenCalledWith({ key: S.key, environmentId: S.environmentId }, 'browser', true)
      unbindMeshClient(M.home, 'paired-session')

      // S blocks M on the device itself: the chain gives M no tool there, whoever vouches, until the block is lifted.
      const soon = <T,>(pending: Promise<T>) => Promise.race([pending, new Promise<null>((resolve) => setTimeout(() => resolve(null), 50))])
      setMeshMemberBlocks(S.home, M.key, ['browser'])
      expect(meshMemberLeaseGrants(S.home, M.key)).toEqual([])
      const blocked = settled(snapshot()) as Promise<{ code?: string; error?: { code?: string } }>
      await vi.waitFor(async () => {
        await serve().catch(() => {})
        expect(await soon(blocked)).not.toBeNull()
      }, { timeout: 15_000 })
      const refused = await blocked
      expect(refused.code ?? refused.error?.code).toBe('forbidden')
      setMeshMemberBlocks(S.home, M.key, [])
      const lifted = settled(snapshot())
      await vi.waitFor(async () => {
        await serve().catch(() => {})
        expect(await soon(lifted)).toMatchObject({ state: 'succeeded' })
      }, { timeout: 15_000 })

      await middle.server.close()
      // What S was shown is served for 30 s after its stamp and no longer; a tool claimed after that is refused.
      expect(meshMemberLeaseGrants(S.home, M.key, Date.now() + 29_000)).toHaveLength(1)
      expect(runMemberTool({ tool: 'browser_snapshot', grants: [], leases: meshMemberLeaseGrants(S.home, M.key, Date.now() + 31_000) })).toEqual({ ok: false, message: 'not granted: browser' })
      // And M cannot show it a newer one: with its link to A gone it holds nothing of S.
      await vi.waitFor(async () => expect(await settled(snapshot())).toMatchObject({ code: 'forbidden' }), { timeout: 15_000 })
    }, 60_000)
  })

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

  it('still holds what a member passes over its own link to it when that member\'s pairing here closes', async () => {
    const { S, A } = mesh('S', 'A')
    const [, near] = [await node(S), await node(A)]
    expect(grant(S, A, [{ capability: 'agent' }])).toEqual({ ok: true })
    await vi.waitFor(() => expect(linked(near.links, S)).toBe(true), { timeout: 10_000 })
    expect(holds(A, S)).toEqual([[S.key, A.key]])
    // S is also paired with A and proved which member it is; then that connection closes.
    bindMeshClient(A.home, 'paired-session', S.key)
    unbindMeshClient(A.home, 'paired-session')
    // A's own link to S is up: what S passes is asked for again over it, not left aside until S pairs again.
    await vi.waitFor(() => expect(holds(A, S)).toEqual([[S.key, A.key]]), { timeout: 5_000 })
    expect(linked(near.links, S)).toBe(true)
  }, 30_000)

  it('dials a member that keeps closing its link over a changed grant later each time, not at once', async () => {
    const { D, B } = mesh('D', 'B')
    const [, middle] = [await node(D), await node(B)]
    const scopes = () => meshHeldPaths(B.home).filter((path) => path.origin === D.key).map((path) => path.scope)
    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    await vi.waitFor(() => expect(linked(middle.links, D)).toBe(true), { timeout: 10_000 })
    // D narrows what B holds: B's link is closed for it, and B asks again at once.
    expect(grant(D, B, [{ capability: 'agent', scope: { harness: 'codex' } }])).toEqual({ ok: true })
    await vi.waitFor(() => expect(scopes()).toEqual([{ harness: 'codex' }]), { timeout: 10_000 })
    await vi.waitFor(() => expect(linked(middle.links, D)).toBe(true), { timeout: 10_000 })
    // It does so again right after. B waits before it dials this time, as for a member that did not answer.
    const dialed = opens
    expect(grant(D, B, [{ capability: 'agent', scope: { harness: 'claude' } }])).toEqual({ ok: true })
    await vi.waitFor(() => expect(linked(middle.links, D)).toBe(false), { timeout: 5_000 })
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(opens).toBe(dialed)
    await vi.waitFor(() => expect(scopes()).toEqual([{ harness: 'claude' }]), { timeout: 10_000 })
  }, 60_000)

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
