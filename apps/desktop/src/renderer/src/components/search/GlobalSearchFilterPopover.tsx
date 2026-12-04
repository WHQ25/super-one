import { useEffect, useRef } from 'react'
import { Check, Folder, ListFilter, Monitor, Server } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  ProjectFilterValue,
} from '@/lib/global-search/types'

export type FilterPopoverGroup = 'selected' | 'environments' | 'projects'

export const FILTER_POPOVER_GROUPS: readonly FilterPopoverGroup[] = [
  'selected',
  'environments',
  'projects',
]

export type FilterPopoverEntry =
  | {
      kind: 'env'
      key: string
      env: GlobalSearchEnvironmentOption
      selected: boolean
      disabled: boolean
    }
  | {
      kind: 'project'
      key: string
      project: GlobalSearchProjectOption
      selected: boolean
      isCurrent: boolean
      disabled: boolean
    }

function buildEnvironmentEntries(
  environments: readonly GlobalSearchEnvironmentOption[],
  environmentId: EnvironmentFilterValue,
): Array<Extract<FilterPopoverEntry, { kind: 'env' }>> {
  const selectedEnvSet = new Set(environmentId === 'all' ? [] : environmentId)
  return environments.map((env) => ({
    kind: 'env',
    key: `env:${env.connectionId}`,
    env,
    selected: selectedEnvSet.has(env.connectionId),
    disabled: !env.connected,
  }))
}

function buildProjectEntries(
  projects: readonly GlobalSearchProjectOption[],
  currentProject: GlobalSearchProjectOption | null,
  environmentId: EnvironmentFilterValue,
  projectPath: ProjectFilterValue,
): Array<Extract<FilterPopoverEntry, { kind: 'project' }>> {
  const selectedEnvIds = environmentId === 'all' ? [] : environmentId
  const selectedEnvSet = new Set(selectedEnvIds)

  const scopedProjects = selectedEnvIds.length === 0
    ? projects
    : projects.filter((p) => selectedEnvSet.has(p.connectionId))

  const orderedProjects = currentProject && scopedProjects.some((p) => p.pathKey === currentProject.pathKey)
    ? [currentProject, ...scopedProjects.filter((p) => p.pathKey !== currentProject.pathKey)]
    : scopedProjects

  const selectedProjectSet = Array.isArray(projectPath)
    ? new Set(projectPath)
    : projectPath === 'current' && currentProject
      ? new Set([currentProject.pathKey])
      : new Set<string>()

  return orderedProjects.map((project) => ({
    kind: 'project',
    key: `project:${project.pathKey}`,
    project,
    selected: selectedProjectSet.has(project.pathKey),
    isCurrent: currentProject?.pathKey === project.pathKey,
    disabled: Boolean(project.missing),
  }))
}

export function buildFilterPopoverGroupEntries(
  group: FilterPopoverGroup,
  environments: readonly GlobalSearchEnvironmentOption[],
  projects: readonly GlobalSearchProjectOption[],
  currentProject: GlobalSearchProjectOption | null,
  environmentId: EnvironmentFilterValue,
  projectPath: ProjectFilterValue,
): FilterPopoverEntry[] {
  if (group === 'environments') {
    return buildEnvironmentEntries(environments, environmentId)
  }
  if (group === 'projects') {
    return buildProjectEntries(projects, currentProject, environmentId, projectPath)
  }
  const selectedEnvs = buildEnvironmentEntries(environments, environmentId).filter((e) => e.selected)
  const selectedProjects = buildProjectEntries(projects, currentProject, environmentId, projectPath).filter((p) => p.selected)
  return [...selectedEnvs, ...selectedProjects]
}

export function findNextEnabledFilterIndex(
  entries: readonly FilterPopoverEntry[],
  currentIndex: number,
  delta: 1 | -1,
): number {
  const len = entries.length
  if (len === 0) return -1
  for (let step = 1; step <= len; step++) {
    const idx = (currentIndex + delta * step + len * 2) % len
    if (!entries[idx]!.disabled) return idx
  }
  return -1
}

export function findFirstEnabledFilterIndex(entries: readonly FilterPopoverEntry[]): number {
  return entries.findIndex((entry) => !entry.disabled)
}

export interface GlobalSearchFilterPopoverProps {
  open: boolean
  activeGroup: FilterPopoverGroup
  entries: FilterPopoverEntry[]
  activeIndex: number
  activeEnvCount: number
  activeProjectCount: number
  showEnvironmentLabel: boolean
  onToggleOpen: () => void
  onGroupChange: (group: FilterPopoverGroup) => void
  onHoverIndex: (index: number) => void
  onToggleEntry: (entry: FilterPopoverEntry) => void
  onClearActiveGroup: () => void
}

