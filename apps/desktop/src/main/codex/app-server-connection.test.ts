import { EventEmitter, PassThrough } from 'stream'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import log from '../logger'

vi.mock('../logger', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    transports: {
      file: {
        getFile: () => ({ path: '/tmp/codex.log' }),
      },
    },
  },
}))

vi.mock('../agent/event-trace', () => ({
  trace: vi.fn(),
}))

vi.mock('../db/database', () => ({
  getActiveProviderRaw: vi.fn(() => null),
  getProviderByIdRaw: vi.fn(() => undefined),
}))

vi.mock('../providers/resolver', () => ({
  resolveChatService: vi.fn(() => null),
}))

vi.mock('../agent/resolve-cli', () => ({
  getNodeRuntime: vi.fn(() => ({ executable: '/mock/node' })),
}))

// Gate used by createAppServerConnection — keep tests on the spawn path without
// pulling HarnessManager / electron into this unit suite.
vi.mock('../harness/resolve-runtime', () => ({
  resolveHarnessRuntime: vi.fn(() => '/mock/codex-runtime'),
  tryResolveHarnessRuntime: vi.fn(() => '/mock/codex-runtime'),
  HarnessNotReadyError: class HarnessNotReadyError extends Error {
    code = 'HARNESS_NOT_READY' as const
  },
  isHarnessNotReadyError: (err: unknown) =>
    typeof err === 'object' && err !== null && (err as { code?: string }).code === 'HARNESS_NOT_READY',
}))

type FakeChild = EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
  killed: boolean
  pid: number
}

function createFakeChild(): FakeChild {
  const emitter = new EventEmitter() as FakeChild
  emitter.stdin = new PassThrough()
  emitter.stdout = new PassThrough()
  emitter.stderr = new PassThrough()
  emitter.kill = vi.fn(() => {
    emitter.killed = true
    emitter.stdout.end()
    emitter.stderr.end()
    emitter.emit('exit', null, 'SIGTERM')
    return true
  })
  emitter.killed = false
  emitter.pid = 99999
  return emitter
}

const spawnMock = vi.fn<() => FakeChild>()
vi.mock('child_process', () => ({
  execFileSync: vi.fn(() => { throw new Error('no system codex in test') }),
  spawn: (...args: unknown[]) => spawnMock(...(args as [])),
}))

// Pretend the bundled platform package is present so we take the node-runtime branch.
vi.mock('module', async () => {
  const actual = await vi.importActual<typeof import('module')>('module')
  return {
    ...actual,
    createRequire: () => {
      const req = Object.assign(
        (id: string) => actual.createRequire(import.meta.url)(id),
        {
          resolve: (id: string) => {
            if (id.endsWith('/package.json')) return '/mock/pkg.json'
            if (id === '@openai/codex/bin/codex.js') return '/mock/codex.js'
            return actual.createRequire(import.meta.url).resolve(id)
          },
          cache: {},
          extensions: {},
          main: undefined,
        },
      )
      return req as unknown as NodeJS.Require
    },
  }
})

const {
  createAppServerConnection,
  resolvePermissionProfile,
  buildAppServerEnv,
  buildCodexAccountEnv,
  getCodexProviderOverride,
  getCodexProviderOverrideFor,
  buildCodexProviderCliOverrides,
  buildCodexProviderCliOverridesFor,
  buildCodexBundledCapabilityIsolationCliOverrides,
  buildNodeReplDisableCliOverrides,
  isCodexAppServerConnectionError,
  limitAppServerStderrDiagnostic,
  THREAD_WRITER_WAIT_NOTICE_MS,
  forceQuitThreadWriter,
  onThreadWriterWait,
} = await import('./app-server-connection')
type ThreadWriterWait = import('./app-server-connection').ThreadWriterWait
const { resolveChatService } = await import('../providers/resolver')
const { localProxyApiKey } = await import('../providers/llm-proxy-manager')

