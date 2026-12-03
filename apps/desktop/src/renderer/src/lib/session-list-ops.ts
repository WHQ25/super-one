/**
 * Unified session list loading via Environment API.
 *
 * Local and remote are both ExecutionEnvironments:
 *   window.environment.listSessions(connectionId, projectId, { limit, offset })
 *
 * Product list is always paginated — limit + offset are required on every call.
 * Lists use the same paginated environment route as individual session commands.
 */
import type { SessionHistoryEntry } from '@superone/shared/agent-types'
import { resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import { providerSessionIdFromResume } from '@superone/shared/environment'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'

export type ListSessionsPageOptions = {
  limit: number
  offset: number
  /** Optional known project id (remote only; local path is authoritative). */
  projectId?: string | null
  /** History and search include finished sessions. The active list leaves them out. */
  includeSettled?: boolean
  /** Active sidebar pages. Children stay out until their parent is expanded. */
  rootsOnly?: boolean
  /** One parent's spawn children. */
  parentSessionId?: string
}

type EnvironmentSessionRow = {
  sessionId: string
  title: string
  lastActiveAt: string
  provider?: string
  messageCount: number
  isPinned?: boolean
  isHidden?: boolean
  isSettled?: boolean
  worktreePath?: string | null
  isWorktree?: boolean
  parentSessionId?: string
  childCount?: number
  gitBranch?: string
  isAutomation?: boolean
  automationId?: string | null
  acpAgentId?: string
  providerSessionId?: string
  tags?: string[]
  botSource?: SessionHistoryEntry['botSource']
  botControl?: SessionHistoryEntry['botControl']
}

/** Active sidebar rows. Hidden system rows and settled sessions stay out of a project list. */
export function isListedSession(session: { isHidden?: boolean; isSettled?: boolean }): boolean {
  return session.isHidden !== true && session.isSettled !== true
}

export function withSessionBotControl(
  sessions: SessionHistoryEntry[],
  sessionId: string,
  botControl: 'bot' | 'user',
): SessionHistoryEntry[] {
  return sessions.map((entry) => (entry.sessionId === sessionId ? { ...entry, botControl } : entry))
}

/** Normalize environment listSessions rows to SessionHistoryEntry. */
export function mapEnvironmentSessionRow(row: EnvironmentSessionRow): SessionHistoryEntry {
  return {
    sessionId: row.sessionId,
    title: row.title,
    lastActiveAt: row.lastActiveAt,
    provider: (row.provider as SessionHistoryEntry['provider']) ?? 'claude',
    messageCount: row.messageCount ?? 0,
    isPinned: row.isPinned,
    isHidden: row.isHidden,
    ...(row.isSettled ? { isSettled: true } : {}),
    worktreePath: row.worktreePath ?? undefined,
    isWorktree: row.isWorktree ?? Boolean(row.worktreePath),
    ...(row.parentSessionId ? { parentSessionId: row.parentSessionId } : {}),
    ...(typeof row.childCount === 'number' && row.childCount > 0 ? { childCount: row.childCount } : {}),
    ...(row.gitBranch ? { gitBranch: row.gitBranch } : {}),
    ...(row.isAutomation ? { isAutomation: true } : {}),
    ...(row.automationId ? { automationId: row.automationId } : {}),
    ...(row.acpAgentId ? { acpAgentId: row.acpAgentId } : {}),
    ...(row.providerSessionId ? { providerSessionId: row.providerSessionId } : {}),
    ...(row.botSource ? { botSource: row.botSource } : {}),
    ...(row.botControl ? { botControl: row.botControl } : {}),
    ...(Array.isArray(row.tags) && row.tags.length
      ? { tags: row.tags.filter((t): t is string => typeof t === 'string') }
      : {}),
  }
}

export function mapEnvironmentSessionRecord(raw: unknown, fallbackSessionId: string): SessionHistoryEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const sessionId = typeof r.sessionId === 'string' && r.sessionId ? r.sessionId : fallbackSessionId
  if (!sessionId) return null
  const title = typeof r.title === 'string' && r.title.trim() ? r.title.trim() : 'Untitled'
  const ts = typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt)
    ? r.updatedAt
    : typeof r.createdAt === 'number' && Number.isFinite(r.createdAt)
      ? r.createdAt
      : null
  const lastActiveAt = typeof r.lastActiveAt === 'string' && r.lastActiveAt
    ? r.lastActiveAt
    : new Date(ts ?? Date.now()).toISOString()
  const acpAgentId = typeof r.acpAgentId === 'string' && r.acpAgentId.trim() ? r.acpAgentId.trim() : undefined
  const providerId = typeof r.providerId === 'string' ? r.providerId : null
  const rawProvider = typeof r.provider === 'string' && r.provider
    ? r.provider
    : typeof r.harnessId === 'string' && r.harnessId
      ? r.harnessId
      : providerId ?? 'claude'
  const provider = resolveLegacyHarnessId(rawProvider, { acpAgentId: acpAgentId ?? null, providerId }) ?? rawProvider
  const messageCount = typeof r.messageCount === 'number' && Number.isFinite(r.messageCount)
    ? r.messageCount
    : Array.isArray(r.transcript)
      ? r.transcript.length
      : 0
  const providerSessionId = (typeof r.providerSessionId === 'string' && r.providerSessionId ? r.providerSessionId : undefined)
    ?? providerSessionIdFromResume(typeof r.providerResume === 'string' ? r.providerResume : null)
    ?? undefined
  const worktreePath = typeof r.worktreePath === 'string' && r.worktreePath ? r.worktreePath : undefined
  const botSource = r.botSource && typeof r.botSource === 'object'
    && typeof (r.botSource as { botId?: unknown }).botId === 'string'
    && typeof (r.botSource as { name?: unknown }).name === 'string'
    ? (r.botSource as SessionHistoryEntry['botSource'])
    : undefined
  const botControl = r.botControl === 'bot' || r.botControl === 'user' ? r.botControl : undefined
  return mapEnvironmentSessionRow({
    sessionId,
    title,
    lastActiveAt,
    provider,
    messageCount,
    isPinned: typeof r.isPinned === 'boolean' ? r.isPinned : undefined,
    isHidden: typeof r.isHidden === 'boolean' ? r.isHidden : undefined,
    isSettled: typeof r.isSettled === 'boolean' ? r.isSettled : undefined,
    worktreePath: worktreePath ?? null,
    isWorktree: typeof r.isWorktree === 'boolean' ? r.isWorktree : Boolean(worktreePath),
    parentSessionId: typeof r.parentSessionId === 'string' && r.parentSessionId ? r.parentSessionId : undefined,
    childCount: typeof r.childCount === 'number' ? r.childCount : undefined,
    gitBranch: typeof r.gitBranch === 'string' && r.gitBranch ? r.gitBranch : undefined,
    isAutomation: typeof r.isAutomation === 'boolean' ? r.isAutomation : undefined,
    automationId: typeof r.automationId === 'string' && r.automationId ? r.automationId : null,
    acpAgentId,
    providerSessionId,
    tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : undefined,
    botSource,
    botControl,
  })
}

