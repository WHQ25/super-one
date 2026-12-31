import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  FileCode2,
  Filter,
  GitCommitHorizontal,
  Loader2,
  Rocket,
  Trash2,
  Waypoints,
  X,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Button } from '@superone/ui/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@superone/ui/components/ui/command'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { Switch } from '@superone/ui/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import { TooltipProvider } from '@superone/ui/components/ui/tooltip'
import { cn } from '@superone/ui/lib/utils'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import type { BotBehaviorItemView, BotBehaviorMode, BotBehaviorViewRef, BotBehaviorsView, BotPipelineEventType, BotPipelineManifest } from '@superone/shared/bot-program'
import { BOT_BEHAVIOR_EVENT_BY_TYPE } from '@superone/shared/bot-program'
import { HighlightedCodeBlock } from '@/components/chat/markdown/CodeBlock'
import { codePlugin } from '@/components/chat/markdown/code-plugins'
import { BehaviorCodeCard } from './BehaviorCodeCard'
import { behaviorStatusDotClass } from './BehaviorDryRunTrace'

import { P, EVENTS, NODE_HEIGHT, INSPECTOR_ASIDE_CLASS, EVENT_PAYLOADS, behaviorDisplayName, layoutBehaviorTree, TreeConnectorsSvg, EventNodeCard, BehaviorNodeCard, setNodeEnabled, VersionStatusDot } from './bot-behavior-tree'
export { layoutBehaviorTree, type BehaviorTreeLayout, type BehaviorTreeLayoutNode, type BehaviorTreeLayoutEdge } from './bot-behavior-tree'

export interface BotBehaviorsPanelProps {
  botId: string
  api?: BotManagementAPI
  initialView?: BotBehaviorsView
  initialSelectedNodeId?: string
  onTitleChange?: (title: string) => void
}

