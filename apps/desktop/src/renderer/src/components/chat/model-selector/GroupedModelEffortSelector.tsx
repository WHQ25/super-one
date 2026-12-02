import { isCodexAccountProvider } from '@superone/shared/codex-accounts'
import { isAntigravityAccountProvider } from '@superone/shared/antigravity-auth'
import { codexSpeedTriggerLabel } from '@superone/shared/codex-fast-mode'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { LucideIcon } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ChevronDown, ChevronRight, RefreshCw, Search, Settings2, X, Zap } from 'lucide-react'
import { Command, CommandInput } from '@superone/ui/components/ui/command'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import { Switch } from '@superone/ui/components/ui/switch'
import { cn } from '@superone/ui/lib/utils'
import { ProviderOptionLabel } from '@/components/settings/providers/DefaultProviderRow'

export interface SelectorModelOption {
  id: string
  name: string
  description?: string
}

export interface SelectorModelGroup {
  id: string
  name: string
  models: SelectorModelOption[]
}

export interface SelectorEffortOption {
  value: string
  label: string
  description?: string
}

export interface SelectorProviderOption {
  id: string | null
  name: string
  brand?: string | null
  /** Custom platforms have no brand icon — their site favicon (data URL) is the only mark. */
  icon?: string | null
  keyName?: string
  description?: string
}

export interface SelectorAgentOption {
  id: string
  name: string
  description?: string
}

export interface SelectorModeOption {
  id: string
  name: string
  description?: string
  icon: LucideIcon
  disabled?: boolean
}

/** Non-effort catalog param shown under Options (toggle or multi-choice). */
export interface SelectorCatalogParam {
  id: string
  label: string
  kind: 'toggle' | 'choice'
  values: Array<{ value: string; label: string }>
  selected: string
  /** Muted line under a toggle's label. */
  description?: string
}

interface GroupedModelEffortSelectorProps {
  models?: SelectorModelOption[]
  modelGroups?: SelectorModelGroup[]
  selectedModelId: string | null
  selectedModelLabel?: string | null
  onSelectModel: (id: string) => void
  shouldCloseAfterModelSelect?: (id: string) => boolean
  effortOptions: SelectorEffortOption[]
  selectedEffort: string | null
  selectedEffortLabel?: string | null
  /** Optional styling for the selected effort in both the trigger and slider. */
  effortLabelClassName?: string
  onSelectEffort: (value: string) => void
  /** Optional session mode shown as an icon in the trigger and a submenu in the catalog. */
  modes?: SelectorModeOption[]
  modeLabel?: string
  selectedModeId?: string | null
  onSelectMode?: (id: string) => void
  modesDisabled?: boolean
  modesDisabledReason?: string
  /** Optional primary-agent list for callers that combine agent and model selection. */
  agents?: SelectorAgentOption[]
  selectedAgentId?: string | null
  selectedAgentLabel?: string | null
  onSelectAgent?: (id: string) => void
  /** Disable agent picking while the caller cannot change it. */
  agentsDisabled?: boolean
  providers?: SelectorProviderOption[]
  selectedProviderId?: string | null
  onSelectProvider?: (id: string | null) => void
  onManageProviders?: () => void
  onRefreshModels?: () => void
  modelsLoading?: boolean
  /** Actions before refresh in the Models heading. */
  modelHeaderActions?: ReactNode
  /** Availability/setup content shown instead of an empty model list. */
  emptyModelsContent?: ReactNode
  /** Extra catalog params under Options (Cursor thinking / context / fast / …). */
  optionParams?: SelectorCatalogParam[]
  onOptionParamChange?: (id: string, value: string) => void
  triggerLabel?: ReactNode
  flatModels?: boolean
  onCloseAutoFocus?: (event: Event) => void
  className?: string
}

export function ModelRow({
  model,
  selected,
  keepOpen,
  onSelect,
  leading,
}: {
  model: SelectorModelOption
  selected: boolean
  keepOpen: boolean
  onSelect: () => void
  leading?: ReactNode
}) {
  return (
    <DropdownMenuItem
      onSelect={(event) => {
        if (keepOpen) event.preventDefault()
        onSelect()
      }}
      className={cn('items-center gap-2 px-2 py-1.5', ITEM_FOCUS, selected && 'bg-muted')}
    >
      {leading}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium leading-tight">{model.name}</div>
        {model.description && (
          <div className="line-clamp-2 text-xs leading-tight text-muted-foreground">{model.description}</div>
        )}
      </div>
      {selected && <Check className="mt-0.5 size-3.5 shrink-0 self-start text-primary" />}
    </DropdownMenuItem>
  )
}

