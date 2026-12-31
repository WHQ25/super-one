import type Database from 'better-sqlite3'
import type { BotMessageSearchHit } from '@superone/shared/bot-management'
import { readRoomForwarded, roomMessagePlainText } from '@superone/shared/bot-rooms'
import { buildMultiTermSnippet, tokenizeSearchQuery } from '@superone/shared/search-match'
import { getDb } from '../db/database'
import { buildLikeOrMatchSql } from '../db/db-search-index'

type SqliteLike = Pick<Database.Database, 'exec' | 'prepare'>

const SNIPPET_RADIUS = 40
const MAX_LIMIT = 50
const DEFAULT_LIMIT = 20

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

interface HomeSearchRow {
  message_id: string
  role: 'user' | 'assistant'
  body: string
  created_at: string
  session_id: string
  bot_id: string
  bot_name: string
  project_path: string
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

  // Session search indexes include private tool traces and unposted answers.
  // Home search uses the same entry IDs as the conversation and quote actions.
  // Partial schemas (room-only tests, databases mid-migration) have no home log;
  // room hits below must still come back.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_home_entries'").get()) {
    const like = buildLikeOrMatchSql(['e.text'], terms, needle)
    const rows = db.prepare(`
      SELECT e.entry_id AS message_id, e.home_id AS session_id,
        CASE WHEN e.author_kind = 'user' THEN 'user' ELSE 'assistant' END AS role,
        e.text AS body, e.created_at, b.id AS bot_id, b.name AS bot_name, p.path AS project_path
      FROM bot_home_entries e
      JOIN bots b ON b.id = e.bot_id
      JOIN projects p ON p.id = b.home_project_id
      WHERE e.author_kind IN ('user', 'bot') AND e.status = 'completed' AND ${like.whereClause}
      ORDER BY ${like.orderExpr} DESC, e.created_at DESC
      LIMIT ?
    `).all(...like.whereParams, ...like.orderParams, limit * 4) as HomeSearchRow[]
    for (const row of rows) {
      const match = buildMultiTermSnippet(row.body, terms, { fullQuery: needle, radius: SNIPPET_RADIUS })
      if (!match) continue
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
