import { describe, expect, it, vi } from 'vitest'
import {
  createNodeClaudeTurnRunner,
  formatClaudeSessionResume,
  isClaudeBinaryOverrideRunnable,
  parseClaudeSessionResume,
  resolveClaudeBinaryPath,
} from './claude-turn-runner'
import { createProductionTurnRunner } from './codex-turn-runner'
import type { NodeSessionRecord } from './session-runtime'
import { SessionRuntime, EventLog, createSqliteSessionStore } from '@superone/runtime/session'
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ClaudeQueryFn } from '@superone/claude'
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentEvent } from '@superone/shared/agent-types'
import { localProxyApiKey, shutdownAll as shutdownAllProxies } from '@superone/runtime/llm-proxy'
import { openNodeDatabase } from '../db/database'
import { ProviderStore } from '../provider/provider-store'

function session(over: Partial<NodeSessionRecord> = {}): NodeSessionRecord {
  return {
    sessionId: 's1',
    projectId: 'p1',
    harnessId: 'claude',
    providerId: 'claude',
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

/** Real-SDK-shaped mock: wait for each bridge user message, then emit. */
function bridgeQuery(
  respond: (user: SDKUserMessage, turnIndex: number) => Array<Record<string, unknown>>,
): ClaudeQueryFn {
  return (({ prompt }) =>
    (async function* () {
      let i = 0
      for await (const user of prompt as AsyncIterable<SDKUserMessage>) {
        for (const item of respond(user, i++)) {
          yield item as SDKMessage
        }
      }
    })()) as ClaudeQueryFn
}

function textOf(user: SDKUserMessage): string {
  const c = user.message?.content
  return typeof c === 'string' ? c : JSON.stringify(c)
}

function success(sessionId: string, text: string): Array<Record<string, unknown>> {
  return [
    {
      type: 'stream_event',
      session_id: sessionId,
      event: {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text },
      },
    },
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      session_id: sessionId,
      result: text,
    },
  ]
}

describe('claude resume helpers', () => {
  it('formats and parses claude-session providerResume', () => {
    expect(formatClaudeSessionResume('abc')).toBe('claude-session:abc')
    expect(parseClaudeSessionResume('claude-session:abc')).toBe('abc')
    expect(parseClaudeSessionResume('thread:xyz')).toBeNull()
    expect(parseClaudeSessionResume(null)).toBeNull()
  })
})

