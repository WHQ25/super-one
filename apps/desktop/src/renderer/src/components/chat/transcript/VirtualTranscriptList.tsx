import { defaultRangeExtractor, elementScroll, measureElement, useVirtualizer } from '@tanstack/react-virtual'
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react'
import { TranscriptStateProvider } from '@superone/ui/lib/chat/transcript-state'
import { isFollowingTail } from '@/hooks/useChatScroll'
import { escapeCssAttrValue } from '@/hooks/useMessageHighlight'
import { retainMcpAppTranscript } from '@/stores/mcp-app-layout'
import { McpAppTranscriptRetention } from '../../mcp-apps/transcript-retention'
import { VirtualTranscriptContext } from './virtual-transcript-context'
import { transcriptInteractionSnapshot } from './transcript-interaction'
import { BLOCK_KEEP_MARGIN, blockStaysVisible, createVirtualBlockAnchor, nearViewport } from './virtual-block-anchor'

export interface VirtualTranscriptItem {
  id: string
  sourceId?: string
  /** Targets drawn inside this row, each by an element carrying its id as `data-message-id`. */
  anchors?: ReadonlyMap<unknown, string>
  content: ReactNode
  estimate?: number
}
export interface VirtualTranscriptJumpOptions {
  align?: 'start' | 'center'
}
export interface VirtualTranscriptHandle {
  jumpTo: (id: string, options?: VirtualTranscriptJumpOptions) => void
  topOf: (id: string) => number | null
  sectionHeightFrom?: (id: string) => { fromTop: number; itemHeight: number } | null
}

export const VIRTUAL_ROW_GAP = 6
const SMALL_LIST = 8

/**
 * A disclosure animating open or closed (`data-transient-clip`) clips content
 * already laid out where it will stay. While the clip is on screen, judge a block
 * by its own box so a chunk mounts once rather than on every frame of the motion.
 * Off screen, scroll anchoring still moves the clip, so its content's box is not final.
 */
function inTransientClip({ boundingClientRect: box, rootBounds: root, target }: IntersectionObserverEntry) {
  // Content under display:none has an empty box, not a position.
  if (!root || box.height === 0) return false
  const clip = target.closest('[data-transient-clip]')?.getBoundingClientRect()
  return !!clip && clip.bottom >= root.top && clip.top <= root.bottom
    && box.bottom >= root.top && box.top <= root.bottom
}

