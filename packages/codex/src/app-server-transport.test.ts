import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CodexAppServerInitError,
  JsonRpcError,
  THREAD_WRITER_WAIT_NOTICE_MS,
  forceQuitThreadWriter,
  isCodexAppServerConnectionError,
  onThreadWriterWait,
  openCodexAppServerTransport,
  type CodexTransportOptions,
  type ThreadWriterWait,
} from './app-server-transport'
import { codexMcpAppsCatalog } from './mcp-apps-catalog'

type FakeChild = EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
  killed: boolean
  pid: number
}

function exitChild(child: FakeChild, code: number | null, signal: NodeJS.Signals | null): void {
  child.stdout.end()
  child.stderr.end()
  child.emit('exit', code, signal)
}

/** Exits on the first signal, like an idle app-server. */
function createFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.killed = false
  child.pid = 4242
  child.kill = vi.fn((signal?: NodeJS.Signals) => {
    child.killed = true
    exitChild(child, null, signal ?? 'SIGTERM')
    return true
  })
  return child
}

/** Keeps running after SIGTERM, like an app-server draining a turn. */
function createSlowExitChild(): FakeChild {
  const child = createFakeChild()
  child.kill = vi.fn(() => {
    child.killed = true
    return true
  })
  return child
}

function reply(child: FakeChild, payload: Record<string, unknown>): void {
  child.stdout.write(`${JSON.stringify(payload)}\n`)
}

function written(child: FakeChild): () => Array<Record<string, unknown>> {
  const chunks: string[] = []
  child.stdin.on('data', (data: Buffer) => chunks.push(data.toString('utf8')))
  return () => chunks.join('').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
}

const nextTick = () => new Promise(resolve => setImmediate(resolve))

async function open(child: FakeChild, overrides: Partial<CodexTransportOptions> = {}) {
  const opening = openCodexAppServerTransport({
    binaryPath: '/bin/codex',
    args: [],
    env: {},
    spawn: () => child as unknown as ChildProcess,
    initializeParams: { clientInfo: { name: 'test' } },
    ...overrides,
  })
  await nextTick()
  reply(child, { id: 1, result: { userAgent: 'codex/test' } })
  return opening
}

afterEach(() => {
  vi.useRealTimers()
})

