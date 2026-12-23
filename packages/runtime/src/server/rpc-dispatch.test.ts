import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import type { NodeSessionRecord } from '../session/index'
import { dispatchRpc } from './rpc-dispatch'
import { resetSandboxCapabilityCacheForTests } from '../sandbox/index'
import type {
  HostCapabilityFlags,
  ProjectsPort,
  RpcContext,
  RpcHostHooks,
  SessionHostPort,
} from './rpc-context'
import type { NodeIdentity } from './identity'

const flags: HostCapabilityFlags = {
  coldSessionResume: false,
  turnReattach: false,
  hostActionV1: false,
}

const projects = {
  list: () => [{ projectId: 'p1', path: '/tmp/p1', name: 'p1' }],
  get: (projectId: string) => (projectId === 'p1' ? { projectId: 'p1', path: '/tmp/p1', name: 'p1' } : null),
} as unknown as ProjectsPort

/** A host that serves only projects: no sessions, terminals, workspace or git. */
function projectsOnlyHost(over: Partial<RpcContext> = {}): RpcContext {
  return {
    client: {
      clientSessionId: 'c1',
      scopes: ['environment:read', 'project:read', 'session:read', 'session:operate', 'terminal:operate'],
      devicePublicKeyFingerprint: 'fp',
      devicePublicKeyPem: 'pem',
    },
    identity: { environmentId: 'env-1', label: 'B', publicKeyFingerprint: 'fp' } as NodeIdentity,
    idempotency: {
      payloadHash: () => 'h',
      runExclusive: (_c, _o, _k, _h, execute) => execute(),
    },
    leases: {} as RpcContext['leases'],
    settingsConfigPath: '/tmp/none/config.json',
    hooks: {
      isCodexBinaryOverrideRunnable: () => false,
      isClaudeBinaryOverrideRunnable: () => false,
      resolveReleaseVersion: () => '1.0.0',
    } as unknown as RpcHostHooks,
    capabilities: flags,
    startedAt: 0,
    idempotencyKey: 'k1',
    projects,
    ...over,
  }
}

function providersWithAgent(agentId: string): NonNullable<RpcContext['sessionProviders']> {
  return {
    get: () => ({
      id: 'acp-custom',
      harnessId: 'acp-grok',
      name: 'ACP',
      isBase: true,
      config: { agentId },
      createdAt: 0,
      updatedAt: 0,
    }),
  }
}

function sessionRecord(over: Partial<NodeSessionRecord> = {}): NodeSessionRecord {
  return {
    sessionId: 's',
    projectId: 'p1',
    harnessId: 'claude',
    providerId: 'claude',
    title: null,
    status: 'idle',
    transcript: [],
    pendingInteraction: null,
    providerResume: null,
    cwd: null,
    createdAt: 1,
    updatedAt: 2,
    isPinned: false,
    isHidden: false,
    isUserRenamed: false,
    controllerClientSessionId: null,
    hostActionCapabilityVersion: 0,
    hostActionToolGroups: [],
    alwaysAllowedTools: [],
    ...over,
  }
}

describe('session list brand', () => {
  const rows = [
    sessionRecord({ sessionId: 'c', harnessId: 'cursor', providerId: 'cursor-base' }),
    sessionRecord({ sessionId: 'g', harnessId: 'acp', providerId: 'acp-base', acpAgentId: 'grok-build' }),
    sessionRecord({ sessionId: 'a', harnessId: 'acp', providerId: 'acp-base', acpAgentId: null }),
  ]
  const sessions = {
    list: () => rows,
    get: (id: string) => rows.find((row) => row.sessionId === id) ?? null,
  } as unknown as SessionHostPort

  it('lists cursor and only a named ACP agent', async () => {
    const listed = await dispatchRpc('session.list', { projectId: 'p1', limit: 50, offset: 0 }, projectsOnlyHost({ sessions }))
    const result = listed.result as Array<Record<string, unknown>>
    expect(result.find((row) => row.sessionId === 'c')).toMatchObject({ harnessId: 'cursor' })
    expect(result.find((row) => row.sessionId === 'c')).not.toHaveProperty('acpAgentId')
    expect(result.find((row) => row.sessionId === 'g')).toMatchObject({ harnessId: 'acp', acpAgentId: 'grok-build' })
    expect(result.find((row) => row.sessionId === 'a')).not.toHaveProperty('acpAgentId')
  })

  it('pages only listed rows when asked, so settled rows do not fill a sidebar page', async () => {
    const mixed = [
      sessionRecord({ sessionId: 's1', isSettled: true }),
      sessionRecord({ sessionId: 'h', isHidden: true }),
      sessionRecord({ sessionId: 'l1' }),
      sessionRecord({ sessionId: 's2', isSettled: true }),
      sessionRecord({ sessionId: 'l2' }),
    ]
    const host = projectsOnlyHost({ sessions: {
      list: (_project: string, page?: { limit?: number; offset?: number }) => page?.limit === undefined ? mixed : mixed.slice(page.offset ?? 0, (page.offset ?? 0) + page.limit),
      get: () => null,
    } as unknown as SessionHostPort })
    const ids = async (payload: Record<string, unknown>) =>
      ((await dispatchRpc('session.list', { projectId: 'p1', ...payload }, host)).result as Array<{ sessionId: string }>).map(row => row.sessionId)
    expect(await ids({ limit: 1, offset: 0, listedOnly: true })).toEqual(['l1'])
    expect(await ids({ limit: 1, offset: 1, listedOnly: true })).toEqual(['l2'])
    expect(await ids({ limit: 2, offset: 0 })).toEqual(['s1', 'h'])
  })

  it('returns the session agent, then the provider config, and omits the field when neither exists', async () => {
    const own = await dispatchRpc('session.get', { sessionId: 'g', includeTranscript: false }, projectsOnlyHost({ sessions }))
    expect(own.result).toMatchObject({ acpAgentId: 'grok-build' })
    expect(own.result).not.toHaveProperty('transcript')

    const unnamed = await dispatchRpc('session.get', { sessionId: 'a' }, projectsOnlyHost({ sessions }))
    expect(unnamed.result).not.toHaveProperty('acpAgentId')

    const fromConfig = projectsOnlyHost({
      sessions: { get: () => sessionRecord({ harnessId: 'acp', providerId: 'acp-custom', acpAgentId: null }) } as unknown as SessionHostPort,
      sessionProviders: providersWithAgent('from-config'),
    })
    expect((await dispatchRpc('session.get', { sessionId: 's' }, fromConfig)).result).toMatchObject({ acpAgentId: 'from-config' })

    const recordedWins = projectsOnlyHost({
      sessions: { get: () => sessionRecord({ harnessId: 'acp', acpAgentId: 'custom-agent' }) } as unknown as SessionHostPort,
      sessionProviders: providersWithAgent('grok-build'),
    })
    expect((await dispatchRpc('session.get', { sessionId: 's' }, recordedWins)).result).toMatchObject({ acpAgentId: 'custom-agent' })
  })
})

