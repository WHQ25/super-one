import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLatestRef } from '../use-latest-ref'
import type { RelayClient } from '@superone/relay-client'
import { tokenizeSearchQuery } from '@superone/shared/search-match'
import {
  buildGlobalSearchGroups,
  countActiveFilters,
  createLruCache,
  meetsContentQueryThreshold,
  normalizeEnvironmentFilter,
  normalizeProjectFilter,
  resolveEffectiveFilters,
  resolveTargetFileProjects,
  resolveTargetSessionEnvs,
  searchMobileBots,
  searchMobileSettingsCatalog,
  stripInlineFlagsFromQuery,
  type EnvironmentFilterValue,
  type GlobalSearchBotInput,
  type GlobalSearchFileItem,
  type GlobalSearchInitialScope,
  type GlobalSearchResultGroup,
  type GlobalSearchScope,
  type GlobalSearchSessionContentItem,
  type GlobalSearchSessionTitleItem,
  type ProjectFilterValue,
} from '../global-search-state'
import { useMobileLocale } from '../i18n/context'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import {
  searchFilesAcrossProjects,
  searchSessionContentAcrossEnvs,
  searchSessionTitlesAcrossEnvs,
} from './global-search-data'

const TITLE_DEBOUNCE_LOCAL_MS = 70
const TITLE_DEBOUNCE_REMOTE_MS = 180
const FILE_DEBOUNCE_LOCAL_MS = 90
const FILE_DEBOUNCE_REMOTE_MS = 200
const CONTENT_DEBOUNCE_LOCAL_MS = 180
const CONTENT_DEBOUNCE_REMOTE_MS = 300

interface AsyncSlice<T> {
  items: T[]
  loading: boolean
}

export interface UseGlobalSearchOptions {
  client: RelayClient | null
  buckets?: readonly MobileEnvironmentBucket[]
  currentProjectKey?: string | null
  initialScope?: GlobalSearchInitialScope
  botsEnabled?: boolean
  bots?: readonly GlobalSearchBotInput[]
  open?: boolean
}

export interface GlobalSearchController {
  query: string
  setQuery: (next: string) => void
  textQuery: string
  scope: GlobalSearchScope
  setScope: (scope: GlobalSearchScope) => void
  environmentFilter: EnvironmentFilterValue
  projectFilter: ProjectFilterValue
  effectiveEnvironmentFilter: EnvironmentFilterValue
  effectiveProjectFilter: ProjectFilterValue
  filterUnmatched: boolean
  activeFilterCounts: { envCount: number; projectCount: number; total: number }
  buckets: readonly MobileEnvironmentBucket[]
  showEnvironment: boolean
  groups: GlobalSearchResultGroup[]
  totalCount: number
  anyLoading: boolean
  error: string
  highlightTerms: readonly string[]
  toggleEnvironment: (environmentId: string) => void
  toggleProject: (projectKey: string) => void
  clearEnvironmentFilter: () => void
  clearProjectFilter: () => void
  clearAllFilters: () => void
}

function resolveInitialEnvFilter(
  input: GlobalSearchInitialScope['environmentId'],
  buckets: readonly MobileEnvironmentBucket[],
): EnvironmentFilterValue {
  const normalized = normalizeEnvironmentFilter(input)
  if (normalized === 'all') return 'all'
  const mapped = normalized.map((id) => {
    const match = buckets.find((b) => b.environmentId === id || b.connectionId === id)
    return match ? match.environmentId : id
  })
  return normalizeEnvironmentFilter(mapped)
}

