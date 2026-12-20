import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { app, session } from 'electron'
import {
  isStorageApplyAction,
  type StorageActionResult,
  type StorageArchivedProject,
  type StorageInventory,
  type StorageSyncIssues,
  type StorageWorktree,
  type StorageWorktreeRemoval,
} from '@superone/shared/desktop-storage'
import { worktreeGit } from '@superone/runtime/git'
import { getDb } from '../db/database'
import { listHiddenProjects, purgeHiddenProjects } from '../recent-folders'
import { listSessionDeliveries } from '../db/db-session-deliveries'
import { ACTIVE_GRACE_MS, sweepSyncZone } from '../environment/session-zone-reclaim'
import { canonicalClaimPath } from '../environment/sync-zone-paths'
import { OWNER_FILE } from '../environment/zone-owner'
import { gitRun } from '../git/git-run'
import { resolveHarnessHomeRoot } from '../harness/home'
import { busyHarnessInstallIds } from '../harness/service'
import log from '../logger'
import { ADHOC_SESSION_ID, syncZoneRoot } from '../media/media-output-paths'
import { compactDesktopNodeEventLog, readDesktopNodeEventStats } from '../node-host/node-host-controller'
import { readAppSettings } from '../app-settings-service'
import { applyStorageAction } from './storage-actions'
import { isStorageScanCancelled, StorageScanCancelledError } from './storage-fs'
import { type StorageRoots } from './storage-inventory'
import { createCachedScanSlot, type CachedScanRunOptions } from './storage-scan-cache'
import {
  inspectSyncZoneDirInWorker,
  measureDirectoryBytesInWorker,
  measureStorageInventoryInWorker,
  scanSyncZoneInWorker,
} from './storage-scan-client'
import { listBotCheckouts, listManagedWorktrees, removeUnusedWorktrees, type WorktreeStorageContext } from './storage-worktrees'

const STORAGE_CACHE_TTL_MS = 30_000

const inventorySlot = createCachedScanSlot<StorageInventory>(STORAGE_CACHE_TTL_MS)
const worktreesSlot = createCachedScanSlot<StorageWorktree[]>(STORAGE_CACHE_TTL_MS)

export type StorageScanScope = 'inventory' | 'worktrees' | 'all'

function storageRoots(): StorageRoots {
  return {
    userData: app.getPath('userData'),
    logs: app.getPath('logs'),
    harnessHome: resolveHarnessHomeRoot(),
  }
}

function isWithinDir(filePath: string, canonicalDir: string): boolean {
  const target = canonicalClaimPath(filePath)
  return target === canonicalDir || target.startsWith(canonicalDir + sep)
}

export function hasActiveSyncDeliveriesUnder(sessionId: string, dirPath: string): boolean {
  try {
    const dir = canonicalClaimPath(dirPath)
    return listSessionDeliveries(sessionId).some(
      (row) => row.outcome === null && row.gaveUpAt === null && isWithinDir(row.localPath, dir),
    )
  } catch {
    return true
  }
}

export function abandonGivenUpDeliveriesUnder(sessionId: string, dirPath: string): void {
  try {
    const dir = canonicalClaimPath(dirPath)
    const ids = listSessionDeliveries(sessionId)
      .filter((row) => row.outcome === null && row.gaveUpAt !== null && isWithinDir(row.localPath, dir))
      .map((row) => row.deliveryId)
    if (ids.length === 0) return
    const placeholders = ids.map(() => '?').join(', ')
    getDb()
      .prepare(
        `UPDATE session_file_deliveries
         SET outcome = 'abandoned', holder = NULL, epoch = epoch + 1, updated_at = ?
         WHERE delivery_id IN (${placeholders}) AND outcome IS NULL`,
      )
      .run(new Date().toISOString(), ...ids)
  } catch {
    void 0
  }
}

