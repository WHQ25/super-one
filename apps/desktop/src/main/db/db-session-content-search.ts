import type Database from 'better-sqlite3'
import type { ChatMessage, SessionContentSearchHit } from '@superone/shared/agent-types'
import { buildMultiTermSnippet, tokenizeSearchQuery } from '@superone/shared/search-match'
import { messageSearchText } from '@superone/shared/session-transcript-view'
import { getDb } from './database'
import { notBotOwnedSql } from './db-bots'
import {
  buildLikeOrMatchSql,
  canUseFtsForAllTerms,
  hasSearchFtsTable,
  hasSearchIndexTable,
  isSearchIndexBackfillComplete,
  runFtsTieredQuery,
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
  fts_rank?: number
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

type HitRowMeta = Omit<IndexedContentRow, 'body' | 'fts_rank'>

function buildCandidateHit(row: HitRowMeta, snippet: string, score: number): SessionContentSearchHit {
  const provider = deriveHarnessId(row)
  const acpAgentId = deriveAcpAgentId(row) ?? undefined
  return {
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
    score,
  }
}

function finalizeHits(candidates: SessionContentSearchHit[], limit: number): SessionContentSearchHit[] {
  candidates.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.createdAt.localeCompare(a.createdAt))
  const results: SessionContentSearchHit[] = []
  const perSessionCount = new Map<string, number>()
  for (const hit of candidates) {
    const count = perSessionCount.get(hit.sessionId) ?? 0
    if (count >= MAX_HITS_PER_SESSION) continue
    perSessionCount.set(hit.sessionId, count + 1)
    results.push(hit)
    if (results.length >= limit) break
  }
  return results
}

function queryIndexedContent(
  db: SqliteLike,
  terms: string[],
  fullQuery: string,
  limit: number,
  paths: readonly string[],
): IndexedContentRow[] {
  const pathClause = paths.length > 0 ? ` AND p.path IN (${paths.map(() => '?').join(',')})` : ''
  const fetchCap = Math.min(200, limit * 5)

  if (canUseFtsForAllTerms(terms) && hasSearchFtsTable(db)) {
    const stmt = db.prepare(`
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
        p.name AS folder_name,
        bm25(search_messages_fts) AS fts_rank
      FROM search_messages_fts
      JOIN search_message_texts t ON t.rowid = search_messages_fts.rowid
      JOIN sessions s ON s.id = t.session_id
      JOIN projects p ON p.id = s.project_id
      WHERE search_messages_fts MATCH ?
        AND COALESCE(s.is_hidden, 0) = 0
        AND ${NOT_BOT_OWNED}${pathClause}
      ORDER BY fts_rank ASC, t.created_at DESC
      LIMIT ?
    `)
    try {
      return runFtsTieredQuery(
        terms,
        fullQuery,
        limit,
        fetchCap,
        (ftsQuery, cap) => stmt.all(ftsQuery, ...paths, cap) as IndexedContentRow[],
      )
    } catch {
      // FTS query failed (e.g. index unavailable): fall back to the LIKE scan below
    }
  }

  const likeSql = buildLikeOrMatchSql(['t.body'], terms, fullQuery)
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
      AND ${likeSql.whereClause}
    ORDER BY ${likeSql.orderExpr} DESC, t.created_at DESC
    LIMIT ?
  `).all(...paths, ...likeSql.whereParams, ...likeSql.orderParams, fetchCap) as IndexedContentRow[]
}

export function searchLocalSessionContent(
  query: string,
  rawLimit = DEFAULT_LIMIT,
  projectPaths?: readonly string[],
  dbOverride?: SqliteLike,
): SessionContentSearchHit[] {
  const needle = query.trim()
  if (!needle) return []
  const terms = tokenizeSearchQuery(needle)
  if (terms.length === 0) return []

  const db = dbOverride ?? getDb()
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(rawLimit) || DEFAULT_LIMIT))
  const paths = (projectPaths ?? []).filter((p) => p.length > 0)
  const candidates: SessionContentSearchHit[] = []
  const seenMessages = new Set<string>()

  const indexed = hasSearchIndexTable(db)
  if (indexed) {
    const rows = queryIndexedContent(db, terms, needle, limit, paths)
    for (const row of rows) {
      if (seenMessages.has(row.message_id)) continue
      const match = buildMultiTermSnippet(row.body, terms, {
        fullQuery: needle,
        radius: SNIPPET_RADIUS,
        ftsRank: row.fts_rank,
      })
      if (!match) continue
      seenMessages.add(row.message_id)
      candidates.push(buildCandidateHit(row, match.snippet, match.score))
    }
    if (isSearchIndexBackfillComplete(db)) {
      return finalizeHits(candidates, limit)
    }
  }

  const pathClause = paths.length > 0 ? ` AND p.path IN (${paths.map(() => '?').join(',')})` : ''
  const prefilterLimit = paths.length > 0 ? FALLBACK_PREFILTER_SCOPED : FALLBACK_PREFILTER_ALL
  const likeSql = buildLikeOrMatchSql(['m.content_json'], terms, needle)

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
      AND ${likeSql.whereClause}
    ORDER BY ${likeSql.orderExpr} DESC, m.created_at DESC
    LIMIT ?
  `).all(...paths, ...likeSql.whereParams, ...likeSql.orderParams, prefilterLimit) as FallbackContentRow[]

  for (const row of rows) {
    if (seenMessages.has(row.message_id)) continue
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
    const match = buildMultiTermSnippet(text, terms, { fullQuery: needle, radius: SNIPPET_RADIUS })
    if (!match) continue
    seenMessages.add(row.message_id)
    candidates.push(buildCandidateHit(row, match.snippet, match.score))
  }

  return finalizeHits(candidates, limit)
}
