import type { RemoteHarnessOption } from '@superone/shared/agent-types'
import type { EnvironmentListItem } from '@superone/shared/environment/client-view'
import type { ProjectSnapshot } from '@superone/shared/environment/events'
import { repoIdentityRemote } from '@superone/shared/git-remote-url'
import { parseRemoteProjectKey, remoteProjectKey } from '@superone/shared/remote-resource-key'
import { harnessOptionsFromIds } from '@superone/shared/suggestion-harness-order'
import type { Project } from './project-types'

export type MobileEnvironmentKind = 'local' | 'cli-node' | 'remote-desktop'

export type MobileEnvironmentConnection = 'connected' | 'connecting' | 'offline' | 'needs-upgrade'

export type MobileProjectsLoadStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface ProjectSummary extends Project {
  projectId?: string
  missing?: boolean
  repoIdentity?: string | null
  extraDirs?: string[]
  openedAt?: number
  lastActiveAt?: number
}

export interface MobileEnvironmentProject {
  project: ProjectSummary
  key: string
  environmentId: string
  connectionId: string
  isLocalHost: boolean
}

export interface MobileEnvironmentBucket {
  connectionId: string
  environmentId: string
  label: string
  kind: MobileEnvironmentKind
  connection: MobileEnvironmentConnection
  activePath: string | null
  isLocalHost: boolean
  platform?: string
  projectsStatus: MobileProjectsLoadStatus
  projects: MobileEnvironmentProject[]
  projectsError?: string
  capabilities?: Record<string, boolean>
  /**
   * A node's harnesses from the descriptor the environment list already
   * carries, so a switch to it needs no read. Absent for the desktop, whose
   * own list keeps its pins and usage order, and for a node never described.
   */
  harnessOptions?: RemoteHarnessOption[]
  /** Switched off on this phone: drawn offline, never followed or read. The host itself is untouched. */
  muted?: boolean
}

const UNREACHABLE_ERROR_RE = /(?:^|:\s*)(?:Error:\s*)?(?:environment is )?not connected\s*$/i

export function mobileEnvironmentKindOf(
  item: Pick<EnvironmentListItem, 'kind' | 'installationProfile'>,
): MobileEnvironmentKind {
  if (item.kind !== 'remote') return 'local'
  if (item.installationProfile === 'local-electron') return 'remote-desktop'
  return 'cli-node'
}

export function mobileEnvironmentConnectionOf(
  item: Pick<EnvironmentListItem, 'state' | 'desired' | 'nodeUpgrade'>,
): MobileEnvironmentConnection {
  if (item.desired === false) return 'offline'
  if (item.state === 'offline' || item.state === 'disconnected' || item.state === 'blocked') return 'offline'
  const live = item.state === 'connected' || item.state === 'synchronizing'
  if (item.nodeUpgrade && live) return 'needs-upgrade'
  if (live) return 'connected'
  return 'connecting'
}

export function isRemoteUnreachableError(message: string | null | undefined): boolean {
  return typeof message === 'string' && UNREACHABLE_ERROR_RE.test(message.trim())
}

export function isBucketUnreachable(
  bucket: Pick<MobileEnvironmentBucket, 'connection' | 'projectsStatus' | 'projectsError'>,
): boolean {
  return bucket.connection !== 'offline'
    && bucket.projectsStatus === 'error'
    && isRemoteUnreachableError(bucket.projectsError)
}

export function canLoadBucketProjects(
  bucket: Pick<MobileEnvironmentBucket, 'connection'>,
): boolean {
  return bucket.connection === 'connected' || bucket.connection === 'needs-upgrade'
}

export function extractCapabilitiesMap(
  item: Pick<EnvironmentListItem, 'capabilities'>,
): Record<string, boolean> | undefined {
  const caps = item.capabilities
  if (!caps) return undefined
  const map: Record<string, boolean> = {}
  if (Array.isArray(caps.methods)) {
    for (const method of caps.methods) {
      if (typeof method === 'string' && method) map[method] = true
    }
  }
  if (typeof caps.coldSessionResume === 'boolean') map.coldSessionResume = caps.coldSessionResume
  if (typeof caps.turnReattach === 'boolean') map.turnReattach = caps.turnReattach
  if (typeof caps.hostActionV1 === 'boolean') map.hostActionV1 = caps.hostActionV1
  if (caps.loopbackTunnelV1) map.loopbackTunnelV1 = true
  if (caps.loopbackH2ProxyV1) map.loopbackH2ProxyV1 = true
  if (caps.botRoomTools) map.botRoomTools = true
  if (caps.botPause) map.botPause = true
  if (caps.transcriptWindowHeader) map.transcriptWindowHeader = true
  return Object.keys(map).length > 0 ? map : undefined
}

