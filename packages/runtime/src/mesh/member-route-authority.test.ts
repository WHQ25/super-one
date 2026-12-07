import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ADMIN_PAIRING_SCOPES, ALL_AUTH_SCOPES, DATABASE_SCHEMA_GENERATION, PROTOCOL_GENERATION, type SessionLoadResult } from '@superone/shared/environment'
import type { AuthenticatedClient } from '../server/auth-service'
import { createConnectionRpc } from '../server/connection-rpc'
import { loadOrCreateIdentity } from '../server/identity'
import { dispatchRpc } from '../server/rpc-dispatch'
import type { HostRpcContext } from '../server/rpc-context'
import { meshOfferChains, writeMeshGrants } from './delegations'
import { deleteCapabilityGrants, listCapabilityActivity } from './grants'
import { meshRpcPort } from './index'
import { createMemberRpcRouter, type MemberLink, type MemberRpcRouter } from './member-router'
import { dropMeshPeerPaths, meshHeldPaths, recordMeshPeerReport, resetMeshPeerLinksForTests, signMeshBind, verifyPresentedChain } from './peer-links'
import { routedPaths } from './route-authority'
import { rawPublicKeyFromPem, signMeshRecord } from './sign'
import { addMeshMember, createMesh, installMeshDocument, readMeshDocument, removeMeshMember } from './store'
import {
  acceptMeshLease,
  countersignMeshVoucher,
  keepMeshWithdrawals,
  meshWithdrawalsKeptForTests,
  resetMeshVouchersForTests,
  signMeshWithdrawal,
  stampMeshVoucher,
  VOUCHER_SERVE_MS,
  type MeshUpstream,
} from './vouchers'
import { setMeshMemberBlocks, writeMeshDisabledCapabilities } from './local-limits'

const dirs: string[] = []
const routers: MemberRpcRouter[] = []
const stops: Array<() => void> = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  for (const router of routers.splice(0)) router.close()
  vi.useRealTimers()
  resetMeshVouchersForTests()
  resetMeshPeerLinksForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** One mesh across real node homes: the first name creates it, every home holds the same roster. */
function mesh<const Names extends readonly string[]>(...names: Names) {
  const homes = names.map((name) => {
    const home = mkdtempSync(join(tmpdir(), `superone-route-${name}-`))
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
      kind: 'node',
    })
  }
  for (const member of rest) installMeshDocument(member.home, readMeshDocument(owner!.home)!)
  return Object.fromEntries(homes.map((member) => [member.name, member])) as { [K in Names[number]]: (typeof homes)[number] }
}

type Member = ReturnType<typeof mesh>[string]

/** `from` tells `to` what it offers it, as one direction of a `mesh.offers` exchange. */
function report(from: Member, to: Member) {
  return recordMeshPeerReport(to.home, from.key, { offered: ['agent'], granted: [], chains: meshOfferChains(from.home, to.key) })
}

function sessionRow(sessionId: string, harnessId: string) {
  return {
    sessionId, projectId: 'p1', harnessId, providerId: harnessId, title: sessionId, status: 'idle', transcript: [],
    pendingInteraction: null, providerResume: null, cwd: null, createdAt: 1, updatedAt: 1, isPinned: true,
  }
}

type Pushed = { type?: string; event?: { type?: string; reason?: string; subscriptionId?: string } }

/**
 * A member's host: its own methods run through `dispatchRpc` on its node
 * home, and a call for another environment leaves through its member router
 * over the links it is given.
 */
function host(member: Member, links: Record<string, MemberLink> = {}, options: { pairedClients?: boolean } = {}) {
  const rows = [sessionRow('claude-1', 'claude'), sessionRow('codex-1', 'codex')]
  const router = createMemberRpcRouter((environmentId) => {
    const link = links[environmentId]
    if (!link) throw Object.assign(new Error('Remote environment is disconnected'), { code: 'unavailable' })
    return link
  }, { meshHome: () => member.home, pairedClients: options.pairedClients ?? true })
  routers.push(router)
  /** This host's links as it asks a granter for a voucher and passes a withdrawal on. */
  const upstream: MeshUpstream = (target) => {
    const link = links[target.environmentId]
    return link ? { rpc: (method, payload) => link.client.rpc(method, payload), ...(link.relayLegs !== undefined ? { relayLegs: link.relayLegs } : {}) } : null
  }
  const context = {
    hooks: { experimentalMeshEnabled: () => true },
    mesh: meshRpcPort(member.home, { upstream }),
    identity: { environmentId: member.environmentId, aliases: [] },
    projects: { list: () => [{ projectId: 'p1', name: 'p1', path: '/p1' }], get: () => null },
    sessions: {
      list: () => rows,
      get: (sessionId: string) => rows.find((row) => row.sessionId === sessionId) ?? null,
      // One event for each session, for a caller that reads this host's own feed.
      listEventsAfter: (after: string) => rows
        .map((row, index) => ({
          eventId: String(index + 1), sequence: String(index + 1), timestamp: index + 1, aggregateType: 'session', aggregateId: row.sessionId,
          eventType: 'session.renamed', eventVersion: 1, payload: {}, environmentId: member.environmentId,
        }))
        .filter((event) => BigInt(event.sequence) > BigInt(after || '0')),
      snapshotSequence: () => String(rows.length),
      streamEpoch: () => 'epoch',
      streamingAfter: () => [],
      streamingEvents: () => [],
      onEventsAppended: () => () => {},
      viewEvent: (event: unknown) => event,
    },
    topicNotices: { open: () => ({ close() {}, setTopics() {} }) },
  } as unknown as HostRpcContext
  /** A caller's connection to this host: a mesh member by default. */
  const connect = (caller: Partial<AuthenticatedClient> & { name?: string; key?: string; as?: AuthenticatedClient }) => {
    const client: AuthenticatedClient = caller.as ?? {
      clientSessionId: `${caller.name ?? 'client'}@${member.name}`,
      scopes: [...ALL_AUTH_SCOPES],
      devicePublicKeyFingerprint: caller.key ?? 'device',
      devicePublicKeyPem: 'pem',
      ...(caller.key ? { mesh: true, meshFingerprint: caller.key } : {}),
      ...('mesh' in caller ? { mesh: caller.mesh } : {}),
    }
    const replies = new Map<string, { result?: unknown; error?: { code: string; message: string; details?: unknown } }>()
    const pushed: Pushed[] = []
    const route = router.open(client)
    const rpc = createConnectionRpc<HostRpcContext>({
      identity: { environmentId: member.environmentId, aliases: [] },
      client,
      wire: {
        reply: (message) => { const reply = message as { requestId: string }; replies.set(reply.requestId, reply as never) },
        push: (message) => { pushed.push(message as Pushed) },
        startFraming() {},
        tunnel() {},
        read: () => undefined,
        flow: { congested: () => false, onDrain: () => () => {}, budgetBytes: 1 << 20 },
        close() {},
      },
      route: 'lan',
      surface: 'phone',
      context,
      dispatch: dispatchRpc,
      routeRpc: route.dispatch,
      isRevoked: () => false,
      close() {},
    })
    const ready = rpc(() => ({ type: 'handshake', requestId: 'h', payload: { protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } } }))
    let next = 0
    const call = async <T = unknown>(method: string, payload: unknown = {}, environmentId = member.environmentId, reported?: readonly string[]): Promise<T> => {
      await ready
      const requestId = `r${next += 1}`
      await rpc(() => ({ type: 'rpc', requestId, protocolVersion: PROTOCOL_GENERATION.current, environmentId, method, payload, idempotencyKey: requestId, reported }))
      const reply = replies.get(requestId)
      if (!reply) throw new Error(`no reply to ${method}`)
      if (reply.error) throw Object.assign(new Error(reply.error.message), reply.error)
      return reply.result as T
    }
    return { call, pushed }
  }
  /** This host as another member's next hop. */
  const linkFor = (caller: Member, follow: MemberLink['follow'] = vi.fn()): MemberLink => {
    const connection = connect(caller)
    return {
      environmentId: member.environmentId,
      client: { rpc: (method, payload, environmentId, _commandKey, reported) => connection.call(method, payload, environmentId, reported), subscribeDetail: vi.fn(), unsubscribeDetail: vi.fn() },
      follow,
    }
  }
  /** Tell the providers what this host stops passing on, as a running host does. */
  const withdraws = () => { stops.push(keepMeshWithdrawals({ nodeHome: member.home, enabled: () => true, upstream })) }
  return { member, connect, linkFor, withdraws }
}

const refusal = (call: Promise<unknown>) => call.then(() => null, (error: { code?: string; message?: string; details?: { reason?: string } }) =>
  ({ code: error.code, message: error.message, ...(error.details?.reason ? { reason: error.details.reason } : {}) }))
