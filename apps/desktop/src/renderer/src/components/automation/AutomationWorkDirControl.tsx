import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Circle, GitBranch, GitFork } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import type { WorktreeEntry } from '@superone/shared/agent-types'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import {
  LOCAL_WORKTREE_SELECTION,
  environmentIdForProjectKey,
  type NewSessionWorktreeSelection,
} from '@superone/shared/session-location'
import { updateActiveAutomationAgent } from '@/lib/automation-composer-actions'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import { WorkDirEnvironmentMenu } from '@/components/chat/workdir/WorkDirEnvironmentMenu'
import {
  checkoutOnEnvironment,
  cloneRepositoryToCheckout,
  projectDirectoryName,
  useWorkDirEnvironmentMenu,
  type WorkDirEnvironmentOption,
} from '@/components/chat/workdir/work-dir-environment'
import { DiffStat, UncommittedDetail } from '@/components/chat/workdir/DiffStat'
import { workDirTitle, type WorkDirState } from '@/components/chat/workdir/work-dir-label'
import {
  LocationChip,
  TabPanelSlot,
  WorktreeDraftPanel,
  sameWorktreePath,
} from '@/components/chat/workdir/WorktreeDraftControls'
import type { EnvironmentKind } from '@/lib/multi-host/types'
import { useAutomationWorkDirData } from './use-automation-workdir-data'

type LocationMode = 'checkout' | 'worktree'

