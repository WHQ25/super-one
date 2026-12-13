import type { CSSProperties } from 'react'
import { CalendarClock } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import { commitActiveAutomationName } from '@/lib/automation-composer-actions'
import { useAutomationComposerStore } from '@/stores/automation-composer'

const NO_DRAG: CSSProperties = { WebkitAppRegion: 'no-drag' } as CSSProperties

export function AutomationTitleHeader({ className }: { className?: string } = {}) {
  const { t } = useTranslation()
  const draft = useAutomationComposerStore((state) => state.active)
  const setName = useAutomationComposerStore((state) => state.setName)

  if (!draft) return null

  const isView = draft.mode === 'view'

  return (
    <div
      className={cn('flex min-w-0 items-center gap-1.5', className)}
      style={NO_DRAG}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <CalendarClock className="size-3.5 shrink-0 text-muted-foreground" />
      <input
        type="text"
        aria-label={t('resources.automation.name')}
        value={draft.name}
        disabled={draft.busy}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => {
          if (isView) void commitActiveAutomationName()
        }}
        onKeyDown={(event) => {
          if (isView && event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }}
        placeholder={isView ? t('resources.automation.defaultName') : t('tooltips.newAutomation')}
        className="h-6 w-48 max-w-[260px] min-w-0 rounded-md border border-transparent bg-transparent px-1.5 text-xs font-medium text-foreground outline-none transition-colors placeholder:font-normal placeholder:text-muted-foreground hover:bg-muted/60 focus:border-border/70 focus:bg-muted/60 disabled:opacity-50"
      />
    </div>
  )
}
