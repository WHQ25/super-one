import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('./database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))
vi.mock('../app-settings-service', () => ({ dropMiniAppOrderBucket: vi.fn() }))

import { archiveBotRow, ensureBotsSchema, getBotSessionControl, homeThreadUnread, insertBotRow, listBotSessionsPage, markBotSession, setBotSessionControl } from './db-bots'
import { clearSessionUnread, listPinnedSessions, listSessionsForProjectId, listSettledSessions, searchSessionsByTitle, setSessionSeenReceipt } from './db-sessions'
import { getRecentFolders } from '../recent-folders'

let db: Database.Database

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('p1', '/work/app', 'app', '2026-01-01')").run()
  const bot = insertBotRow({ id: 'b1', slug: 'ci', name: 'CI', isMain: false, homePath: '/bots/b1', spec: { version: 1, name: 'CI', description: 'ci', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } } })
  const add = db.prepare('INSERT INTO sessions (id, project_id, title, created_at, is_pinned, is_settled) VALUES (?, ?, ?, ?, ?, ?)')
  add.run('user-pinned', 'p1', 'Fix login', '2026-01-02', 1, 0)
  add.run('user-settled', 'p1', 'Fix logout', '2026-01-03', 0, 1)
  add.run('bot-pinned', bot.homeProjectId, 'Fix bot', '2026-01-04', 1, 0)
  add.run('bot-settled', bot.homeProjectId, 'Fix bot old', '2026-01-05', 0, 1)
  markBotSession('bot-pinned', { botId: 'b1', role: 'home' })
  markBotSession('bot-settled', { botId: 'b1', role: 'home' })
})

