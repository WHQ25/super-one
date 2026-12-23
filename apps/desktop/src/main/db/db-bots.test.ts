import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import type { BotSpec } from '@superone/shared/bot'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('./database', () => ({ getDb: getDbMock }))

import {
  botForSession,
  archiveBotRow,
  botIdForProjectPath,
  deletedBotSessionIds,
  ensureBotsSchema,
  getDeletedBotRow,
  getMainBotRow,
  homeThreadUnread,
  incrementBotUnread,
  insertBotRow,
  listBotRows,
  listDeletedBotRows,
  markBotSession,
  newestBotSessionId,
  notBotOwnedSql,
  purgeDeletedBotRow,
  resetBotUnread,
  restoreBotRow,
  updateBotRow,
} from './db-bots'

const spec: BotSpec = { version: 1, name: 'Main', description: 'Manages bots.', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } }

let db: Database.Database

function addSession(id: string, projectId: string, createdAt: string): void {
  db.prepare('INSERT INTO sessions (id, project_id, created_at) VALUES (?, ?, ?)').run(id, projectId, createdAt)
}

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
})

describe('db-bots', () => {
  it('inserts a bot with a home project no list shows', () => {
    const bot = insertBotRow({ id: 'b1', slug: 'main', name: 'Main', isMain: true, spec, homePath: '/home/u/.superone/bots/b1' })
    expect(bot).toMatchObject({ id: 'b1', isMain: true, spec, homePath: '/home/u/.superone/bots/b1', reviewEnabled: true })
    expect(getMainBotRow()?.id).toBe('b1')
    expect(botIdForProjectPath('/home/u/.superone/bots/b1')).toBe('b1')
    const listed = db.prepare(`SELECT id FROM projects p WHERE ${notBotOwnedSql({ project: 'p' })}`).all()
    expect(listed).toEqual([])
  })

  it('allows one main bot only', () => {
    insertBotRow({ id: 'b1', slug: 'main', name: 'Main', isMain: true, spec, homePath: '/b1' })
    expect(() => insertBotRow({ id: 'b2', slug: 'x', name: 'X', isMain: true, spec, homePath: '/b2' })).toThrow()
    expect(listBotRows().map((row) => row.id)).toEqual(['b1'])
  })

  it('updates only the row the user confirmed against', () => {
    const bot = insertBotRow({ id: 'b1', slug: 'a', name: 'A', isMain: false, spec, homePath: '/b1' })
    expect(updateBotRow('b1', { name: 'B', spec: { ...spec, name: 'B' }, expectedUpdatedAt: 'stale' })).toBe(false)
    expect(updateBotRow('b1', { name: 'B', spec: { ...spec, name: 'B' }, expectedUpdatedAt: bot.updatedAt })).toBe(true)
    expect(listBotRows()[0]).toMatchObject({ name: 'B', spec: { name: 'B' } })
    expect(db.prepare('SELECT name FROM projects').get()).toEqual({ name: 'B' })
  })

  it('finds the Home Thread as the newest home session and counts its unread messages', () => {
    const bot = insertBotRow({ id: 'b1', slug: 'a', name: 'A', isMain: false, spec, homePath: '/b1' })
    addSession('old', bot.homeProjectId!, '2026-01-01T00:00:00.000Z')
    addSession('new', bot.homeProjectId!, '2026-01-02T00:00:00.000Z')
    addSession('run', bot.homeProjectId!, '2026-01-03T00:00:00.000Z')
    markBotSession('old', { botId: 'b1', role: 'home' })
    markBotSession('new', { botId: 'b1', role: 'home' })
    markBotSession('run', { botId: 'b1', role: 'run' })
    expect(newestBotSessionId('b1', 'home')).toBe('new')
    expect(botForSession('run')).toEqual({ botId: 'b1', role: 'run' })
    expect(incrementBotUnread('new')).toBe(true)
    expect(incrementBotUnread('new')).toBe(true)
    expect(incrementBotUnread('run')).toBe(false)
    expect(homeThreadUnread().get('b1')).toEqual({ sessionId: 'new', unread: 2 })
    expect(resetBotUnread('new')).toBe(true)
    expect(resetBotUnread('new')).toBe(false)
    expect(homeThreadUnread().get('b1')?.unread).toBe(0)
  })

  function botWithSessions() {
    const bot = insertBotRow({ id: 'b1', slug: 'a', name: 'A', isMain: false, spec, homePath: '/b1' })
    db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('repo', '/src/app', 'app', '2026-01-01')").run()
    addSession('home', bot.homeProjectId!, '2026-01-01T00:00:00.000Z')
    addSession('work', 'repo', '2026-01-02T00:00:00.000Z')
    addSession('users', 'repo', '2026-01-03T00:00:00.000Z')
    markBotSession('home', { botId: 'b1', role: 'home' })
    markBotSession('work', { botId: 'b1', role: 'work' })
    return bot
  }

  it('archives a deleted bot: out of every bot list, its definition kept, its home project still unlisted', () => {
    const bot = botWithSessions()
    expect(archiveBotRow('b1')).toEqual({ sessionIds: ['home', 'work'], keptProjectPaths: ['/src/app'], roomIds: [] })
    expect(listBotRows()).toEqual([])
    expect(listDeletedBotRows()).toMatchObject([{ id: 'b1', name: 'A', spec, homePath: '/b1' }])
    expect(getDeletedBotRow('b1')?.deletedAt).toBeTruthy()
    // The home is nobody's project and not an archived project either; the work session is the user's now.
    expect(db.prepare(`SELECT id FROM projects p WHERE ${notBotOwnedSql({ project: 'p' })}`).all()).toEqual([{ id: 'repo' }])
    expect(db.prepare('SELECT hidden_at FROM projects WHERE id = ?').get(bot.homeProjectId)).toEqual({ hidden_at: null })
    expect(botForSession('work')).toBeNull()
    expect(botForSession('home')).toEqual({ botId: 'b1', role: 'home' })
  })

  it('restores a deleted bot under its id, with the name and slug it is given', () => {
    botWithSessions()
    archiveBotRow('b1')
    insertBotRow({ id: 'b2', slug: 'a', name: 'A', isMain: false, spec, homePath: '/b2' })
    const restored = restoreBotRow('b1', { slug: 'a-2', spec: { ...spec, name: 'A (2)' } })
    expect(restored).toMatchObject({ id: 'b1', slug: 'a-2', name: 'A (2)', isMain: false, homePath: '/b1', spec: { name: 'A (2)' } })
    expect(listDeletedBotRows()).toEqual([])
    expect(db.prepare("SELECT name FROM projects WHERE path = '/b1'").get()).toEqual({ name: 'A (2)' })
    expect(restoreBotRow('b1', { slug: 'x', spec })).toBeNull()
  })

  it('purges a deleted bot with every session that ran in its home, and nothing else', () => {
    const bot = botWithSessions()
    archiveBotRow('b1')
    // A session someone filed in the home after the bot was deleted goes with the folder too.
    addSession('stray', bot.homeProjectId!, '2026-01-04T00:00:00.000Z')
    expect(deletedBotSessionIds('b1').sort()).toEqual(['home', 'stray', 'work'])
    const purged = purgeDeletedBotRow('b1')
    expect(purged.deletedSessionIds.sort()).toEqual(['home', 'stray', 'work'])
    expect(purged.projectPaths).toEqual(['/src/app'])
    expect(db.prepare('SELECT id FROM sessions').all()).toEqual([{ id: 'users' }])
    expect(db.prepare('SELECT id FROM projects').all()).toEqual([{ id: 'repo' }])
    expect(listDeletedBotRows()).toEqual([])
    expect(purgeDeletedBotRow('b1')).toEqual({ deletedSessionIds: [], projectPaths: [] })
  })

  it('finds those sessions on better-sqlite3, where a numbered placeholder is named', () => {
    const real = new Database(':memory:')
    try {
      real.exec(CORE_TABLES_DDL)
      db = real
      getDbMock.mockReturnValue(real)
      ensureBotsSchema(real)
      botWithSessions()
      archiveBotRow('b1')
      expect(deletedBotSessionIds('b1').sort()).toEqual(['home', 'work'])
      expect(purgeDeletedBotRow('b1').deletedSessionIds.sort()).toEqual(['home', 'work'])
      expect(real.prepare('SELECT id FROM sessions').all()).toEqual([{ id: 'users' }])
    } finally {
      real.close()
    }
  })
})
