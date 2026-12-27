import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { SessionAgentProfile } from '@superone/shared/agent-types'
import type { BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { cn } from '@superone/ui/lib/utils'

const P = 'settings.bots'

export interface BotModelSelectProps {
  harnessId: BotSummary['harnessId']
  acpAgentId?: string
  value?: string
  api?: Pick<BotManagementAPI, 'agentProfiles'>
  disabled?: boolean
  onSelect: (model: string | undefined) => void
}

export function BotModelSelect({
  harnessId,
  acpAgentId,
  value,
  api = window.app?.bots,
  disabled = false,
  onSelect,
}: BotModelSelectProps) {
  const { t } = useTranslation()
  const [profiles, setProfiles] = useState<SessionAgentProfile[]>([])
  const [loading, setLoading] = useState(Boolean(api?.agentProfiles))

  useEffect(() => {
    if (!api?.agentProfiles) return
    let alive = true
    void api.agentProfiles()
      .then((list) => {
        if (alive) setProfiles(Array.isArray(list) ? list : [])
      })
      .catch(() => {
        if (alive) setProfiles([])
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [api])

  const models = useMemo(() => {
    const match = profiles.find((p) => (
      p.harnessId === harnessId && (acpAgentId ? p.acpAgentId === acpAgentId : !p.acpAgentId)
    )) ?? profiles.find((p) => p.harnessId === harnessId)
    return match?.models ?? []
  }, [profiles, harnessId, acpAgentId])

  const selectedModel = value ? models.find((m) => m.id === value) : undefined
  const triggerLabel = !value
    ? t(`${P}.userDefault`)
    : selectedModel?.name ?? value

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled || (loading && models.length === 0 && !value)}
          aria-label={t(`${P}.fields.model`)}
          className={cn(
            'inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-background/60 px-2 text-xs text-foreground transition-colors hover:bg-muted/70 disabled:opacity-50',
            !value && 'text-muted-foreground',
          )}
        >
          <span className="truncate">{triggerLabel}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 w-64 overflow-y-auto">
        <DropdownMenuItem onSelect={() => { if (value) onSelect(undefined) }}>
          <span className="flex-1 truncate text-muted-foreground">{t(`${P}.userDefault`)}</span>
          {!value && <Check className="size-3.5 shrink-0 text-primary" />}
        </DropdownMenuItem>
        {models.length > 0 && <DropdownMenuSeparator />}
        {models.map((model) => {
          const selected = value === model.id
          return (
            <DropdownMenuItem
              key={model.id}
              onSelect={() => { if (!selected) onSelect(model.id) }}
            >
              <span className="flex-1 truncate">{model.name || model.id}</span>
              {selected && <Check className="size-3.5 shrink-0 text-primary" />}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