describe('bots stay out of project lists', () => {
  it('leaves the bot home out of the project list', () => {
    expect(getRecentFolders().map((folder) => folder.path)).toEqual(['/work/app'])
  })

  it('leaves bot sessions out of pinned, settled and title search', () => {
    expect(listPinnedSessions().map((row) => row.sessionId)).toEqual(['user-pinned'])
    expect(listSettledSessions().sessions.map((row) => row.sessionId)).toEqual(['user-settled'])
    expect(listSettledSessions().total).toBe(1)
    expect(searchSessionsByTitle('fix').map((row) => row.sessionId).sort()).toEqual(['user-pinned', 'user-settled'])
    expect(searchSessionsByTitle('').map((row) => row.sessionId).sort()).toEqual(['user-pinned', 'user-settled'])
  })

  it('lists bot work sessions under their target project with botSource while keeping home/run/unattached out', () => {
    db.exec('CREATE TABLE IF NOT EXISTS session_collaboration_grants (child_session_id TEXT, parent_session_id TEXT, kind TEXT, config_json TEXT)')
    const bot = insertBotRow({ id: 'b2', slug: 'helper', name: 'Helper', isMain: false, homePath: '/bots/b2', spec: { version: 1, name: 'Helper', description: 'h', avatar: { preset: 'orb', color: '#10b981' }, runtime: { harnessId: 'claude' }, computer: { kind: 'host' } } })
    const add = db.prepare('INSERT INTO sessions (id, project_id, title, created_at, is_pinned, is_settled) VALUES (?, ?, ?, ?, ?, ?)')
    add.run('work-repo', 'p1', 'Fix repo tests', '2026-01-06', 1, 0)
    add.run('work-settled', 'p1', 'Fix repo old', '2026-01-07', 0, 1)
    add.run('run-repo', 'p1', 'Routine run', '2026-01-08', 0, 0)
    add.run('work-home', bot.homeProjectId, 'Fix bot memory', '2026-01-09', 0, 0)
    markBotSession('work-repo', { botId: 'b2', role: 'work' })
    markBotSession('work-settled', { botId: 'b2', role: 'work' })
    markBotSession('run-repo', { botId: 'b2', role: 'run' })
    markBotSession('work-home', { botId: 'b2', role: 'work' })
    db.prepare('INSERT INTO session_collaboration_grants (parent_session_id, child_session_id, kind) VALUES (?, ?, ?)').run('bot-pinned', 'work-repo', 'spawn')

    const active = listSessionsForProjectId('p1', 20, 0, { rootsOnly: true })
    expect(active.map((row) => row.sessionId)).toEqual(['work-repo', 'user-pinned'])
    expect(active[0]?.botSource).toEqual({ botId: 'b2', name: 'Helper', avatar: { preset: 'orb', color: '#10b981' } })
    expect(active[0]?.botControl).toBe('bot')
    expect(active[1]?.botControl).toBeUndefined()
    expect(getBotSessionControl('work-repo')).toBe('bot')
    expect(getBotSessionControl('user-pinned')).toBeNull()
    expect(getBotSessionControl('run-repo')).toBeNull()

    setBotSessionControl('work-repo', 'user')
    expect(getBotSessionControl('work-repo')).toBe('user')
    expect(listSessionsForProjectId('p1', 20, 0, { rootsOnly: true })[0]?.botControl).toBe('user')
    expect(listPinnedSessions()[0]?.botControl).toBe('user')
    expect(listSettledSessions().sessions[0]?.botControl).toBe('bot')
    expect(searchSessionsByTitle('fix').find((row) => row.sessionId === 'work-repo')?.botControl).toBe('user')
  })

  it('lists a deleted bot\'s kept work session in its project as a session of its own', () => {
    db.exec('CREATE TABLE IF NOT EXISTS session_collaboration_grants (child_session_id TEXT, parent_session_id TEXT, kind TEXT, config_json TEXT)')
    db.prepare('INSERT INTO sessions (id, project_id, title, created_at, is_pinned, is_settled) VALUES (?, ?, ?, ?, ?, ?)').run('work-repo', 'p1', 'Fix repo tests', '2026-01-06', 0, 0)
    markBotSession('work-repo', { botId: 'b1', role: 'work' })
    db.prepare('INSERT INTO session_collaboration_grants (parent_session_id, child_session_id, kind) VALUES (?, ?, ?)').run('bot-pinned', 'work-repo', 'spawn')
    // What `BotService.delete` does first (`detachBotWorkSession` → `detachSpawnGrant`): the grant
    // stops naming the child, or the kept session would stay a child of a Home Thread in a deleted bot's home.
    db.prepare("UPDATE session_collaboration_grants SET kind = 'handoff', child_session_id = NULL WHERE child_session_id = ?").run('work-repo')
    expect(archiveBotRow('b1')).toMatchObject({ keptProjectPaths: ['/work/app'] })
    const kept = listSessionsForProjectId('p1', 20, 0, { rootsOnly: true }).find((row) => row.sessionId === 'work-repo')
    expect(kept).toBeDefined()
    expect(kept?.botSource).toBeUndefined()
    expect(kept?.botControl).toBeUndefined()
    // The home stays the deleted bot's: no project list shows it, and it is not an archived project either.
    expect(db.prepare("SELECT hidden_at IS NOT NULL AS hidden, owner_bot_id FROM projects WHERE path = '/bots/b1'").get()).toMatchObject({ hidden: 0, owner_bot_id: 'b1' })
    expect(getRecentFolders().map((folder) => folder.path)).toEqual(['/work/app'])
  })

  it('never marks a bot-controlled work session unread, and clears unread on handback', () => {
    db.exec('CREATE TABLE IF NOT EXISTS session_collaboration_grants (child_session_id TEXT, parent_session_id TEXT, kind TEXT, config_json TEXT)')
    insertBotRow({ id: 'b2', slug: 'helper', name: 'Helper', isMain: false, homePath: '/bots/b2', spec: { version: 1, name: 'Helper', description: 'h', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } } })
    db.prepare('INSERT INTO sessions (id, project_id, title, created_at, is_pinned, is_settled) VALUES (?, ?, ?, ?, ?, ?)').run('work-1', 'p1', 'Fix tests', '2026-01-06', 1, 0)
    markBotSession('work-1', { botId: 'b2', role: 'work' })

    setSessionSeenReceipt('work-1', '')
    expect(listSessionsForProjectId('p1', 20, 0, { rootsOnly: true })[0]?.unread).toBeUndefined()
    expect(listPinnedSessions()[0]?.unread).toBeUndefined()

    db.prepare("UPDATE sessions SET seen_completed_message_id = '' WHERE id = 'work-1'").run()
    expect(listSessionsForProjectId('p1', 20, 0, { rootsOnly: true })[0]?.unread).toBeUndefined()

    setBotSessionControl('work-1', 'user')
    expect(listSessionsForProjectId('p1', 20, 0, { rootsOnly: true })[0]?.unread).toBe(true)

    clearSessionUnread('work-1')
    expect(listSessionsForProjectId('p1', 20, 0, { rootsOnly: true })[0]?.unread).toBeUndefined()
  })
})