function resolvedService(over: Partial<Record<string, unknown>> = {}) {
  return {
    platformId: 'gw',
    brand: 'My Gateway',
    planId: 'api',
    endpointId: 'openai',
    credentialId: 'c1',
    task: 'chat',
    protocol: 'openai-chat',
    baseUrl: '',
    apiKey: '',
    auth: 'api-key',
    models: [],
    ...over,
  } as never
}

function writeLineToChild(child: FakeChild, payload: Record<string, unknown>): void {
  child.stdout.write(`${JSON.stringify(payload)}\n`)
}

function collectStdinLines(child: FakeChild): string[] {
  const chunks: string[] = []
  child.stdin.on('data', (data: Buffer) => {
    chunks.push(data.toString('utf8'))
  })
  return chunks
}

async function nextTick(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

describe('createAppServerConnection', () => {
  beforeEach(() => {
    spawnMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('pauses a native View RPC deadline until the inbound form is answered', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)
    const handlePromise = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const request = handle.connection.request('mcpServer/tool/call', { threadId: 'root', server: 'fixture', tool: 'next', arguments: {} })
    const outcome = vi.fn()
    void request.then(outcome)
    await nextTick()
    writeLineToChild(child, { id: 0, method: 'mcpServer/elicitation/request', params: { threadId: 'root', serverName: 'fixture', mode: 'form' } })
    expect((await handle.connection.nextNotification()).requestIdRaw).toBe(0)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(outcome).not.toHaveBeenCalled()
    await handle.connection.respond(0, { action: 'accept', content: null, _meta: null })
    writeLineToChild(child, { id: 2, result: { content: [] } })
    await expect(request).resolves.toEqual({ content: [] })
    await handle.close()
  })

  it('keeps the RPC deadline running while an ordinary approval is parked without a user consumer', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)
    const connecting = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await connecting
    try {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const outcome = vi.fn()
      void handle.connection.request('thread/resume', { threadId: 'root' }).catch(outcome)
      await nextTick()
      writeLineToChild(child, { id: 9, method: 'item/commandExecution/requestApproval', params: { threadId: 'root', kind: 'command', command: 'build' } })
      await handle.connection.nextNotification()
      await vi.advanceTimersByTimeAsync(70_001)
      expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('timed out') }))
    } finally { await handle.close() }
  })

  it('logs retry and waiting diagnostics in production without exposing credentials or turn content', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.mocked(log.info).mockClear()
    vi.mocked(log.warn).mockClear()
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)
    const handlePromise = createAppServerConnection({ mode: 'apiKey', apiKey: 'private-key-123' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise
    const pending = handle.connection.request('turn/start', {
      threadId: 'thread-diagnostic', model: 'relay-model', input: [{ text: 'private user prompt' }],
    })
    await nextTick()
    writeLineToChild(child, { id: 2, result: { turn: { id: 'turn-diagnostic' } } })
    await pending
    writeLineToChild(child, {
      method: 'turn/started', params: { threadId: 'thread-diagnostic', turn: { id: 'turn-diagnostic' } },
    })
    writeLineToChild(child, {
      method: 'error', params: {
        threadId: 'thread-diagnostic', turnId: 'turn-diagnostic', willRetry: true,
        error: { message: 'HTTP 403 private-key-123', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } } },
      },
    })
    await nextTick()
    await vi.advanceTimersByTimeAsync(60_000)
    const warnings = JSON.stringify(vi.mocked(log.warn).mock.calls)
    expect(warnings).toContain('provider_error')
    expect(warnings).toContain('waiting')
    expect(warnings).toContain('403')
    expect(warnings).toContain('turn-diagnostic')
    expect(warnings).not.toContain('private-key-123')
    expect(JSON.stringify(vi.mocked(log.info).mock.calls)).not.toContain('private user prompt')
    writeLineToChild(child, {
      method: 'turn/completed', params: { threadId: 'thread-diagnostic', turn: { id: 'turn-diagnostic', status: 'completed' } },
    })
    await nextTick()
    const warnCount = vi.mocked(log.warn).mock.calls.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(log.warn).toHaveBeenCalledTimes(warnCount)
    await handle.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('completes initialize handshake and returns a usable connection', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)
    const stdinLines = collectStdinLines(child)

    const handlePromise = createAppServerConnection({ mode: 'apiKey', apiKey: 'k' })
    await nextTick()

    // Respond to the initialize request (expect id=1)
    writeLineToChild(child, { id: 1, result: { serverInfo: { name: 'codex' } } })

    const handle = await handlePromise
    expect(handle.connection).toBeDefined()

    // The first stdin payload should be the initialize request
    const firstPayload = stdinLines.join('').split('\n').filter(Boolean)[0]
    const parsed = JSON.parse(firstPayload)
    expect(parsed.method).toBe('initialize')
    expect(parsed.params.capabilities.requiredHumanApproval).toBe(true)
    expect(parsed.id).toBe(1)
    // Codex forwards these to MCP servers (`openai/standard-form-input` stays in Codex).
    expect(parsed.params.capabilities.extensions).toEqual({
      'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
      'openai/elicitation': { form: {} },
      'openai/standard-form-input': {},
    })

    // The next payload should be the initialized notification (no id)
    const secondPayload = stdinLines.join('').split('\n').filter(Boolean)[1]
    const initNote = JSON.parse(secondPayload)
    expect(initNote.method).toBe('initialized')
    expect(initNote.id).toBeUndefined()

    await handle.close()
    expect(child.kill).toHaveBeenCalled()
  })

  it('cancels an aborted thread/sample with that request id', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)
    const stdinLines = collectStdinLines(child)
    const handlePromise = createAppServerConnection({ mode: 'apiKey', apiKey: 'k' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise
    const controller = new AbortController()
    const pending = handle.connection.request(
      'thread/sample',
      { threadId: 't', expectedTurnId: 'u' },
      { signal: controller.signal, timeoutMs: 30_000 },
    )
    await nextTick()
    controller.abort()
    await expect(pending).rejects.toThrow(/interrupted/)
    await vi.waitFor(() => {
      const lines = stdinLines.join('').split('\n').filter(Boolean).map(line => JSON.parse(line))
      const sample = lines.find(line => line.method === 'thread/sample')
      const cancel = lines.find(line => line.method === 'thread/sample/cancel')
      expect(sample.id).toBe(2)
      expect(cancel).toEqual({ method: 'thread/sample/cancel', params: { requestId: 2 } })
    })
    await handle.close()
  })

  it('rejects immediately when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      createAppServerConnection({ mode: 'apiKey' }, controller.signal),
    ).rejects.toThrow(/interrupted/)
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('spawns the bundled native binary directly (no Node bridge) and prepends codex-path to PATH', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)

    const handlePromise = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise

    const exe = spawnMock.mock.calls[0][0] as string
    const opts = spawnMock.mock.calls[0][2] as { env: NodeJS.ProcessEnv }
    expect(exe).toMatch(/\/vendor\/[a-z0-9_-]+(?:-[a-z0-9_-]+)+\/bin\/codex(?:\.exe)?$/)
    expect(exe).not.toMatch(/\.js$/)
    expect(opts.env.PATH ?? '').toContain('/vendor/')
    expect(opts.env.PATH ?? '').toContain('/codex-path')

    await handle.close()
  })

  it('merges loopback into NO_PROXY even when envOverride skips buildSafeEnv', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)

    const rawOverride: NodeJS.ProcessEnv = {
      PATH: '/bin',
      NO_PROXY: 'example.com',
      // deliberately no 127.0.0.1 — would break SuperOne MCP under a system proxy
    }
    const handlePromise = createAppServerConnection(
      { mode: 'apiKey', apiKey: 'k' },
      undefined,
      rawOverride,
    )
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise

    const opts = spawnMock.mock.calls[0][2] as { env: NodeJS.ProcessEnv }
    const parts = String(opts.env.NO_PROXY ?? '').split(',')
    expect(parts).toContain('example.com')
    expect(parts).toContain('127.0.0.1')
    expect(parts).toContain('localhost')
    expect(parts).toContain('::1')
    expect(opts.env.no_proxy).toBe(opts.env.NO_PROXY)
    // Caller-supplied override object must not be mutated in place.
    expect(rawOverride.NO_PROXY).toBe('example.com')
    expect(rawOverride.no_proxy).toBeUndefined()

    await handle.close()
  })

  it('injects cli overrides as -c args before the app-server subcommand', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)

    const handlePromise = createAppServerConnection(
      { mode: 'apiKey', apiKey: 'k' },
      undefined,
      undefined,
      ['-c', 'model_provider=superone_custom', '-c', 'model_providers.superone_custom.base_url="https://gw/v1"'],
    )
    await nextTick()
    writeLineToChild(child, { id: 1, result: { serverInfo: { name: 'codex' } } })
    const handle = await handlePromise

    const args = spawnMock.mock.calls[0][1] as string[]
    const cIdx = args.indexOf('-c')
    const appServerIdx = args.indexOf('app-server')
    expect(cIdx).toBeGreaterThanOrEqual(0)
    expect(cIdx).toBeLessThan(appServerIdx)
    expect(args).toContain('model_provider=superone_custom')
    expect(args).toContain('model_providers.superone_custom.base_url="https://gw/v1"')
    expect(args).toContain('features.realtime_conversation=true')
    expect(args).toContain('skills.config=[{name="computer-use:computer-use",enabled=false},{name="browser:control-in-app-browser",enabled=false}]')
    expect(args).toContain('mcp_servers.computer-use.enabled=false')

    await handle.close()
  })
})

