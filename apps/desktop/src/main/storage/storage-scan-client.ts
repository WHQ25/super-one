import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { StorageInventory, StorageNodeEvents, StorageSyncIssues } from '@superone/shared/desktop-storage'
import { directoryBytes, StorageScanCancelledError, type CancelCheck } from './storage-fs'
import { measureStorageInventory, type StorageRoots } from './storage-inventory'
import { inspectSyncZoneDir, scanSyncZoneForStorage, type SyncZoneStorageScanResult } from './storage-scan-ops'

type ScanLane = 'inventory' | 'worktrees'

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  cleanup: () => void
}

interface LaneState {
  worker: Worker | null
  idleTimer: ReturnType<typeof setTimeout> | null
  pending: Map<number, PendingCall>
}

interface WorkerResponse {
  id: number
  ok: boolean
  data?: unknown
  cancelled?: boolean
  error?: string
}

const IDLE_TTL_MS = 60_000

const lanes: Record<ScanLane, LaneState> = {
  inventory: { worker: null, idleTimer: null, pending: new Map() },
  worktrees: { worker: null, idleTimer: null, pending: new Map() },
}

let nextId = 1

function resolveWorkerScript(): string | null {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    for (const candidate of [join(here, 'storage-scan-worker.js'), join(here, '..', 'storage-scan-worker.js')]) {
      if (existsSync(candidate)) return candidate
    }
    return null
  } catch {
    return null
  }
}

function resetIdleTimer(lane: ScanLane): void {
  const state = lanes[lane]
  if (state.idleTimer) clearTimeout(state.idleTimer)
  state.idleTimer = setTimeout(() => {
    if (state.pending.size > 0 || !state.worker) return
    const target = state.worker
    state.worker = null
    state.idleTimer = null
    void target.terminate()
  }, IDLE_TTL_MS)
  state.idleTimer.unref?.()
}

function dropWorker(lane: ScanLane, reason: Error): void {
  const state = lanes[lane]
  if (state.idleTimer) {
    clearTimeout(state.idleTimer)
    state.idleTimer = null
  }
  const current = state.worker
  state.worker = null
  if (current) void current.terminate()
  for (const [, entry] of state.pending) {
    entry.cleanup()
    entry.reject(reason)
  }
  state.pending.clear()
}

function ensureWorker(lane: ScanLane): Worker | null {
  const state = lanes[lane]
  if (state.worker) return state.worker
  const scriptPath = resolveWorkerScript()
  if (!scriptPath) return null

  const instance = new Worker(scriptPath)
  instance.unref?.()
  instance.on('message', (msg: WorkerResponse) => {
    const entry = state.pending.get(msg.id)
    if (!entry) return
    state.pending.delete(msg.id)
    entry.cleanup()
    resetIdleTimer(lane)
    if (msg.ok) {
      entry.resolve(msg.data)
    } else if (msg.cancelled) {
      entry.reject(new StorageScanCancelledError())
    } else {
      entry.reject(new Error(msg.error ?? 'Storage scan worker error'))
    }
  })
  instance.on('error', (err) => {
    dropWorker(lane, err instanceof Error ? err : new Error(String(err)))
  })
  instance.on('exit', () => {
    if (state.worker === instance) {
      dropWorker(lane, new Error('Storage scan worker exited'))
    }
  })
  state.worker = instance
  return instance
}

function runFallback<T>(signal: AbortSignal | undefined, fn: (isCancelled: CancelCheck) => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    setImmediate(() => {
      if (signal?.aborted) {
        reject(new StorageScanCancelledError())
        return
      }
      try {
        resolve(fn(() => Boolean(signal?.aborted)))
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  })
}

function callLane<T>(
  lane: ScanLane,
  payload: Record<string, unknown>,
  signal: AbortSignal | undefined,
  fallback: (isCancelled: CancelCheck) => T,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(new StorageScanCancelledError())
  const instance = ensureWorker(lane)
  if (!instance) return runFallback(signal, fallback)

  const state = lanes[lane]
  const id = nextId++
  const cancelBuffer = new SharedArrayBuffer(4)
  const cancelView = new Int32Array(cancelBuffer)

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      Atomics.store(cancelView, 0, 1)
      const entry = state.pending.get(id)
      if (!entry) return
      state.pending.delete(id)
      entry.cleanup()
      reject(new StorageScanCancelledError())
    }
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
    }
    state.pending.set(id, {
      resolve: (value) => resolve(value as T),
      reject,
      cleanup,
    })
    signal?.addEventListener('abort', onAbort, { once: true })
    resetIdleTimer(lane)
    try {
      instance.postMessage({ id, cancelBuffer, ...payload })
    } catch {
      state.pending.delete(id)
      cleanup()
      runFallback(signal, fallback).then(resolve, reject)
    }
  })
}

export function measureStorageInventoryInWorker(
  options: {
    roots: StorageRoots
    nodeEventStats?: StorageNodeEvents | null
    busyHarnessIds?: ReadonlySet<string>
    reclaimableSyncSessions?: ReadonlySet<string>
    syncIssues?: StorageSyncIssues
  },
  signal?: AbortSignal,
): Promise<StorageInventory> {
  return callLane(
    'inventory',
    {
      kind: 'measure-inventory',
      roots: options.roots,
      nodeEventStats: options.nodeEventStats ?? null,
      busyHarnessIds: options.busyHarnessIds ? [...options.busyHarnessIds] : [],
      reclaimableSyncSessions: options.reclaimableSyncSessions ? [...options.reclaimableSyncSessions] : [],
      syncIssues: options.syncIssues,
    },
    signal,
    (isCancelled) => measureStorageInventory({ ...options, isCancelled }),
  )
}

export function scanSyncZoneInWorker(
  params: {
    syncRoot: string
    adhocSessionId: string
    ownerFile: string
    givenUpPaths: string[]
  },
  signal?: AbortSignal,
): Promise<SyncZoneStorageScanResult> {
  return callLane(
    'inventory',
    {
      kind: 'scan-sync-zone',
      ...params,
    },
    signal,
    (isCancelled) => scanSyncZoneForStorage(
      params.syncRoot,
      params.adhocSessionId,
      params.ownerFile,
      params.givenUpPaths,
      isCancelled,
    ),
  )
}

export function inspectSyncZoneDirInWorker(
  dir: string,
  ownerFile: string,
  signal?: AbortSignal,
): Promise<{ owner: string | null; newestMtimeMs: number }> {
  return callLane(
    'inventory',
    {
      kind: 'inspect-sync-dir',
      dir,
      ownerFile,
    },
    signal,
    (isCancelled) => inspectSyncZoneDir(dir, ownerFile, isCancelled),
  )
}

export function measureDirectoryBytesInWorker(dir: string, signal?: AbortSignal): Promise<number> {
  return callLane(
    'worktrees',
    {
      kind: 'directory-bytes',
      dir,
    },
    signal,
    (isCancelled) => directoryBytes(dir, isCancelled),
  )
}

export function shutdownStorageScanWorkers(): void {
  dropWorker('inventory', new StorageScanCancelledError())
  dropWorker('worktrees', new StorageScanCancelledError())
}