describe('openCodexAppServerTransport', () => {
  it('spawns the app-server after the caller args and completes the handshake', async () => {
    const child = createFakeChild()
    const lines = written(child)
    const spawn = vi.fn(() => child as unknown as ChildProcess)
    const transport = await open(child, { spawn, args: ['-c', 'a=b'], env: { PATH: '/x' }, argv0: 'codex-title' })

    expect(spawn).toHaveBeenCalledWith('/bin/codex', ['-c', 'a=b', 'app-server', '--listen', 'stdio://'],
      expect.objectContaining({ env: { PATH: '/x' }, argv0: 'codex-title', windowsHide: true }))
    expect(transport.initializeResult).toEqual({ userAgent: 'codex/test' })
    await nextTick()
    expect(lines()).toEqual([
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'test' } } },
      { method: 'initialized' },
    ])
    await transport.close()
    await transport.close()
    expect(child.kill).toHaveBeenCalledTimes(1)
  })

  it('accepts a reply that arrives before the write callback', async () => {
    const child = createFakeChild()
    ;(child as unknown as { stdin: Writable }).stdin = new Writable({ write: (_chunk, _encoding, done) => { setTimeout(done, 20) } })
    const transport = await open(child)
    expect(transport.initializeResult).toEqual({ userAgent: 'codex/test' })
    const read = transport.connection.request('thread/read', { threadId: 't' })
    reply(child, { id: 2, result: { thread: { id: 't' } } })
    await expect(read).resolves.toEqual({ thread: { id: 't' } })
    await transport.close()
  })

  it('closes and reports stderr when initialize fails', async () => {
    const child = createFakeChild()
    const opening = openCodexAppServerTransport({
      binaryPath: '/bin/codex', args: [], env: {}, spawn: () => child as unknown as ChildProcess, initializeParams: {},
    })
    child.stderr.write('config error\n')
    await nextTick()
    reply(child, { id: 1, error: { code: -32600, message: 'bad config' } })
    const error = await opening.catch((err: unknown) => err)
    expect(error).toBeInstanceOf(CodexAppServerInitError)
    expect((error as CodexAppServerInitError).message).toBe('bad config')
    expect((error as CodexAppServerInitError).stderr).toContain('config error')
    expect((error as CodexAppServerInitError).cause).toBeInstanceOf(JsonRpcError)
    expect(child.kill).toHaveBeenCalled()
  })

  it('keeps the JSON-RPC error code of a refused request', async () => {
    const child = createFakeChild()
    const transport = await open(child)
    const refused = transport.connection.request('turn/start', { threadId: 't' })
    await nextTick()
    reply(child, { id: 2, error: { code: -32600, message: 'nope' } })
    await expect(refused).rejects.toMatchObject({ name: 'JsonRpcError', code: -32600, message: 'nope' })
    await transport.close()
  })

  it('delivers notifications and server requests in wire order and answers by the raw id', async () => {
    const child = createFakeChild()
    const lines = written(child)
    const transport = await open(child)
    reply(child, { method: 'turn/started', params: { threadId: 't' } })
    reply(child, { id: 'req-7', method: 'item/commandExecution/requestApproval', params: { threadId: 't' } })
    reply(child, { method: 'item/started', params: { threadId: 't' } })
    await nextTick()

    const first = await transport.connection.nextNotification()
    const second = await transport.connection.nextNotification()
    const third = await transport.connection.nextNotification()
    expect([first.method, second.method, third.method]).toEqual(['turn/started', 'item/commandExecution/requestApproval', 'item/started'])
    expect(first.requestIdRaw).toBeUndefined()
    expect(second).toMatchObject({ requestIdRaw: 'req-7', requestId: 'req-7' })

    await transport.connection.respond(second.requestIdRaw!, { decision: 'accept' })
    expect(lines().at(-1)).toEqual({ id: 'req-7', result: { decision: 'accept' } })
    await transport.close()
  })

  it('resolves a response while a notification reader is parked', async () => {
    const child = createFakeChild()
    const transport = await open(child)
    const notification = transport.connection.nextNotification()
    const steer = transport.connection.request('turn/steer', { text: 'stop' })
    await nextTick()
    reply(child, { id: 2, result: { ok: true } })
    await expect(steer).resolves.toEqual({ ok: true })
    reply(child, { method: 'turn/completed', params: {} })
    await expect(notification).resolves.toMatchObject({ method: 'turn/completed' })
    expect(await transport.connection.pollNotification!(0)).toBeNull()
    await transport.close()
  })

  it('numbers sequential requests after initialize', async () => {
    const child = createFakeChild()
    const lines = written(child)
    const transport = await open(child)
    const a = transport.connection.request('thread/start')
    await nextTick()
    reply(child, { id: 2, result: { thread: { id: 't1' } } })
    await a
    const b = transport.connection.request('turn/start', { threadId: 't1' })
    await nextTick()
    reply(child, { id: 3, result: {} })
    await b
    expect(lines().map(line => line.id).filter(id => typeof id === 'number')).toEqual([1, 2, 3])
    await transport.close()
  })

  it('rejects pending requests and notification reads at stdout EOF', async () => {
    const child = createSlowExitChild()
    const transport = await open(child)
    const pending = transport.connection.request('thread/read', {})
    const notification = transport.connection.nextNotification()
    child.stdout.end()
    await expect(pending).rejects.toThrow('Codex app-server closed unexpectedly')
    await expect(notification).rejects.toThrow('Codex app-server closed unexpectedly')
    expect(isCodexAppServerConnectionError(await pending.catch((err: unknown) => err))).toBe(true)
  })

  it('captures stdin EPIPE and rejects later requests without an uncaught stream error', async () => {
    const child = createFakeChild()
    const transport = await open(child)
    const writeError = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
    child.stdin.emit('error', writeError)
    await expect(transport.connection.request('thread/read')).rejects.toBe(writeError)
    expect(isCodexAppServerConnectionError(writeError)).toBe(true)
    await transport.close()
  })

  it('keeps reading stdout after close so a draining app-server can exit', async () => {
    const child = createSlowExitChild()
    const transport = await open(child)
    await transport.close()
    expect(child.stdout.readableFlowing).toBe(true)
    exitChild(child, 0, null)
  })

  it('cancels an aborted thread/sample with that request id', async () => {
    const child = createFakeChild()
    const lines = written(child)
    const transport = await open(child)
    const controller = new AbortController()
    const pending = transport.connection.request('thread/sample', { threadId: 't' }, { signal: controller.signal, timeoutMs: 30_000 })
    await nextTick()
    controller.abort()
    await expect(pending).rejects.toThrow(/interrupted/)
    await vi.waitFor(() => {
      expect(lines()).toContainEqual({ method: 'thread/sample/cancel', params: { requestId: 2 } })
    })
    await transport.close()
  })

  it('pauses a request deadline while a form elicitation waits on the user', async () => {
    const child = createFakeChild()
    const transport = await open(child)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const outcome = vi.fn()
    const call = transport.connection.request('mcpServer/tool/call', { threadId: 'root' })
    void call.then(outcome)
    await nextTick()
    reply(child, { id: 0, method: 'mcpServer/elicitation/request', params: { threadId: 'root', mode: 'form' } })
    expect((await transport.connection.nextNotification()).requestIdRaw).toBe(0)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(outcome).not.toHaveBeenCalled()
    await transport.connection.respond(0, { action: 'accept', content: null, _meta: null })
    reply(child, { id: 2, result: { content: [] } })
    await expect(call).resolves.toEqual({ content: [] })
    await transport.close()
  })

  it('keeps the deadline running for an approval nobody is answering', async () => {
    const child = createFakeChild()
    const transport = await open(child)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const outcome = vi.fn()
    void transport.connection.request('thread/resume', { threadId: 'root' }).catch(outcome)
    await nextTick()
    reply(child, { id: 9, method: 'item/commandExecution/requestApproval', params: { threadId: 'root' } })
    await transport.connection.nextNotification()
    await vi.advanceTimersByTimeAsync(70_001)
    expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('timed out') }))
    await transport.close()
  })

  it('retries idempotent reads on -32001 backpressure only', async () => {
    const child = createFakeChild()
    const transport = await open(child)
    const list = transport.connection.request('permissionProfile/list')
    await nextTick()
    reply(child, { id: 2, error: { code: -32001, message: 'Server overloaded; retry later.' } })
    await new Promise(resolve => setTimeout(resolve, 250))
    reply(child, { id: 3, result: { data: [] } })
    await expect(list).resolves.toEqual({ data: [] })

    const turn = transport.connection.request('turn/start', { threadId: 't1' })
    await nextTick()
    reply(child, { id: 4, error: { code: -32001, message: 'Server overloaded; retry later.' } })
    await expect(turn).rejects.toThrow(/Server overloaded/)
    await transport.close()
  })

  it('invalidates the MCP Apps catalog keyed on its connection on server updates and reloads', async () => {
    const child = createFakeChild()
    const transport = await open(child)
    const load = vi.fn(async () => [])
    await codexMcpAppsCatalog(transport.connection, 'binding', load)
    await codexMcpAppsCatalog(transport.connection, 'binding', load)
    expect(load).toHaveBeenCalledTimes(1)
    reply(child, { method: 'mcpServer/fixture/updated', params: {} })
    await transport.connection.nextNotification()
    await codexMcpAppsCatalog(transport.connection, 'binding', load)
    expect(load).toHaveBeenCalledTimes(2)
    const reload = transport.connection.request('config/mcpServer/reload', {})
    await codexMcpAppsCatalog(transport.connection, 'binding', load)
    expect(load).toHaveBeenCalledTimes(3)
    await nextTick()
    reply(child, { id: 2, result: {} })
    await reload
    await transport.close()
  })

  it('keeps redacted stderr within the limit and reports exit to late listeners', async () => {
    const child = createFakeChild()
    const transport = await open(child, { stderrLimit: 10, redactStderr: chunk => chunk.replace('secret', '[R]') })
    child.stderr.write('0123456789 secret tail')
    await nextTick()
    expect(transport.getStderr()).toBe('9 [R] tail')
    child.emit('exit', 0, null)
    const closed = vi.fn()
    transport.onClosed(closed)
    expect(closed).toHaveBeenCalledWith(expect.objectContaining({ code: 0, signal: null }))
    await expect(transport.exited).resolves.toEqual({ code: 0, signal: null, stderr: '9 [R] tail' })
  })
})

