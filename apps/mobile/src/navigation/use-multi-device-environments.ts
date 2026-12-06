import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RelayClient } from '@superone/relay-client'
import type { Locale } from '@superone/shared/agent-types'
import {
  applyEnvironmentProjectsError,
  applyEnvironmentProjectsLoading,
  applyEnvironmentProjectsSuccess,
  canLoadBucketProjects,
  computeRemoteFeedDiff,
  multiHostChromeVisible,
  normalizeEnvironmentBuckets,
  partitionEnvironmentBuckets,
  reconcileActiveEnvironmentId,
  type MobileEnvironmentBucket,
} from '../multi-device-state'
import {
  readEnvironmentList,
  readEnvironmentProjects,
  readMeshRoster,
  resolveMeshNameFromRoster,
  type MeshRosterReply,
} from './workspace-data'

export const ENVIRONMENT_LOAD_TIMEOUT_MS = 12_000

export interface UseMultiDeviceEnvironmentsOptions {
  client: RelayClient | null
  connected: boolean
  fallbackLocalLabel?: string
  initialEnvironmentId?: string | null
  locale?: Locale
  timeoutMs?: number
}

export interface MultiDeviceEnvironmentsState {
  buckets: MobileEnvironmentBucket[]
  liveBuckets: MobileEnvironmentBucket[]
  offlineBuckets: MobileEnvironmentBucket[]
  multiHostVisible: boolean
  activeEnvironmentId: string | null
  meshName: string | null
  setActiveEnvironmentId: (environmentId: string | null) => void
  refreshEnvironments: () => Promise<void>
  refreshEnvironment: (environmentId: string) => Promise<void>
}

