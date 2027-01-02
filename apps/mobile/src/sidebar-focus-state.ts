import type { DraftListEntry } from '@superone/shared/environment/draft-rpc'
import { parseRemoteProjectKey, projectBelongsToHost } from '@superone/shared/remote-resource-key'
import {
  isBucketUnreachable,
  projectFocusMatches,
  type MobileEnvironmentBucket,
  type MobileEnvironmentProject,
} from './multi-device-state'
import { projectFolderMark, sessionNeedsInput, type SidebarIconMark, type WorkspaceActivity } from './session-activity-state'
import { listActivityPaths, type SessionListRow } from './session-list-state'

export type SidebarFocus =
  | { kind: 'environment'; environmentId: string }
  | { kind: 'project'; folderPath: string; environmentId: string | null; projectKey?: string }
  | { kind: 'session'; folderPath: string; sessionId: string; environmentId: string | null; projectKey?: string }

export interface SidebarFocusCrumb {
  id: 'root' | 'environment' | 'project' | 'session'
  label: string
  target: SidebarFocus | null
  current: boolean
}

export interface SidebarFocusDraftScope {
  environmentIds: string[]
  connectionIds: string[]
  projectKey?: string
  projectKeys?: string[]
  offlineConnectionIds: string[]
}

export interface EnvironmentSummaryCounts {
  total: number
  online: number
  offline: number
}

function environmentOf(target: SidebarFocus | null): string | null {
  if (!target) return null
  return target.environmentId
}

export function focusEnvironment(environmentId: string): SidebarFocus {
  return { kind: 'environment', environmentId }
}

export function focusProject(
  current: SidebarFocus | null,
  folderPath: string,
  environmentId?: string | null,
  projectKey?: string,
): SidebarFocus {
  const resolved = environmentId !== undefined ? environmentId : environmentOf(current)
  return {
    kind: 'project',
    folderPath,
    environmentId: resolved,
    ...(projectKey ? { projectKey } : {}),
  }
}

export function focusSession(
  current: SidebarFocus | null,
  folderPath: string,
  sessionId: string,
  environmentId?: string | null,
  projectKey?: string,
): SidebarFocus {
  const resolved = environmentId !== undefined ? environmentId : environmentOf(current)
  return {
    kind: 'session',
    folderPath,
    sessionId,
    environmentId: resolved,
    ...(projectKey ? { projectKey } : {}),
  }
}

export function focusBack(current: SidebarFocus | null): SidebarFocus | null {
  if (!current || current.kind === 'environment') return null
  if (current.kind === 'session') {
    return {
      kind: 'project',
      folderPath: current.folderPath,
      environmentId: current.environmentId,
      ...(current.projectKey ? { projectKey: current.projectKey } : {}),
    }
  }
  return current.environmentId ? { kind: 'environment', environmentId: current.environmentId } : null
}

export function focusContextKey(focus: SidebarFocus | null): string | null {
  if (!focus || focus.kind === 'session') return null
  if (focus.kind === 'project') return `project:${focus.projectKey ?? focus.folderPath}`
  return `environment:${focus.environmentId}`
}

export function isFocusTargetEqual(a: SidebarFocus | null, b: SidebarFocus | null): boolean {
  if (a === b) return true
  if (!a || !b || a.kind !== b.kind) return false
  if (a.kind === 'environment' && b.kind === 'environment') return a.environmentId === b.environmentId
  if (a.kind === 'project' && b.kind === 'project') {
    return a.folderPath === b.folderPath
      && a.environmentId === b.environmentId
      && (a.projectKey ?? null) === (b.projectKey ?? null)
  }
  if (a.kind === 'session' && b.kind === 'session') {
    return a.folderPath === b.folderPath
      && a.sessionId === b.sessionId
      && a.environmentId === b.environmentId
      && (a.projectKey ?? null) === (b.projectKey ?? null)
  }
  return false
}

