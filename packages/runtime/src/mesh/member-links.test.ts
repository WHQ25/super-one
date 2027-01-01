import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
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
import { createMeshMemberLinks, dialMeshMember, orderMemberRoutes, relayRoutesOf, type MeshMemberLinks, type MeshMemberRoute } from './member-links'
import { createMemberRpcRouter } from './member-router'
import { resetMeshOfferNoticesForTests, watchMeshSteps } from './grant-watch'
import Database from 'better-sqlite3'
import { HostActionChannel } from '../session/host-action-channel'
import { createSqliteHostActionStore } from '../session/host-action-store'
import { effectiveCapabilityGrants } from './local-limits'
import { bindMeshClient, meshHeldPaths, meshTargetMembers, recordMeshPeerReport, resetMeshPeerLinksForTests, resolveMeshTarget, unbindMeshClient } from './peer-links'
import { invocationDigest, NamedInvocations, runMemberTool } from './target'
import { createMeshTargetWake, keepMeshWakeCancels } from './target-wake'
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
  wakes.length = 0
  listenerOpens.length = 0
  addresses.clear()
  for (const close of closers.splice(0).reverse()) await close()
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
/** Every `invocation.wake` a node of the test was asked itself: who called it, who that caller said asked first, and for what. */
const wakes: Array<{ at: string; caller: string | undefined; reported: readonly string[]; payload: unknown }> = []
type WakeInput = Parameters<NonNullable<HostRpcContext['hooks']['connectInvocation']>>[0]

/**
 * A member running as a node does: a real listener that takes mesh channels,
 * `dispatchRpc` on its home, its own links to other members, and the member
 * router over those links.
 */
