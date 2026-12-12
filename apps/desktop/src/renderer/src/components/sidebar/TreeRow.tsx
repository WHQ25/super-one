import { useCallback, useRef, useEffect, useState, memo } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import { ChevronRight, Download, Pencil, FolderOpen, Trash2, Copy, AtSign, Globe, FilePlus, FolderPlus } from 'lucide-react'
import { FileIcon, FolderIcon } from '@superone/ui/components/icons/file-icon'
import { AdaptiveContextMenu } from '@/components/AdaptiveContextMenu'
import type { AdaptiveMenuEntry } from '@/lib/native-context-menu'
import { cn } from '@superone/ui/lib/utils'
import { chatInputAPI } from '@/components/chat/composer/chat-input-api'
import { useFileTreeStore, type VisibleItem } from '@/stores/file-tree'
import { useSourceControlStore } from '@/stores/source-control'
import { openFileTab, openNewFileTab, openBrowserTab } from '@/lib/activity/activity-panel-api'
import { prefetchFilePreview } from '@/components/coding/use-file-preview-data'
import { toLocalFileUrl } from '@/lib/path-utils'
import { isHtmlFilePath } from '@/lib/file-link'
import type { GitFileStatus } from '@superone/shared/agent-types'
import { gitFileTone, type GitFileTone } from '@superone/shared/git-file-status'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'

/**
 * Sidebar palette for each semantic role. The role itself is decided by
 * `gitFileTone` in `@superone/shared`, which Remote Control's file browser also
 * reads — the two trees paint different palettes but never disagree on meaning.
 */
const TONE_COLOR: Record<GitFileTone, string> = {
  modified: 'text-amber-700 dark:text-amber-400',
  added: 'text-emerald-700 dark:text-emerald-400',
  deleted: 'text-rose-700 dark:text-rose-400',
  renamed: 'text-cyan-700 dark:text-cyan-400',
  conflict: 'text-orange-700 dark:text-orange-400',
  ignored: 'text-sidebar-foreground/50',
}

export function getStatusClass(
  index: GitFileStatus | null | undefined,
  worktree: GitFileStatus | null | undefined,
): string {
  const state = gitFileTone(index, worktree)
  if (!state) return 'text-sidebar-foreground'
  const base = TONE_COLOR[state.tone]
  if (state.tone === 'ignored') return base
  if (state.partiallyStaged) return `${base} italic`
  return state.staged ? base : `${base} opacity-60`
}

/**
 * Name editor shared by rename and the New File / New Folder draft row. Commits on
 * Enter/blur, cancels on Escape; an empty value always cancels. The IME guard keeps a
 * mid-composition Enter (CJK input) from committing a half-typed name.
 */
function InlineNameInput({
  defaultValue,
  isDirectory,
  onCommit,
  onCancel,
}: {
  defaultValue: string
  isDirectory: boolean
  onCommit: (name: string) => void
  onCancel: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    if (!isDirectory) {
      const dotIndex = defaultValue.lastIndexOf('.')
      el.setSelectionRange(0, dotIndex > 0 ? dotIndex : defaultValue.length)
    } else {
      el.select()
    }
  }, [defaultValue, isDirectory])

  const commit = useCallback(() => {
    const val = inputRef.current?.value.trim()
    if (!val) onCancel()
    else onCommit(val)
  }, [onCommit, onCancel])

  return (
    <input
      ref={inputRef}
      defaultValue={defaultValue}
      className="min-w-0 flex-1 rounded-sm border border-primary/50 bg-sidebar px-1 text-[15px] text-sidebar-foreground outline-none"
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit()
        if (e.key === 'Escape') onCancel()
        e.stopPropagation()
      }}
      onClick={(e) => e.stopPropagation()}
    />
  )
}

function InlineRenameInput({
  item,
  currentFolder,
}: {
  item: VisibleItem
  currentFolder: string
}) {
  const renameFile = useFileTreeStore((s) => s.renameFile)
  const setRenamingPath = useFileTreeStore((s) => s.setRenamingPath)
  const cancel = useCallback(() => setRenamingPath(null), [setRenamingPath])
  const commit = useCallback((val: string) => {
    if (val === item.name) cancel()
    else renameFile(currentFolder, item.path, val)
  }, [item.path, item.name, currentFolder, renameFile, cancel])

  return <InlineNameInput defaultValue={item.name} isDirectory={item.isDirectory} onCommit={commit} onCancel={cancel} />
}

