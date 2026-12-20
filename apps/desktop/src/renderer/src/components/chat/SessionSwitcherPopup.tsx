import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { motion, AnimatePresence } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { Bot, Loader2, MessageSquare, Smartphone } from 'lucide-react'
import type { SessionIconProps } from '@superone/ui/components/harness/ClaudeSessionIcon'
import { resolveSessionIcon } from '@superone/ui/components/harness/resolve-session-icon'
import { useChatStore, type PerSessionState, type ProjectState } from '@/stores/chat'
import { useCtrlTabSwitcher } from '@/hooks/useCtrlTabSwitcher'
import { getPendingReason, isEphemeralSession, isLiveSession, type PendingReasonT } from '@/components/sidebar/session-state-utils'
import { selectSessionTitle } from '@/lib/session-title'
import { useStallLevel, getStallColor, useEllipsisRepaintKey, type StallLevel } from '@/lib/stall-utils'
import { Kbd } from '@superone/ui/components/ui/kbd'
import { cn } from '@superone/ui/lib/utils'
import { Z_CLASS } from '@/lib/z-layers'
import type { AgentStatus, HarnessId, SessionHistoryEntry } from '@superone/shared/agent-types'
import { ResolvedIcon } from './composer/resolved-icon'

interface SessionSwitcherPopupProps {
  scopeRef: RefObject<HTMLElement | null>
}

export interface ActiveRow {
  projectPath: string
  sessionId: string
  title: string
  liveSession: PerSessionState
  dbEntry: SessionHistoryEntry | undefined
  isCurrent: boolean
  isPrevious: boolean
  isRemote: boolean
  isUnseen: boolean
}

export interface SwitcherRow {
  projectPath: string
  sessionId: string
  title: string
  status: AgentStatus
  lastEventAt: number
  stallSuspended?: boolean
  isCurrent: boolean
  isPrevious: boolean
  isUnseen: boolean
  isRemote: boolean
  isAutomation: boolean
  isWorktree: boolean
  provider?: HarnessId
  acpAgentId?: string | null
  pendingReason: string | null
}

export interface CollectActiveRowsInput {
  projectSessions: Record<string, ProjectState>
  remoteSessions: Record<string, ReadonlyArray<string>>
  activeProject: string | null
  previousFocusedSession: { projectPath: string; sessionId: string } | null
  agentTitles?: Record<string, string>
}

const EMPTY_ROWS: ActiveRow[] = []

interface BuildRowArgs {
  projectPath: string
  sid: string
  data: PerSessionState
  dbById: Map<string, SessionHistoryEntry>
  remoteSet: Set<string>
  isCurrent: boolean
  isPrevious: boolean
  isUnseen: boolean
  title: string
}

function buildRow({ projectPath, sid, data, dbById, remoteSet, isCurrent, isPrevious, isUnseen, title }: BuildRowArgs): ActiveRow {
  const dbEntry = dbById.get(sid)
  return {
    projectPath,
    sessionId: sid,
    title,
    liveSession: data,
    dbEntry,
    isCurrent,
    isPrevious,
    isRemote: remoteSet.has(sid),
    isUnseen,
  }
}

