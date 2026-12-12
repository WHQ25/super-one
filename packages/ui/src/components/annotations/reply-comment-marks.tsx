import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  STICKY_UI_ATTR,
  findTextRange,
  firstLineTopRight,
  highlightBandsFromRects,
  rangeRects,
  type HighlightBand,
  type ViewportCorner,
} from '../../lib/annotations/annotation-dom'
import type { ReplyCommentAnchor } from '../../lib/annotations/reply-comment-anchor'
import { stickyForComment, stickyForDraft, type StickySwatch } from '../../lib/annotations/sticky-palette'
import { MarkerStroke, StickyPinButton, markerBlendMode, strokeSeed } from './sticky-visuals'

/** A comment as the transcript draws it. `code` comments share the numbering but have no passage here. */
export interface ReplyCommentMark extends ReplyCommentAnchor {
  id: string
  surface?: 'code'
  quote?: string
}

type Stroke = { key: string; bands: HighlightBand[]; swatch: StickySwatch }

export interface ReplyCommentMarksLayout {
  strokes: Stroke[]
  pins: Record<string, ViewportCorner>
  /** Where the open note goes, when the caller places one (`placeNote`). */
  note: ViewportCorner | null
}

export const REPLY_COMMENT_PIN = 18
export const REPLY_COMMENT_DRAFT_KEY = '__draft__'
const EMPTY_LAYOUT: ReplyCommentMarksLayout = { strokes: [], pins: {}, note: null }

/** Search from the row the passage starts in, so earlier repeats of its text don't match. */
function locate(root: HTMLElement, anchor: ReplyCommentAnchor): Range | null {
  if (anchor.messageId === null) return findTextRange(root, anchor.anchorText)
  const row = root.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchor.messageId)}"]`)
  // A virtualized-away row is not on the page: nothing to draw.
  return row ? findTextRange(root, anchor.anchorText, row) : null
}

/** A range's line boxes relative to `origin`, so they scroll with the transcript. */
function localRects(range: Range, origin: DOMRect): DOMRect[] {
  return rangeRects(range).map((r) => new DOMRect(r.left - origin.left, r.top - origin.top, r.width, r.height))
}

export function replyCommentSwatch(key: string, comments: readonly ReplyCommentMark[]): StickySwatch {
  return key === REPLY_COMMENT_DRAFT_KEY ? stickyForDraft(comments.length) : stickyForComment(key, comments)
}

export interface ReplyCommentMarksOptions {
  rootRef: RefObject<HTMLElement | null>
  layerRef: RefObject<HTMLElement | null>
  comments: readonly ReplyCommentMark[]
  /** A passage being commented on, drawn as a draft stroke. */
  draft: ReplyCommentAnchor | null
  /** The comment whose note is open (`REPLY_COMMENT_DRAFT_KEY` for the draft). */
  openKey: string | null
  /** A tap on a saved highlight (not the end of a selection drag). */
  onOpen: (id: string) => void
  placeNote?: (pin: ViewportCorner, root: HTMLElement, origin: DOMRect) => ViewportCorner
}

/**
 * Finds commented passages again as DOM `Range`s instead of wrapping them in
 * marks: the transcript is React's (and streams), so it is never rewritten.
 * Measured in the transcript's own coordinate space, so the layer scrolls
 * with it and only re-measures when content or size changes.
 */
