import { useEffect, useEffectEvent, useCallback, useRef, useState, useMemo, type DragEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { FilePlus, Folder, FolderPlus, GitCompare, LayoutList, Plus, RefreshCw, Search } from 'lucide-react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useAppStore, useEffectiveProjectRoot } from '@/stores/app'
import { projectDisplayName } from '@/lib/project-display-name'
import { useBotForProject } from '@/components/bots/use-active-bot'
import { BotFriendlyFileTree } from '@/components/bots/BotFriendlyFileTree'
import { useBotFileTreePref } from '@/stores/bot-file-tree-pref'
import { useFileTreeStore, type VisibleItem } from '@/stores/file-tree'
import { useSourceControlStore } from '@/stores/source-control'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { useEnvironmentServes } from '@/hooks/use-environment-serves'
import { TreeRow, DraftEntryRow, autoExpandedDirs } from './TreeRow'
import { FileTreeSearch } from './FileTreeSearch'
import { ancestorFolders, basename, buildChangedFileTree, parentDir, siblingDirectories } from './file-tree-focus'
import { projectFocusIcon, SidebarFocusBar, type FocusSwitchItem } from './SidebarFocusView'
import { prepareRemoteDragOut } from './remote-drag-out'
import { treeDragOverEffect, shouldCollapseAutoExpanded, computeDropOverlay, getDropTargetName, internalDragSource, isTreeOrFileDrag, planTreeDrop, readDroppedSources } from './drag-drop-utils'
import { Kbd } from '@superone/ui/components/ui/kbd'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { Button } from '@superone/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'

const EDGE_SCROLL_ZONE = 40
const EDGE_SCROLL_SPEED = 8

function useAutoScroll(scrollRef: RefObject<HTMLDivElement | null>) {
  const rafRef = useRef(0)
  const speedRef = useRef(0)

  const tick = useCallback(() => {
    const step = () => {
      const el = scrollRef.current
      if (!el || speedRef.current === 0) return
      el.scrollTop += speedRef.current
      rafRef.current = requestAnimationFrame(step)
    }
    step()
  }, [scrollRef])

  const update = useCallback((clientY: number) => {
    const el = scrollRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const top = clientY - rect.top
    const bottom = rect.bottom - clientY

    let speed = 0
    if (top < EDGE_SCROLL_ZONE) speed = -EDGE_SCROLL_SPEED
    else if (bottom < EDGE_SCROLL_ZONE) speed = EDGE_SCROLL_SPEED

    if (speed !== 0 && speedRef.current === 0) {
      speedRef.current = speed
      rafRef.current = requestAnimationFrame(tick)
    } else {
      speedRef.current = speed
    }
  }, [scrollRef, tick])

  const stop = useCallback(() => {
    speedRef.current = 0
    cancelAnimationFrame(rafRef.current)
  }, [])

  useEffect(() => () => { cancelAnimationFrame(rafRef.current) }, [])

  return { update, stop }
}

interface DeleteTarget {
  path: string
  name: string
  isDirectory: boolean
}

function FileTreeActions({
  fileRoot,
  focusPath,
  isRemote,
  servesFiles,
  refreshing,
  changesOnly,
  onRefresh,
  onToggleChanges,
  onSearch,
}: {
  fileRoot: string | null
  focusPath: string
  isRemote: boolean
  servesFiles: boolean
  refreshing: boolean
  changesOnly: boolean
  onRefresh: () => void
  onToggleChanges: () => void
  onSearch: () => void
}) {
  const { t } = useTranslation()
  const startDraft = useFileTreeStore((s) => s.startDraft)
  // The menu returns focus to this button on a timeout. Starting the draft
  // before that focuses the empty name and the blur cancels it.
  const openDraft = (kind: 'file' | 'directory') => {
    if (!fileRoot) return
    const root = fileRoot
    window.setTimeout(() => {
      window.setTimeout(() => { void startDraft(root, focusPath, kind) }, 0)
    }, 0)
  }
  return (
    <>
      {isRemote && servesFiles && (
        <IconButton
          size="sm"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label={t('sidebar.refreshFiles')}
        >
          <RefreshCw className={refreshing ? 'animate-spin' : undefined} />
        </IconButton>
      )}
      {fileRoot && servesFiles && (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton size="sm" aria-label={t('sidebar.newEntry')} data-testid="file-tree-new">
                <Plus />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => openDraft('file')}>
                <FilePlus />
                {t('sidebar.contextMenu.newFile')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => openDraft('directory')}>
                <FolderPlus />
                {t('sidebar.contextMenu.newFolder')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <IconButton
            size="sm"
            aria-pressed={changesOnly}
            data-testid="file-tree-changes-only"
            className={changesOnly ? 'bg-sidebar-accent text-sidebar-accent-foreground' : undefined}
            onClick={onToggleChanges}
            aria-label={t('sidebar.showChangedFiles')}
          >
            <GitCompare />
          </IconButton>
          <IconButton size="sm" onClick={onSearch} aria-label={t('sidebar.search.placeholder')}>
            <Search />
          </IconButton>
        </>
      )}
    </>
  )
}

export function FileTree() {
  const { t } = useTranslation()
  const currentFolder = useAppStore((s) => s.currentFolder)
  const fileRoot = useEffectiveProjectRoot()
  const loading = useFileTreeStore((s) => s.loading)
  const storeList = useFileTreeStore((s) => s._visibleList)
  const focusPath = useFileTreeStore((s) => s.focusPath)
  const visibleVersion = useFileTreeStore((s) => s._visibleVersion)
  const fetchTree = useFileTreeStore((s) => s.fetchTree)
  const refreshTree = useFileTreeStore((s) => s.refreshTree)
  const enterFolder = useFileTreeStore((s) => s.enterFolder)
  const renamingPath = useFileTreeStore((s) => s.renamingPath)
  const toggleDir = useFileTreeStore((s) => s.toggleDir)
  const dropIntoTree = useFileTreeStore((s) => s.dropIntoTree)
  const setDragOverPath = useFileTreeStore((s) => s.setDragOverPath)
  const dragOverPath = useFileTreeStore((s) => s.dragOverPath)
  const deleteFile = useFileTreeStore((s) => s.deleteFile)
  const revealedPath = useFileTreeStore((s) => s.revealedPath)
  const clearRevealed = useFileTreeStore((s) => s.clearRevealed)
  const selectedFile = useSourceControlStore((s) => s.selectedFile)
  const gitFiles = useSourceControlStore((s) => s.files)
  const recentFolders = useAppStore((s) => s.recentFolders)
  const activeBot = useBotForProject(currentFolder)
  const showBotRawFiles = useBotFileTreePref((s) => s.showBotRawFiles)
  const setShowBotRawFiles = useBotFileTreePref((s) => s.setShowBotRawFiles)
  const folderName = activeBot
    ? t('bots.sidebar.workspaceTitle', { name: activeBot.name })
    : (projectDisplayName(recentFolders, currentFolder) || 'Project')
  // Remote projects have no file watcher (fs.watch cannot follow a `remote:` key),
  // so the tree only refreshes when a turn ends — offer a manual refresh there.
  const isRemote = !!fileRoot && parseRemoteProjectKey(fileRoot) !== null
  const servesFiles = useEnvironmentServes(fileRoot, 'workspace.listDir')
  useEffect(() => {
    if (isRemote) prepareRemoteDragOut()
  }, [isRemote])

  const scrollRef = useRef<HTMLDivElement>(null)
  const dropZoneRef = useRef<HTMLDivElement>(null)
  const [externalDragOver, setExternalDragOver] = useState(false)
  const [altKeyHeld, setAltKeyHeld] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null)
  const [searching, setSearching] = useState(false)
  const [changesOnly, setChangesOnly] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const visibleList = useMemo(() => {
    if (!changesOnly) return storeList
    const changed = buildChangedFileTree(gitFiles, focusPath)
    const draft = storeList.find((item) => item.isDraft)
    return draft ? [draft, ...changed] : changed
  }, [changesOnly, storeList, gitFiles, focusPath])
  const parentPath = focusPath ? parentDir(focusPath) : ''
  const parentName = parentPath ? basename(parentPath) : folderName

  const siblingItems = useMemo((): FocusSwitchItem[] => {
    if (!focusPath || !fileRoot) return []
    const dirs = siblingDirectories(useFileTreeStore.getState().nodes, focusPath)
    const listed = dirs.length > 0 ? dirs : [{ path: focusPath, name: basename(focusPath) }]
    return listed.map((dir) => ({
      id: dir.path,
      label: dir.name,
      current: dir.path === focusPath,
      icon: projectFocusIcon({ open: dir.path === focusPath }),
      onSelect: () => { void enterFolder(fileRoot, dir.path) },
    }))
    // `nodes` is mutated in place; visibleVersion is the store's signal that it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- visibleVersion re-reads the in-place-mutated nodes map
  }, [focusPath, fileRoot, enterFolder, visibleVersion])

  const levelItems = useMemo((): FocusSwitchItem[] => {
    if (!focusPath || !fileRoot) return []
    const ancestors = ancestorFolders(focusPath)
    // Nearest parent first, project root last. The root stays in the menu so one
    // folder deep uses the same hover menu as a deeper folder.
    return [...ancestors].reverse().map((path) => ({
      id: path || 'project',
      label: path ? basename(path) : folderName,
      icon: <Folder className="size-4 shrink-0" aria-hidden />,
      onSelect: () => { void enterFolder(fileRoot, path) },
    }))
  }, [focusPath, fileRoot, folderName, enterFolder])

  const autoScroll = useAutoScroll(scrollRef)

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns a mutable instance the compiler cannot memoize; this list stays uncompiled
  const virtualizer = useVirtualizer({
    count: visibleList.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 28,
    overscan: 10,
    getItemKey: (index) => visibleList[index]?.path ?? index,
  })

  const traceFetchTree = useEffectEvent((root: typeof fileRoot) => {
    window.app.trace?.('agent.store', 'FileTree:fetchTree', { currentFolder, fileRoot: root })
  })
  useEffect(() => {
    traceFetchTree(fileRoot)
    if (fileRoot) fetchTree(fileRoot)
  }, [fileRoot, fetchTree])

  useEffect(() => {
    if (!fileRoot || autoExpandedDirs.size === 0) return
    for (const dir of autoExpandedDirs) {
      if (shouldCollapseAutoExpanded(dir, dragOverPath)) {
        toggleDir(fileRoot, dir)
        autoExpandedDirs.delete(dir)
      }
    }
  }, [dragOverPath, fileRoot, toggleDir])

  const resetDragState = useCallback(() => {
    setExternalDragOver(false)
    setAltKeyHeld(false)
    setDragOverPath(null)
    autoExpandedDirs.clear()
    autoScroll.stop()
  }, [setDragOverPath, autoScroll])

  useEffect(() => {
    document.addEventListener('mouseup', resetDragState)
    document.addEventListener('dragend', resetDragState)
    return () => {
      document.removeEventListener('mouseup', resetDragState)
      document.removeEventListener('dragend', resetDragState)
    }
  }, [resetDragState])

  // Rows unmount mid-drag (virtualizer scroll, auto-expand), so their pending `dragleave`
  // never fires and the tree can miss the pointer leaving. Watch the document instead:
  // any drag activity outside the drop zone — or a drag that left the window entirely —
  // retires the overlay.
  useEffect(() => {
    if (!externalDragOver) return
    const clearIfOutside = (e: globalThis.DragEvent) => {
      const node = e.target as Node | null
      if (node && dropZoneRef.current?.contains(node)) return
      resetDragState()
    }
    const clearIfLeftWindow = (e: globalThis.DragEvent) => {
      if (!e.relatedTarget) resetDragState()
    }
    document.addEventListener('dragover', clearIfOutside)
    document.addEventListener('drop', clearIfOutside)
    document.addEventListener('dragleave', clearIfLeftWindow)
    return () => {
      document.removeEventListener('dragover', clearIfOutside)
      document.removeEventListener('drop', clearIfOutside)
      document.removeEventListener('dragleave', clearIfLeftWindow)
    }
  }, [externalDragOver, resetDragState])

  useEffect(() => {
    setSearching(false)
    setChangesOnly(false)
  }, [fileRoot])

  useEffect(() => {
    if (!changesOnly || !fileRoot) return
    void useSourceControlStore.getState().fetchFiles(fileRoot)
  }, [changesOnly, fileRoot])

  // Scroll to a newly revealed path with the list as it is at that moment.
  const scrollToRevealed = useEffectEvent((path: string) => {
    const index = visibleList.findIndex((v) => v.path === path)
    if (index >= 0) virtualizer.scrollToIndex(index, { align: 'center' })
  })
  useEffect(() => {
    if (!revealedPath) return
    scrollToRevealed(revealedPath)
    const timer = setTimeout(clearRevealed, 2000)
    return () => clearTimeout(timer)
  }, [revealedPath, clearRevealed])

  const dropOverlay = useMemo(
    () => computeDropOverlay(dragOverPath, visibleList.map((v) => v.path), 28),
    [dragOverPath, visibleList],
  )

  const dropTargetName = useMemo(
    () => getDropTargetName(dragOverPath, folderName),
    [dragOverPath, folderName],
  )

  const isFileDrag = useCallback((e: DragEvent) => isTreeOrFileDrag(e.dataTransfer), [])

  const handleContainerDragEnter = useCallback((e: DragEvent) => {
    if (!isFileDrag(e)) return
    e.preventDefault()
    if (!internalDragSource.active) setExternalDragOver(true)
  }, [isFileDrag])

  const handleContainerDragLeave = useCallback((e: DragEvent) => {
    if (!isFileDrag(e)) return
    // `dragleave` bubbles from every descendant; only the one that hands the pointer
    // to a node outside the tree (or out of the window, relatedTarget === null) counts.
    const next = e.relatedTarget as Node | null
    if (next && dropZoneRef.current?.contains(next)) return
    resetDragState()
  }, [isFileDrag, resetDragState])

  const handleContainerDragOver = useCallback((e: DragEvent) => {
    autoScroll.update(e.clientY)
    if (isFileDrag(e)) {
      e.preventDefault()
      e.dataTransfer.dropEffect = treeDragOverEffect(fileRoot, e.altKey)
      setAltKeyHeld(e.altKey)
    }
  }, [isFileDrag, autoScroll, fileRoot])

  const handleContainerDrop = useCallback((e: DragEvent) => {
    resetDragState()

    if (!fileRoot || e.defaultPrevented) return
    const sources = readDroppedSources(e.dataTransfer, window.app.getPathForFile)
    if (!sources.paths.length) return
    e.preventDefault()
    const plan = planTreeDrop(sources, fileRoot, fileRoot, e.altKey)
    void dropIntoTree(fileRoot, '', plan).then((error) => {
      if (error) toast.error(t('sidebar.dropFailed', { error }))
    })
  }, [fileRoot, dropIntoTree, t, resetDragState])

  const handleDeleteRequest = useCallback((item: VisibleItem) => {
    setDeleteTarget({ path: item.path, name: item.name, isDirectory: item.isDirectory })
  }, [])

  const confirmDelete = useCallback(() => {
    if (!fileRoot || !deleteTarget) return
    deleteFile(fileRoot, deleteTarget.path)
    setDeleteTarget(null)
  }, [fileRoot, deleteTarget, deleteFile])

  const handleRefresh = useCallback(async () => {
    if (!fileRoot) return
    setRefreshing(true)
    try {
      await Promise.all([
        refreshTree(fileRoot),
        changesOnly ? useSourceControlStore.getState().fetchFiles(fileRoot) : Promise.resolve(),
      ])
    } finally {
      setRefreshing(false)
    }
  }, [fileRoot, refreshTree, changesOnly])

  const isEmpty = visibleList.length === 0 && !loading

  const actions = (
    <>
      {activeBot && showBotRawFiles && (
        <IconButton
          size="sm"
          tooltip={t('bots.filesTree.showFriendly')}
          aria-label={t('bots.filesTree.showFriendly')}
          data-bot-file-tree-toggle-friendly=""
          onClick={() => setShowBotRawFiles(false)}
        >
          <LayoutList className="size-3.5" />
        </IconButton>
      )}
      <FileTreeActions
        fileRoot={fileRoot}
        focusPath={focusPath}
        isRemote={isRemote}
        servesFiles={servesFiles}
        refreshing={refreshing}
        changesOnly={changesOnly}
        onRefresh={() => { void handleRefresh() }}
        onToggleChanges={() => setChangesOnly((on) => !on)}
        onSearch={() => {
          setSearching(true)
          if (fileRoot) void useSourceControlStore.getState().fetchFiles(fileRoot)
        }}
      />
    </>
  )

  if (activeBot && !showBotRawFiles && fileRoot) {
    return <BotFriendlyFileTree botId={activeBot.id} botName={activeBot.name} fileRoot={fileRoot} />
  }

  if (searching && fileRoot) {
    return <FileTreeSearch projectRoot={fileRoot} scopeDir={focusPath} onClose={() => setSearching(false)} />
  }

  return (
    <div className="flex h-full flex-col">
      {focusPath ? (
        <SidebarFocusBar
          title={basename(focusPath)}
          siblings={siblingItems}
          levels={levelItems}
          menuLabel={t('sidebar.focusSwitchFolder')}
          actions={actions}
          backLabel={t('sidebar.parentFolder', { name: parentName })}
          onBack={() => { if (fileRoot) void enterFolder(fileRoot, parentPath) }}
        />
      ) : (
        <div className="flex items-center gap-1 px-3 py-1.5">
          <span className="min-w-0 flex-1 truncate text-md font-medium text-sidebar-foreground/70">
            {folderName}
          </span>
          {actions}
        </div>
      )}

      <div
        ref={dropZoneRef}
        data-testid="file-tree-dropzone"
        className="relative min-h-0 flex-1"
        onDragEnter={handleContainerDragEnter}
        onDragLeave={handleContainerDragLeave}
        onDragOver={handleContainerDragOver}
        onDrop={handleContainerDrop}
      >
        {isEmpty ? (
          <div className="flex h-full items-center justify-center p-4 text-xs text-sidebar-foreground/50">
            {changesOnly ? t('sidebar.noChangedFiles') : servesFiles ? t('sidebar.noFiles') : t('sidebar.filesUnavailable')}
          </div>
        ) : (
          <ScrollArea
            type="scroll"
            edgeFade
            viewportRef={scrollRef}
            className="sidebar-scroll h-full min-h-0 [&_[data-slot=scroll-area-viewport]]:overscroll-contain"
          >
            <div
              style={{ height: `${virtualizer.getTotalSize() + 40}px`, position: 'relative' }}
            >
              {virtualizer.getVirtualItems().map((vRow) => {
                const item = visibleList[vRow.index]
                if (!item) return null
                return (
                  <div
                    key={vRow.key}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                  >
                    {item.isDraft ? (
                      <DraftEntryRow item={item} currentFolder={fileRoot!} />
                    ) : (
                      <TreeRow
                        item={item}
                        currentFolder={fileRoot!}
                        isSelected={selectedFile === item.path}
                        isRenaming={renamingPath === item.path}
                        isRevealed={revealedPath === item.path}
                        onDeleteRequest={handleDeleteRequest}
                      />
                    )}
                  </div>
                )
              })}

              {dropOverlay && (
                <div
                  className="pointer-events-none absolute left-0 right-0 rounded-sm border border-primary/40 bg-primary/5"
                  style={{ top: dropOverlay.top, height: dropOverlay.height }}
                />
              )}
            </div>
          </ScrollArea>
        )}

        {externalDragOver && (
          <>
            {/* Outer ring says "this tree accepts the drop"; the row overlay above says
                *where* it lands. Keep this one flat — a filled/blurred mask here competes
                with the row highlight and reads as two stacked drop zones. */}
            <div className="pointer-events-none absolute inset-0 z-10 rounded-md border-2 border-dashed border-primary/40" />
            {/* `bg-primary`, NOT a sidebar surface token. `--sidebar-accent` is the vivid
                fill only in light mode; `.dark` redefines it to oklch(0.30 0 0), so the pill
                painted near-black on a near-black sidebar. `--primary` stays saturated at
                L 0.55 in both modes and is not remapped by the [data-sidebar-inner] scope,
                so it clears the ground either way — and matches the ring and row overlay. */}
            <div className="pointer-events-none absolute bottom-3 left-1/2 z-10 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs text-primary-foreground shadow-lg">
              <span className="min-w-0 truncate font-medium">
                {altKeyHeld ? 'Move to' : 'Copy to'} {dropTargetName}
              </span>
              {!altKeyHeld && (
                <span className="flex shrink-0 items-center gap-1 whitespace-nowrap opacity-75">
                  Hold
                  <Kbd className="border border-current/40 bg-transparent text-inherit">
                    {navigator.platform.startsWith('Mac') ? 'option' : 'alt'}
                  </Kbd>
                  to move
                </span>
              )}
            </div>
          </>
        )}
      </div>

      <Dialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Move to Trash</DialogTitle>
            <DialogDescription>
              Are you sure you want to move &quot;{deleteTarget?.name}&quot; to the trash?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmDelete}>
              Move to Trash
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
