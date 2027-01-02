import type {
  AgentStatus,
  AskUserQuestionRequest,
  ChatMessage,
  HarnessId,
  Locale,
  PermissionRequest,
  PlanApprovalRequest,
  SessionHistoryEntry,
} from '@superone/shared/agent-types'
import type { SessionIconProps } from '@superone/ui/components/harness/ClaudeSessionIcon'
import type { PerSessionState, ProjectState } from '@/stores/chat-store/types'
import { getPendingReason, type PendingReasonT } from '@superone/shared/pending-interaction'
import { hasFailedFirstSend } from '@/stores/chat-store/helpers/session-liveness'
export { DEFAULT_SESSION_TITLE, getSessionTitle, resolveSessionTitle } from '@/lib/session-title'

export function sessionRowStoreSlice(state: { projectSessions: Record<string, ProjectState> }, folderPath: string, sessionId: string) {
  const proj = state.projectSessions[folderPath]
  const entry = proj?._sessions?.[sessionId]
  return {
    activeSid: proj?._activeSessionId ?? null,
    status: entry?.status as AgentStatus | undefined,
    isUnseen: proj?.unseenCompletedSessions?.has(sessionId) ?? false,
    pendingPermissions: entry?.pendingPermissions,
    pendingQuestion: entry?.pendingQuestion,
    pendingPlanApproval: entry?.pendingPlanApproval,
    _historyHydrated: entry?._historyHydrated,
    activityPendingCount: entry?.activityPendingCount,
    activityPendingReason: entry?.activityPendingReason,
    animateInitialTitle: entry?._animateInitialTitle ?? false,
  }
}

export function harnessGlyphStatus(input: {
  isRunning: boolean
  isBackground: boolean
  isUnseen: boolean
  isAutomation: boolean | undefined
}): SessionIconProps['status'] {
  if (input.isRunning) return 'running'
  if (input.isBackground) return 'background'
  if (input.isUnseen) return input.isAutomation ? 'automation' : 'unseen'
  return 'default'
}

// Pending-interaction copy moved to `@superone/shared/pending-interaction` so the
// main process can build notification bodies from the same source. Re-exported
// here because the sidebar has always imported it from this module.
export {
  collabPendingReason,
  getPendingReason,
  permissionPendingReason,
  type PendingReasonT,
} from '@superone/shared/pending-interaction'

/**
 * The line under a session that waits on the user. Until a remote transcript
 * loads, this window holds no request to describe, so the host's own summary
 * stands in for it.
 */
export function sessionPendingReason(
  session: Partial<Pick<PerSessionState,
    'pendingPermissions' | 'pendingQuestion' | 'pendingPlanApproval'
    | '_historyHydrated' | 'activityPendingCount' | 'activityPendingReason'>>,
  language: string,
  t: PendingReasonT,
): string | null {
  const reason = getPendingReason(session.pendingPermissions, session.pendingQuestion, session.pendingPlanApproval, t)
  if (reason || session._historyHydrated || !session.activityPendingCount) return reason
  const locale: Locale = language === 'zh' ? 'zh' : 'en'
  return session.activityPendingReason?.[locale] ?? t('sidebar.pending.waitingInput')
}

/**
 * True for an in-memory session that must never appear in a project's session
 * list — the sidebar, the Ctrl+Tab switcher, or anything else that offers
 * navigation between a project's sessions.
 *
 * A side chat is registered in `_sessions` like any other session and streams
 * like one, so every liveness check passes and the live-merge promotes it into a
 * row. But it has no database row, it is docked in the activity panel rather than
 * the chat area, and it is discarded with its tab — so the row appears mid-turn
 * and vanishes on close, which reads as a session the user just lost.
 *
 * Keyed on `_sideChatParentId` because that is the same fact the main process
 * calls `Session.ephemeral`; both sides gate on the session being disposable, not
 * on it being a side chat specifically.
 */
export function isEphemeralSession(
  session: { _sideChatParentId?: string | null } | undefined,
): boolean {
  return !!session?._sideChatParentId
}

