import { useMemo, useState } from 'react'
import { ArrowUpRight, Plus, Route, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Automation, WebhookTarget, WebhookTargetConcurrency } from '@superone/shared/agent-types'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

function slugifyKey(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'default'
}

export function WebhookTargetsSection({
  targets,
  automations,
  onChange,
  onOpenAutomation,
}: {
  targets: WebhookTarget[]
  automations: Automation[]
  onChange: (next: WebhookTarget[]) => void
  onOpenAutomation?: (automation: Automation) => void
}) {
  const { t } = useTranslation()
  const [selectedAutomationId, setSelectedAutomationId] = useState('')
  const [routeKey, setRouteKey] = useState('')
  const [concurrency, setConcurrency] = useState<WebhookTargetConcurrency>('skip')

  const automationById = useMemo(
    () => new Map(automations.map((a) => [a.id, a])),
    [automations],
  )

  const handleSelectAutomation = (id: string) => {
    setSelectedAutomationId(id)
    const found = automationById.get(id)
    if (found && !routeKey.trim()) {
      let candidate = slugifyKey(found.name)
      const existingKeys = new Set(targets.map((item) => item.key))
      let i = 2
      while (existingKeys.has(candidate)) {
        candidate = `${slugifyKey(found.name)}-${i++}`
      }
      setRouteKey(candidate)
    }
  }

  const handleAdd = () => {
    const cleanKey = routeKey.trim()
    if (!cleanKey || !selectedAutomationId) return
    if (targets.some((item) => item.key === cleanKey)) return
    onChange([...targets, { key: cleanKey, automationId: selectedAutomationId, concurrency }])
    setSelectedAutomationId('')
    setRouteKey('')
    setConcurrency('skip')
  }

  const handleRemove = (key: string) => {
    onChange(targets.filter((item) => item.key !== key))
  }

  const handleConcurrencyChange = (key: string, next: WebhookTargetConcurrency) => {
    onChange(targets.map((item) => (item.key === key ? { ...item, concurrency: next } : item)))
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Route className="size-3.5 shrink-0" />
          <span>{t('webhooks.targetsLabel', { defaultValue: 'Target Automations' })}</span>
        </div>
        <span className="text-[11px] text-muted-foreground/70">
          {t('webhooks.targetsHint', { defaultValue: 'Addressable via ctx.trigger(key, ...) or default broadcast' })}
        </span>
      </div>

      {targets.length === 0 ? (
        <div className="text-xs text-muted-foreground/70">
          {t('webhooks.noTargets', { defaultValue: 'No bound automations. This webhook can respond programmatically or trigger any automation by ID.' })}
        </div>
      ) : (
        <div className="space-y-1.5">
          {targets.map((target) => {
            const automation = automationById.get(target.automationId)
            return (
              <div
                key={target.key}
                className="flex items-center gap-2 rounded-md border border-border/50 bg-muted/20 px-2.5 py-1.5 text-xs"
              >
                <code className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[11px] text-primary">
                  {target.key}
                </code>
                <span className="text-muted-foreground">→</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-medium text-foreground">
                      {automation?.name ?? target.automationId}
                    </span>
                    {automation && !automation.enabled ? (
                      <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                        {t('resources.automation.enabledOff')}
                      </span>
                    ) : null}
                  </div>
                  {automation ? (
                    <div className="truncate text-[11px] text-muted-foreground">
                      {basename(automation.projectPath)}
                    </div>
                  ) : (
                    <div className="text-[11px] text-destructive">
                      {t('webhooks.targetMissing', { defaultValue: 'Automation not found' })}
                    </div>
                  )}
                </div>
                <select
                  value={target.concurrency ?? 'skip'}
                  onChange={(e) => handleConcurrencyChange(target.key, e.target.value as WebhookTargetConcurrency)}
                  className="h-6 rounded border border-border/60 bg-muted/20 px-1.5 text-[11px] text-foreground focus:border-ring focus:outline-none"
                >
                  <option value="skip">{t('resources.automation.webhookConcurrencySkip')}</option>
                  <option value="queue-latest">{t('resources.automation.webhookConcurrencyQueueLatest')}</option>
                </select>
                {automation && onOpenAutomation ? (
                  <IconButton
                    size="xs"
                    variant="nested"
                    aria-label={t('webhooks.openAutomation', { defaultValue: 'Open automation' })}
                    tooltip={t('webhooks.openAutomation', { defaultValue: 'Open automation' })}
                    onClick={() => onOpenAutomation(automation)}
                  >
                    <ArrowUpRight className="size-3" />
                  </IconButton>
                ) : null}
                <IconButton
                  size="xs"
                  variant="nested"
                  aria-label={t('common.delete')}
                  tooltip={t('common.delete')}
                  onClick={() => handleRemove(target.key)}
                >
                  <Trash2 className="size-3" />
                </IconButton>
              </div>
            )
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        <select
          value={selectedAutomationId}
          onChange={(e) => handleSelectAutomation(e.target.value)}
          className="h-7 min-w-44 flex-1 rounded-md border border-border/60 bg-muted/20 px-2 text-xs text-foreground focus:border-ring focus:outline-none"
        >
          <option value="">{t('webhooks.selectAutomation', { defaultValue: 'Select automation (any project)…' })}</option>
          {automations.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} · {basename(a.projectPath)}
            </option>
          ))}
        </select>
        <input
          type="text"
          value={routeKey}
          onChange={(e) => setRouteKey(e.target.value)}
          placeholder={t('webhooks.routeKeyPlaceholder', { defaultValue: 'route-key' })}
          className="h-7 w-32 rounded-md border border-border/60 bg-muted/20 px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none"
        />
        <Button
          size="xs"
          variant="outline"
          disabled={!selectedAutomationId || !routeKey.trim() || targets.some((item) => item.key === routeKey.trim())}
          onClick={handleAdd}
        >
          <Plus className="size-3" />
          {t('webhooks.addTarget', { defaultValue: 'Bind' })}
        </Button>
      </div>
    </div>
  )
}
