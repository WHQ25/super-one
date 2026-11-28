import { useState } from 'react'
import { Check, Monitor, Server } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@superone/ui/components/ui/hover-card'
import { useBrowserStore } from '@/stores/browser'
import { shouldShowLoopbackTarget, useLoopbackTargetOptions, type LoopbackTargetOption } from './browser-loopback-target'

interface LoopbackTargetMenuProps {
  /** The node the tab targets by connection id; `null` for this desktop. */
  current: string | null
  options: LoopbackTargetOption[]
  onSelect: (connectionId: string | null) => void
  defaultOpen?: boolean
}

/** Chrome-style address-bar device icon with a hover/click details card to inspect and switch the tab's `localhost` target. */
export function LoopbackTargetMenu({ current, options, onSelect, defaultOpen = false }: LoopbackTargetMenuProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(defaultOpen)
  const selected = current ? options.find((option) => option.connectionId === current) : undefined
  // A target that left the list (node removed, tunnel switched off) stays visible so the user can move the tab.
  const label = current ? (selected?.label ?? t('chat.browser.loopbackUnavailable')) : t('chat.browser.loopbackThisComputer')
  const Icon = current ? Server : Monitor
  const offline = current != null && selected != null && !selected.connected
  const unavailable = current != null && selected == null
  const degraded = offline || unavailable

  const select = (connectionId: string | null) => {
    onSelect(connectionId)
    setOpen(false)
  }

  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={150} closeDelay={150}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label={`${t('chat.browser.loopbackTarget')}: ${label}`}
          className={cn(
            'relative inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full bg-muted/80 text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50',
            degraded && 'text-muted-foreground',
          )}
        >
          <Icon className="size-3.5 shrink-0" />
          {current != null && !degraded && (
            <span className="absolute bottom-0 right-0 size-1.5 rounded-full bg-emerald-500 ring-1 ring-background" />
          )}
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="start" side="bottom" sideOffset={8} className="w-72 p-3">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'relative inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-foreground',
              degraded && 'text-muted-foreground',
            )}
          >
            <Icon className="size-4 shrink-0" />
            {current != null && !degraded && (
              <span className="absolute bottom-0 right-0 size-2 rounded-full bg-emerald-500 ring-2 ring-popover" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-medium text-foreground">{label}</span>
              {offline && (
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {t('chat.browser.loopbackOffline')}
                </span>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground">{t('chat.browser.loopbackTarget')}</p>
          </div>
        </div>

        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t('chat.browser.loopbackHint')}</p>

        <div className="my-2.5 h-px bg-border" />

        <div className="grid gap-0.5">
          <button
            type="button"
            onClick={() => select(null)}
            className={cn(
              'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground',
              current == null && 'bg-accent/60 font-medium',
            )}
          >
            <Monitor className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{t('chat.browser.loopbackThisComputer')}</span>
            {current == null && <Check className="size-3.5 shrink-0 text-primary" />}
          </button>
          {options.map((option) => {
            const active = option.connectionId === current
            return (
              <button
                key={option.connectionId}
                type="button"
                onClick={() => select(option.connectionId)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground',
                  active && 'bg-accent/60 font-medium',
                )}
              >
                <Server className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {!option.connected && (
                  <span className="shrink-0 text-[10px] text-muted-foreground">{t('chat.browser.loopbackOffline')}</span>
                )}
                {active && <Check className="size-3.5 shrink-0 text-primary" />}
              </button>
            )
          })}
        </div>
      </HoverCardContent>
    </HoverCard>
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
  if (!shouldShowLoopbackTarget(current, options, url)) return null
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
