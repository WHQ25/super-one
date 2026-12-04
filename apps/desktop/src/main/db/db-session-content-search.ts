import type Database from 'better-sqlite3'
import type { ChatMessage, SessionContentSearchHit } from '@superone/shared/agent-types'
import { messageSearchText } from '@superone/shared/session-transcript-view'
import { getDb } from './database'
import { notBotOwnedSql } from './db-bots'
import {
  buildFtsTrigramQuery,
  hasSearchFtsTable,
  hasSearchIndexTable,
  isSearchIndexBackfillComplete,
} from './db-search-index'
import { deriveAcpAgentId, deriveHarnessId } from '../session/session-repo'

type SqliteLike = Pick<Database.Database, 'exec' | 'prepare'>

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 50
const MAX_HITS_PER_SESSION = 2
const FALLBACK_PREFILTER_SCOPED = 180
const FALLBACK_PREFILTER_ALL = 320
const SNIPPET_RADIUS = 56
const NOT_BOT_OWNED = notBotOwnedSql({ project: 'p', session: 's' })

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

function buildSnippet(text: string, terms: string[]): string | null {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  const lower = normalized.toLowerCase()
  if (!terms.every((term) => lower.includes(term))) return null
  const matchIndex = lower.indexOf(terms[0]!)
  const start = Math.max(0, matchIndex - SNIPPET_RADIUS)
  const end = Math.min(normalized.length, matchIndex + terms[0]!.length + SNIPPET_RADIUS * 2)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < normalized.length ? '…' : ''
  return `${prefix}${normalized.slice(start, end).trim()}${suffix}`
}

interface IndexedContentRow {
  message_id: string
  session_id: string
  role: 'user' | 'assistant'
  created_at: string
  body: string
  title: string | null
  provider_id: string | null
  provider: string | null
  acp_agent_id: string | null
  folder_path: string
  folder_name: string
}

interface FallbackContentRow {
  message_id: string
  session_id: string
  role: 'user' | 'assistant'
  created_at: string
  content_json: string
  title: string | null
  provider_id: string | null
  provider: string | null
  acp_agent_id: string | null
  folder_path: string
  folder_name: string
}

function pushHit(
  hits: SessionContentSearchHit[],
  seenMessages: Set<string>,
  perSessionCount: Map<string, number>,
  row: {
    message_id: string
    session_id: string
    role: 'user' | 'assistant'
    created_at: string
    title: string | null
    provider_id: string | null
    provider: string | null
    acp_agent_id: string | null
    folder_path: string
    folder_name: string
  },
  snippet: string,
): void {
  if (seenMessages.has(row.message_id)) return
  const count = perSessionCount.get(row.session_id) ?? 0
  if (count >= MAX_HITS_PER_SESSION) return
  const provider = deriveHarnessId(row)
  const acpAgentId = deriveAcpAgentId(row) ?? undefined
  hits.push({
    sessionId: row.session_id,
    title: row.title?.trim() || 'Untitled',
    folderPath: row.folder_path,
    folderName: row.folder_name,
    provider,
    ...(acpAgentId ? { acpAgentId } : {}),
    messageId: row.message_id,
    role: row.role,
    snippet,
    createdAt: row.created_at,
  })
  seenMessages.add(row.message_id)
  perSessionCount.set(row.session_id, count + 1)
}

