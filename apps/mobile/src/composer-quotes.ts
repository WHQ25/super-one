import { useCallback, useRef, useState } from 'react'
import type { ChatMessage } from '@superone/shared/agent-types'
import type { ReplyCommentMark } from '@superone/ui/components/annotations/reply-comment-marks'

export interface ComposerComment extends ReplyCommentMark {
  quote: string
  text: string
}

export interface ComposerSelectionEntry {
  text: string
  entryId?: string
}

export interface ComposerQuotes {
  userSelections: string[]
  selectionEntries?: ComposerSelectionEntry[]
  replyToEntryId?: string
  quoteText?: string
  replyComments: ComposerComment[]
}

export const EMPTY_COMPOSER_QUOTES: ComposerQuotes = { userSelections: [], selectionEntries: [], replyComments: [] }

export function hasComposerQuotes(quotes: ComposerQuotes): boolean {
  return quotes.userSelections.length > 0 || quotes.replyComments.length > 0
}

export function newCommentId(): string {
  return `reply-comment-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

function primaryPairedQuote(quotes: ComposerQuotes): { replyToEntryId: string; quoteText?: string } | null {
  const entries = quotes.selectionEntries
  if (entries?.length) {
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i]
      if (entry?.entryId) {
        return { replyToEntryId: entry.entryId, ...(entry.text ? { quoteText: entry.text } : {}) }
      }
    }
  }
  if (quotes.replyToEntryId) {
    return {
      replyToEntryId: quotes.replyToEntryId,
      ...(quotes.quoteText ? { quoteText: quotes.quoteText } : quotes.userSelections[0] ? { quoteText: quotes.userSelections[0] } : {}),
    }
  }
  return null
}

export function quotesForSend(quotes: ComposerQuotes): Pick<ChatMessage, 'userSelections' | 'replyComments' | 'replyToEntryId' | 'quoteText'> {
  const paired = primaryPairedQuote(quotes)
  return {
    ...(quotes.userSelections.length ? { userSelections: quotes.userSelections } : {}),
    ...(paired ? { replyToEntryId: paired.replyToEntryId, ...(paired.quoteText ? { quoteText: paired.quoteText } : {}) } : {}),
    ...(quotes.replyComments.length ? { replyComments: quotes.replyComments.map(({ quote, text }) => ({ quote, text })) } : {}),
  }
}

export function quotesFromMessage(message: Pick<ChatMessage, 'userSelections' | 'replyComments' | 'replyToEntryId' | 'quoteText'>): ComposerQuotes {
  const selections = message.userSelections ?? []
  const selectionEntries: ComposerSelectionEntry[] = selections.map((text, idx) => ({
    text,
    ...(message.replyToEntryId && (message.quoteText ? text === message.quoteText : idx === selections.length - 1)
      ? { entryId: message.replyToEntryId }
      : {}),
  }))
  return {
    userSelections: selections,
    selectionEntries,
    ...(message.replyToEntryId ? { replyToEntryId: message.replyToEntryId } : {}),
    ...(message.quoteText ? { quoteText: message.quoteText } : {}),
    replyComments: (message.replyComments ?? []).map((comment) => ({ id: newCommentId(), messageId: null, anchorText: '', ...comment })),
  }
}

export function useComposerQuotes() {
  const [quotes, setState] = useState<ComposerQuotes>(EMPTY_COMPOSER_QUOTES)
  const ref = useRef(quotes)
  const set = useCallback((next: ComposerQuotes | ((current: ComposerQuotes) => ComposerQuotes)) => {
    ref.current = typeof next === 'function' ? next(ref.current) : next
    setState(ref.current)
  }, [])
  const addSelection = useCallback((text: string, replyToEntryId?: string) => {
    const quote = text.trim()
    if (quote) {
      set((q) => {
        const entryId = replyToEntryId?.trim() || undefined
        const nextEntries: ComposerSelectionEntry[] = [
          ...(q.selectionEntries ?? q.userSelections.map((t) => ({ text: t }))),
          { text: quote, ...(entryId ? { entryId } : {}) },
        ]
        const paired = primaryPairedQuote({ ...q, selectionEntries: nextEntries })
        return {
          ...q,
          userSelections: [...q.userSelections, quote],
          selectionEntries: nextEntries,
          replyToEntryId: paired?.replyToEntryId,
          quoteText: paired?.quoteText,
        }
      })
    }
  }, [set])
  const removeSelectionAt = useCallback((index: number) => {
    set((q) => {
      const nextSelections = q.userSelections.filter((_, i) => i !== index)
      const prevEntries = q.selectionEntries ?? q.userSelections.map((t) => ({ text: t }))
      const nextEntries = prevEntries.filter((_, i) => i !== index)
      const paired = primaryPairedQuote({ ...q, userSelections: nextSelections, selectionEntries: nextEntries, replyToEntryId: undefined, quoteText: undefined })
      return {
        ...q,
        userSelections: nextSelections,
        selectionEntries: nextEntries,
        replyToEntryId: paired?.replyToEntryId,
        quoteText: paired?.quoteText,
      }
    })
  }, [set])
  const clearSelections = useCallback(() => {
    set((q) => ({ ...q, userSelections: [], selectionEntries: [], replyToEntryId: undefined, quoteText: undefined }))
  }, [set])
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
  const clearSent = useCallback((sent: ComposerQuotes) => {
    set((q) => {
      const prevEntries = q.selectionEntries ?? q.userSelections.map((t) => ({ text: t }))
      const remainingEntries = prevEntries.filter((entry) => !sent.userSelections.includes(entry.text))
      const remaining = remainingEntries.map((e) => e.text)
      const paired = primaryPairedQuote({ ...q, userSelections: remaining, selectionEntries: remainingEntries, replyToEntryId: undefined, quoteText: undefined })
      return {
        userSelections: remaining,
        selectionEntries: remainingEntries,
        ...(paired ? { replyToEntryId: paired.replyToEntryId, ...(paired.quoteText ? { quoteText: paired.quoteText } : {}) } : {}),
        replyComments: q.replyComments.filter((c) => !sent.replyComments.includes(c)),
      }
    })
  }, [set])
  return { quotes, ref, set, addSelection, removeSelectionAt, clearSelections, addComment, updateComment, removeComment, clearComments, clearSent }
}

export type ComposerQuotesState = ReturnType<typeof useComposerQuotes>
