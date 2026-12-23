import { getDb } from './database'
import { restartedTurnMessageIds } from '@superone/runtime/session/restart-resume'
import { getProjectId } from '../recent-folders'
import { serializeMessageContent, rowToChatMessage, deriveHarnessId, deriveAcpAgentId, storedSelectedModel, harnessIdFromProviderId } from '../session/session-repo'
import { activityHarnessKind, recordSessionStarted, recordMessageCounts } from '../usage-stats-service'
import type { ChatMessage, EffortLevel, HarnessId, SessionBotSource, SessionHistoryEntry, PinnedSessionEntry, SettledSessionPage, SessionRemoteControllerInfo } from '@superone/shared/agent-types'
import { parseTagsJson } from '@superone/shared/session-tags'
import {
  sessionTagTermLikePatterns,
  sessionTagTerms,
  sessionTitleLikePatterns,
  type SessionTagTerm,
  type SessionTitleSearchOptions,
} from '@superone/shared/session-title-search'
import log from '../logger'
import { notifyBotList, notifySessionList, notifySessionsDeleted, notifySessionSettled } from '../session/session-list-watch'
import { incrementBotUnread, isBotControlledSession, notBotOwnedSql, resetBotUnread } from './db-bots'
import { syncSessionSearchIndex } from './db-search-index'
import { LOCAL_PARENT_GRANT_SQL, REMOTE_CHILD_ENDPOINT_SQL, loadBotSourcesMap, remoteControllerInfo, resolveRowBotControl, resolveRowBotSource } from './db-remote-controlled-sessions'

interface DbSession {
  id: string
  project_id: string
  title: string | null
  created_at: string
  total_cost_usd: number | null
  context_tokens: number | null
}

interface DbChatMessage {
  id: string
  session_id: string
  sort_order: number
  role: string
  status: string
  content_json: string
  created_at: string
  provider_id: string
  metadata_json: string | null
  checkpoint_id: string | null
  resume_point_id: string | null
}

/**
 * The project a session belongs to. Most mutations are keyed by session id, and
 * a delete has to resolve this *before* the row is gone.
 */
export function projectPathOfSession(sessionId: string): string | null {
  const row = getDb()
    .prepare('SELECT p.path AS path FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ?')
    .get(sessionId) as { path: string } | undefined
  return row?.path ?? null
}

type ListedSessionRow = {
  id: string
  title: string | null
  created_at: string
  last_user_msg_at: string
  is_worktree: number | null
  is_pinned: number | null
  is_hidden: number | null
  is_settled: number | null
  git_branch: string | null
  worktree_path: string | null
  is_automation: number | null
  automation_id: string | null
  provider_session_id: string | null
  provider_id: string | null
  provider: string | null
  acp_agent_id: string | null
  selected_model: string | null
  parent_session_id: string | null
  continued_from?: string | null
  tags_json: string | null
  remote_controller_json: string | null
  seen_completed_message_id: string | null
  child_count?: number | null
  bot_id?: string | null
  bot_role?: string | null
  bot_control?: string | null
}

function mapListedSession(r: ListedSessionRow, botSources: ReadonlyMap<string, SessionBotSource>): SessionHistoryEntry {
  const tags = parseTagsJson(r.tags_json)
  const harnessId = deriveHarnessId(r)
  const acpAgentId = deriveAcpAgentId(r)
  const selectedModel = storedSelectedModel(harnessId, r.selected_model)
  const remoteController = remoteControllerInfo(r.remote_controller_json)
  const childCount = typeof r.child_count === 'number' ? r.child_count : 0
  const botSource = resolveRowBotSource(r, botSources)
  const botControl = resolveRowBotControl(r)
  return {
    sessionId: r.id,
    title: r.title ?? 'Untitled',
    lastActiveAt: r.last_user_msg_at,
    provider: harnessId,
    messageCount: 0,
    ...(r.is_worktree ? { isWorktree: true } : {}),
    ...(r.is_pinned ? { isPinned: true } : {}),
    ...(r.is_hidden ? { isHidden: true } : {}),
    ...(r.is_settled ? { isSettled: true } : {}),
    ...(r.git_branch ? { gitBranch: r.git_branch } : {}),
    ...(r.worktree_path ? { worktreePath: r.worktree_path } : {}),
    ...(r.is_automation ? { isAutomation: true } : {}),
    ...(r.automation_id ? { automationId: r.automation_id } : {}),
    ...(r.provider_session_id ? { providerSessionId: r.provider_session_id } : {}),
    ...(acpAgentId ? { acpAgentId } : {}),
    ...(selectedModel ? { selectedModel } : {}),
    ...(r.parent_session_id ? { parentSessionId: r.parent_session_id } : {}),
    ...(r.continued_from ? { continuedFrom: r.continued_from } : {}),
    ...(childCount > 0 ? { childCount } : {}),
    ...(tags.length ? { tags } : {}),
    ...(remoteController ? { remoteController } : {}),
    ...(botSource ? { botSource } : {}),
    ...(botControl ? { botControl } : {}),
    ...listedUnread(r),
  }
}

/**
 * Sessions joined to their spawn parent. A child whose session lives on another
 * machine is only a mailbox row here, so the sidebar lists it on that machine.
 * A child here whose parent runs on another machine lists as a root.
 */