export function useMultiDeviceEnvironments({
  client,
  connected,
  fallbackLocalLabel,
  initialEnvironmentId = null,
  locale = 'en',
  timeoutMs = ENVIRONMENT_LOAD_TIMEOUT_MS,
}: UseMultiDeviceEnvironmentsOptions): MultiDeviceEnvironmentsState {
  const [buckets, setBuckets] = useState<MobileEnvironmentBucket[]>([])
  const [meshRoster, setMeshRoster] = useState<MeshRosterReply | null>(null)
  const [activeEnvironmentId, setActiveEnvironmentIdState] = useState<string | null>(initialEnvironmentId)
  const generationRef = useRef(0)
  const envGenerationRef = useRef(new Map<string, number>())
  const followedRemoteRef = useRef(new Set<string>())
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const stopAllRemoteFeeds = useCallback((targetClient: RelayClient | null) => {
    const ids = [...followedRemoteRef.current]
    followedRemoteRef.current.clear()
    if (!targetClient) return
    for (const id of ids) {
      void targetClient.stopWorkspace(id).catch(() => {})
    }
  }, [])

  const syncRemoteFeeds = useCallback((targetClient: RelayClient, nextBuckets: readonly MobileEnvironmentBucket[]) => {
    const { toFollow, toStop } = computeRemoteFeedDiff(followedRemoteRef.current, nextBuckets)
    for (const id of toStop) {
      followedRemoteRef.current.delete(id)
      void targetClient.stopWorkspace(id).catch(() => {})
    }
    for (const id of toFollow) {
      followedRemoteRef.current.add(id)
      void targetClient.followWorkspace(id).catch(() => {
        followedRemoteRef.current.delete(id)
      })
    }
  }, [])

  const loadProjectsForBucket = useCallback(async (
    targetClient: RelayClient,
    environmentId: string,
    catalogGeneration: number,
  ) => {
    const nextEnvGen = (envGenerationRef.current.get(environmentId) ?? 0) + 1
    envGenerationRef.current.set(environmentId, nextEnvGen)
    setBuckets((current) => applyEnvironmentProjectsLoading(current, environmentId))
    try {
      const snapshots = await readEnvironmentProjects(targetClient, environmentId, timeoutMs)
      if (!mountedRef.current) return
      if (generationRef.current !== catalogGeneration) return
      if (envGenerationRef.current.get(environmentId) !== nextEnvGen) return
      setBuckets((current) => applyEnvironmentProjectsSuccess(current, environmentId, snapshots))
    } catch (error) {
      if (!mountedRef.current) return
      if (generationRef.current !== catalogGeneration) return
      if (envGenerationRef.current.get(environmentId) !== nextEnvGen) return
      const message = error instanceof Error && error.message ? error.message : 'Could not load projects'
      setBuckets((current) => applyEnvironmentProjectsError(current, environmentId, message))
    }
  }, [timeoutMs])

  const refreshEnvironments = useCallback(async () => {
    const generation = ++generationRef.current
    if (!client || !connected) {
      stopAllRemoteFeeds(client)
      setBuckets([])
      setMeshRoster(null)
      return
    }
    const meshPromise = readMeshRoster(client, timeoutMs).then((roster) => {
      if (!mountedRef.current || generationRef.current !== generation) return
      setMeshRoster(roster)
    })
    try {
      const { environmentId: localEnvId, environments } = await readEnvironmentList(client, timeoutMs)
      if (!mountedRef.current || generationRef.current !== generation) return
      const normalized = normalizeEnvironmentBuckets(environments, localEnvId, fallbackLocalLabel)
      setBuckets(normalized)
      setActiveEnvironmentIdState((current) => reconcileActiveEnvironmentId(normalized, current, localEnvId))
      syncRemoteFeeds(client, normalized)
      const loadable = normalized.filter(canLoadBucketProjects)
      await Promise.all(loadable.map((bucket) => loadProjectsForBucket(client, bucket.environmentId, generation)))
    } catch {
      if (!mountedRef.current || generationRef.current !== generation) return
    }
    await meshPromise
  }, [client, connected, fallbackLocalLabel, loadProjectsForBucket, stopAllRemoteFeeds, syncRemoteFeeds, timeoutMs])

  const refreshEnvironment = useCallback(async (environmentId: string) => {
    if (!client || !connected) return
    const generation = generationRef.current
    await loadProjectsForBucket(client, environmentId, generation)
  }, [client, connected, loadProjectsForBucket])

  const [seenClient, setSeenClient] = useState(client)
  const [seenConnected, setSeenConnected] = useState(connected)
  if (seenClient !== client || seenConnected !== connected) {
    setSeenClient(client)
    setSeenConnected(connected)
    if (!client || !connected) {
      setBuckets((current) => (current.length === 0 ? current : []))
      setMeshRoster(null)
    }
  }
  // Drop in-flight catalog reads before the disconnect effect's cleanup runs.
  useLayoutEffect(() => {
    if (client && connected) return
    generationRef.current++
    stopAllRemoteFeeds(client)
  }, [client, connected, stopAllRemoteFeeds])

  useEffect(() => {
    if (!client || !connected) return
    // Refresh writes state after the catalog replies. Starting it in a microtask
    // keeps that write out of this effect's synchronous turn.
    let cancelled = false
    queueMicrotask(() => { if (!cancelled) void refreshEnvironments() })
    return () => {
      cancelled = true
      stopAllRemoteFeeds(client)
    }
  }, [client, connected, refreshEnvironments, stopAllRemoteFeeds])

  const setActiveEnvironmentId = useCallback((environmentId: string | null) => {
    setActiveEnvironmentIdState(environmentId)
  }, [])

  const { live: liveBuckets, offline: offlineBuckets } = useMemo(
    () => partitionEnvironmentBuckets(buckets),
    [buckets],
  )
  const multiHostVisible = useMemo(() => multiHostChromeVisible(buckets), [buckets])
  const meshName = useMemo(() => resolveMeshNameFromRoster(meshRoster, locale), [meshRoster, locale])

  return {
    buckets,
    liveBuckets,
    offlineBuckets,
    multiHostVisible,
    activeEnvironmentId,
    meshName,
    setActiveEnvironmentId,
    refreshEnvironments,
    refreshEnvironment,
  }
}
