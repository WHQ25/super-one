import { useMemo, useState } from 'react'
import { CalendarClock, Plus, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Automation, WebhookTarget } from '@superone/shared/agent-types'
import { Button } from '@superone/ui/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { cn } from '@superone/ui/lib/utils'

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
}: {
  targets: WebhookTarget[]
  automations: Automation[]
  onChange: (next: WebhookTarget[]) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')

  const automationById = useMemo(
    () => new Map(automations.map((a) => [a.id, a])),
    [automations],
  )

  const availableAutomations = useMemo(() => {
    const boundIds = new Set(targets.map((item) => item.automationId))
    const q = search.trim().toLowerCase()
    return automations
      .filter((a) => !boundIds.has(a.id))
      .filter((a) => !q || a.name.toLowerCase().includes(q) || basename(a.projectPath).toLowerCase().includes(q))
      .sort((a, b) => Number(b.enabled) - Number(a.enabled))
  }, [automations, targets, search])

  const buildUniqueKey = (automation: Automation) => {
    const base = slugifyKey(automation.name)
    const existingKeys = new Set(targets.map((item) => item.key))
    let candidate = base
    let i = 2
    while (existingKeys.has(candidate)) {
      candidate = `${base}-${i++}`
    }
    return candidate
  }

  const handleBind = (automation: Automation) => {
    const key = buildUniqueKey(automation)
    onChange([...targets, { key, automationId: automation.id, concurrency: 'skip' }])
    setSearch('')
    setOpen(false)
  }

  const handleRemove = (key: string) => {
    onChange(targets.filter((item) => item.key !== key))
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <div className="flex shrink-0 items-center gap-1.5 pr-1 text-xs font-medium text-muted-foreground">
        <CalendarClock className="size-3.5 shrink-0" />
        <span>{t('webhooks.automationsLabel', { defaultValue: 'Automations' })}</span>
      </div>

      {targets.length === 0 ? (
        <span className="text-[11px] text-muted-foreground/70">
          {t('webhooks.noTargetsShort', { defaultValue: 'None' })}
        </span>
      ) : (
        targets.map((target) => {
          const automation = automationById.get(target.automationId)
          return (
            <div
              key={target.key}
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-background/60 pl-2 pr-1 py-0.5 text-xs"
            >
              <span className={cn('truncate font-medium', !automation && 'text-destructive')}>
                {automation?.name ?? target.automationId}
              </span>
              <button
                type="button"
                aria-label={t('webhooks.removeAutomation', { defaultValue: 'Remove automation' })}
                title={t('webhooks.removeAutomation', { defaultValue: 'Remove automation' })}
                onClick={() => handleRemove(target.key)}
                className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
              >
                <X className="size-3" />
              </button>
            </div>
          )
        })
      )}

      <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setSearch('') }}>
        <PopoverTrigger asChild>
          <Button
            size="xs"
            variant="ghost"
            aria-label={t('webhooks.addAutomation', { defaultValue: 'Add automation' })}
            className="ml-auto h-6 px-2 text-[11px]"
          >
            <Plus className="size-3" />
            {t('webhooks.addTargetShort', { defaultValue: 'Add' })}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" side="bottom" sideOffset={4} className="w-72 p-0">
          <div className="flex items-center gap-1.5 border-b border-border/60 px-2.5 py-2">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('webhooks.searchAutomations', { defaultValue: 'Search automations…' })}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
            />
          </div>
          <div className="max-h-56 overflow-y-auto p-1">
            {availableAutomations.length === 0 ? (
              <div className="px-2 py-3 text-center text-xs text-muted-foreground">
                {t('webhooks.noAvailableAutomations', { defaultValue: 'No available automations.' })}
              </div>
            ) : (
              availableAutomations.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => handleBind(a)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground">{a.name}</div>
                    <div className="truncate text-[11px] text-muted-foreground">{basename(a.projectPath)}</div>
                  </div>
                  {!a.enabled ? (
                    <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                      {t('resources.automation.enabledOff')}
                    </span>
                  ) : null}
                </button>
              ))
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
