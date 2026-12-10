import { SessionActivityContext } from './use-session-activity'
import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RelayClient } from '@superone/relay-client'
import type { Project } from '../project-types'
import { applySessionListDelta, flattenSessionGroups, listActivityPaths, mergeActivityIntoRows, type SessionListItem, type SessionListRow } from '../session-list-state'
import { resolveWorkspaceCacheKey, type WorkspaceListCache } from '../workspace-list-cache'
import { readProjectSessions, SESSION_PAGE_SIZE } from './workspace-data'
import { logSidebar } from '../relay-debug'
import { isListedSession } from '@superone/shared/session-list-visibility'

/** Pages read on their own to fill a list whose host pages are mostly settled rows. */
const MAX_AUTO_PAGES = 5

function listErrorFrom(cause: unknown, fallback: string): string {
  const message = cause instanceof Error ? cause.message : fallback
  const normalized = message.toLowerCase()
  if (normalized === 'not connected' || normalized === 'disconnected') return ''
  return message
}

export type ProjectSessions = {
  items: SessionListItem[]
  rows?: SessionListRow[]
  busy: boolean
  loaded: boolean
  loadingMore: boolean
  error: string
  hasMore: boolean
  loadedCount: number
  loadMore: () => void | Promise<void>
  retry?: () => void
  toggleChildren: (sessionId: string) => void
  forget: (sessionId: string) => void
  patch: (sessionId: string, changes: Partial<SessionListRow>) => void
}

export type UseProjectSessionsOptions = {
  client: RelayClient | null
  project: Project | null
  cache: WorkspaceListCache
  seed?: SessionListRow[]
  activeSessionId?: string | null
  listExpanded?: boolean
  armed?: boolean
  visible?: boolean
  listRevision?: number
  environmentId?: string
  cacheKey?: string
}

