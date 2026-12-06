import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  resolveEffectiveFilters,
  syncFlagInQuery,
  type EffectiveGlobalSearchFilters,
} from '@/lib/global-search/query-flags'
import {
  commitCompletionSuggestion,
  extractCommittedFlags,
  toggleEnvironmentSelection,
  toggleProjectSelection,
} from '@/lib/global-search/query-flag-commit'
import {
  buildCompletionSuggestions,
  detectCompletionContext,
  type CompletionContext,
  type CompletionSuggestion,
} from '@/lib/global-search/query-completion'
import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  GlobalSearchScope,
  ProjectFilterValue,
} from '@/lib/global-search/types'
import {
  buildFilterPopoverGroupEntries,
  findFirstEnabledFilterIndex,
  type FilterPopoverEntry,
  type FilterPopoverGroup,
} from './GlobalSearchFilterPopover'
import type { GlobalSearchFooterMode } from './GlobalSearchFooter'
import { dispatchInputBarKeyDown } from './input-bar-keydown'

function getCompletionIdentity(context: CompletionContext | null): string | null {
  if (!context) return null
  return `${context.kind}:${context.replaceStart}:${context.replaceEnd}:${context.prefix}`
}

export interface UseGlobalSearchCompletionParams {
  query: string
  onQueryChange: (next: string) => void
  scope: GlobalSearchScope
  environmentId: EnvironmentFilterValue
  onEnvironmentChange: (next: EnvironmentFilterValue) => void
  projectPath: ProjectFilterValue
  onProjectChange: (next: ProjectFilterValue) => void
  environments: GlobalSearchEnvironmentOption[]
  projects: GlobalSearchProjectOption[]
  currentProject: GlobalSearchProjectOption | null
  inputRef: React.RefObject<HTMLInputElement | null>
}

export interface UseGlobalSearchCompletionResult {
  effective: EffectiveGlobalSearchFilters
  completionContext: CompletionContext | null
  completionSuggestions: CompletionSuggestion[]
  completionIndex: number
  completionOpen: boolean
  showFilterControl: boolean
  filterOpen: boolean
  filterGroup: FilterPopoverGroup
  filterEntries: FilterPopoverEntry[]
  filterActiveIndex: number
  activeEnvCount: number
  activeProjectCount: number
  footerMode: GlobalSearchFooterMode
  canEnterFilter: boolean
  hasFilterItems: boolean
  canRemoveActiveFilter: boolean
  canClearActiveGroupFilters: boolean
  setCompletionIndex: React.Dispatch<React.SetStateAction<number>>
  setCursorPos: (pos: number) => void
  setFilterGroup: (group: FilterPopoverGroup) => void
  setFilterActiveIndex: React.Dispatch<React.SetStateAction<number>>
  toggleFilterOpen: () => void
  closeFilter: () => void
  dismissCompletion: () => void
  handleQueryInputChange: (nextValue: string, selectionStart: number | null) => void
  handleClearQuery: () => void
  handleAcceptCompletion: (suggestion: CompletionSuggestion) => void
  handleToggleFilterEntry: (entry: FilterPopoverEntry) => void
  handleClearActiveGroupFilters: () => void
  handleInputBarKeyDown: (event: React.KeyboardEvent) => boolean
}

