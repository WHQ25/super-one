import { useEffect, useRef, useState } from 'react'
import type { ListDirEntry, MentionSearchItem, PinnedSessionEntry } from '@superone/shared/agent-types'
import { PLAIN_MENTION_GROUP_LIMIT } from '@superone/shared/mention-direct-search'
import { mentionSearchDebounceMs } from '@superone/shared/mention-search-debounce'
import {
  SESSION_MENTION_SEARCH_LIMIT,
  hostLocalProjectPaths,
  searchSessionMentions,
  type ParsedSessionMentionQuery,
} from './session-mention-query'

export function useMentionSessionSearch(params: {
  parsedSessionQuery: ParsedSessionMentionQuery | null
  directSearch: boolean
  query: string
  activeProject: string | null | undefined
  isRemoteHost: boolean
}) {
  const { parsedSessionQuery, directSearch, query, activeProject, isRemoteHost } = params
  const [sessionRows, setSessionRows] = useState<PinnedSessionEntry[]>([])
  const [sessionLoading, setSessionLoading] = useState(false)
  const [sessionSettledFor, setSessionSettledFor] = useState<string | null>(null)
  const genRef = useRef(0)

  useEffect(() => {
    const portal = parsedSessionQuery
    const plain = !portal && directSearch
    const gen = ++genRef.current
    if (!portal && !plain) {
      setSessionRows([])
      setSessionLoading(false)
      setSessionSettledFor(query)
      return
    }
    const titleQuery = portal ? portal.titleQuery : query.trim()
    const limit = portal ? SESSION_MENTION_SEARCH_LIMIT : PLAIN_MENTION_GROUP_LIMIT
    const paths = portal?.projects ? hostLocalProjectPaths(portal.projects) : undefined
    setSessionLoading(true)
    setSessionSettledFor(null)
    const timer = setTimeout(() => {
      void searchSessionMentions(activeProject || '', titleQuery, limit, paths)
        .then((rows) => {
          if (gen !== genRef.current) return
          setSessionRows(rows)
          setSessionLoading(false)
          setSessionSettledFor(query)
        })
        .catch(() => {
          if (gen !== genRef.current) return
          setSessionRows([])
          setSessionLoading(false)
          setSessionSettledFor(query)
        })
    }, titleQuery ? mentionSearchDebounceMs(isRemoteHost) : 0)
    return () => clearTimeout(timer)
  }, [parsedSessionQuery, directSearch, query, activeProject, isRemoteHost])

  return { sessionRows, sessionLoading, sessionSettledFor }
}

export function useMentionFileSearch(params: {
  query: string
  fileRoot: string | null
  additionalDirs: string[]
  agentEntries: Array<{ name: string; model: string }>
  isBrowseMode: boolean
  scopeDir: string | undefined
  isPortalMode: boolean
  skipFiles: boolean
  isRemoteHost: boolean
}) {
  const {
    query,
    fileRoot,
    additionalDirs,
    agentEntries,
    isBrowseMode,
    scopeDir,
    isPortalMode,
    skipFiles,
    isRemoteHost,
  } = params
  const [dirEntries, setDirEntries] = useState<ListDirEntry[]>([])
  const [searchResults, setSearchResults] = useState<MentionSearchItem[]>([])
  const [fileFallback, setFileFallback] = useState(false)
  const [searchCompleted, setSearchCompleted] = useState(false)
  const [completedQuery, setCompletedQuery] = useState<string | null>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const requestIdRef = useRef(0)
  const lastFetchRef = useRef<{ root: string | null; scope: string | undefined; browse: boolean }>({
    root: null,
    scope: undefined,
    browse: true,
  })

  useEffect(() => {
    const requestId = ++requestIdRef.current
    setSearchCompleted(false)
    setCompletedQuery(null)
    setFileFallback(false)
    if (debounceRef.current) clearTimeout(debounceRef.current)

    const finish = (forQuery: string, apply: () => void) => {
      if (requestId !== requestIdRef.current) return
      apply()
      setCompletedQuery(forQuery)
      setSearchCompleted(true)
    }
    const stale = () => requestId !== requestIdRef.current

    if (isPortalMode || skipFiles) {
      lastFetchRef.current = { root: fileRoot, scope: scopeDir, browse: isBrowseMode }
      setDirEntries([])
      setSearchResults([])
      finish(query, () => {})
      return
    }

    const prevFetch = lastFetchRef.current
    const sameSearchScope = !isBrowseMode
      && !prevFetch.browse
      && prevFetch.root === fileRoot
      && prevFetch.scope === scopeDir
    lastFetchRef.current = { root: fileRoot, scope: scopeDir, browse: isBrowseMode }

    if (!sameSearchScope) {
      setDirEntries([])
      setSearchResults([])
    }

    const searchUnscoped = (needle: string) => {
      if (!fileRoot) return Promise.resolve([] as MentionSearchItem[])
      return window.environment.searchMentions(fileRoot, needle, agentEntries, additionalDirs)
    }
    const finishFallback = (forQuery: string, results: MentionSearchItem[]) => {
      finish(forQuery, () => {
        setDirEntries([])
        setSearchResults(results)
        setFileFallback(true)
      })
    }

    if (isBrowseMode) {
      if (!fileRoot) {
        finish(query, () => {})
        return
      }
      if (!query) {
        window.environment.listDirectory(fileRoot, query)
          .then((entries) => { if (!stale()) finish(query, () => setDirEntries(entries)) })
          .catch(() => { if (!stale()) finish(query, () => setDirEntries([])) })
        return
      }
      const browseQuery = query
      const fallback = () => {
        searchUnscoped(browseQuery)
          .then((results) => { if (!stale()) finishFallback(browseQuery, results) })
          .catch(() => { if (!stale()) finishFallback(browseQuery, []) })
      }
      window.environment.listDirectory(fileRoot, browseQuery)
        .then((entries) => {
          if (stale()) return
          if (entries.length > 0) {
            finish(browseQuery, () => {
              setDirEntries(entries)
              setSearchResults([])
            })
            return
          }
          fallback()
        })
        .catch(() => { if (!stale()) fallback() })
      return
    }

    const searchForQuery = query
    const searchScope = scopeDir
    const searchNeedle = scopeDir ? query.slice(scopeDir.length) : query
    debounceRef.current = setTimeout(() => {
      if (stale()) return
      if (!fileRoot) {
        finish(searchForQuery, () => setSearchResults([]))
        return
      }
      const fallback = () => {
        searchUnscoped(searchForQuery)
          .then((results) => { if (!stale()) finishFallback(searchForQuery, results) })
          .catch(() => { if (!stale()) finishFallback(searchForQuery, []) })
      }
      window.environment.searchMentions(fileRoot, searchNeedle, agentEntries, additionalDirs, searchScope)
        .then((results) => {
          if (stale()) return
          if (results.length === 0 && searchScope && searchForQuery.trim()) {
            fallback()
            return
          }
          finish(searchForQuery, () => {
            setSearchResults(results)
            setDirEntries([])
          })
        })
        .catch(() => {
          if (stale()) return
          if (searchScope && searchForQuery.trim()) {
            fallback()
            return
          }
          finish(searchForQuery, () => setSearchResults([]))
        })
    }, mentionSearchDebounceMs(isRemoteHost))
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [query, fileRoot, additionalDirs, agentEntries, isBrowseMode, scopeDir, isPortalMode, skipFiles, isRemoteHost])

  return { dirEntries, searchResults, fileFallback, searchCompleted, completedQuery }
}
