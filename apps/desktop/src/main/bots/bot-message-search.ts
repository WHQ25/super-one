import type Database from 'better-sqlite3'
import type { BotMessageSearchHit } from '@superone/shared/bot-management'
import { readRoomForwarded, roomMessagePlainText } from '@superone/shared/bot-rooms'
import { getDb } from '../db/database'
import {
  buildFtsTrigramQuery,
  hasSearchFtsTable,
  hasSearchIndexTable,
  isSearchIndexBackfillComplete,
} from '../db/db-search-index'

type SqliteLike = Pick<Database.Database, 'exec' | 'prepare'>

const SNIPPET_RADIUS = 40
const MAX_LIMIT = 50
const DEFAULT_LIMIT = 20

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

function extractMessageText(raw: unknown): string {
  if (typeof raw === 'string') return raw.replace(/\s+/g, ' ').trim()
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
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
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
  const lower = text.toLowerCase()
  const idx = lower.indexOf(needle.toLowerCase())
  if (idx === -1) return null
  const start = Math.max(0, idx - SNIPPET_RADIUS)
  const end = Math.min(text.length, idx + needle.length + SNIPPET_RADIUS)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < text.length ? '…' : ''
  return `${prefix}${text.slice(start, end).trim()}${suffix}`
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
}

function queryIndexedBotMessages(db: SqliteLike, needle: string, limit: number): IndexedBotRow[] {
  const terms = needle.toLowerCase().split(/\s+/).filter(Boolean)
  const ftsQuery = buildFtsTrigramQuery(terms)
  const fetchCap = Math.min(160, limit * 4)

  if (ftsQuery && hasSearchFtsTable(db)) {
    try {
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
        FROM search_messages_fts f
        JOIN search_message_texts t ON t.rowid = f.rowid
        JOIN sessions s ON s.id = t.session_id
        JOIN bots b ON b.id = s.bot_id
        JOIN projects p ON p.id = b.home_project_id
        WHERE f.body MATCH ?
          AND s.bot_id IS NOT NULL
        ORDER BY t.created_at DESC
        LIMIT ?
      `).all(ftsQuery, fetchCap) as IndexedBotRow[]
    } catch {
    }
  }

  const pattern = `%${escapeLike(needle)}%`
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
      AND t.body LIKE ? ESCAPE '\\'
    ORDER BY t.created_at DESC
    LIMIT ?
  `).all(pattern, fetchCap) as IndexedBotRow[]
}

export function searchBotMessages(
  query: string,
  rawLimit = DEFAULT_LIMIT,
  dbOverride?: SqliteLike,
): BotMessageSearchHit[] {
  const needle = query.trim()
  if (!needle) return []
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(rawLimit) || DEFAULT_LIMIT))
  const pattern = `%${escapeLike(needle)}%`
  const db = dbOverride ?? getDb()
  const hits: BotMessageSearchHit[] = []
  const seenMessageIds = new Set<string>()

  try {
    const indexed = hasSearchIndexTable(db)
    let botHitCount = 0
    if (indexed) {
      const indexedRows = queryIndexedBotMessages(db, needle, limit)
      for (const row of indexedRows) {
        const snippet = buildMatchSnippet(row.body, needle)
        if (!snippet) continue
        seenMessageIds.add(row.message_id)
        hits.push({
          kind: 'bot',
          botId: row.bot_id,
          botName: row.bot_name,
          sessionId: row.session_id,
          projectPath: row.project_path,
          role: row.role,
          snippet,
          createdAt: row.created_at,
        })
        botHitCount += 1
        if (botHitCount >= limit) break
      }
    }

    if (!indexed || (!isSearchIndexBackfillComplete(db) && botHitCount < limit)) {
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
          AND m.content_json LIKE ? ESCAPE '\\'
        ORDER BY m.created_at DESC
        LIMIT ?
      `).all(pattern, limit * 4) as Array<{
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
        const snippet = buildMatchSnippet(text, needle)
        if (!snippet) continue
        hits.push({
          kind: 'bot',
          botId: row.bot_id,
          botName: row.bot_name,
          sessionId: row.session_id,
          projectPath: row.project_path,
          role: row.role,
          snippet,
          createdAt: row.created_at,
        })
        botHitCount += 1
        if (botHitCount >= limit) break
      }
    }
  } catch {
  }

  try {
    const roomRows = db.prepare(`
      SELECT
        m.content,
        m.forwarded_json,
        m.created_at,
        r.id AS room_id,
        r.name AS room_name
      FROM bot_room_messages m
      JOIN bot_rooms r ON r.id = m.room_id
      WHERE m.content LIKE ? ESCAPE '\\' OR m.forwarded_json LIKE ? ESCAPE '\\'
      ORDER BY m.created_at DESC
      LIMIT ?
    `).all(pattern, pattern, limit * 2) as Array<{
      content: string
      forwarded_json: string | null
      created_at: string
      room_id: string
      room_name: string
    }>
    for (const row of roomRows) {
      const snippet = buildMatchSnippet(roomRowText(row).replace(/\s+/g, ' ').trim(), needle)
      if (!snippet) continue
      hits.push({
        kind: 'room',
        roomId: row.room_id,
        roomName: row.room_name,
        snippet,
        createdAt: row.created_at,
      })
    }
  } catch {
  }

  hits.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return hits.slice(0, limit)
}
