import { lstatSync, readdirSync, rmSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'

export class StorageScanCancelledError extends Error {
  constructor() {
    super('Storage scan cancelled')
    this.name = 'AbortError'
  }
}

export type CancelCheck = () => boolean

export function isStorageScanCancelled(error: unknown): boolean {
  return error instanceof StorageScanCancelledError || (error instanceof Error && error.name === 'AbortError')
}

export function directoryBytes(root: string, isCancelled?: CancelCheck): number {
  if (isCancelled?.()) throw new StorageScanCancelledError()
  let stat
  try {
    stat = lstatSync(root)
  } catch {
    return 0
  }
  if (stat.isSymbolicLink()) return 0
  if (!stat.isDirectory()) return stat.size
  let entries: Dirent[]
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return 0
  }
  let total = 0
  let checked = 0
  for (const entry of entries) {
    if (isCancelled && (++checked & 63) === 0 && isCancelled()) throw new StorageScanCancelledError()
    if (entry.isSymbolicLink()) continue
    const child = join(root, entry.name)
    total += entry.isDirectory() ? directoryBytes(child, isCancelled) : fileBytes(child)
  }
  return total
}

export function measureDirectoryWithMarked(
  root: string,
  marked: ReadonlySet<string>,
  isCancelled?: CancelCheck,
): { total: number; marked: number } {
  if (marked.size === 0) {
    return { total: directoryBytes(root, isCancelled), marked: 0 }
  }
  const walk = (dir: string, insideMarked: boolean): { total: number; marked: number } => {
    if (isCancelled?.()) throw new StorageScanCancelledError()
    let stat
    try {
      stat = lstatSync(dir)
    } catch {
      return { total: 0, marked: 0 }
    }
    if (stat.isSymbolicLink()) return { total: 0, marked: 0 }
    const isMarked = insideMarked || marked.has(dir)
    if (!stat.isDirectory()) {
      return { total: stat.size, marked: isMarked ? stat.size : 0 }
    }
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return { total: 0, marked: 0 }
    }
    let total = 0
    let markedTotal = 0
    let checked = 0
    for (const entry of entries) {
      if (isCancelled && (++checked & 63) === 0 && isCancelled()) throw new StorageScanCancelledError()
      if (entry.isSymbolicLink()) continue
      const child = join(dir, entry.name)
      const childMarked = isMarked || marked.has(child)
      if (entry.isDirectory()) {
        if (childMarked) {
          const bytes = directoryBytes(child, isCancelled)
          total += bytes
          markedTotal += bytes
        } else {
          const sub = walk(child, false)
          total += sub.total
          markedTotal += sub.marked
        }
      } else {
        const bytes = fileBytes(child)
        total += bytes
        if (childMarked) markedTotal += bytes
      }
    }
    return { total, marked: markedTotal }
  }
  return walk(root, false)
}

export function entryBytes(path: string, isCancelled?: CancelCheck): number {
  return isDirectory(path) ? directoryBytes(path, isCancelled) : fileBytes(path)
}

export function fileBytes(path: string): number {
  try {
    const stat = lstatSync(path)
    return stat.isSymbolicLink() || stat.isDirectory() ? 0 : stat.size
  } catch {
    return 0
  }
}

export function namedChildren(dir: string): string[] {
  if (!isDirectory(dir)) return []
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

export function exists(path: string): boolean {
  try {
    return !lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

export function isDirectory(path: string): boolean {
  try {
    const stat = lstatSync(path)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

export function mtimeMs(path: string): number {
  try {
    const stat = lstatSync(path)
    return stat.isSymbolicLink() ? 0 : stat.mtimeMs
  } catch {
    return 0
  }
}

export function removeTree(path: string): void {
  let stat
  try {
    stat = lstatSync(path)
  } catch {
    return
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    try {
      rmSync(path, { force: true })
    } catch {
      return
    }
    return
  }
  try {
    rmSync(path, { recursive: true, force: true })
  } catch {
    for (const name of namedChildren(path)) removeTree(join(path, name))
  }
}