export function collectAllActiveRows(input: CollectActiveRowsInput): ActiveRow[] {
  const { projectSessions, remoteSessions, activeProject, previousFocusedSession, agentTitles = {} } = input
  const activeProjectState = activeProject ? projectSessions[activeProject] : undefined
  const activeSid = activeProjectState?._activeSessionId ?? null
  const prevKey = previousFocusedSession
    && !(activeProject === previousFocusedSession.projectPath && activeSid === previousFocusedSession.sessionId)
    ? previousFocusedSession
    : null

  const rows: ActiveRow[] = []
  for (const [projectPath, project] of Object.entries(projectSessions)) {
    const dbById = new Map(project.sessions.map((entry) => [entry.sessionId, entry]))
    const remoteSet = new Set(remoteSessions[projectPath] ?? [])
    const isActiveProject = projectPath === activeProject
    for (const [sid, data] of Object.entries(project._sessions)) {
      // Ahead of the current/previous pins: those bypass every liveness check, so
      // a side chat that was focused once would otherwise be pinned permanently.
      if (isEphemeralSession(data)) continue
      const isUnseen = dbById.get(sid)?.botControl !== 'bot' && project.unseenCompletedSessions.has(sid)
      const isCurrent = isActiveProject && sid === activeSid
      const isPrevious = !!prevKey && prevKey.projectPath === projectPath && prevKey.sessionId === sid && !isCurrent
      // Current + previous are pinned regardless of activity / hydration state — Ctrl+Tab needs a stable home/back row.
      if (!isCurrent && !isPrevious) {
        if (!isLiveSession(data, isUnseen)) continue
        if (data.messages.length === 0 && !data._historyHydrated) continue
      }
      rows.push(buildRow({ projectPath, sid, data, dbById, remoteSet, isCurrent, isPrevious, isUnseen,
        title: selectSessionTitle({ projectSessions, agentTitles }, projectPath, sid) }))
    }
  }

  // Ensure the global previous tuple is in the list (even if idle) so Ctrl+Tab can bounce back.
  if (prevKey && !rows.some((r) => r.projectPath === prevKey.projectPath && r.sessionId === prevKey.sessionId)) {
    const project = projectSessions[prevKey.projectPath]
    const data = project?._sessions[prevKey.sessionId]
    if (project && data && !isEphemeralSession(data) && (data.messages.length > 0 || data._historyHydrated)) {
      const dbById = new Map(project.sessions.map((entry) => [entry.sessionId, entry]))
      const remoteSet = new Set(remoteSessions[prevKey.projectPath] ?? [])
      const isUnseen = dbById.get(prevKey.sessionId)?.botControl !== 'bot' && project.unseenCompletedSessions.has(prevKey.sessionId)
      rows.push(buildRow({
        projectPath: prevKey.projectPath,
        sid: prevKey.sessionId,
        data,
        dbById,
        remoteSet,
        isCurrent: false,
        isPrevious: true,
        isUnseen,
        title: selectSessionTitle({ projectSessions, agentTitles }, prevKey.projectPath, prevKey.sessionId),
      }))
    }
  }

  rows.sort((a, b) => b.liveSession.lastEventAt - a.liveSession.lastEventAt)

  const currentIdx = rows.findIndex((r) => r.isCurrent)
  if (currentIdx > 0) {
    const [currentRow] = rows.splice(currentIdx, 1)
    rows.unshift(currentRow)
  }

  // Place the previous session right after current so Ctrl+Tab lands on it first.
  const newCurrentIdx = rows.findIndex((r) => r.isCurrent)
  const previousIdx = rows.findIndex((r) => r.isPrevious)
  if (previousIdx !== -1 && previousIdx !== newCurrentIdx + 1) {
    const [previousRow] = rows.splice(previousIdx, 1)
    const insertAt = newCurrentIdx === -1 ? 0 : newCurrentIdx + 1
    rows.splice(insertAt, 0, previousRow)
  }
  return rows
}

function toSwitcherRow(row: ActiveRow, t: PendingReasonT): SwitcherRow {
  return {
    projectPath: row.projectPath,
    sessionId: row.sessionId,
    title: row.title,
    status: row.liveSession.status,
    lastEventAt: row.liveSession.lastEventAt,
    stallSuspended: !!(row.liveSession.runningSlashCommand || row.liveSession.isSleeping),
    isCurrent: row.isCurrent,
    isPrevious: row.isPrevious,
    isUnseen: row.isUnseen,
    isRemote: row.isRemote,
    isAutomation: !!row.dbEntry?.isAutomation,
    isWorktree: !!row.dbEntry?.isWorktree || !!row.liveSession._gitBranch,
    provider: row.dbEntry?.provider ?? row.liveSession.preferredProvider,
    acpAgentId: row.dbEntry?.acpAgentId ?? row.liveSession.acpAgentId ?? null,
    pendingReason: getPendingReason(
      row.liveSession.pendingPermissions,
      row.liveSession.pendingQuestion,
      row.liveSession.pendingPlanApproval,
      t,
    ),
  }
}

type FrozenKey = { projectPath: string; sessionId: string }

function rowKey(r: { projectPath: string; sessionId: string }): string {
  return `${r.projectPath}${r.sessionId}`
}

function collectFromState(state: ReturnType<typeof useChatStore.getState>): ActiveRow[] {
  return collectAllActiveRows({
    projectSessions: state.projectSessions,
    remoteSessions: state.remoteSessions,
    activeProject: state.activeProject,
    previousFocusedSession: state._previousFocusedSession,
    agentTitles: state.agentTitles,
  })
}