const ids = (rows: unknown) => (rows as Array<{ sessionId: string }>).map((row) => row.sessionId)
const grant = (from: Member, to: Member, grants: unknown[], origin?: Member) =>
  writeMeshGrants(from.home, { memberFingerprint: to.key, grants, ...(origin ? { originMember: origin.key } : {}) })

/** D grants B, B passes it to A, A to the phone; each tells the next what it offers. */
function chain(steps: { toB: unknown; toA: unknown; toPhone: unknown }) {
  const members = mesh('D', 'B', 'A', 'phone')
  const { D, B, A, phone } = members
  expect(grant(D, B, [steps.toB])).toEqual({ ok: true })
  report(D, B)
  expect(grant(B, A, [steps.toA], D)).toEqual({ ok: true })
  report(B, A)
  expect(grant(A, phone, [steps.toPhone], D)).toEqual({ ok: true })
  const provider = host(D)
  const middle = host(B, { [D.environmentId]: provider.linkFor(B) })
  const near = host(A, { [B.environmentId]: middle.linkFor(A) })
  return { ...members, provider, middle, near, onPhone: near.connect(phone) }
}

describe('a call for a provider several members away', () => {
  it('goes one hop at a time, and the provider logs the member that called it with the chain that member reports', async () => {
    const { D, B, A, phone, onPhone } = chain({ toB: { capability: 'agent' }, toA: { capability: 'agent' }, toPhone: { capability: 'agent' } })
    expect(ids(await onPhone.call('session.list', { limit: 10, offset: 0 }, D.environmentId))).toEqual(['claude-1', 'codex-1'])
    expect(await onPhone.call('session.get', { sessionId: 'claude-1', includeTranscript: false }, D.environmentId)).toMatchObject({ harnessId: 'claude' })
    const logged = listCapabilityActivity(D.home)
    expect(logged.length).toBeGreaterThan(0)
    expect(new Set(logged.map((entry) => entry.directCaller))).toEqual(new Set([B.key]))
    // B is the caller D knows; the rest is B's word, first caller first.
    expect(logged.map((entry) => entry.reported)).toEqual(logged.map(() => [phone.key, A.key]))
    // Each member on the way logs its own caller, the provider, and what that caller reported.
    expect(listCapabilityActivity(B.home, 1)).toEqual([expect.objectContaining({ directCaller: A.key, reported: [phone.key], originMember: D.key, outcome: 'ok' })])
    expect(listCapabilityActivity(A.home, 1)).toEqual([expect.objectContaining({ directCaller: phone.key, reported: [], originMember: D.key, outcome: 'ok' })])
    // What a caller reports is logged and nothing more: a phone that names others gains nothing and is named after them.
    await onPhone.call('session.list', { limit: 10, offset: 0 }, D.environmentId, [D.key, 'not a key'])
    await onPhone.call('session.list', { limit: 10, offset: 0 }, D.environmentId, [D.key])
    expect(listCapabilityActivity(D.home, 2).map((entry) => entry.reported)).toEqual([[D.key, phone.key, A.key], [phone.key, A.key]])
  })

  it('gives the caller only what every step leaves: a middle member narrows what it sends on', async () => {
    const { D, onPhone } = chain({
      toB: { capability: 'agent' },
      toA: { capability: 'agent', scope: { harness: 'codex' } },
      toPhone: { capability: 'agent', scope: { harness: 'codex' } },
    })
    const env = D.environmentId
    // The provider answers B with every session; B cuts the list to what it passed on.
    expect(ids(await onPhone.call('session.list', { limit: 10, offset: 0 }, env))).toEqual(['codex-1'])
    // The page is cut after the filter, so a session behind a hidden one is not lost.
    expect(ids(await onPhone.call('session.list', { limit: 1, offset: 0 }, env))).toEqual(['codex-1'])
    expect(ids(await onPhone.call('session.list', { limit: 1, offset: 1 }, env))).toEqual([])
    expect(ids(await onPhone.call('session.listPinned', {}, env))).toEqual(['codex-1'])
    expect(await onPhone.call('session.get', { sessionId: 'codex-1', includeTranscript: false }, env)).toMatchObject({ sessionId: 'codex-1' })
    expect(await refusal(onPhone.call('session.get', { sessionId: 'claude-1' }, env)))
      .toEqual({ code: 'forbidden', message: 'not granted: agent', reason: 'not_granted' })
    expect(await refusal(onPhone.call('session.messages.list', { sessionId: 'claude-1' }, env)))
      .toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    expect(await refusal(onPhone.call('session.get', { sessionId: 'missing' }, env))).toMatchObject({ code: 'forbidden' })
    expect(await refusal(onPhone.call('session.create', { harnessId: 'claude', projectId: 'p1' }, env))).toMatchObject({ code: 'forbidden' })
    expect(await refusal(onPhone.call('session.acquireControl', { sessionId: 'claude-1' }, env))).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    // A session call that names no session cannot be judged by its harness.
    expect(await refusal(onPhone.call('session.messages.list', {}, env))).toMatchObject({ code: 'forbidden', reason: 'unavailable' })
    // What the passing member cannot filter is refused, not sent on unfiltered.
    expect(await refusal(onPhone.call('draft.list', {}, env))).toMatchObject({ code: 'forbidden', reason: 'unavailable' })
    expect(await refusal(onPhone.call('session.events', { afterSequence: '0' }, env))).toMatchObject({ code: 'forbidden', reason: 'unavailable' })
    expect(await refusal(onPhone.call('session.listSettled', {}, env))).toMatchObject({ code: 'forbidden', reason: 'unavailable' })
    expect(await refusal(onPhone.call('session.snapshot', {}, env))).toMatchObject({ code: 'forbidden', reason: 'unavailable' })
    expect(await refusal(onPhone.call('session.archive', { tool: 'project_list' }, env))).toMatchObject({ code: 'forbidden', reason: 'unavailable' })
    // Narrowing by harness does not limit what is not about sessions.
    expect(await onPhone.call('project.list', {}, env)).toEqual([expect.objectContaining({ projectId: 'p1' })])
  })

  it('serves streams and control over one hop only', async () => {
    const { D, onPhone } = chain({ toB: { capability: 'agent' }, toA: { capability: 'agent' }, toPhone: { capability: 'agent' } })
    const env = D.environmentId
    for (const [method, payload] of [
      ['session.load', { sessionId: 'codex-1' }],
      ['topic.subscribe', { subscriptionId: 'sub', afterSequence: '0', topics: [{ kind: 'sessionList', environmentId: env }] }],
      ['session.acquireControl', { sessionId: 'codex-1' }],
    ] as const) {
      expect(await refusal(onPhone.call(method, payload, env))).toMatchObject({ code: 'unavailable' })
    }
  })

  it('routes for a paired client as the member it proves to be, from the call after it proved it', async () => {
    const { D, B, A, phone } = mesh('D', 'B', 'A', 'phone')
    expect(grant(D, A, [{ capability: 'agent' }])).toEqual({ ok: true })
    report(D, A)
    expect(grant(A, phone, [{ capability: 'agent' }], D)).toEqual({ ok: true })
    const provider = host(D)
    const env = D.environmentId
    const sessions = (connection: { call: (method: string, payload?: unknown, environmentId?: string) => Promise<unknown> }) =>
      connection.call('session.list', { limit: 10, offset: 0 }, env)
    const bind = (as: Member, client: string) => ({ proof: signMeshBind(as.identity.privateKeyPem, { member: as.key, host: A.key, client }) })

    // A node routes for members only: a pairing alone reaches nobody else through it.
    const node = host(A, { [env]: provider.linkFor(A) }, { pairedClients: false })
    const paired = node.connect({ name: 'paired', mesh: false })
    expect(await refusal(sessions(paired))).toMatchObject({ code: 'forbidden' })
    // The client proves it is the phone, after it connected: it reaches what A passes on to the phone.
    await paired.call('mesh.bind', bind(phone, `paired@${A.name}`))
    expect(ids(await sessions(paired))).toEqual(['claude-1', 'codex-1'])
    expect(listCapabilityActivity(A.home, 1)).toEqual([expect.objectContaining({ directCaller: phone.key, originMember: D.key, outcome: 'ok' })])
    // And no more than that: a member A passes nothing to is refused.
    const other = node.connect({ name: 'other', mesh: false })
    await other.call('mesh.bind', bind(B, `other@${A.name}`))
    expect(await refusal(sessions(other))).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })

    // Where a pairing is an authorization of its own, as on a desktop, it stays one whichever member the client proves to be.
    const desktop = host(A, { [env]: provider.linkFor(A) })
    const own = desktop.connect({ name: 'own', mesh: false })
    expect(ids(await sessions(own))).toHaveLength(2)
    await own.call('mesh.bind', bind(B, `own@${A.name}`))
    expect(ids(await sessions(own))).toHaveLength(2)
  })

  it('never sends roster or offer exchange on for another member', async () => {
    const { D, B, onPhone } = chain({ toB: { capability: 'agent' }, toA: { capability: 'agent' }, toPhone: { capability: '*' } })
    for (const method of ['mesh.offers', 'mesh.sync', 'mesh.bind', 'mesh.roster']) {
      expect(await refusal(onPhone.call(method, { offered: ['agent'], granted: [], chains: [] }, D.environmentId))).toMatchObject({ code: 'not_found' })
      expect(await refusal(onPhone.call(method, {}, B.environmentId))).toMatchObject({ code: 'not_found' })
    }
  })

  it('is cut off at once when a member on the chain withdraws its step', async () => {
    const { D, B, A, phone, onPhone } = chain({ toB: { capability: 'agent' }, toA: { capability: 'agent' }, toPhone: { capability: 'agent' } })
    const env = D.environmentId
    expect(ids(await onPhone.call('session.list', { limit: 10, offset: 0 }, env))).toHaveLength(2)
    expect(grant(B, A, [], D)).toEqual({ ok: true })
    // Before A hears of it, the call still passes through B, which refuses it.
    expect(await refusal(onPhone.call('session.list', { limit: 10, offset: 0 }, env))).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    // Once B's offers reach A, A holds no chain from D and stops sending.
    report(B, A)
    expect(routedPaths(A.home, phone.key, env)).toEqual([])
    expect(await refusal(onPhone.call('session.list', { limit: 10, offset: 0 }, env))).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
  })

  it('answers unavailable, not refused, while the link to the member that passes it on is closed', async () => {
    const { D, B, A, onPhone } = chain({ toB: { capability: 'agent' }, toA: { capability: 'agent' }, toPhone: { capability: 'agent' } })
    const list = () => onPhone.call('session.list', { limit: 10, offset: 0 }, D.environmentId)
    dropMeshPeerPaths(A.home, B.key)
    expect(await refusal(list())).toMatchObject({ code: 'unavailable' })
    // What the closed path never covered is still a refusal.
    expect(await refusal(onPhone.call('access.listGrants', {}, D.environmentId))).toMatchObject({ code: 'forbidden', message: 'not granted: access' })
    report(B, A)
    expect(ids(await list())).toHaveLength(2)
  })

  it('admits the topics of an update as it would a new subscription', async () => {
    const { D, B, A } = mesh('D', 'B', 'A')
    const env = D.environmentId
    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    report(D, B)
    expect(grant(B, A, [{ capability: 'agent', scope: { harness: 'codex' } }], D)).toEqual({ ok: true })
    const update = vi.fn(async () => {})
    const loaded = { sessionId: 'codex-1', state: { sessionProvider: 'codex' }, messages: [], cursor: { sequence: '0', version: 0, epoch: 'e' }, summarized: false } as unknown as SessionLoadResult
    const provider: MemberLink = {
      environmentId: env,
      client: {
        rpc: vi.fn(async (method: string, payload: { sessionId?: string }) => method === 'session.get'
          ? { sessionId: payload.sessionId, harnessId: payload.sessionId === 'codex-1' ? 'codex' : 'claude' }
          : loaded) as never,
        subscribeDetail: vi.fn(), unsubscribeDetail: vi.fn(),
      },
      follow: async () => ({ close: vi.fn(), update }),
    }
    const onA = host(B, { [env]: provider }).connect(A)
    const session = (sessionId: string) => ({ kind: 'session', environmentId: env, sessionId })
    await onA.call('session.load', { sessionId: 'codex-1' }, env)
    await onA.call('topic.subscribe', { subscriptionId: 'sub', afterSequence: '0', topics: [session('codex-1')] }, env)
    expect(await refusal(onA.call('topic.update', { subscriptionId: 'sub', topics: [{ kind: 'sessionList', environmentId: env }] }, env)))
      .toMatchObject({ code: 'forbidden', reason: 'unavailable' })
    expect(await refusal(onA.call('topic.update', { subscriptionId: 'sub', topics: [session('codex-1'), { kind: 'projects', environmentId: env }] }, env)))
      .toMatchObject({ code: 'forbidden' })
    expect(update).not.toHaveBeenCalled()
    await onA.call('topic.update', { subscriptionId: 'sub', topics: [session('codex-1')] }, env)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('needs a chain from the provider: neither everything nor a named grant of the host reaches a member without one', async () => {
    const { D, B, A, phone } = mesh('D', 'B', 'A', 'phone')
    const provider = host(D)
    const near = host(A, { [D.environmentId]: provider.linkFor(A), [B.environmentId]: host(B).linkFor(A) })
    const onPhone = near.connect(phone)
    const list = () => refusal(onPhone.call('session.list', { limit: 10, offset: 0 }, D.environmentId))
    expect(await list()).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    // A's own capability, by name: it says nothing about D's.
    expect(grant(A, phone, [{ capability: 'agent' }])).toEqual({ ok: true })
    expect(await list()).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    // Everything on A includes what A holds from others, and A holds nothing from D.
    expect(grant(A, phone, [{ capability: '*' }])).toEqual({ ok: true })
    expect(await list()).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    // D grants A only Codex sessions: everything on A now reaches D, inside that.
    expect(grant(D, A, [{ capability: 'agent', scope: { harness: 'codex' } }])).toEqual({ ok: true })
    report(D, A)
    expect(await list()).toBeNull()
    expect(ids(await onPhone.call('session.list', { limit: 10, offset: 0 }, D.environmentId))).toEqual(['codex-1'])
    expect(await refusal(onPhone.call('session.get', { sessionId: 'claude-1' }, D.environmentId))).toMatchObject({ code: 'forbidden' })
    // The step never covered `access`, and everything does not include it.
    expect(await refusal(onPhone.call('access.listGrants', {}, D.environmentId))).toMatchObject({ code: 'forbidden', message: 'not granted: access' })
  })

  it('reaches an environment outside the roster only by everything', async () => {
    const { A, phone } = mesh('A', 'phone')
    const outside: MemberLink = {
      environmentId: 'env-outside',
      client: { rpc: vi.fn(async (method: string) => ({ method })) as never, subscribeDetail: vi.fn(), unsubscribeDetail: vi.fn() },
      follow: vi.fn(),
    }
    const near = host(A, { 'env-outside': outside })
    const onPhone = near.connect(phone)
    expect(grant(A, phone, [{ capability: 'agent' }])).toEqual({ ok: true })
    expect(await refusal(onPhone.call('terminal.list', {}, 'env-outside'))).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    expect(outside.client.rpc).not.toHaveBeenCalled()
    expect(grant(A, phone, [{ capability: '*' }])).toEqual({ ok: true })
    expect(await onPhone.call('terminal.list', {}, 'env-outside')).toEqual({ method: 'terminal.list' })
  })

  it('routes a paired client that is no mesh member only where pairing is the authorization', async () => {
    const { A } = mesh('A', 'phone')
    const outside: MemberLink = {
      environmentId: 'env-outside',
      client: { rpc: vi.fn(async () => ({ ok: true })) as never, subscribeDetail: vi.fn(), unsubscribeDetail: vi.fn() },
      follow: vi.fn(),
    }
    const near = host(A, { 'env-outside': outside })
    expect(await near.connect({ name: 'paired' }).call('terminal.list', {}, 'env-outside')).toEqual({ ok: true })
    // A mesh connection that names no member is never taken for a paired client.
    expect(await refusal(near.connect({ name: 'anonymous', mesh: true }).call('terminal.list', {}, 'env-outside'))).toMatchObject({ code: 'forbidden' })
    const strict = createMemberRpcRouter(() => outside, { meshHome: () => A.home })
    routers.push(strict)
    const route = strict.open({ clientSessionId: 'paired', scopes: [...ALL_AUTH_SCOPES], devicePublicKeyFingerprint: 'device', devicePublicKeyPem: 'pem' })
    expect((await route.dispatch('env-outside', 'terminal.list', {}, {})).error).toMatchObject({ code: 'forbidden' })
  })
})

