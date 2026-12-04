import { useEffect, useRef } from 'react'
import { Folder, Monitor, Server } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import type {
  CompletionContext,
  CompletionSuggestion,
} from '@/lib/global-search/query-completion'

export interface GlobalSearchCompletionListProps {
  context: CompletionContext
  suggestions: CompletionSuggestion[]
  activeIndex: number
  showEnvironmentLabel: boolean
  onHoverIndex: (index: number) => void
  onSelect: (suggestion: CompletionSuggestion) => void
}

export function GlobalSearchCompletionList({
  context,
  suggestions,
  activeIndex,
  showEnvironmentLabel,
  onHoverIndex,
  onSelect,
}: GlobalSearchCompletionListProps) {
  const { t } = useTranslation()
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map())

  useEffect(() => {
    itemRefs.current.get(activeIndex)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  if (suggestions.length === 0) return null

  const headerLabel = context.kind === 'flag'
    ? t('globalSearch.completion.flags')
    : context.kind === 'env'
      ? t('globalSearch.completion.environments')
      : t('globalSearch.completion.projects')

  return (
    <div
      role="listbox"
      aria-label={headerLabel}
      data-testid="global-search-completion"
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-2 [scrollbar-gutter:stable]"
    >
      <div className="space-y-0.5">
        <div className="flex items-center gap-1.5 px-2.5 pt-1 pb-1 text-[11px] font-medium text-muted-foreground">
          <span>{headerLabel}</span>
          <span className="text-muted-foreground/55 tabular-nums">· {suggestions.length}</span>
        </div>
        {suggestions.map((suggestion, index) => {
          const active = index === activeIndex
          return (
            <button
              key={suggestion.key}
              ref={(el) => {
                if (el) itemRefs.current.set(index, el)
                else itemRefs.current.delete(index)
              }}
              type="button"
              role="option"
              aria-selected={active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHoverIndex(index)}
              onClick={() => onSelect(suggestion)}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                active
                  ? 'bg-accent text-accent-foreground'
                  : 'text-foreground hover:bg-accent/60',
              )}
            >
              {suggestion.kind === 'flag' && (
                <>
                  <span className="flex min-w-0 items-center gap-2">
                    {suggestion.flagKind === 'env'
                      ? <Server className="size-3.5 shrink-0 text-muted-foreground" />
                      : <Folder className="size-3.5 shrink-0 text-muted-foreground" />}
                    <span className="font-mono font-medium">{suggestion.primaryFlag}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {suggestion.aliasFlag}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {suggestion.flagKind === 'env'
                      ? t('globalSearch.completion.envFlagHint')
                      : t('globalSearch.completion.projectFlagHint')}
                  </span>
                </>
              )}

              {suggestion.kind === 'env' && (
                <>
                  <span className="flex min-w-0 items-center gap-2">
                    {suggestion.env.kind === 'local'
                      ? <Monitor className="size-3.5 shrink-0 text-muted-foreground" />
                      : <Server className="size-3.5 shrink-0 text-muted-foreground" />}
                    <span className="truncate font-medium">{suggestion.env.label}</span>
                  </span>
                  {suggestion.env.connectionId !== suggestion.env.label && (
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                      {suggestion.env.connectionId}
                    </span>
                  )}
                </>
              )}

              {suggestion.kind === 'project' && (
                <>
                  <span className="flex min-w-0 items-center gap-2">
                    <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate font-medium">{suggestion.project.name}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
                    {showEnvironmentLabel && (
                      <span className="max-w-32 truncate">{suggestion.project.environmentLabel}</span>
                    )}
                    <span className="max-w-52 truncate opacity-65">{suggestion.project.hostPath}</span>
                  </span>
                </>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
