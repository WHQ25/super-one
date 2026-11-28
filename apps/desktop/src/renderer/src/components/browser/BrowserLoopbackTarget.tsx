import { Check, Monitor, Server } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { useBrowserStore } from '@/stores/browser'
import { isLoopbackUrl } from '@superone/shared/environment/loopback-tunnel'
import { useLoopbackTargetOptions, type LoopbackTargetOption } from './browser-loopback-target'

interface LoopbackTargetMenuProps {
  /** The node the tab targets by connection id; `null` for this desktop. */
  current: string | null
  options: LoopbackTargetOption[]
  onSelect: (connectionId: string | null) => void
}

/** The address-bar chip that says, and changes, which machine a tab's `localhost` is. */
export function LoopbackTargetMenu({ current, options, onSelect }: LoopbackTargetMenuProps) {
  const { t } = useTranslation()
  const selected = current ? options.find((option) => option.connectionId === current) : undefined
  // A target that left the list (node removed, tunnel switched off) stays visible so the user can move the tab.
  const label = current ? (selected?.label ?? t('chat.browser.loopbackUnavailable')) : t('chat.browser.loopbackThisComputer')
  const Icon = current ? Server : Monitor
  const degraded = current != null && !selected?.connected

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${t('chat.browser.loopbackTarget')}: ${label}`}
          className={cn(
            'inline-flex h-6 max-w-36 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border bg-muted/60 px-2 text-[11px] font-medium text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50',
            degraded && 'text-muted-foreground',
          )}
        >
          <Icon className="size-3 shrink-0" />
          <span className="truncate">{label}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-64">
        <DropdownMenuLabel className="text-[10px] font-medium text-muted-foreground">
          {t('chat.browser.loopbackTarget')}
        </DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onSelect(null)} className="gap-2 text-xs">
          <Monitor className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t('chat.browser.loopbackThisComputer')}</span>
          {current == null && <Check className="size-3.5 shrink-0 text-primary" />}
        </DropdownMenuItem>
        {options.map((option) => (
          <DropdownMenuItem key={option.connectionId} onSelect={() => onSelect(option.connectionId)} className="gap-2 text-xs">
            <Server className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {!option.connected && (
              <span className="shrink-0 text-[10px] text-muted-foreground">{t('chat.browser.loopbackOffline')}</span>
            )}
            {option.connectionId === current && <Check className="size-3.5 shrink-0 text-primary" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <p className="px-2 py-1 text-[11px] leading-snug text-muted-foreground">{t('chat.browser.loopbackHint')}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * Shown while it matters: the tab already targets a node, or it shows a
 * loopback address and there is a node to choose. A desktop without remote
 * nodes never sees it.
 */
export function BrowserLoopbackTarget({ browserId, url }: { browserId: string; url: string }) {
  const current = useBrowserStore((s) => s.tabs[browserId]?.loopbackConnectionId ?? null)
  const setLoopbackTarget = useBrowserStore((s) => s.setLoopbackTarget)
  const options = useLoopbackTargetOptions()
  if (current == null && (options.length === 0 || !isLoopbackUrl(url))) return null
  return (
    <LoopbackTargetMenu
      current={current}
      options={options}
      onSelect={(connectionId) => {
        if (connectionId !== current) setLoopbackTarget(browserId, connectionId)
      }}
    />
  )
}
