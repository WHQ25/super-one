import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'

/** Unit tests set this to 0 so debounce does not pad every case by 100–1000ms. */
let testDelayMs: number | null = null

export function setAddProjectHookDelayForTests(ms: number | null): void {
  testDelayMs = ms
}
import { useTranslation } from 'react-i18next'
import { useAppStore } from '@/stores/app'
import { useBackgroundCloneStore } from '@/stores/background-clones'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import {
  buildGitHubCloneUrl,
  githubOwnerAvatarUrl,
  parseGitHubOwnerSearchQuery,
  parseGitHubRepoNameSearchQuery,
  parseGitHubRepoInput,
} from '@superone/shared/git-remote'
import { fuzzyMatch } from '@superone/shared/fuzzy-match'
import {
  appendBrowsePathSegment,
  ensureBrowseDirectoryPath,
  getBrowseDirectoryPath,
  getBrowseLeafPathSegment,
  getClonePreviewGhost,
  getPathInlineGhost,
  hasTrailingPathSeparator,
  isBrowseablePathQuery,
  joinBrowsePath,
  normalizeHomePrefixInput,
  trimTrailingPathSeparators,
} from '@superone/shared/path-browse'
import type { AddProjectListItem, AddProjectListSection } from './AddProjectList'
import {
  ADD_PROJECT_SOURCES,
  autoAdvanceFromSourceQuery,
  CREATE_ROW_KEY,
  describeDetectedSource,
  detectAddProjectSource,
  filterGithubHitsByPrefix,
  formatAddProjectError,
  githubRepoNameSearchDelay,
  longestPrefixCacheHits,
  resolveBrowsePath,
  resolveRepoInput,
  type AddProjectSource,
  type AddProjectStep,
} from '@superone/shared/add-project-flow'

export { CREATE_ROW_KEY }

export type GithubRepoHit = {
  owner: string
  name: string
  fullName: string
  description: string | null
  private: boolean
  stars: number | null
}

function githubRepoListItem(
  repo: GithubRepoHit,
  matchIndices: number[],
  privateLabel: string,
): AddProjectListItem {
  return {
    key: repo.fullName,
    icon: createElement('img', {
      src: githubOwnerAvatarUrl(repo.owner, 80),
      alt: '',
      className: 'size-full rounded-md object-cover',
      loading: 'lazy',
      referrerPolicy: 'no-referrer',
    }),
    label: repo.fullName,
    matchIndices,
    subtitle: repo.description ?? (repo.private ? privateLabel : undefined),
    stars: repo.stars,
    largeIcon: true,
  }
}

type DirEntry = { name: string; path: string; type: 'directory' }

interface UseAddProjectDialogInput {
  open: boolean
  connectionId: string
  onOpenChange: (open: boolean) => void
  onOpened: (project: { projectId: string; path: string; name: string }) => void
  /** Per-source row icons, supplied by the view so this stays JSX-free. */
  sourceIcons: Record<AddProjectSource, ReactNode>
  directoryIcon: ReactNode
  /** Icon for the "create missing directory" path candidate. */
  createDirectoryIcon: ReactNode
}

/**
 * All state for the add-project dialog: the step machine, the debounced
 * directory listing, and the actions each step commits.
 *
 * Kept apart from the view because a single input box means "what does the
 * current text mean" depends entirely on the step — that branching is the part
 * worth reading (and testing) on its own.
 */
function isProjectPathRegistered(
  path: string,
  connectionId: string,
  recentFolders: { path: string }[],
  environments: { connectionId: string; checkouts: { hostPath: string }[] }[],
): boolean {
  const target = trimTrailingPathSeparators(path)
  if (!target) return false
  if (connectionId === 'local') {
    return recentFolders.some((folder) => trimTrailingPathSeparators(folder.path) === target)
  }
  const bucket = environments.find((item) => item.connectionId === connectionId)
  return bucket
    ? bucket.checkouts.some((checkout) => trimTrailingPathSeparators(checkout.hostPath) === target)
    : false
}