describe('node rpc dispatch on a partial host', () => {
  it('serves the families whose ports the host provides', async () => {
    const res = await dispatchRpc('project.list', {}, projectsOnlyHost())
    expect(res).toEqual({ result: [{ projectId: 'p1', path: '/tmp/p1', name: 'p1' }] })
  })

  it('answers an unserved family with the explicit unsupported error', async () => {
    for (const method of ['session.get', 'terminal.create', 'workspace.readFile', 'git.status', 'collaboration.send']) {
      const res = await dispatchRpc(method, {}, projectsOnlyHost())
      expect(res.error).toMatchObject({ code: 'not_found', details: { method, unsupported: true } })
    }
  })

  it('keeps unknown methods distinct from unserved ones', async () => {
    const res = await dispatchRpc('nope.method', {}, projectsOnlyHost())
    expect(res.error).toEqual({ code: 'not_found', message: 'unknown method: nope.method' })
  })

  it('advertises only the served families in the descriptor', async () => {
    const res = await dispatchRpc('environment.descriptor', {}, projectsOnlyHost())
    const descriptor = res.result as ExecutionEnvironmentDescriptor
    expect(descriptor.capabilities.harnessIds).toEqual([])
    // Only what its one port serves, and the environment family every host has.
    expect(descriptor.capabilities.methods).toContain('project.list')
    expect(descriptor.capabilities.methods).toContain('environment.descriptor')
    for (const method of ['session.get', 'terminal.create', 'workspace.readFile', 'git.status', 'collaboration.send', 'artifact.put']) {
      expect(descriptor.capabilities.methods).not.toContain(method)
    }
    expect(descriptor.syncRoot).toBeUndefined()
  })

  it('lets host extensions answer before the shared families', async () => {
    const res = await dispatchRpc(
      'session.archive',
      {},
      projectsOnlyHost({
        extensions: (method) => (method === 'session.archive' ? { result: 'from extension' } : null),
      }),
    )
    expect(res).toEqual({ result: 'from extension' })
  })
})

describe('terminal control delegates', () => {
  it('runs a Bash block at the project root without substituting the session worktree', async () => {
    const create = vi.fn(input => ({ terminalId: 'new', ...input }))
    const ctx = projectsOnlyHost({
      terminals: { create } as unknown as RpcContext['terminals'],
      sessions: { get: () => ({ projectId: 'p1', cwd: '/tmp/worktree' }) } as unknown as SessionHostPort,
    })
    const bashScript = "pwd\nprintf '%s\\n' '$HOME'\nexit 7"
    expect(await dispatchRpc('terminal.create', { projectId: 'p1', bashScript }, ctx)).toMatchObject({ result: { cwd: '/tmp/p1', scriptStarted: true } })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/tmp/p1', projectPath: '/tmp/p1', bashScript }))
  })

  it('resolves a session worktree and filters its project terminals on the host', async () => {
    const create = vi.fn(input => ({ terminalId: 'new', ...input }))
    const ctx = projectsOnlyHost({
      terminals: { create, list: () => [
        { terminalId: 'root', cwd: '/tmp/p1' }, { terminalId: 'nested', cwd: '/tmp/p1/sub' },
        { terminalId: 'worktree', cwd: '/tmp/worktree' }, { terminalId: 'other', cwd: '/tmp/p11' },
      ] } as unknown as RpcContext['terminals'],
      sessions: { get: () => ({ projectId: 'p1', cwd: '/tmp/worktree' }) } as unknown as SessionHostPort,
    })
    const payload = { projectId: 'p1', sessionId: 's' }
    expect(await dispatchRpc('terminal.create', payload, ctx)).toMatchObject({ result: { cwd: '/tmp/worktree' } })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/tmp/worktree', projectPath: '/tmp/p1' }))
    expect(await dispatchRpc('terminal.list', payload, ctx)).toMatchObject({ result: { terminals: [
      { terminalId: 'root' }, { terminalId: 'nested' }, { terminalId: 'worktree' },
    ] } })
  })

  it('refuses an unknown project or a session outside it before creating a PTY', async () => {
    const create = vi.fn()
    const ctx = projectsOnlyHost({ terminals: { create } as unknown as RpcContext['terminals'], sessions: { get: () => ({ projectId: 'other', cwd: '/secret' }) } as unknown as SessionHostPort })
    for (const payload of [{ projectId: 'missing' }, { projectId: 'p1', sessionId: 's' }, { sessionId: 's' }]) {
      expect((await dispatchRpc('terminal.create', payload, ctx)).error).toBeDefined()
    }
    expect(create).not.toHaveBeenCalled()
  })

  it('opens a session the host does not have yet at the project path', async () => {
    const create = vi.fn(input => ({ terminalId: 'new', ...input }))
    const ctx = projectsOnlyHost({
      terminals: { create } as unknown as RpcContext['terminals'],
      sessions: { get: () => null } as unknown as SessionHostPort,
    })
    const payload = { projectId: 'p1', sessionId: 'draft' }
    expect(await dispatchRpc('terminal.create', payload, ctx)).toMatchObject({ result: { cwd: '/tmp/p1' } })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/tmp/p1', projectPath: '/tmp/p1' }))
  })

  it('opens Bot DM terminals in host homedir and lists them by projectPath, while keeping work sessions in checkout', async () => {
    const create = vi.fn(input => ({ terminalId: 'new', ...input }))
    const ctx = projectsOnlyHost({
      terminals: {
        create,
        list: () => [
          { terminalId: 'bot-home', cwd: homedir(), projectPath: '/tmp/p1' },
          { terminalId: 'other-home', cwd: homedir(), projectPath: '/tmp/other' },
        ],
      } as unknown as RpcContext['terminals'],
      sessions: {
        get: (id: string) => id === 'home'
          ? { projectId: 'p1', cwd: '/tmp/p1', botOwner: { botId: 'b1', role: 'home' } }
          : id === 'work'
            ? { projectId: 'p1', cwd: '/tmp/worktree', botOwner: { botId: 'b1', role: 'work' } }
            : null,
      } as unknown as SessionHostPort,
    })
    expect(await dispatchRpc('terminal.create', { projectId: 'p1', sessionId: 'home' }, ctx)).toMatchObject({ result: { cwd: homedir() } })
    expect(await dispatchRpc('terminal.create', { projectId: 'p1', cwd: '~' }, ctx)).toMatchObject({ result: { cwd: homedir() } })
    expect(await dispatchRpc('terminal.create', { projectId: 'p1', sessionId: 'work' }, ctx)).toMatchObject({ result: { cwd: '/tmp/worktree' } })
    expect(await dispatchRpc('terminal.list', { projectId: 'p1' }, ctx)).toMatchObject({
      result: { terminals: [{ terminalId: 'bot-home' }] },
    })
  })

  it('passes delegate through acquire and yields only to the caller\'s own delegates, as session control does', async () => {
    const acquire = vi.fn(() => ({ leaseId: 'lease' }))
    const ctx = projectsOnlyHost({
      terminals: {} as RpcContext['terminals'],
      leases: { acquire } as unknown as RpcContext['leases'],
    })
    expect(await dispatchRpc('terminal.acquireControl', { terminalId: 't', delegate: 'phone-a', yields: true, ttlMs: 60_000 }, ctx)).toEqual({ result: { leaseId: 'lease' } })
    expect(acquire).toHaveBeenCalledWith({
      resource: { environmentId: 'env-1', terminalId: 't' }, holderClientId: 'c1',
      delegate: 'phone-a', yields: 'holder', ttlMs: 60_000,
    })
  })
})

