import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CollaborationStore, ensureCollaborationGrantUniqueness } from '@superone/runtime/collaboration'
import type { AgentEvent } from '@superone/shared/agent-types'
import type { BotSpec } from '@superone/shared/bot'
import { COLLABORATION_TABLES_DDL, CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))

import { ensureBotsSchema, markBotSession, markGrantsBotParent } from '../db/db-bots'
import { collaborationWakeQueue, stopCollaborationWakes } from '../session/collaboration-wakes'
import type { SessionManager } from '../session/types'
import { _resetBotServiceForTests, configureBotService, type BotService } from './bot-service'
import { botPauseHooks, PAUSE_STOP_STATUS } from './bot-pause'

let db: Database.Database
let home: string
let bots: BotService
/** Every turn the host admitted, in order. */
const admitted: Array<{ sessionId: string; content: string }> = []
const streaming = new Set<string>()
const listeners = new Set<(sessionId: string, event: AgentEvent, replay: boolean) => void>()
const emit = (sessionId: string, event: Partial<AgentEvent> & { type: string }) => { for (const listener of listeners) listener(sessionId, event as AgentEvent, false) }

const spec: BotSpec = { version: 1, name: 'CI Bot', description: 'Watches CI.', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } }

function session(sessionId: string) {
  return {
    activityStatus: () => 'idle',
    isStreaming: () => streaming.has(sessionId),
    getPendingInteractions: () => [],
    snapshot: {},
    cwd: '/tmp',
    // Like a real stop: the turn ends, and the session says it was interrupted.
    interrupt: async () => {
      streaming.delete(sessionId)
      emit(sessionId, { type: 'message_interrupted' })
      emit(sessionId, { type: 'status_change', status: 'idle' } as never)
      return true
    },
    admitTaskNotification: async (content: string, options: { onInputAccepted?: () => void }) => {
      admitted.push({ sessionId, content })
      options.onInputAccepted?.()
    },
  }
}

const host = {
  getSession: (id: string) => session(id),
  resumeSession: (id: string) => session(id),
  onAny: (listener: (sessionId: string, event: AgentEvent, replay: boolean) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
} as unknown as SessionManager

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  db = memorySqlite(`${CORE_TABLES_DDL}\n${COLLABORATION_TABLES_DDL}`)
  ensureCollaborationGrantUniqueness(db)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-pause-'))
  admitted.length = 0
  streaming.clear()
  listeners.clear()
  bots = configureBotService({
    superoneHome: () => home,
    isEnabled: () => true,
    defaultHarness: () => 'claude',
    getSession: (id) => session(id),
    disposeSession: async () => {},
    ...botPauseHooks({ host, wakes: () => collaborationWakeQueue(host), requests: () => null, now: () => 42 }),
  })
})

afterEach(() => {
  stopCollaborationWakes()
  _resetBotServiceForTests()
  rmSync(home, { recursive: true, force: true })
})

describe('pausing a bot that is running a work session', () => {
  it('stops the session without waking the bot, then tells it on resume and lets it message the session again', async () => {
    const bot = bots.create({ spec, skipGreeting: true })
    const homeThread = bots.ensureHomeThread(bot.id).sessionId
    db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('p1', '/work/app', 'app', '2026-01-01')").run()
    db.prepare("INSERT INTO sessions (id, project_id, title, created_at) VALUES ('work-1', 'p1', 'Fix CI', '2026-01-02')").run()
    markBotSession('work-1', { botId: bot.id, role: 'work' })
    const store = new CollaborationStore(db)
    store.markStarted(store.createGrant({ kind: 'spawn', parentSessionId: homeThread, childSessionId: 'work-1', agentId: 'claude', config: { launchId: 'launch-1', title: 'Fix CI' } }))
    markGrantsBotParent(homeThread, ['launch-1'], bot.id)
    const queue = collaborationWakeQueue(host)
    streaming.add('work-1')

    expect(await bots.setPaused(bot.id, true)).toEqual({ stoppedWorkSessions: 1 })
    expect(streaming.has('work-1')).toBe(false)
    queue.start()
    await settle()
    // The paused bot is told nothing yet, and mail for the stopped session waits too.
    queue.enqueue('work-1', 'collab-message:m1', 'Carry on with the tests.')
    queue.start()
    await settle()
    expect(admitted).toEqual([])

    await bots.setPaused(bot.id, false)
    await settle()
    const toBot = admitted.filter((turn) => turn.sessionId === homeThread)
    expect(toBot).toHaveLength(1)
    expect(toBot[0]!.content).toContain('work-1')
    expect(toBot[0]!.content).toContain(PAUSE_STOP_STATUS)
    // The stop had closed the session's mail; the resume opens it again.
    expect(admitted.filter((turn) => turn.sessionId === 'work-1')).toEqual([{ sessionId: 'work-1', content: 'Carry on with the tests.' }])
  })

  it('leaves a session the user stopped closed to mail, as before', async () => {
    const queue = collaborationWakeQueue(host)
    emit('plain-session', { type: 'message_interrupted' })
    queue.enqueue('plain-session', 'collab-message:m2', 'Still there?')
    queue.start()
    await settle()
    expect(admitted).toEqual([])
    // Output from the session itself opens it again.
    emit('plain-session', { type: 'message_complete' })
    await settle()
    expect(admitted).toEqual([{ sessionId: 'plain-session', content: 'Still there?' }])
  })
})
