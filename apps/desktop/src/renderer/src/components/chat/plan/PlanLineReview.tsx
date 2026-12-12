import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import {
  selectionTextToLineRange,
  type PlanLineComment,
} from './plan-feedback'
import {
  applyStickyMarks,
  getDraftMarks,
  getMarkByCommentId,
  getMarksByCommentId,
  highlightBandsFromMarks,
  quoteFromLines,
  selectionTopRightViewport,
  type HighlightBand,
  type ViewportCorner,
} from '@superone/ui/lib/annotations/annotation-dom'
import {
  stickyForComment,
  stickyForDraft,
  type StickySwatch,
} from '@superone/ui/lib/annotations/sticky-palette'
import {
  MarkerStroke,
  StickyNoteEditor,
  StickyPinButton,
  markerBlendMode,
  strokeSeed,
} from '@superone/ui/components/annotations/sticky-visuals'
import { useIsDark } from '@/hooks/use-is-dark'
import { Z_CLASS } from '@/lib/z-layers'
import { CopyableMarkdown } from '../markdown/CopyableMarkdown'

export interface PlanLineReviewProps {
  planContent: string
  comments: PlanLineComment[]
  onCommentsChange: (next: PlanLineComment[]) => void
  onSelectionChange?: (hasSelection: boolean) => void
  idPrefix: string
}

type OpenNote = {
  mode: 'create' | 'edit'
  commentId?: string
  startLine: number
  endLine: number
  quote: string
  text: string
}

const PIN = 18

/**
 * Plan sticky comments with **viewport-fixed** pins at the selection top-right
 * (first client rect of the highlight mark) — avoids scroll-container offset bugs.
 */