export function environmentProjectKey(
  connectionId: string,
  path: string,
  isLocalHost: boolean,
): string {
  if (isLocalHost || connectionId === 'local') return path
  return remoteProjectKey(connectionId, path)
}

export function parseEnvironmentProjectKey(
  key: string,
): { connectionId: string; path: string; isLocalHost: boolean } {
  const remote = parseRemoteProjectKey(key)
  if (remote) {
    return { connectionId: remote.connectionId, path: remote.path, isLocalHost: false }
  }
  return { connectionId: 'local', path: key, isLocalHost: true }
}

export function toEnvironmentProjects(
  bucket: Pick<MobileEnvironmentBucket, 'connectionId' | 'environmentId' | 'isLocalHost'>,
  snapshots: readonly ProjectSnapshot[],
): MobileEnvironmentProject[] {
  return snapshots.map((snapshot) => ({
    project: {
      projectId: snapshot.projectId,
      path: snapshot.path,
      name: snapshot.name,
      ...(snapshot.missing !== undefined ? { missing: snapshot.missing } : {}),
      ...(snapshot.repoIdentity !== undefined ? { repoIdentity: snapshot.repoIdentity } : {}),
      ...(snapshot.extraDirs !== undefined ? { extraDirs: snapshot.extraDirs } : {}),
      ...(snapshot.openedAt !== undefined ? { openedAt: snapshot.openedAt } : {}),
      ...(snapshot.lastActiveAt !== undefined ? { lastActiveAt: snapshot.lastActiveAt } : {}),
    },
    key: environmentProjectKey(bucket.connectionId, snapshot.path, bucket.isLocalHost),
    environmentId: bucket.environmentId,
    connectionId: bucket.connectionId,
    isLocalHost: bucket.isLocalHost,
  }))
}

export function normalizeEnvironmentBuckets(
  items: readonly EnvironmentListItem[],
  localEnvironmentId?: string | null,
  fallbackLocalLabel = 'This Device',
): MobileEnvironmentBucket[] {
  // The desktop lists environments in the order the user arranged them.
  const seen = new Set<string>()
  const buckets: MobileEnvironmentBucket[] = []

  for (const item of items) {
    if (!item.environmentId || seen.has(item.environmentId)) continue
    seen.add(item.environmentId)
    const isLocalHost = item.kind === 'local'
      || item.connectionId === 'local'
      || (Boolean(localEnvironmentId) && item.environmentId === localEnvironmentId)
    const kind: MobileEnvironmentKind = isLocalHost ? 'local' : mobileEnvironmentKindOf(item)
    const connection: MobileEnvironmentConnection = isLocalHost ? 'connected' : mobileEnvironmentConnectionOf(item)
    const label = item.label?.trim() || (isLocalHost ? fallbackLocalLabel : item.environmentId)
    const capabilities = extractCapabilitiesMap(item)
    const harnessIds = item.capabilities?.harnessIds
    const bucket: MobileEnvironmentBucket = {
      connectionId: isLocalHost ? 'local' : item.connectionId,
      environmentId: item.environmentId,
      label,
      kind,
      connection,
      activePath: isLocalHost ? null : (item.activePath ?? null),
      isLocalHost,
      ...(item.platform?.os ? { platform: item.platform.os } : {}),
      projectsStatus: 'idle',
      projects: [],
      ...(capabilities ? { capabilities } : {}),
      ...(!isLocalHost && Array.isArray(harnessIds) ? { harnessOptions: harnessOptionsFromIds(harnessIds) } : {}),
    }
    buckets.push(bucket)
  }

  if (buckets.length === 0 && localEnvironmentId) {
    buckets.push({
      connectionId: 'local',
      environmentId: localEnvironmentId,
      label: fallbackLocalLabel,
      kind: 'local',
      connection: 'connected',
      activePath: null,
      isLocalHost: true,
      projectsStatus: 'idle',
      projects: [],
    })
  }

  return buckets
}