/**
 * The synthetic row the store injects for New File / New Folder. On failure the
 * draft stays open with the typed name so the user can correct it instead of
 * starting over.
 */
export function DraftEntryRow({ item, currentFolder }: { item: VisibleItem; currentFolder: string }) {
  const { t } = useTranslation()
  const createEntry = useFileTreeStore((s) => s.createEntry)
  const cancelDraft = useFileTreeStore((s) => s.cancelDraft)
  const [lastName, setLastName] = useState('')
  // Enter commits and the resulting re-render can blur the input; one create per name.
  const inFlight = useRef(false)

  const commit = useCallback(async (name: string) => {
    if (inFlight.current) return
    inFlight.current = true
    setLastName(name)
    try {
      const result = await createEntry(currentFolder, name)
      if (!result.ok) {
        toast.error(t('sidebar.createFailed', { name, error: result.error }))
      } else if (!item.isDirectory) {
        useSourceControlStore.getState().selectFile(result.path)
        openFileTab(result.path)
      }
    } finally {
      inFlight.current = false
    }
  }, [createEntry, currentFolder, item.isDirectory, t])

  return (
    <div
      className="flex w-full items-center gap-1 py-[3px] pr-2 text-left text-[15px]"
      style={{ paddingLeft: `${item.depth * 8 + 8}px` }}
    >
      <span className="w-3.5 shrink-0" />
      {item.isDirectory ? <FolderIcon name={lastName} size={15} /> : <FileIcon name={lastName} size={15} />}
      <InlineNameInput defaultValue={lastName} isDirectory={item.isDirectory} onCommit={commit} onCancel={cancelDraft} />
    </div>
  )
}

const EXPAND_HOVER_DELAY = 500
/** Second click inside this window enters the folder instead of toggling it. */
const DOUBLE_CLICK_MS = 400
/** Single click waits this long before expanding or collapsing. */
const FOLDER_OPEN_DELAY_MS = 100
/** File click waits out a second click so double-click can open a new tab. */
const FILE_OPEN_DELAY_MS = 200
/** How long the pointer rests on a file before its preview is read ahead. */
const PREFETCH_DWELL_MS = 80
export const autoExpandedDirs = new Set<string>()

import { getTargetDir, treeDragOverEffect, isTreeOrFileDrag, planTreeDrop, readDroppedSources, toAbsolutePath, internalDragSource, TREE_ENTRIES_MIME, type TreeDragEntry } from './drag-drop-utils'
import { buildDragImagePng, preloadDragIcons, loadIconFromSvgElement } from './drag-image-builder'
import { remoteDownloadUrl } from './remote-drag-out'
import { useOpenWithMenu } from '@/components/mcp-apps/open-with-menu'
import { absoluteFilePath } from '@/components/chat/file-chip-context-menu'
import { lastTouchedPane } from '@/stores/chat-store/session-scope'

preloadDragIcons()

/** Save a remote entry into Downloads; a folder takes a while, so the toast tracks it. */
function downloadRemoteEntry(folder: string, path: string, name: string, t: TFunction): void {
  const done = window.app.downloadRemoteEntry(folder, path).then((result) => {
    if (!result.ok) throw new Error(result.error)
  })
  toast.promise(done, {
    loading: t('sidebar.downloading', { name }),
    success: t('sidebar.downloaded', { name }),
    error: (err: Error) => t('sidebar.downloadFailed', { name, error: err.message }),
  })
}