export function PlanLineReview({
  planContent,
  comments,
  onCommentsChange,
  onSelectionChange,
  idPrefix,
}: PlanLineReviewProps) {
  const { t } = useTranslation()
  const isDark = useIsDark()
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [note, setNoteState] = useState<OpenNote | null>(null)
  /** commentId → viewport pin corner */
  const [pinPos, setPinPos] = useState<Record<string, ViewportCorner>>({})
  const [notePos, setNotePos] = useState<ViewportCorner | null>(null)
  /** Continuous pen strokes (saved + draft) with per-comment highlighter color */
  const [strokeBands, setStrokeBands] = useState<
    Array<{ key: string; bands: HighlightBand[]; swatch: StickySwatch }>
  >([])
  const [mdTick, setMdTick] = useState(0)
  // Mirrors each update as it is requested, not when it renders: the editor's
  // blur commits while it unmounts, before any effect of that commit has run.
  const noteRef = useRef<OpenNote | null>(null)
  const setNote = useCallback((next: OpenNote | null | ((current: OpenNote | null) => OpenNote | null)) => {
    const value = typeof next === 'function' ? next(noteRef.current) : next
    noteRef.current = value
    setNoteState(value)
  }, [])
  const saveNoteRef = useRef<(current: OpenNote) => void>(() => {})
  const markElsRef = useRef<Record<string, HTMLElement>>({})

  useEffect(() => {
    onSelectionChange?.(note != null)
  }, [note, onSelectionChange])

  const recomputePins = useCallback(() => {
    const root = contentRef.current
    const next: Record<string, ViewportCorner> = {}
    const strokes: Array<{ key: string; bands: HighlightBand[]; swatch: StickySwatch }> = []

    if (root) {
      for (const c of comments) {
        const fragments = getMarksByCommentId(root, c.id)
        const corner = selectionTopRightViewport(fragments, PIN)
        if (corner) next[c.id] = corner
        const bands = highlightBandsFromMarks(fragments)
        if (bands.length) {
          strokes.push({
            key: c.id,
            bands,
            swatch: stickyForComment(c.id, comments),
          })
        }
      }
      const draftFragments = getDraftMarks(root)
      if (draftFragments.length) {
        strokes.push({
          key: '__draft__',
          bands: highlightBandsFromMarks(draftFragments),
          swatch: stickyForDraft(comments.length),
        })
      }
    }
    for (const [id, mark] of Object.entries(markElsRef.current)) {
      if (next[id]) continue
      const corner = selectionTopRightViewport([mark], PIN)
      if (corner) next[id] = corner
    }
    setPinPos(next)
    setStrokeBands(strokes)

    const open = noteRef.current
    if (!open || !root) {
      setNotePos(null)
      return
    }
    const fragments =
      open.mode === 'edit' && open.commentId
        ? getMarksByCommentId(root, open.commentId)
        : getDraftMarks(root)
    const corner = selectionTopRightViewport(fragments, PIN)
    setNotePos(corner ? { top: corner.top + PIN + 14, left: corner.left - 12 } : null)
  }, [comments])

  const reapplyMarksAndPins = useCallback(() => {
    const root = contentRef.current
    if (!root) return

    const open = noteRef.current
    const items = comments.map((c) => ({
      id: c.id,
      quote: c.quote?.trim() || quoteFromLines(planContent, c.startLine, c.endLine),
    }))
    const { marks, draftMark } = applyStickyMarks(
      root,
      items,
      open?.mode === 'create' ? open.quote : null,
    )
    markElsRef.current = marks
    if (open?.mode === 'edit' && open.commentId && !marks[open.commentId]) {
      const m = getMarkByCommentId(root, open.commentId)
      if (m) markElsRef.current[open.commentId] = m
    }
    void draftMark
    recomputePins()
  }, [comments, planContent, recomputePins])

  useLayoutEffect(() => {
    let cancelled = false
    const run = () => {
      if (!cancelled) reapplyMarksAndPins()
    }
    run()
    const t1 = window.setTimeout(run, 40)
    const t2 = window.setTimeout(run, 160)
    const t3 = window.setTimeout(run, 400)
    return () => {
      cancelled = true
      window.clearTimeout(t1)
      window.clearTimeout(t2)
      window.clearTimeout(t3)
    }
  }, [reapplyMarksAndPins, mdTick, planContent, note?.quote, note?.mode, note?.commentId])

  // Keep fixed pins glued to marks while scrolling / resizing.
  useEffect(() => {
    const scrollEl = scrollRef.current
    const onMove = () => recomputePins()
    scrollEl?.addEventListener('scroll', onMove, { passive: true })
    window.addEventListener('scroll', onMove, true)
    window.addEventListener('resize', onMove)
    const ro = typeof ResizeObserver !== 'undefined' && scrollEl
      ? new ResizeObserver(onMove)
      : null
    if (scrollEl) ro?.observe(scrollEl)
    return () => {
      scrollEl?.removeEventListener('scroll', onMove)
      window.removeEventListener('scroll', onMove, true)
      window.removeEventListener('resize', onMove)
      ro?.disconnect()
    }
  }, [recomputePins])

  const closeNote = useCallback(() => {
    setNote(null)
    setNotePos(null)
    window.getSelection()?.removeAllRanges()
    setMdTick((n) => n + 1)
  }, [setNote])

  const openExisting = useCallback((c: PlanLineComment) => {
    setNote({
      mode: 'edit',
      commentId: c.id,
      startLine: c.startLine,
      endLine: c.endLine,
      quote: c.quote?.trim() || quoteFromLines(planContent, c.startLine, c.endLine),
      text: c.text,
    })
    requestAnimationFrame(() => {
      setMdTick((n) => n + 1)
      inputRef.current?.focus()
    })
  }, [planContent, setNote])

  useEffect(() => {
    const root = contentRef.current
    if (!root) return
    const onClick = (e: MouseEvent) => {
      const mark = (e.target as HTMLElement | null)?.closest?.('mark[data-plan-sticky-id]') as HTMLElement | null
      if (!mark) return
      const id = mark.getAttribute('data-plan-sticky-id')
      if (!id) return
      e.preventDefault()
      e.stopPropagation()
      const c = comments.find((x) => x.id === id)
      if (c) openExisting(c)
    }
    root.addEventListener('click', onClick)
    return () => root.removeEventListener('click', onClick)
  }, [comments, mdTick, planContent, openExisting])

  const saveNote = useCallback((current: OpenNote) => {
    const text = current.text.trim()
    if (current.mode === 'edit' && current.commentId) {
      if (!text) {
        onCommentsChange(comments.filter((c) => c.id !== current.commentId))
      } else {
        onCommentsChange(
          comments.map((c) =>
            c.id === current.commentId
              ? { ...c, text, quote: current.quote || c.quote }
              : c,
          ),
        )
      }
    } else if (text) {
      const id = `${idPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      onCommentsChange([
        ...comments,
        {
          id,
          startLine: current.startLine,
          endLine: current.endLine,
          text,
          quote: current.quote,
        },
      ])
    }
    setNote(null)
    setNotePos(null)
    setMdTick((n) => n + 1)
  }, [comments, idPrefix, onCommentsChange, setNote])
  useLayoutEffect(() => { saveNoteRef.current = saveNote }, [saveNote])

  const removeComment = useCallback((id: string) => {
    onCommentsChange(comments.filter((c) => c.id !== id))
    if (note?.commentId === id) {
      setNote(null)
      setNotePos(null)
    }
    setMdTick((n) => n + 1)
  }, [comments, onCommentsChange, note?.commentId, setNote])

  const openCreateFromSelection = useCallback(() => {
    const root = contentRef.current
    if (!root) return
    if (note?.mode === 'edit') return

    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
    const anchor = sel.anchorNode
    const focus = sel.focusNode
    if (!anchor || !focus || !root.contains(anchor) || !root.contains(focus)) return
    if ((anchor as Node).parentElement?.closest?.('[data-plan-sticky-ui]')) return

    const quote = sel.toString().trim()
    if (!quote || quote.length < 2) return

    const lineRange =
      selectionTextToLineRange(planContent, quote)
      ?? { startLine: 1, endLine: 1 }

    if (note?.mode === 'create' && note.quote === quote) return

    setNote({
      mode: 'create',
      startLine: lineRange.startLine,
      endLine: lineRange.endLine,
      quote,
      text: note?.mode === 'create' ? note.text : '',
    })
    sel.removeAllRanges()
    requestAnimationFrame(() => {
      setMdTick((n) => n + 1)
      inputRef.current?.focus()
    })
  }, [note, planContent, setNote])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const onUp = (e: MouseEvent) => {
      if (!contentRef.current) return
      if (e.target instanceof Node && (e.target as HTMLElement).closest?.('[data-plan-sticky-ui]')) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => openCreateFromSelection(), 0)
    }
    document.addEventListener('mouseup', onUp, true)
    return () => {
      document.removeEventListener('mouseup', onUp, true)
      if (timer) clearTimeout(timer)
    }
  }, [openCreateFromSelection])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!note) return
      const active = document.activeElement
      const isNote =
        active instanceof HTMLTextAreaElement && active.dataset.planDraft !== undefined

      if (e.key === 'Enter') {
        if (isNote && (e.metaKey || e.ctrlKey) && !e.isComposing) {
          e.preventDefault()
          e.stopPropagation()
          saveNote(note)
          return
        }
        e.stopPropagation()
        return
      }

      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeNote()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [closeNote, note, saveNote])

  const portalTarget = typeof document !== 'undefined' ? document.body : null

  const strokeLayers = portalTarget && strokeBands.length > 0
    ? createPortal(
        <div
          className={cn('pointer-events-none fixed inset-0', Z_CLASS.PLAN_MARKER)}
          style={{ mixBlendMode: markerBlendMode(isDark) }}
        >
          {strokeBands.flatMap(({ key, bands, swatch }) => bands.map((b, i) => (
            <MarkerStroke
              key={`stroke-${key}:${b.top}:${b.left}:${b.width}`}
              band={b}
              swatch={swatch}
              isDark={isDark}
              seed={strokeSeed(key, i)}
              blend={false}
              className="absolute"
            />
          )))}
        </div>,
        portalTarget,
      )
    : null

  const pins = comments.map((c, index) => {
    if (note?.commentId === c.id) return null
    const pos = pinPos[c.id]
    if (!pos || !portalTarget) return null
    const swatch = stickyForComment(c.id, comments)
    return createPortal(
      <StickyPinButton
        key={c.id}
        swatch={swatch}
        isDark={isDark}
        index={index}
        size={PIN}
        position={pos}
        label={`${t('chat.plan.comments')} · ${swatch.label}`}
        className={cn('fixed', Z_CLASS.PLAN_STICKY)}
        onClick={() => openExisting(c)}
      />,
      portalTarget,
    )
  })

  const openSwatch =
    note?.mode === 'edit' && note.commentId
      ? stickyForComment(note.commentId, comments)
      : stickyForDraft(comments.length)

  const openNoteUi = note && portalTarget
    ? createPortal(
        <div
          data-plan-sticky-ui
          className={cn('fixed', Z_CLASS.PLAN_NOTE)}
          style={{
            top: notePos?.top ?? 80,
            left: Math.max(8, Math.min(notePos?.left ?? 80, window.innerWidth - 220)),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <StickyNoteEditor
            swatch={openSwatch}
            isDark={isDark}
            inputRef={inputRef}
            value={note.text}
            placeholder={t('chat.plan.commentPlaceholder')}
            dismissLabel={
              note.mode === 'edit'
                ? t('chat.plan.removeComment')
                : t('chat.plan.cancelComment')
            }
            onChange={(text) => setNote((n) => (n ? { ...n, text } : n))}
            onDismiss={() => {
              if (note.mode === 'edit' && note.commentId) {
                removeComment(note.commentId)
              } else {
                closeNote()
              }
            }}
            onCommit={() => {
              const current = noteRef.current
              if (current) saveNoteRef.current(current)
            }}
          />
        </div>,
        portalTarget,
      )
    : null

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={scrollRef}
        className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
      >
        {planContent.trim().length === 0 ? (
          <div className="p-4 text-sm text-muted-foreground">{t('chat.plan.emptyPlan')}</div>
        ) : (
          <div ref={contentRef} className="select-text px-4 py-3">
            <CopyableMarkdown text={planContent} isStreaming={false} />
          </div>
        )}
      </div>
      {strokeLayers}
      {pins}
      {openNoteUi}
    </div>
  )
}