describe('scoped native topic subscriptions', () => {
  it('refuses topics of another environment and unauthorized topic kinds before opening anything', async () => {
    const open = vi.fn()
    const ctx = projectsOnlyHost({
      sessions: {} as SessionHostPort,
      streams: { open } as unknown as RpcContext['streams'],
      client: { ...projectsOnlyHost().client, scopes: ['session:read'] },
    })
    const base = { subscriptionId: 'sub', afterSequence: '0' }
    expect((await dispatchRpc('topic.subscribe', { ...base, topics: [{ kind: 'sessionList', environmentId: 'other' }] }, ctx)).error?.code).toBe('identity_conflict')
    for (const kind of ['projects', 'terminalList', 'environment']) {
      expect((await dispatchRpc('topic.subscribe', { ...base, topics: [{ kind, environmentId: 'env-1' }] }, ctx)).error?.code).toBe('forbidden')
    }
    expect(open).not.toHaveBeenCalled()
  })

  it('omits session bodies when asked and strips transcripts otherwise', async () => {
    const sessions = {
      snapshotSequence: () => '9',
      list: () => [sessionRecord({
        transcript: [{ kind: 'secret' } as unknown as NodeSessionRecord['transcript'][number]],
        pendingInteraction: { interactionId: 'q', kind: 'question', createdAt: 1 },
      })],
    } as unknown as SessionHostPort
    const ctx = projectsOnlyHost({ sessions })
    const omitted = await dispatchRpc('session.snapshot', { omitSessions: true }, ctx)
    expect(omitted.result).toMatchObject({ sessions: [], snapshotSequence: '9' })
    const full = (await dispatchRpc('session.snapshot', {}, ctx)).result as {
      sessions: Array<{ transcript: unknown; pendingInteraction: { interactionId: string } | null }>
    }
    expect(full.sessions).toHaveLength(1)
    expect(full.sessions[0]?.transcript).toEqual([])
    expect(full.sessions[0]?.pendingInteraction).toMatchObject({ interactionId: 'q' })
  })

  it('rejects malformed workspace cursors before opening a stream', async () => {
    const ctx = projectsOnlyHost({ sessions: {} as SessionHostPort, streams: {} as RpcContext['streams'] })
    const payload = { subscriptionId: 'sub', afterSequence: '0', topics: [{ kind: 'sessionList', environmentId: 'env-1' }] }
    for (const topicCursors of [{ list: { epoch: '', version: 0 } }, { list: { epoch: 'e', version: -1 } }, { list: { epoch: 'e', version: 0.5 } }, []]) {
      expect((await dispatchRpc('topic.subscribe', { ...payload, topicCursors }, ctx)).error?.code).toBe('invalid_argument')
    }
  })
})

