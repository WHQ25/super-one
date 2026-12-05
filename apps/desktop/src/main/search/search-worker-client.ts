import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { SessionContentSearchHit } from '@superone/shared/agent-types'
import type { BotMessageSearchHit } from '@superone/shared/bot-management'
import { getDb, getDbPath } from '../db/database'
import { scheduleSearchIndexBackfill } from '../db/db-search-index'
import { searchLocalSessionContent } from '../db/db-session-content-search'
import { searchBotMessages } from '../bots/bot-message-search'

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
}

const IDLE_TTL_MS = 60_000

let worker: Worker | null = null
let idleTimer: ReturnType<typeof setTimeout> | null = null
let nextId = 1
const pending = new Map<number, PendingCall>()

function resolveWorkerScript(): string | null {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const candidate = join(here, 'search-worker.js')
    return existsSync(candidate) ? candidate : null
  } catch {
    return null
  }
}

function resetIdleTimer(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (pending.size > 0 || !worker) return
    const target = worker
    worker = null
    idleTimer = null
    void target.terminate()
  }, IDLE_TTL_MS)
  idleTimer.unref?.()
}

function dropWorker(reason: Error): void {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
  const current = worker
  worker = null
  if (current) void current.terminate()
  for (const [, entry] of pending) {
    entry.reject(reason)
  }
  pending.clear()
}

function ensureWorker(): Worker | null {
  if (worker) return worker
  const scriptPath = resolveWorkerScript()
  if (!scriptPath) return null
  let dbPath: string
  try {
    getDb()
    dbPath = getDbPath()
  } catch {
    return null
  }
  if (!existsSync(dbPath)) return null

  const instance = new Worker(scriptPath, { workerData: { dbPath } })
  instance.unref?.()
  instance.on('message', (msg: { id: number; ok: boolean; data?: unknown; error?: string }) => {
    const entry = pending.get(msg.id)
    if (!entry) return
    pending.delete(msg.id)
    resetIdleTimer()
    if (msg.ok) entry.resolve(msg.data)
    else entry.reject(new Error(msg.error ?? 'Search worker error'))
  })
  instance.on('error', (err) => {
    dropWorker(err instanceof Error ? err : new Error(String(err)))
  })
  instance.on('exit', () => {
    if (worker === instance) {
      dropWorker(new Error('Search worker exited'))
    }
  })
  worker = instance
  return worker
}

function callWorker<T>(payload: Record<string, unknown>, fallback: () => T): Promise<T> {
  try {
    scheduleSearchIndexBackfill(getDb())
  } catch {
    // best effort: a search still runs while the index backfill cannot be scheduled
  }
  const instance = ensureWorker()
  if (!instance) return Promise.resolve(fallback())

  const id = nextId++
  return new Promise<T>((resolve) => {
    pending.set(id, {
      resolve: (value) => resolve(value as T),
      reject: () => resolve(fallback()),
    })
    resetIdleTimer()
    try {
      instance.postMessage({ id, ...payload })
    } catch {
      pending.delete(id)
      resolve(fallback())
    }
  })
}

export function searchLocalSessionContentAsync(
  query: string,
  limit?: number,
  projectPaths?: readonly string[],
): Promise<SessionContentSearchHit[]> {
  return callWorker(
    { kind: 'session-content', query, limit, projectPaths: projectPaths ? [...projectPaths] : undefined },
    () => searchLocalSessionContent(query, limit, projectPaths),
  )
}

export function searchBotMessagesAsync(
  query: string,
  limit?: number,
): Promise<BotMessageSearchHit[]> {
  return callWorker(
    { kind: 'bot-messages', query, limit },
    () => searchBotMessages(query, limit),
  )
}
