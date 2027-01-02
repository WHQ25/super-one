import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Kv, RelayClient } from '@superone/relay-client'
import type { Locale } from '@superone/shared/agent-types'
import {
  applyEnvironmentHarnessOptions,
  applyEnvironmentList,
  applyEnvironmentProjectsError,
  applyMutedEnvironments,
  applyPhoneTransport,
  applyEnvironmentProjectsLoading,
  applyEnvironmentProjectsSuccess,
  canLoadBucketProjects,
  computeRemoteFeedDiff,
  multiHostChromeVisible,
  mutedEnvironmentsKey,
  normalizeEnvironmentBuckets,
  parseMutedEnvironments,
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
import { useLatestRef } from '../use-latest-ref'

export const ENVIRONMENT_LOAD_TIMEOUT_MS = 12_000
const NO_MUTED: ReadonlySet<string> = new Set()

export interface UseMultiDeviceEnvironmentsOptions {
  client: RelayClient | null
  connected: boolean
  /** How this phone reaches the desktop. */
  transport?: 'lan' | 'relay' | null
  fallbackLocalLabel?: string
  initialEnvironmentId?: string | null
  locale?: Locale
  timeoutMs?: number
  /** Where the phone keeps the hosts it switched off, per paired desktop. */
  kv?: Kv
  pairingId?: string | null
}

export interface MultiDeviceEnvironmentsState {
  buckets: MobileEnvironmentBucket[]
  liveBuckets: MobileEnvironmentBucket[]
  offlineBuckets: MobileEnvironmentBucket[]
  multiHostVisible: boolean
  activeEnvironmentId: string | null
  meshName: string | null
  meshRoster: MeshRosterReply | null
  setActiveEnvironmentId: (environmentId: string | null) => void
  refreshEnvironments: () => Promise<void>
  refreshEnvironment: (environmentId: string) => Promise<void>
  /** A machine came up or went away: re-reads the list, keeps what was read, and reads projects only for machines that came up. */
  refreshReachability: () => Promise<void>
  /** Re-reads what each node advertises from the desktop's environment list; no node is asked. */
  refreshHarnessOptions: () => Promise<void>
  mutedEnvironmentIds: ReadonlySet<string>
  /** Phone-only: stops (or resumes) following that host's events. The host stays connected to the desktop. */
  setEnvironmentMuted: (environmentId: string, muted: boolean) => void
}

export function useMultiDeviceEnvironments({
  client,
  connected,
  transport = null,
  fallbackLocalLabel,
  initialEnvironmentId = null,
  locale = 'en',
  timeoutMs = ENVIRONMENT_LOAD_TIMEOUT_MS,
  kv,
  pairingId = null,
}: UseMultiDeviceEnvironmentsOptions): MultiDeviceEnvironmentsState {
  const [rawBuckets, setBuckets] = useState<MobileEnvironmentBucket[]>([])
  const [muted, setMuted] = useState<ReadonlySet<string>>(NO_MUTED)
  const mutedRef = useLatestRef(muted)
  const buckets = useMemo(
    () => applyPhoneTransport(applyMutedEnvironments(rawBuckets, muted), transport),
    [rawBuckets, muted, transport],
  )
  const bucketsRef = useLatestRef(buckets)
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
      const visible = applyMutedEnvironments(normalized, mutedRef.current)
      setBuckets(normalized)
      setActiveEnvironmentIdState((current) => reconcileActiveEnvironmentId(visible, current, localEnvId))
      const loadable = visible.filter(canLoadBucketProjects)
      await Promise.all(loadable.map((bucket) => loadProjectsForBucket(client, bucket.environmentId, generation)))
    } catch {
      if (!mountedRef.current || generationRef.current !== generation) return
    }
    await meshPromise
  }, [client, connected, fallbackLocalLabel, loadProjectsForBucket, mutedRef, stopAllRemoteFeeds, timeoutMs])

  const refreshHarnessOptions = useCallback(async () => {
    if (!client || !connected) return
    const generation = generationRef.current
    try {
      const { environmentId: localEnvId, environments } = await readEnvironmentList(client, timeoutMs)
      if (!mountedRef.current || generationRef.current !== generation) return
      const fresh = normalizeEnvironmentBuckets(environments, localEnvId, fallbackLocalLabel)
      setBuckets((current) => applyEnvironmentHarnessOptions(current, fresh))
    } catch {
      // The list read at connect stands.
    }
  }, [client, connected, fallbackLocalLabel, timeoutMs])

  const refreshReachability = useCallback(async () => {
    if (!client || !connected) return
    const generation = generationRef.current
    try {
      const { environmentId: localEnvId, environments } = await readEnvironmentList(client, timeoutMs)
      if (!mountedRef.current || generationRef.current !== generation) return
      const fresh = normalizeEnvironmentBuckets(environments, localEnvId, fallbackLocalLabel)
      const loadable = new Set(bucketsRef.current.filter(canLoadBucketProjects).map((bucket) => bucket.environmentId))
      setBuckets((current) => applyEnvironmentList(current, fresh))
      const cameUp = applyMutedEnvironments(fresh, mutedRef.current)
        .filter((bucket) => canLoadBucketProjects(bucket) && !loadable.has(bucket.environmentId))
      await Promise.all(cameUp.map((bucket) => loadProjectsForBucket(client, bucket.environmentId, generation)))
    } catch {
      // The list held stands.
    }
  }, [bucketsRef, client, connected, fallbackLocalLabel, loadProjectsForBucket, mutedRef, timeoutMs])

  const refreshEnvironment = useCallback(async (environmentId: string) => {
    if (!client || !connected || mutedRef.current.has(environmentId)) return
    const generation = generationRef.current
    await loadProjectsForBucket(client, environmentId, generation)
  }, [client, connected, loadProjectsForBucket, mutedRef])

  // Feeds follow the overlaid list, so muting or unmuting a host — or the
  // stored set arriving after the first catalog read — starts or stops its feed.
  useEffect(() => {
    if (client && connected) syncRemoteFeeds(client, buckets)
  }, [client, connected, buckets, syncRemoteFeeds])

  const [seenPairing, setSeenPairing] = useState<{ kv?: Kv; pairingId: string | null }>({ kv, pairingId })
  if (seenPairing.kv !== kv || seenPairing.pairingId !== pairingId) {
    setSeenPairing({ kv, pairingId })
    setMuted(NO_MUTED)
  }
  useEffect(() => {
    if (!kv || !pairingId) return
    let cancelled = false
    kv.get(mutedEnvironmentsKey(pairingId))
      .then((raw) => { if (!cancelled) setMuted(parseMutedEnvironments(raw)) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [kv, pairingId])

  const setEnvironmentMuted = useCallback((environmentId: string, next: boolean) => {
    const current = mutedRef.current
    if (current.has(environmentId) === next) return
    const updated = new Set(current)
    if (next) updated.add(environmentId)
    else updated.delete(environmentId)
    setMuted(updated)
    if (kv && pairingId) void kv.set(mutedEnvironmentsKey(pairingId), JSON.stringify([...updated])).catch(() => {})
    if (!next && client && connected) void loadProjectsForBucket(client, environmentId, generationRef.current)
  }, [client, connected, kv, loadProjectsForBucket, mutedRef, pairingId])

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
  // A muted active host falls back to the local one.
  const resolvedActiveEnvironmentId = useMemo(
    () => (buckets.length > 0 ? reconcileActiveEnvironmentId(buckets, activeEnvironmentId, null) : activeEnvironmentId),
    [buckets, activeEnvironmentId],
  )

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
    activeEnvironmentId: resolvedActiveEnvironmentId,
    meshName,
    meshRoster,
    setActiveEnvironmentId,
    refreshEnvironments,
    refreshEnvironment,
    refreshReachability,
    refreshHarnessOptions,
    mutedEnvironmentIds: muted,
    setEnvironmentMuted,
  }
}
