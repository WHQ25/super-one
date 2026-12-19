import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { expandLineRanges, parseFilePrefix } from '@superone/shared/file-quote-prefix'
import {
  STICKY_UI_ATTR,
  firstLineTopRight,
  highlightBandsFromRects,
  rangeRects,
  type HighlightBand,
  type ViewportCorner,
} from '@superone/ui/lib/annotations/annotation-dom'
import { stickyForComment, stickyForDraft, type StickySwatch } from '@superone/ui/lib/annotations/sticky-palette'
import {
  REPLY_COMMENT_DRAFT_KEY,
  REPLY_COMMENT_PIN,
} from '@superone/ui/components/annotations/reply-comment-marks'
import { MarkerStroke, StickyPinButton, markerBlendMode, strokeSeed } from '@superone/ui/components/annotations/sticky-visuals'
import { captureFileSelection } from '@superone/ui/lib/selection/file-selection'
import { cn } from '@superone/ui/lib/utils'
import { requestNative } from './bridge'
import type { DocumentTheme } from './document-theme'
import { useDocumentHost } from './document-host'
import { highlightPortableCode } from './portable-code-plugin'
import { NO_TRANSCRIPT_COMMENTS, type TranscriptComments } from './TranscriptCommentLayer'

export interface CodeDocument {
  text: string
  /** The file on the host; its extension picks the grammar, and quotes cite it. */
  path: string
  /** The cited line, scrolled to and marked. */
  line?: number
}

/** Past this a file lists as plain text: highlighting it would stall the first paint. */
export const CODE_HIGHLIGHT_MAX_CHARS = 128 * 1024

type Token = { content: string; color?: string }

/** File names and extensions fence tags don't cover, onto grammars the document already holds. */
const FILE_GRAMMARS: Record<string, string> = {
  jsonc: 'json', json5: 'json', pyi: 'python', h: 'c', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
  fish: 'shellscript', plist: 'xml', xib: 'xml', storyboard: 'xml', mdx: 'markdown',
  cfg: 'ini', conf: 'ini', properties: 'ini', gemfile: 'ruby', rakefile: 'ruby', podfile: 'ruby',
}

function grammarName(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).toLowerCase()
  const dot = name.lastIndexOf('.')
  const key = dot > 0 ? name.slice(dot + 1) : name
  return FILE_GRAMMARS[key] ?? key
}

function tokenLines(doc: CodeDocument, scheme: DocumentTheme['scheme']): Token[][] {
  // A final newline ends the last line; it does not start an empty one.
  const text = doc.text.endsWith('\n') ? doc.text.slice(0, -1) : doc.text
  const plain = () => text.split('\n').map((content) => [{ content }])
  if (text.length > CODE_HIGHLIGHT_MAX_CHARS) return plain()
  const result = highlightPortableCode(text, grammarName(doc.path), scheme === 'dark' ? 'github-dark' : 'github-light')
  return result ? result.tokens.map((line) => line.map(({ content, color }) => ({ content, color }))) : plain()
}

interface CodeStroke {
  key: string
  bands: HighlightBand[]
  swatch: StickySwatch
}

interface CodePin {
  id: string
  index: number
  swatch: StickySwatch
  position: ViewportCorner
}

function normPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '')
}

function quoteMatchesDoc(quotePath: string, docPath: string): boolean {
  const quoted = normPath(quotePath)
  const doc = normPath(docPath)
  if (!quoted || !doc) return false
  return quoted === doc || doc.endsWith(`/${quoted}`) || quoted.endsWith(`/${doc}`)
}

function textPositionAtOffset(root: Node, targetOffset: number): { node: Node; offset: number } | null {
  let remaining = Math.max(0, targetOffset)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let current = walker.nextNode()
  let lastText: Node | null = null
  while (current) {
    lastText = current
    const len = current.textContent?.length ?? 0
    if (remaining <= len) return { node: current, offset: remaining }
    remaining -= len
    current = walker.nextNode()
  }
  if (lastText) return { node: lastText, offset: lastText.textContent?.length ?? 0 }
  return null
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect
}

