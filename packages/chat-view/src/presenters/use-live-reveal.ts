import { useEffect, useMemo, useState } from 'react'
import type { ChatMessage } from '@superone/shared/agent-types'
import { parseMarkdownBlocksFast } from './markdown-blocks'

const consumed = new WeakSet<ChatMessage>()

// Reveal prose in small steps. A block containing markup appears as a unit so
// the renderer never receives a partial destination, embed or code fence.
export function revealBoundaries(text: string): number[] {
  const ends: number[] = []
  let offset = 0
  for (const block of parseMarkdownBlocksFast(text)) {
    const start = text.indexOf(block, offset)
    if (start < 0) return [text.length]
    offset = start + block.length
    if (!/[\u0060~[\]<>*_\\$|]|https?:|^ {4}/m.test(block)) {
      let index = start
      const step = Math.max(4, Math.ceil(text.length / 60))
      for (const char of block) {
        index += char.length
        if (index - (ends.at(-1) ?? 0) >= step) ends.push(index)
      }
    }
    if (ends.at(-1) !== offset) ends.push(offset)
  }
  return ends
}

export function useLiveHomeMessage(message: ChatMessage): ChatMessage {
  const first = message.content[0]
  const text = message.metadata?.botHome?.liveReveal && first?.type === 'text' ? first.text : ''
  const steps = useMemo(() => {
    if (!text || consumed.has(message) || typeof window === 'undefined'
      || !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return []
    return revealBoundaries(text)
  }, [message, text])
  const [frame, setFrame] = useState<{ id: string; index: number }>()
  useEffect(() => {
    if (steps.length < 2) return
    consumed.add(message)
    const start = performance.now()
    const duration = Math.min(900, Math.max(180, text.length * 4))
    let handle = 0
    let last = 0
    const tick = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / duration))
      const index = Math.floor((steps.length - 1) * progress)
      if (index > last) {
        last = index
        setFrame({ id: message.id, index })
      }
      if (progress < 1) handle = requestAnimationFrame(tick)
    }
    handle = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(handle)
  }, [message, steps, text])
  const index = frame?.id === message.id ? frame.index : 0
  return useMemo(() => {
    if (index >= steps.length - 1) return message
    // Widgets and app callbacks become available only with the full text.
    return { ...message, content: [{ type: 'text' as const, text: text.slice(0, steps[index]) }] }
  }, [message, steps, index, text])
}