export function sidebarFocusCrumbs(
  focus: SidebarFocus,
  labels: {
    root: string
    environment?: string | null
    project?: string | null
    session?: string | null
  },
): SidebarFocusCrumb[] {
  const crumbs: SidebarFocusCrumb[] = [
    { id: 'root', label: labels.root, target: null, current: false },
  ]
  if (focus.environmentId) {
    crumbs.push({
      id: 'environment',
      label: labels.environment || focus.environmentId,
      target: { kind: 'environment', environmentId: focus.environmentId },
      current: false,
    })
  }
  if (focus.kind === 'project' || focus.kind === 'session') {
    crumbs.push({
      id: 'project',
      label: labels.project || focus.folderPath,
      target: {
        kind: 'project',
        folderPath: focus.folderPath,
        environmentId: focus.environmentId,
        ...(focus.projectKey ? { projectKey: focus.projectKey } : {}),
      },
      current: false,
    })
  }
  if (focus.kind === 'session') {
    crumbs.push({
      id: 'session',
      label: labels.session || focus.sessionId,
      target: focus,
      current: false,
    })
  }
  const last = crumbs[crumbs.length - 1]
  if (last) last.current = true
  return crumbs
}

export function sidebarFocusAncestorCrumbs(crumbs: readonly SidebarFocusCrumb[]): SidebarFocusCrumb[] {
  return [
    ...crumbs.filter((crumb) => !crumb.current && crumb.id !== 'root').reverse(),
    ...crumbs.filter((crumb) => !crumb.current && crumb.id === 'root'),
  ]
}

function focusProjectMatchesForTarget(
  focus: Extract<SidebarFocus, { kind: 'project' }>,
  environments: readonly MobileEnvironmentBucket[],
): MobileEnvironmentProject[] {
  const key = focus.projectKey ?? focus.folderPath
  const byKey = projectFocusMatches(environments, key)
  if (byKey.length > 0) return byKey
  for (const bucket of environments) {
    if (focus.environmentId && bucket.environmentId !== focus.environmentId) continue
    const match = bucket.projects.find((item) => item.project.path === focus.folderPath || item.key === key)
    if (match) return projectFocusMatches(environments, match)
  }
  return []
}

function isBucketOffline(bucket: Pick<MobileEnvironmentBucket, 'connection' | 'projectsStatus' | 'projectsError'>): boolean {
  return bucket.connection === 'offline' || isBucketUnreachable(bucket)
}

export function pinnedSessionsForFocus(
  sessions: readonly SessionListRow[],
  focus: SidebarFocus,
  environments: readonly MobileEnvironmentBucket[],
  environmentIdOfSession?: (session: SessionListRow) => string | null,
): SessionListRow[] {
  if (focus.kind === 'session') return []
  if (focus.kind === 'project') {
    const matches = focusProjectMatchesForTarget(focus, environments)
    if (matches.length > 0) {
      const matchedKeys = new Set(matches.map((item) => item.key))
      const matchedByEnv = new Map<string, Set<string>>()
      for (const item of matches) {
        const set = matchedByEnv.get(item.environmentId) ?? new Set<string>()
        set.add(item.project.path)
        set.add(item.key)
        matchedByEnv.set(item.environmentId, set)
      }
      return sessions.filter((session) => {
        const path = session.projectPath
        if (!path) return false
        const envId = environmentIdOfSession?.(session) ?? null
        if (envId) return matchedByEnv.get(envId)?.has(path) ?? false
        if (matchedKeys.has(path)) return true
        return matches.some((item) => item.isLocalHost && item.project.path === path)
      })
    }
    const targetPaths = new Set([focus.folderPath, ...(focus.projectKey ? [focus.projectKey] : [])])
    return sessions.filter((session) => Boolean(session.projectPath && targetPaths.has(session.projectPath)))
  }
  const bucket = environments.find((item) => item.environmentId === focus.environmentId)
  if (!bucket) return []
  const bucketPaths = new Set(bucket.projects.flatMap((item) => [item.key, item.project.path]))
  return sessions.filter((session) => {
    const envId = environmentIdOfSession?.(session) ?? null
    if (envId) return envId === bucket.environmentId
    if (!session.projectPath) return false
    if (parseRemoteProjectKey(session.projectPath)) {
      return projectBelongsToHost(session.projectPath, bucket.connectionId)
    }
    return bucket.isLocalHost || bucketPaths.has(session.projectPath)
  })
}

