import { useCallback, useEffect, useState } from 'react'
import type { PredecessorTranscriptState } from '@superone/chat-view'
import type { RelayClient } from '@superone/relay-client'
import type { ChatMessage } from '@superone/shared/agent-types'

type LoadResult = {
  messages?: ChatMessage[]
  state?: { stored?: { title?: string | null } }
}

export function usePredecessorTranscript(input: {
  clientRef: { readonly current: Pick<RelayClient, 'rpc'> | null }
  connected: boolean
  environmentId: string | null
  predecessorId: string | null
  title?: string | null
}) {
  const { clientRef, connected, environmentId, predecessorId, title } = input
  const scopeKey = predecessorId ? `${environmentId ?? ''}:${predecessorId}` : null
  const [loaded, setLoaded] = useState<{
    key: string
    sessionId: string
    title: string | null
    messages: ChatMessage[]
    error: string | null
  } | null>(null)
  const [loadingKey, setLoadingKey] = useState<string | null>(null)

  const load = useCallback(async () => {
    const client = clientRef.current
    if (!connected || !client || !predecessorId || !scopeKey) return
    setLoadingKey(scopeKey)
    try {
      const result = await client.rpc<LoadResult>(
        'session.load',
        { sessionId: predecessorId, includeState: false, full: true },
        environmentId ? { environmentId } : {},
      )
      setLoaded({
        key: scopeKey,
        sessionId: predecessorId,
        title: result?.state?.stored?.title ?? null,
        messages: Array.isArray(result?.messages) ? result.messages : [],
        error: null,
      })
    } catch (err) {
      setLoaded({
        key: scopeKey,
        sessionId: predecessorId,
        title: null,
        messages: [],
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setLoadingKey((current) => (current === scopeKey ? null : current))
    }
  }, [clientRef, connected, environmentId, predecessorId, scopeKey])

  const current = scopeKey && loaded?.key === scopeKey ? loaded : null
  const loading = Boolean(scopeKey && loadingKey === scopeKey)

  useEffect(() => {
    if (!connected || !scopeKey || current || loading) return
    void load()
  }, [connected, current, load, loading, scopeKey])

  const state: PredecessorTranscriptState | null = predecessorId
    ? {
        sessionId: predecessorId,
        title: title ?? current?.title ?? null,
        messages: current?.messages ?? [],
        loading,
        error: current?.error ?? null,
        loaded: Boolean(current),
      }
    : null

  return { state, retry: load }
}