const RELATED_SESSIONS_CTE = `
  WITH related_sessions AS (
    SELECT s.id, s.title, s.created_at, s.is_worktree, s.is_pinned, s.is_hidden, s.is_settled, s.git_branch, s.worktree_path,
           s.is_automation, s.automation_id, s.provider_session_id, s.provider_id, s.provider, s.acp_agent_id,
           s.selected_model, s.tags_json, s.remote_controller_json, s.seen_completed_message_id,
           s.bot_id, s.bot_role, s.bot_control,
           CASE WHEN s.bot_role = 'work' THEN NULL ELSE g.parent_session_id END AS parent_session_id,
           CASE WHEN s.bot_role = 'work' THEN s.id ELSE COALESCE(g.parent_session_id, s.id) END AS root_session_id,
           (SELECT from_session_id FROM session_continuations WHERE to_session_id = s.id) AS continued_from,
           COALESCE(s.last_user_message_at, s.created_at) AS last_user_msg_at
    FROM sessions s
    LEFT JOIN session_collaboration_grants g
      ON g.child_session_id = s.id
      AND COALESCE(g.kind, 'spawn') = 'spawn'
      AND ${LOCAL_PARENT_GRANT_SQL}
    WHERE s.project_id = ?
      AND (s.bot_id IS NULL OR s.bot_role = 'work')
      AND NOT ${REMOTE_CHILD_ENDPOINT_SQL}`

/** List sessions for a project id from DB (Environment API / local gateway path). */
export function listSessionsForProjectId(
  projectId: string,
  limit?: number,
  offset?: number,
  options?: { includeSettled?: boolean; rootsOnly?: boolean; parentSessionId?: string },
): SessionHistoryEntry[] {
  if (!projectId) return []

  const db = getDb()
  // Settled sessions leave the active list. Search and history ask for them
  // back; the Settled group itself is loaded by listSettledSessions.
  const settledClause = options?.includeSettled ? '' : '\n        AND COALESCE(s.is_settled, 0) = 0'
  const parentSessionId = options?.parentSessionId?.trim() || ''
  const rootsOnly = options?.rootsOnly === true && !parentSessionId
  // A parent page counts direct spawn children so the row can offer expand
  // before those children are read. The child page is that read.
  const baseSql = parentSessionId
    ? `${RELATED_SESSIONS_CTE}${settledClause}
        AND COALESCE(g.parent_session_id,
          CASE WHEN json_valid(s.remote_controller_json)
            THEN json_extract(s.remote_controller_json, '$.externalParent.sessionId') END) = ?
        AND COALESCE(s.bot_role, '') != 'work'
        AND COALESCE(s.is_hidden, 0) = 0
    )
    SELECT * FROM related_sessions
    ORDER BY last_user_msg_at DESC`
    : rootsOnly
      ? `${RELATED_SESSIONS_CTE}${settledClause}
    ), grouped_sessions AS (
      SELECT related_sessions.*,
             MAX(last_user_msg_at) OVER (PARTITION BY root_session_id) AS group_last_active_at,
             SUM(CASE WHEN parent_session_id IS NOT NULL AND COALESCE(is_hidden, 0) = 0 THEN 1 ELSE 0 END)
               OVER (PARTITION BY root_session_id) AS child_count
      FROM related_sessions
    )
    SELECT * FROM grouped_sessions
    WHERE parent_session_id IS NULL
    ORDER BY group_last_active_at DESC, last_user_msg_at DESC`
      : `${RELATED_SESSIONS_CTE}${settledClause}
    ), grouped_sessions AS (
      SELECT related_sessions.*,
             MAX(last_user_msg_at) OVER (PARTITION BY root_session_id) AS group_last_active_at
      FROM related_sessions
    )
    SELECT *
    FROM grouped_sessions
    ORDER BY group_last_active_at DESC,
             CASE WHEN parent_session_id IS NULL THEN 0 ELSE 1 END,
             last_user_msg_at DESC`
  const safeOffset = Math.max(0, offset ?? 0)
  const binds = parentSessionId ? [projectId, parentSessionId] : [projectId]
  // Match remote SessionRuntime.list: apply offset even when limit is omitted.
  // SQLite requires LIMIT with OFFSET; LIMIT -1 means "no upper bound".
  const rows = (limit != null
    ? db.prepare(`${baseSql} LIMIT ? OFFSET ?`).all(...binds, limit, safeOffset)
    : safeOffset > 0
      ? db.prepare(`${baseSql} LIMIT -1 OFFSET ?`).all(...binds, safeOffset)
      : db.prepare(baseSql).all(...binds)
  ) as ListedSessionRow[]

  const botSources = loadBotSourcesMap(db, rows)
  return rows.map((row) => mapListedSession(parentSessionId ? { ...row, parent_session_id: parentSessionId } : row, botSources))
}

/**
 * One session as the project's default list (`listSessionsForProjectId`
 * without options) would return it, or null when that list leaves it out.
 * Hidden rows come back flagged; the list's readers drop them.
 */
export function findListedSession(projectPath: string, sessionId: string): SessionHistoryEntry | null {
  const projectId = getProjectId(projectPath)
  if (!projectId) return null
  const db = getDb()
  const row = db.prepare(`${RELATED_SESSIONS_CTE}
        AND COALESCE(s.is_settled, 0) = 0
        AND s.id = ?
    )
    SELECT * FROM related_sessions`).get(projectId, sessionId) as ListedSessionRow | undefined
  return row ? mapListedSession(row, loadBotSourcesMap(db, [row])) : null
}

/**
 * Map the stored receipt onto the value `Session` expects at resume.
 * NULL (and a row that predates the column) means the history is read.
 * `''` is an explicit unread. Anything else is the message id that was seen.
 */
export function seenReceiptForResume(stored: string | null | undefined): string | null | undefined {
  if (stored == null) return undefined
  return stored === '' ? null : stored
}

/**
 * Persist a read receipt. `''` is explicit unread; a message id has been seen.
 * SQL NULL is only written for a disposed session marked read with no id in
 * hand — that is the legacy "history is read" state, never an unread one.
 * Unchanged values do not notify the sidebar. Neither does a receipt that stays
 * read (NULL or a message id, to another message id): the list only shows the
 * unread bit, and notifying here flashes the sidebar when a foreground turn ends.
 */
