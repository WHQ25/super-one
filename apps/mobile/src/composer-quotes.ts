import { useCallback, useRef, useState } from 'react'
import type { ChatMessage } from '@superone/shared/agent-types'
import type { ReplyCommentMark } from '@superone/ui/components/annotations/reply-comment-marks'

/** A comment the next turn sends: the desktop's `ReplyComment`, written in the native note. */
export interface ComposerComment extends ReplyCommentMark {
  /** The passage as Add to Chat quotes it (a reply's Markdown, or a file quote). */
  quote: string
  text: string
}

/** What the next turn quotes besides its text: Add to Chat selections and comments. */
export interface ComposerQuotes {
  userSelections: string[]
  replyComments: ComposerComment[]
}

export const EMPTY_COMPOSER_QUOTES: ComposerQuotes = { userSelections: [], replyComments: [] }

export function hasComposerQuotes(quotes: ComposerQuotes): boolean {
  return quotes.userSelections.length > 0 || quotes.replyComments.length > 0
}

export function newCommentId(): string {
  return `reply-comment-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

/** The message's display fields for a send; absent when there is nothing to quote. */
export function quotesForSend(quotes: ComposerQuotes): Pick<ChatMessage, 'userSelections' | 'replyComments'> {
  return {
    ...(quotes.userSelections.length ? { userSelections: quotes.userSelections } : {}),
    ...(quotes.replyComments.length ? { replyComments: quotes.replyComments.map(({ quote, text }) => ({ quote, text })) } : {}),
  }
}

/**
 * A sent message's quotes back in the composer (Edit on a failed or queued
 * message). The message kept no anchors, so its comments return as chips that
 * paint nothing on the transcript.
 */
export function quotesFromMessage(message: Pick<ChatMessage, 'userSelections' | 'replyComments'>): ComposerQuotes {
  return {
    userSelections: message.userSelections ?? [],
    replyComments: (message.replyComments ?? []).map((comment) => ({ id: newCommentId(), messageId: null, anchorText: '', ...comment })),
  }
}

/** The composer's quotes, with a ref for sends that read them after an await. */
export function useComposerQuotes() {
  const [quotes, setState] = useState<ComposerQuotes>(EMPTY_COMPOSER_QUOTES)
  const ref = useRef(quotes)
  const set = useCallback((next: ComposerQuotes | ((current: ComposerQuotes) => ComposerQuotes)) => {
    ref.current = typeof next === 'function' ? next(ref.current) : next
    setState(ref.current)
  }, [])
  const addSelection = useCallback((text: string) => {
    const quote = text.trim()
    if (quote) set((q) => ({ ...q, userSelections: [...q.userSelections, quote] }))
  }, [set])
  const removeSelectionAt = useCallback((index: number) => {
    set((q) => ({ ...q, userSelections: q.userSelections.filter((_, i) => i !== index) }))
  }, [set])
  const clearSelections = useCallback(() => { set((q) => ({ ...q, userSelections: [] })) }, [set])
  const addComment = useCallback((comment: ComposerComment) => {
    set((q) => ({ ...q, replyComments: [...q.replyComments, comment] }))
  }, [set])
  const updateComment = useCallback((id: string, text: string) => {
    set((q) => ({ ...q, replyComments: q.replyComments.map((c) => (c.id === id ? { ...c, text } : c)) }))
  }, [set])
  const removeComment = useCallback((id: string) => {
    set((q) => ({ ...q, replyComments: q.replyComments.filter((c) => c.id !== id) }))
  }, [set])
  const clearComments = useCallback(() => { set((q) => ({ ...q, replyComments: [] })) }, [set])
  /** Drop what a send took, keeping anything added while it was in flight. */
  const clearSent = useCallback((sent: ComposerQuotes) => {
    set((q) => ({
      userSelections: q.userSelections.filter((s) => !sent.userSelections.includes(s)),
      replyComments: q.replyComments.filter((c) => !sent.replyComments.includes(c)),
    }))
  }, [set])
  return { quotes, ref, set, addSelection, removeSelectionAt, clearSelections, addComment, updateComment, removeComment, clearComments, clearSent }
}

export type ComposerQuotesState = ReturnType<typeof useComposerQuotes>
