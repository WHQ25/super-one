import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { BeforeAfterSpec } from '@superone/shared/generative-ui/native-widgets'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { loadHostImage } from './PortableHostImage'
import { BeforeAfterCard } from './presenters/BeforeAfterCard'
import { BeforeAfterLabels, BeforeAfterSlider } from './presenters/BeforeAfterSlider'

type Phase = Awaited<ReturnType<typeof loadHostImage>>

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function PortableBeforeAfter({
  spec,
  title,
  toolUseId,
  projectPath,
}: {
  spec: BeforeAfterSpec
  title?: string
  toolUseId?: string
  projectPath?: string | null
}) {
  const { t } = useTranslation()
  const root = projectPath ?? undefined
  const beforePath = spec.before.previewPath ?? spec.before.savedPath
  const afterPath = spec.after.previewPath ?? spec.after.savedPath
  const loadKey = `${root ?? ''}\u0000${beforePath}\u0000${afterPath}`
  const [prevKey, setPrevKey] = useState(loadKey)
  const [beforePhase, setBeforePhase] = useState<Phase>({ kind: 'loading' })
  const [afterPhase, setAfterPhase] = useState<Phase>({ kind: 'loading' })
  const [loadError, setLoadError] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [modalDragging, setModalDragging] = useState(false)
  const [position, setPosition] = useState(() => spec.initialPosition ?? 50)
  const [specInitial, setSpecInitial] = useState(spec.initialPosition)

  if (prevKey !== loadKey) {
    setPrevKey(loadKey)
    setBeforePhase({ kind: 'loading' })
    setAfterPhase({ kind: 'loading' })
    setLoadError(false)
  }

  if (specInitial !== spec.initialPosition) {
    setSpecInitial(spec.initialPosition)
    setPosition(spec.initialPosition ?? 50)
  }

  useEffect(() => {
    let active = true
    void loadHostImage(root, beforePath, false).then((phase) => {
      if (active) setBeforePhase(phase)
    })
    void loadHostImage(root, afterPath, false).then((phase) => {
      if (active) setAfterPhase(phase)
    })
    return () => { active = false }
  }, [root, beforePath, afterPath])

  useEffect(() => {
    if (!expanded) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [expanded])

  const confirmLoad = () => {
    setLoadError(false)
    if (beforePhase.kind === 'confirm') {
      setBeforePhase({ kind: 'loading' })
      void loadHostImage(root, beforePath, true).then(setBeforePhase)
    }
    if (afterPhase.kind === 'confirm') {
      setAfterPhase({ kind: 'loading' })
      void loadHostImage(root, afterPath, true).then(setAfterPhase)
    }
  }

  const loading = beforePhase.kind === 'loading' || afterPhase.kind === 'loading'
  const needsConfirm = !loading && (beforePhase.kind === 'confirm' || afterPhase.kind === 'confirm')
  const failed = loadError || beforePhase.kind === 'fallback' || afterPhase.kind === 'fallback'
  const totalBytes = (beforePhase.kind === 'confirm' ? (beforePhase.size ?? 0) : 0)
    + (afterPhase.kind === 'confirm' ? (afterPhase.size ?? 0) : 0)
  const confirmLabel = totalBytes > 0
    ? `${t('beforeAfter.loadImages')} (${formatSize(totalBytes)})`
    : t('beforeAfter.loadImages')

  const beforeSrc = beforePhase.kind === 'ready' ? beforePhase.dataUri : undefined
  const afterSrc = afterPhase.kind === 'ready' ? afterPhase.dataUri : undefined
  const beforeLabel = spec.before.label || t('beforeAfter.before')
  const afterLabel = spec.after.label || t('beforeAfter.after')

  return (
    <>
      <BeforeAfterCard
        title={title}
        toolUseId={toolUseId}
        beforeSrc={beforeSrc}
        afterSrc={afterSrc}
        beforeLabel={beforeLabel}
        afterLabel={afterLabel}
        note={spec.note}
        position={position}
        loading={loading}
        error={failed}
        confirmLabel={needsConfirm ? confirmLabel : undefined}
        onConfirmLoad={needsConfirm ? confirmLoad : undefined}
        onPositionChange={setPosition}
        onExpand={beforeSrc && afterSrc ? () => setExpanded(true) : undefined}
        onBeforeError={() => setLoadError(true)}
        onAfterError={() => setLoadError(true)}
      />
      {expanded && beforeSrc && afterSrc && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title || t('beforeAfter.title')}
          className="group/compare fixed inset-0 z-50 flex flex-col bg-background/95 touch-none"
        >
          <BeforeAfterLabels
            beforeLabel={beforeLabel}
            afterLabel={afterLabel}
            visible={modalDragging}
            hoverOnly
            beforeClassName="left-4 top-[calc(env(safe-area-inset-top)+3.5rem)]"
            afterClassName="right-4 top-[calc(env(safe-area-inset-top)+3.5rem)]"
          />
          <IconButton
            variant="overlay"
            size="xl"
            onClick={() => setExpanded(false)}
            aria-label={t('beforeAfter.close')}
            className="absolute right-3 top-[max(0.75rem,env(safe-area-inset-top))] z-30"
          >
            <X className="size-4" />
          </IconButton>
          <div className="absolute inset-0 px-3 py-14">
            <BeforeAfterSlider
              before={beforeSrc}
              after={afterSrc}
              beforeLabel={beforeLabel}
              afterLabel={afterLabel}
              label={t('beforeAfter.sliderLabel')}
              position={position}
              showLabels={false}
              onDraggingChange={setModalDragging}
              onPositionChange={setPosition}
            />
          </div>
          {spec.note && (
            <div className="pointer-events-none absolute bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-20 max-w-[85vw] -translate-x-1/2 truncate rounded-full border border-border/50 bg-background/85 px-3.5 py-1 text-xs text-muted-foreground shadow-sm backdrop-blur-sm">
              {spec.note}
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}
