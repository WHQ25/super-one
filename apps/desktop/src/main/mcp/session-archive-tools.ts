/**
 * SuperOne MCP session archive tools:
 * project_list / session_list / session_search / session_read / session_cleanup
 *
 * Reads SuperOne's unified SQLite transcript (harness-agnostic). Does not resume
 * provider_session_id across harnesses. Tool calls are never embedded in text views.
 *
 * Agent-facing session rows carry projectId only — resolve path/name via project_list
 * or host UI helpers (not duplicated on every session row).
 */

import { encode as toonEncode } from '@toon-format/toon'
import type { ChatMessage } from '@superone/shared/agent-types'
import {
  parseSessionTagMatch,
  parseTagsJson,
  sessionTagsMatchClause,
  type SessionTagMatch,
  normalizeSessionTagList,
} from '@superone/shared/session-tags'
import { getDb } from '../db/database'
import { loadSessionState } from '../db/db-sessions'
import { getProjectId, getProjectPathById, getRecentFolders } from '../recent-folders'
import { isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { deriveHarnessId } from '../session/session-repo'
import {
  countTools,
  extractToolIndex,
  findToolDetail,
  formatTextBlocks,
  formatToolIndex,
  messageSearchText,
  pageItems,
  pageTextBlocks,
  sliceMessagesUpTo,
  type SessionArchiveView,
} from '@superone/shared/session-transcript-view'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'
import { toolResult, clampLimit, type ArchiveSessionRow } from './session-archive-shared'

function harnessFilterMatches(filter: string, harnessId: string): boolean {
  return filter === 'acp' ? isAcpProtocolHarness(harnessId) : harnessId === filter
}

// --- Limits ---

export const SESSION_LIST_DEFAULT_LIMIT = 20
export const SESSION_LIST_MAX_LIMIT = 50
export const SESSION_READ_DEFAULT_LIMIT = 20
export const SESSION_READ_MAX_LIMIT = 50
export const SESSION_SEARCH_DEFAULT_LIMIT = 20
export const SESSION_SEARCH_MAX_LIMIT = 50
/** Recency-ordered SQL prefilter window refined in JS (see sessionSearchHandler). */
export const SESSION_SEARCH_PREFILTER = 500
export const SESSION_SEARCH_ALL_PROJECTS_PREFILTER = 2000

// --- Shared helpers ---

function toonResult(value: unknown) {
  return toolResult(toonEncode(value))
}

function currentProjectPath(deps: BuiltInSuperoneToolDeps): string | null {
  return deps.sessionHost?.getSession(deps.sessionId)?.projectPath ?? null
}

function requireProject(deps: BuiltInSuperoneToolDeps): { projectPath: string; projectId: string } | { error: ReturnType<typeof toolResult> } {
  const projectPath = currentProjectPath(deps)
  if (!projectPath) {
    return { error: toolResult({ status: 'error', message: 'No project path for the current session.' }, true) }
  }
  const projectId = getProjectId(projectPath)
  if (!projectId) {
    return { error: toolResult({ status: 'error', message: `Project not found for path: ${projectPath}` }, true) }
  }
  return { projectPath, projectId }
}

/** Optional project scope for list/search. Default = current project. */
export interface ArchiveProjectScopeArgs {
  /** SuperOne project id (from projects table / recent folders). Mutually exclusive with allProjects. */
  projectId?: string
  /** List/search every project. Mutually exclusive with projectId. */
  allProjects?: boolean
}

export type ResolvedArchiveScope =
  | { mode: 'project'; projectPath: string; projectId: string }
  | { mode: 'all' }

/**
 * Resolve list/search project scope.
 * - default: current session's project
 * - projectId: that project only
 * - allProjects: every project in the host SQLite archive
 */
export function resolveArchiveScope(
  deps: BuiltInSuperoneToolDeps,
  args: ArchiveProjectScopeArgs,
): ResolvedArchiveScope | { error: ReturnType<typeof toolResult> } {
  const hasId = typeof args.projectId === 'string' && args.projectId.trim().length > 0
  const all = args.allProjects === true
  if (all && hasId) {
    return {
      error: toolResult({
        status: 'error',
        message: 'Pass either projectId or allProjects, not both.',
      }, true),
    }
  }
  if (all) return { mode: 'all' }
  if (hasId) {
    const projectId = (args.projectId as string).trim()
    const projectPath = getProjectPathById(projectId)
    if (!projectPath) {
      return {
        error: toolResult({
          status: 'error',
          message: `Project not found for id: ${projectId}`,
        }, true),
      }
    }
    return { mode: 'project', projectPath, projectId }
  }
  // Default = current project. Must set mode:'project' — session_search filters with
  // `scope.mode === 'project'` (missing mode was a silent all-projects search).
  const current = requireProject(deps)
  if ('error' in current) return current
  return { mode: 'project', projectPath: current.projectPath, projectId: current.projectId }
}

/**
 * Approximate transcript payload for ranking: sum of LENGTH(content_json) +
 * LENGTH(metadata_json) over chat_messages. SQLite LENGTH on TEXT is character
 * length (not UTF-8 bytes / page-file size). Only used when sorting by size_*.
 */
const SESSION_SIZE_BYTES_SQL = `(SELECT COALESCE(SUM(LENGTH(m.content_json) + LENGTH(COALESCE(m.metadata_json, ''))), 0) FROM chat_messages m WHERE m.session_id = s.id)`

/** Sort keys for session_list. Default last_active_desc (newest activity first). */
export const SESSION_LIST_ORDERS = [
  'last_active_desc',
  'last_active_asc',
  'created_desc',
  'created_asc',
  'message_count_desc',
  'message_count_asc',
  'size_desc',
  'size_asc',
] as const

export type SessionListOrder = (typeof SESSION_LIST_ORDERS)[number]
export const SESSION_LIST_DEFAULT_ORDER: SessionListOrder = 'last_active_desc'

/** Non-empty tuple form for Zod `z.enum(...)` and JSON-schema `enum` arrays. */
export const SESSION_LIST_ORDER_ENUM = SESSION_LIST_ORDERS as unknown as [
  SessionListOrder,
  ...SessionListOrder[],
]

const SESSION_LIST_ORDER_SET = new Set<string>(SESSION_LIST_ORDERS)

export function sessionListOrderNeedsSize(order: SessionListOrder): boolean {
  return order === 'size_desc' || order === 'size_asc'
}

/** Whitelisted SQL ORDER BY fragments — never interpolate raw user strings. */
const SESSION_LIST_ORDER_SQL: Record<SessionListOrder, string> = {
  last_active_desc: 'last_user_msg_at DESC, s.id ASC',
  last_active_asc: 'last_user_msg_at ASC, s.id ASC',
  created_desc: 's.created_at DESC, s.id ASC',
  created_asc: 's.created_at ASC, s.id ASC',
  message_count_desc: 'message_count DESC, last_user_msg_at DESC, s.id ASC',
  message_count_asc: 'message_count ASC, last_user_msg_at ASC, s.id ASC',
  size_desc: 'size_bytes DESC, last_user_msg_at DESC, s.id ASC',
  size_asc: 'size_bytes ASC, last_user_msg_at ASC, s.id ASC',
}

export function parseSessionListOrder(raw: unknown): SessionListOrder | null {
  if (raw == null || raw === '') return SESSION_LIST_DEFAULT_ORDER
  if (typeof raw !== 'string') return null
  return SESSION_LIST_ORDER_SET.has(raw) ? (raw as SessionListOrder) : null
}

function listArchiveSessions(
  /** null = all projects */
  projectId: string | null,
  opts: {
    includeHidden?: boolean
    includePinnedOnly?: boolean
    parentOnly?: boolean
    harness?: string
    query?: string
    olderThan?: string
    newerThan?: string
    tags?: string[]
    tagMatch?: SessionTagMatch
    order?: SessionListOrder
    limit: number
    offset: number
  },
): ArchiveSessionRow[] {
  const db = getDb()
  const where: string[] = []
  const params: unknown[] = []
  if (projectId) {
    where.push('s.project_id = ?')
    params.push(projectId)
  }

  if (!opts.includeHidden) {
    where.push('COALESCE(s.is_hidden, 0) = 0')
  }
  if (opts.includePinnedOnly) {
    where.push('COALESCE(s.is_pinned, 0) = 1')
  }
  if (opts.parentOnly) {
    where.push('g.parent_session_id IS NULL')
  }
  if (opts.query?.trim()) {
    where.push('LOWER(COALESCE(s.title, \'\')) LIKE ?')
    params.push(`%${opts.query.trim().toLowerCase()}%`)
  }
  if (opts.olderThan) {
    where.push('COALESCE(s.last_user_message_at, s.created_at) < ?')
    params.push(opts.olderThan)
  }
  if (opts.newerThan) {
    where.push('COALESCE(s.last_user_message_at, s.created_at) > ?')
    params.push(opts.newerThan)
  }
  if (opts.tags && opts.tags.length > 0) {
    const clause = sessionTagsMatchClause('s.tags_json', opts.tags, opts.tagMatch ?? 'any')
    if (clause.sql) {
      where.push(clause.sql)
      params.push(...clause.params)
    }
  }

  // harness filter applied after map (deriveHarnessId); over-fetch slightly when filtering
  const fetchLimit = opts.harness ? opts.limit + opts.offset + 200 : opts.limit
  const fetchOffset = opts.harness ? 0 : opts.offset
  const order = opts.order ?? SESSION_LIST_DEFAULT_ORDER
  const orderBy = SESSION_LIST_ORDER_SQL[order]
  // Correlated size subquery is relatively expensive — only when sorting by size_*.
  const sizeSelect = sessionListOrderNeedsSize(order)
    ? `${SESSION_SIZE_BYTES_SQL} AS size_bytes`
    : 'NULL AS size_bytes'
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''

  const sql = `
    SELECT s.id, s.title, s.created_at, s.is_worktree, s.is_pinned, s.is_hidden, s.git_branch, s.worktree_path,
           s.is_automation, s.provider_id, s.provider, s.acp_agent_id, s.selected_model,
           s.total_cost_usd, s.context_tokens,
           g.parent_session_id,
           COALESCE(s.last_user_message_at, s.created_at) AS last_user_msg_at,
           (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id) AS message_count,
           ${sizeSelect},
           s.project_id,
           s.tags_json
    FROM sessions s
    LEFT JOIN session_collaboration_grants g
      ON g.child_session_id = s.id
      AND COALESCE(g.kind, 'spawn') = 'spawn'
    ${whereSql}
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?
  `
  params.push(fetchLimit, fetchOffset)
  let rows = db.prepare(sql).all(...params) as ArchiveSessionRow[]

  if (opts.harness) {
    const h = opts.harness.toLowerCase()
    rows = rows.filter((r) => harnessFilterMatches(h, deriveHarnessId(r)))
    rows = rows.slice(opts.offset, opts.offset + opts.limit)
  }

  return rows
}

function rowToListEntry(row: ArchiveSessionRow, selfId: string) {
  return {
    id: row.id,
    title: row.title ?? 'Untitled',
    harness: deriveHarnessId(row),
    acpAgentId: row.acp_agent_id ?? null,
    // Agent: id only. Host UI resolves path via projectId → recentFolders / getProjectPathById.
    projectId: row.project_id ?? null,
    createdAt: row.created_at,
    lastActiveAt: row.last_user_msg_at,
    messageCount: row.message_count ?? 0,
    // Only present when order is size_* (see sessionListOrderNeedsSize). Ranking metric:
    // character length of stored message JSON, not disk page-file bytes.
    ...(row.size_bytes != null ? { sizeBytes: row.size_bytes } : {}),
    pinned: !!row.is_pinned,
    hidden: !!row.is_hidden,
    parentId: row.parent_session_id ?? null,
    branch: row.git_branch ?? null,
    tags: parseTagsJson(row.tags_json),
    isSelf: row.id === selfId,
  }
}

// --- session_list ---

export interface SessionListArgs extends ArchiveProjectScopeArgs {
  query?: string
  harness?: string
  includeHidden?: boolean
  includePinnedOnly?: boolean
  parentOnly?: boolean
  olderThan?: string
  newerThan?: string
  tags?: string[]
  tagMatch?: SessionTagMatch
  /** Sort key. Default last_active_desc. Use last_active_asc for oldest-first cleanup. */
  order?: SessionListOrder
  limit?: number
  offset?: number
}

export function sessionListHandler(args: SessionListArgs, deps: BuiltInSuperoneToolDeps) {
  const scope = resolveArchiveScope(deps, args)
  if ('error' in scope) return scope.error

  const order = parseSessionListOrder(args.order)
  if (order == null) {
    return toolResult({
      status: 'error',
      message: `Invalid order. Use one of: ${SESSION_LIST_ORDERS.join(', ')}`,
    }, true)
  }

  const limit = clampLimit(args.limit, SESSION_LIST_DEFAULT_LIMIT, SESSION_LIST_MAX_LIMIT)
  const offset = typeof args.offset === 'number' && Number.isFinite(args.offset)
    ? Math.max(0, Math.floor(args.offset))
    : 0

  const tagMatch = parseSessionTagMatch(args.tagMatch)
  if (tagMatch == null) {
    return toolResult({ status: 'error', message: 'tagMatch must be "any" or "all".' }, true)
  }
  let filterTags: string[] = []
  if (args.tags !== undefined) {
    const parsed = normalizeSessionTagList(args.tags)
    if ('error' in parsed) return toolResult({ status: 'error', message: parsed.error }, true)
    filterTags = parsed.tags
  }

  const rows = listArchiveSessions(scope.mode === 'all' ? null : scope.projectId, {
    includeHidden: args.includeHidden === true,
    includePinnedOnly: args.includePinnedOnly === true,
    parentOnly: args.parentOnly === true,
    harness: typeof args.harness === 'string' ? args.harness : undefined,
    query: typeof args.query === 'string' ? args.query : undefined,
    olderThan: typeof args.olderThan === 'string' ? args.olderThan : undefined,
    newerThan: typeof args.newerThan === 'string' ? args.newerThan : undefined,
    tags: filterTags,
    tagMatch,
    order,
    limit,
    offset,
  })

  const sessions = rows.map((r) => rowToListEntry(r, deps.sessionId))
  return toonResult({
    ...(scope.mode === 'all'
      ? { allProjects: true }
      : { projectId: scope.projectId, allProjects: false }),
    order,
    offset,
    limit,
    count: sessions.length,
    sessions,
  })
}

// --- project_list ---

export interface ProjectListArgs {
  /** Case-insensitive substring on name or path. */
  query?: string
  limit?: number
  offset?: number
}

export const PROJECT_LIST_DEFAULT_LIMIT = 50
export const PROJECT_LIST_MAX_LIMIT = 100

/**
 * List SuperOne projects (id + name + path) so agents can resolve projectId
 * without embedding path on every session_list row.
 */
export function projectListHandler(args: ProjectListArgs, deps: BuiltInSuperoneToolDeps) {
  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
  const limit = clampLimit(args.limit, PROJECT_LIST_DEFAULT_LIMIT, PROJECT_LIST_MAX_LIMIT)
  const offset = typeof args.offset === 'number' && Number.isFinite(args.offset)
    ? Math.max(0, Math.floor(args.offset))
    : 0

  const currentScope = requireProject(deps)
  const currentProjectId = 'error' in currentScope ? null : currentScope.projectId

  let folders = getRecentFolders()
  if (query) {
    folders = folders.filter(
      (f) => f.name.toLowerCase().includes(query) || f.path.toLowerCase().includes(query),
    )
  }

  const slice = folders.slice(offset, offset + limit)
  const projects = slice.map((f) => ({
    id: f.id,
    name: f.name,
    path: f.path,
    lastActiveAt: f.lastOpened,
    ...(f.missing ? { missing: true as const } : {}),
    ...(currentProjectId && f.id === currentProjectId ? { isCurrent: true as const } : {}),
  }))

  return toonResult({
    offset,
    limit,
    count: projects.length,
    total: folders.length,
    projects,
  })
}

// --- session_search ---

export interface SessionSearchArgs extends ArchiveProjectScopeArgs {
  query: string
  harness?: string
  sessionIds?: string[]
  role?: 'user' | 'assistant' | 'any'
  olderThan?: string
  newerThan?: string
  tags?: string[]
  tagMatch?: SessionTagMatch
  limit?: number
}

export function sessionSearchHandler(args: SessionSearchArgs, deps: BuiltInSuperoneToolDeps) {
  const scope = resolveArchiveScope(deps, args)
  if ('error' in scope) return scope.error

  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) {
    return toolResult({ status: 'error', message: 'query is required' }, true)
  }

  const limit = clampLimit(args.limit, SESSION_SEARCH_DEFAULT_LIMIT, SESSION_SEARCH_MAX_LIMIT)
  const role = args.role === 'user' || args.role === 'assistant' ? args.role : 'any'
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  const sessionIdFilter = Array.isArray(args.sessionIds)
    ? new Set(args.sessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0))
    : null
  const harnessFilter = typeof args.harness === 'string' ? args.harness.toLowerCase() : null

  const tagMatch = parseSessionTagMatch(args.tagMatch)
  if (tagMatch == null) {
    return toolResult({ status: 'error', message: 'tagMatch must be "any" or "all".' }, true)
  }
  let filterTags: string[] = []
  if (args.tags !== undefined) {
    const parsed = normalizeSessionTagList(args.tags)
    if ('error' in parsed) return toolResult({ status: 'error', message: parsed.error }, true)
    filterTags = parsed.tags
  }

  const olderThan = typeof args.olderThan === 'string' && args.olderThan.trim() ? args.olderThan.trim() : undefined
  const newerThan = typeof args.newerThan === 'string' && args.newerThan.trim() ? args.newerThan.trim() : undefined

  const db = getDb()
  // Broad SQL prefilter with first term, then refine in JS for multi-word AND.
  // The prefilter is ordered by recency, so an all-projects scan would otherwise be
  // eaten by whichever project is most active — give cross-project searches a wider
  // window, and report when the window (not the query) bounded the results.
  const prefilterLimit = scope.mode === 'all'
    ? SESSION_SEARCH_ALL_PROJECTS_PREFILTER
    : SESSION_SEARCH_PREFILTER
  const like = `%${terms[0]}%`
  const projectClause = scope.mode === 'project' ? 's.project_id = ? AND' : ''
  const tagClause = sessionTagsMatchClause('s.tags_json', filterTags, tagMatch)
  const tagSql = tagClause.sql ? `AND ${tagClause.sql}` : ''
  const dateClauses: string[] = []
  const dateParams: string[] = []
  if (olderThan) {
    dateClauses.push('AND m.created_at < ?')
    dateParams.push(olderThan)
  }
  if (newerThan) {
    dateClauses.push('AND m.created_at > ?')
    dateParams.push(newerThan)
  }
  const dateSql = dateClauses.join('\n      ')
  const sqlParams: unknown[] = scope.mode === 'project' ? [scope.projectId] : []
  sqlParams.push(...tagClause.params, ...dateParams, like, like)
  const rows = db.prepare(`
    SELECT m.id AS message_id, m.session_id, m.role, m.created_at, m.content_json,
           s.title, s.provider_id, s.provider, s.acp_agent_id, s.project_id, s.tags_json
    FROM chat_messages m
    JOIN sessions s ON s.id = m.session_id
    WHERE ${projectClause}
          COALESCE(s.is_hidden, 0) = 0
      ${tagSql}
      ${dateSql}
      AND (LOWER(COALESCE(s.title, '')) LIKE ? OR LOWER(m.content_json) LIKE ?)
    ORDER BY m.created_at DESC
    LIMIT ${prefilterLimit}
  `).all(...sqlParams) as Array<{
    message_id: string
    session_id: string
    role: string
    created_at: string
    content_json: string
    title: string | null
    provider_id: string | null
    provider: string | null
    acp_agent_id: string | null
    project_id: string | null
    tags_json: string | null
  }>

  const hits: Array<{
    sessionId: string
    title: string
    harness: string
    acpAgentId: string | null
    projectId: string | null
    messageId: string
    role: string
    createdAt: string
    snippet: string
    tags: string[]
  }> = []

  for (const row of rows) {
    if (sessionIdFilter && !sessionIdFilter.has(row.session_id)) continue
    if (role !== 'any' && row.role !== role) continue
    const harness = deriveHarnessId(row)
    if (harnessFilter && !harnessFilterMatches(harnessFilter, harness)) continue

    // Parse content for real text match (avoid matching tool JSON noise when possible).
    let text = ''
    try {
      const parsed = JSON.parse(row.content_json) as { content?: ChatMessage['content'] } | ChatMessage['content']
      const content = Array.isArray(parsed) ? parsed : parsed.content ?? []
      text = messageSearchText({
        id: row.message_id,
        role: row.role as ChatMessage['role'],
        status: 'complete',
        content,
        createdAt: row.created_at,
        providerId: 'unknown',
      })
    } catch {
      text = row.content_json
    }

    const haystack = `${row.title ?? ''}\n${text}`.toLowerCase()
    if (!terms.every((t) => haystack.includes(t))) continue

    // Snippet: locate first term and take a window — this is a search pointer, not content delivery.
    const idx = haystack.indexOf(terms[0])
    const start = Math.max(0, idx - 60)
    const end = Math.min(haystack.length, idx + terms[0].length + 140)
    let snippet = (text || row.title || '').slice(
      Math.max(0, Math.min(text.length, start)),
      Math.min(text.length, end > text.length ? text.length : end),
    )
    if (!snippet) snippet = (row.title ?? '').slice(0, 200)
    if (start > 0) snippet = `…${snippet}`
    if (end < haystack.length) snippet = `${snippet}…`

    hits.push({
      sessionId: row.session_id,
      title: row.title ?? 'Untitled',
      harness,
      acpAgentId: row.acp_agent_id,
      projectId: row.project_id ?? null,
      messageId: row.message_id,
      role: row.role,
      createdAt: row.created_at,
      snippet: snippet.replace(/\s+/g, ' ').trim(),
      tags: parseTagsJson(row.tags_json),
    })
    if (hits.length >= limit) break
  }

  // The prefilter window bounded the scan, so matches older than it were never seen.
  const prefilterTruncated = rows.length >= prefilterLimit && hits.length < limit

  return toonResult({
    ...(scope.mode === 'all'
      ? { allProjects: true }
      : { projectId: scope.projectId, allProjects: false }),
    query,
    count: hits.length,
    ...(prefilterTruncated
      ? {
          truncated: true,
          message: `Only the ${prefilterLimit} most recent messages in scope were scanned — older matches may be missing. Narrow with projectId, sessionIds, or a more specific query.`,
        }
      : {}),
    hits,
  })
}

