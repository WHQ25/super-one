import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import {
  backfillSearchIndexBatch,
  ensureSearchIndexSchema,
  isSearchIndexBackfillComplete,
  syncSessionSearchIndex,
} from './db-search-index'
import { searchLocalSessionContent } from './db-session-content-search'

function createDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE projects (id TEXT PRIMARY KEY, path TEXT NOT NULL, name TEXT NOT NULL, owner_bot_id TEXT);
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
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      provider_id TEXT,
      content_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE bot_room_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      content TEXT NOT NULL,
      forwarded_json TEXT,
      created_at TEXT NOT NULL
    );
  `)
  ensureSearchIndexSchema(db as never)
  return db
}

describe('db-search-index FTS5 & backfill', () => {
  it('indexes synced messages for English and CJK FTS5 trigram queries, 2-char fallback, and cascades deletes', () => {
    const db = createDb()
    db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?)').run('p1', '/work/app', 'app', null)
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('s1', 'p1', 'Search Perf', 'claude', 'claude', null, 0, null, null)

    syncSessionSearchIndex(db as never, 's1', [
      {
        id: 'm1',
        role: 'assistant',
        status: 'complete',
        createdAt: '2026-12-04T08:00:00.000Z',
        providerId: 'claude',
        content: [
          { type: 'text', text: '优化全局搜索性能并引入 FTS5 索引与登录态缓存' },
          { type: 'tool_use', id: 'tu1', name: 'Read', input: { path: '/secret/tool_noise.ts' } },
        ],
      },
    ])

    const cjkFts = searchLocalSessionContent('全局搜索', 10, undefined, db as never)
    expect(cjkFts.map((h) => h.messageId)).toEqual(['m1'])

    const enFts = searchLocalSessionContent('FTS5', 10, undefined, db as never)
    expect(enFts.map((h) => h.messageId)).toEqual(['m1'])

    const shortCjk = searchLocalSessionContent('登录', 10, undefined, db as never)
    expect(shortCjk.map((h) => h.messageId)).toEqual(['m1'])

    const toolNoise = searchLocalSessionContent('tool_noise', 10, undefined, db as never)
    expect(toolNoise).toEqual([])

    db.prepare('DELETE FROM sessions WHERE id = ?').run('s1')
    expect(searchLocalSessionContent('全局搜索', 10, undefined, db as never)).toEqual([])
  })

  it('backfills existing chat_messages in batches and marks completion', () => {
    const db = createDb()
    const txDb = Object.assign(db, {
      transaction: <T,>(fn: () => T) => () => {
        db.exec('BEGIN')
        try {
          const result = fn()
          db.exec('COMMIT')
          return result
        } catch (err) {
          db.exec('ROLLBACK')
          throw err
        }
      },
    })

    db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?)').run('p1', '/work/app', 'app', null)
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('s1', 'p1', 'Legacy', 'claude', 'claude', null, 0, null, null)
    const insert = db.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, ?)')
    insert.run('m1', 's1', 'user', 'claude', JSON.stringify([{ type: 'text', text: 'First historical message about webpack' }]), '2026-12-01T00:00:00.000Z')
    insert.run('m2', 's1', 'assistant', 'claude', JSON.stringify([{ type: 'text', text: 'Second historical message about sqlite' }]), '2026-12-02T00:00:00.000Z')
    insert.run('m3', 's1', 'user', 'claude', JSON.stringify([{ type: 'text', text: 'Third historical message about electron' }]), '2026-12-03T00:00:00.000Z')

    expect(isSearchIndexBackfillComplete(db as never)).toBe(false)
    const b1 = backfillSearchIndexBatch(txDb as never, 2)
    expect(b1).toEqual({ processed: 2, done: false })
    expect(isSearchIndexBackfillComplete(db as never)).toBe(false)

    const b2 = backfillSearchIndexBatch(txDb as never, 2)
    expect(b2).toEqual({ processed: 1, done: true })
    expect(isSearchIndexBackfillComplete(db as never)).toBe(true)

    expect(searchLocalSessionContent('electron', 10, undefined, db as never).map((h) => h.messageId)).toEqual(['m3'])
    expect(searchLocalSessionContent('webpack', 10, undefined, db as never).map((h) => h.messageId)).toEqual(['m1'])

    const multiFts = searchLocalSessionContent('historical webpack', 10, undefined, db as never)
    expect(multiFts.map((h) => h.messageId)).toEqual(['m1', 'm3'])
    expect((multiFts[0]?.score ?? 0)).toBeGreaterThan(multiFts[1]?.score ?? 0)
  })

  it('strips Markdown during indexing, ranks exact spaced phrase ahead of scattered all-terms and newer partial hits, and reindexes stale v1 rows', () => {
    const db = createDb()
    const txDb = Object.assign(db, {
      transaction: <T,>(fn: () => T) => () => {
        db.exec('BEGIN')
        try {
          const result = fn()
          db.exec('COMMIT')
          return result
        } catch (err) {
          db.exec('ROLLBACK')
          throw err
        }
      },
    })

    db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?)').run('p1', '/work/app', 'app', null)
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('s1', 'p1', 'One', 'claude', 'claude', null, 0, null, null)
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('s2', 'p1', 'Two', 'claude', 'claude', null, 0, null, null)
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('s3', 'p1', 'Three', 'claude', 'claude', null, 0, null, null)

    const insert = db.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, ?)')
    insert.run('m-exact', 's1', 'assistant', 'claude', JSON.stringify([{ type: 'text', text: 'Run **git push** after [tests](https://secret.invalid/url)' }]), '2026-12-01T00:00:00.000Z')
    insert.run('m-all', 's2', 'assistant', 'claude', JSON.stringify([{ type: 'text', text: 'Use git status and git diff before you push changes' }]), '2026-12-02T00:00:00.000Z')
    insert.run('m-partial', 's3', 'assistant', 'claude', JSON.stringify([{ type: 'text', text: 'Remember to push tags to origin' }]), '2026-12-03T00:00:00.000Z')

    db.prepare("INSERT INTO app_meta (key, value) VALUES ('search_index_backfill_done', '1')").run()
    db.prepare("INSERT INTO search_message_texts VALUES ('m-exact', 's1', 'assistant', '2026-12-01T00:00:00.000Z', 'Run **git push** after [tests](https://secret.invalid/url)')").run()

    expect(isSearchIndexBackfillComplete(db as never)).toBe(false)
    expect(backfillSearchIndexBatch(txDb as never, 10)).toEqual({ processed: 3, done: true })
    expect(isSearchIndexBackfillComplete(db as never)).toBe(true)

    const ranked = searchLocalSessionContent('git push', 10, undefined, db as never)
    expect(ranked.map((h) => h.messageId)).toEqual(['m-exact', 'm-all', 'm-partial'])
    expect(ranked[0]!.snippet).toContain('git push')
    expect(ranked[0]!.snippet).not.toContain('**')
    expect(ranked[0]!.snippet).not.toContain('secret.invalid')
    expect(searchLocalSessionContent('secret.invalid', 10, undefined, db as never)).toEqual([])
  })
})