async function computeSyncZoneSummary(
  syncRoot: string,
  signal: AbortSignal,
): Promise<{ reclaimable: Set<string>; syncIssues: StorageSyncIssues }> {
  if (signal.aborted) throw new StorageScanCancelledError()
  const [{ sessionExists }, { listGivenUpDeliveries }, { getEnvironmentHost }] = await Promise.all([
    import('../db/db-sessions'),
    import('../db/db-session-deliveries'),
    import('../environment/environment-host'),
  ])
  if (signal.aborted) throw new StorageScanCancelledError()
  let givenUpRows: ReturnType<typeof listGivenUpDeliveries> = []
  try {
    givenUpRows = listGivenUpDeliveries()
  } catch {
    givenUpRows = []
  }
  const scan = await scanSyncZoneInWorker(
    {
      syncRoot,
      adhocSessionId: ADHOC_SESSION_ID,
      ownerFile: OWNER_FILE,
      givenUpPaths: givenUpRows.map((row) => row.localPath),
    },
    signal,
  )
  const failedHandoffs = { files: 0, bytes: 0, lastError: null as string | null }
  const needsRedelivery = { files: 0, bytes: 0 }
  for (const row of givenUpRows) {
    const st = scan.givenUpStats[row.localPath]
    if (!st?.isFile) continue
    if (row.phase === 'committing') {
      needsRedelivery.files += 1
      needsRedelivery.bytes += st.size
    } else {
      failedHandoffs.files += 1
      failedHandoffs.bytes += st.size
      failedHandoffs.lastError = row.lastError ?? failedHandoffs.lastError
    }
  }
  const now = Date.now()
  const reclaimable = new Set<string>()
  const hasPendingTransfer = (sessionId: string): boolean => {
    try {
      return listSessionDeliveries(sessionId).some((row) => row.outcome === null && row.gaveUpAt === null)
    } catch {
      return true
    }
  }
  for (const candidate of scan.sessions) {
    if (signal.aborted) throw new StorageScanCancelledError()
    if (now - candidate.newestMtimeMs < ACTIVE_GRACE_MS) continue
    if (hasPendingTransfer(candidate.sessionId)) continue
    if (candidate.owner === 'local') {
      let exists = true
      try {
        exists = sessionExists(candidate.sessionId)
      } catch {
        exists = true
      }
      if (!exists) reclaimable.add(candidate.sessionId)
      continue
    }
    let remoteExists: boolean | 'unknown' = 'unknown'
    try {
      remoteExists = (await getEnvironmentHost().getSession(candidate.owner, candidate.sessionId)) ? true : false
    } catch {
      remoteExists = 'unknown'
    }
    if (signal.aborted) throw new StorageScanCancelledError()
    if (remoteExists !== false) continue
    const fresh = await inspectSyncZoneDirInWorker(join(syncRoot, candidate.sessionId), OWNER_FILE, signal)
    if (now - fresh.newestMtimeMs < ACTIVE_GRACE_MS) continue
    if (fresh.owner !== candidate.owner) continue
    if (hasPendingTransfer(candidate.sessionId)) continue
    reclaimable.add(candidate.sessionId)
  }
  return {
    reclaimable,
    syncIssues: { failedHandoffs, needsRedelivery },
  }
}

export async function getDesktopStorageInventory(options: CachedScanRunOptions = {}): Promise<StorageInventory> {
  try {
    return await inventorySlot.run(async (signal) => {
      const roots = storageRoots()
      const { reclaimable, syncIssues } = await computeSyncZoneSummary(syncZoneRoot(), signal)
      if (signal.aborted) throw new StorageScanCancelledError()
      return await measureStorageInventoryInWorker(
        {
          roots,
          nodeEventStats: readDesktopNodeEventStats(),
          busyHarnessIds: busyHarnessInstallIds(),
          reclaimableSyncSessions: reclaimable,
          syncIssues,
        },
        signal,
      )
    }, options)
  } catch (err) {
    if (!isStorageScanCancelled(err)) {
      log.error('[storage] inventory failed: %s', err instanceof Error ? err.stack ?? err.message : String(err))
    }
    throw err
  }
}

