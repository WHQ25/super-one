import { useTranslation } from 'react-i18next'
import { Kbd } from '@superone/ui/components/ui/kbd'
import type { FilterPopoverGroup } from './GlobalSearchFilterPopover'

export type GlobalSearchFooterMode = 'search' | 'completion' | 'filter'

export interface GlobalSearchFooterProps {
  mode: GlobalSearchFooterMode
  filterGroup: FilterPopoverGroup
  hasResults: boolean
  canEnterFilter: boolean
  hasFilterItems: boolean
  canRemoveActiveFilter: boolean
  canClearActiveGroupFilters: boolean
}

export function GlobalSearchFooter({
  mode,
  filterGroup,
  hasResults,
  canEnterFilter,
  hasFilterItems,
  canRemoveActiveFilter,
  canClearActiveGroupFilters,
}: GlobalSearchFooterProps) {
  const { t } = useTranslation()
  const isMac = window.app?.platform !== 'win32' && window.app?.platform !== 'linux'

  return (
    <div
      data-testid="global-search-footer"
      data-mode={mode}
      className="flex h-9 shrink-0 items-center justify-between border-t border-border/60 bg-background/60 px-3.5 text-[11px] text-muted-foreground dark:bg-muted/15"
    >
      <div className="flex items-center gap-2">
        {mode === 'completion' && (
          <>
            <span className="inline-flex items-center gap-1">
              <Kbd>↑↓</Kbd>
              <span>{t('globalSearch.hints.navigate')}</span>
            </span>
            <span className="opacity-40">·</span>
            <span className="inline-flex items-center gap-1">
              <Kbd>↵</Kbd>
              <Kbd>tab</Kbd>
              <span>{t('globalSearch.hints.complete')}</span>
            </span>
            <span className="opacity-40">·</span>
            <span className="inline-flex items-center gap-1">
              <Kbd>esc</Kbd>
              <span>{t('globalSearch.hints.dismiss')}</span>
            </span>
          </>
        )}

        {mode === 'filter' && (
          <>
            {hasFilterItems && (
              <>
                <span className="inline-flex items-center gap-1">
                  <Kbd>↑↓</Kbd>
                  <span>{t('globalSearch.hints.navigate')}</span>
                </span>
                <span className="opacity-40">·</span>
                {canRemoveActiveFilter ? (
                  <span className="inline-flex items-center gap-1">
                    <Kbd>↵</Kbd>
                    <Kbd>⌫</Kbd>
                    <span>{t('globalSearch.hints.removeFilter')}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <Kbd>↵</Kbd>
                    <span>{t('globalSearch.hints.toggleFilter')}</span>
                  </span>
                )}
                <span className="opacity-40">·</span>
              </>
            )}
            {canClearActiveGroupFilters && (
              <>
                <span className="inline-flex items-center gap-1">
                  <Kbd>{isMac ? '⌘⌫' : 'Ctrl+⌫'}</Kbd>
                  <span>
                    {filterGroup === 'selected'
                      ? t('globalSearch.filters.clearAll')
                      : t('globalSearch.filters.clear')}
                  </span>
                </span>
                <span className="opacity-40">·</span>
              </>
            )}
            <span className="inline-flex items-center gap-1">
              <Kbd>{filterGroup === 'selected' ? '→' : '←→'}</Kbd>
              <Kbd>tab</Kbd>
              <span>{t('globalSearch.hints.switchFilterGroup')}</span>
            </span>
            <span className="opacity-40">·</span>
            <span className="inline-flex items-center gap-1">
              {filterGroup === 'selected' && <Kbd>←</Kbd>}
              <Kbd>esc</Kbd>
              <span>{t('globalSearch.hints.exitFilter')}</span>
            </span>
          </>
        )}

        {mode === 'search' && (
          <>
            {hasResults && (
              <>
                <span className="inline-flex items-center gap-1">
                  <Kbd>↑↓</Kbd>
                  <span>{t('globalSearch.hints.navigate')}</span>
                </span>
                <span className="opacity-40">·</span>
                <span className="inline-flex items-center gap-1">
                  <Kbd>↵</Kbd>
                  <span>{t('globalSearch.hints.open')}</span>
                </span>
                <span className="opacity-40">·</span>
              </>
            )}
            <span className="inline-flex items-center gap-1">
              <Kbd>tab</Kbd>
              <span>{t('globalSearch.hints.switchScope')}</span>
            </span>
            {canEnterFilter && (
              <>
                <span className="opacity-40">·</span>
                <span className="inline-flex items-center gap-1">
                  <Kbd>→</Kbd>
                  <span>{t('globalSearch.hints.enterFilter')}</span>
                </span>
              </>
            )}
            <span className="opacity-40">·</span>
            <span className="inline-flex items-center gap-1">
              <Kbd>esc</Kbd>
              <span>{t('globalSearch.hints.close')}</span>
            </span>
          </>
        )}
      </div>
    </div>
  )
}
