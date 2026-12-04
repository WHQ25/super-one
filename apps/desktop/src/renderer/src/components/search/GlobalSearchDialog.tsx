import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { Kbd } from '@superone/ui/components/ui/kbd'
import { useAppStore } from '@/stores/app'
import { useGlobalSearchStore } from '@/stores/global-search'
import { useGlobalSearchCatalog } from '@/lib/global-search/use-global-search-catalog'
import { useGlobalSearch, type GlobalSearchResults } from '@/lib/global-search/use-global-search'
import { executeGlobalSearchResult } from '@/lib/global-search/execute-result'
import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  GlobalSearchResultItem,
  GlobalSearchScope,
  ProjectFilterValue,
} from '@/lib/global-search/types'
import { GlobalSearchFilters } from './GlobalSearchFilters'
import { GlobalSearchResultRow } from './GlobalSearchResultRow'

interface ResultGroup {
  id: string
  label: string
  loading?: boolean
  items: GlobalSearchResultItem[]
}

export interface GlobalSearchDialogViewProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  query: string
  onQueryChange: (next: string) => void
  scope: GlobalSearchScope
  onScopeChange: (next: GlobalSearchScope) => void
  environmentId: EnvironmentFilterValue
  onEnvironmentChange: (next: EnvironmentFilterValue) => void
  projectPath: ProjectFilterValue
  onProjectChange: (next: ProjectFilterValue) => void
  botsEnabled: boolean
  environments: GlobalSearchEnvironmentOption[]
  projects: GlobalSearchProjectOption[]
  currentProject: GlobalSearchProjectOption | null
  results: GlobalSearchResults
  onActivate: (item: GlobalSearchResultItem) => void
}