/** All rows share the existing chat viewport; the list owns only mounted content and geometry. */
export const VirtualTranscriptList = memo(function VirtualTranscriptList({
  items,
  viewportRef,
  apiRef,
  highlightedId,
  highlightPhase,
  isFollowingEnd,
}: {
  items: readonly VirtualTranscriptItem[]
  viewportRef: RefObject<HTMLDivElement | null>
  apiRef: Ref<VirtualTranscriptHandle>
  highlightedId?: string | null
  highlightPhase?: 'a' | 'b'
  isFollowingEnd?: () => boolean
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const states = useRef(new Map<string, unknown>()).current
  const retention = useRef(Symbol('virtual-transcript')).current
  useLayoutEffect(() => retainMcpAppTranscript(retention), [retention])
  const indexById = useMemo(() => {
    const indices = new Map(items.map((item, index) => [item.id, index]))
    items.forEach((item, index) => {
      for (const anchor of item.anchors?.values() ?? []) indices.set(anchor, index)
      if (item.sourceId && !indices.has(item.sourceId)) indices.set(item.sourceId, index)
    })
    return indices
  }, [items])
  const [pinnedIds, setPinnedIds] = useState<string[]>([])
  const [scrollMargin, setScrollMargin] = useState(0)
  const small = items.length <= SMALL_LIST
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => viewportRef.current,
    getItemKey: index => items[index].id,
    estimateSize: index => (items[index].estimate ?? 200) + VIRTUAL_ROW_GAP,
    measureElement: (element, entry, instance) => {
      const size = measureElement(element, entry, instance)
      if (size > 0) return size
      const index = instance.indexFromElement(element)
      return instance.itemSizeCache.get(instance.options.getItemKey(index)) ?? instance.options.estimateSize(index)
    },
    overscan: 4,
    scrollMargin,
    rangeExtractor: range => {
      const indices = new Set(defaultRangeExtractor(range))
      if (range.count > 0) indices.add(range.count - 1)
      for (const id of pinnedIds) {
        const index = indexById.get(id)
        if (index !== undefined) indices.add(index)
      }
      return [...indices].sort((a, b) => a - b)
    },
    enabled: !small,
    anchorTo: 'end',
    initialOffset: 1e12,
    // A size correction scrolls synchronously, before React commits the grown
    // total. Near the end of a list of estimates, a tall row measured above the
    // fold would be clamped to the old scrollHeight. Size the list first.
    scrollToFn: (offset, options, instance) => {
      if (listRef.current) listRef.current.style.height = `${instance.getTotalSize()}px`
      elementScroll(offset, options, instance)
    },
  })
  const virtualizerRef = useRef(virtualizer)
  virtualizerRef.current = virtualizer
  const blockAnchor = useMemo(() => createVirtualBlockAnchor(viewportRef, virtualizerRef), [viewportRef])
  useLayoutEffect(() => () => blockAnchor.cancel(), [blockAnchor])
  // Measuring overscan rows above the fold must preserve the reading anchor,
  // including after a backward jump. Growth inside the visible row stays put.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
    (instance.itemSizeCache.has(item.key) ? item.end : item.start) < (instance.scrollOffset ?? 0)
  // A growing row keeps the tail in place only while the chat follows it. The
  // list-relative distance leaves out the transcript padding around the list, so
  // a short upward scroll still read as "at the end" and each streamed row
  // dragged the reader back down. Hosts without useChatScroll keep the geometry.
  // The distance is a runtime instance member that the typings mark private.
  useLayoutEffect(() => {
    const end = virtualizer as unknown as { getVirtualDistanceFromEnd: () => number }
    const geometric = end.getVirtualDistanceFromEnd
    end.getVirtualDistanceFromEnd = () => {
      const following = isFollowingEnd
        ? isFollowingEnd()
        : viewportRef.current ? isFollowingTail(viewportRef.current) : undefined
      return following === undefined ? geometric() : following ? 0 : Infinity
    }
    return () => { end.getVirtualDistanceFromEnd = geometric }
  }, [virtualizer, viewportRef, isFollowingEnd])

  // Keep paragraph callbacks session-owned, not captured by an unmounted message.
  const blockCallbacks = useRef(new Map<Element, (visible: boolean) => void>()).current
  const intersections = useRef(new Map<Element, boolean>()).current
  const observer = useRef<IntersectionObserver | null>(null)
  const observeBlock = useCallback((element: HTMLElement, callback: (visible: boolean) => void) => {
    blockCallbacks.set(element, callback)
    observer.current?.observe(element)
    // The observer reports a frame later. A block remounted beside the viewport
    // (a turn settling, a row scrolling in) would paint its empty placeholder first.
    const root = viewportRef.current
    const list = listRef.current
    if (root && list) {
      const view = root.getBoundingClientRect()
      // A settled turn remounts shorter. Its row is re-measured and the offset
      // clamped only after layout effects, so judge from where the transcript
      // will end: the sizer's end less what this row is about to give up.
      let end = list.getBoundingClientRect().bottom
      const row = element.closest<HTMLElement>('[data-virtual-row]')
      const cached = row ? virtualizerRef.current.measurementsCache[Number(row.dataset.index)]?.size : undefined
      if (row && cached !== undefined) end -= Math.max(0, cached - row.getBoundingClientRect().height)
      const gap = Math.max(0, view.bottom - end)
      const { top, bottom, height } = element.getBoundingClientRect()
      if (nearViewport({ top: top + gap, bottom: bottom + gap, height }, view)) callback(true)
    }
    return () => { observer.current?.unobserve(element); blockCallbacks.delete(element); intersections.delete(element) }
  }, [blockCallbacks, intersections, viewportRef])
  useEffect(() => {
    const root = viewportRef.current
    if (!root) return
    const io = new IntersectionObserver(entries => {
      // Selection reads can flush layout. Snapshot once for a whole observer
      // batch instead of querying the browser for each of thousands of blocks.
      const hasInteraction = transcriptInteractionSnapshot(root.ownerDocument)
      for (const entry of entries) {
        const wasVisible = intersections.get(entry.target) === true
        // The observer watches the keep margin. Visibility is narrower: mount
        // near the viewport, then stay mounted so the anchor correction cannot
        // unload the block it just revealed.
        const stay = blockStaysVisible(entry, wasVisible) || inTransientClip(entry)
        intersections.set(entry.target, stay)
        const visible = stay || hasInteraction(entry.target)
        if (visible) blockAnchor.prepare(entry.target as HTMLElement)
        blockCallbacks.get(entry.target)?.(visible)
      }
    }, { root, rootMargin: `${BLOCK_KEEP_MARGIN}px 0px` })
    observer.current = io
    for (const element of blockCallbacks.keys()) io.observe(element)
    return () => { io.disconnect(); observer.current = null }
  }, [viewportRef, blockCallbacks, intersections, blockAnchor])
  const context = useMemo(() => ({ viewportRef, observeBlock, preserveBlockAnchor: blockAnchor.preserve }), [viewportRef, observeBlock, blockAnchor])

  useEffect(() => {
    const doc = listRef.current?.ownerDocument
    if (!doc) return
    const refresh = () => {
      const hasInteraction = transcriptInteractionSnapshot(doc)
      const ids = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-virtual-message]') ?? [])]
        .filter(hasInteraction).map(row => row.dataset.virtualMessage!)
      setPinnedIds(previous => previous.length === ids.length && previous.every((id, index) => id === ids[index]) ? previous : ids)
      for (const [element, intersecting] of intersections) {
        if (!intersecting) blockCallbacks.get(element)?.(hasInteraction(element))
      }
    }
    const afterFocus = () => queueMicrotask(refresh)
    const events = ['selectionchange', 'focusin', 'play', 'pause', 'ended']
    for (const event of events) doc.addEventListener(event, refresh, true)
    doc.addEventListener('focusout', afterFocus, true)
    return () => {
      for (const event of events) doc.removeEventListener(event, refresh, true)
      doc.removeEventListener('focusout', afterFocus, true)
    }
  }, [blockCallbacks, intersections])

  useEffect(() => {
    const list = listRef.current
    const viewport = viewportRef.current
    if (!list || !viewport) return
    const measure = () => {
      if (viewport.clientHeight > 0 || viewport.clientWidth > 0) {
        setScrollMargin(list.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop)
      }
    }
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(viewport)
    return () => resize.disconnect()
  }, [viewportRef])

  // The keyed transcript releases session-owned state on session switch.

  // Virtual rows and useChatScroll own every offset correction. Native anchoring
  // would pick a node outside the list and keep the end pinned while a taller
  // composer shrinks the viewport, pushing history up instead of covering it.
  // Short lists are not virtualized, and a streamed row grows after the
  // user-scroll frame, so the opt-out covers them too. The host attaches the
  // viewport ref after this list's layout effects.
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    viewport.style.setProperty('overflow-anchor', 'none')
    return () => { viewport.style.removeProperty('overflow-anchor') }
  }, [viewportRef])

  // A new session initially opens at the end, even when no useChatScroll host is mounted (stories).
  useLayoutEffect(() => {
    if (!small) virtualizer.scrollToEnd()
  }, [small, virtualizer])

  useImperativeHandle(apiRef, () => ({
    jumpTo(id, options) {
      const index = indexById.get(id)
      if (index === undefined) return
      const align = options?.align ?? 'start'
      const target = () => listRef.current?.querySelector(`[data-message-id="${escapeCssAttrValue(id)}"]`)
        ?? listRef.current?.querySelector(`[data-message-id="${escapeCssAttrValue(items[index].id)}"]`)
      if (small) { target()?.scrollIntoView({ block: align }); return }
      virtualizerRef.current.scrollToIndex(index, { align })
      if (id !== items[index].id || align === 'center') {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const el = target()
          if (el) el.scrollIntoView({ block: align })
          else virtualizerRef.current.scrollToIndex(index, { align })
        }))
      }
    },
    topOf(id) {
      const viewport = viewportRef.current
      if (!viewport) return null
      const index = indexById.get(id)
      const scope = index === undefined ? listRef.current
        : small ? listRef.current?.children[index]
        : virtualizerRef.current.elementsCache.get(items[index].id)
      const element = !scope?.isConnected ? null
        : scope.querySelector<HTMLElement>(`[data-message-id="${escapeCssAttrValue(id)}"]`)
          ?? (index === undefined ? null : scope.querySelector<HTMLElement>(`[data-message-id="${escapeCssAttrValue(items[index].id)}"]`))
      if (element) return element.getBoundingClientRect().top
      if (index === undefined) return null
      // Unmounted suffix rows still have real logical positions. The scroll-to
      // API clamps to the maximum offset and cannot be used for the outline.
      const offset = virtualizerRef.current.measurementsCache[index]?.start
      return offset === undefined ? null : viewport.getBoundingClientRect().top + offset - viewport.scrollTop
    },
    sectionHeightFrom(id) {
      const index = indexById.get(id)
      if (index === undefined) return null
      if (small) {
        const list = listRef.current
        const child = list?.children[index] as HTMLElement | undefined
        if (!list || !child) return null
        const listRect = list.getBoundingClientRect()
        const childRect = child.getBoundingClientRect()
        return {
          fromTop: listRect.bottom - childRect.top,
          itemHeight: childRect.height,
        }
      }
      const measurement = virtualizerRef.current.measurementsCache[index]
      if (!measurement) return null
      return {
        fromTop: Math.max(0, virtualizerRef.current.getTotalSize() + scrollMargin - measurement.start),
        itemHeight: measurement.end - measurement.start,
      }
    },
  }), [indexById, items, scrollMargin, small, viewportRef])

  const highlightedRowId = useMemo(() => {
    if (!highlightedId) return null
    const index = indexById.get(highlightedId)
    return index === undefined ? null : items[index]?.id ?? null
  }, [highlightedId, indexById, items])

  const renderItem = (index: number) => <TranscriptStateProvider values={states} scope={items[index].id}>{items[index].content}</TranscriptStateProvider>
  const visible = virtualizer.getVirtualItems()
  return (
    <McpAppTranscriptRetention.Provider value={retention}>
      <VirtualTranscriptContext.Provider value={context}>
        <div ref={listRef} data-virtual-transcript className="relative w-full" style={small ? { overflowAnchor: 'none' } : { height: virtualizer.getTotalSize(), overflowAnchor: 'none' }}>
          {small ? items.map((item, index) => (
            <div key={item.id} data-virtual-message={item.id} style={{ paddingBottom: VIRTUAL_ROW_GAP }}>
              <div data-message-highlighted={highlightedRowId === item.id ? highlightPhase : undefined}>
                {renderItem(index)}
              </div>
            </div>
          )) : visible.map(row => (
            <div
              key={row.key}
              ref={virtualizer.measureElement}
              data-index={row.index}
              data-virtual-row
              data-virtual-message={items[row.index].id}
              className="absolute left-0 w-full"
              style={{ top: row.start - scrollMargin, paddingBottom: VIRTUAL_ROW_GAP }}
            >
              <div data-message-highlighted={highlightedRowId === items[row.index].id ? highlightPhase : undefined}>
                {renderItem(row.index)}
              </div>
            </div>
          ))}
        </div>
      </VirtualTranscriptContext.Provider>
    </McpAppTranscriptRetention.Provider>
  )
})