export async function runDesktopStorageAction(action: unknown, harnessId: unknown): Promise<StorageActionResult> {
  try {
    if (!isStorageApplyAction(action)) throw new Error('unknown storage action')
    const browserSessions = (() => {
      try {
        const profiles = readAppSettings().browserProfiles ?? []
        if (profiles.length > 0) {
          return profiles.map((p) => session.fromPartition(p.id === 'default' ? 'persist:browser' : `persist:browser-${p.id}`))
        }
      } catch { /* fallback */ }
      return [session.fromPartition('persist:browser')]
    })()
    const appSession = session.defaultSession
    return await applyStorageAction(action, {
      roots: storageRoots(),
      ...(typeof harnessId === 'string' ? { harnessId } : {}),
      busyHarnessIds: busyHarnessInstallIds(),
      isSyncDirProtected: hasActiveSyncDeliveriesUnder,
      onSyncDirCleared: abandonGivenUpDeliveriesUnder,
      reclaimSyncZone: async () => (await sweepSyncZone()).freedBytes,
      compactNodeEvents: (vacuum) => compactDesktopNodeEventLog(vacuum),
      clearBrowserCache: async () => {
        await Promise.all(browserSessions.map((s) => s.clearCache()))
      },
      clearBrowserCodeCache: async () => {
        await Promise.all(browserSessions.map((s) => s.clearCodeCaches({})))
      },
      clearBrowserSiteData: async () => {
        await Promise.all(browserSessions.map((s) => s.clearStorageData({
          storages: ['cookies', 'filesystem', 'indexdb', 'localstorage', 'shadercache', 'serviceworkers', 'cachestorage'],
        })))
      },
      clearAppCache: () => appSession.clearCache(),
      clearAppCodeCache: () => appSession.clearCodeCaches({}),
    })
  } catch (err) {
    log.error('[storage] action %s failed: %s', String(action), err instanceof Error ? err.stack ?? err.message : String(err))
    throw err
  } finally {
    invalidateDesktopStorageCache('inventory')
  }
}

/** Every local path a session or sidebar project still points at. */
function referencedWorktreePaths(): string[] {
  const db = getDb()
  const sessions = db.prepare('SELECT DISTINCT worktree_path AS path FROM sessions WHERE worktree_path IS NOT NULL').all() as { path: string }[]
  const projects = db.prepare('SELECT path FROM projects').all() as { path: string }[]
  return [...sessions, ...projects].map((row) => row.path)
}

function worktreeStorageContext(): WorktreeStorageContext {
  return {
    root: join(homedir(), '.worktrees'),
    git: worktreeGit(gitRun),
    referencedPaths: referencedWorktreePaths,
  }
}

export async function getDesktopStorageWorktrees(options: CachedScanRunOptions = {}): Promise<StorageWorktree[]> {
  try {
    return await worktreesSlot.run(async (signal) => {
      const ctx = worktreeStorageContext()
      const { listBotRows } = await import('../db/db-bots')
      const { botProjectsDir } = await import('@superone/runtime/fs/bot-home')
      if (signal.aborted) throw new StorageScanCancelledError()
      const bots = listBotRows().flatMap((bot) => (bot.homePath ? [{ id: bot.id, name: bot.name, root: botProjectsDir(bot.homePath) }] : []))
      const listOptions = { signal, measureDir: measureDirectoryBytesInWorker }
      return [...await listManagedWorktrees(ctx, listOptions), ...await listBotCheckouts(ctx.git, bots, listOptions)]
    }, options)
  } catch (err) {
    if (!isStorageScanCancelled(err)) {
      log.error('[storage] worktree listing failed: %s', err instanceof Error ? err.stack ?? err.message : String(err))
    }
    throw err
  }
}

export async function removeDesktopStorageWorktrees(paths: unknown): Promise<StorageWorktreeRemoval> {
  const targets = Array.isArray(paths) ? paths.filter((path): path is string => typeof path === 'string') : []
  try {
    const result = await removeUnusedWorktrees(worktreeStorageContext(), targets)
    for (const failure of result.failed) log.warn('[storage] worktree %s was not removed: %s', failure.path, failure.error)
    return result
  } finally {
    invalidateDesktopStorageCache('worktrees')
  }
}

export function cancelDesktopStorageScan(scope?: unknown, senderId?: number): void {
  if (scope === 'inventory') {
    inventorySlot.cancel(senderId)
    return
  }
  if (scope === 'worktrees') {
    worktreesSlot.cancel(senderId)
    return
  }
  inventorySlot.cancel(senderId)
  worktreesSlot.cancel(senderId)
}

export function invalidateDesktopStorageCache(scope: StorageScanScope = 'all'): void {
  if (scope === 'inventory' || scope === 'all') inventorySlot.invalidate()
  if (scope === 'worktrees' || scope === 'all') worktreesSlot.invalidate()
}

export async function getDesktopStorageArchivedProjects(): Promise<StorageArchivedProject[]> {
  return listHiddenProjects()
}

export async function purgeDesktopStorageArchivedProjects(projectIds?: unknown): Promise<{ purgedCount: number }> {
  const ids = Array.isArray(projectIds)
    ? projectIds.filter((id): id is string => typeof id === 'string')
    : undefined
  try {
    return { purgedCount: purgeHiddenProjects(ids) }
  } finally {
    invalidateDesktopStorageCache('inventory')
  }
}