export function draftScopeForFocus(
  focus: SidebarFocus,
  environments: readonly MobileEnvironmentBucket[],
): SidebarFocusDraftScope | null {
  if (focus.kind === 'session') return null
  if (focus.kind === 'project') {
    const matches = focusProjectMatchesForTarget(focus, environments)
    if (matches.length > 1) {
      const projectKeys = matches.map((item) => item.key)
      const connectionIds = [...new Set(matches.map((item) => item.connectionId))]
      const environmentIds = [...new Set(matches.map((item) => item.environmentId))]
      const offlineConnectionIds = environments
        .filter((item) => connectionIds.includes(item.connectionId) && isBucketOffline(item))
        .map((item) => item.connectionId)
      return { environmentIds, connectionIds, projectKeys, offlineConnectionIds }
    }
    const single = matches[0]
    const projectKey = single?.key ?? focus.projectKey ?? focus.folderPath
    const remote = parseRemoteProjectKey(projectKey)
    const bucket = single
      ? environments.find((item) => item.environmentId === single.environmentId)
      : environments.find((item) =>
          (focus.environmentId && item.environmentId === focus.environmentId)
          || (remote && item.connectionId === remote.connectionId),
        )
    const connectionId = bucket?.connectionId ?? remote?.connectionId ?? 'local'
    const environmentIds = bucket ? [bucket.environmentId] : focus.environmentId ? [focus.environmentId] : []
    const offlineConnectionIds = bucket && isBucketOffline(bucket) ? [connectionId] : []
    return {
      environmentIds,
      connectionIds: [connectionId],
      projectKey,
      offlineConnectionIds,
    }
  }
  const bucket = environments.find((item) => item.environmentId === focus.environmentId)
  if (!bucket) return { environmentIds: [], connectionIds: [], offlineConnectionIds: [] }
  return {
    environmentIds: [bucket.environmentId],
    connectionIds: [bucket.connectionId],
    offlineConnectionIds: isBucketOffline(bucket) ? [bucket.connectionId] : [],
  }
}

export function draftsForFocus(
  drafts: readonly DraftListEntry[],
  focus: SidebarFocus,
  environments: readonly MobileEnvironmentBucket[],
): DraftListEntry[] {
  if (focus.kind === 'session') return []
  const scope = draftScopeForFocus(focus, environments)
  if (!scope) return []
  const envSet = new Set(scope.environmentIds)
  const connSet = new Set(scope.connectionIds)
  if (focus.kind === 'environment') {
    const bucket = environments.find((item) => item.environmentId === focus.environmentId)
    if (!bucket) return []
    return drafts.filter((draft) => {
      const draftEnvId = draft.settings?.environmentId
      if (draftEnvId) return envSet.has(draftEnvId)
      if (draft.projectPath && parseRemoteProjectKey(draft.projectPath)) {
        return projectBelongsToHost(draft.projectPath, bucket.connectionId)
      }
      return bucket.isLocalHost
    })
  }
  const matches = focusProjectMatchesForTarget(focus, environments)
  const allowedKeys = new Set<string>(scope.projectKeys ?? (scope.projectKey ? [scope.projectKey] : []))
  allowedKeys.add(focus.folderPath)
  const allowedHostPaths = new Set<string>([
    focus.folderPath,
    ...matches.map((item) => item.project.path),
  ])
  return drafts.filter((draft) => {
    const path = draft.projectPath
    if (!path) return false
    const draftEnvId = draft.settings?.environmentId
    if (draftEnvId && envSet.size > 0 && !envSet.has(draftEnvId)) return false
    if (allowedKeys.has(path)) return true
    const remote = parseRemoteProjectKey(path)
    if (remote) return connSet.has(remote.connectionId) && allowedHostPaths.has(remote.path)
    return allowedHostPaths.has(path)
  })
}

export function projectHasInputAttention(
  project: Pick<MobileEnvironmentProject, 'key' | 'isLocalHost' | 'project'>,
  inputPathSet?: ReadonlySet<string>,
): boolean {
  if (!inputPathSet || inputPathSet.size === 0) return false
  if (inputPathSet.has(project.key)) return true
  if (project.isLocalHost && inputPathSet.has(project.project.path)) return true
  return false
}

export function environmentInputAttentionCount(
  bucket: Pick<MobileEnvironmentBucket, 'projects'>,
  inputPathSet?: ReadonlySet<string>,
): number {
  if (!inputPathSet || inputPathSet.size === 0) return 0
  let count = 0
  for (const project of bucket.projects) {
    if (projectHasInputAttention(project, inputPathSet)) count += 1
  }
  return count
}

