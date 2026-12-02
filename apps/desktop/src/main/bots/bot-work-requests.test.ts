import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CollaborationStore, CollaborationWakeQueue, ensureCollaborationGrantUniqueness } from '@superone/runtime/collaboration'
import type { AgentEvent } from '@superone/shared/agent-types'
import type { BotSpec } from '@superone/shared/bot'
import { COLLABORATION_TABLES_DDL, CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))

import { ensureBotsSchema, markBotSession, markGrantsBotParent } from '../db/db-bots'
import { BotService } from './bot-service'
import { takeOverBotWorkSession } from './bot-work'
import { BotWorkRequests, setBotWorkRequests } from './bot-work-requests'

let db: Database.Database
let home: string
const queues: CollaborationWakeQueue[] = []

const spec = (name: string): BotSpec => ({ version: 1, name, description: name, runtime: { harnessId: 'claude' }, computer: { kind: 'host' } })
const permission = (requestId: string, request: Record<string, unknown> = {}): AgentEvent => ({
  type: 'permission_request',
  request: { requestId, toolName: 'Bash', input: { command: 'npm test' }, allowAlwaysAllow: true, ...request },
} as AgentEvent)
const question: AgentEvent = {
  type: 'ask_user_question',
  request: { requestId: 'q1', questions: [{ question: 'Which database?', header: 'DB', multiSelect: false, options: [{ label: 'Postgres', description: '' }] }] },
}
const plan: AgentEvent = { type: 'plan_approval', request: { requestId: 'pl1', planContent: 'Plan.', planFilePath: '/tmp/p.md', allowedPrompts: [] } }

/** One bot with a Home Thread and a work session it started, plus fake live sessions. */
function setup() {
  const bots = new BotService({ superoneHome: () => home, isEnabled: () => true, defaultHarness: () => 'claude', getSession: () => null, disposeSession: async () => {}, sendToSession: async () => {} })
  const bot = bots.create({ spec: spec('CI Bot'), skipGreeting: true })
  const parent = bots.ensureHomeThread(bot.id).sessionId
  const store = new CollaborationStore(db)
  db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('p1', '/work/app', 'app', '2026-01-01')").run()
  const work = (id: string, parentSessionId = parent, botId = bot.id) => {
    db.prepare("INSERT INTO sessions (id, project_id, title, created_at) VALUES (?, 'p1', 'Fix CI', '2026-01-02')").run(id)
    markBotSession(id, { botId, role: 'work' })
    store.markStarted(store.createGrant({ kind: 'spawn', parentSessionId, childSessionId: id, agentId: 'claude', config: { launchId: `launch-${id}`, title: 'Fix CI' } }))
    markGrantsBotParent(parentSessionId, [`launch-${id}`], botId)
  }
  work('work-1')
  const pending = new Map<string, AgentEvent[]>()
  const fake = (id: string) => ({
    cwd: join(home, 'checkout'),
    getPendingInteractions: () => pending.get(id) ?? [],
    respondToPermission: vi.fn((_requestId: string, _allow: boolean, _always?: boolean, _reason?: string) => true),
    respondToQuestion: vi.fn(),
    respondToPlanApproval: vi.fn(),
  })
  const live = new Map<string, ReturnType<typeof fake>>()
  let emit: (sessionId: string, event: AgentEvent, replay?: boolean) => void = () => {}
  // The real queue, with a recipient that never takes a turn: what is offered stays queued.
  const queue = new CollaborationWakeQueue(db as never, { admit: async () => {}, canAdmit: () => false, warn: () => {} })
  queues.push(queue)
  const wake = vi.fn((sessionId: string, notificationId: string, text: string) => queue.enqueue(sessionId, notificationId, text))
  const cancelWakes = vi.fn((sessionId: string, prefix: string) => queue.cancelQueued(sessionId, { prefixes: [prefix] }))
  const queued = () => (db.prepare("SELECT notification_id AS id FROM collaboration_wakes WHERE state = 'queued' ORDER BY rowid").all() as Array<{ id: string }>).map((row) => row.id)
  const grantOf = (sessionId: string) => store.spawnGrantForChild(sessionId)!.grant_id
  const requests = new BotWorkRequests({
    sessions: {
      getSession: (id: string) => {
        if (!live.has(id)) live.set(id, fake(id))
        return live.get(id)!
      },
      onAny: (handler: (sessionId: string, event: AgentEvent, replay: boolean) => void) => {
        emit = (sessionId, event, replay = false) => handler(sessionId, event, replay)
        return () => {}
      },
    } as never,
    bots,
    wake,
    cancelWakes,
  })
  requests.start()
  /** The work session raises `event` and waits on it. */
  const raise = (sessionId: string, event: AgentEvent, replay = false) => {
    pending.set(sessionId, [...(pending.get(sessionId) ?? []), event])
    emit(sessionId, event, replay)
  }
  return { bots, bot, parent, store, work, requests, wake, cancelWakes, queued, grantOf, raise, emit, pending, session: (id: string) => live.get(id)! }
}