describe('withdrawing a step from a member with an open stream', () => {
  it('closes what the member follows from that provider and leaves its connection and other providers alone', async () => {
    const { D, E, B, A } = mesh('D', 'E', 'B', 'A')
    const streams = new Map<string, { close: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> }>()
    const follow = (environmentId: string): MemberLink['follow'] => async () => {
      const stream = { close: vi.fn(), update: vi.fn(async () => {}) }
      streams.set(environmentId, stream)
      return stream
    }
    for (const provider of [D, E]) {
      expect(grant(provider, B, [{ capability: 'agent' }])).toEqual({ ok: true })
      report(provider, B)
      expect(grant(B, A, [{ capability: 'agent' }], provider)).toEqual({ ok: true })
    }
    const middle = host(B, {
      [D.environmentId]: host(D).linkFor(B, follow(D.environmentId)),
      [E.environmentId]: host(E).linkFor(B, follow(E.environmentId)),
    })
    const onA = middle.connect(A)
    for (const [subscriptionId, provider] of [['sub-d', D], ['sub-e', E]] as const) {
      await onA.call('topic.subscribe', { subscriptionId, afterSequence: '0', topics: [{ kind: 'sessionList', environmentId: provider.environmentId }] }, provider.environmentId)
    }
    expect([...streams.keys()]).toEqual([D.environmentId, E.environmentId])

    expect(grant(B, A, [], D)).toEqual({ ok: true })
    await vi.waitFor(() => expect(streams.get(D.environmentId)!.close).toHaveBeenCalled())
    expect(onA.pushed.filter((message) => message.event?.type === 'grant_revoked')).toEqual([
      expect.objectContaining({ event: expect.objectContaining({ type: 'grant_revoked', subscriptionId: 'sub-d' }) }),
    ])
    expect(streams.get(E.environmentId)!.close).not.toHaveBeenCalled()
    // The connection is still open: E answers, D is refused.
    expect(ids(await onA.call('session.list', { limit: 10, offset: 0 }, E.environmentId))).toHaveLength(2)
    expect(await refusal(onA.call('session.list', { limit: 10, offset: 0 }, D.environmentId))).toMatchObject({ code: 'forbidden' })

    // A provider that leaves the mesh takes what was reached from it along.
    deleteCapabilityGrants(B.home, E.key)
    await vi.waitFor(() => expect(streams.get(E.environmentId)!.close).toHaveBeenCalled())
  })
})