export function AutomationWorkDirControl() {
  const { t } = useTranslation()
  const draft = useAutomationComposerStore((s) => s.active)
  const setProjectPath = useAutomationComposerStore((s) => s.setProjectPath)

  const projectPath = draft?.projectPath ?? null
  const selection: NewSessionWorktreeSelection = draft?.agent.worktree ?? LOCAL_WORKTREE_SELECTION
  const selectedExistingPath = selection.kind === 'existing' ? selection.path : null

  const {
    isGitRepo,
    mainBranch,
    mainDirty,
    activeDirty,
    resolvedFolder,
    worktreeInfo,
    wtMetas,
    branchLists,
    branchesLoading,
    loadPopoverData,
  } = useAutomationWorkDirData(projectPath, selectedExistingPath)

  const [popoverOpen, setPopoverOpen] = useState(false)
  const [mode, setMode] = useState<LocationMode>(selection.kind !== 'local' ? 'worktree' : 'checkout')
  const [search, setSearch] = useState('')
  const [branchesOpen, setBranchesOpen] = useState(false)
  const [environmentError, setEnvironmentError] = useState<string | null>(null)
  const [cloning, setCloning] = useState(false)
  const branchesId = useId()

  const environmentMenu = useWorkDirEnvironmentMenu(projectPath, isGitRepo)
  const currentEnvironmentId = environmentMenu.currentEnvironmentId || environmentIdForProjectKey(projectPath)
  const environmentBucket = environmentMenu.buckets.find((bucket) =>
    bucket.environmentId === currentEnvironmentId || bucket.connectionId === currentEnvironmentId,
  )

  // Another project drops the last environment error during render, before it paints.
  const [errorProjectPath, setErrorProjectPath] = useState(projectPath)
  if (errorProjectPath !== projectPath) {
    setErrorProjectPath(projectPath)
    setEnvironmentError(null)
  }

  const isReadOnly = Boolean(draft?.busy || draft?.mode === 'view')

  const handleOpenChange = useCallback((open: boolean) => {
    if (isReadOnly) return
    setPopoverOpen(open)
    if (open) {
      setEnvironmentError(null)
      setSearch('')
      setBranchesOpen(false)
      setMode(isGitRepo !== false && selection.kind !== 'local' ? 'worktree' : 'checkout')
      void loadPopoverData()
    }
  }, [isGitRepo, selection.kind, loadPopoverData])

  const selectMode = useCallback((next: string) => {
    setSearch('')
    setBranchesOpen(false)
    if (next === 'worktree') {
      if (isGitRepo === false) return
      setMode('worktree')
      return
    }
    setMode('checkout')
    void updateActiveAutomationAgent({ worktree: undefined })
  }, [isGitRepo])

  // Seeds the pending worktree from a base branch; the store owns the selection.
  const prepareWorktreeCreate = useCallback((baseBranch: string) => {
    const previous = selection.kind === 'create' ? selection : null
    void updateActiveAutomationAgent({
      worktree: {
        kind: 'create',
        baseBranch,
        mode: 'detach',
        branchName: '',
        carryLocalChanges: previous?.carryLocalChanges ?? false,
      },
    })
  }, [selection])

  const handleSelectBase = useCallback((baseBranch: string) => {
    prepareWorktreeCreate(baseBranch)
    setBranchesOpen(false)
    setSearch('')
  }, [prepareWorktreeCreate])

  useEffect(() => {
    if (!popoverOpen || mode !== 'worktree' || isGitRepo === false) return
    if (selection.kind !== 'local' || resolvedFolder !== projectPath) return
    // Opening the tab already cleared the search and closed the branch list.
    prepareWorktreeCreate(mainBranch || 'HEAD')
  }, [popoverOpen, mode, isGitRepo, selection.kind, resolvedFolder, projectPath, mainBranch, prepareWorktreeCreate])

  const handleToggleCarry = useCallback(() => {
    if (selection.kind !== 'create') return
    void updateActiveAutomationAgent({ worktree: { ...selection, carryLocalChanges: !selection.carryLocalChanges } })
  }, [selection])

  const handleSelectExisting = useCallback((entry: WorktreeEntry) => {
    const hostPath = parseRemoteProjectKey(entry.path)?.path ?? entry.path
    void updateActiveAutomationAgent({
      worktree: {
        kind: 'existing',
        path: hostPath,
        ...(entry.branch ? { branch: entry.branch } : {}),
      },
    })
    setPopoverOpen(false)
  }, [])

  const handleSelectEnvironment = useCallback((option: WorkDirEnvironmentOption) => {
    setEnvironmentError(null)
    const checkout = checkoutOnEnvironment(environmentMenu.buckets, option.environmentId, environmentMenu.repoIdentity)
    if (!checkout) {
      setEnvironmentError(t('chat.worktree.checkoutMissing'))
      return
    }
    setProjectPath(checkout.pathKey)
    setPopoverOpen(false)
  }, [environmentMenu.buckets, environmentMenu.repoIdentity, setProjectPath, t])

  const handleCloneEnvironment = useCallback((option: WorkDirEnvironmentOption) => {
    if (!environmentMenu.repoIdentity || cloning) return
    setEnvironmentError(null)
    setCloning(true)
    void cloneRepositoryToCheckout({
      connectionId: option.connectionId,
      environmentId: option.environmentId,
      repoIdentity: environmentMenu.repoIdentity,
      directoryName: projectDirectoryName(projectPath),
    }).then((cloned) => {
      setProjectPath(cloned.pathKey)
      setPopoverOpen(false)
    }, (err: unknown) => {
      setEnvironmentError(err instanceof Error ? err.message : String(err))
    }).finally(() => {
      setCloning(false)
    })
  }, [environmentMenu.repoIdentity, cloning, projectPath, setProjectPath])

  const existingEntries = useMemo(() => {
    if (!worktreeInfo) return []
    return worktreeInfo.entries.filter((entry) => !entry.isMain)
  }, [worktreeInfo])

  const modeValue: LocationMode = isGitRepo === false ? 'checkout' : mode
  const query = search.trim()
  const lowerQuery = query.toLowerCase()

  const filteredExisting = useMemo(() => {
    if (modeValue !== 'worktree' || !lowerQuery) return existingEntries
    return existingEntries.filter((entry) => {
      const meta = wtMetas[entry.path]
      return [entry.branch, meta?.shortHead, entry.path].filter(Boolean).join(' ').toLowerCase().includes(lowerQuery)
    })
  }, [existingEntries, wtMetas, lowerQuery, modeValue])

  const filteredLocal = useMemo(() => {
    if (!lowerQuery) return branchLists.local
    return branchLists.local.filter((branch) => branch.toLowerCase().includes(lowerQuery))
  }, [branchLists.local, lowerQuery])

  if (!draft) return null

  const remote = parseRemoteProjectKey(draft.projectPath)
  const localLabel = t(window.app?.platform === 'darwin' ? 'sidebar.thisMac' : 'sidebar.thisPc')
  const environmentName = environmentBucket?.label ?? (remote ? remote.connectionId : localLabel)
  const environmentKind: EnvironmentKind = environmentBucket?.kind ?? (remote ? 'cli-node' : 'local')

  const environmentOptions: WorkDirEnvironmentOption[] = environmentMenu.options.length > 0
    ? environmentMenu.options
    : [{
        environmentId: currentEnvironmentId || 'local',
        connectionId: currentEnvironmentId || 'local',
        label: environmentName,
        kind: 'current',
        needsUpgrade: false,
        hostKind: environmentKind,
        ...(environmentBucket?.path ? { path: environmentBucket.path } : {}),
      }]

  const pending = selection.kind === 'create' ? selection : null
  const isActive = selection.kind === 'existing'
  const activePath = selection.kind === 'existing' ? selection.path : null
  const activeEntry = isActive
    ? existingEntries.find((entry) => sameWorktreePath(entry.path, activePath))
    : undefined
  const activeIsDetached = activeEntry ? !activeEntry.branch : false
  const activeShortHead = activeEntry?.head ? activeEntry.head.slice(0, 7) : ''

  const pendingBase = pending?.baseBranch ?? ''
  const pendingCarry = pending?.carryLocalChanges ?? false

  const pendingState: WorkDirState | null = isGitRepo === false || !pending
    ? null
    : { kind: 'createFrom', base: pendingBase }

  const localCheckoutLabel = t('chat.worktree.localCheckout')
  const locationLabel = isGitRepo === false
    ? t('chat.git.uninitialized')
    : pendingState
      ? pendingBase
      : isActive
        ? (activeIsDetached
            ? (activeShortHead || t('chat.worktree.detachedLabel'))
            : (activeEntry?.branch || selection.branch || projectDirectoryName(selection.path) || t('sidebar.hover.worktree')))
        : (mainBranch || localCheckoutLabel)

  const LocationIcon = isGitRepo !== false && (!!pending || isActive) ? GitFork : GitBranch
  const effectiveActiveDirty = isActive ? (activeDirty ?? (activeEntry ? wtMetas[activeEntry.path]?.dirty : undefined)) : undefined
  const dirtyDot = isGitRepo === false || !!pending
    ? null
    : isActive && effectiveActiveDirty
      ? (
        <Circle className={`size-1.5 shrink-0 ${effectiveActiveDirty.files > 0 ? 'fill-amber-500 text-amber-500' : 'fill-muted-foreground/40 text-muted-foreground/40'}`} />
      )
      : (!isActive && mainDirty && mainDirty.files > 0
        ? <Circle className="size-1.5 shrink-0 fill-amber-500 text-amber-500" />
        : null)
  const chipTitle = `${environmentName} · ${pendingState ? workDirTitle(pendingState, t) : locationLabel}`

  return (
    <Popover open={popoverOpen && !isReadOnly} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={isReadOnly}
          className="flex min-w-0 max-w-full shrink items-center gap-1 overflow-hidden rounded-lg px-2 py-1 transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
          title={chipTitle}
        >
          <LocationChip
            kind={environmentKind}
            connection={environmentBucket?.connection}
            path={environmentBucket?.path}
            environment={environmentName}
            location={locationLabel}
            icon={LocationIcon}
            tag={pendingState?.kind === 'createFrom' ? t('chat.worktree.detachedLabel') : undefined}
          />
          {dirtyDot}
          <ChevronDown className={`size-3 shrink-0 text-muted-foreground transition-transform duration-200 ${popoverOpen ? 'rotate-180' : ''}`} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-80 overflow-y-auto p-0"
        align="start"
        side="top"
        avoidCollisions={false}
        style={{ maxHeight: 'var(--radix-popper-available-height)' }}
      >
        <WorkDirEnvironmentMenu
          error={environmentError}
          readOnly={!!draft.editAutomation || cloning}
          options={environmentOptions}
          selectedId={currentEnvironmentId}
          onSelect={handleSelectEnvironment}
          onClone={handleCloneEnvironment}
        />
        <Tabs value={modeValue} onValueChange={selectMode}>
          <div className="px-3 pt-2">
            <TabsList className="h-9 w-full">
              <TabsTrigger value="checkout" className="py-1.5">{t('chat.worktree.modeLocal')}</TabsTrigger>
              <TabsTrigger value="worktree" className="py-1.5" disabled={isGitRepo === false}>{t('sidebar.hover.worktree')}</TabsTrigger>
            </TabsList>
          </div>
          <TabPanelSlot
            value={modeValue}
            panels={[
              {
                value: 'checkout',
                node: (
                  <TabsContent value="checkout" forceMount className="focus-visible:shadow-none">
                    {isGitRepo === false ? (
                      <p className="px-3 py-2 text-xs text-muted-foreground">{t('chat.worktree.notAGitRepo')}</p>
                    ) : (
                      <div className="py-1">
                        <div className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs">
                          <GitBranch className="size-3 shrink-0 text-muted-foreground" />
                          <span className="flex min-w-0 flex-1 flex-col text-left">
                            <span className="truncate">{mainBranch || localCheckoutLabel}</span>
                            {mainDirty && mainDirty.files > 0 && <UncommittedDetail stat={mainDirty} />}
                          </span>
                          {selection.kind === 'local' && <Check className="size-3 shrink-0 text-primary" />}
                        </div>
                      </div>
                    )}
                  </TabsContent>
                ),
              },
              {
                value: 'worktree',
                node: (
                  <>
                    <div className="border-b px-3 py-2">
                      <input
                        type="text"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={t(branchesOpen ? 'chat.worktree.searchBranchesPlaceholder' : 'chat.worktree.searchPlaceholder')}
                        className="min-w-0 w-full bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                      />
                    </div>
                    <TabsContent value="worktree" forceMount>
                      <WorktreeDraftPanel
                        branchesOpen={branchesOpen}
                        branchesId={branchesId}
                        entries={filteredExisting}
                        metas={wtMetas}
                        activePath={activePath}
                        local={filteredLocal}
                        pendingBase={pendingBase || mainBranch || 'HEAD'}
                        pending={!!pending}
                        loading={branchesLoading}
                        emptyEntriesLabel={query && existingEntries.length > 0 ? t('chat.worktree.noMatches') : t('chat.worktree.noneYet')}
                        emptyBranchesLabel={query ? t('chat.worktree.noMatches') : branchLists.error || t('chat.git.noBranches')}
                        attachReason={() => null}
                        onSelectExisting={handleSelectExisting}
                        onSelectBase={handleSelectBase}
                        onToggleBranches={() => {
                          setBranchesOpen((open) => !open)
                          setSearch('')
                        }}
                      />
                      {pending && (
                        <div className="px-3 pb-3">
                          <div className="mb-3 rounded-md bg-muted px-2 py-2 text-xs text-muted-foreground">
                            {t('chat.worktree.detachInfo', { branch: pendingBase, hash: '...' })}
                          </div>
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
                              <span className="ml-auto text-muted-foreground"><DiffStat stat={mainDirty} /></span>
                            </button>
                          )}
                          <div className="mt-2 text-xs text-muted-foreground">{t('resources.automation.worktreeLazyHint')}</div>
                        </div>
                      )}
                    </TabsContent>
                  </>
                ),
              },
            ]}
          />
        </Tabs>
      </PopoverContent>
    </Popover>
  )
}
