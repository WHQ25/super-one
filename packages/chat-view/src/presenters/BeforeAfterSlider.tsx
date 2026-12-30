import { useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import { cn } from '@superone/ui/lib/utils'

const STEP = 5
const FINE_STEP = 1

export function clampComparePosition(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 50
  return Math.min(100, Math.max(0, value))
}

export interface BeforeAfterLabelsProps {
  beforeLabel: string
  afterLabel: string
  visible?: boolean
  hoverOnly?: boolean
  beforeClassName?: string
  afterClassName?: string
}

export function BeforeAfterLabels({
  beforeLabel,
  afterLabel,
  visible = false,
  hoverOnly = true,
  beforeClassName = 'left-3 top-3',
  afterClassName = 'right-3 top-3',
}: BeforeAfterLabelsProps) {
  const cls = cn(
    'pointer-events-none absolute z-10 max-w-[40%] truncate rounded-full border border-border/40 bg-background/85 px-2.5 py-0.5 text-xs font-medium text-foreground shadow-sm backdrop-blur-sm',
    hoverOnly && 'transition-opacity duration-150',
    hoverOnly && (visible ? 'opacity-100' : 'opacity-0 group-hover/compare:opacity-100 group-has-[:focus-visible]/compare:opacity-100'),
  )
  return (
    <>
      <span className={cn(cls, beforeClassName)}>{beforeLabel}</span>
      <span className={cn(cls, afterClassName)}>{afterLabel}</span>
    </>
  )
}

export interface BeforeAfterHandleProps {
  boxRef: RefObject<HTMLDivElement | null>
  position: number
  label: string
  onPositionChange: (position: number) => void
  onDraggingChange?: (dragging: boolean) => void
  className?: string
}

export function BeforeAfterHandle({
  boxRef,
  position,
  label,
  onPositionChange,
  onDraggingChange,
  className,
}: BeforeAfterHandleProps) {
  const [isDragging, setIsDragging] = useState(false)
  const dragging = useRef(false)
  const currentPosition = clampComparePosition(position)

  const moveTo = (clientX: number) => {
    const rect = boxRef.current?.getBoundingClientRect()
    if (!rect || !rect.width) return
    onPositionChange(clampComparePosition(((clientX - rect.left) / rect.width) * 100))
  }

  const setDraggingState = (next: boolean) => {
    dragging.current = next
    setIsDragging(next)
    onDraggingChange?.(next)
  }

  const onHandlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    setDraggingState(true)
    event.currentTarget.setPointerCapture?.(event.pointerId)
    moveTo(event.clientX)
  }

  const onHandlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return
    event.stopPropagation()
    moveTo(event.clientX)
  }

  const onHandlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    event.stopPropagation()
    if (dragging.current) setDraggingState(false)
  }

  const onHandleClick = (event: MouseEvent<HTMLDivElement>) => {
    event.stopPropagation()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.shiftKey ? FINE_STEP : STEP
    if (event.key === 'ArrowLeft') onPositionChange(clampComparePosition(currentPosition - delta))
    else if (event.key === 'ArrowRight') onPositionChange(clampComparePosition(currentPosition + delta))
    else if (event.key === 'Home') onPositionChange(0)
    else if (event.key === 'End') onPositionChange(100)
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(currentPosition)}
      onPointerDown={onHandlePointerDown}
      onPointerMove={onHandlePointerMove}
      onPointerUp={onHandlePointerUp}
      onPointerCancel={onHandlePointerUp}
      onClick={onHandleClick}
      onKeyDown={onKeyDown}
      className={cn(
        'group/handle absolute inset-y-0 z-20 flex w-7 -translate-x-1/2 cursor-ew-resize touch-none items-center justify-center outline-none focus-visible:shadow-none [@media(pointer:coarse)]:w-10',
        className,
      )}
      style={{ left: `${currentPosition}%` }}
      data-testid="image-compare-handle"
    >
      <div
        className={cn(
          'h-full rounded-full transition-all duration-150',
          isDragging
            ? 'w-[3px] bg-primary shadow-[0_0_10px_color-mix(in_oklab,var(--primary)_65%,transparent)]'
            : 'w-0.5 bg-white/90 shadow-[0_0_0_1px_rgba(0,0,0,0.25)] group-hover/handle:w-[3px] group-hover/handle:bg-primary group-hover/handle:shadow-[0_0_10px_color-mix(in_oklab,var(--primary)_65%,transparent)] group-focus-visible/handle:w-[3px] group-focus-visible/handle:bg-primary group-focus-visible/handle:shadow-[0_0_10px_color-mix(in_oklab,var(--primary)_65%,transparent)]',
        )}
      />
    </div>
  )
}

export interface BeforeAfterSliderProps {
  before: string
  after: string
  beforeLabel: string
  afterLabel: string
  label: string
  initialPosition?: number
  position?: number
  showLabels?: boolean
  expandLabel?: string
  onImageClick?: () => void
  onDraggingChange?: (dragging: boolean) => void
  onPositionChange?: (position: number) => void
  onBeforeError?: () => void
  onAfterError?: () => void
  className?: string
}

export function BeforeAfterSlider({
  before,
  after,
  beforeLabel,
  afterLabel,
  label,
  initialPosition = 50,
  position,
  showLabels = true,
  expandLabel,
  onImageClick,
  onDraggingChange,
  onPositionChange,
  onBeforeError,
  onAfterError,
  className,
}: BeforeAfterSliderProps) {
  const [internalPosition, setInternalPosition] = useState(() => clampComparePosition(initialPosition))
  const boxRef = useRef<HTMLDivElement>(null)
  const currentPosition = position !== undefined ? clampComparePosition(position) : internalPosition

  const updatePosition = (next: number) => {
    const clamped = clampComparePosition(next)
    if (position === undefined) setInternalPosition(clamped)
    onPositionChange?.(clamped)
  }

  return (
    <div
      ref={boxRef}
      className={cn(
        'relative size-full select-none',
        showLabels && 'group/compare',
        className,
      )}
      data-testid="image-compare"
    >
      <img
        src={after}
        alt={afterLabel}
        draggable={false}
        onError={onAfterError}
        className="pointer-events-none absolute inset-0 size-full object-contain"
      />
      <img
        src={before}
        alt={beforeLabel}
        draggable={false}
        onError={onBeforeError}
        className="pointer-events-none absolute inset-0 size-full object-contain"
        style={{ clipPath: `inset(0 ${100 - currentPosition}% 0 0)` }}
      />
      {onImageClick && (
        <button
          type="button"
          onClick={onImageClick}
          aria-label={expandLabel}
          className="absolute inset-0 z-0 cursor-zoom-in rounded-lg border-0 bg-transparent p-0 outline-none focus-visible:ring-0 focus-visible:shadow-none"
        />
      )}
      {showLabels && (
        <BeforeAfterLabels
          beforeLabel={beforeLabel}
          afterLabel={afterLabel}
          hoverOnly={false}
        />
      )}
      <BeforeAfterHandle
        boxRef={boxRef}
        position={currentPosition}
        label={label}
        onPositionChange={updatePosition}
        onDraggingChange={onDraggingChange}
      />
    </div>
  )
}
