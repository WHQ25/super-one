import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CollaborationStore, ensureCollaborationGrantUniqueness } from '@superone/runtime/collaboration'
import type { BotSpec } from '@superone/shared/bot'
import { COLLABORATION_TABLES_DDL, CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))

import { ensureBotsSchema, getBotSessionControl, markBotSession, markGrantsBotParent } from '../db/db-bots'
import { BotService } from './bot-service'
import { handbackBotWorkSession, setBotWorkControlChangeListener, takeOverBotWorkSession } from './bot-work'

let db: Database.Database
let home: string
const sent: Array<{ sessionId: string; content: string }> = []

const spec: BotSpec = {
  version: 1,
  name: 'CI Bot',
  description: 'Watches CI.',
  runtime: { harnessId: 'claude' },
  computer: { kind: 'host' },
}

function makeService(): BotService {
  return new BotService({
    superoneHome: () => home,
    isEnabled: () => true,
    defaultHarness: () => 'claude',
    getSession: () => null,
    disposeSession: async () => {},
    sendToSession: async (sessionId, content) => {
      sent.push({ sessionId, content })
    },
  })
}

beforeEach(() => {
  db = memorySqlite(`${CORE_TABLES_DDL}\n${COLLABORATION_TABLES_DDL}`)
  const outerTx = db.transaction.bind(db)
  let txDepth = 0
  db.transaction = (<A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
    if (txDepth > 0) return fn(...args)
    txDepth += 1
    try {
      return outerTx(fn)(...args)
    } finally {
      txDepth -= 1
    }
  }) as typeof db.transaction
  ensureCollaborationGrantUniqueness(db)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-work-control-'))
  sent.length = 0
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

describe('bot work session takeover and handback', () => {
  it('detaches spawn grant, marks user control, and notifies the bot on takeover', async () => {
    const bots = makeService()
    const bot = bots.create({ spec, skipGreeting: true })
    const homeThread = bots.ensureHomeThread(bot.id)

    db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('p1', '/work/app', 'app', '2026-01-01')").run()
    db.prepare("INSERT INTO sessions (id, project_id, title, created_at) VALUES ('work-1', 'p1', 'Fix CI', '2026-01-02')").run()
    markBotSession('work-1', { botId: bot.id, role: 'work' })

    const store = new CollaborationStore(db)
    const grantId = store.createGrant({
      kind: 'spawn',
      parentSessionId: homeThread.sessionId,
      childSessionId: 'work-1',
      agentId: 'claude',
      config: { launchId: 'launch-1', title: 'Fix CI' },
    })
    store.markStarted(grantId)
    markGrantsBotParent(homeThread.sessionId, ['launch-1'], bot.id)

    expect(getBotSessionControl('work-1')).toBe('bot')
    expect(store.spawnGrantForChild('work-1')).not.toBeNull()

    const res = await takeOverBotWorkSession(bots, 'work-1')
    expect(res).toEqual({ botControl: 'user' })
    expect(getBotSessionControl('work-1')).toBe('user')
    expect(store.spawnGrantForChild('work-1')).toBeNull()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.sessionId).toBe(homeThread.sessionId)
    expect(sent[0]?.content).toContain('took over work session "Fix CI" (work-1)')
  })

  it('re-attaches spawn grant, marks bot control, and notifies the bot on handback', async () => {
    const bots = makeService()
    const bot = bots.create({ spec, skipGreeting: true })
    const homeThread = bots.ensureHomeThread(bot.id)

    db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('p1', '/work/app', 'app', '2026-01-01')").run()
    db.prepare("INSERT INTO sessions (id, project_id, title, created_at) VALUES ('work-1', 'p1', 'Fix CI', '2026-01-02')").run()
    markBotSession('work-1', { botId: bot.id, role: 'work' })

    await takeOverBotWorkSession(bots, 'work-1')
    db.prepare("UPDATE sessions SET seen_completed_message_id = '' WHERE id = 'work-1'").run()
    sent.length = 0

    // A paused bot takes nothing back: the session stays the user's.
    await bots.setPaused(bot.id, true)
    await expect(handbackBotWorkSession(bots, 'work-1', 'msg-42')).rejects.toThrow('is paused. Resume it before handing this session back.')
    expect(getBotSessionControl('work-1')).toBe('user')
    await bots.setPaused(bot.id, false)

    const res = await handbackBotWorkSession(bots, 'work-1', 'msg-42')
    expect(res).toEqual({ botControl: 'bot' })
    expect(getBotSessionControl('work-1')).toBe('bot')
    const receiptRow = db.prepare('SELECT seen_completed_message_id FROM sessions WHERE id = ?').get('work-1') as { seen_completed_message_id: string | null }
    expect(receiptRow.seen_completed_message_id).toBeNull()

    const store = new CollaborationStore(db)
    const grant = store.spawnGrantForChild('work-1')
    expect(grant).not.toBeNull()
    expect(grant?.parent_session_id).toBe(homeThread.sessionId)
    const parsedConfig = JSON.parse(grant!.config_json) as Record<string, unknown>
    expect(parsedConfig.title).toBe('Fix CI')
    expect(parsedConfig.role).toBeUndefined()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.sessionId).toBe(homeThread.sessionId)
    expect(sent[0]?.content).toContain('handed control of work session "Fix CI" (work-1) back to you')
    expect(sent[0]?.content).toContain('msg-42')
  })

  it('rejects non-work sessions', async () => {
    const bots = makeService()
    const bot = bots.create({ spec, skipGreeting: true })
    const homeThread = bots.ensureHomeThread(bot.id)
    await expect(takeOverBotWorkSession(bots, homeThread.sessionId)).rejects.toThrow(/Not a bot work session/)
    await expect(handbackBotWorkSession(bots, homeThread.sessionId)).rejects.toThrow(/Not a bot work session/)
  })

  it('hands back a taken-over work session to its original supervising Home session A even after peer Home sessions B and C exist', async () => {
    const bots = makeService()
    const bot = bots.create({ spec, skipGreeting: true })
    const homeA = bots.ensureHomeThread(bot.id)
    const homeB = bots.createHomeSession(bot.id)
    const homeC = bots.createHomeSession(bot.id)
    expect(homeB.sessionId).not.toBe(homeA.sessionId)
    expect(homeC.sessionId).not.toBe(homeB.sessionId)

    db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('p1', '/work/app', 'app', '2026-01-01')").run()
    db.prepare("INSERT INTO sessions (id, project_id, title, created_at) VALUES ('work-a', 'p1', 'Worker A', '2026-01-02')").run()
    markBotSession('work-a', { botId: bot.id, role: 'work' })

    const store = new CollaborationStore(db)
    const grantId = store.createGrant({
      kind: 'spawn',
      parentSessionId: homeA.sessionId,
      childSessionId: 'work-a',
      agentId: 'claude',
      config: { launchId: 'launch-a', title: 'Worker A' },
    })
    store.markStarted(grantId)
    markGrantsBotParent(homeA.sessionId, ['launch-a'], bot.id)

    const controlEvents: Array<Record<string, unknown>> = []
    setBotWorkControlChangeListener((ev) => {
      controlEvents.push(ev as unknown as Record<string, unknown>)
    })
    try {
      await takeOverBotWorkSession(bots, 'work-a')
      expect(sent.at(-1)?.sessionId).toBe(homeA.sessionId)

      await handbackBotWorkSession(bots, 'work-a', 'resume note')
      const reattached = store.spawnGrantForChild('work-a')
      expect(reattached?.parent_session_id).toBe(homeA.sessionId)
      expect(sent.at(-1)?.sessionId).toBe(homeA.sessionId)
      expect(controlEvents.map((e) => e.reason)).toEqual(['takeover', 'handback'])
      expect(controlEvents[1]?.newParentSessionId).toBe(homeA.sessionId)
    } finally {
      setBotWorkControlChangeListener(null)
    }
  })

  it('never falls through to a user-authored Home forward when taking over a work session with no authorized active parent', async () => {
    const bots = makeService()
    const bot = bots.create({ spec, skipGreeting: true })
    const homeForwardCalls: string[] = []
    bots.setLifecycleListener({
      forwardHome: async ({ content }) => {
        homeForwardCalls.push(content)
        return { sessionId: null, entryId: 'e-unexpected', requestId: 'r-unexpected' }
      },
    })

    db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('p1', '/work/app', 'app', '2026-01-01')").run()
    db.prepare("INSERT INTO sessions (id, project_id, title, created_at) VALUES ('work-orphan', 'p1', 'Orphan Worker', '2026-01-02')").run()
    markBotSession('work-orphan', { botId: bot.id, role: 'work' })

    const res = await takeOverBotWorkSession(bots, 'work-orphan')
    expect(res).toEqual({ botControl: 'user' })
    expect(sent).toHaveLength(0)
    expect(homeForwardCalls).toHaveLength(0)
  })
})