export function multiHostChromeVisible(
  buckets: readonly Pick<MobileEnvironmentBucket, 'connectionId' | 'isLocalHost'>[],
): boolean {
  return buckets.length >= 2 || buckets.some((bucket) => !bucket.isLocalHost && bucket.connectionId !== 'local')
}

export function partitionEnvironmentBuckets(
  buckets: readonly MobileEnvironmentBucket[],
): { live: MobileEnvironmentBucket[]; offline: MobileEnvironmentBucket[] } {
  const live: MobileEnvironmentBucket[] = []
  const offline: MobileEnvironmentBucket[] = []
  for (const bucket of buckets) {
    if (bucket.connection === 'offline' || isBucketUnreachable(bucket)) offline.push(bucket)
    else live.push(bucket)
  }
  return { live, offline }
}

export function normalizedRepoOrigin(
  project: Pick<ProjectSummary, 'repoIdentity'> | null | undefined,
): string | null {
  return repoIdentityRemote(project?.repoIdentity)
}

export function projectFocusMatches(
  buckets: readonly MobileEnvironmentBucket[],
  targetProject: Pick<MobileEnvironmentProject, 'key' | 'environmentId' | 'project'> | string,
): MobileEnvironmentProject[] {
  const allProjects = buckets.flatMap((bucket) => bucket.projects)
  const resolved = typeof targetProject === 'string'
    ? allProjects.find((item) => item.key === targetProject)
    : targetProject
  if (!resolved) return []

  const origin = normalizedRepoOrigin(resolved.project)
  if (origin) {
    const matched = allProjects.filter((item) => normalizedRepoOrigin(item.project) === origin)
    return matched.length > 0 ? matched : [resolved as MobileEnvironmentProject]
  }

  const exact = allProjects.filter(
    (item) => item.environmentId === resolved.environmentId && item.project.path === resolved.project.path,
  )
  if (exact.length > 0) return exact
  return typeof targetProject === 'string' ? [] : [resolved as MobileEnvironmentProject]
}

export function findBucketForProjectKey(
  buckets: readonly MobileEnvironmentBucket[],
  key: string | null | undefined,
): MobileEnvironmentBucket | undefined {
  if (!key) return undefined
  const direct = buckets.find((bucket) => bucket.projects.some((item) => item.key === key))
  if (direct) return direct
  const parsed = parseEnvironmentProjectKey(key)
  if (parsed.isLocalHost) return buckets.find((bucket) => bucket.isLocalHost)
  return buckets.find((bucket) => bucket.connectionId === parsed.connectionId)
}

export function findProjectByKey(
  buckets: readonly MobileEnvironmentBucket[],
  key: string | null | undefined,
): MobileEnvironmentProject | undefined {
  if (!key) return undefined
  for (const bucket of buckets) {
    const found = bucket.projects.find((item) => item.key === key)
    if (found) return found
  }
  return undefined
}

export function applyEnvironmentProjectsLoading(
  buckets: readonly MobileEnvironmentBucket[],
  environmentId: string,
): MobileEnvironmentBucket[] {
  return buckets.map((bucket) => (
    bucket.environmentId === environmentId
      ? { ...bucket, projectsStatus: 'loading', projectsError: undefined }
      : bucket
  ))
}

export function applyEnvironmentProjectsSuccess(
  buckets: readonly MobileEnvironmentBucket[],
  environmentId: string,
  snapshots: readonly ProjectSnapshot[],
): MobileEnvironmentBucket[] {
  return buckets.map((bucket) => (
    bucket.environmentId === environmentId
      ? {
          ...bucket,
          projectsStatus: 'ready',
          projectsError: undefined,
          projects: toEnvironmentProjects(bucket, snapshots),
        }
      : bucket
  ))
}

const harnessOptionsKey = (options: readonly RemoteHarnessOption[] | undefined) => options?.map((option) => option.key).join() ?? null

/**
 * Takes each node's advertised harnesses from a fresh environment list and
 * leaves the rest of the buckets, projects included, as they are. Unchanged
 * input comes back as the same array.
 */
