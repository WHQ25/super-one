import type { SessionActivity } from '@superone/shared/session-activity'
import { isListedSession } from '@superone/shared/session-list-visibility'

export type MobileSessionActivity = SessionActivity & { isUnseen?: boolean }
export type WorkspaceActivity = Readonly<Record<string, MobileSessionActivity>>
export type SidebarIconMark = 'attention' | 'running'

/**
 * Statuses that keep a session reachable in a collapsed project, matching
 * desktop `isLiveSession` (`streaming` / `background` / `awaitingAssistantReply`)
 * plus the host statuses mobile actually receives.
 */
export const LIVE_SESSION_STATUSES: ReadonlySet<string> = new Set([
  'running',
  'streaming',
  'starting',
  'interrupting',
  'background',
])

export function sessionNeedsInput(session: { pendingCount?: number }): boolean {
  return (session.pendingCount ?? 0) > 0
}

export function sessionIsRunning(session: { status?: string; realtimeActive?: boolean }): boolean {
  return !!session.realtimeActive || LIVE_SESSION_STATUSES.has(session.status ?? '')
}

function sessionNeedsAttention(session: Pick<MobileSessionActivity, 'pendingCount' | 'isUnseen'>): boolean {
  return sessionNeedsInput(session) || !!session.isUnseen
}

/**
 * Desktop's collapsed-project predicate: live work, unread completions, and
 * anything waiting on the user. The header badge stays narrower
 * (`countAttentionSessions`) so a running turn does not light a red dot.
 */
export function sessionIsLive(session: {
  status?: string
  pendingCount?: number
  isUnseen?: boolean
  realtimeActive?: boolean
}): boolean {
  return sessionNeedsAttention({
    pendingCount: session.pendingCount ?? 0,
    isUnseen: session.isUnseen,
  }) || !!session.realtimeActive || LIVE_SESSION_STATUSES.has(session.status ?? '')
}

/** Count sessions, even when one session has several requests and an unread reply. */
export function countAttentionSessions(activity: WorkspaceActivity): number {
  return Object.values(activity).filter(sessionNeedsAttention).length
}

/** The host recorded this completion as read — here, on desktop, or on another phone. */
export function completionSeen(activity: Pick<SessionActivity, 'completedMessageId' | 'seenCompletedMessageId'>): boolean {
  return activity.seenCompletedMessageId !== undefined && activity.seenCompletedMessageId === (activity.completedMessageId ?? null)
}

export function mergeSessionActivity(
  previous: MobileSessionActivity | undefined,
  incoming: SessionActivity,
  viewedSessionId: string | null,
  completed = false,
): MobileSessionActivity {
  const idle = incoming.status === 'idle' || incoming.status === 'ended'
  const newCompletion = idle && (
    (incoming.completedMessageId != null && previous !== undefined && incoming.completedMessageId !== previous.completedMessageId)
    || (completed && (!previous || LIVE_SESSION_STATUSES.has(previous.status)))
    // First sighting — a cold start after the phone was away. Without the
    // host's receipt there is no telling an unread completion from history;
    // with it, the receipt check below decides.
    || (previous === undefined && incoming.completedMessageId != null && incoming.seenCompletedMessageId !== undefined)
  )
  // A client cleared a receipt that already matched this completion.
  const markedUnread = previous !== undefined
    && incoming.completedMessageId != null
    && incoming.seenCompletedMessageId === null
    && previous.seenCompletedMessageId === incoming.completedMessageId
  const isUnseen = incoming.sessionId !== viewedSessionId
    && (!!previous?.isUnseen || newCompletion || markedUnread)
    && !completionSeen(incoming)
  return { ...incoming, isUnseen }
}

/** Replace host-owned status while retaining unread completions whose idle runtime was released. */
export function replaceWorkspaceActivity(current: WorkspaceActivity, rows: SessionActivity[], viewedSessionId: string | null,
  pushedIds: readonly string[] = []): Record<string, MobileSessionActivity> {
  const next: Record<string, MobileSessionActivity> = {}
  for (const [id, session] of Object.entries(current)) if (session.isUnseen) {
    next[id] = { ...session, status: 'idle', pendingCount: 0, pendingReason: { en: null, zh: null } }
  }
  for (const row of rows) next[row.sessionId] = mergeSessionActivity(current[row.sessionId], row, viewedSessionId)
  for (const id of pushedIds) if (current[id]) next[id] = current[id]
  return next
}

/** Desktop sidebar precedence: running, background, unseen, then automation. */
export function sessionActivityIconStatus(session: { status?: string; isUnseen?: boolean; isAutomation?: boolean }): string | undefined {
  if (LIVE_SESSION_STATUSES.has(session.status ?? '')) return session.status
  if (session.isUnseen) return 'unseen'
  return session.isAutomation ? 'automation' : session.status
}

/**
 * A direct spawn child still has an open turn. The host refuses to settle the
 * parent in that case, so the settle action stays hidden. Unrelated sessions,
 * including ones with no parent, do not count.
 */
export function spawnChildWorking(activity: WorkspaceActivity, parentId: string): boolean {
  if (!parentId) return false
  for (const session of Object.values(activity)) {
    if (session.parentSessionId !== parentId) continue
    if (session.realtimeActive || (session.pendingCount ?? 0) > 0 || LIVE_SESSION_STATUSES.has(session.status ?? '')) return true
  }
  return false
}

export function projectNeedsInput(activity: WorkspaceActivity, projectPath: string): boolean {
  return Object.values(activity).some((session) =>
    session.projectPath === projectPath && sessionNeedsInput(session))
}

export function projectFolderMark(
  activity: WorkspaceActivity,
  projectPaths: readonly string[],
  rows?: ReadonlyArray<{
    sessionId: string
    parentSessionId?: string | null
    pendingCount?: number
    isUnseen?: boolean
    status?: string
    realtimeActive?: boolean
    isHidden?: boolean
    isSettled?: boolean
  }>,
): SidebarIconMark | null {
  const childIds = new Set<string>()
  const activeById = new Map<string, MobileSessionActivity>()
  for (const session of Object.values(activity)) {
    if (!projectPaths.includes(session.projectPath)) continue
    activeById.set(session.sessionId, session)
    if (session.parentSessionId) childIds.add(session.sessionId)
  }
  for (const row of rows ?? []) {
    if (row.parentSessionId) childIds.add(row.sessionId)
  }
  let running = false
  for (const session of activeById.values()) {
    if (sessionNeedsInput(session)) return 'attention'
    if (session.isUnseen && !childIds.has(session.sessionId)) return 'attention'
    if (sessionIsRunning(session)) running = true
  }
  for (const row of rows ?? []) {
    if (activeById.has(row.sessionId) || !isListedSession(row)) continue
    if (sessionNeedsInput(row)) return 'attention'
    if (row.isUnseen && !childIds.has(row.sessionId)) return 'attention'
    if (sessionIsRunning(row)) running = true
  }
  return running ? 'running' : null
}
