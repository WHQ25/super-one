import { useEffect, useState } from 'react'
import { installHostBridge, postHost } from './bridge'
import { applyDocumentTheme, initialDocumentScheme, type DocumentTheme } from './document-theme'
import { applyDocumentViewport } from './document-viewport'
import type { HostInbound } from './protocol'
import { useSelectionActions, type CapturedSelection } from './selection-actions'
import { NO_TRANSCRIPT_COMMENTS, type TranscriptComments } from './TranscriptCommentLayer'
import { useLatestRef } from './presenters/use-latest-ref'

/**
 * The host side of a single-file page (`view-mode.ts`): theme, viewport, the
 * selection menu, and the file itself. `read` picks the file out of the
 * message that carries it; `capture` turns a selection in it into what the
 * menu items use. The host's loading cover comes down on the first frame with
 * the file in it.
 */
export function useDocumentHost<T>(
  read: (message: HostInbound) => T | undefined,
  capture: (selection: Selection, doc: T) => CapturedSelection | null,
): { doc: T | null; scheme: DocumentTheme['scheme']; comments: TranscriptComments } {
  const [theme, setTheme] = useState<DocumentTheme>(() => ({ hue: 250, scheme: initialDocumentScheme(document.documentElement) }))
  const [doc, setDoc] = useState<T | null>(null)
  const [comments, setComments] = useState<TranscriptComments>(NO_TRANSCRIPT_COMMENTS)
  const docRef = useLatestRef(doc)
  const readRef = useLatestRef(read)
  const runSelectionAction = useSelectionActions((selection) => docRef.current ? capture(selection, docRef.current) : null)

  useEffect(() => {
    const removeBridge = installHostBridge((message) => {
      if (message.type === 'setTheme') {
        setTheme((previous) => ({
          hue: typeof message.hue === 'number' ? message.hue : previous.hue,
          scheme: message.scheme ?? previous.scheme,
        }))
      } else if (message.type === 'setViewport') {
        applyDocumentViewport(message)
      } else if (message.type === 'selectionAction') {
        runSelectionAction(message.action)
      } else if (message.type === 'setComments') {
        setComments({
          comments: message.comments,
          draft: message.draft,
          draftQuote: message.draftQuote ?? null,
          editingId: message.editingId ?? null,
        })
      } else {
        const next = readRef.current(message)
        if (next !== undefined) setDoc(next)
      }
    })
    postHost({ type: 'ready' })
    return removeBridge
  }, [readRef, runSelectionAction])

  useEffect(() => {
    applyDocumentTheme(document.documentElement, document.body, theme)
  }, [theme])

  useEffect(() => {
    if (!doc) return
    const frame = requestAnimationFrame(() => postHost({ type: 'documentRendered' }))
    return () => cancelAnimationFrame(frame)
  }, [doc])

  return { doc, scheme: theme.scheme, comments }
}
