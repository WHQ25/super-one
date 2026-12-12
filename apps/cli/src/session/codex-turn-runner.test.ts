import { PNG_ATTACHMENT, PDF_ATTACHMENT } from '@superone/shared/test-fixtures/attachments'
import { describe, expect, it, vi } from 'vitest'
import {
  createNodeCodexTurnRunner,
  createProductionTurnRunner,
  isCodexBinaryOverrideRunnable,
  resolveCodexBinaryPath,
} from './codex-turn-runner'
import type { NodeSessionRecord } from './session-runtime'
import { SessionRuntime, createSqliteSessionStore, type SessionEventLog } from '@superone/runtime/session'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { CodexSpawnFn } from '@superone/codex'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import type { SessionStreamMessage } from '@superone/shared/environment'
import type { TranscriptWindowResult } from '@superone/shared/environment/transcript-window'
import { mapNodeSessionEvents } from '@superone/shared/node-session-event-map'
import { applyWindowResult, EMPTY_WINDOW_LOOKUP, materializeWindowMessage } from '@superone/shared/transcript-window/window-store'
import { localProxyApiKey, shutdownAll as shutdownAllProxies } from '@superone/runtime/llm-proxy'
import { openNodeDatabase } from '../db/database'
import { ProviderStore } from '../provider/provider-store'
import { mcpServerConfigFingerprint } from '@superone/runtime/mcp-apps/identity'
import { startNodeRuntime } from '../runtime'
import { connectAuthedRpc } from '../test/ws-rpc'