export function useProjectSessions({
  client,
  project,
  cache,
  seed = [],
  activeSessionId,
  listExpanded = true,
  armed = true,
  visible = true,
  listRevision = 0,
  environmentId,
  cacheKey,
}: UseProjectSessionsOptions): ProjectSessions {
  const activity = useContext(SessionActivityContext)
  const path = project?.path ?? null
  const key = cacheKey ?? (path ? resolveWorkspaceCacheKey(path, environmentId) : null)
  const cached = key ? cache.get(key) : undefined
  const [rows, setRows] = useState<SessionListRow[]>(() => cached?.rows ?? seed)
  const [total, setTotal] = useState(() => cached?.total ?? seed.length)
  const [synced, setSynced] = useState<number | null>(() => cached?.revision ?? null)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(() => cached !== undefined)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [retryNonce, setRetryNonce] = useState(0)
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  const generation = useRef(0)
  const loadedRef = useRef(0)
  const refreshing = useRef(false)
  const paging = useRef(false)
  const autoPaged = useRef<{ at: number; pages: number }>({ at: -1, pages: 0 })

  const read = useCallback(async (offset: number) => {
    if (!client || !path) throw new Error('Not connected')
    return readProjectSessions(client, path, {
      limit: SESSION_PAGE_SIZE,
      offset,
      ...(environmentId ? { environmentId } : {}),
    })
  }, [client, path, environmentId])

  // A delta that landed while a read was in flight is missing from its page:
  // mark the list stale so the revision check reads it once more.
  const settleRead = useCallback((listKey: string, deltasAtStart: number) => {
    if (cache.deltaCount(listKey) !== deltasAtStart) cache.invalidate(listKey)
  }, [cache])

  // `seed` is a render-time array; the project path is what actually changes.
  const seedRows = useEffectEvent(() => seed)
  useEffect(() => {
    if (!armed) return
    const request = ++generation.current
    autoPaged.current = { at: -1, pages: 0 }
    const held = key && retryNonce === 0 ? cache.get(key) : undefined
    const seeded = seedRows()
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the list starts from the shared session cache, read when it arms
    setRows(held?.rows ?? seeded)
    setTotal(held?.total ?? seeded.length)
    setSynced(held?.revision ?? null)
    setError('')
    // A page still in flight belongs to the run this one strands; it will not clear its own loading row.
    setLoadingMore(false)
    setExpandedIds(new Set())
    if (held) { setBusy(false); setLoaded(true); return }
    setLoaded(false)
    if (!client || !path || !key) { setBusy(false); setLoaded(true); return }
    setBusy(true)
    const revision = cache.revisionOf(key)
    const deltas = cache.deltaCount(key)
    void read(0)
      .then((page) => {
        if (request !== generation.current) return
        settleRead(key, deltas)
        setRows(page.sessions)
        setTotal(page.totalCount)
        setSynced(revision)
      })
      .catch((cause: unknown) => {
        if (request !== generation.current) return
        setError(listErrorFrom(cause, 'Could not load sessions'))
      })
      .finally(() => { if (request !== generation.current) return; setBusy(false); setLoaded(true) })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- bumping the live generation is the point: it strands whatever this run left in flight
    return () => { generation.current++ }
  }, [client, path, key, read, armed, cache, retryNonce, settleRead])

  const loadedCount = rows.length
  useEffect(() => { loadedRef.current = loadedCount }, [loadedCount])

  // Host-pushed row changes patch the rows held here; the store effect below
  // writes them back. Refs, so deltas in one batch build on each other.
  const listRef = useRef({ rows, total })
  useLayoutEffect(() => { listRef.current = { rows, total } }, [rows, total])
  useEffect(() => {
    if (!key) return
    return cache.onDelta(key, (delta) => {
      const next = applySessionListDelta(listRef.current, delta)
      if (next === listRef.current) return
      listRef.current = next
      setRows(next.rows)
      setTotal(next.total)
    })
  }, [cache, key])

  useEffect(() => {
    if (synced === null || !key) return
    cache.store(key, { rows, total, revision: synced })
  }, [cache, key, rows, total, synced])

  const refresh = useCallback(() => {
    if (!client || !path || !key || refreshing.current) return
    refreshing.current = true
    const request = generation.current
    const revision = cache.revisionOf(key)
    const deltas = cache.deltaCount(key)
    const startedAt = Date.now()
    logSidebar('list refresh', { path: key, revision })
    void readProjectSessions(client, path, {
      limit: Math.max(loadedRef.current, SESSION_PAGE_SIZE),
      offset: 0,
      ...(environmentId ? { environmentId } : {}),
    })
      .then((page) => {
        if (request !== generation.current) return
        settleRead(key, deltas)
        setRows(page.sessions)
        setTotal(page.totalCount)
        setSynced(revision)
        setError('')
        logSidebar('list refreshed', { path: key, revision, rows: page.sessions.length, ms: Date.now() - startedAt })
      })
      .catch((cause: unknown) => logSidebar('list refresh failed', { path: key, reason: cause instanceof Error ? cause.message : String(cause) }))
      .finally(() => { refreshing.current = false })
  }, [client, path, key, cache, environmentId, settleRead])

  useEffect(() => {
    if (!armed || !visible || !listExpanded || synced === null || !key) return
    if (synced === cache.revisionOf(key)) return
    refresh()
  }, [armed, visible, listExpanded, key, synced, listRevision, cache, refresh])

  const fetchPage = useCallback(() => {
    const request = generation.current
    setLoadingMore(true)
    return read(loadedCount)
      .then((page) => {
        if (request !== generation.current) return
        const known = new Set(rows.map((row) => row.sessionId))
        const grew = page.sessions.some((row) => !known.has(row.sessionId))
        setRows((current) => {
          const seen = new Set(current.map((row) => row.sessionId))
          return [...current, ...page.sessions.filter((row) => !seen.has(row.sessionId))]
        })
        setTotal(grew ? page.totalCount : loadedCount)
      })
      .catch((cause: unknown) => {
        if (request === generation.current) {
          setError(listErrorFrom(cause, 'Could not load more sessions'))
        }
      })
      .finally(() => { if (request === generation.current) setLoadingMore(false) })
  }, [read, rows, loadedCount])

  const hasMore = loadedCount < total

  // A node's `session.list` also returns settled and hidden rows. Paging keeps
  // counting raw rows (`loadedCount`) so the next offset matches the host's.
  const listedCount = useMemo(() => rows.filter(isListedSession).length, [rows])
  const activityPaths = useMemo(() => key && path ? listActivityPaths(key, path, environmentId) : null, [key, path, environmentId])
  const mergedRows = useMemo(
    () => mergeActivityIntoRows(rows, activity, activityPaths).filter(isListedSession),
    [rows, activity, activityPaths],
  )

  const loadMore = useCallback(() => {
    if (paging.current || loadingMore || loadedCount >= total) return
    paging.current = true
    return Promise.resolve(fetchPage()).finally(() => { paging.current = false })
  }, [loadingMore, loadedCount, total, fetchPage])

  // A host page of settled rows lists nothing and gives the list no row to
  // trigger paging from; keep reading until a page's worth is listed. One try
  // per raw count, so a failed read (offline reads leave no error) waits for
  // the user instead of retrying, and a bounded number of pages per open.
  useEffect(() => {
    if (!listExpanded || !loaded || busy || error || listedCount === loadedCount || listedCount >= SESSION_PAGE_SIZE) return
    const attempt = autoPaged.current
    if (attempt.at === loadedCount || attempt.pages >= MAX_AUTO_PAGES) return
    autoPaged.current = { at: loadedCount, pages: attempt.pages + 1 }
    void loadMore()
  }, [listExpanded, loaded, busy, error, listedCount, loadedCount, loadMore])

  const items = useMemo(
    () => flattenSessionGroups(
      mergedRows,
      expandedIds,
      activeSessionId,
      listExpanded ? undefined : 0,
    ),
    [mergedRows, expandedIds, activeSessionId, listExpanded],
  )

  return {
    items,
    rows: mergedRows,
    busy,
    loaded,
    loadingMore,
    error,
    hasMore: listExpanded && hasMore,
    loadedCount,
    loadMore,
    retry: useCallback(() => {
      setRetryNonce((value) => value + 1)
    }, []),
    toggleChildren: useCallback((sessionId: string) => setExpandedIds((current) => {
      const next = new Set(current)
      if (!next.delete(sessionId)) next.add(sessionId)
      return next
    }), []),
    patch: useCallback((sessionId: string, changes: Partial<SessionListRow>) => {
      setRows((current) => current.map((row) => row.sessionId === sessionId ? { ...row, ...changes } : row))
    }, []),
    forget: useCallback((sessionId: string) => {
      setRows((current) => {
        const next = current.filter((row) => row.sessionId !== sessionId)
        if (next.length !== current.length) setTotal((count) => Math.max(next.length, count - 1))
        return next
      })
    }, []),
  }
}
