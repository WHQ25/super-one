import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { BotSpec } from '@superone/shared/bot'
import { CORE_TABLES_DDL, memorySqlite } from './test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('./database', () => ({ getDb: getDbMock }))

import {
  botForSession,
  botIdForProjectPath,
  deleteBotRow,
  ensureBotsSchema,
  getMainBotRow,
  homeThreadUnread,
  incrementBotUnread,
  insertBotRow,
  listBotRows,
  markBotSession,
  newestBotSessionId,
  notBotOwnedSql,
  resetBotUnread,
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

  it('deletes the bot with its project and sessions', () => {
    const bot = insertBotRow({ id: 'b1', slug: 'a', name: 'A', isMain: false, spec, homePath: '/b1' })
    addSession('s1', bot.homeProjectId!, '2026-01-01T00:00:00.000Z')
    markBotSession('s1', { botId: 'b1', role: 'home' })
    expect(deleteBotRow('b1', { deleteData: true })).toEqual({ sessionIds: ['s1'], deletedSessionIds: ['s1'], keptProjectPaths: [] })
    expect(listBotRows()).toEqual([])
    expect(db.prepare('SELECT COUNT(*) AS n FROM projects').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 })
  })
})
