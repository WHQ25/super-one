import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALL_AUTH_SCOPES, DATABASE_SCHEMA_GENERATION, PROTOCOL_GENERATION, type SessionLoadResult } from '@superone/shared/environment'
import type { AuthenticatedClient } from '../server/auth-service'
import { createConnectionRpc } from '../server/connection-rpc'
import { loadOrCreateIdentity } from '../server/identity'
import { dispatchRpc } from '../server/rpc-dispatch'
import type { HostRpcContext } from '../server/rpc-context'
import { meshOfferChains, writeMeshGrants } from './delegations'
import { deleteCapabilityGrants, listCapabilityActivity } from './grants'
import { meshRpcPort } from './index'
import { createMemberRpcRouter, type MemberLink, type MemberRpcRouter } from './member-router'
import { dropMeshPeerPaths, recordMeshPeerReport, resetMeshPeerLinksForTests, signMeshBind } from './peer-links'
import { routedPaths } from './route-authority'
import { rawPublicKeyFromPem } from './sign'
import { addMeshMember, createMesh, installMeshDocument, readMeshDocument } from './store'

const dirs: string[] = []
const routers: MemberRpcRouter[] = []
/** Every request to run a session host's tools a host of the test took, as its hook was given it. */
const asked: Array<Record<string, unknown>> = []
afterEach(() => {
  asked.length = 0
  for (const router of routers.splice(0)) router.close()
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

type Pushed = { type?: string; event?: { type?: string; subscriptionId?: string } }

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
  const context = {
    hooks: {
      experimentalMeshEnabled: () => true,
      connectInvocation: (input: Record<string, unknown>) => { asked.push({ at: member.name, ...input }) },
      cancelInvocations: (input: Record<string, unknown>) => { asked.push({ at: member.name, cancel: input }); return 1 },
    },
    mesh: meshRpcPort(member.home),
    identity: { environmentId: member.environmentId, aliases: [] },
    projects: { list: () => [{ projectId: 'p1', name: 'p1', path: '/p1' }], get: () => null },
    sessions: {
      list: () => rows,
      get: (sessionId: string) => rows.find((row) => row.sessionId === sessionId) ?? null,
    },
  } as unknown as HostRpcContext
  /** A caller's connection to this host: a mesh member by default. */
  const connect = (caller: Partial<AuthenticatedClient> & { name?: string; key?: string }) => {
    const client: AuthenticatedClient = {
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
  return { member, connect, linkFor }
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

  it('sends a request to run one action on while every step stands whole, and the provider takes it from the member that calls it', async () => {
    const whole = { capability: 'device' }
    const { D, B, A, phone, onPhone } = chain({ toB: whole, toA: whole, toPhone: whole })
    const env = D.environmentId
    const ask = (actionId: string, capability = 'device') => onPhone.call('invocation.wake', { capability, actionId }, env)
    expect(await ask('action-1')).toEqual({ connected: true, capability: 'device' })
    // D is called by B, and is told the phone asked first: it runs that one action for the phone.
    expect(asked).toEqual([{ at: 'D', capability: 'device', host: phone.key, connect: true, named: { actionId: 'action-1', via: B.key, reported: [phone.key, A.key] } }])

    // A capability no step passes on goes nowhere.
    expect(await refusal(ask('action-2', 'browser'))).toMatchObject({ code: 'forbidden' })
    // A step narrowed to part of the capability covers no tool: the host that holds it sends nothing on.
    expect(grant(B, A, [{ capability: 'device', scope: { deviceKind: 'phone' } }], D)).toEqual({ ok: true })
    report(B, A)
    expect(await refusal(ask('action-3'))).toMatchObject({ code: 'forbidden' })
    // Whole again, it goes through; taken back, it stops at the host that took it back.
    expect(grant(B, A, [whole], D)).toEqual({ ok: true })
    report(B, A)
    expect(await ask('action-4')).toEqual({ connected: true, capability: 'device' })
    // A member takes back what it asked for the same way: sent on over a whole step, and taken by D from the member that calls it.
    expect(await onPhone.call('invocation.wake', { capability: 'device', cancel: phone.key }, env)).toEqual({ cancelled: 1 })
    expect(asked.at(-1)).toEqual({ at: 'D', cancel: { via: B.key, through: phone.key, route: [phone.key, A.key] } })
    expect(await refusal(onPhone.call('invocation.wake', { capability: 'browser', cancel: phone.key }, env))).toMatchObject({ code: 'forbidden' })
    expect(grant(A, phone, [], D)).toEqual({ ok: true })
    expect(await refusal(ask('action-5'))).toMatchObject({ code: 'forbidden' })
    expect(asked.flatMap((item) => (item.named ? [(item.named as { actionId: string }).actionId] : []))).toEqual(['action-1', 'action-4'])
  })

  it('sends no request on over an agent step narrowed to some harnesses: the request names no tool', async () => {
    const agent = { capability: 'agent' }
    const { D, B, A, onPhone } = chain({ toB: agent, toA: agent, toPhone: agent })
    const ask = (actionId: string) => onPhone.call('invocation.wake', { capability: 'agent', actionId }, D.environmentId)
    expect(await ask('action-1')).toEqual({ connected: true, capability: 'agent' })
    // Such a step covers the terminal tools, but the host that holds it could ask for any tool of `agent` with it.
    expect(grant(B, A, [{ capability: 'agent', scope: { harness: 'codex' } }], D)).toEqual({ ok: true })
    report(B, A)
    expect(await refusal(ask('action-2'))).toMatchObject({ code: 'forbidden' })
    expect(asked.flatMap((item) => (item.named ? [(item.named as { actionId: string }).actionId] : []))).toEqual(['action-1'])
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