function session(over: Partial<NodeSessionRecord> = {}): NodeSessionRecord {
  return {
    sessionId: 's1',
    projectId: 'p1',
    harnessId: 'codex',
    providerId: 'codex',
    title: null,
    status: 'streaming',
    transcript: [],
    pendingInteraction: null,
    providerResume: null,
    cwd: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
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

type FakeChild = {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  killed: boolean
  kill: (sig?: NodeJS.Signals | number) => boolean
  on: EventEmitter['on']
  once: EventEmitter['once']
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
    emit: ee.emit.bind(ee),
  }
  return child
}

function asSpawnChild(child: FakeChild): ChildProcessWithoutNullStreams {
  return child as unknown as ChildProcessWithoutNullStreams
}

async function pump(ms = 30) {
  await new Promise((r) => setTimeout(r, ms))
}

describe('createNodeCodexTurnRunner', () => {
  it('resolves binary from explicit path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, 'x')
    chmodSync(bin, 0o755)
    expect(resolveCodexBinaryPath({ binaryPath: bin })).toBe(bin)
    rmSync(dir, { recursive: true, force: true })
  })

  it('falls back to simulated when allowSimulatedFallback and no binary', async () => {
    const runner = createNodeCodexTurnRunner({
      resolveProjectPath: () => '/tmp',
      allowSimulatedFallback: true,
      binaryPath: null,
    })
    const result = await runner({
      session: session(),
      text: 'hi',
      onDelta: () => {},
      signal: new AbortController().signal,
    })
    expect(result.finalText.length).toBeGreaterThan(0)
  })

  it('fail-closed without binary when simulated fallback is disabled', async () => {
    const runner = createNodeCodexTurnRunner({
      resolveProjectPath: () => '/tmp',
      allowSimulatedFallback: false,
      binaryPath: null,
    })
    await expect(
      runner({
        session: session(),
        text: 'hi',
        onDelta: () => {},
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/Codex binary not available/)
  })

  it('drives a fake app-server with turn/completed after turn/start result', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr2-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const child = createFakeChild()
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))
    const lines: string[] = []
    child.stdin.on('data', (b: Buffer) => {
      for (const line of b.toString().split('\n')) if (line.trim()) lines.push(line.trim())
    })

    const runner = createNodeCodexTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      spawnFn,
      allowSimulatedFallback: false,
    })

    const deltas: string[] = []
    const agentEvents: AgentEvent[] = []
    const ambientEvents: AgentEvent[] = []
    const onElicitation = vi.fn(async () => ({ action: 'accept' as const, content: { name: 'dial' }, _meta: null }))
    const turnAbort = new AbortController()
    const turnP = runner({
      session: session(),
      text: 'ping',
      images: [PNG_ATTACHMENT, PDF_ATTACHMENT],
      additionalDirectories: [join(dir, 'shared')],
      systemPromptAppend: 'Parent: desktop session d1.',
      onDelta: (d) => deltas.push(d),
      onAgentEvent: (event) => agentEvents.push(event),
      onAmbientEvent: (event) => ambientEvents.push(event),
      onElicitation,
      signal: turnAbort.signal,
    })

    await pump()
    const init = JSON.parse(lines.find((l) => l.includes('initialize'))!)
    expect(init.params.capabilities.extensions).toMatchObject({ 'openai/elicitation': { form: {} }, 'openai/standard-form-input': {} })
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: init.id, result: {} })}\n`)

    await pump()
    const thr = JSON.parse(lines.find((l) => l.includes('thread/start'))!)
    // SuperOne's instructions first, then the session's append.
    expect(thr.params.config.developer_instructions).toMatch(/\n\nParent: desktop session d1\.$/)
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: thr.id, result: { thread: { id: 't-abc' } } })}\n`,
    )

    await pump()
    const turn = JSON.parse(lines.find((l) => l.includes('turn/start'))!)
    expect(turn.params).not.toHaveProperty('serviceTierForTurn')
    expect(turn.params.input).toEqual([
      { type: 'text', text: expect.stringContaining('notes.pdf'), text_elements: [] },
      { type: 'localImage', path: expect.stringContaining('-shot.png') },
    ])
    expect(turn.params.sandboxPolicy.writableRoots).toEqual([dir, join(dir, 'shared')])
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: turn.id, result: { turn: { id: 'u1' } } })}\n`,
    )
    child.stdout.write(`${JSON.stringify({ method: 'turn/started', params: { threadId: 't-abc', turn: { id: 'u1' } } })}\n`)
    await pump()
    child.stdout.write(`${JSON.stringify({ id: 'form', method: 'mcpServer/elicitation/request', params: {
      threadId: 't-abc', serverName: 'fixture', mode: 'openai/form', message: 'Choose a part',
      requestedSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    } })}\n`)
    await pump()
    expect(onElicitation).toHaveBeenCalledWith(expect.objectContaining({ kind: 'permission', requestKind: 'mcp_elicitation',
      schemaForm: { supported: true, fields: [expect.objectContaining({ name: 'name', required: true })] } }), expect.any(AbortSignal))
    expect(lines.map(l => JSON.parse(l)).find(l => l.id === 'form')).toEqual({ id: 'form', result: { action: 'accept', content: { name: 'dial' }, _meta: null } })
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'item/agentMessage/delta',
        params: { itemId: 'answer-1', delta: 'pong' },
      })}\n`,
    )
    const binding = { node: 'node', session: 's1', server: 'fixture', configGeneration: 0,
      configFingerprint: mcpServerConfigFingerprint(undefined) }
    // A first-turn View must work while the durable resume token is still null.
    const provider = await runner.getMcpAppsProvider!(session(), binding, { providerSessionId: 't-abc' })
    expect(provider.binding).toEqual(binding)
    await expect(runner.getMcpAppsProvider!(session({ providerResume: 'thread:other' }), binding, { providerSessionId: 'other' }))
      .rejects.toMatchObject({ code: 'invalid' })
    expect(lines.some(line => line.includes('mcpServerStatus/list'))).toBe(false)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'item/completed', params: {
      item: { type: 'mcpToolCall', id: 'native', server: 'fixture', tool: 'next', arguments: {}, status: 'completed', mcpAppUi: { resourceUri: 'ui://fixture/view' } },
    } })}\n`)
    await pump()
    const discovery = JSON.parse(lines.find(line => line.includes('mcpServerStatus/list'))!)
    expect(discovery.params).toMatchObject({ threadId: 't-abc', detail: 'toolsAndAuthOnly' })
    expect(agentEvents).toContainEqual(expect.objectContaining({ type: 'content_delta', delta: expect.objectContaining({ type: 'tool_use', app: expect.objectContaining({ binding }) }) }))
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: discovery.id, result: { data: [{ name: 'fixture', tools: {} }] } })}\n`)
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: { threadId: 't-abc', turn: { id: 'u1', status: 'completed' } },
      })}\n`,
    )

    const result = await turnP
    expect(result.finalText).toBe('pong')
    expect(result.providerResume).toBe('thread:t-abc')
    expect(deltas).toEqual([])
    expect(agentEvents.map((event) => event.type)).toEqual([
      'message_start',
      'status_change',
      'codex_thread_started',
      'codex_turn_metadata',
      // The reply, then the App call and its result.
      'content_delta',
      'content_delta',
      'content_delta',
      'message_complete',
      'status_change',
    ])

    // Native View forms outlive the finished turn and its abort signal.
    turnAbort.abort()
    // Predictions use the ambient sink, independent of the settled request's signal.
    for (const [threadId, sourceTurnId] of [['other', 'u1'], ['t-abc', 'stale'], ['t-abc', 'u1']]) {
      child.stdout.write(`${JSON.stringify({ method: 'thread/prediction/updated', params: {
        threadId, sourceTurnId, result: { type: 'completed', text: 'Run tests' },
      } })}\n`)
    }
    await vi.waitFor(() => expect(ambientEvents).toEqual([{ type: 'prompt_suggestion', suggestion: 'Run tests' }]))
    expect(agentEvents.some(event => event.type === 'prompt_suggestion')).toBe(false)
    expect(lines.some(line => line.includes('thread/prediction/request'))).toBe(false)
    const sampleLine = lines.map(line => JSON.parse(line)).find(line => line.method === 'thread/sample')
    expect(sampleLine?.params).toMatchObject({
      threadId: 't-abc',
      expectedTurnId: 'u1',
      disableMcp: true,
      effort: 'low',
      threadSource: 'composer_predictions',
      responsesapiClientMetadata: { prediction_trigger: 'turn_completed' },
    })
    expect(sampleLine?.params).not.toHaveProperty('allowInProgressTurn')
    const onIdleElicitation = vi.fn(async (_interaction, signal: AbortSignal) => {
      expect(signal.aborted).toBe(false)
      return { action: 'accept' as const, content: { name: 'idle-dial' }, _meta: null }
    })
    const idleProvider = await runner.getMcpAppsProvider!(session({ providerResume: 'thread:t-abc' }), binding,
      { providerSessionId: 't-abc' }, { onElicitation: onIdleElicitation })
    for (const operation of ['callTool', 'readResource'] as const) {
      const nativeCall = operation === 'callTool'
        ? idleProvider.callTool({ tool: 'next', args: {} }, new AbortController().signal)
        : idleProvider.readResource({ uri: 'ui://fixture/view' }, new AbortController().signal)
      await pump()
      const outgoing = JSON.parse(lines.at(-1)!)
      expect(outgoing.method).toBe(operation === 'callTool' ? 'mcpServer/tool/call' : 'mcpServer/resource/read')
      child.stdout.write(`${JSON.stringify({ id: `idle-${operation}`, method: 'mcpServer/elicitation/request', params: {
        threadId: 't-abc', turnId: null, serverName: 'fixture', mode: 'form', message: 'Choose',
        requestedSchema: { type: 'object', properties: { name: { type: 'string' } } },
      } })}\n`)
      await pump()
      expect(lines.map(l => JSON.parse(l)).find(l => l.id === `idle-${operation}`)).toMatchObject({ result: { action: 'accept', content: { name: 'idle-dial' } } })
      child.stdout.write(`${JSON.stringify({ id: outgoing.id, result: operation === 'callTool' ? { content: [] }
        : { contents: [{ uri: 'ui://fixture/view', mimeType: 'text/html;profile=mcp-app', text: '<p/>', _meta: { ui: {} } }] } })}\n`)
      await nativeCall
    }
    expect(onIdleElicitation).toHaveBeenCalledTimes(2)
    child.stdout.write(`${JSON.stringify({ id: 'unscoped', method: 'mcpServer/elicitation/request', params: { threadId: 't-abc', serverName: 'fixture', mode: 'form' } })}\n`)
    await pump()
    expect(lines.map(l => JSON.parse(l)).find(l => l.id === 'unscoped')).toMatchObject({ result: { action: 'cancel' } })
    await runner.disposeAll!()
    expect(lines.map(line => JSON.parse(line)).some(line =>
      line.method === 'thread/sample/cancel' && line.params?.requestId === sampleLine.id,
    )).toBe(true)

    rmSync(dir, { recursive: true, force: true })
  })

  it('second turn uses thread/resume with providerResume', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr3-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const child = createFakeChild()
    const lines: string[] = []
    child.stdin.on('data', (b: Buffer) => {
      for (const line of b.toString().split('\n')) if (line.trim()) lines.push(line.trim())
    })
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))

    const runner = createNodeCodexTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      spawnFn,
      allowSimulatedFallback: false,
    })

    const turnP = runner({
      session: session({ providerResume: 'thread:prior-1' }),
      text: 'continue',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    await pump()
    const init = JSON.parse(lines.find((l) => l.includes('initialize'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: init.id, result: {} })}\n`)
    await pump()
    expect(lines.some((l) => l.includes('thread/resume'))).toBe(true)
    const resume = JSON.parse(lines.find((l) => l.includes('thread/resume'))!)
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: resume.id,
        result: { thread: { id: 'prior-1' } },
      })}\n`,
    )
    await pump()
    const turn = JSON.parse(lines.find((l) => l.includes('turn/start'))!)
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: turn.id, result: { turn: { id: 'u2' } } })}\n`,
    )
    await pump()
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: { turn: { id: 'u2', status: 'completed' } },
      })}\n`,
    )

    const result = await turnP
    expect(result.providerResume).toBe('thread:prior-1')
    rmSync(dir, { recursive: true, force: true })
  })

  it.each(['interrupt', 'restart'] as const)('durably records the first thread before completion and resumes it after %s', async (stop) => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-restart-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const children: FakeChild[] = []
    const requests: Array<{ method: string; params?: Record<string, unknown> }> = []
    const spawnFn: CodexSpawnFn = () => {
      const child = createFakeChild()
      children.push(child)
      child.stdin.on('data', (b: Buffer) => {
        for (const line of b.toString().split('\n').filter(Boolean)) {
          const request = JSON.parse(line)
          if (request.id === undefined) continue
          requests.push(request)
          const result = request.method === 'initialize' ? {}
            : request.method === 'thread/start' || request.method === 'thread/resume' ? { thread: { id: 'original-thread' } }
            : request.method === 'turn/start' ? { turn: { id: 'turn-1' } } : {}
          child.stdout.write(`${JSON.stringify({ id: request.id, result })}\n`)
        }
      })
      return asSpawnChild(child)
    }
    const makeRunner = () => createNodeCodexTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, spawnFn, mcpMergeMode: 'host-action-only' })
    const events: SessionEventLog = {
      headSequence: () => '0', epoch: 'test', streamingAfter: () => [], streaming: () => [],
      onAppend: () => () => {}, listAfter: () => [], appendSession: () => {},
    }
    const leases = { assertValid: () => {} }
    const client = { clientSessionId: 'client' }
    const runner = makeRunner()
    const restartedRunner = makeRunner()
    let db = openNodeDatabase(join(dir, 'state.sqlite'))
    let runtime = new SessionRuntime(createSqliteSessionStore(db), events, leases, 'env', runner)
    let sessionId: string | undefined
    try {
      sessionId = runtime.create({ projectId: 'p1', harnessId: 'codex' }).sessionId
      runtime.patchSettings(sessionId, { serviceTier: 'priority' })
      await runtime.send({ sessionId, text: 'original task', serviceTier: 'ultrafast', client, leaseId: 'l', generation: '1' })
      await vi.waitFor(() => expect(requests.some(r => r.method === 'turn/start')).toBe(true))
      expect(requests.find(r => r.method === 'turn/start')?.params?.serviceTierForTurn).toBe('ultrafast')
      // The update arrives while the first turn is still streaming, with no result.
      expect(runtime.get(sessionId)?.status).toBe('streaming')
      expect(createSqliteSessionStore(db).loadAll()[0]?.providerResume).toBe('thread:original-thread')
      // Keep the streaming checkpoint to model abrupt node loss, without any finally/result writes.
      if (stop === 'restart') await db.backup(join(dir, 'restart.sqlite'))
      runtime.interrupt(sessionId, client, 'l', '1')
      await runner.disposeAll!()
      await runtime.dispose()
      db.close()
      db = openNodeDatabase(join(dir, stop === 'restart' ? 'restart.sqlite' : 'state.sqlite'))
      runtime = new SessionRuntime(createSqliteSessionStore(db), events, leases, 'env', restartedRunner)
      expect(runtime.get(sessionId)?.status).toBe('interrupted')
      expect(runtime.get(sessionId)?.transcript[0]?.text).toBe('original task')
      expect(runtime.get(sessionId)?.serviceTier).toBe('priority')
      requests.length = 0
      await runtime.send({ sessionId, text: 'continue', client, leaseId: 'l', generation: '1' })
      await vi.waitFor(() => expect(requests.some(r => r.method === 'turn/start')).toBe(true))
      expect(requests.find(r => r.method === 'thread/resume')?.params?.threadId).toBe('original-thread')
      expect(requests.some(r => r.method === 'thread/start')).toBe(false)
      expect(requests.find(r => r.method === 'turn/start')?.params?.serviceTierForTurn).toBe('priority')
      children.at(-1)!.stdout.write(`${JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })}\n`)
      await vi.waitFor(() => expect(runtime.get(sessionId!)?.status).toBe('idle'))
      requests.length = 0
      await runtime.send({ sessionId, text: 'use standard', serviceTier: null, client, leaseId: 'l', generation: '1' })
      await vi.waitFor(() => expect(requests.find(r => r.method === 'turn/start')?.params?.serviceTierForTurn).toBe('default'))
      expect(runtime.get(sessionId)?.serviceTier).toBe('priority')
    } finally {
      if (sessionId) runtime.interrupt(sessionId, client, 'l', '1')
      await runner.disposeAll!()
      await restartedRunner.disposeAll!()
      await runtime.dispose()
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([null, 'thread:', 'invalid-token'])('refuses a cold send with prior history but missing resume identity (%s)', async (providerResume) => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-no-resume-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, 'x')
    const spawnFn = vi.fn(() => {
      const child = createFakeChild()
      child.stdin.on('data', (b: Buffer) => {
        for (const line of b.toString().split('\n').filter(Boolean)) {
          const request = JSON.parse(line)
          if (!request.id) continue
          child.stdout.write(`${JSON.stringify({ id: request.id, result: request.method.startsWith('thread/') ? { thread: { id: 'blank-thread' } } : request.method === 'turn/start' ? { turn: { id: 't' } } : {} })}\n`)
          if (request.method === 'turn/start') child.stdout.write(`${JSON.stringify({ method: 'turn/completed', params: { turn: { id: 't', status: 'completed' } } })}\n`)
        }
      })
      return asSpawnChild(child)
    })
    const runner = createNodeCodexTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, spawnFn })
    try {
      await expect(runner({
        session: session({ providerResume, transcript: [{ id: 'old', role: 'user', text: 'original task', createdAt: 1 }] }),
        text: 'continue', signal: new AbortController().signal, onDelta: () => {},
      })).rejects.toThrow(/resume.*missing|missing.*resume/i)
      expect(spawnFn).not.toHaveBeenCalled()
    } finally {
      await runner.disposeAll!()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('requires a matching durable identity to reopen a released MCP App thread', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-app-resume-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const child = createFakeChild()
    const lines: Array<{ id: number; method: string; params?: { threadId?: string } }> = []
    child.stdin.on('data', (b: Buffer) => {
      for (const line of b.toString().split('\n')) {
        if (!line.trim()) continue
        const request = JSON.parse(line)
        lines.push(request)
        if (request.method === 'initialize') child.stdout.write(`${JSON.stringify({ id: request.id, result: {} })}\n`)
        if (request.method === 'thread/resume') child.stdout.write(`${JSON.stringify({ id: request.id, result: { thread: { id: 'prior-1' } } })}\n`)
      }
    })
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))
    const runner = createNodeCodexTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, spawnFn, allowSimulatedFallback: false })
    const binding = { node: 'node', session: 's1', server: 'fixture', configGeneration: 0,
      configFingerprint: mcpServerConfigFingerprint(undefined) }
    const origin = { providerSessionId: 'prior-1' }
    try {
      await expect(runner.getMcpAppsProvider!(session(), binding, origin)).rejects.toMatchObject({ code: 'invalid' })
      await expect(runner.getMcpAppsProvider!(session({ providerResume: 'thread:other' }), binding, origin))
        .rejects.toMatchObject({ code: 'invalid' })
      expect(spawnFn).not.toHaveBeenCalled()
      const provider = await runner.getMcpAppsProvider!(session({ providerResume: 'thread:prior-1' }), binding, origin)
      expect(provider.binding).toEqual(binding)
      expect(lines.find((line) => line.method === 'thread/resume')?.params?.threadId).toBe('prior-1')
    } finally {
      await runner.disposeAll?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('picks loopback proxy base URL for openai-chat credentials', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-proxy-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const db = openNodeDatabase(join(dir, 'state.sqlite'))
    const providers = new ProviderStore(db, join(dir, 'provider-secrets.key'))
    providers.upsertCustomPlatform({
      id: 'custom:relay',
      brand: 'relay',
      name: 'Relay',
      plans: [
        {
          id: 'api',
          name: 'API',
          auth: 'api-key',
          baseUrl: 'https://relay.example',
          endpoints: [{ id: 'openai', protocols: ['openai-chat'] }],
        },
      ],
    })
    const cred = providers.createCredential({
      platformId: 'custom:relay',
      planId: 'api',
      name: 'relay',
      secret: 'sk-upstream-secret',
    })
    providers.setBinding({ consumer: 'chat:codex', credentialId: cred.id })

    const child = createFakeChild()
    const lines: string[] = []
    child.stdin.on('data', (b: Buffer) => {
      for (const line of b.toString().split('\n')) if (line.trim()) lines.push(line.trim())
    })
    let capturedEnv: NodeJS.ProcessEnv | undefined
    const spawnFn: CodexSpawnFn = vi.fn((_bin, _args, opts) => {
      capturedEnv = opts.env
      return asSpawnChild(child)
    })

    const runner = createNodeCodexTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      spawnFn,
      providers,
      allowSimulatedFallback: false,
    })

    try {
      const turnP = runner({
        session: session(),
        text: 'ping',
        onDelta: () => {},
        signal: new AbortController().signal,
      })

      await pump()
      const init = JSON.parse(lines.find((l) => l.includes('initialize'))!)
      child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: init.id, result: {} })}\n`)
      await pump()
      const thr = JSON.parse(lines.find((l) => l.includes('thread/start'))!)
      child.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: thr.id, result: { thread: { id: 't-proxy' } } })}\n`,
      )
      await pump()
      const turn = JSON.parse(lines.find((l) => l.includes('turn/start'))!)
      child.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: turn.id, result: { turn: { id: 'u1' } } })}\n`,
      )
      await pump()
      child.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          method: 'turn/completed',
          params: { turn: { id: 'u1', status: 'completed' } },
        })}\n`,
      )
      await turnP

      expect(capturedEnv?.OPENAI_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      expect(capturedEnv?.CODEX_BASE_URL).toBe(capturedEnv?.OPENAI_BASE_URL)
      expect(capturedEnv?.CODEX_API_KEY).toBe(localProxyApiKey())
      const health = await fetch(`${capturedEnv?.OPENAI_BASE_URL}/health`)
      expect(health.ok).toBe(true)
    } finally {
      await shutdownAllProxies()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reopens long-lived connection when provider proxy env changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-env-reopen-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const db = openNodeDatabase(join(dir, 'state.sqlite'))
    const providers = new ProviderStore(db, join(dir, 'provider-secrets.key'))
    providers.upsertCustomPlatform({
      id: 'custom:relay',
      brand: 'relay',
      name: 'Relay',
      plans: [
        {
          id: 'api',
          name: 'API',
          auth: 'api-key',
          baseUrl: 'https://relay.example',
          endpoints: [{ id: 'openai', protocols: ['openai-chat'] }],
        },
      ],
    })
    const chatCred = providers.createCredential({
      platformId: 'custom:relay',
      planId: 'api',
      name: 'relay',
      secret: 'sk-upstream-secret',
    })
    const nativeCred = providers.createCredential({
      platformId: 'openai',
      planId: 'api',
      name: 'oai-native',
      secret: 'sk-openai-native-key',
    })
    providers.setBinding({ consumer: 'chat:codex', credentialId: chatCred.id })

    type Spawned = { child: FakeChild; lines: string[]; env: NodeJS.ProcessEnv | undefined }
    const spawned: Spawned[] = []
    const spawnFn: CodexSpawnFn = vi.fn((_bin, _args, spawnOpts) => {
      const child = createFakeChild()
      const lines: string[] = []
      child.stdin.on('data', (b: Buffer) => {
        for (const line of b.toString().split('\n')) if (line.trim()) lines.push(line.trim())
      })
      spawned.push({ child, lines, env: spawnOpts.env })
      return asSpawnChild(child)
    })

    const completeTurn = async (entry: Spawned, turnId: string) => {
      await pump()
      const init = JSON.parse(entry.lines.find((l) => l.includes('initialize'))!)
      entry.child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: init.id, result: {} })}\n`)
      await pump()
      const thrLine =
        entry.lines.find((l) => l.includes('thread/start')) ??
        entry.lines.find((l) => l.includes('thread/resume'))
      const thr = JSON.parse(thrLine!)
      entry.child.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: thr.id,
          result: { thread: { id: `t-${turnId}` } },
        })}\n`,
      )
      await pump()
      const turn = JSON.parse(entry.lines.find((l) => l.includes('turn/start'))!)
      entry.child.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: turn.id, result: { turn: { id: turnId } } })}\n`,
      )
      await pump()
      entry.child.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          method: 'turn/completed',
          params: { turn: { id: turnId, status: 'completed' } },
        })}\n`,
      )
    }

    const runner = createNodeCodexTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      spawnFn,
      providers,
      allowSimulatedFallback: false,
    })

    try {
      // Turn 1: openai-chat → loopback proxy
      const turn1P = runner({
        session: session({ sessionId: 'env-reopen' }),
        text: 'first',
        onDelta: () => {},
        signal: new AbortController().signal,
      })
      await pump()
      expect(spawned).toHaveLength(1)
      await completeTurn(spawned[0]!, 'u1')
      await turn1P
      expect(spawned[0]!.env?.CODEX_API_KEY).toBe(localProxyApiKey())
      expect(spawned[0]!.env?.OPENAI_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

      // Switch binding to native openai-responses credential
      providers.setBinding({ consumer: 'chat:codex', credentialId: nativeCred.id })

      const turn2P = runner({
        session: session({ sessionId: 'env-reopen', providerResume: 'thread:t-u1' }),
        text: 'second',
        onDelta: () => {},
        signal: new AbortController().signal,
      })
      await pump()
      // Provider env fingerprint changed → must respawn app-server
      expect(spawnFn).toHaveBeenCalledTimes(2)
      expect(spawned).toHaveLength(2)
      await completeTurn(spawned[1]!, 'u2')
      await turn2P

      expect(spawned[1]!.env?.CODEX_API_KEY).toBe('sk-openai-native-key')
      // Native openai-responses: real key, no loopback proxy base URL.
      expect(spawned[1]!.env?.CODEX_API_KEY).not.toBe(localProxyApiKey())
      expect(spawned[1]!.env?.OPENAI_BASE_URL ?? '').not.toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

      await runner.disposeSession?.('env-reopen')
    } finally {
      await shutdownAllProxies()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('detects SUPERONE_CODEX_BINARY override', () => {
    const prev = process.env.SUPERONE_CODEX_BINARY
    const dir = mkdtempSync(join(tmpdir(), 'cbr4-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, 'x')
    chmodSync(bin, 0o755)
    process.env.SUPERONE_CODEX_BINARY = bin
    expect(isCodexBinaryOverrideRunnable()).toBe(true)
    process.env.SUPERONE_CODEX_BINARY = '/nope'
    expect(isCodexBinaryOverrideRunnable()).toBe(false)
    if (prev === undefined) delete process.env.SUPERONE_CODEX_BINARY
    else process.env.SUPERONE_CODEX_BINARY = prev
    rmSync(dir, { recursive: true, force: true })
  })

  it('merges enabled disk MCP into threadConfig.mcp_servers with host-action superone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-codex-mcp-'))
    const home = mkdtempSync(join(tmpdir(), 'cbr-codex-mcp-home-'))
    const codexHome = join(home, '.codex')
    mkdirSync(codexHome, { recursive: true })
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    writeFileSync(
      join(codexHome, 'config.toml'),
      `[mcp_servers.linear]
