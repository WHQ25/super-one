import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { EyeOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'
import { useChatStore } from '@/stores/chat'
import { selectActiveChatSessionId } from '@/stores/chat-store/selectors'
import { useMosaicStore } from '@/stores/mosaic'
import { useComputerViewfinderStore } from '@/stores/computer-viewfinder'
import { useOwnsViewfinder } from '@/stores/agent-viewfinder'
import { usePipPlacement } from '@/hooks/use-pip-placement'
import { PIP_RESIZE_CORNERS, usePipInteraction } from '@/hooks/use-pip-interaction'
import {
  COMPUTER_PIP_DIMENSIONS,
  computerPipAspect,
  computerPipCaptureSize,
} from './computer-pip-layout'
import { createComputerUseFrameQueue } from './computer-use-frame-queue'

const CAPTURE_RESIZE_DEBOUNCE_MS = 120

function loadJpeg(data: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Computer Use frame decode failed'))
    image.src = `data:image/jpeg;base64,${data}`
  })
}

function paintFrame(canvas: HTMLCanvasElement, image: HTMLImageElement): void {
  const width = image.naturalWidth
  const height = image.naturalHeight
  if (width <= 0 || height <= 0) return
  const context = canvas.getContext('2d')
  if (!context) return
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  context.drawImage(image, 0, 0)
}

/**
 * Draw each frame onto a canvas instead of swapping an `<img>` data URL.
 * The canvas keeps the last picture that finished decoding, so a later frame
 * cannot blank the preview while its own JPEG is still loading.
 */
function useComputerUseFrameCanvas(
  data: string | null,
  canvasRef: RefObject<HTMLCanvasElement | null>,
): void {
  const pushRef = useRef<(data: string) => void>(() => {})

  useEffect(() => {
    let active = true
    const queue = createComputerUseFrameQueue(async (encoded) => {
      const image = await loadJpeg(encoded)
      if (!active) return
      const canvas = canvasRef.current
      if (canvas) paintFrame(canvas, image)
    })
    pushRef.current = (value) => {
      if (active) queue.push(value)
    }
    return () => {
      active = false
      queue.close()
      pushRef.current = () => {}
    }
  }, [canvasRef])

  useEffect(() => {
    if (data) pushRef.current(data)
  }, [data])
}

