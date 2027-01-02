import type { HarnessId } from '@superone/shared/agent-types'
import { sessionIsLive, sessionNeedsInput } from './session-activity-state'
import { isListedSession } from '@superone/shared/session-list-visibility'

/** One row of a remote project's session list, as `list_sessions` returns it. */
export type SessionListRow = {
  sessionId: string
  title: string
  lastActiveAt?: string
  provider?: HarnessId
  acpAgentId?: string | null
  messageCount?: number
  gitBranch?: string
  selectedModel?: string | null
  isUnseen?: boolean
  pendingCount?: number
  status?: string
  /** From live activity, never from `list_sessions`: a voice call keeps the row live. */
  realtimeActive?: boolean
  tags?: string[]
  /** Collaboration parent (`session_collab_start` spawn); groups the row on desktop. */
  parentSessionId?: string | null
  continuedFrom?: string | null
  isPinned?: boolean
  /** System row a node lists alongside the user's; never shown in a project list. */
  isHidden?: boolean
  /** Finished. Leaves the active list and sits in that project's Settled group. */
  isSettled?: boolean
  /** Started by an automation; the idle icon shows it, as on desktop. */
  isAutomation?: boolean
  /** Epoch ms for an armed scheduled send; absent on older hosts. */
  scheduledSendAt?: number | null
  /** Set only by the cross-project lists (pinned, search), which span projects. */
  projectPath?: string
  projectName?: string
}

function isoTimestamp(value: unknown): string | undefined {
  if (typeof value === 'string' && value) return value
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString()
  return undefined
}

/**
 * A row in any host's list shape (a desktop's `sessionList.*`, a node's
 * `session.list`) as the phone keeps it.
 */
export function normalizeSessionListRow(raw: Record<string, unknown>): SessionListRow {
  const provider = (typeof raw.provider === 'string' && raw.provider
    ? raw.provider
    : typeof raw.harnessId === 'string' && raw.harnessId
      ? raw.harnessId
      : undefined) as HarnessId | undefined
  const lastActiveAt = isoTimestamp(raw.lastActiveAt ?? raw.updatedAt ?? raw.createdAt)
  return {
    sessionId: String(raw.sessionId ?? ''),
    title: typeof raw.title === 'string' ? raw.title : '',
    ...(lastActiveAt ? { lastActiveAt } : {}),
    ...(provider ? { provider } : {}),
    ...(raw.acpAgentId !== undefined ? { acpAgentId: (raw.acpAgentId as string | null) } : {}),
    ...(typeof raw.messageCount === 'number' ? { messageCount: raw.messageCount } : {}),
    ...(typeof raw.gitBranch === 'string' ? { gitBranch: raw.gitBranch } : {}),
    ...(raw.selectedModel !== undefined ? { selectedModel: (raw.selectedModel as string | null) } : {}),
    ...(typeof raw.isUnseen === 'boolean'
      ? { isUnseen: raw.isUnseen }
      : typeof raw.unread === 'boolean'
        ? { isUnseen: raw.unread }
        : {}),
    ...(typeof raw.pendingCount === 'number' ? { pendingCount: raw.pendingCount } : {}),
    ...(typeof raw.status === 'string' ? { status: raw.status } : {}),
    ...(Array.isArray(raw.tags) ? { tags: raw.tags.filter((tag): tag is string => typeof tag === 'string') } : {}),
    ...(raw.parentSessionId !== undefined ? { parentSessionId: (raw.parentSessionId as string | null) } : {}),
    ...(raw.continuedFrom !== undefined ? { continuedFrom: (raw.continuedFrom as string | null) } : {}),
    ...(typeof raw.isPinned === 'boolean' ? { isPinned: raw.isPinned } : {}),
    ...(typeof raw.isHidden === 'boolean' ? { isHidden: raw.isHidden } : {}),
    ...(typeof raw.isSettled === 'boolean' ? { isSettled: raw.isSettled } : {}),
    ...(typeof raw.isAutomation === 'boolean' ? { isAutomation: raw.isAutomation } : {}),
    ...(raw.scheduledSendAt !== undefined ? { scheduledSendAt: (raw.scheduledSendAt as number | null) } : {}),
    ...(typeof raw.projectPath === 'string' && raw.projectPath ? { projectPath: raw.projectPath } : {}),
    ...(typeof raw.projectName === 'string' && raw.projectName ? { projectName: raw.projectName } : {}),
  }
}

