import type Database from 'better-sqlite3'
import type { ChatMessage } from '@superone/shared/agent-types'
import { normalizeSearchPhrase, stripMarkdownForSearch } from '@superone/shared/search-match'
import { messageSearchText } from '@superone/shared/session-transcript-view'

type SqliteLike = Pick<Database.Database, 'exec' | 'prepare'>

const BACKFILL_DONE_KEY = 'search_index_backfill_done'
const BACKFILL_CURSOR_KEY = 'search_index_backfill_cursor'
const INDEX_VERSION_KEY = 'search_index_version'
export const SEARCH_INDEX_VERSION = '2'
const BACKFILL_BATCH_SIZE = 200
const BACKFILL_TICK_MS = 25
const BACKFILL_START_DELAY_MS = 1500
const MAX_INDEXED_BODY_CHARS = 16_000

const tableExistsCache = new WeakMap<object, boolean>()
const activeBackfills = new WeakSet<object>()

export function ensureSearchIndexSchema(db: SqliteLike): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at
      ON chat_messages(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bot_room_messages_created_at
      ON bot_room_messages(created_at DESC);

    CREATE TABLE IF NOT EXISTS search_message_texts (
      message_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL,
      body TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_search_message_texts_session
      ON search_message_texts(session_id);
    CREATE INDEX IF NOT EXISTS idx_search_message_texts_created
      ON search_message_texts(created_at DESC);
  `)

  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS search_messages_fts USING fts5(
        body,
        content='search_message_texts',
        content_rowid='rowid',
        tokenize='trigram'
      );

      CREATE TRIGGER IF NOT EXISTS trg_search_message_texts_ai
      AFTER INSERT ON search_message_texts BEGIN
        INSERT INTO search_messages_fts(rowid, body) VALUES (new.rowid, new.body);
      END;

      CREATE TRIGGER IF NOT EXISTS trg_search_message_texts_ad
      AFTER DELETE ON search_message_texts BEGIN
        INSERT INTO search_messages_fts(search_messages_fts, rowid, body)
        VALUES ('delete', old.rowid, old.body);
      END;

      CREATE TRIGGER IF NOT EXISTS trg_search_message_texts_au
      AFTER UPDATE ON search_message_texts BEGIN
        INSERT INTO search_messages_fts(search_messages_fts, rowid, body)
        VALUES ('delete', old.rowid, old.body);
        INSERT INTO search_messages_fts(rowid, body) VALUES (new.rowid, new.body);
      END;
    `)
  } catch {
    // FTS5 unavailable (e.g. no trigram tokenizer): searches fall back to LIKE scans
  }

  tableExistsCache.set(db, true)
}

export function hasSearchIndexTable(db: SqliteLike): boolean {
  const cached = tableExistsCache.get(db)
  if (cached !== undefined) return cached
  try {
    const row = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'search_message_texts'")
      .get() as { ok?: number } | undefined
    const exists = row?.ok === 1
    tableExistsCache.set(db, exists)
    return exists
  } catch {
    return false
  }
}

export function hasSearchFtsTable(db: SqliteLike): boolean {
  try {
    const row = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'search_messages_fts'")
      .get() as { ok?: number } | undefined
    return row?.ok === 1
  } catch {
    return false
  }
}

function readMetaValue(db: SqliteLike, key: string): string | undefined {
  try {
    const row = db
      .prepare('SELECT value FROM app_meta WHERE key = ?')
      .get(key) as { value?: string } | undefined
    return row?.value
  } catch {
    return undefined
  }
}

export function isSearchIndexBackfillComplete(db: SqliteLike): boolean {
  return (
    readMetaValue(db, BACKFILL_DONE_KEY) === '1'
    && readMetaValue(db, INDEX_VERSION_KEY) === SEARCH_INDEX_VERSION
  )
}

export function extractIndexedMessageBody(msg: ChatMessage): string {
  if (msg.role !== 'user' && msg.role !== 'assistant') return ''
  if (msg.providerId === 'system') return ''
  const text = stripMarkdownForSearch(messageSearchText(msg))
  if (!text) return ''
  return text.length > MAX_INDEXED_BODY_CHARS ? text.slice(0, MAX_INDEXED_BODY_CHARS) : text
}