export function useAddProjectDialog(input: UseAddProjectDialogInput) {
  const { open, connectionId, onOpenChange, onOpened } = input
  const { t } = useTranslation()
  const isLocal = connectionId === 'local'
  // Both local and remote accept shell-style `~/`; the node expands `~` to its own home.
  const initialPath = '~/'

  const [step, setStep] = useState<AddProjectStep>({ kind: 'source' })
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [entries, setEntries] = useState<DirEntry[]>([])
  const [listedPath, setListedPath] = useState('')
  const [browseError, setBrowseError] = useState<string | null>(null)
  const [browseLoading, setBrowseLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [activeCloneId, setActiveCloneId] = useState<string | null>(null)
  const cloneProgress = useBackgroundCloneStore((s) =>
    activeCloneId ? (s.tasks.find((task) => task.cloneId === activeCloneId)?.progress ?? null) : null,
  )
  const [submitError, setSubmitError] = useState('')
  const [destinationInspectStatus, setDestinationInspectStatus] = useState<
    'available' | 'same-origin' | 'same-origin-registered' | 'same-origin-unregistered' | 'conflict'
  >('available')
  const recentFolders = useAppStore((s) => s.recentFolders)
  const environments = useMultiHostSidebarStore((s) => s.environments)
  const [githubRepos, setGithubRepos] = useState<GithubRepoHit[]>([])
  const [githubQueryHits, setGithubQueryHits] = useState<GithubRepoHit[]>([])
  const [githubSearchOwner, setGithubSearchOwner] = useState('')
  const [githubLoading, setGithubLoading] = useState(false)
  const [githubQueryLoading, setGithubQueryLoading] = useState(false)
  const [githubLoadingMore, setGithubLoadingMore] = useState(false)
  const [githubHasMore, setGithubHasMore] = useState(false)
  const [githubError, setGithubError] = useState<string | null>(null)
  /** True when listing my repos failed because `gh` is missing / logged out. */
  const [githubUnavailable, setGithubUnavailable] = useState(false)
  /** Saved default parent dir for this connection (destination step prefill). */
  const [defaultClonePath, setDefaultClonePath] = useState<string | null>(null)
  /** When true, a successful clone into a non-default path saves it as defaultClonePath. */
  const [saveAsDefault, setSaveAsDefault] = useState(false)
  /** Destination checkbox: default on — most clones only need the tip commit. */
  const [shallowClone, setShallowClone] = useState(true)
  // Ref tracks the same value so continueWithRepo sees a load that finished
  // after the last render without waiting for another commit.
  const defaultClonePathRef = useRef<string | null>(null)
  const requestIdRef = useRef(0)
  const inspectRequestIdRef = useRef(0)
  const githubRequestIdRef = useRef(0)
  const githubQueryRequestIdRef = useRef(0)
  // Lookups by owner / name query; filled when a search answers, read while rendering.
  const [githubCache] = useState(() => new Map<string, GithubRepoHit[]>())
  const [githubQueryCache] = useState(() => new Map<string, GithubRepoHit[]>())
  const githubQueryLastSentAtRef = useRef(0)
  const githubMyPageRef = useRef(0)
  const githubLoadingMoreRef = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const isPathStep = step.kind === 'browse' || step.kind === 'destination'
  const isGithubRepoStep = step.kind === 'repo' && step.source === 'github'

  // Each open starts from the source picker in the same render.
  const [wasOpen, setWasOpen] = useState(false)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setStep({ kind: 'source' })
      setQuery('')
      setSelectedIndex(0)
      setEntries([])
      setListedPath('')
      setBrowseError(null)
      setSubmitError('')
      setDestinationInspectStatus('available')
      setBusy(false)
      setActiveCloneId(null)
      setGithubRepos([])
      setGithubQueryHits([])
      setGithubSearchOwner('')
      setGithubLoading(false)
      setGithubQueryLoading(false)
      setGithubLoadingMore(false)
      setGithubHasMore(false)
      setGithubError(null)
      setGithubUnavailable(false)
      setSaveAsDefault(false)
      setShallowClone(true)
    }
  }

  useEffect(() => {
    if (!open) return
    githubMyPageRef.current = 0
    githubLoadingMoreRef.current = false
    // Focus after paint so Tab completes the path instead of moving focus.
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open])

  // Load the per-connection default clone parent for the destination step.
  const [clonePathFor, setClonePathFor] = useState<{ open: boolean; connectionId: string } | null>(null)
  if (!clonePathFor || clonePathFor.open !== open || clonePathFor.connectionId !== connectionId) {
    setClonePathFor({ open, connectionId })
    if (open) setDefaultClonePath(null)
  }
  useEffect(() => {
    if (!open) return
    let cancelled = false
    defaultClonePathRef.current = null
    void window.app.getAppSettings().then((settings) => {
      if (cancelled) return
      const path = settings.defaultClonePaths?.[connectionId]
      const next = typeof path === 'string' && path.trim() ? path.trim() : null
      defaultClonePathRef.current = next
      setDefaultClonePath(next)
    })
    return () => {
      cancelled = true
    }
  }, [open, connectionId])

  const browseDir = useMemo(
    () => (isPathStep ? getBrowseDirectoryPath(query) : ''),
    [isPathStep, query],
  )
  const leafPartial = useMemo(
    () => (isPathStep ? getBrowseLeafPathSegment(query) : ''),
    [isPathStep, query],
  )

  // Directory listing for the two path steps, debounced like MentionPopup.
  const pathToList = browseDir || query
  const listable = isBrowseablePathQuery(pathToList)
  const [listingFor, setListingFor] = useState<{
    open: boolean
    isPathStep: boolean
    connectionId: string
    browseDir: string
    query: string
  } | null>(null)
  if (
    !listingFor
    || listingFor.open !== open
    || listingFor.isPathStep !== isPathStep
    || listingFor.connectionId !== connectionId
    || listingFor.browseDir !== browseDir
    || listingFor.query !== query
  ) {
    setListingFor({ open, isPathStep, connectionId, browseDir, query })
    if (open && isPathStep) {
      if (!listable) {
        setEntries([])
        setListedPath('')
      } else {
        setBrowseLoading(true)
      }
      setBrowseError(null)
    }
  }
  useEffect(() => {
    if (!open || !isPathStep || !listable) return
    const requestId = ++requestIdRef.current

    const timer = window.setTimeout(() => {
      void window.environment
        .browsePath(connectionId, pathToList)
        .then((res) => {
          if (requestId !== requestIdRef.current) return
          setListedPath(res.path)
          setEntries(res.entries)
        })
        .catch((err) => {
          if (requestId !== requestIdRef.current) return
          setEntries([])
          setListedPath('')
          setBrowseError(err instanceof Error ? err.message : String(err))
        })
        .finally(() => {
          if (requestId === requestIdRef.current) setBrowseLoading(false)
        })
    }, testDelayMs ?? 100)

    return () => window.clearTimeout(timer)
  }, [open, isPathStep, connectionId, browseDir, query, pathToList, listable])

  const githubSearch = useMemo(
    () => (isGithubRepoStep ? parseGitHubOwnerSearchQuery(query) : null),
    [isGithubRepoStep, query],
  )

  /** Full GitHub URL / ssh remote — skip list, show resolved preview (old path). */
  const githubUrlQuery = useMemo(() => {
    if (!isGithubRepoStep) return false
    const value = query.trim()
    if (!value) return false
    return (
      /^(?:https?:\/\/|ssh:\/\/|git@|git:\/\/)/i.test(value) ||
      /^(?:www\.)?github\.com[/:]/i.test(value)
    )
  }, [isGithubRepoStep, query])

  /**
   * Default GitHub view: authenticated viewer's repos via `gh`.
   * Yields to owner/` search and paste-URL resolution (the "old path").
   */
  const isGithubMyReposMode =
    isGithubRepoStep && !githubSearch && !githubUrlQuery

  /** Free-text name query shown alongside "your repos" (not owner/ or URL). */
  const githubNameQuery = useMemo(
    () => (isGithubMyReposMode ? parseGitHubRepoNameSearchQuery(query) : null),
    [isGithubMyReposMode, query],
  )

  // Owner search: load that owner's repos once `owner/` is typed (cached).
  const githubOwner = githubSearch?.owner ?? null
  // Decided with the state updates below, so the effect fetches exactly when they showed loading.
  const [ownerSearch, setOwnerSearch] = useState<{
    open: boolean
    isGithubRepoStep: boolean
    owner: string | null
    fetch: boolean
  } | null>(null)
  if (
    !ownerSearch
    || ownerSearch.open !== open
    || ownerSearch.isGithubRepoStep !== isGithubRepoStep
    || ownerSearch.owner !== githubOwner
  ) {
    let fetch = false
    if (!open || !isGithubRepoStep) {
      setGithubRepos([])
      setGithubQueryHits([])
      setGithubSearchOwner('')
      setGithubLoading(false)
      setGithubQueryLoading(false)
      setGithubLoadingMore(false)
      setGithubHasMore(false)
      setGithubError(null)
      setGithubUnavailable(false)
    } else if (githubOwner) {
      const cached = githubCache.get(githubOwner.toLowerCase())
      if (cached) {
        setGithubRepos(cached)
        setGithubLoading(false)
      } else {
        setGithubLoading(true)
        fetch = true
      }
      setGithubSearchOwner(githubOwner)
      setGithubLoadingMore(false)
      setGithubHasMore(false)
      setGithubError(null)
      setGithubUnavailable(false)
    }
    setOwnerSearch({ open, isGithubRepoStep, owner: githubOwner, fetch })
  }
  const fetchOwner = ownerSearch?.fetch && githubOwner ? githubOwner : null

  useEffect(() => {
    if (!fetchOwner) return
    const owner = fetchOwner
    const requestId = ++githubRequestIdRef.current

    const timer = window.setTimeout(() => {
      void window.app
        .searchGithubRepos(owner)
        .then((rows) => {
          if (requestId !== githubRequestIdRef.current) return
          const hits = rows ?? []
          githubCache.set(owner.toLowerCase(), hits)
          setGithubRepos(hits)
        })
        .catch((err) => {
          if (requestId !== githubRequestIdRef.current) return
          setGithubRepos([])
          setGithubError(err instanceof Error ? err.message : String(err))
        })
        .finally(() => {
          if (requestId === githubRequestIdRef.current) setGithubLoading(false)
        })
    }, testDelayMs ?? 200)

    return () => window.clearTimeout(timer)
  }, [fetchOwner, githubCache])

  // URL paste: drop any list so the resolved-repo preview can take over.
  const [urlQueryFor, setUrlQueryFor] = useState<{ open: boolean; isGithubRepoStep: boolean; githubUrlQuery: boolean } | null>(null)
  if (
    !urlQueryFor
    || urlQueryFor.open !== open
    || urlQueryFor.isGithubRepoStep !== isGithubRepoStep
    || urlQueryFor.githubUrlQuery !== githubUrlQuery
  ) {
    setUrlQueryFor({ open, isGithubRepoStep, githubUrlQuery })
    if (open && isGithubRepoStep && githubUrlQuery) {
      setGithubRepos([])
      setGithubQueryHits([])
      setGithubSearchOwner('')
      setGithubLoading(false)
      setGithubQueryLoading(false)
      setGithubLoadingMore(false)
      setGithubHasMore(false)
      setGithubError(null)
      setGithubUnavailable(false)
    }
  }

  // My repos (gh): first page when entering the GitHub step without owner/ or URL.
  const [myReposFor, setMyReposFor] = useState<{ open: boolean; isGithubMyReposMode: boolean } | null>(null)
  if (!myReposFor || myReposFor.open !== open || myReposFor.isGithubMyReposMode !== isGithubMyReposMode) {
    setMyReposFor({ open, isGithubMyReposMode })
    if (open && isGithubMyReposMode) {
      setGithubSearchOwner('')
      setGithubLoading(true)
      setGithubLoadingMore(false)
      setGithubError(null)
      setGithubUnavailable(false)
      setGithubHasMore(false)
    }
  }
  useEffect(() => {
    if (!open || !isGithubMyReposMode) return

    const requestId = ++githubRequestIdRef.current
    githubMyPageRef.current = 0
    githubLoadingMoreRef.current = false

    void window.app
      .listMyGithubRepos(1, 20)
      .then((page) => {
        if (requestId !== githubRequestIdRef.current) return
        setGithubRepos(page.repos)
        setGithubHasMore(page.hasMore)
        setGithubUnavailable(page.unavailable)
        githubMyPageRef.current = 1
      })
      .catch((err) => {
        if (requestId !== githubRequestIdRef.current) return
        setGithubRepos([])
        setGithubHasMore(false)
        setGithubUnavailable(true)
        setGithubError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (requestId === githubRequestIdRef.current) setGithubLoading(false)
      })
  }, [open, isGithubMyReposMode])

  // Name search: GitHub Search API alongside the local "your repos" filter.
  // Decided with the state updates below, so the effect queries exactly when they showed loading.
  const [nameSearch, setNameSearch] = useState<{
    open: boolean
    isGithubMyReposMode: boolean
    githubNameQuery: string | null
    fetch: boolean
  } | null>(null)
  if (
    !nameSearch
    || nameSearch.open !== open
    || nameSearch.isGithubMyReposMode !== isGithubMyReposMode
    || nameSearch.githubNameQuery !== githubNameQuery
  ) {
    let fetch = false
    if (!open || !isGithubMyReposMode || !githubNameQuery) {
      setGithubQueryHits((prev) => (prev.length === 0 ? prev : []))
      setGithubQueryLoading(false)
    } else {
      const cacheKey = githubNameQuery.toLowerCase()
      const cached = githubQueryCache.get(cacheKey)
      if (cached) {
        setGithubQueryHits(cached)
        setGithubQueryLoading(false)
      } else {
        const prefixHits = longestPrefixCacheHits(githubQueryCache, cacheKey)
        setGithubQueryHits(prefixHits ? filterGithubHitsByPrefix(prefixHits, cacheKey) : [])
        setGithubQueryLoading(true)
        fetch = true
      }
    }
    setNameSearch({ open, isGithubMyReposMode, githubNameQuery, fetch })
  }
  const fetchNameQuery = nameSearch?.fetch && githubNameQuery ? githubNameQuery : null

  useEffect(() => {
    if (!fetchNameQuery) return
    const githubNameQuery = fetchNameQuery
    const cacheKey = githubNameQuery.toLowerCase()
    const requestId = ++githubQueryRequestIdRef.current

    const delay = testDelayMs ?? githubRepoNameSearchDelay(Date.now(), githubQueryLastSentAtRef.current)
    const timer = window.setTimeout(() => {
      githubQueryLastSentAtRef.current = Date.now()
      void window.app
        .queryGithubRepos(githubNameQuery)
        .then((rows) => {
          if (requestId !== githubQueryRequestIdRef.current) return
          const hits = rows ?? []
          githubQueryCache.set(cacheKey, hits)
          setGithubQueryHits(hits)
        })
        .catch(() => {
          if (requestId !== githubQueryRequestIdRef.current) return
          setGithubQueryHits([])
        })
        .finally(() => {
          if (requestId === githubQueryRequestIdRef.current) setGithubQueryLoading(false)
        })
    }, delay)

    return () => window.clearTimeout(timer)
  }, [fetchNameQuery, githubQueryCache])

  /** Infinite scroll: next page of the authenticated user's repos. */
  const loadMoreGithubRepos = useCallback(() => {
    if (!isGithubMyReposMode) return
    if (!githubHasMore || githubLoading || githubLoadingMoreRef.current) return
    githubLoadingMoreRef.current = true
    setGithubLoadingMore(true)
    const nextPage = githubMyPageRef.current + 1
    const requestId = githubRequestIdRef.current
    void window.app
      .listMyGithubRepos(nextPage, 20)
      .then((page) => {
        if (requestId !== githubRequestIdRef.current) return
        setGithubRepos((prev) => {
          const seen = new Set(prev.map((r) => r.fullName.toLowerCase()))
          const appended = page.repos.filter((r) => !seen.has(r.fullName.toLowerCase()))
          return [...prev, ...appended]
        })
        setGithubHasMore(page.hasMore)
        githubMyPageRef.current = nextPage
      })
      .catch(() => {
        if (requestId !== githubRequestIdRef.current) return
        setGithubHasMore(false)
      })
      .finally(() => {
        githubLoadingMoreRef.current = false
        if (requestId === githubRequestIdRef.current) setGithubLoadingMore(false)
      })
  }, [isGithubMyReposMode, githubHasMore, githubLoading])

  /** What the typed text looks like, so the picker can pre-select its source. */
  const detectedSource = useMemo(
    () => (step.kind === 'source' ? detectAddProjectSource(query) : null),
    [step.kind, query],
  )

  const sourceItems: AddProjectListItem[] = useMemo(() => {
    const rows = ADD_PROJECT_SOURCES.map((source) => ({
      source,
      label: t(`sidebar.addProject.sources.${source}.label`),
      hint: t(`sidebar.addProject.sources.${source}.hint`),
    }))

    const toItem = (
      entry: (typeof rows)[number],
      matchIndices: number[] = [],
      subtitle = entry.hint,
    ): AddProjectListItem => ({
      key: entry.source,
      icon: input.sourceIcons[entry.source],
      label: entry.label,
      matchIndices,
      prominent: true,
      subtitle,
    })

    // Recognised path content: put Local first with the others still reachable.
    if (detectedSource) {
      return rows
        .sort((a, b) => Number(b.source === detectedSource) - Number(a.source === detectedSource))
        .map((entry) =>
          toItem(
            entry,
            [],
            entry.source === detectedSource
              ? (describeDetectedSource(entry.source, query) ?? entry.hint)
              : entry.hint,
          ),
        )
    }

    const filter = query.trim().toLowerCase()
    // Path/repo/url-shaped text is content for a later step, not a source-label
    // search — keep every source visible so the user can still click GitHub/URL.
    const looksLikeContent =
      !filter ||
      filter.includes('/') ||
      filter.includes('\\') ||
      filter.includes(':') ||
      filter.includes('@') ||
      filter.startsWith('~') ||
      filter.startsWith('.')

    if (looksLikeContent) {
      return rows.map((entry) => toItem(entry))
    }

    return rows
      .map((entry) => ({ entry, match: fuzzyMatch(filter, entry.label) }))
      .filter(({ match }) => match.match)
      .sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0))
      .map(({ entry, match }) => toItem(entry, match?.indices ?? []))
  }, [query, detectedSource, t, input.sourceIcons])

  const pathCandidates = useMemo(() => {
    if (!isPathStep) return []
    if (!leafPartial) return entries.map((entry) => ({ entry, matchIndices: [] as number[] }))
    return entries
      .map((entry) => {
        const r = fuzzyMatch(leafPartial.toLowerCase(), entry.name)
        return { entry, matchIndices: r.indices, score: r.score, matched: r.match }
      })
      .filter((c) => c.matched)
      .sort((a, b) => b.score - a.score)
      .map(({ entry, matchIndices }) => ({ entry, matchIndices }))
  }, [isPathStep, entries, leafPartial])

  const resolved = useMemo(
    () => resolveBrowsePath({ query, listedPath, entries }),
    [query, listedPath, entries],
  )
  const repoResolved = useMemo(
    () => (step.kind === 'repo' ? resolveRepoInput(step.source, query) : null),
    [step, query],
  )
  /**
   * Path that will be mkdir'd on submit. Null while listing (existence unknown)
   * or when the resolved directory already exists. Surfaced as its own list
   * group on path steps (and under clone preview on destination).
   */
  const willCreatePath =
    isPathStep && !browseLoading && resolved.path.length > 0 && !resolved.exists
      ? resolved.path
      : null
  const clonePreviewPath =
    step.kind === 'destination' && resolved.path ? joinBrowsePath(resolved.path, step.repoName) : ''

  // Nothing to inspect (or no bridge to ask) reads as available in the same render.
  const resolvedPath = resolved.path
  const [inspectFor, setInspectFor] = useState<{
    open: boolean
    step: AddProjectStep
    resolvedPath: string
    busy: boolean
    connectionId: string
  } | null>(null)
  if (
    !inspectFor
    || inspectFor.open !== open
    || inspectFor.step !== step
    || inspectFor.resolvedPath !== resolvedPath
    || inspectFor.busy !== busy
    || inspectFor.connectionId !== connectionId
  ) {
    setInspectFor({ open, step, resolvedPath, busy, connectionId })
    if (!open || step.kind !== 'destination' || !resolvedPath) {
      setDestinationInspectStatus('available')
    } else if (!busy && !window.environment.inspectCloneDestination) {
      setDestinationInspectStatus('available')
    }
  }

  useEffect(() => {
    if (!open || step.kind !== 'destination' || !resolvedPath || busy) return
    const inspect = window.environment.inspectCloneDestination
    if (!inspect) return
    const requestId = ++inspectRequestIdRef.current
    const timer = window.setTimeout(() => {
      void inspect(connectionId, {
        remoteUrl: step.remoteUrl,
        parentPath: resolvedPath,
        directoryName: step.repoName,
      })
        .then((status) => {
          if (requestId === inspectRequestIdRef.current) {
            setDestinationInspectStatus(status)
          }
        })
        .catch(() => {
          if (requestId === inspectRequestIdRef.current) {
            setDestinationInspectStatus('available')
          }
        })
    }, testDelayMs ?? 100)
    return () => window.clearTimeout(timer)
  }, [open, step, resolvedPath, busy, connectionId])

  const isDestinationInSuperOne = useMemo(
    () =>
      Boolean(clonePreviewPath) &&
      isProjectPathRegistered(clonePreviewPath, connectionId, recentFolders, environments),
    [clonePreviewPath, connectionId, recentFolders, environments],
  )

  const browseProjectExists = useMemo(
    () =>
      step.kind === 'browse' &&
      Boolean(resolved.path) &&
      isProjectPathRegistered(resolved.path, connectionId, recentFolders, environments),
    [step.kind, resolved.path, connectionId, recentFolders, environments],
  )

  const destinationStatus: 'available' | 'same-origin-registered' | 'same-origin-unregistered' | 'conflict' =
    destinationInspectStatus === 'same-origin'
      ? isDestinationInSuperOne
        ? 'same-origin-registered'
        : 'same-origin-unregistered'
      : destinationInspectStatus

  const destinationWarning =
    step.kind === 'destination' && clonePreviewPath && destinationStatus !== 'available'
      ? t(
          destinationStatus === 'same-origin-registered'
            ? 'sidebar.addProject.destinationProjectExists'
            : destinationStatus === 'same-origin-unregistered'
              ? 'sidebar.addProject.destinationSameRepoExists'
              : 'sidebar.addProject.destinationConflict',
        )
      : ''
  const isDefaultClonePath = useCallback(
    (dir: string) =>
      defaultClonePath !== null && ensureBrowseDirectoryPath(defaultClonePath) === dir,
    [defaultClonePath],
  )
  /** Offer "save as default" only when the destination differs from the saved one. */
  const canSaveAsDefault =
    step.kind === 'destination' && !isDefaultClonePath(ensureBrowseDirectoryPath(query))

  /** Child directory rows — create is a separate section; confirm is ⇧↵. */
  const directoryItems: AddProjectListItem[] = useMemo(() => {
    if (!isPathStep) return []
    const rows: AddProjectListItem[] = []
    for (const candidate of pathCandidates) {
      // Keyed by name, not by absolute path: navigation appends this segment to
      // whatever prefix the user typed. Names are unique within one directory.
      rows.push({
        key: candidate.entry.name,
        icon: input.directoryIcon,
        label: candidate.entry.name,
        matchIndices: candidate.matchIndices,
      })
    }
    return rows
  }, [
    isPathStep,
    pathCandidates,
    input.directoryIcon,
  ])

  /**
   * GitHub list rows: owner/` prefix filter, or free-text filter over my repos.
   * URL paste leaves this empty so the resolved preview can show instead.
   */
  const githubItems: AddProjectListItem[] = useMemo(() => {
    if (!isGithubRepoStep || githubUrlQuery) return []
    if (!githubSearch && !isGithubMyReposMode) return []

    const filter = githubSearch
      ? githubSearch.repoPrefix.toLowerCase()
      : query.trim().toLowerCase()
    const privateLabel = t('sidebar.addProject.githubPrivate')

    return githubRepos
      .map((repo) => {
        // Owner search matches fullName; my-repos filter matches name or fullName.
        const haystack = githubSearch
          ? repo.fullName
          : filter.includes('/')
            ? repo.fullName
            : repo.name
        const match = filter
          ? fuzzyMatch(filter, haystack)
          : { match: true, score: 0, indices: [] as number[] }
        // Highlight against fullName: owner search must include the owner
        // segment (filter is prefix-only), and my-repos name filter rematches
        // because the haystack was the repo name.
        const highlightQuery = githubSearch
          ? githubSearch.repoPrefix
            ? `${githubSearch.owner}/${githubSearch.repoPrefix}`
            : githubSearch.owner
          : filter && !filter.includes('/')
            ? filter
            : ''
        const labelMatch = highlightQuery
          ? fuzzyMatch(highlightQuery.toLowerCase(), repo.fullName)
          : match
        return { repo, match, labelMatch }
      })
      .filter(({ match }) => match.match)
      .sort((a, b) => (b.match.score ?? 0) - (a.match.score ?? 0))
      .slice(0, githubSearch ? 50 : 200)
      .map(({ repo, labelMatch }) =>
        githubRepoListItem(repo, labelMatch.indices, privateLabel),
      )
  }, [
    isGithubRepoStep,
    githubUrlQuery,
    githubSearch,
    isGithubMyReposMode,
    githubRepos,
    query,
    t,
  ])

  /** GitHub Search API hits for a free-text name query; drops repos already in "your repos". */
  const githubQueryItems: AddProjectListItem[] = useMemo(() => {
    if (!isGithubMyReposMode || !githubNameQuery) return []
    const mine = new Set(githubRepos.map((repo) => repo.fullName.toLowerCase()))
    const privateLabel = t('sidebar.addProject.githubPrivate')
    const filter = githubNameQuery.toLowerCase()
    return githubQueryHits
      .filter((repo) => !mine.has(repo.fullName.toLowerCase()))
      .map((repo) => {
        const labelMatch = fuzzyMatch(filter, repo.fullName)
        return githubRepoListItem(repo, labelMatch.indices, privateLabel)
      })
  }, [isGithubMyReposMode, githubNameQuery, githubRepos, githubQueryHits, t])

  const listSections: AddProjectListSection[] = useMemo(() => {
    if (step.kind === 'source') {
      return sourceItems.length
        ? [{ key: 'sources', label: t('sidebar.addProject.sources.title'), items: sourceItems }]
        : []
    }
    if (isGithubRepoStep) {
      const sections: AddProjectListSection[] = []
      if (githubItems.length > 0) {
        sections.push({
          key: githubSearch ? 'github' : 'github-mine',
          label: t(
            isGithubMyReposMode
              ? 'sidebar.addProject.githubYourRepos'
              : 'sidebar.addProject.githubRepos',
          ),
          items: githubItems,
          icon: isGithubMyReposMode ? 'user' : undefined,
        })
      }
      if (githubNameQuery) {
        sections.push({
          key: 'github-search',
          label: t(
            githubQueryLoading
              ? 'sidebar.addProject.githubSearching'
              : 'sidebar.addProject.githubSearchResults',
          ),
          items: githubQueryItems,
          searching: githubQueryLoading,
          icon: 'search',
        })
      }
      return sections
    }
    if (isPathStep) {
      const sections: AddProjectListSection[] = []
      // Always show the directories group so the native-browse control has a
      // header even when this folder has no children.
      sections.push({
        key: 'directories',
        label: t('sidebar.addProject.directories'),
        items: directoryItems,
      })
      if (willCreatePath) {
        sections.push({
          key: 'create',
          label: t('sidebar.addProject.createSection'),
          items: [
            {
              key: CREATE_ROW_KEY,
              icon: input.createDirectoryIcon,
              label: willCreatePath,
              hint: t('sidebar.addProject.createDirectory'),
              // Long absolute paths must stay fully visible — wrap instead of truncate.
              wrapLabel: true,
            },
          ],
        })
      }
      return sections
    }
    return []
  }, [
    step.kind,
    sourceItems,
    isGithubRepoStep,
    isGithubMyReposMode,
    githubSearch,
    githubItems,
    githubNameQuery,
    githubQueryItems,
    githubQueryLoading,
    isPathStep,
    willCreatePath,
    directoryItems,
    t,
    input.createDirectoryIcon,
  ])

  const items = useMemo(
    () => listSections.flatMap((section) => section.items),
    [listSections],
  )
  const itemCount = items.length
  const safeSelectedIndex = itemCount === 0 ? 0 : Math.max(0, Math.min(selectedIndex, itemCount - 1))

  const goToStep = useCallback((next: AddProjectStep, nextQuery: string) => {
    setStep(next)
    setQuery(nextQuery)
    setSelectedIndex(0)
    setEntries([])
    setListedPath('')
    setBrowseError(null)
    setSubmitError('')
    if (next.kind !== 'repo' || next.source !== 'github') {
      setGithubRepos([])
      setGithubQueryHits([])
      setGithubSearchOwner('')
      setGithubLoading(false)
      setGithubQueryLoading(false)
      setGithubError(null)
    }
  }, [])

  const continueWithRepo = useCallback(
    (source: 'github' | 'url', repoInput: string, remoteUrl: string, repoName: string) => {
      // Prefill with the saved default so the user can confirm without re-browsing.
      const saved = defaultClonePathRef.current
      const dest = saved ? ensureBrowseDirectoryPath(saved) : initialPath
      // Normalize a pasted GitHub URL to owner/repo so destination matches search hits.
      const githubRef = source === 'github' ? parseGitHubRepoInput(repoInput) : null
      const displayInput = githubRef ? `${githubRef.owner}/${githubRef.repo}` : repoInput
      goToStep(
        {
          kind: 'destination',
          source,
          repoInput: displayInput,
          remoteUrl,
          repoName,
        },
        dest,
      )
      setSaveAsDefault(false)
    },
    [goToStep, initialPath],
  )

  /**
   * A paste is an explicit "this is the whole thing" gesture, unlike typing
   * where every keystroke is a half-finished fragment. Armed on paste and
   * consumed by the very next query change, so a pasted repo link resolves
   * straight through to the destination step instead of parking on the repo
   * step the user has nothing left to do on.
   */
  const pastedRepoInputRef = useRef(false)
  const notePastedInput = useCallback(() => {
    pastedRepoInputRef.current = true
  }, [])

  useEffect(() => {
    if (!open || step.kind !== 'repo' || !pastedRepoInputRef.current) return
    // Consume the arm on the first change after the paste: text typed on top of
    // an unresolvable paste must not jump mid-word (`WHQ25` + `/s`).
    pastedRepoInputRef.current = false
    const resolved = resolveRepoInput(step.source, query)
    if (!resolved) return
    continueWithRepo(step.source, query.trim(), resolved.remoteUrl, resolved.repoName)
  }, [open, step, query, continueWithRepo])

  /**
   * Concrete path / repository text skips the source picker entirely.
   * Debounced so a multi-character paste settles as one jump, and so mid-type
   * fragments (e.g. a half-typed URL) do not thrash the step machine.
   */
  useEffect(() => {
    if (!open || step.kind !== 'source') return
    const advance = autoAdvanceFromSourceQuery(query, initialPath)
    if (!advance) return

    const timer = window.setTimeout(() => {
      goToStep(advance.step, advance.query)
    }, testDelayMs ?? 120)
    return () => window.clearTimeout(timer)
  }, [open, step.kind, query, initialPath, goToStep])

  const goBack = useCallback(() => {
    if (step.kind === 'destination') {
      goToStep({ kind: 'repo', source: step.source }, step.repoInput)
      return
    }
    goToStep({ kind: 'source' }, '')
  }, [step, goToStep])

  // Local browse has no back button — empty path is the way home to the source picker.
  if (open && step.kind === 'browse' && query.trim() === '') {
    goToStep({ kind: 'source' }, '')
  }

  /**
   * Enter a directory: the same Tab-completion behaviour as MentionPopup.
   *
   * Appends the folder name to the typed prefix rather than jumping to the
   * absolute path the host reported, so `~/Dev` stays `~/Dev` after completing.
   */
  const navigateIntoSegment = useCallback((segment: string) => {
    setQuery((current) => appendBrowsePathSegment(current, segment))
    setSelectedIndex(0)
    setSubmitError('')
  }, [])

  const addProject = useCallback(
    async (path: string, createIfMissing: boolean) => {
      if (!path) {
        setSubmitError(t('sidebar.addProject.pathRequired'))
        return
      }
      setBusy(true)
      setSubmitError('')
      try {
        const project = await window.environment.openProject(connectionId, path, {
          createIfMissing,
        })
        onOpened(project)
        onOpenChange(false)
      } catch (err) {
        setSubmitError(formatAddProjectError(err, t))
      } finally {
        setBusy(false)
      }
    },
    [connectionId, onOpened, onOpenChange, t],
  )

  /**
   * `carry` is the already-typed text when it matched this source — it moves on
   * verbatim (no separator fixups) so a half-typed leaf still resolves against
   * the parent listing on the next step.
   */
  const pickSource = useCallback(
    (source: AddProjectSource, carry = '') => {
      const text = carry.trim()
      if (source === 'local') {
        // This machine already has a file manager the user knows — open it
        // rather than making them re-browse the same tree in a text field.
        // Two cases keep the in-app browser: a remote host (no native picker
        // can see its filesystem) and text already typed (a path in progress
        // the picker would throw away).
        if (isLocal && !text) {
          void window.app.selectFolder().then((picked) => {
            if (!picked) return
            if (isProjectPathRegistered(picked, connectionId, recentFolders, environments)) {
              goToStep({ kind: 'browse' }, ensureBrowseDirectoryPath(picked))
              return
            }
            void addProject(picked, false)
          })
          return
        }
        goToStep({ kind: 'browse' }, text || initialPath)
        return
      }
      goToStep({ kind: 'repo', source }, text)
    },
    [goToStep, initialPath, isLocal, addProject, connectionId, recentFolders, environments],
  )

  /**
   * @param parentPathOverride — absolute parent from the native folder picker
   *   (skips waiting for `resolved` to catch up after a programmatic setQuery).
   */
  const cloneProject = useCallback(
    async (parentPathOverride?: string) => {
      if (step.kind !== 'destination') return
      const parentPath = parentPathOverride ?? resolved.path
      if (!parentPath) return
      setBusy(true)
      setSubmitError('')
      const currentDir = ensureBrowseDirectoryPath(
        parentPathOverride ?? (query.trim() || parentPath),
      )
      const destinationPath = joinBrowsePath(parentPath, step.repoName)
      const cloneId = useBackgroundCloneStore.getState().startClone({
        connectionId,
        remoteUrl: step.remoteUrl,
        parentPath,
        directoryName: step.repoName,
        destinationPath,
        shallow: shallowClone,
        onBeforeSuccess: async () => {
          if (saveAsDefault && currentDir && !isDefaultClonePath(currentDir)) {
            await window.app.saveAppSettings({
              defaultClonePaths: { [connectionId]: currentDir },
            })
            defaultClonePathRef.current = currentDir
            setDefaultClonePath(currentDir)
          }
        },
        onForegroundSuccess: (project) => {
          setActiveCloneId(null)
          setBusy(false)
          onOpened(project)
          onOpenChange(false)
        },
        onForegroundError: (err) => {
          setActiveCloneId(null)
          setBusy(false)
          setSubmitError(formatAddProjectError(err, t))
        },
      })
      setActiveCloneId(cloneId)
    },
    [
      step,
      resolved.path,
      connectionId,
      onOpened,
      onOpenChange,
      t,
      query,
      saveAsDefault,
      isDefaultClonePath,
      shallowClone,
    ],
  )

  const runInBackground = useCallback(() => {
    if (!activeCloneId) return
    useBackgroundCloneStore.getState().moveToBackground(activeCloneId)
    setActiveCloneId(null)
    setBusy(false)
    onOpenChange(false)
  }, [activeCloneId, onOpenChange])

  const activateItem = useCallback(
    (index: number) => {
      const item = items[index]
      if (!item) return
      if (step.kind === 'source') {
        const source = item.key as AddProjectSource
        // Only a detected local path carries the typed text; other sources start clean.
        pickSource(source, source === detectedSource ? query : '')
        return
      }
      if (isGithubRepoStep) {
        const [owner, name] = item.key.split('/')
        if (!owner || !name) return
        continueWithRepo(
          'github',
          item.key,
          buildGitHubCloneUrl({ owner, repo: name }),
          name,
        )
        return
      }
      if (item.key === CREATE_ROW_KEY) {
        if (step.kind === 'browse') {
          void addProject(resolved.path, true)
          return
        }
        if (step.kind === 'destination') {
          void cloneProject()
          return
        }
        return
      }
      navigateIntoSegment(item.key)
    },
    [
      items,
      step.kind,
      isGithubRepoStep,
      pickSource,
      detectedSource,
      query,
      continueWithRepo,
      addProject,
      resolved.path,
      cloneProject,
      navigateIntoSegment,
    ],
  )

  /** ⇧↵ / confirm button: add or clone the typed path, not the highlighted child. */
  const commitCurrentPath = useCallback(() => {
    if (step.kind === 'browse') {
      if (resolved.path && !browseProjectExists) void addProject(resolved.path, !resolved.exists)
      return
    }
    if (step.kind === 'destination') {
      if (destinationStatus === 'same-origin-unregistered' && clonePreviewPath) {
        void addProject(clonePreviewPath, false)
        return
      }
      void cloneProject()
    }
  }, [
    step.kind,
    resolved.path,
    resolved.exists,
    browseProjectExists,
    destinationStatus,
    clonePreviewPath,
    addProject,
    cloneProject,
  ])

  const submit = useCallback(() => {
    switch (step.kind) {
      case 'source':
        activateItem(safeSelectedIndex)
        return
      case 'repo': {
        // Prefer the highlighted GitHub search hit when the list is showing.
        if (step.source === 'github' && itemCount > 0) {
          activateItem(safeSelectedIndex)
          return
        }
        if (!repoResolved) return
        continueWithRepo(step.source, query.trim(), repoResolved.remoteUrl, repoResolved.repoName)
        return
      }
      case 'browse':
      case 'destination': {
        // Enter only opens a child folder. Create / add / clone is ⇧↵.
        const item = items[safeSelectedIndex]
        if (item && item.key !== CREATE_ROW_KEY) {
          activateItem(safeSelectedIndex)
        }
        return
      }
    }
  }, [
    step,
    activateItem,
    safeSelectedIndex,
    itemCount,
    items,
    repoResolved,
    query,
    continueWithRepo,
  ])

  /**
   * Inline ghost for a prefix match on the highlighted directory
   * (`~/Deve` + dim `loper`). Before the user types a segment there is nothing
   * to complete: on the destination step preview the repo folder the clone
   * actually creates, and stay silent while browsing.
   */
  const pathInlineGhost = useMemo(() => {
    if (!isPathStep) return null
    if (!getBrowseLeafPathSegment(query)) {
      return step.kind === 'destination' ? getClonePreviewGhost(query, step.repoName) : null
    }
    const item = items[safeSelectedIndex]
    if (!item || item.key === CREATE_ROW_KEY) return null
    return getPathInlineGhost(query, item.key)
  }, [isPathStep, step, items, safeSelectedIndex, query])

  /** Tab commits the ghost / selected directory into the input (never submits). */
  const completePath = useCallback(() => {
    const selected = items[safeSelectedIndex]
    const item =
      selected && selected.key !== CREATE_ROW_KEY
        ? selected
        : items.find((row) => row.key !== CREATE_ROW_KEY)
    if (!item) return
    // Exact leaf already typed: only add the trailing separator.
    const leaf = getBrowseLeafPathSegment(query)
    if (
      leaf &&
      leaf.toLowerCase() === item.key.toLowerCase() &&
      !hasTrailingPathSeparator(query)
    ) {
      setQuery(ensureBrowseDirectoryPath(query))
      setSelectedIndex(0)
      setSubmitError('')
      return
    }
    navigateIntoSegment(item.key)
  }, [items, safeSelectedIndex, navigateIntoSegment, query])

  /**
   * System folder picker: open at the directory the user is already browsing,
   * then commit immediately (add project / clone into parent) — no second confirm.
   */
  const pickNativeFolder = useCallback(async () => {
    // Prefer the absolute path the host listed; fall back to a resolved existing
    // path so the picker lands next to the typed location rather than $HOME.
    const defaultPath =
      listedPath || (resolved.exists && resolved.path ? resolved.path : undefined) || undefined
    const picked = await window.app.selectFolder(defaultPath)
    if (!picked) return
    if (step.kind === 'browse') {
      if (isProjectPathRegistered(picked, connectionId, recentFolders, environments)) {
        setQuery(ensureBrowseDirectoryPath(picked))
        setSelectedIndex(0)
        setSubmitError('')
        requestAnimationFrame(() => inputRef.current?.focus())
        return
      }
      void addProject(picked, false)
      return
    }
    if (step.kind === 'destination') {
      setQuery(ensureBrowseDirectoryPath(picked))
      setSelectedIndex(0)
      setSubmitError('')
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [
    listedPath,
    resolved.exists,
    resolved.path,
    step.kind,
    addProject,
    connectionId,
    recentFolders,
    environments,
  ])

  const moveSelection = useCallback(
    (delta: number) => {
      if (itemCount === 0) return
      setSelectedIndex((i) => Math.max(0, Math.min(i + delta, itemCount - 1)))
    },
    [itemCount],
  )

  const canSubmit =
    !busy &&
    (step.kind === 'source'
      ? itemCount > 0
      : step.kind === 'repo'
        ? step.source === 'github'
          ? itemCount > 0 || repoResolved !== null
          : repoResolved !== null
        : step.kind === 'destination'
          ? resolved.path.length > 0 &&
            (destinationStatus === 'available' || destinationStatus === 'same-origin-unregistered')
          : step.kind === 'browse'
            ? resolved.path.length > 0 && !browseProjectExists
            : resolved.path.length > 0)

  return {
    step,
    query,
    setQuery: (next: string) => {
      // First keystroke `~` becomes `~/` so the user can keep typing a path.
      setQuery((previous) => normalizeHomePrefixInput(previous, next))
      setSelectedIndex(0)
      setSubmitError('')
    },
    isLocal,
    isPathStep,
    isGithubRepoStep,
    inputRef,
    items,
    listSections,
    itemCount,
    selectedIndex: safeSelectedIndex,
    setSelectedIndex,
    moveSelection,
    browseLoading,
    browseError,
    githubLoading,
    githubQueryLoading,
    githubLoadingMore,
    githubHasMore,
    githubError,
    githubUnavailable,
    githubSearchOwner,
    githubUrlQuery,
    isGithubMyReposMode,
    loadMoreGithubRepos,
    busy,
    cloneProgress,
    canRunInBackground: Boolean(activeCloneId && busy),
    runInBackground,
    submitError,
    destinationStatus,
    destinationWarning,
    browseProjectExists,
    resolved,
    repoResolved,
    willCreatePath,
    clonePreviewPath,
    pathInlineGhost,
    canSaveAsDefault,
    saveAsDefault,
    setSaveAsDefault,
    shallowClone,
    setShallowClone,
    canSubmit,
    activateItem,
    completePath,
    notePastedInput,
    goBack,
    submit,
    commitCurrentPath,
    pickNativeFolder,
  }
}
