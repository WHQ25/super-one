import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { shallow } from 'zustand/shallow'
import { Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { tokenizeSearchQuery } from '@superone/shared/search-match'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { useAppStore } from '@/stores/app'
import { useGlobalSearchStore } from '@/stores/global-search'
import { useGlobalSearchCatalog } from '@/lib/global-search/use-global-search-catalog'
import { useGlobalSearch, type GlobalSearchResults } from '@/lib/global-search/use-global-search'
import { executeGlobalSearchResult } from '@/lib/global-search/execute-result'
import { resolveEffectiveFilters } from '@/lib/global-search/query-flags'
import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  GlobalSearchResultItem,
  GlobalSearchScope,
  ProjectFilterValue,
} from '@/lib/global-search/types'
import { GlobalSearchCompletionList } from './GlobalSearchCompletionList'
import { GlobalSearchFilterPopover } from './GlobalSearchFilterPopover'
import { GlobalSearchFilters } from './GlobalSearchFilters'
import { GlobalSearchFooter } from './GlobalSearchFooter'
import { GlobalSearchResultsList, type GlobalSearchResultGroup } from './GlobalSearchResultsList'
import { useGlobalSearchCompletion } from './useGlobalSearchCompletion'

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

  const {
    effective,
    completionContext,
    completionSuggestions,
    completionIndex,
    completionOpen,
    showFilterControl,
    filterOpen,
    filterGroup,
    filterEntries,
    filterActiveIndex,
    activeEnvCount,
    activeProjectCount,
    footerMode,
    canEnterFilter,
    hasFilterItems,
    canRemoveActiveFilter,
    canClearActiveGroupFilters,
    setCompletionIndex,
    setCursorPos,
    setFilterGroup,
    setFilterActiveIndex,
    toggleFilterOpen,
    closeFilter,
    dismissCompletion,
    handleQueryInputChange,
    handleClearQuery,
    handleAcceptCompletion,
    handleToggleFilterEntry,
    handleClearActiveGroupFilters,
    handleInputBarKeyDown,
  } = useGlobalSearchCompletion({
    query,
    onQueryChange,
    scope,
    environmentId,
    onEnvironmentChange,
    projectPath,
    onProjectChange,
    environments,
    projects,
    currentProject,
    inputRef,
  })

  const textQuery = effective.textQuery.trim()

  const highlightTerms = useMemo(() => tokenizeSearchQuery(textQuery), [textQuery])

  const groups = useMemo<GlobalSearchResultGroup[]>(() => {
    if (!textQuery) return []
    const list: GlobalSearchResultGroup[] = []
    if (results.sessionTitles.length > 0 || (results.loadingSessions && scope === 'sessions')) {
      list.push({
        id: 'sessions',
        label: t('globalSearch.groups.sessions'),
        loading: results.loadingSessions,
        items: results.sessionTitles,
      })
    }
    if (results.sessionContents.length > 0 || (results.loadingSessionContent && textQuery.length > 0)) {
      list.push({
        id: 'session-content',
        label: t('globalSearch.groups.sessionContent'),
        loading: results.loadingSessionContent,
        items: results.sessionContents,
      })
    }
    if (results.files.length > 0 || (results.loadingFiles && textQuery.length > 0)) {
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
    if (botsEnabled && (results.botMessages.length > 0 || (results.loadingBotMessages && textQuery.length > 0))) {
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
  }, [results, textQuery, scope, botsEnabled, t])

  const flatItems = useMemo(() => groups.flatMap((group) => group.items), [groups])

  // A new search starts at the top, and the selection stays within the results;
  // both adopted while rendering.
  const searchInputs = { query, scope, environmentId, projectPath, open }
  const [selectionFor, setSelectionFor] = useState(searchInputs)
  if (!shallow(selectionFor, searchInputs)) {
    setSelectionFor(searchInputs)
    setSelectedIndex(0)
  } else if (selectedIndex >= flatItems.length && flatItems.length > 0) {
    setSelectedIndex(flatItems.length - 1)
  }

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
    if (handleInputBarKeyDown(event)) return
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
  }, [
    handleInputBarKeyDown,
    flatItems,
    selectedIndex,
    onActivate,
    scopesOrder,
    scope,
    onScopeChange,
  ])

  const showEnvironment = environments.length > 1

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        onKeyDown={handleKeyDown}
        onEscapeKeyDown={(event) => {
          if (completionOpen) {
            event.preventDefault()
            dismissCompletion()
            return
          }
          if (filterOpen) {
            event.preventDefault()
            closeFilter()
          }
        }}
        className="top-[12%] flex h-[min(540px,74vh)] w-[min(680px,calc(100vw-2rem))] max-w-[min(680px,calc(100vw-2rem))] translate-y-0 flex-col gap-0 overflow-hidden rounded-xl border border-border/75 bg-popover p-0 shadow-[0_24px_60px_-14px_rgba(0,0,0,0.16),0_4px_16px_-4px_rgba(0,0,0,0.06)] sm:max-w-[680px] dark:border-border/80 dark:shadow-2xl"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t('globalSearch.title')}</DialogTitle>
          <DialogDescription>{t('globalSearch.placeholder')}</DialogDescription>
        </DialogHeader>

        <div className="relative flex h-13 shrink-0 items-center gap-3 border-b border-border/60 px-4">
          <Search className="size-[17px] shrink-0 text-muted-foreground/70" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => handleQueryInputChange(event.target.value, event.target.selectionStart)}
            onClick={(event) => {
              closeFilter()
              setCursorPos(event.currentTarget.selectionStart ?? query.length)
            }}
            onKeyUp={(event) => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
                setCursorPos(event.currentTarget.selectionStart ?? query.length)
              }
            }}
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
              onClick={handleClearQuery}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
          {showFilterControl && (
            <GlobalSearchFilterPopover
              open={filterOpen}
              activeGroup={filterGroup}
              entries={filterEntries}
              activeIndex={filterActiveIndex}
              activeEnvCount={activeEnvCount}
              activeProjectCount={activeProjectCount}
              showEnvironmentLabel={showEnvironment}
              onToggleOpen={toggleFilterOpen}
              onGroupChange={setFilterGroup}
              onHoverIndex={setFilterActiveIndex}
              onToggleEntry={handleToggleFilterEntry}
              onClearActiveGroup={handleClearActiveGroupFilters}
            />
          )}
        </div>

        <GlobalSearchFilters
          scope={scope}
          onScopeChange={(nextScope) => {
            closeFilter()
            onScopeChange(nextScope)
          }}
          botsEnabled={botsEnabled}
          selectedIndex={completionOpen ? completionIndex : selectedIndex}
          totalCount={completionOpen ? completionSuggestions.length : flatItems.length}
        />

        {completionOpen && completionContext ? (
          <GlobalSearchCompletionList
            context={completionContext}
            suggestions={completionSuggestions}
            activeIndex={completionIndex}
            showEnvironmentLabel={showEnvironment}
            onHoverIndex={setCompletionIndex}
            onSelect={handleAcceptCompletion}
          />
        ) : (
          <GlobalSearchResultsList
            groups={groups}
            anyLoading={anyLoading}
            hasTextQuery={Boolean(textQuery)}
            filterUnmatched={effective.filterUnmatched}
            highlightTerms={highlightTerms}
            highlightQuery={textQuery}
            selectedIndex={selectedIndex}
            showEnvironment={showEnvironment}
            onSelectItem={onActivate}
            onHoverIndex={handleHoverIndex}
            onRowRef={handleRowRef}
            onInteractOutsideFilter={() => {
              if (filterOpen) closeFilter()
            }}
          />
        )}

        <GlobalSearchFooter
          mode={footerMode}
          filterGroup={filterGroup}
          hasResults={flatItems.length > 0}
          canEnterFilter={canEnterFilter}
          hasFilterItems={hasFilterItems}
          canRemoveActiveFilter={canRemoveActiveFilter}
          canClearActiveGroupFilters={canClearActiveGroupFilters}
        />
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

  // Each request to open search (or a change to it) re-seeds the fields while rendering.
  const request = { nonce, storeInitialQuery, storeScope, storeEnvironmentId, storeProjectPath, botsEnabled }
  const [seededFrom, setSeededFrom] = useState(request)
  if (!shallow(seededFrom, request)) {
    setSeededFrom(request)
    setQuery(storeInitialQuery)
    setScope(storeScope === 'bots' && !botsEnabled ? 'all' : storeScope)
    setEnvironmentId(storeEnvironmentId)
    setProjectPath(storeProjectPath)
  }

  const deferredQuery = useDeferredValue(query)
  const { environments, projects, currentProject } = useGlobalSearchCatalog(true)
  const effective = useMemo(
    () => resolveEffectiveFilters(deferredQuery, environmentId, projectPath, environments, projects),
    [deferredQuery, environmentId, projectPath, environments, projects],
  )
  const results = useGlobalSearch({
    open: true,
    query: effective.textQuery,
    scope,
    environmentId: effective.environmentId,
    projectPath: effective.projectPath,
    filterUnmatched: effective.filterUnmatched,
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
