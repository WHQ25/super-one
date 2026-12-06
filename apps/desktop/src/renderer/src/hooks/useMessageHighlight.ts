import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatMessage } from '@superone/shared/agent-types'

export type MessageHighlightPhase = 'a' | 'b'

export const MESSAGE_HIGHLIGHT_DURATION_MS = 2200

export function escapeCssAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  return value.replace(/["\\]/g, '\\$&')
}

export function resolveVisibleMessageTargetId(
  messages: readonly ChatMessage[],
  messageId: string,
): string | null {
  for (const message of messages) {
    const notice = message.metadata?.botNotice
    if (notice?.kind === 'heartbeat' && notice.quiet && notice.replyMessageIds.includes(messageId)) {
      return message.id
    }
  }
  return messages.some((message) => message.id === messageId) ? messageId : null
}

export function useMessageHighlight(scopeKey?: string | null) {
  const [highlight, setHighlight] = useState<{ id: string; phase: MessageHighlightPhase } | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearHighlight = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setHighlight(null)
  }, [])

  const highlightMessage = useCallback((id: string) => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
    }
    setHighlight((prev) => ({
      id,
      phase: prev?.phase === 'a' ? 'b' : 'a',
    }))
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setHighlight(null)
    }, MESSAGE_HIGHLIGHT_DURATION_MS)
  }, [])

  // A new scope drops the highlight during render; its pending timer goes after commit.
  const [highlightScope, setHighlightScope] = useState(scopeKey)
  if (highlightScope !== scopeKey) {
    setHighlightScope(scopeKey)
    setHighlight(null)
  }
  useEffect(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [scopeKey])

  useEffect(() => () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
    }
  }, [])

  return {
    highlightedMessageId: highlight?.id ?? null,
    highlightPhase: highlight?.phase,
    highlightMessage,
    clearHighlight,
  }
}