export function extractIndexedBodyFromJson(
  row: { id: string; role: string; created_at: string; content_json: string; provider_id: string | null },
): string {
  if (row.role !== 'user' && row.role !== 'assistant') return ''
  if (row.provider_id === 'system') return ''
  try {
    const parsed = JSON.parse(row.content_json) as { content?: ChatMessage['content'] } | ChatMessage['content']
    const content = Array.isArray(parsed) ? parsed : parsed?.content ?? []
    const text = stripMarkdownForSearch(
      messageSearchText({
        id: row.id,
        role: row.role,
        status: 'complete',
        content,
        createdAt: row.created_at,
        providerId: row.provider_id ?? '',
      }),
    )
    if (!text) return ''
    return text.length > MAX_INDEXED_BODY_CHARS ? text.slice(0, MAX_INDEXED_BODY_CHARS) : text
  } catch {
    return ''
  }
}

export function syncSessionSearchIndex(
  db: SqliteLike,
  sessionId: string,
  messages: readonly ChatMessage[],
): void {
  if (!hasSearchIndexTable(db)) return
  db.prepare('DELETE FROM search_message_texts WHERE session_id = ?').run(sessionId)
  const insert = db.prepare(`
    INSERT OR REPLACE INTO search_message_texts (message_id, session_id, role, created_at, body)
    VALUES (?, ?, ?, ?, ?)
  `)
  for (const msg of messages) {
    const body = extractIndexedMessageBody(msg)
    if (!body) continue
    insert.run(msg.id, sessionId, msg.role, msg.createdAt, body)
  }
}

export function backfillSearchIndexBatch(
  db: Database.Database,
  batchSize = BACKFILL_BATCH_SIZE,
): { processed: number; done: boolean } {
  if (!hasSearchIndexTable(db)) return { processed: 0, done: true }
  if (isSearchIndexBackfillComplete(db)) return { processed: 0, done: true }

  const versionMismatch = readMetaValue(db, INDEX_VERSION_KEY) !== SEARCH_INDEX_VERSION
  const cursor = versionMismatch ? 0 : (Number.parseInt(readMetaValue(db, BACKFILL_CURSOR_KEY) ?? '0', 10) || 0)

  const rows = db.prepare(`
    SELECT m.rowid AS row_num, m.id, m.session_id, m.role, m.created_at, m.content_json, m.provider_id
    FROM chat_messages m
    JOIN sessions s ON s.id = m.session_id
    WHERE m.rowid > ?
    ORDER BY m.rowid ASC
    LIMIT ?
  `).all(cursor, batchSize) as Array<{
    row_num: number
    id: string
    session_id: string
    role: string
    created_at: string
    content_json: string
    provider_id: string | null
  }>

  const upsertMeta = db.prepare(`
    INSERT INTO app_meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `)

  if (rows.length === 0) {
    db.transaction(() => {
      upsertMeta.run(INDEX_VERSION_KEY, SEARCH_INDEX_VERSION)
      upsertMeta.run(BACKFILL_DONE_KEY, '1')
    })()
    return { processed: 0, done: true }
  }

  const upsertIndex = db.prepare(`
    INSERT INTO search_message_texts (message_id, session_id, role, created_at, body)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(message_id) DO UPDATE SET
      role = excluded.role,
      created_at = excluded.created_at,
      body = excluded.body
    WHERE search_message_texts.body <> excluded.body
  `)

  const lastRowId = rows[rows.length - 1]!.row_num
  const done = rows.length < batchSize

  const tx = db.transaction(() => {
    for (const row of rows) {
      const body = extractIndexedBodyFromJson(row)
      if (!body) continue
      upsertIndex.run(row.id, row.session_id, row.role, row.created_at, body)
    }
    upsertMeta.run(INDEX_VERSION_KEY, SEARCH_INDEX_VERSION)
    upsertMeta.run(BACKFILL_CURSOR_KEY, String(lastRowId))
    upsertMeta.run(BACKFILL_DONE_KEY, done ? '1' : '0')
  })

  tx()
  return { processed: rows.length, done }
}

export function scheduleSearchIndexBackfill(db: Database.Database): void {
  if (activeBackfills.has(db) || !hasSearchIndexTable(db) || isSearchIndexBackfillComplete(db)) return
  activeBackfills.add(db)

  const runTick = () => {
    try {
      const { done } = backfillSearchIndexBatch(db, BACKFILL_BATCH_SIZE)
      if (!done) {
        const timer = setTimeout(runTick, BACKFILL_TICK_MS)
        timer.unref?.()
      } else {
        activeBackfills.delete(db)
      }
    } catch {
      activeBackfills.delete(db)
    }
  }

  const starter = setTimeout(runTick, BACKFILL_START_DELAY_MS)
  starter.unref?.()
}

