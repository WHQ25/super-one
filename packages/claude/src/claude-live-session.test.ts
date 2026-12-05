import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { ClaudeLiveSession } from './claude-live-session'
import type { ClaudeQueryFn } from './types'
import type { AgentEvent } from '@superone/shared/agent-types'
import { ROOT_SAFE_PERMISSION_MODE, isRootWithoutSandboxOptIn } from './root-permission-guard'

/**
 * Mock that behaves like the real Agent SDK: wait for each bridge user
 * message, then emit stream + result. Enables multi-turn / priority-next tests.
 */
function bridgeAwareQuery(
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

function successTurn(sessionId: string, text: string): Array<Record<string, unknown>> {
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

describe('ClaudeLiveSession', () => {
  it('drains a process storage warning emitted only after input EOF during dispose', async () => {
    const events: AgentEvent[] = []
    const queryFn: ClaudeQueryFn = ({ prompt }) => (async function* () {
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) yield* successTurn('s', 'done') as SDKMessage[]
      yield { type: 'system', subtype: 'session_writes_lost', session_id: 's', uuid: 'exit', error_code: 'ENOSPC', lost: ['transcript'] } as unknown as SDKMessage
    })() as ReturnType<ClaudeQueryFn>
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn, onAmbientEvent: event => events.push(event) })
    await live.sendTurn({ content: 'hello', onAgentEvent: () => {} })
    await live.dispose()
    expect(events).toContainEqual(expect.objectContaining({ type: 'user_message_appended', message: expect.objectContaining({
      metadata: expect.objectContaining({ systemNotice: expect.objectContaining({ code: 'ENOSPC' }) }),
    }) }))
  })

  it('delivers a storage warning on the idle path after a successful result', async () => {
    const ambient: AgentEvent[] = []
    const queryFn = bridgeAwareQuery(() => [
      ...successTurn('s', 'done'),
      { type: 'system', subtype: 'session_writes_lost', session_id: 's', uuid: 'late', error_code: 'EDQUOT', lost: ['transcript'] },
    ])
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn, onAmbientEvent: event => ambient.push(event) })
    try {
      await expect(live.sendTurn({ content: 'hello', onAgentEvent: () => {} })).resolves.toMatchObject({ finalText: 'done' })
      await vi.waitFor(() => expect(ambient).toContainEqual(expect.objectContaining({ type: 'user_message_appended' })))
      expect(ambient.some(event => event.type === 'message_error' || event.type === 'message_start')).toBe(false)
    } finally { await live.dispose() }
  })

  it('reports the session identity from idle init before mapping output and deduplicates it across turns', async () => {
    const onSessionId = vi.fn()
    const queryFn: ClaudeQueryFn = ({ prompt }) => (async function* () {
      yield { type: 'system', subtype: 'init', session_id: 'native-session', tools: [], mcp_servers: [] } as unknown as SDKMessage
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) yield* successTurn('native-session', 'done') as SDKMessage[]
    })() as ReturnType<ClaudeQueryFn>
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn, onSessionId })
    try {
      await vi.waitFor(() => expect(onSessionId).toHaveBeenCalledWith('native-session'))
      const onAgentEvent = () => expect(onSessionId).toHaveBeenCalledWith('native-session')
      const first = live.sendTurn({ content: 'first', onAgentEvent })
      const injected = live.sendTurn({ content: 'next', onAgentEvent })
      await Promise.all([first, injected])
      expect(onSessionId).toHaveBeenCalledOnce()
    } finally { await live.dispose() }
  })

  it.each(['now', 'next'] as const)('hands explicit %s steering to the SDK before the active result', async priority => {
    const seen: SDKUserMessage[] = []
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    const queryFn: ClaudeQueryFn = ({ prompt }) => (async function* () {
      const input = (prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]()
      const first = (await input.next()).value!
      seen.push(first)
      const second = input.next().then(item => { seen.push(item.value!); return item.value! })
      await gate
      yield { ...successTurn('s', 'first').at(-1), terminal_reason: priority === 'now' ? 'aborted_tools' : 'completed' } as SDKMessage
      await second
      yield* successTurn('s', 'second') as SDKMessage[]
      for await (const _user of { [Symbol.asyncIterator]: () => input }) { /* drain on close */ }
    })() as ReturnType<ClaudeQueryFn>
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn })
    const events: AgentEvent[] = []
    const first = live.sendTurn({ content: 'first', onAgentEvent: event => events.push(event) })
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    const accepted = vi.fn()
    const second = live.sendTurn({ content: 'second', priority, onInputAccepted: accepted } as Parameters<typeof live.sendTurn>[0])
    try {
      await vi.waitFor(() => expect(seen).toHaveLength(2), { timeout: 200 })
      expect(seen[1]).toMatchObject({ priority, message: { content: 'second' } })
      expect(accepted).toHaveBeenCalledOnce()
    } finally {
      finish()
      await Promise.all([first, second])
      await live.dispose()
      if (priority === 'now') {
        expect(events.find(event => event.type === 'message_complete')).not.toMatchObject({ metadata: { terminalReason: 'aborted_tools' } })
        expect(events.some(event => event.type === 'message_complete' && event.metadata?.queuedTurnCount)).toBe(false)
      }
    }
  })

  it('settles a Steer Soon message folded into the current result without duplicating the answer', async () => {
    const seen: SDKUserMessage[] = []
    const queryFn: ClaudeQueryFn = ({ prompt }) => (async function* () {
      const iterator = (prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]()
      seen.push((await iterator.next()).value!)
      seen.push((await iterator.next()).value!)
      yield { ...successTurn('s', 'combined').at(-1),
        user_message_uuid: seen[1]!.uuid,
        user_message_uuids: seen.map(item => item.uuid),
      } as SDKMessage
      for await (const _user of { [Symbol.asyncIterator]: () => iterator }) { /* drain on close */ }
    })() as ReturnType<ClaudeQueryFn>
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn })
    const first = live.sendTurn({ content: 'first' })
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    const second = live.sendTurn({ content: 'second', priority: 'next' })
    const completed: unknown[] = []
    const results = Promise.all([first, second]).then(values => { completed.push(...values); return values })
    void results.catch(() => {})
    try {
      await vi.waitFor(() => expect(completed).toHaveLength(2), { timeout: 200 })
      expect(completed[0]).toMatchObject({
        finalText: 'combined',
        assistantSegments: [
          expect.objectContaining({ text: '' }),
          expect.objectContaining({ text: 'combined' }),
        ],
      })
      const segments = (completed[0] as { assistantSegments: Array<{ id: string }> }).assistantSegments
      expect(segments[0]!.id).not.toBe(segments[1]!.id)
      expect(completed[1]).toMatchObject({ finalText: '', skipAssistantTranscript: true })
      expect(completed[1]).not.toMatchObject({ assistantSegments: expect.anything() })
    } finally { await live.dispose(); await results.catch(() => {}) }
  })

  it('splits a priority-next steer out of the live assistant', async () => {
    const seen: SDKUserMessage[] = []
    let continueAfterPrefix!: () => void
    const prefixGate = new Promise<void>(resolve => { continueAfterPrefix = resolve })
    const queryFn: ClaudeQueryFn = ({ prompt }) => (async function* () {
      const iterator = (prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]()
      seen.push((await iterator.next()).value!)
      yield {
        type: 'stream_event',
        session_id: 's',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'before' } },
      } as SDKMessage
      const secondPull = iterator.next().then(item => { seen.push(item.value!); return item.value! })
      await prefixGate
      await secondPull
      yield {
        type: 'stream_event',
        session_id: 's',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'after' } },
      } as SDKMessage
      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 's',
        result: 'beforeafter',
        user_message_uuids: seen.map(item => item.uuid),
      } as SDKMessage
      for await (const _user of { [Symbol.asyncIterator]: () => iterator }) { /* drain on close */ }
    })() as ReturnType<ClaudeQueryFn>
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn })
    const events: AgentEvent[] = []
    const first = live.sendTurn({
      content: 'first',
      messageId: 'assistant-before',
      clientMessageId: 'user-1',
      onAgentEvent: event => events.push(event),
    })
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      type: 'content_delta', messageId: 'assistant-before', delta: expect.objectContaining({ type: 'text', text: 'before' }),
    })))
    const second = live.sendTurn({
      content: 'steer',
      messageId: 'unused-steer-assistant',
      clientMessageId: 'user-steer',
      priority: 'next',
      onAgentEvent: () => {},
    })
    await vi.waitFor(() => expect(events.some(event => event.type === 'message_complete')).toBe(true))
    const cut = events.findIndex(event => event.type === 'message_complete')
    const continuation = events[cut + 1]
    const continuationId = continuation?.type === 'message_start' ? continuation.message.id : ''
    expect(events[cut]).toMatchObject({ type: 'message_complete', messageId: 'assistant-before', metadata: { queuedTurnCount: 1 } })
    expect(continuation).toMatchObject({
      type: 'message_start',
      message: { id: continuationId, role: 'assistant', status: 'streaming', providerId: 'claude' },
    })
    expect(continuationId).not.toBe('assistant-before')
    expect(events[cut + 2]).toMatchObject({ type: 'status_change', status: 'streaming' })
    expect(events.some(event => event.type === 'queued_message_consumed')).toBe(false)
    continueAfterPrefix()
    try {
      const [active, steered] = await Promise.all([first, second])
      expect(steered).toEqual({ finalText: '', sessionId: 's', skipAssistantTranscript: true })
      expect(active).toMatchObject({
        finalText: 'beforeafter',
        assistantSegments: [
          { id: 'assistant-before', text: 'before', beforeUserId: 'user-steer' },
          { id: continuationId, text: 'after' },
        ],
      })
      expect(events).toContainEqual(expect.objectContaining({
        type: 'content_delta', messageId: continuationId, delta: expect.objectContaining({ type: 'text', text: 'after' }),
      }))
      expect(events.filter(event => event.type === 'content_delta' && event.messageId === 'assistant-before')).toHaveLength(1)
      const completed = events.filter(event => event.type === 'message_complete' && event.messageId === continuationId)
      expect(completed).toHaveLength(1)
    } finally { await live.dispose() }
  })

  it('keeps an idle SDK session usable when a handoff lease check rejects', async () => {
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn: bridgeAwareQuery(() => successTurn('s', 'ok')) })
    await expect(live.sendTurn({ content: 'stale', priority: 'now',
      beforeInput: () => { throw new Error('stale lease') } })).rejects.toThrow('stale lease')
    const completed: string[] = []
    const valid = live.sendTurn({ content: 'valid' }).then(result => { completed.push(result.finalText) })
    void valid.catch(() => {})
    try { await vi.waitFor(() => expect(completed).toEqual(['ok']), { timeout: 200 }) }
    finally { await live.dispose(); await valid.catch(() => {}) }
  })

  it('reports scheduled wakeups from the Stop hook and emits each change into the turn', async () => {
    const cron = { id: 'c1', schedule: '*/30 * * * *', recurring: true, prompt: 'ping' }
    const cronsPerTurn = [[cron], []]
    const queryFn: ClaudeQueryFn = ({ prompt, options }) => (async function* () {
      let i = 0
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
        // The CLI runs Stop hooks before it writes the turn's result.
        const stop = options?.hooks?.Stop?.[0]?.hooks[0]
        await stop?.({ hook_event_name: 'Stop', session_crons: cronsPerTurn[i++] } as never, undefined, { signal: new AbortController().signal })
        yield* successTurn('s', 'ok') as SDKMessage[]
      }
    })() as ReturnType<ClaudeQueryFn>
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn })
    expect(live.hasScheduledWakeups).toBe(false)
    const events: AgentEvent[] = []
    const onAgentEvent = (event: AgentEvent) => { if (event.type === 'session_schedules') events.push(event) }

    await live.sendTurn({ content: 'schedule', messageId: 'msg-1', onAgentEvent })
    expect(live.hasScheduledWakeups).toBe(true)

    await live.sendTurn({ content: 'cancel', messageId: 'msg-2', onAgentEvent })
    expect(live.hasScheduledWakeups).toBe(false)
    expect(events).toEqual([
      { type: 'session_schedules', schedules: [cron] },
      { type: 'session_schedules', schedules: [] },
    ])
    await live.dispose()
  })

  it('does not finish a resumed user turn on an earlier synthetic result', async () => {
    const events: AgentEvent[] = []
    const queryFn = bridgeAwareQuery((user) => [
      { type: 'result', subtype: 'success', is_error: false, result: 'No response requested.', num_turns: 0, user_message_uuid: 'prior-turn' },
      ...successTurn('resumed', 'actual answer').map((message) => ({ ...message, user_message_uuid: user.uuid })),
    ])
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), sessionId: 'resumed', queryFn })

    const result = await live.sendTurn({ content: 'Please continue', messageId: 'user-turn', onAgentEvent: (event) => events.push(event) })

    expect(result.finalText).toBe('actual answer')
    expect(events.filter((event) => event.type === 'message_complete')).toHaveLength(1)
    expect(events).toContainEqual(expect.objectContaining({ type: 'content_delta', messageId: 'user-turn', delta: expect.objectContaining({ text: 'actual answer' }) }))
    await live.dispose()
  })

  it('ignores an untagged zero-turn resume result but accepts a tagged empty user result', async () => {
    const queryFn = bridgeAwareQuery((user) => [
      { type: 'result', subtype: 'success', is_error: false, result: 'No response requested.', num_turns: 0 },
      { type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 0, user_message_uuid: user.uuid },
    ])
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), sessionId: 'resumed', queryFn })
    await expect(live.sendTurn({ content: 'Continue' })).resolves.toMatchObject({ finalText: '' })
    await live.dispose()
  })

  it('keeps a tagged background reply out of the active user message', async () => {
    const userEvents: AgentEvent[] = []
    const ambientEvents: AgentEvent[] = []
    const queryFn = bridgeAwareQuery((user) => [
      { type: 'stream_event', session_id: 's', user_message_uuid: 'background', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'background report' } } },
      { type: 'assistant', session_id: 's', user_message_uuid: 'background', message: { content: [{ type: 'text', text: 'background report' }] } },
      { type: 'result', subtype: 'success', is_error: false, session_id: 's', user_message_uuid: 'background', result: 'background report' },
      ...successTurn('s', 'user answer').map((message) => ({ ...message, user_message_uuid: user.uuid })),
    ])
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn, onAmbientEvent: (event) => ambientEvents.push(event) })
    const result = await live.sendTurn({ content: 'Question', messageId: 'user-turn', onAgentEvent: (event) => userEvents.push(event) })

    expect(result.finalText).toBe('user answer')
    expect(userEvents.some((event) => event.type === 'content_delta' && event.delta.type === 'text' && event.delta.text === 'background report')).toBe(false)
    expect(ambientEvents).toContainEqual(expect.objectContaining({ type: 'content_delta', delta: expect.objectContaining({ text: 'background report' }) }))
    await live.dispose()
  })

  it('surfaces an assistant turn started by a background notification while no user turn is active', async () => {
    const ambientEvents: AgentEvent[] = []
    const queryFn: ClaudeQueryFn = ({ prompt }) => (async function* () {
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
        yield* successTurn('session', 'started') as SDKMessage[]
        yield { type: 'stream_event', session_id: 'session', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'background work finished' } } } as SDKMessage
        yield { type: 'result', subtype: 'success', is_error: false, session_id: 'session', result: 'background work finished' } as SDKMessage
      }
    })() as ReturnType<ClaudeQueryFn>
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn, onAmbientEvent: (event) => ambientEvents.push(event) })

    await live.sendTurn({ content: 'Start background work' })
    await vi.waitFor(() => expect(ambientEvents.some((event) => event.type === 'message_complete')).toBe(true))
    expect(ambientEvents).toContainEqual(expect.objectContaining({ type: 'content_delta', delta: expect.objectContaining({ text: 'background work finished' }) }))
    await live.dispose()
  })

  it('queues a user send until an ambient turn finishes', async () => {
    let releaseAmbient: (() => void) | undefined
    const ambientGate = new Promise<void>((resolve) => { releaseAmbient = resolve })
    const queryFn: ClaudeQueryFn = ({ prompt }) => (async function* () {
      let index = 0
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
        if (index++ === 0) {
          yield* successTurn('s', 'started') as SDKMessage[]
          yield { type: 'stream_event', session_id: 's', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ambient' } } } as SDKMessage
          await ambientGate
          yield { type: 'result', subtype: 'success', is_error: false, session_id: 's', result: 'ambient' } as SDKMessage
        } else {
          yield* successTurn('s', 'second answer') as SDKMessage[]
        }
      }
    })() as ReturnType<ClaudeQueryFn>
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn })
    await live.sendTurn({ content: 'first' })
    await vi.waitFor(() => expect(live.isBusy).toBe(true))
    const second = live.sendTurn({ content: 'second' })
    releaseAmbient?.()
    await expect(second).resolves.toMatchObject({ finalText: 'second answer' })
    await live.dispose()
  })

  it('runs a single turn on the long-lived bridge query', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cls-1-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const queryFn = vi.fn(
      bridgeAwareQuery((user) => successTurn('sess-a', `echo:${textOf(user)}`)),
    )

    const live = ClaudeLiveSession.open({
      cwd: dir,
      binaryPath: bin,
      queryFn,
    })

    const events: Array<{ kind: string; delta?: string }> = []
    const result = await live.sendTurn({
      content: 'hello',
      onEvent: (e) => events.push(e as { kind: string; delta?: string }),
    })

    expect(result.finalText).toBe('echo:hello')
    expect(result.sessionId).toBe('sess-a')
    expect(events.some((e) => e.kind === 'text' && e.delta === 'echo:hello')).toBe(true)
    expect(queryFn).toHaveBeenCalledTimes(1)

    await live.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  it('queues a mid-turn send with priority next and reuses one query process', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cls-2-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const seen: Array<{ text: string; priority?: string }> = []
    let releaseFirst: (() => void) | null = null
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    // First turn waits on gate before result so the second send can queue.
    const gatedQuery: ClaudeQueryFn = ({ prompt }) =>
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
              session_id: 'sess-live',
              event: {
                type: 'content_block_delta',
                delta: { type: 'text_delta', text: 'first-out' },
              },
            } as SDKMessage
            await firstGate
            yield {
              type: 'result',
              subtype: 'success',
              is_error: false,
              session_id: 'sess-live',
              result: 'first-out',
            } as SDKMessage
          } else {
            for (const item of successTurn('sess-live', 'second-out')) {
              yield item as SDKMessage
            }
          }
          i++
        }
      })() as ReturnType<ClaudeQueryFn>

    const live = ClaudeLiveSession.open({
      cwd: dir,
      binaryPath: bin,
      queryFn: gatedQuery,
    })

    const firstP = live.sendTurn({ content: 'first' })
    // Wait until first turn is active (stream started).
    await new Promise((r) => setTimeout(r, 20))
    expect(live.isBusy).toBe(true)

    const secondP = live.sendTurn({ content: 'second', priorityNext: true })
    // Release first result — second should flush with priority next.
    releaseFirst!()
    const [first, second] = await Promise.all([firstP, secondP])

    expect(first.finalText).toBe('first-out')
    expect(second.finalText).toBe('second-out')
    expect(seen).toHaveLength(2)
    expect(seen[0]?.text).toBe('first')
    expect(seen[0]?.priority).toBeUndefined()
    expect(seen[1]?.text).toBe('second')
    expect(seen[1]?.priority).toBe('next')

    await live.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  it('rejects send after dispose', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cls-3-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    const live = ClaudeLiveSession.open({
      cwd: dir,
      binaryPath: bin,
      queryFn: bridgeAwareQuery(() => successTurn('s', 'x')),
    })
    await live.dispose()
    await expect(live.sendTurn({ content: 'nope' })).rejects.toThrow(/closed/)
    rmSync(dir, { recursive: true, force: true })
  })

  it('does not attribute late output from an aborted turn to the next turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cls-abort-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const queryFn: ClaudeQueryFn = ({ prompt }) =>
      (async function* () {
        let index = 0
        for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
          if (index++ === 0) {
            await gate
            yield { type: 'system', subtype: 'informational', level: 'warning', content: 'Hook failed while stopping', uuid: '00000000-0000-0000-0000-000000000001', session_id: 's' } as SDKMessage
            yield { type: 'result', subtype: 'success', is_error: false, result: 'old' } as SDKMessage
          } else {
            yield { type: 'result', subtype: 'success', is_error: false, result: 'new' } as SDKMessage
          }
        }
      })() as ReturnType<ClaudeQueryFn>
    const ambient: AgentEvent[] = []
    const live = ClaudeLiveSession.open({ cwd: dir, binaryPath: bin, queryFn, onAmbientEvent: event => ambient.push(event) })
    const firstController = new AbortController()
    const first = live.sendTurn({ content: 'first', signal: firstController.signal })
    await new Promise((resolve) => setTimeout(resolve, 10))
    firstController.abort()
    const second = live.sendTurn({ content: 'second' })
    release!()
    await expect(first).rejects.toThrow(/interrupted/)
    await expect(second).resolves.toMatchObject({ finalText: 'new' })
    expect(ambient).toContainEqual(expect.objectContaining({ type: 'user_message_appended' }))
    await live.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  it('bridges Claude question and plan tools through the turn callbacks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cls-interactions-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const queryFn: ClaudeQueryFn = ({ prompt, options }) =>
      (async function* () {
        for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
          const canUseTool = options!.canUseTool!
          await canUseTool('AskUserQuestion', { questions: [] }, { signal: new AbortController().signal, toolUseID: 'q1' } as never)
          await canUseTool('ExitPlanMode', { plan: 'ship' }, { signal: new AbortController().signal, toolUseID: 'p1' } as never)
          yield* successTurn('s', 'ok') as SDKMessage[]
        }
      })() as ReturnType<ClaudeQueryFn>
    const questions: unknown[] = []
    const plans: unknown[] = []
    const live = ClaudeLiveSession.open({ cwd: dir, binaryPath: bin, queryFn })
    await live.sendTurn({
      content: 'go',
      onQuestion: async (request) => {
        questions.push(request)
        return { answers: { Continue: 'Yes' } }
      },
      onPlan: async (request) => {
        plans.push(request)
        return { decision: 'approve' }
      },
    })
    expect(questions).toHaveLength(1)
    expect(plans).toHaveLength(1)
    await live.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  it('answers a question raised by a self-woken turn through the ambient host', async () => {
    let canUseTool: Options['canUseTool']
    let askResult: unknown
    const queryFn: ClaudeQueryFn = ({ prompt, options }) => (async function* () {
      canUseTool = options?.canUseTool
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
        yield* successTurn('s', 'started') as SDKMessage[]
        // A background task notification wakes the agent with no user turn active.
        yield { type: 'stream_event', session_id: 's', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'which one?' } } } as SDKMessage
        askResult = await canUseTool!('AskUserQuestion', { questions: [{ question: 'Pick', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] },
          { signal: new AbortController().signal, toolUseID: 'q-ambient' } as Parameters<NonNullable<Options['canUseTool']>>[2])
        yield { type: 'result', subtype: 'success', is_error: false, session_id: 's', result: 'done' } as SDKMessage
      }
    })() as ReturnType<ClaudeQueryFn>
    const ambientEvents: AgentEvent[] = []
    const asked: unknown[] = []
    const live = ClaudeLiveSession.open({
      cwd: tmpdir(),
      queryFn,
      onAmbientEvent: (event) => ambientEvents.push(event),
      ambientInteractions: () => ({
        onQuestion: async (request) => { asked.push(request); return { answers: { Pick: 'B' } } },
      }),
    })
    await live.sendTurn({ content: 'start', onQuestion: () => Promise.reject(new Error('settled turn must not answer')) })
    await vi.waitFor(() => expect(askResult).toBeDefined())

    expect(asked).toEqual([expect.objectContaining({ kind: 'question', toolUseId: 'q-ambient' })])
    expect(askResult).toMatchObject({ behavior: 'allow', updatedInput: { answers: { Pick: 'B' } } })
    const start = ambientEvents.find((event) => event.type === 'message_start')
    expect(start).toBeDefined()
    // The answered card lands on the ambient bubble, not on the settled user turn.
    expect(ambientEvents).toContainEqual(expect.objectContaining({
      type: 'content_delta',
      messageId: start?.type === 'message_start' ? start.message.id : '',
      delta: expect.objectContaining({ type: 'tool_use', toolUseId: 'q-ambient' }),
    }))
    await live.dispose()
  })

  /** A woken turn that waits for `interrupt()`; `settle: false` models a CLI that acks but never closes the turn. */
  function ambientInterruptQuery(settle: boolean): { queryFn: ClaudeQueryFn; interrupt: ReturnType<typeof vi.fn> } {
    let interrupted!: () => void
    const gate = new Promise<void>((resolve) => { interrupted = resolve })
    const interrupt = vi.fn(async () => { interrupted(); return {} })
    const queryFn: ClaudeQueryFn = ({ prompt }) => Object.assign((async function* () {
      for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
        yield* successTurn('s', 'started') as SDKMessage[]
        yield { type: 'stream_event', session_id: 's', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'woke up' } } } as SDKMessage
        await gate
        if (settle) yield { type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 's' } as unknown as SDKMessage
        else await new Promise(() => {})
      }
    })(), { mcpServerStatus: async () => [], interrupt }) as unknown as ReturnType<ClaudeQueryFn>
    return { queryFn, interrupt }
  }

  it('interrupts a self-woken turn and closes its bubble as interrupted', async () => {
    const { queryFn, interrupt } = ambientInterruptQuery(true)
    const ambientEvents: AgentEvent[] = []
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn, onAmbientEvent: (event) => ambientEvents.push(event) })
    await live.sendTurn({ content: 'start' })
    await vi.waitFor(() => expect(live.isBusy).toBe(true))

    await expect(live.interruptAmbient()).resolves.toBe(true)
    expect(interrupt).toHaveBeenCalledTimes(1)
    expect(live.isBusy).toBe(false)
    const start = ambientEvents.find((event) => event.type === 'message_start')
    const terminal = ambientEvents.filter((event) => ['message_interrupted', 'message_complete', 'message_error'].includes(event.type))
    expect(terminal).toEqual([expect.objectContaining({ type: 'message_interrupted', messageId: start?.type === 'message_start' ? start.message.id : '' })])
    await live.dispose()
  })

  it('closes a self-woken turn locally when the CLI never settles the interrupt', async () => {
    const { queryFn } = ambientInterruptQuery(false)
    const ambientEvents: AgentEvent[] = []
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn, onAmbientEvent: (event) => ambientEvents.push(event) })
    await live.sendTurn({ content: 'start' })
    await vi.waitFor(() => expect(live.isBusy).toBe(true))

    await expect(live.interruptAmbient(20)).resolves.toBe(false)
    expect(live.isBusy).toBe(false)
    await live.dispose()
    expect(ambientEvents.filter((event) => event.type === 'message_interrupted')).toHaveLength(1)
  })

  it('ends an in-flight self-woken turn when the process is disposed', async () => {
    const { queryFn } = ambientInterruptQuery(false)
    const ambientEvents: AgentEvent[] = []
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn, onAmbientEvent: (event) => ambientEvents.push(event) })
    await live.sendTurn({ content: 'start' })
    await vi.waitFor(() => expect(live.isBusy).toBe(true))

    await live.dispose()
    expect(ambientEvents.filter((event) => event.type === 'message_interrupted')).toHaveLength(1)
  })

  it('answers MCP elicitations through the active turn and declines them between turns', async () => {
    let options: Options | undefined
    const answers: unknown[] = []
    const queryFn: ClaudeQueryFn = ({ prompt, options: opts }) =>
      (async function* () {
        options = opts
        for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
          answers.push(await opts?.onElicitation?.({ serverName: 'github', message: 'Sign in' }, { signal: new AbortController().signal, requestId: 'r1' }))
          yield* successTurn('s', 'ok') as SDKMessage[]
        }
      })() as ReturnType<ClaudeQueryFn>
    const live = ClaudeLiveSession.open({ cwd: tmpdir(), queryFn })
    const seen: Array<{ serverName: string; aborted: boolean }> = []
    await live.sendTurn({
      content: 'go',
      onElicitation: async (request, signal) => {
        seen.push({ serverName: request.serverName, aborted: signal.aborted })
        return { action: 'accept', content: { ok: true } }
      },
    })
    expect(seen).toEqual([{ serverName: 'github', aborted: false }])
    expect(answers).toEqual([{ action: 'accept', content: { ok: true } }])
    // A backgrounded MCP call can ask after its turn ended; nobody is there to answer.
    await expect(options?.onElicitation?.({ serverName: 'github', message: 'Again' }, { signal: new AbortController().signal, requestId: 'r2' }))
      .resolves.toEqual({ action: 'decline' })
    await live.dispose()
  })

  it('re-emits the answered AskUserQuestion tool_use so the tool card can render the preview', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cls-answered-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const questionInput = {
      questions: [{
        question: 'Pick one',
        multiSelect: false,
        options: [{ label: 'A', preview: 'preview-A' }, { label: 'B', preview: 'preview-B' }],
      }],
    }
    let permissionResult: unknown
    let capturedOptions: Options | undefined
    const queryFn: ClaudeQueryFn = ({ prompt, options }) =>
      (async function* () {
        capturedOptions = options
        for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
          permissionResult = await options?.canUseTool?.(
            'AskUserQuestion',
            questionInput,
            { signal: new AbortController().signal, toolUseID: 'toolu_q1' } as never,
          )
          yield* successTurn('s', 'ok') as SDKMessage[]
        }
      })() as ReturnType<ClaudeQueryFn>
    const agentEvents: AgentEvent[] = []
    const questionRequests: unknown[] = []
    const live = ClaudeLiveSession.open({
      cwd: dir,
      binaryPath: bin,
      queryFn,
      askUserQuestionPreviewFormat: 'html',
    })
    await live.sendTurn({
      content: 'go',
      messageId: 'msg-1',
      onAgentEvent: (e) => agentEvents.push(e),
      onQuestion: async (request) => {
        questionRequests.push(request)
        return { answers: { 'Pick one': 'B' } }
      },
    })

    // Node-local toolConfig drives the model AND tells the answering client the format.
    expect(capturedOptions?.toolConfig).toEqual({ askUserQuestion: { previewFormat: 'html' } })
    expect(questionRequests[0]).toMatchObject({ input: { previewFormat: 'html' } })

    // Selected option preview is folded into annotations for both the SDK and the UI.
    expect(permissionResult).toMatchObject({
      updatedInput: {
        answers: { 'Pick one': 'B' },
        annotations: { 'Pick one': { preview: 'preview-B' } },
      },
    })
    const delta = agentEvents.find(
      (e) => e.type === 'content_delta' && e.delta.type === 'tool_use' && e.delta.toolUseId === 'toolu_q1',
    )
    expect(delta).toMatchObject({ messageId: 'msg-1' })
    expect(JSON.parse((delta as unknown as { delta: { input: string } }).delta.input)).toMatchObject({
      answers: { 'Pick one': 'B' },
      annotations: { 'Pick one': { preview: 'preview-B' } },
      previewFormat: 'html',
    })
    await live.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  it('relaxes permission-skipping options exactly when the host would refuse them', async () => {
    // Claude Code exits during spawn if it would skip permission prompts under
    // root, so the flag has to follow the host instead of being pinned on.
    const dir = mkdtempSync(join(tmpdir(), 'cls-root-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)

    let seen: Options | undefined
    const queryFn: ClaudeQueryFn = ({ prompt, options }) =>
      (async function* () {
        for await (const _user of prompt as AsyncIterable<SDKUserMessage>) {
          seen = options as Options
          yield* successTurn('s', 'ok') as SDKMessage[]
        }
      })() as ReturnType<ClaudeQueryFn>

    const live = ClaudeLiveSession.open({
      cwd: dir,
      binaryPath: bin,
      permissionMode: 'bypassPermissions',
      queryFn,
    })
    await live.sendTurn({ content: 'go' })

    const guarded = isRootWithoutSandboxOptIn({
      uid: process.getuid?.(),
      env: process.env as Record<string, string | undefined>,
    })
    expect(seen?.allowDangerouslySkipPermissions).toBe(!guarded)
    expect(seen?.permissionMode).toBe(guarded ? ROOT_SAFE_PERMISSION_MODE : 'bypassPermissions')

    await live.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
})