url = "https://mcp.linear.app/mcp"
`,
    )

    const child = createFakeChild()
    const lines: string[] = []
    child.stdin.on('data', (b: Buffer) => {
      for (const line of b.toString().split('\n')) if (line.trim()) lines.push(line.trim())
    })
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))

    const runner = createNodeCodexTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      spawnFn,
      allowSimulatedFallback: false,
      homeDir: home,
      codexHome,
      getCodexHostActionMcp: () => ({
        url: 'http://127.0.0.1:9/mcp',
        http_headers: { Authorization: 'Bearer t' },
        startup_timeout_sec: 60,
      }),
    })

    const turnP = runner({
      session: session(),
      text: 'ping',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    await pump()
    const init = JSON.parse(lines.find((l) => l.includes('initialize'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: init.id, result: {} })}\n`)
    await pump()
    const thr = JSON.parse(lines.find((l) => l.includes('thread/start'))!)
    expect(thr.params.config.mcp_servers.superone.url).toBe('http://127.0.0.1:9/mcp')
    expect(thr.params.config.mcp_servers.linear.url).toBe('https://mcp.linear.app/mcp')
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: thr.id, result: { thread: { id: 't-m' } } })}\n`,
    )
    await pump()
    const turn = JSON.parse(lines.find((l) => l.includes('turn/start'))!)
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: turn.id, result: { turn: { id: 'u1' } } })}\n`,
    )
    await pump()
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: { turn: { id: 'u1', status: 'completed' } },
      })}\n`,
    )
    await turnP

    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('turnKind=compact issues thread/compact/start on the app-server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-compact-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const child = createFakeChild()
    const lines: string[] = []
    child.stdin.on('data', (b: Buffer) => {
      for (const line of b.toString().split('\n')) if (line.trim()) lines.push(line.trim())
    })
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))

    const runner = createNodeCodexTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      spawnFn,
      allowSimulatedFallback: false,
    })

    const turnP = runner({
      session: session({ providerResume: 'thread:t-c' }),
      text: '/compact',
      turnKind: 'compact',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    await pump()
    const init = JSON.parse(lines.find((l) => l.includes('initialize'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: init.id, result: {} })}\n`)
    await pump()
    const resume = JSON.parse(lines.find((l) => l.includes('thread/resume'))!)
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: resume.id,
        result: { thread: { id: 't-c' } },
      })}\n`,
    )
    await pump()
    const settings = JSON.parse(lines.find((l) => l.includes('thread/settings/update'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: settings.id, result: {} })}\n`)
    await pump()
    expect(lines.some((l) => l.includes('thread/compact/start'))).toBe(true)
    const compact = JSON.parse(lines.find((l) => l.includes('thread/compact/start'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: compact.id, result: {} })}\n`)
    await pump()
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: { turn: { id: 'c1', status: 'completed' } },
      })}\n`,
    )
    const result = await turnP
    expect(result.finalText).toMatch(/compact/i)
    expect(result.providerResume).toBe('thread:t-c')
    rmSync(dir, { recursive: true, force: true })
  })

  it('splits queued Codex steering in the live feed and in the transcript after reconnect', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-steer-feed-'))
    const nodeHome = join(dir, 'node')
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 })
    const child = createFakeChild()
    const write = (...messages: Record<string, unknown>[]) =>
      child.stdout.write(messages.map(message => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\n') + '\n')
    const reply = (id: number, result: Record<string, unknown> = {}) => ({ id, result })
    const note = (method: string, params: Record<string, unknown>) => ({ method, params: { threadId: 'thread', turnId: 'turn', ...params } })
    const delta = (itemId: string, text: string) => note('item/agentMessage/delta', { itemId, delta: text })
    const completed = note('turn/completed', { turn: { id: 'turn', status: 'completed' } })
    const command = { type: 'commandExecution', id: 'command', command: 'echo fixture' }
    const steers: number[] = []
    const turnStarts: number[] = []
    child.stdin.on('data', (data: Buffer) => {
      for (const line of data.toString().trim().split('\n')) {
        const { id, method } = JSON.parse(line) as { id?: number; method: string }
        if (id === undefined) continue
        switch (method) {
          case 'thread/start':
            write(reply(id, { thread: { id: 'thread' } }))
            break
          case 'turn/start':
            turnStarts.push(id)
            write(reply(id, { turn: { id: 'turn' } }), delta('before', 'Before steer'),
              note('item/started', { item: { ...command, status: 'inProgress' } }))
            break
          case 'turn/steer':
            steers.push(id)
            break
          default:
            write(reply(id))
        }
      }
    })
    const turnRunner = createNodeCodexTurnRunner({
      binaryPath: bin, resolveProjectPath: () => dir, spawnFn: () => asSpawnChild(child), mcpMergeMode: 'host-action-only',
    })
    let rt: Awaited<ReturnType<typeof startNodeRuntime>> | undefined
    let client: Awaited<ReturnType<typeof connectAuthedRpc>> | undefined
    try {
      rt = await startNodeRuntime({ nodeHome, bindHost: '127.0.0.1', bindPort: 0, simulatedHarness: true, turnRunner })
      const live = await connectAuthedRpc(rt)
      client = live
      const { projectId } = await live.rpc('project.open', { path: dir }) as { projectId: string }
      const { sessionId } = await live.rpc('session.create', { projectId, harnessId: 'codex' }) as { sessionId: string }
      const lease = await live.rpc('session.acquireControl', { sessionId, ttlMs: 30_000 }) as { leaseId: string; generation: string }
      const frames: SessionStreamMessage['frame'][] = []
      live.onMessage(message => {
        if (message.type === 'stream' && message.subscriptionId === 'steer-feed') frames.push((message as unknown as SessionStreamMessage).frame)
      })
      await live.rpc('topic.subscribe', {
        subscriptionId: 'steer-feed', afterSequence: '0', topics: [{ kind: 'session', sessionId, environmentId: live.environmentId }],
      })
      const events = () => mapNodeSessionEvents(frames.flatMap(frame => frame.events), { sessionId, providerId: 'codex' })
      const textOutput = () => events().flatMap(event => event.type === 'content_delta' && event.delta.type === 'text'
        ? [[event.messageId, event.delta.text]]
        : [])

      await live.rpc('session.send', { sessionId, text: 'First prompt', clientMessageId: 'first', ...lease })
      await vi.waitFor(() => expect(textOutput()).toEqual([[expect.any(String), 'Before steer']]))
      const firstAssistant = textOutput()[0]![0]!
      await live.rpc('session.send', { sessionId, text: 'Steer prompt', clientMessageId: 'second', priority: 'next', ...lease })
      const steer = live.rpc('session.steer', { sessionId, clientMessageId: 'second', ...lease })
      await vi.waitFor(() => expect(steers).toHaveLength(1))
      // The reply and the very first continuation arrive in one read from app-server.
      write(reply(steers[0]!),
        delta('after', 'After steer'),
        note('item/completed', { item: { ...command, status: 'completed', aggregatedOutput: 'fixture\n', exitCode: 0 } }))
      await steer
      await vi.waitFor(() => expect(textOutput()).toHaveLength(2))
      const continuation = textOutput()[1]![0]!
      expect(continuation).not.toBe(firstAssistant)
      expect(turnStarts).toHaveLength(1)
      expect(events().flatMap(event => {
        if (event.type === 'message_complete') return [[event.type, event.messageId]]
        if (event.type === 'message_start' && event.message.id === continuation) return [[event.type, event.message.id]]
        if (event.type === 'user_message_appended' && event.message.id === 'second') return [[event.type, event.message.id]]
        return []
      })).toEqual([
        ['user_message_appended', 'second'],
        ['message_complete', firstAssistant],
        ['message_start', continuation],
      ])
      await vi.waitFor(() => expect(events().find(event => event.type === 'content_delta'
        && event.delta.type === 'tool_result' && event.delta.toolUseId === command.id)).toMatchObject({ messageId: firstAssistant }))

      live.close()
      write(completed)
      await vi.waitFor(() => expect(rt!.sessions.get(sessionId)?.status).toBe('idle'))
      await rt.stop()
      rt = await startNodeRuntime({ nodeHome, bindHost: '127.0.0.1', bindPort: 0, simulatedHarness: true })
      client = await connectAuthedRpc(rt, 'reconnected')
      const window = await client.rpc('session.transcriptWindow', { sessionId }) as TranscriptWindowResult
      const restored = applyWindowResult(null, window, EMPTY_WINDOW_LOOKUP).state.messages.map(materializeWindowMessage)
      expect(restored.map(message => [message.id, message.status, message.content.flatMap(block => block.type === 'text' ? [block.text] : [])]))
        .toEqual([
          ['first', 'complete', ['First prompt']],
          [firstAssistant, 'complete', ['Before steer']],
          ['second', 'complete', ['Steer prompt']],
          [continuation, 'complete', ['After steer']],
        ])
      expect(restored[1]?.content).toContainEqual(expect.objectContaining({ type: 'bash_result', toolUseId: command.id }))
      expect(rt.sessions.get(sessionId)?.transcript.map(({ id, text }) => [id, text])).toEqual([
        ['first', 'First prompt'], [firstAssistant, 'Before steer'], ['second', 'Steer prompt'], [continuation, 'After steer'],
      ])
    } finally {
      client?.close()
      if (!child.killed) write(completed)
      await rt?.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it.each(['steer', 'run'] as const)('turnKind=%s reuses an active connection and issues turn/steer', async turnKind => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-steer-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const child = createFakeChild()
    const lines: string[] = []
    child.stdin.on('data', (b: Buffer) => {
      for (const line of b.toString().split('\n')) if (line.trim()) lines.push(line.trim())
    })
    const spawnFn: CodexSpawnFn = vi.fn(() => asSpawnChild(child))

    const runner = createNodeCodexTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      spawnFn,
      allowSimulatedFallback: false,
    })

    // Start a long-running turn; leave it open until steer lands.
    const ac = new AbortController()
    const turnP = runner({
      session: session({ sessionId: 'steer-s' }),
      text: 'long run',
      turnKind: 'run',
      onDelta: () => {},
      signal: ac.signal,
    })

    await pump()
    const init = JSON.parse(lines.find((l) => l.includes('initialize'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: init.id, result: {} })}\n`)
    await pump()
    const thr = JSON.parse(lines.find((l) => l.includes('thread/start'))!)
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: thr.id, result: { thread: { id: 't-s' } } })}\n`,
    )
    await pump()
    const turn = JSON.parse(lines.find((l) => l.includes('turn/start'))!)
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: turn.id, result: { turn: { id: 'u-active' } } })}\n`,
    )
    await pump(50)
    expect(runner.listActiveRuntimes?.()).toEqual([
      expect.objectContaining({ sessionId: 'steer-s', busy: true }),
    ])

    // Async answers use run: the runner selects steer while the turn is live.
    const onInputAccepted = vi.fn()
    const beforeInput = vi.fn()
    const steerP = runner({
      session: session({ sessionId: 'steer-s', providerResume: 'thread:t-s' }),
      text: 'nudge',
      beforeInput,
      images: [PNG_ATTACHMENT],
      turnKind,
      onInputAccepted,
      onDelta: () => {},
      signal: new AbortController().signal,
    })
    await pump()
    expect(lines.some((l) => l.includes('turn/steer'))).toBe(true)
    const steerReq = JSON.parse(lines.find((l) => l.includes('turn/steer'))!)
    expect(steerReq.params.input[1]).toEqual({ type: 'localImage', path: expect.stringContaining('-shot.png') })
    expect(steerReq.params.expectedTurnId).toBe('u-active')
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: steerReq.id, result: {} })}\n`)
    const steerResult = await steerP
    expect(steerResult.skipAssistantTranscript).toBe(true)
    expect(onInputAccepted).toHaveBeenCalledOnce()
    expect(beforeInput).toHaveBeenCalledOnce()
    expect(beforeInput.mock.invocationCallOrder[0]).toBeLessThan(onInputAccepted.mock.invocationCallOrder[0])

    // Complete original turn
    child.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: { turn: { id: 'u-active', status: 'completed' } },
      })}\n`,
    )
    await turnP

    expect(spawnFn).toHaveBeenCalledTimes(1)
    expect(runner.listActiveRuntimes?.()).toEqual([
      expect.objectContaining({
        sessionId: 'steer-s',
        busy: false,
        lastActivityAt: expect.any(Number),
      }),
    ])
    await runner.disposeSession?.('steer-s')
    expect(runner.listActiveRuntimes?.()).toEqual([])
    rmSync(dir, { recursive: true, force: true })
  })

  it('previews conversation rewind and forks a legacy thread', async () => {
    const bare = createNodeCodexTurnRunner({
      resolveProjectPath: () => '/tmp', allowSimulatedFallback: false, binaryPath: null,
    })
    const emptyHost = {
      messages: [] as ChatMessage[], assertControl() {}, onEvent() {},
      onQuestion: async () => ({}), onPermission: async () => 'allow' as const,
    }
    const idle = session({ status: 'idle' })
    await expect(bare.callOperation!(idle, 'session.previewRewind', { checkpointId: 'user-1' }, emptyHost))
      .resolves.toEqual({ canRewind: true, supportsCodeOnly: false })
    await expect(bare.callOperation!(idle, 'session.rewind', { checkpointId: 'user-1', mode: 'files' }, emptyHost))
      .resolves.toEqual({ canRewind: false, supportsCodeOnly: false, error: 'rewindFiles not supported by Codex' })
    await expect(bare.callOperation!(session({ status: 'streaming' }), 'session.rewind', { checkpointId: 'user-1', mode: 'conversation' }, emptyHost))
      .resolves.toEqual({ canRewind: false, error: 'Cannot rewind an active Codex turn' })

    const dir = mkdtempSync(join(tmpdir(), 'cbr-rewind-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const child = createFakeChild()
    const lines: string[] = []
    child.stdin.on('data', (b: Buffer) => {
      for (const line of b.toString().split('\n')) if (line.trim()) lines.push(line.trim())
    })
    const runner = createNodeCodexTurnRunner({
      binaryPath: bin, resolveProjectPath: () => dir, spawnFn: () => asSpawnChild(child), allowSimulatedFallback: false,
    })
    const events: AgentEvent[] = []
    const turnP = runner({
      session: session({ status: 'idle' }), text: 'ping', clientMessageId: 'user-1', messageId: 'asst-1',
      onAgentEvent: (event) => events.push(event), onDelta: () => {}, signal: new AbortController().signal,
    })
    const reply = async (method: string, result: unknown) => {
      await pump()
      const line = lines.find((item) => item.includes(method))
      const parsed = JSON.parse(line!)
      child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result })}\n`)
    }
    await reply('initialize', {})
    await reply('thread/start', { thread: { id: 't-abc' } })
    await pump()
    expect(events).toContainEqual({
      type: 'checkpoint_captured', messageId: 'asst-1', userMessageId: 'user-1', checkpointId: 'user-1', resumePointId: 'user-1',
    })
    await reply('turn/start', { turn: { id: 'u1' } })
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: 'u1', status: 'completed' } } })}\n`)
    await turnP

    const onProviderResume = vi.fn()
    const messages: ChatMessage[] = [
      { id: 'user-1', role: 'user', status: 'complete', content: [], createdAt: '', providerId: 'codex', checkpointId: 'user-1' },
      { id: 'asst-1', role: 'assistant', status: 'complete', content: [], createdAt: '', providerId: 'codex', metadata: { codex: { turnId: 'u1', threadId: 't-abc', usage: null, items: [] } } },
    ]
    const pending = runner.callOperation!(session({ status: 'idle', providerResume: 'thread:t-abc' }), 'session.rewind', {
      checkpointId: 'user-1', mode: 'conversation',
    }, { ...emptyHost, messages, onProviderResume })
    await pump()
    const revert = JSON.parse(lines.find((line) => line.includes('thread/revert'))!)
    expect(revert.params).toEqual({ threadId: 't-abc', beforeTurnId: 'u1' })
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: revert.id, error: { message: 'thread/revert only supports paginated threads' } })}\n`)
    await pump()
    const fork = JSON.parse(lines.find((line) => line.includes('thread/fork'))!)
    expect(fork.params).toEqual({ threadId: 't-abc', beforeTurnId: 'u1' })
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: fork.id, result: { thread: { id: 'forked' } } })}\n`)
    await expect(pending).resolves.toEqual({ canRewind: true, supportsCodeOnly: false })
    expect(onProviderResume).toHaveBeenCalledWith('thread:forked')
    await runner.disposeAll?.()
    rmSync(dir, { recursive: true, force: true })
  })

  it('does not catch up while a turn is still streaming', async () => {
    const runner = createNodeCodexTurnRunner({
      resolveProjectPath: () => '/tmp', allowSimulatedFallback: false, binaryPath: null,
    })
    const host = {
      messages: [] as ChatMessage[], assertControl() {}, onEvent() {},
      onQuestion: async () => ({}), onPermission: async () => 'allow' as const,
    }
    await expect(runner.callOperation!(session({ providerResume: 'thread:t-1' }), 'session.catchUpPrompt', {}, host))
      .resolves.toEqual({ ok: true })
  })

  it('catch-up samples a finished thread this process did not watch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-catchup-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const child = createFakeChild()
    const lines: string[] = []
    child.stdin.on('data', (b: Buffer) => {
      for (const line of b.toString().split('\n')) if (line.trim()) lines.push(line.trim())
    })
    const runner = createNodeCodexTurnRunner({
      binaryPath: bin, resolveProjectPath: () => dir, spawnFn: () => asSpawnChild(child), allowSimulatedFallback: false,
    })
    const events: AgentEvent[] = []
    const host = {
      messages: [] as ChatMessage[], assertControl() {}, onEvent(event: AgentEvent) { events.push(event) },
      onQuestion: async () => ({}), onPermission: async () => 'allow' as const,
    }
    const answered = new Set<number>()
    const replyNext = async (method: string, result: unknown) => {
      await pump()
      const parsed = lines.map(line => JSON.parse(line)).find(line =>
        line.method === method && typeof line.id === 'number' && !answered.has(line.id))
      if (!parsed) throw new Error(`missing ${method}`)
      answered.add(parsed.id)
      child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result })}\n`)
      return parsed
    }
    const idle = session({ status: 'idle', providerResume: 'thread:t-1' })
    const first = runner.callOperation!(idle, 'session.catchUpPrompt', {}, host)
    await replyNext('initialize', {})
    await replyNext('thread/resume', { thread: { id: 't-1' }, collaborationMode: 'default' })
    await replyNext('thread/turns/list', { data: [{ id: 'turn-9', status: 'completed' }] })
    await expect(first).resolves.toEqual({ ok: true })
    await pump()
    const sample = lines.map(line => JSON.parse(line)).find(line => line.method === 'thread/sample')
    expect(sample?.params).toMatchObject({
      threadId: 't-1',
      expectedTurnId: 'turn-9',
      effort: 'low',
      disableMcp: true,
      responsesapiClientMetadata: { prediction_trigger: 'catch_up' },
    })
    expect(sample?.params).not.toHaveProperty('allowInProgressTurn')
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: sample.id, result: { text: '{"suggestion":"Continue the tests"}' } })}\n`)
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'prompt_suggestion', suggestion: 'Continue the tests' }))

    const second = runner.callOperation!(idle, 'session.catchUpPrompt', {}, host)
    await replyNext('thread/turns/list', { data: [{ id: 'turn-9', status: 'completed' }] })
    await expect(second).resolves.toEqual({ ok: true })
    await pump()
    expect(lines.map(line => JSON.parse(line)).filter(line => line.method === 'thread/sample')).toHaveLength(1)

    await runner.disposeAll?.()
    rmSync(dir, { recursive: true, force: true })
  })

  it('does not catch up a resumed plan thread', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-catchup-plan-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const child = createFakeChild()
    const lines: string[] = []
    child.stdin.on('data', (b: Buffer) => {
      for (const line of b.toString().split('\n')) if (line.trim()) lines.push(line.trim())
    })
    const runner = createNodeCodexTurnRunner({
      binaryPath: bin, resolveProjectPath: () => dir, spawnFn: () => asSpawnChild(child), allowSimulatedFallback: false,
    })
    const host = {
      messages: [] as ChatMessage[], assertControl() {}, onEvent() {},
      onQuestion: async () => ({}), onPermission: async () => 'allow' as const,
    }
    const pending = runner.callOperation!(session({ status: 'idle', providerResume: 'thread:t-plan' }), 'session.catchUpPrompt', {}, host)
    await pump()
    const init = JSON.parse(lines.find(line => line.includes('"initialize"'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: init.id, result: {} })}\n`)
    await pump()
    const resume = JSON.parse(lines.find(line => line.includes('thread/resume'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: resume.id, result: { thread: { id: 't-plan' }, collaborationMode: { mode: 'plan' } } })}\n`)
    await expect(pending).resolves.toEqual({ ok: true })
    expect(lines.some(line => line.includes('thread/turns/list') || line.includes('thread/sample'))).toBe(false)
    await runner.disposeAll?.()
    rmSync(dir, { recursive: true, force: true })
  })

  it('maps Codex mcpServerStatus/list failures and auth statuses accurately', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-mcp-status-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const child = createFakeChild()
    const lines: string[] = []
    child.stdin.on('data', (b: Buffer) => {
      for (const line of b.toString().split('\n')) if (line.trim()) lines.push(line.trim())
    })
    const runner = createNodeCodexTurnRunner({
      binaryPath: bin, resolveProjectPath: () => dir, spawnFn: () => asSpawnChild(child), allowSimulatedFallback: false,
    })
    const host = {
      messages: [] as ChatMessage[], assertControl() {}, onEvent() {},
      onQuestion: async () => ({}), onPermission: async () => 'allow' as const,
    }
    const pending = runner.callOperation!(session({ status: 'idle', providerResume: 'thread:t-mcp' }), 'session.catchUpPrompt', {}, host)
    await pump()
    const init = JSON.parse(lines.find(line => line.includes('"initialize"'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: init.id, result: {} })}\n`)
    await pump()
    const resume = JSON.parse(lines.find(line => line.includes('thread/resume'))!)
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: resume.id, result: { thread: { id: 't-mcp' }, collaborationMode: { mode: 'plan' } } })}\n`)
    await pending

    const ext = runner as unknown as { getMcpServerStatus?: (sid: string) => Promise<unknown> }
    const statusPromise = ext.getMcpServerStatus!('s1')
    await pump()
    const req = JSON.parse(lines.find(line => line.includes('mcpServerStatus/list'))!)
    child.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        data: [
          { name: 'ok', serverInfo: { name: 'ok' }, tools: { ping: {} }, authStatus: 'unsupported' },
          { name: 'oauth', serverInfo: null, authStatus: 'notLoggedIn' },
          { name: 'broken', serverInfo: null, tools: {}, toolsError: 'spawn ENOENT', authStatus: 'unsupported' },
        ],
      },
    })}\n`)
    await expect(statusPromise).resolves.toEqual([
      { name: 'ok', status: 'connected', tools: [{ name: 'ping' }] },
      { name: 'oauth', status: 'needs-auth', tools: [] },
      { name: 'broken', status: 'failed', error: 'spawn ENOENT', tools: [] },
    ])
    await runner.disposeAll?.()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('node Codex writer handoff', () => {
  /** App-servers that drain after SIGTERM, as Codex does; only SIGKILL ends them at once. */
  function drainingAppServers() {
    const children: Array<{ child: FakeChild; methods: string[]; signals: Array<string | number | undefined> }> = []
    const spawnFn: CodexSpawnFn = () => {
      const child = createFakeChild()
      const entry = { child, methods: [] as string[], signals: [] as Array<string | number | undefined> }
      children.push(entry)
      child.kill = (sig?: NodeJS.Signals | number) => {
        entry.signals.push(sig)
        if (sig === 'SIGKILL') {
          child.killed = true
          child.stdout.end()
          queueMicrotask(() => child.emit('exit', null, 'SIGKILL'))
        }
        return true
      }
      child.stdin.on('data', (b: Buffer) => {
        for (const line of b.toString().split('\n').filter(Boolean)) {
          const request = JSON.parse(line)
          if (request.id === undefined) continue
          entry.methods.push(request.method)
          const result = request.method.startsWith('thread/') ? { thread: { id: 'th-1' } }
            : request.method === 'turn/start' ? { turn: { id: 'turn-1' } } : {}
          child.stdout.write(`${JSON.stringify({ id: request.id, result })}\n`)
          if (request.method === 'turn/start') child.stdout.write(`${JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })}\n`)
        }
      })
      return asSpawnChild(child)
    }
    return { children, spawnFn }
  }

  async function runnerWithDrainingThread() {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-handoff-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const servers = drainingAppServers()
    const runner = createNodeCodexTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, spawnFn: servers.spawnFn, mcpMergeMode: 'host-action-only' })
    await runner({ session: session(), text: 'one', onDelta: () => {}, signal: new AbortController().signal })
    // Closing the session's app-server leaves it draining with the thread's writer lock.
    await runner.disposeSession!('s1')
    expect(servers.children[0]!.signals).toEqual(['SIGTERM'])
    const resumed = session({ providerResume: 'thread:th-1', transcript: [{ id: 'u1', role: 'user', text: 'one', createdAt: 1 }] })
    const cleanup = async () => {
      await runner.disposeAll!()
      for (const { child } of servers.children) child.kill('SIGKILL')
      rmSync(dir, { recursive: true, force: true })
    }
    return { runner, servers, resumed, cleanup }
  }

  const host = { messages: [], assertControl: () => {}, onEvent: () => {} } as unknown as Parameters<NonNullable<ReturnType<typeof createNodeCodexTurnRunner>['callOperation']>>[3]

  it('shows the wait on the resuming turn and lets the user force quit the old app-server', async () => {
    const { runner, servers, resumed, cleanup } = await runnerWithDrainingThread()
    try {
      const events: AgentEvent[] = []
      const turn = runner({ session: resumed, text: 'two', onDelta: () => {}, onAgentEvent: event => events.push(event), signal: new AbortController().signal })
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'runtime_handoff', waiting: true }), { timeout: 3000 })
      expect(servers.children[1]!.methods).not.toContain('thread/resume')

      await expect(runner.callOperation!(resumed, 'session.forceQuitPreviousRuntime', {}, host)).resolves.toEqual({ ok: true })
      expect(servers.children[0]!.signals).toEqual(['SIGTERM', 'SIGKILL'])
      await expect(turn).resolves.toMatchObject({ providerResume: 'thread:th-1' })
      expect(servers.children[1]!.methods).toContain('thread/resume')
      expect(events.filter(event => event.type === 'runtime_handoff')).toEqual([
        { type: 'runtime_handoff', waiting: true }, { type: 'runtime_handoff', waiting: false },
      ])
      await expect(runner.callOperation!(resumed, 'session.forceQuitPreviousRuntime', {}, host)).resolves.toEqual({ ok: false })
    } finally {
      await cleanup()
    }
  })

  it('serves Force Quit to a controller and answers false when the session waits on nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-force-quit-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const turnRunner = createProductionTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, spawnFn: drainingAppServers().spawnFn, allowSimulatedFallback: false })
    let rt: Awaited<ReturnType<typeof startNodeRuntime>> | undefined
    let client: Awaited<ReturnType<typeof connectAuthedRpc>> | undefined
    try {
      rt = await startNodeRuntime({ nodeHome: join(dir, 'node'), bindHost: '127.0.0.1', bindPort: 0, simulatedHarness: true, turnRunner })
      client = await connectAuthedRpc(rt)
      const descriptor = await client.rpc('environment.descriptor') as { capabilities: { methods: string[] } }
      expect(descriptor.capabilities.methods).toContain('session.forceQuitPreviousRuntime')
      const { projectId } = await client.rpc('project.open', { path: dir }) as { projectId: string }
      const { sessionId } = await client.rpc('session.create', { projectId, harnessId: 'codex' }) as { sessionId: string }
      const lease = await client.rpc('session.acquireControl', { sessionId, ttlMs: 30_000 }) as { leaseId: string; generation: string }
      await expect(client.rpc('session.forceQuitPreviousRuntime', { sessionId, ...lease })).resolves.toEqual({ ok: false })
    } finally {
      client?.close()
      await rt?.stop()
      await turnRunner.disposeAll?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('ends the turn on Stop while the old app-server still drains', async () => {
    const { runner, servers, resumed, cleanup } = await runnerWithDrainingThread()
    try {
      const events: AgentEvent[] = []
      const stop = new AbortController()
      const turn = runner({ session: resumed, text: 'two', onDelta: () => {}, onAgentEvent: event => events.push(event), signal: stop.signal })
      turn.catch(() => {})
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'runtime_handoff', waiting: true }), { timeout: 3000 })
      stop.abort()
      await expect(turn).rejects.toThrow('Codex request interrupted')
      expect(events.at(-1)).toEqual({ type: 'runtime_handoff', waiting: false })
      expect(servers.children[0]!.signals).toEqual(['SIGTERM'])
      expect(servers.children[1]!.methods).not.toContain('thread/resume')
    } finally {
      await cleanup()
    }
  })
})

