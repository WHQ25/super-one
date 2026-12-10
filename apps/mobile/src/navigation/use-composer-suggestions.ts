import type { RelayClient } from '@superone/relay-client'
import { MENTION_SEARCH_DEBOUNCE_MS } from '@superone/shared/mention-search-debounce'
import { PLAIN_MENTION_GROUP_LIMIT, shouldDirectSearch } from '@superone/shared/mention-direct-search'
import { sortByMentionMatch } from '@superone/shared/mention-match-tier'
import { SESSION_MENTION_SEARCH_LIMIT } from '@superone/shared/session-mention-query'
import { enabledGitMentionPortals, gitMentionSearchKinds, loadGitMentionRefsForKinds, PLAIN_GIT_MENTION_KINDS } from '@superone/shared/git-mention-query'
import { isEnvironmentMentionQuery, parseEnvironmentMentionQuery } from '@superone/shared/environment-mention'
import { isAgentEnvironmentMentionQuery, parseAgentEnvironmentMentionQuery } from '@superone/shared/agent-environment-mention'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import type { HarnessId } from '@superone/shared/agent-types'
import { requestMentionIcons, requestMentionSearch, type MentionSearchOptions, type MentionSearchResult } from '../mention-search'
import { MentionIconCache, type MentionIconStore } from '../mention-icon-cache'
import { useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from 'react'
import type { ChatRuntime } from '../runtime'
import type { ChatCoreSession } from '@superone/chat-core'
import { cursorAfterEdit, insertAtCursor, triggerSnippet, type ComposerCursor } from '../composer-cursor'
import { extractMentionQuery, insertMention, parseMentionItems, type MentionItem } from '../mentions'
import { buildMentionRows, type MentionRow } from '../mention-rows'
import { peekMentionCatalog, rememberMentionCatalog, type MentionCatalog } from '../mention-catalog'
import { deriveMentionMode, mentionScopeDir } from '../mention-browse-state'
import { filterBrowseItems, requestDirectory } from '../mention-browse'
import {
  isSessionMentionQuery, parseSessionQuery,
  sessionEmptyLabel, sessionItems, sessionProjectItems, sessionProjectOptions,
} from '../session-mention'
import { cachedEnvironmentMentionLabels, requestEnvironmentMentions } from '../environment-mention'
import { agentEnvironmentMentionEmptyLabel, agentEnvironmentMentionItems, requestAgentMentionEnvironments } from '../agent-environment-mention'
import { searchSessions } from './workspace-data'
import {
  gitEmptyLabel, gitKindItems, gitRefItems, isGitMentionQuery, parseGitMentionQuery,
  requestGitMentionRefs,
} from '../git-mention'
import { filterSlashCommands, type SlashCommandInfo } from '../slash'
import { peekSlashCatalog, requestSlashCatalog, type SlashCatalogStatus } from '../slash-catalog'
import { useMcpMentionSearch } from './use-mcp-mention-search'

export type MentionSearchState = {
  active: boolean
  loading: boolean
  error?: string
  /** Phase-specific wording for an empty list. */
  emptyLabel?: string
}
const CLOSED: MentionSearchState = { active: false, loading: false }

/** Matches the desktop popup's file-search debounce. */
export { MENTION_SEARCH_DEBOUNCE_MS }

/** One shape for every producer, so the caller never branches on which ran. */
type MentionFetch = {
  remote: MentionItem[]
  /** What this producer's "nothing found" means, when it is not just "no matches". */
  emptyLabel?: string
  /**
   * The file rows came from a project-wide search after a directory was missing
   * or a scoped search was empty. Their paths are not relative to that directory.
   */
  unscopedFallback?: boolean
}

/**
 * Where the composer's suggestions come from.
 *
 * The command catalog hangs off the project and harness, not off a session, so
 * the new-session landing gets the same overlay a live chat does. `runtimeRef`
 * still gates mention search, which needs the session's resolved cwd.
 */
export interface ComposerSuggestionSource {
  client: RefObject<RelayClient | null>
  projectPath?: string
  provider?: HarnessId
  /** Names the ACP agent so Grok-only host commands (`/recap`) can join the catalog. */
  acpAgentId?: string | null
  /** Every project the host offers — the `@session` portal's scope choices. */
  projects?: readonly { path: string; name?: string }[]
  /** The open session, whose MCP servers answer `@` too; none on the new-session landing. */
  sessionId?: string | null
  /** The worktree a chat not created yet will run in; `@` searches it rather than the project. */
  worktreePath?: string
  /**
   * The link can answer requests. The client is dialled after the composer is
   * already usable, so what was asked before this turns true is asked again.
   */
  connected: boolean
  /**
   * Where fetched app icons live between searches and between runs. Injected
   * rather than imported so this hook stays free of the encrypted native store.
   */
  iconStore: MentionIconStore
}

export function useComposerSuggestions(
  runtimeRef: RefObject<ChatRuntime | null>,
  contextKey: string,
  host: ComposerSuggestionSource,
) {
  const [draft, setDraft] = useState('')
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [catalog, setCatalog] = useState<SlashCommandInfo[]>([])
  const [catalogStatus, setCatalogStatus] = useState<SlashCatalogStatus>('loading')
  const [sessionCatalog, setSessionCatalog] = useState<{ sessionId: string; harness: HarnessId; commands: SlashCommandInfo[] }>()
  const syncSessionCatalog = (runtime: Pick<ChatRuntime, 'sessionId' | 'session'>) => {
    const session: ChatCoreSession = runtime.session
    const harness = session.runtimeCapabilities?.harnessId
    const commands = session.sessionSlashCommands
    const id = runtime.sessionId
    setSessionCatalog((previous) => harness && commands && id
      ? previous?.sessionId === id && previous.harness === harness && previous.commands === commands
        ? previous : { sessionId: id, harness, commands }
      : undefined)
  }
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [mentionResults, setMentionResults] = useState<MentionFetch>({ remote: [] })
  const [mentionSearch, setMentionSearch] = useState<MentionSearchState>(CLOSED)
  const [requestedCursor, setRequestedCursor] = useState<ComposerCursor>()
  const text = useRef('')
  const cursor = useRef<ComposerCursor>({ start: 0, end: 0 })
  const generation = useRef(0)
  /**
   * Collaborators, capability switches and portal availability. Fetched ahead of
   * the first `@` so the list opens already matching the desktop; unset only
   * while nothing has been heard from the host for this project.
   */
  const [mentionCatalog, setMentionCatalogState] = useState<MentionCatalog>()
  const mentionCatalogRef = useRef<MentionCatalog | undefined>(undefined)
  const setMentionCatalog = (next: MentionCatalog | undefined) => {
    mentionCatalogRef.current = next
    setMentionCatalogState(next)
  }
  const inFlightQuery = useRef<string | null>(null)
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined)
  /**
   * The directory the host says it is searching. A worktree session does not
   * run in the project folder, so browsing the project would list a checkout
   * the agent cannot see.
   */
  const cwd = useRef<string | null>(null)
  /**
   * App icons the device already holds, keyed by content id.
   *
   * Shared across every search and every run: the host now answers with ids,
   * and re-receiving a dozen unchanged PNGs on each keystroke was most of what
   * a mention search cost over the relay.
   */
  const [icons] = useState(() => new MentionIconCache(host.iconStore))
  const [iconRevision, setIconRevision] = useState(0)

  const clear = () => {
    generation.current++
    inFlightQuery.current = null
    if (debounce.current) clearTimeout(debounce.current)
    setMentionQuery(null)
    setMentionSearch(CLOSED)
  }
  useEffect(() => {
    cwd.current = null
    // eslint-disable-next-line react-hooks/set-state-in-effect -- closing the overlay and bumping the search generation are one step, so no late result lands after the reset
    clear()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- bumping the live generation is the point: it strands whatever this context left in flight
    return () => { generation.current++ }
  }, [contextKey])

  // Catalog load is keyed on the same context as everything else, so switching
  // project, harness or device refetches rather than showing the last one's
  // commands.
  const { projectPath, provider, acpAgentId, connected } = host
  // The client ref need not be stable; each run reads whichever client it holds now.
  const currentClient = useEffectEvent(() => host.client.current)
  useEffect(() => {
    let current = true
    const client = currentClient()
    if (!projectPath || !provider) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the catalog, its cache hit and its request share one effect keyed by the context
      setCatalog([])
      setCatalogStatus('ready')
      return
    }
    const cached = client ? peekSlashCatalog(client, projectPath, provider, acpAgentId) : undefined
    if (cached) {
      setCatalog(cached)
      setCatalogStatus('ready')
      return
    }
    setCatalog([])
    setCatalogStatus('loading')
    // Still dialling: `connected` turning true runs this again.
    if (!client || !connected) return
    void requestSlashCatalog(client, projectPath, provider, acpAgentId).then((commands) => {
      if (!current) return
      setCatalog(commands)
      setCatalogStatus('ready')
    }).catch(() => {
      if (!current) return
      setCatalog([])
      setCatalogStatus('error')
    })
    return () => { current = false }
    // `contextKey` also covers the connected device, which the two values below
    // cannot express on their own.
  }, [contextKey, projectPath, provider, acpAgentId, connected])

  /**
   * Derived rather than stored, so a catalog that lands *after* the user typed
   * `/` still opens the overlay. The old code only recomputed on keystrokes and
   * silently showed nothing until the next one.
   */
  const nativeCatalog = sessionCatalog && sessionCatalog.sessionId === host.sessionId && sessionCatalog.harness === provider ? sessionCatalog.commands : undefined
  const slashHits = useMemo(
    () => (slashDismissed ? [] : filterSlashCommands(draft, nativeCatalog ?? catalog, provider)),
    [draft, catalog, nativeCatalog, provider, slashDismissed],
  )
  // The overlay reports the catalog only while a `/` query is open. The load
  // itself starts with every new session and harness switch, and reporting it
  // unconditionally popped a "Loading commands…" strip above an empty input.
  const slashCatalogStatus: SlashCatalogStatus = !slashDismissed && draft.startsWith('/') && !nativeCatalog ? catalogStatus : 'ready'

  // The project's catalog, ahead of any `@`: the slash catalog above is
  // preloaded for the same reason. A context it already knows shows at once.
  /** Whose checkout a runtime-less search covers; a runtime names its own session. */
  const searchTarget = (): MentionSearchOptions => ({
    ...(host.sessionId ? { sessionId: host.sessionId } : {}),
    ...(host.worktreePath ? { worktreePath: host.worktreePath } : {}),
  })
  const catalogTarget = useEffectEvent(searchTarget)
  // `contextKey` covers the device, project, session and worktree; the client is read through it.
  useEffect(() => {
    const client = currentClient()
    const cached = peekMentionCatalog(client, projectPath)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the catalog starts from the shared mention cache, read for the client this context has now
    setMentionCatalog(cached)
    if (cached || !connected || !client || !projectPath) return
    let current = true
    void requestMentionSearch(client, projectPath, '', catalogTarget()).then((result) => {
      if (current && !result.error) setMentionCatalog(rememberMentionCatalog(client, projectPath, result))
    }).catch(() => { /* The `@` search asks again and reports its own failure. */ })
    return () => { current = false }
  }, [contextKey, connected, projectPath])

  // Machine names can contain a space. Cache them before the first `@Mac mini`.
  useEffect(() => {
    const client = currentClient()
    if (!connected || !client) return
    void requestEnvironmentMentions(client, '').catch(() => { /* The @ search reports its own failure. */ })
  }, [contextKey, connected])

  const absorb = (result: MentionSearchResult): MentionFetch => {
    if (typeof result.cwd === 'string' && result.cwd) cwd.current = result.cwd
    setMentionCatalog(rememberMentionCatalog(host.client.current, projectPath, result))
    return { remote: parseMentionItems(result.items) }
  }
  const browseRoot = (runtime: ChatRuntime | null) => cwd.current || runtime?.mentionRoot || projectPath || ''

  const { projects } = host
  const sessionProjects = () => sessionProjectOptions(projects ?? [], projectPath ?? null)

  /**
   * `@session`: recent or a title, optionally scoped to projects whose label
   * matched. Completion rows sit above the sessions while the first token is open.
   */
  const sessionLookup = (query: string, client: RelayClient | null): (() => Promise<MentionFetch>) | null => {
    const projects = sessionProjects()
    const parsed = parseSessionQuery(query, projects)
    if (!parsed) return null
    const completions = parsed.projectToken
      ? sessionProjectItems(projects, parsed.projectToken, projectPath ?? null)
      : []
    return async () => {
      if (!client) return { remote: completions, emptyLabel: sessionEmptyLabel(parsed.phase) }
      const paths = parsed.projects?.map((project) => parseRemoteProjectKey(project.projectKey)?.path ?? project.projectKey)
      const rows = await searchSessions(client, parsed.titleQuery, SESSION_MENTION_SEARCH_LIMIT, paths)
      return {
        remote: [...completions, ...sessionItems(rows, parsed.titleQuery, parsed.projects == null)],
        emptyLabel: sessionEmptyLabel(parsed.phase),
      }
    }
  }

  /** `@env`: this machine, remote nodes, and other desktops, filtered by name on the phone. */
  const environmentLookup = (query: string, client: RelayClient | null): (() => Promise<MentionFetch>) | null => {
    const parsed = parseEnvironmentMentionQuery(query)
    if (!parsed) return null
    return async () => {
      if (!client) return { remote: [], emptyLabel: 'No machines to mention' }
      const { items, emptyLabel } = await requestEnvironmentMentions(client, parsed.nameQuery)
      return { remote: items, emptyLabel }
    }
  }

  /** `@agent <env> <name>`: other machines, then a chosen machine's collaborators, as the desktop lists them. */
  const agentEnvironmentLookup = (query: string, client: RelayClient | null): (() => Promise<MentionFetch>) => async () => {
    if (!client) return { remote: [], emptyLabel: 'No other machine can run a collaborator for this session' }
    const environments = await requestAgentMentionEnvironments(client, projectPath)
    const parsed = parseAgentEnvironmentMentionQuery(query, environments)
    if (!parsed) return { remote: [] }
    return { remote: agentEnvironmentMentionItems(parsed, environments), emptyLabel: agentEnvironmentMentionEmptyLabel(parsed, environments.length) }
  }

  /** `@git` / `@gh`: a kind is optional. Omitted, every kind of that portal is searched. */
  /** Portals the host said it can serve; a portal that is off does not own the grammar. */
  const gitPortals = () => enabledGitMentionPortals(mentionCatalogRef.current?.gitAvailability)

  const gitLookup = (query: string, client: RelayClient | null): (() => Promise<MentionFetch>) | null => {
    const parsed = parseGitMentionQuery(query, gitPortals())
    if (!parsed) return null
    if (parsed.phase === 'pick-kind') {
      return async () => ({ remote: gitKindItems(parsed.portal, parsed.kindToken), emptyLabel: gitEmptyLabel(parsed) })
    }
    const kinds = gitMentionSearchKinds(parsed)
    const kindRows = parsed.phase === 'search' && parsed.refKind == null && parsed.kindToken
      ? gitKindItems(parsed.portal, parsed.kindToken)
      : []
    if (!client || !projectPath || kinds.length === 0) {
      return async () => ({ remote: kindRows, emptyLabel: gitEmptyLabel(parsed) })
    }
    return async () => {
      const result = await loadGitMentionRefsForKinds(
        kinds,
        parsed.refQuery,
        (kind, refQuery) => requestGitMentionRefs(client, projectPath, kind, refQuery),
      )
      if (!result.ok) return { remote: kindRows, emptyLabel: gitEmptyLabel(parsed, result) }
      return { remote: [...kindRows, ...gitRefItems(result.refs, parsed.refQuery)], emptyLabel: gitEmptyLabel(parsed) }
    }
  }

  /** Machines matching a plain `@name`. `@env` owns its own lookup, and a path is a file query. */
  const plainEnvironments = async (query: string, client: RelayClient | null): Promise<MentionItem[]> => {
    const name = query.trim()
    if (!client || !shouldDirectSearch(query, gitPortals()) || name.includes('/')) return []
    try {
      const { items } = await requestEnvironmentMentions(client, name)
      return items
    } catch {
      return []
    }
  }

  /**
   * Sessions and git refs that share a plain `@` query with the file list.
   * A slash stays in the query: branch names contain one.
   */
  const plainMentionExtras = async (query: string, client: RelayClient | null): Promise<[MentionItem[], MentionItem[]]> => {
    if (!client || !shouldDirectSearch(query, gitPortals())) return [[], []]
    const title = query.trim()
    const sessions = searchSessions(client, title, PLAIN_MENTION_GROUP_LIMIT)
      .then((rows) => sessionItems(
        sortByMentionMatch(rows, title, (row) => row.title || row.sessionId),
        title,
        true,
      ))
      .catch(() => [] as MentionItem[])
    const refs = (async () => {
      const caps = mentionCatalogRef.current?.gitAvailability
      if (caps?.repo !== 'ready' || !projectPath) return [] as MentionItem[]
      try {
        const result = await loadGitMentionRefsForKinds(
          [...PLAIN_GIT_MENTION_KINDS],
          title,
          (kind, refQuery) => requestGitMentionRefs(client, projectPath, kind, refQuery),
          { perKindLimit: PLAIN_MENTION_GROUP_LIMIT },
        )
        return result.ok ? gitRefItems(result.refs, title) : []
      } catch {
        return [] as MentionItem[]
      }
    })()
    return Promise.all([sessions, refs])
  }

  const runMentionSearch = (
    query: string,
    runtime: ChatRuntime | null,
    client: RelayClient | null,
    scopeDir?: string,
  ): Promise<MentionSearchResult> => {
    const scoped = scopeDir ? { scopeDir } : {}
    if (runtime) return runtime.searchMentions(query, scoped)
    if (client && projectPath) return requestMentionSearch(client, projectPath, query, { ...searchTarget(), ...scoped })
    return Promise.resolve({ items: [] })
  }

  /**
   * Pick the producer for what the user has typed.
   *
   * A trailing `/` means *browse* — list one directory, which fuzzy search
   * cannot answer: an empty query against a scoped tree returns the first 20
   * entries of a deep crawl, not the folder's own children. A missing or empty
   * directory, and a scoped search that comes back empty, fall back to an
   * unscoped search of the whole query. Bare `@` does not.
   */
  const mentionLookup = (
    query: string,
    runtime: ChatRuntime | null,
    client: RelayClient | null,
  ): (() => Promise<MentionFetch>) | null => {
    if (isSessionMentionQuery(query)) return sessionLookup(query, client)
    if (isEnvironmentMentionQuery(query)) return environmentLookup(query, client)
    if (isAgentEnvironmentMentionQuery(query)) return agentEnvironmentLookup(query, client)
    if (isGitMentionQuery(query, gitPortals())) return gitLookup(query, client)
    const mode = deriveMentionMode(query)
    const canSearch = !!(runtime || (client && projectPath))
    if (mode.kind === 'browse') {
      const root = browseRoot(runtime)
      if (!client || !root || !projectPath) return null
      return async () => {
        // Bare @ needs the host catalog even before the first keyword search.
        // Keep directory browsing authoritative for files: search results may
        // include deep descendants and duplicate the root's immediate entries.
        const [{ items, error }, catalog] = await Promise.all([
          requestDirectory(client, projectPath, root, mode.dir),
          !mode.dir && canSearch ? runMentionSearch('', runtime, client) : null,
        ])
        if (!mode.dir) {
          if (error) throw new Error(error)
          if (catalog?.error) throw new Error(catalog.error)
          const fetched = catalog ? absorb(catalog) : { remote: [] }
          return { ...fetched, remote: [
            ...fetched.remote.filter((item) => item.kind === 'agent' || item.kind === 'miniapp'),
            ...items,
          ] }
        }
        if (!error && items.length > 0) {
          const [sessions, refs] = await plainMentionExtras(query, client)
          return { remote: [...sessions, ...refs, ...items] }
        }
        const [result, extras] = await Promise.all([
          runMentionSearch(query, runtime, client),
          plainMentionExtras(query, client),
        ])
        if (result.error) throw new Error(result.error)
        const fetched = absorb(result)
        return {
          ...fetched,
          remote: [...extras[0], ...extras[1], ...fetched.remote],
          unscopedFallback: true,
        }
      }
    }
    if (!canSearch) return null
    return async () => {
      const extras = plainMentionExtras(query, client)
      const machinesPromise = plainEnvironments(query, client)
      let result: MentionSearchResult
      try {
        result = await runMentionSearch(mode.needle, runtime, client, mode.scopeDir || undefined)
      } catch (err) {
        result = { error: err instanceof Error ? err.message : 'Could not load mention suggestions' }
      }
      const [sessions, refs] = await extras
      const machines = await machinesPromise
      const widen = async (): Promise<MentionFetch> => {
        const fallback = await runMentionSearch(query, runtime, client)
        if (fallback.error) throw new Error(fallback.error)
        const fetched = absorb(fallback)
        return {
          ...fetched,
          remote: [...machines, ...sessions, ...refs, ...fetched.remote],
          unscopedFallback: true,
        }
      }
      if (result.error) {
        if (mode.scopeDir && query.trim()) return widen()
        throw new Error(result.error)
      }
      // A host that predates scoped search answered project-wide, and its
      // top-20 may have ranked every in-scope file out. Filtering that answer
      // would show less than the directory actually holds, so list the
      // directory instead and match inside it. An empty listing falls through
      // to that project-wide answer.
      if (mode.scopeDir && !result.appliedOptions?.scopeDir) {
        const fetched = absorb(result)
        const root = browseRoot(runtime)
        if (client && root && projectPath) {
          const listed = await requestDirectory(client, projectPath, root, mode.scopeDir)
          if (!listed.error) {
            const filtered = filterBrowseItems(listed.items, mode.needle)
            if (filtered.length > 0) return { ...fetched, remote: [...machines, ...sessions, ...refs, ...filtered] }
          }
        }
        return { ...fetched, remote: [...machines, ...sessions, ...refs, ...fetched.remote], unscopedFallback: true }
      }
      const fetched = absorb(result)
      const hasFile = fetched.remote.some((item) => item.kind === 'file' || item.kind === 'directory' || item.kind === 'dir-entry')
      if (mode.scopeDir && query.trim() && !hasFile) return widen()
      return { ...fetched, remote: [...machines, ...sessions, ...refs, ...fetched.remote] }
    }
  }

  /**
   * Fetch the icons these rows reference and nothing else.
   *
   * Best-effort by design: a row whose icon never arrives keeps the generic
   * glyph it was already showing, which is what a failure should cost.
   */
  const fillIcons = (items: readonly MentionItem[], client: RelayClient | null) => {
    if (!client) return
    void icons.load().then(() => {
      const missing = icons.missing(items.flatMap((item) => (item.iconId ? [item.iconId] : [])))
      if (!missing.length) {
        // Even with nothing to fetch, the first load can supply rows that were
        // drawn before the cache was read.
        setIconRevision((current) => current + 1)
        return
      }
      return requestMentionIcons(client, missing).then((fetched) => {
        if (icons.put(fetched)) setIconRevision((current) => current + 1)
      })
    }).catch(() => { /* Icons are decoration; the rows are the answer. */ })
  }

  const searchMentions = () => {
    const runtime = runtimeRef.current
    const client = host.client.current
    const collapsed = cursor.current.start === cursor.current.end
    const query = collapsed ? extractMentionQuery(text.current, cursor.current.end, gitPortals(), cachedEnvironmentMentionLabels()) : null
    if (!query) {
      clear()
      return
    }
    setMentionQuery(query.query)
    if (!connected) {
      // Nothing to ask yet, and nothing guessed: the link coming up asks.
      generation.current++
      inFlightQuery.current = null
      setMentionSearch({ active: true, loading: true })
      return
    }
    const lookup = mentionLookup(query.query, runtime, client)
    if (!lookup) {
      setMentionResults({ remote: [] })
      setMentionSearch({ active: true, loading: false })
      return
    }
    // Moving the caret inside an unchanged query must not refetch. Every
    // keystroke used to fire an RPC, and each one made the host re-enumerate
    // installed applications and decode their icons.
    if (inFlightQuery.current === query.query) return
    inFlightQuery.current = query.query
    const request = ++generation.current
    setMentionSearch({ active: true, loading: true })
    if (debounce.current) clearTimeout(debounce.current)
    debounce.current = setTimeout(() => {
      const stale = () => request !== generation.current || runtime !== runtimeRef.current
        || (!runtime && client !== host.client.current)
      void Promise.resolve().then(lookup).then((fetched) => {
        if (stale()) return
        setMentionResults(fetched)
        setMentionSearch({ active: true, loading: false, emptyLabel: fetched.emptyLabel })
        fillIcons(fetched.remote, client)
      }).catch((error: unknown) => {
        if (stale()) return
        inFlightQuery.current = null
        setMentionSearch({ active: true, loading: false, error: error instanceof Error ? error.message : 'Could not load mention suggestions' })
      })
    }, MENTION_SEARCH_DEBOUNCE_MS)
  }

  // An `@` typed while dialling waited on the link; ask it now.
  // Only the link coming up re-asks; keystrokes already drive every other search.
  const askAgain = useEffectEvent(() => {
    if (mentionQuery === null) return
    inFlightQuery.current = null
    searchMentions()
  })
  useEffect(() => {
    if (connected) askAgain()
  }, [connected])

  /**
   * Server items sit beside capabilities, as on the desktop: on `@` and plain
   * queries, not inside a portal and not while a folder is being browsed.
   */
  const mcpQuery = mentionQuery !== null && !isSessionMentionQuery(mentionQuery) && !isEnvironmentMentionQuery(mentionQuery)
    && !isAgentEnvironmentMentionQuery(mentionQuery)
    && !isGitMentionQuery(mentionQuery, enabledGitMentionPortals(mentionCatalog?.gitAvailability)) && !mentionQuery.endsWith('/')
    ? mentionQuery : null
  const mcpMentions = useMcpMentionSearch(host.client, connected, projectPath, host.sessionId, mcpQuery)

  /**
   * Rows are derived, so the catalog that arrives with a search result re-ranks
   * what is already on screen instead of waiting for another keystroke.
   *
   * Inside a directory the list is files only: `@src/app` is a path, and
   * offering capabilities or collaborators that happen to match `app` there
   * would be answering a question the user did not ask.
   */
  const mentionRows = useMemo<MentionRow[]>(() => {
    if (mentionQuery === null) return []
    const mode = deriveMentionMode(mentionQuery)
    // A portal grammar (session / git) owns the list: no needle, no file scope.
    const session = isSessionMentionQuery(mentionQuery) || isEnvironmentMentionQuery(mentionQuery) || isAgentEnvironmentMentionQuery(mentionQuery)
      || isGitMentionQuery(mentionQuery, enabledGitMentionPortals(mentionCatalog?.gitAvailability))
    const anchored = !!mentionScopeDir(mentionQuery)
    // Fallback hits are project-wide. Slicing them at the typed directory
    // would cut a path that does not start there.
    const scopeDir = session || mentionResults.unscopedFallback ? '' : mentionScopeDir(mentionQuery)
    return buildMentionRows(session || mode.kind === 'browse' ? '' : mode.needle, {
      ...mentionResults,
      agentProfiles: mentionCatalog?.agentProfiles ?? [],
      capabilityIds: mentionCatalog?.capabilityIds,
      gitAvailability: mentionCatalog?.gitAvailability,
      // Rows carry an icon id; the bytes come from the device's cache, which
      // may have filled in after the search returned.
      remote: mentionResults.remote.map((item) => {
        if (!item.iconId || item.iconPng) return item
        const png = icons.get(item.iconId)
        return png ? { ...item, iconPng: png } : item
      }),
      // A portal query is anchored the same way a path is: only its own rows apply.
      scoped: anchored || session,
      // The desktop shows a path minus the directory already typed, so the two
      // surfaces truncate at the same place.
      ...(scopeDir ? { scopeDir } : {}),
      ...(mcpQuery !== null ? { mcp: mcpMentions.sources } : {}),
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `iconRevision` is what makes a late-arriving icon in `icons` repaint the rows
  }, [mentionQuery, mentionResults, mentionCatalog, icons, iconRevision, mcpQuery, mcpMentions.sources])

  /**
   * The sessions group is called *Recent* until a title is typed, because until
   * then it is not a result — it is the archive's front page.
   */
  const mentionGroupLabels = useMemo<Partial<Record<string, string>>>(() => {
    if (mentionQuery === null || !isSessionMentionQuery(mentionQuery)) return {}
    const parsed = parseSessionQuery(mentionQuery, sessionProjectOptions(projects ?? [], projectPath ?? null))
    return parsed?.phase === 'recent' ? { session: 'Recent' } : {}
  }, [mentionQuery, projects, projectPath])

  /** Any edit the user made re-arms a dismissed overlay; a programmatic one does not. */
  const observe = (value: string, composing: boolean) => {
    setDraft(value)
    setSlashDismissed(false)
    setRequestedCursor(undefined)
    if (composing) clear()
    else searchMentions()
  }

  const update = (value: string) => {
    cursor.current = cursorAfterEdit(text.current, value, cursor.current)
    text.current = value
    observe(value, false)
  }
  const updateNative = (value: string, selection: ComposerCursor, composing: boolean) => {
    text.current = value
    cursor.current = selection
    observe(value, composing)
  }
  const select = (selection: ComposerCursor) => {
    if (selection.start < 0 || selection.end > text.current.length) return
    // Programmatic selection is one-shot; subsequent native cursor movement and
    // IME composition must remain uncontrolled.
    setRequestedCursor(undefined)
    if (selection.start === cursor.current.start && selection.end === cursor.current.end) return
    cursor.current = selection
    searchMentions()
  }
  const insert = (item: MentionItem): string | undefined => {
    if (cursor.current.start !== cursor.current.end) return
    const query = extractMentionQuery(text.current, cursor.current.end, gitPortals(), cachedEnvironmentMentionLabels())
    if (!query) return
    const value = insertMention(text.current, query, item)
    const end = cursor.current.end + value.length - text.current.length
    text.current = value
    cursor.current = { start: end, end }
    setRequestedCursor(cursor.current)
    setDraft(value)
    // A waypoint leaves the query open, so the next lookup browses where the
    // user just moved to instead of closing the overlay.
    if (item.navigateTo !== undefined) searchMentions()
    else clear()
    return value
  }
  /**
   * What the toolbar's `/` or `@` should insert at the current caret — padded
   * from the text before it, so the native editor can place it directly.
   */
  const snippetAtCursor = (snippet: string): string => triggerSnippet(text.current, cursor.current, snippet)
  /** Toolbar `/` and `@` — same path as a keystroke, so the overlay can open. */
  const insertSnippet = (snippet: string): string => {
    const next = insertAtCursor(text.current, cursor.current, snippetAtCursor(snippet))
    text.current = next.draft
    cursor.current = next.cursor
    setRequestedCursor(next.cursor)
    setDraft(next.draft)
    setSlashDismissed(false)
    searchMentions()
    return next.draft
  }
  /** Record a draft the app rewrote, without re-arming the slash overlay. */
  const applyProgrammatic = (value: string) => {
    text.current = value
    setDraft(value)
    setSlashDismissed(true)
    clear()
  }
  useEffect(() => () => { if (debounce.current) clearTimeout(debounce.current) }, [])

  return {
    slashHits, slashCatalogStatus, mentionRows, mentionSearch, requestedCursor,
    mentionQuery, mentionGroupLabels,
    /** Servers still searching, empty or failed; their items are already in `mentionRows`. */
    mcpMentions: mcpQuery !== null ? mcpMentions : undefined,
    update, updateNative, select, insert, insertSnippet, snippetAtCursor, clear, applyProgrammatic, syncSessionCatalog,
    dismissSlash: () => setSlashDismissed(true),
    retry: searchMentions,
  }
}
