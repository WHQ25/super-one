import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { StorageScanCancelledError, type CancelCheck } from './storage-fs'

export interface SyncZoneSessionCandidate {
  sessionId: string
  owner: string
  newestMtimeMs: number
}

export interface GivenUpFileStat {
  isFile: boolean
  size: number
}

export interface SyncZoneStorageScanResult {
  sessions: SyncZoneSessionCandidate[]
  givenUpStats: Record<string, GivenUpFileStat>
}

function linkSafeStat(path: string): { isDirectory: boolean; isFile: boolean; size: number; mtimeMs: number } | null {
  try {
    const st = lstatSync(path)
    if (st.isSymbolicLink()) return { isDirectory: false, isFile: false, size: 0, mtimeMs: st.mtimeMs }
    return { isDirectory: st.isDirectory(), isFile: st.isFile(), size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return null
  }
}

function readOwnerFile(dir: string, ownerFile: string): string | null {
  try {
    const value = readFileSync(join(dir, ownerFile), 'utf8').trim()
    return value || null
  } catch {
    return null
  }
}

function newestMtime(path: string, isCancelled?: CancelCheck): number {
  if (isCancelled?.()) throw new StorageScanCancelledError()
  const st = linkSafeStat(path)
  if (!st) return 0
  if (!st.isDirectory) return st.mtimeMs
  let newest = st.mtimeMs
  let entries: string[]
  try {
    entries = readdirSync(path)
  } catch {
    return newest
  }
  let checked = 0
  for (const name of entries) {
    if (isCancelled && (++checked & 63) === 0 && isCancelled()) throw new StorageScanCancelledError()
    newest = Math.max(newest, newestMtime(join(path, name), isCancelled))
  }
  return newest
}

export function inspectSyncZoneDir(
  dir: string,
  ownerFile: string,
  isCancelled?: CancelCheck,
): { owner: string | null; newestMtimeMs: number } {
  if (isCancelled?.()) throw new StorageScanCancelledError()
  return {
    owner: readOwnerFile(dir, ownerFile),
    newestMtimeMs: newestMtime(dir, isCancelled),
  }
}

export function scanSyncZoneForStorage(
  syncRoot: string,
  adhocSessionId: string,
  ownerFile: string,
  givenUpPaths: readonly string[],
  isCancelled?: CancelCheck,
): SyncZoneStorageScanResult {
  if (isCancelled?.()) throw new StorageScanCancelledError()
  const sessions: SyncZoneSessionCandidate[] = []
  let entries: string[] = []
  try {
    entries = readdirSync(syncRoot)
  } catch {
    entries = []
  }
  for (const sessionId of entries) {
    if (isCancelled?.()) throw new StorageScanCancelledError()
    if (sessionId === adhocSessionId) continue
    const dir = join(syncRoot, sessionId)
    const st = linkSafeStat(dir)
    if (!st?.isDirectory) continue
    const owner = readOwnerFile(dir, ownerFile)
    if (owner === null) continue
    sessions.push({
      sessionId,
      owner,
      newestMtimeMs: newestMtime(dir, isCancelled),
    })
  }
  const givenUpStats: Record<string, GivenUpFileStat> = {}
  for (const filePath of givenUpPaths) {
    if (isCancelled?.()) throw new StorageScanCancelledError()
    const st = linkSafeStat(filePath)
    givenUpStats[filePath] = st ? { isFile: st.isFile, size: st.size } : { isFile: false, size: 0 }
  }
  return { sessions, givenUpStats }
}