export function ComputerUsePictureInPicture() {
  const { t } = useTranslation()
  const currentSessionId = useChatStore(selectActiveChatSessionId)
  const target = useComputerViewfinderStore((state) => (
    currentSessionId ? state.targets[currentSessionId] ?? null : null
  ))
  const frame = useComputerViewfinderStore((state) => (
    currentSessionId ? state.frames[currentSessionId] ?? null : null
  ))
  const hidden = useComputerViewfinderStore((state) => (
    currentSessionId ? state.hiddenSessions[currentSessionId] === true : false
  ))
  const mosaicMode = useMosaicStore((state) => state.mode)
  const owns = useOwnsViewfinder(
    'computer',
    currentSessionId,
    target?.windowId != null ? String(target.windowId) : null,
  )
  const wanted = target?.active === true
    && target.sessionId === currentSessionId
    && mosaicMode === 'single'
    && !hidden
  const showPip = wanted && owns
  const aspect = computerPipAspect(frame
    ? { width: frame.width, height: frame.height }
    : target?.sourceWidth && target.sourceHeight
      ? { width: target.sourceWidth, height: target.sourceHeight }
      : null)

  // The captured window is the preview's identity — the session alone would collide
  // when one session is walked from one window to another.
  const { bounds, layout, setLayout } = usePipPlacement({
    key: target?.sessionId != null && target.windowId != null
      ? `${target.sessionId}:${target.windowId}`
      : null,
    active: showPip,
    aspect,
    dims: COMPUTER_PIP_DIMENSIONS,
  })
  const lastCaptureSizeRef = useRef('')

  useEffect(() => {
    if (!showPip || !target?.sessionId || target.windowId == null || !layout) {
      lastCaptureSizeRef.current = ''
      return
    }
    const windowId = target.windowId
    const captureSize = computerPipCaptureSize(layout, window.devicePixelRatio)
    const requestKey = `${target.sessionId}:${windowId}:${captureSize.width}x${captureSize.height}`
    if (lastCaptureSizeRef.current === requestKey) return
    const timer = window.setTimeout(() => {
      lastCaptureSizeRef.current = requestKey
      void window.app.resizeComputerUseViewfinder(
        target.sessionId,
        windowId,
        captureSize.width,
        captureSize.height,
      ).then((resized) => {
        if (!resized && lastCaptureSizeRef.current === requestKey) {
          lastCaptureSizeRef.current = ''
        }
      }, () => {
        if (lastCaptureSizeRef.current === requestKey) lastCaptureSizeRef.current = ''
      })
    }, CAPTURE_RESIZE_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [frame?.height, frame?.width, layout, showPip, target?.sessionId, target?.windowId])

  const targetSessionId = target?.sessionId
  const focusPreview = useCallback(() => {
    if (targetSessionId) void window.app.focusComputerUseViewfinder(targetSessionId)
  }, [targetSessionId])

  const { onPointerDown: onPreviewPointerDown, startResize } = usePipInteraction({
    bounds,
    layout,
    setLayout,
    aspect,
    dims: COMPUTER_PIP_DIMENSIONS,
    active: showPip,
    onClick: focusPreview,
  })

  const canvasRef = useRef<HTMLCanvasElement>(null)
  useComputerUseFrameCanvas(showPip ? frame?.data ?? null : null, canvasRef)

  const cursorVisible = target?.cursorX != null
    && target.cursorY != null
    && (target.sourceWidth ?? 0) > 0
    && (target.sourceHeight ?? 0) > 0

  return (
    <AnimatePresence>
      {showPip && target && layout && (
        <motion.div
          key={`${target.sessionId}:${target.windowId ?? 'unknown'}`}
          data-computer-use-pip=""
          aria-label={t('chat.computerUsePreview.label')}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="group/computer-pip pointer-events-none fixed overflow-hidden rounded-xl border border-border bg-black shadow-2xl"
          style={{ left: layout.left, top: layout.top, width: layout.width, height: layout.height }}
        >
          <canvas
            ref={canvasRef}
            aria-hidden="true"
            className="size-full object-contain"
          />
          {cursorVisible && (
            <motion.span
              aria-hidden="true"
              className="absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-orange-500 shadow-md"
              animate={target.pulse ? { scale: [1.7, 1] } : { scale: 1 }}
              transition={{ duration: 0.24, ease: 'easeOut' }}
              style={{
                left: `${(target.cursorX! / target.sourceWidth!) * 100}%`,
                top: `${(target.cursorY! / target.sourceHeight!) * 100}%`,
              }}
            />
          )}
          <div
            data-computer-use-pip-drag-handle=""
            role="button"
            tabIndex={0}
            aria-label={t('chat.computerUsePreview.focus')}
            className="pointer-events-auto absolute inset-0 cursor-grab rounded-xl outline-none active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-ring"
            onPointerDown={onPreviewPointerDown}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              focusPreview()
            }}
          />
          <div className="pointer-events-none absolute right-1 top-1 z-10 rounded-md bg-background/70 p-0.5 opacity-0 shadow-sm backdrop-blur-sm transition-opacity group-hover/computer-pip:pointer-events-auto group-hover/computer-pip:opacity-100 group-focus-within/computer-pip:pointer-events-auto group-focus-within/computer-pip:opacity-100">
            <IconButton
              aria-label={t('chat.computerUsePreview.hide')}
              tooltip={t('chat.computerUsePreview.hide')}
              tooltipSide="bottom"
              size="xs"
              variant="ghost"
              onClick={() => {
                if (!currentSessionId) return
                useComputerViewfinderStore.getState().hide(currentSessionId)
                void window.app.hideComputerUseViewfinder(currentSessionId, target.windowId)
              }}
            >
              <EyeOff />
            </IconButton>
          </div>
          {PIP_RESIZE_CORNERS.map(({ corner, className }) => (
            <div
              key={corner}
              data-computer-use-pip-resize={corner}
              className={cn('pointer-events-auto absolute z-20 size-4', className)}
              onPointerDown={(event) => startResize(corner, event)}
            />
          ))}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