describe('Home Thread unread count', () => {
  it('counts each reply that lands off screen and clears on read', () => {
    db.prepare("UPDATE sessions SET created_at = '2026-02-01' WHERE id = 'bot-pinned'").run()
    setSessionSeenReceipt('bot-pinned', '')
    setSessionSeenReceipt('bot-pinned', '')
    expect(homeThreadUnread().get('b1')?.unread).toBe(2)
    setSessionSeenReceipt('bot-pinned', 'msg-9')
    expect(homeThreadUnread().get('b1')?.unread).toBe(0)
  })
})

describe('listBotSessionsPage', () => {
  it('paginates active roots, nested work children without an 8-item cap, and combined settled sessions', () => {
    db.exec('CREATE TABLE IF NOT EXISTS session_collaboration_grants (child_session_id TEXT, parent_session_id TEXT, kind TEXT, config_json TEXT)')
    const botRow = db.prepare("SELECT home_project_id FROM bots WHERE id = 'b1'").get() as { home_project_id: string }
    const add = db.prepare('INSERT INTO sessions (id, project_id, title, created_at, is_pinned, is_settled) VALUES (?, ?, ?, ?, ?, ?)')
    add.run('home-active-2', botRow.home_project_id, 'Home 2', '2026-04-01', 0, 0)
    markBotSession('home-active-2', { botId: 'b1', role: 'home' })
    for (let i = 0; i < 12; i += 1) {
      const id = `work-child-${String(i).padStart(2, '0')}`
      add.run(id, 'p1', `Work child ${i}`, `2026-03-${String(i + 1).padStart(2, '0')}`, i === 11 ? 1 : 0, 0)
      markBotSession(id, { botId: 'b1', role: 'work' })
      db.prepare('INSERT INTO session_collaboration_grants (parent_session_id, child_session_id, kind) VALUES (?, ?, ?)').run('home-active-2', id, 'spawn')
    }
    add.run('work-orphan', 'p1', 'Work orphan', '2026-03-20', 0, 0)
    markBotSession('work-orphan', { botId: 'b1', role: 'work' })
    for (let i = 0; i < 4; i += 1) {
      const id = `work-settled-${String(i).padStart(2, '0')}`
      add.run(id, 'p1', `Work old ${i}`, `2026-02-${String(i + 1).padStart(2, '0')}`, 0, 1)
      markBotSession(id, { botId: 'b1', role: 'work' })
    }

    const activeRoots = listBotSessionsPage({ botId: 'b1', role: 'all', settled: false, limit: 10, offset: 0 })
    expect(activeRoots.total).toBe(3)
    expect(activeRoots.sessions.map((row) => row.sessionId)).toEqual(['home-active-2', 'work-orphan', 'bot-pinned'])
    expect(activeRoots.sessions[0]?.role).toBe('home')
    expect(activeRoots.sessions[0]?.childCount).toBe(12)
    expect(activeRoots.sessions[1]?.role).toBe('work')

    const childrenPage1 = listBotSessionsPage({ botId: 'b1', role: 'work', settled: false, parentSessionId: 'home-active-2', limit: 5, offset: 0 })
    expect(childrenPage1.total).toBe(12)
    expect(childrenPage1.hasMore).toBe(true)
    expect(childrenPage1.sessions.map((row) => row.sessionId)).toEqual([
      'work-child-11', 'work-child-10', 'work-child-09', 'work-child-08', 'work-child-07',
    ])
    expect(childrenPage1.sessions[0]?.isPinned).toBe(true)

    const childrenPage3 = listBotSessionsPage({ botId: 'b1', role: 'work', settled: false, parentSessionId: 'home-active-2', limit: 5, offset: 10 })
    expect(childrenPage3.hasMore).toBe(false)
    expect(childrenPage3.sessions.map((row) => row.sessionId)).toEqual(['work-child-01', 'work-child-00'])

    const settledAll = listBotSessionsPage({ botId: 'b1', role: 'all', settled: true, limit: 10, offset: 0 })
    expect(settledAll.total).toBe(5)
    expect(settledAll.hasMore).toBe(false)
    expect(settledAll.sessions.map((row) => row.sessionId)).toEqual([
      'work-settled-03', 'work-settled-02', 'work-settled-01', 'work-settled-00', 'bot-settled',
    ])
    expect(settledAll.sessions[0]?.role).toBe('work')
    expect(settledAll.sessions[4]?.role).toBe('home')
  })
})
