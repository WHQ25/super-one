import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import type { GlobalSearchScope } from '@/lib/global-search/types'

export interface GlobalSearchFiltersProps {
  scope: GlobalSearchScope
  onScopeChange: (scope: GlobalSearchScope) => void
  botsEnabled: boolean
  selectedIndex: number
  totalCount: number
}

export function GlobalSearchFilters({
  scope,
  onScopeChange,
  botsEnabled,
  selectedIndex,
  totalCount,
}: GlobalSearchFiltersProps) {
  const { t } = useTranslation()

  const scopes: Array<{ id: GlobalSearchScope; label: string }> = [
    { id: 'all', label: t('globalSearch.scopes.all') },
    { id: 'sessions', label: t('globalSearch.scopes.sessions') },
    { id: 'files', label: t('globalSearch.scopes.files') },
    { id: 'settings', label: t('globalSearch.scopes.settings') },
    ...(botsEnabled ? [{ id: 'bots' as const, label: t('globalSearch.scopes.bots') }] : []),
  ]

  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/55 px-3 dark:bg-muted/20">
      <div
        className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/45 p-0.5 dark:bg-muted/60"
        role="tablist"
        aria-label={t('globalSearch.title')}
      >
        {scopes.map((item) => {
          const active = scope === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onScopeChange(item.id)}
              className={cn(
                'h-6.5 rounded-md px-2.5 text-xs font-medium transition-colors',
                active
                  ? 'bg-popover text-foreground shadow-xs ring-1 ring-black/6 dark:bg-background dark:ring-0'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {item.label}
            </button>
          )
        })}
      </div>

      {totalCount > 0 && (
        <span
          data-testid="global-search-result-count"
          className="shrink-0 pr-1 text-[11px] tabular-nums text-muted-foreground/75"
        >
          {selectedIndex + 1} / {totalCount}
        </span>
      )}
    </div>
  )
}
