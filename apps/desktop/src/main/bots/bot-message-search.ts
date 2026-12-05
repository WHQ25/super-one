import type Database from 'better-sqlite3'
import type { BotMessageSearchHit } from '@superone/shared/bot-management'
import { readRoomForwarded, roomMessagePlainText } from '@superone/shared/bot-rooms'
import { buildMultiTermSnippet, tokenizeSearchQuery } from '@superone/shared/search-match'
import { getDb } from '../db/database'
import {
  buildLikeOrMatchSql,
  canUseFtsForAllTerms,
  hasSearchFtsTable,
  hasSearchIndexTable,
  isSearchIndexBackfillComplete,
  runFtsTieredQuery,
} from '../db/db-search-index'

type SqliteLike = Pick<Database.Database, 'exec' | 'prepare'>

const SNIPPET_RADIUS = 40
const MAX_LIMIT = 50
const DEFAULT_LIMIT = 20

function extractMessageText(raw: unknown): string {
  if (typeof raw === 'string') return raw
  const blocks = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { content?: unknown }).content)
      ? (raw as { content: unknown[] }).content
      : []
  return blocks
    .flatMap((block) => (
      block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string'
        ? [(block as { text: string }).text]
        : []
    ))
    .join('\n')
}

function roomRowText(row: { content: string; forwarded_json: string | null }): string {
  if (!row.forwarded_json) return row.content
  try {
    return roomMessagePlainText({ content: row.content, forwarded: readRoomForwarded(JSON.parse(row.forwarded_json)) })
  } catch {
    return row.content
  }
}

export function buildMatchSnippet(text: string, needle: string): string | null {
  const terms = tokenizeSearchQuery(needle)
  if (terms.length === 0) return null
  return buildMultiTermSnippet(text, terms, { fullQuery: needle, radius: SNIPPET_RADIUS })?.snippet ?? null
}

interface IndexedBotRow {
  message_id: string
  role: 'user' | 'assistant'
  body: string
  created_at: string
  session_id: string
  bot_id: string
  bot_name: string
  project_path: string
  fts_rank?: number
}

function queryIndexedBotMessages(
  db: SqliteLike,
  terms: string[],
  fullQuery: string,
  limit: number,
): IndexedBotRow[] {
  const fetchCap = Math.min(160, limit * 4)

  if (canUseFtsForAllTerms(terms) && hasSearchFtsTable(db)) {
    const stmt = db.prepare(`
      SELECT
        t.message_id,
        t.role,
        t.body,
        t.created_at,
        s.id AS session_id,
        b.id AS bot_id,
        b.name AS bot_name,
        p.path AS project_path,
        bm25(search_messages_fts) AS fts_rank
      FROM search_messages_fts
      JOIN search_message_texts t ON t.rowid = search_messages_fts.rowid
      JOIN sessions s ON s.id = t.session_id
      JOIN bots b ON b.id = s.bot_id
      JOIN projects p ON p.id = b.home_project_id
      WHERE search_messages_fts MATCH ?
        AND s.bot_id IS NOT NULL
      ORDER BY fts_rank ASC, t.created_at DESC
      LIMIT ?
    `)
    try {
      return runFtsTieredQuery(
        terms,
        fullQuery,
        limit,
        fetchCap,
        (ftsQuery, cap) => stmt.all(ftsQuery, cap) as IndexedBotRow[],
      )
    } catch {
      // FTS query failed (e.g. index unavailable): fall back to the LIKE scan below
    }
  }

  const likeSql = buildLikeOrMatchSql(['t.body'], terms, fullQuery)
  return db.prepare(`
    SELECT
      t.message_id,
      t.role,
      t.body,
      t.created_at,
      s.id AS session_id,
      b.id AS bot_id,
      b.name AS bot_name,
      p.path AS project_path
    FROM search_message_texts t
    JOIN sessions s ON s.id = t.session_id
    JOIN bots b ON b.id = s.bot_id
    JOIN projects p ON p.id = b.home_project_id
    WHERE s.bot_id IS NOT NULL
      AND ${likeSql.whereClause}
    ORDER BY ${likeSql.orderExpr} DESC, t.created_at DESC
    LIMIT ?
  `).all(...likeSql.whereParams, ...likeSql.orderParams, fetchCap) as IndexedBotRow[]
}

