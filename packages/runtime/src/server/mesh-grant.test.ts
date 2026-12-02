import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { TunnelMux } from '@superone/shared/environment/loopback-tunnel'
import { ALL_AUTH_SCOPES, DATABASE_SCHEMA_GENERATION, PROTOCOL_GENERATION } from '@superone/shared/environment'
import { generateEd25519KeyPair } from '../crypto/crypto-util'
import { addMeshMember, createMesh, meshRpcPort, meshStatus, removeMeshMember } from '../mesh'
import type { AuthenticatedClient } from './auth-service'
import { createConnectionRpc } from './connection-rpc'
import { ReceivedTunnelFrame } from './connection-wire'
import { dispatchRpc } from './rpc-dispatch'
import type { HostRpcContext } from './rpc-context'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function client(fingerprint = 'member-a'): AuthenticatedClient {
  return {
    clientSessionId: 'mesh-session',
    scopes: [...ALL_AUTH_SCOPES],
    devicePublicKeyFingerprint: fingerprint,
    devicePublicKeyPem: 'pem',
    mesh: true,
    meshFingerprint: fingerprint,
  }
}

function host(nodeHome: string): HostRpcContext {
  const mesh = meshRpcPort(nodeHome)
  return {
    client: client(),
    hooks: { experimentalMeshEnabled: () => true },
    mesh,
  } as HostRpcContext
}

