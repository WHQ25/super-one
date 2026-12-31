import { AnimatePresence, motion } from 'motion/react'
import { useDevicePipStore } from '@/stores/device-pip'
import { useDevicePreview } from './use-device-preview'

/** Keep controls clear of the native window caption even on short screens. */
export const DEVICE_EXPANDED_BOX: React.CSSProperties = {
  left: '5vw', top: 'max(5vh, 2.5rem)', width: '90vw', bottom: '5vh',
}

const FADE = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.16 },
} as const

/**
 * Everything the expanded overlay paints UNDER the device: the dimmed margins, and
 * the card the device sits on.
 *
 * Split out from `DevicePictureInPicture` for one reason — paint order. The
 * device itself lives in `DeviceHostLayer`, between this and the preview's
 * chrome, because it has to be above the card (or the card's `bg-background` would
 * hide it) and below the shrink and hide buttons (or a wide device would swallow
 * them). Three DOM siblings in that order is the whole mechanism; z-index cannot do
 * it, because the buttons live inside a box that would have to out-rank the device
 * as a whole for them to.
 */
export function DeviceOverlaySurface() {
  const { expanded } = useDevicePreview()

  const shrink = useDevicePipStore((state) => state.shrinkPreview)

  return (
    <AnimatePresence>
      {expanded && (
        <motion.div
          key="device-overlay-backdrop"
          data-device-preview-backdrop=""
          aria-hidden="true"
          {...FADE}
          className="pointer-events-auto fixed inset-0 bg-background/80 backdrop-blur-sm [-webkit-app-region:no-drag]"
          onClick={(event) => {
            if (event.target === event.currentTarget) shrink()
          }}
        >
          <div
            className="absolute overflow-hidden border border-border bg-background shadow-2xl"
            style={DEVICE_EXPANDED_BOX}
          />
        </motion.div>
      )}
    </AnimatePresence>
  )
}