export type SessionListGroup = { parent: SessionListRow; children: SessionListRow[] }

/** A parent row, or one of its collaboration children, in render order. */
export type SessionListItem = {
  session: SessionListRow
  /** Rendered indented under its parent. */
  child: boolean
  hasChildren: boolean
  collapsed: boolean
}

/**
 * Mirrors the desktop sidebar's `groupSidebarSessions`. A child whose parent is
 * outside the loaded window stays a root, so paging never drops a session.
 *
 * Pinning does not reorder here, matching desktop: a pin surfaces the session in
 * the drawer's cross-project Pinned section, and an expanded project keeps the
 * host's recency order so expanding never reshuffles rows under the finger.
 */
export function groupSessionRows(rows: SessionListRow[]): SessionListGroup[] {
  const ids = new Set(rows.map((row) => row.sessionId))
  const children = new Map<string, SessionListRow[]>()
  for (const row of rows) {
    if (!row.parentSessionId || !ids.has(row.parentSessionId)) continue
    children.set(row.parentSessionId, [...(children.get(row.parentSessionId) ?? []), row])
  }
  return rows
    .filter((row) => !row.parentSessionId || !ids.has(row.parentSessionId))
    .map((parent) => ({ parent, children: children.get(parent.sessionId) ?? [] }))
}


/**
 * Flattens groups for a flat list. Collapsed groups still show the session the
 * user is currently in, plus live / unseen / pending children. A collapsed
 * project drops the session on screen: the user put the project away.
 */
export function flattenSessionGroups(
  rows: SessionListRow[],
  expandedIds: ReadonlySet<string>,
  activeSessionId?: string | null,
  /**
   * `0` is a collapsed project: only live, unseen, and pending sessions stay
   * visible, matching desktop. Unbounded when omitted — the
   * expanded list scrolls every loaded row.
   */
  groupLimit?: number,
): SessionListItem[] {
  const items: SessionListItem[] = []
  for (const { parent, children } of visibleSessionGroups(groupSessionRows(rows), groupLimit, activeSessionId)) {
    const hasChildren = children.length > 0
    const collapsed = hasChildren && !expandedIds.has(parent.sessionId)
    items.push({ session: parent, child: false, hasChildren, collapsed })
    const visible = collapsed
      ? children.filter(sessionNeedsInput)
      : children
    for (const child of visible) {
      items.push({ session: child, child: true, hasChildren: false, collapsed: false })
    }
  }
  return items
}

const groupIsLive = (group: SessionListGroup) =>
  sessionIsLive(group.parent) || group.children.some(sessionIsLive)

/**
 * Desktop partitions first: live, unseen, and pending work stays at the top of
 * the project, and a collapsed project still shows those groups. Next come
 * parents with an armed scheduled send, soonest first, so a queued message
 * stays ahead of ordinary rows. The session the user is in is appended,
 * not promoted, so switching never reshuffles the list.
 */
export function partitionSessionGroups(groups: SessionListGroup[]): {
  attention: SessionListGroup[]
  scheduled: SessionListGroup[]
  normal: SessionListGroup[]
} {
  const attention: SessionListGroup[] = []
  const scheduled: SessionListGroup[] = []
  const normal: SessionListGroup[] = []
  for (const group of groups) {
    if (groupIsLive(group)) attention.push(group)
    else if (group.parent.scheduledSendAt != null) scheduled.push(group)
    else normal.push(group)
  }
  // Stable: equal send times keep the host's recency order.
  scheduled.sort((a, b) => a.parent.scheduledSendAt! - b.parent.scheduledSendAt!)
  return { attention, scheduled, normal }
}

/**
 * Attention and scheduled groups, then normal ones up to `limit`, plus the
 * group holding the session the user is in. `limit === 0` is a collapsed
 * project, which keeps only attention — scheduled work is not live yet, and
 * the session on screen goes away with the project.
 */
