import { Check, Monitor, Server } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import { useBrowserStore } from '@/stores/browser'
import { shouldShowLoopbackTarget, useLoopbackTargetOptions, type LoopbackTargetOption } from '@/lib/browser/browser-loopback-target'

export interface LoopbackTargetState {
  /** The node the tab targets by connection id; `null` for this desktop. */
  current: string | null
  options: LoopbackTargetOption[]
  onSelect: (connectionId: string | null) => void
}

/** What the address bar shows for the tab's `localhost` target. */
export function useLoopbackTargetSummary({ current, options }: Pick<LoopbackTargetState, 'current' | 'options'>) {
  const { t } = useTranslation()
  const selected = current ? options.find((option) => option.connectionId === current) : undefined
  // A target that left the list (node removed, tunnel switched off) stays visible so the user can move the tab.
  const label = current ? (selected?.label ?? t('chat.browser.loopbackUnavailable')) : t('chat.browser.loopbackThisComputer')
  const offline = current != null && selected != null && !selected.connected
  const degraded = offline || (current != null && selected == null)
  return { label, Icon: current ? Server : Monitor, offline, degraded, onNode: current != null && !degraded }
}

/** The site-info card section to inspect and switch which machine the tab's `localhost` opens on. */
export function LoopbackTargetSection({ current, options, onSelect }: LoopbackTargetState) {
  const { t } = useTranslation()
  const { label, Icon, offline, degraded, onNode } = useLoopbackTargetSummary({ current, options })

  return (
    <div>
      <div className="flex items-center gap-2">
        <span
          className={cn(
            'relative inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-foreground',
            degraded && 'text-muted-foreground',
          )}
        >
          <Icon className="size-4 shrink-0" />
          {onNode && <span className="absolute bottom-0 right-0 size-2 rounded-full bg-emerald-500 ring-2 ring-popover" />}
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

      <div className="flex flex-col gap-0.5">
        <TargetOption icon={Monitor} label={t('chat.browser.loopbackThisComputer')} active={current == null} onClick={() => onSelect(null)} />
        {options.map((option) => (
          <TargetOption
            key={option.connectionId}
            icon={Server}
            label={option.label}
            note={option.connected ? undefined : t('chat.browser.loopbackOffline')}
            active={option.connectionId === current}
            onClick={() => onSelect(option.connectionId)}
          />
        ))}
      </div>
    </div>
  )
}

function TargetOption({
  icon: Icon,
  label,
  note,
  active,
  onClick,
}: {
  icon: typeof Server
  label: string
  note?: string
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground',
        active && 'bg-accent/60 font-medium',
      )}
    >
      <Icon className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {note && <span className="shrink-0 text-[10px] text-muted-foreground">{note}</span>}
      {active && <Check className="size-3.5 shrink-0 text-primary" />}
    </button>
  )
}

/**
 * The tab's `localhost` target while it matters: the tab already targets a
 * node, or it shows a loopback address and there is a node to choose. `null`
 * otherwise, so a desktop without remote nodes never sees it.
 */
export function useLoopbackTarget(browserId: string, url: string): LoopbackTargetState | null {
  const current = useBrowserStore((s) => s.tabs[browserId]?.loopbackConnectionId ?? null)
  const setLoopbackTarget = useBrowserStore((s) => s.setLoopbackTarget)
  const options = useLoopbackTargetOptions()
  if (!shouldShowLoopbackTarget(current, options, url)) return null
  return {
    current,
    options,
    onSelect: (connectionId) => {
      if (connectionId !== current) setLoopbackTarget(browserId, connectionId)
    },
  }
}
