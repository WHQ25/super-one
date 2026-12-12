export type DropAction = 'move' | 'copy'

/**
 * Rows of a remote tree have no local file, so they drag as this payload
 * instead of a native file drag that would first download them.
 */
export const TREE_ENTRIES_MIME = 'application/x-superone-tree-entries'

export interface TreeDragEntry {
  /** The tree root the row belongs to (a `remote:` project key). */
  folder: string
  /** Path relative to `folder`. */
  path: string
  isDirectory: boolean
}

/** A drag a file tree or the composer accepts: OS files or tree rows. */
export function isTreeOrFileDrag(dataTransfer: DataTransfer): boolean {
  return dataTransfer.types.includes('Files') || dataTransfer.types.includes(TREE_ENTRIES_MIME)
}

/** Tree rows carried by the drag, or null when it is not a row drag. Readable on drop only. */
export function readTreeEntries(dataTransfer: DataTransfer): TreeDragEntry[] | null {
  if (!dataTransfer.types.includes(TREE_ENTRIES_MIME)) return null
  const raw = dataTransfer.getData(TREE_ENTRIES_MIME)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    return parsed.filter((e): e is TreeDragEntry =>
      typeof e?.folder === 'string' && typeof e?.path === 'string' && typeof e?.isDirectory === 'boolean')
  } catch {
    return null
  }
}

export interface DroppedSources {
  /** Absolute paths: local files, or `remote:` keys of tree rows. */
  paths: string[]
  /** The sources are remote tree rows. */
  remoteRows: boolean
}

export function readDroppedSources(dataTransfer: DataTransfer, pathForFile: (file: File) => string): DroppedSources {
  const entries = readTreeEntries(dataTransfer)
  if (entries) {
    return { paths: entries.map((e) => toAbsolutePath(e.folder, e.path)), remoteRows: true }
  }
  const paths: string[] = []
  for (const file of dataTransfer.files) {
    const p = pathForFile(file)
    if (p) paths.push(p)
  }
  return { paths, remoteRows: false }
}

export interface TreeDropPlan {
  move: string[]
  copy: string[]
}

/**
 * What a drop into `folder` at `absTargetDir` does with each source. Paths of
 * this tree move (never into themselves). Others copy, or move with Alt when
 * they are local files; remote rows only copy out, since a move would delete
 * them on the node.
 */
export function planTreeDrop(sources: DroppedSources, folder: string, absTargetDir: string, altKey: boolean): TreeDropPlan {
  const plan: TreeDropPlan = { move: [], copy: [] }
  for (const p of sources.paths) {
    if (isWithinFolder(p, folder)) {
      if (p === absTargetDir || isChildPath(p, absTargetDir)) continue
      plan.move.push(p)
    } else if (!sources.remoteRows && getDropAction(false, altKey) === 'move') {
      plan.move.push(p)
    } else {
      plan.copy.push(p)
    }
  }
  return plan
}

export const internalDragSource: {
  active: boolean
  lastEndMs: number
  /** Tree root of the remote row being dragged, while one is. */
  remoteFolder: string | null
} = { active: false, lastEndMs: 0, remoteFolder: null }

export function getDropAction(isInternal: boolean, altKey: boolean): DropAction {
  if (isInternal) return 'move'
  return altKey ? 'move' : 'copy'
}

/** What the cursor shows over a tree rooted at `folder`; the same rule as `planTreeDrop`. */
export function treeDragOverEffect(folder: string | null, altKey: boolean): DropAction {
  const from = internalDragSource.remoteFolder
  if (from !== null && from !== folder) return 'copy'
  return getDropAction(internalDragSource.active, altKey)
}

export function getTargetDir(path: string, isDirectory: boolean): string {
  if (isDirectory) return path
  const lastSlash = path.lastIndexOf('/')
  return lastSlash > 0 ? path.substring(0, lastSlash) : ''
}

export function isChildPath(parentPath: string, childPath: string): boolean {
  return childPath.startsWith(parentPath + '/')
}

export function isWithinFolder(absolutePath: string, folder: string): boolean {
  if (absolutePath === folder) return true
  const base = folder.endsWith('/') ? folder : folder + '/'
  return absolutePath.startsWith(base)
}

export function toAbsolutePath(folder: string, relativePath: string): string {
  if (relativePath === '' || relativePath === '.') return folder
  if (relativePath.startsWith('/')) return relativePath
  return folder.endsWith('/') ? folder + relativePath : folder + '/' + relativePath
}

/** Label for the folder a drop would land in — the project root when nothing specific is hovered. */
export function getDropTargetName(dragOverPath: string | null, rootName: string): string {
  if (!dragOverPath) return rootName
  const lastSlash = dragOverPath.lastIndexOf('/')
  return lastSlash >= 0 ? dragOverPath.slice(lastSlash + 1) : dragOverPath
}

export function shouldCollapseAutoExpanded(dir: string, dragOverPath: string | null): boolean {
  return dragOverPath !== dir && !dragOverPath?.startsWith(dir + '/')
}

export function computeDropOverlay(
  dragOverPath: string | null,
  visiblePaths: string[],
  rowHeight: number,
): { top: number; height: number } | null {
  if (!dragOverPath) return null
  let startIdx = -1
  let endIdx = -1
  for (let i = 0; i < visiblePaths.length; i++) {
    const p = visiblePaths[i]
    if (p === dragOverPath || p.startsWith(dragOverPath + '/')) {
      if (startIdx === -1) startIdx = i
      endIdx = i
    }
  }
  if (startIdx === -1) return null
  return { top: startIdx * rowHeight, height: (endIdx - startIdx + 1) * rowHeight }
}