export function setSessionSeenReceipt(sessionId: string, receipt: string | null): void {
  const db = getDb()
  const row = db.prepare('SELECT seen_completed_message_id AS receipt FROM sessions WHERE id = ?').get(sessionId) as { receipt: string | null } | undefined
  if (!row) return
  if (receipt === '' && isBotControlledSession(sessionId)) return
  // A bot's Home Thread counts what the user has not seen: every reply that
  // finishes off screen adds one (Session writes `''` for each), any read clears it.
  if (receipt === '' ? incrementBotUnread(sessionId) : resetBotUnread(sessionId)) notifyBotList()
  if (row.receipt === receipt) return
  const unreadChanged = (receipt === '') !== (row.receipt === '')
  db.prepare('UPDATE sessions SET seen_completed_message_id = ? WHERE id = ?').run(receipt, sessionId)
  if (unreadChanged) notifySessionList(projectPathOfSession(sessionId), sessionId)
}

export function clearSessionUnread(sessionId: string): void {
  const db = getDb()
  const row = db.prepare('SELECT seen_completed_message_id AS receipt FROM sessions WHERE id = ?').get(sessionId) as { receipt: string | null } | undefined
  if (row?.receipt === '') setSessionSeenReceipt(sessionId, null)
}

function listedUnread(r: {
  seen_completed_message_id: string | null | undefined
  bot_id?: string | null
  bot_role?: string | null
  bot_control?: string | null
}): { unread: true } | Record<string, never> {
  if (resolveRowBotControl(r) === 'bot') return {}
  return r.seen_completed_message_id === '' ? { unread: true } : {}
}

/** List sessions for a project folder from DB (no external sync). */
export function listSessionsForFolder(folderPath: string, limit?: number, offset?: number): SessionHistoryEntry[] {
  const projectId = getProjectId(folderPath)
  if (!projectId) return []
  return listSessionsForProjectId(projectId, limit, offset)
}

/** Create a new session record in DB. `sessionId` is the stable Session.id used across the app. */
export function createSession(folderPath: string, sessionId: string, title?: string, isWorktree?: boolean, gitBranch?: string, worktreePath?: string, providerId?: string): string {
  const projectId = getProjectId(folderPath)
  if (!projectId) throw new Error(`Project not found for path: ${folderPath}`)

  const db = getDb()
  const now = new Date().toISOString()

  db.prepare(`
    INSERT INTO sessions (id, project_id, title, created_at, last_user_message_at, is_worktree, git_branch, worktree_path, provider_id, provider)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      provider_session_id = CASE WHEN excluded.provider_id IS NOT NULL AND excluded.provider_id IS NOT sessions.provider_id THEN NULL ELSE sessions.provider_session_id END,
      provider_id = COALESCE(excluded.provider_id, provider_id),
      provider = COALESCE(excluded.provider, provider),
      title = CASE WHEN title IS NULL OR title = '' THEN COALESCE(excluded.title, title) ELSE title END,
      git_branch = COALESCE(excluded.git_branch, git_branch),
      worktree_path = COALESCE(excluded.worktree_path, worktree_path)
  `).run(sessionId, projectId, title ?? null, now, now, isWorktree ? 1 : 0, gitBranch ?? null, worktreePath ?? null, providerId ?? null, providerId ? harnessIdFromProviderId(providerId) : null)

  notifySessionList(folderPath, sessionId)
  return sessionId
}

export function createAutomationSession(
  folderPath: string,
  sessionId: string,
  title: string,
  automationId: string,
  provider: HarnessId | 'acp' = 'claude',
  worktree?: {
    isWorktree?: boolean
    gitBranch?: string | null
    worktreePath?: string | null
  },
): string {
  const projectId = getProjectId(folderPath)
  if (!projectId) throw new Error(`Project not found for path: ${folderPath}`)

  const db = getDb()
  const now = new Date().toISOString()

  db.prepare(`
    INSERT INTO sessions (id, project_id, title, created_at, last_user_message_at, is_automation, automation_id, provider, is_pinned, is_worktree, git_branch, worktree_path)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?, ?)
  `).run(
    sessionId,
    projectId,
    title,
    now,
    now,
    automationId,
    provider,
    worktree?.isWorktree ? 1 : 0,
    worktree?.gitBranch ?? null,
    worktree?.worktreePath ?? null,
  )

  notifySessionList(folderPath, sessionId)
  return sessionId
}

export function renameSession(sessionId: string, title: string, source: 'user' | 'agent' = 'user'): void {
  const db = getDb()
  if (source === 'user') {
    db.prepare('UPDATE sessions SET title = ?, is_user_renamed = 1 WHERE id = ?').run(title, sessionId)
  } else {
    db.prepare('UPDATE sessions SET title = ? WHERE id = ? AND is_user_renamed = 0').run(title, sessionId)
  }
  notifySessionList(projectPathOfSession(sessionId), sessionId)
}

export function isSessionUserRenamed(sessionId: string): boolean {
  const row = getDb().prepare('SELECT is_user_renamed FROM sessions WHERE id = ?').get(sessionId) as { is_user_renamed: number } | undefined
  return row?.is_user_renamed === 1
}

export function getSessionTags(sessionId: string): string[] | null {
  const row = getDb().prepare('SELECT tags_json FROM sessions WHERE id = ?').get(sessionId) as { tags_json: string | null } | undefined
  if (!row) return null
  return parseTagsJson(row.tags_json)
}