export function applyEnvironmentHarnessOptions(
  buckets: MobileEnvironmentBucket[],
  fresh: readonly MobileEnvironmentBucket[],
): MobileEnvironmentBucket[] {
  const advertised = new Map(fresh.map((bucket) => [bucket.environmentId, bucket.harnessOptions]))
  let changed = false
  const next = buckets.map((bucket) => {
    if (!advertised.has(bucket.environmentId)) return bucket
    const harnessOptions = advertised.get(bucket.environmentId)
    if (harnessOptionsKey(harnessOptions) === harnessOptionsKey(bucket.harnessOptions)) return bucket
    changed = true
    return { ...bucket, harnessOptions }
  })
  return changed ? next : buckets
}

/** A re-read environment list over the held one: machines still listed keep the projects already read for them. */
export function applyEnvironmentList(
  buckets: readonly MobileEnvironmentBucket[],
  fresh: readonly MobileEnvironmentBucket[],
): MobileEnvironmentBucket[] {
  const held = new Map(buckets.map((bucket) => [bucket.environmentId, bucket]))
  return fresh.map((bucket) => {
    const current = held.get(bucket.environmentId)
    if (!current) return bucket
    const { projectsStatus, projects, projectsError } = current
    return { ...bucket, projectsStatus, projects, ...(projectsError ? { projectsError } : {}) }
  })
}

export function applyEnvironmentProjectsError(
  buckets: readonly MobileEnvironmentBucket[],
  environmentId: string,
  error: string,
): MobileEnvironmentBucket[] {
  return buckets.map((bucket) => (
    bucket.environmentId === environmentId
      ? {
          ...bucket,
          projectsStatus: 'error',
          projectsError: error,
        }
      : bucket
  ))
}

export function reconcileActiveEnvironmentId(
  buckets: readonly MobileEnvironmentBucket[],
  currentId: string | null,
  preferredId?: string | null,
): string | null {
  const usable = (id: string) => buckets.some((bucket) => bucket.environmentId === id && !bucket.muted)
  if (currentId && usable(currentId)) return currentId
  if (preferredId && usable(preferredId)) return preferredId
  const local = buckets.find((bucket) => bucket.isLocalHost)
  return local?.environmentId ?? buckets[0]?.environmentId ?? null
}

/**
 * Overlays the hosts the user switched off on this phone. A muted host reads
 * as offline everywhere downstream — feeds, project reads, search, pinned —
 * while `muted` tells it apart from a host that is really unreachable. The
 * local host cannot be muted.
 */
export function applyMutedEnvironments(
  buckets: MobileEnvironmentBucket[],
  muted: ReadonlySet<string>,
): MobileEnvironmentBucket[] {
  if (muted.size === 0) return buckets
  return buckets.map((bucket) => (
    !bucket.isLocalHost && muted.has(bucket.environmentId)
      ? { ...bucket, muted: true, connection: 'offline' }
      : bucket
  ))
}

/**
 * The desktop reports how it reaches each machine itself. A phone that is not
 * on the desktop's LAN still gets there through the relay, so none of its
 * machines is on the phone's LAN.
 */
export function applyPhoneTransport(
  buckets: MobileEnvironmentBucket[],
  transport: 'lan' | 'relay' | null,
): MobileEnvironmentBucket[] {
  if (transport === 'lan' || !buckets.some((bucket) => bucket.activePath === 'lan')) return buckets
  return buckets.map((bucket) => (bucket.activePath === 'lan' ? { ...bucket, activePath: 'relay' } : bucket))
}

/** Phone-local, per paired desktop: not workspace cache metadata, which may be evicted. */
export function mutedEnvironmentsKey(pairingId: string): string {
  return `muted-environments.v1.${pairingId}`
}

export function parseMutedEnvironments(raw: string | null | undefined): Set<string> {
  if (!raw) return new Set()
  try {
    const value: unknown = JSON.parse(raw)
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id.length > 0) : [])
  } catch {
    return new Set()
  }
}

export function computeRemoteFeedDiff(
  followedIds: ReadonlySet<string>,
  buckets: readonly MobileEnvironmentBucket[],
): { toFollow: string[]; toStop: string[] } {
  const desired = new Set<string>()
  for (const bucket of buckets) {
    if (!bucket.isLocalHost && canLoadBucketProjects(bucket)) desired.add(bucket.environmentId)
  }
  const toFollow: string[] = []
  const toStop: string[] = []
  for (const id of desired) {
    if (!followedIds.has(id)) toFollow.push(id)
  }
  for (const id of followedIds) {
    if (!desired.has(id)) toStop.push(id)
  }
  return { toFollow, toStop }
}
