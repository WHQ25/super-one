import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { format } from 'date-fns'
import { ArrowLeft, CalendarClock, Check, ChevronDown, Folder, ListFilter, Plus, Search, Webhook as WebhookIcon, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Automation, Webhook } from '@superone/shared/agent-types'
import { computeNextRunAt } from '@superone/runtime/automations/schedule'
import { Button } from '@superone/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import { Switch } from '@superone/ui/components/ui/switch'
import { cn } from '@superone/ui/lib/utils'
import { closeAutomationComposer, openCreateAutomation, openEditAutomation } from '@/lib/automation-composer-actions'
import { openWebhooksTab } from '@/lib/activity/activity-panel-api'
import { useAppStore } from '@/stores/app'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import { AutomationHeaderActions } from './AutomationHeaderActions'
import { AutomationPane } from './AutomationPane'
import { formatAutomationScheduleSummary } from './AutomationScheduleControl'
import { AutomationTitleHeader } from './AutomationTitleHeader'

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

function formatNextRunTime(iso: string | undefined): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return format(date, 'yyyy-MM-dd HH:mm')
}

export function AutomationsDockPanel() {
  const { t } = useTranslation()
  const currentFolder = useAppStore((s) => s.currentFolder)
  const draft = useAutomationComposerStore((s) => s.active)
  const [automations, setAutomations] = useState<Automation[]>([])
  const [webhooks, setWebhooks] = useState<Webhook[]>([])
  const [query, setQuery] = useState('')
  const [projectFilter, setProjectFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all')

  const loadAll = useCallback(async () => {
    const [autoList, whList] = await Promise.all([
      window.app?.listAllAutomations?.().catch(() => []) ?? Promise.resolve([]),
      window.app?.listWebhooks?.().catch(() => []) ?? Promise.resolve([]),
    ])
    setAutomations(Array.isArray(autoList) ? autoList : [])
    setWebhooks(Array.isArray(whList) ? whList : [])
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    const unsubAuto = window.app?.onAutomationsChanged?.(() => void loadAll())
    const unsubWh = window.app?.onWebhooksChanged?.(() => void loadAll())
    return () => {
      unsubAuto?.()
      unsubWh?.()
    }
  }, [loadAll])

  const projects = useMemo(() => {
    const unique = [...new Set(automations.map((a) => a.projectPath))]
    return unique.sort()
  }, [automations])

  const webhooksByAutomationId = useMemo(() => {
    const map = new Map<string, Webhook[]>()
    for (const wh of webhooks) {
      for (const target of wh.targets) {
        const list = map.get(target.automationId) ?? []
        if (!list.some((item) => item.id === wh.id)) list.push(wh)
        map.set(target.automationId, list)
      }
    }
    return map
  }, [webhooks])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return automations.filter((a) => {
      if (projectFilter !== 'all' && a.projectPath !== projectFilter) return false
      if (statusFilter === 'enabled' && !a.enabled) return false
      if (statusFilter === 'disabled' && a.enabled) return false
      if (!q) return true
      return a.name.toLowerCase().includes(q) || a.prompt.toLowerCase().includes(q) || basename(a.projectPath).toLowerCase().includes(q)
    })
  }, [automations, projectFilter, statusFilter, query])

  const handleToggle = async (automation: Automation, enabled: boolean) => {
    await window.app?.updateAutomation?.(automation.id, { enabled })
    if (draft?.editAutomation?.id === automation.id) {
      useAutomationComposerStore.getState().setEnabled(enabled)
    }
    void loadAll()
  }

  const handleCreate = () => {
    openCreateAutomation({
      projectPath: currentFolder ?? projects[0] ?? '',
      onSaved: () => void loadAll(),
    })
  }

  return (
    <div className="@container flex h-full min-h-0 w-full overflow-hidden" data-testid="automations-dock-panel">
      <div
        className={cn(
          '@container flex min-h-0 min-w-0 flex-col',
          draft
            ? 'hidden @3xl:flex @3xl:w-[420px] @3xl:shrink-0 @3xl:border-r @3xl:border-border/60 @3xl:bg-muted/10'
            : 'flex-1',
        )}
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3 @xl:h-13 @xl:gap-2.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t('globalSearch.filters.allProjects')}
                className="flex h-7 max-w-40 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs text-foreground transition-colors hover:bg-muted/60 focus:outline-none data-[state=open]:bg-muted/60 @xl:h-8 @xl:max-w-52 @xl:gap-2 @xl:px-3 @xl:text-sm"
              >
                <Folder className="size-3.5 shrink-0 text-muted-foreground @xl:size-4" />
                <span className="truncate">
                  {projectFilter === 'all'
                    ? t('globalSearch.filters.allProjects')
                    : basename(projectFilter)}
                </span>
                <ChevronDown className="size-3 shrink-0 text-muted-foreground @xl:size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56 overflow-hidden">
              <ScrollArea
                type="scroll"
                edgeFade
                className="max-h-56 min-h-0 [&_[data-slot=scroll-area-viewport]]:max-h-[inherit] [&_[data-slot=scroll-area-viewport]]:overscroll-contain [&_[data-slot=scroll-area-viewport]>div]:block!"
              >
                <DropdownMenuItem
                  onClick={() => setProjectFilter('all')}
                  className="flex items-center justify-between focus-visible:shadow-none"
                >
                  <span className="truncate">{t('globalSearch.filters.allProjects')}</span>
                  {projectFilter === 'all' && <Check className="size-3.5 shrink-0 text-primary" />}
                </DropdownMenuItem>
                {projects.map((p) => (
                  <DropdownMenuItem
                    key={p}
                    onClick={() => setProjectFilter(p)}
                    className="flex items-center justify-between focus-visible:shadow-none"
                  >
                    <div className="flex min-w-0 items-center gap-2 truncate">
                      <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{basename(p)}</span>
                    </div>
                    {projectFilter === p && <Check className="size-3.5 shrink-0 text-primary" />}
                  </DropdownMenuItem>
                ))}
              </ScrollArea>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="ml-auto flex min-w-0 items-center gap-2 @xl:gap-2.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  size="sm"
                  variant="ghost"
                  aria-label={t('resources.automation.filterByStatus')}
                  className={cn(
                    'rounded-full @xl:size-8',
                    statusFilter !== 'all' && 'bg-muted/60 text-primary',
                  )}
                >
                  <ListFilter className="size-3.5 @xl:size-4" />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-40">
                {(
                  [
                    { value: 'all', label: t('settings.lsp.filterAll', { defaultValue: 'All' }) },
                    { value: 'enabled', label: t('settings.providers.enabled', { defaultValue: 'Enabled' }) },
                    { value: 'disabled', label: t('settings.skills.disabled', { defaultValue: 'Disabled' }) },
                  ] as const
                ).map((item) => (
                  <DropdownMenuItem
                    key={item.value}
                    onClick={() => setStatusFilter(item.value)}
                    className="flex items-center justify-between focus-visible:shadow-none"
                  >
                    <span>{item.label}</span>
                    {statusFilter === item.value && <Check className="size-3.5 shrink-0 text-primary" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <div className="flex w-44 min-w-0 items-center gap-1.5 rounded-full border border-border/60 bg-muted/20 px-3 py-1 @xl:w-64 @xl:gap-2 @xl:px-3.5 @xl:py-1.5">
              <Search className="size-3.5 shrink-0 text-muted-foreground @xl:size-4" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('resources.automation.searchPlaceholder')}
                className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none @xl:text-sm"
              />
            </div>
            <Button size="xs" variant="outline" className="shrink-0 rounded-full pl-2 pr-3 has-[>svg]:pl-2 has-[>svg]:pr-3 @xl:h-8 @xl:pl-3 @xl:pr-4 @xl:has-[>svg]:pl-3 @xl:has-[>svg]:pr-4 @xl:text-sm" onClick={handleCreate}>
              <Plus className="size-3 @xl:size-3.5" />
              {t('common.add')}
            </Button>
          </div>
        </div>

      {filtered.length > 0 ? (
        <div className="hidden shrink-0 flex-col @xl:flex">
          <div className="flex items-center gap-6 px-6 py-2 text-[11px] font-medium text-muted-foreground">
            <span className="min-w-0 flex-1">{t('resources.automation.name')}</span>
            <span className="w-72 shrink-0">{t('resources.schedule.label')}</span>
            <span className="w-12 shrink-0">{t('resources.automation.status')}</span>
          </div>
          <div className="mx-3 h-px bg-border/50" />
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1 @xl:px-2.5 @xl:py-1.5">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <CalendarClock className="size-8 text-muted-foreground/40" />
            <div className="text-xs text-muted-foreground">
              {automations.length === 0
                ? t('resources.automation.emptyList')
                : t('resources.automation.noMatches')}
            </div>
          </div>
        ) : (
          <div className="flex flex-col">
            {filtered.map((automation, index) => {
              const boundWebhooks = webhooksByAutomationId.get(automation.id) ?? []
              const isSelected = draft?.editAutomation?.id === automation.id
              const scheduleLabel =
                automation.schedule.type === 'manual' && boundWebhooks.length > 0
                  ? t('resources.automation.webhookTrigger')
                  : formatAutomationScheduleSummary(automation.schedule, t)
              const nextRunIso = automation.enabled
                ? (computeNextRunAt(automation.schedule) ?? automation.nextRunAt)
                : undefined
              const nextRunFormatted = formatNextRunTime(nextRunIso)
              const nextRunLabel = nextRunFormatted
                ? t('resources.automation.nextRun', { time: nextRunFormatted })
                : null
              return (
                <Fragment key={automation.id}>
                  {index > 0 ? <div className="mx-3.5 my-1.5 h-px bg-border/40" /> : null}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => openEditAutomation({ automation, onSaved: () => void loadAll() })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        openEditAutomation({ automation, onSaved: () => void loadAll() })
                      }
                    }}
                    className={cn(
                      'flex w-full cursor-pointer items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left transition-colors @xl:gap-6 @xl:rounded-lg @xl:px-3.5 @xl:py-3',
                      isSelected
                        ? 'bg-muted/60 text-foreground'
                        : 'hover:bg-muted/35 text-foreground',
                    )}
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1 @xl:flex-row @xl:items-center @xl:gap-6">
                      <div className="flex min-w-0 items-center gap-1.5 @xl:flex-1 @xl:gap-2">
                        <span className="inline-flex max-w-[40%] shrink-0 items-center gap-1 text-muted-foreground @xl:gap-1.5">
                          <Folder className="size-3 shrink-0 @xl:size-3.5" />
                          <span className="truncate text-xs @xl:text-sm">{basename(automation.projectPath)}</span>
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground/50 @xl:text-sm">/</span>
                        <span className="min-w-0 flex-1 truncate text-xs font-medium @xl:text-sm">{automation.name}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground @xl:w-72 @xl:gap-2.5 @xl:text-xs">
                        <span className="min-w-0 truncate">{scheduleLabel}</span>
                        {nextRunLabel ? (
                          <span className="hidden shrink-0 items-center gap-1 text-muted-foreground/80 @xl:inline-flex">
                            <span>·</span>
                            <span>{nextRunLabel}</span>
                          </span>
                        ) : null}
                        {boundWebhooks.length > 0 ? (
                          <span
                            onClick={(e) => {
                              e.stopPropagation()
                              openWebhooksTab(boundWebhooks[0]!.id)
                            }}
                            className="inline-flex max-w-36 shrink-0 items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary hover:bg-primary/20 @xl:text-[11px]"
                          >
                            <WebhookIcon className="size-2.5 shrink-0 @xl:size-3" />
                            <span className="truncate">
                              {boundWebhooks.length === 1
                                ? boundWebhooks[0]!.name
                                : t('resources.automation.webhooksCount', { count: boundWebhooks.length })}
                            </span>
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div
                      className="shrink-0 @xl:flex @xl:w-12 @xl:justify-start"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <Switch
                        checked={automation.enabled}
                        onCheckedChange={(checked) => void handleToggle(automation, checked)}
                        aria-label={automation.name}
                      />
                    </div>
                  </div>
                </Fragment>
              )
            })}
          </div>
        )}
      </div>
      </div>

      {draft ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="automations-detail-pane">
          <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3">
            <div className="flex min-w-0 items-center gap-1.5">
              <IconButton
                size="xs"
                variant="ghost"
                className="@3xl:hidden"
                aria-label={t('common.back', { defaultValue: 'Back' })}
                disabled={draft.busy}
                onClick={() => closeAutomationComposer()}
              >
                <ArrowLeft className="size-3.5" />
              </IconButton>
              <AutomationTitleHeader />
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <AutomationHeaderActions />
              {draft.mode === 'view' && (
                <IconButton
                  size="xs"
                  variant="ghost"
                  className="hidden @3xl:inline-flex"
                  aria-label={t('common.close')}
                  onClick={() => closeAutomationComposer()}
                >
                  <X className="size-3.5" />
                </IconButton>
              )}
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <AutomationPane />
          </div>
        </div>
      ) : null}
    </div>
  )
}
