import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@superone/ui/components/ui/dropdown-menu'
import { cn } from '@superone/ui/lib/utils'
import { acpAgentIdForHarness, isAcpProtocolHarness } from '@superone/shared/acp-brand'
import type { HarnessId } from '@superone/shared/agent-types'
import { BOT_HARNESS_IDS } from '@superone/shared/bot'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { isCatalogHarnessEnabled, type HarnessCatalogStatus } from '@/lib/harness-visibility'
import { resolveSessionIcon } from '@/components/harness/resolve-session-icon'

export function BotHarnessIcon({
  harnessId,
  acpAgentId,
  size = 14,
  className,
}: {
  harnessId: HarnessId
  acpAgentId?: string | null
  size?: number
  className?: string
}) {
  const Icon = resolveSessionIcon(harnessId, acpAgentId ?? (isAcpProtocolHarness(harnessId) ? acpAgentIdForHarness(harnessId) : null))
  if (!Icon) return null
  return (
    <span className={cn('inline-flex shrink-0 items-center justify-center', className)} style={{ width: size, height: size }}>
      <Icon status="default" size={size} renderLevel="compact" />
    </span>
  )
}

export function BotHarnessSelect({
  harnessId,
  acpAgentId,
  disabled = false,
  onSelect,
}: {
  harnessId: HarnessId
  acpAgentId?: string
  disabled?: boolean
  onSelect: (next: { harnessId: HarnessId; acpAgentId?: string }) => void
}) {
  const [catalog, setCatalog] = useState<HarnessCatalogStatus[] | null>(null)

  useEffect(() => {
    let alive = true
    window.app?.listHarnesses?.()
      .then((list) => {
        if (!alive) return
        setCatalog(Array.isArray(list) ? list.map((row) => ({ id: row.id, enabled: row.enabled, state: row.state })) : null)
      })
      .catch(() => {
        if (alive) setCatalog(null)
      })
    return () => { alive = false }
  }, [])

  const options = useMemo(() => (
    BOT_HARNESS_IDS.filter((id) => id === harnessId || isCatalogHarnessEnabled(catalog, id))
  ), [catalog, harnessId])

  const label = HARNESS_CAPABILITIES[harnessId]?.displayName ?? harnessId

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={label}
          className={cn(
            'inline-flex h-7 items-center gap-1.5 rounded-md border border-border/70 bg-background/60 px-2 text-xs text-foreground transition-colors hover:bg-muted/70 disabled:opacity-50',
          )}
        >
          <BotHarnessIcon harnessId={harnessId} acpAgentId={acpAgentId} size={14} />
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {options.map((id) => {
          const optionLabel = HARNESS_CAPABILITIES[id]?.displayName ?? id
          const optionAcpId = isAcpProtocolHarness(id) ? acpAgentIdForHarness(id) : undefined
          const selected = id === harnessId
          return (
            <DropdownMenuItem
              key={id}
              onSelect={() => {
                if (!selected) onSelect({ harnessId: id, ...(optionAcpId ? { acpAgentId: optionAcpId } : {}) })
              }}
            >
              <BotHarnessIcon harnessId={id} acpAgentId={optionAcpId} size={14} />
              <span className="flex-1 truncate">{optionLabel}</span>
              {selected && <Check className="size-3.5 shrink-0 text-primary" />}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
