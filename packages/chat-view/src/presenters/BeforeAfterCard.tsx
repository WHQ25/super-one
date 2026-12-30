import { useState } from 'react'
import { Download, Loader2, TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { BeforeAfterLabels, BeforeAfterSlider } from './BeforeAfterSlider'

export interface BeforeAfterCardProps {
  title?: string
  toolUseId?: string
  beforeSrc?: string | null
  afterSrc?: string | null
  beforeLabel?: string
  afterLabel?: string
  note?: string
  initialPosition?: number
  position?: number
  loading?: boolean
  error?: boolean
  confirmLabel?: string
  onConfirmLoad?: () => void
  onExpand?: () => void
  onPositionChange?: (position: number) => void
  onBeforeError?: () => void
  onAfterError?: () => void
}

export function BeforeAfterCard({
  title,
  toolUseId,
  beforeSrc,
  afterSrc,
  beforeLabel,
  afterLabel,
  note,
  initialPosition,
  position,
  loading,
  error,
  confirmLabel,
  onConfirmLoad,
  onExpand,
  onPositionChange,
  onBeforeError,
  onAfterError,
}: BeforeAfterCardProps) {
  const { t } = useTranslation()
  const [dragging, setDragging] = useState(false)
  const resolvedBeforeLabel = beforeLabel || t('beforeAfter.before')
  const resolvedAfterLabel = afterLabel || t('beforeAfter.after')
  const ready = !loading && !error && !onConfirmLoad && Boolean(beforeSrc) && Boolean(afterSrc)

  return (
    <section
      aria-label={title || t('beforeAfter.title')}
      className="@container my-2 min-w-0"
      data-native-widget="before-after"
      data-tool-use-id={toolUseId}
    >
      <div className="group/compare relative flex min-w-0 flex-col rounded-lg bg-muted/40 p-2">
        <div className="relative h-[clamp(17rem,85cqw,23rem)] w-full min-w-0 @min-[520px]:h-[clamp(20rem,57cqw,25rem)]">
          {ready && beforeSrc && afterSrc ? (
            <>
              <BeforeAfterLabels
                beforeLabel={resolvedBeforeLabel}
                afterLabel={resolvedAfterLabel}
                visible={dragging}
                hoverOnly
              />
              <BeforeAfterSlider
                before={beforeSrc}
                after={afterSrc}
                beforeLabel={resolvedBeforeLabel}
                afterLabel={resolvedAfterLabel}
                label={t('beforeAfter.sliderLabel')}
                initialPosition={initialPosition}
                position={position}
                showLabels={false}
                expandLabel={onExpand ? t('beforeAfter.expand') : undefined}
                onImageClick={onExpand}
                onDraggingChange={setDragging}
                onPositionChange={onPositionChange}
                onBeforeError={onBeforeError}
                onAfterError={onAfterError}
              />
            </>
          ) : loading ? (
            <div role="status" className="flex size-full items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 aria-hidden className="size-4 animate-spin" />
              {t('beforeAfter.loading')}
            </div>
          ) : onConfirmLoad ? (
            <div className="flex size-full items-center justify-center p-4">
              <button
                type="button"
                onClick={onConfirmLoad}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3.5 py-1.5 text-xs font-medium text-foreground shadow-sm transition-colors hover:bg-muted"
              >
                <Download aria-hidden className="size-3.5" />
                {confirmLabel || t('beforeAfter.loadImages')}
              </button>
            </div>
          ) : (
            <div role="status" className="flex size-full items-center justify-center gap-2 text-xs text-destructive">
              <TriangleAlert aria-hidden className="size-4" />
              {t('beforeAfter.unavailable')}
            </div>
          )}
        </div>
        {note && (
          <p className="mt-2 w-full break-words text-center text-xs text-muted-foreground" data-before-after-note="">
            {note}
          </p>
        )}
      </div>
    </section>
  )
}