describe('buildCodexProviderCliOverrides', () => {
  it('returns [] for GPT subscription (null override) so node_repl stays available', () => {
    const args = buildCodexProviderCliOverrides(null)
    expect(args).toEqual([])
    expect(args.join(' ')).not.toContain('mcp_servers.node_repl')
  })

  it('disables node_repl with a stub stdio command so Codex accepts the table', () => {
    const pairs: string[] = []
    const args = buildNodeReplDisableCliOverrides()
    for (let i = 0; i < args.length; i += 2) {
      expect(args[i]).toBe('-c')
      pairs.push(args[i + 1])
    }
    expect(pairs).toEqual([
      'mcp_servers.node_repl.command="superone-disabled-node-repl"',
      'mcp_servers.node_repl.enabled=false',
    ])
  })

  it('isolates only Codex Browser and Computer Use bundled capabilities', () => {
    const args = buildCodexBundledCapabilityIsolationCliOverrides()
    const pairs: string[] = []
    for (let i = 0; i < args.length; i += 2) {
      expect(args[i]).toBe('-c')
      pairs.push(args[i + 1])
    }

    expect(pairs).toEqual([
      'skills.config=[{name="computer-use:computer-use",enabled=false},{name="browser:control-in-app-browser",enabled=false}]',
      'mcp_servers.computer-use.command="superone-disabled-computer-use"',
      'mcp_servers.computer-use.enabled=false',
    ])
    expect(pairs.join(' ')).not.toContain('imagegen')
  })

  it('flattens the provider override into -c key=value pairs with TOML-quoted strings', () => {
    const ov = {
      id: 'superone_custom',
      info: {
        name: 'My GW',
        base_url: 'https://gw.example.com/v1',
        env_key: 'CODEX_API_KEY',
        wire_api: 'responses',
        requires_openai_auth: false,
      },
    }

    const args = buildCodexProviderCliOverrides(ov)

    // grouped as -c <pair> repeated
    const pairs: string[] = []
    for (let i = 0; i < args.length; i += 2) {
      expect(args[i]).toBe('-c')
      pairs.push(args[i + 1])
    }
    expect(pairs).toContain('model_provider=superone_custom')
    expect(pairs).toContain('features.remote_plugin=false')
    expect(pairs).toContain('features.apps=false')
    // Dummy command + enabled=false so Codex accepts the table (no invalid transport)
    // when the user has no prior [mcp_servers.node_repl] block.
    expect(pairs).toContain('mcp_servers.node_repl.command="superone-disabled-node-repl"')
    expect(pairs).toContain('mcp_servers.node_repl.enabled=false')
    expect(pairs).toContain('model_providers.superone_custom.base_url="https://gw.example.com/v1"')
    expect(pairs).toContain('model_providers.superone_custom.env_key="CODEX_API_KEY"')
    expect(pairs).toContain('model_providers.superone_custom.wire_api="responses"')
    expect(pairs).toContain('model_providers.superone_custom.requires_openai_auth=false')
    expect(pairs).toContain('model_providers.superone_custom.name="My GW"')
  })

  it('enables reasoning summaries for a mapped Chat provider', () => {
    const args = buildCodexProviderCliOverrides({
      id: 'superone_custom',
      info: { name: 'My GW' },
    }, true)

    expect(args).toContain('model_supports_reasoning_summaries=true')
  })

  it('derives the reasoning override from the resolved provider', () => {
    vi.mocked(resolveChatService).mockReturnValue(resolvedService({
      platformId: 'custom:gateway',
      baseUrl: 'https://gw.example.com/v1',
    }))

    expect(buildCodexProviderCliOverridesFor()).toContain('model_supports_reasoning_summaries=true')
    vi.mocked(resolveChatService).mockReturnValue(null)
  })

  it('close is idempotent', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)

    const handlePromise = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise

    await handle.close()
    await handle.close()
    expect(child.kill).toHaveBeenCalledTimes(1)
  })

  it('captures stderr and exposes it via getStderr()', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)

    const handlePromise = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()

    child.stderr.write('warning: something happened\n')
    await nextTick()

    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise

    expect(handle.getStderr()).toContain('warning: something happened')
    await handle.close()
  })

  it('caps stderr included with startup diagnostics', () => {
    const diagnostic = limitAppServerStderrDiagnostic(`old log\n${'x'.repeat(10_000)}\nlatest failure`)

    expect(diagnostic.length).toBeLessThanOrEqual(8_000)
    expect(diagnostic).toContain('earlier stderr omitted')
    expect(diagnostic).not.toContain('old log')
    expect(diagnostic).toContain('latest failure')
  })

  it('onClosed fires when child exits', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)

    const handlePromise = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise

    const closedCb = vi.fn()
    handle.onClosed(closedCb)

    child.emit('exit', 0, null)
    expect(closedCb).toHaveBeenCalledWith(expect.objectContaining({ code: 0 }))
  })

  it('captures stdin EPIPE and rejects later requests without an uncaught stream error', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)

    const handlePromise = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise
    const writeError = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })

    child.stdin.emit('error', writeError)

    await expect(handle.connection.request('thread/read')).rejects.toBe(writeError)
    expect(isCodexAppServerConnectionError(writeError)).toBe(true)
    await handle.close()
  })

  it('supports multiple sequential requests on one connection', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)
    const stdinLines = collectStdinLines(child)

    const handlePromise = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise

    const requestA = handle.connection.request('thread/start')
    await nextTick()
    writeLineToChild(child, { id: 2, result: { thread: { id: 't1' } } })
    expect(await requestA).toEqual({ thread: { id: 't1' } })

    const requestB = handle.connection.request('turn/start', { thread_id: 't1' })
    await nextTick()
    writeLineToChild(child, { id: 3, result: { turn: { id: 'tu1' } } })
    expect(await requestB).toEqual({ turn: { id: 'tu1' } })

    const ids = stdinLines
      .join('')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line).id)
      .filter((id): id is number => typeof id === 'number')
    expect(ids).toEqual([1, 2, 3])

    await handle.close()
  })

  it('dispatches a request response even while a notification consumer is waiting', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)

    const handlePromise = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise

    // Notification consumer is parked first, mirroring streamTurnEvents awaiting nextNotification().
    const notificationPromise = handle.connection.nextNotification()

    // Now fire a concurrent request (mirrors turn/steer from the UI mid-turn).
    const steerPromise = handle.connection.request('turn/steer', { text: 'stop' })
    await nextTick()

    // The server answers the request before any notification arrives.
    writeLineToChild(child, { id: 2, result: { ok: true } })
    await expect(steerPromise).resolves.toEqual({ ok: true })

    // Then a notification comes in — the parked consumer should receive it.
    writeLineToChild(child, { method: 'turn/completed', params: { turn: { status: 'completed' } } })
    await expect(notificationPromise).resolves.toMatchObject({
      method: 'turn/completed',
    })

    await handle.close()
  })

  it('retries idempotent reads on JSON-RPC -32001 backpressure and resolves with the eventual success', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)

    const handlePromise = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise

    const listPromise = handle.connection.request('permissionProfile/list')
    await nextTick()
    writeLineToChild(child, { id: 2, error: { code: -32001, message: 'Server overloaded; retry later.' } })

    await nextTick()
    await new Promise((r) => setTimeout(r, 250))

    writeLineToChild(child, { id: 3, result: { data: [{ id: ':workspace', description: null }] } })
    await expect(listPromise).resolves.toEqual({ data: [{ id: ':workspace', description: null }] })

    await handle.close()
  })

  it('does not retry non-idempotent methods on -32001 and surfaces the error immediately', async () => {
    const child = createFakeChild()
    spawnMock.mockReturnValueOnce(child)

    const handlePromise = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    const handle = await handlePromise

    const turnPromise = handle.connection.request('turn/start', { threadId: 't1', input: [] })
    await nextTick()
    writeLineToChild(child, { id: 2, error: { code: -32001, message: 'Server overloaded; retry later.' } })

    await expect(turnPromise).rejects.toThrow(/Server overloaded/)

    await handle.close()
  })
})