export function escapeSearchLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

function escapeFtsTerm(term: string): string {
  return `"${term.replace(/"/g, '""')}"`
}

export function buildFtsPhraseQuery(phrase: string): string | null {
  const normalized = normalizeSearchPhrase(phrase)
  if (normalized.length < 3) return null
  return escapeFtsTerm(normalized)
}

export function buildFtsTrigramQuery(
  terms: readonly string[],
  mode: 'and' | 'or' = 'and',
): string | null {
  const ftsTerms = terms.filter((term) => term.length >= 3)
  if (ftsTerms.length === 0) return null
  const op = mode === 'or' ? ' OR ' : ' AND '
  return ftsTerms.map(escapeFtsTerm).join(op)
}

export function canUseFtsForAllTerms(terms: readonly string[]): boolean {
  return terms.length > 0 && terms.every((term) => term.length >= 3)
}

export function runFtsTieredQuery<T extends { message_id: string; fts_rank?: number }>(
  terms: readonly string[],
  fullQuery: string,
  limit: number,
  fetchCap: number,
  execQuery: (ftsQuery: string, cap: number) => T[],
): T[] {
  const merged = new Map<string, T>()
  const addRows = (rows: T[]) => {
    for (const row of rows) {
      const existing = merged.get(row.message_id)
      if (!existing) {
        merged.set(row.message_id, row)
        continue
      }
      if (
        typeof row.fts_rank === 'number'
        && (typeof existing.fts_rank !== 'number' || row.fts_rank < existing.fts_rank)
      ) {
        merged.set(row.message_id, { ...existing, fts_rank: row.fts_rank })
      }
    }
  }

  if (terms.length > 1) {
    const phraseQuery = buildFtsPhraseQuery(fullQuery)
    if (phraseQuery) {
      addRows(execQuery(phraseQuery, Math.min(fetchCap, limit * 2)))
    }
    const andQuery = buildFtsTrigramQuery(terms, 'and')
    if (andQuery) {
      addRows(execQuery(andQuery, Math.min(fetchCap, limit * 3)))
    }
  }

  const orQuery = buildFtsTrigramQuery(terms, 'or')
  if (orQuery) {
    addRows(execQuery(orQuery, fetchCap))
  }

  return Array.from(merged.values())
}

export function buildLikeOrMatchSql(
  columns: readonly string[],
  terms: readonly string[],
  fullQuery?: string,
): {
  whereClause: string
  orderExpr: string
  whereParams: string[]
  orderParams: string[]
} {
  const perTermClauses: string[] = []
  const whereParams: string[] = []

  const buildSinglePatternClause = (pattern: string, targetParams: string[]): string => {
    if (columns.length === 1) {
      targetParams.push(pattern)
      return `${columns[0]} LIKE ? ESCAPE '\\'`
    }
    for (let i = 0; i < columns.length; i += 1) targetParams.push(pattern)
    return `(${columns.map((col) => `${col} LIKE ? ESCAPE '\\'`).join(' OR ')})`
  }

  for (const term of terms) {
    const pattern = `%${escapeSearchLike(term)}%`
    perTermClauses.push(buildSinglePatternClause(pattern, whereParams))
  }

  const whereClause = `(${perTermClauses.join(' OR ')})`
  const orderParts: string[] = []
  const orderParams: string[] = []

  const normalizedFull = fullQuery ? normalizeSearchPhrase(fullQuery) : ''
  if (terms.length > 1 && normalizedFull) {
    const phraseClause = buildSinglePatternClause(`%${escapeSearchLike(normalizedFull)}%`, orderParams)
    orderParts.push(`CASE WHEN ${phraseClause} THEN 1000 ELSE 0 END`)
  }

  for (let i = 0; i < terms.length; i += 1) {
    const pattern = `%${escapeSearchLike(terms[i]!)}%`
    const clause = buildSinglePatternClause(pattern, orderParams)
    orderParts.push(`CASE WHEN ${clause} THEN 1 ELSE 0 END`)
  }

  const orderExpr = `(${orderParts.join(' + ')})`
  return {
    whereClause,
    orderExpr,
    whereParams,
    orderParams,
  }
}