beforeEach(() => {
  db = memorySqlite(`${CORE_TABLES_DDL}\n${COLLABORATION_TABLES_DDL}`)
  // Detaching a grant reads the mailbox inside its own transaction; the test database does not nest them.
  const outer = db.transaction.bind(db)
  let depth = 0
  db.transaction = (<A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
    if (depth > 0) return fn(...args)
    depth += 1
    try {
      return outer(fn)(...args)
    } finally {
      depth -= 1
    }
  }) as typeof db.transaction
  ensureCollaborationGrantUniqueness(db)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-work-requests-'))
})
afterEach(() => {
  for (const queue of queues.splice(0)) queue.dispose()
  setBotWorkRequests(null)
  rmSync(home, { recursive: true, force: true })
})

describe('a work session\'s requests', () => {
  it('become a turn of the session that started it, with the host\'s view of the path', () => {
    const { parent, wake, raise, grantOf } = setup()
    raise('work-1', permission('p1', { toolName: 'Write', blockedPath: '/etc/hosts', input: { file_path: '/etc/hosts' } }))
    expect(wake).toHaveBeenCalledTimes(1)
    const [sessionId, notificationId, text] = wake.mock.calls[0]!
    expect(sessionId).toBe(parent)
    expect(notificationId).toBe(`bot-work-request:work-1:p1:${grantOf('work-1')}`)
    expect(text).toContain('Your work session "Fix CI" (work-1) is waiting')
    expect(text).toContain('It asks permission to use the tool Write.')
    expect(text).toContain('/etc/hosts — OUTSIDE')
    // A path in the checkout or the bot's home is not flagged.
    raise('work-1', permission('p2', { blockedPath: 'src/a.ts' }))
    expect(wake.mock.calls[1]![2]).toContain('Path: src/a.ts')
    expect(wake.mock.calls[1]![2]).not.toContain('OUTSIDE')
  })

  it('stay with the user when the host raised them, the user controls the session, or the bot may not run', async () => {
    const { bots, bot, wake, raise, requests } = setup()
    raise('work-1', permission('h1', { requestKind: 'bot_confirm', serverName: 'superone' }))
    raise('work-1', permission('h2', { requiresHumanApproval: true }))
    raise('work-1', permission('h3', { toolName: 'mcp__superone__miniapp_call', serverName: 'superone' }))
    raise('work-1', permission('r1'), true)
    raise('plain', permission('x1'))
    expect(wake).not.toHaveBeenCalled()
    // A host confirm cannot be answered by id, though a session resolves it by the same call.
    expect(requests.answer(bots.ensureHomeThread(bot.id).sessionId, { sessionId: 'work-1', requestId: 'h1', decision: 'allow' })).toEqual({ status: 'error', message: expect.stringContaining('needs the user') })

    void bots.setPaused(bot.id, true)
    raise('work-1', permission('p1'))
    expect(wake).not.toHaveBeenCalled()
    expect(requests.answer(bots.ensureHomeThread(bot.id).sessionId, { sessionId: 'work-1', requestId: 'p1', decision: 'allow' }).status).toBe('error')
  })

  it('are decided by the parent, with nothing saved', () => {
    const { parent, requests, raise, session } = setup()
    raise('work-1', permission('p1'))
    raise('work-1', question)
    raise('work-1', plan)
    expect(requests.pending(parent).map((item) => [item.sessionId, item.requestId, item.kind])).toEqual([['work-1', 'p1', 'permission'], ['work-1', 'q1', 'question'], ['work-1', 'pl1', 'plan']])

    expect(requests.answer(parent, { sessionId: 'work-1', requestId: 'p1', decision: 'deny', reason: ' Use the test script instead. ' })).toEqual({ status: 'ok', outcome: 'denied' })
    expect(session('work-1').respondToPermission).toHaveBeenCalledWith('p1', false, false, 'Use the test script instead.')
    expect(requests.answer(parent, { sessionId: 'work-1', requestId: 'p1', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'allowed' })
    expect(session('work-1').respondToPermission).toHaveBeenLastCalledWith('p1', true, false, undefined)
    expect(requests.answer(parent, { sessionId: 'work-1', requestId: 'p1' }).status).toBe('error')

    expect(requests.answer(parent, { sessionId: 'work-1', requestId: 'q1', answers: [] }).status).toBe('error')
    expect(requests.answer(parent, { sessionId: 'work-1', requestId: 'q1', answers: ['Postgres'] })).toEqual({ status: 'ok', outcome: 'answered' })
    expect(session('work-1').respondToQuestion).toHaveBeenCalledWith('q1', { 'Which database?': 'Postgres' })

    expect(requests.answer(parent, { sessionId: 'work-1', requestId: 'pl1', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'allowed' })
    expect(session('work-1').respondToPlanApproval).toHaveBeenCalledWith('pl1', true, undefined)
  })

  it('report a request someone already answered, and withdraw its queued turn', () => {
    const { parent, requests, raise, emit, pending, queued, grantOf, session } = setup()
    raise('work-1', permission('p1'))
    raise('work-1', permission('p10'))
    pending.set('work-1', [])
    emit('work-1', { type: 'interaction_resolved', interactionType: 'permission', requestId: 'p1' })
    // Only that request's turn: p10 shares the prefix of its id, not its turn.
    expect(queued()).toEqual([`bot-work-request:work-1:p10:${grantOf('work-1')}`])
    expect(requests.answer(parent, { sessionId: 'work-1', requestId: 'p1', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'already_answered' })
    // The user answered between the listing and the response.
    raise('work-1', permission('p2'))
    session('work-1').respondToPermission.mockReturnValueOnce(false)
    expect(requests.answer(parent, { sessionId: 'work-1', requestId: 'p2', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'already_answered' })
  })

  it('are refused to any session but the one that started the work session', () => {
    const { bots, bot, parent, requests, raise, work } = setup()
    raise('work-1', permission('p1'))
    const answer = (callerSessionId: string, sessionId = 'work-1') => requests.answer(callerSessionId, { sessionId, requestId: 'p1', decision: 'allow' })
    // Another session of the same bot, such as a room seat.
    const seat = bots.createBotSession(bot, 'room', 'Seat')
    expect(answer(seat)).toEqual({ status: 'error', message: expect.stringContaining('not a work session you started') })
    expect(requests.pending(seat)).toEqual([])
    // Another bot, and that bot's own work session of this bot's parent.
    const other = bots.create({ spec: spec('Other'), skipGreeting: true })
    const otherHome = bots.ensureHomeThread(other.id).sessionId
    expect(answer(otherHome).status).toBe('error')
    work('work-2', parent, other.id)
    raise('work-2', permission('p1'))
    expect(answer(parent, 'work-2').status).toBe('error')
    // A work session cannot answer for another.
    expect(answer('work-1').status).toBe('error')
    expect(answer('plain', 'plain').status).toBe('error')
    expect(answer(parent)).toEqual({ status: 'ok', outcome: 'allowed' })
  })

  it('go to the user once the user takes the session over, and back to the bot on a rescan', async () => {
    const { bots, parent, requests, raise, wake, queued, grantOf, store, session } = setup()
    setBotWorkRequests(requests)
    raise('work-1', permission('p1'))
    expect(queued()).toHaveLength(1)
    await takeOverBotWorkSession(bots, 'work-1')
    expect(queued()).toEqual([])
    expect(requests.answer(parent, { sessionId: 'work-1', requestId: 'p1', decision: 'allow' })).toEqual({ status: 'error', message: expect.stringContaining('user took this work session over') })
    expect(session('work-1').respondToPermission).not.toHaveBeenCalled()
    expect(requests.pending(parent)).toEqual([])
    raise('work-1', permission('p2'))
    expect(wake).toHaveBeenCalledTimes(1)

    // Handed back: a new grant, bot control, and what still waits is offered again.
    db.prepare("UPDATE sessions SET bot_control = 'bot' WHERE id = 'work-1'").run()
    store.markStarted(store.createGrant({ kind: 'spawn', parentSessionId: parent, childSessionId: 'work-1', agentId: 'claude', config: { launchId: 'handback', title: 'Fix CI' } }))
    requests.rescan('work-1')
    // The withdrawn turn of p1 does not swallow the new offer: the grant is new, so is the id.
    expect(queued()).toEqual(['p1', 'p2'].map((id) => `bot-work-request:work-1:${id}:${grantOf('work-1')}`))
  })
})
