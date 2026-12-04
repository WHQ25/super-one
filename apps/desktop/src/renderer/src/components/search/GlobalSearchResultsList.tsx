import { Loader2, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { GlobalSearchResultItem } from '@/lib/global-search/types'
import { GlobalSearchResultRow } from './GlobalSearchResultRow'

export interface GlobalSearchResultGroup {
  id: string
  label: string
  loading?: boolean
  items: GlobalSearchResultItem[]
}

export interface GlobalSearchResultsListProps {
  groups: GlobalSearchResultGroup[]
  anyLoading: boolean
  hasTextQuery: boolean
  filterUnmatched: boolean
  highlightTerms: readonly string[]
  highlightQuery: string
  selectedIndex: number
  showEnvironment: boolean
  onSelectItem: (item: GlobalSearchResultItem) => void
  onHoverIndex: (index: number) => void
  onRowRef: (index: number, el: HTMLButtonElement | null) => void
  onInteractOutsideFilter: () => void
}

function GlobalSearchHelpGuide() {
  const { t } = useTranslation()

  return (
    <div
      data-testid="global-search-help"
      className="px-6 py-6 font-mono text-[15px] leading-7 text-muted-foreground/75 select-none"
    >
      <div>
        <span className="font-medium text-muted-foreground">Usage:</span>{' '}
        <span>&lt;query&gt; [options]</span>
      </div>

      <div className="mt-5">
        <div className="font-medium text-muted-foreground">Options:</div>
        <div className="mt-2 space-y-2 pl-2">
          <div className="flex gap-5">
            <span className="w-60 shrink-0 text-muted-foreground/90">-e, --env &lt;name,...&gt;</span>
            <span className="font-sans text-muted-foreground/60">{t('globalSearch.help.envOption')}</span>
          </div>
          <div className="flex gap-5">
            <span className="w-60 shrink-0 text-muted-foreground/90">-p, --project &lt;name,...&gt;</span>
            <span className="font-sans text-muted-foreground/60">{t('globalSearch.help.projectOption')}</span>
          </div>
        </div>
      </div>

      <div className="mt-5">
        <div className="font-medium text-muted-foreground">Examples:</div>
        <div className="mt-2 space-y-2 pl-2">
          <div className="flex gap-5">
            <span className="w-60 shrink-0 text-muted-foreground/85">auth -e local</span>
            <span className="font-sans text-muted-foreground/60">{t('globalSearch.help.exampleEnv')}</span>
          </div>
          <div className="flex gap-5">
            <span className="w-60 shrink-0 text-muted-foreground/85">route -p app,api</span>
            <span className="font-sans text-muted-foreground/60">{t('globalSearch.help.exampleProject')}</span>
          </div>
          <div className="flex gap-5">
            <span className="w-60 shrink-0 text-muted-foreground/85">bug -e env1,env2 -p app</span>
            <span className="font-sans text-muted-foreground/60">{t('globalSearch.help.exampleCombined')}</span>
          </div>
        </div>
      </div>
    </div>
  )
}

export function GlobalSearchResultsList({
  groups,
  anyLoading,
  hasTextQuery,
  filterUnmatched,
  highlightTerms,
  highlightQuery,
  selectedIndex,
  showEnvironment,
  onSelectItem,
  onHoverIndex,
  onRowRef,
  onInteractOutsideFilter,
}: GlobalSearchResultsListProps) {
  const { t } = useTranslation()
  let runningIndex = 0

  return (
    <div
      onMouseDown={onInteractOutsideFilter}
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-2 [scrollbar-gutter:stable]"
    >
      {!hasTextQuery ? (
        <GlobalSearchHelpGuide />
      ) : groups.length === 0 ? (
        <div className="flex h-full min-h-60 flex-col items-center justify-center gap-2 px-6 text-center">
          <span className="flex size-10 items-center justify-center rounded-full border border-border/60 bg-background text-muted-foreground dark:border-transparent dark:bg-muted/60">
            {anyLoading
              ? <Loader2 className="size-4 animate-spin" />
              : <Search className="size-4" />}
          </span>
          <p className="text-sm text-muted-foreground">
            {anyLoading
              ? t('common.loading')
              : hasTextQuery || filterUnmatched
                ? t('globalSearch.noResults')
                : t('globalSearch.emptyHint')}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {groups.map((group) => (
            <div key={group.id} className="space-y-0.5">
              <div className="flex items-center justify-between px-2.5 pt-1 pb-1 text-[11px] font-medium text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <span>{group.label}</span>
                  {group.items.length > 0 && (
                    <span className="text-muted-foreground/55 tabular-nums">· {group.items.length}</span>
                  )}
                </span>
                {group.loading && <Loader2 className="size-3 animate-spin opacity-70" />}
              </div>
              {group.items.length === 0 && group.loading ? (
                <div className="px-2.5 py-2 text-xs text-muted-foreground">
                  {t('common.loading')}
                </div>
              ) : (
                group.items.map((item) => {
                  const index = runningIndex++
                  return (
                    <GlobalSearchResultRow
                      key={item.key}
                      item={item}
                      index={index}
                      highlightTerms={highlightTerms}
                      highlightQuery={highlightQuery}
                      selected={index === selectedIndex}
                      showEnvironment={showEnvironment}
                      onSelectItem={onSelectItem}
                      onHoverIndex={onHoverIndex}
                      onRowRef={onRowRef}
                    />
                  )
                })
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
