import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { EMPTY_DEVICE_LIST_LAYOUT, type DeviceListLayout } from './device-list-room'
import { environmentProjectKey } from './multi-device-state'
import type { PersistedWorkspace } from './persisted-workspace'
import type { SessionListRow } from './session-list-state'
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
