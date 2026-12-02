import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('./database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))

import { settleRestartedTurn } from './db-sessions'

let db: Database.Database

beforeEach(() => {
  db = memorySqlite(`
    CREATE TABLE chat_messages (id TEXT, session_id TEXT, sort_order INTEGER, role TEXT, status TEXT, content_json TEXT, created_at TEXT);
  `)
  getDbMock.mockReturnValue(db)
  const add = db.prepare("INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, '[]', '2026-01-02')")
  add.run('earlier', 's1', 0, 'assistant', 'interrupted')
  add.run('ask', 's1', 1, 'user', 'interrupted')
  add.run('step', 's1', 2, 'assistant', 'complete')
  add.run('cut-off', 's1', 3, 'assistant', 'streaming')
  add.run('other', 's2', 0, 'assistant', 'interrupted')
})

function statuses(sessionId: string): Record<string, string> {
  const rows = db.prepare('SELECT id, status FROM chat_messages WHERE session_id = ?').all(sessionId) as Array<{ id: string; status: string }>
  return Object.fromEntries(rows.map((row) => [row.id, row.status]))
}

describe('settleRestartedTurn', () => {
  it('settles the last turn of the session and nothing before it', () => {
    settleRestartedTurn('s1')
    // A reply the user stopped earlier keeps its marker; another session is untouched.
    expect(statuses('s1')).toEqual({ earlier: 'interrupted', ask: 'complete', step: 'complete', 'cut-off': 'complete' })
    expect(statuses('s2')).toEqual({ other: 'interrupted' })
  })
})
