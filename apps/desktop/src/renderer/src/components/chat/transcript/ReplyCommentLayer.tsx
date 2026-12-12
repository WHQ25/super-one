import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { useActiveSession, useChatStore, useSessionScope, type ReplyComment } from '@/stores/chat'
import { useIsDark } from '@/hooks/use-is-dark'
import type { ViewportCorner } from '@superone/ui/lib/annotations/annotation-dom'
import type { ReplyCommentAnchor } from '@superone/ui/lib/annotations/reply-comment-anchor'
import { StickyNoteEditor } from '@superone/ui/components/annotations/sticky-visuals'
import {
  REPLY_COMMENT_DRAFT_KEY,
  REPLY_COMMENT_PIN,
  ReplyCommentMarks,
  replyCommentSwatch,
  useReplyCommentMarks,
} from '@superone/ui/components/annotations/reply-comment-marks'
import { newReplyCommentId } from '@/stores/chat-store/helpers/reply-comments'
import { onReplyCommentEditRequest } from './reply-comment-target'

export interface ReplyCommentAdapter {
  comments: ReplyComment[]
  add: (comment: ReplyComment) => void
  update: (id: string, text: string) => void
  remove: (id: string) => void
}

/** A selection about to be commented on: where it is, and how it quotes. */
export type ReplyCommentDraft = ReplyCommentAnchor & { quote: string }

export interface ReplyCommentLayerHandle {
  /** Turn a selection into a highlighted draft with its note open. */
  startDraft: (draft: ReplyCommentDraft) => void
}

/** An open note: a new draft, or a saved comment (`id`) being edited. */
type Note = ReplyCommentDraft & { id?: string; text: string }

const NOTE_WIDTH = 202
/** The open note's rendered height (its 190px sheet plus skew and shadow). */
const NOTE_HEIGHT = 200
/** Room between the pin and a note opened below it. */
const NOTE_GAP = 14
const EMPTY_COMMENTS: ReplyComment[] = []

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p
  }
  return null
}

/**
 * Where the open note goes in layer coordinates: below its pin, or above the
 * highlight when the transcript's visible bottom (the composer's top edge)
 * would cover it and there is room above.
 */
function notePosition(pin: ViewportCorner, root: HTMLElement, origin: DOMRect): ViewportCorner {
  const left = Math.max(8, Math.min(pin.left - 12, root.clientWidth - NOTE_WIDTH - 12))
  const below = pin.top + REPLY_COMMENT_PIN + NOTE_GAP
  const viewport = scrollParent(root)?.getBoundingClientRect()
  if (!viewport) return { top: below, left }
  const visibleTop = viewport.top - origin.top
  const visibleBottom = viewport.bottom - origin.top
  const above = pin.top - NOTE_HEIGHT
  const flip = below + NOTE_HEIGHT > visibleBottom && above >= visibleTop
  return { top: flip ? above : below, left }
}

/**
 * Highlighter strokes, mini Post-it pins and the open note for comments on
 * the transcript — plan review's sticky notes, laid over it.
 */
