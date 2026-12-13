import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, Link2, Plus, Unlink, Webhook as WebhookIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Automation, Webhook } from '@superone/shared/agent-types'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { cn } from '@superone/ui/lib/utils'
import { openWebhooksTab } from '@/lib/activity/activity-panel-api'
import { DEFAULT_WEBHOOK_SCRIPT } from '@/components/webhooks/webhook-templates'

function slugifyKey(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'default'
}

export function AutomationBoundWebhooksSection({
  automation,
  embedded = false,
}: {
  automation: Automation
  embedded?: boolean
}) {
  const { t } = useTranslation()
  const isRemote = Boolean(parseRemoteProjectKey(automation.projectPath))
  const [webhooks, setWebhooks] = useState<Webhook[]>([])
  const [bindOpen, setBindOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    if (isRemote || !window.app?.listWebhooks) return
    const list = await window.app.listWebhooks().catch(() => [])
    setWebhooks(Array.isArray(list) ? list : [])
  }, [isRemote])

  useEffect(() => {
    void refresh()
    const unsub = window.app?.onWebhooksChanged?.(() => void refresh())
    return () => unsub?.()
  }, [refresh])

  const bound = useMemo(
    () => webhooks.filter((wh) => wh.targets.some((target) => target.automationId === automation.id)),
    [webhooks, automation.id],
  )

  const availableToBind = useMemo(
    () => webhooks.filter((wh) => !wh.targets.some((target) => target.automationId === automation.id)),
    [webhooks, automation.id],
  )

  if (isRemote) return null

  const handleBindExisting = async (wh: Webhook) => {
    if (!window.app?.updateWebhook) return
    setBusy(true)
    try {
      const existingKeys = new Set(wh.targets.map((item) => item.key))
      let key = slugifyKey(automation.name)
      let i = 2
      while (existingKeys.has(key)) {
        key = `${slugifyKey(automation.name)}-${i++}`
      }
      await window.app.updateWebhook(wh.id, {
        targets: [...wh.targets, { key, automationId: automation.id, concurrency: 'skip' }],
      })
      setBindOpen(false)
      void refresh()
    } finally {
      setBusy(false)
    }
  }

  const handleUnbind = async (wh: Webhook) => {
    if (!window.app?.updateWebhook) return
    setBusy(true)
    try {
      await window.app.updateWebhook(wh.id, {
        targets: wh.targets.filter((target) => target.automationId !== automation.id),
      })
      void refresh()
    } finally {
      setBusy(false)
    }
  }

  const handleCreateDedicated = async () => {
    if (!window.app?.createWebhook) return
    setBusy(true)
    try {
      const key = slugifyKey(automation.name)
      const created = await window.app.createWebhook({
        name: `${automation.name} Webhook`,
        script: DEFAULT_WEBHOOK_SCRIPT,
        methods: ['POST'],
        targets: [{ key, automationId: automation.id, concurrency: 'skip' }],
      })
      void refresh()
      openWebhooksTab(created.id)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className={cn(
        'text-xs',
        embedded ? 'space-y-3' : 'space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3',
      )}
      data-testid="automation-bound-webhooks"
    >
      <div className={cn('flex flex-wrap items-center gap-2', embedded ? 'justify-end' : 'justify-between')}>
        {!embedded ? (
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <WebhookIcon className="size-3.5 text-primary" />
            <span>{t('webhooks.boundTitle', { defaultValue: 'Webhook Triggers' })}</span>
            {bound.length > 0 ? (
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {bound.length}
              </span>
            ) : null}
          </div>
        ) : null}
        <div className={cn('flex items-center gap-2', embedded && 'w-full')}>
          {availableToBind.length > 0 ? (
            <Popover open={bindOpen} onOpenChange={setBindOpen}>
              <PopoverTrigger asChild>
                <Button size="xs" variant="outline" className={embedded ? 'flex-1' : undefined} disabled={busy}>
                  <Link2 className="size-3" />
                  {t('webhooks.bindExisting', { defaultValue: 'Bind Existing' })}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64 p-1.5">
                <div className="space-y-0.5">
                  {availableToBind.map((wh) => (
                    <button
                      key={wh.id}
                      type="button"
                      onClick={() => void handleBindExisting(wh)}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                    >
                      <span className="truncate font-medium text-foreground">{wh.name}</span>
                      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                        {wh.methods.join(', ')}
                      </span>
                    </button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          ) : null}
          <Button size="xs" variant="outline" className={embedded ? 'flex-1' : undefined} disabled={busy} onClick={() => void handleCreateDedicated()}>
            <Plus className="size-3" />
            {t('webhooks.createDedicated', { defaultValue: 'New Webhook' })}
          </Button>
        </div>
      </div>

      {bound.length === 0 ? (
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          {t('webhooks.noneBoundHint', {
            defaultValue: 'No webhooks bound yet. Bind an existing global webhook or create a dedicated one to trigger this automation via HTTP.',
          })}
        </div>
      ) : (
        <div className="space-y-1">
          {bound.map((wh) => {
            const keys = wh.targets.filter((target) => target.automationId === automation.id).map((target) => target.key)
            return (
              <div
                key={wh.id}
                className="flex items-center gap-2 rounded-md border border-border/50 bg-muted/25 px-2.5 py-1.5"
              >
                <span
                  className={cn(
                    'size-1.5 shrink-0 rounded-full',
                    wh.enabled ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                  )}
                />
                <button
                  type="button"
                  onClick={() => openWebhooksTab(wh.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left hover:underline"
                >
                  <span className="truncate font-medium text-foreground">{wh.name}</span>
                  {keys.map((key) => (
                    <code key={key} className="shrink-0 rounded bg-primary/10 px-1 py-0.5 font-mono text-[10px] text-primary">
                      {key}
                    </code>
                  ))}
                </button>
                <IconButton
                  size="xs"
                  variant="nested"
                  aria-label={t('webhooks.openWebhook', { defaultValue: 'Open webhook' })}
                  tooltip={t('webhooks.openWebhook', { defaultValue: 'Open webhook' })}
                  onClick={() => openWebhooksTab(wh.id)}
                >
                  <ArrowUpRight className="size-3" />
                </IconButton>
                <IconButton
                  size="xs"
                  variant="nested"
                  disabled={busy}
                  aria-label={t('webhooks.unbind', { defaultValue: 'Unbind webhook' })}
                  tooltip={t('webhooks.unbind', { defaultValue: 'Unbind webhook' })}
                  onClick={() => void handleUnbind(wh)}
                >
                  <Unlink className="size-3" />
                </IconButton>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