type InputSession = {
  messages?: readonly ChatMessage[]
  status?: string
  pendingPermissions?: PermissionRequest[]
  pendingQuestion?: AskUserQuestionRequest | null
  pendingPlanApproval?: PlanApprovalRequest | null
  pendingAsyncQuestions?: readonly unknown[]
  awaitingAssistantReply?: boolean
  _historyHydrated?: boolean
  activityPendingCount?: number
  _sideChatParentId?: string | null
} | undefined

/**
 * A session that needs a response, including a first send the user can recover.
 * Remote activity summaries can report a prompt before the transcript loads.
 */
export function sessionNeedsUserInput(session: InputSession): boolean {
  if (!session || session._sideChatParentId) return false
  if (hasFailedFirstSend(session)) return true
  if ((session.pendingPermissions?.length ?? 0) > 0) return true
  if (session.pendingQuestion) return true
  if (session.pendingPlanApproval) return true
  if ((session.pendingAsyncQuestions?.length ?? 0) > 0) return true
  return session._historyHydrated !== true && (session.activityPendingCount ?? 0) > 0
}

export type ProjectFolderMark = 'attention' | 'running'

function sessionTurnRunning(session: InputSession): boolean {
  return !!session && !session._sideChatParentId
    && (session.status === 'streaming' || session.status === 'background')
}

/**
 * One corner mark for a collapsed project folder.
 * Needs-input and an unread completion are the same red mark, and that red
 * mark wins over a streaming or background turn. Side chats and unseen spawn
 * children do not count.
 */
export function projectFolderMark(
  project: {
    _sessions?: Readonly<Record<string, InputSession & { _parentSessionId?: string | null }>>
    unseenCompletedSessions?: ReadonlySet<string>
  } | undefined,
  folderSessions?: ReadonlyArray<{ sessionId: string; parentSessionId?: string | null }>,
  childSessions?: Readonly<Record<string, ReadonlyArray<{ sessionId: string }> | undefined>>,
): ProjectFolderMark | null {
  if (!project) return null
  const sessions = project._sessions
  let running = false
  if (sessions) {
    for (const session of Object.values(sessions)) {
      if (sessionNeedsUserInput(session)) return 'attention'
      if (sessionTurnRunning(session)) running = true
    }
  }
  if (project.unseenCompletedSessions?.size) {
    const childIds = new Set<string>()
    for (const entry of folderSessions ?? []) {
      if (entry.parentSessionId) childIds.add(entry.sessionId)
    }
    if (childSessions) {
      for (const list of Object.values(childSessions)) {
        for (const entry of list ?? []) childIds.add(entry.sessionId)
      }
    }
    if (sessions) {
      for (const [sid, session] of Object.entries(sessions)) {
        if (session?._parentSessionId) childIds.add(sid)
      }
    }
    for (const sid of project.unseenCompletedSessions) {
      if (isEphemeralSession(sessions?.[sid]) || childIds.has(sid)) continue
      return 'attention'
    }
  }
  return running ? 'running' : null
}

export function environmentMark(
  projectSessions: Readonly<Record<string, {
    _sessions?: Readonly<Record<string, InputSession & { _parentSessionId?: string | null }>>
    unseenCompletedSessions?: ReadonlySet<string>
  } | undefined>>,
  checkouts: ReadonlyArray<{ pathKey: string }>,
  folderSessions?: Readonly<Record<string, ReadonlyArray<{ sessionId: string; parentSessionId?: string | null }> | undefined>>,
  childSessions?: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<{ sessionId: string }> | undefined>> | undefined>>,
): ProjectFolderMark | null {
  let running = false
  for (const checkout of checkouts) {
    const mark = projectFolderMark(
      projectSessions[checkout.pathKey],
      folderSessions?.[checkout.pathKey],
      childSessions?.[checkout.pathKey],
    )
    if (mark === 'attention') return 'attention'
    if (mark === 'running') running = true
  }
  return running ? 'running' : null
}

