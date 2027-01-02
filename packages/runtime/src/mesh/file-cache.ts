import { statSync } from 'node:fs'

/** File times advance in steps, so a file changed again within one step keeps its time. */
const MTIME_STEP_MS = 50

/**
 * Keep what is read from a file of a home until the file changes, here or in
 * another process: grant checks and roster questions read it on every call.
 * The value is shared, so a caller must not change it.
 */
export function fileCache<T>(fileOf: (home: string) => string, read: (home: string) => T): (home: string) => T {
  const cache = new Map<string, { mtimeMs: number; settled: boolean; value: T }>()
  return (home) => {
    let mtimeMs = -1
    try {
      mtimeMs = statSync(fileOf(home)).mtimeMs
    } catch {
      // missing file: cache under mtime -1
    }
    const hit = cache.get(home)
    if (hit?.settled && hit.mtimeMs === mtimeMs) return hit.value
    const settled = Date.now() - mtimeMs > MTIME_STEP_MS
    const value = read(home)
    cache.set(home, { mtimeMs, settled, value })
    return value
  }
}