function rectsForCodeQuote(root: HTMLElement, quote: string, docPath: string, origin: DOMRect): DOMRect[] {
  const parsed = parseFilePrefix(quote)
  if (!parsed || !quoteMatchesDoc(parsed.filePath, docPath)) return []
  const lines = expandLineRanges(parsed.rangeText)
  if (lines.length === 0) return []
  const firstLine = lines[0]
  const lastLine = lines[lines.length - 1]
  const rects: DOMRect[] = []
  for (const lineNo of lines) {
    const row = root.querySelector<HTMLElement>(`[data-line="${lineNo}"]`)
    const codeEl = row?.lastElementChild
    if (!codeEl) continue
    const text = codeEl.textContent ?? ''
    const startCol = lineNo === firstLine && parsed.selStartCol !== null ? Math.min(parsed.selStartCol, text.length) : 0
    const endCol = lineNo === lastLine && parsed.selEndCol !== null ? Math.min(Math.max(startCol, parsed.selEndCol), text.length) : text.length
    if (!/\S/.test(text.slice(startCol, endCol))) continue
    const startPos = textPositionAtOffset(codeEl, startCol)
    const endPos = textPositionAtOffset(codeEl, endCol)
    if (!startPos || !endPos) continue
    const range = document.createRange()
    range.setStart(startPos.node, startPos.offset)
    range.setEnd(endPos.node, endPos.offset)
    for (const r of rangeRects(range)) {
      rects.push(makeRect(r.left - origin.left, r.top - origin.top, r.width, r.height))
    }
  }
  return rects
}

function selectLineRange(root: HTMLElement, anchorLine: number, targetLine: number): void {
  const fromLine = Math.min(anchorLine, targetLine)
  const toLine = Math.max(anchorLine, targetLine)
  const startCode = root.querySelector<HTMLElement>(`[data-line="${fromLine}"]`)?.lastElementChild
  const endCode = root.querySelector<HTMLElement>(`[data-line="${toLine}"]`)?.lastElementChild
  const selection = document.getSelection()
  if (!startCode || !endCode || !selection) return
  const range = document.createRange()
  range.setStart(startCode, 0)
  range.setEnd(endCode, endCode.childNodes.length)
  selection.removeAllRanges()
  selection.addRange(range)
}

function lineNumberAtClientY(root: HTMLElement, clientY: number): number | null {
  const rows = root.querySelectorAll<HTMLElement>('[data-line]')
  if (rows.length === 0) return null
  for (const row of rows) {
    const rect = row.getBoundingClientRect()
    if (clientY >= rect.top && clientY <= rect.bottom) {
      const n = Number.parseInt(row.getAttribute('data-line') ?? '', 10)
      return Number.isNaN(n) ? null : n
    }
  }
  const firstRect = rows[0]!.getBoundingClientRect()
  const target = clientY < firstRect.top ? rows[0]! : rows[rows.length - 1]!
  const n = Number.parseInt(target.getAttribute('data-line') ?? '', 10)
  return Number.isNaN(n) ? null : n
}