describe('session.create', () => {
  function sessionHost() {
    const create = vi.fn((input: { projectId: string }) => ({ sessionId: 's1', ...input }))
    const ctx = projectsOnlyHost({
      sessions: { create } as unknown as SessionHostPort,
      harnesses: {
        isSessionHarnessRunnable: () => true,
        readySessionHarnessIds: () => ['claude'],
      } as unknown as RpcContext['harnesses'],
      simulatedHarness: true,
    })
    return { ctx, create }
  }

  it('passes cwd and systemPromptAppend to the session host', async () => {
    const { ctx, create } = sessionHost()
    const res = await dispatchRpc(
      'session.create',
      { projectId: 'p1', cwd: '/tmp/p1', systemPromptAppend: 'You are a child session.' },
      ctx,
    )
    expect(res.error).toBeUndefined()
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p1', cwd: '/tmp/p1', systemPromptAppend: 'You are a child session.' }),
    )
  })

  it('creates the session on the provider key the client chose', async () => {
    const { ctx, create } = sessionHost()
    const res = await dispatchRpc('session.create', { projectId: 'p1', options: { apiProviderId: 'cred-b' } }, ctx)
    expect(res.error).toBeUndefined()
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ apiProviderId: 'cred-b' }))
  })

  it('passes the external collaboration parent of a child launched from another machine', async () => {
    const { ctx, create } = sessionHost()
    const res = await dispatchRpc('session.create', { projectId: 'p1', externalParent: { sessionId: 'parent-a' } }, ctx)
    expect(res.error).toBeUndefined()
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ externalParent: { sessionId: 'parent-a' } }))
  })

  it('records a bot session when its harness is not ready, and still refuses any other session', async () => {
    const create = vi.fn((input: { projectId: string }) => ({ sessionId: 's-bot', ...input }))
    const ctx = projectsOnlyHost({
      sessions: { create } as unknown as SessionHostPort,
      harnesses: {
        isSessionHarnessRunnable: () => false,
        readySessionHarnessIds: () => [],
      } as unknown as RpcContext['harnesses'],
      simulatedHarness: false,
    })
    const bot = await dispatchRpc('session.create', { projectId: 'p1', harnessId: 'acp-grok', bot: { botId: 'bot-1', role: 'home' } }, ctx)
    expect(bot.error).toBeUndefined()
    expect(create).toHaveBeenCalledOnce()
    const plain = await dispatchRpc('session.create', { projectId: 'p1', harnessId: 'acp-grok' }, ctx)
    expect(plain.error).toMatchObject({ code: 'failed_precondition', message: 'harness not ready: acp-grok' })
    expect(create).toHaveBeenCalledOnce()
  })

  it('refuses to send a turn until the session harness is ready', async () => {
    const send = vi.fn(async () => ({ ok: true }))
    const ctx = projectsOnlyHost({
      sessions: {
        get: () => sessionRecord({ sessionId: 's1', harnessId: 'acp-grok' }),
        send,
      } as unknown as SessionHostPort,
      harnesses: {
        isSessionHarnessRunnable: () => false,
      } as unknown as RpcContext['harnesses'],
    })
    const refused = await dispatchRpc('session.send', { sessionId: 's1', text: 'hi' }, ctx)
    expect(refused.error).toMatchObject({ code: 'failed_precondition', message: 'harness not ready: acp-grok' })
    expect(send).not.toHaveBeenCalled()
  })

  it('passes the owning bot of a desktop bot session and refuses a malformed one', async () => {
    const { ctx, create } = sessionHost()
    const res = await dispatchRpc('session.create', { projectId: 'p1', bot: { botId: 'bot-1', role: 'home', promptAppend: 'ignored' } }, ctx)
    expect(res.error).toBeUndefined()
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ botOwner: { botId: 'bot-1', role: 'home' } }))
    const bad = await dispatchRpc('session.create', { projectId: 'p1', bot: { botId: 'bot-1', role: 'boss' } }, ctx)
    expect(bad.error?.code).toBe('invalid_argument')
    const both = await dispatchRpc('session.create', { projectId: 'p1', bot: { botId: 'bot-1', role: 'home' }, externalParent: { sessionId: 'x' } }, ctx)
    expect(both.error?.code).toBe('invalid_argument')
  })

  it('returns the existing child of the same grant without creating another', async () => {
    const existing = sessionRecord({
      sessionId: 'child-1',
      transcript: [{ kind: 'secret' } as unknown as NodeSessionRecord['transcript'][number]],
      pendingInteraction: { interactionId: 'q', kind: 'question', createdAt: 1 },
      externalParent: { sessionId: 'parent-a', grantId: 'grant-1' },
    })
    const create = vi.fn()
    const { ctx } = sessionHost()
    ctx.sessions = { create, list: () => [existing] } as unknown as SessionHostPort
    const res = await dispatchRpc('session.create', {
      projectId: 'p1',
      externalParent: { sessionId: 'parent-a', grantId: 'grant-1' },
    }, ctx)
    expect(res.error).toBeUndefined()
    expect(create).not.toHaveBeenCalled()
    expect(res.result).toMatchObject({
      sessionId: 'child-1',
      transcript: [],
      pendingInteraction: { interactionId: 'q' },
      externalParent: { sessionId: 'parent-a', grantId: 'grant-1' },
    })
  })

  it('treats a session.create receipt as live only while that session exists', async () => {
    let live: ((receipt: unknown) => boolean) | undefined
    const { ctx, create } = sessionHost()
    ctx.sessions = {
      create,
      get: (id: string) => (id === 'live' ? sessionRecord({ sessionId: 'live' }) : null),
    } as unknown as SessionHostPort
    ctx.idempotency = {
      payloadHash: () => 'h',
      runExclusive: async (_client, _operation, _key, _hash, execute, options) => {
        live = options?.isReceiptLive as typeof live
        return execute()
      },
    }
    const res = await dispatchRpc('session.create', { projectId: 'p1' }, ctx)
    expect(res.error).toBeUndefined()
    expect(live?.({ sessionId: 'live' })).toBe(true)
    expect(live?.({ sessionId: 'gone' })).toBe(false)
    expect(live?.({})).toBe(false)
  })

  it.each([{ sessionId: 'native-id' }, { acpAgentId: 'grok' }, { worktreeBranch: 'HEAD', worktreeMode: 'detach' }])('refuses native creation on a host without the native port before writes: %j', async (selection) => {
    const { ctx, create } = sessionHost()
    const result = await dispatchRpc('session.create', { projectId: 'p1', ...selection }, ctx)
    expect(result.error?.code).toBe('unsupported')
    expect(create).not.toHaveBeenCalled()
  })

  it.each([
    [{ externalParent: { sessionId: '' } }, 'externalParent.sessionId is required'],
    [{ cwd: 'relative/dir' }, 'cwd not allowed for this project'],
    [{ cwd: '/elsewhere' }, 'cwd not allowed for this project'],
    [{ cwd: 42 }, 'cwd must be a string'],
    [{ systemPromptAppend: { text: 'x' } }, 'systemPromptAppend must be a string'],
  ])('rejects %j', async (extra, message) => {
    const { ctx, create } = sessionHost()
    const res = await dispatchRpc('session.create', { projectId: 'p1', ...extra }, ctx)
    expect(res.error).toEqual({ code: 'invalid_argument', message })
    expect(create).not.toHaveBeenCalled()
  })
})