async function node(member: Member, options: {
  routesOf?: (member: { key: string }) => MeshMemberRoute[]
  relay?: string
  connectInvocation?: (input: WakeInput) => Promise<void>
  cancelInvocations?: (input: { via: string; through: string; route: readonly string[] }) => number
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
    dispatchRpc: (method, payload, ctx) => {
      if (method === 'mesh.offers') offers += 1
      if (method === 'invocation.wake') wakes.push({ at: member.key, caller: ctx.client.meshFingerprint, reported: ctx.reportedChain ?? [], payload })
      return dispatchRpc(method, payload, ctx)
    },
    createRpcContext: () => ({
      hooks: {
        experimentalMeshEnabled: () => true,
        ...(options.connectInvocation ? { connectInvocation: options.connectInvocation } : {}),
        ...(options.cancelInvocations ? { cancelInvocations: options.cancelInvocations } : {}),
      },
      mesh: meshRpcPort(member.home),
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
  // As a node does: what was asked through it is taken back when it stops passing a step on.
  const stopCancels = keepMeshWakeCancels({ nodeHome: member.home, link: (environmentId) => links.link(environmentId) })
  closers.push(async () => {
    stopCancels()
    links.stop()
    router.close()
    listeners.delete(member.key)
    // A test may have closed it already, to take the member away.
    await server.close().catch(() => {})
  })
  return { member, links, server, auth }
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
    // A change is told on from member to member, each gathering for 500 ms first, and `sync` does not wait
    // for that: it has settled once a whole window well past the gathering brings no exchange.
    const quiet = async () => {
      let seen: number
      do {
        seen = offers
        await Promise.all([provider, middle, near].map((item) => item.links.sync()))
        await new Promise((resolve) => setTimeout(resolve, 2_000))
      } while (offers !== seen)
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
     * rules and the wake are the ones a node and a desktop run. S takes the
     * request A sends on, connects to M when asked to, and answers each
     * action with the decision a desktop makes before it runs a tool.
     */
    async function hosted(options: { renewMs?: number } = {}) {
      const members = mesh('S', 'A', 'M')
      const { S, A, M } = members
      const db = new Database(':memory:')
      closers.push(() => { db.close() })
      const actions = createSqliteHostActionStore(db)
      const ref = {} as { channel: HostActionChannel }

      // S, asked for a session host, keeps the action it was asked for and dials that host as itself.
      let consumer: MeshMemberConnection | null = null
      /** How far S's clock is ahead, to let time pass for what it keeps. */
      const ahead = { ms: 0 }
      const named = new NamedInvocations({ now: () => Date.now() + ahead.ms })
      const studio = await node(S, { connectInvocation: async (input) => {
        if (input.connect && !(consumer && !consumer.closed)) consumer = await dial(S, Object.values(members).find((member) => member.key === input.host)!)
        if (input.named) named.name(input.host, input.named.actionId, { ...input.named, capability: input.capability })
      }, cancelInvocations: ({ via, through, route }) => named.drop(via, through, route) })
      type Claim = { actionId: string; claimToken: string; toolName: string; decision: ReturnType<typeof runMemberTool> }
      /** S's consumer claims the actions queued for it, as many as it runs at a time, and decides as a desktop does before it runs a tool. */
      const claim = async (atATime = 10): Promise<Claim[]> => {
        const polled = await consumer!.rpc<{ outstanding: Array<{ actionId: string; version: number; state: string }> }>('session.hostActionsPoll', { waitMs: 0, limit: 10 })
        const claims: Claim[] = []
        for (const action of polled.outstanding.filter((row) => row.state === 'pending').slice(0, atATime)) {
          const claimed = await consumer!.rpc<{ claimToken: string; toolName: string; sessionId: string; args: unknown }>('session.claimHostAction', { actionId: action.actionId, expectedVersion: action.version }, undefined, `claim-${action.actionId}-${action.version}`)
          claims.push({
            actionId: action.actionId,
            ...claimed,
            decision: runMemberTool({
              tool: claimed.toolName,
              grants: effectiveCapabilityGrants(S.home, M.key),
              named: named.claim(M.key, action.actionId, invocationDigest(claimed)),
              grantsOf: (member) => effectiveCapabilityGrants(S.home, member),
            }),
          })
        }
        return claims
      }
      /** And answers each: the tool's result, or the refusal. */
      const answer = async (claims: Claim[]) => {
        for (const { actionId, claimToken, toolName, decision } of claims) {
          await consumer!.rpc('session.respondHostAction', decision.ok
            ? { actionId, claimToken, outcome: 'succeeded', result: { ran: toolName } }
            : { actionId, claimToken, outcome: 'failed', error: { code: 'forbidden', message: decision.message } },
          undefined, `respond-${actionId}`)
          named.forget(M.key, actionId)
        }
        return claims.map((item) => item.decision)
      }
      const serve = async () => answer(await claim())

      const middle = await node(A)
      const host = await node(M, { hostActions: () => ref.channel })
      /** Every action M asked a member for, each time it asked. */
      const asks: string[] = []
      const ask = createMeshTargetWake({ nodeHome: M.home, link: (environmentId) => host.links.link(environmentId) })
      const channel: HostActionChannel = ref.channel = new HostActionChannel({
        store: actions,
        session: () => ({ controllerClientSessionId: 'local', hostActionCapabilityVersion: 1, hostActionToolGroups: ['browser'], closed: false, streaming: true }),
        meshTargets: {
          sessionHostId: M.environmentId,
          resolve: (member) => resolveMeshTarget({
            nodeHome: M.home, selfKey: M.key, member, auth: host.auth,
            // As a session host knows it: the member is connected, and something on its connections asks for its actions.
            connected: (clientSessionId) => host.server.connectedClients().some((client) => client.clientSessionId === clientSessionId) && ref.channel.consumerPolling(clientSessionId),
            wake: (target, capability, asked) => {
              asks.push(asked.actionId)
              return ask(target, capability, asked)
            },
          }),
          members: () => meshTargetMembers(M.home, M.key),
          // An action that waits is asked for again only in the tests that are about it.
          renewMs: options.renewMs ?? 3_600_000,
        },
      })
      closers.push(() => channel.shutdown('test'))

      expect(grant(S, A, [{ capability: 'browser' }])).toEqual({ ok: true })
      await vi.waitFor(() => expect(linked(middle.links, S)).toBe(true), { timeout: 10_000 })
      expect(grant(A, M, [{ capability: 'browser' }], S)).toEqual({ ok: true })
      await vi.waitFor(() => expect(holds(M, S)).toEqual([[S.key, A.key, M.key]]), { timeout: 10_000 })
      // M's own link to A: what it asks of S leaves over it.
      await vi.waitFor(() => expect(linked(host.links, A)).toBe(true), { timeout: 10_000 })
      const snapshot = () => channel.request({ sessionId: 's1', toolName: 'browser_snapshot', toolGroup: 'browser', args: { environmentId: S.environmentId } })
      const queued = () => actions.listOutstanding(host.auth.upsertMeshSession({ fingerprint: S.key, publicKeyPem: S.identity.publicKeyPem, kind: 'desktop' }).clientSessionId)
      return { ...members, studio, middle, host, channel, snapshot, queued, claim, answer, serve, named, ahead, asks, connected: () => consumer !== null && !consumer.closed }
    }
    const settled = (pending: Promise<unknown>) => pending.then((value) => value, (error: { code?: string; message?: string }) => ({ code: error.code, message: error.message }))
    const askedOf = (member: Member) => wakes.filter((wake) => wake.at === member.key)

    it('is run for each action the member in between sends on, and no longer once that member takes its step back', async () => {
      const { S, A, M, snapshot, queued, serve, claim, answer, connected } = await hosted()
      // S grants M nothing itself, and M lists it for the browser by the chain it holds.
      expect(effectiveCapabilityGrants(S.home, M.key)).toEqual([])
      expect(meshTargetMembers(M.home, M.key).find((member) => member.key === S.key)).toMatchObject({ offers: expect.arrayContaining(['browser']), grantsCaller: ['browser'] })

      // M asks A, A sends it on to S as itself, S connects to M, and only then is the action queued, under the id S was told.
      const first = snapshot()
      await vi.waitFor(() => expect(queued()).toHaveLength(1), { timeout: 10_000 })
      expect(connected()).toBe(true)
      expect(askedOf(S)).toEqual([{ at: S.key, caller: A.key, reported: [M.key], payload: { capability: 'browser', actionId: queued()[0]!.actionId, connect: true } }])
      expect(askedOf(A)).toEqual([])
      expect(await serve()).toEqual([{ ok: true, capability: 'browser', via: A.key }])
      expect(await first).toMatchObject({ state: 'succeeded', result: { ran: 'browser_snapshot' } })

      // S is connected now, and is still asked for the next action: it runs what it was asked for and nothing else.
      const second = snapshot()
      await vi.waitFor(() => expect(queued()).toHaveLength(1), { timeout: 10_000 })
      expect(askedOf(S)).toHaveLength(2)
      expect(askedOf(S)[1]).toMatchObject({ caller: A.key, payload: { actionId: queued()[0]!.actionId, connect: false } })
      // Claimed and decided while the chain stands, it runs to its end though A takes M's step back meanwhile.
      const running = await claim()
      expect(running.map((item) => item.decision.ok)).toEqual([true])
      expect(grant(A, M, [], S)).toEqual({ ok: true })
      await answer(running)
      expect(await second).toMatchObject({ state: 'succeeded' })

      // The next action stops at A, which sends nothing on: S is not asked, and nothing is queued for it.
      await vi.waitFor(async () => expect(await settled(snapshot())).toMatchObject({ code: 'forbidden' }), { timeout: 10_000 })
      // What S hears from A after the two requests is only that A took back what it had asked for M.
      expect(askedOf(S).slice(2).map((wake) => wake.payload)).toEqual([{ capability: 'browser', cancel: M.key }])
      expect(queued()).toHaveLength(0)
      // M learns of it, and no longer names S for the browser.
      await vi.waitFor(() => expect(meshTargetMembers(M.home, M.key).find((member) => member.key === S.key)).toMatchObject({ grantsCaller: [] }), { timeout: 10_000 })
    }, 60_000)

    it('is not run when the member in between takes its step back after it sent the request on and before the action is claimed', async () => {
      const { S, A, M, snapshot, queued, serve } = await hosted()
      // S was asked for the action, through A, and M queued it.
      const asked = snapshot()
      await vi.waitFor(() => expect(queued()).toHaveLength(1), { timeout: 10_000 })
      expect(askedOf(S)).toHaveLength(1)

      // A takes M's step back: it tells S, the way the request went, to drop what it sent on for M.
      expect(grant(A, M, [], S)).toEqual({ ok: true })
      await vi.waitFor(() => expect(askedOf(S).at(-1)).toMatchObject({ caller: A.key, payload: { capability: 'browser', cancel: M.key } }), { timeout: 10_000 })
      // S then claims what M queued, and runs nothing.
      expect(await serve()).toEqual([{ ok: false, message: 'not granted: browser' }])
      expect(await settled(asked)).toMatchObject({ state: 'failed', error: { code: 'forbidden' } })
    }, 60_000)

    it('is run after a long wait behind the tools the provider runs, asked for again meanwhile', async () => {
      const { S, A, snapshot, queued, claim, answer, serve, ahead, asks } = await hosted({ renewMs: 250 })
      const all = [snapshot(), snapshot(), snapshot()]
      await vi.waitFor(() => expect(queued()).toHaveLength(3), { timeout: 10_000 })
      // S runs two tools at a time: the third waits in M's queue, claimed by nothing.
      const running = await claim(2)
      expect(running.map((item) => item.decision.ok)).toEqual([true, true])
      const waiting = queued().find((row) => row.state === 'pending')!.actionId
      const askedAgain = () => askedOf(S).filter((wake) => (wake.payload as { actionId?: string }).actionId === waiting)
      const others = () => asks.filter((id) => id !== waiting).length
      const claimedAsked = others()
      // More than a minute passes at S, and M asks for it again each time before S would let it go.
      for (const ms of [20_000, 40_000, 60_000, 80_000]) {
        ahead.ms = ms
        const before = askedAgain().length
        await vi.waitFor(() => expect(askedAgain().length).toBeGreaterThan(before), { timeout: 10_000 })
      }
      // Asked again the way it was asked: through A, as M is then, connected.
      expect(askedAgain().at(-1)).toEqual({ at: S.key, caller: A.key, reported: [expect.any(String)], payload: { capability: 'browser', actionId: waiting, connect: false } })
      // The two S claimed are asked for no more.
      expect(others()).toBe(claimedAsked)

      // The two end, and the third runs.
      await answer(running)
      expect(await serve()).toEqual([{ ok: true, capability: 'browser', via: A.key }])
      expect((await Promise.all(all)).map((result) => result.state)).toEqual(['succeeded', 'succeeded', 'succeeded'])
      // Claimed, it is asked for no more.
      const asked = asks.length
      await new Promise((resolve) => setTimeout(resolve, 800))
      expect(asks).toHaveLength(asked)
    }, 60_000)

    it('is asked for no more, and not run, once the member in between takes its step back during the wait', async () => {
      const { S, A, M, snapshot, queued, claim, answer, serve, asks } = await hosted({ renewMs: 250 })
      const all = [snapshot(), snapshot(), snapshot()]
      await vi.waitFor(() => expect(queued()).toHaveLength(3), { timeout: 10_000 })
      const running = await claim(2)
      const waiting = queued().find((row) => row.state === 'pending')!.actionId
      const askedOfS = () => askedOf(S).filter((wake) => (wake.payload as { actionId?: string }).actionId === waiting).length
      await vi.waitFor(() => expect(askedOfS()).toBeGreaterThan(2), { timeout: 10_000 })

      // A takes M's step back while the third waits: A sends on no more of what M asks, and M stops asking.
      expect(grant(A, M, [], S)).toEqual({ ok: true })
      await vi.waitFor(() => expect(askedOf(S).at(-1)).toMatchObject({ caller: A.key, payload: { capability: 'browser', cancel: M.key } }), { timeout: 10_000 })
      const reached = askedOfS()
      let asked = -1
      await vi.waitFor(async () => {
        const before = asks.length
        await new Promise((resolve) => setTimeout(resolve, 800))
        expect(asks).toHaveLength(asked = before)
      }, { timeout: 15_000 })
      expect(askedOfS()).toBe(reached)

      // The two it had claimed end; the third, claimed then, is not run, however long S would have kept it.
      await answer(running)
      expect(await serve()).toEqual([{ ok: false, message: 'not granted: browser' }])
      const results = await Promise.all(all)
      expect(results.map((result) => result.state).sort()).toEqual(['failed', 'succeeded', 'succeeded'])
      expect(results.find((result) => result.actionId === waiting)).toMatchObject({ state: 'failed', error: { code: 'forbidden' } })
      expect(asks).toHaveLength(asked)
    }, 90_000)

    it('is not run for a session host that asks the provider itself, or for an action no member asked for', async () => {
      const { S, A, M, host, named, ahead, snapshot, queued, serve } = await hosted()
      // M says A sent it: S decides by what it grants the member that calls it, and M is granted nothing.
      const own = await dial(M, S)
      const forged = own.rpc('invocation.wake', { capability: 'browser', actionId: 'forged-1' }, undefined, undefined, [A.key])
      expect(await settled(forged)).toMatchObject({ code: 'forbidden' })
      expect(named.claim(M.key, 'forged-1', 'any')).toBeNull()
      expect(named.claim(A.key, 'forged-1', 'any')).toBeNull()

      // A sends on only what it passes on whole: nothing for a capability it passes no step of.
      const through = host.links.link(A.environmentId)
      expect(await settled(through.client.rpc('invocation.wake', { capability: 'computer', actionId: 'other-1' }, S.environmentId))).toMatchObject({ code: 'forbidden' })
      expect(askedOf(S).filter((wake) => wake.caller === A.key)).toEqual([])

      // What M takes back through A is what M asked for: nothing A sent on for another session host.
      named.name('host-n', 'theirs-1', { capability: 'browser', via: A.key, reported: ['host-n'] })
      named.name(M.key, 'mine-1', { capability: 'browser', via: A.key, reported: [M.key] })
      const back = (cancel: string) => through.client.rpc('invocation.wake', { capability: 'browser', cancel }, S.environmentId)
      expect(await back('host-n')).toEqual({ cancelled: 0 })
      expect(await back(A.key)).toEqual({ cancelled: 1 })
      expect(named.claim(M.key, 'mine-1', 'any')).toBeNull()
      expect(named.claim('host-n', 'theirs-1', 'any')).not.toBeNull()

      // An action S was asked for is claimed soon after or not run: asked for and left for longer, it is refused.
      const first = snapshot()
      await vi.waitFor(() => expect(queued()).toHaveLength(1), { timeout: 10_000 })
      ahead.ms = 31_000
      expect(await serve()).toEqual([{ ok: false, message: 'not granted: browser' }])
      expect(await settled(first)).toMatchObject({ state: 'failed', error: { code: 'forbidden' } })
    }, 60_000)

    it('stops when the member in between is away, and is asked without a new connection when it is paired with the host', async () => {
      const { S, M, middle, host, ahead, snapshot, serve, queued } = await hosted()
      const first = snapshot()
      await vi.waitFor(() => expect(queued()).toHaveLength(1), { timeout: 10_000 })
      await serve()
      expect(await first).toMatchObject({ state: 'succeeded' })

      // Paired with M as well, S is addressed over the pairing and still asked for each action; it is not asked to connect.
      const ask = vi.fn(async () => {})
      bindMeshClient(M.home, 'paired-session', S.key)
      const bound = resolveMeshTarget({ nodeHome: M.home, selfKey: M.key, member: S.environmentId, auth: host.auth, connected: () => false, wake: ask })
      expect(bound).toMatchObject({ clientSessionId: 'paired-session' })
      await bound!.wake!('browser', 'action-9')
      expect(ask).toHaveBeenCalledWith({ key: S.key, environmentId: S.environmentId }, 'browser', { connected: true, actionId: 'action-9' })
      const sent = vi.fn(async () => ({}))
      await createMeshTargetWake({ nodeHome: M.home, link: () => ({ client: { rpc: sent } }) })({ key: S.key, environmentId: S.environmentId }, 'browser', { connected: true, actionId: 'action-9' })
      expect(sent).toHaveBeenCalledWith('invocation.wake', { capability: 'browser', actionId: 'action-9', connect: false }, S.environmentId)
      unbindMeshClient(M.home, 'paired-session')

      // Asked for while A was there and not claimed before A went away: no word reaches S, and the time it keeps the action runs out.
      const left = snapshot()
      await vi.waitFor(() => expect(queued()).toHaveLength(1), { timeout: 10_000 })
      await middle.server.close()
      middle.links.stop()
      ahead.ms = 31_000
      expect(await serve()).toEqual([{ ok: false, message: 'not granted: browser' }])
      expect(await settled(left)).toMatchObject({ state: 'failed', error: { code: 'forbidden' } })

      // With A away nothing is sent on, and the next action fails at once.
      const before = askedOf(S).length
      await vi.waitFor(async () => expect((await settled(snapshot()) as { code?: string }).code).toMatch(/^(forbidden|unavailable)$/), { timeout: 15_000 })
      expect(askedOf(S)).toHaveLength(before)
      expect(queued()).toHaveLength(0)
    }, 60_000)
  })

  it('never dials a member it reaches another way, and closes a link it dialed before that', async () => {
    const { D, B } = mesh('D', 'B')
    await node(D)
    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    let paired = false
    const links = createMeshMemberLinks({
      nodeHome: B.home, enabled: () => true, offered: () => ['agent'], routesOf: direct,
      linked: (member) => paired && member.key === D.key, intervalMs: 60_000, connectTimeoutMs: 2_000,
    })
    closers.push(() => links.stop())
    await links.sync()
    expect(linked(links, D)).toBe(true)
    expect(holds(B, D)).toEqual([[D.key, B.key]])

    // B pairs with D, as a desktop does with a node: the link it dialed closes, and what D passes it stays.
    paired = true
    opens = 0
    await links.sync()
    expect(linked(links, D)).toBe(false)
    expect(holds(B, D)).toEqual([[D.key, B.key]])
    // Held from D and with something to tell it, and still not dialed: neither to keep a link nor to be told.
    await links.sync()
    expect(opens).toBe(0)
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

  it.each(['automatic', 'all', 'one'])('recovers after rejoining when only the listener catches up (%s)', async (mode) => {
    const { O, D, B } = mesh('O', 'D', 'B')
    removeMeshMember(O.home, { key: B.key, epoch: 1 })
    installMeshDocument(D.home, readMeshDocument(O.home)!)
    addMeshMember(O.home, {
      key: B.key, publicKey: Buffer.from(rawPublicKeyFromPem(B.identity.publicKeyPem)).toString('hex'),
      environmentId: B.environmentId, name: B.name, kind: 'node',
    })
    installMeshDocument(B.home, readMeshDocument(O.home)!)
    const hash = meshStatus(B.home).rosterHash
    await node(D)
    const logs: string[] = []
    const links = createMeshMemberLinks({
      nodeHome: B.home, enabled: () => true, offered: () => ['agent'], routesOf: direct,
      log: { info: () => {}, warn: (message) => logs.push(message) },
    })
    closers.push(() => links.stop())
    await links.sync()
    expect(logs[0]).toContain('does not take this device: removed')
    installMeshDocument(D.home, readMeshDocument(O.home)!)
    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    await links.sync()
    expect(opens).toBe(1)
    if (mode === 'automatic') {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
      try { await links.sync() } finally { clock.mockRestore() }
    } else {
      const key = mode === 'one' ? D.key : undefined
      await Promise.all([links.refresh(key), links.refresh(key)])
    }
    expect(meshStatus(B.home).rosterHash).toBe(hash)
    expect(linked(links, D)).toBe(true)
    expect(opens).toBe(2)
  }, 30_000)

  it('uses routes learned during refresh and reports members still missing a route', async () => {
    const { D, E, B, F } = mesh('D', 'E', 'B', 'F')
    await node(D)
    await node(E)
    grant(D, B, [{ capability: 'agent' }])
    grant(E, B, [{ capability: 'agent' }])
    const links = createMeshMemberLinks({
      nodeHome: B.home, enabled: () => true, offered: () => ['agent'],
      routesOf: member => member.key === E.key && !holds(B, D).length ? [] : direct(member),
    })
    closers.push(() => links.stop())
    const results = await links.refresh()
    expect(results).toContainEqual({ key: E.key, name: 'E', status: 'connected' })
    expect(results).toContainEqual({ key: F.key, name: 'F', status: 'noRoute' })
  }, 30_000)

  it('limits a manual retry to its target and reuses an established link', async () => {
    const { D, E, B } = mesh('D', 'E', 'B')
    await node(D)
    await node(E)
    grant(D, B, [{ capability: 'agent' }])
    const links = createMeshMemberLinks({
      nodeHome: B.home, enabled: () => true, offered: () => ['agent'], routesOf: direct,
    })
    closers.push(() => links.stop())
    await links.sync()
    const initial = opens
    expect(await links.refresh(D.key)).toEqual([{ key: D.key, name: 'D', status: 'connected' }])
    expect(opens).toBe(initial)
    expect(await links.refresh(E.key)).toEqual([{ key: E.key, name: 'E', status: 'noGrants' }])
    expect(opens).toBe(initial + 1)
    expect(linked(links, D)).toBe(true)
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
    // A manual retry must authenticate again. Repeated clicks must not flood the listener.
    expect(await links.refresh(D.key)).toEqual([{ key: D.key, name: 'D', status: 'refused' }])
    await links.refresh(D.key)
    await links.sync()
    expect(dials).toBe(2)
    expect(linked(links, D)).toBe(false)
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

  it('dials a member that takes its link and closes it later each time, though every dial is answered', async () => {
    const { D, B } = mesh('D', 'B')
    const [provider, middle] = [await node(D), await node(B)]
    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    await vi.waitFor(() => expect(linked(middle.links, D)).toBe(true), { timeout: 10_000 })
    /** D closes B's link; how long B then waits before it dials, and the link is up again. */
    const closed = async () => {
      const before = opens
      for (const client of provider.server.connectedClients()) provider.server.closeSocketsForClient(client.clientSessionId)
      const at = Date.now()
      await vi.waitFor(() => expect(opens).toBeGreaterThan(before), { timeout: 15_000, interval: 20 })
      const waited = Date.now() - at
      await vi.waitFor(() => expect(linked(middle.links, D)).toBe(true), { timeout: 10_000 })
      return waited
    }
    const waits = [await closed(), await closed(), await closed()]
    // Answered each time, and still twice as long each time: 1 s, 2 s, 4 s.
    expect(waits[1]).toBeGreaterThan(waits[0]! + 500)
    expect(waits[2]).toBeGreaterThan(waits[1]! + 1_000)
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
    expect(asked).toEqual([{ capability: 'browser', host: B.key, connect: true }])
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
