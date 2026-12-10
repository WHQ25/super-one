import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RelayClient } from '@superone/relay-client'
import type { SessionActivity } from '@superone/shared/session-activity'
import { AppState } from 'react-native'
import { completionSeen, countAttentionSessions, mergeSessionActivity, replaceWorkspaceActivity, type MobileSessionActivity, type WorkspaceActivity } from '../session-activity-state'
import { logSidebar } from '../relay-debug'

export const SessionActivityContext = createContext<WorkspaceActivity>({})
export const useSessionActivity = (sessionId: string) => useContext(SessionActivityContext)[sessionId]
/**
 * The open session while its sent turn waits for the host. Only this phone's
 * runtime knows it, so it stays out of the host-fed activity map.
 */
export const SendingSessionContext = createContext<string | null>(null)
export const useSessionSending = (sessionId: string) => useContext(SendingSessionContext) === sessionId
/**
 * Sessions this phone asked the host to delete. A mark stays after success:
 * the row leaves with the next list update, and clearing it first would flash
 * the row back to normal. A failure clears it.
 */
export const DeletingSessionsContext = createContext<ReadonlySet<string>>(new Set())
export const useSessionDeleting = (sessionId: string) => useContext(DeletingSessionsContext).has(sessionId)

/**
 * Independent of the open chat and drawer; reconnect replaces stale summaries.
 *
 * Only a (re)connect reads the full snapshot. Everything after arrives pushed as
 * `session_activity`, so a session-list change (rename, pin, a new row) is not
 * a reason to ask for it again — it used to be, and every such change cost one
 * more round trip on top of the list re-read.
 */
export function useWorkspaceActivity(client: RelayClient | null, connected: boolean, viewedSessionId: string | null = null) {
  const [sessions, setSessions] = useState<Record<string, MobileSessionActivity>>({})
  const latest = useRef(sessions)
  useLayoutEffect(() => { latest.current = sessions })
  const updates = useRef<Record<string, SessionActivity>>({})
  const owner = useRef(client)
  const snapshotRevision = useRef(0)
  const claimSource = useCallback((source: RelayClient | null) => {
    if (owner.current === source) return false
    owner.current = source; updates.current = {}; snapshotRevision.current++
    return true
  }, [])
  const viewed = useRef(viewedSessionId)
  useLayoutEffect(() => { viewed.current = viewedSessionId })
  const visibleSession = useCallback(() => AppState.currentState === 'background' || AppState.currentState === 'inactive' ? null : viewed.current, [])
  /**
   * Tell the host this completion was read here, so the desktop sidebar (and
   * any other phone) drops its dot too. Best-effort: the local flag is already
   * cleared, the host echoes the receipt back on `session_activity`, and a
   * receipt lost to a dead socket is re-sent from the reconnect snapshot below.
   */
  const reportSeen = useCallback((activity: Pick<SessionActivity, 'sessionId' | 'projectPath' | 'completedMessageId' | 'seenCompletedMessageId'>) => {
    if (!owner.current || completionSeen(activity)) return
    void owner.current.rpc('client.markSeen', { sessionId: activity.sessionId }).catch(() => {})
  }, [])
  useEffect(() => {
    const clearViewed = () => {
      const id = visibleSession()
      const session = id ? latest.current[id] : undefined
      if (!session?.isUnseen) return
      reportSeen(session)
      setSessions(current => ({ ...current, [id!]: { ...current[id!]!, isUnseen: false } }))
    }
    clearViewed()
    const subscription = AppState.addEventListener('change', clearViewed)
    return () => subscription.remove()
  }, [viewedSessionId, visibleSession, reportSeen])
  const ingest = useCallback((events: unknown[], source = client) => {
    const changed: { activity: SessionActivity; completed?: boolean }[] = []
    for (const event of events) {
      const frame = event as { type?: string; activity?: SessionActivity; completed?: boolean } | null
      if (frame?.type === 'session_activity' && frame.activity) changed.push({ activity: frame.activity, completed: frame.completed })
    }
    if (!changed.length) return
    // Next to the connection steps, arrival times tell a chip that came late from one that rendered late.
    for (const frame of changed) logSidebar('activity arrived', { session: frame.activity.sessionId, status: frame.activity.status, completed: frame.completed === true })
    const reset = claimSource(source)
    for (const frame of changed) updates.current[frame.activity.sessionId] = frame.activity
    const viewing = visibleSession()
    // A run finishing in the session on screen is read as it lands.
    for (const frame of changed) if (frame.completed && frame.activity.sessionId === viewing) reportSeen(frame.activity)
    setSessions(current => {
      const next: Record<string, MobileSessionActivity> = reset ? {} : { ...current }
      for (const frame of changed) {
        const id = frame.activity.sessionId
        next[id] = mergeSessionActivity(next[id], frame.activity, viewing, frame.completed)
      }
      return next
    })
  }, [client, claimSource, visibleSession, reportSeen])
  const ingestSnapshot = useCallback((rows: SessionActivity[], source = client) => {
    const reset = claimSource(source)
    snapshotRevision.current++
    updates.current = {}
    const viewing = visibleSession()
    const shown = rows.find(row => row.sessionId === viewing)
    if (shown?.completedMessageId) reportSeen(shown)
    setSessions(current => replaceWorkspaceActivity(reset ? {} : current, rows, viewing))
  }, [client, claimSource, visibleSession, reportSeen])
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the reset follows claiming the new client, which an ingest from it may already have done
  useEffect(() => { if (claimSource(client)) setSessions({}) }, [client, claimSource])
  useEffect(() => {
    if (!client || !connected) return
    let active = true
    const revision = snapshotRevision.current
    updates.current = {}
    const startedAt = Date.now()
    void client.rpc('session.activity').then(result => {
      if (!active || owner.current !== client || snapshotRevision.current !== revision) return
      const rows = (result as { sessions?: SessionActivity[] }).sessions
      logSidebar('activity snapshot', { rows: rows?.length ?? 0, ms: Date.now() - startedAt })
      if (rows) {
        const viewing = visibleSession()
        // The session on screen was read whatever happened while offline.
        const shown = rows.find(row => row.sessionId === viewing)
        if (shown?.completedMessageId) reportSeen(shown)
        setSessions(current => replaceWorkspaceActivity(current, rows, viewing, Object.keys(updates.current)))
      }
    }).catch(() => {})
    return () => { active = false }
  }, [client, connected, visibleSession, reportSeen])
  return { sessions, ingest, ingestSnapshot, pendingCount: countAttentionSessions(sessions) }
}