describe('a partial git port', () => {
  function worktreeOnlyHost() {
    const activateWorktree = vi.fn(async (
      _projectId: string,
      _input: { ifExists?: string; isOccupied?: (path: string) => boolean },
    ) => ({ path: '/tmp/p1-wt' }))
    const fetch = vi.fn(async () => {})
    const ctx = projectsOnlyHost({
      client: {
        clientSessionId: 'c1',
        scopes: ['environment:read', 'project:read', 'workspace:read', 'workspace:write'],
        devicePublicKeyFingerprint: 'fp',
        devicePublicKeyPem: 'pem',
      } as RpcContext['client'],
      workspaceGit: {
        servedMethods: new Set(['git.worktreeActivate', 'git.fetch']),
        activateWorktree,
        fetch,
      } as unknown as RpcContext['workspaceGit'],
    })
    return { ctx, activateWorktree, fetch }
  }

  it('serves only the methods it names, awaiting an async worktree', async () => {
    const { ctx, activateWorktree } = worktreeOnlyHost()
    const res = await dispatchRpc('git.worktreeActivate', { projectId: 'p1', baseBranch: 'origin/HEAD', mode: 'branch', branchName: 'b' }, ctx)
    expect(res).toEqual({ result: { path: '/tmp/p1-wt' } })
    expect(activateWorktree).toHaveBeenCalledWith('p1', expect.objectContaining({ baseBranch: 'origin/HEAD', branchName: 'b' }))
    const status = await dispatchRpc('git.status', { projectId: 'p1' }, ctx)
    expect(status.error).toMatchObject({ code: 'not_found', details: { unsupported: true } })
  })

  it('fetches a named remote and refuses anything that is not one', async () => {
    const { ctx, fetch } = worktreeOnlyHost()
    expect(await dispatchRpc('git.fetch', { projectId: 'p1' }, ctx)).toEqual({ result: { ok: true } })
    expect(fetch).toHaveBeenCalledWith('p1', 'origin')
    const bad = await dispatchRpc('git.fetch', { projectId: 'p1', remote: '--upload-pack=x' }, ctx)
    expect(bad.error).toMatchObject({ code: 'invalid_argument' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('awaits async reads and maps their failures', async () => {
    const { ctx } = worktreeOnlyHost()
    const failed = Object.assign(new Error('git status timed out after 20000ms'), { code: 'internal' })
    ctx.workspaceGit = {
      status: vi.fn(async () => ({ isRepo: true, branch: 'main' })),
      statusAt: vi.fn(async () => { throw failed }),
    } as unknown as RpcContext['workspaceGit']
    expect(await dispatchRpc('git.status', { projectId: 'p1' }, ctx)).toEqual({ result: { isRepo: true, branch: 'main' } })
    const res = await dispatchRpc('git.status', { projectId: 'p1', cwd: '/tmp/p1-wt' }, ctx)
    expect(res.error).toMatchObject({ code: 'internal', message: failed.message })
  })

  it('forwards recreate-clean and refuses an occupied checkout', async () => {
    const { ctx, activateWorktree } = worktreeOnlyHost()
    const open = await dispatchRpc('git.worktreeActivate', {
      projectId: 'p1', baseBranch: 'origin/HEAD', mode: 'branch', branchName: 'b', ifExists: 'recreate-clean',
    }, ctx)
    expect(open.error).toBeUndefined()
    const occupied = activateWorktree.mock.calls[0]?.[1]
    expect(occupied?.ifExists).toBe('recreate-clean')
    expect(occupied?.isOccupied?.('/tmp/anywhere')).toBe(true)

    ctx.sessions = { list: () => [sessionRecord({ cwd: '/tmp/occupied' })] } as unknown as SessionHostPort
    await dispatchRpc('git.worktreeActivate', {
      projectId: 'p1', baseBranch: 'origin/HEAD', mode: 'branch', branchName: 'b', ifExists: 'recreate-clean',
    }, ctx)
    const listed = activateWorktree.mock.calls[1]?.[1]
    expect(listed?.isOccupied?.('/tmp/occupied')).toBe(true)
    expect(listed?.isOccupied?.('/tmp/other')).toBe(false)
  })

  it('replays a worktree activate receipt only while the checkout is still on disk', async () => {
    let live: ((receipt: unknown) => boolean) | undefined
    const { ctx } = worktreeOnlyHost()
    ctx.idempotency = {
      payloadHash: () => 'h',
      runExclusive: async (_client, _operation, _key, _hash, execute, options) => {
        live = options?.isReceiptLive as typeof live
        return execute()
      },
    }
    await dispatchRpc('git.worktreeActivate', {
      projectId: 'p1', baseBranch: 'origin/HEAD', mode: 'branch', branchName: 'b',
    }, ctx)
    expect(live?.({ path: '/no/such/worktree' })).toBe(false)
    expect(live?.({ path: process.cwd() })).toBe(true)
    expect(live?.({})).toBe(false)
  })

  it('drops the activate receipt after rolling the grant worktree back', async () => {
    const rollbackWorktree = vi.fn(async () => {})
    const remove = vi.fn()
    const ctx = projectsOnlyHost({
      client: {
        clientSessionId: 'c1',
        scopes: ['environment:read', 'project:read', 'workspace:read', 'workspace:write'],
        devicePublicKeyFingerprint: 'fp',
        devicePublicKeyPem: 'pem',
      } as RpcContext['client'],
      idempotency: {
        payloadHash: () => 'h',
        runExclusive: (_client, _operation, _key, _hash, execute) => execute(),
        delete: remove,
      },
      workspaceGit: { rollbackWorktree } as unknown as RpcContext['workspaceGit'],
    })
    const res = await dispatchRpc('git.worktreeRollback', {
      projectId: 'p1', path: '/tmp/wt', branchName: 'superone/b', grantId: 'grant-1',
    }, ctx)
    expect(res).toEqual({ result: { ok: true, path: '/tmp/wt' } })
    expect(rollbackWorktree).toHaveBeenCalledWith('p1', expect.objectContaining({
      path: '/tmp/wt',
      branchName: 'superone/b',
      isOccupied: expect.any(Function),
    }))
    expect(remove).toHaveBeenCalledWith('c1', 'git.worktreeActivate', 'collab-wt:grant-1')

    const unsupported = projectsOnlyHost({
      client: ctx.client,
      workspaceGit: {} as RpcContext['workspaceGit'],
    })
    expect(await dispatchRpc('git.worktreeRollback', {
      projectId: 'p1', path: '/tmp/wt', grantId: 'grant-1',
    }, unsupported)).toMatchObject({ error: { details: { unsupported: true } } })
  })

  it('advertises only the git methods it serves', async () => {
    const { ctx } = worktreeOnlyHost()
    const res = await dispatchRpc('environment.descriptor', {}, ctx)
    const { methods } = (res.result as ExecutionEnvironmentDescriptor).capabilities
    expect(methods).toEqual(expect.arrayContaining(['git.worktreeActivate', 'git.fetch']))
    expect(methods).not.toContain('git.status')
    expect(methods).not.toContain('git.worktrees')
  })

  it('inits a repository and creates a branch', async () => {
    const init = vi.fn(async () => ({ ok: true }))
    const switchBranch = vi.fn(async () => ({ ok: true }))
    const ctx = projectsOnlyHost({
      client: {
        clientSessionId: 'c1',
        scopes: ['environment:read', 'project:read', 'workspace:read', 'workspace:write'],
        devicePublicKeyFingerprint: 'fp',
        devicePublicKeyPem: 'pem',
      } as RpcContext['client'],
      workspaceGit: {
        servedMethods: new Set(['git.init', 'git.createBranch']),
        init,
        switchBranch,
      } as unknown as RpcContext['workspaceGit'],
    })
    expect(await dispatchRpc('git.init', { projectId: 'p1' }, ctx)).toEqual({ result: { ok: true } })
    expect(init).toHaveBeenCalledWith('p1')
    const created = await dispatchRpc('git.createBranch', {
      projectId: 'p1',
      branch: 'feature/foo',
    }, ctx)
    expect(created).toEqual({ result: { ok: true } })
    expect(switchBranch).toHaveBeenCalledWith('p1', 'feature/foo', {
      create: true,
      absolutePath: null,
    })
  })

  it('refuses and leaves out the methods a host names unserved', async () => {
    const { ctx } = worktreeOnlyHost()
    const host = { ...ctx, unservedMethods: new Set(['git.fetch']) }
    const res = await dispatchRpc('environment.descriptor', {}, host)
    expect((res.result as ExecutionEnvironmentDescriptor).capabilities.methods).not.toContain('git.fetch')
    expect((await dispatchRpc('git.fetch', {}, host)).error).toMatchObject({ details: { unsupported: true } })
  })
})

describe('git.clone into an existing folder', () => {
  it('registers an unregistered checkout of the same origin instead of failing', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'clone-existing-'))
    try {
      const existing = join(parent, 'app')
      execFileSync('git', ['init', '-q', existing])
      execFileSync('git', ['-C', existing, 'remote', 'add', 'origin', 'git@github.com:acme/app.git'])
      const open = vi.fn((path: string, name?: string) => ({ projectId: 'p-app', path, name }))
      const ctx = projectsOnlyHost({
        client: {
          clientSessionId: 'c1',
          scopes: ['project:manage'],
          devicePublicKeyFingerprint: 'fp',
          devicePublicKeyPem: 'pem',
        } as RpcContext['client'],
        projects: { ...projects, open } as unknown as ProjectsPort,
      })
      const res = await dispatchRpc('git.clone', {
        remoteUrl: 'https://github.com/acme/app', parentPath: parent, ifExists: 'reuse-or-rename',
      }, ctx)
      expect(res).toEqual({ result: { projectId: 'p-app', path: existing, name: 'app', reused: true } })
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })
})

describe('collaboration.linkExternalPeer', () => {
  const host = (assertValid: () => void) => {
    const linkExternalPeer = vi.fn(() => ({ sessionId: 's1' }))
    const ctx = projectsOnlyHost({
      leases: { assertValid } as unknown as RpcContext['leases'],
      collaboration: { linkExternalPeer } as unknown as RpcContext['collaboration'],
    })
    return { ctx, linkExternalPeer }
  }
  const payload = { sessionId: 's1', peerSessionId: 'desktop-peer', grantId: 'g1', leaseId: 'l1', generation: '1' }

  it('links the session for the client that holds its lease', async () => {
    const assertValid = vi.fn()
    const { ctx, linkExternalPeer } = host(assertValid)
    expect(await dispatchRpc('collaboration.linkExternalPeer', payload, ctx)).toEqual({ result: { sessionId: 's1' } })
    expect(assertValid).toHaveBeenCalledWith(expect.objectContaining({
      resource: { environmentId: 'env-1', sessionId: 's1' }, leaseId: 'l1', holderClientId: 'c1',
    }))
    expect(linkExternalPeer).toHaveBeenCalledWith({ sessionId: 's1', peerSessionId: 'desktop-peer', grantId: 'g1' })
  })

  it('refuses a caller without the lease, without every id, or that answers no Host Actions', async () => {
    const { ctx, linkExternalPeer } = host(() => { throw Object.assign(new Error('lease expired'), { code: 'failed_precondition' }) })
    expect((await dispatchRpc('collaboration.linkExternalPeer', payload, ctx)).error).toMatchObject({ message: 'lease expired' })
    expect((await dispatchRpc('collaboration.linkExternalPeer', { ...payload, grantId: '' }, ctx)).error)
      .toMatchObject({ code: 'invalid_argument' })
    const mesh = { ...ctx, client: { ...ctx.client, mesh: true } }
    expect((await dispatchRpc('collaboration.linkExternalPeer', payload, mesh)).error).toBeTruthy()
    expect(linkExternalPeer).not.toHaveBeenCalled()
  })
})

describe('a partial collaboration port', () => {
  const profiles = [{ id: 'claude-base', name: 'Claude', harnessId: 'claude', defaultConfig: {}, models: [], efforts: [], apiProviders: [] }]
  const ctx = () => projectsOnlyHost({
    collaboration: {
      servedMethods: new Set(['collaboration.listProfiles']),
      listProfiles: () => profiles,
    } as unknown as RpcContext['collaboration'],
  })

  it('probes again when the model list asks to refresh', async () => {
    const discoverProfiles = vi.fn(async () => profiles)
    const host = projectsOnlyHost({
      collaboration: {
        servedMethods: new Set(['collaboration.listProfiles']),
        listProfiles: () => profiles,
        discoverProfiles,
      } as unknown as RpcContext['collaboration'],
    })
    expect(await dispatchRpc('collaboration.listProfiles', { force: true }, host)).toEqual({ result: profiles })
    expect(discoverProfiles).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('lists profiles and answers the mailbox methods unsupported', async () => {
    expect(await dispatchRpc('collaboration.listProfiles', {}, ctx())).toEqual({ result: profiles })
    const send = await dispatchRpc('collaboration.send', {}, ctx())
    expect(send.error).toMatchObject({ code: 'not_found', details: { method: 'collaboration.send', unsupported: true } })
    // A desktop node cannot link its sessions out.
    const link = await dispatchRpc('collaboration.linkExternalPeer', { sessionId: 's', peerSessionId: 'p', grantId: 'g' }, ctx())
    expect(link.error).toMatchObject({ details: { method: 'collaboration.linkExternalPeer', unsupported: true } })
  })

  it('advertises exactly the methods a partial port serves, and its extensions', async () => {
    const res = await dispatchRpc('environment.descriptor', {}, { ...ctx(), extensionMethods: new Set(['collaboration.history']) })
    const { methods } = (res.result as ExecutionEnvironmentDescriptor).capabilities
    expect(methods).toEqual(expect.arrayContaining(['collaboration.listProfiles', 'collaboration.history']))
    expect(methods).not.toContain('collaboration.send')
  })
})

describe('session.fork without a provider-side fork', () => {
  const methods = async (sessions: Partial<SessionHostPort>) => {
    const res = await dispatchRpc('environment.descriptor', {}, projectsOnlyHost({ sessions: sessions as SessionHostPort }))
    return (res.result as ExecutionEnvironmentDescriptor).capabilities.methods
  }

  it('is unserved on a host with neither forkOnHost nor forkHarnessResume', async () => {
    expect(await methods({ get: () => null })).not.toContain('session.fork')
    const res = await dispatchRpc('session.fork', { sessionId: 's1' }, projectsOnlyHost({ sessions: { get: () => null } as unknown as SessionHostPort }))
    expect(res.error).toMatchObject({ code: 'not_found', details: { method: 'session.fork', unsupported: true } })
  })

  it('is served by a session host that forks on its own', async () => {
    expect(await methods({ get: () => null, forkOnHost: vi.fn() })).toContain('session.fork')
  })
})

describe('sandbox probes on a GUI-launched host', () => {
  it('waits for the host PATH before looking up bwrap / socat on Linux', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const path = process.env.PATH
    // The login shell's PATH is the only one with bwrap / socat on it.
    const shellBin = mkdtempSync(join(tmpdir(), 's1-shell-bin-'))
    for (const bin of ['bwrap', 'socat']) writeFileSync(join(shellBin, bin), '#!/bin/sh\n', { mode: 0o755 })
    Object.defineProperty(process, 'platform', { value: 'linux' })
    resetSandboxCapabilityCacheForTests()
    try {
      const ctx = projectsOnlyHost()
      ctx.hooks = {
        ...ctx.hooks,
        pathReady: async () => {
          process.env.PATH = `${shellBin}:${path}`
        },
      }
      const info = await dispatchRpc('environment.systemInfo', {}, ctx)
      expect((info.result as { sandbox: unknown }).sandbox).toMatchObject({ ok: true, bwrap: true, socat: true })
    } finally {
      Object.defineProperty(process, 'platform', platform)
      process.env.PATH = path
      rmSync(shellBin, { recursive: true, force: true })
      resetSandboxCapabilityCacheForTests()
    }
  })
})

describe('harness catalog notice', () => {
  function adminHost(over: Partial<RpcContext> = {}): RpcContext {
    const base = projectsOnlyHost()
    return projectsOnlyHost({
      client: { ...base.client, scopes: [...base.client.scopes, 'node:admin'] },
      ...over,
    })
  }

  it('appends harness_catalog_changed when enable changes the advertised set', async () => {
    const append = vi.fn()
    let ids: string[] = []
    const ctx = adminHost({
      events: { append },
      harnesses: {
        readySessionHarnessIds: () => ids,
        get: () => ({ id: 'acp-grok' }),
      } as unknown as RpcContext['harnesses'],
      hooks: {
        ...projectsOnlyHost().hooks,
        enableHarness: async () => {
          ids = ['acp']
          return { id: 'acp-grok' }
        },
      } as unknown as RpcHostHooks,
    })
    const res = await dispatchRpc('harness.enable', { harnessId: 'acp-grok' }, ctx)
    expect(res.error).toBeUndefined()
    expect(append).toHaveBeenCalledWith({
      aggregateType: 'environment',
      aggregateId: 'env-1',
      eventType: 'harness_catalog_changed',
      payload: { harnessIds: ['acp'] },
      causationRequestId: undefined,
    })
  })

  it('does not append when disable leaves the advertised set unchanged', async () => {
    const append = vi.fn()
    const ctx = adminHost({
      events: { append },
      harnesses: {
        readySessionHarnessIds: () => [],
      } as unknown as RpcContext['harnesses'],
      hooks: {
        ...projectsOnlyHost().hooks,
        disableHarness: () => ({ id: 'claude' }),
      } as unknown as RpcHostHooks,
    })
    const res = await dispatchRpc('harness.disable', { harnessId: 'claude' }, ctx)
    expect(res.error).toBeUndefined()
    expect(append).not.toHaveBeenCalled()
  })

  it('does not append when the host has no event log', async () => {
    let ids: string[] = []
    const ctx = adminHost({
      harnesses: {
        readySessionHarnessIds: () => ids,
      } as unknown as RpcContext['harnesses'],
      hooks: {
        ...projectsOnlyHost().hooks,
        enableHarness: async () => {
          ids = ['claude']
          return { id: 'claude' }
        },
      } as unknown as RpcHostHooks,
    })
    const res = await dispatchRpc('harness.enable', { harnessId: 'claude' }, ctx)
    expect(res.error).toBeUndefined()
    expect(ids).toEqual(['claude'])
  })
})


describe('session interrupt receipt', () => {
  it('waits for host completion and propagates a failed interrupt', async () => {
    let finish!: () => void
    const interrupt = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    const ctx = projectsOnlyHost({ sessions: { interrupt } as unknown as SessionHostPort })
    let replied = false
    const response = dispatchRpc('session.interrupt', { sessionId: 's', leaseId: 'l', generation: 'g' }, ctx)
      .then(result => { replied = true; return result })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(replied).toBe(false)
    finish()
    expect(await response).toEqual({ result: { ok: true, status: 'stopped' } })
    interrupt.mockRejectedValueOnce(Object.assign(new Error('cancel failed'), { code: 'unavailable' }))
    expect(await dispatchRpc('session.interrupt', { sessionId: 's' }, ctx)).toMatchObject({ error: { message: 'cancel failed' } })
  })
})

describe('bot.setPaused', () => {
  it('passes a bot\'s pause to the host that runs its sessions, and is unsupported elsewhere', async () => {
    const setBotPaused = vi.fn(async () => ({ stoppedWorkSessions: 2 }))
    const ctx = projectsOnlyHost({ collaboration: { setBotPaused } as unknown as RpcContext['collaboration'] })
    expect(await dispatchRpc('bot.setPaused', { botId: ' b1 ', paused: true }, ctx)).toEqual({ result: { stoppedWorkSessions: 2 } })
    expect(setBotPaused).toHaveBeenCalledWith({ botId: 'b1', paused: true })
    expect(await dispatchRpc('bot.setPaused', { botId: 'b1' }, ctx)).toMatchObject({ error: { code: 'invalid_argument' } })
    expect(await dispatchRpc('bot.setPaused', { botId: '', paused: false }, ctx)).toMatchObject({ error: { code: 'invalid_argument' } })
    expect(setBotPaused).toHaveBeenCalledTimes(1)

    // A host with no bots' sessions of its own, and a client that may only read.
    expect(await dispatchRpc('bot.setPaused', { botId: 'b1', paused: true }, projectsOnlyHost())).toMatchObject({ error: { code: 'not_found' } })
    const reader = projectsOnlyHost({ collaboration: { setBotPaused } as unknown as RpcContext['collaboration'] })
    reader.client = { ...reader.client, scopes: ['environment:read', 'session:read'] }
    expect(await dispatchRpc('bot.setPaused', { botId: 'b1', paused: true }, reader)).toHaveProperty('error')
    expect(setBotPaused).toHaveBeenCalledTimes(1)
  })
})

describe('session.appendBotNotice', () => {
  it('writes the learned row into a bot Home Thread only, from a valid note list', async () => {
    const publish = vi.fn()
    const records: Record<string, NodeSessionRecord> = {
      home: sessionRecord({ sessionId: 'home', botOwner: { botId: 'b1', role: 'home' } }),
      run: sessionRecord({ sessionId: 'run', botOwner: { botId: 'b1', role: 'run' } }),
      plain: sessionRecord({ sessionId: 'plain' }),
    }
    const sessions = { get: (id: string) => records[id] ?? null, publishHarnessEvent: publish } as unknown as SessionHostPort
    const ctx = projectsOnlyHost({ sessions })
    const notes = [{ path: 'deploy.md', change: 'added' }]
    expect(await dispatchRpc('session.appendBotNotice', { sessionId: 'home', notes }, ctx)).toEqual({ result: { ok: true } })
    expect(publish).toHaveBeenCalledWith('home', expect.objectContaining({
      type: 'user_message_appended',
      message: expect.objectContaining({ providerId: 'system', metadata: expect.objectContaining({ botNotice: { kind: 'learned', botId: 'b1', notes } }) }),
    }))
    expect(await dispatchRpc('session.appendBotNotice', { sessionId: 'run', notes }, ctx)).toMatchObject({ error: { code: 'failed_precondition' } })
    expect(await dispatchRpc('session.appendBotNotice', { sessionId: 'plain', notes }, ctx)).toMatchObject({ error: { code: 'failed_precondition' } })
    expect(await dispatchRpc('session.appendBotNotice', { sessionId: 'home', notes: [{ path: 'x.md', change: 'rewritten' }] }, ctx)).toMatchObject({ error: { code: 'invalid_argument' } })
    expect(await dispatchRpc('session.appendBotNotice', { sessionId: 'gone', notes }, ctx)).toMatchObject({ error: { code: 'not_found' } })
    expect(publish).toHaveBeenCalledTimes(1)
  })
})

describe('session.send message display fields', () => {
  it('preserves top-level userMessageContent, userSelections, and replyComments when options is also passed', async () => {
    const send = vi.fn(async () => ({ ok: true }))
    const sessions = { get: () => null, send } as unknown as SessionHostPort
    const ctx = projectsOnlyHost({ sessions })
    const userMessageContent = [{ type: 'text', text: 'check this' }]
    const userSelections = ['WEBHOOK_ROUTING_SECRET']
    const replyComments = [{ quote: 'foo', text: 'bar' }]
    await dispatchRpc('session.send', {
      sessionId: 's1',
      text: 'check this\n\n<quote>\nWEBHOOK_ROUTING_SECRET\n</quote>',
      userMessageContent,
      userSelections,
      replyComments,
      options: { ultracode: false },
    }, ctx)
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      userMessageContent,
      userSelections,
      replyComments,
    }))
  })
})
