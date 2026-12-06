import { useEffect, useMemo, useRef, useState } from 'react'
import { mentionSearchDebounceMs } from '@superone/shared/mention-search-debounce'
import {
  enabledGitMentionPortals,
  gitMentionSearchKinds,
  isGitHubRefKind,
  PLAIN_GIT_MENTION_KINDS,
  type GitMentionPortal,
} from '@superone/shared/git-mention-query'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { PLAIN_MENTION_GROUP_LIMIT, shouldDirectSearch } from '@superone/shared/mention-direct-search'
import {
  loadGitMentionRefsForKinds,
  parseGitMentionQuery,
  type GitMentionRef,
  type GitMentionRefsUnavailable,
  type ParsedGitMentionQuery,
} from './git-mention-query'
import { useGitMentionCapabilities } from './use-git-mention-capabilities'

/** Whether the "Git" built-in row can be entered at all for this root. */
export type GitMentionAvailability = 'unknown' | 'ready' | 'not-repo' | 'unsupported'

export interface GitMentionState {
  parsed: ParsedGitMentionQuery | null
  isGitMode: boolean
  availability: GitMentionAvailability
  /** Whether the "GitHub" built-in row can be entered: `gh` signed in, GitHub remote present. */
  githubAvailable: boolean
  /** Portals whose grammar is on for this root. Unknown keeps every portal on. */
  portals: readonly GitMentionPortal[]
  /**
   * Portal refs, or the plain-`@` branch / tag / worktree rows. The two never
   * apply to the same query.
   */
  refs: GitMentionRef[]
  loading: boolean
  /** The ref list belongs to the current query. False while a probe or fetch is still out. */
  settled: boolean
  /** Set when a list request came back unusable; cleared on the next good page. */
  unavailable: GitMentionRefsUnavailable | null
  /** Probe this root again. The disabled portal row's recheck control. */
  recheck: () => void
  rechecking: boolean
}

/**
 * State for `@git` / `@gh`, and for the git rows a plain `@foo` mixes in.
 * A generation counter drops responses from a superseded keystroke.
 */
type GitMentionCaps = ReturnType<typeof useGitMentionCapabilities>['caps']

type GitMentionRequest =
  | { kind: 'empty'; settled: boolean }
  | { kind: 'load'; fileRoot: string; kinds: Parameters<typeof loadGitMentionRefsForKinds>[1]; refQuery: string; perKindLimit?: number }

/** What a query asks of the ref lists: nothing (settled or not yet), or one load. */
function gitMentionRequest(
  query: string,
  portals: readonly GitMentionPortal[],
  caps: GitMentionCaps,
  fileRoot: string | null,
): GitMentionRequest {
  const parsed = parseGitMentionQuery(query, portals)
  if (parsed) {
    const kinds = gitMentionSearchKinds(parsed)
    if (!fileRoot || kinds.length === 0) return { kind: 'empty', settled: true }
    return { kind: 'load', fileRoot, kinds, refQuery: parsed.refQuery }
  }
  if (!shouldDirectSearch(query, portals)) return { kind: 'empty', settled: true }
  // Caps still loading: an empty ref list is not an answer yet.
  if (caps == null) return { kind: 'empty', settled: false }
  if (caps.repo !== 'ready' || !fileRoot) return { kind: 'empty', settled: true }
  return { kind: 'load', fileRoot, kinds: [...PLAIN_GIT_MENTION_KINDS], refQuery: query.trim(), perKindLimit: PLAIN_MENTION_GROUP_LIMIT }
}

export function useGitMention(query: string, fileRoot: string | null): GitMentionState {
  const { caps, recheck, rechecking } = useGitMentionCapabilities(fileRoot)
  const portals = useMemo(() => enabledGitMentionPortals(caps), [caps])
  const parsed = useMemo(() => parseGitMentionQuery(query, portals), [query, portals])
  const [availability, setAvailability] = useState<GitMentionAvailability>(caps?.repo ?? 'unknown')
  const [githubAvailable, setGithubAvailable] = useState(caps?.github ?? false)
  const [refs, setRefs] = useState<GitMentionRef[]>([])
  const [loading, setLoading] = useState(false)
  const [settledFor, setSettledFor] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState<GitMentionRefsUnavailable | null>(null)
  const genRef = useRef(0)

  // New capabilities reset what the rows can enter, during render.
  const [capsFor, setCapsFor] = useState(caps)
  if (capsFor !== caps) {
    setCapsFor(caps)
    setAvailability(caps?.repo ?? 'unknown')
    setGithubAvailable(caps?.github ?? false)
  }

  // Each request starts during render: an empty answer lands at once; a load
  // keeps the previous refs until it answers (clearing them emptied the git
  // groups on every keystroke).
  const requestKey = [query, fileRoot, caps, portals]
  const [requestFor, setRequestFor] = useState<unknown[] | null>(null)
  if (!requestFor || requestKey.some((input, i) => input !== requestFor[i])) {
    setRequestFor(requestKey)
    const start = gitMentionRequest(query, portals, caps, fileRoot)
    if (start.kind === 'empty') {
      setRefs([])
      setLoading(false)
      setUnavailable(null)
      setSettledFor(start.settled ? query : null)
    } else {
      setLoading(true)
      setSettledFor(null)
    }
  }

  useEffect(() => {
    const gen = ++genRef.current
    const request = gitMentionRequest(query, portals, caps, fileRoot)
    if (request.kind === 'empty') return
    const { fileRoot: root, kinds, refQuery, perKindLimit } = request
    const isNetworkLookup = Boolean(parseRemoteProjectKey(root)) || kinds.some(isGitHubRefKind)
    const delayMs = refQuery ? mentionSearchDebounceMs(isNetworkLookup) : 0
    const timer = setTimeout(() => {
      void loadGitMentionRefsForKinds(root, kinds, refQuery, { perKindLimit })
        .then((result) => {
          if (gen !== genRef.current) return
          if (result.ok) {
            setRefs(result.refs)
            setUnavailable(null)
          } else {
            setRefs([])
            setUnavailable(result.reason)
            if (result.reason === 'not-repo' || result.reason === 'unsupported') setAvailability(result.reason)
            if (result.reason === 'gh-unavailable') setGithubAvailable(false)
          }
          setLoading(false)
          setSettledFor(query)
        })
        .catch(() => {
          if (gen !== genRef.current) return
          setRefs([])
          setUnavailable('error')
          setLoading(false)
          setSettledFor(query)
        })
    }, delayMs)
    return () => clearTimeout(timer)
  }, [query, fileRoot, caps, portals])

  return {
    parsed,
    isGitMode: parsed !== null,
    availability,
    githubAvailable,
    portals,
    refs,
    loading,
    settled: settledFor === query,
    unavailable,
    recheck,
    rechecking,
  }
}
