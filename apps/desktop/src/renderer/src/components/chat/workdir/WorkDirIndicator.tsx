import { useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo, useId, type ComponentType, type FormEvent, type ReactNode } from 'react'
import { motion, useAnimate, useReducedMotion } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { GitBranch, GitCommit, GitFork, ChevronDown, ChevronRight, Check, Circle, Plus } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { Button } from '@superone/ui/components/ui/button'
import { Badge } from '@superone/ui/components/ui/badge'
import { useScrollEdgeFade } from '@superone/ui/lib/use-scroll-edge-fade'
import { useActiveSession, useChatStore, useSessionScope } from '@/stores/chat'
import { useAppStore } from '@/stores/app'
import { useOnTurnCompleted } from '@/hooks/useOnTurnCompleted'
import type { CheckoutSourceBranch, CheckoutSourcesInfo, GitDirtyStatus, GitInfoResult, WorktreeEntry, WorktreeInfo, WorktreeMode } from '@superone/shared/agent-types'
import { parseRemoteProjectKey, remoteActiveFileRoot } from '@superone/shared/remote-resource-key'
import { WorktreeHandoffSection } from './WorktreeHandoffSection'
import { WorktreeAssignBranchSection } from './WorktreeAssignBranchSection'
import { WorktreeForkSection } from './WorktreeForkSection'
import { WorktreeEntryRow, WorktreeStatusHeader } from './WorktreeEntryRow'
import { DiffStat, UncommittedDetail, sameDirty } from './DiffStat'
import {
  patchFocusedCreate,
  resolveLocationGitPath,
  switchComposerToCheckout,
  useComposerLocation,
  writeFocusedSelection,
} from '@/lib/composer/composer-location'
import { environmentIdForProjectKey } from '@superone/shared/session-location'
import { EnvironmentKindIcon } from '@/components/sidebar/multi-host/EnvironmentSectionHeader'
import type { EnvironmentConnection, EnvironmentKind } from '@/lib/multi-host/types'
import type { NodeLinkPath } from '@superone/shared/environment/node-route'
import { WorkDirEnvironmentMenu } from './WorkDirEnvironmentMenu'
import {
  checkoutOnEnvironment,
  cloneAndOpenCheckout,
  projectDirectoryName,
  useWorkDirEnvironmentMenu,
  type WorkDirEnvironmentOption,
} from './work-dir-environment'
import { selectionForNewSession } from '@superone/shared/session-location'
import { EMPTY_BRANCH_LISTS, readBranchLists, type GitBranchLists } from './git-branch-lists'
import { GitBranchMenu } from './GitBranchMenu'
import { CheckoutBranchExtras, EnvironmentSyncBody, EnvironmentSyncToggle, type IncomingBranchItem } from './CheckoutSourcePanel'
import {
  branchesForUnifiedList,
  checkoutSourceOptions,
  readCheckoutSourceBranches,
  type CheckoutSourceOption,
} from './checkout-sources'
import { WorkDirIndicatorClassic } from './WorkDirIndicatorClassic'
import { workDirTitle, type WorkDirState } from './work-dir-label'

const SOURCE_NOTICE: Record<NonNullable<CheckoutSourceOption['disabled']>, string> = {
  offline: 'chat.git.sourceOffline',
  'needs-upgrade': 'chat.git.sourceNeedsUpgrade',
  'gh-unavailable': 'chat.git.sourceGhUnavailable',
}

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

/**
 * Status-bar chip: environment, then the branch or worktree label.
 * The environment name shrinks away first. The branch stays whole until the
 * hostname is gone, and only then ellipsizes.
 * The two labels inherit the trigger hover color. A text color on either one
 * would stay muted while the other highlights.
 */