export function GlobalSearchFilterPopover({
  open,
  activeGroup,
  entries,
  activeIndex,
  activeEnvCount,
  activeProjectCount,
  showEnvironmentLabel,
  onToggleOpen,
  onGroupChange,
  onHoverIndex,
  onToggleEntry,
  onClearActiveGroup,
}: GlobalSearchFilterPopoverProps) {
  const { t } = useTranslation()
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map())

  useEffect(() => {
    if (!open || activeIndex < 0) return
    itemRefs.current.get(activeIndex)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex, activeGroup])

  const totalSelected = activeEnvCount + activeProjectCount
  const activeGroupSelectedCount = activeGroup === 'environments'
    ? activeEnvCount
    : activeGroup === 'projects'
      ? activeProjectCount
      : totalSelected

  const tabs: Array<{ id: FilterPopoverGroup; label: string; count: number }> = [
    { id: 'selected', label: t('globalSearch.filters.selectedTab'), count: totalSelected },
    { id: 'environments', label: t('globalSearch.completion.environments'), count: activeEnvCount },
    { id: 'projects', label: t('globalSearch.completion.projects'), count: activeProjectCount },
  ]

  return (
    <>
      <button
        type="button"
        data-testid="global-search-filter-trigger"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={t('globalSearch.filters.activeFilters')}
        title={t('globalSearch.filters.expandBadgeHint')}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onToggleOpen}
        className={cn(
          'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors',
          open
            ? 'border-primary bg-primary/15 text-foreground ring-2 ring-primary/25'
            : totalSelected > 0
              ? 'border-primary/35 bg-primary/8 text-foreground hover:bg-primary/15 dark:bg-primary/12 dark:hover:bg-primary/20'
              : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
        )}
      >
        <ListFilter className={cn('size-3.5 shrink-0', (open || totalSelected > 0) && 'text-primary')} />
        {totalSelected > 0 && <span className="tabular-nums">{totalSelected}</span>}
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={t('globalSearch.filters.activeFilters')}
          data-testid="global-search-filter-popover"
          data-group={activeGroup}
          className="absolute top-12 right-3 z-50 w-80 overflow-hidden rounded-lg border border-border/80 bg-popover shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/50 px-2 py-1.5">
            <div className="flex items-center gap-0.5 rounded-md bg-muted/50 p-0.5" role="tablist">
              {tabs.map((tab) => {
                const active = activeGroup === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`global-search-filter-tab-${tab.id}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onGroupChange(tab.id)}
                    className={cn(
                      'inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors',
                      active
                        ? 'bg-popover text-foreground shadow-xs ring-1 ring-black/6 dark:bg-background dark:ring-0'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <span>{tab.label}</span>
                    {tab.count > 0 && (
                      <span className="text-[10px] tabular-nums text-primary/85">{tab.count}</span>
                    )}
                  </button>
                )
              })}
            </div>
            {activeGroupSelectedCount > 0 && (
              <button
                type="button"
                data-testid="global-search-filter-clear-all"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onClearActiveGroup}
                className="shrink-0 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              >
                {activeGroup === 'selected'
                  ? t('globalSearch.filters.clearAll')
                  : t('globalSearch.filters.clear')}
              </button>
            )}
          </div>

          <div className="max-h-72 overflow-y-auto p-1">
            {entries.length === 0 ? (
              <div
                data-testid="global-search-filter-empty"
                className="flex flex-col items-center justify-center gap-1 px-4 py-6 text-center"
              >
                <p className="text-xs text-muted-foreground">
                  {activeGroup === 'selected'
                    ? t('globalSearch.filters.emptySelected')
                    : t('globalSearch.filters.emptyGroup')}
                </p>
                {activeGroup === 'selected' && (
                  <p className="text-[11px] text-muted-foreground/70">
                    {t('globalSearch.filters.emptySelectedHint')}
                  </p>
                )}
              </div>
            ) : (
              entries.map((entry, index) => {
                const active = index === activeIndex
                return (
                  <button
                    key={entry.key}
                    ref={(el) => {
                      if (el) itemRefs.current.set(index, el)
                      else itemRefs.current.delete(index)
                    }}
                    type="button"
                    role="option"
                    disabled={entry.disabled}
                    aria-selected={entry.selected}
                    data-testid="global-search-filter-option"
                    data-active={active ? 'true' : 'false'}
                    data-selected={entry.selected ? 'true' : 'false'}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => {
                      if (!entry.disabled) onHoverIndex(index)
                    }}
                    onClick={() => onToggleEntry(entry)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                      entry.disabled
                        ? 'cursor-not-allowed opacity-45'
                        : active
                          ? 'bg-accent text-accent-foreground'
                          : 'text-foreground hover:bg-accent/60',
                    )}
                  >
                    {entry.kind === 'env' ? (
                      <span className="flex min-w-0 items-center gap-1.5">
                        {entry.env.kind === 'local'
                          ? <Monitor className="size-3.5 shrink-0 opacity-70" />
                          : <Server className="size-3.5 shrink-0 opacity-70" />}
                        <span className="truncate">{entry.env.label}</span>
                        {!entry.env.connected && (
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            ({t('sidebar.remote.disconnected')})
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Folder className="size-3.5 shrink-0 opacity-70" />
                        <span className="flex min-w-0 flex-col">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate">{entry.project.name}</span>
                            {entry.isCurrent && (
                              <span className="shrink-0 rounded bg-muted px-1 py-0.25 text-[9px] text-muted-foreground">
                                {t('globalSearch.filters.currentTag')}
                              </span>
                            )}
                          </span>
                          {showEnvironmentLabel && (
                            <span className="truncate text-[10px] text-muted-foreground">
                              {entry.project.environmentLabel}
                            </span>
                          )}
                        </span>
                      </span>
                    )}
                    {entry.selected && <Check className="size-3.5 shrink-0 text-primary" />}
                  </button>
                )
              })
            )}
          </div>
        </div>
      )}
    </>
  )
}
