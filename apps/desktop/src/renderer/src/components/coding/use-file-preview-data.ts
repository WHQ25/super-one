import { useEffect, useRef, useState } from 'react'
import type { GitFileContent, GitFileDiff } from '@superone/shared/agent-types'
import {
  AUDIO_EXTENSIONS,
  BINARY_IMAGE_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  MODEL_EXTENSIONS,
  NOTEBOOK_EXTENSIONS,
  PDF_EXTENSIONS,
  VIDEO_EXTENSIONS,
  officePreviewKind,
} from '@superone/shared/file-preview'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { useEffectiveProjectRoot } from '@/stores/app'

export type PreviewTabKey = 'preview' | 'file'

export function getFileExt(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot < 0 ? '' : fileName.slice(dot).toLowerCase()
}

function isBinaryPreviewPath(filePath: string): boolean {
  const fileName = filePath.split('/').pop() ?? ''
  const ext = getFileExt(fileName)
  return (
    BINARY_IMAGE_EXTENSIONS.has(ext) ||
    PDF_EXTENSIONS.has(ext) ||
    VIDEO_EXTENSIONS.has(ext) ||
    AUDIO_EXTENSIONS.has(ext) ||
    MODEL_EXTENSIONS.has(ext) ||
    officePreviewKind(fileName) !== null
  )
}

interface Snapshot {
  diff: GitFileDiff | null
  content: GitFileContent
}

const MAX_SNAPSHOTS = 40
/** A longer text is read again instead of being kept in memory for a reopen. */
const MAX_SNAPSHOT_CHARS = 2 * 1024 * 1024
/** What each remote file last showed, least recently used first. */
const snapshots = new Map<string, Snapshot>()
/** A pointer sweeping the tree must not queue a read per row on a slow link. */
const MAX_PREFETCHES = 2
/** Reads started by a hover, for the open that follows to join. */
const prefetches = new Map<string, Promise<GitFileContent>>()

function targetKeyOf(root: string | null | undefined, filePath: string | undefined): string {
  return `${root ?? ''}::${filePath ?? ''}`
}

/** Only a node read costs a round trip worth painting ahead of. */
function keepsSnapshot(root: string | null | undefined): root is string {
  return !!root && parseRemoteProjectKey(root) !== null
}

function remember(key: string, patch: Partial<Snapshot>): void {
  const content = patch.content ?? snapshots.get(key)?.content
  if (!content || content.error || content.content.length > MAX_SNAPSHOT_CHARS) {
    snapshots.delete(key)
    return
  }
  const diff = patch.diff !== undefined ? patch.diff : snapshots.get(key)?.diff ?? null
  snapshots.delete(key)
  snapshots.set(key, { content, diff })
  if (snapshots.size > MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value!)
}

/**
 * Start reading a remote text file the pointer rests on, so that opening it
 * paints from memory. Media is left to the open: it can be hundreds of megabytes.
 */
export function prefetchFilePreview(root: string | null | undefined, filePath: string): void {
  if (!keepsSnapshot(root) || isBinaryPreviewPath(filePath)) return
  const key = targetKeyOf(root, filePath)
  if (snapshots.has(key) || prefetches.has(key) || prefetches.size >= MAX_PREFETCHES) return
  const read = window.app.readProjectFile(root, filePath)
  prefetches.set(key, read)
  void read.then((content) => remember(key, { content }), () => {}).finally(() => prefetches.delete(key))
}

/** Forget every remembered file (tests). */
export function resetFilePreviewSnapshots(): void {
  snapshots.clear()
  prefetches.clear()
}

function preferredTab(content: GitFileContent, filePath: string): PreviewTabKey {
  const isBin =
    content.language === 'image' ||
    content.language === 'pdf' ||
    content.language === 'video' ||
    content.language === 'audio' ||
    content.language === 'model' ||
    content.language === 'office'
  const isSvg = content.language === 'svg'
  const ext = getFileExt(filePath)
  const isMd = MARKDOWN_EXTENSIONS.has(ext)
  const isNb = NOTEBOOK_EXTENSIONS.has(ext)
  return isBin || isSvg || isMd || isNb ? 'preview' : 'file'
}

/**
 * The content and diff of one file. A remote file opened before, or hovered in
 * the tree, is returned at once from memory with `stale: true` while the node
 * is asked again; the caller must not let stale text be edited, since saving
 * it would overwrite what the node holds now.
 */
export function useOwnFileData(filePath: string | undefined, refreshKey: number, root?: string) {
  const projectRoot = useEffectiveProjectRoot()
  const fileRoot = root ?? projectRoot
  const targetKey = targetKeyOf(fileRoot, filePath)
  const [loaded, setLoaded] = useState<{ key: string; diff: GitFileDiff | null; content: GitFileContent | null }>({
    key: '',
    diff: null,
    content: null,
  })
  // A remembered file opens on its preferred tab, which then counts as picked for it.
  const pickedTabForPathRef = useRef<string | null>(filePath && snapshots.has(targetKey) ? targetKey : null)
  const requestedKeyRef = useRef<string | null>(null)
  const [tab, setTab] = useState<PreviewTabKey>(() => {
    const snapshot = filePath ? snapshots.get(targetKey) : undefined
    if (!snapshot) return 'file'
    return preferredTab(snapshot.content, filePath!)
  })

  useEffect(() => {
    if (!filePath || !fileRoot) return
    let cancelled = false
    const keep = keepsSnapshot(fileRoot)
    const snapshot = snapshots.get(targetKey)
    if (snapshot && pickedTabForPathRef.current !== targetKey) {
      pickedTabForPathRef.current = targetKey
      setTab(preferredTab(snapshot.content, filePath))
    }

    // A hover's read answers the open that follows it; a refresh always asks again.
    const opening = requestedKeyRef.current !== targetKey
    requestedKeyRef.current = targetKey
    const read = (opening ? prefetches.get(targetKey) : undefined) ?? window.app.readProjectFile(fileRoot, filePath)
    read
      .then((c) => {
        if (keep) remember(targetKey, { content: c })
        if (cancelled) return
        setLoaded((prev) => ({
          key: targetKey,
          diff: prev.key === targetKey ? prev.diff : null,
          content: c,
        }))
        if (c.error) return
        if (pickedTabForPathRef.current === targetKey) return
        pickedTabForPathRef.current = targetKey
        setTab(preferredTab(c, filePath))
      })
      .catch(() => {
        // What was remembered is unconfirmed; left in place it would stay on screen, inert, with no way out.
        snapshots.delete(targetKey)
        if (cancelled) return
        setLoaded((prev) => (prev.key === targetKey && prev.content ? prev : { key: targetKey, diff: null, content: null }))
      })

    if (!isBinaryPreviewPath(filePath)) {
      window.app
        .getGitDiffFile(fileRoot, filePath, false)
        .then((d) => {
          if (keep) remember(targetKey, { diff: d })
          if (cancelled) return
          setLoaded((prev) => ({
            key: targetKey,
            diff: d,
            content: prev.key === targetKey ? prev.content : null,
          }))
        })
        .catch(() => {})
    }

    return () => {
      cancelled = true
    }
  }, [filePath, fileRoot, refreshKey, targetKey])

  const current = loaded.key === targetKey ? loaded : null
  const snapshot = snapshots.get(targetKey)
  return {
    diff: current?.diff ?? snapshot?.diff ?? null,
    content: current?.content ?? snapshot?.content ?? null,
    stale: !current?.content && !!snapshot,
    tab,
    setTab,
  }
}