function queryIndexedContent(
  db: SqliteLike,
  terms: string[],
  limit: number,
  paths: readonly string[],
): IndexedContentRow[] {
  const pathClause = paths.length > 0 ? ` AND p.path IN (${paths.map(() => '?').join(',')})` : ''
  const ftsQuery = buildFtsTrigramQuery(terms)
  const fetchCap = Math.min(200, limit * 5)

  if (ftsQuery && hasSearchFtsTable(db)) {
    try {
      return db.prepare(`
        SELECT
          t.message_id,
          t.session_id,
          t.role,
          t.created_at,
          t.body,
          s.title,
          s.provider_id,
          s.provider,
          s.acp_agent_id,
          p.path AS folder_path,
          p.name AS folder_name
        FROM search_messages_fts f
        JOIN search_message_texts t ON t.rowid = f.rowid
        JOIN sessions s ON s.id = t.session_id
        JOIN projects p ON p.id = s.project_id
        WHERE f.body MATCH ?
          AND COALESCE(s.is_hidden, 0) = 0
          AND ${NOT_BOT_OWNED}${pathClause}
        ORDER BY t.created_at DESC
        LIMIT ?
      `).all(ftsQuery, ...paths, fetchCap) as IndexedContentRow[]
    } catch {
    }
  }

  const like = `%${escapeLike(terms[0]!)}%`
  return db.prepare(`
    SELECT
      t.message_id,
      t.session_id,
      t.role,
      t.created_at,
      t.body,
      s.title,
      s.provider_id,
      s.provider,
      s.acp_agent_id,
      p.path AS folder_path,
      p.name AS folder_name
    FROM search_message_texts t
    JOIN sessions s ON s.id = t.session_id
    JOIN projects p ON p.id = s.project_id
    WHERE COALESCE(s.is_hidden, 0) = 0
      AND ${NOT_BOT_OWNED}${pathClause}
      AND t.body LIKE ? ESCAPE '\\'
    ORDER BY t.created_at DESC
    LIMIT ?
  `).all(...paths, like, fetchCap) as IndexedContentRow[]
}

export function searchLocalSessionContent(
  query: string,
  rawLimit = DEFAULT_LIMIT,
  projectPaths?: readonly string[],
  dbOverride?: SqliteLike,
): SessionContentSearchHit[] {
  const needle = query.trim()
  if (!needle) return []
  const terms = needle.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return []

  const db = dbOverride ?? getDb()
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(rawLimit) || DEFAULT_LIMIT))
  const paths = (projectPaths ?? []).filter((p) => p.length > 0)
  const hits: SessionContentSearchHit[] = []
  const seenMessages = new Set<string>()
  const perSessionCount = new Map<string, number>()

  const indexed = hasSearchIndexTable(db)
  if (indexed) {
    const rows = queryIndexedContent(db, terms, limit, paths)
    for (const row of rows) {
      const snippet = buildSnippet(row.body, terms)
      if (!snippet) continue
      pushHit(hits, seenMessages, perSessionCount, row, snippet)
      if (hits.length >= limit) return hits
    }
    if (isSearchIndexBackfillComplete(db)) {
      return hits
    }
  }

  const pathClause = paths.length > 0 ? ` AND p.path IN (${paths.map(() => '?').join(',')})` : ''
  const prefilterLimit = paths.length > 0 ? FALLBACK_PREFILTER_SCOPED : FALLBACK_PREFILTER_ALL
  const like = `%${escapeLike(terms[0]!)}%`

  const rows = db.prepare(`
    SELECT
      m.id AS message_id,
      m.session_id,
      m.role,
      m.created_at,
      m.content_json,
      s.title,
      s.provider_id,
      s.provider,
      s.acp_agent_id,
      p.path AS folder_path,
      p.name AS folder_name
    FROM chat_messages m
    JOIN sessions s ON s.id = m.session_id
    JOIN projects p ON p.id = s.project_id
    WHERE COALESCE(s.is_hidden, 0) = 0
      AND ${NOT_BOT_OWNED}${pathClause}
      AND m.role IN ('user', 'assistant')
      AND COALESCE(m.provider_id, '') <> 'system'
      AND m.content_json LIKE ? ESCAPE '\\'
    ORDER BY m.created_at DESC
    LIMIT ?
  `).all(...paths, like, prefilterLimit) as FallbackContentRow[]

  for (const row of rows) {
    if (seenMessages.has(row.message_id)) continue
    if ((perSessionCount.get(row.session_id) ?? 0) >= MAX_HITS_PER_SESSION) continue
    let text = ''
    try {
      const parsed = JSON.parse(row.content_json) as { content?: ChatMessage['content'] } | ChatMessage['content']
      const content = Array.isArray(parsed) ? parsed : parsed?.content ?? []
      text = messageSearchText({
        id: row.message_id,
        role: row.role,
        status: 'complete',
        content,
        createdAt: row.created_at,
        providerId: row.provider_id ?? '',
      })
    } catch {
      continue
    }
    const snippet = buildSnippet(text, terms)
    if (!snippet) continue
    pushHit(hits, seenMessages, perSessionCount, row, snippet)
    if (hits.length >= limit) break
  }

  return hits
}
