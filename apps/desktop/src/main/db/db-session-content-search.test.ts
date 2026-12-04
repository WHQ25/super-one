import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getDbMock } = vi.hoisted(() => ({
  getDbMock: vi.fn(),
}))

vi.mock('./database', () => ({
  getDb: getDbMock,
}))

import { searchLocalSessionContent } from './db-session-content-search'

function createTestDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      path TEXT NOT NULL,
      name TEXT NOT NULL,
      owner_bot_id TEXT
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT,
      provider_id TEXT,
      provider TEXT,
      acp_agent_id TEXT,
      is_hidden INTEGER DEFAULT 0,
      bot_id TEXT,
      bot_role TEXT
    );
    CREATE TABLE chat_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      provider_id TEXT,
      content_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `)
  return db
}

describe('searchLocalSessionContent', () => {
  beforeEach(() => {
    getDbMock.mockReset()
  })

  it('ranks messages with more matched terms ahead of newer partial hits, filters projects, and excludes hidden/bot rows', () => {
    const db = createTestDb()
    getDbMock.mockReturnValue(db)

    db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?)').run('p1', '/work/alpha', 'alpha', null)
    db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?)').run('p2', '/work/beta', 'beta', null)
    db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?)').run('pb', '/bots/main', 'main', 'bot-1')

    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('s1', 'p1', 'Auth refactor', 'claude', 'claude', null, 0, null, null)
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('s2', 'p2', 'Billing cleanup', 'codex', 'codex', null, 0, null, null)
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('s-hidden', 'p1', 'Hidden chat', 'claude', 'claude', null, 1, null, null)
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('s-bot', 'pb', 'Bot Home', 'claude', 'claude', null, 0, 'bot-1', 'home')

    const insertMsg = db.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, ?)')
    insertMsg.run('m1', 's1', 'assistant', 'claude', JSON.stringify([{ type: 'text', text: 'Updated OAuth refresh token handling in middleware.' }]), '2026-12-01T10:00:00.000Z')
    insertMsg.run('m2', 's2', 'user', 'codex', JSON.stringify([{ type: 'text', text: 'Check OAuth token expiry on invoice webhook.' }]), '2026-12-02T10:00:00.000Z')
    insertMsg.run('m3', 's-hidden', 'assistant', 'claude', JSON.stringify([{ type: 'text', text: 'OAuth refresh token secret' }]), '2026-12-03T10:00:00.000Z')
    insertMsg.run('m4', 's-bot', 'assistant', 'claude', JSON.stringify([{ type: 'text', text: 'OAuth refresh token from bot' }]), '2026-12-04T10:00:00.000Z')

    const allHits = searchLocalSessionContent('oauth token', 10)
    expect(allHits.map((h) => h.sessionId)).toEqual(['s2', 's1'])
    expect(allHits[0]?.folderPath).toBe('/work/beta')
    expect(allHits[1]?.snippet).toContain('OAuth refresh token')

    const scopedHits = searchLocalSessionContent('oauth token', 10, ['/work/alpha'])
    expect(scopedHits.map((h) => h.sessionId)).toEqual(['s1'])

    const multiTerm = searchLocalSessionContent('oauth middleware', 10)
    expect(multiTerm.map((h) => h.sessionId)).toEqual(['s1', 's2'])
    expect((multiTerm[0]?.score ?? 0)).toBeGreaterThan(multiTerm[1]?.score ?? 0)

    const partialSecondOnly = searchLocalSessionContent('nonexistent webhook', 10)
    expect(partialSecondOnly.map((h) => h.sessionId)).toEqual(['s2'])
    expect(partialSecondOnly[0]?.snippet).toContain('webhook')

    expect(searchLocalSessionContent('   ')).toEqual([])
  })
})