describe('a chain a member presents to its provider', () => {
  /** D grants B, B passes it to A: the chain A holds, as A would present it to D. */
  function held(toB: unknown = { capability: 'agent' }, toA: unknown = { capability: 'agent', scope: { harness: 'codex' } }) {
    const members = mesh('D', 'B', 'A', 'phone')
    const { D, B, A } = members
    expect(grant(D, B, [toB])).toEqual({ ok: true })
    report(D, B)
    expect(grant(B, A, [toA], D)).toEqual({ ok: true })
    report(B, A)
    const [path] = meshHeldPaths(A.home).filter((item) => item.origin === D.key)
    return { ...members, steps: path!.chain }
  }

  it('gives the member what every step leaves, while the provider still grants the first step', () => {
    const { D, B, A, steps } = held()
    expect(verifyPresentedChain(D.home, A.key, JSON.parse(JSON.stringify(steps)))).toMatchObject({
      ok: true,
      held: { origin: D.key, capability: 'agent', scope: { harness: 'codex' }, path: [D.key, B.key, A.key] },
    })
    // D narrows its grant below the step it signed, then withdraws it: the signed chain gives nothing.
    expect(grant(D, B, [{ capability: 'agent', scope: { harness: 'claude' } }])).toEqual({ ok: true })
    expect(verifyPresentedChain(D.home, A.key, steps)).toEqual({ ok: false, reason: 'not_granted' })
    expect(grant(D, B, [])).toEqual({ ok: true })
    expect(verifyPresentedChain(D.home, A.key, steps)).toEqual({ ok: false, reason: 'not_granted' })
  })

  it('takes the first step only as the provider grants it now: a step it has since replaced, by a wider one too, is none', () => {
    const { D, A, B, steps } = held({ capability: 'agent', scope: { harness: 'codex' } })
    expect(grant(D, B, [{ capability: '*' }])).toEqual({ ok: true })
    // D signs for what it grants today, and no voucher is asked for the step it replaced.
    expect(verifyPresentedChain(D.home, A.key, steps)).toEqual({ ok: false, reason: 'not_granted' })
    // The other way round a signed step would give more than is granted now.
    const wide = held({ capability: '*' }, { capability: '*' })
    expect(grant(wide.D, wide.B, [{ capability: 'agent' }])).toEqual({ ok: true })
    expect(verifyPresentedChain(wide.D.home, wide.A.key, wide.steps)).toEqual({ ok: false, reason: 'not_granted' })
  })

  it('gives nothing to another member, to a chain that was changed, or to one that starts elsewhere', () => {
    const { D, B, A, phone, steps } = held()
    const reason = (consumer: Member, chain: unknown, at = D) => {
      const result = verifyPresentedChain(at.home, consumer.key, chain)
      return result.ok ? 'ok' : result.reason
    }
    // The chain names A; nobody else can present it, not even the member in the middle of it.
    expect(reason(phone, steps)).toBe('wrong_recipient')
    expect(reason(B, steps)).toBe('wrong_recipient')
    // B's own part of it is B's to present.
    expect(reason(B, steps.slice(0, 1))).toBe('ok')
    // A step widened or re-addressed after signing no longer verifies.
    expect(reason(A, [steps[0], { ...steps[1], scope: null }])).toBe('invalid_signature')
    expect(reason(phone, [steps[0], { ...steps[1], to: phone.key }])).toBe('invalid_signature')
    // Without the provider's own step there is nothing to stand on.
    expect(reason(A, steps.slice(1))).toBe('wrong_provider')
    expect(reason(A, steps, B)).toBe('wrong_provider')
    expect(reason(A, [])).toBe('malformed')
    expect(reason(A, 'chain')).toBe('malformed')
    expect(reason(A, [steps[0], { typ: 'delegation' }])).toBe('malformed')
    expect(reason(A, Array.from({ length: 17 }, () => steps[0]))).toBe('malformed')
  })
})