export function visibleSessionGroups(
  groups: SessionListGroup[],
  limit?: number,
  activeSessionId?: string | null,
): SessionListGroup[] {
  const { attention, scheduled, normal } = partitionSessionGroups(groups)
  if (limit === 0) {
    return attention.filter((group) => sessionNeedsInput(group.parent) || group.children.some(sessionNeedsInput))
  }
  const required = [...attention, ...scheduled]
  const visible = limit == null
      ? [...required, ...normal]
      : [...required, ...normal.slice(0, Math.max(0, limit - required.length))]
  return appendActiveGroup(visible, groups, activeSessionId)
}

function appendActiveGroup(
  visible: SessionListGroup[],
  groups: SessionListGroup[],
  activeSessionId?: string | null,
): SessionListGroup[] {
  if (!activeSessionId) return visible
  const shown = new Set(visible.map((group) => group.parent.sessionId))
  return [...visible, ...groups.filter((group) => !shown.has(group.parent.sessionId) && holdsSession(group, activeSessionId))]
}

const holdsSession = (group: SessionListGroup, sessionId: string) =>
  group.parent.sessionId === sessionId || group.children.some((child) => child.sessionId === sessionId)

/**
 * The activity `projectPath`s that belong to one listed project: its list key,
 * plus the bare path when a host-less list keys it differently.
 */
export function listActivityPaths(key: string, projectPath: string, environmentId?: string | null): string[] {
  return !environmentId && key !== projectPath ? [key, projectPath] : [key]
}

/**
 * Overlay live activity onto listed rows, and insert a live/unseen/pending
 * session the host has not paged in yet so the sidebar can still name it. An
 * inserted collaboration child keeps its parent, so it nests rather than
 * rendering beside the parent it belongs to.
 *
 * Activity is keyed by session id alone and arrives from every host the phone
 * hears, so only an entry for this project (`projectPaths`) touches its rows.
 */
export function mergeActivityIntoRows(
  rows: SessionListRow[],
  activity: Readonly<Record<string, {
    sessionId: string
    projectPath: string
    status: string
    provider?: SessionListRow['provider']
    acpAgentId?: string | null
    title?: string | null
    pendingCount: number
    isUnseen?: boolean
    realtimeActive?: boolean
    parentSessionId?: string | null
  }>>,
  projectPaths?: readonly string[] | null,
): SessionListRow[] {
  const inProject = (path: string) => !projectPaths || projectPaths.includes(path)
  const merged = rows.map((row) => {
    const extra = activity[row.sessionId]
    if (!extra || !inProject(extra.projectPath)) return row
    return {
      ...row,
      pendingCount: extra.pendingCount,
      isUnseen: extra.isUnseen,
      status: extra.status,
      realtimeActive: extra.realtimeActive,
      ...(extra.title ? { title: extra.title } : {}),
      ...(extra.provider ? { provider: extra.provider } : {}),
      ...(extra.acpAgentId !== undefined ? { acpAgentId: extra.acpAgentId } : {}),
    }
  })
  const known = new Set(merged.map((row) => row.sessionId))
  const extras: SessionListRow[] = []
  for (const session of Object.values(activity)) {
    if (!inProject(session.projectPath)) continue
    if (known.has(session.sessionId)) continue
    if (!sessionIsLive(session)) continue
    extras.push({
      sessionId: session.sessionId,
      title: session.title || '',
      provider: session.provider,
      acpAgentId: session.acpAgentId,
      pendingCount: session.pendingCount,
      isUnseen: session.isUnseen,
      status: session.status,
      realtimeActive: session.realtimeActive,
      parentSessionId: session.parentSessionId ?? null,
      projectPath: session.projectPath,
    })
  }
  return extras.length ? [...extras, ...merged] : merged
}

/** One row a host changed: its new state, or its removal from the project's list. */
export type SessionListDelta = { upsert: SessionListRow } | { remove: string }

/** A host's `session_list_changed`: a delta patches the cached list; without one the list is re-read. */
export type SessionListChange = { projectPath: string; environmentId?: string; delta?: SessionListDelta }

/**
 * The session list changes in a batch, in order. Reading the raw batch rather
 * than a typed event: this runs before the batch reaches `ChatRuntime`, which
 * is the only way the drawer stays current while no session is open at all.
 */