export function environmentFolderMark(
  bucket: Pick<MobileEnvironmentBucket, 'projects'>,
  activity: WorkspaceActivity,
  inputPathSet?: ReadonlySet<string>,
  rowsForKey?: (key: string) => readonly SessionListRow[] | undefined,
): SidebarIconMark | null {
  let running = false
  for (const project of bucket.projects) {
    if (projectHasInputAttention(project, inputPathSet)) return 'attention'
    const paths = listActivityPaths(
      project.key,
      project.project.path,
      project.isLocalHost ? undefined : project.environmentId,
    )
    const mark = projectFolderMark(activity, paths, rowsForKey?.(project.key))
    if (mark === 'attention') return 'attention'
    if (mark === 'running') running = true
  }
  return running ? 'running' : null
}

export function inputPathsFromActivity(activity: WorkspaceActivity): ReadonlySet<string> {
  const paths = new Set<string>()
  for (const session of Object.values(activity)) {
    if (sessionNeedsInput(session) && session.projectPath) {
      paths.add(session.projectPath)
    }
  }
  return paths
}

export function isEnvironmentBucketOffline(
  bucket: Pick<MobileEnvironmentBucket, 'connection' | 'projectsStatus' | 'projectsError'> | undefined | null,
): boolean {
  return Boolean(bucket && (bucket.connection === 'offline' || isBucketUnreachable(bucket)))
}

export function projectBasename(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() ?? path
}

export function resolveFocusedProjectCheckouts(
  target: Extract<SidebarFocus, { kind: 'project' | 'session' }>,
  environments: readonly MobileEnvironmentBucket[],
  targetProjectKey?: string | null,
): MobileEnvironmentProject[] {
  const key = targetProjectKey ?? target.projectKey ?? target.folderPath
  const direct = projectFocusMatches(environments, key)
  if (direct.length > 0) return direct
  for (const env of environments) {
    if (target.environmentId && env.environmentId !== target.environmentId) continue
    const found = env.projects.find((item) => item.project.path === target.folderPath || item.key === key)
    if (found) return projectFocusMatches(environments, found)
  }
  return []
}

export function groupCheckoutsByEnvironment(
  checkouts: readonly MobileEnvironmentProject[],
  environments: readonly MobileEnvironmentBucket[],
): Array<{ bucket?: MobileEnvironmentBucket; checkouts: MobileEnvironmentProject[] }> {
  const byEnv = new Map<string, { bucket?: MobileEnvironmentBucket; checkouts: MobileEnvironmentProject[] }>()
  for (const checkout of checkouts) {
    const existing = byEnv.get(checkout.environmentId)
    if (existing) existing.checkouts.push(checkout)
    else {
      byEnv.set(checkout.environmentId, {
        bucket: environments.find((env) => env.environmentId === checkout.environmentId),
        checkouts: [checkout],
      })
    }
  }
  return [...byEnv.values()]
}

export function summarizeEnvironmentCounts(
  buckets: readonly MobileEnvironmentBucket[],
): EnvironmentSummaryCounts {
  let online = 0
  let offline = 0
  for (const bucket of buckets) {
    if (isBucketOffline(bucket)) offline += 1
    else online += 1
  }
  return { total: buckets.length, online, offline }
}

/** A drag that starts this close to the panel's left edge goes back even over a row. */
const SWIPE_BACK_EDGE_WIDTH = 24
const SWIPE_BACK_DISTANCE = 56

/**
 * Whether a drag on the focus view is the swipe that goes up one level.
 * Only rightward: leftward stays the drawer's close. Rows answer first in the
 * bubble phase, since their own rightward drag reveals Settle, Pin and
 * Delete, so over a row only a drag from the left edge (claimed in the capture
 * phase, the way the iOS back gesture works) goes back. With a row open the
 * drag is for that row.
 */
export function claimsSwipeBack(drag: {
  dx: number
  dy: number
  /** Where the touch started, from the panel's left edge. */
  startX: number
  rowRevealed: boolean
  phase: 'capture' | 'bubble'
}): boolean {
  if (drag.rowRevealed || drag.dx <= 8 || drag.dx <= Math.abs(drag.dy) * 1.5) return false
  return drag.phase === 'bubble' || drag.startX <= SWIPE_BACK_EDGE_WIDTH
}

/** A released drag goes back once it travelled far enough or was flicked. */
export function commitsSwipeBack(release: { dx: number; vx: number }): boolean {
  return release.dx >= SWIPE_BACK_DISTANCE || release.vx >= 0.5
}
