import { SUPERONE_SYSTEM_PROMPT_APPEND } from '@superone/shared/superone-system-prompt'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import {
  openCodexAppServer,
  runCodexAppServerTurn,
  safePublicError,
  type CodexSpawnFn,
} from './app-server-client'
import { writeFileSync, mkdtempSync, rmSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { CODEX_CLIENT_EXTENSIONS } from './client-extensions'
import { codexMcpAppsCatalog } from './mcp-apps-catalog'

type FakeChild = {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  killed: boolean
  kill: (sig?: NodeJS.Signals | number) => boolean
  on: EventEmitter['on']
  once: EventEmitter['once']
  removeListener: EventEmitter['removeListener']
  emit: EventEmitter['emit']
}

function createFakeChild(): FakeChild {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const ee = new EventEmitter()
  const child: FakeChild = {
    stdin,
    stdout,
    stderr,
    killed: false,
    kill(_sig?: NodeJS.Signals | number) {
      child.killed = true
      queueMicrotask(() => ee.emit('exit', 0, null))
      stdout.end()
      return true
    },
    on: ee.on.bind(ee),
    once: ee.once.bind(ee),
    removeListener: ee.removeListener.bind(ee),
    emit: ee.emit.bind(ee),
  }
  return child
}

function asSpawnChild(child: FakeChild): ChildProcessWithoutNullStreams {
  return child as unknown as ChildProcessWithoutNullStreams
}

function collectLines(stdin: PassThrough): string[] {
  const lines: string[] = []
  stdin.on('data', (buf: Buffer) => {
    for (const line of buf.toString('utf8').split('\n')) {
      if (line.trim()) lines.push(line.trim())
    }
  })
  return lines
}

async function pump(): Promise<void> {
  await new Promise((r) => setTimeout(r, 25))
}

describe('codex app-server client (Stage 4)', () => {
  it('cancels an aborted thread/sample with that request id', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-sample-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    const opening = openCodexAppServer({ binaryPath: bin, spawnFn: () => asSpawnChild(child) })
    await pump()
    child.stdout.write(`${JSON.stringify({ id: JSON.parse(lines[0]).id, result: {} })}\n`)
    const client = await opening
    try {
      const controller = new AbortController()
      const pending = client.request('thread/sample', { threadId: 't', expectedTurnId: 'u' }, { signal: controller.signal, timeoutMs: 30_000 })
      const sample = JSON.parse(lines.at(-1)!)
      expect(sample.method).toBe('thread/sample')
      controller.abort()
      await expect(pending).rejects.toThrow(/interrupted/)
      const cancel = lines.map(line => JSON.parse(line)).find(line => line.method === 'thread/sample/cancel')
      expect(cancel).toEqual({ method: 'thread/sample/cancel', params: { requestId: sample.id } })
    } finally { await client.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it.each(['close', 'stdout end'] as const)('rejects notification reads on %s instead of returning idle polls', async reason => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-close-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    const opening = openCodexAppServer({ binaryPath: bin, spawnFn: () => asSpawnChild(child) })
    await pump()
    child.stdout.write(`${JSON.stringify({ id: JSON.parse(lines[0]).id, result: {} })}\n`)
    const client = await opening
    try {
      if (reason === 'close') await client.close()
      else {
        child.stdout.end()
        await pump()
      }
      await expect(client.nextNotification(10)).rejects.toThrow(/closed/)
    } finally { await client.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('keeps RPC replies and per-thread notifications ordered while input is pending', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-form-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    let settle!: (result: Record<string, unknown>) => void
    const onServerRequest = vi.fn(() => new Promise<Record<string, unknown>>(resolve => { settle = resolve }))
    const opening = openCodexAppServer({ binaryPath: bin, spawnFn: () => asSpawnChild(child), onServerRequest })
    await pump()
    const init = JSON.parse(lines[0])
    expect(init.params.capabilities.extensions).toEqual(CODEX_CLIENT_EXTENSIONS)
    child.stdout.write(`${JSON.stringify({ id: init.id, result: {} })}\n`)
    const client = await opening
    try {
      const rpc = client.request('thread/read', { threadId: 'root' })
      const outgoing = JSON.parse(lines.at(-1)!)
      for (const message of [
        { id: 0, method: 'mcpServer/elicitation/request', params: { threadId: 'root', mode: 'form' } },
        { method: 'item/started', params: { threadId: 'root', order: 1 } },
        { method: 'item/started', params: { threadId: 'child', order: 1 } },
        { id: outgoing.id, result: { thread: { id: 'root' } } },
        { method: 'item/completed', params: { threadId: 'root', order: 2 } },
        { method: 'item/completed', params: { threadId: 'child', order: 2 } },
      ]) child.stdout.write(`${JSON.stringify(message)}\n`)
      await expect(rpc).resolves.toEqual({ thread: { id: 'root' } })
      const notes = []
      for (let i = 0; i < 4; i++) notes.push(await client.nextNotification())
      expect(notes).toEqual([
        { method: 'item/started', params: { threadId: 'root', order: 1 } },
        { method: 'item/started', params: { threadId: 'child', order: 1 } },
        { method: 'item/completed', params: { threadId: 'root', order: 2 } },
        { method: 'item/completed', params: { threadId: 'child', order: 2 } },
      ])
      expect(onServerRequest).toHaveBeenCalledTimes(1)
      expect(lines.map(l => JSON.parse(l)).some(l => l.id === 0)).toBe(false)
      settle({ action: 'accept', content: { choice: 'yes' }, _meta: null })
      await pump()
      expect(lines.map(l => JSON.parse(l)).find(l => l.id === 0)).toEqual({ id: 0, result: { action: 'accept', content: { choice: 'yes' }, _meta: null } })
    } finally { await client.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('pauses outgoing request deadlines during user input and aborts the host waiter on close', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-form-timeout-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    let hostSignal!: AbortSignal
    let settle!: (result: Record<string, unknown>) => void
    const opening = openCodexAppServer({ binaryPath: bin, spawnFn: () => asSpawnChild(child),
      onServerRequest: (_, signal) => { hostSignal = signal; return new Promise(resolve => { settle = resolve }) } })
    await pump()
    child.stdout.write(`${JSON.stringify({ id: JSON.parse(lines[0]).id, result: {} })}\n`)
    const client = await opening
    vi.useFakeTimers()
    try {
      const rpc = client.request('mcpServer/tool/call', {})
      const id = JSON.parse(lines.at(-1)!).id
      const resolved = vi.fn()
      void rpc.then(resolved)
      child.stdout.write(`${JSON.stringify({ id: 'form', method: 'mcpServer/elicitation/request', params: {} })}\n`)
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(600_000)
      expect(resolved).not.toHaveBeenCalled()
      expect(client.getUserInputWaitMs!()).toBe(600_000)
      settle({ action: 'accept', content: null, _meta: null })
      await vi.advanceTimersByTimeAsync(0)
      child.stdout.write(`${JSON.stringify({ id, result: { ok: true } })}\n`)
      await expect(rpc).resolves.toEqual({ ok: true })
      child.stdout.write(`${JSON.stringify({ id: 'next', method: 'mcpServer/elicitation/request', params: {} })}\n`)
      await vi.advanceTimersByTimeAsync(0)
      const closing = client.close()
      expect(hostSignal.aborted).toBe(true)
      settle({ action: 'cancel', content: null, _meta: null })
      await vi.advanceTimersByTimeAsync(0)
      await closing
      expect(lines.map(l => JSON.parse(l)).some(l => l.id === 'next')).toBe(false)
    } finally { vi.useRealTimers(); await client.close(); rmSync(dir, { recursive: true, force: true }) }
  })
  it('handshakes, starts turn, streams deltas, waits for turn/completed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-bin-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\nexit 0\n')
    chmodSync(bin, 0o755)

    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))

    const openPromise = openCodexAppServer({ binaryPath: bin, spawnFn })
    await pump()

    const initReq = JSON.parse(lines.find((l) => l.includes('"initialize"'))!)
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: initReq.id, result: { userAgent: 'test' } })}\n`,
    )
    await pump()
    const client = await openPromise

    const deltas: string[] = []
    const turnPromise = runCodexAppServerTurn({
      client,
      prompt: 'hello',
      cwd: dir,
      additionalDirectories: [join(dir, 'shared')],
      onDelta: (d) => deltas.push(d),
      signal: new AbortController().signal,
      threadConfig: {
        developer_instructions: 'caller extra',
        mcp_servers: {
          superone: {
            url: 'http://127.0.0.1:9/mcp',
            http_headers: { Authorization: 'Bearer t' },
            startup_timeout_sec: 60,
          },
        },
      },
    })

    await pump()
    const threadReq = JSON.parse(lines.find((l) => l.includes('"thread/start"'))!)
    expect(threadReq.params.approvalPolicy).toBe('on-request')
    expect(threadReq.params.approvalsReviewer).toBe('auto_review')
    expect(threadReq.params.sandbox).toBe('workspace-write')
    expect(threadReq.params.config.developer_instructions).toBe(`${SUPERONE_SYSTEM_PROMPT_APPEND}\n\ncaller extra`)
    expect(threadReq.params.config.mcp_servers.superone.url).toBe('http://127.0.0.1:9/mcp')
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: threadReq.id,
        result: { thread: { id: 'thread-1' } },
      })}\n`,
    )

    await pump()
    const turnReq = JSON.parse(lines.find((l) => l.includes('"turn/start"'))!)
    expect(turnReq.params.approvalPolicy).toBe('on-request')
    expect(turnReq.params.approvalsReviewer).toBe('auto_review')
    expect(turnReq.params.sandboxPolicy.writableRoots).toEqual([dir, join(dir, 'shared')])
    expect(turnReq.params.sandboxPolicy.networkAccess).toBe(false)
    // Real ordering: turn/start result first (turn id only), then deltas, then completed.
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: turnReq.id,
        result: { turn: { id: 'turn-1' } },
      })}\n`,
    )
    await pump()
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'item/agentMessage/delta',
        params: { delta: 'Hi ' },
      })}\n`,
    )
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'item/agentMessage/delta',
        params: { delta: 'remote' },
      })}\n`,
    )
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: { turn: { id: 'turn-1', status: 'completed' } },
      })}\n`,
    )

    const result = await turnPromise
    expect(result.finalText).toBe('Hi remote')
    expect(result.threadId).toBe('thread-1')
    expect(deltas).toEqual(['Hi ', 'remote'])

    await client.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('resumes a prior thread via thread/resume on a fresh connection', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-resume-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))

    const openPromise = openCodexAppServer({ binaryPath: bin, spawnFn })
    await pump()
    const initReq = JSON.parse(lines.find((l) => l.includes('"initialize"'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: initReq.id, result: {} })}\n`)
    const client = await openPromise

    const turnPromise = runCodexAppServerTurn({
      client,
      prompt: 'again',
      cwd: dir,
      threadId: 'thread-prior',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    await pump()
    expect(lines.some((l) => l.includes('thread/resume'))).toBe(true)
    expect(lines.some((l) => l.includes('thread/start'))).toBe(false)
    const resumeReq = JSON.parse(lines.find((l) => l.includes('thread/resume'))!)
    expect(resumeReq.params.config.developer_instructions).toContain(SUPERONE_SYSTEM_PROMPT_APPEND)
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: resumeReq.id,
        result: { thread: { id: 'thread-prior' } },
      })}\n`,
    )
    await pump()
    const turnReq = JSON.parse(lines.find((l) => l.includes('turn/start'))!)
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: turnReq.id, result: { turn: { id: 't2' } } })}\n`,
    )
    await pump()
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'item/agentMessage/delta',
        params: { delta: 'resumed' },
      })}\n`,
    )
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: { turn: { id: 't2', status: 'completed' } },
      })}\n`,
    )

    const result = await turnPromise
    expect(result.finalText).toBe('resumed')
    expect(result.threadId).toBe('thread-prior')
    await client.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('answers inbound server requests with deny so on-request cannot hang', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-req-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))

    const openPromise = openCodexAppServer({ binaryPath: bin, spawnFn })
    await pump()
    const initReq = JSON.parse(lines.find((l) => l.includes('"initialize"'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: initReq.id, result: {} })}\n`)
    const client = await openPromise

    // Server asks for permission (method + id).
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'item/requestApproval',
        params: { tool: 'shell' },
      })}\n`,
    )
    await pump()
    const reply = lines.map((l) => JSON.parse(l)).find((o) => o.id === 99)
    expect(reply?.result?.decision ?? reply?.result?.outcome?.decision).toBe('deny')

    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 100,
        method: 'attestation/generate',
        params: {},
      })}\n`,
    )
    await pump()
    const unknown = lines.map((l) => JSON.parse(l)).find((o) => o.id === 100)
    expect(unknown?.error?.code).toBe(-32601)
    expect(unknown?.result).toBeUndefined()

    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 101,
        method: 'mcpServer/elicitation/request',
        params: { mode: 'openai/userVerification', title: 'Verify' },
      })}\n`,
    )
    await pump()
    const verification = lines.map((l) => JSON.parse(l)).find((o) => o.id === 101)
    expect(verification?.result?.action).toBe('cancel')

    await client.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('stops a launch aborted during initialize', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-abort-init-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const child = createFakeChild()
    const kill = vi.spyOn(child, 'kill')
    const controller = new AbortController()
    const opened = openCodexAppServer({ binaryPath: bin, spawnFn: vi.fn(() => asSpawnChild(child)), signal: controller.signal })
    await pump()
    controller.abort()
    await expect(opened).rejects.toThrow()
    expect(kill).toHaveBeenCalledWith('SIGTERM')
    rmSync(dir, { recursive: true, force: true })
  })

  it('fails closed when binary path is missing', async () => {
    await expect(
      openCodexAppServer({ binaryPath: '/no/such/codex-binary' }),
    ).rejects.toThrow(/not found/)
  })

  it('safePublicError redacts secret-like substrings', () => {
    const err = safePublicError('fail', new Error('token=super-secret-value'))
    expect(err.message).not.toContain('super-secret-value')
  })

  it('fails the turn immediately when the child exits after turn/start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-exit-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))

    const openPromise = openCodexAppServer({ binaryPath: bin, spawnFn })
    await pump()
    const initReq = JSON.parse(lines.find((l) => l.includes('"initialize"'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: initReq.id, result: {} })}\n`)
    const client = await openPromise

    const turnPromise = runCodexAppServerTurn({
      client,
      prompt: 'hi',
      cwd: dir,
      onDelta: () => {},
      signal: new AbortController().signal,
    })
    await pump()
    const thr = JSON.parse(lines.find((l) => l.includes('thread/start'))!)
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: thr.id, result: { thread: { id: 't1' } } })}\n`,
    )
    await pump()
    const turn = JSON.parse(lines.find((l) => l.includes('turn/start'))!)
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: turn.id, result: { turn: { id: 'u1' } } })}\n`,
    )
    await pump()
    // Process dies before turn/completed — must not hot-loop for 5 minutes.
    child.stdout.end()
    child.emit('exit', 1, null)
    await expect(turnPromise).rejects.toThrow(/exited unexpectedly|closed/)
    rmSync(dir, { recursive: true, force: true })
  })

  it('only sends SIGTERM on close and reports the exit when the child drains', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-kill-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const signals: Array<string | number | undefined> = []
    const child = createFakeChild()
    // The child keeps draining after SIGTERM, as Codex does; the user decides on SIGKILL.
    child.kill = (sig?: NodeJS.Signals | number) => {
      signals.push(sig)
      return true
    }
    const lines = collectLines(child.stdin)
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))

    const openPromise = openCodexAppServer({ binaryPath: bin, spawnFn })
    await pump()
    const initReq = JSON.parse(lines.find((l) => l.includes('"initialize"'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: initReq.id, result: {} })}\n`)
    const client = await openPromise

    await client.close()
    let exited = false
    void client.exited.then(() => { exited = true })
    await new Promise((r) => setTimeout(r, 80))
    expect(signals).toEqual(['SIGTERM'])
    expect(exited).toBe(false)
    child.stdout.end()
    child.emit('exit', 0, null)
    await pump()
    expect(exited).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  })

  it('turnKind=compact issues thread/compact/start and waits for turn/completed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-compact-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))

    const openPromise = openCodexAppServer({ binaryPath: bin, spawnFn })
    await pump()
    const initReq = JSON.parse(lines.find((l) => l.includes('"initialize"'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: initReq.id, result: {} })}\n`)
    const client = await openPromise

    const turnPromise = runCodexAppServerTurn({
      client,
      prompt: 'compact',
      cwd: dir,
      threadId: 't-c',
      turnKind: 'compact',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    await pump()
    const resumeReq = JSON.parse(lines.find((l) => l.includes('thread/resume'))!)
    expect(resumeReq.params.config.developer_instructions).toContain(SUPERONE_SYSTEM_PROMPT_APPEND)
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: resumeReq.id,
        result: { thread: { id: 't-c' } },
      })}\n`,
    )
    await pump()
    const settingsReq = JSON.parse(lines.find((l) => l.includes('thread/settings/update'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: settingsReq.id, result: {} })}\n`)
    await pump()
    expect(lines.some((l) => l.includes('thread/compact/start'))).toBe(true)
    const compactReq = JSON.parse(lines.find((l) => l.includes('thread/compact/start'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: compactReq.id, result: {} })}\n`)
    await pump()
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: { turn: { id: 'c1', status: 'completed' } },
      })}\n`,
    )
    const result = await turnPromise
    expect(result.finalText).toMatch(/compact/i)
    expect(result.threadId).toBe('t-c')
    await client.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('spawns app-server with loopback NO_PROXY so system proxies skip SuperOne MCP', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-noproxy-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))

    const openPromise = openCodexAppServer({
      binaryPath: bin,
      spawnFn,
      env: { NO_PROXY: 'example.com' },
    })
    await pump()

    expect(spawnFn).toHaveBeenCalled()
    const spawnOpts = vi.mocked(spawnFn).mock.calls[0]![2]
    const noProxy = String(spawnOpts.env.NO_PROXY ?? '')
    expect(noProxy.split(',')).toContain('example.com')
    expect(noProxy.split(',')).toContain('127.0.0.1')
    expect(noProxy.split(',')).toContain('localhost')
    expect(noProxy.split(',')).toContain('::1')
    expect(spawnOpts.env.no_proxy).toBe(noProxy)

    const initReq = JSON.parse(lines.find((l) => l.includes('"initialize"'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: initReq.id, result: {} })}\n`)
    const client = await openPromise
    await client.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('MCP Apps catalog', () => {
  it('drops the cached catalog under the handle key when an MCP server updates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-catalog-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    const opening = openCodexAppServer({ binaryPath: bin, spawnFn: () => asSpawnChild(child) })
    await pump()
    child.stdout.write(`${JSON.stringify({ id: JSON.parse(lines[0]).id, result: {} })}\n`)
    const client = await opening
    try {
      const load = vi.fn(async () => [])
      await codexMcpAppsCatalog(client.catalogKey, 'binding', load)
      child.stdout.write(`${JSON.stringify({ method: 'mcpServer/fixture/updated', params: {} })}\n`)
      await pump()
      await codexMcpAppsCatalog(client.catalogKey, 'binding', load)
      expect(load).toHaveBeenCalledTimes(2)
    } finally { await client.close(); rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('provider-resolved remote forms', () => {
  it('aborts only the matching request and suppresses a late host response', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-resolved-form-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const child = createFakeChild()
    const lines = collectLines(child.stdin)
    let hostSignal!: AbortSignal
    let settle!: (result: Record<string, unknown>) => void
    const onServerRequest = vi.fn((_, signal: AbortSignal) => {
      hostSignal = signal
      return new Promise<Record<string, unknown>>(resolve => { settle = resolve })
    })
    const opening = openCodexAppServer({ binaryPath: bin, spawnFn: () => asSpawnChild(child), onServerRequest })
    await pump()
    const init = JSON.parse(lines[0])
    expect(init.params.capabilities.requiredHumanApproval).toBeUndefined()
    child.stdout.write(`${JSON.stringify({ id: init.id, result: {} })}\n`)
    const client = await opening
    try {
      const form = { id: 0, method: 'mcpServer/elicitation/request', params: { threadId: 'child', mode: 'form' } }
      child.stdout.write(`${JSON.stringify(form)}\n${JSON.stringify(form)}\n`)
      await pump()
      expect(onServerRequest).toHaveBeenCalledTimes(1)
      child.stdout.write(`${JSON.stringify({ method: 'serverRequest/resolved', params: { threadId: 'other', requestId: 0 } })}\n`)
      await pump()
      expect(hostSignal.aborted).toBe(false)
      child.stdout.write(`${JSON.stringify({ method: 'serverRequest/resolved', params: { threadId: 'child', requestId: 0 } })}\n`)
      await pump()
      expect(hostSignal.aborted).toBe(true)
      settle({ action: 'accept', content: null, _meta: null })
      await pump()
      expect(lines.map(line => JSON.parse(line)).some(message => message.id === 0)).toBe(false)
    } finally { await client.close(); rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('native approval wire contract', () => {
  it('declines native requests with a valid protocol decision when no handler exists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-native-unavailable-')), bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const child = createFakeChild(), lines = collectLines(child.stdin)
    const opening = openCodexAppServer({ binaryPath: bin, spawnFn: () => asSpawnChild(child) })
    await pump()
    const init = JSON.parse(lines[0])
    expect(init.params.capabilities.requiredHumanApproval).toBeUndefined()
    child.stdout.write(`${JSON.stringify({ id: init.id, result: {} })}\n`)
    const client = await opening
    try {
      child.stdout.write(`${JSON.stringify({ id: 'native', method: 'item/commandExecution/requestApproval', params: { threadId: 'root', kind: 'command' } })}\n`)
      await pump()
      expect(lines.map(line => JSON.parse(line)).find(message => message.id === 'native')).toEqual({ id: 'native', result: { decision: 'decline' } })
    } finally { await client.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('enables the human capability only with a native handler and clamps persistent checkpoint answers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-native-wire-')), bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const child = createFakeChild(), lines = collectLines(child.stdin)
    const onNativeApproval = vi.fn(async () => ({ decision: 'acceptForSession' }))
    const opening = openCodexAppServer({ binaryPath: bin, spawnFn: () => asSpawnChild(child), onNativeApproval })
    await pump()
    const init = JSON.parse(lines[0])
    expect(init.params.capabilities.requiredHumanApproval).toBe(true)
    child.stdout.write(`${JSON.stringify({ id: init.id, result: {} })}\n`)
    const client = await opening
    try {
      child.stdout.write(`${JSON.stringify({ id: 0, method: 'item/commandExecution/requestApproval', params: { threadId: 'root', kind: 'humanCommand' } })}\n`)
      await pump()
      expect(onNativeApproval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 0, method: 'item/commandExecution/requestApproval' }), expect.any(AbortSignal))
      expect(lines.map(line => JSON.parse(line)).find(message => message.id === 0)).toEqual({ id: 0, result: { decision: 'accept' } })
    } finally { await client.close(); rmSync(dir, { recursive: true, force: true }) }
  })
})
