import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { EMPTY_DEVICE_LIST_LAYOUT, type DeviceListLayout } from './device-list-room'
import { environmentProjectKey } from './multi-device-state'
import type { PersistedWorkspace } from './persisted-workspace'
import { applySessionListDelta, type SessionListDelta, type SessionListRow } from './session-list-state'
import type { SidebarFocus } from './sidebar-focus-state'

export type CachedSessionList = {
  rows: SessionListRow[]
  total: number
  revision: number
}

export type CachedPinnedList = {
  rows: SessionListRow[]
  revision: number
}

export function resolveWorkspaceCacheKey(path: string, scope?: string | null): string {
  if (!scope || scope === 'local') return path
  if (parseRemoteProjectKey(path)) return path
  return environmentProjectKey(scope, path, false)
}

export class WorkspaceListCache {
  private readonly lists = new Map<string, CachedSessionList>()
  private readonly invalidations = new Map<string, number>()
  private readonly settledInvalidations = new Map<string, number>()
  private readonly deltaCounts = new Map<string, number>()
  private readonly deltaListeners = new Map<string, Set<(delta: SessionListDelta) => void>>()
  private everyList = 0
  private pinnedRows: CachedPinnedList | null = null
  private readonly environmentPinned = new Map<string, CachedPinnedList>()
  get pinned() { return this.pinnedRows }
  set pinned(value: CachedPinnedList | null) {
    this.pinnedRows = value
    this.persistence?.set('pinned', value ? { rows: value.rows.slice(0, 30), revision: -1 } : null)
  }
  pinnedRevision = 0
  pinnedCollapsed = false
  draftsCollapsed = false
  expandedPaths: ReadonlySet<string> = new Set()
  settledOpenPaths: ReadonlySet<string> = new Set()
  collapsedEnvironmentIds: ReadonlySet<string> = new Set()
  offlineEnvironmentsCollapsed = true
  focusTarget: SidebarFocus | null = null
  /** Last measured device list sizes, so a remounted drawer opens at them instead of the cap. */
  deviceListLayout: DeviceListLayout = EMPTY_DEVICE_LIST_LAYOUT
  private readonly settledLists = new Map<string, CachedSessionList>()

  /** Records the panel's folds and measured sizes so the next mount restores them. */
  rememberFolds(folds: Partial<Pick<WorkspaceListCache, 'pinnedCollapsed' | 'draftsCollapsed' | 'expandedPaths' | 'settledOpenPaths' | 'collapsedEnvironmentIds' | 'offlineEnvironmentsCollapsed' | 'focusTarget' | 'deviceListLayout'>>) {
    Object.assign(this, folds)
  }

  constructor(readonly persistence?: PersistedWorkspace) {
    const saved = persistence?.get<{ rows?: SessionListRow[] }>('pinned')
    if (Array.isArray(saved?.rows)) this.pinnedRows = { rows: validRows(saved.rows), revision: -1 }
  }

  get(path: string, scope?: string | null): CachedSessionList | undefined {
    const key = resolveWorkspaceCacheKey(path, scope)
    if (!this.lists.has(key)) {
      const cached = this.persistence?.get<CachedSessionList>(`sessions:${key}`)
      if (cached && Array.isArray(cached.rows) && Number.isFinite(cached.total)) {
        this.lists.set(key, { ...cached, rows: validRows(cached.rows), revision: -1 })
      }
    }
    return this.lists.get(key)
  }

  store(path: string, list: CachedSessionList, scope?: string | null): void {
    const key = resolveWorkspaceCacheKey(path, scope)
    this.lists.set(key, list)
    this.persistence?.set(`sessions:${key}`, { ...list, rows: list.rows.slice(0, 30), revision: -1 })
  }

  getSettled(path: string, scope?: string | null): CachedSessionList | undefined {
    return this.settledLists.get(resolveWorkspaceCacheKey(path, scope))
  }

