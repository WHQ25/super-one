import { useMemo, useState, type CSSProperties } from 'react'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ImageGenerationItem } from '@superone/shared/agent-types'
import type { BeforeAfterSpec } from '@superone/shared/generative-ui/native-widgets'
import { BeforeAfterCard } from '@superone/chat-view/presenters/BeforeAfterCard'
import { BeforeAfterLabels } from '@superone/chat-view/presenters/BeforeAfterSlider'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@superone/ui/components/ui/dialog'
import { useChatStore, useSessionScope } from '@/stores/chat'
import { lightboxButtonPosition } from '../image-lightbox'
import { imageFullPath, imageThumbPath, useImageMediaSrc } from '../image-shared'
import { useGalleryImagePaths } from '../transcript/use-gallery-image-paths'
import { BeforeAfterZoomCompare } from './BeforeAfterZoomCompare'

export interface BeforeAfterBlockProps {
  spec: BeforeAfterSpec
  title?: string
  toolUseId?: string
  projectPath?: string | null
}

export function BeforeAfterBlock({ spec, title, toolUseId, projectPath }: BeforeAfterBlockProps) {
  const { t } = useTranslation()
  const scope = useSessionScope()
  const activeProject = useChatStore((s) => s.activeProject)
  const root = projectPath ?? scope?.projectPath ?? activeProject

  const sourceItems = useMemo<ImageGenerationItem[]>(() => [
    {
      id: 'before',
      type: 'image_generation',
      status: 'completed',
      savedPath: spec.before.savedPath,
      ...(spec.before.previewPath ? { previewPath: spec.before.previewPath } : {}),
    },
    {
      id: 'after',
      type: 'image_generation',
      status: 'completed',
      savedPath: spec.after.savedPath,
      ...(spec.after.previewPath ? { previewPath: spec.after.previewPath } : {}),
    },
  ], [spec.before.savedPath, spec.before.previewPath, spec.after.savedPath, spec.after.previewPath])

  const [beforeItem, afterItem] = useGalleryImagePaths(sourceItems, root)
  const beforeFailed = beforeItem.status === 'failed'
  const afterFailed = afterItem.status === 'failed'

  const beforeThumb = useImageMediaSrc(imageThumbPath(beforeItem), beforeFailed)
  const afterThumb = useImageMediaSrc(imageThumbPath(afterItem), afterFailed)
  const beforeFull = useImageMediaSrc(imageFullPath(beforeItem), beforeFailed)
  const afterFull = useImageMediaSrc(imageFullPath(afterItem), afterFailed)

  const [expanded, setExpanded] = useState(false)
  const [modalDragging, setModalDragging] = useState(false)
  const [position, setPosition] = useState(() => spec.initialPosition ?? 50)
  const [specInitial, setSpecInitial] = useState(spec.initialPosition)
  if (specInitial !== spec.initialPosition) {
    setSpecInitial(spec.initialPosition)
    setPosition(spec.initialPosition ?? 50)
  }

  const error = beforeFailed || afterFailed || beforeThumb.loadError || afterThumb.loadError
  const loading = !error && (!beforeThumb.src || !afterThumb.src)
  const beforeLabel = spec.before.label || t('beforeAfter.before')
  const afterLabel = spec.after.label || t('beforeAfter.after')
  const fullscreenBefore = beforeFull.src ?? beforeThumb.src
  const fullscreenAfter = afterFull.src ?? afterThumb.src

  return (
    <>
      <BeforeAfterCard
        title={title}
        toolUseId={toolUseId}
        beforeSrc={beforeThumb.src}
        afterSrc={afterThumb.src}
        beforeLabel={beforeLabel}
        afterLabel={afterLabel}
        note={spec.note}
        position={position}
        loading={loading}
        error={error}
        onPositionChange={setPosition}
        onBeforeError={beforeThumb.onError}
        onAfterError={afterThumb.onError}
        onExpand={() => setExpanded(true)}
      />
      {expanded && fullscreenBefore && fullscreenAfter && (
        <Dialog open={expanded} onOpenChange={setExpanded} modal={false}>
          <DialogContent
            showCloseButton={false}
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            className="left-0 top-0 h-screen max-h-none w-screen max-w-none translate-x-0 translate-y-0 gap-0 overflow-hidden rounded-none border-0 bg-background/95 p-0 shadow-none sm:max-w-none"
          >
            <DialogTitle className="sr-only">{title || t('beforeAfter.title')}</DialogTitle>
            <div className="group/compare relative size-full">
              <BeforeAfterLabels
                beforeLabel={beforeLabel}
                afterLabel={afterLabel}
                visible={modalDragging}
                hoverOnly
                beforeClassName="left-5 top-14"
                afterClassName="right-5 top-14"
              />
              <div className="absolute inset-0 px-[5vw] py-[5vh]">
                <BeforeAfterZoomCompare
                  before={fullscreenBefore}
                  after={fullscreenAfter}
                  beforeLabel={beforeLabel}
                  afterLabel={afterLabel}
                  label={t('beforeAfter.sliderLabel')}
                  position={position}
                  onDraggingChange={setModalDragging}
                  onPositionChange={setPosition}
                />
              </div>
            </div>
            <DialogClose asChild>
              <IconButton
                variant="overlay"
                size="xl"
                style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
                className={lightboxButtonPosition('close')}
                aria-label={t('beforeAfter.close')}
              >
                <X className="size-4" />
              </IconButton>
            </DialogClose>
            {spec.note && (
              <div className="pointer-events-none absolute left-1/2 top-3 z-20 max-w-[calc(100vw-14rem)] -translate-x-1/2 truncate rounded-full border border-border/50 bg-background/85 px-3.5 py-1 text-xs text-muted-foreground shadow-sm backdrop-blur-sm">
                {spec.note}
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