describe('resolvePermissionProfile', () => {
  it('keeps Codex permission profiles aligned with app-server enforcement fields', () => {
    expect(resolvePermissionProfile('read-only')).toEqual({
      permissionPreset: 'read-only',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandboxMode: 'read-only',
      networkAccessEnabled: false,
    })
    expect(resolvePermissionProfile('default')).toEqual({
      permissionPreset: 'default',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandboxMode: 'workspace-write',
      networkAccessEnabled: false,
    })
    expect(resolvePermissionProfile('auto-review')).toEqual({
      permissionPreset: 'auto-review',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      sandboxMode: 'workspace-write',
      networkAccessEnabled: false,
    })
    expect(resolvePermissionProfile('full-access')).toEqual({
      permissionPreset: 'full-access',
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      sandboxMode: 'danger-full-access',
      networkAccessEnabled: true,
    })
  })
})

describe('buildAppServerEnv custom Codex provider', () => {
  beforeEach(() => {
    vi.mocked(resolveChatService).mockReturnValue(null)
  })

  it('injects CODEX_API_KEY and extra_env but never the unsupported OPENAI_BASE_URL', () => {
    vi.mocked(resolveChatService).mockReturnValue(
      resolvedService({ protocol: 'openai-responses', baseUrl: 'https://gw.example.com/v1', apiKey: 'sk-test', extraEnv: { FOO: 'bar' } }),
    )

    const env = buildAppServerEnv({ mode: 'apiKey' } as never)

    expect(env.CODEX_API_KEY).toBe('sk-test')
    expect(env.FOO).toBe('bar')
    expect(env.OPENAI_BASE_URL).toBeUndefined()
  })

  it('gives Codex the local proxy key instead of the upstream key for chat-only credentials', () => {
    vi.mocked(resolveChatService).mockReturnValue(
      resolvedService({ baseUrl: 'https://gw.example.com/v1', apiKey: 'sk-upstream', extraEnv: { CODEX_API_KEY: 'sk-extra' } }),
    )

    const env = buildAppServerEnv({ mode: 'apiKey' } as never)

    expect(env.CODEX_API_KEY).toBe(localProxyApiKey())
    expect(Object.values(env)).not.toContain('sk-upstream')
  })

  it('always includes loopback hosts in NO_PROXY for SuperOne MCP HTTP', () => {
    const env = buildAppServerEnv({ mode: 'apiKey' } as never)
    const parts = String(env.NO_PROXY ?? '').split(',')
    expect(parts).toContain('127.0.0.1')
    expect(parts).toContain('localhost')
    expect(parts).toContain('::1')
    expect(env.no_proxy).toBe(env.NO_PROXY)
  })

  it('removes CODEX_API_KEY from official account operations', () => {
    const previous = process.env.CODEX_API_KEY
    process.env.CODEX_API_KEY = 'sk-custom-provider'
    try {
      expect(buildCodexAccountEnv().CODEX_API_KEY).toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env.CODEX_API_KEY
      else process.env.CODEX_API_KEY = previous
    }
  })
})

