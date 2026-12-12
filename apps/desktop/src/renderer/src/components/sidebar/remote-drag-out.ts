import type { TreeDragEntry } from './drag-drop-utils'

let downloadBase: string | null = null

/** Fetch the drag-out URL prefix ahead of any drag: `dragstart` cannot wait on IPC. */
export function prepareRemoteDragOut(): void {
  if (downloadBase) return
  void window.app.remoteDragDownloadBase().then((base) => { downloadBase = base }).catch(() => {})
}

/**
 * Chromium's `DownloadURL` value (`mime:name:url`) for a remote row, so Finder
 * or the desktop fetches it only once it is dropped there. A folder arrives as
 * a zip. Null until the prefix is known, or when the name holds the separator.
 */
export function remoteDownloadUrl(entry: TreeDragEntry): string | null {
  if (!downloadBase) return null
  const name = entry.path.slice(entry.path.lastIndexOf('/') + 1)
  if (!name || name.includes(':')) return null
  const key = entry.folder.endsWith('/') ? entry.folder + entry.path : `${entry.folder}/${entry.path}`
  const url = `${downloadBase}?key=${encodeURIComponent(key)}`
  return entry.isDirectory ? `application/zip:${name}.zip:${url}` : `application/octet-stream:${name}:${url}`
}

/** Test seam: forget the prefix. */
export function resetRemoteDragOut(): void {
  downloadBase = null
}