function RefreshModelsButton({
  onRefreshModels,
  modelsLoading,
}: Pick<GroupedModelEffortSelectorProps, 'onRefreshModels' | 'modelsLoading'>) {
  const { t } = useTranslation()
  if (!onRefreshModels) return null
  return (
    <IconButton
      size="xs"
      variant="nested"
      tooltip={t('chatModelSelector.refreshModels')}
      disabled={modelsLoading}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onRefreshModels()
      }}
    >
      <RefreshCw className={cn(modelsLoading && 'animate-spin')} />
    </IconButton>
  )
}

function SelectorScrollArea({ children, className }: { children: ReactNode; className?: string }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState({ top: false, bottom: false })

  const syncFade = useCallback(() => {
    const viewport = rootRef.current?.querySelector('[data-slot=scroll-area-viewport]') as HTMLElement | null
    if (!viewport) return
    const top = viewport.scrollTop > 2
    const bottom = viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 2
    setFade((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }))
  }, [])

  useEffect(() => {
    syncFade()
    const viewport = rootRef.current?.querySelector('[data-slot=scroll-area-viewport]') as HTMLElement | null
    if (!viewport) return
    viewport.addEventListener('scroll', syncFade, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncFade) : null
    ro?.observe(viewport)
    if (viewport.firstElementChild) ro?.observe(viewport.firstElementChild)
    return () => {
      viewport.removeEventListener('scroll', syncFade)
      ro?.disconnect()
    }
  }, [syncFade, children])

  return (
    <div ref={rootRef} className="relative min-h-0">
      <ScrollArea
        type="scroll"
        className={cn(
          'max-h-60 min-h-0 [&_[data-slot=scroll-area-viewport]]:max-h-[inherit] [&_[data-slot=scroll-area-viewport]>div]:block!',
          className,
        )}
      >
        {children}
      </ScrollArea>
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-x-0 top-0 z-10 h-5 bg-gradient-to-b from-popover to-transparent transition-opacity duration-150',
          fade.top ? 'opacity-100' : 'opacity-0',
        )}
      />
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-x-0 bottom-0 z-10 h-5 bg-gradient-to-t from-popover to-transparent transition-opacity duration-150',
          fade.bottom ? 'opacity-100' : 'opacity-0',
        )}
      />
    </div>
  )
}