describe('getCodexProviderOverride', () => {
  beforeEach(() => {
    vi.mocked(resolveChatService).mockReturnValue(null)
  })

  it('returns null when no codex service resolves', () => {
    expect(getCodexProviderOverride()).toBeNull()
  })

  it('returns null when the resolved service has no base_url', () => {
    vi.mocked(resolveChatService).mockReturnValue(resolvedService({ baseUrl: '' }))
    expect(getCodexProviderOverride()).toBeNull()
  })

  it('builds a Responses-API provider definition keyed by superone_custom', () => {
    vi.mocked(resolveChatService).mockReturnValue(
      resolvedService({ baseUrl: 'https://gw.example.com/v1', brand: 'My Gateway' }),
    )

    expect(getCodexProviderOverride()).toEqual({
      id: 'superone_custom',
      info: {
        name: 'My Gateway',
        base_url: 'https://gw.example.com/v1',
        env_key: 'CODEX_API_KEY',
        wire_api: 'responses',
        requires_openai_auth: false,
      },
    })
  })
})

describe('getCodexProviderOverrideFor (session-scoped)', () => {
  it('builds the override from the resolved codex service for the given credential id', () => {
    vi.mocked(resolveChatService).mockReturnValue(resolvedService({ baseUrl: 'https://session/v1' }))

    const ov = getCodexProviderOverrideFor('sess-1')
    expect(resolveChatService).toHaveBeenCalledWith('codex', 'sess-1')
    expect(ov?.info.base_url).toBe('https://session/v1')
  })

  it('returns null when the resolved service has no base_url', () => {
    vi.mocked(resolveChatService).mockReturnValue(resolvedService({ baseUrl: '' }))
    expect(getCodexProviderOverrideFor('missing')).toBeNull()
  })
})

