import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronRight, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WebhookDeliveryRecord } from '@superone/shared/agent-types'
import { cn } from '@superone/ui/lib/utils'
import { desktopSessionLinkPorts, openSessionLink } from '@/lib/session-links'
import { listWebhookDeliveriesForConnection } from '@/lib/webhook-client'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { measureSessionListRow, observeSessionListRect } from '../sidebar/session-list-scroll'

const DELIVERY_PAGE_SIZE = 30
const DELIVERY_ROW_ESTIMATE = 42
const DELIVERY_SCROLL_PREFETCH_PX = 200

function statusClass(status: WebhookDeliveryRecord['status']): string {
  switch (status) {
    case 'triggered':
    case 'ok':
      return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
    case 'ignored':
    case 'deduplicated':
      return 'bg-muted text-muted-foreground'
    case 'throttled':
      return 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
    default:
      return 'bg-destructive/15 text-destructive'
  }
}

function httpStatusClass(code: number): string {
  if (code >= 200 && code < 300) return 'text-emerald-600 dark:text-emerald-400'
  if (code >= 400 && code < 500) return 'text-amber-600 dark:text-amber-400'
  if (code >= 500) return 'text-destructive'
  return 'text-foreground'
}

const logTimeFormatter = new Intl.DateTimeFormat(undefined, {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

function formatLogTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return logTimeFormatter.format(date)
}

function formatJsonObject(value: Record<string, string>): string {
  return JSON.stringify(value, null, 2)
}

function formatBody(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2)
  } catch {
    return raw
  }
}

function formatRequestLine(method: string, path: string, query?: Record<string, string>): string {
  const entries = query ? Object.entries(query) : []
  if (entries.length === 0) return `${method} ${path}`
  const qs = new URLSearchParams(entries).toString()
  return `${method} ${path}?${qs}`
}

function mergeDeliveries(
  incoming: readonly WebhookDeliveryRecord[],
  existing: readonly WebhookDeliveryRecord[],
): WebhookDeliveryRecord[] {
  const byId = new Map<string, WebhookDeliveryRecord>()
  for (const item of existing) byId.set(item.deliveryId, item)
  for (const item of incoming) byId.set(item.deliveryId, item)
  return [...byId.values()].sort((a, b) => {
    if (a.receivedAt !== b.receivedAt) return a.receivedAt < b.receivedAt ? 1 : -1
    if (a.deliveryId !== b.deliveryId) return a.deliveryId < b.deliveryId ? 1 : -1
    return 0
  })
}

function LogBlock({
  label,
  value,
  emptyLabel,
}: {
  label: string
  value?: string
  emptyLabel?: string
}) {
  return (
    <div className="min-w-0 space-y-1">
      <div className="text-[10px] font-medium text-muted-foreground">{label}</div>
      {value ? (
        <pre className="max-h-48 w-full min-w-0 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/60 p-2 font-mono text-[10px] leading-relaxed text-foreground">
          {value}
        </pre>
      ) : (
        <div className="rounded bg-muted/40 px-2 py-1 text-[10px] text-muted-foreground/70">
          {emptyLabel}
        </div>
      )}
    </div>
  )
}