describe('mesh grant gate', () => {
  it('lets a member with no grants exchange a roster and refuses every other call', async () => {
    const nodeHome = mkdtempSync(join(tmpdir(), 'superone-mesh-grant-'))
    dirs.push(nodeHome)
    const ctx = host(nodeHome)
    const roster = await dispatchRpc('mesh.roster', {}, ctx)
    expect(roster.error).toBeUndefined()
    expect(roster.result).toMatchObject({ inMesh: false })

    const listed = await dispatchRpc('session.list', { limit: 10, offset: 0 }, ctx)
    expect(listed.error).toMatchObject({
      code: 'forbidden',
      message: 'not granted: agent',
      details: { reason: 'not_granted' },
    })

    const created = await dispatchRpc('session.create', { harnessId: 'claude' }, ctx)
    expect(created.error).toMatchObject({
      code: 'forbidden',
      message: 'not granted: agent',
      details: { reason: 'not_granted' },
    })
  })

  it('refuses a harness outside a narrowed session grant and an unavailable cleanup', async () => {
    const nodeHome = mkdtempSync(join(tmpdir(), 'superone-mesh-grant-'))
    dirs.push(nodeHome)
    const ctx = host(nodeHome)
    expect(ctx.mesh?.setGrants({
      memberFingerprint: 'member-a',
      grants: [{ capability: 'agent', scope: { harness: ['codex'] } }],
    })).toEqual({ ok: true })

    const claude = await dispatchRpc('session.create', { harnessId: 'claude' }, ctx)
    expect(claude.error).toMatchObject({
      code: 'forbidden',
      message: 'not granted: agent',
      details: { reason: 'not_granted' },
    })

    const cleanup = await dispatchRpc('session.cleanup', {}, ctx)
    expect(cleanup.error).toMatchObject({
      code: 'forbidden',
      details: { reason: 'unavailable' },
    })

    const omitted = await dispatchRpc('session.create', {}, ctx)
    expect(omitted.error).toMatchObject({
      code: 'forbidden',
      message: 'not granted: agent',
      details: { reason: 'not_granted' },
    })

    const codex = await dispatchRpc('session.create', { harnessId: 'codex' }, ctx)
    expect(codex.error?.message ?? '').not.toMatch(/^not granted:/)
  })

  it('hides other harnesses from lists, the session-list topic and the event stream', async () => {
    const nodeHome = mkdtempSync(join(tmpdir(), 'superone-mesh-grant-'))
    dirs.push(nodeHome)
    const claude = sessionRow('claude-1', 'claude')
    const codex = sessionRow('codex-1', 'codex')
    const rows = [claude, codex]
    const events = [
      envelope('1', 'session', 'claude-1', {}),
      envelope('2', 'session', 'codex-1', {}),
      envelope('3', 'project', 'p1', {}),
      envelope('4', 'session', 'ghost-codex', { harnessId: 'codex' }),
      envelope('5', 'session', 'ghost-claude', { harnessId: 'claude' }),
      envelope('6', 'session', 'ghost-unknown', {}),
    ]
    const pushed: Array<{ type?: string; frame?: { events?: Array<{ aggregateId: string }> } }> = []
    const captured: { snapshot: { sessions?: Array<{ sessionId: string }> } | null; opened: { close(): void } | null } = {
      snapshot: null,
      opened: null,
    }
    const ctx = {
      ...host(nodeHome),
      identity: { environmentId: 'env-1' },
      projects: { list: () => [], get: () => null },
      sessions: {
        list: () => rows,
        get: (sessionId: string) => rows.find((row) => row.sessionId === sessionId) ?? null,
        listEventsAfter: (after: string) => events.filter((event) => BigInt(event.sequence) > BigInt(after || '0')),
        snapshotSequence: () => '6',
        streamEpoch: () => 'epoch',
        streamingAfter: () => [],
        streamingEvents: () => [],
        onEventsAppended: () => () => {},
        viewEvent: (event: unknown) => event,
      },
      streams: {
        open: (_id: string, handle: { close(): void }) => { captured.opened = handle },
        close: () => {},
        push: (message: { type?: string; frame?: { events?: Array<{ aggregateId: string }> } }) => { pushed.push(message) },
        get: () => null,
      },
      topicNotices: {
        open: (input: { snapshot: (topic: { kind: string }) => unknown }) => {
          captured.snapshot = input.snapshot({ kind: 'sessionList' }) as { sessions?: Array<{ sessionId: string }> }
          return { close() {}, setTopics() {} }
        },
      },
    } as unknown as HostRpcContext
    expect(ctx.mesh?.setGrants({
      memberFingerprint: 'member-a',
      grants: [{ capability: 'agent', scope: { harness: ['codex'] } }],
    })).toEqual({ ok: true })

    const listed = await dispatchRpc('session.list', { limit: 10, offset: 0 }, ctx)
    expect(listed.error).toBeUndefined()
    expect(listed.result).toEqual([expect.objectContaining({ sessionId: 'codex-1', harnessId: 'codex' })])

    const pinned = await dispatchRpc('session.listPinned', {}, ctx)
    expect((pinned.result as Array<{ sessionId: string }>).map((row) => row.sessionId)).toEqual(['codex-1'])

    const claudeRead = await dispatchRpc('session.get', { sessionId: 'claude-1' }, ctx)
    expect(claudeRead.error).toMatchObject({ code: 'forbidden', message: 'not granted: agent', details: { reason: 'not_granted' } })
    const codexRead = await dispatchRpc('session.get', { sessionId: 'codex-1' }, ctx)
    expect(codexRead.error).toBeUndefined()
    expect(codexRead.result).toMatchObject({ sessionId: 'codex-1', harnessId: 'codex' })

    const claudeSend = await dispatchRpc('session.send', { sessionId: 'claude-1' }, ctx)
    expect(claudeSend.error).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })

    const streamed = await dispatchRpc('session.events', { afterSequence: '0' }, ctx)
    expect((streamed.result as { events: Array<{ aggregateId: string }> }).events.map((event) => event.aggregateId)).toEqual([
      'codex-1', 'p1', 'ghost-codex',
    ])

    const subscribed = await dispatchRpc('topic.subscribe', {
      subscriptionId: 'sub',
      afterSequence: '0',
      topics: [{ kind: 'sessionList', environmentId: 'env-1' }],
    }, ctx)
    expect(subscribed.error).toBeUndefined()
    expect(captured.snapshot?.sessions?.map((row) => row.sessionId)).toEqual(['codex-1'])
    const live = pushed.filter((message) => message.type === 'stream').flatMap((message) => message.frame?.events ?? [])
    expect(live.map((event) => event.aggregateId)).toEqual(['codex-1', 'ghost-codex'])
    captured.opened?.close()

    const claudeTopic = await dispatchRpc('topic.subscribe', {
      subscriptionId: 'claude-sub',
      afterSequence: '0',
      topics: [{ kind: 'session', environmentId: 'env-1', sessionId: 'claude-1' }],
    }, ctx)
    expect(claudeTopic.error).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })

    expect(ctx.mesh?.setGrants({
      memberFingerprint: 'member-a',
      grants: [{ capability: 'agent' }],
    })).toEqual({ ok: true })
    const everything = await dispatchRpc('session.list', { limit: 10, offset: 0 }, ctx)
    expect((everything.result as Array<{ sessionId: string }>).map((row) => row.sessionId)).toEqual(['claude-1', 'codex-1'])
  })

  it('refuses project.open of the node home and its key directory for a mesh session', async () => {
    const nodeHome = mkdtempSync(join(tmpdir(), 'superone-mesh-home-'))
    const project = mkdtempSync(join(tmpdir(), 'superone-mesh-project-'))
    dirs.push(nodeHome, project)
    mkdirSync(join(nodeHome, 'secrets'))
    const opened: string[] = []
    const ctx = {
      ...host(nodeHome),
      idempotencyKey: 'k1',
      idempotency: { payloadHash: () => 'h', runExclusive: (_c: unknown, _m: unknown, _k: unknown, _h: unknown, execute: () => unknown) => execute() },
      projects: {
        list: () => [],
        get: () => null,
        open: (path: string) => {
          opened.push(path)
          return { projectId: 'p', path }
        },
      },
    } as unknown as HostRpcContext
    expect(ctx.mesh?.setGrants({
      memberFingerprint: 'member-a',
      grants: [{ capability: 'agent' }],
    })).toEqual({ ok: true })

    const home = await dispatchRpc('project.open', { path: nodeHome }, ctx)
    const keys = await dispatchRpc('project.open', { path: join(nodeHome, 'secrets') }, ctx)
    const parent = await dispatchRpc('project.open', { path: join(nodeHome, '..') }, ctx)
    expect(home.error).toMatchObject({ code: 'forbidden', message: 'node home is not a project', details: { reason: 'unavailable' } })
    expect(keys.error).toMatchObject({ message: 'node home is not a project' })
    expect(parent.error).toMatchObject({ message: 'node home is not a project' })
    expect(opened).toEqual([])

    const allowed = await dispatchRpc('project.open', { path: project }, ctx)
    expect(allowed.error).toBeUndefined()
    expect(opened).toEqual([project])

    ctx.client.mesh = false
    const legacy = await dispatchRpc('project.open', { path: nodeHome }, ctx)
    expect(legacy.error).toBeUndefined()
    expect(opened).toEqual([project, nodeHome])
  })

  it('does not apply mesh grants to a legacy session and keeps access out of everything', async () => {
    const nodeHome = mkdtempSync(join(tmpdir(), 'superone-mesh-grant-'))
    dirs.push(nodeHome)
    const sessions = { list: () => [sessionRow('claude-1', 'claude'), sessionRow('codex-1', 'codex')] }
    const projects = { list: () => [], get: () => null }
    const legacy = {
      ...host(nodeHome),
      client: { ...client(), mesh: false, scopes: [] as AuthenticatedClient['scopes'] },
      projects,
      sessions,
    } as unknown as HostRpcContext
    const listed = await dispatchRpc('session.list', { limit: 10, offset: 0 }, legacy)
    expect(listed.error).toMatchObject({ code: 'forbidden', message: 'missing scopes: session:read' })

    const scoped = {
      ...host(nodeHome),
      client: { ...client(), mesh: false, scopes: ['session:read'] as AuthenticatedClient['scopes'] },
      projects,
      sessions,
    } as unknown as HostRpcContext
    const visible = await dispatchRpc('session.list', { limit: 10, offset: 0 }, scoped)
    expect((visible.result as Array<{ sessionId: string }>).map((row) => row.sessionId)).toEqual(['claude-1', 'codex-1'])

    const mesh = host(nodeHome)
    expect(mesh.mesh?.setGrants({ memberFingerprint: 'member-a', grants: [{ capability: '*' }] })).toEqual({ ok: true })
    const terminal = await dispatchRpc('terminal.list', {}, mesh)
    expect(terminal.error?.message ?? '').not.toMatch(/^not granted:/)
    const access = await dispatchRpc('access.listGrants', {}, mesh)
    expect(access.error).toMatchObject({ code: 'forbidden', message: 'not granted: access', details: { reason: 'not_granted' } })
  })

  it('ends an open stream when a grant is revoked and readmission keeps no grants', async () => {
    const nodeHome = mkdtempSync(join(tmpdir(), 'superone-mesh-grant-'))
    dirs.push(nodeHome)
    createMesh(nodeHome, { name: 'owner' })
    const member = generateEd25519KeyPair()
    addMeshMember(nodeHome, {
      key: member.fingerprint,
      publicKey: member.publicKeyRaw.toString('hex'),
      environmentId: 'env-member',
      name: 'phone',
      kind: 'phone',
    })
    const base = host(nodeHome)
    expect(base.mesh?.setGrants({
      memberFingerprint: member.fingerprint,
      grants: [{ capability: 'agent' }],
    })).toEqual({ ok: true })

    const pushed: Array<{ type?: string; event?: { type?: string; reason?: string; subscriptionId?: string } }> = []
    const replies: Array<{ requestId?: string; error?: { message?: string } }> = []
    const closed: Array<{ code: number; reason: string }> = []
    const released: string[] = []
    const row = sessionRow('codex-1', 'codex')
    const rpc = createConnectionRpc({
      identity: { environmentId: 'env-1', aliases: [] },
      client: { ...client(member.fingerprint), clientSessionId: 'mesh-phone' },
      wire: {
        reply: (message) => { replies.push(message as { requestId?: string; error?: { message?: string } }) },
        push: (message) => { pushed.push(message as { type?: string; event?: { type?: string; reason?: string } }) },
        startFraming() {},
        tunnel() {},
        read: () => undefined,
        flow: { congested: () => false, onDrain: () => () => {}, budgetBytes: 1024 },
        close() {},
      },
      route: 'lan',
      surface: 'desktop',
      context: {
        ...base,
        identity: { environmentId: 'env-1', aliases: [] },
        projects: { list: () => [], get: () => null },
        sessions: {
          list: () => [row],
          get: () => row,
          listEventsAfter: (after: string) => [envelope('1', 'session', 'codex-1', {})].filter((event) => BigInt(event.sequence) > BigInt(after || '0')),
          snapshotSequence: () => '1',
          streamEpoch: () => 'epoch',
          streamingAfter: () => [],
          streamingEvents: () => [],
          onEventsAppended: () => () => {},
          viewEvent: (event: unknown) => event,
        },
        topicNotices: { open: () => ({ close() {}, setTopics() {} }) },
      } as never,
      dispatch: dispatchRpc,
      control: { get: () => null, onChange: () => () => {}, revokeHolder: (id: string) => { released.push(id) } } as never,
      isRevoked: () => false,
      close: (code, reason) => { closed.push({ code, reason }) },
    })
    await rpc(() => ({
      type: 'handshake',
      requestId: 'h',
      payload: { protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } },
    }))
    await rpc(() => ({
      type: 'rpc',
      requestId: 's',
      method: 'topic.subscribe',
      protocolVersion: PROTOCOL_GENERATION.current,
      environmentId: 'env-1',
      payload: { subscriptionId: 'sub', afterSequence: '0', topics: [{ kind: 'sessionList', environmentId: 'env-1' }] },
    }))
    expect(replies.find((message) => message.requestId === 's')?.error).toBeUndefined()

    const admin = host(nodeHome)
    admin.client = { ...client('admin'), mesh: false }
    const revoked = await dispatchRpc('access.setGrants', {
      memberFingerprint: member.fingerprint,
      grants: [{ capability: 'browser' }],
    }, admin)
    expect(revoked.error).toBeUndefined()
    expect(pushed).toContainEqual({ type: 'client', event: { type: 'grant_revoked', reason: 'grant revoked', subscriptionId: 'sub' } })
    expect(closed).toEqual([{ code: 4003, reason: 'grant_revoked' }])
    expect(released).toEqual(['mesh-phone'])
    rpc.dispose()

    removeMeshMember(nodeHome, { key: member.fingerprint, epoch: 1 })
    expect(base.mesh?.grantsFor?.(member.fingerprint)).toEqual([])
    addMeshMember(nodeHome, {
      key: member.fingerprint,
      publicKey: member.publicKeyRaw.toString('hex'),
      environmentId: 'env-member',
      name: 'phone',
      kind: 'phone',
    })
    expect(meshStatus(nodeHome).members?.some((entry) => entry.key === member.fingerprint)).toBe(true)
    expect(base.mesh?.grantsFor?.(member.fingerprint)).toEqual([])
  })

  it('opens a loopback tunnel stream for a member only while it holds the agent grant', async () => {
    const nodeHome = mkdtempSync(join(tmpdir(), 'superone-mesh-grant-'))
    dirs.push(nodeHome)
    const target = createServer((socket) => { socket.on('error', () => {}); socket.end('ok') })
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve))
    const port = (target.address() as AddressInfo).port
    const connect = (who: AuthenticatedClient) => {
      let controller: TunnelMux | null = null
      const rpc = createConnectionRpc({
        identity: { environmentId: 'env-1', aliases: [] },
        client: who,
        wire: {
          reply() {},
          push() {},
          startFraming() {},
          tunnel: (frame) => { setImmediate(() => controller?.receive(frame)) },
          read: () => undefined,
          flow: { congested: () => false, onDrain: () => () => {}, budgetBytes: 1024 },
          close() {},
        },
        route: 'lan',
        surface: 'desktop',
        context: { ...host(nodeHome), identity: { environmentId: 'env-1', aliases: [] } } as never,
        dispatch: dispatchRpc,
        isRevoked: () => false,
        close: () => {},
        loopbackTunnel: { allowed: () => true },
      })
      const mux = new TunnelMux({ send: (frame) => { setImmediate(() => void rpc(() => new ReceivedTunnelFrame(frame))) } })
      controller = mux
      // Resolves with what the node answered; a mux that refuses to open a stream is its own outcome.
      const open = () => new Promise<string>((resolve) => {
        const stream = mux.open({ port }, {
          onOpened: () => { resolve('opened'); stream?.end() },
          onClose: (reason) => resolve(reason ?? 'closed'),
        })
        if (!stream) resolve('mux refused to open a stream')
      })
      return { rpc, open }
    }
    try {
      const member = connect(client('member-a'))
      await member.rpc(() => ({
        type: 'handshake',
        requestId: 'h',
        payload: { protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } },
      }))
      expect(await member.open()).toBe('forbidden')
      expect(meshRpcPort(nodeHome).setGrants({ memberFingerprint: 'member-a', grants: [{ capability: 'agent' }] })).toEqual({ ok: true })
      expect(await member.open()).toBe('opened')
      expect(meshRpcPort(nodeHome).setGrants({ memberFingerprint: 'member-a', grants: [{ capability: 'browser' }] })).toEqual({ ok: true })
      expect(await member.open()).toBe('forbidden')
      member.rpc.dispose()

      // A paired (non-mesh) client keeps the host's scope check alone.
      const legacy = connect({ ...client('legacy'), mesh: false, meshFingerprint: undefined })
      await legacy.rpc(() => ({
        type: 'handshake',
        requestId: 'h',
        payload: { protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } },
      }))
      expect(await legacy.open()).toBe('opened')
      legacy.rpc.dispose()
    } finally {
      await new Promise<void>((resolve) => target.close(() => resolve()))
    }
  })

  it("authorizes a member's call to another environment by its grants here before routing it", async () => {
    const nodeHome = mkdtempSync(join(tmpdir(), 'superone-mesh-grant-'))
    dirs.push(nodeHome)
    const routed: string[] = []
    const call = async (who: AuthenticatedClient, method: string, payload: unknown) => {
      const replies: Array<{ requestId?: string; error?: { code?: string; message?: string } }> = []
      const rpc = createConnectionRpc({
        identity: { environmentId: 'env-1', aliases: [] },
        client: who,
        wire: {
          reply: (message) => { replies.push(message as { requestId?: string; error?: { code?: string } }) },
          push() {},
          startFraming() {},
          tunnel() {},
          read: () => undefined,
          flow: { congested: () => false, onDrain: () => () => {}, budgetBytes: 1024 },
          close() {},
        },
        route: 'lan',
        surface: 'phone',
        context: { ...host(nodeHome), identity: { environmentId: 'env-1', aliases: [] } } as never,
        dispatch: dispatchRpc,
        routeRpc: async (environmentId, routedMethod) => {
          routed.push(`${environmentId} ${routedMethod}`)
          return { result: { ok: true } }
        },
        isRevoked: () => false,
        close: () => {},
      })
      await rpc(() => ({
        type: 'handshake',
        requestId: 'h',
        payload: { protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } },
      }))
      await rpc(() => ({
        type: 'rpc',
        requestId: 'r',
        method,
        protocolVersion: PROTOCOL_GENERATION.current,
        environmentId: 'env-node',
        idempotencyKey: 'k',
        payload,
      }))
      rpc.dispose()
      return replies.find((message) => message.requestId === 'r')
    }
    const port = meshRpcPort(nodeHome)
    const write = { terminalId: 't1', data: 'id\n' }

    expect((await call(client('member-a'), 'terminal.write', write))?.error).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    expect((await call(client('member-a'), 'session.list', {}))?.error).toMatchObject({ code: 'forbidden' })
    expect(routed).toEqual([])

    port.setGrants({ memberFingerprint: 'member-a', grants: [{ capability: 'agent', scope: { harness: ['codex'] } }] })
    expect((await call(client('member-a'), 'session.list', {}))?.error).toMatchObject({ code: 'forbidden' })
    // The node's session cannot be looked up here, so its harness cannot be checked against the narrowed grant.
    expect((await call(client('member-a'), 'session.send', { sessionId: 'remote-claude', text: 'hi' }))?.error)
      .toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    expect((await call(client('member-a'), 'topic.subscribe', {
      subscriptionId: 'sub',
      topics: [{ kind: 'session', environmentId: 'env-node', sessionId: 'remote-claude' }],
    }))?.error).toMatchObject({ code: 'forbidden', message: 'not granted: agent' })
    expect(routed).toEqual([])

    port.setGrants({ memberFingerprint: 'member-a', grants: [{ capability: 'agent' }] })
    expect((await call(client('member-a'), 'terminal.write', write))?.error).toBeUndefined()
    expect(routed).toEqual(['env-node terminal.write'])

    // A paired (non-mesh) phone keeps routing as before.
    expect((await call({ ...client('legacy'), mesh: false, meshFingerprint: undefined }, 'terminal.write', write))?.error).toBeUndefined()
    expect(routed).toEqual(['env-node terminal.write', 'env-node terminal.write'])
  })

  it('requires an agent grant matching the session harness to view session artifacts', async () => {
    const nodeHome = mkdtempSync(join(tmpdir(), 'superone-mesh-grant-'))
    dirs.push(nodeHome)
    const claude = { ...sessionRow('claude-1', 'claude'), controllerClientSessionId: 'other-controller' }
    const ctx = {
      ...host(nodeHome),
      sessions: {
        list: () => [claude],
        get: (sessionId: string) => (sessionId === 'claude-1' ? claude : null),
      },
      artifacts: {
        list: async () => ({ entries: [] }),
      },
    } as unknown as HostRpcContext

    ctx.mesh?.setGrants({ memberFingerprint: 'member-a', grants: [{ capability: 'browser' }] })
    const browserOnly = await dispatchRpc('artifact.list', { sessionId: 'claude-1' }, ctx)
    expect(browserOnly.error).toMatchObject({ code: 'forbidden' })

    ctx.mesh?.setGrants({ memberFingerprint: 'member-a', grants: [{ capability: 'agent', scope: { harness: ['codex'] } }] })
    const wrongHarness = await dispatchRpc('artifact.list', { sessionId: 'claude-1' }, ctx)
    expect(wrongHarness.error).toMatchObject({ code: 'forbidden' })

    ctx.mesh?.setGrants({ memberFingerprint: 'member-a', grants: [{ capability: 'agent' }] })
    const allowed = await dispatchRpc('artifact.list', { sessionId: 'claude-1' }, ctx)
    expect(allowed.error).toBeUndefined()
    expect(allowed.result).toEqual({ entries: [] })
  })
})

function sessionRow(sessionId: string, harnessId: string) {
  return {
    sessionId,
    projectId: 'p1',
    harnessId,
    providerId: harnessId,
    title: sessionId,
    status: 'idle',
    transcript: [],
    pendingInteraction: null,
    providerResume: null,
    cwd: null,
    createdAt: 1,
    updatedAt: 1,
    isPinned: true,
    isHidden: false,
    isSettled: false,
    tags: [],
  }
}

function envelope(sequence: string, aggregateType: string, aggregateId: string, payload: unknown) {
  return {
    eventId: sequence,
    sequence,
    timestamp: Number(sequence),
    aggregateType,
    aggregateId,
    eventType: 'session.renamed',
    eventVersion: 1,
    payload,
    environmentId: 'env-1',
  }
}