/** Project paths that have a session waiting on the user. Stable when sorted. */
export function inputProjectPathKey(
  projectSessions: Readonly<Record<string, { _sessions?: Readonly<Record<string, InputSession>> } | undefined>>,
): string {
  const paths: string[] = []
  for (const [path, project] of Object.entries(projectSessions)) {
    const sessions = project?._sessions
    if (!sessions) continue
    for (const session of Object.values(sessions)) {
      if (sessionNeedsUserInput(session)) {
        paths.push(path)
        break
      }
    }
  }
  paths.sort()
  return paths.join('\n')
}

export function countEnvironmentAttentionSessions(
  projectSessions: Readonly<Record<string, {
    _sessions?: Readonly<Record<string, InputSession & { _parentSessionId?: string | null }>>
    unseenCompletedSessions?: ReadonlySet<string>
  } | undefined>>,
  checkouts: ReadonlyArray<{ pathKey: string }>,
  folderSessions?: Readonly<Record<string, ReadonlyArray<SessionHistoryEntry> | undefined>>,
  childSessions?: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<SessionHistoryEntry> | undefined>> | undefined>>,
): number {
  let count = 0
  for (const checkout of checkouts) {
    const project = projectSessions[checkout.pathKey]
    if (!project) continue
    const childIds = new Set<string>()
    for (const entry of folderSessions?.[checkout.pathKey] ?? []) {
      if (entry.parentSessionId) childIds.add(entry.sessionId)
    }
    const projectChildren = childSessions?.[checkout.pathKey]
    if (projectChildren) {
      for (const list of Object.values(projectChildren)) {
        for (const entry of list ?? []) {
          childIds.add(entry.sessionId)
        }
      }
    }
    const attentionIds = new Set<string>()
    if (project._sessions) {
      for (const [sid, session] of Object.entries(project._sessions)) {
        if (session?._parentSessionId) childIds.add(sid)
        if (sessionNeedsUserInput(session)) attentionIds.add(sid)
      }
    }
    if (project.unseenCompletedSessions) {
      for (const sid of project.unseenCompletedSessions) {
        const session = project._sessions?.[sid]
        if (isEphemeralSession(session) || childIds.has(sid)) continue
        attentionIds.add(sid)
      }
    }
    count += attentionIds.size
  }
  return count
}

export function countBotAttention(
  bots: ReadonlyArray<{ unread: number; state: string }>,
  rooms: ReadonlyArray<{ unread: number; waitingForUser?: boolean }>,
): number {
  const botCount = bots.reduce((sum, bot) => sum + Math.max(bot.unread, bot.state === 'waiting' ? 1 : 0), 0)
  const roomCount = rooms.reduce((sum, room) => sum + Math.max(room.unread, room.waitingForUser ? 1 : 0), 0)
  return botCount + roomCount
}

export function isLiveSession(
  session: InputSession,
  isUnseen: boolean | undefined,
  isRealtimeActive: boolean = false,
): boolean {
  return !!isUnseen
    || isRealtimeActive
    || session?.status === 'streaming'
    || session?.status === 'background'
    || sessionNeedsUserInput(session)
    || !!session?.awaitingAssistantReply
}

/**
 * Overlay live session brand onto a history row. Mobile-created ACP sessions
 * often land in the sidebar from `_sessions` before (or without) a DB row that
 * carries `acpAgentId` — without this, Grok paints as the generic ACP fallback.
 */
export function withLiveSessionBrand(
  entry: SessionHistoryEntry,
  live?: {
    sessionProvider?: HarnessId | null
    acpAgentId?: string | null
  } | null,
): SessionHistoryEntry {
  if (!live) return entry
  const provider = entry.provider ?? live.sessionProvider ?? undefined
  const acpAgentId = entry.acpAgentId || live.acpAgentId || undefined
  if (provider === entry.provider && acpAgentId === (entry.acpAgentId ?? undefined)) return entry
  return {
    ...entry,
    ...(provider ? { provider } : {}),
    ...(acpAgentId ? { acpAgentId } : {}),
  }
}