  storeSettled(path: string, list: CachedSessionList, scope?: string | null): void {
    this.settledLists.set(resolveWorkspaceCacheKey(path, scope), list)
  }

  getEnvironmentPinned(environmentId: string): CachedPinnedList | undefined {
    return this.environmentPinned.get(environmentId)
  }

  storeEnvironmentPinned(environmentId: string, value: CachedPinnedList): void {
    this.environmentPinned.set(environmentId, value)
  }

  revisionOf(path: string, scope?: string | null): number {
    const key = resolveWorkspaceCacheKey(path, scope)
    return this.everyList + (this.invalidations.get(key) ?? 0)
  }

  /** The Settled group re-reads on every list invalidation, and on a delta that can move a row in or out of it. */
  settledRevisionOf(path: string, scope?: string | null): number {
    return this.revisionOf(path, scope) + (this.settledInvalidations.get(resolveWorkspaceCacheKey(path, scope)) ?? 0)
  }

  /** Counts deltas per list, so a read in flight while one lands knows it came back stale. */
  deltaCount(path: string, scope?: string | null): number {
    return this.deltaCounts.get(resolveWorkspaceCacheKey(path, scope)) ?? 0
  }

  /** A mounted list applies each delta to the rows it holds; the cache applies it to the stored copy. */
  onDelta(path: string, listener: (delta: SessionListDelta) => void, scope?: string | null): () => void {
    const key = resolveWorkspaceCacheKey(path, scope)
    const listeners = this.deltaListeners.get(key) ?? new Set()
    this.deltaListeners.set(key, listeners.add(listener))
    return () => { listeners.delete(listener) }
  }

  /**
   * One host-pushed row change. Patches the stored list in place, without a
   * re-read: the list's revision stays put. Pinned and Settled re-read only
   * when the row can be in them.
   */
  applyDelta(path: string, delta: SessionListDelta, scope?: string | null): void {
    const key = resolveWorkspaceCacheKey(path, scope)
    const stored = this.get(key)
    if (stored) {
      const next = applySessionListDelta(stored, delta)
      if (next !== stored) this.store(key, next)
    }
    this.deltaCounts.set(key, (this.deltaCounts.get(key) ?? 0) + 1)
    const sessionId = 'remove' in delta ? delta.remove : delta.upsert.sessionId
    const pinned = [this.pinnedRows, ...this.environmentPinned.values()].some(list => list?.rows.some(row => row.sessionId === sessionId))
    if (pinned || ('upsert' in delta && delta.upsert.isPinned)) this.pinnedRevision++
    const settled = 'remove' in delta || delta.upsert.isSettled || this.settledLists.get(key)?.rows.some(row => row.sessionId === sessionId)
    if (settled) this.settledInvalidations.set(key, (this.settledInvalidations.get(key) ?? 0) + 1)
    for (const listener of [...this.deltaListeners.get(key) ?? []]) listener(delta)
  }

  invalidate(path: string, scope?: string | null): void {
    const key = resolveWorkspaceCacheKey(path, scope)
    this.invalidations.set(key, (this.invalidations.get(key) ?? 0) + 1)
    this.pinnedRevision++
  }

  invalidateEnvironment(scope: string): void {
    const keys = new Set<string>([...this.lists.keys(), ...this.settledLists.keys(), ...this.invalidations.keys()])
    for (const key of keys) {
      const remote = parseRemoteProjectKey(key)
      const matches = scope === 'local' ? remote === null : remote?.connectionId === scope
      if (matches) this.invalidations.set(key, (this.invalidations.get(key) ?? 0) + 1)
    }
    this.pinnedRevision++
  }

  invalidateAll(): void {
    this.everyList++
    this.pinnedRevision++
  }
}

function validRows(rows: SessionListRow[]): SessionListRow[] {
  return rows.filter(row => row && typeof row.sessionId === 'string' && typeof row.title === 'string').slice(0, 30)
}
