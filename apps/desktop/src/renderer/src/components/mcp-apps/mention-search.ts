import { useEffect, useRef, useState } from 'react'
import { MENTION_SEARCH_DEBOUNCE_MS } from '@superone/shared/mention-search-debounce'
import {
  MCP_MENTION_SEARCH_IDLE, mcpMentionSearchAnswered, mcpMentionSearchFailed, mcpMentionSearchStarted, type McpMentionSearchState,
} from '@superone/shared/mcp-app-mentions'
import type { McpAppRoute } from '../../lib/mcp-apps/desktop-executor'
import { rememberMcpMentionIcons } from './mention-icons'

const routeKey = (route: McpAppRoute) => JSON.stringify([route.projectPath, route.sessionId])

/** Debounced `mentions/search` across the session's servers; the newest query wins. */
export function useMcpMentionSearch(route: McpAppRoute | null, query: string, enabled: boolean): McpMentionSearchState {
  const key = route && enabled ? routeKey(route) : ''
  const [state, setState] = useState<McpMentionSearchState>(MCP_MENTION_SEARCH_IDLE)
  const generation = useRef(0)
  // Each new search shows as started (or idle without a route) while rendering.
  const [searchedFor, setSearchedFor] = useState<{ key: string; query: string } | null>(null)
  if (!searchedFor || searchedFor.key !== key || searchedFor.query !== query) {
    setSearchedFor({ key, query })
    setState(previous => key ? mcpMentionSearchStarted(key, previous) : MCP_MENTION_SEARCH_IDLE)
  }

  useEffect(() => {
    const gen = ++generation.current
    if (!key) return
    // `route` is read through `key`: a new object for the same session must not refetch.
    const [projectPath, sessionId] = JSON.parse(key) as [string, string]
    const timer = setTimeout(() => {
      void window.environment.mcpAppMentionSearch(projectPath, sessionId, query).then(result => {
        if (gen !== generation.current) return
        if (!result.ok) throw new Error(result.error.message)
        rememberMcpMentionIcons(result.value.sources)
        setState(mcpMentionSearchAnswered(key, result.value))
      }).catch(() => {
        if (gen !== generation.current) return
        setState(mcpMentionSearchFailed)
      })
    }, MENTION_SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [key, query])

  return state
}