// --- session_read ---

export interface SessionReadArgs {
  sessionId: string
  view?: SessionArchiveView
  messageId?: string
  around?: number
  cursor?: number | null
  limit?: number
  includeThinking?: boolean
  toolUseId?: string
}

function loadMessages(sessionId: string): ChatMessage[] {
  const state = loadSessionState(sessionId)
  return state?.messages ?? []
}

function callerForkCutoff(callerSessionId: string, targetSessionId: string): string | null {
  try {
    const row = getDb().prepare('SELECT fork_meta_json FROM sessions WHERE id = ?').get(callerSessionId) as { fork_meta_json?: string | null } | undefined
    if (!row?.fork_meta_json) return null
    const meta = JSON.parse(row.fork_meta_json) as { sourceSessionId?: unknown; forkFromMessageId?: unknown }
    if (meta.sourceSessionId === targetSessionId && typeof meta.forkFromMessageId === 'string' && meta.forkFromMessageId.trim()) {
      return meta.forkFromMessageId.trim()
    }
    return null
  } catch {
    return null
  }
}

export function sessionReadHandler(args: SessionReadArgs, deps: BuiltInSuperoneToolDeps) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
  if (!sessionId) {
    return toolResult({ status: 'error', message: 'sessionId is required' }, true)
  }

  // Any project: session id is global in host SQLite. No current-project gate.
  const view: SessionArchiveView = (['meta', 'user', 'assistant', 'text', 'tools', 'tool_detail'] as const)
    .includes(args.view as SessionArchiveView)
    ? (args.view as SessionArchiveView)
    : 'text'

  const db = getDb()
  const sessionRow = db.prepare(`
    SELECT s.id, s.title, s.created_at, s.last_user_message_at, s.is_worktree, s.is_pinned, s.is_hidden,
           s.git_branch, s.worktree_path, s.provider_id, s.provider, s.acp_agent_id, s.selected_model,
           s.selected_effort, s.total_cost_usd, s.context_tokens, s.api_provider_id,
           s.project_id, s.tags_json
    FROM sessions s
    WHERE s.id = ?
  `).get(sessionId) as {
    id: string
    title: string | null
    created_at: string
    last_user_message_at: string | null
    is_worktree: number | null
    is_pinned: number | null
    is_hidden: number | null
    git_branch: string | null
    worktree_path: string | null
    provider_id: string | null
    provider: string | null
    acp_agent_id: string | null
    selected_model: string | null
    selected_effort: string | null
    total_cost_usd: number | null
    context_tokens: number | null
    api_provider_id: string | null
    project_id: string | null
    tags_json: string | null
  } | undefined

  if (!sessionRow) {
    return toolResult({ status: 'error', message: `Session not found: ${sessionId}` }, true)
  }

  const parent = db.prepare(`
    SELECT parent_session_id FROM session_collaboration_grants
    WHERE child_session_id = ? AND COALESCE(kind, 'spawn') = 'spawn'
    LIMIT 1
  `).get(sessionId) as { parent_session_id: string } | undefined

  const forkCutoff = callerForkCutoff(deps.sessionId, sessionId)
  const rawMessageCount = (db.prepare(`
    SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ?
  `).get(sessionId) as { n: number }).n
  const messageCount = forkCutoff
    ? sliceMessagesUpTo(loadMessages(sessionId), forkCutoff).length
    : rawMessageCount

  const header = {
    sessionId,
    title: sessionRow.title ?? 'Untitled',
    harness: deriveHarnessId(sessionRow),
    acpAgentId: sessionRow.acp_agent_id ?? null,
    projectId: sessionRow.project_id ?? null,
    model: sessionRow.selected_model ?? null,
    effort: sessionRow.selected_effort ?? null,
    createdAt: sessionRow.created_at,
    lastActiveAt: sessionRow.last_user_message_at ?? sessionRow.created_at,
    messageCount,
    pinned: !!sessionRow.is_pinned,
    hidden: !!sessionRow.is_hidden,
    branch: sessionRow.git_branch ?? null,
    worktreePath: sessionRow.worktree_path ?? null,
    parentId: parent?.parent_session_id ?? null,
    totalCostUsd: sessionRow.total_cost_usd ?? 0,
    contextTokens: sessionRow.context_tokens ?? 0,
    tags: parseTagsJson(sessionRow.tags_json),
    isSelf: sessionId === deps.sessionId,
  }

  if (view === 'meta') {
    return toolResult({ status: 'ok', view: 'meta', ...header })
  }

  if (view === 'tool_detail') {
    const toolUseId = typeof args.toolUseId === 'string' ? args.toolUseId.trim() : ''
    if (!toolUseId) {
      return toolResult({ status: 'error', message: 'tool_detail view requires toolUseId' }, true)
    }
    const messages = forkCutoff ? sliceMessagesUpTo(loadMessages(sessionId), forkCutoff) : loadMessages(sessionId)
    const detail = findToolDetail(messages, toolUseId)
    if (!detail) {
      return toolResult({ status: 'error', message: `Tool use not found: ${toolUseId}` }, true)
    }
    return toolResult({ status: 'ok', view: 'tool_detail', sessionId, tool: detail })
  }

  const limit = clampLimit(args.limit, SESSION_READ_DEFAULT_LIMIT, SESSION_READ_MAX_LIMIT)
  const cursor = args.cursor === null || args.cursor === undefined
    ? null
    : typeof args.cursor === 'number' && Number.isFinite(args.cursor)
      ? Math.floor(args.cursor)
      : null
  const messageId = typeof args.messageId === 'string' ? args.messageId : undefined
  const around = typeof args.around === 'number' && Number.isFinite(args.around)
    ? Math.max(0, Math.floor(args.around))
    : undefined
  const includeThinking = args.includeThinking === true

  const rawMessages = loadMessages(sessionId)
  const allMessages = forkCutoff ? sliceMessagesUpTo(rawMessages, forkCutoff) : rawMessages

  if (view === 'tools') {
    // When messageId is set: index tools on a global-timeline window, then extract.
    // Otherwise: paginate messages that have tools.
    let source: ChatMessage[]
    let page: ReturnType<typeof pageItems<ChatMessage>>

    if (messageId) {
      page = pageItems(allMessages, { limit, cursor, messageId, around })
      source = page.items
    } else {
      const withTools = allMessages.filter((m) => countTools(m) > 0)
      page = pageItems(withTools, { limit, cursor })
      source = page.items
    }

    const entries = source.flatMap((m) => extractToolIndex(m))
    const body = formatToolIndex(entries)
    return toolResult([
      `# Session ${sessionId} — tools`,
      `title: ${header.title} · harness: ${header.harness} · tools on page: ${entries.length}`,
      `cursor: ${page.cursor === null ? 'null' : page.cursor} · hasMore: ${page.hasMore} · totalSource: ${page.total}`,
      '',
      body,
    ].join('\n'))
  }

  // Text views paginate visible blocks, including within a single long task.
  const page = pageTextBlocks(allMessages, { view, limit, cursor, messageId, around, includeThinking })
  const body = formatTextBlocks(page.items, {
    withToolCount: view === 'assistant' || view === 'text',
  })

  return toolResult([
    `# Session ${sessionId} — ${view}`,
    `title: ${header.title} · harness: ${header.harness} · messages: ${header.messageCount}`,
    `page: ${page.items.length} · unit: text_blocks · cursor: ${page.cursor === null ? 'null' : page.cursor} · hasMore: ${page.hasMore} · totalInView: ${page.total}`,
    '',
    body || '_(no text blocks)_',
  ].join('\n'))
}

export {
  sessionCleanupHandler,
  resolveSessionCleanupConfirm,
  rejectSessionCleanupConfirm,
  _resetSessionCleanupConfirmsForTests,
  SESSION_CLEANUP_MAX_DELETE,
  type SessionCleanupArgs,
} from './session-cleanup-tools'