export function BotBehaviorsPanel({
  botId,
  api = window.app?.bots,
  initialView,
  initialSelectedNodeId,
  onTitleChange,
}: BotBehaviorsPanelProps) {
  const { t } = useTranslation()
  const [view, setView] = useState<BotBehaviorsView | null>(initialView ?? null)
  const [loading, setLoading] = useState(!initialView)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(
    initialSelectedNodeId ? `message_received:${initialSelectedNodeId}` : null,
  )
  const [filterMode, setFilterMode] = useState<'event' | 'behavior'>('event')
  const [selectedEvents, setSelectedEvents] = useState<BotPipelineEventType[]>([...EVENTS])
  const [selectedBehaviorId, setSelectedBehaviorId] = useState<string | null>(null)
  const [filterPickerOpen, setFilterPickerOpen] = useState(false)
  const [selectedRef, setSelectedRef] = useState<BotBehaviorViewRef | null>(initialView?.selectedRef ?? null)
  const selectedRefRef = useRef<BotBehaviorViewRef | null>(initialView?.selectedRef ?? null)
  useEffect(() => { selectedRefRef.current = selectedRef }, [selectedRef])
  const loadSeqRef = useRef(0)

  const load = useCallback(async (quiet = false, refOverride?: BotBehaviorViewRef) => {
    if (!api?.behaviors) {
      setLoading(false)
      return
    }
    const seq = loadSeqRef.current + 1
    loadSeqRef.current = seq
    if (!quiet) setLoading(true)
    setError(null)
    try {
      const next = await api.behaviors(botId, refOverride ?? selectedRefRef.current ?? undefined)
      if (loadSeqRef.current !== seq) return
      setView(next)
      if (!refOverride && !selectedRefRef.current && next.selectedRef) {
        setSelectedRef(next.selectedRef)
      }
    } catch (err) {
      if (loadSeqRef.current !== seq) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (loadSeqRef.current === seq) setLoading(false)
    }
  }, [api, botId])

  useEffect(() => {
    if (initialView) return
    const controller = new AbortController()
    queueMicrotask(() => { if (!controller.signal.aborted) void load(false) })
    const stopBots = api?.onChanged?.(() => { void load(true) })
    const stopHome = api?.onHomeChanged?.((changedBotId) => {
      if (changedBotId === botId) void load(true)
    })
    return () => {
      controller.abort()
      stopBots?.()
      stopHome?.()
    }
  }, [api, botId, initialView, load])

  useEffect(() => {
    onTitleChange?.(t(`${P}.tabTitle`))
  }, [onTitleChange, t])

  const metaById = new Map<string, BotBehaviorItemView>()
  for (const item of view?.behaviors ?? []) {
    metaById.set(`${item.eventType}:${item.id}`, item)
  }

  const selectedPipeline = selectedKey === 'pipeline'
  const selectedEvent = selectedKey?.startsWith('event:')
    ? (selectedKey.slice('event:'.length) as BotPipelineEventType)
    : null
  const selectedItem = view && selectedKey && !selectedEvent && !selectedPipeline ? metaById.get(selectedKey) ?? null : null

  const savePipeline = async (next: BotPipelineManifest, key: string) => {
    if (!api?.savePipeline) return
    setBusyKey(key)
    try {
      setView(await api.savePipeline(botId, next))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyKey(null)
    }
  }

  const toggleEnabled = (eventType: BotPipelineEventType, entryId: string, enabled: boolean) => {
    if (!view) return
    void savePipeline(
      {
        ...view.pipeline,
        [eventType]: setNodeEnabled(view.pipeline[eventType] ?? [], entryId, enabled),
      },
      `${eventType}:${entryId}`,
    )
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t('common.loading')}
      </div>
    )
  }

  if (error && !view) {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>{error}</span>
            <Button size="sm" variant="outline" onClick={() => void load(false)}>{t('common.retry')}</Button>
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  if (!view) {
    return <p className="p-4 text-xs text-muted-foreground">{t(`${P}.empty`)}</p>
  }

  const repo = view.repo
  const mode: BotBehaviorMode = repo?.mode ?? 'custom'
  const revisions = repo?.revisions ?? []
  const deployedRevision = revisions.find((rev) => rev.isDeployed) ?? null
  const defaultViewRef: BotBehaviorViewRef = mode === 'default'
    ? { kind: 'default' }
    : repo?.dirty
      ? { kind: 'draft' }
      : deployedRevision
        ? { kind: 'revision', hash: deployedRevision.hash }
        : revisions[0]
          ? { kind: 'revision', hash: revisions[0].hash }
          : { kind: 'draft' }
  const activeRef: BotBehaviorViewRef = selectedRef ?? view.selectedRef ?? defaultViewRef
  const activeRevision = activeRef.kind === 'revision'
    ? revisions.find((rev) => rev.hash === activeRef.hash) ?? null
    : null
  const isDraftView = activeRef.kind === 'draft'
  const isViewingEditable = isDraftView
  const isViewingDeployed = activeRef.kind === 'default'
    ? mode === 'default'
    : activeRef.kind === 'revision'
      ? mode === 'custom' && Boolean(activeRevision?.isDeployed)
      : false
  const triggerVersionLabel = activeRef.kind === 'default'
    ? t(`${P}.modeDefault`)
    : isDraftView
      ? t(`${P}.draftBadge`)
      : activeRevision?.label ?? (deployedRevision?.label ?? revisions[0]?.label ?? 'v1')
  const useMonoVersionLabel = activeRef.kind === 'revision'
  const statusKind: 'uncommitted' | 'deployed' | 'committed' | 'built_in' = isDraftView
    ? 'uncommitted'
    : isViewingDeployed
      ? 'deployed'
      : activeRef.kind === 'default'
        ? 'built_in'
        : 'committed'
  const statusDotKind: 'deployed' | 'draft' | 'undeployed' = isDraftView
    ? 'draft'
    : isViewingDeployed
      ? 'deployed'
      : 'undeployed'
  const statusLabel = statusKind === 'uncommitted'
    ? t(`${P}.uncommittedBadge`)
    : statusKind === 'deployed'
      ? t(`${P}.deployedBadge`)
      : statusKind === 'built_in'
        ? t(`${P}.builtInBadge`)
        : t(`${P}.committedBadge`)
  const versionStatusDot = (
    <VersionStatusDot status={statusDotKind} label={statusLabel} />
  )
  const canCommit = isDraftView && Boolean(repo?.dirty)
  const canDeploy = isDraftView
    ? Boolean(repo?.dirty || mode === 'default' || repo?.undeployedChanges)
    : !isViewingDeployed
  const deployUnavailable = activeRef.kind === 'default'
    ? !api?.setBehaviorMode
    : activeRef.kind === 'draft'
      ? !api?.deployBehaviors
      : !api?.rollbackBehaviors

  const isSameRef = (a: BotBehaviorViewRef, b: BotBehaviorViewRef): boolean => {
    if (a.kind !== b.kind) return false
    if (a.kind === 'revision' && b.kind === 'revision') return a.hash === b.hash
    return true
  }

  const handleSelectRef = async (nextRef: BotBehaviorViewRef) => {
    if (isSameRef(activeRef, nextRef)) return
    setSelectedRef(nextRef)
    selectedRefRef.current = nextRef
    if (!api?.behaviors) return
    const seq = loadSeqRef.current + 1
    loadSeqRef.current = seq
    setBusyKey('view')
    try {
      const nextView = await api.behaviors(botId, nextRef)
      if (loadSeqRef.current !== seq) return
      setView(nextView)
    } catch (err) {
      if (loadSeqRef.current !== seq) return
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      if (loadSeqRef.current === seq) setBusyKey(null)
    }
  }

  const handleCommit = async () => {
    if (!api?.commitBehaviors) return
    setBusyKey('commit')
    try {
      const nextView = await api.commitBehaviors(botId)
      setView(nextView)
      const nextRef = nextView.selectedRef ?? (nextView.repo?.revisions[0] ? { kind: 'revision' as const, hash: nextView.repo.revisions[0].hash } : null)
      setSelectedRef(nextRef)
      selectedRefRef.current = nextRef
      toast.success(t(`${P}.committedToast`))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t(`${P}.commitFailed`))
    } finally {
      setBusyKey(null)
    }
  }

  const handleDeploy = async () => {
    if (!canDeploy) return
    setBusyKey('deploy')
    try {
      if (activeRef.kind === 'default') {
        if (!api?.setBehaviorMode) return
        const nextView = await api.setBehaviorMode(botId, 'default')
        setView(nextView)
      } else if (activeRef.kind === 'draft') {
        if (!api?.deployBehaviors) return
        let nextView = await api.deployBehaviors(botId)
        setView(nextView)
        if (mode === 'default' && api?.setBehaviorMode) {
          nextView = await api.setBehaviorMode(botId, 'custom')
          setView(nextView)
        }
        const deployedHash = nextView.repo?.deployedCommit ?? nextView.repo?.revisions[0]?.hash
        const nextRef: BotBehaviorViewRef | null = deployedHash ? { kind: 'revision', hash: deployedHash } : nextView.selectedRef ?? null
        setSelectedRef(nextRef)
        selectedRefRef.current = nextRef
      } else if (activeRef.kind === 'revision') {
        if (!api?.rollbackBehaviors) return
        let nextView = await api.rollbackBehaviors(botId, activeRef.hash)
        setView(nextView)
        if (mode === 'default' && api?.setBehaviorMode) {
          nextView = await api.setBehaviorMode(botId, 'custom')
          setView(nextView)
        }
        if (api?.behaviors) {
          const refreshed = await api.behaviors(botId, activeRef)
          setView(refreshed)
        }
      }
      toast.success(t(`${P}.deployedToast`))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t(`${P}.deployFailed`))
    } finally {
      setBusyKey(null)
    }
  }

  const isFiltered = filterMode === 'behavior'
    ? selectedBehaviorId !== null
    : selectedEvents.length < EVENTS.length
  const behaviorGroups = (() => {
    const map = new Map<string, { id: string; name: string; items: BotBehaviorItemView[] }>()
    for (const item of view.behaviors) {
      const existing = map.get(item.id)
      if (existing) {
        existing.items.push(item)
        if (!existing.name && item.name) existing.name = item.name
      } else {
        map.set(item.id, { id: item.id, name: behaviorDisplayName(item), items: [item] })
      }
    }
    return Array.from(map.values())
  })()
  const activeBehaviorGroup = filterMode === 'behavior' && selectedBehaviorId
    ? behaviorGroups.find((g) => g.id === selectedBehaviorId) ?? null
    : null
  const filterButtonLabel = filterMode === 'behavior' && activeBehaviorGroup
    ? activeBehaviorGroup.name
    : t(`${P}.filter`)
  const eventDescription = (eventType: BotPipelineEventType) =>
    t(`${P}.events.${eventType}`, { defaultValue: BOT_BEHAVIOR_EVENT_BY_TYPE[eventType].description })
  const toggleEventFilter = (eventType: BotPipelineEventType) => {
    setFilterMode('event')
    setSelectedBehaviorId(null)
    setSelectedEvents((prev) => {
      if (prev.includes(eventType)) {
        if (prev.length === 1) return prev
        const next = prev.filter((e) => e !== eventType)
        setSelectedKey((cur) => {
          if (!cur || cur === 'pipeline') return cur
          if (cur === `event:${eventType}` || cur.startsWith(`${eventType}:`)) return null
          return cur
        })
        return next
      }
      return EVENTS.filter((e) => e === eventType || prev.includes(e))
    })
  }
  const selectBehaviorFilter = (id: string) => {
    setFilterMode('behavior')
    setSelectedBehaviorId(id)
    setSelectedKey((cur) => {
      if (!cur || cur === 'pipeline') return cur
      if (cur.endsWith(`:${id}`)) return cur
      return null
    })
    setFilterPickerOpen(false)
  }

  return (
    <div className="flex h-full flex-col overflow-hidden" data-bot-behaviors={botId}>
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Waypoints className="size-4 text-foreground" />
          <h2 className="text-sm font-semibold text-foreground">{t(`${P}.tabTitle`)}</h2>
          {repo ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  data-behavior-version-trigger=""
                  disabled={busyKey !== null}
                  className={cn(
                    'group inline-flex h-5 cursor-pointer items-center gap-1.5 px-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50',
                    useMonoVersionLabel && 'font-mono',
                  )}
                >
                  {versionStatusDot}
                  <span>{triggerVersionLabel}</span>
                  <ChevronDown className="size-3 shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-180" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-72">
                <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
                  {t(`${P}.historyTitle`)}
                </DropdownMenuLabel>
                <DropdownMenuItem
                  data-behavior-version-draft=""
                  disabled={busyKey !== null}
                  onSelect={() => void handleSelectRef({ kind: 'draft' })}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <VersionStatusDot status="draft" label={t(`${P}.uncommittedBadge`)} dataAttr="data-behavior-uncommitted-indicator" />
                    <span className="text-[11px] font-semibold">{t(`${P}.draftBadge`)}</span>
                  </div>
                  {isDraftView && <Check className="size-3.5 shrink-0 text-foreground" />}
                </DropdownMenuItem>
                {revisions.length > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    {revisions.map((rev) => {
                      const isRevDeployed = mode === 'custom' && rev.isDeployed
                      const isRevSelected = activeRef.kind === 'revision' && activeRef.hash === rev.hash
                      return (
                        <DropdownMenuItem
                          key={rev.hash}
                          disabled={busyKey !== null}
                          onSelect={() => void handleSelectRef({ kind: 'revision', hash: rev.hash })}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <VersionStatusDot
                              status={isRevDeployed ? 'deployed' : 'undeployed'}
                              label={isRevDeployed ? t(`${P}.deployedBadge`) : t(`${P}.committedBadge`)}
                              dataAttr={isRevDeployed ? 'data-behavior-deployed-indicator' : undefined}
                            />
                            <span className="shrink-0 font-mono text-[11px] font-semibold">{rev.label}</span>
                            <span className="truncate text-[11px] text-muted-foreground">{rev.message || rev.shortHash}</span>
                          </div>
                          {isRevSelected && <Check className="size-3.5 shrink-0 text-foreground" />}
                        </DropdownMenuItem>
                      )
                    })}
                  </>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  data-behavior-mode-default=""
                  disabled={busyKey !== null}
                  onSelect={() => void handleSelectRef({ kind: 'default' })}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <VersionStatusDot
                      status={mode === 'default' ? 'deployed' : 'undeployed'}
                      label={mode === 'default' ? t(`${P}.deployedBadge`) : t(`${P}.builtInBadge`)}
                      dataAttr={mode === 'default' ? 'data-behavior-deployed-indicator' : undefined}
                    />
                    <span className="text-[11px] font-medium">{t(`${P}.modeDefault`)}</span>
                  </div>
                  {activeRef.kind === 'default' && <Check className="size-3.5 shrink-0 text-foreground" />}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <span className="inline-flex h-5 items-center gap-1.5 px-0.5 font-mono text-[11px] font-medium text-muted-foreground">
              {versionStatusDot}
              <span>{triggerVersionLabel}</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Popover open={filterPickerOpen} onOpenChange={setFilterPickerOpen}>
            <PopoverTrigger asChild>
              <Button
                size="sm"
                variant={isFiltered ? 'secondary' : 'outline'}
                data-behavior-filter-trigger=""
                aria-expanded={filterPickerOpen}
                className="h-7 max-w-44 gap-1.5 px-2 text-xs"
              >
                <Filter className="size-3.5 shrink-0" />
                <span className="truncate">{filterButtonLabel}</span>
                {filterMode === 'event' && selectedEvents.length < EVENTS.length && (
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{selectedEvents.length}</span>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-0">
              <div className="flex items-center justify-between gap-2 border-b border-border/60 px-2.5 py-2">
                <Tabs
                  value={filterMode}
                  onValueChange={(next) => {
                    const modeNext = next as 'event' | 'behavior'
                    setFilterMode(modeNext)
                    if (modeNext === 'event') setSelectedBehaviorId(null)
                  }}
                >
                  <TabsList className="h-7" data-behavior-filter-mode="">
                    <TabsTrigger value="event" className="h-5.5 px-2 text-[11px]">
                      {t(`${P}.filterByEvent`)}
                    </TabsTrigger>
                    <TabsTrigger value="behavior" className="h-5.5 px-2 text-[11px]">
                      {t(`${P}.filterByBehavior`)}
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                {filterMode === 'event' && selectedEvents.length < EVENTS.length && (
                  <button
                    type="button"
                    onClick={() => setSelectedEvents([...EVENTS])}
                    className="cursor-pointer text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {t(`${P}.filterAll`)}
                  </button>
                )}
              </div>
              {filterMode === 'event' ? (
                <Command key="event">
                  <CommandInput placeholder={t(`${P}.searchEvents`)} className="h-8 text-xs" />
                  <CommandList>
                    <CommandEmpty className="py-4 text-center text-xs text-muted-foreground">
                      {t(`${P}.noMatchingEvents`)}
                    </CommandEmpty>
                    <CommandGroup>
                      {EVENTS.map((eventType) => {
                        const count = view.behaviors.filter((item) => item.eventType === eventType).length
                        const description = eventDescription(eventType)
                        const isChecked = selectedEvents.includes(eventType)
                        return (
                          <CommandItem
                            key={eventType}
                            value={`${eventType} ${description}`}
                            data-behavior-event-option={eventType}
                            onSelect={() => toggleEventFilter(eventType)}
                            className="flex cursor-pointer items-center justify-between gap-2 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <Zap className={cn('size-3 shrink-0', isChecked ? 'text-amber-500' : 'text-muted-foreground/70')} />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate font-mono text-[11px] font-medium">{eventType}</span>
                                  <span className="text-[10px] text-muted-foreground">{count}</span>
                                </div>
                                <p className="truncate text-[10px] text-muted-foreground">{description}</p>
                              </div>
                            </div>
                            {isChecked && <Check className="size-3.5 shrink-0 text-foreground" />}
                          </CommandItem>
                        )
                      })}
                    </CommandGroup>
                  </CommandList>
                </Command>
              ) : (
                <Command key="behavior">
                  <CommandInput placeholder={t(`${P}.searchBehaviors`)} className="h-8 text-xs" />
                  <CommandList>
                    <CommandEmpty className="py-4 text-center text-xs text-muted-foreground">
                      {t(`${P}.noMatchingBehaviors`)}
                    </CommandEmpty>
                    <CommandGroup>
                      {behaviorGroups.map((group) => {
                        const eventLabels = group.items.map((item) => item.eventType).join(', ')
                        const isSelected = selectedBehaviorId === group.id
                        return (
                          <CommandItem
                            key={group.id}
                            value={`${group.name} ${group.id} ${eventLabels} ${group.items.map((i) => i.description ?? '').join(' ')}`}
                            data-behavior-filter-option={group.id}
                            onSelect={() => selectBehaviorFilter(group.id)}
                            className="flex cursor-pointer items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[11px] font-medium">{group.name}</span>
                                <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{group.id}</span>
                              </div>
                              <p className="truncate font-mono text-[10px] text-muted-foreground">{eventLabels}</p>
                            </div>
                            {isSelected && <Check className="size-3.5 shrink-0 text-foreground" />}
                          </CommandItem>
                        )
                      })}
                    </CommandGroup>
                  </CommandList>
                </Command>
              )}
            </PopoverContent>
          </Popover>
          <Button
            size="sm"
            variant={selectedPipeline ? 'secondary' : 'outline'}
            aria-pressed={selectedPipeline}
            data-behavior-pipeline-btn=""
            className="h-7 px-2 text-xs"
            onClick={() => setSelectedKey((prev) => (prev === 'pipeline' ? null : 'pipeline'))}
          >
            <FileCode2 className="size-3.5" />
            pipeline.json
          </Button>
          {canCommit && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              data-behavior-commit-btn=""
              disabled={busyKey !== null || !api?.commitBehaviors}
              onClick={() => void handleCommit()}
            >
              {busyKey === 'commit' ? <Loader2 className="size-3.5 animate-spin" /> : <GitCommitHorizontal className="size-3.5" />}
              {t(`${P}.commit`)}
            </Button>
          )}
          {canDeploy && (
            <Button
              size="sm"
              className="h-7 px-2 text-xs"
              data-behavior-deploy-btn=""
              disabled={busyKey !== null || deployUnavailable}
              onClick={() => void handleDeploy()}
            >
              {busyKey === 'deploy' ? <Loader2 className="size-3.5 animate-spin" /> : <Rocket className="size-3.5" />}
              {t(`${P}.deploy`)}
            </Button>
          )}
        </div>
      </header>

      {view.pipelineError && (
        <div className="flex shrink-0 items-center gap-2 border-b border-destructive/30 bg-destructive/5 px-4 py-1.5 text-xs text-destructive" data-pipeline-error="">
          <AlertTriangle className="size-3.5 shrink-0" />
          <span className="truncate font-mono">{view.pipelineError}</span>
        </div>
      )}

      <div className="@container relative flex min-h-0 flex-1 overflow-hidden">
        <TooltipProvider delayDuration={250}>
          <div
            className="min-w-0 flex-1 overflow-auto bg-[radial-gradient(color-mix(in_srgb,var(--border)_65%,transparent)_1px,transparent_1px)] p-4 [background-size:16px_16px]"
            onClick={() => setSelectedKey(null)}
          >
            {(() => {
              const highlightedBehaviorId = filterMode === 'behavior' && activeBehaviorGroup ? activeBehaviorGroup.id : null
              const visibleEvents = highlightedBehaviorId
                ? EVENTS.filter((eventType) => activeBehaviorGroup!.items.some((item) => item.eventType === eventType))
                : selectedEvents
              if (filterMode === 'behavior' && !activeBehaviorGroup) {
                return <p className="text-xs text-muted-foreground">{t(`${P}.noBehaviorsForFilter`)}</p>
              }
              return (
                <div className="space-y-8" {...(highlightedBehaviorId ? { 'data-behavior-filter-view': highlightedBehaviorId } : {})}>
                  {visibleEvents.map((eventType) => {
                    const allNodes = view.pipeline[eventType] ?? []
                    const layout = layoutBehaviorTree(eventType, allNodes)
                    return (
                      <section key={eventType} className="space-y-2" data-behavior-event={eventType}>
                        <p className="text-[11px] font-medium text-muted-foreground">{eventDescription(eventType)}</p>
                        {layout.nodes.length > 0 ? (
                          <div
                            className="relative"
                            style={{ width: layout.width, height: layout.height }}
                          >
                            <TreeConnectorsSvg
                              layout={layout}
                              metaById={metaById}
                              eventType={eventType}
                              dimmed={Boolean(highlightedBehaviorId)}
                            />
                            <EventNodeCard
                              eventType={eventType}
                              description={eventDescription(eventType)}
                              selected={selectedEvent === eventType}
                              dimmed={Boolean(highlightedBehaviorId)}
                              style={{
                                left: 0,
                                top: layout.eventCenterY - NODE_HEIGHT / 2,
                                width: layout.eventWidth,
                              }}
                              onSelect={() => setSelectedKey(`event:${eventType}`)}
                            />
                            {layout.nodes.map((placed) => {
                              const key = `${eventType}:${placed.node.id}`
                              const item = metaById.get(key) ?? {
                                id: placed.node.id,
                                file: `${placed.node.id}/index.ts`,
                                absPath: `${placed.node.id}/index.ts`,
                                eventType,
                                enabled: placed.node.enabled !== false,
                              }
                              return (
                                <BehaviorNodeCard
                                  key={placed.node.id}
                                  item={item}
                                  selected={selectedKey === key}
                                  dimmed={Boolean(highlightedBehaviorId && placed.node.id !== highlightedBehaviorId)}
                                  style={{ left: placed.x, top: placed.y, width: placed.width }}
                                  onSelect={() => setSelectedKey(key)}
                                />
                              )
                            })}
                          </div>
                        ) : (
                          <div className="flex items-center gap-3">
                            <EventNodeCard
                              eventType={eventType}
                              description={eventDescription(eventType)}
                              selected={selectedEvent === eventType}
                              dimmed={Boolean(highlightedBehaviorId)}
                              onSelect={() => setSelectedKey(`event:${eventType}`)}
                            />
                            <p className="text-xs text-muted-foreground">{t(`${P}.noEventBehaviors`)}</p>
                          </div>
                        )}
                      </section>
                    )
                  })}
                </div>
              )
            })()}
          </div>
        </TooltipProvider>

        {selectedPipeline && (
          <aside
            className={INSPECTOR_ASIDE_CLASS}
            data-pipeline-inspector=""
          >
            <div className="flex items-start justify-between gap-2 border-b border-border/60 px-3.5 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <div className="flex min-w-0 items-center gap-2">
                  <FileCode2 className="size-3.5 shrink-0 text-foreground" />
                  <span className="truncate font-mono text-xs font-semibold text-foreground">pipeline.json</span>
                </div>
                <p className="truncate pl-5 font-mono text-[11px] text-muted-foreground">
                  {view.pipelinePath}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="size-6 px-0"
                aria-label={t('common.close')}
                onClick={() => setSelectedKey(null)}
              >
                <X className="size-3.5" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3.5 text-xs">
              <BehaviorCodeCard
                fileName="pipeline.json"
                filePath={view.pipelinePath}
                isLocal
                value={JSON.stringify(view.pipeline, null, 2)}
                language="json"
              />
            </div>
          </aside>
        )}

        {selectedEvent && (() => {
          const eventItems = view.behaviors.filter((item) => item.eventType === selectedEvent)
          const enabledCount = eventItems.filter((item) => item.enabled).length
          return (
            <aside
              className={INSPECTOR_ASIDE_CLASS}
              data-event-inspector={selectedEvent}
            >
              <div className="flex items-start justify-between gap-2 border-b border-border/60 px-3.5 py-2.5">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <Zap className="size-3.5 shrink-0 text-amber-500" />
                    <span className="truncate font-mono text-xs font-semibold text-foreground">{selectedEvent}</span>
                  </div>
                  <p className="truncate pl-5 text-[11px] text-muted-foreground">{t(`${P}.events.${selectedEvent}`)}</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="size-6 px-0"
                  aria-label={t('common.close')}
                  onClick={() => setSelectedKey(null)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3.5 text-xs">
                <div className="space-y-1">
                  <p className="text-[11px] font-medium text-muted-foreground">{t(`${P}.eventDoc.triggerLabel`)}</p>
                  <p className="leading-relaxed text-foreground">{t(`${P}.eventDoc.triggers.${selectedEvent}`)}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-[11px] font-medium text-muted-foreground">{t(`${P}.eventDoc.subscribedLabel`)}</p>
                  <p className="text-foreground">{t(`${P}.eventDoc.subscribedValue`, { count: eventItems.length, enabled: enabledCount })}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-[11px] font-medium text-muted-foreground">{t(`${P}.eventDoc.payloadLabel`)}</p>
                  <div className="[&_pre]:!text-xs [&_code]:!text-xs [&_pre]:!leading-[1.6]" data-event-payload-code="">
                    <HighlightedCodeBlock
                      code={EVENT_PAYLOADS[selectedEvent]}
                      language="typescript"
                      codePlugin={codePlugin}
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <p className="text-[11px] font-medium text-muted-foreground">{t(`${P}.eventDoc.fallthroughLabel`)}</p>
                  <p className="leading-relaxed text-foreground">{t(`${P}.eventDoc.fallthroughs.${BOT_BEHAVIOR_EVENT_BY_TYPE[selectedEvent].delivery}`)}</p>
                </div>
              </div>
            </aside>
          )
        })()}

        {selectedItem && (
          <aside
            className={INSPECTOR_ASIDE_CLASS}
            data-behavior-inspector={selectedItem.id}
          >
            <div className="flex items-start justify-between gap-2 border-b border-border/60 px-3.5 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className={cn('size-2 shrink-0 rounded-full', behaviorStatusDotClass(selectedItem.lastStatus, selectedItem.enabled))} />
                  <span className="truncate text-xs font-semibold text-foreground">{behaviorDisplayName(selectedItem)}</span>
                </div>
                <p className="truncate pl-4 font-mono text-[11px] text-muted-foreground">{selectedItem.handlerFile ?? selectedItem.file}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Switch
                  aria-label={`${selectedItem.file} ${t(`${P}.enabled`)}`}
                  checked={selectedItem.enabled}
                  disabled={busyKey !== null || !isViewingEditable}
                  onCheckedChange={(enabled) => toggleEnabled(selectedItem.eventType, selectedItem.id, enabled)}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="size-6 px-0"
                  aria-label={t('common.close')}
                  onClick={() => setSelectedKey(null)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3.5 text-xs">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-foreground" data-behavior-inspector-event="">
                    <Zap className="size-3 text-amber-500" />
                    {selectedItem.eventType}
                  </span>
                  {selectedItem.timeoutMs !== undefined && (
                    <span
                      className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                      data-behavior-inspector-timeout=""
                    >
                      {selectedItem.timeoutMs}ms
                    </span>
                  )}
                  {selectedItem.actionsRevision && (
                    <span
                      className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                      data-behavior-inspector-actions-rev=""
                    >
                      actions@{selectedItem.actionsRevision}
                    </span>
                  )}
                </div>
                {selectedItem.description && (
                  <p className="leading-relaxed text-foreground" data-behavior-inspector-description="">
                    {selectedItem.description}
                  </p>
                )}
              </div>

              <BehaviorCodeCard
                fileName={selectedItem.handlerFile ?? selectedItem.file}
                filePath={selectedItem.handlerAbsPath ?? selectedItem.absPath}
                isLocal
                value={selectedItem.source ?? ''}
              />

              {selectedItem.testFile && (
                <BehaviorCodeCard
                  fileName={selectedItem.testFile}
                  filePath={selectedItem.testAbsPath}
                  isLocal
                  value={selectedItem.testSource ?? ''}
                />
              )}

              {selectedItem.lastError && (
                <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-[11px] text-destructive">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <p className="min-w-0 break-words font-mono">{selectedItem.lastError}</p>
                </div>
              )}

              {selectedItem.lastTestError && (
                <p className="break-words rounded bg-destructive/10 px-2 py-1.5 font-mono text-[11px] text-destructive">
                  {selectedItem.lastTestError}
                </p>
              )}

              {(() => {
                const itemLogs = view.logs
                  .filter((log) => log.behaviorId === selectedItem.id && log.eventType === selectedItem.eventType)
                  .slice(0, 10)
                if (itemLogs.length === 0) return null
                return (
                  <div className="space-y-1.5 border-t border-border/60 pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[11px] font-medium text-muted-foreground">{t(`${P}.recentRuns`)}</p>
                      {api?.clearBehaviorLogs && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-5 gap-1 px-1.5 text-[10px] text-muted-foreground hover:text-destructive"
                          onClick={() => void api.clearBehaviorLogs?.(botId, selectedItem.file).then(() => load(true))}
                        >
                          <Trash2 className="size-2.5" />
                          {t(`${P}.clearLogs`)}
                        </Button>
                      )}
                    </div>
                    <ul className="space-y-1.5">
                      {itemLogs.map((log) => (
                        <li key={log.id} className="space-y-1 rounded-md bg-muted/30 px-2 py-1.5 font-mono text-[11px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={cn('size-1.5 rounded-full', behaviorStatusDotClass(log.status, true))} />
                            <span className="text-foreground">{log.status}</span>
                            {log.action && <span className="text-muted-foreground">({log.action})</span>}
                            <span className="text-muted-foreground">{log.durationMs}ms</span>
                            {log.revisionId && <code title={log.revisionId}>{log.revisionId.slice(0, 12)}</code>}
                          </div>
                          {log.error && <p className="break-words text-destructive">{log.error}</p>}
                          {log.trace && log.trace.length > 0 && (
                            <details className="pt-0.5" data-behavior-log-trace="">
                              <summary className="cursor-pointer select-none text-[10px] text-muted-foreground hover:text-foreground">
                                trace ({log.trace.length})
                              </summary>
                              <ul className="mt-1 space-y-0.5 border-l border-border/60 pl-2 text-[10px] text-muted-foreground">
                                {log.trace.map((entry, index) => {
                                  const detailText = entry.detail === undefined
                                    ? ''
                                    : (() => {
                                        try {
                                          const raw = typeof entry.detail === 'string' ? entry.detail : JSON.stringify(entry.detail)
                                          return raw.length > 180 ? `${raw.slice(0, 179)}…` : raw
                                        } catch {
                                          return String(entry.detail)
                                        }
                                      })()
                                  return (
                                    <li key={`${log.id}-t-${index}`} className="break-words">
                                      <span className="text-foreground">{entry.kind}</span>
                                      {entry.target ? <span> {entry.target}</span> : null}
                                      {detailText ? <span className="opacity-80"> — {detailText}</span> : null}
                                    </li>
                                  )
                                })}
                              </ul>
                            </details>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )
              })()}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}