function DeliveryRow({
  entry,
  open,
  onToggle,
  onOpenSession,
  envLabelById,
}: {
  entry: WebhookDeliveryRecord
  open: boolean
  onToggle: () => void
  onOpenSession: (sessionId: string, targetEnvironmentId?: string) => void
  envLabelById: Map<string, string>
}) {
  const { t } = useTranslation()
  const hasRequestHeaders = Boolean(entry.request?.headers && Object.keys(entry.request.headers).length > 0)
  const hasRequestQuery = Boolean(entry.request?.query && Object.keys(entry.request.query).length > 0)
  const hasResponseHeaders = Boolean(entry.response?.headers && Object.keys(entry.response.headers).length > 0)
  const formattedRequestBody = entry.request?.body !== undefined ? formatBody(entry.request.body) : undefined
  const formattedResponseBody = entry.response?.body !== undefined ? formatBody(entry.response.body) : undefined

  return (
    <div className="w-full min-w-0 overflow-hidden rounded-md border border-border/50 bg-muted/20 text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 px-2.5 py-2 text-left transition-colors hover:bg-muted/40"
      >
        <span
          title={entry.receivedAt}
          className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground"
        >
          {formatLogTime(entry.receivedAt)}
        </span>
        <span className={cn('shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase', statusClass(entry.status))}>
          {entry.status}
        </span>
        <span className={cn('shrink-0 font-mono text-[11px] font-medium tabular-nums', httpStatusClass(entry.httpStatus))}>
          {entry.httpStatus}
        </span>
        <span className="min-w-0 flex-1" />
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
          {entry.durationMs}ms
        </span>
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150',
            open && 'rotate-90',
          )}
        />
      </button>
      {open ? (
        <div className="min-w-0 space-y-3 border-t border-border/40 px-2.5 py-2.5 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
            <span>ID: <code className="font-mono text-foreground">{entry.deliveryId}</code></span>
            <span className="font-mono">{entry.receivedAt}</span>
          </div>
          {entry.summary ? (
            <div className="text-muted-foreground">
              {t('chat.webhook.summary', { defaultValue: 'Summary' })}: <span className="text-foreground">{entry.summary}</span>
            </div>
          ) : null}
          {entry.reason ? (
            <div className="text-muted-foreground">
              {t('webhooks.logReason', { defaultValue: 'Reason' })}: <span className="text-foreground">{entry.reason}</span>
            </div>
          ) : null}

          {entry.request ? (
            <div className="min-w-0 space-y-2 rounded-md border border-border/50 bg-background/40 p-2" data-testid="webhook-log-request">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="shrink-0 text-[11px] font-medium text-foreground">
                  {t('webhooks.logRequest', { defaultValue: 'Request' })}
                </span>
                <code className="min-w-0 truncate font-mono text-[10px] text-muted-foreground">
                  {formatRequestLine(entry.request.method, entry.request.path, entry.request.query)}
                </code>
              </div>
              {hasRequestQuery && entry.request.query ? (
                <LogBlock
                  label={t('webhooks.logQuery', { defaultValue: 'Query' })}
                  value={formatJsonObject(entry.request.query)}
                />
              ) : null}
              {hasRequestHeaders && entry.request.headers ? (
                <LogBlock
                  label={t('webhooks.logHeaders', { defaultValue: 'Headers' })}
                  value={formatJsonObject(entry.request.headers)}
                />
              ) : null}
              <LogBlock
                label={t('webhooks.logBody', { defaultValue: 'Body' })}
                value={formattedRequestBody}
                emptyLabel={t('webhooks.logEmptyBody', { defaultValue: '(empty)' })}
              />
            </div>
          ) : null}

          {entry.response ? (
            <div className="min-w-0 space-y-2 rounded-md border border-border/50 bg-background/40 p-2" data-testid="webhook-log-response">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="shrink-0 text-[11px] font-medium text-foreground">
                  {t('webhooks.logResponse', { defaultValue: 'Handler Output' })}
                </span>
                <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                  HTTP {entry.response.status}
                </span>
              </div>
              {hasResponseHeaders && entry.response.headers ? (
                <LogBlock
                  label={t('webhooks.logResponseHeaders', { defaultValue: 'Headers' })}
                  value={formatJsonObject(entry.response.headers)}
                />
              ) : null}
              <LogBlock
                label={t('webhooks.logBody', { defaultValue: 'Body' })}
                value={formattedResponseBody}
                emptyLabel={t('webhooks.logEmptyBody', { defaultValue: '(empty)' })}
              />
            </div>
          ) : null}

          {entry.triggeredTargets && entry.triggeredTargets.length > 0 ? (
            <div className="min-w-0 space-y-1">
              <div className="text-[10px] font-medium text-muted-foreground">
                {t('webhooks.logTriggeredTargets', { defaultValue: 'Triggered Targets' })}
              </div>
              <div className="flex flex-wrap gap-1">
                {entry.triggeredTargets.map((target, idx) => (
                  <span key={idx} className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                    <span>
                      {target.targetKey ?? target.sessionKey ?? target.sessionId ?? target.automationId}
                      {target.environmentId ? ` @${envLabelById.get(target.environmentId) ?? target.environmentId}` : ''}: {target.status}
                      {target.reason ? ` (${target.reason})` : ''}
                    </span>
                    {target.sessionId ? (
                      <button
                        type="button"
                        onClick={() => onOpenSession(target.sessionId!, target.environmentId)}
                        className="cursor-pointer rounded bg-background/70 px-1 text-primary hover:underline"
                      >
                        {target.sessionId}
                      </button>
                    ) : null}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {entry.logs && entry.logs.length > 0 ? (
            <LogBlock
              label={t('webhooks.consoleLogs', { defaultValue: 'Console Logs' })}
              value={entry.logs.join('\n')}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function WebhookDeliveriesSection({
  connectionId = 'local',
  webhookId,
  deliveries,
  scrollContainerRef,
}: {
  connectionId?: string
  webhookId?: string
  deliveries: WebhookDeliveryRecord[]
  scrollContainerRef?: RefObject<HTMLDivElement | null>
}) {
  const { t } = useTranslation()
  const environments = useMultiHostSidebarStore((s) => s.environments)
  const hostEnvironmentId = useMemo(
    () => environments.find((env) => env.connectionId === connectionId)?.environmentId,
    [environments, connectionId],
  )
  const envLabelById = useMemo(
    () => new Map(environments.map((env) => [env.environmentId, env.label])),
    [environments],
  )
  const handleOpenSession = useCallback(
    (sessionId: string, targetEnvironmentId?: string) => {
      void (async () => {
        const resolvedEnvId =
          targetEnvironmentId
          || hostEnvironmentId
          || (connectionId === 'local' ? await window.environment?.getLocalId?.() : undefined)
        if (!resolvedEnvId) {
          throw new Error('Unknown session environment. Add or pair this host in Settings → Environments.')
        }
        await openSessionLink({ environmentId: resolvedEnvId, sessionId })
      })().catch(desktopSessionLinkPorts.onError)
    },
    [connectionId, hostEnvironmentId],
  )
  const [items, setItems] = useState<WebhookDeliveryRecord[]>(deliveries)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const loadingMoreRef = useRef(false)
  const paginationGenRef = useRef(0)
  const scopeKey = `${connectionId}:${webhookId ?? ''}`
  const seenScopeRef = useRef(scopeKey)

  useEffect(() => {
    if (seenScopeRef.current !== scopeKey) {
      seenScopeRef.current = scopeKey
      paginationGenRef.current += 1
      loadingMoreRef.current = false
      setLoadingMore(false)
      setItems(deliveries)
      setNextCursor(null)
      setHasMore(false)
      setExpandedId(null)
      return
    }
    setItems((prev) => mergeDeliveries(deliveries, prev))
  }, [scopeKey, deliveries])

  useEffect(() => {
    if (!webhookId) return
    let cancelled = false
    const gen = ++paginationGenRef.current
    loadingMoreRef.current = false
    void listWebhookDeliveriesForConnection(connectionId, webhookId, { limit: DELIVERY_PAGE_SIZE })
      .then((page) => {
        if (cancelled || paginationGenRef.current !== gen) return
        setItems((prev) => mergeDeliveries(page.items, prev))
        setNextCursor(page.nextCursor)
        setHasMore(page.hasMore)
      })
      .catch(() => {})
    return () => {
      cancelled = true
      paginationGenRef.current += 1
      loadingMoreRef.current = false
    }
  }, [connectionId, webhookId])

  const loadMore = useCallback(() => {
    if (!webhookId || !hasMore || !nextCursor || loadingMoreRef.current) return
    const gen = paginationGenRef.current
    loadingMoreRef.current = true
    setLoadingMore(true)
    void listWebhookDeliveriesForConnection(connectionId, webhookId, { limit: DELIVERY_PAGE_SIZE, cursor: nextCursor })
      .then((page) => {
        if (paginationGenRef.current !== gen) return
        setItems((prev) => mergeDeliveries(page.items, prev))
        setNextCursor(page.nextCursor)
        setHasMore(page.hasMore)
      })
      .catch(() => {})
      .finally(() => {
        if (paginationGenRef.current !== gen) return
        loadingMoreRef.current = false
        setLoadingMore(false)
      })
  }, [connectionId, webhookId, hasMore, nextCursor])

  useLayoutEffect(() => {
    const scroller = scrollContainerRef?.current
    const list = listRef.current
    if (!scroller || !list) {
      setScrollMargin(0)
      return
    }
    const measure = () => {
      const next = Math.max(0, Math.round(list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop))
      setScrollMargin((prev) => (prev === next ? prev : next))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(scroller)
    if (scroller.firstElementChild) ro.observe(scroller.firstElementChild)
    return () => ro.disconnect()
  }, [scrollContainerRef, items.length])

  useEffect(() => {
    const scroller = scrollContainerRef?.current
    if (!scroller || !hasMore) return
    const checkPrefetch = () => {
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - DELIVERY_SCROLL_PREFETCH_PX) {
        loadMore()
      }
    }
    checkPrefetch()
    scroller.addEventListener('scroll', checkPrefetch, { passive: true })
    return () => scroller.removeEventListener('scroll', checkPrefetch)
  }, [scrollContainerRef, hasMore, loadMore, items.length])

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual exposes mutable state that React Compiler cannot memoize.
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollContainerRef?.current ?? null,
    estimateSize: () => DELIVERY_ROW_ESTIMATE,
    overscan: 8,
    scrollMargin,
    getItemKey: (index) => items[index]?.deliveryId ?? index,
    observeElementRect: observeSessionListRect,
    measureElement: measureSessionListRow,
  })

  return (
    <div className="w-full min-w-0 space-y-2">
      {items.length === 0 ? (
        <div className="text-xs text-muted-foreground/70">
          {t('webhooks.noLogs', { defaultValue: 'No execution logs recorded yet.' })}
        </div>
      ) : (
        <div ref={listRef} className="w-full min-w-0">
          <div style={{ height: Math.max(0, virtualizer.getTotalSize() - virtualizer.options.scrollMargin), position: 'relative' }} className="w-full">
            {virtualizer.getVirtualItems().map((item) => {
              const entry = items[item.index]
              if (!entry) return null
              const open = expandedId === entry.deliveryId
              return (
                <div
                  key={item.key}
                  data-index={item.index}
                  ref={virtualizer.measureElement}
                  className="pb-1"
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)`,
                  }}
                >
                  <DeliveryRow
                    entry={entry}
                    open={open}
                    onToggle={() => setExpandedId(open ? null : entry.deliveryId)}
                    onOpenSession={handleOpenSession}
                    envLabelById={envLabelById}
                  />
                </div>
              )
            })}
          </div>
          {loadingMore ? (
            <div className="flex items-center justify-center gap-1.5 py-2 text-[11px] text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              <span>{t('webhooks.loadingMoreLogs', { defaultValue: 'Loading more logs…' })}</span>
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}