function LocationChip({
  kind,
  connection,
  path,
  environment,
  location,
  icon: Icon,
  tag,
}: {
  kind: EnvironmentKind
  connection?: EnvironmentConnection
  path?: NodeLinkPath
  environment: string
  location: string
  icon: ComponentType<{ className?: string }>
  /** Short badge after the location, e.g. a worktree that will be detached. */
  tag?: string
}) {
  return (
    <span className="flex min-w-0 items-center gap-1 overflow-hidden">
      <span className="flex min-w-0 shrink-[9999] items-center gap-1 overflow-hidden">
        <EnvironmentKindIcon kind={kind} connection={connection} path={path} className="size-3 shrink-0" />
        <span className="truncate">{environment}</span>
        <span className="shrink-0 text-muted-foreground">·</span>
      </span>
      <Icon className="size-3 shrink-0" />
      <span className="min-w-0 shrink truncate">{location}</span>
      {tag && <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-2xs">{tag}</Badge>}
    </span>
  )
}

type LocationMode = 'checkout' | 'worktree'

interface WorkDirIndicatorProps {
  compact?: boolean
  isGitRepo?: boolean | null
  /** Parent refreshes its repo flag after a successful git init. */
  onRepositoryReady?: () => void
}

interface WtMeta {
  dirty?: GitDirtyStatus
  shortHead: string
  baseBranch?: string | null
  isDetached: boolean
}

interface FailedCheckout {
  branch: string
  error: string
}

/**
 * GIT_INFO omits `dirty` for a clean checkout, but this popover distinguishes
 * "known clean" (renders `clean` / the grey dot) from "unknown" (blank line):
 * a successful read with no changes is clean; a failed read stays undefined.
 */
const knownDirty = (info: GitInfoResult | null | undefined): GitDirtyStatus | undefined =>
  info && info.branch !== null ? (info.dirty ?? { files: 0, insertions: 0, deletions: 0 }) : undefined

function CheckoutPanel({
  isGitRepo,
  environment,
  branch,
  dirty,
  local,
  loading,
  emptyLabel,
  initing,
  onInit,
  onSelect,
  extra,
  notice,
  footer,
}: {
  isGitRepo?: boolean | null
  environment: string
  branch: string | null
  dirty?: GitDirtyStatus
  local: string[]
  loading: boolean
  emptyLabel?: string | null
  initing: boolean
  onInit: () => void
  onSelect: (branch: string) => void
  extra?: ReactNode
  notice?: ReactNode
  footer?: ReactNode
}) {
  const { t } = useTranslation()
  if (isGitRepo === false) {
    return (
      <>
        <p className="px-3 py-2 text-xs text-muted-foreground">{t('chat.worktree.notAGitRepo')}</p>
        <button
          type="button"
          onClick={onInit}
          disabled={initing}
          className="flex w-full items-center gap-2 border-t px-3 py-1.5 text-left text-xs hover:bg-accent disabled:opacity-50"
        >
          <Plus className="size-3 shrink-0 text-muted-foreground" />
          <span>{t('chat.git.initOn', { environment })}</span>
        </button>
      </>
    )
  }
  return (
    <GitBranchMenu
      current={branch}
      currentDetail={dirty && dirty.files > 0 ? <UncommittedDetail stat={dirty} /> : null}
      local={local}
      loading={loading}
      emptyLabel={emptyLabel}
      onSelect={onSelect}
      extra={extra}
      notice={notice}
      footer={footer}
    />
  )
}

/** Same spring as the tab pill, so the panel height moves with the selection. */
const TAB_PANEL_SPRING = { type: 'spring', bounce: 0.15, duration: 0.3 } as const

/**
 * A collapsible section inside a tab body. `open` is a prop, not a ref: the
 * React compiler drops ref reads during render and that left the transition
 * at duration 0.
 */
function PanelHeight({ open, children }: { open: boolean; children: ReactNode }) {
  const reduceMotion = useReducedMotion()
  return (
    <motion.div
      initial={false}
      animate={{ height: open ? 'auto' : 0 }}
      transition={reduceMotion ? { duration: 0 } : TAB_PANEL_SPRING}
      className="overflow-hidden"
      data-slot="workdir-panel"
    >
      <div inert={!open ? true : undefined} aria-hidden={!open}>
        {children}
      </div>
    </motion.div>
  )
}

/**
 * The Local and Worktree bodies share one slot under the tabs, and only the slot
 * height springs. The popover opens upward from the chip, so stacked collapsing
 * bodies shoved the outgoing one down while the incoming one grew above it.
 * Both bodies stay mounted, so the carry row is already laid out when the spring
 * starts. The height is pinned only during a switch; at rest the slot is auto,
 * so nested sections and loaded lists size it without lag.
 */
function TabPanelSlot({ value, panels }: { value: string; panels: { value: string; node: ReactNode }[] }) {
  const reduceMotion = useReducedMotion()
  const [scope, animate] = useAnimate<HTMLDivElement>()
  // The slot's height at rest: the next switch starts from it, since the new body is already laid out.
  const restHeight = useRef(0)
  const switching = useRef(false)
  const mounted = useRef(false)

  useEffect(() => {
    const slot = scope.current
    if (!slot) return
    const observer = new ResizeObserver(() => {
      if (!switching.current) restHeight.current = slot.offsetHeight
    })
    observer.observe(slot)
    return () => observer.disconnect()
  }, [scope])

  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    const slot = scope.current
    const body = slot?.querySelector<HTMLElement>(`[data-panel="${value}"]`)
    if (!slot || !body || reduceMotion) return
    // A switch cut short keeps its in-flight height, so the next spring picks up from there.
    const from = switching.current ? slot.offsetHeight : restHeight.current
    switching.current = true
    slot.style.height = `${from}px`
    let target = body.offsetHeight
    let controls = animate(slot, { height: target }, TAB_PANEL_SPRING)
    let current = true
    const settle = (run: typeof controls) => {
      void run.then(() => {
        // Only the latest spring of the latest switch hands the slot back to auto.
        if (!current || run !== controls) return
        switching.current = false
        slot.style.height = ''
        restHeight.current = slot.offsetHeight
        observer.disconnect()
      })
    }
    // The new body can still change mid-switch, e.g. a branch list arriving.
    const observer = new ResizeObserver(() => {
      if (body.offsetHeight === target) return
      target = body.offsetHeight
      controls = animate(slot, { height: target }, TAB_PANEL_SPRING)
      settle(controls)
    })
    observer.observe(body)
    settle(controls)
    return () => {
      current = false
      observer.disconnect()
      controls.stop()
    }
  }, [value, reduceMotion, scope, animate])

  return (
    <div ref={scope} className="overflow-hidden" data-slot="workdir-panel">
      {panels.map((panel) => (
        <motion.div
          key={panel.value}
          initial={false}
          animate={{ opacity: panel.value === value ? 1 : 0 }}
          transition={reduceMotion ? { duration: 0 } : { duration: 0.15 }}
          hidden={panel.value !== value}
          data-panel={panel.value}
          className="flow-root"
        >
          {panel.node}
        </motion.div>
      ))}
    </div>
  )
}

function WorktreeDraftPanel({
  branchesOpen,
  branchesId,
  entries,
  metas,
  activePath,
  local,
  pendingBase,
  pending,
  loading,
  emptyEntriesLabel,
  emptyBranchesLabel,
  attachReason,
  onSelectExisting,
  onSelectBase,
  onToggleBranches,
}: {
  branchesOpen: boolean
  branchesId: string
  entries: WorktreeEntry[]
  metas: Record<string, WtMeta>
  activePath: string | null
  local: string[]
  pendingBase: string
  pending: boolean
  loading: boolean
  emptyEntriesLabel: string
  emptyBranchesLabel: string
  attachReason: (branch: string) => string | null
  onSelectExisting: (entry: WorktreeEntry) => void
  onSelectBase: (base: string) => void
  onToggleBranches: () => void
}) {
  const { t } = useTranslation()
  const noBranches = local.length === 0
  const entriesFade = useScrollEdgeFade<HTMLDivElement>()
  const branchesFade = useScrollEdgeFade<HTMLDivElement>()
  return (
    <div className="flex flex-col">
      <PanelHeight open={!branchesOpen}>
        <div className="px-3 pt-2 text-xs uppercase text-muted-foreground">{t('chat.worktree.existingHeading')}</div>
        {/* Each two-line row is 44px tall: show five before scrolling. */}
        <div ref={entriesFade} className="scroll-edge-fade-y max-h-55 overflow-y-auto overscroll-contain" data-slot="workdir-existing-list">
          {entries.length > 0 ? entries.map((entry) => {
            const meta = metas[entry.path]
            const detached = !entry.branch
            return (
              <WorktreeEntryRow
                key={entry.path}
                label={detached ? `${t('chat.worktree.detachedLabel')} ${meta?.shortHead ?? ''}` : entry.branch!}
                detached={detached}
                dirty={meta?.dirty}
                isCurrent={sameWorktreePath(entry.path, activePath)}
                onClick={() => onSelectExisting(entry)}
              />
            )
          }) : (
            <div className="px-3 py-1 text-xs text-muted-foreground">{emptyEntriesLabel}</div>
          )}
        </div>
      </PanelHeight>
      {/* Search already has border-b. border-t here only splits off the worktree list. */}
      <div className={branchesOpen ? 'px-2 pt-2 pb-1.5' : 'border-t px-2 pt-2 pb-1.5'}>
        <button
          type="button"
          aria-label={`${t('chat.worktree.baseBranchLabel')}: ${pendingBase}`}
          aria-expanded={branchesOpen}
          aria-controls={branchesId}
          onClick={onToggleBranches}
          className="flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors outline-none hover:bg-accent focus-visible:shadow-none"
        >
          <span className="shrink-0">{t('chat.worktree.baseBranchLabel')}:</span>
          <GitBranch className="ml-1 size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate font-mono text-foreground">{pendingBase}</span>
          <ChevronRight className={`size-3 shrink-0 transition-transform duration-200 motion-reduce:transition-none ${branchesOpen ? 'rotate-90' : ''}`} />
        </button>
      </div>
      <PanelHeight open={branchesOpen}>
        <div id={branchesId} className="pb-2">
          <div ref={branchesFade} className="scroll-edge-fade-y max-h-64 overflow-y-auto overscroll-contain" data-slot="workdir-base-list">
            {loading && noBranches && (
              <div className="px-3 py-1 text-xs text-muted-foreground">{t('common.loading')}</div>
            )}
            {noBranches && !loading && (
              <div className="px-3 py-1 text-xs text-muted-foreground">{emptyBranchesLabel}</div>
            )}
            {local.map((branch) => {
              const reason = pending && pendingBase ? attachReason(branch) : null
              const selected = pendingBase === branch
              return (
                <button
                  key={branch}
                  type="button"
                  disabled={!!reason}
                  onClick={() => onSelectBase(branch)}
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-xs hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
                >
                  <GitBranch className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-1 flex-col text-left">
                    <span className="truncate">{branch}</span>
                    {reason && <span className="truncate text-muted-foreground">{reason}</span>}
                  </span>
                  {selected && <Check className="mt-0.5 size-3 shrink-0 text-primary" />}
                </button>
              )
            })}
          </div>
        </div>
      </PanelHeight>
    </div>
  )
}

function ModeButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex-1 rounded px-2 py-1 text-xs transition-colors ${active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
    >
      {children}
    </button>
  )
}

function WorktreeCreatePanel({
  base,
  mode,
  branchName,
  branchExists,
  carry,
  dirty,
  showAttach,
  attachReason,
  onMode,
  onBranchName,
  onCarry,
}: {
  base: string
  mode: WorktreeMode
  branchName: string
  branchExists: boolean
  carry: boolean
  dirty: GitDirtyStatus | undefined
  showAttach: boolean
  attachReason: string | null
  onMode: (mode: WorktreeMode) => void
  onBranchName: (name: string) => void
  onCarry: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="px-3 pb-3">
      <div className="mb-3 flex gap-1 rounded-md bg-muted p-0.5">
        <ModeButton active={mode === 'branch'} onClick={() => onMode('branch')}>{t('chat.worktree.modeBranch')}</ModeButton>
        {showAttach && (
          <ModeButton active={mode === 'attach'} onClick={() => onMode('attach')}>{t('chat.worktree.modeAttach')}</ModeButton>
        )}
        <ModeButton active={mode === 'detach'} onClick={() => onMode('detach')}>{t('chat.worktree.modeDetach')}</ModeButton>
      </div>
      {mode === 'branch' && (
        <>
          <label className="mb-1 block text-xs text-muted-foreground">{t('chat.worktree.branchNameLabel')}</label>
          <input
            type="text"
            placeholder={t('chat.worktree.branchNamePlaceholder')}
            value={branchName}
            onChange={(event) => onBranchName(event.target.value)}
            className={`mb-2 w-full rounded-md border bg-background px-2 py-1.5 text-xs outline-none focus:ring-1 ${branchExists ? 'border-red-500 focus:ring-red-500' : 'border-input focus:ring-ring'}`}
          />
          {branchExists && (
            <div className="mb-3 flex items-center justify-between rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-xs text-red-600 dark:text-red-400">
              <span>{t('chat.worktree.branchExists', { name: branchName.trim() })}</span>
              <button
                type="button"
                onClick={() => onMode('attach')}
                className="ml-2 rounded border border-current px-1.5 py-0.5 text-xs hover:bg-red-500/20"
              >
                {t('chat.worktree.switchToAttach')}
              </button>
            </div>
          )}
        </>
      )}
      {mode === 'attach' && (
        <div className="mb-3 rounded-md bg-muted px-2 py-2 text-xs text-muted-foreground">
          {attachReason ?? t('chat.worktree.attachInfo', { branch: base })}
        </div>
      )}
      {mode === 'detach' && (
        <div className="mb-3 rounded-md bg-muted px-2 py-2 text-xs text-muted-foreground">
          {t('chat.worktree.detachInfo', { branch: base, hash: '...' })}
        </div>
      )}
      {dirty && dirty.files > 0 && (
        <button
          type="button"
          onClick={onCarry}
          className="flex w-full items-center gap-2 rounded-sm py-1 text-xs hover:bg-accent"
        >
          <div className={`flex size-3.5 items-center justify-center rounded-sm border ${carry ? 'border-foreground bg-foreground' : 'border-muted-foreground'}`}>
            {carry && <Check className="size-2.5 text-background" />}
          </div>
          <span>{t('chat.worktree.carryLocalChanges')}</span>
          <span className="ml-auto text-muted-foreground"><DiffStat stat={dirty} /></span>
        </button>
      )}
      <div className="mt-2 text-xs text-muted-foreground">{t('chat.worktree.lazyHint')}</div>
    </div>
  )
}

