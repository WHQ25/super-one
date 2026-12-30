/**
 * Worktree chip from before the remote-nodes experiment. The status bar
 * shows this while `experimentalRemoteNodesEnabled` is off, next to the
 * separate branch chip. The experiment replaces both with one location chip.
 */

import { useEffect, useState, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { GitBranch, ChevronDown, Check, Monitor, Server, GitCommit, Circle } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { useActiveSession, useSessionScope } from '@/stores/chat'
import { useAppStore } from '@/stores/app'
import { useOnTurnCompleted } from '@/hooks/useOnTurnCompleted'
import type { GitDirtyStatus, GitInfoResult, WorktreeEntry, WorktreeInfo, WorktreeMode } from '@superone/shared/agent-types'
import { parseRemoteProjectKey, remoteActiveFileRoot } from '@superone/shared/remote-resource-key'
import { WorkDirIcon, WorkDirLabel, workDirTitle, type WorkDirState } from './work-dir-label'
import { WorktreeHandoffSection } from './WorktreeHandoffSection'
import { WorktreeAssignBranchSection } from './WorktreeAssignBranchSection'
import { WorktreeForkSection } from './WorktreeForkSection'
import { WorktreeEntryRow, WorktreeStatusHeader } from './WorktreeEntryRow'
import { readBranchLists } from './git-branch-lists'
import { DiffStat, sameDirty } from './DiffStat'

/** Match host path to UI activePath (may be remote:<conn>:<hostPath>). */
function sameWorktreePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  if (a === b) return true
  const ra = parseRemoteProjectKey(a)
  const rb = parseRemoteProjectKey(b)
  if (ra && rb) {
    return ra.connectionId === rb.connectionId && ra.path.replace(/\/$/, '') === rb.path.replace(/\/$/, '')
  }
  if (ra) return ra.path.replace(/\/$/, '') === b.replace(/\/$/, '')
  if (rb) return a.replace(/\/$/, '') === rb.path.replace(/\/$/, '')
  return a.replace(/\/$/, '') === b.replace(/\/$/, '')
}

interface WorkDirIndicatorProps {
  compact?: boolean
  isGitRepo?: boolean | null
}

interface WtMeta {
  dirty?: GitDirtyStatus
  shortHead: string
  baseBranch?: string | null
  isDetached: boolean
}

const CLEAN: GitDirtyStatus = { files: 0, insertions: 0, deletions: 0 }

/**
 * GIT_INFO omits `dirty` for a clean checkout, but this popover distinguishes
 * "known clean" (renders `clean` / the grey dot) from "unknown" (blank line):
 * a successful read with no changes is clean; a failed read stays undefined.
 */
const knownDirty = (info: GitInfoResult | null | undefined): GitDirtyStatus | undefined =>
  info && info.branch !== null ? (info.dirty ?? CLEAN) : undefined