describe('app-server thread writer handoff', () => {
  beforeEach(() => {
    spawnMock.mockReset()
    vi.mocked(resolveChatService).mockReturnValue(null)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function createSlowExitChild(): FakeChild {
    const child = createFakeChild()
    child.kill = vi.fn(() => {
      child.killed = true
      return true
    })
    return child
  }

  async function connect(child: FakeChild) {
    spawnMock.mockReturnValueOnce(child)
    const connecting = createAppServerConnection({ mode: 'apiKey' })
    await nextTick()
    writeLineToChild(child, { id: 1, result: {} })
    return connecting
  }

  function exitChild(child: FakeChild, code: number | null, signal: NodeJS.Signals | null): void {
    child.stdout.end()
    child.stderr.end()
    child.emit('exit', code, signal)
  }

  it('holds a thread/resume until the closing app-server that opened the thread exits', async () => {
    const oldChild = createSlowExitChild()
    const oldHandle = await connect(oldChild)
    const opened = oldHandle.connection.request('thread/resume', { threadId: 'thread-1' })
    await nextTick()
    writeLineToChild(oldChild, { id: 2, result: { thread: { id: 'thread-1' } } })
    await opened
    await oldHandle.close()

    const newChild = createFakeChild()
    const newHandle = await connect(newChild)
    const written = collectStdinLines(newChild)
    const resumed = newHandle.connection.request('thread/resume', { threadId: 'thread-1' })
    await nextTick()
    expect(written.join('')).not.toContain('thread/resume')

    exitChild(oldChild, 0, null)
    await nextTick()
    expect(written.join('')).toContain('thread/resume')
    writeLineToChild(newChild, { id: 2, result: { thread: { id: 'thread-1' } } })
    await expect(resumed).resolves.toEqual({ thread: { id: 'thread-1' } })

    // The handoff is spent once the old process has exited.
    const again = newHandle.connection.request('thread/start', {})
    await nextTick()
    writeLineToChild(newChild, { id: 3, result: { thread: { id: 'thread-2' } } })
    await again
    await newHandle.close()
  })

  it('does not hold threads the closing app-server never opened', async () => {
    const oldChild = createSlowExitChild()
    const oldHandle = await connect(oldChild)
    await oldHandle.close()

    const newChild = createFakeChild()
    const newHandle = await connect(newChild)
    const written = collectStdinLines(newChild)
    void newHandle.connection.request('thread/resume', { threadId: 'thread-1' }).catch(() => {})
    await nextTick()
    expect(written.join('')).toContain('thread/resume')
    exitChild(oldChild, 0, null)
    await newHandle.close()
  })

  it('announces a wait that outlasts a normal exit, and lets the user force the old app-server to quit', async () => {
    const oldChild = createSlowExitChild()
    const oldHandle = await connect(oldChild)
    const opened = oldHandle.connection.request('thread/resume', { threadId: 'thread-3' })
    await nextTick()
    writeLineToChild(oldChild, { id: 2, result: { thread: { id: 'thread-3' } } })
    await opened
    await oldHandle.close()
    oldChild.kill.mockImplementation((signal?: NodeJS.Signals) => {
      if (signal === 'SIGKILL') exitChild(oldChild, null, 'SIGKILL')
      return true
    })

    const waits: ThreadWriterWait[] = []
    const unsubscribe = onThreadWriterWait(wait => waits.push(wait))
    const newChild = createFakeChild()
    const newHandle = await connect(newChild)
    const written = collectStdinLines(newChild)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const resumed = newHandle.connection.request('thread/resume', { threadId: 'thread-3' })
    await vi.advanceTimersByTimeAsync(THREAD_WRITER_WAIT_NOTICE_MS - 1)
    expect(waits).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(waits).toEqual([{ threadId: 'thread-3', waiting: true }])

    expect(forceQuitThreadWriter('thread-3')).toBe(true)
    expect(oldChild.kill).toHaveBeenLastCalledWith('SIGKILL')
    vi.useRealTimers()
    await nextTick()
    expect(waits).toEqual([{ threadId: 'thread-3', waiting: true }, { threadId: 'thread-3', waiting: false }])
    expect(written.join('')).toContain('thread/resume')
    expect(forceQuitThreadWriter('thread-3')).toBe(false)
    writeLineToChild(newChild, { id: 2, result: { thread: { id: 'thread-3' } } })
    await resumed
    unsubscribe()
    await newHandle.close()
  })

  it('does not announce a wait for an app-server that exits promptly', async () => {
    const oldChild = createSlowExitChild()
    const oldHandle = await connect(oldChild)
    const opened = oldHandle.connection.request('thread/start', {})
    await nextTick()
    writeLineToChild(oldChild, { id: 2, result: { thread: { id: 'thread-4' } } })
    await opened
    await oldHandle.close()

    const waits: ThreadWriterWait[] = []
    const unsubscribe = onThreadWriterWait(wait => waits.push(wait))
    const newChild = createFakeChild()
    const newHandle = await connect(newChild)
    const resumed = newHandle.connection.request('thread/resume', { threadId: 'thread-4' })
    exitChild(oldChild, 0, null)
    await nextTick()
    writeLineToChild(newChild, { id: 2, result: { thread: { id: 'thread-4' } } })
    await resumed
    expect(waits).toEqual([])
    unsubscribe()
    await newHandle.close()
  })

  it('does not hold a thread whose resume Codex refused', async () => {
    const oldChild = createSlowExitChild()
    const oldHandle = await connect(oldChild)
    const refused = oldHandle.connection.request('thread/resume', { threadId: 'thread-5' })
    await nextTick()
    writeLineToChild(oldChild, { id: 2, error: { code: -32600, message: 'thread thread-5 already has an active writer' } })
    await expect(refused).rejects.toThrow('active writer')
    await oldHandle.close()

    expect(forceQuitThreadWriter('thread-5')).toBe(false)
    exitChild(oldChild, 0, null)
  })
})