export function SessionSwitcherPopup({ scopeRef }: SessionSwitcherPopupProps) {
  const { t } = useTranslation()
  // Snapshot taken when the switcher opens: the ref serves the commit, the state the rendered order.
  const frozenOrderRef = useRef<FrozenKey[] | null>(null)
  const [frozenOrder, setFrozenOrder] = useState<FrozenKey[] | null>(null)

  const getItems = useCallback((): { count: number; currentIndex: number } | null => {
    const state = useChatStore.getState()
    const rows = collectFromState(state)
    if (rows.length === 0) return null
    const currentIdx = rows.findIndex((r) => r.isCurrent)
    if (rows.length === 1 && currentIdx === 0) return null
    const order = rows.map((r) => ({ projectPath: r.projectPath, sessionId: r.sessionId }))
    frozenOrderRef.current = order
    setFrozenOrder(order)
    return { count: rows.length, currentIndex: currentIdx }
  }, [])

  const onCommit = useCallback((targetIndex: number) => {
    const target = frozenOrderRef.current?.[targetIndex]
    if (!target) return
    void useChatStore.getState().switchToSession(target.projectPath, target.sessionId)
  }, [])

  const { isOpen, selectedIndex } = useCtrlTabSwitcher({
    scopeRef,
    getItems,
    onCommit,
    claimWhenUnfocused: true,
  })

  useEffect(() => {
    if (!isOpen) frozenOrderRef.current = null
  }, [isOpen])

  // When closed, selectors return stable sentinels so stream-driven projectSessions
  // identity churn does not re-render this always-mounted host (getItems still uses getState).
  const projectSessions = useChatStore((s) => (isOpen ? s.projectSessions : null))
  const remoteSessions = useChatStore((s) => (isOpen ? s.remoteSessions : null))
  const activeProject = useChatStore((s) => (isOpen ? s.activeProject : null))
  const previousFocusedSession = useChatStore((s) => (isOpen ? s._previousFocusedSession : null))
  const agentTitles = useChatStore((s) => (isOpen ? s.agentTitles : null))
  const internalRows = useMemo<ActiveRow[]>(() => {
    if (!isOpen || !projectSessions || !remoteSessions) return EMPTY_ROWS
    const fresh = collectAllActiveRows({
      projectSessions,
      remoteSessions,
      activeProject,
      previousFocusedSession,
      agentTitles: agentTitles ?? {},
    })
    const order = frozenOrder
    if (!order) return fresh
    const byKey = new Map(fresh.map((r) => [rowKey(r), r]))
    const ordered: ActiveRow[] = []
    for (const key of order) {
      const row = byKey.get(rowKey(key))
      if (row) ordered.push(row)
    }
    return ordered
  }, [isOpen, projectSessions, remoteSessions, activeProject, previousFocusedSession, agentTitles, frozenOrder])
  const viewRows = useMemo<SwitcherRow[]>(
    () => internalRows.map((row) => toSwitcherRow(row, t)),
    [internalRows, t],
  )

  return <SessionSwitcherView rows={viewRows} selectedIndex={selectedIndex} isOpen={isOpen} />
}

interface SessionSwitcherViewProps {
  rows: SwitcherRow[]
  selectedIndex: number
  isOpen: boolean
  /** Delay before the popup actually renders. Lets a quick Ctrl+Tab tap commit silently without visual flash. */
  openDelayMs?: number
}

export function SessionSwitcherView({ rows, selectedIndex, isOpen, openDelayMs = 200 }: SessionSwitcherViewProps) {
  const [delayElapsed, setDelayElapsed] = useState(false)
  // Closing re-arms the delay during render, so the next open waits again.
  if (!isOpen && delayElapsed) setDelayElapsed(false)
  useEffect(() => {
    if (!isOpen || openDelayMs <= 0) return
    const timer = setTimeout(() => setDelayElapsed(true), openDelayMs)
    return () => clearTimeout(timer)
  }, [isOpen, openDelayMs])
  const isVisible = isOpen && (openDelayMs <= 0 || delayElapsed)

  // Portalled to the body, and above every host layer.
  //
  // The switcher renders from inside `CodingLayout`, which sits under the main-area
  // wrapper's `z-20` stacking context — so a local `z-[60]` was only ever 60 *within*
  // that context, and the whole context still painted below the device (40/51),
  // browser (20/50) and mini-app (30) host layers. A simulator tab in the Activity
  // panel covered the switcher. Escaping to the body is what makes the number mean
  // anything; 300 then clears the host layers and the plan-review chrome (198-210)
  // while staying under the cross-window drag ghost (9998/9999).
  return createPortal(
    <AnimatePresence>
      {isVisible && rows.length > 0 ? (
        <motion.div
          key="session-switcher"
          className={cn('fixed inset-0 flex items-center justify-center bg-black/40 backdrop-blur-sm', Z_CLASS.SESSION_SWITCHER)}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.12, ease: 'easeOut' }}
        >
          <motion.div
            initial={{ scale: 0.96, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.96, opacity: 0 }}
            transition={{ duration: 0.14, ease: 'easeOut' }}
            className="w-105 max-w-[80vw] max-h-[70vh] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-2.5">
              <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Switch Between working sessions
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <Kbd>ctrl</Kbd>
                <span className="text-xs text-muted-foreground">+</span>
                <Kbd>tab</Kbd>
              </div>
            </div>
            <SessionList rows={rows} selectedIndex={selectedIndex} />
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  )
}

