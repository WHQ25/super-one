import { useCallback, useEffect, useRef, useState } from 'react'
import type { RelayClient } from '@superone/relay-client'
import type { SessionListRow } from '../session-list-state'
import type { SessionListActions } from '../ui/session-list-body'
import { resolveWorkspaceCacheKey, type WorkspaceListCache } from '../workspace-list-cache'
import { readSettledSessions, SETTLED_PAGE_SIZE } from './workspace-data'
import { logSidebar } from '../relay-debug'

function listErrorFrom(cause: unknown, fallback: string): string {
  const message = cause instanceof Error ? cause.message : fallback
  const normalized = message.toLowerCase()
  if (normalized === 'not connected' || normalized === 'disconnected') return ''
  return message
}

export type SettledSessions = {
  rows: SessionListRow[]
  total: number
  busy: boolean
  loaded: boolean
  loadingMore: boolean
  error: string
  hasMore: boolean
  loadMore: () => void | Promise<void>
  forget: (sessionId: string) => void
}

export function useSettledSessions(options: {
  client: RelayClient | null
  path: string | null
  cache: WorkspaceListCache
  enabled: boolean
  visible: boolean
  listRevision: number
  environmentId?: string
  cacheKey?: string
}): SettledSessions {
  const { client, path, cache, enabled, visible, listRevision, environmentId, cacheKey } = options
  const key = cacheKey ?? (path ? resolveWorkspaceCacheKey(path, environmentId) : null)
  const cached = key ? cache.getSettled(key) : undefined
  const [rows, setRows] = useState<SessionListRow[]>(() => cached?.rows ?? [])
  const [total, setTotal] = useState(() => cached?.total ?? 0)
  const [synced, setSynced] = useState<number | null>(() => cached?.revision ?? null)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(() => cached !== undefined)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const generation = useRef(0)
  const loadedRef = useRef(0)
  const refreshing = useRef(false)

  const read = useCallback(async (offset: number, limit = SETTLED_PAGE_SIZE) => {
    if (!client || !path) throw new Error('Not connected')
    return readSettledSessions(client, path, {
      limit,
      offset,
      ...(environmentId ? { environmentId } : {}),
    })
  }, [client, path, environmentId])

  useEffect(() => {
    if (!enabled) return
    const request = ++generation.current
    const held = key ? cache.getSettled(key) : undefined
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the list starts from the shared session cache, read when it is enabled
    setRows(held?.rows ?? [])
    setTotal(held?.total ?? 0)
    setSynced(held?.revision ?? null)
    setError('')
    // A page still in flight belongs to the run this one strands; it will not clear its own loading row.
    setLoadingMore(false)
    if (held) { setBusy(false); setLoaded(true); return }
    if (!client || !path || !key) { setBusy(false); setLoaded(true); return }
    setLoaded(false)
    setBusy(true)
    const revision = cache.settledRevisionOf(key)
    void read(0)
      .then((page) => {
        if (request !== generation.current) return
        setRows(page.sessions)
        setTotal(page.totalCount)
        setSynced(revision)
      })
      .catch((cause: unknown) => {
        if (request !== generation.current) return
        setError(listErrorFrom(cause, 'Could not load settled sessions'))
      })
      .finally(() => { if (request !== generation.current) return; setBusy(false); setLoaded(true) })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- bumping the live generation is the point: it strands whatever this run left in flight
    return () => { generation.current++ }
  }, [client, path, key, read, enabled, cache])

  const loadedCount = rows.length
  useEffect(() => { loadedRef.current = loadedCount }, [loadedCount])

  useEffect(() => {
    if (synced === null || !key) return
    cache.storeSettled(key, { rows, total, revision: synced })
  }, [cache, key, rows, total, synced])

  const refresh = useCallback(() => {
    if (!client || !path || !key || refreshing.current) return
    refreshing.current = true
    const request = generation.current
    const revision = cache.settledRevisionOf(key)
    logSidebar('settled refresh', { path: key, revision })
    void readSettledSessions(client, path, {
      limit: Math.max(loadedRef.current, SETTLED_PAGE_SIZE),
      offset: 0,
      ...(environmentId ? { environmentId } : {}),
    })
      .then((page) => {
        if (request !== generation.current) return
        setRows(page.sessions)
        setTotal(page.totalCount)
        setSynced(revision)
        setError('')
      })
      .catch((cause: unknown) => logSidebar('settled refresh failed', { path: key, reason: cause instanceof Error ? cause.message : String(cause) }))
      .finally(() => { refreshing.current = false })
  }, [client, path, key, cache, environmentId])

  useEffect(() => {
    if (!enabled || !visible || synced === null || !key) return
    if (synced === cache.settledRevisionOf(key)) return
    refresh()
  }, [enabled, visible, key, synced, listRevision, cache, refresh])

  const hasMore = loadedCount < total
  const loadMore = useCallback(() => {
    if (loadingMore || loadedCount >= total) return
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
        if (request === generation.current) setError(listErrorFrom(cause, 'Could not load more sessions'))
      })
      .finally(() => { if (request === generation.current) setLoadingMore(false) })
  }, [loadingMore, loadedCount, total, read, rows])

  return {
    rows,
    total,
    busy,
    loaded,
    loadingMore,
    error,
    hasMore,
    loadMore,
    forget: useCallback((sessionId: string) => {
      const next = rows.filter((row) => row.sessionId !== sessionId)
      if (next.length === rows.length) return
      setRows(next)
      setTotal((count) => Math.max(next.length, count - (rows.length - next.length)))
    }, [rows]),
  }
}

/** Settled-group fold state, remembered on the workspace cache under `key`. */
export function useSettledFold(cache: WorkspaceListCache, key: string) {
  const [open, setOpen] = useState(() => cache.settledOpenPaths.has(key))
  const toggle = () => {
    const next = !open
    const paths = new Set(cache.settledOpenPaths)
    if (next) paths.add(key)
    else paths.delete(key)
    cache.rememberFolds({ settledOpenPaths: paths })
    setOpen(next)
  }
  return { open, toggle }
}

/** Row handlers for a settled list: Unsettle and Delete drop the row once the host confirms. */
export function settledRowActions(settled: SettledSessions, actions: Pick<SessionListActions, 'onOpenSession' | 'onSettleSession' | 'onDeleteSession'>) {
  return {
    onOpenSession: actions.onOpenSession,
    onSettleSession: (session: SessionListRow) => {
      void actions.onSettleSession(session, false).then((ok) => { if (ok) settled.forget(session.sessionId) })
    },
    onDeleteSession: (session: SessionListRow) => {
      void actions.onDeleteSession(session).then((ok) => { if (ok) settled.forget(session.sessionId) })
    },
  }
}