export function useReplyCommentMarks({ rootRef, layerRef, comments, draft, openKey, onOpen, placeNote }: ReplyCommentMarksOptions): ReplyCommentMarksLayout {
  const [layout, setLayoutState] = useState<ReplyCommentMarksLayout>(EMPTY_LAYOUT)
  // Mirrors each update as it is requested: the click hit test reads it outside render.
  const layoutRef = useRef(layout)
  const draftKey = draft ? `${draft.messageId}\u0000${draft.anchorText}` : ''

  const refresh = useEffectEvent(() => {
    const root = rootRef.current
    if (!root) return
    const origin = root.getBoundingClientRect()
    const strokes: Stroke[] = []
    const pins: Record<string, ViewportCorner> = {}
    const place = (key: string, anchor: ReplyCommentAnchor) => {
      const range = locate(root, anchor)
      if (!range) return
      const rects = localRects(range, origin)
      const corner = firstLineTopRight(rects, REPLY_COMMENT_PIN)
      if (!corner) return
      strokes.push({ key, bands: highlightBandsFromRects(rects), swatch: replyCommentSwatch(key, comments) })
      pins[key] = corner
    }
    for (const c of comments) {
      if (c.surface !== 'code') place(c.id, c)
    }
    if (draft) place(REPLY_COMMENT_DRAFT_KEY, draft)
    const pin = openKey ? pins[openKey] : undefined
    const note = pin && placeNote ? placeNote(pin, root, origin) : null
    // Nothing drawn: keep the same empty layout so React skips the render.
    const next = strokes.length === 0 && !note ? EMPTY_LAYOUT : { strokes, pins, note }
    layoutRef.current = next
    setLayoutState(next)
  })

  // draftKey: re-place when the draft opens, closes or moves.
  useLayoutEffect(() => { refresh() }, [comments, openKey, draftKey])

  const active = comments.length > 0 || draft !== null
  useEffect(() => {
    const root = rootRef.current
    if (!root || !active) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = () => {
      if (timer) return
      timer = setTimeout(() => { timer = null; refresh() }, 60)
    }
    // Rows remount (virtualized), stream and re-render: find the passages again.
    const mutations = new MutationObserver((records) => {
      const layer = layerRef.current
      if (records.some((r) => !layer?.contains(r.target))) schedule()
    })
    mutations.observe(root, { childList: true, subtree: true, characterData: true })
    const resize = new ResizeObserver(schedule)
    resize.observe(root)
    return () => {
      mutations.disconnect()
      resize.disconnect()
      if (timer) clearTimeout(timer)
    }
  }, [active, rootRef, layerRef])

  const open = useEffectEvent(onOpen)
  useEffect(() => {
    const root = rootRef.current
    if (!root || comments.length === 0) return
    const onClick = (e: MouseEvent) => {
      if (!window.getSelection()?.isCollapsed) return
      if ((e.target as Element | null)?.closest?.(`[${STICKY_UI_ATTR}]`)) return
      const origin = root.getBoundingClientRect()
      const x = e.clientX - origin.left
      const y = e.clientY - origin.top
      const hit = layoutRef.current.strokes.find((s) => s.key !== REPLY_COMMENT_DRAFT_KEY && s.bands.some((b) =>
        x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height))
      if (hit && comments.some((c) => c.id === hit.key)) open(hit.key)
    }
    root.addEventListener('click', onClick)
    return () => root.removeEventListener('click', onClick)
  }, [comments, rootRef])

  return layout
}

export interface ReplyCommentMarksProps {
  layout: ReplyCommentMarksLayout
  comments: readonly ReplyCommentMark[]
  isDark: boolean
  /** Its pin is hidden while the note is open over it. */
  openKey: string | null
  pinLabel: (swatch: StickySwatch) => string
  onOpen: (id: string) => void
}

/** Highlighter strokes and mini Post-it pins for comments on the transcript. */
export function ReplyCommentMarks({ layout, comments, isDark, openKey, pinLabel, onOpen }: ReplyCommentMarksProps) {
  return (
    <>
      {/* One blend for the whole passage. Per-line screen/multiply stacks where
          strokes meet, so a multi-line highlight went brighter (dark) or darker (light). */}
      {layout.strokes.map(({ key, bands, swatch }) => (
        <div key={key} className="pointer-events-none absolute inset-0" style={{ mixBlendMode: markerBlendMode(isDark) }}>
          {bands.map((band, i) => (
            <MarkerStroke key={`${key}:${band.top}:${band.left}:${band.width}`} band={band} swatch={swatch} isDark={isDark} seed={strokeSeed(key, i)} blend={false} className="absolute" />
          ))}
        </div>
      ))}
      {comments.map((c, index) => {
        if (c.surface === 'code') return null
        const pos = layout.pins[c.id]
        if (!pos || openKey === c.id) return null
        const swatch = replyCommentSwatch(c.id, comments)
        return (
          <StickyPinButton
            key={c.id}
            swatch={swatch}
            isDark={isDark}
            index={index}
            size={REPLY_COMMENT_PIN}
            position={pos}
            label={pinLabel(swatch)}
            className="pointer-events-auto absolute z-10"
            onClick={() => onOpen(c.id)}
          />
        )
      })}
    </>
  )
}
