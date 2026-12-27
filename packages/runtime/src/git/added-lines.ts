import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { parseShortstat } from './shortstat'

interface CacheEntry {
  mtimeMs: number
  size: number
  lines: number
}

const MAX_BYTES = 4 * 1024 * 1024
const MAX_ENTRIES = 5_000

const cache = new Map<string, CacheEntry>()
let reads = 0

function countLines(buf: Buffer): number {
  if (buf.includes(0)) return 0
  let count = 0
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0a) count++
  }
  if (buf.length > 0 && buf[buf.length - 1] !== 0x0a) count++
  return count
}

export async function countAddedLines(absPath: string): Promise<number> {
  const st = await stat(absPath)
  if (!st.isFile()) return 0
  if (st.size > MAX_BYTES) return 0

  const hit = cache.get(absPath)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.lines

  reads++
  const lines = countLines(await readFile(absPath))
  if (cache.size >= MAX_ENTRIES) cache.clear()
  cache.set(absPath, { mtimeMs: st.mtimeMs, size: st.size, lines })
  return lines
}

export function resetAddedLinesCache(): void {
  cache.clear()
  reads = 0
}

export function addedLinesReadCount(): number {
  return reads
}

export async function readDirtyShortstat(
  cwd: string,
  read: (args: string[]) => Promise<string>,
  opts?: { hasUntracked?: boolean },
): Promise<{ insertions: number; deletions: number }> {
  const shortstat = await read(['diff', 'HEAD', '--shortstat']).catch(() => '')
  const parsed = parseShortstat(shortstat)
  let insertions = parsed.insertions
  if (opts?.hasUntracked !== false) {
    const untrackedRaw = await read(['ls-files', '--others', '--exclude-standard', '-z']).catch(() => '')
    const untracked = untrackedRaw ? untrackedRaw.split('\0').filter(Boolean) : []
    for (const rel of untracked) {
      insertions += await countAddedLines(join(cwd, rel)).catch(() => 0)
    }
  }
  return { insertions, deletions: parsed.deletions }
}
