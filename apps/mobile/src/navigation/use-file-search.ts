import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { RelayClient } from '@superone/relay-client'
import type { FileSearchResult } from '@superone/shared/agent-types'
import { projectRpc } from '../project-rpc'
import { useDepsChanged } from '../use-deps-changed'

const DEBOUNCE_MS = 200

/**
 * Fuzzy file search under one root, matching the desktop file-tree search.
 *
 * Debounced because every keystroke is a round trip to the desktop; on a relay
 * connection that is the difference between a search box and a stutter.
 */
export function useFileSearch(clientRef: RefObject<RelayClient | null>, root: string) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<FileSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(false)
  const generation = useRef(0)

  // A cleared query (or no root) clears the results; anything else is searching.
  const searchChanged = useDepsChanged([query, root])
  if (searchChanged) {
    if (!query.trim() || !root) {
      setResults([])
      setSearched(false)
      setSearching(false)
    } else {
      setSearching(true)
    }
  }
  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed || !root) {
      generation.current++
      return
    }
    const request = ++generation.current
    const timer = setTimeout(() => {
      const client = clientRef.current
      if (!client) return
      void projectRpc(client, root, 'files.search', { query: trimmed, limit: 40 }).then((response) => {
        if (request !== generation.current) return
        setResults((response as { results?: FileSearchResult[] }).results ?? [])
        setSearched(true)
        setSearching(false)
      }).catch(() => {
        if (request !== generation.current) return
        setResults([])
        setSearched(true)
        setSearching(false)
      })
    }, DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [clientRef, query, root])

  const reset = useCallback(() => {
    generation.current++
    setQuery('')
    setResults([])
    setSearched(false)
    setSearching(false)
  }, [])

  return { query, setQuery, results, searching, searched, reset }
}