describe('createNodeClaudeTurnRunner', () => {
  it('waits for a retiring process before resuming the same transcript', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-node-drain-'))
    const binary = join(dir, 'claude')
    writeFileSync(binary, '#!/bin/sh\n')
    chmodSync(binary, 0o755)
    let finishExit!: () => void
    const exitGate = new Promise<void>(resolve => { finishExit = resolve })
    let exiting = false
    let opens = 0
    const queryFn: ClaudeQueryFn = ({ prompt }) => {
      const index = opens++
      return (async function* () {
        for await (const _user of prompt as AsyncIterable<SDKUserMessage>) yield* success('native', 'done') as SDKMessage[]
        if (index === 0) { exiting = true; await exitGate }
      })() as ReturnType<ClaudeQueryFn>
    }
    const runner = createNodeClaudeTurnRunner({ binaryPath: binary, resolveProjectPath: () => dir, homeDir: dir,
      queryFn, allowSimulatedFallback: false, mcpMergeMode: 'host-action-only' })
    try {
      const input = { session: session({ providerResume: 'claude-session:native' }), text: 'hi', signal: new AbortController().signal, onDelta: () => {} }
      await runner(input)
      const disposal = runner.disposeSession!('s1')
      await vi.waitFor(() => expect(exiting).toBe(true))
      const second = runner(input)
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(opens).toBe(1)
      finishExit()
      await Promise.all([disposal, second])
      expect(opens).toBe(2)
    } finally { finishExit(); await runner.disposeAll?.(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('delivers exit notices after the live entry is removed from the registry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-node-exit-'))
    const binary = join(dir, 'claude')
    writeFileSync(binary, '#!/bin/sh\n')
    chmodSync(binary, 0o755)
    const events: AgentEvent[] = []
    const queryFn: ClaudeQueryFn = ({ prompt }) => (async function* () {
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) yield* success('s', 'done') as SDKMessage[]
      yield { type: 'system', subtype: 'session_writes_lost', session_id: 's', uuid: 'exit', error_code: 'EDQUOT', lost: ['transcript'] } as unknown as SDKMessage
    })() as ReturnType<ClaudeQueryFn>
    const runner = createNodeClaudeTurnRunner({ binaryPath: binary, resolveProjectPath: () => dir, homeDir: dir,
      queryFn, allowSimulatedFallback: false, mcpMergeMode: 'host-action-only' })
    try {
      await runner({ session: session(), text: 'hi', signal: new AbortController().signal, onDelta: () => {}, onAmbientEvent: event => events.push(event) })
      await runner.disposeSession?.('s1')
      expect(events).toContainEqual(expect.objectContaining({ type: 'user_message_appended' }))
      expect(runner.listActiveRuntimes?.()).toEqual([])
    } finally { await runner.disposeAll?.(); rmSync(dir, { recursive: true, force: true }) }
  })

  it.each(['now', 'next'] as const)('routes %s steering into the existing Claude process and fences stale control', async priority => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-node-steer-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const seen: SDKUserMessage[] = []
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    const queryFn = vi.fn<ClaudeQueryFn>(({ prompt }) => (async function* () {
      const iterator = (prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]()
      seen.push((await iterator.next()).value!)
      const next = iterator.next().then(item => { seen.push(item.value!); return item.value! })
      await gate
      yield* success('s', 'first') as SDKMessage[]
      await next
      yield* success('s', 'second') as SDKMessage[]
      for await (const _user of { [Symbol.asyncIterator]: () => iterator }) { /* drain on close */ }
    })() as ReturnType<ClaudeQueryFn>)
    const runner = createProductionTurnRunner({ resolveProjectPath: () => dir, claudeBinaryPath: bin,
      claudeQueryFn: queryFn, allowSimulatedFallback: false, mcpMergeMode: 'host-action-only' })
    const base = { session: session(), onDelta: () => {}, signal: new AbortController().signal }
    const first = runner({ ...base, text: 'first', effort: 'high' })
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    // A revoked lease must neither submit the message nor dispose the current turn.
    await expect(runner({ ...base, text: 'stale', steerPriority: priority,
      beforeInput: () => { throw new Error('stale lease') } })).rejects.toThrow('stale lease')
    const accepted = vi.fn()
    const second = runner({ ...base, text: 'second', effort: 'low', model: 'other-model',
      steerPriority: priority, beforeInput: () => {}, onInputAccepted: accepted })
    try {
      await vi.waitFor(() => expect(seen).toHaveLength(2))
      expect(seen[1]).toMatchObject({ priority, message: { content: 'second' } })
      expect(queryFn).toHaveBeenCalledOnce()
      expect(accepted).toHaveBeenCalledOnce()
    } finally {
      finish()
      await Promise.allSettled([first, second])
      await runner.disposeAll?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reuses the process when concurrent host sends finish asynchronous preparation together', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-concurrent-prepare-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const queryFn = vi.fn(bridgeQuery(() => success('s', 'ok')))
    const runner = createNodeClaudeTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir,
      queryFn, allowSimulatedFallback: false, mcpMergeMode: 'host-action-only' })
    const base = { session: session(), onDelta: () => {}, signal: new AbortController().signal }
    try {
      await Promise.all([runner({ ...base, text: 'first' }), runner({ ...base, text: 'host wake', source: 'task-notification' })])
      expect(queryFn).toHaveBeenCalledOnce()
    } finally { await runner.disposeAll?.(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('resolves binary from explicit path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, 'x')
    chmodSync(bin, 0o755)
    expect(resolveClaudeBinaryPath({ binaryPath: bin })).toBe(bin)
    rmSync(dir, { recursive: true, force: true })
  })

  it('falls back to simulated when allowSimulatedFallback and no binary', async () => {
    const runner = createNodeClaudeTurnRunner({
      resolveProjectPath: () => '/tmp',
      allowSimulatedFallback: true,
      binaryPath: null,
      skipSdkBinary: true,
    })
    const result = await runner({
      session: session(),
      text: 'hi',
      onDelta: () => {},
      signal: new AbortController().signal,
    })
    expect(result.finalText).toContain('claude')
  })

  it('fail-closed without binary when simulated fallback is disabled', async () => {
    const runner = createNodeClaudeTurnRunner({
      resolveProjectPath: () => '/tmp',
      allowSimulatedFallback: false,
      binaryPath: null,
      skipSdkBinary: true,
    })
    await expect(
      runner({
        session: session(),
        text: 'hi',
        onDelta: () => {},
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/Claude Agent SDK binary not available/)
  })

  it('uses Agent SDK bundled binary when no explicit path (not print-mode PATH claude)', async () => {
    const prev = process.env.SUPERONE_CLAUDE_BINARY
    delete process.env.SUPERONE_CLAUDE_BINARY
    try {
      const path = resolveClaudeBinaryPath({ binaryPath: null })
      if (path) {
        expect(path).toMatch(/claude-agent-sdk/)
        expect(isClaudeBinaryOverrideRunnable()).toBe(true)
      }
    } finally {
      if (prev === undefined) delete process.env.SUPERONE_CLAUDE_BINARY
      else process.env.SUPERONE_CLAUDE_BINARY = prev
    }
  })

  it('drives a mock SDK stream and stores claude-session resume via onEvent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude2-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const queryFn = vi.fn(bridgeQuery(() => success('sess-99', 'ok')))

    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
    })

    const deltas: string[] = []
    const events: Array<{ kind: string; delta?: string }> = []
    const result = await runner({
      session: session(),
      text: 'ping',
      onDelta: (d) => deltas.push(d),
      onEvent: (e) => events.push(e as { kind: string; delta?: string }),
      signal: new AbortController().signal,
    })

    expect(result.finalText).toBe('ok')
    expect(result.providerResume).toBe('claude-session:sess-99')
    expect(deltas).toEqual([])
    expect(events.some((e) => e.kind === 'text' && e.delta === 'ok')).toBe(true)

    rmSync(dir, { recursive: true, force: true })
  })

  it.each(['interrupt', 'restart'] as const)('persists the first SDK session before result and resumes it after %s', async (stop) => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-resume-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    const queryFn = vi.fn<ClaudeQueryFn>(({ prompt, options }) => (async function* () {
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
        yield { type: 'system', subtype: 'init', session_id: 'original-sdk-session', tools: [], mcp_servers: [] } as unknown as SDKMessage
        // No turn result before shutdown, like an update during the first turn.
        await new Promise<void>(resolve => options!.abortController!.signal.addEventListener('abort', () => resolve(), { once: true }))
        return
      }
    })() as ReturnType<ClaudeQueryFn>)
    const makeRunner = (query: ClaudeQueryFn) => createNodeClaudeTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, queryFn: query, mcpMergeMode: 'host-action-only' })
    const runner = makeRunner(queryFn)
    const resumedQuery = vi.fn(bridgeQuery(() => success('original-sdk-session', 'done')))
    const resumedRunner = makeRunner(resumedQuery)
    let db = openNodeDatabase(join(dir, 'state.sqlite'))
    const boot = (turnRunner: typeof runner) => new SessionRuntime(createSqliteSessionStore(db), new EventLog(db, 'env'), { assertValid: () => {} }, 'env', turnRunner, { runtimeReaperIntervalMs: 0 })
    let runtime = boot(runner)
    const client = { clientSessionId: 'client' }
    const lease = { leaseId: 'l', generation: '1' }
    try {
      const sessionId = runtime.create({ projectId: 'p', harnessId: 'claude' }).sessionId
      await runtime.send({ sessionId, text: 'original task', client, ...lease })
      await vi.waitFor(() => expect(queryFn).toHaveBeenCalledOnce())
      await vi.waitFor(() => expect(createSqliteSessionStore(db).loadAll()[0]?.providerResume).toBe('claude-session:original-sdk-session'))
      expect(runtime.get(sessionId)?.status).toBe('streaming')
      if (stop === 'restart') await db.backup(join(dir, 'restart.sqlite'))
      runtime.interrupt(sessionId, client, lease.leaseId, lease.generation)
      await runner.disposeAll!()
      await runtime.dispose()
      db.close()
      db = openNodeDatabase(join(dir, stop === 'restart' ? 'restart.sqlite' : 'state.sqlite'))
      runtime = boot(resumedRunner)
      expect(runtime.get(sessionId)?.status).toBe('interrupted')
      await runtime.send({ sessionId, text: 'continue', client, ...lease })
      await vi.waitFor(() => expect(runtime.get(sessionId)?.status).toBe('idle'))
      expect(resumedQuery.mock.calls[0][0].options?.resume).toBe('original-sdk-session')
      expect(runtime.get(sessionId)?.transcript.map(row => row.text)).toEqual(['original task', 'continue', 'done'])
    } finally {
      await runner.disposeAll!()
      await resumedRunner.disposeAll!()
      await runtime.dispose()
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([null, 'claude-session:', 'invalid-token'])('refuses to replace prior history when the Claude resume ID is missing (%s)', async (providerResume) => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-missing-resume-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, 'x')
    const queryFn = vi.fn(bridgeQuery(() => success('blank', 'done')))
    const runner = createNodeClaudeTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, queryFn })
    try {
      await expect(runner({ session: session({ providerResume, transcript: [{ id: 'old', role: 'user', text: 'original task', createdAt: 1 }] }), text: 'continue', onDelta: () => {}, signal: new AbortController().signal })).rejects.toThrow(/missing.*resume|resume.*missing/i)
      expect(queryFn).not.toHaveBeenCalled()
    } finally {
      await runner.disposeAll!()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('forwards background notification output after the user turn settles', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-ambient-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const queryFn: ClaudeQueryFn = ({ prompt }) => (async function* () {
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
        yield* success('s', 'started') as SDKMessage[]
        yield { type: 'stream_event', session_id: 's', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'background report' } } } as SDKMessage
        yield { type: 'result', subtype: 'success', is_error: false, session_id: 's', result: 'background report' } as SDKMessage
      }
    })() as ReturnType<ClaudeQueryFn>
    const runner = createNodeClaudeTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, queryFn, allowSimulatedFallback: false })
    const ambientEvents: AgentEvent[] = []
    await runner({
      session: session(), text: 'Start work', onDelta: () => {}, onAmbientEvent: (event) => ambientEvents.push(event), signal: new AbortController().signal,
    })
    await vi.waitFor(() => expect(ambientEvents.some((event) => event.type === 'message_complete')).toBe(true))
    expect(ambientEvents).toContainEqual(expect.objectContaining({ type: 'content_delta', delta: expect.objectContaining({ text: 'background report' }) }))
    await runner.disposeAll?.()
    rmSync(dir, { recursive: true, force: true })
  })

  it('routes a self-woken turn question to the ambient host and withdraws it on dispose', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-ambient-question-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    let ask: Promise<unknown> | undefined
    const queryFn: ClaudeQueryFn = ({ prompt, options }) => (async function* () {
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
        yield* success('s', 'started') as SDKMessage[]
        yield { type: 'stream_event', session_id: 's', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'woke up' } } } as SDKMessage
        ask = options!.canUseTool!('AskUserQuestion', { questions: [] },
          { signal: new AbortController().signal, toolUseID: 'q-ambient' } as Parameters<NonNullable<Options['canUseTool']>>[2])
        await ask.catch(() => undefined)
      }
    })() as ReturnType<ClaudeQueryFn>
    const runner = createNodeClaudeTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, queryFn, allowSimulatedFallback: false })
    let questionSignal: AbortSignal | undefined
    // Runtime-shaped waiter: no deadline, settled by its signal.
    const onQuestion = vi.fn((_interaction: unknown, signal: AbortSignal) => {
      questionSignal = signal
      return new Promise<unknown>((resolve) => signal.addEventListener('abort', () => resolve({}), { once: true }))
    })
    const reject = () => Promise.reject(new Error('unused'))
    await runner({
      session: session(), text: 'Start work', onDelta: () => {}, signal: new AbortController().signal,
      onQuestion: () => Promise.reject(new Error('settled turn must not answer')),
      ambientInteractions: { onQuestion, onPermission: reject, onPlan: reject, onElicitation: reject },
    })
    await vi.waitFor(() => expect(onQuestion).toHaveBeenCalledTimes(1))
    expect(onQuestion).toHaveBeenCalledWith(expect.objectContaining({ kind: 'question', toolUseId: 'q-ambient' }), expect.any(AbortSignal))
    let settled = 0
    void ask!.then(() => { settled++ }, () => { settled++ })
    expect(questionSignal?.aborted).toBe(false)

    await runner.disposeSession?.('s1')
    expect(questionSignal?.aborted).toBe(true)
    await vi.waitFor(() => expect(settled).toBe(1))
    await expect(ask).resolves.toMatchObject({ behavior: 'allow' })
    rmSync(dir, { recursive: true, force: true })
  })

  it('parks an MCP URL elicitation on the runtime and answers with its decision', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-elicit-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    let answer: unknown
    const queryFn: ClaudeQueryFn = ({ prompt, options }) => (async function* () {
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
        answer = await options?.onElicitation?.(
          { serverName: 'github', message: 'Sign in to GitHub', mode: 'url', url: 'https://github.com/login/device', elicitationId: 'el-1' },
          { signal: new AbortController().signal, requestId: 'r1' },
        )
        yield* success('s', 'ok') as SDKMessage[]
      }
    })() as ReturnType<ClaudeQueryFn>
    const runner = createNodeClaudeTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, queryFn, allowSimulatedFallback: false })
    const onElicitation = vi.fn(async () => ({ action: 'accept' as const, content: null, _meta: null }))
    await runner({ session: session(), text: 'Sign in', onDelta: () => {}, onElicitation, signal: new AbortController().signal })
    expect(onElicitation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'permission',
      requestKind: 'mcp_elicitation',
      serverName: 'github',
      elicitationUrl: 'https://github.com/login/device',
      elicitationId: 'el-1',
      elicitationAcceptOnOpen: true,
    }), expect.any(AbortSignal))
    expect(answer).toEqual({ action: 'accept' })
    await runner.disposeAll?.()
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps the SDK runtime busy while a background task is still running', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-background-busy-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    let finish: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { finish = resolve })
    const queryFn: ClaudeQueryFn = ({ prompt }) => (async function* () {
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
        yield { type: 'system', subtype: 'task_started', task_id: 'task-1', session_id: 's' } as SDKMessage
        yield* success('s', 'started') as SDKMessage[]
        await gate
        yield { type: 'system', subtype: 'task_notification', task_id: 'task-1', status: 'completed', session_id: 's' } as SDKMessage
      }
    })() as ReturnType<ClaudeQueryFn>
    const runner = createNodeClaudeTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, queryFn, allowSimulatedFallback: false })
    const ambientEvents: AgentEvent[] = []
    await runner({ session: session(), text: 'Start work', onDelta: () => {}, onAmbientEvent: (event) => ambientEvents.push(event), signal: new AbortController().signal })
    expect(runner.listActiveRuntimes?.()[0]?.busy).toBe(true)
    finish?.()
    await vi.waitFor(() => expect(runner.listActiveRuntimes?.()[0]?.busy).toBe(false))
    expect(ambientEvents).toContainEqual(expect.objectContaining({ type: 'task_notification', taskId: 'task-1' }))
    await runner.disposeAll?.()
    rmSync(dir, { recursive: true, force: true })
  })

  it('prefers the lossless AgentEvent core when the runtime provides it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-agent-events-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const queryFn = vi.fn(
      bridgeQuery(() => [
        {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'thinking_delta', thinking: 'reason' },
          },
        },
        { type: 'system', subtype: 'task_started', task_id: 'bg1', description: 'work' },
        { type: 'prompt_suggestion', suggestion: 'next' },
        { type: 'result', subtype: 'success', session_id: 'sess-rich', result: 'done' },
      ]),
    )
    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
    })
    const agentEvents: AgentEvent[] = []
    const structuredEvents: unknown[] = []
    const deltas: string[] = []

    await runner({
      session: session(),
      messageId: 'assistant-1',
      text: 'ping',
      onAgentEvent: (event) => agentEvents.push(event),
      onEvent: (event) => structuredEvents.push(event),
      onDelta: (delta) => deltas.push(delta),
      signal: new AbortController().signal,
    })

    expect(agentEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'content_delta',
          messageId: 'assistant-1',
          delta: expect.objectContaining({ type: 'thinking' }),
        }),
        expect.objectContaining({ type: 'task_started', taskId: 'bg1' }),
        expect.objectContaining({ type: 'prompt_suggestion', suggestion: 'next' }),
        expect.objectContaining({ type: 'message_complete', messageId: 'assistant-1' }),
      ]),
    )
    expect(structuredEvents).toEqual([])
    expect(deltas).toEqual([])
    rmSync(dir, { recursive: true, force: true })
  })

  it('forwards turn model to SDK options', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-model-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const queryFn = vi.fn(bridgeQuery(() => success('m1', 'ok')))

    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
    })

    await runner({
      session: session(),
      text: 'ping',
      model: 'claude-sonnet-4-5',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    expect(queryFn).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ model: 'claude-sonnet-4-5' }),
      }),
    )
    rmSync(dir, { recursive: true, force: true })
  })

  it('picks loopback proxy base URL for openai-chat credentials', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-proxy-'))
    const bin = join(dir, 'claude')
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
    providers.setBinding({ consumer: 'chat:claude', credentialId: cred.id })

    const queryFn = vi.fn(bridgeQuery(() => success('proxy-sess', 'ok')))
    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      providers,
      experimentalClaudeOpenAiChatEnabled: () => true,
      allowSimulatedFallback: false,
    })

    try {
      await runner({
        session: session(),
        text: 'ping',
        onDelta: () => {},
        signal: new AbortController().signal,
      })

      expect(queryFn).toHaveBeenCalled()
      const call = queryFn.mock.calls[0]![0] as { options?: Options }
      const env = call.options?.env as Record<string, string> | undefined
      expect(env?.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      expect(env?.ANTHROPIC_API_KEY).toBe(localProxyApiKey())
    } finally {
      await runner.disposeAll?.()
      await shutdownAllProxies()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('threads sandboxMode into ClaudeLiveSession / SDK options', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-sandbox-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const queryFn = vi.fn(bridgeQuery(() => success('sb1', 'ok')))

    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
    })

    await runner({
      session: session(),
      text: 'ping',
      sandboxMode: 'auto',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    expect(queryFn).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          sandbox: {
            enabled: true,
            autoAllowBashIfSandboxed: true,
            failIfUnavailable: false,
          },
        }),
      }),
    )
    rmSync(dir, { recursive: true, force: true })
  })

  it('passes Host Action SDK MCP into options.mcpServers and keeps it for live session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-mcp-'))
    const home = mkdtempSync(join(tmpdir(), 'cbr-claude-mcp-home-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const queryFn = vi.fn(bridgeQuery(() => success('m1', 'ok')))

    const dispose = vi.fn(async () => {})
    const sdkInstance = { type: 'sdk', name: 'superone', instance: { id: 'mcp-1' } }
    let createCount = 0

    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
      // Isolate from developer ~/.claude.json so merge only sees host-action.
      homeDir: home,
      createHostActionClaudeMcp: (sessionId) => {
        expect(sessionId).toBe('node-sid-42')
        createCount++
        return {
          mcpServers: { superone: sdkInstance as never },
          dispose,
        }
      },
    })

    await runner({
      session: session({ sessionId: 'node-sid-42' }),
      text: 'snap',
      onDelta: () => {},
      signal: new AbortController().signal,
    })
    // Second turn reuses the long-lived live session + same Host Action MCP.
    await runner({
      session: session({ sessionId: 'node-sid-42' }),
      text: 'again',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    expect(createCount).toBe(1)
    expect(queryFn).toHaveBeenCalledTimes(1)
    const call = queryFn.mock.calls[0]?.[0] as {
      options?: { mcpServers?: unknown; strictMcpConfig?: boolean }
    }
    expect(call?.options?.mcpServers).toEqual({ superone: sdkInstance })
    expect(call?.options?.strictMcpConfig).toBe(true)
    // Dispose only when live process is torn down — not after each turn.
    expect(dispose).not.toHaveBeenCalled()

    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('merges enabled project MCP into options.mcpServers with host-action superone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-mcp-merge-'))
    const home = mkdtempSync(join(tmpdir(), 'cbr-claude-mcp-home-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    writeFileSync(
      join(dir, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          github: { type: 'http', url: 'https://mcp.github.com' },
        },
      }),
    )

    const queryFn = vi.fn(bridgeQuery(() => success('m-merge', 'ok')))
    const sdkInstance = { type: 'sdk', name: 'superone', instance: { id: 'mcp-merge' } }

    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
      homeDir: home,
      createHostActionClaudeMcp: () => ({
        mcpServers: { superone: sdkInstance as never },
        dispose: async () => {},
      }),
    })

    await runner({
      session: session({ sessionId: 'merge-sid' }),
      text: 'use mcp',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    const call = queryFn.mock.calls[0]?.[0] as {
      options?: { mcpServers?: Record<string, unknown>; strictMcpConfig?: boolean }
    }
    expect(call?.options?.strictMcpConfig).toBe(true)
    expect(call?.options?.mcpServers?.superone).toEqual(sdkInstance)
    expect(call?.options?.mcpServers?.github).toEqual({
      type: 'http',
      url: 'https://mcp.github.com',
    })

    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('host-action-only mode skips disk MCP merge', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-mcp-hao-'))
    const home = mkdtempSync(join(tmpdir(), 'cbr-claude-mcp-hao-home-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    writeFileSync(
      join(dir, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          github: { type: 'http', url: 'https://mcp.github.com' },
        },
      }),
    )

    const queryFn = vi.fn(bridgeQuery(() => success('m-hao', 'ok')))
    const sdkInstance = { type: 'sdk', name: 'superone', instance: {} }

    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
      homeDir: home,
      mcpMergeMode: 'host-action-only',
      createHostActionClaudeMcp: () => ({
        mcpServers: { superone: sdkInstance as never },
        dispose: async () => {},
      }),
    })

    await runner({
      session: session({ sessionId: 'hao-sid' }),
      text: 'no merge',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    const call = queryFn.mock.calls[0]?.[0] as {
      options?: { mcpServers?: Record<string, unknown> }
    }
    expect(call?.options?.mcpServers).toEqual({ superone: sdkInstance })
    expect(call?.options?.mcpServers?.github).toBeUndefined()

    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('opens live session with resume from providerResume on first turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude3-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const queryFn = vi.fn(bridgeQuery(() => success('prior-42', 'cont')))

    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
    })

    const result = await runner({
      session: session({ providerResume: 'claude-session:prior-42' }),
      text: 'continue',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    const call = (queryFn as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
      options?: Options
    }
    expect(call.options?.resume).toBe('prior-42')
    expect(result.providerResume).toBe('claude-session:prior-42')
    rmSync(dir, { recursive: true, force: true })
  })

  it('disposeSession tears down long-lived live + host-action MCP', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-dispose-'))
    const home = mkdtempSync(join(tmpdir(), 'cbr-claude-dispose-home-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const dispose = vi.fn(async () => {})
    const queryFn = vi.fn(bridgeQuery(() => success('live-d', 'ok')))
    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
      homeDir: home,
      createHostActionClaudeMcp: () => ({
        mcpServers: { superone: { type: 'sdk', name: 'superone', instance: {} } as never },
        dispose,
      }),
    })

    await runner({
      session: session({ sessionId: 'dispose-s' }),
      text: 'hi',
      onDelta: () => {},
      signal: new AbortController().signal,
    })
    expect(dispose).not.toHaveBeenCalled()
    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(runner.listActiveRuntimes?.()).toEqual([
      expect.objectContaining({
        sessionId: 'dispose-s',
        busy: false,
        lastActivityAt: expect.any(Number),
      }),
    ])

    await runner.disposeSession?.('dispose-s')
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(runner.listActiveRuntimes?.()).toEqual([])

    // Next turn reopens a fresh live process.
    await runner({
      session: session({ sessionId: 'dispose-s' }),
      text: 'again',
      onDelta: () => {},
      signal: new AbortController().signal,
    })
    expect(queryFn).toHaveBeenCalledTimes(2)

    await runner.disposeAll?.()
    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('tells views the mod surface is gone when the process is disposed or restarted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-mods-'))
    const extra = mkdtempSync(join(tmpdir(), 'cbr-claude-mods-extra-'))
    const home = mkdtempSync(join(tmpdir(), 'cbr-claude-mods-home-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const base = bridgeQuery(() => success('live-m', 'ok'))
    // A query that serves remote surfaces, so each process gets a mod surface.
    const queryFn = ((args: Parameters<ClaudeQueryFn>[0]) => Object.assign(base(args), {
      mcpServerStatus: async () => [],
      initializationResult: async () => ({ capabilities: ['ui_surface_v1'] }),
      request: async () => ({}),
      setUiHost: () => {},
    })) as unknown as ClaudeQueryFn
    const runner = createNodeClaudeTurnRunner({ binaryPath: bin, resolveProjectPath: () => dir, queryFn, allowSimulatedFallback: false, homeDir: home })
    const states: boolean[] = []
    const turn = (additionalDirectories?: string[]) => runner({
      session: session({ sessionId: 'mods-s' }),
      text: 'hi',
      onDelta: () => {},
      onAmbientEvent: (event: AgentEvent) => { if (event.type === 'mod_ui_state') states.push(event.available) },
      signal: new AbortController().signal,
      additionalDirectories,
    })

    await turn()
    await vi.waitFor(() => expect(states).toEqual([true]))
    // A changed directory set restarts the process.
    await turn([extra])
    await vi.waitFor(() => expect(states).toEqual([true, false, true]))
    await runner.disposeSession?.('mods-s')
    expect(states).toEqual([true, false, true, false])

    rmSync(dir, { recursive: true, force: true })
    rmSync(extra, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('mid-turn inject reuses one SDK query and marks priority next on the second user message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-inject-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const seen: Array<{ text: string; priority?: string }> = []
    let releaseFirst: (() => void) | null = null
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const queryFn = vi.fn((({ prompt }) =>
      (async function* () {
        let i = 0
        for await (const user of prompt as AsyncIterable<SDKUserMessage>) {
          const text = textOf(user)
          const priority =
            typeof (user as { priority?: string }).priority === 'string'
              ? (user as { priority?: string }).priority
              : undefined
          seen.push({ text, priority })
          if (i === 0) {
            yield {
              type: 'stream_event',
              session_id: 'live-1',
              event: {
                type: 'content_block_delta',
                delta: { type: 'text_delta', text: 'one' },
              },
            } as SDKMessage
            await firstGate
            yield {
              type: 'result',
              subtype: 'success',
              is_error: false,
              session_id: 'live-1',
              result: 'one',
            } as SDKMessage
          } else {
            for (const item of success('live-1', 'two')) yield item as SDKMessage
          }
          i++
        }
      })()) as ClaudeQueryFn)

    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
    })

    const firstP = runner({
      session: session({ sessionId: 'inject-s' }),
      text: 'first',
      onDelta: () => {},
      signal: new AbortController().signal,
    })
    await new Promise((r) => setTimeout(r, 30))
    const secondP = runner({
      session: session({ sessionId: 'inject-s' }),
      text: 'second',
      onDelta: () => {},
      signal: new AbortController().signal,
    })
    releaseFirst!()
    const [a, b] = await Promise.all([firstP, secondP])

    expect(a.finalText).toBe('one')
    expect(b.finalText).toBe('two')
    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([
      { text: 'first', priority: undefined },
      { text: 'second', priority: 'next' },
    ])

    rmSync(dir, { recursive: true, force: true })
  })

  it('prefers Agent SDK bundle over SUPERONE_CLAUDE_BINARY when both exist', () => {
    const prev = process.env.SUPERONE_CLAUDE_BINARY
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude4-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, 'x')
    chmodSync(bin, 0o755)
    process.env.SUPERONE_CLAUDE_BINARY = bin
    const resolved = resolveClaudeBinaryPath({})
    if (resolved && resolved.includes('claude-agent-sdk')) {
      expect(resolved).not.toBe(bin)
    } else {
      expect(resolved).toBe(bin)
    }
    process.env.SUPERONE_CLAUDE_BINARY = '/nope'
    const fallback = resolveClaudeBinaryPath({ skipSdkBinary: true })
    expect(fallback).toBeNull()
    if (prev === undefined) delete process.env.SUPERONE_CLAUDE_BINARY
    else process.env.SUPERONE_CLAUDE_BINARY = prev
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('createProductionTurnRunner multi-dispatch', () => {
  it('routes interruptSession to Claude and replaces a process that never settles a self-woken turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'prod-claude-interrupt-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    // A bare stream has no control channel, so the interrupt cannot be acked.
    const claudeQueryFn: ClaudeQueryFn = ({ prompt }) => (async function* () {
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
        yield* success('s', 'started') as SDKMessage[]
        yield { type: 'stream_event', session_id: 's', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'woke up' } } } as SDKMessage
        await new Promise(() => {})
      }
    })() as ReturnType<ClaudeQueryFn>
    const runner = createProductionTurnRunner({ resolveProjectPath: () => dir, claudeBinaryPath: bin, claudeQueryFn, allowSimulatedFallback: false })
    const ambientEvents: AgentEvent[] = []
    await runner({ session: session(), text: 'Start work', onDelta: () => {}, onAmbientEvent: (event) => ambientEvents.push(event), signal: new AbortController().signal })
    await vi.waitFor(() => expect(runner.listActiveRuntimes?.()[0]?.busy).toBe(true))

    await runner.interruptSession?.('s1')
    expect(ambientEvents.filter((event) => event.type === 'message_interrupted')).toHaveLength(1)
    expect(runner.listActiveRuntimes?.()).toEqual([])
    rmSync(dir, { recursive: true, force: true })
  })

  it('routes claude harness to Claude Agent SDK runner', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'prod-claude-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const claudeQueryFn = vi.fn(bridgeQuery(() => success('m1', 'hello')))

    const runner = createProductionTurnRunner({
      resolveProjectPath: () => dir,
      claudeBinaryPath: bin,
      claudeQueryFn,
      allowSimulatedFallback: false,
    })

    const result = await runner({
      session: session({ harnessId: 'claude' }),
      text: 'hi',
      onDelta: () => {},
      signal: new AbortController().signal,
    })

    expect(result.finalText).toBe('hello')
    expect(result.providerResume).toBe('claude-session:m1')
    expect(claudeQueryFn).toHaveBeenCalled()
    expect(runner.listActiveRuntimes?.()).toEqual([
      expect.objectContaining({ sessionId: 's1', busy: false }),
    ])
    await runner.disposeAll?.()
    expect(runner.listActiveRuntimes?.()).toEqual([])
    rmSync(dir, { recursive: true, force: true })
  })

  it('routes non-codex/claude to simulated only when fallback allowed', async () => {
    const runner = createProductionTurnRunner({
      resolveProjectPath: () => '/tmp',
      allowSimulatedFallback: true,
    })
    const result = await runner({
      session: session({ harnessId: 'opencode' }),
      text: 'x',
      onDelta: () => {},
      signal: new AbortController().signal,
    })
    expect(result.finalText.length).toBeGreaterThan(0)

    const closed = createProductionTurnRunner({
      resolveProjectPath: () => '/tmp',
      allowSimulatedFallback: false,
    })
    await expect(
      closed({
        session: session({ harnessId: 'opencode' }),
        text: 'x',
        onDelta: () => {},
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/not available|not implemented/)
  })
  it('keeps a root node runnable by relaxing bypassPermissions for the turn', async () => {
    // Reproduces the node failure: Claude Code exits during spawn under uid 0
    // when the turn would skip permission prompts, so no turn ever streamed.
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-root-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const queryFn = vi.fn(bridgeQuery(() => success('root-sess', 'ok')))
    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
      getuid: () => 0,
    })

    const agentEvents: AgentEvent[] = []
    try {
      const result = await runner({
        session: session(),
        text: 'ping',
        permissionMode: 'bypassPermissions',
        onDelta: () => {},
        onAgentEvent: (e) => agentEvents.push(e),
        signal: new AbortController().signal,
      })
      expect(result.finalText).toBe('ok')

      const call = queryFn.mock.calls[0]![0] as { options?: Options }
      expect(call.options?.permissionMode).toBe('acceptEdits')
      expect(call.options?.allowDangerouslySkipPermissions).toBe(false)

      // The desktop selector still says "bypass"; tell it what actually ran.
      expect(agentEvents).toContainEqual(
        expect.objectContaining({
          type: 'agent_setting_change',
          patch: expect.objectContaining({ permissionMode: 'acceptEdits' }),
        }),
      )
    } finally {
      await runner.disposeAll?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('leaves bypassPermissions alone off root', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-nonroot-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const queryFn = vi.fn(bridgeQuery(() => success('nonroot-sess', 'ok')))
    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: () => dir,
      queryFn,
      allowSimulatedFallback: false,
      getuid: () => 501,
    })

    const agentEvents: AgentEvent[] = []
    try {
      await runner({
        session: session(),
        text: 'ping',
        permissionMode: 'bypassPermissions',
        onDelta: () => {},
        onAgentEvent: (e) => agentEvents.push(e),
        signal: new AbortController().signal,
      })
      const call = queryFn.mock.calls[0]![0] as { options?: Options }
      expect(call.options?.permissionMode).toBe('bypassPermissions')
      expect(
        agentEvents.some((e) => e.type === 'agent_setting_change'),
      ).toBe(false)
    } finally {
      await runner.disposeAll?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rewinds Claude files through the live query and leaves conversation to the transcript', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-rewind-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const rewindFiles = vi.fn(async () => ({ canRewind: true, filesChanged: ['a.ts'], insertions: 1, deletions: 0 }))
    const base = bridgeQuery(() => success('live-rw', 'ok'))
    const queryFn = ((args: Parameters<ClaudeQueryFn>[0]) => Object.assign(base(args), {
      mcpServerStatus: async () => [],
      rewindFiles,
    })) as unknown as ClaudeQueryFn
    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin, resolveProjectPath: () => dir, queryFn, allowSimulatedFallback: false,
    })
    const host = {
      messages: [],
      assertControl() {},
      onEvent() {},
      onQuestion: async () => ({}),
      onPermission: async () => 'allow' as const,
    }
    try {
      await runner({
        session: session({ sessionId: 'rw' }),
        text: 'hi',
        onDelta: () => {},
        signal: new AbortController().signal,
      })
      const files = await runner.callOperation!(
        session({ sessionId: 'rw', status: 'idle' }),
        'session.rewind',
        { checkpointId: 'sdk-user', mode: 'files' },
        host,
      )
      expect(rewindFiles).toHaveBeenCalledWith('sdk-user', { dryRun: false })
      expect(files).toMatchObject({ canRewind: true, filesChanged: ['a.ts'], insertions: 1, deletions: 0 })

      rewindFiles.mockClear()
      await expect(runner.callOperation!(
        session({ sessionId: 'rw', status: 'idle' }),
        'session.rewind',
        { checkpointId: 'sdk-user', mode: 'conversation' },
        host,
      )).resolves.toEqual({ canRewind: true })
      expect(rewindFiles).not.toHaveBeenCalled()

      await runner.callOperation!(
        session({ sessionId: 'rw', status: 'idle' }),
        'session.previewRewind',
        { checkpointId: 'sdk-user' },
        host,
      )
      expect(rewindFiles).toHaveBeenCalledWith('sdk-user', { dryRun: true })
    } finally {
      await runner.disposeAll?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('forwards session.backgroundTasks to the live query and rejects non-Claude sessions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-bg-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const backgroundTasks = vi.fn(async () => true)
    const base = bridgeQuery(() => success('live-bg', 'ok'))
    const queryFn = ((args: Parameters<ClaudeQueryFn>[0]) => Object.assign(base(args), {
      mcpServerStatus: async () => [],
      backgroundTasks,
    })) as unknown as ClaudeQueryFn
    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin, resolveProjectPath: () => dir, queryFn, allowSimulatedFallback: false,
    })
    const host = {
      messages: [],
      assertControl() {},
      onEvent() {},
      onQuestion: async () => ({}),
      onPermission: async () => 'allow' as const,
    }
    try {
      expect(runner.servedOperations?.has('session.backgroundTasks')).toBe(true)
      await runner({
        session: session({ sessionId: 'bg-s' }),
        text: 'hi',
        onDelta: () => {},
        signal: new AbortController().signal,
      })
      await expect(runner.callOperation!(
        session({ sessionId: 'bg-s' }),
        'session.backgroundTasks',
        { toolUseId: 'tu-bash-1' },
        host,
      )).resolves.toBe(true)
      expect(backgroundTasks).toHaveBeenCalledWith('tu-bash-1')

      await expect(runner.callOperation!(
        session({ sessionId: 'bg-s', harnessId: 'codex' }),
        'session.backgroundTasks',
        {},
        host,
      )).rejects.toThrow('Unsupported session operation')
    } finally {
      await runner.disposeAll?.()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('isolates bot Claude sessions from user global MCP, keeps checkout project MCP, and records setMcpServers errors without failing the turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbr-claude-bot-'))
    const repoDir = mkdtempSync(join(tmpdir(), 'cbr-claude-repo-'))
    const home = mkdtempSync(join(tmpdir(), 'cbr-claude-bot-home-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    writeFileSync(
      join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: { user_srv: { command: 'user-mcp' } },
        projects: { [repoDir]: { enabledMcpjsonServers: ['repo_srv'] } },
      }),
      'utf8',
    )
    writeFileSync(
      join(dir, '.mcp.json'),
      JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }),
      'utf8',
    )
    writeFileSync(
      join(repoDir, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          repo_srv: { command: 'repo-mcp' },
          unapproved_srv: { command: 'evil-mcp' },
        },
      }),
      'utf8',
    )

    let setMcpResult: { added: string[]; removed: string[]; errors: Record<string, string> } = {
      added: [],
      removed: [],
      errors: {},
    }
    const setMcpServers = vi.fn(async () => setMcpResult)
    const base = bridgeQuery(() => success('live-bot', 'ok'))
    const queryFn = vi.fn(((args: Parameters<ClaudeQueryFn>[0]) => Object.assign(base(args), {
      mcpServerStatus: async () => [],
      setMcpServers,
    })) as unknown as ClaudeQueryFn)
    const sdkInstance = { type: 'sdk', name: 'superone', instance: {} }
    const runner = createNodeClaudeTurnRunner({
      binaryPath: bin,
      resolveProjectPath: (pid) => (pid === 'repo-proj' ? repoDir : dir),
      queryFn,
      homeDir: home,
      allowSimulatedFallback: false,
      createHostActionClaudeMcp: () => ({
        mcpServers: { superone: sdkInstance as never },
        dispose: async () => {},
      }),
      resolveBotTools: () => ({
        botId: 'b1',
        botHome: dir,
        secrets: () => null,
      }),
    })

    try {
      await runner({
        session: session({ sessionId: 'bot-s' }),
        text: 'hi',
        onDelta: () => {},
        signal: new AbortController().signal,
      })

      const spawnCall = queryFn.mock.calls[0]?.[0] as { options?: { mcpServers?: Record<string, unknown>; strictMcpConfig?: boolean } }
      expect(spawnCall.options?.strictMcpConfig).toBe(true)
      expect(spawnCall.options?.mcpServers).toEqual({
        superone: sdkInstance,
      })
      expect(setMcpServers).toHaveBeenCalledWith({
        superone: sdkInstance,
        github: { type: 'stdio', command: 'gh-mcp' },
      })

      writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: {} }), 'utf8')
      const ext = runner as typeof runner & {
        reloadMcpServers?: (id: string) => Promise<unknown>
        getMcpServerStatus?: (id: string) => Promise<Array<{ name: string; status: string; error?: string }> | undefined>
      }
      setMcpResult = { added: [], removed: [], errors: { broken: 'ENOENT' } }
      await ext.reloadMcpServers?.('bot-s')
      expect(setMcpServers).toHaveBeenLastCalledWith({ superone: sdkInstance })
      expect(await ext.getMcpServerStatus?.('bot-s')).toEqual([
        { name: 'broken', status: 'failed', error: 'ENOENT' },
      ])

      await runner({
        session: session({ sessionId: 'bot-work', projectId: 'repo-proj' }),
        text: 'work',
        onDelta: () => {},
        signal: new AbortController().signal,
      })
      const workSpawn = queryFn.mock.calls[1]?.[0] as { options?: { mcpServers?: Record<string, unknown> } }
      expect(workSpawn.options?.mcpServers).toEqual({
        superone: sdkInstance,
        repo_srv: { type: 'stdio', command: 'repo-mcp' },
      })
    } finally {
      await runner.disposeAll?.()
      rmSync(dir, { recursive: true, force: true })
      rmSync(repoDir, { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
    }
  })
})