export function ReplyCommentLayer({
  rootRef,
  ref,
  replyCommentStore,
}: {
  rootRef: RefObject<HTMLElement | null>
  ref: Ref<ReplyCommentLayerHandle>
  replyCommentStore?: ReplyCommentAdapter
}) {
  const { t } = useTranslation()
  const isDark = useIsDark()
  const scope = useSessionScope()
  const sessionComments = useActiveSession((s) => s.replyComments ?? EMPTY_COMMENTS)
  const storeActions = useChatStore(useShallow((s) => ({
    add: s.addReplyComment,
    update: s.updateReplyComment,
    remove: s.removeReplyComment,
  })))
  const comments = replyCommentStore?.comments ?? sessionComments
  const layerRef = useRef<HTMLDivElement>(null)
  const [note, setNoteState] = useState<Note | null>(null)
  // Mirrors each update as it is requested, not when it renders: blur can fire while
  // the note unmounts after Escape, before any effect of that commit has run.
  const noteRef = useRef<Note | null>(null)
  const setNote = useCallback((next: Note | null | ((current: Note | null) => Note | null)) => {
    const value = typeof next === 'function' ? next(noteRef.current) : next
    noteRef.current = value
    setNoteState(value)
  }, [])

  useImperativeHandle(ref, () => ({
    startDraft: (draft) => setNote({ ...draft, text: '' }),
  }), [setNote])

  const openSaved = useCallback((comment: ReplyComment) => {
    setNote({ ...comment })
  }, [setNote])

  const openById = useCallback((id: string) => {
    const comment = comments.find((c) => c.id === id)
    if (comment && comment.surface !== 'code') openSaved(comment)
  }, [comments, openSaved])

  useEffect(() => onReplyCommentEditRequest(openById), [openById])

  const openKey = note ? note.id ?? REPLY_COMMENT_DRAFT_KEY : null
  const draft = note && !note.id ? note : null
  const layout = useReplyCommentMarks({ rootRef, layerRef, comments, draft, openKey, onOpen: openById, placeNote: notePosition })

  const target = scope ?? undefined
  const addComment = useCallback(
    (comment: ReplyComment) => {
      if (replyCommentStore) replyCommentStore.add(comment)
      else storeActions.add(comment, target)
    },
    [replyCommentStore, storeActions, target],
  )
  const updateComment = useCallback(
    (id: string, text: string) => {
      if (replyCommentStore) replyCommentStore.update(id, text)
      else storeActions.update(id, text, target)
    },
    [replyCommentStore, storeActions, target],
  )
  const removeComment = useCallback(
    (id: string) => {
      if (replyCommentStore) replyCommentStore.remove(id)
      else storeActions.remove(id, target)
    },
    [replyCommentStore, storeActions, target],
  )

  const save = useCallback((current: Note) => {
    const text = current.text.trim()
    if (current.id) {
      if (text) updateComment(current.id, text)
      else removeComment(current.id)
    } else if (text) {
      addComment({
        id: newReplyCommentId(),
        messageId: current.messageId,
        anchorText: current.anchorText,
        quote: current.quote,
        text,
      })
    }
    setNote(null)
  }, [addComment, removeComment, updateComment, setNote])

  useEffect(() => {
    if (!note) return
    const onKeyDown = (e: KeyboardEvent) => {
      const el = document.activeElement
      if (!(el instanceof HTMLTextAreaElement) || el.dataset.planDraft === undefined || !layerRef.current?.contains(el)) return
      if (e.key === 'Enter') {
        // Keep the composer from sending; ⌘/Ctrl+Enter saves the note.
        e.stopPropagation()
        if ((e.metaKey || e.ctrlKey) && !e.isComposing) {
          e.preventDefault()
          save(note)
        }
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setNote(null)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [note, save, setNote])

  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0">
      <ReplyCommentMarks
        layout={layout}
        comments={comments}
        isDark={isDark}
        openKey={openKey}
        pinLabel={(swatch) => `${t('chat.plan.comments')} · ${swatch.label}`}
        onOpen={openById}
      />
      {note && openKey && layout.note && (
        <div
          data-plan-sticky-ui
          className="pointer-events-auto absolute z-10"
          style={{ top: layout.note.top, left: layout.note.left }}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
        >
          <StickyNoteEditor
            key={openKey}
            swatch={replyCommentSwatch(openKey, comments)}
            isDark={isDark}
            autoFocus
            value={note.text}
            placeholder={t('chat.plan.commentPlaceholder')}
            dismissLabel={note.id ? t('chat.plan.removeComment') : t('chat.plan.cancelComment')}
            onChange={(text) => setNote((n) => (n ? { ...n, text } : n))}
            onDismiss={() => {
              if (note.id) removeComment(note.id)
              setNote(null)
            }}
            onCommit={() => {
              const current = noteRef.current
              if (current) save(current)
            }}
          />
        </div>
      )}
    </div>
  )
}