function SessionList({ rows, selectedIndex }: { rows: SwitcherRow[]; selectedIndex: number }) {
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = containerRef.current?.querySelector<HTMLElement>(`[data-row-idx="${selectedIndex}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])

  return (
    <div ref={containerRef} className="overflow-y-auto py-1 max-h-[calc(70vh-44px)]">
      {rows.map((row, idx) => (
        <SessionRow key={`${row.projectPath}${row.sessionId}`} row={row} idx={idx} isSelected={idx === selectedIndex} />
      ))}
    </div>
  )
}

function SessionRow({ row, idx, isSelected }: { row: SwitcherRow; idx: number; isSelected: boolean }) {
  const isRunning = row.status === 'streaming'
  const stallLevel = useStallLevel(isRunning && !row.stallSuspended, row.lastEventAt)
  const titleClassName = cn(
    'min-w-0 flex-1 truncate text-xs',
    isRunning && 'transition-colors duration-500',
    // Empty normal color → inherit row/accent foreground while streaming is healthy.
    isRunning && getStallColor(stallLevel, ''),
  )
  const repaintKey = useEllipsisRepaintKey(titleClassName)
  return (
    <div
      data-row-idx={idx}
      className={cn(
        'flex flex-col gap-1 px-3 py-2 transition-colors',
        isSelected ? 'bg-accent text-accent-foreground' : '',
      )}
    >
      <div className="flex items-center gap-2">
        <SessionStatusIcon
          status={row.status}
          stallLevel={stallLevel}
          isUnseen={row.isUnseen}
          isAutomation={row.isAutomation}
          isRemote={row.isRemote}
          provider={row.provider}
          acpAgentId={row.acpAgentId}
        />
        <span key={repaintKey} className={titleClassName}>{row.title}</span>
        {row.isCurrent ? (
          <span className="shrink-0 text-xs uppercase tracking-wide text-muted-foreground">Current</span>
        ) : row.isPrevious ? (
          <span className="shrink-0 text-xs uppercase tracking-wide text-muted-foreground">Previous</span>
        ) : null}
      </div>
      {row.pendingReason ? (
        <div className="ml-5 flex items-center gap-1 rounded-md bg-green-500/15 px-2 py-1">
          <Bot className="size-3 shrink-0 text-green-600 dark:text-green-400" />
          <span className="min-w-0 truncate text-xs text-green-600 dark:text-green-400">{row.pendingReason}</span>
        </div>
      ) : null}
    </div>
  )
}

interface SessionStatusIconProps {
  status: AgentStatus
  stallLevel: StallLevel
  isUnseen: boolean
  isAutomation: boolean
  isRemote: boolean
  provider?: HarnessId
  acpAgentId?: string | null
}

function SessionStatusIcon({ status, stallLevel, isUnseen, isAutomation, isRemote, provider, acpAgentId }: SessionStatusIconProps) {
  const isRunning = status === 'streaming'
  const isBackground = status === 'background'
  if (isRemote) {
    return <Smartphone className="size-3 shrink-0 text-muted-foreground" />
  }
  const harnessStatus: SessionIconProps['status'] = isRunning
    ? 'running'
    : isBackground
      ? 'background'
      : isUnseen
        ? 'unseen'
        : isAutomation
          ? 'automation'
          : 'default'
  const HarnessIcon = resolveSessionIcon(provider, acpAgentId)
  if (HarnessIcon && harnessStatus !== 'default') {
    return <ResolvedIcon icon={HarnessIcon} status={harnessStatus} renderLevel="compact" />
  }
  if (isRunning) {
    return <Loader2 className={cn('size-3 shrink-0 animate-spin', getStallColor(stallLevel, 'text-muted-foreground'))} />
  }
  return <MessageSquare className="size-3 shrink-0 text-muted-foreground" />
}
