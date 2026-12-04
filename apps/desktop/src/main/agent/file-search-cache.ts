import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fdir } from 'fdir'
import ignore, { type Ignore } from 'ignore'
import type { FileSearchResult } from '@superone/shared/agent-types'
import { AsyncCoalescer } from '@superone/runtime/async-coalescer'
import {
  EXCLUDED_DIRS,
  createFileSearchIndex,
  type FileSearchIndex,
} from '@superone/runtime/fs'

const INVENTORY_TTL_MS = 30_000
const MAX_CACHED_KEYS = 24

interface CollectedEntry {
  path: string
  isDirectory: boolean
  root: string
}

interface CachedInventory {
  entries: CollectedEntry[]
  indexByScope: Map<string, FileSearchIndex>
}

const inventoryCache = new AsyncCoalescer<CachedInventory>(INVENTORY_TTL_MS)
const cachedKeyOrder: string[] = []

async function loadIgnoreAsync(root: string): Promise<Ignore> {
  const ig = ignore()
  for (const d of EXCLUDED_DIRS) ig.add(d)
  try {
    ig.add(await readFile(join(root, '.gitignore'), 'utf8'))
  } catch {
  }
  return ig
}

async function collectFilesAsync(
  roots: string[],
  maxDepth = 10,
  maxFiles = 50_000,
): Promise<CollectedEntry[]> {
  const result: CollectedEntry[] = []
  for (const root of roots) {
    if (result.length >= maxFiles) break
    try {
      await stat(root)
    } catch {
      continue
    }
    const ig = await loadIgnoreAsync(root)
    const remaining = maxFiles - result.length
    const rootPrefix = root.endsWith('/') ? root : `${root}/`
    const toRelative = (abs: string): string => {
      if (abs === root) return ''
      return abs.startsWith(rootPrefix) ? abs.slice(rootPrefix.length) : abs
    }
    const paths = await new fdir()
      .withRelativePaths()
      .withDirs()
      .withPathSeparator('/')
      .withMaxDepth(maxDepth)
      .withMaxFiles(remaining)
      .exclude((_name, dirPath) => {
        const rel = toRelative(dirPath).replace(/\/$/, '')
        return rel.length > 0 && ig.ignores(rel)
      })
      .filter((path, isDir) => {
        if (isDir) return true
        return !ig.ignores(path)
      })
      .crawl(root)
      .withPromise()

    for (const p of paths) {
      if (!p) continue
      const isDir = p.endsWith('/')
      const cleanPath = isDir ? p.slice(0, -1) : p
      if (!cleanPath) continue
      result.push({ path: cleanPath, isDirectory: isDir, root })
      if (result.length >= maxFiles) break
    }
  }
  return result
}

function trackKey(key: string): void {
  const existingIdx = cachedKeyOrder.indexOf(key)
  if (existingIdx !== -1) cachedKeyOrder.splice(existingIdx, 1)
  cachedKeyOrder.push(key)
  while (cachedKeyOrder.length > MAX_CACHED_KEYS) {
    const oldest = cachedKeyOrder.shift()
    if (oldest) inventoryCache.invalidate(oldest)
  }
}

export async function searchFilesCached(
  roots: string[],
  query: string,
  limit = 20,
  scopeDir?: string,
): Promise<FileSearchResult[]> {
  const normalizedRoots = roots.filter((r) => r.length > 0)
  if (normalizedRoots.length === 0) return []
  const key = normalizedRoots.join('\0')
  trackKey(key)

  const cached = await inventoryCache.get(
    key,
    async () => ({
      entries: await collectFilesAsync(normalizedRoots),
      indexByScope: new Map(),
    }),
    { cacheIf: (value) => value.entries.length > 0 },
  )

  const scopeKey = scopeDir?.replace(/\\/g, '/').replace(/\/+$/, '') ?? ''
  let index = cached.indexByScope.get(scopeKey)
  if (!index) {
    index = createFileSearchIndex(cached.entries, scopeKey || undefined)
    cached.indexByScope.set(scopeKey, index)
  }

  const results = index.search(query, limit)
  if (normalizedRoots.length > 1) return results
  return results.map((r) => ({ ...r, rootPath: undefined }))
}

export function clearFileSearchCache(rootPrefix?: string): void {
  if (!rootPrefix) {
    inventoryCache.clear()
    cachedKeyOrder.length = 0
    return
  }
  inventoryCache.invalidateMatching((key) => key.includes(rootPrefix))
}
