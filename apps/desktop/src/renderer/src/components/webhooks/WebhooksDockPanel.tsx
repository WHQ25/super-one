import { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { ArrowUpRight, CalendarClock, Check, ChevronRight, ListFilter, Plus, Search, Webhook as WebhookIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Automation, Webhook, WebhookDetail } from '@superone/shared/agent-types'
import { Button } from '@superone/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { Switch } from '@superone/ui/components/ui/switch'
import { useScrollEdgeFade } from '@superone/ui/lib/use-scroll-edge-fade'
import { cn } from '@superone/ui/lib/utils'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { openEditAutomation } from '@/lib/automation-composer-actions'
import { listAutomationsForConnection, onProjectAutomationsChanged } from '@/lib/automation-client'
import {
  createWebhookForConnection,
  fetchWebhooksForConnection,
  getWebhookForConnection,
  onConnectionWebhooksChanged,
  updateWebhookForConnection,
} from '@/lib/webhook-client'
import { useAppStore } from '@/stores/app'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { WebhookDetailEditor } from './WebhookDetailEditor'

function resolveBoundAutomations(
  webhook: Webhook,
  automationsById: Map<string, Automation>,
  hostEnvironmentId?: string,
): Automation[] {
  const result: Automation[] = []
  const seen = new Set<string>()
  for (const target of webhook.targets) {
    if (target.environmentId && target.environmentId !== hostEnvironmentId) continue
    if (seen.has(target.automationId)) continue
    seen.add(target.automationId)
    const automation = automationsById.get(target.automationId)
    if (automation) result.push(automation)
  }
  return result
}

function WebhookAutomationsChip({
  boundAutomations,
  targetCount,
  onOpenAutomation,
}: {
  boundAutomations: Automation[]
  targetCount: number
  onOpenAutomation: (automation: Automation) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const listFade = useScrollEdgeFade<HTMLDivElement>()

  if (targetCount === 0) {
    return (
      <span className="truncate text-[11px] text-muted-foreground @xl:text-xs">
        {t('webhooks.scriptOnly', { defaultValue: 'Script only' })}
      </span>
    )
  }

  if (boundAutomations.length === 0) {
    return (
      <span className="truncate text-[11px] text-muted-foreground @xl:text-xs">
        {t('webhooks.automationCount', { count: targetCount, defaultValue: `${targetCount} automation(s)` })}
      </span>
    )
  }

  if (boundAutomations.length === 1 && targetCount === 1) {
    const automation = boundAutomations[0]!
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onOpenAutomation(automation)
        }}
        className="inline-flex max-w-52 shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground @xl:text-sm"
      >
        <CalendarClock className="size-3 shrink-0 @xl:size-3.5" />
        <span className="truncate">{automation.name}</span>
      </button>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          className="inline-flex max-w-52 shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground data-[state=open]:bg-muted/60 data-[state=open]:text-foreground @xl:text-sm"
        >
          <span className="truncate">
            {t('webhooks.automationsCount', {
              count: Math.max(targetCount, boundAutomations.length),
              defaultValue: `${Math.max(targetCount, boundAutomations.length)} Automations`,
            })}
          </span>
          <ChevronRight className={cn('size-3 shrink-0 transition-transform duration-200 @xl:size-3.5', open && 'rotate-90')} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={4}
        className="w-56 p-1"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-2 pt-1 pb-1 text-[11px] font-medium text-muted-foreground">
          {t('webhooks.automationsTitle', { defaultValue: 'Automations' })}
        </div>
        <div ref={listFade} className="scroll-edge-fade-y flex max-h-55 flex-col overflow-y-auto overscroll-contain">
          {boundAutomations.map((automation) => (
            <button
              key={automation.id}
              type="button"
              onClick={() => {
                setOpen(false)
                onOpenAutomation(automation)
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <CalendarClock className="size-3 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{automation.name}</span>
              <ArrowUpRight className="size-3 shrink-0" />
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function WebhooksDockPanel({ initialWebhookId }: { initialWebhookId?: string }) {
  const { t } = useTranslation()
  const currentFolder = useAppStore((s) => s.currentFolder)
  const activeConnectionId = currentFolder ? parseRemoteProjectKey(currentFolder)?.connectionId ?? 'local' : 'local'
  const environments = useMultiHostSidebarStore((s) => s.environments)
  const activeEnvironment = useMemo(
    () => environments.find((e) => e.connectionId === activeConnectionId),
    [environments, activeConnectionId],
  )
  const hostEnvironmentId = activeEnvironment?.environmentId
  const remoteDisconnected = activeConnectionId !== 'local' && Boolean(activeEnvironment) && activeEnvironment?.connection !== 'connected'
  const [previousConnectionId, setPreviousConnectionId] = useState(activeConnectionId)
  const [webhooks, setWebhooks] = useState<Webhook[]>([])
  const [automations, setAutomations] = useState<Automation[]>([])
  const [listError, setListError] = useState<string | null>(null)
  const [listUnsupported, setListUnsupported] = useState(false)
  const [previousInitial, setPreviousInitial] = useState(initialWebhookId)
  const [selection, setSelection] = useState<string | null>(initialWebhookId ?? null)
  const [detail, setDetail] = useState<WebhookDetail | null>(null)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const listRequest = useRef(0)
  const activeConnectionIdRef = useRef(activeConnectionId)
  const [detailRevision, refreshDetail] = useReducer((n: number) => n + 1, 0)
  const selectedId = selection

  useEffect(() => {
    activeConnectionIdRef.current = activeConnectionId
  }, [activeConnectionId])

  if (activeConnectionId !== previousConnectionId) {
    setPreviousConnectionId(activeConnectionId)
    setWebhooks([])
    setAutomations([])
    setListError(null)
    setListUnsupported(false)
    setSelection(null)
    setDetail(null)
    setCreateError(null)
  }

  if (initialWebhookId !== previousInitial) {
    setPreviousInitial(initialWebhookId)
    if (initialWebhookId) setSelection(initialWebhookId)
  }

  const loadList = useCallback(async () => {
    const targetConnId = activeConnectionId
    const request = ++listRequest.current
    const [whRes, autoList] = await Promise.all([
      fetchWebhooksForConnection(targetConnId),
      listAutomationsForConnection(targetConnId),
    ])
    if (request !== listRequest.current || activeConnectionIdRef.current !== targetConnId) return
    setWebhooks(whRes.webhooks)
    setListUnsupported(Boolean(whRes.unsupported))
    setListError(whRes.error ?? null)
    setAutomations(Array.isArray(autoList) ? autoList : [])
    setSelection((prev) => {
      if (!prev) return prev
      if (whRes.webhooks.some((w) => w.id === prev)) return prev
      return null
    })
  }, [activeConnectionId])

  useEffect(() => {
    void loadList()
  }, [loadList])

  useEffect(() => {
    let cancelled = false
    const request = selectedId ? getWebhookForConnection(activeConnectionId, selectedId) : null
    void Promise.resolve(request).catch(() => null).then((result) => {
      if (cancelled) return
      setDetail(result ?? null)
      if (selectedId) {
        setSelection((current) => current === selectedId ? result?.webhook.id ?? null : current)
      }
    })
    return () => { cancelled = true }
  }, [activeConnectionId, selectedId, detailRevision])

  useEffect(() => {
    const unsubWebhooks = activeConnectionId === 'local'
      ? window.app?.onWebhooksChanged?.(() => {
          void loadList()
          if (selectedId) refreshDetail()
        })
      : undefined
    const unsubRemoteWebhooks = onConnectionWebhooksChanged(({ connectionId: connId, deletedId }) => {
      if (connId !== activeConnectionId) return
      void loadList()
      if (selectedId && selectedId !== deletedId) refreshDetail()
    })
    const unsubAutomations = activeConnectionId === 'local'
      ? window.app?.onAutomationsChanged?.(() => {
          void loadList()
        })
      : undefined
    const unsubProjectAutomations = onProjectAutomationsChanged((projectPath) => {
      const changedConnId = parseRemoteProjectKey(projectPath)?.connectionId ?? 'local'
      if (changedConnId !== activeConnectionId) return
      void loadList()
    })
    return () => {
      unsubWebhooks?.()
      unsubRemoteWebhooks()
      unsubAutomations?.()
      unsubProjectAutomations()
    }
  }, [activeConnectionId, loadList, selectedId])

  const automationsById = useMemo(
    () => new Map(automations.map((a) => [a.id, a])),
    [automations],
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return webhooks.filter((w) => {
      if (statusFilter === 'enabled' && !w.enabled) return false
      if (statusFilter === 'disabled' && w.enabled) return false
      if (!q) return true
      return (
        w.name.toLowerCase().includes(q)
        || (w.description ?? '').toLowerCase().includes(q)
        || w.methods.some((m) => m.toLowerCase().includes(q))
        || resolveBoundAutomations(w, automationsById, hostEnvironmentId).some((a) => a.name.toLowerCase().includes(q))
      )
    })
  }, [webhooks, automationsById, hostEnvironmentId, statusFilter, query])

  const handleToggle = async (webhook: Webhook, enabled: boolean) => {
    const targetConnId = activeConnectionId
    try {
      await updateWebhookForConnection(targetConnId, webhook.id, { enabled })
      if (activeConnectionIdRef.current !== targetConnId) return
      if (targetConnId === 'local') {
        void loadList()
        if (selectedId === webhook.id) {
          refreshDetail()
        }
      }
    } catch (err) {
      if (activeConnectionIdRef.current !== targetConnId) return
      setCreateError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleCreate = async () => {
    if (creating || listUnsupported || remoteDisconnected) return
    const targetConnId = activeConnectionId
    setCreating(true)
    setCreateError(null)
    try {
      const created = await createWebhookForConnection(targetConnId, {
        scaffoldName: t('webhooks.defaultName', { defaultValue: 'New Webhook' }),
      })
      if (activeConnectionIdRef.current !== targetConnId) return
      if (targetConnId === 'local') {
        await loadList()
        if (activeConnectionIdRef.current !== targetConnId) return
      }
      setSelection(created.id)
    } catch (err) {
      if (activeConnectionIdRef.current !== targetConnId) return
      setCreateError(err instanceof Error ? err.message : String(err))
    } finally {
      if (activeConnectionIdRef.current === targetConnId) {
        setCreating(false)
      }
    }
  }

  const handleOpenAutomation = useCallback((automation: Automation) => {
    openEditAutomation({ automation })
  }, [])

  const editor = detail?.webhook.id === selectedId ? detail : null

  return (
    <div className="@container flex h-full min-h-0 w-full overflow-hidden" data-testid="webhooks-dock-panel">
      <div
        className={cn(
          '@container flex min-h-0 min-w-0 flex-col',
          selection
            ? 'hidden @3xl:flex @3xl:w-[420px] @3xl:shrink-0 @3xl:border-r @3xl:border-border/60 @3xl:bg-muted/10'
            : 'flex-1',
        )}
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3 @xl:h-13 @xl:gap-2.5">
          <div className="flex h-7 shrink-0 items-center gap-1.5 px-1.5 text-xs font-medium text-foreground @xl:h-8 @xl:gap-2 @xl:text-sm">
            <WebhookIcon className="size-3.5 shrink-0 text-muted-foreground @xl:size-4" />
            <span>{t('webhooks.title', { defaultValue: 'Webhooks' })}</span>
          </div>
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
                placeholder={t('webhooks.searchPlaceholder', { defaultValue: 'Filter webhooks…' })}
                className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none @xl:text-sm"
              />
            </div>
            <Button
              size="xs"
              variant="outline"
              disabled={creating || listUnsupported || remoteDisconnected}
              className="shrink-0 rounded-full pl-2 pr-3 has-[>svg]:pl-2 has-[>svg]:pr-3 @xl:h-8 @xl:pl-3 @xl:pr-4 @xl:has-[>svg]:pl-3 @xl:has-[>svg]:pr-4 @xl:text-sm"
              onClick={() => void handleCreate()}
            >
              <Plus className="size-3 @xl:size-3.5" />
              {t('common.add')}
            </Button>
          </div>
        </div>

        {filtered.length > 0 ? (
          <div className="hidden shrink-0 flex-col @xl:flex">
            <div className="flex items-center gap-6 px-6 py-2 text-[11px] font-medium text-muted-foreground">
              <span className="min-w-0 flex-1">{t('resources.automation.name')}</span>
              <span className="w-72 shrink-0">{t('webhooks.automationsColumn', { defaultValue: 'Automations' })}</span>
              <span className="w-12 shrink-0">{t('resources.automation.status')}</span>
            </div>
            <div className="mx-3 h-px bg-border/50" />
          </div>
        ) : null}

        {createError ? (
          <div role="alert" className="mx-3 mt-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {createError}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1 @xl:px-2.5 @xl:py-1.5">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
              <WebhookIcon className="size-8 text-muted-foreground/40" />
              <div className="text-xs text-muted-foreground">
                {remoteDisconnected
                  ? t('webhooks.hostOffline', { defaultValue: 'Host is offline.' })
                  : listUnsupported
                    ? t('webhooks.hostUnsupported', { defaultValue: 'Webhooks are not supported on this host.' })
                    : listError
                      ? listError
                      : webhooks.length === 0
                        ? t('webhooks.emptyList', { defaultValue: 'No webhooks yet. Create one to expose a programmable HTTP endpoint.' })
                        : t('webhooks.noMatches', { defaultValue: 'No matching webhooks.' })}
              </div>
            </div>
          ) : (
            <div className="flex flex-col">
              {filtered.map((wh, index) => {
                const isSelected = selectedId === wh.id
                const boundAutomations = resolveBoundAutomations(wh, automationsById, hostEnvironmentId)
                return (
                  <Fragment key={wh.id}>
                    {index > 0 ? <div className="mx-3.5 my-1.5 h-px bg-border/40" /> : null}
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelection(wh.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setSelection(wh.id)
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
                          <span className="min-w-0 truncate text-xs font-medium @xl:text-sm">{wh.name}</span>
                          {wh.source?.status === 'missing' ? (
                            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                              {t('webhooks.sourceMissing', { defaultValue: 'Source missing' })}
                            </span>
                          ) : null}
                          {wh.description ? (
                            <span className="hidden min-w-0 flex-1 truncate text-xs text-muted-foreground @xl:inline">
                              · {wh.description}
                            </span>
                          ) : null}
                        </div>
                        <div
                          className="flex shrink-0 items-center @xl:w-72"
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          <WebhookAutomationsChip
                            boundAutomations={boundAutomations}
                            targetCount={wh.targets.length}
                            onOpenAutomation={handleOpenAutomation}
                          />
                        </div>
                      </div>
                      <div
                        className="shrink-0 @xl:flex @xl:w-12 @xl:justify-start"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <Switch
                          checked={wh.enabled}
                          onCheckedChange={(checked) => void handleToggle(wh, checked)}
                          aria-label={wh.name}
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

      {editor ? (
        <WebhookDetailEditor
          key={`${activeConnectionId}:${selectedId}`}
          connectionId={activeConnectionId}
          detail={editor}
          automations={automations}
          onUpdated={() => {
            if (activeConnectionIdRef.current !== activeConnectionId) return
            if (activeConnectionId === 'local') {
              void loadList()
              refreshDetail()
            }
          }}
          onDeleted={() => {
            if (activeConnectionIdRef.current !== activeConnectionId) return
            setDetail(null)
            setSelection(null)
            if (activeConnectionId === 'local') {
              void loadList()
            }
          }}
          onClose={() => setSelection(null)}
        />
      ) : selectedId ? (
        <div role="status" className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
          {t('common.loading')}
        </div>
      ) : null}
    </div>
  )
}
