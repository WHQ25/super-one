import { parentPort } from 'node:worker_threads'
import type { StorageNodeEvents, StorageSyncIssues } from '@superone/shared/desktop-storage'
import { directoryBytes, isStorageScanCancelled } from './storage-fs'
import { measureStorageInventory, type StorageRoots } from './storage-inventory'
import { inspectSyncZoneDir, scanSyncZoneForStorage } from './storage-scan-ops'

type WorkerRequest =
  | {
    id: number
    kind: 'measure-inventory'
    cancelBuffer: SharedArrayBuffer
    roots: StorageRoots
    nodeEventStats?: StorageNodeEvents | null
    busyHarnessIds: string[]
    reclaimableSyncSessions: string[]
    syncIssues?: StorageSyncIssues
  }
  | {
    id: number
    kind: 'scan-sync-zone'
    cancelBuffer: SharedArrayBuffer
    syncRoot: string
    adhocSessionId: string
    ownerFile: string
    givenUpPaths: string[]
  }
  | {
    id: number
    kind: 'inspect-sync-dir'
    cancelBuffer: SharedArrayBuffer
    dir: string
    ownerFile: string
  }
  | {
    id: number
    kind: 'directory-bytes'
    cancelBuffer: SharedArrayBuffer
    dir: string
  }

parentPort?.on('message', (req: WorkerRequest) => {
  const cancelView = new Int32Array(req.cancelBuffer)
  const isCancelled = () => Atomics.load(cancelView, 0) !== 0
  try {
    if (req.kind === 'measure-inventory') {
      const data = measureStorageInventory({
        roots: req.roots,
        nodeEventStats: req.nodeEventStats,
        busyHarnessIds: new Set(req.busyHarnessIds),
        reclaimableSyncSessions: new Set(req.reclaimableSyncSessions),
        syncIssues: req.syncIssues,
        isCancelled,
      })
      parentPort?.postMessage({ id: req.id, ok: true, data })
      return
    }
    if (req.kind === 'scan-sync-zone') {
      const data = scanSyncZoneForStorage(
        req.syncRoot,
        req.adhocSessionId,
        req.ownerFile,
        req.givenUpPaths,
        isCancelled,
      )
      parentPort?.postMessage({ id: req.id, ok: true, data })
      return
    }
    if (req.kind === 'inspect-sync-dir') {
      const data = inspectSyncZoneDir(req.dir, req.ownerFile, isCancelled)
      parentPort?.postMessage({ id: req.id, ok: true, data })
      return
    }
    if (req.kind === 'directory-bytes') {
      const data = directoryBytes(req.dir, isCancelled)
      parentPort?.postMessage({ id: req.id, ok: true, data })
    }
  } catch (error) {
    parentPort?.postMessage({
      id: req.id,
      ok: false,
      cancelled: isStorageScanCancelled(error),
      error: error instanceof Error ? error.message : String(error),
    })
  }
})