/** Returns false when the session id is unknown. */
export function setSessionTags(sessionId: string, tags: string[]): boolean {
  const result = getDb().prepare('UPDATE sessions SET tags_json = ? WHERE id = ?').run(JSON.stringify(tags), sessionId)
  return result.changes > 0
}

/** Save full session state to DB: upsert messages into chat_messages, update session metadata */
export function saveSessionState(
  sessionId: string,
  data: { messages: ChatMessage[]; totalCostUsd: number; contextTokens: number; title?: string; provider?: string },
): void {
  const db = getDb()
  const lastUserMessageAt = [...data.messages].reverse().find((msg) => msg.role === 'user')?.createdAt ?? null

  const upsertMsg = db.prepare(`
    INSERT INTO chat_messages (id, session_id, sort_order, role, status, content_json, created_at, provider_id, metadata_json, checkpoint_id, resume_point_id, usage_counted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      status = excluded.status,
      content_json = excluded.content_json,
      metadata_json = excluded.metadata_json,
      checkpoint_id = excluded.checkpoint_id,
      resume_point_id = excluded.resume_point_id,
      usage_counted_at = COALESCE(chat_messages.usage_counted_at, excluded.usage_counted_at)
  `)

  const updateSession = data.title
    ? db.prepare(`
        UPDATE sessions
        SET total_cost_usd = ?, context_tokens = ?, provider = ?, last_user_message_at = COALESCE(?, last_user_message_at, created_at),
            title = CASE WHEN title IS NULL OR title = '' THEN ? ELSE title END
        WHERE id = ?
      `)
    : db.prepare(`
        UPDATE sessions
        SET total_cost_usd = ?, context_tokens = ?, provider = ?, last_user_message_at = COALESCE(?, last_user_message_at, created_at)
        WHERE id = ?
      `)

  const sessionRow = db.prepare(`
    SELECT created_at, usage_counted_at FROM sessions WHERE id = ?
  `).get(sessionId) as { created_at: string; usage_counted_at: string | null } | undefined

  const priorCounted = db.prepare(`
    SELECT id FROM chat_messages WHERE session_id = ? AND usage_counted_at IS NOT NULL
  `).all(sessionId) as Array<{ id: string }>
  const priorCountedIds = new Set(priorCounted.map((r) => r.id))

  const provider = data.provider ?? 'claude'
  const harness = activityHarnessKind(provider)

  const newlyCountedMessages: Array<{ role: string; createdAt: string }> = []
  let countSessionStarted = false

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM chat_messages WHERE session_id = ?').run(sessionId)
    for (let i = 0; i < data.messages.length; i++) {
      const msg = data.messages[i]
      const isAssistantComplete = msg.role === 'assistant' && msg.status === 'complete'
      const isUser = msg.role === 'user'
      const wasAlreadyCounted = priorCountedIds.has(msg.id)
      const shouldCount = !wasAlreadyCounted && (isUser || isAssistantComplete)
      const usageCountedAt = wasAlreadyCounted || shouldCount ? new Date().toISOString() : null

      upsertMsg.run(
        msg.id,
        sessionId,
        i,
        msg.role,
        msg.status === 'streaming' ? 'interrupted' : msg.status,
        serializeMessageContent(msg),
        msg.createdAt,
        msg.providerId,
        msg.metadata ? JSON.stringify(msg.metadata) : null,
        msg.checkpointId ?? null,
        msg.resumePointId ?? null,
        usageCountedAt,
      )

      if (shouldCount) {
        newlyCountedMessages.push({ role: msg.role, createdAt: msg.createdAt })
      }
    }

    syncSessionSearchIndex(db, sessionId, data.messages)

    if (data.title) {
      updateSession.run(data.totalCostUsd, data.contextTokens, provider, lastUserMessageAt, data.title, sessionId)
    } else {
      updateSession.run(data.totalCostUsd, data.contextTokens, provider, lastUserMessageAt, sessionId)
    }

    if (sessionRow && !sessionRow.usage_counted_at) {
      db.prepare('UPDATE sessions SET usage_counted_at = ? WHERE id = ?').run(new Date().toISOString(), sessionId)
      countSessionStarted = true
    }
  })

  tx()

  if (harness) {
    if (countSessionStarted && sessionRow) {
      recordSessionStarted(harness, sessionRow.created_at)
    }
    if (newlyCountedMessages.length > 0) {
      const userByDay = new Map<string, number>()
      const assistantByDay = new Map<string, number>()
      for (const m of newlyCountedMessages) {
        if (m.role === 'user') {
          userByDay.set(m.createdAt, (userByDay.get(m.createdAt) ?? 0) + 1)
        } else if (m.role === 'assistant') {
          assistantByDay.set(m.createdAt, (assistantByDay.get(m.createdAt) ?? 0) + 1)
        }
      }
      for (const [createdAt, n] of userByDay) {
        recordMessageCounts(harness, createdAt, { userMessages: n })
      }
      for (const [createdAt, n] of assistantByDay) {
        recordMessageCounts(harness, createdAt, { assistantMessages: n })
      }
    }
  }
}

/** A session's stored settings and identity, without its transcript. */
export interface StoredSessionState {
  totalCostUsd: number
  contextTokens: number
  isWorktree: boolean
  gitBranch: string | null
  worktreePath: string | null
  provider: string
  providerSessionId: string | null
  parentSessionId: string | null
  continuedIn: string | null
  continuedFrom: string | null
  apiProviderId: string | null
  acpAgentId: string | null
  selectedModel: string | null
  selectedEffort: EffortLevel | null
  codexServiceTier: string | null
  title: string | null
  remoteController: SessionRemoteControllerInfo | null
}