function CodeDocumentCommentLayer({
  root,
  docPath,
  comments,
  scheme,
}: {
  root: HTMLDivElement | null
  docPath: string
  comments: TranscriptComments
  scheme: DocumentTheme['scheme']
}) {
  const { t } = useTranslation()
  const [strokes, setStrokes] = useState<CodeStroke[]>([])
  const [pins, setPins] = useState<CodePin[]>([])
  const [epoch, setEpoch] = useState(0)
  const strokesRef = useRef<CodeStroke[]>(strokes)
  const isDark = scheme === 'dark'

  useEffect(() => {
    strokesRef.current = root ? strokes : []
  }, [root, strokes])

  useEffect(() => {
    if (!root || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setEpoch((n) => n + 1))
    observer.observe(root)
    return () => observer.disconnect()
  }, [root])

  useLayoutEffect(() => {
    if (!root) return
    const origin = root.getBoundingClientRect()
    const nextStrokes: CodeStroke[] = []
    const nextPins: CodePin[] = []
    comments.comments.forEach((comment, index) => {
      if (comment.surface !== 'code' || !comment.quote) return
      const rects = rectsForCodeQuote(root, comment.quote, docPath, origin)
      if (rects.length === 0) return
      const swatch = stickyForComment(comment.id, comments.comments)
      nextStrokes.push({ key: comment.id, bands: highlightBandsFromRects(rects), swatch })
      if (comments.editingId !== comment.id) {
        const position = firstLineTopRight(rects, REPLY_COMMENT_PIN)
        if (position) nextPins.push({ id: comment.id, index, swatch, position })
      }
    })
    if (comments.draftQuote) {
      const rects = rectsForCodeQuote(root, comments.draftQuote, docPath, origin)
      if (rects.length > 0) {
        nextStrokes.push({
          key: REPLY_COMMENT_DRAFT_KEY,
          bands: highlightBandsFromRects(rects),
          swatch: stickyForDraft(comments.comments.length),
        })
      }
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- DOM range rects can only be measured in a layout effect after render
    setStrokes(nextStrokes)
    setPins(nextPins)
  }, [comments, docPath, epoch, root])

  useEffect(() => {
    if (!root || comments.comments.length === 0) return
    const onClick = (e: MouseEvent) => {
      if (!window.getSelection()?.isCollapsed) return
      if ((e.target as Element | null)?.closest?.(`[${STICKY_UI_ATTR}]`)) return
      if ((e.target as Element | null)?.closest?.('[data-gutter-line]')) return
      const origin = root.getBoundingClientRect()
      const x = e.clientX - origin.left
      const y = e.clientY - origin.top
      const hit = strokesRef.current.find((s) => s.key !== REPLY_COMMENT_DRAFT_KEY && s.bands.some((b) =>
        x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height))
      if (hit) requestNative('openComment', { id: hit.key })
    }
    root.addEventListener('click', onClick)
    return () => root.removeEventListener('click', onClick)
  }, [comments.comments.length, root])

  const visibleStrokes = root ? strokes : []
  const visiblePins = root ? pins : []

  if (visibleStrokes.length === 0 && visiblePins.length === 0) return null

  return (
    <div className="pointer-events-none absolute inset-0 z-0" data-testid="code-document-comment-layer">
      {visibleStrokes.map(({ key, bands, swatch }) => (
        <div key={key} className="pointer-events-none absolute inset-0" style={{ mixBlendMode: markerBlendMode(isDark) }}>
          {bands.map((band, i) => (
            <MarkerStroke key={`${key}:${band.top}:${band.left}:${band.width}`} band={band} swatch={swatch} isDark={isDark} seed={strokeSeed(key, i)} blend={false} className="absolute" />
          ))}
        </div>
      ))}
      {visiblePins.map((pin) => (
        <StickyPinButton
          key={pin.id}
          swatch={pin.swatch}
          isDark={isDark}
          index={pin.index}
          size={REPLY_COMMENT_PIN}
          position={pin.position}
          label={`${t('chat.plan.comments')} · ${pin.swatch.label}`}
          className="pointer-events-auto absolute z-20"
          onClick={() => requestNative('openComment', { id: pin.id })}
        />
      ))}
    </div>
  )
}

/**
 * A text file listed with line numbers, one `[data-line]` row per line as the
 * desktop's read-only code views draw them, so a selection quotes the same
 * way: the file, its line range and columns (`captureFileSelection`).
 */
export function CodeDocumentContent({
  document: doc,
  scheme,
  comments = NO_TRANSCRIPT_COMMENTS,
}: {
  document: CodeDocument
  scheme: DocumentTheme['scheme']
  comments?: TranscriptComments
}) {
  const lines = useMemo(() => tokenLines(doc, scheme), [doc, scheme])
  const gutter = `${lines.length}`.length
  const cited = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const bindContainer = (el: HTMLDivElement | null) => {
    containerRef.current = el
    setContainer(el)
  }
  const anchorLineRef = useRef<number | null>(null)
  const mouseHandledRef = useRef(false)
  const touchStateRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; dragging: boolean; anchorLine: number; startX: number; startY: number } | null>(null)
  useLayoutEffect(() => { cited.current?.scrollIntoView({ block: 'center' }) }, [doc])

  useEffect(() => {
    const root = containerRef.current
    if (!root) return
    const onTouchMove = (e: TouchEvent) => {
      const state = touchStateRef.current
      if (!state || e.touches.length === 0) return
      const touch = e.touches[0]!
      if (!state.dragging) {
        if (Math.hypot(touch.clientX - state.startX, touch.clientY - state.startY) > 8) {
          if (state.timer) clearTimeout(state.timer)
          touchStateRef.current = null
        }
        return
      }
      e.preventDefault()
      const line = lineNumberAtClientY(root, touch.clientY)
      if (line !== null) selectLineRange(root, state.anchorLine, line)
    }
    const endTouch = () => {
      const state = touchStateRef.current
      if (!state) return
      if (state.timer) clearTimeout(state.timer)
      if (!state.dragging) return
      touchStateRef.current = null
    }
    root.addEventListener('touchmove', onTouchMove, { passive: false })
    root.addEventListener('touchend', endTouch)
    root.addEventListener('touchcancel', endTouch)
    return () => {
      root.removeEventListener('touchmove', onTouchMove)
      root.removeEventListener('touchend', endTouch)
      root.removeEventListener('touchcancel', endTouch)
    }
  }, [])

  const startMouseLineDrag = (e: React.MouseEvent<HTMLSpanElement>, line: number) => {
    if (e.button !== 0) return
    const root = containerRef.current
    if (!root) return
    e.preventDefault()
    mouseHandledRef.current = true
    const anchorLine = e.shiftKey && anchorLineRef.current !== null ? anchorLineRef.current : line
    anchorLineRef.current = anchorLine
    selectLineRange(root, anchorLine, line)
    const onMouseMove = (moveEvent: MouseEvent) => {
      const targetLine = lineNumberAtClientY(root, moveEvent.clientY)
      if (targetLine !== null) selectLineRange(root, anchorLine, targetLine)
    }
    const onMouseUp = () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('blur', onMouseUp)
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    window.addEventListener('blur', onMouseUp)
  }

  const startTouchLinePress = (e: React.TouchEvent<HTMLSpanElement>, line: number) => {
    const root = containerRef.current
    if (!root || e.touches.length === 0) return
    const touch = e.touches[0]!
    if (touchStateRef.current?.timer) clearTimeout(touchStateRef.current.timer)
    const timer = setTimeout(() => {
      if (!touchStateRef.current) return
      touchStateRef.current.dragging = true
      anchorLineRef.current = line
      selectLineRange(root, line, line)
    }, 250)
    touchStateRef.current = { timer, dragging: false, anchorLine: line, startX: touch.clientX, startY: touch.clientY }
  }

  const handleGutterClick = (line: number) => {
    if (mouseHandledRef.current) {
      mouseHandledRef.current = false
      return
    }
    if (touchStateRef.current?.dragging) {
      touchStateRef.current = null
      return
    }
    if (touchStateRef.current?.timer) clearTimeout(touchStateRef.current.timer)
    touchStateRef.current = null
    const root = containerRef.current
    if (!root) return
    anchorLineRef.current = line
    selectLineRange(root, line, line)
  }

  return (
    <main className="code-document">
      <div ref={bindContainer} className="relative min-w-max font-mono text-xs leading-[19px]">
        {lines.map((tokens, index) => {
          const number = index + 1
          const current = number === doc.line
          return (
            <div key={number} ref={current ? cited : undefined} data-line={number} data-cited={current || undefined}
              className={cn('flex pr-4', current && 'bg-primary/15')}>
              <span
                data-gutter-line={number}
                onMouseDown={(e) => startMouseLineDrag(e, number)}
                onTouchStart={(e) => startTouchLinePress(e, number)}
                onClick={() => handleGutterClick(number)}
                className="select-none sticky left-0 z-10 shrink-0 cursor-pointer bg-background pr-3 pl-2 text-right text-muted-foreground/70"
                style={{ width: `${gutter + 2}ch` }}
              >{number}</span>
              <span className="whitespace-pre">
                {tokens.length === 0 || (tokens.length === 1 && !tokens[0]!.content)
                  ? ' '
                  : tokens.map((token, i) => <span key={i} style={token.color ? { color: token.color } : undefined}>{token.content}</span>)}
              </span>
            </div>
          )
        })}
        <CodeDocumentCommentLayer root={container} docPath={doc.path} comments={comments} scheme={scheme} />
      </div>
    </main>
  )
}

/** The `code-document` root (`view-mode.ts`): the phone's text file preview. */
export function CodeDocumentView() {
  const { doc, scheme, comments } = useDocumentHost<CodeDocument>(
    (message) => message.type === 'showCodeDocument' ? { text: message.text, path: message.path, ...(message.line ? { line: message.line } : {}) } : undefined,
    (selection, current) => {
      const captured = captureFileSelection(current.path, selection, current.text)
      return captured && { ...captured, anchor: null }
    },
  )
  return doc ? <CodeDocumentContent document={doc} scheme={scheme} comments={comments} /> : null
}