function ModelList({
  models,
  modelGroups,
  selectedModelId,
  shouldKeepOpen,
  onSelectModel,
  searchActive,
  flatGroups = false,
  emptyMessage,
}: Pick<GroupedModelEffortSelectorProps, 'models' | 'modelGroups' | 'selectedModelId' | 'onSelectModel'> & {
  shouldKeepOpen: (model: SelectorModelOption) => boolean
  searchActive: boolean
  flatGroups?: boolean
  emptyMessage: string
}) {
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(new Set())
  const hasGroups = modelGroups !== undefined
  const hasModels = hasGroups
    ? modelGroups!.some((group) => group.models.length > 0)
    : (models?.length ?? 0) > 0

  return (
    <SelectorScrollArea>
        {hasGroups
          ? modelGroups!.map((group, index) => {
              if (flatGroups) {
                return (
                  <div key={group.id}>
                    {index > 0 && <DropdownMenuSeparator />}
                    <div className="px-2 pb-1 pt-1.5 text-xs text-muted-foreground">{group.name}</div>
                    {group.models.map((model) => (
                      <ModelRow
                        key={model.id}
                        model={model}
                        selected={model.id === selectedModelId}
                        keepOpen={shouldKeepOpen(model)}
                        onSelect={() => onSelectModel(model.id)}
                      />
                    ))}
                  </div>
                )
              }
              const expanded = searchActive || expandedGroupIds.has(group.id)
              const hasSelectedModel = group.models.some((model) => model.id === selectedModelId)
              return (
                <div key={group.id}>
                  <DropdownMenuItem
                    onSelect={(event) => {
                      event.preventDefault()
                      setExpandedGroupIds((ids) => {
                        const next = new Set(ids)
                        if (next.has(group.id)) next.delete(group.id)
                        else next.add(group.id)
                        return next
                      })
                    }}
                    className={cn('min-h-7 gap-1.5 px-2 py-1 text-xs', ITEM_FOCUS, hasSelectedModel && 'bg-muted/60')}
                  >
                    <ChevronRight className={cn('size-3.5 shrink-0 transition-transform', expanded && 'rotate-90')} />
                    <span className="min-w-0 flex-1 truncate font-medium">{group.name}</span>
                    {hasSelectedModel && <Check className="size-3.5 shrink-0 text-primary" />}
                  </DropdownMenuItem>
                  {expanded && (
                    <div className="ml-2 border-l border-border pl-1">
                      {group.models.map((model) => (
                        <ModelRow
                          key={model.id}
                          model={model}
                          selected={model.id === selectedModelId}
                          keepOpen={shouldKeepOpen(model)}
                          onSelect={() => onSelectModel(model.id)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )
            })
          : models?.map((model) => (
              <ModelRow
                key={model.id}
                model={model}
                selected={model.id === selectedModelId}
                keepOpen={shouldKeepOpen(model)}
                onSelect={() => onSelectModel(model.id)}
              />
            ))}
        {!hasModels && (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">{emptyMessage}</div>
        )}
    </SelectorScrollArea>
  )
}

const THUMB_PX = 28
const STOP_INSET_PX = THUMB_PX / 2
const ITEM_FOCUS = 'focus:bg-muted focus:text-foreground'
/** Composer toolbar selector trigger, shared with the media generation selectors. */
export const SELECTOR_TRIGGER_CLASS = 'group flex min-w-0 max-w-xl items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
const MORPH = {
  initial: { height: 0, opacity: 0 },
  animate: { height: 'auto', opacity: 1 },
  exit: { height: 0, opacity: 0 },
  transition: { duration: 0.24, ease: [0.32, 0.72, 0, 1] },
} as const

export function EffortSlider({
  effortOptions,
  selectedEffort,
  selectedEffortLabel,
  effortLabelClassName,
  onSelectEffort,
  label = 'Effort',
}: Pick<GroupedModelEffortSelectorProps, 'effortOptions' | 'selectedEffort' | 'selectedEffortLabel' | 'effortLabelClassName' | 'onSelectEffort'> & { label?: string }) {
  const selectedIndex = Math.max(0, effortOptions.findIndex((option) => option.value === selectedEffort))
  const selectedOption = effortOptions[selectedIndex]
  const selectedLabel = selectedEffortLabel ?? selectedOption?.label ?? label
  const lastIndex = effortOptions.length - 1

  if (effortOptions.length === 0) return null

  const stopAt = (index: number) =>
    lastIndex > 0 ? `calc(${index / lastIndex} * (100% - ${THUMB_PX}px) + ${STOP_INSET_PX}px)` : `${STOP_INSET_PX}px`
  const fillWidth = stopAt(selectedIndex)

  return (
    <div className="px-2 pb-2 pt-1.5">
      <div className="mb-2 flex items-center justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className={cn('font-medium text-primary', effortLabelClassName)}>{selectedLabel}</span>
      </div>
      <div className="relative flex h-6 items-center">
        <div className="absolute inset-0 overflow-hidden rounded-full bg-muted" aria-hidden="true">
          <div className="absolute inset-y-0 left-0 bg-primary" style={{ width: fillWidth }} />
        </div>
        {effortOptions.map((option, index) => (
          <span
            key={option.value}
            className={cn(
              'pointer-events-none absolute size-1.5 -translate-x-1/2 rounded-full',
              index < selectedIndex ? 'bg-primary-foreground/50' : 'bg-muted-foreground/40',
            )}
            style={{ left: stopAt(index) }}
            aria-hidden="true"
          />
        ))}
        <input
          type="range"
          min={0}
          max={lastIndex}
          step={1}
          value={selectedIndex}
          aria-label={label}
          className="group/effort relative z-10 h-6 w-full cursor-pointer appearance-none bg-transparent [&::-moz-range-thumb]:size-7 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-black/10 [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:shadow-md [&::-moz-range-thumb]:transition-[width,height] [&::-moz-range-track]:h-6 [&::-moz-range-track]:bg-transparent [&::-webkit-slider-runnable-track]:h-6 [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:-mt-0.5 [&::-webkit-slider-thumb]:size-7 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-black/10 [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-md [&::-webkit-slider-thumb]:transition-[width,height,margin] hover:[&::-moz-range-thumb]:size-8 hover:[&::-webkit-slider-thumb]:-mt-1 hover:[&::-webkit-slider-thumb]:size-8"
          onChange={(event) => onSelectEffort(effortOptions[Number(event.currentTarget.value)]!.value)}
        />
      </div>
      {selectedOption?.description && (
        <div className="mt-2 text-xs leading-tight text-muted-foreground">{selectedOption.description}</div>
      )}
    </div>
  )
}

/**
 * Boolean catalog params rendered as a single "Options" group of switch rows.
 */
function ToggleParamGroup({
  params,
  onChange,
}: {
  params: SelectorCatalogParam[]
  onChange: (id: string, value: string) => void
}) {
  if (params.length === 0) return null
  return (
    <div className="pb-1 pt-1.5">
      <div className="px-2 pb-1 text-xs text-muted-foreground">Options</div>
      {params.map((param) => <ToggleParamRow key={param.id} param={param} onChange={onChange} />)}
    </div>
  )
}

/** Label and switch on one line; the hint, if any, on its own line underneath. */
function ToggleParamRow({ param, onChange }: { param: SelectorCatalogParam; onChange: (id: string, value: string) => void }) {
  const descriptionId = useId()
  return (
    <div className="rounded-md px-2 py-1.5">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-sm font-medium">{param.label}</span>
        <Switch
          checked={param.selected === 'true'}
          onCheckedChange={(enabled) => onChange(param.id, enabled ? 'true' : 'false')}
          onClick={(event) => event.stopPropagation()}
          aria-label={param.label}
          aria-describedby={param.description ? descriptionId : undefined}
        />
      </div>
      {param.description && <p id={descriptionId} className="mt-0.5 text-xs text-muted-foreground">{param.description}</p>}
    </div>
  )
}

/**
 * Multi-value catalog param rendered as its own group of checkable rows.
 */
function ChoiceParamGroup({
  param,
  onChange,
}: {
  param: SelectorCatalogParam
  onChange: (id: string, value: string) => void
}) {
  return (
    <div className="pb-1 pt-1.5">
      <div className="px-2 pb-1 text-xs text-muted-foreground">{param.label}</div>
      {param.values.map((value) => {
        const selected = value.value === param.selected
        return (
          <DropdownMenuItem
            key={value.value}
            onSelect={(event) => {
              event.preventDefault()
              onChange(param.id, value.value)
            }}
            className={cn('items-center gap-2 px-2 py-1.5', ITEM_FOCUS)}
          >
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{value.label}</span>
            {selected && <Check className="size-3.5 shrink-0 text-primary" />}
          </DropdownMenuItem>
        )
      })}
    </div>
  )
}

export function hasSelectableEffort(effortOptions: SelectorEffortOption[]): boolean {
  return effortOptions.length > 1
}

function ultrafastTrigger(label: string): boolean {
  return label.trim().toLowerCase() === 'ultrafast'
}

/** Fast is one bolt. Ultrafast is two overlapping bolts, with the name only in the accessible label. */
function CodexSpeedMark({ label }: { label: string }) {
  if (!ultrafastTrigger(label)) {
    return <Zap className="size-3 shrink-0 fill-current" aria-label={label} />
  }
  return (
    <span className="relative inline-block h-3 w-4.5 shrink-0">
      <Zap className="absolute left-0 top-0 size-3 fill-current" aria-hidden />
      <Zap className="absolute left-1.5 top-0 size-3 fill-current" aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  )
}

export function matchesModelSearch(model: SelectorModelOption, query: string): boolean {
  return [model.id, model.name, model.description]
    .filter((value): value is string => Boolean(value))
    .some((value) => value.toLowerCase().includes(query))
}

export function GroupedModelEffortSelector({
  models,
  modelGroups,
  selectedModelId,
  selectedModelLabel,
  onSelectModel,
  shouldCloseAfterModelSelect,
  effortOptions,
  selectedEffort,
  selectedEffortLabel,
  effortLabelClassName,
  onSelectEffort,
  modes = [],
  modeLabel = 'Mode',
  selectedModeId,
  onSelectMode,
  modesDisabled = false,
  modesDisabledReason,
  agents = [],
  selectedAgentId,
  selectedAgentLabel,
  onSelectAgent,
  agentsDisabled = false,
  providers = [],
  selectedProviderId,
  onSelectProvider,
  onManageProviders,
  onRefreshModels,
  modelsLoading,
  modelHeaderActions,
  emptyModelsContent,
  optionParams = [],
  onOptionParamChange,
  triggerLabel,
  flatModels = false,
  onCloseAutoFocus,
  className,
}: GroupedModelEffortSelectorProps) {
  const { t } = useTranslation()
  const [modelsExpanded, setModelsExpanded] = useState(false)
  const [agentsExpanded, setAgentsExpanded] = useState(false)
  const [providersExpanded, setProvidersExpanded] = useState(false)
  const [modelSearchOpen, setModelSearchOpen] = useState(false)
  const [modelSearch, setModelSearch] = useState('')
  const collapseAll = () => {
    setModelsExpanded(false)
    setAgentsExpanded(false)
    setProvidersExpanded(false)
    setModelSearchOpen(false)
    setModelSearch('')
  }
  const allModels = useMemo(
    () => modelGroups?.flatMap((group) => group.models) ?? models ?? [],
    [modelGroups, models],
  )
  const selectedModel = useMemo(
    () => allModels.find((model) => model.id === selectedModelId),
    [allModels, selectedModelId],
  )
  const selectedEffortOption = effortOptions.find((option) => option.value === selectedEffort)
  const selectedMode = modes.find((mode) => mode.id === selectedModeId) ?? modes[0]
  const selectedProvider = providers.find((provider) => provider.id === selectedProviderId)
  const selectedAgent = agents.find((agent) => agent.id === selectedAgentId)
  const agentLabel = selectedAgentLabel ?? selectedAgent?.name ?? selectedAgentId ?? 'Agent'
  const modelLabel = selectedModelLabel ?? selectedModel?.name ?? selectedModelId ?? 'Model'
  const effortLabel = selectedEffortLabel ?? selectedEffortOption?.label ?? 'Effort'
  const SelectedModeIcon = selectedMode?.icon
  const hasModes = modes.length > 0 && Boolean(onSelectMode)
  const canSelectEffort = hasSelectableEffort(effortOptions)
  const showOptionParams = optionParams.length > 0 && Boolean(onOptionParamChange)
  const toggleParams = optionParams.filter((param) => param.kind === 'toggle')
  const choiceParams = optionParams.filter((param) => param.kind === 'choice')
  // Fast is one bolt. Ultrafast is two overlapping bolts. Any other named speed still shows its word.
  const speedLabel = codexSpeedTriggerLabel(optionParams)
  const optionSummary = optionParams
    .filter((param) => param.kind === 'choice' && param.id === 'optimize_for' && param.selected !== 'balanced')
    .map((param) => param.values.find((v) => v.value === param.selected)?.label ?? param.selected)
  const hasSideOptions = canSelectEffort || showOptionParams
  const hasAgents = agents.length > 0 && Boolean(onSelectAgent)
  const shouldCloseAfterSelect = (modelId: string): boolean =>
    shouldCloseAfterModelSelect?.(modelId) ?? !hasSideOptions
  const listOpen = flatModels || modelsExpanded || !hasSideOptions
  const modelSearchAvailable = listOpen && allModels.length > 10
  const normalizedModelSearch = modelSearch.trim().toLowerCase()
  const filteredModels = useMemo(
    () => !normalizedModelSearch ? models : models?.filter((model) => matchesModelSearch(model, normalizedModelSearch)),
    [models, normalizedModelSearch],
  )
  const filteredModelGroups = useMemo(
    () => !normalizedModelSearch
      ? modelGroups
      : modelGroups
          ?.map((group) => ({ ...group, models: group.models.filter((model) => matchesModelSearch(model, normalizedModelSearch)) }))
          .filter((group) => group.models.length > 0),
    [modelGroups, normalizedModelSearch],
  )

  const renderProviderList = () => (
    <>
      <SelectorScrollArea>
        {providers.map((provider) => {
          const selected = provider.id === selectedProviderId
          const account = isCodexAccountProvider(provider.id) || isAntigravityAccountProvider(provider.id)
          return (
            <DropdownMenuItem
              key={provider.id ?? '__default__'}
              onSelect={(event) => {
                event.preventDefault()
                onSelectProvider?.(provider.id)
                setProvidersExpanded(false)
              }}
              className={cn('items-center justify-between gap-2 px-2 py-1.5', ITEM_FOCUS, selected && 'bg-muted')}
            >
              <span className={cn('flex min-w-0 flex-1', account ? 'flex-col gap-1' : 'items-center justify-between gap-1.5')}>
                <ProviderOptionLabel brandKey={provider.brand} name={provider.name} icon={provider.icon} />
                {provider.keyName && <span className="truncate text-xs text-muted-foreground">{provider.keyName}</span>}
              </span>
              {selected && <Check className="size-4 shrink-0 text-primary" />}
            </DropdownMenuItem>
          )
        })}
      </SelectorScrollArea>
      {onManageProviders && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onManageProviders} className={cn('gap-2 px-2 py-1.5 text-sm text-muted-foreground', ITEM_FOCUS)}>
            <Settings2 className="size-4 shrink-0" />
            <span>Provider settings</span>
          </DropdownMenuItem>
        </>
      )}
    </>
  )

  return (
    <DropdownMenu onOpenChange={(open) => { if (!open) collapseAll() }}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={
            triggerLabel
              ? undefined
              : [
                  hasAgents ? agentLabel : null,
                  selectedMode?.name ?? null,
                  speedLabel ? `${speedLabel} · ${modelLabel}` : modelLabel,
                  canSelectEffort ? effortLabel : null,
                  ...optionSummary,
                ]
                  .filter(Boolean)
                  .join(' · ')
          }
          className={cn(
            // Prefer showing the full label when space allows; parent flex can still constrain.
            SELECTOR_TRIGGER_CLASS,
            className,
          )}
        >
          {triggerLabel ? (
            <span className="min-w-0 truncate">{triggerLabel}</span>
          ) : (
            // Truncation priority via flex-shrink: model last, agent middle, effort first.
            <span className="flex min-w-0 items-center gap-1 overflow-hidden">
              {SelectedModeIcon && <SelectedModeIcon className="size-3.5 shrink-0" />}
              {hasAgents && (
                <>
                  <span className="min-w-0 shrink-[8] truncate">{agentLabel}</span>
                  <span className="shrink-0 text-muted-foreground/70">·</span>
                </>
              )}
              {speedLabel && <CodexSpeedMark label={speedLabel} />}
              {speedLabel && speedLabel !== 'Fast' && !ultrafastTrigger(speedLabel) && <span className="shrink-0">{speedLabel}</span>}
              <span className="min-w-0 shrink truncate">{modelLabel}</span>
              {canSelectEffort && (
                <>
                  <span className="shrink-0 text-muted-foreground/70">·</span>
                  <span className={cn('min-w-0 shrink-[64] truncate', effortLabelClassName)}>{effortLabel}</span>
                </>
              )}
              {optionSummary.slice(0, 2).map((label) => (
                <span key={label} className="flex min-w-0 items-center gap-1">
                  <span className="shrink-0 text-muted-foreground/70">·</span>
                  <span className="min-w-0 shrink-[32] truncate">{label}</span>
                </span>
              ))}
            </span>
          )}
          <ChevronDown className="size-3 shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-180" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="max-h-[70vh] w-72 overflow-hidden p-1" onCloseAutoFocus={onCloseAutoFocus}>
        {!modelsExpanded && !agentsExpanded && !providersExpanded && hasModes && selectedMode && SelectedModeIcon && (
          <>
            <DropdownMenuGroup>
              <div className="px-2 pb-1 pt-1.5 text-xs text-muted-foreground">{modeLabel}</div>
              {modesDisabled ? (
                <DropdownMenuItem
                  disabled
                  aria-label={[selectedMode.name, modesDisabledReason].filter(Boolean).join('. ')}
                >
                  <SelectedModeIcon />
                  <span className="min-w-0 flex-1 truncate">{selectedMode.name}</span>
                </DropdownMenuItem>
              ) : (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <SelectedModeIcon />
                    <span className="min-w-0 flex-1 truncate">{selectedMode.name}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-72">
                    <DropdownMenuGroup>
                      {modes.map((mode) => {
                        const ModeIcon = mode.icon
                        const selected = mode.id === selectedMode.id
                        return (
                          <DropdownMenuItem
                            key={mode.id}
                            disabled={mode.disabled}
                            onSelect={() => onSelectMode?.(mode.id)}
                            className={cn('items-start', selected && 'bg-muted')}
                          >
                            <ModeIcon />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-medium leading-tight">{mode.name}</div>
                              {mode.description && (
                                <div className="line-clamp-2 text-xs leading-tight text-muted-foreground">
                                  {mode.description}
                                </div>
                              )}
                            </div>
                            {selected && <Check />}
                          </DropdownMenuItem>
                        )
                      })}
                    </DropdownMenuGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        )}

        {hasAgents && (
          <>
            <div className="px-2 pb-1 pt-1.5 text-xs text-muted-foreground">Agent</div>
            <AnimatePresence initial={false}>
              {agentsExpanded && !agentsDisabled ? (
                <motion.div key="agent-list" {...MORPH} className="overflow-hidden">
                  <SelectorScrollArea className="max-h-48">
                    {agents.map((agent) => {
                      const selected = agent.id === selectedAgentId
                      return (
                        <DropdownMenuItem
                          key={agent.id}
                          onSelect={(event) => {
                            event.preventDefault()
                            onSelectAgent?.(agent.id)
                            setAgentsExpanded(false)
                          }}
                          className={cn('items-start gap-2 px-2 py-1.5', ITEM_FOCUS, selected && 'bg-muted')}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-medium leading-tight">{agent.name}</div>
                            {agent.description && (
                              <div className="line-clamp-2 text-xs leading-tight text-muted-foreground">
                                {agent.description}
                              </div>
                            )}
                          </div>
                          {selected && <Check className="mt-0.5 size-3.5 shrink-0 self-start text-primary" />}
                        </DropdownMenuItem>
                      )
                    })}
                  </SelectorScrollArea>
                </motion.div>
              ) : (
                <motion.div key="agent-row" {...MORPH} className="overflow-hidden">
                  <button
                    type="button"
                    disabled={agentsDisabled}
                    title={agentsDisabled ? 'Plan mode uses the plan agent' : undefined}
                    onClick={() => {
                      if (agentsDisabled) return
                      setModelsExpanded(false)
                      setProvidersExpanded(false)
                      setAgentsExpanded(true)
                    }}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors focus:outline-none',
                      agentsDisabled
                        ? 'cursor-default opacity-60'
                        : 'hover:bg-muted focus:bg-muted',
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium leading-tight">{agentLabel}</div>
                      {selectedAgent?.description && !agentsDisabled && (
                        <div className="line-clamp-2 text-xs leading-tight text-muted-foreground">
                          {selectedAgent.description}
                        </div>
                      )}
                      {agentsDisabled && (
                        <div className="text-xs leading-tight text-muted-foreground">
                          Forced by plan mode
                        </div>
                      )}
                    </div>
                    {!agentsDisabled && <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
            <DropdownMenuSeparator />
          </>
        )}

        {!(flatModels && providersExpanded) && (
          <>
            {modelSearchAvailable && modelSearchOpen ? (
              <div className="flex items-center gap-1 border-b">
                <Command shouldFilter={false} className="min-w-0 flex-1 rounded-none [&_[data-slot=command-input-wrapper]]:border-b-0 [&_[data-slot=command-input-wrapper]]:px-2">
                  <CommandInput
                    autoFocus
                    placeholder={t('chatModelSelector.searchPlaceholder')}
                    value={modelSearch}
                    onValueChange={setModelSearch}
                    onKeyDown={(event) => event.stopPropagation()}
                  />
                </Command>
                <IconButton
                  size="xs"
                  variant="nested"
                  tooltip={t('chatModelSelector.closeSearch')}
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setModelSearch('')
                    setModelSearchOpen(false)
                  }}
                >
                  <X />
                </IconButton>
              </div>
            ) : (
              <div className="flex items-center justify-between px-2 pb-1 pt-1.5">
                <span className="text-xs text-muted-foreground">{listOpen ? t('chatModelSelector.models') : t('chatModelSelector.model')}</span>
                <div className="flex items-center gap-1">
                  {modelHeaderActions}
                  {listOpen && <RefreshModelsButton onRefreshModels={onRefreshModels} modelsLoading={modelsLoading} />}
                  {modelSearchAvailable && (
                    <IconButton
                      size="xs"
                      variant="nested"
                      tooltip={t('chatModelSelector.searchTooltip')}
                      onClick={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        setModelSearchOpen(true)
                      }}
                    >
                      <Search />
                    </IconButton>
                  )}
                </div>
              </div>
            )}

            {allModels.length === 0 && emptyModelsContent ? emptyModelsContent : <AnimatePresence initial={false}>
              {listOpen ? (
                <motion.div key="model-list" {...MORPH} className="overflow-hidden">
                  <ModelList
                    models={filteredModels}
                    modelGroups={filteredModelGroups}
                    selectedModelId={selectedModelId}
                    shouldKeepOpen={(model) => !shouldCloseAfterSelect(model.id)}
                    searchActive={Boolean(normalizedModelSearch)}
                    flatGroups={flatModels}
                    emptyMessage={normalizedModelSearch ? t('chatModelSelector.noModelsFound') : t('chatModelSelector.noModels')}
                    onSelectModel={(id) => {
                      onSelectModel(id)
                      if (!shouldCloseAfterSelect(id)) collapseAll()
                    }}
                  />
                </motion.div>
              ) : (
                <motion.div key="model-row" {...MORPH} className="overflow-hidden">
                  <button
                    type="button"
                    onClick={() => {
                      setAgentsExpanded(false)
                      setProvidersExpanded(false)
                      setModelsExpanded(true)
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted focus:bg-muted focus:outline-none"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium leading-tight">{modelLabel}</div>
                      {selectedModel?.description && (
                        <div className="line-clamp-2 text-xs leading-tight text-muted-foreground">{selectedModel.description}</div>
                      )}
                    </div>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                </motion.div>
              )}
            </AnimatePresence>}
          </>
        )}

        <AnimatePresence initial={false}>
          {!modelsExpanded && !agentsExpanded && !providersExpanded && canSelectEffort && (
            <motion.div key="effort" {...MORPH} className="overflow-hidden">
              <DropdownMenuSeparator />
              <EffortSlider
                effortOptions={effortOptions}
                selectedEffort={selectedEffort}
                selectedEffortLabel={selectedEffortLabel}
                effortLabelClassName={effortLabelClassName}
                onSelectEffort={onSelectEffort}
                label={t('chatModelSelector.effort')}
              />
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence initial={false}>
          {!modelsExpanded && !agentsExpanded && showOptionParams && toggleParams.length > 0 && (
            <motion.div key="toggle-options" {...MORPH} className="overflow-hidden">
              <DropdownMenuSeparator />
              <ToggleParamGroup
                params={toggleParams}
                onChange={(id, value) => onOptionParamChange?.(id, value)}
              />
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence initial={false}>
          {!modelsExpanded && !agentsExpanded && showOptionParams && choiceParams.map((param) => (
            <motion.div key={`choice-${param.id}`} {...MORPH} className="overflow-hidden">
              <DropdownMenuSeparator />
              <ChoiceParamGroup
                param={param}
                onChange={(id, value) => onOptionParamChange?.(id, value)}
              />
            </motion.div>
          ))}
        </AnimatePresence>

        <AnimatePresence initial={false}>
          {listOpen && providers.length > 0 && onSelectProvider && (
            <motion.div key="provider-header" {...MORPH} className="overflow-hidden">
              {!(flatModels && providersExpanded) && <DropdownMenuSeparator />}
              <div className="px-2 pb-1 pt-1.5 text-xs text-muted-foreground">{t('chatModelSelector.provider')}</div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence initial={false}>
          {listOpen && providers.length > 0 && onSelectProvider && (
            providersExpanded ? (
              <motion.div key="provider-list" {...MORPH} className="overflow-hidden">
                {renderProviderList()}
              </motion.div>
            ) : (
              <motion.div key="provider-row" {...MORPH} className="overflow-hidden">
                <button
                  type="button"
                  onClick={() => {
                    setAgentsExpanded(false)
                    setProvidersExpanded(true)
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted focus:bg-muted focus:outline-none"
                >
                  {selectedProvider ? (
                    <>
                      <span className="flex shrink-0 items-center">
                        <ProviderOptionLabel brandKey={selectedProvider.brand} name={selectedProvider.name} icon={selectedProvider.icon} />
                      </span>
                      {selectedProvider.keyName && (
                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{selectedProvider.keyName}</span>
                      )}
                    </>
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{t('chatModelSelector.defaultProvider')}</span>
                  )}
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </button>
              </motion.div>
            )
          )}
        </AnimatePresence>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