/** Load session state from DB */
export function loadSessionState(sessionId: string): (StoredSessionState & { messages: ChatMessage[] }) | null {
  const stored = loadStoredSessionState(sessionId)
  if (!stored) return null
  const rows = getDb().prepare(`
    SELECT id, role, status, content_json, created_at, provider_id, metadata_json, checkpoint_id, resume_point_id
    FROM chat_messages
    WHERE session_id = ?
    ORDER BY sort_order ASC
  `).all(sessionId) as DbChatMessage[]
  return { messages: rows.map(rowToChatMessage), ...stored }
}

export function loadStoredSessionState(sessionId: string): StoredSessionState | null {
  const db = getDb()

  const session = db.prepare(`
    SELECT title, total_cost_usd, context_tokens, is_worktree, git_branch, worktree_path,
      provider, provider_id, provider_session_id, api_provider_id, acp_agent_id,
      selected_model, selected_effort, codex_service_tier, remote_controller_json,
      (SELECT parent_session_id FROM session_collaboration_grants
        WHERE child_session_id = sessions.id AND COALESCE(kind, 'spawn') = 'spawn') AS parent_session_id,
      (SELECT to_session_id FROM session_continuations WHERE from_session_id = sessions.id) AS continued_in,
      (SELECT from_session_id FROM session_continuations WHERE to_session_id = sessions.id) AS continued_from
    FROM sessions WHERE id = ?
  `).get(sessionId) as (DbSession & { is_worktree: number | null; git_branch: string | null; worktree_path: string | null; provider: string | null; provider_id: string | null; provider_session_id: string | null; parent_session_id: string | null; continued_in: string | null; continued_from: string | null; api_provider_id: string | null; acp_agent_id: string | null; selected_model: string | null; selected_effort: string | null; codex_service_tier: string | null; remote_controller_json: string | null }) | undefined

  if (!session) return null

  const provider = deriveHarnessId(session)
  return {
    totalCostUsd: session.total_cost_usd ?? 0,
    contextTokens: session.context_tokens ?? 0,
    isWorktree: !!(session.is_worktree),
    gitBranch: session.git_branch ?? null,
    worktreePath: session.worktree_path ?? null,
    provider,
    providerSessionId: session.provider_session_id ?? null,
    parentSessionId: session.parent_session_id ?? null,
    continuedIn: session.continued_in ?? null,
    continuedFrom: session.continued_from ?? null,
    apiProviderId: session.api_provider_id ?? null,
    acpAgentId: deriveAcpAgentId(session),
    selectedModel: storedSelectedModel(provider, session.selected_model),
    selectedEffort: (session.selected_effort as EffortLevel | null) ?? null,
    codexServiceTier: session.codex_service_tier ?? null,
    title: session.title ?? null,
    remoteController: remoteControllerInfo(session.remote_controller_json),
  }
}

export function sessionBelongsToProject(folderPath: string, sessionId: string): boolean {
  const projectId = getProjectId(folderPath)
  if (!projectId) return false
  const db = getDb()
  const row = db.prepare(`
    SELECT 1 AS found
    FROM sessions
    WHERE project_id = ? AND id = ?
    LIMIT 1
  `).get(projectId, sessionId) as { found: number } | undefined
  return !!row
}

export function loadSessionMessagesPaginated(
  sessionId: string,
  limit: number,
  cursor?: number,
): { messages: ChatMessage[]; cursor: number | null; hasMore: boolean } {
  const db = getDb()
  const count = (db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE session_id = ?').get(sessionId) as { count: number }).count
  const endIndex = Math.min(count, Math.max(0, Math.floor(cursor ?? count)))
  const pageSize = Math.min(200, Math.max(1, Math.floor(limit)))
  const startIndex = Math.max(0, endIndex - pageSize)
  const slice = db.prepare(`
    SELECT id, sort_order, role, status, content_json, created_at, provider_id, metadata_json, checkpoint_id, resume_point_id
    FROM chat_messages WHERE session_id = ?
    ORDER BY sort_order ASC LIMIT ? OFFSET ?
  `).all(sessionId, endIndex - startIndex, startIndex) as DbChatMessage[]
  const hasMore = startIndex > 0

  const messages: ChatMessage[] = slice.map(rowToChatMessage)

  return { messages, cursor: hasMore ? startIndex : null, hasMore }
}

/** One persisted message, for a lookup that must not page the transcript back in. */
export function loadSessionMessage(sessionId: string, messageId: string): ChatMessage | null {
  const row = getDb().prepare(`
    SELECT id, sort_order, role, status, content_json, created_at, provider_id, metadata_json, checkpoint_id, resume_point_id
    FROM chat_messages WHERE session_id = ? AND id = ?
  `).get(sessionId, messageId) as DbChatMessage | undefined
  return row ? rowToChatMessage(row) : null
}

/** Delete a session and its messages (cascade). */
export function deleteSession(sessionId: string): void {
  const db = getDb()
  // Resolved while the row still exists; after the DELETE there is nothing to join.
  const projectPath = projectPathOfSession(sessionId)
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId)
  notifySessionList(projectPath, sessionId)
  notifySessionsDeleted([sessionId])
}

/** Delete non-pinned sessions older than cutoffDate for a project. Returns deleted session IDs. */
export function deleteSessionsOlderThan(folderPath: string, cutoffDate: string): string[] {
  const projectId = getProjectId(folderPath)
  if (!projectId) return []

  const db = getDb()

  const rows = db.prepare(`
    SELECT s.id
    FROM sessions s
    WHERE s.project_id = ?
      AND COALESCE(s.is_pinned, 0) = 0
      AND COALESCE(s.last_user_message_at, s.created_at) < ?
  `).all(projectId, cutoffDate) as Array<{ id: string }>

  const ids = rows.map((r) => r.id)
  if (ids.length === 0) return []

  const placeholders = ids.map(() => '?').join(',')
  db.prepare(`DELETE FROM sessions WHERE id IN (${placeholders})`).run(...ids)

  notifySessionList(folderPath)
  notifySessionsDeleted(ids)
  return ids
}

