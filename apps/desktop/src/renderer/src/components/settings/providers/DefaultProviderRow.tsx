import { useEffect, useMemo, type ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { type ConsumerBinding, type ConsumerId, type Credential, type Platform } from '@superone/shared/platform-registry'
import { Badge } from '@superone/ui/components/ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { useShallow } from 'zustand/react/shallow'
import { useSettingsStore } from '@/stores/settings'
import { useAppStore } from '@/stores/app'
import { credentialsForConsumer, providerDisplayForCredential } from '@/lib/provider-resolve'
import { ProviderLabel } from '@/components/ProviderLabel'
import { SettingsRow } from '@/components/settings/SettingsSection'
import { settingsSelectTriggerClassName } from '@/components/settings/select-trigger-class'
import { cn } from '@superone/ui/lib/utils'

export function ProviderOptionLabel({ brandKey, name, keyName, icon }: { brandKey?: string | null; name?: string; keyName?: string; icon?: string | null }) {
  return (
    <span className="flex min-w-0 items-center gap-2 whitespace-nowrap [&_svg]:!size-auto">
      <span className="flex min-w-0 shrink items-center overflow-hidden">
        <ProviderLabel brandKey={brandKey} fallback={name} icon={icon} combine size={20} />
      </span>
      {keyName && <Badge variant="secondary" className="max-w-24 shrink-0 truncate font-normal">{keyName}</Badge>}
    </span>
  )
}

export function SubscriptionAccountOptionLabel({ brandKey, name }: { brandKey: string; name: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2" title={name}>
      <span aria-hidden="true" className="shrink-0"><ProviderLabel brandKey={brandKey} iconOnly size={16} /></span>
      <span className="truncate">{name}</span>
    </span>
  )
}

/** Provider data a row reads and writes instead of the settings store's. */
export interface ProviderRowSource {
  platforms: Platform[]
  credentials: Credential[]
  bindings: ConsumerBinding[]
  setBinding: (binding: ConsumerBinding) => Promise<void>
  clearBinding: (consumer: ConsumerId) => Promise<void>
}

/**
 * Global default-provider selector for a resolvable consumer, backed by the `consumer_bindings` table.
 * Consumers with selectable built-in accounts can supply those choices for the unbound state.
 *
 * The provider store follows the settings target machine (or the focused chat outside settings). A consumer that is always
 * resolved on this machine passes its own `source`, so the row never binds another machine's keys.
 */
export function DefaultProviderRow({
  consumer,
  title,
  description,
  fallback,
  allowClear = true,
  fallbackChoices,
  disabled,
  source,
}: {
  consumer: ConsumerId
  title: string
  description: string
  fallback: ReactNode
  allowClear?: boolean
  fallbackChoices?: {
    options: { id: string; label: ReactNode }[]
    selectedId?: string
    onSelect: (id: string) => void
  }
  disabled?: boolean
  source?: ProviderRowSource
}) {
  const store = useSettingsStore(useShallow((s) => ({
    platforms: s.platforms, credentials: s.credentials, bindings: s.bindings, setBinding: s.setBinding, clearBinding: s.clearBinding,
  })))
  const { platforms, credentials, bindings, setBinding, clearBinding } = source ?? store
  const fetchProviderData = useSettingsStore((s) => s.fetchProviderData)
  const experimentalClaudeOpenAiChatEnabled = useAppStore((s) => s.experimentalClaudeOpenAiChatEnabled)

  useEffect(() => {
    if (!source) void fetchProviderData()
  }, [fetchProviderData, source])

  const candidates = useMemo(
    () => credentialsForConsumer(platforms, credentials, consumer, { experimentalClaudeOpenAiChatEnabled }),
    [platforms, credentials, consumer, experimentalClaudeOpenAiChatEnabled],
  )
  const groups = useMemo(() => {
    const byPlatform = new Map<string, Credential[]>()
    for (const c of candidates) {
      const list = byPlatform.get(c.platformId) ?? []
      list.push(c)
      byPlatform.set(c.platformId, list)
    }
    return [...byPlatform.values()]
  }, [candidates])
  const currentId = bindings.find((b) => b.consumer === consumer)?.credentialId ?? ''
  const current = candidates.find((c) => c.id === currentId) ?? (!allowClear ? candidates[0] : undefined)
  const selectedFallback = fallbackChoices?.options.find((option) => option.id === fallbackChoices.selectedId)
  const currentKeyName = current && groups.some((group) => group.length > 1 && group.some((item) => item.id === current.id))
    ? current.name
    : undefined
  /** Platform-derived label props; `icon` is what custom platforms (no brand icon) render. */
  const optionProps = (c: Credential) => {
    const { brand, name, icon } = providerDisplayForCredential(platforms, c)
    return { brandKey: brand, name, icon }
  }

  return (
    <SettingsRow label={title} description={description} className="break-words">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button disabled={disabled} className={cn(settingsSelectTriggerClassName, 'max-w-64 shrink-0 gap-2 overflow-hidden')}>
            <span className="min-w-0 flex-1 overflow-hidden">
              {current ? <ProviderOptionLabel {...optionProps(current)} keyName={currentKeyName} /> : selectedFallback?.label ?? fallback}
            </span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {allowClear && !fallbackChoices?.options.length && (
            <DropdownMenuItem onClick={() => void clearBinding(consumer)} className="flex items-center justify-between gap-2">
              {fallback}
              {!currentId && <Check className="size-4 shrink-0 text-muted-foreground" />}
            </DropdownMenuItem>
          )}
          {fallbackChoices?.options.map(({ id, label }) => (
            <DropdownMenuItem key={id} onSelect={() => fallbackChoices.onSelect(id)} className="flex items-center justify-between gap-2">
              {label}
              {!currentId && id === fallbackChoices.selectedId && <Check className="size-4 shrink-0 text-muted-foreground" />}
            </DropdownMenuItem>
          ))}
          {groups.map((group) => {
            if (group.length === 1) {
              const c = group[0]
              return (
                <DropdownMenuItem
                  key={c.id}
                  onClick={() => void setBinding({ consumer, credentialId: c.id })}
                  className="flex items-center justify-between gap-2"
                >
                  <ProviderOptionLabel {...optionProps(c)} />
                  {currentId === c.id && <Check className="size-4 shrink-0 text-muted-foreground" />}
                </DropdownMenuItem>
              )
            }
            const groupHasCurrent = group.some((c) => c.id === currentId)
            return (
              <DropdownMenuSub key={group[0].platformId}>
                <DropdownMenuSubTrigger>
                  <ProviderOptionLabel {...optionProps(group[0])} />
                  {groupHasCurrent && <Check className="ml-auto size-4 shrink-0 text-muted-foreground" />}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-56">
                  {group.map((c) => (
                    <DropdownMenuItem
                      key={c.id}
                      onClick={() => void setBinding({ consumer, credentialId: c.id })}
                      className="flex items-center justify-between gap-2"
                    >
                      <ProviderOptionLabel {...optionProps(c)} keyName={c.name} />
                      {currentId === c.id && <Check className="size-4 shrink-0 text-muted-foreground" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingsRow>
  )
}