describe('thread writer handoff', () => {
  async function openThread(child: FakeChild, threadId: string) {
    const transport = await open(child)
    const opened = transport.connection.request('thread/resume', { threadId })
    await nextTick()
    reply(child, { id: 2, result: { thread: { id: threadId } } })
    await opened
    return transport
  }

  it('holds a resume until the closing app-server that opened the thread exits', async () => {
    const oldChild = createSlowExitChild()
    const old = await openThread(oldChild, 'thread-1')
    await old.close()

    const newChild = createFakeChild()
    const fresh = await open(newChild)
    const lines = written(newChild)
    const resumed = fresh.connection.request('thread/resume', { threadId: 'thread-1' })
    await nextTick()
    expect(lines().map(line => line.method)).not.toContain('thread/resume')

    exitChild(oldChild, 0, null)
    await nextTick()
    expect(lines()).toContainEqual(expect.objectContaining({ method: 'thread/resume' }))
    reply(newChild, { id: 2, result: { thread: { id: 'thread-1' } } })
    await expect(resumed).resolves.toEqual({ thread: { id: 'thread-1' } })
    await fresh.close()
  })

  it('does not hold threads the closing app-server never opened', async () => {
    const oldChild = createSlowExitChild()
    const old = await open(oldChild)
    await old.close()

    const newChild = createFakeChild()
    const fresh = await open(newChild)
    const lines = written(newChild)
    void fresh.connection.request('thread/resume', { threadId: 'thread-1' }).catch(() => {})
    await nextTick()
    expect(lines()).toContainEqual(expect.objectContaining({ method: 'thread/resume' }))
    exitChild(oldChild, 0, null)
    await fresh.close()
  })

  it('announces a long wait and lets the user force the old app-server to quit', async () => {
    const oldChild = createSlowExitChild()
    const old = await openThread(oldChild, 'thread-3')
    await old.close()
    oldChild.kill.mockImplementation((signal?: NodeJS.Signals) => {
      if (signal === 'SIGKILL') exitChild(oldChild, null, 'SIGKILL')
      return true
    })

    const waits: ThreadWriterWait[] = []
    const unsubscribe = onThreadWriterWait(wait => waits.push(wait))
    const newChild = createFakeChild()
    const fresh = await open(newChild)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const resumed = fresh.connection.request('thread/resume', { threadId: 'thread-3' })
    await vi.advanceTimersByTimeAsync(THREAD_WRITER_WAIT_NOTICE_MS - 1)
    expect(waits).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(waits).toEqual([{ threadId: 'thread-3', waiting: true }])

    expect(forceQuitThreadWriter('thread-3')).toBe(true)
    expect(oldChild.kill).toHaveBeenLastCalledWith('SIGKILL')
    vi.useRealTimers()
    await nextTick()
    expect(waits).toEqual([{ threadId: 'thread-3', waiting: true }, { threadId: 'thread-3', waiting: false }])
    expect(forceQuitThreadWriter('thread-3')).toBe(false)
    reply(newChild, { id: 2, result: { thread: { id: 'thread-3' } } })
    await resumed
    unsubscribe()
    await fresh.close()
  })

  it('gives up the wait when the resume is stopped, without sending it', async () => {
    const oldChild = createSlowExitChild()
    const old = await openThread(oldChild, 'thread-5')
    await old.close()

    const waits: ThreadWriterWait[] = []
    const unsubscribe = onThreadWriterWait(wait => waits.push(wait))
    const newChild = createFakeChild()
    const fresh = await open(newChild)
    const lines = written(newChild)
    const stop = new AbortController()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const resumed = fresh.connection.request('thread/resume', { threadId: 'thread-5' }, { signal: stop.signal })
    resumed.catch(() => {})
    await vi.advanceTimersByTimeAsync(THREAD_WRITER_WAIT_NOTICE_MS)
    stop.abort()
    vi.useRealTimers()
    await expect(resumed).rejects.toThrow('Codex request interrupted')
    expect(waits).toEqual([{ threadId: 'thread-5', waiting: true }, { threadId: 'thread-5', waiting: false }])
    expect(lines().map(line => line.method)).not.toContain('thread/resume')
    // The old app-server still holds the thread for the next resume.
    expect(forceQuitThreadWriter('thread-5')).toBe(true)
    exitChild(oldChild, null, 'SIGKILL')
    unsubscribe()
    await fresh.close()
  })

  it('does not announce a wait for an app-server that exits promptly', async () => {
    const oldChild = createSlowExitChild()
    const old = await openThread(oldChild, 'thread-4')
    await old.close()

    const waits: ThreadWriterWait[] = []
    const unsubscribe = onThreadWriterWait(wait => waits.push(wait))
    const newChild = createFakeChild()
    const fresh = await open(newChild)
    const resumed = fresh.connection.request('thread/resume', { threadId: 'thread-4' })
    exitChild(oldChild, 0, null)
    await nextTick()
    reply(newChild, { id: 2, result: { thread: { id: 'thread-4' } } })
    await resumed
    expect(waits).toEqual([])
    unsubscribe()
    await fresh.close()
  })

  it('does not hold a thread whose resume Codex refused', async () => {
    const oldChild = createSlowExitChild()
    const old = await open(oldChild)
    const refused = old.connection.request('thread/resume', { threadId: 'thread-5' })
    await nextTick()
    reply(oldChild, { id: 2, error: { code: -32600, message: 'thread thread-5 already has an active writer' } })
    await expect(refused).rejects.toThrow('active writer')
    await old.close()
    expect(forceQuitThreadWriter('thread-5')).toBe(false)
    exitChild(oldChild, 0, null)
  })

  it('forks a thread a closing app-server still holds without waiting for it', async () => {
    const oldChild = createSlowExitChild()
    const old = await openThread(oldChild, 'thread-6')
    await old.close()

    const newChild = createFakeChild()
    const fresh = await open(newChild)
    const lines = written(newChild)
    void fresh.connection.request('thread/fork', { threadId: 'thread-6' }).catch(() => {})
    await nextTick()
    expect(lines()).toContainEqual(expect.objectContaining({ method: 'thread/fork' }))
    exitChild(oldChild, 0, null)
    await fresh.close()
  })

  it('treats a forked thread as owned by the app-server that forked it', async () => {
    const oldChild = createSlowExitChild()
    const old = await open(oldChild)
    const forked = old.connection.request('thread/fork', { threadId: 'source' })
    await nextTick()
    reply(oldChild, { id: 2, result: { thread: { id: 'fork-1' } } })
    await forked
    await old.close()
    expect(forceQuitThreadWriter('source')).toBe(false)
    oldChild.kill.mockImplementation(() => { exitChild(oldChild, null, 'SIGKILL'); return true })
    expect(forceQuitThreadWriter('fork-1')).toBe(true)
  })
})
