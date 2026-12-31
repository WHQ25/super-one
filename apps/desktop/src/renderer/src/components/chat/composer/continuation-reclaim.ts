import { useSyncExternalStore } from 'react'

const STORAGE_KEY = 'superone.reclaimedContinuations'
const MAX_IDS = 200

let ids: Set<string> | null = null
let version = 0
const listeners = new Set<() => void>()

function readStored(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string' && id.length > 0) : []
  } catch {
    return []
  }
}

function load(): Set<string> {
  if (!ids) ids = new Set(readStored())
  return ids
}

function publish(): void {
  version += 1
  for (const listener of listeners) listener()
}

/** The person chose to keep working in a session that was handed off. */
export function continuationReclaimed(sessionId: string | null | undefined): boolean {
  return Boolean(sessionId && load().has(sessionId))
}

export function reclaimContinuation(sessionId: string): void {
  const next = load()
  if (next.has(sessionId)) return
  next.add(sessionId)
  const kept = [...next].slice(-MAX_IDS)
  ids = new Set(kept)
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(kept)) } catch { /* the in-memory set still unlocks this window */ }
  publish()
}

export function resetContinuationReclaims(): void {
  ids = new Set()
  try { localStorage.removeItem(STORAGE_KEY) } catch { /* ignore */ }
  publish()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useContinuationReclaimed(sessionId: string | null | undefined): boolean {
  const current = useSyncExternalStore(subscribe, () => version, () => version)
  void current
  return continuationReclaimed(sessionId)
}
