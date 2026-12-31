import { describe, expect, it } from 'vitest'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'
import { ensureBotHomeSchema } from '../db/db-bot-home'
import { ensureBotsSchema } from '../db/db-bots'
import { ensureBotRoomsSchema } from '../db/db-bot-rooms'
import { ensureSearchIndexSchema } from '../db/db-search-index'
import { buildMatchSnippet, searchBotMessages } from './bot-message-search'

describe('buildMatchSnippet', () => {
  it('returns null when the query is not present', () => {
    expect(buildMatchSnippet('Hello world', 'missing')).toBeNull()
  })

  it('centers the snippet around a case-insensitive match with ellipses', () => {
    const text = `${'a'.repeat(60)}Deploy Pipeline Failed${'b'.repeat(60)}`
    const snippet = buildMatchSnippet(text, 'deploy pipeline')
    expect(snippet).not.toBeNull()
    expect(snippet!.startsWith('…')).toBe(true)
    expect(snippet!.endsWith('…')).toBe(true)
    expect(snippet).toContain('Deploy Pipeline Failed')
  })
})

describe('searchBotMessages', () => {
  const spec = {
    version: 1 as const,
    name: 'Release Bot',
    description: 'Releases',
    runtime: { harnessId: 'claude' as const },
    computer: { kind: 'host' as const },
  }

  it('searches public Home and room entries without exposing indexed or unindexed private messages', () => {
    const db = memorySqlite(`
      ${CORE_TABLES_DDL}
      CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE chat_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        provider_id TEXT
      );
    `)
    ensureBotsSchema(db)
    ensureBotRoomsSchema(db)
    ensureSearchIndexSchema(db)

    db.prepare(
      `INSERT INTO projects (id, path, name, added_at) VALUES ('proj-bot', '/bots/release', 'release', '2026-01-01')`,
    ).run()
    db.prepare(
      `INSERT INTO bots (id, slug, name, is_main, spec_json, home_project_id, created_at, updated_at) VALUES ('bot-1', 'release', 'Release Bot', 0, ?, 'proj-bot', '2026-01-01', '2026-01-01')`,
    ).run(JSON.stringify(spec))
    db.prepare(
      `INSERT INTO sessions (id, project_id, title, provider, bot_id, created_at) VALUES ('sess-1', 'proj-bot', 'Home', 'claude', 'bot-1', '2026-01-01')`,
    ).run()
    db.prepare(
      `INSERT INTO chat_messages (id, session_id, role, content_json, created_at, provider_id) VALUES ('msg-indexed', 'sess-1', 'assistant', ?, '2026-01-02T00:00:00.000Z', 'claude')`,
    ).run(JSON.stringify([{ type: 'text', text: 'canary rollout complete' }]))
    db.prepare(
      `INSERT INTO search_message_texts (message_id, session_id, role, created_at, body) VALUES ('msg-indexed', 'sess-1', 'assistant', '2026-01-02T00:00:00.000Z', 'canary rollout complete')`,
    ).run()
    db.prepare(
      `INSERT INTO chat_messages (id, session_id, role, content_json, created_at, provider_id) VALUES ('msg-fallback', 'sess-1', 'user', ?, '2026-01-03T00:00:00.000Z', 'local')`,
    ).run(JSON.stringify([{ type: 'text', text: 'trigger canary rollout now' }]))
    db.prepare(
      `INSERT INTO bot_rooms (id, name, last_seq, user_read_seq, bot_turns_since_user, created_at, updated_at) VALUES ('room-1', 'Release Room', 1, 0, 0, '2026-01-01', '2026-01-01')`,
    ).run()
    db.prepare(
      `INSERT INTO bot_room_messages (id, room_id, seq, sender_kind, sender_bot_id, content, mentions_json, created_at) VALUES ('room-msg-1', 'room-1', 1, 'bot', 'bot-1', 'canary rollout approved in room', '[]', '2026-01-04T00:00:00.000Z')`,
    ).run()

    ensureBotHomeSchema(db)
    db.prepare(`INSERT INTO bot_home_entries (entry_id, home_id, bot_id, position, author_kind, author_id, text, created_at, updated_at)
      VALUES (?, 'bot-home:bot-1', 'bot-1', ?, ?, 'b', ?, ?, '2026-01-05')`).run('post', 1, 'bot', 'canary rollout complete', '2026-01-02')
    db.prepare(`INSERT INTO bot_home_entries (entry_id, home_id, bot_id, position, author_kind, author_id, text, created_at, updated_at)
      VALUES (?, 'bot-home:bot-1', 'bot-1', ?, ?, 'u', ?, ?, '2026-01-05')`).run('question', 2, 'user', 'trigger canary rollout now', '2026-01-03')
    const hits = searchBotMessages('canary rollout', 10, db)
    expect(hits.filter((hit) => hit.kind === 'bot').every((hit) => hit.sessionId === 'bot-home:bot-1')).toBe(true)
    expect(hits.map((hit) => ({ kind: hit.kind, messageId: hit.messageId }))).toEqual([
      { kind: 'room', messageId: 'room-msg-1' },
      { kind: 'bot', messageId: 'question' },
      { kind: 'bot', messageId: 'post' },
    ])

    const ranked = searchBotMessages('canary approved', 10, db)
    expect(ranked.map((hit) => hit.messageId)).toEqual(['room-msg-1', 'question', 'post'])
    expect((ranked[0]?.score ?? 0)).toBeGreaterThan(ranked[1]?.score ?? 0)
  })
})