/** Pin or unpin a session. */
export function pinSession(sessionId: string, pinned: boolean): void {
  const db = getDb()
  db.prepare('UPDATE sessions SET is_pinned = ? WHERE id = ?').run(pinned ? 1 : 0, sessionId)
  notifySessionList(projectPathOfSession(sessionId), sessionId)
}

/** Hide or unhide a session. */
/** True once the session holds any transcript at all. */
/**
 * Harness a stored session belongs to, without loading its transcript.
 * `loadSessionState` answers the same thing but reads every message to do it,
 * which is far too much for a caller that only needs to pick the right defaults.
 */
export function readSessionHarnessId(sessionId: string): HarnessId | null {
  const row = getDb()
    .prepare('SELECT provider, provider_id FROM sessions WHERE id = ?')
    .get(sessionId) as { provider: string | null; provider_id: string | null } | undefined
  return row ? deriveHarnessId(row) : null
}

/** Does this desktop still have a row for the session? Used by sync-zone reclaim (§7). */
export function sessionExists(sessionId: string): boolean {
  const row = getDb().prepare('SELECT 1 FROM sessions WHERE id = ?').get(sessionId) as unknown
  return row !== undefined
}

/**
 * An update restart cut the session's last turn off and a model-only turn
 * continues it (`session/restart-resume.ts`): its messages read as complete,
 * not interrupted. A row the quit left `streaming` would read as interrupted too.
 */
export function settleRestartedTurn(sessionId: string): void {
  const rows = getDb()
    .prepare('SELECT id, role, status FROM chat_messages WHERE session_id = ? ORDER BY sort_order')
    .all(sessionId) as Array<{ id: string; role: string; status: string }>
  const settle = getDb().prepare("UPDATE chat_messages SET status = 'complete' WHERE session_id = ? AND id = ?")
  for (const messageId of restartedTurnMessageIds(rows)) settle.run(sessionId, messageId)
}

export function sessionHasMessages(sessionId: string): boolean {
  const row = getDb()
    .prepare('SELECT 1 AS present FROM chat_messages WHERE session_id = ? LIMIT 1')
    .get(sessionId) as { present: number } | undefined
  return !!row
}

/**
 * Message counts for a page of sessions in one query. A session with no
 * messages has no entry; read it as zero. One statement rather than one per
 * row: the remote list is asked for over a relay round trip, and thirty
 * `COUNT(*)` calls back to back were a visible share of its answer time.
 */
export function countMessagesForSessions(sessionIds: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  if (!sessionIds.length) return counts
  const rows = getDb().prepare(`
    SELECT session_id, COUNT(*) AS count FROM chat_messages
    WHERE session_id IN (${sessionIds.map(() => '?').join(',')})
    GROUP BY session_id
  `).all(...sessionIds) as { session_id: string; count: number }[]
  for (const row of rows) counts.set(row.session_id, row.count)
  return counts
}

export function hideSession(sessionId: string, hidden: boolean): void {
  const db = getDb()
  db.prepare('UPDATE sessions SET is_hidden = ? WHERE id = ?').run(hidden ? 1 : 0, sessionId)
  notifySessionList(projectPathOfSession(sessionId), sessionId)
}

function messageIdsForSession(sessionId: string): string[] {
  const rows = getDb().prepare('SELECT id FROM chat_messages WHERE session_id = ?').all(sessionId) as { id: string }[]
  return rows.map((row) => row.id).filter((id) => id.length > 0)
}

/**
 * Finished sessions leave the active list and the pin strip. The row stays.
 * Settling drops saved read-aloud audio for the session's messages. Unsettle
 * does not bring that audio back.
 */
export function settleSession(sessionId: string, settled: boolean): void {
  const db = getDb()
  db.prepare('UPDATE sessions SET is_settled = ? WHERE id = ?').run(settled ? 1 : 0, sessionId)
  notifySessionList(projectPathOfSession(sessionId), sessionId)
  if (!settled) return
  notifySessionSettled(sessionId)
  let messageIds: string[] = []
  try {
    messageIds = messageIdsForSession(sessionId)
  } catch (error) {
    log.warn(`[speech-cache] failed to list messages for settled session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  if (messageIds.length === 0) return
  void import('../speech/session-cache')
    .then((mod) => mod.clearSpeechCache(messageIds))
    .catch((error: unknown) => {
      log.warn(`[speech-cache] failed to clear settled session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
    })
}

/**
 * Direct spawn children of a parent. Link peers and handoff sessions are
 * independent and are not included. The one-shot migration does not use this.
 */
export function spawnChildSessionIds(parentId: string): string[] {
  if (!parentId) return []
  const rows = getDb().prepare(`
    SELECT child_session_id AS id FROM session_collaboration_grants
    WHERE parent_session_id = ?
      AND child_session_id IS NOT NULL
      AND COALESCE(kind, 'spawn') = 'spawn'
  `).all(parentId) as Array<{ id: string }>
  return rows.map((row) => row.id).filter((id) => id && id !== parentId)
}

/**
 * Settling a parent also finishes its spawn children and marks them read.
 * Callers refuse first when a spawn child still has an open turn.
 * Their harness processes are stopped by the caller. Unsettle does not call this.
 * `skipIds` keeps the calling session from settling itself when it is listed
 * as a child.
 */
export function settleSpawnChildren(parentId: string, skipIds?: ReadonlySet<string>): string[] {
  const childIds = spawnChildSessionIds(parentId).filter((childId) => !skipIds?.has(childId))
  for (const childId of childIds) {
    settleSession(childId, true)
    setSessionSeenReceipt(childId, null)
  }
  return childIds
}

