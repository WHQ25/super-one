import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import { SESSION_DURABLE_EVENT } from '@superone/shared/environment'
import { openNodeDatabase, type NodeDatabase } from '../db'
import { EventLog } from './event-log'
import { sessionReadModel } from './read-model'
import { SessionRuntime, type TurnRunner } from './session-runtime'
import { createSqliteSessionStore } from './sqlite-session-store'

const dirs: string[] = []
const dbs: NodeDatabase[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) if (db.open) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const client = { clientSessionId: 'c1' }
const lease = { leaseId: 'l1', generation: 'g1' }

/** A node over the database at `path`; a second boot over the same path is a restart. */
function boot(path: string, runner: TurnRunner = async () => ({ finalText: '', providerResume: null })) {
  const db = openNodeDatabase(path)
  dbs.push(db)
  const events = new EventLog(db, 'env')
  const runtime = new SessionRuntime(createSqliteSessionStore(db), events, { assertValid: () => {} }, 'env', runner, {
    readModel: sessionReadModel(db, events),
    runtimeReaperIntervalMs: 0,
  })
  return { db, events, runtime }
}

function dbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'read-model-'))
  dirs.push(dir)
  return join(dir, 'node.db')
}

/** A Claude-like turn: a tool, then streamed text, completed. */
function scriptedTurn(stopBefore?: 'text' | 'complete'): TurnRunner {
  return async ({ messageId: id, onAgentEvent }) => {
    const messageId = id!
    const emit = (event: AgentEvent) => onAgentEvent?.(event)
    emit({ type: 'message_start', message: { id: messageId, role: 'assistant', status: 'streaming', content: [], createdAt: new Date().toISOString(), providerId: 'claude' } })
    emit({ type: 'content_delta', messageId, delta: { type: 'tool_use', toolName: 'Read', toolUseId: 't1', input: '{"file":"a"}' } })
    emit({ type: 'content_delta', messageId, delta: { type: 'tool_result', toolUseId: 't1', summary: 'ok' } })
    if (stopBefore === 'text') return new Promise(() => {})
    emit({ type: 'content_delta', messageId, delta: { type: 'text', text: 'Hello ' } })
    emit({ type: 'content_delta', messageId, delta: { type: 'text', text: 'world' } })
    if (stopBefore === 'complete') return new Promise(() => {})
    emit({ type: 'message_complete', messageId })
    return { finalText: 'Hello world', providerResume: null, skipAssistantTranscript: true }
  }
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5))
  expect(check()).toBe(true)
}

const textOf = (message: { content: Array<{ type: string; text?: string }> }) =>
  message.content.filter((b) => b.type === 'text').map((b) => b.text).join('')