export function GlobalSearchDialogView({
  open,
  onOpenChange,
  query,
  onQueryChange,
  scope,
  onScopeChange,
  environmentId,
  onEnvironmentChange,
  projectPath,
  onProjectChange,
  botsEnabled,
  environments,
  projects,
  currentProject,
  results,
  onActivate,
}: GlobalSearchDialogViewProps) {
  const { t } = useTranslation()
  const [selectedIndex, setSelectedIndex] = useState(0)
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map())
  const inputRef = useRef<HTMLInputElement>(null)

  const highlightTerm = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) return ''
    return trimmed.split(/\s+/)[0] ?? ''
  }, [query])

  const groups = useMemo<ResultGroup[]>(() => {
    const list: ResultGroup[] = []
    if (results.sessionTitles.length > 0 || (results.loadingSessions && scope === 'sessions')) {
      list.push({
        id: 'sessions',
        label: query.trim() ? t('globalSearch.groups.sessions') : t('globalSearch.groups.recentSessions'),
        loading: results.loadingSessions,
        items: results.sessionTitles,
      })
    }
    if (results.sessionContents.length > 0 || (results.loadingSessionContent && query.trim().length > 0)) {
      list.push({
        id: 'session-content',
        label: t('globalSearch.groups.sessionContent'),
        loading: results.loadingSessionContent,
        items: results.sessionContents,
      })
    }
    if (results.files.length > 0 || (results.loadingFiles && query.trim().length > 0)) {
      list.push({
        id: 'files',
        label: t('globalSearch.groups.files'),
        loading: results.loadingFiles,
        items: results.files,
      })
    }
    if (botsEnabled && results.bots.length > 0) {
      list.push({
        id: 'bots',
        label: t('globalSearch.groups.bots'),
        items: results.bots,
      })
    }
    if (botsEnabled && (results.botMessages.length > 0 || (results.loadingBotMessages && query.trim().length > 0))) {
      list.push({
        id: 'bot-messages',
        label: t('globalSearch.groups.botMessages'),
        loading: results.loadingBotMessages,
        items: results.botMessages,
      })
    }
    if (results.settings.length > 0) {
      list.push({
        id: 'settings',
        label: t('globalSearch.groups.settings'),
        items: results.settings,
      })
    }
    return list
  }, [results, query, scope, botsEnabled, t])

  const flatItems = useMemo(() => groups.flatMap((group) => group.items), [groups])

  useEffect(() => {
    setSelectedIndex(0)
  }, [query, scope, environmentId, projectPath, open])

  useEffect(() => {
    if (selectedIndex >= flatItems.length && flatItems.length > 0) {
      setSelectedIndex(flatItems.length - 1)
    }
  }, [flatItems.length, selectedIndex])

  useEffect(() => {
    itemRefs.current.get(selectedIndex)?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])

  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open])

  const handleHoverIndex = useCallback((index: number) => {
    setSelectedIndex((prev) => (prev === index ? prev : index))
  }, [])

  const handleRowRef = useCallback((index: number, el: HTMLButtonElement | null) => {
    if (el) itemRefs.current.set(index, el)
    else itemRefs.current.delete(index)
  }, [])

  const anyLoading = results.loadingSessions
    || results.loadingSessionContent
    || results.loadingFiles
    || results.loadingBotMessages

  const scopesOrder = useMemo<GlobalSearchScope[]>(() => (
    botsEnabled
      ? ['all', 'sessions', 'files', 'settings', 'bots']
      : ['all', 'sessions', 'files', 'settings']
  ), [botsEnabled])

  const handleKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setSelectedIndex((prev) => (flatItems.length === 0 ? 0 : (prev + 1) % flatItems.length))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setSelectedIndex((prev) => (flatItems.length === 0 ? 0 : (prev - 1 + flatItems.length) % flatItems.length))
      return
    }
    if (event.key === 'Enter') {
      const target = flatItems[selectedIndex]
      if (!target) return
      event.preventDefault()
      onActivate(target)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      const idx = scopesOrder.indexOf(scope)
      const delta = event.shiftKey ? -1 : 1
      const next = scopesOrder[(idx + delta + scopesOrder.length) % scopesOrder.length]!
      onScopeChange(next)
    }
  }, [flatItems, selectedIndex, onActivate, scopesOrder, scope, onScopeChange])

  const showEnvironment = environments.length > 1
  let runningIndex = 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        onKeyDown={handleKeyDown}
        className="top-[12%] flex h-[min(540px,74vh)] w-[min(680px,calc(100vw-2rem))] max-w-[min(680px,calc(100vw-2rem))] translate-y-0 flex-col gap-0 overflow-hidden rounded-xl border border-border/75 bg-popover p-0 shadow-[0_24px_60px_-14px_rgba(0,0,0,0.16),0_4px_16px_-4px_rgba(0,0,0,0.06)] sm:max-w-[680px] dark:border-border/80 dark:shadow-2xl"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t('globalSearch.title')}</DialogTitle>
          <DialogDescription>{t('globalSearch.placeholder')}</DialogDescription>
        </DialogHeader>

        <div className="flex h-13 shrink-0 items-center gap-3 border-b border-border/60 px-4">
          <Search className="size-[17px] shrink-0 text-muted-foreground/70" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t('globalSearch.placeholder')}
            aria-label={t('globalSearch.title')}
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground/60"
          />
          {query && (
            <button
              type="button"
              aria-label={t('globalSearch.clear')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onQueryChange('')}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
          <Kbd>esc</Kbd>
        </div>

        <GlobalSearchFilters
          scope={scope}
          onScopeChange={onScopeChange}
          botsEnabled={botsEnabled}
          environmentId={environmentId}
          onEnvironmentChange={onEnvironmentChange}
          projectPath={projectPath}
          onProjectChange={onProjectChange}
          environments={environments}
          projects={projects}
          currentProject={currentProject}
        />

        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-2 [scrollbar-gutter:stable]">
          {groups.length === 0 ? (
            <div className="flex h-full min-h-60 flex-col items-center justify-center gap-2 px-6 text-center">
              <span className="flex size-10 items-center justify-center rounded-full border border-border/60 bg-background text-muted-foreground dark:border-transparent dark:bg-muted/60">
                {anyLoading
                  ? <Loader2 className="size-4 animate-spin" />
                  : <Search className="size-4" />}
              </span>
              <p className="text-sm text-muted-foreground">
                {anyLoading
                  ? t('common.loading')
                  : query.trim()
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
                          highlightTerm={highlightTerm}
                          selected={index === selectedIndex}
                          showEnvironment={showEnvironment}
                          onSelectItem={onActivate}
                          onHoverIndex={handleHoverIndex}
                          onRowRef={handleRowRef}
                        />
                      )
                    })
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex h-9 shrink-0 items-center justify-between border-t border-border/60 bg-background/60 px-3.5 text-[11px] text-muted-foreground dark:bg-muted/15">
          <div className="flex items-center gap-2">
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
            <span className="inline-flex items-center gap-1">
              <Kbd>tab</Kbd>
              <span>{t('globalSearch.hints.switchScope')}</span>
            </span>
          </div>
          {flatItems.length > 0 && (
            <span className="tabular-nums text-muted-foreground/65">
              {selectedIndex + 1} / {flatItems.length}
            </span>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function GlobalSearchActive() {
  const nonce = useGlobalSearchStore((s) => s.nonce)
  const storeScope = useGlobalSearchStore((s) => s.scope)
  const storeEnvironmentId = useGlobalSearchStore((s) => s.environmentId)
  const storeProjectPath = useGlobalSearchStore((s) => s.projectPath)
  const storeInitialQuery = useGlobalSearchStore((s) => s.initialQuery)
  const closeSearch = useGlobalSearchStore((s) => s.closeSearch)
  const botsEnabled = useAppStore((s) => Boolean(s.experimentalBotsEnabled))

  const [query, setQuery] = useState(storeInitialQuery)
  const [scope, setScope] = useState<GlobalSearchScope>(
    storeScope === 'bots' && !botsEnabled ? 'all' : storeScope,
  )
  const [environmentId, setEnvironmentId] = useState<EnvironmentFilterValue>(storeEnvironmentId)
  const [projectPath, setProjectPath] = useState<ProjectFilterValue>(storeProjectPath)

  useEffect(() => {
    setQuery(storeInitialQuery)
    setScope(storeScope === 'bots' && !botsEnabled ? 'all' : storeScope)
    setEnvironmentId(storeEnvironmentId)
    setProjectPath(storeProjectPath)
  }, [nonce, storeInitialQuery, storeScope, storeEnvironmentId, storeProjectPath, botsEnabled])

  const deferredQuery = useDeferredValue(query)
  const { environments, projects, currentProject } = useGlobalSearchCatalog(true)
  const results = useGlobalSearch({
    open: true,
    query: deferredQuery,
    scope,
    environmentId,
    projectPath,
    environments,
    projects,
    currentProject,
  })

  const handleActivate = useCallback((item: GlobalSearchResultItem) => {
    closeSearch()
    void executeGlobalSearchResult(item)
  }, [closeSearch])

  return (
    <GlobalSearchDialogView
      open
      onOpenChange={(next) => {
        if (!next) closeSearch()
      }}
      query={query}
      onQueryChange={setQuery}
      scope={scope}
      onScopeChange={setScope}
      environmentId={environmentId}
      onEnvironmentChange={setEnvironmentId}
      projectPath={projectPath}
      onProjectChange={setProjectPath}
      botsEnabled={botsEnabled}
      environments={environments}
      projects={projects}
      currentProject={currentProject}
      results={results}
      onActivate={handleActivate}
    />
  )
}

export function GlobalSearchDialog() {
  const open = useGlobalSearchStore((s) => s.open)
  if (!open) return null
  return <GlobalSearchActive />
}
