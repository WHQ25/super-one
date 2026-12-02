/**
 * SuperOne MCP session tag tools: session_tag / session_tag_list
 *
 * Tags are host SQLite metadata (harness-agnostic). Not Claude JSONL.
 */

import { encode as toonEncode } from '@toon-format/toon'
import {
  applySessionTagOp,
  isSessionRefTag,
  normalizeSessionTagList,
  parseSessionTagKind,
  planSessionTagUpdate,
  sessionTagUpdateBody,
} from '@superone/shared/session-tags'
import { getDb } from '../db/database'
import { getSessionTags, isSessionUserRenamed, renameSession as dbRenameSession, setSessionTags } from '../db/db-sessions'
import log from '../logger'
import { getProjectPathById } from '../recent-folders'
import { resolveArchiveScope, type ArchiveProjectScopeArgs } from './session-archive-tools'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'
import { denyMainThreadOnlyIfSubagent } from './main-thread-session-guard'

function toolResult(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }],
    ...(isError ? { isError: true as const } : {}),
  }
}

function toonResult(value: unknown) {
  return toolResult(toonEncode(value))
}

function clampLimit(raw: unknown, fallback: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(1, Math.min(max, Math.floor(raw)))
}

export interface SessionTagArgs {
  sessionId?: string
  sessionIds?: string[]
  add?: string[]
  remove?: string[]
  set?: string[]
}

export async function sessionTagHandler(args: SessionTagArgs, deps: BuiltInSuperoneToolDeps) {
  const denied = await denyMainThreadOnlyIfSubagent(deps.sessionId, 'session_tag')
  if (denied) return toolResult(denied, true)

  const plan = planSessionTagUpdate(args, deps.sessionId)
  if ('error' in plan) return toolResult({ status: 'error', message: plan.error }, true)

  const sessions: Array<{ sessionId: string; tags: string[] }> = []
  const missing: string[] = []
  const failed: Array<{ sessionId: string; message: string }> = []

  for (const sessionId of plan.targets) {
    const current = getSessionTags(sessionId)
    if (current == null) {
      missing.push(sessionId)
      continue
    }
    const next = applySessionTagOp(current, plan.op)
    if ('error' in next) {
      failed.push({ sessionId, message: next.error })
      continue
    }
    if (!setSessionTags(sessionId, next)) {
      missing.push(sessionId)
      continue
    }
    sessions.push({ sessionId, tags: next })
  }

  const body = sessionTagUpdateBody(plan.targets, sessions, missing, failed)
  return toolResult(body, body.status === 'error')
}

export const SESSION_TAG_LIST_DEFAULT_LIMIT = 50
export const SESSION_TAG_LIST_MAX_LIMIT = 100

export interface SessionTagListArgs extends ArchiveProjectScopeArgs {
  query?: string
  kind?: string
  includeHidden?: boolean
  limit?: number
  offset?: number
}

export function sessionTagListHandler(args: SessionTagListArgs, deps: BuiltInSuperoneToolDeps) {
  const scope = resolveArchiveScope(deps, args)
  if ('error' in scope) return scope.error

  const kind = parseSessionTagKind(args.kind)
  if (!kind) {
    return toolResult({ status: 'error', message: 'kind must be label, ref, or all.' }, true)
  }

  const limit = clampLimit(args.limit, SESSION_TAG_LIST_DEFAULT_LIMIT, SESSION_TAG_LIST_MAX_LIMIT)
  const offset = typeof args.offset === 'number' && Number.isFinite(args.offset)
    ? Math.max(0, Math.floor(args.offset))
    : 0

  const where: string[] = []
  const params: unknown[] = []
  if (scope.mode === 'project') {
    where.push('s.project_id = ?')
    params.push(scope.projectId)
  }
  if (args.includeHidden !== true) {
    where.push('COALESCE(s.is_hidden, 0) = 0')
  }

  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
  if (query) {
    where.push("LOWER(je.value) LIKE ?")
    params.push(`%${query}%`)
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
  // Distinct tags are few (bounded by 8 × sessions in scope), so the ref/label split and
  // pagination run in JS: SQLite has no REGEXP and the pattern must stay one source of truth.
  const rows = getDb().prepare(`
    SELECT je.value AS tag, COUNT(DISTINCT s.id) AS sessions
    FROM sessions s, json_each(COALESCE(s.tags_json, '[]')) je
    ${whereSql}
    GROUP BY je.value
    ORDER BY sessions DESC, tag ASC
  `).all(...params) as Array<{ tag: string; sessions: number }>

  const filtered = kind === 'all'
    ? rows
    : rows.filter((r) => isSessionRefTag(r.tag) === (kind === 'ref'))
  const tags = filtered.slice(offset, offset + limit).map((r) => ({ tag: r.tag, sessions: r.sessions }))
  return toonResult({
    ...(scope.mode === 'all'
      ? { allProjects: true }
      : { projectId: scope.projectId, allProjects: false }),
    kind,
    offset,
    limit,
    count: tags.length,
    total: filtered.length,
    tags,
  })
}

export async function sessionRenameHandler(args: { title: string; tags?: string[] }, deps: BuiltInSuperoneToolDeps) {
  const denied = await denyMainThreadOnlyIfSubagent(deps.sessionId, 'session_rename')
  if (denied) {
    return {
      content: [{ type: 'text' as const, text: denied }],
      isError: true,
    }
  }
  const sessionId = deps.sessionId
  const trimmed = args.title.trim().replace(/^["']+|["']+$/g, '').trim()
  if (!trimmed) {
    return {
      content: [{ type: 'text' as const, text: 'Error: empty title.' }],
      isError: true,
    }
  }

  const hasTags = args.tags !== undefined
  let tagsResult: string[] | undefined
  if (hasTags) {
    const applied = applyRenameTags(sessionId, args.tags)
    if ('error' in applied) {
      return {
        content: [{ type: 'text' as const, text: `Error: ${applied.error}` }],
        isError: true,
      }
    }
    tagsResult = applied
  }

  if (isSessionUserRenamed(sessionId)) {
    const tagNote = tagsResult
      ? ` Tags applied: ${JSON.stringify(tagsResult)}. Use session_tag for later tag edits.`
      : ''
    return {
      content: [{
        type: 'text' as const,
        text: `Error: user_locked. The user has manually set this session title. Do not call session_rename again for this session.${tagNote}`,
      }],
      isError: true,
    }
  }
  const session = deps.sessionHost?.getSession(sessionId) ?? null
  if (session) {
    session.setTitle(trimmed, 'agent')
  } else {
    try {
      dbRenameSession(sessionId, trimmed, 'agent')
    } catch (err) {
      log.warn('[session_rename] dbRenameSession error: %s', err instanceof Error ? err.message : String(err))
    }
  }
  const tagSuffix = tagsResult ? ` Tags: ${JSON.stringify(tagsResult)}.` : ''
  return {
    content: [{ type: 'text' as const, text: `Session renamed to "${trimmed}".${tagSuffix}` }],
  }
}

/** Shared by session_rename optional tags (set). */
export function applyRenameTags(sessionId: string, rawTags: unknown): string[] | { error: string } {
  const parsed = normalizeSessionTagList(rawTags)
  if ('error' in parsed) return parsed
  const current = getSessionTags(sessionId)
  if (current == null) return { error: `Session not found: ${sessionId}` }
  if (!setSessionTags(sessionId, parsed.tags)) return { error: `Session not found: ${sessionId}` }
  return parsed.tags
}