describe('SessionReadModel', () => {
  it('publishes Codex speed settings and preserves the speed of an accepted queued turn', async () => {
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const tiers: Array<string | null | undefined> = []
    const { runtime, db } = boot(dbPath(), async input => {
      tiers.push(input.serviceTier)
      input.onInputAccepted?.()
      await hold
      return { finalText: 'done' }
    })
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'codex' })
    const send = (text: string, serviceTier?: string | null) =>
      runtime.send({ sessionId, text, clientMessageId: text, serviceTier, client, ...lease })
    try {
      runtime.patchSettings(sessionId, { serviceTier: 'priority' })
      expect(runtime.load({ sessionId }).state.selectedCodexServiceTier).toBe('priority')
      await send('first')
      await send('queued', 'ultrafast')
      runtime.patchSettings(sessionId, { serviceTier: null })
      expect(runtime.load({ sessionId }).state.selectedCodexServiceTier).toBeNull()
      expect(createSqliteSessionStore(db).loadAll()[0]?.serviceTier).toBeNull()
      release()
      await until(() => tiers.length === 2 && runtime.get(sessionId)?.status === 'idle')
      await send('standard')
      await until(() => tiers.length === 3 && runtime.get(sessionId)?.status === 'idle')
      expect(tiers).toEqual(['priority', 'ultrafast', null])
    } finally {
      release()
      await runtime.dispose()
    }
  })

  it('consumes an optimistic queue card when its active turn ended before admission', async () => {
    const node = boot(dbPath(), async input => { input.onInputAccepted?.(); return { finalText: 'done' } })
    const session = node.runtime.create({ projectId: 'p', harnessId: 'codex' })
    await node.runtime.send({ sessionId: session.sessionId, text: 'late', clientMessageId: 'late', priority: 'next', client, ...lease })
    await until(() => node.runtime.get(session.sessionId)?.status === 'idle')
    const events = node.events.listForSession(session.sessionId, Number.MAX_SAFE_INTEGER)
    expect(events.some(event => (event.payload as { event?: AgentEvent }).event?.type === 'queued_message_consumed')).toBe(true)
    expect(node.runtime.load({ sessionId: session.sessionId }).state.queuedMessages).toEqual([])
    await node.runtime.dispose()
  })

  it.each(['claude', 'codex', 'acp', 'opencode'] as const)('keeps %s queued input editable and out of history until its turn starts', async harnessId => {
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const inputs: string[] = []
    const node = boot(dbPath(), async input => {
      inputs.push(input.text)
      input.onInputAccepted?.()
      await hold
      return { finalText: input.text }
    })
    const session = node.runtime.create({ projectId: 'p', harnessId })
    const send = (text: string) => node.runtime.send({ sessionId: session.sessionId,
      text, clientMessageId: text, priority: 'next', client, ...lease })
    try {
      expect(node.runtime.servedOperations.has('session.dequeue')).toBe(true)
      await send('first'); await send('second'); await send('withdraw')
      const queued = node.runtime.load({ sessionId: session.sessionId })
      expect(inputs).toEqual(['first'])
      if (harnessId !== 'opencode') expect(queued.state.runtimeCapabilities).toMatchObject({ harnessId, supportsQueuedSteer: harnessId !== 'acp' })
      expect(queued.messages.map(row => row.id)).toEqual(['first'])
      expect((queued.state.queuedMessages as Array<{ id: string }>).map(row => row.id)).toEqual(['second', 'withdraw'])
      expect(await node.runtime.callOperation(session.sessionId, 'session.dequeue', { clientMessageId: 'withdraw' })).toEqual({ removed: true })
      release()
      await until(() => node.runtime.get(session.sessionId)?.status === 'idle')
      expect(inputs).toEqual(['first', 'second'])
      const consumed = node.runtime.load({ sessionId: session.sessionId })
      expect(consumed.state.queuedMessages).toEqual([])
      expect(consumed.messages.filter(row => row.role === 'user').map(row => row.id)).toEqual(['first', 'second'])
    } finally { release(); await node.runtime.dispose() }
  })

  it('reports cursor one-shot turns without compact, steer, or extra roots', async () => {
    const node = boot(dbPath(), async input => { input.onInputAccepted?.(); return { finalText: 'done' } })
    const session = node.runtime.create({ projectId: 'p', harnessId: 'cursor' })
    await node.runtime.send({ sessionId: session.sessionId, text: 'hi', clientMessageId: 'hi', client, ...lease })
    await until(() => node.runtime.get(session.sessionId)?.status === 'idle')
    expect(node.runtime.load({ sessionId: session.sessionId }).state.runtimeCapabilities).toMatchObject({
      harnessId: 'cursor',
      supportsQueuedSteer: false,
      supportsCompact: false,
      supportsAdditionalDirs: false,
    })
    await node.runtime.dispose()
  })

  it('shows a controller that attaches during a runtime handoff wait the banner, cleared by Stop', async () => {
    const node = boot(dbPath(), input => {
      input.onAgentEvent?.({ type: 'runtime_handoff', waiting: true })
      return new Promise((_, reject) => input.signal.addEventListener('abort', () => reject(new Error('Codex request interrupted')), { once: true }))
    })
    const session = node.runtime.create({ projectId: 'p', harnessId: 'codex' })
    await node.runtime.send({ sessionId: session.sessionId, text: 'hi', clientMessageId: 'hi', client, ...lease })
    await until(() => node.runtime.load({ sessionId: session.sessionId }).state.runtimeHandoffWaiting === true)
    await node.runtime.interrupt(session.sessionId, client, lease.leaseId, lease.generation)
    expect(node.runtime.load({ sessionId: session.sessionId }).state.runtimeHandoffWaiting).toBe(false)
    await node.runtime.dispose()
  })

  it('retains an idle provider warning across restart without turning it into user input', async () => {
    const path = dbPath()
    let emitAmbient: ((event: AgentEvent) => void) | undefined
    const node = boot(path, async ({ onAmbientEvent }) => { emitAmbient = onAmbientEvent; return { finalText: 'done' } })
    const session = node.runtime.create({ projectId: 'p', harnessId: 'claude' })
    await node.runtime.send({ sessionId: session.sessionId, text: 'hi', clientMessageId: 'u1', client, ...lease })
    await until(() => node.runtime.get(session.sessionId)?.status === 'idle')
    const message: ChatMessage = { id: 'storage-warning', role: 'assistant', providerId: 'system', status: 'complete',
      content: [{ type: 'text', text: 'The native transcript could not be saved' }], createdAt: new Date().toISOString(),
      metadata: { systemNotice: { source: 'Claude Code', level: 'warning', code: 'EDQUOT' } } }
    const updatedAt = node.runtime.get(session.sessionId)?.updatedAt
    emitAmbient!({ type: 'user_message_appended', message })
    expect(node.runtime.get(session.sessionId)?.updatedAt).toBe(updatedAt)
    expect(node.runtime.get(session.sessionId)?.transcript.some(row => row.id === message.id)).toBe(false)
    expect(node.runtime.messages(session.sessionId).find(row => row.id === message.id)).toMatchObject(message)
    await node.runtime.dispose()
    node.db.close()
    const restarted = boot(path)
    expect(restarted.runtime.messages(session.sessionId).find(row => row.id === message.id)).toMatchObject(message)
    expect(restarted.runtime.get(session.sessionId)?.status).toBe('idle')
    await restarted.runtime.dispose()
  })

  it('persists a provider warning while the node and session are closing', async () => {
    const path = dbPath()
    let emit: ((event: AgentEvent) => void) | undefined
    const message: ChatMessage = { id: 'exit-warning', role: 'assistant', providerId: 'system', status: 'complete', createdAt: new Date().toISOString(),
      content: [{ type: 'text', text: 'Storage failure' }], metadata: { systemNotice: { source: 'Claude Code', level: 'warning' } } }
    const runner: TurnRunner = Object.assign(async ({ onAmbientEvent }: Parameters<TurnRunner>[0]) => {
      emit = onAmbientEvent
      return { finalText: 'done' }
    }, { disposeAll: async () => { emit?.({ type: 'user_message_appended', message }) } })
    const node = boot(path, runner)
    const session = node.runtime.create({ projectId: 'p', harnessId: 'claude' })
    await node.runtime.send({ sessionId: session.sessionId, text: 'hi', clientMessageId: 'u1', client, ...lease })
    await until(() => node.runtime.get(session.sessionId)?.status === 'idle')
    node.runtime.close(session.sessionId)
    await node.runtime.dispose()
    expect(node.runtime.messages(session.sessionId).find(row => row.id === message.id)).toMatchObject(message)
    node.db.close()
    const restarted = boot(path)
    expect(restarted.runtime.messages(session.sessionId).find(row => row.id === message.id)).toMatchObject(message)
    await restarted.runtime.dispose()
  })

  it('fills ACP model names from the catalog when a cold checkpoint stored none', async () => {
    const path = dbPath()
    const node = boot(path, async ({ onAgentEvent }) => {
      onAgentEvent?.({
        type: 'acp_models',
        models: [{ id: 'grok-4', name: 'Grok 4', description: '' }],
        selectedModelId: 'grok-4',
        configId: 'cfg',
        status: 'ready',
        agentId: 'grok',
      })
      return { finalText: 'ok', providerResume: null }
    })
    const session = node.runtime.create({ projectId: 'p', harnessId: 'acp' })
    await node.runtime.send({ sessionId: session.sessionId, text: 'hi', clientMessageId: 'u1', client, ...lease })
    await until(() => node.runtime.get(session.sessionId)?.status === 'idle')
    const warm = node.runtime.load({ sessionId: session.sessionId }).state as { acpModels?: unknown }
    expect(warm.acpModels).toEqual([{ id: 'grok-4', name: 'Grok 4', description: '' }])
    const stored = node.db.prepare(`SELECT models_json FROM acp_agent_models WHERE agent_id = ?`).get('grok') as { models_json: string } | undefined
    expect(JSON.parse(stored?.models_json ?? '[]')).toEqual([{ id: 'grok-4', name: 'Grok 4', description: '' }])
    await node.runtime.dispose()
    const row = node.db.prepare(`SELECT state_json FROM session_read_models WHERE session_id = ?`).get(session.sessionId) as { state_json: string }
    const state = JSON.parse(row.state_json) as { acpModels: unknown[]; acpModelsStatus?: string }
    state.acpModels = []
    state.acpModelsStatus = 'idle'
    node.db.prepare(`UPDATE session_read_models SET state_json = ? WHERE session_id = ?`).run(JSON.stringify(state), session.sessionId)
    node.db.close()

    const restarted = boot(path)
    const loaded = restarted.runtime.load({ sessionId: session.sessionId }).state as { acpModels?: unknown; acpModelsStatus?: string }
    expect(loaded.acpModels).toEqual([{ id: 'grok-4', name: 'Grok 4', description: '' }])
    expect(loaded.acpModelsStatus).toBe('ready')
    await restarted.runtime.dispose()
  })

  it('keeps native composer queue rows out of history, consumes a steer once and removes a cancelled row', async () => {
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const runner: TurnRunner = async input => {
      input.onInputAccepted?.()
      await hold
      return { finalText: 'done', providerResume: 'opencode:native' }
    }
    runner.steer = async (_session, input, delivery) => {
      expect(input.clientMessageId).toBe('steer')
      delivery.assertControl(); delivery.onInputAccepted(); delivery.onConsumed()
    }
    const node = boot(dbPath(), runner)
    const session = node.runtime.create({ projectId: 'p', harnessId: 'opencode' })
    try {
      await node.runtime.send({ sessionId: session.sessionId, text: 'first', clientMessageId: 'first', client, ...lease })
      await node.runtime.send({ sessionId: session.sessionId, text: 'steered', clientMessageId: 'steer', priority: 'next', client, ...lease })
      await node.runtime.send({ sessionId: session.sessionId, text: 'cancelled', clientMessageId: 'cancel', priority: 'next', client, ...lease })
      const queued = node.runtime.load({ sessionId: session.sessionId })
      expect(queued.messages.map(row => row.id)).toEqual(['first'])
      expect((queued.state.queuedMessages as Array<{ id: string }>).map(row => row.id)).toEqual(['steer', 'cancel'])
      await node.runtime.callOperation(session.sessionId, 'session.steer', { clientMessageId: 'steer' })
      await node.runtime.callOperation(session.sessionId, 'session.dequeue', { clientMessageId: 'cancel' })
      const consumed = node.runtime.load({ sessionId: session.sessionId })
      expect(consumed.messages.map(row => row.id)).toEqual(['first', 'steer'])
      expect(consumed.state.queuedMessages).toEqual([])
      release()
      await until(() => node.runtime.get(session.sessionId)?.status === 'idle')
      expect(node.runtime.get(session.sessionId)?.transcript.filter(row => row.role === 'user').map(row => row.id)).toEqual(['first', 'steer'])
    } finally { release(); await node.runtime.dispose() }
  })

  it('restores the OpenCode agent from SQLite and persists clearing it', async () => {
    const path = dbPath()
    const first = boot(path)
    const session = first.runtime.create({ projectId: 'p', harnessId: 'opencode', agent: 'build' })
    first.runtime.patchSettings(session.sessionId, { agent: 'plan' })
    await first.runtime.dispose()
    first.db.close()
    const second = boot(path)
    expect(second.runtime.get(session.sessionId)?.agent).toBe('plan')
    second.runtime.patchSettings(session.sessionId, { agent: null })
    expect(createSqliteSessionStore(second.db).loadAll()[0]?.agent).toBeNull()
    await second.runtime.dispose()
  })

  it('loads before and after stable anchors without losing the current turn outside a history window', async () => {
    const node = boot(dbPath(), scriptedTurn())
    const session = node.runtime.create({ projectId: 'p', harnessId: 'claude' })
    await node.runtime.send({ sessionId: session.sessionId, text: 'first', clientMessageId: 'u1', client, ...lease })
    await until(() => node.runtime.get(session.sessionId)?.status === 'idle')
    await node.runtime.send({ sessionId: session.sessionId, text: 'second', clientMessageId: 'u2', client, ...lease })
    await until(() => node.runtime.get(session.sessionId)?.status === 'idle')
    const before = node.runtime.load({ sessionId: session.sessionId, anchorId: 'u2', direction: 'before', limit: 2 })
    expect(before.messages.map(row => row.role)).toEqual(['user', 'assistant'])
    expect(before.activeTurn?.map(row => row.role)).toEqual(['user', 'assistant'])
    expect(before).toMatchObject({ before: null, after: 2 })
    const history = node.runtime.load({ sessionId: session.sessionId, anchorId: 'u2', direction: 'before', limit: 2, includeState: false })
    expect(history.messages).toEqual(before.messages)
    expect(history.cursor).toEqual(before.cursor)
    expect(history.state).toEqual({})
    expect(history.activeTurn).toBeUndefined()
    const after = node.runtime.load({ sessionId: session.sessionId, anchorId: 'u2', direction: 'after' })
    expect(after.messages.map(row => row.role)).toEqual(['assistant'])
    expect(after.activeTurn?.map(row => row.id)).toEqual(['u2'])
    expect(after.after).toBeNull()
    expect(() => node.runtime.load({ sessionId: session.sessionId, anchorId: 'missing' })).toThrow('History message no longer exists')
    await node.runtime.dispose()
  })

  it('keeps streamed text only in memory until its message commits, then from the checkpoint across a restart', async () => {
    const path = dbPath()
    const node = boot(path, scriptedTurn())
    const session = node.runtime.create({ projectId: 'p', harnessId: 'claude' })
    await node.runtime.send({ sessionId: session.sessionId, text: 'hi', clientMessageId: 'u1', client, ...lease })
    await until(() => node.runtime.get(session.sessionId)?.status === 'idle')

    const stored = node.events.listForSession(session.sessionId)
    expect(stored.some((e) => JSON.stringify(e.payload).includes('Hello'))).toBe(false)
    const assistant = node.runtime.load({ sessionId: session.sessionId }).messages.at(-1)!
    expect(textOf(assistant)).toBe('Hello world')
    node.db.close()

    const restarted = boot(path)
    const loaded = restarted.runtime.load({ sessionId: session.sessionId })
    expect(loaded.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(textOf(loaded.messages[1]!)).toBe('Hello world')
    expect(loaded.messages[1]!.content.map((b) => b.type)).toEqual(['tool_use', 'tool_result', 'text'])
  })

  it('serves the partial text of a message still streaming, at the version of its last event', async () => {
    const node = boot(dbPath(), scriptedTurn('complete'))
    const session = node.runtime.create({ projectId: 'p', harnessId: 'claude' })
    await node.runtime.send({ sessionId: session.sessionId, text: 'hi', clientMessageId: 'u1', client, ...lease })
    await until(() => node.events.streaming().length === 2)

    const loaded = node.runtime.load({ sessionId: session.sessionId })
    expect(textOf(loaded.messages.at(-1)!)).toBe('Hello world')
    expect(loaded.cursor).toEqual({ sequence: node.events.headSequence(), epoch: node.events.epoch, version: node.events.sessionVersion(session.sessionId) })
  })

  it('after a node is killed mid-turn keeps the finished tools and marks the turn interrupted', async () => {
    const path = dbPath()
    const node = boot(path, scriptedTurn('complete'))
    const session = node.runtime.create({ projectId: 'p', harnessId: 'claude' })
    await node.runtime.send({ sessionId: session.sessionId, text: 'hi', clientMessageId: 'u1', client, ...lease })
    await until(() => node.events.streaming().length === 2)
    node.db.close()

    const restarted = boot(path)
    const loaded = restarted.runtime.load({ sessionId: session.sessionId })
    const assistant = loaded.messages.at(-1)!
    expect(assistant.content.map((b) => b.type)).toEqual(['tool_use', 'tool_result'])
    expect(assistant.status).not.toBe('streaming')
    expect(loaded.state.status).toBe('idle')
  })

  it('builds a session logged before the read model from its stored deltas, once', () => {
    const path = dbPath()
    const node = boot(path)
    const session = node.runtime.create({ projectId: 'p', harnessId: 'claude' })
    // An older node stored every delta as a row, with no version.
    const insert = node.db.prepare(`INSERT INTO environment_events (event_id, timestamp, aggregate_type, aggregate_id, event_type, event_version, payload_json, environment_id)
      VALUES (?, 0, 'session', ?, ?, 1, ?, 'env')`)
    insert.run('e1', session.sessionId, 'session.user_message', JSON.stringify({ blockId: 'u1', text: 'hi' }))
    for (const [id, event] of [
      ['e2', { type: 'message_start', message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: new Date(0).toISOString() } }],
      ['e3', { type: 'content_delta', messageId: 'a1', delta: { type: 'text', text: 'old ' } }],
      ['e4', { type: 'content_delta', messageId: 'a1', delta: { type: 'text', text: 'answer' } }],
      ['e5', { type: 'message_complete', messageId: 'a1' }],
    ] as const) insert.run(id, session.sessionId, 'session.agent_event', JSON.stringify({ event }))
    node.db.prepare(`UPDATE sessions SET transcript_json = ? WHERE session_id = ?`).run(
      JSON.stringify([{ id: 'u1', role: 'user', text: 'hi', createdAt: 0 }, { id: 'a1', role: 'assistant', text: 'old answer', createdAt: 0 }]),
      session.sessionId,
    )
    node.db.prepare(`DELETE FROM session_read_models`).run()
    node.db.close()

    const restarted = boot(path)
    const loaded = restarted.runtime.load({ sessionId: session.sessionId })
    expect(loaded.messages.map((m) => [m.role, textOf(m)])).toEqual([['user', 'hi'], ['assistant', 'old answer']])
    expect(restarted.db.prepare(`SELECT COUNT(*) AS n FROM session_messages WHERE session_id = ?`).get(session.sessionId)).toEqual({ n: 2 })
  })

  it('reads a current cold checkpoint by index, equal to a full load, and does not write it back', async () => {
    const path = dbPath()
    const first = boot(path, scriptedTurn())
    const session = first.runtime.create({ projectId: 'p', harnessId: 'claude' })
    await first.runtime.send({ sessionId: session.sessionId, text: 'first', clientMessageId: 'u1', client, ...lease })
    await until(() => first.runtime.get(session.sessionId)?.status === 'idle')
    const stored = first.db.prepare(`SELECT COUNT(*) AS n FROM session_messages WHERE session_id = ?`).get(session.sessionId) as { n: number }
    const sample = first.db.prepare(`SELECT message_json FROM session_messages WHERE session_id = ? ORDER BY sort_order DESC LIMIT 1`).get(session.sessionId) as { message_json: string }
    await first.runtime.dispose()
    first.db.close()

    const db = openNodeDatabase(path)
    dbs.push(db)
    const insert = db.prepare(`INSERT INTO session_messages (session_id, message_id, sort_order, message_json) VALUES (?, ?, ?, ?)`)
    for (let i = 0; i < 300; i++) {
      const message = JSON.parse(sample.message_json) as { id: string }
      message.id = `extra-${i}`
      insert.run(session.sessionId, message.id, stored.n + i, JSON.stringify(message))
    }
    db.close()

    const second = boot(path)
    expect(second.runtime.detailMessage(session.sessionId, 'extra-10')?.id).toBe('extra-10')
    expect(second.runtime.detailMessage(session.sessionId, 'absent')).toBeNull()
    const total = stored.n + 300
    const cold = await second.runtime.readTranscriptWindow({
      sessionId: session.sessionId,
      includeState: true,
      read: (view) => ({
        count: view.transcript.count,
        rows: [0, total - 2, total - 1].map((index) => view.transcript.messageAt(index)),
        indexOf: view.transcript.indexOf('extra-10'),
        parsed: view.transcript.parsed?.() ?? null,
        state: view.state,
        cursor: view.cursor,
      }),
    })
    expect(cold).toMatchObject({ count: total, parsed: 3, indexOf: stored.n + 10 })
    expect(second.db.prepare(`SELECT COUNT(*) AS n FROM session_messages WHERE session_id = ?`).get(session.sessionId)).toEqual({ n: total })

    const full = second.runtime.load({ sessionId: session.sessionId, full: true })
    expect(cold.rows).toEqual([0, total - 2, total - 1].map((index) => full.messages[index]))
    expect(cold.state).toEqual(full.state)
    expect(cold.cursor).toEqual(full.cursor)

    const hot = await second.runtime.readTranscriptWindow({
      sessionId: session.sessionId,
      includeState: false,
      read: (view) => view.transcript.parsed?.() ?? 'memory',
    })
    expect(hot).toBe('memory')
    await second.runtime.dispose()
  })

  it('reads a checkpoint with later events as a full session, so no reduction runs over partial rows', async () => {
    const path = dbPath()
    const first = boot(path, scriptedTurn())
    const session = first.runtime.create({ projectId: 'p', harnessId: 'claude' })
    await first.runtime.send({ sessionId: session.sessionId, text: 'first', clientMessageId: 'u1', client, ...lease })
    await until(() => first.runtime.get(session.sessionId)?.status === 'idle')
    await first.runtime.dispose()
    first.db.close()

    const db = openNodeDatabase(path)
    dbs.push(db)
    new EventLog(db, 'env').appendSession({
      sessionId: session.sessionId,
      eventType: SESSION_DURABLE_EVENT.userMessage,
      payload: { blockId: 'later', text: 'after checkpoint' },
    })
    db.close()

    const second = boot(path)
    const opened = await second.runtime.readTranscriptWindow({
      sessionId: session.sessionId,
      includeState: true,
      read: (view) => {
        const last = view.transcript.messageAt(view.transcript.count - 1)
        return { parsed: view.transcript.parsed?.() ?? 'memory', id: last.id, text: textOf(last) }
      },
    })
    expect(opened).toEqual({ parsed: 'memory', id: 'later', text: 'after checkpoint' })
    await second.runtime.dispose()
  })
})