function WorkDirIndicatorExperiment({ compact = false, isGitRepo, onRepositoryReady }: WorkDirIndicatorProps) {
  const { t } = useTranslation()
  const scope = useSessionScope()
  const currentFolder = useAppStore((s) => s.currentFolder)
  const location = useComposerLocation()
  const isOldSession = location.readOnly
  const environmentMenu = useWorkDirEnvironmentMenu(currentFolder, isGitRepo)
  const environmentBucket = environmentMenu.buckets.find((bucket) =>
    bucket.environmentId === location.environmentId || bucket.connectionId === location.environmentId)
  const [environmentError, setEnvironmentError] = useState<string | null>(null)
  useEffect(() => {
    setEnvironmentError(null)
  }, [location.environmentId])
  const activeGitBranch = useActiveSession((s) => s._gitBranch)
  const activeSessionId = useActiveSession((s) => scope?.sessionId ?? s._activeSessionId)

  const [worktreeInfo, setWorktreeInfo] = useState<WorktreeInfo | null>(null)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [mode, setMode] = useState<LocationMode>('checkout')
  const [search, setSearch] = useState('')
  const [branchesOpen, setBranchesOpen] = useState(false)
  const [syncOpen, setSyncOpen] = useState(false)
  const branchesId = useId()
  const syncId = useId()
  const [branchLists, setBranchLists] = useState<GitBranchLists>(EMPTY_BRANCH_LISTS)
  const [branchesLoading, setBranchesLoading] = useState(false)
  const [mainBranch, setMainBranch] = useState<string | null>(null)
  /** Folder whose `mainBranch` came from a finished git read. */
  const [checkoutResolvedFolder, setCheckoutResolvedFolder] = useState<string | null>(null)
  const [mainDirty, setMainDirty] = useState<GitDirtyStatus | undefined>()
  const [wtMetas, setWtMetas] = useState<Record<string, WtMeta>>({})
  const [checkedOutBranches, setCheckedOutBranches] = useState<Set<string>>(new Set())
  const [activeDirty, setActiveDirty] = useState<GitDirtyStatus | undefined>()
  const [initing, setIniting] = useState(false)
  const [failedCheckout, setFailedCheckout] = useState<FailedCheckout | null>(null)
  const [sourceInfo, setSourceInfo] = useState<CheckoutSourcesInfo | null>(null)
  const [sourceLists, setSourceLists] = useState<Array<{ optionId: string; branches: CheckoutSourceBranch[] }>>([])
  const [incomingLoading, setIncomingLoading] = useState(false)
  const [sourceNotices, setSourceNotices] = useState<Array<{ id: string; text: string }>>([])
  const [incomingNonce, setIncomingNonce] = useState(0)

  const activePath =
    location.selection.kind === 'existing'
    && (!currentFolder || location.environmentId === environmentIdForProjectKey(currentFolder))
      ? location.selection.path
      : null
  const activeGitPath = resolveLocationGitPath(currentFolder, location, activePath)
  const isRemoteProject = Boolean(currentFolder && parseRemoteProjectKey(currentFolder))
  const fallbackEnvironment = typeof window !== 'undefined' && window.app.platform === 'darwin'
    ? t('sidebar.thisMac')
    : t('sidebar.thisPc')
  const environmentName = environmentBucket?.label || fallbackEnvironment
  const environmentKind: EnvironmentKind = environmentBucket?.kind ?? (isRemoteProject ? 'cli-node' : 'local')
  const localCheckoutLabel = t('chat.worktree.localCheckout')

  const refreshWorktreeInfo = useCallback(() => {
    if (!currentFolder || isGitRepo === false) return
    window.app.getWorktreeInfo(currentFolder).then(setWorktreeInfo).catch(() => {})
  }, [currentFolder, isGitRepo])

  // A freshly forked worktree must land in `entries` for `activeEntry` to
  // resolve and render the detached icon — so activePath is a dependency.
  useEffect(() => {
    if (!currentFolder || isGitRepo === false) { setWorktreeInfo(null); return }
    let cancelled = false
    window.app.getWorktreeInfo(currentFolder).then((info) => {
      if (!cancelled) setWorktreeInfo(info)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [currentFolder, isGitRepo, activePath])

  const refreshMainCheckout = useCallback(() => {
    if (!currentFolder || isGitRepo === false) return
    window.app.getGitInfo(currentFolder).then((info) => {
      setMainBranch((prev) => info?.branch || prev)
      setMainDirty(info?.dirty)
      setCheckoutResolvedFolder(currentFolder)
    }).catch(() => {})
  }, [currentFolder, isGitRepo])

  // The chip names the shared checkout's branch before the popover opens.
  // A missing read must not clear the name: session switches were painting
  // "Local Checkout" until this RPC returned.
  useEffect(() => {
    if (!currentFolder || isGitRepo === false) return
    let cancelled = false
    const read = () => {
      window.app.getGitInfo(currentFolder).then((info) => {
        if (cancelled) return
        // A null branch must not wipe a name we already show. Switching sessions
        // was landing on "Local Checkout" for the gap before the real HEAD arrived.
        setMainBranch((prev) => info?.branch || prev)
        setMainDirty(info?.dirty)
        setCheckoutResolvedFolder(currentFolder)
      }).catch(() => {})
    }
    read()
    const unsub = window.app.onGitHeadChange((evt) => {
      if (!evt.folderPath || evt.folderPath === currentFolder) read()
    })
    return () => { cancelled = true; unsub() }
  }, [currentFolder, isGitRepo])

  const refreshActiveDirty = useCallback(() => {
    if (!activeGitPath) return
    window.app.getGitInfo(activeGitPath).then((info) => {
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

  useEffect(() => {
    if (!activeGitPath) { setActiveDirty(undefined); return }
    let cancelled = false
    window.app.getGitInfo(activeGitPath).then((info) => {
      if (cancelled) return
      const next = knownDirty(info)
      setActiveDirty((prev) => (sameDirty(prev, next) ? prev : next))
    }).catch(() => {})
    const unsub = window.app.onGitHeadChange((evt) => {
      if (evt.folderPath === activePath || evt.folderPath === activeGitPath) refreshActiveWorktree()
    })
    return () => { cancelled = true; unsub() }
  }, [activePath, activeGitPath, refreshActiveWorktree])

  const refreshOnTurnCompleted = useCallback(() => {
    if (activePath) {
      refreshActiveWorktree()
    } else {
      refreshMainCheckout()
    }
  }, [activePath, refreshActiveWorktree, refreshMainCheckout])

  useOnTurnCompleted(refreshOnTurnCompleted)

  const headWatchTarget = activeGitPath || currentFolder
  useEffect(() => {
    if (!headWatchTarget || isGitRepo === false) return
    void window.app.startGitHeadWatch?.(headWatchTarget)
    return () => {
      void window.app.stopGitHeadWatch?.()
    }
  }, [headWatchTarget, isGitRepo])

  const loadPopoverData = useCallback(async () => {
    if (!currentFolder || isGitRepo === false) return
    setBranchesLoading(true)
    try {
      const [info, br, gitInfo, checkedOut] = await Promise.all([
        window.app.getWorktreeInfo(currentFolder),
        window.app.getGitBranches(currentFolder),
        window.app.getGitInfo(currentFolder),
        window.app.getCheckedOutBranches(currentFolder),
      ])
      setWorktreeInfo(info)
      setBranchLists(readBranchLists(br))
      setMainBranch(gitInfo?.branch ?? null)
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
      } else {
        setWtMetas({})
      }
    } catch {
      // Keep the last lists. The checkout tab shows its own empty state.
    } finally {
      setBranchesLoading(false)
    }
  }, [currentFolder, isGitRepo])

  // Every checkout lists its own git remotes; pull requests stay on this computer's.
  const loadCheckoutSources = useCallback(async () => {
    if (!currentFolder || isGitRepo === false) return
    try {
      const info = await window.app.getCheckoutSources(currentFolder).catch(() => null)
      setSourceInfo(info ?? null)
    } catch {
      // Sources are optional; the branch list works without them.
    }
  }, [currentFolder, isGitRepo])

  const openPopover = useCallback((open: boolean) => {
    if (!open && currentFolder && location.selection.kind === 'create'
      && location.selection.mode === 'branch' && !location.selection.branchName.trim()) {
      useAppStore.getState().clearPendingWorktree(currentFolder)
      writeFocusedSelection(currentFolder, selectionForNewSession(location.environmentId), {
        cwd: currentFolder,
        worktreePath: null,
        gitBranch: null,
      })
    }
    setPopoverOpen(open)
    if (open) {
      setEnvironmentError(null)
      setSearch('')
      setBranchesOpen(false)
      setSyncOpen(false)
      setMode(isGitRepo !== false && location.selection.kind !== 'local' ? 'worktree' : 'checkout')
      void loadPopoverData()
      void loadCheckoutSources()
    }
  }, [loadPopoverData, loadCheckoutSources, currentFolder, location.selection, location.environmentId, isGitRepo])

  const resetToCheckout = useCallback(() => {
    if (!currentFolder || location.selection.kind === 'local') return
    writeFocusedSelection(currentFolder, selectionForNewSession(location.environmentId), {
      cwd: currentFolder,
      worktreePath: null,
      gitBranch: null,
    })
    void useAppStore.getState().clearWorktree(currentFolder)
  }, [currentFolder, location.environmentId, location.selection.kind])

  const selectMode = useCallback((next: string) => {
    setSearch('')
    setBranchesOpen(false)
    setSyncOpen(false)
    if (next === 'worktree') {
      if (isGitRepo === false) return
      setMode('worktree')
      return
    }
    setMode('checkout')
    resetToCheckout()
  }, [isGitRepo, resetToCheckout])

  const handleSelectEnvironment = useCallback((option: WorkDirEnvironmentOption) => {
    setEnvironmentError(null)
    const checkout = checkoutOnEnvironment(environmentMenu.buckets, option.environmentId, environmentMenu.repoIdentity)
    if (!checkout) {
      setEnvironmentError(t('chat.worktree.checkoutMissing'))
      return
    }
    void switchComposerToCheckout({
      pathKey: checkout.pathKey,
      connectionId: checkout.connectionId,
      projectId: checkout.projectId,
      environmentId: checkout.environmentId,
    }).then(() => {
      setPopoverOpen(false)
    }, (err: unknown) => {
      setEnvironmentError(err instanceof Error ? err.message : String(err))
    })
  }, [environmentMenu.buckets, environmentMenu.repoIdentity, t])

  const handleCloneEnvironment = useCallback((option: WorkDirEnvironmentOption) => {
    if (!environmentMenu.repoIdentity) return
    setEnvironmentError(null)
    void cloneAndOpenCheckout({
      connectionId: option.connectionId,
      environmentId: option.environmentId,
      repoIdentity: environmentMenu.repoIdentity,
      directoryName: projectDirectoryName(currentFolder),
    }).catch((err: unknown) => {
      setEnvironmentError(err instanceof Error ? err.message : String(err))
    })
  }, [currentFolder, environmentMenu.repoIdentity])

  const handleSelectBase = useCallback((baseBranch: string) => {
    if (!currentFolder) return
    const previous = location.selection.kind === 'create' ? location.selection : null
    const carry = previous?.carryLocalChanges ?? false
    const mode = previous?.mode ?? 'branch'
    const branchName = previous?.branchName ?? ''
    const store = useAppStore.getState()
    store.setPendingWorktree(currentFolder, baseBranch)
    store.setPendingMode(currentFolder, mode)
    store.setPendingBranchName(currentFolder, branchName)
    if (carry) store.setPendingCarryLocalChanges(currentFolder, true)
    patchFocusedCreate(currentFolder, { baseBranch, mode, branchName, carryLocalChanges: carry })
    setBranchesOpen(false)
    setSearch('')
  }, [currentFolder, location.selection])

  // Opening the Worktree tab prepares creation from the current checkout.
  // Keep an existing worktree or a previously edited create selection intact.
  useEffect(() => {
    if (!popoverOpen || mode !== 'worktree' || isOldSession || isGitRepo === false) return
    if (location.selection.kind !== 'local' || checkoutResolvedFolder !== currentFolder) return
    handleSelectBase(mainBranch || 'HEAD')
  }, [popoverOpen, mode, isOldSession, isGitRepo, location.selection.kind,
    checkoutResolvedFolder, currentFolder, mainBranch, handleSelectBase])

  const handleSetMode = useCallback((next: WorktreeMode) => {
    if (!currentFolder) return
    useAppStore.getState().setPendingMode(currentFolder, next)
    patchFocusedCreate(currentFolder, { mode: next })
  }, [currentFolder])

  const handleSetBranchName = useCallback((name: string) => {
    if (!currentFolder) return
    useAppStore.getState().setPendingBranchName(currentFolder, name)
    patchFocusedCreate(currentFolder, { branchName: name })
  }, [currentFolder])

  const handleSwitchToExisting = useCallback((entry: WorktreeEntry) => {
    if (!currentFolder) return
    setPopoverOpen(false)
    const environmentId = location.environmentId
    const path = remoteActiveFileRoot(currentFolder, entry.path)
    writeFocusedSelection(currentFolder, {
      environmentId,
      selection: { kind: 'existing', path, ...(entry.branch ? { branch: entry.branch } : {}) },
    }, {
      cwd: path,
      worktreePath: path,
      gitBranch: entry.branch || null,
    })
    void useAppStore.getState().switchToExistingWorktree(currentFolder, path, entry.branch || null)
  }, [currentFolder, location.environmentId])

  const handleToggleCarry = useCallback(() => {
    if (!currentFolder || location.selection.kind !== 'create') return
    const next = !location.selection.carryLocalChanges
    useAppStore.getState().setPendingCarryLocalChanges(currentFolder, next)
    patchFocusedCreate(currentFolder, { carryLocalChanges: next })
  }, [currentFolder, location.selection])

  const handleBranchSelect = useCallback(async (branch: string) => {
    // The checkout tab switches the shared project checkout, never a worktree path.
    if (!currentFolder || branch === mainBranch) return
    setPopoverOpen(false)
    const result = await window.app.switchGitBranch(currentFolder, branch)
    const info = await window.app.getGitInfo(currentFolder).catch(() => null)
    setMainBranch(info?.branch ?? null)
    setMainDirty(info?.dirty)
    if (!result.ok) setFailedCheckout({ branch, error: result.error ?? '' })
  }, [currentFolder, mainBranch])

  const handleCreateBranch = useCallback(async (name: string) => {
    if (!currentFolder) return
    setPopoverOpen(false)
    const result = await window.app.createBranch(currentFolder, name)
    if (result.ok) {
      const info = await window.app.getGitInfo(currentFolder).catch(() => null)
      setMainBranch(info?.branch ?? name)
      setMainDirty(info?.dirty)
    } else {
      setFailedCheckout({ branch: name, error: result.error ?? '' })
    }
  }, [currentFolder])

  const handleGitInit = useCallback(async () => {
    if (!currentFolder || initing) return
    setIniting(true)
    try {
      const result = await window.app.gitInit(currentFolder)
      if (result.ok) {
        toast.success(t('chat.git.initSuccess'))
        onRepositoryReady?.()
        void loadPopoverData()
      } else {
        toast.error(t('chat.git.initFailed', { error: result.error ?? '' }))
      }
    } finally {
      setIniting(false)
    }
  }, [currentFolder, initing, loadPopoverData, onRepositoryReady, t])

  const createMode = location.selection.kind === 'create' ? location.selection.mode : null
  const createBase = location.selection.kind === 'create' ? location.selection.baseBranch : null
  const createCarry = location.selection.kind === 'create' && location.selection.carryLocalChanges

  useEffect(() => {
    if (!currentFolder || createMode !== 'attach' || !createBase) return
    if (!worktreeInfo) return
    if (!checkedOutBranches.has(createBase)) return
    useAppStore.getState().setPendingMode(currentFolder, 'branch')
    patchFocusedCreate(currentFolder, { mode: 'branch' })
  }, [currentFolder, createMode, createBase, worktreeInfo, checkedOutBranches])

  useEffect(() => {
    if (!currentFolder || !createCarry || !mainDirty) return
    if (mainDirty.files > 0) return
    useAppStore.getState().setPendingCarryLocalChanges(currentFolder, false)
    patchFocusedCreate(currentFolder, { carryLocalChanges: false })
  }, [currentFolder, createCarry, mainDirty])

  const existingEntries = useMemo(() => {
    if (!worktreeInfo) return []
    return worktreeInfo.entries.filter((e) => !e.isMain)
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

  const pending = location.selection.kind === 'create' ? location.selection : null
  const isPending = !!pending
  const isActive = location.selection.kind === 'existing'
  const startedWorktree = isOldSession && location.selection.kind !== 'local'

  const activeEntry = isActive
    ? existingEntries.find((e) => sameWorktreePath(e.path, activePath))
    : undefined
  const activeIsDetached = activeEntry ? !activeEntry.branch : false
  const activeShortHead = activeEntry?.head ? activeEntry.head.slice(0, 7) : ''
  const pendingBase = pending?.baseBranch ?? ''
  const pendingMode = pending?.mode ?? 'branch'
  const pendingBranchName = pending?.branchName ?? ''
  const pendingCarry = pending?.carryLocalChanges ?? false
  const branchNameTaken = pendingMode === 'branch'
    && pendingBranchName.trim().length > 0
    && branchLists.local.includes(pendingBranchName.trim())
  const checkedOutReason = (branch: string): string | null => {
    if (!worktreeInfo || !checkedOutBranches.has(branch)) return null
    const mainEntry = worktreeInfo.entries.find((entry) => entry.isMain)
    if (mainEntry?.branch === branch) return t('chat.worktree.attachUnavailableMain')
    return t('chat.worktree.attachUnavailableOther')
  }
  const canCreateFromSearch = modeValue === 'checkout'
    && isGitRepo !== false
    && query.length > 0
    && query !== mainBranch
    && !branchLists.local.includes(query)
  const submitSearch = (event: FormEvent) => {
    event.preventDefault()
    if (!query || isGitRepo === false || modeValue !== 'checkout') return
    if (branchLists.local.includes(query) || query === mainBranch) {
      void handleBranchSelect(query)
      return
    }
    void handleCreateBranch(query)
  }
  const environmentOptions: WorkDirEnvironmentOption[] = environmentMenu.options.length > 0
    ? environmentMenu.options
    : [{
        environmentId: location.environmentId || 'local',
        connectionId: location.environmentId || 'local',
        label: environmentName,
        kind: 'current',
        needsUpgrade: false,
        hostKind: environmentKind,
        ...(environmentBucket?.path ? { path: environmentBucket.path } : {}),
      }]
  // A pending create shows only a name; the worktree icon tells it apart from
  // a checkout, and the tooltip keeps the full sentence.
  const pendingState: WorkDirState | null = isGitRepo === false || !isPending
    ? null
    : pendingMode === 'detach'
      ? { kind: 'createFrom', base: pendingBase }
      : pendingMode === 'attach'
        ? { kind: 'attachTo', base: pendingBase }
        : { kind: 'createBranch', name: pendingBranchName }
  // A session already knows its branch. The checkout read is only the live HEAD,
  // and "Local Checkout" is the settled empty state — never a loading placeholder.
  const sessionBranch = activeGitBranch || location.branch || null
  const checkoutReady = checkoutResolvedFolder === currentFolder
  const checkoutBranch = checkoutReady ? (mainBranch || sessionBranch) : sessionBranch
  const locationLabel = isGitRepo === false
    ? t('chat.git.uninitialized')
    : pendingState
      ? (pendingState.kind === 'createBranch' && pendingBranchName.trim() ? pendingBranchName.trim() : pendingBase)
      : isActive
        ? (activeIsDetached
            ? (activeShortHead || t('chat.worktree.detachedLabel'))
            : (activeEntry?.branch || sessionBranch || t('sidebar.hover.worktree')))
        : (checkoutBranch || (checkoutReady ? localCheckoutLabel : ''))
  const LocationIcon = isGitRepo !== false && (isPending || isActive) ? GitFork : GitBranch
  const showActiveDirty = isActive && !!activeDirty
  const dirtyDot = isGitRepo === false || isPending
    ? null
    : showActiveDirty
      ? (
        <Circle className={`size-1.5 shrink-0 ${activeDirty!.files > 0 ? 'fill-amber-500 text-amber-500' : 'fill-muted-foreground/40 text-muted-foreground/40'}`} />
      )
      : (!isActive && mainDirty && mainDirty.files > 0
        ? <Circle className="size-1.5 shrink-0 fill-amber-500 text-amber-500" />
        : null)
  const chipTitle = `${environmentName} · ${pendingState ? workDirTitle(pendingState, t) : locationLabel}`

  const environmentMenuNode = (
    <WorkDirEnvironmentMenu
      error={environmentError}
      readOnly={isOldSession}
      options={environmentOptions}
      selectedId={location.environmentId}
      onSelect={handleSelectEnvironment}
      onClone={handleCloneEnvironment}
    />
  )

  const currentConnectionId = (currentFolder && parseRemoteProjectKey(currentFolder)?.connectionId) || 'local'
  const sourceOptions = useMemo(() => checkoutSourceOptions({
    buckets: environmentMenu.buckets,
    currentConnectionId,
    repoIdentity: environmentMenu.repoIdentity,
    info: sourceInfo,
    pullRequests: !isRemoteProject,
    pullRequestsLabel: t('chat.git.sourcePullRequests'),
  }), [isRemoteProject, currentConnectionId, environmentMenu.buckets, environmentMenu.repoIdentity, sourceInfo, t])
  const refreshAfterLanding = () => {
    void loadPopoverData()
    void loadCheckoutSources()
    setIncomingNonce((nonce) => nonce + 1)
  }
  const handleLanded = ({ branch, checkout }: { branch: string; checkout: boolean }) => {
    if (!checkout) { refreshAfterLanding(); return }
    if (branch === mainBranch) { setPopoverOpen(false); return }
    void handleBranchSelect(branch)
  }
  const localNames = useMemo(() => new Set([
    ...(mainBranch ? [mainBranch] : []),
    ...branchLists.local,
  ]), [mainBranch, branchLists.local])
  const incomingItems = useMemo(() => {
    const byId = new Map(sourceOptions.map((option) => [option.id, option]))
    return sourceLists.flatMap(({ optionId, branches }) => {
      const option = byId.get(optionId)
      if (!option) return []
      return branchesForUnifiedList(option, branches, localNames).map((branch): IncomingBranchItem => ({ option, branch }))
    })
  }, [sourceLists, sourceOptions, localNames])
  const visibleIncoming = useMemo(() => {
    if (!lowerQuery) return incomingItems
    return incomingItems.filter((item) => [item.branch.title, item.branch.localName, item.option.label, item.branch.detail]
      .filter(Boolean).join(' ').toLowerCase().includes(lowerQuery))
  }, [incomingItems, lowerQuery])

  useEffect(() => {
    if (!popoverOpen || !currentFolder || isGitRepo === false) return
    const enabled = sourceOptions.filter((option) => !option.disabled)
    const unavailable = sourceOptions.flatMap((option) => option.disabled
      ? [{ id: option.id, text: `${option.label} · ${t(SOURCE_NOTICE[option.disabled])}` }]
      : [])
    let cancelled = false
    setSourceNotices(unavailable)
    if (!enabled.length) {
      setSourceLists([])
      setIncomingLoading(false)
      return
    }
    setIncomingLoading(true)
    void (async () => {
      const settled = await Promise.all(enabled.map(async (option) => {
        try {
          const result = await readCheckoutSourceBranches(currentFolder, option)
          if (cancelled) return null
          if (result.ok) return { ok: true as const, optionId: option.id, branches: result.branches }
          const text = result.reason === 'unsupported'
            ? t('chat.git.sourceUnsupported')
            : result.reason === 'unavailable'
              ? (option.group === 'pr' ? t('chat.git.sourceGhUnavailable') : t('chat.git.sourceUnavailable', { source: option.label }))
              : t('chat.git.sourceListFailed')
          return { ok: false as const, id: option.id, text: `${option.label} · ${text}` }
        } catch {
          return { ok: false as const, id: option.id, text: `${option.label} · ${t('chat.git.sourceListFailed')}` }
        }
      }))
      if (cancelled) return
      setSourceLists(settled.flatMap((item) => item?.ok ? [{ optionId: item.optionId, branches: item.branches }] : []))
      setSourceNotices([...unavailable, ...settled.flatMap((item) => item && !item.ok ? [{ id: item.id, text: item.text }] : [])])
      setIncomingLoading(false)
    })()
    return () => { cancelled = true }
  }, [popoverOpen, currentFolder, isGitRepo, sourceOptions, incomingNonce, t])

  const nodeOptions = sourceOptions.filter((option) => option.group === 'node')
  const nodeOptionIds = new Set(nodeOptions.map((option) => option.id))
  const directIncoming = visibleIncoming.filter((item) => item.option.group !== 'node')
  const nodeIncoming = visibleIncoming.filter((item) => item.option.group === 'node')
  const nodeNotices = sourceNotices.filter((notice) => nodeOptionIds.has(notice.id))
  const branchNotices = sourceNotices.filter((notice) => !nodeOptionIds.has(notice.id))
  const directLoading = incomingLoading && directIncoming.length === 0 && sourceOptions.some((option) => !option.disabled && option.group !== 'node')
  const nodeLoading = incomingLoading && nodeIncoming.length === 0 && nodeOptions.some((option) => !option.disabled)
  const incomingList = currentFolder && (directIncoming.length > 0 || directLoading)
    ? (
      <CheckoutBranchExtras
        folderPath={currentFolder}
        items={directIncoming}
        loading={directLoading}
        onLanded={handleLanded}
      />
    )
    : null
  const sourceNotice = branchNotices.length > 0
    ? (
      <>
        {branchNotices.map((notice) => (
          <div key={notice.id} className="px-3 py-1.5 text-xs text-muted-foreground">{notice.text}</div>
        ))}
      </>
    )
    : null
  const showSync = isGitRepo !== false && nodeOptions.length > 0 && !!currentFolder

  return (
    <>
      <Popover open={popoverOpen} onOpenChange={openPopover}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="flex min-w-0 max-w-full shrink items-center gap-1 overflow-hidden rounded-lg px-2 py-1 transition-colors hover:bg-muted hover:text-foreground"
            title={chipTitle}
          >
            {compact
              ? <LocationIcon className="size-3" />
              : (
                <LocationChip
                  kind={environmentKind}
                  connection={environmentBucket?.connection}
                  path={environmentBucket?.path}
                  environment={environmentName}
                  location={locationLabel}
                  icon={LocationIcon}
                  tag={pendingState?.kind === 'createFrom' ? t('chat.worktree.detachedLabel') : undefined}
                />
              )}
            {dirtyDot}
            {!compact && <ChevronDown className={`size-3 shrink-0 text-muted-foreground transition-transform duration-200 ${popoverOpen ? 'rotate-180' : ''}`} />}
          </button>
        </PopoverTrigger>
        {/* The terminal panel is below this chip. Bottom placement drops the
            shorter Worktree panel onto it once that panel fits in the gap. */}
        <PopoverContent
          className="w-80 overflow-y-auto p-0"
          align="start"
          side="top"
          avoidCollisions={false}
          style={{ maxHeight: 'var(--radix-popper-available-height)' }}
        >
          {startedWorktree ? (
            <>
              {/* Same as the worktree chip before the merge: the checkout and its status only. */}
              <WorktreeStatusHeader
                icon={activeIsDetached ? GitCommit : GitBranch}
                label={activeIsDetached ? activeShortHead : (activeEntry?.branch ?? activeGitBranch ?? '')}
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
            </>
          ) : (
            <>
              {environmentMenuNode}
              <Tabs value={modeValue} onValueChange={selectMode}>
                <div className="px-3 pt-2">
                  <TabsList className="h-9 w-full">
                    <TabsTrigger value="checkout" className="py-1.5">{t('chat.worktree.modeLocal')}</TabsTrigger>
                    <TabsTrigger value="worktree" className="py-1.5" disabled={isGitRepo === false}>{t('sidebar.hover.worktree')}</TabsTrigger>
                  </TabsList>
                </div>
                <TabPanelSlot value={modeValue} panels={[{ value: 'checkout', node: (
                  <>
                  <form className="border-b px-3 py-2" onSubmit={submitSearch}>
                    <input
                      type="text"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder={t(syncOpen ? 'chat.git.syncSearch' : 'chat.git.searchBranches')}
                      className="min-w-0 w-full bg-transparent text-xs outline-none focus-visible:shadow-none placeholder:text-muted-foreground"
                    />
                  </form>
                  {/* Opening sync collapses this list, the same way a base branch covers existing worktrees. */}
                  <PanelHeight open={!syncOpen}>
                    <>
                    {canCreateFromSearch && (
                      <button
                        type="button"
                        onClick={() => { void handleCreateBranch(query) }}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs outline-none hover:bg-accent focus-visible:shadow-none"
                      >
                        <Plus className="size-3 shrink-0 text-muted-foreground" />
                        <span className="truncate">{t('chat.git.createBranch', { name: query })}</span>
                      </button>
                    )}
                    <TabsContent value="checkout" forceMount className="focus-visible:shadow-none">
                      <CheckoutPanel
                        isGitRepo={isGitRepo}
                        environment={environmentName}
                        branch={!lowerQuery || (mainBranch ?? '').toLowerCase().includes(lowerQuery) ? mainBranch : null}
                        dirty={mainDirty}
                        local={filteredLocal}
                        loading={branchesLoading}
                        emptyLabel={directIncoming.length > 0 || query
                          ? null
                          : branchLists.error || undefined}
                        initing={initing}
                        onInit={() => { void handleGitInit() }}
                        onSelect={(branch) => { void handleBranchSelect(branch) }}
                        extra={incomingList}
                        notice={sourceNotice}
                      />
                    </TabsContent>
                    </>
                  </PanelHeight>
                  {showSync && currentFolder && (
                    <>
                      <EnvironmentSyncToggle
                        open={syncOpen}
                        sectionId={syncId}
                        onToggle={() => {
                          setSearch('')
                          setSyncOpen((open) => !open)
                        }}
                      />
                      <PanelHeight open={syncOpen}>
                        <EnvironmentSyncBody
                          sectionId={syncId}
                          folderPath={currentFolder}
                          items={nodeIncoming}
                          loading={nodeLoading}
                          notices={nodeNotices}
                          emptyLabel={query ? null : t('chat.git.sourceEmpty')}
                          onLanded={handleLanded}
                        />
                      </PanelHeight>
                    </>
                  )}
                  </>
                ) }, { value: 'worktree', node: (
                  <>
                  {/* A started session's worktree tab only forks. Searching worktrees does nothing there. */}
                  {!isOldSession && (
                    <form className="border-b px-3 py-2" onSubmit={submitSearch}>
                      <input
                        type="text"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={t(branchesOpen ? 'chat.worktree.searchBranchesPlaceholder' : 'chat.worktree.searchPlaceholder')}
                        className="min-w-0 w-full bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                      />
                    </form>
                  )}
                  <TabsContent value="worktree" forceMount>
                    {isOldSession ? (
                      activeSessionId && currentFolder ? (
                        <WorktreeForkSection
                          sessionId={activeSessionId}
                          dirty={mainDirty}
                          onForked={() => setPopoverOpen(false)}
                        />
                      ) : null
                    ) : (
                      <>
                        <WorktreeDraftPanel
                          branchesOpen={branchesOpen}
                          branchesId={branchesId}
                          entries={filteredExisting}
                          metas={wtMetas}
                          activePath={activePath}
                          local={filteredLocal}
                          pendingBase={pendingBase || location.branch || mainBranch || 'HEAD'}
                          pending={isPending}
                          loading={branchesLoading}
                          emptyEntriesLabel={query && existingEntries.length > 0 ? t('chat.worktree.noMatches') : t('chat.worktree.noneYet')}
                          emptyBranchesLabel={query ? t('chat.worktree.noMatches') : branchLists.error || t('chat.git.noBranches')}
                          attachReason={(branch) => pendingMode === 'attach' ? checkedOutReason(branch) : null}
                          onSelectExisting={handleSwitchToExisting}
                          onSelectBase={handleSelectBase}
                          onToggleBranches={() => {
                            setBranchesOpen((open) => !open)
                            setSearch('')
                          }}
                        />
                        {pending && (
                          <WorktreeCreatePanel
                            base={pendingBase}
                            mode={pending.mode}
                            branchName={pendingBranchName}
                            branchExists={branchNameTaken}
                            carry={pendingCarry}
                            dirty={mainDirty}
                            showAttach={!checkedOutReason(pendingBase)}
                            attachReason={checkedOutReason(pendingBase)}
                            onMode={handleSetMode}
                            onBranchName={handleSetBranchName}
                            onCarry={handleToggleCarry}
                          />
                        )}
                      </>
                    )}
                  </TabsContent>
                  </>
                ) }]} />
              </Tabs>
            </>
          )}
        </PopoverContent>
      </Popover>
      <Dialog open={!!failedCheckout} onOpenChange={(open) => { if (!open) setFailedCheckout(null) }}>
        <DialogContent className="sm:max-w-md overflow-hidden">
          <DialogHeader className="min-w-0">
            <DialogTitle>Checkout Failed</DialogTitle>
            <DialogDescription asChild>
              <div className="min-w-0 space-y-3 pt-1">
                <p>
                  Failed to switch to <strong>{failedCheckout?.branch}</strong>.
                </p>
                <pre className="min-w-0 max-w-full whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs text-muted-foreground">
                  {failedCheckout?.error}
                </pre>
                {mainDirty && mainDirty.files > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Tip: Commit your changes first, then switch branches.
                  </p>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="ghost" onClick={() => setFailedCheckout(null)}>
              Cancel
            </Button>
            {mainDirty && mainDirty.files > 0 && (
              <Button onClick={() => {
                useChatStore.getState().setDraftText('make a commit')
                setFailedCheckout(null)
              }}>
                Commit
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** The merged location chip is part of the remote-nodes experiment. */
export function WorkDirIndicator(props: WorkDirIndicatorProps) {
  const enabled = useAppStore((s) => s.experimentalRemoteNodesEnabled)
  if (!enabled) {
    return <WorkDirIndicatorClassic compact={props.compact} isGitRepo={props.isGitRepo} />
  }
  return <WorkDirIndicatorExperiment {...props} />
}
