import { useCallback, useEffect, useState } from 'react'
import type { PredecessorTranscriptState } from '@superone/chat-view'
import type { RelayClient } from '@superone/relay-client'
import type { ChatMessage } from '@superone/shared/agent-types'

type LoadResult = {
  messages?: ChatMessage[]
  state?: { stored?: { title?: string | null } }
}

type SessionMetaResult = {
  title?: string | null
}

function readTitle(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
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
      const rpcOptions = environmentId ? { environmentId } : {}
      const [result, meta] = await Promise.all([
        client.rpc<LoadResult>(
          'session.load',
          { sessionId: predecessorId, includeState: false, full: true },
          rpcOptions,
        ),
        client.rpc<SessionMetaResult | null>(
          'session.get',
          { sessionId: predecessorId, includeTranscript: false },
          rpcOptions,
        ).catch(() => null),
      ])
      setLoaded({
        key: scopeKey,
        sessionId: predecessorId,
        title: readTitle(result?.state?.stored?.title) ?? readTitle(meta?.title),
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
        title: readTitle(title) ?? readTitle(current?.title),
        messages: current?.messages ?? [],
        loading,
        error: current?.error ?? null,
        loaded: Boolean(current),
      }
    : null

  return { state, retry: load }
}
