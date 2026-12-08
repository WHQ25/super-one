import { useCallback, useEffect, useRef, useState } from 'react'
import type { RecentFolder } from '@superone/shared/agent-types'
import { loadEnvironmentItems, subscribeEnvironmentList } from '@/lib/environment-list'
import { remoteProjectKey } from '@superone/shared/remote-resource-key'
import { onHostProjectsChanged } from '@/lib/host-projects-bus'
import { useAppStore } from '@/stores/app'

export interface UseHostProjectsOptions {
  /**
   * Skip loading while the host's socket is expected to bounce (e.g. a node CLI
   * upgrade). Connecting mid-restart only surfaces a transient error.
   */
  paused?: boolean
  /** List this host instead of the sidebar's selected one. */
  connectionId?: string
}

export interface UseHostProjectsResult {
  connectionId: string
  isLocal: boolean
  projects: RecentFolder[]
  loading: boolean
  error: string | null
  /** Re-run the load. `force` bypasses the main-process project cache. */
  refresh: (options?: { force?: boolean }) => void
}

/**
 * Project list for the currently selected host (or `options.connectionId`) —
 * the single source for the sidebar, ChatSuggestions, ProjectSelector and the
 * settings target picker. Do not re-implement this fetch
 * locally: three near-identical copies are exactly how the pickers drifted out
 * of sync (sidebar populated, chat dropdown empty).
 *
 * Local → `recentFolders` from the desktop recents store.
 * Remote → auto-connect + `environment.listProjects`, keyed as
 * `remote:<connectionId>:<hostPath>` so chat/sidebar state never collides
 * with a local path of the same string.
 */
export function useHostProjects(options?: UseHostProjectsOptions): UseHostProjectsResult {
  const paused = options?.paused ?? false
  const sidebarHostConnectionId = useAppStore((s) => s.selectedHostConnectionId)
  const selectedHostConnectionId = options?.connectionId ?? sidebarHostConnectionId
  const recentFolders = useAppStore((s) => s.recentFolders)
  const isLocal = selectedHostConnectionId === 'local'
  const [remoteProjects, setRemoteProjects] = useState<RecentFolder[]>([])
  const [loading, setLoading] = useState(!isLocal && !paused)
  const [error, setError] = useState<string | null>(null)
  const [retryNonce, setRetryNonce] = useState(0)
  /** Consumed by the next load; a forced reload skips the main-process cache. */
  const forceNextRef = useRef(false)

  // Each (re)load starts during render, before the fetch effect below runs.
  const [loadFor, setLoadFor] = useState({ host: selectedHostConnectionId, retryNonce, paused })
  if (loadFor.host !== selectedHostConnectionId || loadFor.retryNonce !== retryNonce || loadFor.paused !== paused) {
    setLoadFor({ host: selectedHostConnectionId, retryNonce, paused })
    // Host switch drops the previous host's list; a retry on the *same* host must not.
    if (loadFor.host !== selectedHostConnectionId) setRemoteProjects([])
    if (isLocal) {
      setRemoteProjects([])
      setError(null)
      setLoading(false)
    } else if (paused) {
      setLoading(false)
    } else {
      setLoading(true)
      setError(null)
    }
  }

  useEffect(() => {
    if (isLocal || paused) return
    let cancelled = false

    void (async () => {
      try {
        const force = forceNextRef.current
        forceNextRef.current = false
        const items = await loadEnvironmentItems()
        if (cancelled) return
        const host = items.find((h) => h.connectionId === selectedHostConnectionId)
        // An explicit disconnect sets desired=false. Dialing here is what made
        // that toggle reconnect immediately while the host stayed selected.
        if (host?.desired === false) {
          setRemoteProjects([])
          setError(null)
          return
        }
        const live = host?.state === 'connected' || host?.state === 'synchronizing'
        if (!live) {
          await window.environment.connect(selectedHostConnectionId)
        }
        if (cancelled) return
        const projects = await (force
          ? window.environment.listProjects(selectedHostConnectionId, { refresh: true })
          : window.environment.listProjects(selectedHostConnectionId))
        if (cancelled) return
        setRemoteProjects(
          projects.map((p) => ({
            id: p.projectId,
            path: remoteProjectKey(selectedHostConnectionId, p.path),
            name: p.name,
            missing: p.missing,
            // Host-absolute and never rewritten into a `remote:` key — the node
            // resolves them, not the desktop path layer. Dropping this made
            // Edit Project submit [] and wipe a remote project's folders.
            extraDirs: p.extraDirs ?? [],
            addedAt: p.lastActiveAt
              ? new Date(p.lastActiveAt).toISOString()
              : new Date(0).toISOString(),
            lastOpened: p.lastActiveAt
              ? new Date(p.lastActiveAt).toISOString()
              : new Date(0).toISOString(),
          })),
        )
      } catch (err) {
        if (cancelled) return
        const message = err instanceof Error ? err.message : String(err)
        // Keep the last known good list. `environment.listProjects` bypasses the
        // main-process cache whenever the host snapshot is not `connected`, so a
        // mid-reconnect call throws — blanking here is what turns a transient
        // gateway hiccup into a permanently empty project picker.
        console.error(
          `[use-host-projects] listProjects failed host=${selectedHostConnectionId}: ${message}`,
        )
        setError(message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [isLocal, selectedHostConnectionId, retryNonce, paused])

  useEffect(() => {
    if (isLocal || paused) return
    // The shared list drops its cache on any status push and tells us. Reloading
    // here still calls listItems, so a host the user turned off is read again.
    return subscribeEnvironmentList((snapshot) => {
      if (snapshot.connectionId !== selectedHostConnectionId) return
      setRetryNonce((nonce) => nonce + 1)
    })
  }, [isLocal, selectedHostConnectionId, paused])

  // Add / remove project runs in one component but must refresh every instance.
  useEffect(() => {
    if (isLocal) return
    return onHostProjectsChanged(() => setRetryNonce((n) => n + 1))
  }, [isLocal])

  // The host's own window, its phones or another controller changed its projects.
  useEffect(() => {
    if (isLocal || paused) return
    return window.environment.onProjectsChanged((connectionId) => {
      if (connectionId === selectedHostConnectionId) setRetryNonce((n) => n + 1)
    })
  }, [isLocal, selectedHostConnectionId, paused])

  const refresh = useCallback((opts?: { force?: boolean }) => {
    if (opts?.force) forceNextRef.current = true
    setRetryNonce((n) => n + 1)
  }, [])

  return {
    connectionId: selectedHostConnectionId,
    isLocal,
    projects: isLocal ? recentFolders : remoteProjects,
    loading: isLocal ? false : loading,
    error: isLocal ? null : error,
    refresh,
  }
}