/** Columns every cross-project session list needs, plus the project it lives in. */
/** Cross-project lists leave out bot homes and bot sessions; they are listed under their bot. */
const NOT_BOT_OWNED = notBotOwnedSql({ project: 'p', session: 's' })

const CROSS_PROJECT_SESSION_SELECT = `
    SELECT s.id, s.title, s.created_at, s.is_worktree, s.is_pinned, s.is_settled, s.is_automation, s.automation_id,
           s.provider_session_id, s.provider_id, s.provider, s.acp_agent_id, s.seen_completed_message_id,
           s.bot_id, s.bot_role, s.bot_control, s.tags_json,
           (SELECT from_session_id FROM session_continuations WHERE to_session_id = s.id) AS continued_from,
           p.path AS folder_path, p.name AS folder_name,
           COALESCE(s.last_user_message_at, s.created_at) AS last_user_msg_at
    FROM sessions s
    JOIN projects p ON p.id = s.project_id`

type CrossProjectSessionRow = { id: string; title: string | null; created_at: string; last_user_msg_at: string; is_worktree: number | null; is_pinned: number | null; is_settled: number | null; is_automation: number | null; automation_id: string | null; provider_session_id: string | null; provider_id: string | null; provider: string | null; acp_agent_id: string | null; seen_completed_message_id: string | null; bot_id?: string | null; bot_role?: string | null; bot_control?: string | null; tags_json: string | null; continued_from?: string | null; folder_path: string; folder_name: string }

function mapCrossProjectSession(r: CrossProjectSessionRow, botSources: ReadonlyMap<string, SessionBotSource>): PinnedSessionEntry {
  const acpAgentId = deriveAcpAgentId(r)
  const botSource = resolveRowBotSource(r, botSources)
  const botControl = resolveRowBotControl(r)
  const tags = parseTagsJson(r.tags_json)
  return {
    sessionId: r.id,
    title: r.title ?? 'Untitled',
    lastActiveAt: r.last_user_msg_at,
    provider: deriveHarnessId(r),
    messageCount: 0,
    ...(r.is_worktree ? { isWorktree: true } : {}),
    ...(r.is_pinned ? { isPinned: true } : {}),
    ...(r.is_settled ? { isSettled: true } : {}),
    ...(r.is_automation ? { isAutomation: true } : {}),
    ...(r.automation_id ? { automationId: r.automation_id } : {}),
    ...(r.continued_from ? { continuedFrom: r.continued_from } : {}),
    ...(r.provider_session_id ? { providerSessionId: r.provider_session_id } : {}),
    ...(acpAgentId ? { acpAgentId } : {}),
    ...(tags.length ? { tags } : {}),
    ...(botSource ? { botSource } : {}),
    ...(botControl ? { botControl } : {}),
    ...listedUnread(r),
    folderPath: r.folder_path,
    folderName: r.folder_name,
  }
}

/** One session by id with the project it lives in; null when unknown or hidden. */
export function findSessionAcrossProjects(sessionId: string): PinnedSessionEntry | null {
  const db = getDb()
  const row = db.prepare(`
    ${CROSS_PROJECT_SESSION_SELECT}
    WHERE s.id = ? AND COALESCE(s.is_hidden, 0) = 0
  `).get(sessionId) as CrossProjectSessionRow | undefined
  if (!row) return null
  return mapCrossProjectSession(row, loadBotSourcesMap(db, [row]))
}

/** List all pinned sessions across all projects. */
export function listPinnedSessions(): PinnedSessionEntry[] {
  const db = getDb()
  const rows = db.prepare(`
    ${CROSS_PROJECT_SESSION_SELECT}
    WHERE s.is_pinned = 1 AND COALESCE(s.is_hidden, 0) = 0 AND COALESCE(s.is_settled, 0) = 0
      AND ${NOT_BOT_OWNED}
    ORDER BY last_user_msg_at DESC
  `).all() as CrossProjectSessionRow[]
  const botSources = loadBotSourcesMap(db, rows)
  return rows.map((row) => mapCrossProjectSession(row, botSources))
}

/**
 * Finished sessions. Hidden system rows stay out.
 * `projectPath` limits the page to one project. `limit` pages the result;
 * omit it only for a caller that really wants every row.
 * `total` counts every matching row, not just this page.
 */
export function listSettledSessions(options?: {
  projectPath?: string
  limit?: number
  offset?: number
}): SettledSessionPage {
  const filters = ['COALESCE(s.is_settled, 0) = 1', 'COALESCE(s.is_hidden, 0) = 0', NOT_BOT_OWNED]
  const filterParams: Array<string | number> = []
  if (options?.projectPath) {
    filters.push('p.path = ?')
    filterParams.push(options.projectPath)
  }
  const where = filters.join(' AND ')
  let sql = `
    ${CROSS_PROJECT_SESSION_SELECT}
    WHERE ${where}
    ORDER BY last_user_msg_at DESC`
  const listParams = [...filterParams]
  if (options?.limit != null) {
    const limit = Math.max(1, Math.min(Math.floor(options.limit), 200))
    const offset = Math.max(0, Math.floor(options.offset ?? 0))
    sql += ' LIMIT ? OFFSET ?'
    listParams.push(limit, offset)
  }
  const db = getDb()
  const rows = db.prepare(sql).all(...listParams) as CrossProjectSessionRow[]
  const totalRow = db.prepare(`
    SELECT COUNT(*) AS total
    FROM sessions s
    JOIN projects p ON p.id = s.project_id
    WHERE ${where}
  `).get(...filterParams) as { total: number } | undefined
  const botSources = loadBotSourcesMap(db, rows)
  return {
    sessions: rows.map((row) => mapCrossProjectSession(row, botSources)),
    total: Number(totalRow?.total ?? 0),
  }
}

