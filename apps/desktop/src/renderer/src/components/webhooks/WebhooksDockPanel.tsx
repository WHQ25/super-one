import { useCallback, useEffect, useMemo, useState } from 'react'
import { Plus, Search, Webhook as WebhookIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Automation, Webhook, WebhookDetail } from '@superone/shared/agent-types'
import { Button } from '@superone/ui/components/ui/button'
import { cn } from '@superone/ui/lib/utils'
import { openEditAutomation } from '@/lib/automation-composer-actions'
import { DEFAULT_WEBHOOK_SCRIPT } from './webhook-templates'
import { WebhookDetailEditor } from './WebhookDetailEditor'

export function WebhooksDockPanel({
  initialWebhookId,
}: {
  initialWebhookId?: string
}) {
  const { t } = useTranslation()
  const [webhooks, setWebhooks] = useState<Webhook[]>([])
  const [automations, setAutomations] = useState<Automation[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(initialWebhookId ?? null)
  const [detail, setDetail] = useState<WebhookDetail | null>(null)
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    if (initialWebhookId) setSelectedId(initialWebhookId)
  }, [initialWebhookId])

  const loadList = useCallback(async () => {
    const [whList, autoList] = await Promise.all([
      window.app?.listWebhooks?.().catch(() => []) ?? Promise.resolve([]),
      window.app?.listAllAutomations?.().catch(() => []) ?? Promise.resolve([]),
    ])
    setWebhooks(whList)
    setAutomations(autoList)
    setSelectedId((prev) => {
      if (prev && whList.some((w) => w.id === prev)) return prev
      return whList[0]?.id ?? null
    })
  }, [])

  const loadDetail = useCallback(async (id: string | null) => {
    if (!id || !window.app?.getWebhook) {
      setDetail(null)
      return
    }
    const fetched = await window.app.getWebhook(id).catch(() => null)
    setDetail(fetched)
  }, [])

  useEffect(() => {
    void loadList()
  }, [loadList])

  useEffect(() => {
    void loadDetail(selectedId)
  }, [selectedId, loadDetail])

  useEffect(() => {
    const unsubWebhooks = window.app?.onWebhooksChanged?.(() => {
      void loadList()
      if (selectedId) void loadDetail(selectedId)
    })
    const unsubAutomations = window.app?.onAutomationsChanged?.(() => {
      void loadList()
    })
    return () => {
      unsubWebhooks?.()
      unsubAutomations?.()
    }
  }, [loadList, loadDetail, selectedId])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return webhooks
    return webhooks.filter(
      (w) => w.name.toLowerCase().includes(q) || (w.description ?? '').toLowerCase().includes(q),
    )
  }, [webhooks, query])

  const handleCreate = async () => {
    if (!window.app?.createWebhook) return
    setCreating(true)
    try {
      const created = await window.app.createWebhook({
        name: t('webhooks.defaultName', { defaultValue: 'New Webhook' }),
        script: DEFAULT_WEBHOOK_SCRIPT,
        methods: ['POST'],
      })
      await loadList()
      setSelectedId(created.id)
    } finally {
      setCreating(false)
    }
  }

  const handleOpenAutomation = useCallback((automation: Automation) => {
    openEditAutomation({ automation })
  }, [])

  return (
    <div className="@container flex h-full min-h-0 w-full overflow-hidden" data-testid="webhooks-dock-panel">
      <div className="flex w-56 shrink-0 flex-col border-r border-border/60 bg-muted/15 @lg:w-64">
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <WebhookIcon className="size-3.5 text-primary" />
            <span>{t('webhooks.title', { defaultValue: 'Webhooks' })}</span>
          </div>
          <Button size="xs" variant="outline" disabled={creating} onClick={() => void handleCreate()}>
            <Plus className="size-3" />
            {t('common.new', { defaultValue: 'New' })}
          </Button>
        </div>

        <div className="border-b border-border/40 px-2.5 py-2">
          <div className="flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/20 px-2 py-1">
            <Search className="size-3 shrink-0 text-muted-foreground" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('webhooks.searchPlaceholder', { defaultValue: 'Filter webhooks…' })}
              className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1.5 space-y-0.5">
          {filtered.length === 0 ? (
            <div className="px-2 py-6 text-center text-xs text-muted-foreground">
              {webhooks.length === 0
                ? t('webhooks.emptyList', { defaultValue: 'No webhooks yet. Create one to expose a programmable HTTP endpoint.' })
                : t('webhooks.noMatches', { defaultValue: 'No matching webhooks.' })}
            </div>
          ) : (
            filtered.map((wh) => (
              <button
                key={wh.id}
                type="button"
                onClick={() => setSelectedId(wh.id)}
                className={cn(
                  'flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition-colors',
                  selectedId === wh.id
                    ? 'bg-muted/60 text-foreground'
                    : 'hover:bg-muted/35 text-foreground',
                )}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      wh.enabled ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                    )}
                  />
                  <span className="truncate text-xs font-medium">{wh.name}</span>
                </div>
                <div className="flex items-center justify-between gap-2 pl-3 text-[10px] text-muted-foreground">
                  <span className="font-mono">{wh.methods.join(', ')}</span>
                  <span>
                    {wh.targets.length > 0
                      ? t('webhooks.targetCount', { count: wh.targets.length, defaultValue: `${wh.targets.length} target(s)` })
                      : t('webhooks.scriptOnly', { defaultValue: 'Script only' })}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>
      </div>

      {detail ? (
        <WebhookDetailEditor
          detail={detail}
          automations={automations}
          onUpdated={() => {
            void loadList()
            void loadDetail(detail.webhook.id)
          }}
          onDeleted={() => {
            setDetail(null)
            setSelectedId(null)
            void loadList()
          }}
          onOpenAutomation={handleOpenAutomation}
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <WebhookIcon className="size-8 text-muted-foreground/40" />
          <div className="space-y-1">
            <div className="text-sm font-medium text-foreground">
              {t('webhooks.emptyStateTitle', { defaultValue: 'Programmable Webhooks' })}
            </div>
            <p className="max-w-sm text-xs text-muted-foreground">
              {t('webhooks.emptyStateDescription', {
                defaultValue: 'Receive external HTTP requests via Relay, run custom Node.js scripts in an isolated worker thread, reply directly, or route events to multiple automations across any project.',
              })}
            </p>
          </div>
          <Button size="sm" variant="outline" disabled={creating} onClick={() => void handleCreate()}>
            <Plus className="size-3.5" />
            {t('webhooks.createFirst', { defaultValue: 'Create Webhook' })}
          </Button>
        </div>
      )}
    </div>
  )
}
