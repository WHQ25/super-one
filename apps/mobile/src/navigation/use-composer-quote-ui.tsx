import { useEffect, useMemo, useState, type RefObject } from 'react'
import type { WebView } from 'react-native-webview'
import type { HostInbound, StartCommentPayload } from '@superone/chat-view'
import { newCommentId, useComposerQuotes, type ComposerComment } from '../composer-quotes'
import { injectHostMessage, type NativeActionPorts } from '../native-actions'
import { stickyForComment, stickyForDraft } from '@superone/ui/lib/annotations/sticky-palette'
import { CommentNoteEditor, type CommentNote } from '../ui/comment-note'
import { ComposerQuoteChips } from '../ui/composer-quote-chips'

/** An open note; a new one remembers where its passage paints. */
type OpenNote = CommentNote & { anchor: StartCommentPayload['anchor'] }

/**
 * The composer's Add to Chat quotes and comments, end to end: the chips, the
 * note sheet, the document ports the selection menu calls, and the strokes the
 * chat document paints for them.
 */
export function useComposerQuoteUi(webRef: RefObject<WebView | null>) {
  const quotes = useComposerQuotes()
  const [note, setNote] = useState<OpenNote | null>(null)
  const { replyComments } = quotes.quotes

  const commentsMessage = useMemo<HostInbound>(() => ({
    type: 'setComments',
    comments: replyComments.map(({ id, messageId, anchorText, surface, quote }) => ({ id, messageId, anchorText, quote, ...(surface ? { surface } : {}) })),
    draft: note && note.id === undefined ? note.anchor : null,
    draftQuote: note && note.id === undefined ? note.quote : null,
    editingId: note?.id ?? null,
  }), [replyComments, note])
  useEffect(() => { injectHostMessage(webRef, commentsMessage) }, [webRef, commentsMessage])

  const openComment = (id: string) => {
    const comment = quotes.ref.current.replyComments.find((c) => c.id === id)
    if (comment) setNote({ id, quote: comment.quote, text: comment.text, anchor: null })
  }
  const ports: Required<Pick<NativeActionPorts, 'addSelectionToChat' | 'startComment' | 'openComment'>> = {
    addSelectionToChat: async (text, messageId) => { quotes.addSelection(text, messageId) },
    startComment: async ({ quote, anchor }) => { setNote({ quote, text: '', anchor }) },
    openComment: async (id) => { openComment(id) },
  }

  const save = (current: OpenNote, text: string) => {
    if (current.id !== undefined) quotes.updateComment(current.id, text)
    else {
      // A file passage has no transcript home: it is listed and sent, never painted.
      const where: Pick<ComposerComment, 'messageId' | 'anchorText' | 'surface'> = current.anchor ?? { messageId: null, anchorText: '', surface: 'code' }
      quotes.addComment({ id: newCommentId(), ...where, quote: current.quote, text })
    }
    setNote(null)
  }

  const chips = (
    <ComposerQuoteChips quotes={quotes.quotes} onRemoveSelection={quotes.removeSelectionAt} onClearSelections={quotes.clearSelections}
      onOpenComment={openComment} onRemoveComment={quotes.removeComment} onClearComments={quotes.clearComments} />
  )
  // The note wears its pin's color: its place in the list, or the next free one.
  const swatch = note?.id !== undefined ? stickyForComment(note.id, replyComments) : stickyForDraft(replyComments.length)
  const sheet = note ? (
    <CommentNoteEditor key={note.id ?? 'new'} note={note} swatch={swatch} onDismiss={() => setNote(null)} onSave={(text) => save(note, text)}
      onDelete={() => { if (note.id !== undefined) quotes.removeComment(note.id); setNote(null) }} />
  ) : null

  return { ...quotes, ports, chips, sheet, commentsMessage }
}
