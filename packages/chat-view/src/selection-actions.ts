import { useCallback, useEffect, useRef } from 'react'
import { replyCommentAnchor, type ReplyCommentAnchor } from '@superone/ui/lib/annotations/reply-comment-anchor'
import { markdownOfRange } from '@superone/ui/lib/selection/selection-markdown'
import { requestNative } from './bridge'
import { useLatestRef } from './presenters/use-latest-ref'

/** The items of the native selection menu the phone shows instead of the system's. */
export type SelectionAction = 'copy' | 'addToChat' | 'addComment'

/** A selection as each menu item uses it. */
export interface CapturedSelection {
  copyText: string
  /** What Add to Chat quotes and a comment cites. */
  quoteText: string
  /** Where a transcript comment paints; null for a passage with no transcript home (a file). */
  anchor: ReplyCommentAnchor | null
}

/** What `startComment` hands the shell: the note's quote, and where to paint it. */
export interface StartCommentPayload {
  quote: string
  anchor: ReplyCommentAnchor | null
}

/** A transcript selection, quoted the way the desktop's Add to Chat quotes it (a reply as Markdown). */
export function captureTranscriptSelection(selection: Selection, root: HTMLElement): CapturedSelection | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return null
  const text = (markdownOfRange(range) ?? selection.toString()).trim()
  if (!text) return null
  return { copyText: text, quoteText: text, anchor: replyCommentAnchor(selection, root) }
}

/**
 * Runs a native menu item on the selection it was opened for. The menu reports
 * only which item was tapped, and by the time that reaches this document the
 * shell may already have closed its action mode and collapsed the selection,
 * so the last selection `capture` accepted is kept until an item uses it.
 */
export function useSelectionActions(capture: (selection: Selection) => CapturedSelection | null): (action: SelectionAction) => void {
  const last = useRef<CapturedSelection | null>(null)
  const captureRef = useLatestRef(capture)
  useEffect(() => {
    const onChange = () => {
      const selection = document.getSelection()
      const captured = selection ? captureRef.current(selection) : null
      if (captured) last.current = captured
    }
    document.addEventListener('selectionchange', onChange)
    return () => document.removeEventListener('selectionchange', onChange)
  }, [captureRef])

  return useCallback((action: SelectionAction) => {
    const selection = document.getSelection()
    const captured = (selection ? captureRef.current(selection) : null) ?? last.current
    last.current = null
    selection?.removeAllRanges()
    if (!captured) return
    if (action === 'copy') requestNative('copyText', { text: captured.copyText })
    else if (action === 'addToChat') requestNative('addSelectionToChat', {
      text: captured.quoteText,
      ...(captured.anchor?.messageId ? { messageId: captured.anchor.messageId } : {}),
    })
    else requestNative('startComment', { quote: captured.quoteText, anchor: captured.anchor } satisfies StartCommentPayload)
  }, [captureRef])
}