export const TreeRow = memo(function TreeRow({
  item,
  currentFolder,
  isSelected,
  isRenaming,
  isRevealed,
  onDeleteRequest,
}: {
  item: VisibleItem
  currentFolder: string
  isSelected: boolean
  isRenaming: boolean
  isRevealed: boolean
  onDeleteRequest: (item: VisibleItem) => void
}) {
  const { t } = useTranslation()
  const toggleDir = useFileTreeStore((s) => s.toggleDir)
  const setRenamingPath = useFileTreeStore((s) => s.setRenamingPath)
  const startDraft = useFileTreeStore((s) => s.startDraft)
  const dropIntoTree = useFileTreeStore((s) => s.dropIntoTree)
  const setDragOverPath = useFileTreeStore((s) => s.setDragOverPath)
  const colorClass = getStatusClass(item.gitIndex, item.gitWorktree)

  const targetDir = getTargetDir(item.path, item.isDirectory)

  const expandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dragIconRef = useRef<HTMLImageElement | null>(null)
  const clickTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const prefetchTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    return () => {
      if (expandTimerRef.current) clearTimeout(expandTimerRef.current)
      clearTimeout(clickTimer.current)
      clearTimeout(openTimer.current)
      clearTimeout(prefetchTimer.current)
    }
  }, [])

  // A pointer resting on a file usually opens it; a pointer crossing the tree does not.
  const handlePointerEnter = useCallback(() => {
    if (item.isDirectory) return
    prefetchTimer.current = setTimeout(() => prefetchFilePreview(currentFolder, item.path), PREFETCH_DWELL_MS)
  }, [item.isDirectory, item.path, currentFolder])
  const handlePointerLeave = useCallback(() => clearTimeout(prefetchTimer.current), [])

  const cancelFolderOpen = useCallback(() => {
    clearTimeout(openTimer.current)
    openTimer.current = undefined
  }, [])

  const handleClick = useCallback(() => {
    if (isRenaming) return
    if (Date.now() - internalDragSource.lastEndMs < 200) return
    if (item.isDirectory) {
      // The 400ms window stays armed. A second click inside it enters the
      // folder; the open itself waits 100ms so a faster double-click never
      // flashes the children.
      if (clickTimer.current) {
        cancelFolderOpen()
        void useFileTreeStore.getState().enterFolder(currentFolder, item.path)
        return
      }
      clickTimer.current = setTimeout(() => {
        clickTimer.current = undefined
      }, DOUBLE_CLICK_MS)
      openTimer.current = setTimeout(() => {
        openTimer.current = undefined
        toggleDir(currentFolder, item.path)
      }, FOLDER_OPEN_DELAY_MS)
      return
    }
    clearTimeout(clickTimer.current)
    clickTimer.current = setTimeout(() => {
      useSourceControlStore.getState().selectFile(item.path)
      openFileTab(item.path)
    }, FILE_OPEN_DELAY_MS)
  }, [item.path, item.isDirectory, currentFolder, toggleDir, isRenaming, cancelFolderOpen])

  const handleDoubleClick = useCallback(() => {
    if (isRenaming) return
    if (item.isDirectory) {
      cancelFolderOpen()
      void useFileTreeStore.getState().enterFolder(currentFolder, item.path)
      return
    }
    clearTimeout(clickTimer.current)
    openNewFileTab(item.path)
  }, [item.path, item.isDirectory, currentFolder, isRenaming, cancelFolderOpen])

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return
    const target = e.currentTarget as HTMLElement
    const svgs = target.querySelectorAll<SVGElement>('svg')
    const iconSvg = item.isDirectory ? svgs[1] : svgs[0]
    if (iconSvg) dragIconRef.current = loadIconFromSvgElement(iconSvg)
  }, [item.isDirectory])

  const handleDragStart = useCallback((e: React.DragEvent) => {
    const remote = parseRemoteProjectKey(currentFolder) !== null
    internalDragSource.active = true
    internalDragSource.remoteFolder = remote ? currentFolder : null
    const cleanup = () => {
      internalDragSource.active = false
      internalDragSource.remoteFolder = null
      internalDragSource.lastEndMs = Date.now()
      // A native drag swallows the mouseup; an in-page drag ends with dragend.
      document.removeEventListener(remote ? 'dragend' : 'mouseup', cleanup)
      document.removeEventListener('dragend', cleanup)
    }
    document.addEventListener(remote ? 'dragend' : 'mouseup', cleanup)
    document.addEventListener('dragend', cleanup)
    if (remote) {
      // The row has no local file: drag it in-page instead of downloading it first.
      const entry: TreeDragEntry = { folder: currentFolder, path: item.path, isDirectory: item.isDirectory }
      e.dataTransfer.effectAllowed = 'copyMove'
      e.dataTransfer.setData(TREE_ENTRIES_MIME, JSON.stringify([entry]))
      const downloadUrl = remoteDownloadUrl(entry)
      if (downloadUrl) e.dataTransfer.setData('DownloadURL', downloadUrl)
      return
    }
    e.preventDefault()
    const absPath = toAbsolutePath(currentFolder, item.path)
    const dragImage = buildDragImagePng(item.name, item.isDirectory, dragIconRef.current)
    if (dragImage) {
      window.app.startDrag([absPath], { png: dragImage.buffer, scaleFactor: dragImage.scaleFactor })
    } else {
      window.app.startDrag([absPath])
    }
  }, [item.path, item.name, item.isDirectory, currentFolder])

  const clearExpandTimer = useCallback(() => {
    if (expandTimerRef.current) {
      clearTimeout(expandTimerRef.current)
      expandTimerRef.current = null
    }
  }, [])

  const isAcceptedDrag = useCallback((e: React.DragEvent) => isTreeOrFileDrag(e.dataTransfer), [])

  // `dragenter` bubbles from every child element, and rows unmount mid-drag (virtualizer
  // scroll, auto-expand), so an enter/leave counter drifts and strands the highlight.
  // Compare against the store instead — re-entering the same target is a no-op.
  const handleDragEnter = useCallback((e: React.DragEvent) => {
    if (!isAcceptedDrag(e)) return
    e.preventDefault()
    if (useFileTreeStore.getState().dragOverPath === targetDir) return
    setDragOverPath(targetDir)
    if (item.isDirectory && !item.isExpanded) {
      clearExpandTimer()
      expandTimerRef.current = setTimeout(() => {
        autoExpandedDirs.add(item.path)
        toggleDir(currentFolder, item.path)
      }, EXPAND_HOVER_DELAY)
    }
  }, [item.isDirectory, item.isExpanded, item.path, targetDir, currentFolder, toggleDir, isAcceptedDrag, setDragOverPath, clearExpandTimer])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    const next = e.relatedTarget as Node | null
    if (next && e.currentTarget.contains(next)) return
    clearExpandTimer()
  }, [clearExpandTimer])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!isAcceptedDrag(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = treeDragOverEffect(currentFolder, e.altKey)
  }, [isAcceptedDrag, currentFolder])

  const handleDrop = useCallback((e: React.DragEvent) => {
    setDragOverPath(null)
    clearExpandTimer()

    const sources = readDroppedSources(e.dataTransfer, window.app.getPathForFile)
    if (!sources.paths.length) return
    e.preventDefault()
    e.stopPropagation()

    const plan = planTreeDrop(sources, currentFolder, toAbsolutePath(currentFolder, targetDir), e.altKey)
    void dropIntoTree(currentFolder, targetDir, plan).then((error) => {
      if (error) toast.error(t('sidebar.dropFailed', { error }))
    })
  }, [targetDir, currentFolder, dropIntoTree, t, clearExpandTimer, setDragOverPath])

  const rowContent = (
    <button
      draggable={!isRenaming}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onMouseDown={handleMouseDown}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onDragStart={handleDragStart}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className={cn(
        'flex w-full items-center gap-1 py-[3px] pr-2 text-left text-[15px] transition-colors hover:bg-sidebar-hover',
        !item.isDirectory && isSelected && 'bg-sidebar-accent sidebar-selected',
        isRevealed && 'bg-sidebar-accent sidebar-selected ring-1 ring-inset ring-primary/40',
      )}
      style={{ paddingLeft: `${item.depth * 8 + 8}px` }}
    >
      {item.isDirectory ? (
        <ChevronRight className={cn(
          'size-3.5 shrink-0 text-sidebar-foreground/70 transition-transform duration-150',
          item.isExpanded && 'rotate-90',
        )} />
      ) : (
        <span className="w-3.5 shrink-0" />
      )}
      {item.isDirectory ? <FolderIcon name={item.name} size={15} /> : <FileIcon name={item.name} size={15} />}
      {isRenaming ? (
        <InlineRenameInput item={item} currentFolder={currentFolder} />
      ) : (
        <span className={cn('min-w-0 truncate', colorClass)}>{item.name}</span>
      )}
    </button>
  )

  const openWith = useOpenWithMenu(item.isDirectory ? undefined : absoluteFilePath(item.path, currentFolder), {
    scope: lastTouchedPane(),
    openInSuperOne: () => { useSourceControlStore.getState().selectFile(item.path); openFileTab(item.path) },
  })

  const menuItems: AdaptiveMenuEntry[] = [
    { kind: 'item', id: 'addToChat', label: t('sidebar.contextMenu.addToChat'), icon: AtSign, onSelect: () => {
      chatInputAPI.insertMention?.(
        item.isDirectory ? 'directory' : 'file',
        item.isDirectory ? `${item.path}/` : item.path,
        item.name,
      )
    } },
    ...(!item.isDirectory && isHtmlFilePath(item.name)
      ? [{
          kind: 'item' as const,
          id: 'previewInBrowser',
          label: t('sidebar.contextMenu.previewInBrowser'),
          icon: Globe,
          onSelect: () => openBrowserTab(toLocalFileUrl(`${currentFolder}/${item.path}`)),
        }]
      : []),
    { kind: 'item', id: 'copyPath', label: t('sidebar.contextMenu.copyPath'), icon: Copy, onSelect: () => navigator.clipboard.writeText(`${currentFolder}/${item.path}`) },
    { kind: 'item', id: 'copyRelativePath', label: t('sidebar.contextMenu.copyRelativePath'), icon: Copy, onSelect: () => navigator.clipboard.writeText(item.path) },
    // A remote entry has no local folder to reveal; offer its download instead.
    parseRemoteProjectKey(currentFolder)
      ? { kind: 'item', id: 'download', label: t('sidebar.contextMenu.download'), icon: Download, onSelect: () => downloadRemoteEntry(currentFolder, item.path, item.name, t) }
      : { kind: 'item', id: 'openFolder', label: t('sidebar.contextMenu.openFolder'), icon: FolderOpen, onSelect: () => window.app.showInFolder(currentFolder, item.path) },
    { kind: 'separator' },
    // Rename, then Open With (files) or create inside this folder (folders).
    { kind: 'item', id: 'rename', label: t('sidebar.contextMenu.renameFile'), icon: Pencil, onSelect: () => setRenamingPath(item.path) },
    ...openWith.entries,
    ...(item.isDirectory
      ? [
          { kind: 'item' as const, id: 'newFile', label: t('sidebar.contextMenu.newFile'), icon: FilePlus, onSelect: () => startDraft(currentFolder, item.path, 'file') },
          { kind: 'item' as const, id: 'newFolder', label: t('sidebar.contextMenu.newFolder'), icon: FolderPlus, onSelect: () => startDraft(currentFolder, item.path, 'directory') },
        ]
      : []),
    { kind: 'separator' },
    { kind: 'item', id: 'delete', label: t('sidebar.contextMenu.delete'), icon: Trash2, destructive: true, onSelect: () => onDeleteRequest(item) },
  ]

  return (
    <AdaptiveContextMenu items={menuItems} onOpen={openWith.prefetch}>
      {rowContent}
    </AdaptiveContextMenu>
  )
}, (prev, next) =>
  prev.item.path === next.item.path &&
  // Entering a folder rebases depth while the path stays the same.
  prev.item.depth === next.item.depth &&
  prev.item.isExpanded === next.item.isExpanded &&
  prev.item.gitIndex === next.item.gitIndex &&
  prev.item.gitWorktree === next.item.gitWorktree &&
  prev.item.hasChildren === next.item.hasChildren &&
  prev.isSelected === next.isSelected &&
  prev.isRenaming === next.isRenaming &&
  prev.isRevealed === next.isRevealed &&
  prev.currentFolder === next.currentFolder
)
