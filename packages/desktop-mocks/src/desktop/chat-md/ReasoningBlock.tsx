import { useEffect, useRef, useState } from 'react'
import { Brain, ChevronRight } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { useMockT } from "../i18n"

export function ReasoningBlock({
  text,
  blockDone,
  showContent = true,
  collapseOnDone = true,
  isFirst = false,
  frame,
  fps,
}: {
  text: string
  blockDone: boolean
  showContent?: boolean
  collapseOnDone?: boolean
  isFirst?: boolean
  frame?: number
  fps?: number
}) {
  const t = useMockT()
  const [elapsed, setElapsed] = useState(0)
  // Mount time when the block started live; 0 for a block that mounted done.
  const [startedAt] = useState(() => (!blockDone ? Date.now() : 0))
  const [expanded, setExpanded] = useState(showContent && (!blockDone || !collapseOnDone))
  const [autoExpanded, setAutoExpanded] = useState(showContent && !blockDone)
  const scrollRef = useRef<HTMLDivElement>(null)
  const rafRef = useRef(0)

  useEffect(() => {
    if (blockDone || !startedAt) return
    const tick = () => setElapsed(Math.round((Date.now() - startedAt) / 1000))
    const id = setInterval(tick, 1000)
    // Finishing stops the clock on the exact duration rather than the last tick.
    return () => {
      clearInterval(id)
      tick()
    }
  }, [blockDone, startedAt])

  // Streaming content opens once; finishing collapses it unless told otherwise.
  if (showContent && !blockDone && !autoExpanded) {
    setAutoExpanded(true)
    setExpanded(true)
  }
  const collapseKey = `${showContent}:${blockDone}:${collapseOnDone}`
  const [seenCollapseKey, setSeenCollapseKey] = useState(collapseKey)
  if (seenCollapseKey !== collapseKey) {
    setSeenCollapseKey(collapseKey)
    if (showContent && blockDone && collapseOnDone) setExpanded(false)
  }

  useEffect(() => {
    if (!showContent) return
    if (!expanded) return
    cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    })
    return () => cancelAnimationFrame(rafRef.current)
  }, [expanded, showContent, text])

  const active = !blockDone
  const label = active
    ? (elapsed >= 1 ? t("chat.reasoning.thinkingSeconds", { count: elapsed }) : t("chat.reasoning.thinking"))
    : (startedAt > 0 && elapsed >= 1 ? t("chat.reasoning.thoughtSeconds", { count: elapsed }) : t("chat.reasoning.thought"))

  const frameDriven = frame !== undefined && fps !== undefined && fps > 0
  const breathingOpacity = frameDriven
    ? 0.75 + 0.25 * Math.cos((2 * Math.PI * (frame as number)) / (2 * (fps as number)))
    : undefined

  return (
    <div className={cn('thinking-node mb-2', isFirst ? 'mt-0' : 'mt-2')}>
      <div
        className={cn(
          'flex items-center gap-1.5 text-xs text-muted-foreground',
          showContent && 'cursor-pointer select-none transition-colors hover:text-foreground',
        )}
        onClick={showContent ? () => setExpanded((v) => !v) : undefined}
      >
        {active
          ? (
            <Brain
              className={cn('size-3', !frameDriven && 'animate-pulse')}
              style={frameDriven ? { opacity: breathingOpacity } : undefined}
            />
          )
          : <Brain className="size-3" />
        }
        <span>{label}</span>
        {showContent && (
          <ChevronRight className={cn('size-3 transition-transform duration-200', expanded && 'rotate-90')} />
        )}
      </div>
      {showContent && expanded && (
        <div
          ref={scrollRef}
          className="thinking-content mt-1 max-h-32 overflow-y-auto pl-2 text-xs leading-relaxed text-muted-foreground/80 whitespace-pre-wrap"
        >
          {text}
        </div>
      )}
    </div>
  )
}
