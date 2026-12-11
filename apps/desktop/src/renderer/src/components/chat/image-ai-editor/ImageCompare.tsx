import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { ChevronsLeftRight } from 'lucide-react'

export interface ImageCompareProps {
  /** The picture the result was made from. */
  before: string
  after: string
  beforeLabel: string
  afterLabel: string
  /** Names the slider for assistive technology. */
  label: string
}

const STEP = 5

/**
 * Before/after slider: the earlier picture shows left of the divider, the later
 * one right of it. Both fit the same box, so a same-size edit lines up exactly.
 */
export function ImageCompare({ before, after, beforeLabel, afterLabel, label }: ImageCompareProps) {
  const [position, setPosition] = useState(50)
  const boxRef = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)

  const moveTo = (clientX: number) => {
    const rect = boxRef.current?.getBoundingClientRect()
    if (!rect || !rect.width) return
    setPosition(Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100)))
  }
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    dragging.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
    moveTo(event.clientX)
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => { if (dragging.current) moveTo(event.clientX) }
  const onPointerUp = () => { dragging.current = false }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') setPosition((value) => Math.max(0, value - STEP))
    else if (event.key === 'ArrowRight') setPosition((value) => Math.min(100, value + STEP))
    else if (event.key === 'Home') setPosition(0)
    else if (event.key === 'End') setPosition(100)
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  const badge = 'pointer-events-none absolute top-3 rounded-full bg-background/80 px-2.5 py-0.5 text-xs text-muted-foreground shadow-sm backdrop-blur-sm'
  return (
    <div
      ref={boxRef}
      className="relative size-full touch-none select-none"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      data-testid="image-compare"
    >
      <img src={after} alt={afterLabel} draggable={false} className="absolute inset-0 size-full object-contain" />
      <img
        src={before}
        alt={beforeLabel}
        draggable={false}
        className="absolute inset-0 size-full object-contain"
        style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
      />
      <span className={`${badge} left-3`}>{beforeLabel}</span>
      <span className={`${badge} right-3`}>{afterLabel}</span>
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(position)}
        onKeyDown={onKeyDown}
        className="absolute inset-y-0 z-10 flex w-6 -translate-x-1/2 cursor-ew-resize items-center justify-center outline-none"
        style={{ left: `${position}%` }}
        data-testid="image-compare-handle"
      >
        <div className="h-full w-0.5 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.25)]" />
        <div className="absolute flex size-8 items-center justify-center rounded-full border border-border/60 bg-background text-foreground shadow-md">
          <ChevronsLeftRight className="size-4" />
        </div>
      </div>
    </div>
  )
}
