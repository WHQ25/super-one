import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { BotDecisionModel } from '@superone/shared/bot'
import type { Credential, Platform } from '@superone/shared/platform-registry'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { cn } from '@superone/ui/lib/utils'
import { ProviderOptionLabel } from '@/components/settings/providers/DefaultProviderRow'
import { decisionModelGroups, providerDisplayForCredential } from '@/lib/provider-resolve'

const P = 'settings.bots.fields'

export interface BotDecisionProviderData {
  platforms: Platform[]
  credentials: Credential[]
}

export interface BotDecisionSelectProps {
  value?: BotDecisionModel
  providers?: BotDecisionProviderData
  disabled?: boolean
  onSelect: (next: BotDecisionModel | undefined) => void
}

function useDecisionProviders(override?: BotDecisionProviderData): BotDecisionProviderData & { loading: boolean } {
  const [loaded, setLoaded] = useState<BotDecisionProviderData>({ platforms: [], credentials: [] })
  const [loading, setLoading] = useState(!override)

  useEffect(() => {
    if (override) return
    let alive = true
    const listPlatforms = window.app?.listPlatforms
    const listCredentials = window.app?.listCredentials
    if (!listPlatforms || !listCredentials) {
      return
    }
    void Promise.all([listPlatforms(), listCredentials()])
      .then(([platforms, credentials]) => {
        if (!alive) return
        setLoaded({
          platforms: Array.isArray(platforms) ? platforms : [],
          credentials: Array.isArray(credentials) ? credentials : [],
        })
      })
      .catch(() => {
        if (!alive) return
        setLoaded({ platforms: [], credentials: [] })
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [override])

  if (override) return { ...override, loading: false }
  if (!window.app?.listPlatforms || !window.app?.listCredentials) return { ...loaded, loading: false }
  return { ...loaded, loading }
}

export function BotDecisionSelect({
  value,
  providers: override,
  disabled = false,
  onSelect,
}: BotDecisionSelectProps) {
  const { t } = useTranslation()
  const { platforms, credentials, loading } = useDecisionProviders(override)
  const groups = useMemo(() => decisionModelGroups(platforms, credentials), [platforms, credentials])
  const keysPerPlatform = useMemo(() => {
    const counts = new Map<string, number>()
    for (const group of groups) {
      counts.set(group.credential.platformId, (counts.get(group.credential.platformId) ?? 0) + 1)
    }
    return counts
  }, [groups])

  let selectedMatch: { group: (typeof groups)[number]; model: (typeof groups)[number]['models'][number] } | null = null
  if (value) {
    for (const group of groups) {
      if (group.credential.id !== value.credentialId) continue
      const model = group.models.find((item) => item.id === value.modelId)
      if (model) {
        selectedMatch = { group, model }
        break
      }
    }
  }

  const triggerLabel = !value
    ? t(`${P}.decisionModelOff`)
    : selectedMatch
      ? selectedMatch.model.name
      : loading
        ? value.modelId
        : t(`${P}.decisionModelUnavailable`, { model: value.modelId })

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={t(`${P}.decisionModel`)}
          className={cn(
            'inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-background/60 px-2 text-xs text-foreground transition-colors hover:bg-muted/70 disabled:opacity-50',
            (!value || (!selectedMatch && !loading)) && 'text-muted-foreground',
          )}
        >
          <span className="truncate">{triggerLabel}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 w-64 overflow-y-auto">
        <DropdownMenuItem onSelect={() => { if (value) onSelect(undefined) }}>
          <span className="flex-1 truncate text-muted-foreground">{t(`${P}.decisionModelOff`)}</span>
          {!value && <Check className="size-3.5 shrink-0 text-primary" />}
        </DropdownMenuItem>
        {groups.length === 0 ? (
          <>
            <DropdownMenuSeparator />
            <div className="px-2 py-1.5 text-[11px] leading-snug text-muted-foreground">
              {t(`${P}.decisionModelEmpty`)}
            </div>
          </>
        ) : groups.map((group) => {
          const display = providerDisplayForCredential(platforms, group.credential)
          return (
            <DropdownMenuGroup key={group.credential.id}>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
                <ProviderOptionLabel
                  brandKey={display.brand}
                  name={display.name}
                  icon={display.icon}
                  keyName={(keysPerPlatform.get(group.credential.platformId) ?? 0) > 1 ? group.credential.name : undefined}
                />
              </DropdownMenuLabel>
              {group.models.map((model) => {
                const selected = value?.credentialId === group.credential.id && value.modelId === model.id
                return (
                  <DropdownMenuItem
                    key={model.id}
                    onSelect={() => {
                      if (!selected) onSelect({ credentialId: group.credential.id, modelId: model.id })
                    }}
                  >
                    <span className="flex-1 truncate">{model.name}</span>
                    {selected && <Check className="size-3.5 shrink-0 text-primary" />}
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuGroup>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