export function useGlobalSearch(options: UseGlobalSearchOptions): GlobalSearchController {
  const {
    client,
    buckets: providedBuckets,
    currentProjectKey = null,
    initialScope,
    botsEnabled = false,
    bots: botCatalog = [],
    open = true,
  } = options
  const { t } = useMobileLocale()

  const buckets = useMemo<readonly MobileEnvironmentBucket[]>(() => {
    if (providedBuckets && providedBuckets.length > 0) return providedBuckets
    if (!client) return []
    return [{
      connectionId: 'local',
      environmentId: client.environmentId ?? 'local',
      label: t('This Device'),
      kind: 'local',
      connection: 'connected',
      activePath: null,
      isLocalHost: true,
      projectsStatus: 'idle',
      projects: [],
    }]
  }, [providedBuckets, client, t])

  const [query, setQuery] = useState(() => initialScope?.query ?? '')
  const [scope, setScope] = useState<GlobalSearchScope>(() => initialScope?.scope ?? 'all')
  const [environmentFilter, setEnvironmentFilter] = useState<EnvironmentFilterValue>(() =>
    resolveInitialEnvFilter(initialScope?.environmentId, buckets),
  )
  const [projectFilter, setProjectFilter] = useState<ProjectFilterValue>(() =>
    normalizeProjectFilter(initialScope?.projectPath),
  )

  const [titleSlice, setTitleSlice] = useState<AsyncSlice<GlobalSearchSessionTitleItem>>({ items: [], loading: false })
  const [contentSlice, setContentSlice] = useState<AsyncSlice<GlobalSearchSessionContentItem>>({ items: [], loading: false })
  const [fileSlice, setFileSlice] = useState<AsyncSlice<GlobalSearchFileItem>>({ items: [], loading: false })
  const [error, setError] = useState('')

  const titleGenRef = useRef(0)
  const contentGenRef = useRef(0)
  const fileGenRef = useRef(0)

  const titleCacheRef = useRef(createLruCache<GlobalSearchSessionTitleItem[]>())
  const contentCacheRef = useRef(createLruCache<GlobalSearchSessionContentItem[]>())
  const fileCacheRef = useRef(createLruCache<GlobalSearchFileItem[]>())

  const [appliedInitialScope, setAppliedInitialScope] = useState(initialScope)
  if (appliedInitialScope !== initialScope) {
    setAppliedInitialScope(initialScope)
    if (initialScope?.scope) setScope(initialScope.scope)
    if (initialScope && initialScope.environmentId !== undefined) {
      setEnvironmentFilter(resolveInitialEnvFilter(initialScope.environmentId, buckets))
    }
    if (initialScope && initialScope.projectPath !== undefined) {
      setProjectFilter(normalizeProjectFilter(initialScope.projectPath))
    }
    if (initialScope && initialScope.query !== undefined) setQuery(initialScope.query)
  }
  if (!botsEnabled && scope === 'bots') setScope('all')

  useEffect(() => {
    if (open) return
    titleCacheRef.current.clear()
    contentCacheRef.current.clear()
    fileCacheRef.current.clear()
  }, [open])

  useEffect(() => () => {
    titleCacheRef.current.clear()
    contentCacheRef.current.clear()
    fileCacheRef.current.clear()
  }, [])

  const effective = useMemo(
    () => resolveEffectiveFilters(query, environmentFilter, projectFilter, buckets),
    [query, environmentFilter, projectFilter, buckets],
  )
  const textQuery = effective.textQuery.trim()
  const highlightTerms = useMemo(() => tokenizeSearchQuery(textQuery), [textQuery])

  const includeSessions = scope === 'all' || scope === 'sessions'
  const includeFiles = scope === 'all' || scope === 'files'
  const includeSettings = scope === 'all' || scope === 'settings'
  const includeBots = botsEnabled && (scope === 'all' || scope === 'bots')

  const targetSessionEnvs = useMemo(
    () => resolveTargetSessionEnvs(
      buckets,
      effective.environmentFilter,
      effective.projectFilter,
      currentProjectKey,
      effective.filterUnmatched,
    ),
    [buckets, effective.environmentFilter, effective.projectFilter, currentProjectKey, effective.filterUnmatched],
  )
  const targetSessionEnvsKey = useMemo(
    () => targetSessionEnvs.map(({ bucket, hostPaths }) => `${bucket.environmentId}:${hostPaths?.join(',') ?? '*'}`).join('|'),
    [targetSessionEnvs],
  )
  const targetSessionEnvsRef = useLatestRef(targetSessionEnvs)

  const targetFileProjects = useMemo(
    () => resolveTargetFileProjects(
      buckets,
      effective.environmentFilter,
      effective.projectFilter,
      currentProjectKey,
      effective.filterUnmatched,
    ),
    [buckets, effective.environmentFilter, effective.projectFilter, currentProjectKey, effective.filterUnmatched],
  )
  const targetFileProjectsKey = useMemo(
    () => targetFileProjects.map((p) => p.key).join('|'),
    [targetFileProjects],
  )
  const targetFileProjectsRef = useLatestRef(targetFileProjects)
  const bucketsRef = useLatestRef(buckets)

  useEffect(() => {
    const gen = ++titleGenRef.current
    const targets = targetSessionEnvsRef.current
    if (!open || !client || !includeSessions || !textQuery || targets.length === 0) {
      setTitleSlice((prev) => (prev.items.length === 0 && !prev.loading ? prev : { items: [], loading: false }))
      setError('')
      return
    }
    const cacheKey = `${scope}\0${targetSessionEnvsKey}\0${textQuery}`
    const cached = titleCacheRef.current.get(cacheKey)
    if (cached) {
      setTitleSlice({ items: cached, loading: false })
      setError('')
      return
    }
    setTitleSlice((prev) => (prev.loading ? prev : { ...prev, loading: true }))
    const hasRemote = targets.some((entry) => !entry.bucket.isLocalHost)
    const delay = hasRemote ? TITLE_DEBOUNCE_REMOTE_MS : TITLE_DEBOUNCE_LOCAL_MS
    const timer = setTimeout(() => {
      const limitPerEnv = scope === 'sessions' ? 24 : 12
      const maxResults = scope === 'sessions' ? 30 : 12
      void searchSessionTitlesAcrossEnvs(client, targets, textQuery, limitPerEnv, maxResults)
        .then(({ items, allFailedError }) => {
          if (gen !== titleGenRef.current) return
          if (allFailedError) {
            setTitleSlice({ items: [], loading: false })
            setError(allFailedError)
            return
          }
          titleCacheRef.current.set(cacheKey, items)
          setTitleSlice({ items, loading: false })
          setError('')
        })
        .catch((cause: unknown) => {
          if (gen !== titleGenRef.current) return
          setTitleSlice({ items: [], loading: false })
          setError(cause instanceof Error ? cause.message : 'Search failed')
        })
    }, delay)
    return () => {
      clearTimeout(timer)
      titleGenRef.current += 1
    }
  }, [open, client, includeSessions, textQuery, scope, targetSessionEnvsKey, targetSessionEnvsRef])

  useEffect(() => {
    const gen = ++contentGenRef.current
    const targets = targetSessionEnvsRef.current
    if (!open || !client || !includeSessions || !meetsContentQueryThreshold(textQuery) || targets.length === 0) {
      setContentSlice((prev) => (prev.items.length === 0 && !prev.loading ? prev : { items: [], loading: false }))
      return
    }
    const capable = targets.some((entry) => Boolean(entry.bucket.capabilities?.['session.archive']))
    if (!capable) {
      setContentSlice((prev) => (prev.items.length === 0 && !prev.loading ? prev : { items: [], loading: false }))
      return
    }
    const cacheKey = `${scope}\0${targetSessionEnvsKey}\0${textQuery}`
    const cached = contentCacheRef.current.get(cacheKey)
    if (cached) {
      setContentSlice({ items: cached, loading: false })
      return
    }
    setContentSlice((prev) => (prev.loading ? prev : { ...prev, loading: true }))
    const hasRemote = targets.some((entry) => !entry.bucket.isLocalHost)
    const delay = hasRemote ? CONTENT_DEBOUNCE_REMOTE_MS : CONTENT_DEBOUNCE_LOCAL_MS
    const timer = setTimeout(() => {
      const limitPerEnv = scope === 'sessions' ? 24 : 12
      const maxResults = scope === 'sessions' ? 24 : 10
      void searchSessionContentAcrossEnvs(client, targets, textQuery, limitPerEnv, maxResults)
        .then((items) => {
          if (gen !== contentGenRef.current) return
          contentCacheRef.current.set(cacheKey, items)
          setContentSlice({ items, loading: false })
        })
        .catch(() => {
          if (gen !== contentGenRef.current) return
          setContentSlice({ items: [], loading: false })
        })
    }, delay)
    return () => {
      clearTimeout(timer)
      contentGenRef.current += 1
    }
  }, [open, client, includeSessions, textQuery, scope, targetSessionEnvsKey, targetSessionEnvsRef])

  useEffect(() => {
    const gen = ++fileGenRef.current
    const projects = targetFileProjectsRef.current
    if (!open || !client || !includeFiles || !textQuery || projects.length === 0) {
      setFileSlice((prev) => (prev.items.length === 0 && !prev.loading ? prev : { items: [], loading: false }))
      return
    }
    const cacheKey = `${scope}\0${targetFileProjectsKey}\0${textQuery}`
    const cached = fileCacheRef.current.get(cacheKey)
    if (cached) {
      setFileSlice({ items: cached, loading: false })
      return
    }
    setFileSlice((prev) => (prev.loading ? prev : { ...prev, loading: true }))
    const hasRemote = projects.some((p) => !p.isLocalHost)
    const delay = hasRemote ? FILE_DEBOUNCE_REMOTE_MS : FILE_DEBOUNCE_LOCAL_MS
    const timer = setTimeout(() => {
      const limitPerProject = scope === 'files' ? 20 : 15
      const maxResults = scope === 'files' ? 40 : 12
      void searchFilesAcrossProjects(client, bucketsRef.current, projects, textQuery, limitPerProject, maxResults)
        .then((items) => {
          if (gen !== fileGenRef.current) return
          fileCacheRef.current.set(cacheKey, items)
          setFileSlice({ items, loading: false })
        })
        .catch(() => {
          if (gen !== fileGenRef.current) return
          setFileSlice({ items: [], loading: false })
        })
    }, delay)
    return () => {
      clearTimeout(timer)
      fileGenRef.current += 1
    }
  }, [open, client, includeFiles, textQuery, scope, targetFileProjectsKey, targetFileProjectsRef, bucketsRef])

  const settings = useMemo(() => {
    if (!open || !includeSettings || !textQuery) return []
    return searchMobileSettingsCatalog(textQuery, t, scope === 'settings' ? 20 : 6)
  }, [open, includeSettings, textQuery, t, scope])

  const bots = useMemo(() => {
    if (!open || !includeBots || !textQuery) return []
    return searchMobileBots(textQuery, botCatalog, scope === 'bots' ? 24 : 6)
  }, [open, includeBots, textQuery, botCatalog, scope])

  const groups = useMemo(
    () => (textQuery
      ? buildGlobalSearchGroups({
          scope,
          botsEnabled,
          sessionTitles: titleSlice.items,
          sessionContents: contentSlice.items,
          files: fileSlice.items,
          bots,
          settings,
          loadingSessions: titleSlice.loading,
          loadingSessionContent: contentSlice.loading,
          loadingFiles: fileSlice.loading,
        })
      : []),
    [textQuery, scope, botsEnabled, titleSlice, contentSlice, fileSlice, bots, settings],
  )

  const totalCount = useMemo(
    () => groups.reduce((acc, group) => acc + group.items.length, 0),
    [groups],
  )
  const anyLoading = titleSlice.loading || contentSlice.loading || fileSlice.loading

  const toggleEnvironment = useCallback((envId: string) => {
    setEnvironmentFilter((prev) => {
      const list = prev === 'all' ? [] : prev
      const exists = list.includes(envId)
      const next = exists ? list.filter((id) => id !== envId) : [...list, envId]
      return normalizeEnvironmentFilter(next)
    })
  }, [])

  const toggleProject = useCallback((projectKey: string) => {
    setProjectFilter((prev) => {
      const list = Array.isArray(prev)
        ? prev
        : prev === 'current' && currentProjectKey
          ? [currentProjectKey]
          : []
      const exists = list.includes(projectKey)
      const next = exists ? list.filter((k) => k !== projectKey) : [...list, projectKey]
      return normalizeProjectFilter(next)
    })
  }, [currentProjectKey])

  const clearEnvironmentFilter = useCallback(() => {
    setEnvironmentFilter('all')
    setQuery((prev) => stripInlineFlagsFromQuery(prev, 'env'))
  }, [])

  const clearProjectFilter = useCallback(() => {
    setProjectFilter('default')
    setQuery((prev) => stripInlineFlagsFromQuery(prev, 'project'))
  }, [])

  const clearAllFilters = useCallback(() => {
    setEnvironmentFilter('all')
    setProjectFilter('default')
    setQuery((prev) => stripInlineFlagsFromQuery(prev, 'all'))
  }, [])

  const activeFilterCounts = useMemo(
    () => countActiveFilters(effective.environmentFilter, effective.projectFilter, currentProjectKey),
    [effective.environmentFilter, effective.projectFilter, currentProjectKey],
  )

  return {
    query,
    setQuery,
    textQuery,
    scope,
    setScope,
    environmentFilter,
    projectFilter,
    effectiveEnvironmentFilter: effective.environmentFilter,
    effectiveProjectFilter: effective.projectFilter,
    filterUnmatched: effective.filterUnmatched,
    activeFilterCounts,
    buckets,
    showEnvironment: buckets.length > 1,
    groups,
    totalCount,
    anyLoading,
    error,
    highlightTerms,
    toggleEnvironment,
    toggleProject,
    clearEnvironmentFilter,
    clearProjectFilter,
    clearAllFilters,
  }
}
