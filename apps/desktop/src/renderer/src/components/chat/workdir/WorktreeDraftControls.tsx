import { useEffect, useLayoutEffect, useRef, type ComponentType, type ReactNode } from 'react'
import { motion, useAnimate, useReducedMotion } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronRight, GitBranch } from 'lucide-react'
import { Badge } from '@superone/ui/components/ui/badge'
import { useScrollEdgeFade } from '@superone/ui/lib/use-scroll-edge-fade'
import type { GitDirtyStatus, WorktreeEntry, WorktreeMode } from '@superone/shared/agent-types'
import type { NodeLinkPath } from '@superone/shared/environment/node-route'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { EnvironmentKindIcon } from '@/components/sidebar/multi-host/EnvironmentSectionHeader'
import type { EnvironmentConnection, EnvironmentKind } from '@/lib/multi-host/types'
import { DiffStat } from './DiffStat'
import { WorktreeEntryRow } from './WorktreeEntryRow'

export interface WtMeta {
  dirty?: GitDirtyStatus
  shortHead: string
  baseBranch?: string | null
  isDetached: boolean
}

export function sameWorktreePath(a: string | null | undefined, b: string | null | undefined): boolean {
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

export function LocationChip({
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

const TAB_PANEL_SPRING = { type: 'spring', bounce: 0.15, duration: 0.3 } as const

export function PanelHeight({ open, children }: { open: boolean; children: ReactNode }) {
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

export function TabPanelSlot({ value, panels }: { value: string; panels: { value: string; node: ReactNode }[] }) {
  const reduceMotion = useReducedMotion()
  // The animation scope is a ref to the slot element.
  const [slotRef, animate] = useAnimate<HTMLDivElement>()
  const restHeight = useRef(0)
  const switching = useRef(false)
  const mounted = useRef(false)

  useEffect(() => {
    const slot = slotRef.current
    if (!slot) return
    const observer = new ResizeObserver(() => {
      if (!switching.current) restHeight.current = slot.offsetHeight
    })
    observer.observe(slot)
    return () => observer.disconnect()
  }, [slotRef])

  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    const slot = slotRef.current
    const body = slot?.querySelector<HTMLElement>(`[data-panel="${value}"]`)
    if (!slot || !body || reduceMotion) return
    const from = switching.current ? slot.offsetHeight : restHeight.current
    switching.current = true
    slot.style.height = `${from}px`
    let target = body.offsetHeight
    let controls = animate(slot, { height: target }, TAB_PANEL_SPRING)
    let current = true
    const settle = (run: typeof controls) => {
      void run.then(() => {
        if (!current || run !== controls) return
        switching.current = false
        slot.style.height = ''
        restHeight.current = slot.offsetHeight
        observer.disconnect()
      })
    }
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
  }, [value, reduceMotion, slotRef, animate])

  return (
    <div ref={slotRef} className="overflow-hidden" data-slot="workdir-panel">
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

export function WorktreeDraftPanel({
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

export function WorktreeCreatePanel({
  base,
  mode,
  branchName,
  branchExists,
  carry,
  dirty,
  showAttach,
  attachReason,
  hint,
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
  hint?: string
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
            className={`mb-2 w-full rounded-md border bg-transparent px-2 py-1.5 text-xs outline-none focus:ring-1 ${branchExists ? 'border-red-500 focus:ring-red-500' : 'border-input focus:ring-ring'}`}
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
      <div className="mt-2 text-xs text-muted-foreground">{hint ?? t('chat.worktree.lazyHint')}</div>
    </div>
  )
}
