import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from './test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('./database', () => ({ getDb: getDbMock }))
vi.mock('./logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))
vi.mock('./app-settings-service', () => ({ dropMiniAppOrderBucket: vi.fn() }))

import { ensureBotsSchema, homeThreadUnread, insertBotRow, markBotSession } from './db-bots'
import { listPinnedSessions, listSettledSessions, searchSessionsByTitle, setSessionSeenReceipt } from './db-sessions'
import { getRecentFolders } from './recent-folders'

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