export function useGlobalSearchCompletion({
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
}: UseGlobalSearchCompletionParams): UseGlobalSearchCompletionResult {
  const [cursorPos, setCursorPos] = useState(query.length)
  const [completionIndex, setCompletionIndex] = useState(0)
  const [dismissedCompletionKey, setDismissedCompletionKey] = useState<string | null>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const [filterGroup, setFilterGroupState] = useState<FilterPopoverGroup>('selected')
  const [filterActiveIndex, setFilterActiveIndex] = useState(0)
  const latestQueryRef = useRef(query)
  // A query that arrives from outside (not through `dispatchQuery`) puts the cursor
  // at its end; adopted while rendering.
  const [lastDispatchedQuery, setLastDispatchedQuery] = useState(query)
  if (query !== lastDispatchedQuery) {
    setLastDispatchedQuery(query)
    if (cursorPos !== query.length) {
      setCursorPos(query.length)
    }
  } else if (cursorPos > query.length) {
    setCursorPos(query.length)
  }
  // Callbacks read the newest query, which `dispatchQuery` also sets ahead of the render.
  useLayoutEffect(() => {
    latestQueryRef.current = query
  })

  const effective = useMemo(
    () => resolveEffectiveFilters(query, environmentId, projectPath, environments, projects),
    [query, environmentId, projectPath, environments, projects],
  )

  const filterEntries = useMemo(
    () => buildFilterPopoverGroupEntries(
      filterGroup,
      environments,
      projects,
      currentProject,
      effective.environmentId,
      effective.projectPath,
    ),
    [filterGroup, environments, projects, currentProject, effective.environmentId, effective.projectPath],
  )

  const showLocationFilters = scope === 'all' || scope === 'sessions' || scope === 'files'
  const showFilterControl = showLocationFilters && (environments.length > 0 || projects.length > 0)

  const completionContext = useMemo(
    () => detectCompletionContext(query, cursorPos, effective.parsed),
    [query, cursorPos, effective.parsed],
  )
  const completionIdentity = getCompletionIdentity(completionContext)
  const completionSuggestions = useMemo(
    () => (
      !filterOpen && completionContext && completionIdentity !== dismissedCompletionKey
        ? buildCompletionSuggestions(
            completionContext,
            environments,
            projects,
            effective.environmentId,
            environmentId,
            projectPath,
          )
        : []
    ),
    [
      filterOpen,
      completionContext,
      completionIdentity,
      dismissedCompletionKey,
      environments,
      projects,
      effective.environmentId,
      environmentId,
      projectPath,
    ],
  )
  const completionOpen = Boolean(completionContext && completionSuggestions.length > 0)

  // Adopted while rendering: a new completion starts at its first suggestion, the
  // filter popover closes when its control goes away, and its active entry stays
  // on an enabled one.
  const [completionFor, setCompletionFor] = useState({ completionIdentity, count: completionSuggestions.length })
  if (completionFor.completionIdentity !== completionIdentity || completionFor.count !== completionSuggestions.length) {
    setCompletionFor({ completionIdentity, count: completionSuggestions.length })
    setCompletionIndex(0)
  }

  if (!showFilterControl && filterOpen) {
    setFilterOpen(false)
  }

  if (filterOpen) {
    const activeIndex = filterEntries.length === 0
      ? -1
      : filterActiveIndex < 0 || filterActiveIndex >= filterEntries.length || filterEntries[filterActiveIndex]?.disabled
        ? findFirstEnabledFilterIndex(filterEntries)
        : filterActiveIndex
    if (activeIndex !== filterActiveIndex) setFilterActiveIndex(activeIndex)
  }

  const dispatchQuery = useCallback((nextValue: string, nextCursor: number) => {
    latestQueryRef.current = nextValue
    setLastDispatchedQuery(nextValue)
    onQueryChange(nextValue)
    setCursorPos(nextCursor)
  }, [onQueryChange])

  const dismissCompletion = useCallback(() => {
    setDismissedCompletionKey(completionIdentity)
  }, [completionIdentity])

  const closeFilter = useCallback(() => {
    setFilterOpen(false)
  }, [])

  const setFilterGroup = useCallback((nextGroup: FilterPopoverGroup) => {
    setFilterGroupState(nextGroup)
    const nextEntries = buildFilterPopoverGroupEntries(
      nextGroup,
      environments,
      projects,
      currentProject,
      effective.environmentId,
      effective.projectPath,
    )
    setFilterActiveIndex(findFirstEnabledFilterIndex(nextEntries))
  }, [environments, projects, currentProject, effective.environmentId, effective.projectPath])

  const openFilterPopover = useCallback(() => {
    if (!showFilterControl) return
    setFilterGroupState('selected')
    const selectedEntries = buildFilterPopoverGroupEntries(
      'selected',
      environments,
      projects,
      currentProject,
      effective.environmentId,
      effective.projectPath,
    )
    setFilterActiveIndex(findFirstEnabledFilterIndex(selectedEntries))
    setFilterOpen(true)
  }, [showFilterControl, environments, projects, currentProject, effective.environmentId, effective.projectPath])

  const toggleFilterOpen = useCallback(() => {
    if (!showFilterControl) return
    if (filterOpen) {
      setFilterOpen(false)
    } else {
      openFilterPopover()
    }
    inputRef.current?.focus()
  }, [showFilterControl, filterOpen, openFilterPopover, inputRef])

  const applyEnvironmentUpdate = useCallback((next: EnvironmentFilterValue) => {
    const currentQuery = latestQueryRef.current
    const labels = next === 'all'
      ? []
      : next.map((id) => environments.find((e) => e.connectionId === id)?.label ?? id)
    const synced = syncFlagInQuery(currentQuery, 'env', labels)
    if (synced !== currentQuery) {
      onEnvironmentChange('all')
      dispatchQuery(synced, synced.length)
      return
    }
    onEnvironmentChange(next)
  }, [onEnvironmentChange, environments, dispatchQuery])

  const applyProjectUpdate = useCallback((next: ProjectFilterValue) => {
    const currentQuery = latestQueryRef.current
    const names = Array.isArray(next)
      ? next.map((key) => projects.find((p) => p.pathKey === key)?.name ?? key)
      : []
    const synced = syncFlagInQuery(currentQuery, 'project', names)
    if (synced !== currentQuery) {
      onProjectChange(Array.isArray(next) ? 'default' : next)
      dispatchQuery(synced, synced.length)
      return
    }
    onProjectChange(next)
  }, [onProjectChange, projects, dispatchQuery])

  const handleToggleFilterEntry = useCallback((entry: FilterPopoverEntry) => {
    if (entry.disabled) return
    if (entry.kind === 'env') {
      const { nextEnvironmentId, nextProjectPath } = toggleEnvironmentSelection(
        entry.env.connectionId,
        effective.environmentId,
        effective.projectPath,
        projects,
        currentProject,
      )
      applyEnvironmentUpdate(nextEnvironmentId)
      if (nextProjectPath !== effective.projectPath) {
        applyProjectUpdate(nextProjectPath)
      }
      return
    }
    const nextProjectPath = toggleProjectSelection(
      entry.project.pathKey,
      effective.projectPath,
      currentProject,
    )
    applyProjectUpdate(nextProjectPath)
  }, [effective.environmentId, effective.projectPath, projects, currentProject, applyEnvironmentUpdate, applyProjectUpdate])

  const handleClearActiveGroupFilters = useCallback(() => {
    if (filterGroup === 'environments') {
      applyEnvironmentUpdate('all')
      return
    }
    if (filterGroup === 'projects') {
      applyProjectUpdate('default')
      return
    }
    applyEnvironmentUpdate('all')
    applyProjectUpdate('default')
  }, [filterGroup, applyEnvironmentUpdate, applyProjectUpdate])

  const handleQueryInputChange = useCallback((nextValue: string, selectionStart: number | null) => {
    const nextPos = selectionStart ?? nextValue.length
    setFilterOpen(false)
    setDismissedCompletionKey(null)
    const committed = extractCommittedFlags(
      nextValue,
      nextPos,
      environmentId,
      projectPath,
      environments,
      projects,
    )
    if (committed.committed) {
      if (committed.nextEnvironmentId !== environmentId) {
        onEnvironmentChange(committed.nextEnvironmentId)
      }
      if (committed.nextProjectPath !== projectPath) {
        onProjectChange(committed.nextProjectPath)
      }
      dispatchQuery(committed.nextQuery, committed.nextCursor)
      requestAnimationFrame(() => {
        const input = inputRef.current
        if (!input) return
        input.setSelectionRange(committed.nextCursor, committed.nextCursor)
      })
      return
    }
    dispatchQuery(nextValue, nextPos)
  }, [environmentId, projectPath, environments, projects, onEnvironmentChange, onProjectChange, dispatchQuery, inputRef])

  const handleClearQuery = useCallback(() => {
    dispatchQuery('', 0)
    setDismissedCompletionKey(null)
    setFilterOpen(false)
  }, [dispatchQuery])

  const handleAcceptCompletion = useCallback((suggestion: CompletionSuggestion) => {
    if (!completionContext) return
    const result = commitCompletionSuggestion(
      latestQueryRef.current,
      completionContext,
      suggestion,
      environmentId,
      projectPath,
      environments,
      projects,
    )
    if (result.committed) {
      if (result.nextEnvironmentId !== environmentId) {
        onEnvironmentChange(result.nextEnvironmentId)
      }
      if (result.nextProjectPath !== projectPath) {
        onProjectChange(result.nextProjectPath)
      }
    }
    dispatchQuery(result.nextQuery, result.nextCursor)
    setDismissedCompletionKey(null)
    requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      input.setSelectionRange(result.nextCursor, result.nextCursor)
    })
  }, [
    completionContext,
    environmentId,
    projectPath,
    environments,
    projects,
    onEnvironmentChange,
    onProjectChange,
    dispatchQuery,
    inputRef,
  ])

  const activeEnvCount = effective.environmentId === 'all' ? 0 : effective.environmentId.length
  const activeProjectCount = Array.isArray(effective.projectPath)
    ? effective.projectPath.length
    : effective.projectPath === 'current'
      ? 1
      : 0
  const activeGroupSelectedCount = filterGroup === 'environments'
    ? activeEnvCount
    : filterGroup === 'projects'
      ? activeProjectCount
      : activeEnvCount + activeProjectCount
  const canClearActiveGroupFilters = filterOpen && activeGroupSelectedCount > 0

  const handleInputBarKeyDown = useCallback((event: React.KeyboardEvent): boolean => (
    dispatchInputBarKeyDown(event, {
      completionOpen,
      completionSuggestions,
      completionIndex,
      filterOpen,
      filterGroup,
      filterEntries,
      filterActiveIndex,
      canClearActiveGroup: activeGroupSelectedCount > 0,
      showFilterControl,
      queryLength: query.length,
      cursorPos,
      inputRef,
      setCompletionIndex,
      handleAcceptCompletion,
      dismissCompletion,
      setFilterGroup,
      setFilterActiveIndex,
      handleToggleFilterEntry,
      handleClearActiveGroupFilters,
      closeFilter,
      openFilterPopover,
    })
  ), [
    completionOpen,
    completionSuggestions,
    completionIndex,
    handleAcceptCompletion,
    dismissCompletion,
    filterOpen,
    filterGroup,
    setFilterGroup,
    filterEntries,
    filterActiveIndex,
    activeGroupSelectedCount,
    handleToggleFilterEntry,
    handleClearActiveGroupFilters,
    closeFilter,
    showFilterControl,
    inputRef,
    cursorPos,
    query.length,
    openFilterPopover,
  ])

  const footerMode: GlobalSearchFooterMode = completionOpen
    ? 'completion'
    : filterOpen
      ? 'filter'
      : 'search'
  const canEnterFilter = showFilterControl && !completionOpen && !filterOpen && cursorPos === query.length
  const hasFilterItems = filterEntries.some((entry) => !entry.disabled)
  const canRemoveActiveFilter = filterOpen && Boolean(filterEntries[filterActiveIndex]?.selected)

  return {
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
  }
}
