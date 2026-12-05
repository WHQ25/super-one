import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RoomMessage } from '@superone/shared/bot-rooms'

/** Within this of the end the user is reading the newest messages. */
const AT_BOTTOM_PX = 24

/**
 * Where the user is in a room's log, the way a chat app keeps it. The log
 * follows new messages only while the user is at its end; scrolled up it stays
 * put and counts what arrived. The user's own message always jumps to the end.
 * `reading` is what "read" means: at the end, in a window that has focus.
 */
export function useRoomScroll(
  messages: readonly RoomMessage[] | null,
  options?: { suppressInitialScroll?: boolean },
) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const [focused, setFocused] = useState(() => document.hasFocus())
  const [seenSeq, setSeenSeq] = useState(0)
  const loadedRef = useRef(false)
  const lastSeqRef = useRef(0)
  const suppressInitialScroll = Boolean(options?.suppressInitialScroll)
  const suppressInitialScrollRef = useRef(suppressInitialScroll)
  // Declared before the layout effect below that reads it.
  useLayoutEffect(() => { suppressInitialScrollRef.current = suppressInitialScroll })
  const lastSeq = messages?.at(-1)?.seq ?? 0

  const setBottom = useCallback((value: boolean) => {
    if (atBottomRef.current === value) return
    atBottomRef.current = value
    setAtBottom(value)
  }, [])
  const isFollowingEnd = useCallback(() => atBottomRef.current, [])
  const pin = useCallback(() => {
    const el = viewportRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])
  const scrollToBottom = useCallback(() => {
    pin()
    setBottom(true)
  }, [pin, setBottom])
  const pauseAutoScroll = useCallback(() => {
    loadedRef.current = true
    atBottomRef.current = false
    const el = viewportRef.current
    if (!el || el.scrollHeight > el.clientHeight) setAtBottom(false)
  }, [])

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onScroll = () => setBottom(el.scrollHeight - el.scrollTop - el.clientHeight <= AT_BOTTOM_PX)
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [setBottom])

  useEffect(() => {
    const sync = () => setFocused(document.hasFocus())
    window.addEventListener('focus', sync)
    window.addEventListener('blur', sync)
    return () => {
      window.removeEventListener('focus', sync)
      window.removeEventListener('blur', sync)
    }
  }, [])

  useLayoutEffect(() => {
    if (!messages) return
    const last = messages.at(-1)
    const own = last?.sender.kind === 'user' && last.seq > lastSeqRef.current
    if (!loadedRef.current && suppressInitialScrollRef.current) {
      atBottomRef.current = false
      const el = viewportRef.current
      if (!el || el.scrollHeight > el.clientHeight) setAtBottom(false)
    } else if (!loadedRef.current || own || atBottomRef.current) {
      scrollToBottom()
    }
    loadedRef.current = true
    lastSeqRef.current = last?.seq ?? 0
  }, [messages, scrollToBottom, setBottom])

  useEffect(() => {
    const content = contentRef.current
    const viewport = viewportRef.current
    if (!content || !viewport || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => { if (atBottomRef.current) pin() })
    observer.observe(content)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [pin])

  // At the end, everything arrived so far counts as seen; adopted while rendering.
  if (atBottom && seenSeq !== lastSeq) setSeenSeq(lastSeq)

  const newCount = atBottom || !messages ? 0 : messages.filter((message) => message.seq > seenSeq).length
  return { viewportRef, contentRef, atBottom, reading: atBottom && focused, newCount, scrollToBottom, pauseAutoScroll, isFollowingEnd }
}