describe('node Codex connection loss', () => {
  it('replaces a connection whose stdin broke instead of reusing it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-epipe-'))
    const bin = join(dir, 'codex')
    writeFileSync(bin, '#!/bin/sh\n')
    const children: FakeChild[] = []
    const spawnFn: CodexSpawnFn = () => {
      const child = createFakeChild()
      const broken = children.length === 0
      children.push(child)
      child.stdin.on('data', (b: Buffer) => {
        for (const line of b.toString().split('\n').filter(Boolean)) {
          const request = JSON.parse(line)
          if (request.id === undefined) continue
          if (broken && request.method === 'turn/start') {
            child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
            continue
          }
          const result = request.method.startsWith('thread/') ? { thread: { id: 'th-1' } }
            : request.method === 'turn/start' ? { turn: { id: 'turn-1' } } : {}
          child.stdout.write(`${JSON.stringify({ id: request.id, result })}\n`)
          if (request.method === 'turn/start') child.stdout.write(`${JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })}\n`)
        }
      })
      return asSpawnChild(child)
    }
    const runner = createNodeCodexTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, spawnFn, mcpMergeMode: 'host-action-only' })
    try {
      await expect(runner({ session: session(), text: 'one', onDelta: () => {}, signal: new AbortController().signal })).rejects.toThrow(/EPIPE/)
      await runner({ session: session({ providerResume: 'thread:th-1', transcript: [{ id: 'u1', role: 'user', text: 'one', createdAt: 1 }] }),
        text: 'two', onDelta: () => {}, signal: new AbortController().signal })
      expect(children).toHaveLength(2)
    } finally {
      await runner.disposeAll!()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
