import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import { localDay } from '@superone/shared/usage-stats'
import { openNodeDatabase, type NodeDatabase } from '../db'
import { EventLog } from './event-log'
import { sessionReadModel } from './read-model'
import { SessionRuntime, type TurnRunner } from './session-runtime'
import { createSqliteSessionStore } from './sqlite-session-store'
import { queryUsageStats, recordSessionUsage } from './usage-stats'

const dirs: string[] = []
const dbs: NodeDatabase[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) if (db.open) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const client = { clientSessionId: 'c1' }
const lease = { leaseId: 'l1', generation: 'g1' }

function dbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'usage-stats-'))
  dirs.push(dir)
  return join(dir, 'node.db')
}

function boot(path: string, runner: TurnRunner) {
  const db = openNodeDatabase(path)
  dbs.push(db)
  const events = new EventLog(db, 'env')
  const runtime = new SessionRuntime(createSqliteSessionStore(db), events, { assertValid: () => {} }, 'env', runner, {
    readModel: sessionReadModel(db, events),
    runtimeReaperIntervalMs: 0,
  })
  return { db, runtime }
}

/** A Claude turn whose result reports the session's cumulative per-model totals. */
function claudeTurn(totals: () => { input: number; output: number }): TurnRunner {
  return async ({ messageId: id, onAgentEvent }) => {
    const messageId = id!
    const emit = (event: AgentEvent) => onAgentEvent?.(event)
    emit({ type: 'message_start', message: { id: messageId, role: 'assistant', status: 'streaming', content: [], createdAt: new Date().toISOString(), providerId: 'claude' } })
    emit({ type: 'content_delta', messageId, delta: { type: 'text', text: 'ok' } })
    const { input, output } = totals()
    emit({ type: 'message_complete', messageId, metadata: { modelUsage: {
      'claude-opus': { inputTokens: input, outputTokens: output, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0 },
    } } })
    return { finalText: 'ok', providerResume: null, skipAssistantTranscript: true }
  }
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5))
  expect(check()).toBe(true)
}

describe('node usage statistics', () => {
  it('records each committed turn once, across a restart', async () => {
    const path = dbPath()
    let turn = 0
    const runner = claudeTurn(() => { turn++; return { input: 100 * turn, output: 10 * turn } })
    const node = boot(path, runner)
    const { sessionId } = node.runtime.create({ projectId: 'p', harnessId: 'claude' })
    for (const text of ['one', 'two']) {
      await node.runtime.send({ sessionId, text, clientMessageId: text, client, ...lease })
      await until(() => node.runtime.get(sessionId)?.status === 'idle')
    }
    const today = localDay(new Date())
    const expected = {
      rows: [{ day: today, harness: 'claude', model: 'claude-opus', input_tokens: 200, output_tokens: 20, cache_read_tokens: 0, cache_creation_tokens: 0 }],
      counts: { sessions: 1, messages: 4 },
    }
    expect(queryUsageStats(node.db)).toEqual(expected)
    await node.runtime.dispose()
    node.db.close()

    const restarted = boot(path, runner)
    restarted.runtime.load({ sessionId })
    expect(queryUsageStats(restarted.db)).toEqual(expected)
    expect(queryUsageStats(restarted.db, { harness: 'codex' }).counts).toEqual({ sessions: 0, messages: 0 })
    expect(queryUsageStats(restarted.db, { from: '2000-01-01', to: '2000-01-02' }).rows).toEqual([])
    await restarted.runtime.dispose()
  })

  it('records an ACP turn with the cache reads and model its usage events carry', async () => {
    const node = boot(dbPath(), async ({ messageId: id, onAgentEvent }) => {
      const messageId = id!
      const emit = (event: AgentEvent) => onAgentEvent?.(event)
      emit({ type: 'message_start', message: { id: messageId, role: 'assistant', status: 'streaming', content: [], createdAt: new Date().toISOString(), providerId: 'acp' } })
      emit({ type: 'message_usage', messageId, inputTokens: 80, outputTokens: 20, cacheReadTokens: 500, model: 'grok-4.5' })
      emit({ type: 'message_complete', messageId })
      return { finalText: '', providerResume: null, skipAssistantTranscript: true }
    })
    const { sessionId } = node.runtime.create({ projectId: 'p', harnessId: 'acp-grok' })
    await node.runtime.send({ sessionId, text: 'go', clientMessageId: 'go', client, ...lease })
    await until(() => node.runtime.get(sessionId)?.status === 'idle')
    expect(queryUsageStats(node.db).rows).toEqual([{
      day: localDay(new Date()), harness: 'grok', model: 'grok-4.5',
      input_tokens: 80, output_tokens: 20, cache_read_tokens: 500, cache_creation_tokens: 0,
    }])
    await node.runtime.dispose()
  })

  it('keeps usage a rewritten session no longer holds', () => {
    const db = openNodeDatabase(dbPath())
    dbs.push(db)
    const createdAt = Date.now()
    const message = (input: number): ChatMessage => ({
      id: `m${input}`, role: 'assistant', status: 'complete', content: [], createdAt: new Date(createdAt).toISOString(), providerId: 'grok',
      metadata: { model: 'grok-4', usage: { inputTokens: input, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
    })
    db.prepare('INSERT INTO acp_session_agents (session_id, agent_id) VALUES (?, ?)').run('s1', 'grok')
    recordSessionUsage(db, 's1', { harnessId: 'acp', createdAt }, [message(30), message(20)])
    recordSessionUsage(db, 's1', { harnessId: 'acp', createdAt }, [message(30)])
    expect(queryUsageStats(db).rows).toEqual([
      expect.objectContaining({ harness: 'grok', model: 'grok-4', input_tokens: 50 }),
    ])
  })
})