export function WorkDirIndicatorClassic({ compact = false, isGitRepo }: WorkDirIndicatorProps) {
  const { t } = useTranslation()
  const scope = useSessionScope()
  const currentFolder = useAppStore((s) => s.currentFolder)
  const worktrees = useAppStore((s) => s._worktrees)
  const wtState = currentFolder ? worktrees[currentFolder] : undefined
  const sdkSession = useActiveSession((s) => s.session)
  const messageCount = useActiveSession((s) => s.messages.length)
  const isOldSession = sdkSession !== null || messageCount > 0
  const activeGitBranch = useActiveSession((s) => s._gitBranch)
  const activeSessionId = useActiveSession((s) => scope?.sessionId ?? s._activeSessionId)

  const [worktreeInfo, setWorktreeInfo] = useState<WorktreeInfo | null>(null)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [branches, setBranches] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [mainDirty, setMainDirty] = useState<GitDirtyStatus | undefined>()
  const [wtMetas, setWtMetas] = useState<Record<string, WtMeta>>({})
  const [checkedOutBranches, setCheckedOutBranches] = useState<Set<string>>(new Set())
  const [activeDirty, setActiveDirty] = useState<GitDirtyStatus | undefined>()

  const activePath = wtState?.activePath ?? null
  const activeGitPath = currentFolder && activePath ? remoteActiveFileRoot(currentFolder, activePath) : null
  /** Remote node project: same “Local” label, Server icon (vs Monitor on this machine). */
  const isRemoteProject = Boolean(currentFolder && parseRemoteProjectKey(currentFolder))
  const mainCheckoutState: WorkDirState = {
    kind: 'local',
    host: isRemoteProject ? 'remote' : 'machine',
  }
  const MainCheckoutIcon = isRemoteProject ? Server : Monitor
  const mainCheckoutLabel = t('tooltips.local')

  const refreshWorktreeInfo = useCallback(() => {
    if (!currentFolder || isGitRepo === false) return
    window.app.getWorktreeInfo(currentFolder).then(setWorktreeInfo).catch(() => {})
  }, [currentFolder, isGitRepo])

  // A freshly forked worktree must land in `entries` for `activeEntry` to
  // resolve and render the detached icon — so activePath is a dependency.
  // No folder or not a repo: drop the last worktree list during render, before it paints.
  if ((!currentFolder || isGitRepo === false) && worktreeInfo !== null) setWorktreeInfo(null)
  useEffect(() => {
    if (!currentFolder || isGitRepo === false) return
    let cancelled = false
    window.app.getWorktreeInfo(currentFolder).then((info) => {
      if (!cancelled) setWorktreeInfo(info)
    })
    return () => { cancelled = true }
  }, [currentFolder, isGitRepo, activePath])

  const refreshActiveDirty = useCallback(() => {
    if (!activeGitPath) return
    window.app.getGitInfo(activeGitPath, { stats: false }).then((info) => {
      const next = knownDirty(info)
      setActiveDirty((prev) => (sameDirty(prev, next) ? prev : next))
    }).catch(() => {})
  }, [activeGitPath])

  // The agent can also move the worktree's HEAD or attach a branch to a
  // detached checkout during a turn (`git switch -c` / `git checkout -b`), and
  // the file-watcher only covers the main checkout — so the entry list that
  // decides "detached vs branch" must be re-read at the same boundary as dirty.
  const refreshActiveWorktree = useCallback(() => {
    if (!activePath) return
    refreshActiveDirty()
    refreshWorktreeInfo()
  }, [activePath, refreshActiveDirty, refreshWorktreeInfo])

  // Event-driven, like the branch chip: read once for the worktree, then only
  // when a turn ends or the repo's HEAD moves.
  // No active worktree: drop its dirty state during render, before it paints.
  if (!activeGitPath && activeDirty !== undefined) setActiveDirty(undefined)
  useEffect(() => {
    if (!activeGitPath) return
    let cancelled = false
    window.app.getGitInfo(activeGitPath, { stats: false }).then((info) => {
      if (cancelled) return
      const next = knownDirty(info)
      setActiveDirty((prev) => (sameDirty(prev, next) ? prev : next))
    }).catch(() => {})
    const unsub = window.app.onGitHeadChange((evt) => {
      if (evt.folderPath === activePath || evt.folderPath === activeGitPath) refreshActiveWorktree()
    })
    return () => { cancelled = true; unsub() }
  }, [activePath, activeGitPath, refreshActiveWorktree])

  useOnTurnCompleted(refreshActiveWorktree)

  const headWatchTarget = activeGitPath || currentFolder
  useEffect(() => {
    if (!headWatchTarget || isGitRepo === false) return
    void window.app.startGitHeadWatch?.(headWatchTarget)
    return () => {
      void window.app.stopGitHeadWatch?.()
    }
  }, [headWatchTarget, isGitRepo])

  const loadPopoverData = useCallback(async () => {
    if (!currentFolder) return
    const [info, br, gitInfo, checkedOut] = await Promise.all([
      window.app.getWorktreeInfo(currentFolder),
      window.app.getGitBranches(currentFolder),
      window.app.getGitInfo(currentFolder),
      window.app.getCheckedOutBranches(currentFolder),
    ])
    setWorktreeInfo(info)
    setBranches(readBranchLists(br).local)
    setMainDirty(gitInfo?.dirty)
    setCheckedOutBranches(new Set(checkedOut))

    if (info?.entries?.length) {
      const nonMain = info.entries.filter((e) => !e.isMain)
      const metas: Record<string, WtMeta> = {}
      await Promise.all(nonMain.map(async (e) => {
        // Remote entries carry bare host paths. Route status to their node;
        // getRemoteGitInfo reads them under the owning project without registering a project.
        const gitPath = remoteActiveFileRoot(currentFolder, e.path)
        const wtInfo = await window.app.getGitInfo(gitPath).catch(() => null)
        metas[e.path] = {
          dirty: knownDirty(wtInfo),
          shortHead: e.head ? e.head.slice(0, 7) : '',
          isDetached: !e.branch,
        }
      }))
      setWtMetas(metas)
      if (activePath) {
        const activeEntry = nonMain.find((e) => sameWorktreePath(e.path, activePath))
        if (activeEntry) {
          const next = metas[activeEntry.path]?.dirty
          setActiveDirty((prev) => (sameDirty(prev, next) ? prev : next))
        }
      }
    } else {
      setWtMetas({})
    }
  }, [currentFolder, activePath])

  const openPopover = useCallback((open: boolean) => {
    if (!open && currentFolder) {
      const wt = useAppStore.getState()._worktrees[currentFolder]
      if (wt && wt.pendingBaseBranch && wt.pendingMode === 'branch' && !wt.pendingBranchName.trim()) {
        useAppStore.getState().clearPendingWorktree(currentFolder)
      }
    }
    setPopoverOpen(open)
    if (open) {
      setSearch('')
      void loadPopoverData()
    }
  }, [loadPopoverData, currentFolder])

  const handleSelectBase = useCallback((baseBranch: string) => {
    if (!currentFolder) return
    useAppStore.getState().setPendingWorktree(currentFolder, baseBranch)
  }, [currentFolder])

  const handleSwitchToLocal = useCallback(() => {
    if (!currentFolder) return
    setPopoverOpen(false)
    void useAppStore.getState().clearWorktree(currentFolder)
  }, [currentFolder])

  const handleSwitchToExisting = useCallback((entry: WorktreeEntry) => {
    if (!currentFolder) return
    setPopoverOpen(false)
    void useAppStore.getState().switchToExistingWorktree(currentFolder, entry.path, entry.branch || null)
  }, [currentFolder])

  const handleSetMode = useCallback((mode: WorktreeMode) => {
    if (!currentFolder) return
    useAppStore.getState().setPendingMode(currentFolder, mode)
  }, [currentFolder])

  const handleSetBranchName = useCallback((name: string) => {
    if (!currentFolder) return
    useAppStore.getState().setPendingBranchName(currentFolder, name)
  }, [currentFolder])

  const handleToggleCarry = useCallback(() => {
    if (!currentFolder || !wtState) return
    useAppStore.getState().setPendingCarryLocalChanges(currentFolder, !wtState.pendingCarryLocalChanges)
  }, [currentFolder, wtState])

  useEffect(() => {
    if (!currentFolder || !wtState?.pendingBaseBranch) return
    if (wtState.pendingMode !== 'attach') return
    if (!worktreeInfo) return
    const base = wtState.pendingBaseBranch
    if (!checkedOutBranches.has(base)) return
    useAppStore.getState().setPendingMode(currentFolder, 'branch')
  }, [currentFolder, wtState?.pendingBaseBranch, wtState?.pendingMode, worktreeInfo, checkedOutBranches])

  useEffect(() => {
    if (!currentFolder || !wtState?.pendingCarryLocalChanges) return
    if (mainDirty && mainDirty.files > 0) return
    useAppStore.getState().setPendingCarryLocalChanges(currentFolder, false)
  }, [currentFolder, wtState?.pendingCarryLocalChanges, mainDirty])

  const existingEntries = useMemo(() => {
    if (!worktreeInfo) return []
    return worktreeInfo.entries.filter((e) => !e.isMain)
  }, [worktreeInfo])

  const lowerSearch = search.trim().toLowerCase()
  const filteredExisting = useMemo(() => {
    if (!lowerSearch) return existingEntries
    return existingEntries.filter((e) => {
      const meta = wtMetas[e.path]
      const hay = [e.branch, meta?.shortHead, e.path].filter(Boolean).join(' ').toLowerCase()
      return hay.includes(lowerSearch)
    })
  }, [existingEntries, wtMetas, lowerSearch])

  const filteredBranches = useMemo(() => {
    if (!lowerSearch) return branches
    return branches.filter((b) => b.toLowerCase().includes(lowerSearch))
  }, [branches, lowerSearch])

  if (isGitRepo === false) {
    return (
      <div className="flex items-center gap-1 rounded-lg px-2 py-1" title={mainCheckoutLabel}>
        {compact ? (
          <MainCheckoutIcon className="size-3" />
        ) : (
          <span className="flex max-w-72 items-center gap-0.5 truncate">
            <MainCheckoutIcon className="inline size-3 align-middle" />
            <span className="ml-1">{mainCheckoutLabel}</span>
          </span>
        )}
      </div>
    )
  }

  // Don't hide the chip while worktree RPC is in flight — show Local optimistically.
  // Remote getWorktreeInfo was blocking the whole status-bar host icon for seconds.
  if (!worktreeInfo) {
    return (
      <div className="flex items-center gap-1 rounded-lg px-2 py-1" title={mainCheckoutLabel}>
        {compact ? (
          <MainCheckoutIcon className="size-3" />
        ) : (
          <span className="flex max-w-72 items-center gap-0.5 truncate">
            <MainCheckoutIcon className="inline size-3 align-middle" />
            <span className="ml-1">{mainCheckoutLabel}</span>
          </span>
        )}
      </div>
    )
  }

  const isPending = !!wtState?.pendingBaseBranch
  const isActive = !!wtState?.activePath
  const isInWorktree = isPending || isActive

  const activeEntry = isActive
    ? existingEntries.find((e) => sameWorktreePath(e.path, wtState!.activePath))
    : undefined
  const activeIsDetached = activeEntry ? !activeEntry.branch : false
  const activeShortHead = activeEntry?.head ? activeEntry.head.slice(0, 7) : ''

  const pendingMode = wtState?.pendingMode ?? 'branch'
  const pendingBranchName = wtState?.pendingBranchName ?? ''
  const pendingBase = wtState?.pendingBaseBranch ?? ''
  const pendingCarry = wtState?.pendingCarryLocalChanges ?? false

  const branchExists = pendingMode === 'branch' && pendingBranchName.trim().length > 0 && branches.includes(pendingBranchName.trim())

  const attachUnavailableReason = (b: string): string | null => {
    if (!worktreeInfo) return null
    if (!checkedOutBranches.has(b)) return null
    const mainEntry = worktreeInfo.entries.find((e) => e.isMain)
    if (mainEntry && mainEntry.branch === b) return t('chat.worktree.attachUnavailableMain')
    return t('chat.worktree.attachUnavailableOther')
  }

  const workDirState: WorkDirState = isActive
    ? (activeIsDetached
        ? { kind: 'activeDetached', hash: activeShortHead }
        : { kind: 'activeBranch', name: activeEntry?.branch ?? activeGitBranch ?? '' })
    : isPending
      ? (pendingMode === 'detach'
          ? { kind: 'createFrom', base: pendingBase }
          : pendingMode === 'attach'
            ? { kind: 'attachTo', base: pendingBase }
            : { kind: 'createBranch', name: pendingBranchName })
      : mainCheckoutState
  const titleText = workDirTitle(workDirState, t)
  const renderFullLabel = () => <WorkDirLabel state={workDirState} />

  const headingText = !isPending
    ? t('chat.worktree.createFromHeading')
    : pendingMode === 'attach'
      ? t('chat.worktree.attachToHeading')
      : pendingMode === 'detach'
        ? t('chat.worktree.detachAtHeading')
        : t('chat.worktree.createFromHeading')

  const showDirty = isActive && !!activeDirty
  const dirtyDot = showDirty ? (
    <Circle className={`size-1.5 ${activeDirty!.files > 0 ? 'fill-amber-500 text-amber-500' : 'fill-muted-foreground/40 text-muted-foreground/40'}`} />
  ) : null

  if (isOldSession) {
    return (
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger asChild>
          <button
            className="flex items-center gap-1 rounded-lg px-2 py-1 transition-colors hover:bg-muted hover:text-foreground"
            title={titleText}
          >
            {compact ? (
              <WorkDirIcon state={workDirState} className="size-3" />
            ) : (
              <span className="flex max-w-72 items-center gap-0.5 truncate">{renderFullLabel()}</span>
            )}
            {dirtyDot}
          </button>
        </PopoverTrigger>
        <PopoverContent
          className="w-80 overflow-y-auto p-0"
          align="start"
          side="top"
          avoidCollisions={false}
          style={{ maxHeight: 'var(--radix-popper-available-height)' }}
        >
          <WorktreeStatusHeader
            icon={!isActive ? MainCheckoutIcon : activeIsDetached ? GitCommit : GitBranch}
            label={!isActive
              ? mainCheckoutLabel
              : activeIsDetached
                ? activeShortHead
                : (activeEntry?.branch ?? activeGitBranch ?? '')}
            dirty={activeDirty}
          />

          {isActive && activePath && activeIsDetached && currentFolder && (
            <WorktreeAssignBranchSection
              folderPath={currentFolder}
              worktreePath={activePath}
              onAssigned={() => {
                void window.app.getWorktreeInfo(currentFolder).then(setWorktreeInfo)
                setPopoverOpen(false)
              }}
            />
          )}

          {isActive && activePath && (
            <WorktreeHandoffSection
              worktreePath={activePath}
              folderPath={currentFolder ?? undefined}
              dirty={activeDirty}
              onDone={() => setPopoverOpen(false)}
            />
          )}

          {!isActive && activeSessionId && currentFolder && (
            <WorktreeForkSection
              sessionId={activeSessionId}
              dirty={mainDirty}
              onForked={() => setPopoverOpen(false)}
            />
          )}
        </PopoverContent>
      </Popover>
    )
  }

  return (
    <Popover open={popoverOpen} onOpenChange={openPopover}>
      <PopoverTrigger asChild>
        <button
          className="flex items-center gap-1 rounded-lg px-2 py-1 transition-colors hover:bg-muted hover:text-foreground"
          title={titleText}
        >
          {compact ? (
            <WorkDirIcon state={workDirState} className="size-3" />
          ) : (
            <span className="flex max-w-72 items-center gap-0.5 truncate">{renderFullLabel()}</span>
          )}
          {!compact && <ChevronDown className={`size-3 transition-transform duration-200 ${popoverOpen ? 'rotate-180' : ''}`} />}
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-80 overflow-y-auto p-0"
        align="start"
        side="top"
        avoidCollisions={false}
        style={{ maxHeight: 'var(--radix-popper-available-height)' }}
      >
        <div className="flex flex-col">
          <div className="border-b px-3 py-2">
            <input
              type="text"
              className="w-full bg-transparent text-xs outline-none placeholder:text-muted-foreground"
              placeholder={t('chat.worktree.searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="max-h-80 overflow-y-auto">
            <button
              type="button"
              onClick={isInWorktree ? handleSwitchToLocal : undefined}
              disabled={!isInWorktree}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-xs hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent"
            >
              <MainCheckoutIcon className="size-3 shrink-0 text-muted-foreground" />
              <span className="flex-1 truncate text-left">{mainCheckoutLabel}</span>
              {!isInWorktree && <Check className="size-3 shrink-0 text-primary" />}
            </button>

            {filteredExisting.length > 0 && (
              <>
                <div className="border-t" />
                <div className="px-3 pt-2 text-xs uppercase text-muted-foreground">{t('chat.worktree.existingHeading')}</div>
                {filteredExisting.map((e) => {
                  const meta = wtMetas[e.path]
                  const detached = !e.branch
                  return (
                    <WorktreeEntryRow
                      key={e.path}
                      label={detached ? `${t('chat.worktree.detachedLabel')} ${meta?.shortHead ?? ''}` : e.branch!}
                      detached={detached}
                      dirty={meta?.dirty}
                      isCurrent={sameWorktreePath(e.path, wtState?.activePath)}
                      onClick={() => handleSwitchToExisting(e)}
                    />
                  )
                })}
              </>
            )}

            {filteredBranches.length > 0 && (
              <>
                <div className="border-t" />
                <div className="px-3 pt-2 text-xs uppercase text-muted-foreground">{headingText}</div>
                {filteredBranches.map((b) => {
                  const reason = pendingMode === 'attach' ? attachUnavailableReason(b) : null
                  const disabled = pendingMode === 'attach' && !!reason
                  const isSelected = wtState?.pendingBaseBranch === b
                  return (
                    <button
                      key={b}
                      type="button"
                      disabled={disabled}
                      onClick={() => !disabled && handleSelectBase(b)}
                      className="flex w-full items-start gap-2 px-3 py-1.5 text-xs hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
                    >
                      <GitBranch className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
                      <div className="flex flex-1 flex-col items-start min-w-0">
                        <span className="truncate">{b}</span>
                        {reason && <span className="truncate text-xs text-muted-foreground">{reason}</span>}
                      </div>
                      {isSelected && <Check className="mt-0.5 size-3 shrink-0 text-primary" />}
                    </button>
                  )
                })}
              </>
            )}

            {filteredExisting.length === 0 && filteredBranches.length === 0 && search.trim().length > 0 && (
              <div className="px-3 py-3 text-center text-xs text-muted-foreground">{t('chat.worktree.noMatches')}</div>
            )}
          </div>

          {isPending && (
            <div className="border-t p-3">
              <div className="mb-2 text-xs text-muted-foreground">
                {t('chat.worktree.baseBranchLabel')}: <span className="font-mono text-foreground">{pendingBase}</span>
              </div>
              <div className="mb-3 flex gap-1 rounded-md bg-muted p-0.5">
                <ModeButton active={pendingMode === 'branch'} onClick={() => handleSetMode('branch')}>{t('chat.worktree.modeBranch')}</ModeButton>
                {!attachUnavailableReason(pendingBase) && (
                  <ModeButton active={pendingMode === 'attach'} onClick={() => handleSetMode('attach')}>{t('chat.worktree.modeAttach')}</ModeButton>
                )}
                <ModeButton active={pendingMode === 'detach'} onClick={() => handleSetMode('detach')}>{t('chat.worktree.modeDetach')}</ModeButton>
              </div>

              {pendingMode === 'branch' && (
                <>
                  <label className="mb-1 block text-xs text-muted-foreground">{t('chat.worktree.branchNameLabel')}</label>
                  <input
                    type="text"
                    placeholder={t('chat.worktree.branchNamePlaceholder')}
                    value={pendingBranchName}
                    onChange={(e) => handleSetBranchName(e.target.value)}
                    className={`mb-2 w-full rounded-md border bg-background px-2 py-1.5 text-xs outline-none focus:ring-1 ${branchExists ? 'border-red-500 focus:ring-red-500' : 'border-input focus:ring-ring'}`}
                  />
                  {branchExists && (
                    <div className="mb-3 flex items-center justify-between rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-xs text-red-600 dark:text-red-400">
                      <span>{t('chat.worktree.branchExists', { name: pendingBranchName.trim() })}</span>
                      <button
                        type="button"
                        onClick={() => handleSetMode('attach')}
                        className="ml-2 rounded border border-current px-1.5 py-0.5 text-xs hover:bg-red-500/20"
                      >
                        {t('chat.worktree.switchToAttach')}
                      </button>
                    </div>
                  )}
                </>
              )}

              {pendingMode === 'attach' && (
                <div className="mb-3 rounded-md bg-muted px-2 py-2 text-xs text-muted-foreground">
                  {(() => {
                    const reason = attachUnavailableReason(pendingBase)
                    if (reason) return reason
                    return t('chat.worktree.attachInfo', { branch: pendingBase })
                  })()}
                </div>
              )}

              {pendingMode === 'detach' && (
                <div className="mb-3 rounded-md bg-muted px-2 py-2 text-xs text-muted-foreground">
                  {t('chat.worktree.detachInfo', {
                    branch: pendingBase,
                    hash: '...',
                  })}
                </div>
              )}

              {mainDirty && mainDirty.files > 0 && (
                <button
                  type="button"
                  onClick={handleToggleCarry}
                  className="flex w-full items-center gap-2 rounded-sm py-1 text-xs hover:bg-accent"
                >
                  <div className={`flex size-3.5 items-center justify-center rounded-sm border ${pendingCarry ? 'border-foreground bg-foreground' : 'border-muted-foreground'}`}>
                    {pendingCarry && <Check className="size-2.5 text-background" />}
                  </div>
                  <span>{t('chat.worktree.carryLocalChanges')}</span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    <DiffStat stat={mainDirty} />
                  </span>
                </button>
              )}

              <div className="mt-2 text-xs text-muted-foreground">{t('chat.worktree.lazyHint')}</div>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

interface ModeButtonProps {
  active: boolean
  onClick: () => void
  disabled?: boolean
  title?: string
  children: React.ReactNode
}

function ModeButton({ active, onClick, disabled, title, children }: ModeButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`flex-1 rounded px-2 py-1 text-xs transition-colors ${
        disabled
          ? 'cursor-not-allowed text-muted-foreground/40'
          : active
            ? 'bg-background text-foreground shadow-sm'
            : 'text-muted-foreground hover:text-foreground'
      }`}
    >
      {children}
    </button>
  )
}
