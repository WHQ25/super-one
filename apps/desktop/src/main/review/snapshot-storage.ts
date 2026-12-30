import { randomUUID } from 'node:crypto'
import { lstat, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import log from '../logger'

const PREFIX = 'superone-review-snap-'
const OWNED = /^v2-([1-9]\d{0,9})-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/
const LEGACY = /^(?:codex-auto-)?[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

// A resumed turn must never reuse a directory still being removed by an older book.
export function newSnapshotDirectory(): string {
  return join(tmpdir(), `${PREFIX}v2-${process.pid}-${randomUUID()}`)
}

export async function removeSnapshotDirectory(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 2 })
}

function ownerExited(pid: number): boolean {
  if (pid > 0x7fffffff) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

async function removeOrphan(name: string, legacy: boolean): Promise<void> {
  const dir = join(tmpdir(), name)
  try {
    const info = await lstat(dir)
    if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) return
    if (legacy) {
      const contents = await readdir(dir, { withFileTypes: true })
      if (!contents.some((entry) => entry.name === 'objects' && entry.isDirectory())) return
      if (contents.some((entry) => entry.name !== 'objects' && !entry.name.startsWith('idx-'))) return
    }
    await removeSnapshotDirectory(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      log.warn('[review] failed to reclaim snapshot %s:', name, err)
    }
  }
}

export async function removeLegacySnapshot(sessionId: string): Promise<void> {
  if (LEGACY.test(sessionId)) await removeOrphan(PREFIX + sessionId, true)
}

export async function sweepSnapshotDirectories(ownsSession: (id: string) => boolean): Promise<void> {
  const entries = await readdir(tmpdir(), { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(PREFIX)) continue
    const suffix = entry.name.slice(PREFIX.length)
    const owned = OWNED.exec(suffix)
    if (owned) {
      if (ownerExited(Number(owned[1]))) await removeOrphan(entry.name, false)
    } else if (LEGACY.test(suffix) && ownsSession(suffix)) {
      // Older versions did not record a PID. Other profiles share the OS temp folder.
      await removeLegacySnapshot(suffix)
    }
  }
}
