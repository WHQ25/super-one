import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranscriptCache, useTranscriptState } from '@superone/ui/lib/chat/transcript-state'
import { useVirtualTranscript } from './virtual-transcript-context'
import { usePlaceholderMargins, useVirtualBlockAnchor } from './virtual-block-anchor'

/** A long turn can contain thousands of rows inside a single message. */
export function VirtualTranscriptBlock({ children, cacheKey, estimate = 48, id }: {
  children: ReactNode
  cacheKey: string
  estimate?: number
  id?: string
}) {
  const transcript = useVirtualTranscript()
  const element = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(!transcript)
  const [height, setHeight] = useTranscriptState(cacheKey, estimate)
  const persistHeight = useTranscriptCache<number>(cacheKey)
  const margins = usePlaceholderMargins(`${cacheKey}-margins`, visible)
  const { capture: captureMargins } = margins
  const measured = useRef(height)
  useVirtualBlockAnchor(element, visible, height)

  useLayoutEffect(() => {
    const node = element.current
    if (!node || !transcript) return
    return transcript.observeBlock(node, next => {
      if (!next) captureMargins(node)
      setVisible(next)
    })
  }, [transcript, captureMargins])

  useLayoutEffect(() => {
    const node = element.current
    if (!node || !visible || !transcript) return
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height
      if (next > 0) {
        measured.current = next
        persistHeight(next)
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [visible, transcript, persistHeight])

  useLayoutEffect(() => {
    if (!visible) setHeight(previous => Math.abs(previous - measured.current) < 0.5 ? previous : measured.current)
  }, [visible, setHeight])

  if (!transcript) return <>{children}</>
  return <div
    ref={element}
    data-virtual-block={cacheKey}
    data-virtual-segment={id}
    style={visible ? undefined : { height, ...margins.style }}
  >{visible && children}</div>
}

export function VirtualTurnSegment({ children, estimate, id }: { children: ReactNode; estimate?: number; id: string }) {
  return <VirtualTranscriptBlock cacheKey={`turn-segment-height-${id}`} estimate={estimate} id={id}>
    <div className="space-y-1">{children}</div>
  </VirtualTranscriptBlock>
}
