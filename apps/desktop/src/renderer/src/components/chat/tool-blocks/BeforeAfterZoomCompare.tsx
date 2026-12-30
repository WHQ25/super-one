import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { TransformWrapper, TransformComponent, useTransformEffect, type ReactZoomPanPinchContentRef } from 'react-zoom-pan-pinch'
import { BeforeAfterHandle, clampComparePosition } from '@superone/chat-view/presenters/BeforeAfterSlider'
import { IMAGE_ZOOM_CONFIG, ImageZoomControls, useImageZoomKeyboard } from '@/components/coding/image-zoom-shared'

export interface BeforeAfterZoomCompareProps {
  before: string
  after: string
  beforeLabel: string
  afterLabel: string
  label: string
  position: number
  onPositionChange: (position: number) => void
  onDraggingChange?: (dragging: boolean) => void
}

const EXCLUDED_HANDLE = { excluded: ['before-after-handle'] }

function applyLayerTransform(
  el: HTMLDivElement | null,
  state: { positionX: number; positionY: number; scale: number },
) {
  if (!el) return
  el.style.transform = `translate3d(${state.positionX}px, ${state.positionY}px, 0) scale(${state.scale})`
}

function BeforeLayerSync({ layerRef }: { layerRef: RefObject<HTMLDivElement | null> }) {
  useTransformEffect(({ state }) => {
    applyLayerTransform(layerRef.current, state)
  })
  return null
}

export function BeforeAfterZoomCompare({
  before,
  after,
  beforeLabel,
  afterLabel,
  label,
  position,
  onPositionChange,
  onDraggingChange,
}: BeforeAfterZoomCompareProps) {
  const apiRef = useRef<ReactZoomPanPinchContentRef | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const beforeLayerRef = useRef<HTMLDivElement>(null)
  const currentPosition = clampComparePosition(position)

  const syncTransform = useCallback((state: { positionX: number; positionY: number; scale: number }) => {
    applyLayerTransform(beforeLayerRef.current, state)
  }, [])

  useEffect(() => {
    apiRef.current?.resetTransform()
    syncTransform({ positionX: 0, positionY: 0, scale: 1 })
  }, [before, after, syncTransform])

  useImageZoomKeyboard(apiRef)

  return (
    <div ref={boxRef} className="relative size-full select-none" data-testid="image-compare">
      <TransformWrapper
        ref={apiRef}
        {...IMAGE_ZOOM_CONFIG}
        panning={EXCLUDED_HANDLE}
        doubleClick={EXCLUDED_HANDLE}
        onInit={(ref) => syncTransform(ref.state)}
        onTransform={(_ref, state) => syncTransform(state)}
      >
        <BeforeLayerSync layerRef={beforeLayerRef} />
        <ImageZoomControls />
        <TransformComponent
          wrapperStyle={{ width: '100%', height: '100%' }}
          contentStyle={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >
          <img
            src={after}
            alt={afterLabel}
            draggable={false}
            onLoad={() => apiRef.current?.resetTransform()}
            className="size-full select-none object-contain"
          />
        </TransformComponent>
      </TransformWrapper>
      <div
        className="pointer-events-none absolute inset-0 overflow-hidden"
        style={{ clipPath: `inset(0 ${100 - currentPosition}% 0 0)` }}
      >
        <div
          ref={beforeLayerRef}
          data-testid="image-compare-before-layer"
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transformOrigin: '0% 0%',
          }}
        >
          <img
            src={before}
            alt={beforeLabel}
            draggable={false}
            className="size-full select-none object-contain"
          />
        </div>
      </div>
      <BeforeAfterHandle
        boxRef={boxRef}
        position={currentPosition}
        label={label}
        onPositionChange={onPositionChange}
        onDraggingChange={onDraggingChange}
        className="before-after-handle"
      />
    </div>
  )
}