export function sessionListChanges(events: unknown[]): SessionListChange[] {
  const changes: SessionListChange[] = []
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const frame = event as { type?: unknown; projectPath?: unknown; environmentId?: unknown; upsert?: unknown; remove?: unknown }
    if (frame.type !== 'session_list_changed' || typeof frame.projectPath !== 'string') continue
    const upsert = frame.upsert && typeof frame.upsert === 'object' ? normalizeSessionListRow(frame.upsert as Record<string, unknown>) : null
    const delta: SessionListDelta | null = upsert?.sessionId ? { upsert }
      : typeof frame.remove === 'string' && frame.remove ? { remove: frame.remove } : null
    changes.push({
      projectPath: frame.projectPath,
      ...(typeof frame.environmentId === 'string' ? { environmentId: frame.environmentId } : {}),
      ...(delta ? { delta } : {}),
    })
  }
  return changes
}

const activeAt = (row: SessionListRow) => {
  const at = row.lastActiveAt ? Date.parse(row.lastActiveAt) : Number.NaN
  return Number.isFinite(at) ? at : 0
}

/**
 * A project page's order: groups by their latest row, a parent ahead of its
 * children, then each row by its own activity — the desktop's
 * `listSessionsForProjectId`. Ties keep their current order.
 */
export function sortSessionRows(rows: SessionListRow[]): SessionListRow[] {
  const ids = new Set(rows.map((row) => row.sessionId))
  const rootOf = (row: SessionListRow) => row.parentSessionId && ids.has(row.parentSessionId) ? row.parentSessionId : row.sessionId
  const groups = new Map<string, { at: number; first: number }>()
  rows.forEach((row, index) => {
    const root = rootOf(row)
    const group = groups.get(root)
    groups.set(root, { at: Math.max(group?.at ?? 0, activeAt(row)), first: Math.min(group?.first ?? index, index) })
  })
  return rows
    .map((row, index) => ({ row, index, root: rootOf(row) }))
    .sort((a, b) => {
      const left = groups.get(a.root)!
      const right = groups.get(b.root)!
      return right.at - left.at || left.first - right.first
        || Number(a.root !== a.row.sessionId) - Number(b.root !== b.row.sessionId)
        || activeAt(b.row) - activeAt(a.row) || a.index - b.index
    })
    .map(({ row }) => row)
}

/**
 * Patch one host change into a loaded list. A row outside the loaded window
 * joins only when it sorts inside it; paging reaches the rest. `total` counts
 * listed rows, as host pages do: a row that becomes settled or hidden stays
 * held until the next read but leaves the count. An inserted row counts: if it
 * was already further down the host's list, the next page comes back short
 * and settles the count.
 */
export function applySessionListDelta<T extends { rows: SessionListRow[]; total: number }>(list: T, delta: SessionListDelta): T {
  if ('remove' in delta) {
    const removed = list.rows.find((row) => row.sessionId === delta.remove)
    if (!removed) return list
    const rows = list.rows.filter((row) => row !== removed)
    return { ...list, rows, total: isListedSession(removed) ? Math.max(rows.filter(isListedSession).length, list.total - 1) : list.total }
  }
  const { upsert } = delta
  const held = list.rows.find((row) => row.sessionId === upsert.sessionId)
  if (!held && !isListedSession(upsert)) return list
  const rows = sortSessionRows([...list.rows.filter((row) => row !== held), upsert])
  if (!held && list.rows.filter(isListedSession).length < list.total && rows.at(-1)?.sessionId === upsert.sessionId) return list
  return { ...list, rows, total: list.total + Number(isListedSession(upsert)) - Number(!!held && isListedSession(held)) }
}

/** Whether the host reported its project list as changed in this batch. */
export function projectListChanged(events: unknown[]): boolean {
  return hasEventOfType(events, 'project_list_changed')
}

/** Whether a machine the host reaches came up or went away in this batch. */
export function environmentListChanged(events: unknown[]): boolean {
  return hasEventOfType(events, 'environment_list_changed')
}

function hasEventOfType(events: unknown[], type: string): boolean {
  return events.some(event => !!event && typeof event === 'object' && (event as { type?: unknown }).type === type)
}