export function searchBotMessages(
  query: string,
  rawLimit = DEFAULT_LIMIT,
  dbOverride?: SqliteLike,
): BotMessageSearchHit[] {
  const needle = query.trim()
  if (!needle) return []
  const terms = tokenizeSearchQuery(needle)
  if (terms.length === 0) return []
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(rawLimit) || DEFAULT_LIMIT))
  const db = dbOverride ?? getDb()
  const hits: BotMessageSearchHit[] = []
  const seenMessageIds = new Set<string>()

  try {
    const indexed = hasSearchIndexTable(db)
    if (indexed) {
      const indexedRows = queryIndexedBotMessages(db, terms, needle, limit)
      for (const row of indexedRows) {
        if (seenMessageIds.has(row.message_id)) continue
        const match = buildMultiTermSnippet(row.body, terms, {
          fullQuery: needle,
          radius: SNIPPET_RADIUS,
          ftsRank: row.fts_rank,
        })
        if (!match) continue
        seenMessageIds.add(row.message_id)
        hits.push({
          kind: 'bot',
          messageId: row.message_id,
          botId: row.bot_id,
          botName: row.bot_name,
          sessionId: row.session_id,
          projectPath: row.project_path,
          role: row.role,
          snippet: match.snippet,
          createdAt: row.created_at,
          score: match.score,
        })
      }
    }

    if (!indexed || !isSearchIndexBackfillComplete(db)) {
      const likeSql = buildLikeOrMatchSql(['m.content_json'], terms, needle)
      const botRows = db.prepare(`
        SELECT
          m.id AS message_id,
          m.role,
          m.content_json,
          m.created_at,
          s.id AS session_id,
          b.id AS bot_id,
          b.name AS bot_name,
          p.path AS project_path
        FROM chat_messages m
        JOIN sessions s ON s.id = m.session_id
        JOIN bots b ON b.id = s.bot_id
        JOIN projects p ON p.id = b.home_project_id
        WHERE s.bot_id IS NOT NULL
          AND m.role IN ('user', 'assistant')
          AND COALESCE(m.provider_id, '') <> 'system'
          AND ${likeSql.whereClause}
        ORDER BY ${likeSql.orderExpr} DESC, m.created_at DESC
        LIMIT ?
      `).all(...likeSql.whereParams, ...likeSql.orderParams, limit * 4) as Array<{
        message_id: string
        role: 'user' | 'assistant'
        content_json: string
        created_at: string
        session_id: string
        bot_id: string
        bot_name: string
        project_path: string
      }>
      for (const row of botRows) {
        if (seenMessageIds.has(row.message_id)) continue
        let text = ''
        try {
          text = extractMessageText(JSON.parse(row.content_json))
        } catch {
          continue
        }
        const match = buildMultiTermSnippet(text, terms, { fullQuery: needle, radius: SNIPPET_RADIUS })
        if (!match) continue
        seenMessageIds.add(row.message_id)
        hits.push({
          kind: 'bot',
          messageId: row.message_id,
          botId: row.bot_id,
          botName: row.bot_name,
          sessionId: row.session_id,
          projectPath: row.project_path,
          role: row.role,
          snippet: match.snippet,
          createdAt: row.created_at,
          score: match.score,
        })
      }
    }
  } catch {
    // best effort: a failed session-message scan still returns the room hits below
  }

  try {
    const roomLikeSql = buildLikeOrMatchSql(['m.content', 'm.forwarded_json'], terms, needle)
    const roomRows = db.prepare(`
      SELECT
        m.id AS message_id,
        m.content,
        m.forwarded_json,
        m.created_at,
        r.id AS room_id,
        r.name AS room_name
      FROM bot_room_messages m
      JOIN bot_rooms r ON r.id = m.room_id
      WHERE ${roomLikeSql.whereClause}
      ORDER BY ${roomLikeSql.orderExpr} DESC, m.created_at DESC
      LIMIT ?
    `).all(...roomLikeSql.whereParams, ...roomLikeSql.orderParams, limit * 3) as Array<{
      message_id: string
      content: string
      forwarded_json: string | null
      created_at: string
      room_id: string
      room_name: string
    }>
    for (const row of roomRows) {
      const match = buildMultiTermSnippet(roomRowText(row), terms, { fullQuery: needle, radius: SNIPPET_RADIUS })
      if (!match) continue
      hits.push({
        kind: 'room',
        messageId: row.message_id,
        roomId: row.room_id,
        roomName: row.room_name,
        snippet: match.snippet,
        createdAt: row.created_at,
        score: match.score,
      })
    }
  } catch {
    // best effort: a failed room-message scan still returns the session hits above
  }

  hits.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.createdAt.localeCompare(a.createdAt))
  return hits.slice(0, limit)
}