/**
 * One page of root sessions, and one page of a parent's children.
 * A full page means another page is waiting; the list loads it on scroll.
 */
export const ACTIVE_SESSION_PAGE_SIZE = 20

/** Full-page hasMore heuristic shared by history / chat-store (page-size convention). */
export function sessionsPageHasMore(page: SessionHistoryEntry[], pageSize: number): boolean {
  return page.length >= pageSize
}

/**
 * Resolve environment connection id for a UI project key.
 * Local projects use the path (or any non-remote key) with connectionId `local`.
 */
export function connectionIdForProjectKey(projectKey: string): string {
  return parseRemoteProjectKey(projectKey)?.connectionId ?? 'local'
}

async function resolveProjectId(
  projectKey: string,
  preferredProjectId?: string | null,
): Promise<{ connectionId: string; projectId: string } | null> {
  const remote = parseRemoteProjectKey(projectKey)
  if (!remote) {
    // Local: always use the project key (folder path). Never prefer a global
    // currentProjectId — it updates async and races project switches.
    return { connectionId: 'local', projectId: projectKey }
  }
  if (preferredProjectId) {
    return { connectionId: remote.connectionId, projectId: preferredProjectId }
  }
  try {
    const projects = await window.environment.listProjects(remote.connectionId)
    const match = projects.find(
      (p) =>
        `remote:${remote.connectionId}:${p.path}` === projectKey || p.path === remote.path,
    )
    if (!match?.projectId) return null
    return { connectionId: remote.connectionId, projectId: match.projectId }
  } catch {
    return null
  }
}

/**
 * One page of sessions for a project key (local folder path or remote:… key).
 * Always goes through window.environment.listSessions with required limit/offset.
 */
export async function listSessionsPage(
  projectKey: string,
  options: ListSessionsPageOptions,
): Promise<SessionHistoryEntry[]> {
  const resolved = await resolveProjectId(projectKey, options.projectId)
  if (!resolved) return []
  const rows = await window.environment.listSessions(resolved.connectionId, resolved.projectId, {
    limit: options.limit,
    offset: options.offset,
    ...(options.includeSettled ? { includeSettled: true } : {}),
    ...(options.rootsOnly ? { rootsOnly: true } : {}),
    ...(options.parentSessionId ? { parentSessionId: options.parentSessionId } : {}),
  })
  return rows.map(mapEnvironmentSessionRow)
}

/**
 * Collect sessions by paging (for title search). Still uses limit+offset every
 * RPC — never an unpaginated dump. Stop when a short page is returned.
 */
export async function listAllSessions(
  projectKey: string,
  options?: { projectId?: string | null; pageSize?: number; includeSettled?: boolean },
): Promise<SessionHistoryEntry[]> {
  const pageSize = options?.pageSize ?? 100
  const all: SessionHistoryEntry[] = []
  let offset = 0
  for (;;) {
    const page = await listSessionsPage(projectKey, {
      limit: pageSize,
      offset,
      projectId: options?.projectId,
      ...(options?.includeSettled ? { includeSettled: true } : {}),
    })
    all.push(...page)
    if (page.length < pageSize) break
    offset += page.length
  }
  return all
}