function clampSessionSearchLimit(limit: number | undefined): number {
  const n = typeof limit === 'number' && Number.isFinite(limit) ? Math.floor(limit) : 50
  return Math.max(1, Math.min(n, 200))
}

interface SqlFragment {
  sql: string
  params: string[]
}

const SESSION_TAG_VALUES = `json_each(CASE WHEN json_valid(s.tags_json) THEN s.tags_json ELSE '[]' END)`
const NO_SQL_MATCH: SqlFragment = { sql: '0', params: [] }
const NO_TAG_MATCH = { match: NO_SQL_MATCH, exact: NO_SQL_MATCH }

function sessionTagHitSql(term: SessionTagTerm): SqlFragment {
  return term.refTags
    ? { sql: `EXISTS (SELECT 1 FROM ${SESSION_TAG_VALUES} WHERE value IN (?, ?))`, params: [...term.refTags] }
    : {
        sql: `EXISTS (SELECT 1 FROM ${SESSION_TAG_VALUES} WHERE value LIKE ? ESCAPE '\\')`,
        params: [sessionTagTermLikePatterns(term).tagPrefix],
      }
}

/**
 * SQL form of `sessionTagMatchTier`: `match` is any tag tier, `exact` is tier 0.
 */
function sessionTagMatchSql(query: string): { match: SqlFragment; exact: SqlFragment } {
  const terms = sessionTagTerms(query)
  if (terms.length === 0) return NO_TAG_MATCH
  const hits = terms.map(sessionTagHitSql)
  const titleContains = `LOWER(COALESCE(s.title, '')) LIKE ? ESCAPE '\\'`
  const every = terms.map((term, i) => ({
    sql: `(${hits[i]!.sql} OR ${titleContains})`,
    params: [...hits[i]!.params, sessionTagTermLikePatterns(term).titleContains],
  }))
  const match: SqlFragment = {
    sql: `(${every.map((f) => f.sql).join(' AND ')} AND (${hits.map((f) => f.sql).join(' OR ')}))`,
    params: [...every.flatMap((f) => f.params), ...hits.flatMap((f) => f.params)],
  }
  const only = terms.length === 1 ? terms[0]! : null
  const exact: SqlFragment = !only
    ? NO_SQL_MATCH
    : only.refTags
      ? hits[0]!
      : { sql: `EXISTS (SELECT 1 FROM ${SESSION_TAG_VALUES} WHERE value = ?)`, params: [only.text] }
  return { match, exact }
}

/**
 * Title search across projects on this machine.
 *
 * A title matches when the query is a case-insensitive subsequence. Order is
 * `mentionMatchTier`: prefix, then a word separator, then a substring, then
 * subsequence-only. With `matchTags`, query words also match session tags, by
 * the rule in `@superone/shared/session-title-search` (`sessionSearchTier`). Recency
 * breaks ties. An empty query is the recent list, with no pattern.
 * `projectPaths` (host folder paths) limits the search to those projects;
 * omit it to span every project.
 *
 * Titles and tags only — the transcript-wide search with snippets is `session_search`.
 */
export function searchSessionsByTitle(
  query: string,
  limit = 50,
  projectPaths?: readonly string[],
  options: SessionTitleSearchOptions = {},
): PinnedSessionEntry[] {
  const cap = clampSessionSearchLimit(limit)
  const paths = (projectPaths ?? []).filter((path) => path.length > 0)
  const pathClause = paths.length > 0 ? ` AND p.path IN (${paths.map(() => '?').join(',')})` : ''
  const needle = query.trim()
  if (!needle) {
    const db = getDb()
    const rows = db.prepare(`
      ${CROSS_PROJECT_SESSION_SELECT}
      WHERE COALESCE(s.is_hidden, 0) = 0 AND ${NOT_BOT_OWNED}${pathClause}
      ORDER BY last_user_msg_at DESC
      LIMIT ?
    `).all(...paths, cap) as CrossProjectSessionRow[]
    const botSources = loadBotSourcesMap(db, rows)
    return rows.map((row) => mapCrossProjectSession(row, botSources))
  }
  const patterns = sessionTitleLikePatterns(needle)
  const tagMatch = options.matchTags ? sessionTagMatchSql(needle) : NO_TAG_MATCH
  const titleLike = `LOWER(COALESCE(s.title, '')) LIKE ? ESCAPE '\\'`
  const wordLike = patterns.wordPrefix.map(() => titleLike).join(' OR ')
  const db = getDb()
  const rows = db.prepare(`
    ${CROSS_PROJECT_SESSION_SELECT}
    WHERE COALESCE(s.is_hidden, 0) = 0 AND ${NOT_BOT_OWNED}
      AND (${titleLike} OR ${tagMatch.match.sql})${pathClause}
    ORDER BY CASE
      WHEN ${titleLike} OR ${tagMatch.exact.sql} THEN 0
      WHEN ${wordLike} THEN 1
      WHEN ${titleLike} OR ${tagMatch.match.sql} THEN 2
      ELSE 3
    END, last_user_msg_at DESC
    LIMIT ?
  `).all(
    patterns.subsequence,
    ...tagMatch.match.params,
    ...paths,
    patterns.prefix,
    ...tagMatch.exact.params,
    ...patterns.wordPrefix,
    patterns.contains,
    ...tagMatch.match.params,
    cap,
  ) as CrossProjectSessionRow[]
  const botSources = loadBotSourcesMap(db, rows)
  return rows.map((row) => mapCrossProjectSession(row, botSources))
}