describe('a chain served on a direct connection', () => {
  /** D grants B, B passes it to A. A holds the chain and calls D itself; it has no grant of its own there. */
  function direct(toB: unknown = { capability: 'agent' }, toA: unknown = { capability: 'agent' }) {
    const members = mesh('D', 'B', 'A', 'phone')
    const { D, B, A } = members
    expect(grant(D, B, [toB])).toEqual({ ok: true })
    report(D, B)
    expect(grant(B, A, [toA], D)).toEqual({ ok: true })
    report(B, A)
    const [path] = meshHeldPaths(A.home).filter((item) => item.origin === D.key)
    const steps = path!.chain
    /** What A presents: D's voucher for its step, with B's signature for the step B granted. */
    const proof = () => {
      const voucher = stampMeshVoucher(D.home, steps[0]!)!
      return { chain: steps, voucher, countersigns: [countersignMeshVoucher(B.home, voucher, steps[1]!)] }
    }
    const provider = host(D)
    return { ...members, steps, proof, provider, onA: provider.connect(A) }
  }
  const list = (connection: { call: (method: string, payload?: unknown) => Promise<unknown> }) => connection.call('session.list', { limit: 10, offset: 0 })
  const notGranted = { code: 'forbidden', message: 'not granted: agent', reason: 'not_granted' }
  const revoked = (connection: { pushed: Pushed[] }) => connection.pushed.filter((message) => message.event?.type === 'grant_revoked').length

  it('serves the member what reads, logs the chain it checked, and leaves the rest to the members of the chain', async () => {
    const { D, B, A, proof, provider, onA } = direct()
    expect(await refusal(list(onA))).toEqual(notGranted)
    expect(await onA.call('mesh.chain', proof())).toMatchObject({ capability: 'agent', scope: null, remainingMs: expect.any(Number) })
    expect(ids(await list(onA))).toEqual(['claude-1', 'codex-1'])
    expect(await onA.call('session.get', { sessionId: 'claude-1', includeTranscript: false })).toMatchObject({ harnessId: 'claude' })
    // D names A as its caller, and the members between them as a chain it verified, whatever A reports.
    await onA.call('session.list', { limit: 10, offset: 0 }, D.environmentId, ['not a key'])
    expect(listCapabilityActivity(D.home, 2)).toEqual([
      expect.objectContaining({ directCaller: A.key, reported: [], verified: [B.key], outcome: 'ok' }),
      expect.objectContaining({ directCaller: A.key, reported: [], verified: [B.key], outcome: 'ok' }),
    ])
    // Members A says the call came through are logged as A's word, beside the chain D checked.
    await onA.call('session.list', { limit: 10, offset: 0 }, D.environmentId, [D.key])
    expect(listCapabilityActivity(D.home, 1)).toEqual([expect.objectContaining({ directCaller: A.key, reported: [D.key], verified: [B.key] })])
    // What changes state, takes control or opens a terminal is not served on a chain.
    expect(await refusal(onA.call('session.acquireControl', { sessionId: 'claude-1' }))).toEqual(notGranted)
    expect(await refusal(onA.call('session.create', { harnessId: 'claude', projectId: 'p1' }))).toEqual(notGranted)
    expect(await refusal(onA.call('terminal.create', { cwd: '/p1' }))).toMatchObject({ code: 'forbidden' })
    // Asking the provider to run a session's tools is taken for the capability of the chain, and no other.
    expect(await refusal(onA.call('invocation.wake', { capability: 'agent' }))).toMatchObject({ code: 'unavailable' })
    expect(await refusal(onA.call('invocation.wake', { capability: 'browser' }))).toMatchObject({ code: 'forbidden' })
    expect(await refusal(onA.call('access.listGrants'))).toMatchObject({ code: 'forbidden' })
    // The lease is that connection's: another connection of the same member has to present the chain itself.
    expect(await refusal(list(provider.connect(A)))).toEqual(notGranted)
    // A pairing speaks for whoever paired, so it presents no chain.
    expect(await refusal(provider.connect({ name: 'paired', mesh: false }).call('mesh.chain', proof()))).toMatchObject({ code: 'failed_precondition' })
  })

  it('enforces what every step leaves, on a list and on a call that names a session', async () => {
    const { proof, onA } = direct(
      { capability: '*', scope: { deviceKind: ['ios', 'android'] } },
      { capability: '*', scope: { harness: 'codex', deviceKind: 'ios' } },
    )
    expect(await onA.call('mesh.chain', proof())).toMatchObject({ capability: '*', scope: { harness: 'codex', deviceKind: 'ios' } })
    expect(ids(await list(onA))).toEqual(['codex-1'])
    expect(await onA.call('session.get', { sessionId: 'codex-1', includeTranscript: false })).toMatchObject({ sessionId: 'codex-1' })
    expect(await refusal(onA.call('session.get', { sessionId: 'claude-1' }))).toEqual(notGranted)
    // The provider filters its own feed, which a member that passes a narrowed grant on cannot do.
    expect(((await onA.call('session.events', { afterSequence: '0' })) as { events: Array<{ aggregateId: string }> }).events.map((event) => event.aggregateId)).toEqual(['codex-1'])
    // Everything but `access`: a chain of "everything" does not reach the grants.
    expect(await refusal(onA.call('access.listGrants'))).toMatchObject({ code: 'forbidden' })
  })

  it('adds to what the member holds itself, and logs a call as the chain\'s only when the chain was needed', async () => {
    const { D, B, A, proof, onA } = direct({ capability: 'agent' }, { capability: 'agent', scope: { harness: 'claude' } })
    expect(grant(D, A, [{ capability: 'agent', scope: { harness: 'codex' } }])).toEqual({ ok: true })
    expect(ids(await list(onA))).toEqual(['codex-1'])
    await onA.call('mesh.chain', proof())
    expect(ids(await list(onA))).toEqual(['claude-1', 'codex-1'])
    expect(listCapabilityActivity(D.home, 1)).toEqual([expect.objectContaining({ verified: [B.key] })])
    await onA.call('session.get', { sessionId: 'codex-1', includeTranscript: false })
    expect(listCapabilityActivity(D.home, 1)).toEqual([expect.objectContaining({ directCaller: A.key, reported: [], verified: [] })])
  })

  it('stops at the next call when the provider takes its own step back', async () => {
    const { D, B, proof, onA } = direct()
    const before = proof()
    await onA.call('mesh.chain', before)
    expect(ids(await list(onA))).toHaveLength(2)
    expect(grant(D, B, [])).toEqual({ ok: true })
    expect(revoked(onA)).toBe(1)
    expect(await refusal(list(onA))).toEqual(notGranted)
    // The same vouchers give nothing while the step is gone, and a new voucher is not signed.
    expect(await refusal(onA.call('mesh.chain', before))).toMatchObject({ code: 'forbidden', reason: 'not_granted' })
    expect(stampMeshVoucher(D.home, { to: B.key, capability: 'agent' })).toBeNull()
  })

  it('is held to the limits the provider set on itself, for the member that presents it', async () => {
    const { D, A, proof, provider, onA } = direct()
    await onA.call('mesh.chain', proof())
    expect(ids(await list(onA))).toHaveLength(2)
    // D blocks A on the device. A holds nothing of D itself, and the chain gives it nothing either.
    setMeshMemberBlocks(D.home, A.key, ['agent'])
    expect(revoked(onA)).toBeGreaterThan(0)
    expect(await refusal(list(onA))).toEqual(notGranted)
    // Presenting it again, with a new voucher and on a new connection, changes nothing.
    expect(await refusal(onA.call('mesh.chain', proof()))).toMatchObject({ code: 'forbidden', reason: 'not_granted' })
    const again = provider.connect(A)
    expect(await refusal(again.call('mesh.chain', proof()))).toMatchObject({ code: 'forbidden', reason: 'not_granted' })
    expect(await refusal(list(again))).toEqual(notGranted)
    // The block lifted, the chain is served as before.
    setMeshMemberBlocks(D.home, A.key, [])
    await again.call('mesh.chain', proof())
    expect(ids(await list(again))).toHaveLength(2)
  })

  it('gives of a chain for everything only what the provider does not withhold from its holder', async () => {
    const { D, A, proof, onA } = direct({ capability: '*' }, { capability: '*' })
    expect(await onA.call('mesh.chain', proof())).toMatchObject({ capability: '*' })
    expect(ids(await list(onA))).toHaveLength(2)
    setMeshMemberBlocks(D.home, A.key, ['agent'])
    // The rest of the chain stands, so it is taken; what is blocked is refused on every call.
    await onA.call('mesh.chain', proof())
    expect(await refusal(list(onA))).toEqual(notGranted)
    expect(await refusal(onA.call('invocation.wake', { capability: 'agent' }))).toMatchObject({ code: 'forbidden' })
    expect(await refusal(onA.call('invocation.wake', { capability: 'browser' }))).toMatchObject({ code: 'unavailable' })
  })

  it('takes a first step only as the provider grants it now, not one a narrower grant would cover', async () => {
    const { D, B, A, proof, provider, onA } = direct({ capability: '*' }, { capability: '*' })
    const earlier = proof()
    await onA.call('mesh.chain', earlier)
    expect(ids(await list(onA))).toHaveLength(2)
    // D narrows what it grants B. The step it signed for everything is no step of its own any more.
    expect(grant(D, B, [{ capability: 'browser' }])).toEqual({ ok: true })
    expect(await refusal(list(onA))).toEqual(notGranted)
    // The proof from a moment ago, voucher still in its time, gives nothing: not everything, and not the browser.
    for (const connection of [onA, provider.connect(A)]) {
      expect(await refusal(connection.call('mesh.chain', earlier))).toMatchObject({ code: 'forbidden', reason: 'not_granted' })
      expect(await refusal(connection.call('invocation.wake', { capability: 'browser' }))).toMatchObject({ code: 'forbidden' })
    }
    expect(stampMeshVoucher(D.home, { to: B.key, capability: '*' })).toBeNull()

    // The same when D switches a capability off for everyone: what it grants B is then spelled out without it.
    const other = direct({ capability: '*' }, { capability: '*' })
    const before = other.proof()
    await other.onA.call('mesh.chain', before)
    writeMeshDisabledCapabilities(other.D.home, ['agent'])
    expect(await refusal(list(other.onA))).toEqual(notGranted)
    expect(await refusal(other.onA.call('mesh.chain', before))).toMatchObject({ code: 'forbidden', reason: 'not_granted' })
  })

  it('stops at once when a member on the chain withdraws, until that member signs for the chain again', async () => {
    const { D, B, A, proof, provider, onA } = direct()
    const before = proof()
    await onA.call('mesh.chain', before)
    const onB = provider.connect(B)
    const withdrawal = signMeshWithdrawal(B.home, { origin: D.key, to: A.key })
    expect(await onB.call('mesh.withdraw', { withdrawal })).toEqual({ taken: true })
    expect(revoked(onA)).toBe(1)
    expect(await refusal(list(onA))).toEqual(notGranted)
    // A voucher stamped before the withdrawal arrived is not served again.
    expect(await refusal(onA.call('mesh.chain', before))).toMatchObject({ code: 'forbidden', reason: 'withdrawn' })
    // B grants the step again and signs under a new voucher: that one is served.
    await onA.call('mesh.chain', proof())
    expect(ids(await list(onA))).toHaveLength(2)
    // The same withdrawal sent again, by B or by anyone who saw it, ends nothing.
    expect(await provider.connect(A).call('mesh.withdraw', { withdrawal })).toEqual({ taken: false })
    expect(ids(await list(onA))).toHaveLength(2)
    // A withdrawal for every member B passes D's capabilities to reaches the chain as well.
    expect(await onB.call('mesh.withdraw', { withdrawal: signMeshWithdrawal(B.home, { origin: D.key, to: null }) })).toEqual({ taken: true })
    expect(await refusal(list(onA))).toEqual(notGranted)
    // One that no member signed is refused, and so is one that names somebody outside the mesh.
    expect(await refusal(onB.call('mesh.withdraw', { withdrawal: { ...withdrawal, to: null } }))).toMatchObject({ code: 'invalid_argument' })
    for (const named of [{ to: 'f'.repeat(64) }, { origin: 'f'.repeat(64) }]) {
      const stray = signMeshRecord(B.identity.privateKeyPem, { ...withdrawal, ...named, issuedAt: withdrawal!.issuedAt + 10, sig: undefined })
      expect(await refusal(onB.call('mesh.withdraw', { withdrawal: stray }))).toMatchObject({ code: 'invalid_argument' })
    }
    // One about another provider's capabilities ends nothing here.
    await onA.call('mesh.chain', proof())
    expect(await onB.call('mesh.withdraw', { withdrawal: signMeshWithdrawal(B.home, { origin: A.key, to: A.key }) })).toEqual({ taken: true })
    expect(ids(await list(onA))).toHaveLength(2)
  })

  it('checks every member of a longer chain, and logs them in the order the capability was passed on', async () => {
    const { D, B, A, phone, provider } = direct()
    expect(grant(A, phone, [{ capability: 'agent', scope: { harness: 'codex' } }], D)).toEqual({ ok: true })
    report(A, phone)
    const [path] = meshHeldPaths(phone.home).filter((item) => item.origin === D.key)
    const steps = path!.chain
    expect(steps).toHaveLength(3)
    const voucher = stampMeshVoucher(D.home, steps[0]!)!
    const fromB = countersignMeshVoucher(B.home, voucher, steps[1]!)
    const fromA = countersignMeshVoucher(A.home, voucher, steps[2]!)
    const onPhone = provider.connect(phone)
    // Each member signs for its own step: one signature missing, or given for the other's step, is not enough.
    for (const countersigns of [[fromB], [fromA], [fromB, countersignMeshVoucher(B.home, voucher, steps[2]!)]]) {
      expect(await refusal(onPhone.call('mesh.chain', { chain: steps, voucher, countersigns }))).toMatchObject({ code: 'forbidden', reason: 'not_countersigned' })
    }
    expect(await onPhone.call('mesh.chain', { chain: steps, voucher, countersigns: [fromA, fromB] })).toMatchObject({ capability: 'agent', scope: { harness: 'codex' } })
    expect(ids(await list(onPhone))).toEqual(['codex-1'])
    expect(listCapabilityActivity(D.home, 1)).toEqual([expect.objectContaining({ directCaller: phone.key, reported: [], verified: [B.key, A.key] })])
    // The member next to the provider withdrawing from its receiver ends the phone's lease too.
    expect(await provider.connect(B).call('mesh.withdraw', { withdrawal: signMeshWithdrawal(B.home, { origin: D.key, to: A.key }) })).toEqual({ taken: true })
    expect(await refusal(list(onPhone))).toEqual(notGranted)
  })

  it('logs the chain that serves the call when the member presented several', async () => {
    const { D, B, A, E, provider } = (() => {
      const members = mesh('D', 'B', 'E', 'A')
      const { D, B, E, A } = members
      for (const [middle, harness] of [[B, 'codex'], [E, 'claude']] as const) {
        expect(grant(D, middle, [{ capability: 'agent' }])).toEqual({ ok: true })
        report(D, middle)
        expect(grant(middle, A, [{ capability: 'agent', scope: { harness } }], D)).toEqual({ ok: true })
        report(middle, A)
      }
      return { ...members, provider: host(D) }
    })()
    const onA = provider.connect(A)
    for (const middle of [B, E]) {
      const steps = meshHeldPaths(A.home).find((item) => item.origin === D.key && item.path.includes(middle.key))!.chain
      const voucher = stampMeshVoucher(D.home, steps[0]!)!
      await onA.call('mesh.chain', { chain: steps, voucher, countersigns: [countersignMeshVoucher(middle.home, voucher, steps[1]!)] })
    }
    await onA.call('session.get', { sessionId: 'claude-1', includeTranscript: false })
    expect(listCapabilityActivity(D.home, 1)).toEqual([expect.objectContaining({ verified: [E.key] })])
    await onA.call('session.get', { sessionId: 'codex-1', includeTranscript: false })
    expect(listCapabilityActivity(D.home, 1)).toEqual([expect.objectContaining({ verified: [B.key] })])
    expect(ids(await list(onA))).toEqual(['claude-1', 'codex-1'])
  })

  it('tells the member after refusing the call when a lease is found ended as the call is judged', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { D, proof, onA } = direct()
    await onA.call('mesh.chain', proof())
    await onA.call('topic.subscribe', { subscriptionId: 'sub', afterSequence: '0', topics: [{ kind: 'sessionList', environmentId: D.environmentId }] })
    // The clock passes the lease's end before its timer runs.
    vi.setSystemTime(Date.now() + VOUCHER_SERVE_MS)
    expect(await refusal(list(onA))).toEqual(notGranted)
    await Promise.resolve()
    expect(onA.pushed.filter((message) => message.event?.type === 'grant_revoked')).toEqual([
      expect.objectContaining({ event: expect.objectContaining({ type: 'grant_revoked', reason: 'lease expired', subscriptionId: 'sub' }) }),
    ])
  })

  it('keeps what a member withdrew from this provider apart from what it withdrew from another', async () => {
    const { D, B, A, phone, proof, provider, onA } = direct()
    const onB = provider.connect(B)
    const first = proof()
    await onA.call('mesh.chain', first)
    // B withdraws D's capabilities from A, and afterwards another provider's: the first still counts.
    expect(await onB.call('mesh.withdraw', { withdrawal: signMeshWithdrawal(B.home, { origin: D.key, to: A.key }) })).toEqual({ taken: true })
    expect(await onB.call('mesh.withdraw', { withdrawal: signMeshWithdrawal(B.home, { origin: phone.key, to: A.key }) })).toEqual({ taken: true })
    expect(await refusal(onA.call('mesh.chain', first))).toMatchObject({ code: 'forbidden', reason: 'withdrawn' })
    // Signed in one order and delivered in the other: the one about D is still taken.
    await onA.call('mesh.chain', proof())
    const aboutD = signMeshWithdrawal(B.home, { origin: D.key, to: A.key })
    const aboutOther = signMeshRecord(B.identity.privateKeyPem, { ...aboutD, origin: phone.key, issuedAt: aboutD!.issuedAt + 1_000, sig: undefined })
    expect(await onB.call('mesh.withdraw', { withdrawal: aboutOther })).toEqual({ taken: true })
    expect(ids(await list(onA))).toHaveLength(2)
    expect(await onB.call('mesh.withdraw', { withdrawal: aboutD })).toEqual({ taken: true })
    expect(await refusal(list(onA))).toEqual(notGranted)
  })

  it('stops when a member on the chain leaves the mesh', async () => {
    const { D, B, proof, onA } = direct()
    await onA.call('mesh.chain', proof())
    deleteCapabilityGrants(D.home, B.key)
    expect(revoked(onA)).toBe(1)
    expect(await refusal(list(onA))).toEqual(notGranted)
  })

  it('runs out when no newer voucher is presented, and the connection stays', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { D, proof, onA } = direct()
    await onA.call('mesh.chain', proof())
    await onA.call('topic.subscribe', { subscriptionId: 'sub', afterSequence: '0', topics: [{ kind: 'sessionList', environmentId: D.environmentId }] })
    // A newer voucher after 10 s moves the end; without another, the lease ends 30 s after that stamp.
    vi.advanceTimersByTime(10_000)
    await onA.call('mesh.chain', proof())
    vi.advanceTimersByTime(VOUCHER_SERVE_MS - 1)
    expect(ids(await list(onA))).toHaveLength(2)
    expect(revoked(onA)).toBe(0)
    vi.advanceTimersByTime(1)
    // The stream the member followed on the chain ends with it, and the member is told.
    expect(onA.pushed.filter((message) => message.event?.type === 'grant_revoked')).toEqual([
      expect.objectContaining({ event: expect.objectContaining({ type: 'grant_revoked', subscriptionId: 'sub' }) }),
    ])
    expect(await refusal(list(onA))).toEqual(notGranted)
    // The channel itself is still the member's: it exchanges offers, and presents the chain again.
    expect(await onA.call('mesh.offers', { offered: [], granted: [], chains: [] })).toMatchObject({ host: { chains: [] } })
    await onA.call('mesh.chain', proof())
    expect(ids(await list(onA))).toHaveLength(2)
  })

  it('takes only its own fresh voucher, signed under by every member of the chain', () => {
    const { D, B, A, phone, steps, proof } = direct()
    const reason = (value: unknown, now?: number, consumer = A) => {
      const result = acceptMeshLease(D.home, consumer.key, value, now === undefined ? {} : { now })
      return result.ok ? 'ok' : result.reason
    }
    const good = proof()
    const resign = (member: Member, record: object) => signMeshRecord(member.identity.privateKeyPem, { ...record, sig: undefined })
    expect(reason(good)).toBe('ok')
    expect(reason(JSON.parse(JSON.stringify(good)))).toBe('ok')
    expect(reason(good, good.voucher.stampedAt + VOUCHER_SERVE_MS - 1)).toBe('ok')
    expect(reason(good, good.voucher.stampedAt + VOUCHER_SERVE_MS)).toBe('stale')
    expect(reason({ ...good, voucher: resign(D, { ...good.voucher, stampedAt: good.voucher.stampedAt + 60_000 }) })).toBe('future')
    expect(reason({ ...good, voucher: resign(D, { ...good.voucher, start: good.voucher.start - 1 }) })).toBe('restarted')
    expect(reason({ ...good, voucher: { ...good.voucher, stampedAt: good.voucher.stampedAt + 1 } })).toBe('invalid_signature')
    // A voucher is the provider's, for the first step of this chain.
    expect(reason({ ...good, voucher: resign(B, { ...good.voucher, issuer: B.key }) })).toBe('wrong_voucher')
    expect(reason({ ...good, voucher: resign(D, { ...good.voucher, step: 'another step' }) })).toBe('wrong_voucher')
    // Every member after the provider signs under that voucher, for the step it granted.
    expect(reason({ ...good, countersigns: [] })).toBe('not_countersigned')
    const other = stampMeshVoucher(D.home, steps[0]!)!
    expect(reason({ ...good, voucher: other })).toBe('not_countersigned')
    expect(reason({ ...good, countersigns: [countersignMeshVoucher(B.home, good.voucher, { ...steps[1]!, scope: { harness: 'codex' } })] })).toBe('not_countersigned')
    expect(reason({ ...good, countersigns: [countersignMeshVoucher(A.home, good.voucher, steps[1]!)] })).toBe('not_countersigned')
    expect(reason({ ...good, countersigns: [{ ...good.countersigns[0]!, sig: countersignMeshVoucher(B.home, other, steps[1]!).sig }] })).toBe('invalid_signature')
    // The chain is still checked as a chain, for the member that presents it.
    expect(reason(good, undefined, phone)).toBe('wrong_recipient')
    expect(reason({ ...good, chain: steps.slice(1) })).toBe('wrong_provider')
    expect(reason({ voucher: good.voucher, countersigns: good.countersigns })).toBe('malformed')
    expect(reason({ ...good, voucher: null })).toBe('malformed')
    expect(reason({ ...good, countersigns: Array.from({ length: 17 }, () => good.countersigns[0]) })).toBe('malformed')
    expect(reason(null)).toBe('malformed')
  })
})

