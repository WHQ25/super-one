import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fdir } from 'fdir'
import ignore, { type Ignore } from 'ignore'
import type { FileSearchResult, MentionSearchItem } from '@superone/shared/agent-types'
import { AsyncCoalescer } from '@superone/runtime/async-coalescer'
import {
  EXCLUDED_DIRS,
  createFileSearchIndex,
  createMentionSearchIndex,
  type AgentEntry,
  type FileSearchIndex,
  type MentionSearchIndex,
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

interface CachedMentionInventory {
  index: MentionSearchIndex
  entryCount: number
}

const inventoryCache = new AsyncCoalescer<CachedInventory>(INVENTORY_TTL_MS)
const cachedKeyOrder: string[] = []
const mentionInventoryCache = new AsyncCoalescer<CachedMentionInventory>(INVENTORY_TTL_MS)
const cachedMentionKeyOrder: string[] = []

async function loadIgnoreAsync(root: string): Promise<Ignore> {
  const ig = ignore()
  for (const d of EXCLUDED_DIRS) ig.add(d)
  try {
    ig.add(await readFile(join(root, '.gitignore'), 'utf8'))
  } catch {
    // no readable .gitignore: only the built-in exclusions apply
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

async function listScopeChildrenAsync(roots: string[], scopeDir?: string): Promise<CollectedEntry[]> {
  const result: CollectedEntry[] = []
  const prefix = scopeDir?.replace(/\\/g, '/') ?? ''
  const prefixNorm = prefix && !prefix.endsWith('/') ? `${prefix}/` : prefix

  for (const root of roots) {
    const absDir = prefixNorm ? join(root, prefixNorm) : root
    let entries
    try {
      entries = await readdir(absDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (EXCLUDED_DIRS.has(entry.name) || entry.name === '.DS_Store') continue
      let isDirectory = entry.isDirectory()
      if (entry.isSymbolicLink()) {
        try {
          isDirectory = (await stat(join(absDir, entry.name))).isDirectory()
        } catch {
          continue
        }
      }
      const path = prefixNorm ? `${prefixNorm}${entry.name}` : entry.name
      result.push({ path, isDirectory, root })
    }
  }
  return result
}

async function collectScopeTreeAsync(
  roots: string[],
  scopeDir: string,
  maxDepth = 10,
  maxFiles = 50_000,
): Promise<CollectedEntry[]> {
  const result: CollectedEntry[] = []
  const prefixNorm = scopeDir.replace(/\\/g, '/').replace(/\/?$/, '/')
  if (!prefixNorm) return result

  for (const root of roots) {
    if (result.length >= maxFiles) break
    const absBase = join(root, prefixNorm)
    try {
      if (!(await stat(absBase)).isDirectory()) continue
    } catch {
      continue
    }
    const remaining = maxFiles - result.length
    const paths = await new fdir()
      .withRelativePaths()
      .withDirs()
      .withPathSeparator('/')
      .withMaxDepth(maxDepth)
      .withMaxFiles(remaining)
      .exclude((name) => EXCLUDED_DIRS.has(name))
      .crawl(absBase)
      .withPromise()
    for (const p of paths) {
      if (!p) continue
      const isDir = p.endsWith('/')
      const clean = isDir ? p.slice(0, -1) : p
      if (!clean) continue
      result.push({ path: `${prefixNorm}${clean}`, isDirectory: isDir, root })
      if (result.length >= maxFiles) break
    }
  }
  return result
}

function trackKeyIn(order: string[], cache: AsyncCoalescer<unknown>, key: string): void {
  const existingIdx = order.indexOf(key)
  if (existingIdx !== -1) order.splice(existingIdx, 1)
  order.push(key)
  while (order.length > MAX_CACHED_KEYS) {
    const oldest = order.shift()
    if (oldest) cache.invalidate(oldest)
  }
}

function trackKey(key: string): void {
  trackKeyIn(cachedKeyOrder, inventoryCache, key)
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

export async function searchMentionsCached(
  roots: string[],
  query: string,
  agents: AgentEntry[],
  limit = 20,
  scopeDir?: string,
): Promise<MentionSearchItem[]> {
  const normalizedRoots = roots.filter((r) => r.length > 0)
  if (normalizedRoots.length === 0) return []
  const normalizedScope = scopeDir ? scopeDir.replace(/\\/g, '/').replace(/\/?$/, '/') : ''
  const rootsKey = normalizedRoots.join('\0')
  const mentionKey = `${rootsKey}\x01${normalizedScope}`
  trackKeyIn(cachedMentionKeyOrder, mentionInventoryCache, mentionKey)

  const cached = await mentionInventoryCache.get(
    mentionKey,
    async () => {
      const byKey = new Map<string, CollectedEntry>()
      const put = (f: CollectedEntry) => { byKey.set(`${f.root}\0${f.path}`, f) }
      if (normalizedScope) {
        const [tree, children] = await Promise.all([
          collectScopeTreeAsync(normalizedRoots, normalizedScope),
          listScopeChildrenAsync(normalizedRoots, normalizedScope),
        ])
        for (const f of tree) put(f)
        for (const f of children) put(f)
      } else {
        trackKey(rootsKey)
        const [baseInventory, children] = await Promise.all([
          inventoryCache.get(
            rootsKey,
            async () => ({
              entries: await collectFilesAsync(normalizedRoots),
              indexByScope: new Map(),
            }),
            { cacheIf: (value) => value.entries.length > 0 },
          ),
          listScopeChildrenAsync(normalizedRoots, undefined),
        ])
        for (const f of baseInventory.entries) put(f)
        for (const f of children) put(f)
      }
      const entries = [...byKey.values()]
      return {
        index: createMentionSearchIndex(entries, scopeDir, normalizedRoots.length > 1),
        entryCount: entries.length,
      }
    },
    { cacheIf: (value) => value.entryCount > 0 },
  )

  return cached.index.search(query, agents, limit)
}

export function clearFileSearchCache(rootPrefix?: string): void {
  if (!rootPrefix) {
    inventoryCache.clear()
    cachedKeyOrder.length = 0
    mentionInventoryCache.clear()
    cachedMentionKeyOrder.length = 0
    return
  }
  inventoryCache.invalidateMatching((key) => key.includes(rootPrefix))
  mentionInventoryCache.invalidateMatching((key) => key.includes(rootPrefix))
}
