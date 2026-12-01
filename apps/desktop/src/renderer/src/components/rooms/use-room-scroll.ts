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
export function useRoomScroll(messages: readonly RoomMessage[] | null) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const [focused, setFocused] = useState(() => document.hasFocus())
  // The newest message the user had on screen at the end of the log.
  const [seenSeq, setSeenSeq] = useState(0)
  const loadedRef = useRef(false)
  const lastSeqRef = useRef(0)
  const lastSeq = messages?.at(-1)?.seq ?? 0

  const setBottom = useCallback((value: boolean) => {
    atBottomRef.current = value
    setAtBottom(value)
  }, [])
  const pin = useCallback(() => {
    const el = viewportRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])
  const scrollToBottom = useCallback(() => {
    pin()
    setBottom(true)
  }, [pin, setBottom])

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onScroll = () => setBottom(el.scrollHeight - el.scrollTop - el.clientHeight <= AT_BOTTOM_PX)
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [setBottom])

  // A window in the background is not being read, whatever it shows.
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
    if (!loadedRef.current || own || atBottomRef.current) scrollToBottom()
    loadedRef.current = true
    lastSeqRef.current = last?.seq ?? 0
  }, [messages, scrollToBottom])

  // What changes the end without a new message keeps it in view too: content that grows (a reply
  // bubble, a notice, late layout) and a viewport that shrinks (a taller composer).
  useEffect(() => {
    const content = contentRef.current
    const viewport = viewportRef.current
    if (!content || !viewport || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => { if (atBottomRef.current) pin() })
    observer.observe(content)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [pin])

  useEffect(() => {
    if (atBottom) setSeenSeq(lastSeq)
  }, [atBottom, lastSeq])

  const newCount = atBottom || !messages ? 0 : messages.filter((message) => message.seq > seenSeq).length
  return { viewportRef, contentRef, atBottom, reading: atBottom && focused, newCount, scrollToBottom }
}