describe('a voucher asked of the members of a chain', () => {
  /** D grants B, B passes it to A, A to the phone. The phone asks A for the voucher and calls D itself. */
  function asked(toPhone: unknown = { capability: 'agent', scope: { harness: 'codex' } }) {
    const members = mesh('D', 'B', 'A', 'phone')
    const { D, B, A, phone } = members
    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    report(D, B)
    expect(grant(B, A, [{ capability: 'agent' }], D)).toEqual({ ok: true })
    report(B, A)
    expect(grant(A, phone, [toPhone], D)).toEqual({ ok: true })
    report(A, phone)
    const provider = host(D)
    // B reaches D over a relay; A reaches B on the LAN.
    const middle = host(B, { [D.environmentId]: { ...provider.linkFor(B), relayLegs: 1 } })
    const near = host(A, { [B.environmentId]: { ...middle.linkFor(A), relayLegs: 0 } })
    const steps = meshHeldPaths(phone.home).find((item) => item.origin === D.key)!.chain
    const atA = near.connect(phone)
    const atD = provider.connect(phone)
    const vouch = () => atA.call<{ voucher: unknown; countersigns: unknown[]; relayLegs: number }>('mesh.vouch', { chain: steps })
    const present = async () => atD.call('mesh.chain', { chain: steps, ...(await vouch()) })
    const list = () => atD.call('session.list', { limit: 10, offset: 0 })
    return { ...members, provider, middle, near, steps, atA, atD, vouch, present, list }
  }
  const notGranted = { code: 'forbidden', message: 'not granted: agent', reason: 'not_granted' }

  it('comes from the provider with the signature of every member on the way, and is served there', async () => {
    const { D, B, A, phone, vouch, present, list } = asked()
    const vouched = await vouch()
    expect(vouched.voucher).toMatchObject({ typ: 'voucher', issuer: D.key })
    expect(vouched.countersigns.map((item) => (item as { issuer: string }).issuer)).toEqual([B.key, A.key])
    // What a call from member to member would cross on the way to D, as each member knows its own link.
    expect(vouched.relayLegs).toBe(1)
    expect(await present()).toMatchObject({ capability: 'agent', scope: { harness: 'codex' } })
    expect(ids(await list())).toEqual(['codex-1'])
    expect(listCapabilityActivity(D.home, 1)).toEqual([expect.objectContaining({ directCaller: phone.key, reported: [], verified: [B.key, A.key] })])
    // Asking is no use of the capability: D logged the phone's call and nothing for B.
    expect(listCapabilityActivity(D.home).every((entry) => entry.directCaller === phone.key)).toBe(true)
  })

  it('serves a phone as a desktop names it on its phone link: chains, voucher, presentation and a read', async () => {
    const { D, B, A, phone, provider, near } = asked()
    // What a desktop makes of a phone on a mesh channel: the member key from the handshake, and a pairing's scopes.
    const onPhoneLink = (): AuthenticatedClient => ({
      clientSessionId: 'phone:device-1',
      scopes: [...ADMIN_PAIRING_SCOPES],
      devicePublicKeyFingerprint: phone.key,
      devicePublicKeyPem: '',
      mesh: true,
      meshFingerprint: phone.key,
      meshKind: 'phone',
      hostActionConsumer: false,
    })
    const atA = near.connect({ as: onPhoneLink() })
    const atD = provider.connect({ as: onPhoneLink() })
    // The phone reports nothing of its own and is told the chains A offers it.
    const offers = await atA.call<{ host: { chains: Array<Array<{ from: string; to: string }>> } }>('mesh.offers', {})
    const chain = offers.host.chains.find((steps) => steps.length === 3)!
    expect(chain.map((step) => [step.from, step.to])).toEqual([[D.key, B.key], [B.key, A.key], [A.key, phone.key]])
    expect(meshHeldPaths(A.home).filter((path) => path.origin === D.key).map((path) => path.path)).toEqual([[D.key, B.key, A.key]])
    const vouched = await atA.call<{ voucher: unknown; countersigns: unknown[] }>('mesh.vouch', { chain })
    expect(await atD.call('mesh.chain', { chain, ...vouched })).toMatchObject({ capability: 'agent', scope: { harness: 'codex' } })
    expect(ids(await atD.call('session.list', { limit: 10, offset: 0 }))).toEqual(['codex-1'])
    expect(listCapabilityActivity(D.home, 1)).toEqual([expect.objectContaining({ directCaller: phone.key, reported: [], verified: [B.key, A.key] })])
  })

  it('is given only by the member that granted the last step, to the member it granted it to', async () => {
    const { B, A, steps, atA, middle, near } = asked()
    // B did not grant the phone's step, and A's caller here is not the phone.
    expect(await refusal(middle.connect(A).call('mesh.vouch', { chain: steps }))).toMatchObject({ code: 'forbidden', reason: 'wrong_step' })
    expect(await refusal(near.connect(B).call('mesh.vouch', { chain: steps }))).toMatchObject({ code: 'forbidden', reason: 'wrong_step' })
    // A chain A does not offer as it stands: a step changed, or one left out.
    expect(await refusal(atA.call('mesh.vouch', { chain: [steps[0], steps[2]] }))).toMatchObject({ code: 'forbidden', reason: 'not_granted' })
    expect(await refusal(atA.call('mesh.vouch', { chain: [steps[0], steps[1], { ...steps[2], scope: null }] }))).toMatchObject({ code: 'forbidden', reason: 'not_granted' })
    expect(await refusal(atA.call('mesh.vouch', { chain: 'chain' }))).toMatchObject({ code: 'invalid_argument', reason: 'malformed' })
    expect(await refusal(near.connect({ name: 'paired', mesh: false }).call('mesh.vouch', { chain: steps }))).toMatchObject({ code: 'failed_precondition' })
  })

  it('is refused once any member no longer grants its step, before the next member learns of it', async () => {
    const { D, B, A, phone, vouch, present } = asked()
    await present()
    // B takes its step back and has not told A yet: A still holds the chain as far as it knows, and B refuses.
    expect(grant(B, A, [], D)).toEqual({ ok: true })
    expect(await refusal(vouch())).toMatchObject({ code: 'forbidden', reason: 'not_granted' })
    // B grants it again; then A blocks the phone on its own device.
    expect(grant(B, A, [{ capability: 'agent' }], D)).toEqual({ ok: true })
    await present()
    setMeshMemberBlocks(A.home, phone.key, ['agent'])
    expect(await refusal(vouch())).toMatchObject({ code: 'forbidden', reason: 'not_granted' })
    setMeshMemberBlocks(A.home, phone.key, [])
    // D takes its own step back: no voucher is stamped.
    expect(grant(D, B, [])).toEqual({ ok: true })
    expect(await refusal(vouch())).toMatchObject({ code: 'forbidden', reason: 'not_granted' })
  })

  it('is refused as unavailable, not as taken away, while a member on the way cannot reach its granter', async () => {
    const { D, B, vouch, present, list } = asked()
    await present()
    // B's link to D closes: B sets what it held through it aside, and the grants all stand.
    dropMeshPeerPaths(B.home, D.key)
    expect(await refusal(vouch())).toMatchObject({ code: 'unavailable', reason: 'unavailable' })
    // The lease D already serves is not ended by that; it runs out by itself.
    expect(ids(await list())).toEqual(['codex-1'])
    // The link is back: B holds the chain again and vouches.
    report(D, B)
    expect((await vouch()).countersigns).toHaveLength(2)
  })

  it('is not given to a member whose access the host suspended or paused', async () => {
    const { D, B } = mesh('D', 'B')
    expect(grant(D, B, [{ capability: 'agent' }])).toEqual({ ok: true })
    report(D, B)
    const steps = meshHeldPaths(B.home).find((item) => item.origin === D.key)!.chain
    for (const [hold, reason] of [[{ suspended: true, paused: false }, 'suspended'], [{ suspended: false, paused: true }, 'paused']] as const) {
      const port = meshRpcPort(D.home, { hold: (fingerprint) => fingerprint === B.key ? hold : null })
      expect(await port.vouch(B.key, steps)).toEqual({ ok: false, reason })
    }
    expect(await meshRpcPort(D.home, { hold: () => null }).vouch(B.key, steps)).toMatchObject({ ok: true, countersigns: [] })
  })

  it('passes a withdrawal on once, and never back to the member it came from', async () => {
    const { D, B, A, phone } = mesh('D', 'B', 'A', 'phone')
    // A holds D's capability through B and through the phone.
    for (const middle of [B, phone]) {
      expect(grant(D, middle, [{ capability: 'agent' }])).toEqual({ ok: true })
      report(D, middle)
      expect(grant(middle, A, [{ capability: 'agent' }], D)).toEqual({ ok: true })
      report(middle, A)
    }
    const sent: string[] = []
    const port = meshRpcPort(A.home, {
      upstream: (member) => ({ rpc: async (method) => { sent.push(`${method} to ${member.key === B.key ? 'B' : 'phone'}`) } }),
    })
    const withdrawal = signMeshWithdrawal(phone.home, { origin: D.key, to: A.key })
    // It came from the phone: it goes on to B, the other member A holds D's capability through.
    expect(port.withdraw(withdrawal, phone.key)).toEqual({ fresh: true })
    await vi.waitFor(() => expect(sent).toEqual(['mesh.withdraw to B']))
    // Sent again by anyone, it is not passed on again.
    expect(port.withdraw(withdrawal, B.key)).toEqual({ fresh: false })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sent).toEqual(['mesh.withdraw to B'])
    // D takes one about its own capabilities and has nobody to pass it to.
    const atD = meshRpcPort(D.home, { upstream: () => { throw new Error('no link is asked for') } })
    expect(atD.withdraw(signMeshWithdrawal(B.home, { origin: D.key, to: A.key }), B.key)).toEqual({ fresh: true })
  })

  it('takes each withdrawal a member keeps signing at once, and sends them on a few at a time, the newest for each step', async () => {
    const { D, B, A, phone } = mesh('D', 'B', 'A', 'phone')
    for (const middle of [B, phone]) {
      expect(grant(D, middle, [{ capability: 'agent' }])).toEqual({ ok: true })
      report(D, middle)
      expect(grant(middle, A, [{ capability: 'agent' }], D)).toEqual({ ok: true })
      report(middle, A)
    }
    const sent: Array<{ to: string | null; issuedAt: number }> = []
    const port = meshRpcPort(A.home, {
      upstream: (member) => member.key !== B.key ? null : {
        rpc: async (_method, payload) => {
          const { to, issuedAt } = (payload as { withdrawal: { to: string | null; issuedAt: number } }).withdrawal
          sent.push({ to, issuedAt })
        },
      },
    })
    // The phone withdraws one step twenty times over, each signed later than the one before.
    const signed = Array.from({ length: 20 }, () => signMeshWithdrawal(phone.home, { origin: D.key, to: A.key })!)
    for (const withdrawal of signed) expect(port.withdraw(withdrawal, phone.key)).toEqual({ fresh: true })
    // The first goes on at once, then the last: it says all the ones between did.
    await vi.waitFor(() => expect(sent.map((item) => item.issuedAt)).toEqual([signed[0]!.issuedAt, signed[19]!.issuedAt]), { timeout: 5_000 })
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(sent).toHaveLength(2)

    // Withdrawals of different steps are different things to say: every one goes on.
    sent.length = 0
    for (const to of [A.key, null, B.key]) expect(port.withdraw(signMeshWithdrawal(phone.home, { origin: D.key, to }), phone.key)).toEqual({ fresh: true })
    await vi.waitFor(() => expect(sent.map((item) => item.to)).toEqual([A.key, null, B.key]), { timeout: 5_000 })
  })

  it('forgets what was withdrawn about a member that is no longer in the mesh', () => {
    const { D, B, A, phone } = mesh('D', 'B', 'A', 'phone')
    const port = meshRpcPort(D.home)
    expect(port.withdraw(signMeshWithdrawal(B.home, { origin: D.key, to: A.key }), B.key)).toEqual({ fresh: true })
    expect(port.withdraw(signMeshWithdrawal(B.home, { origin: D.key, to: phone.key }), B.key)).toEqual({ fresh: true })
    expect(meshWithdrawalsKeptForTests(D.home)).toBe(2)
    removeMeshMember(D.home, { key: phone.key, epoch: 1 })
    installMeshDocument(B.home, readMeshDocument(D.home)!)
    expect(port.withdraw(signMeshWithdrawal(B.home, { origin: D.key, to: A.key }), B.key)).toEqual({ fresh: true })
    expect(meshWithdrawalsKeptForTests(D.home)).toBe(1)
  })

  it('ends at once when a member takes its step back: the withdrawal goes from member to member to the provider', async () => {
    const { D, B, A, phone, middle, near, present, list, atD } = asked()
    middle.withdraws()
    near.withdraws()
    const revoked = () => atD.pushed.filter((message) => message.event?.type === 'grant_revoked').length
    // A takes the phone's step back: A tells B, which passes it on to D.
    await present()
    expect(grant(A, phone, [], D)).toEqual({ ok: true })
    await vi.waitFor(() => expect(revoked()).toBe(1))
    expect(await refusal(list())).toEqual(notGranted)
    // Granted again, the phone asks for a new voucher and goes on.
    expect(grant(A, phone, [{ capability: 'agent' }], D)).toEqual({ ok: true })
    report(A, phone)
    const steps = meshHeldPaths(phone.home).find((item) => item.origin === D.key)!.chain
    const again = async () => atD.call('mesh.chain', { chain: steps, ...(await near.connect(phone).call<object>('mesh.vouch', { chain: steps })) })
    await again()
    expect(ids(await list())).toHaveLength(2)
    // B takes A's step back: everything behind A ends with it.
    expect(grant(B, A, [], D)).toEqual({ ok: true })
    await vi.waitFor(() => expect(revoked()).toBe(2))
    expect(await refusal(list())).toEqual(notGranted)
    expect(grant(B, A, [{ capability: 'agent' }], D)).toEqual({ ok: true })
    await again()
    // A limit A sets on its own device for the phone counts the same.
    setMeshMemberBlocks(A.home, phone.key, ['agent'])
    await vi.waitFor(() => expect(revoked()).toBe(3))
    expect(await refusal(list())).toEqual(notGranted)
  })
})
