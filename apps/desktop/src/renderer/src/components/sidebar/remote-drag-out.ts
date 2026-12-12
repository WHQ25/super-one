import i18n from 'i18next'
import { toast } from 'sonner'
import { toLocalFileUrl } from '@/lib/path-utils'
import { toAbsolutePath, type TreeDragEntry } from './drag-drop-utils'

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

export interface FetchedRow {
  /** The local copy. */
  path: string
  /** The row's own name (the copy may sit under a cache name). */
  name: string
  size: number
  isDirectory: boolean
}

/**
 * Remote rows dropped where a real file is needed: fetch them now, on drop,
 * never at drag start. A toast covers the wait. Resolves to the local copies
 * in entry order, or null when the fetch failed (already reported).
 */
export async function fetchDroppedRows(entries: TreeDragEntry[]): Promise<FetchedRow[] | null> {
  const names = entries.map((e) => e.path.slice(e.path.lastIndexOf('/') + 1))
  const name = names.join(', ')
  const id = toast.loading(i18n.t('sidebar.downloading', { name }))
  try {
    const copies = await window.app.fetchRemoteEntries(entries.map((e) => toAbsolutePath(e.folder, e.path)))
    toast.dismiss(id)
    return copies.map((copy, i) => ({ ...copy, name: names[i]! }))
  } catch (err) {
    toast.error(i18n.t('sidebar.downloadFailed', { name, error: (err as Error).message }), { id })
    return null
  }
}

/** Dropped remote files as `File`s, for targets that read bytes (folders are skipped). */
export async function fetchDroppedRowFiles(entries: TreeDragEntry[]): Promise<File[]> {
  const files = entries.filter((e) => !e.isDirectory)
  const copies = files.length ? await fetchDroppedRows(files) : null
  if (!copies) return []
  return Promise.all(copies.map(async (copy) => {
    const blob = await (await fetch(toLocalFileUrl(copy.path))).blob()
    return new File([blob], copy.name, { type: blob.type })
  }))
}

/** Test seam: forget the prefix. */
export function resetRemoteDragOut(): void {
  downloadBase = null
}
