import { useCallback, useEffect, useRef, useState } from 'react'
import { Code, Download, Loader2, X, Info, ChevronLeft, ChevronRight, Copy, FolderOpen, MessageSquarePlus, ClipboardCopy, ImageIcon, Pencil, Save, Sparkles, SquareSplitHorizontal } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { useTranslation } from 'react-i18next'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { AdaptiveContextMenu } from '@/components/AdaptiveContextMenu'
import type { AdaptiveMenuEntry } from '@/lib/native-context-menu'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@superone/ui/components/ui/dialog'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@superone/ui/components/ui/hover-card'
import { toast } from 'sonner'
import { ImagePreview } from '@/components/coding/ImagePreview'
import { mediaUrlFor, toMediaUrl } from '@/lib/path-utils'
import { tryCopySvgAsPng } from '@/lib/clipboard'
import { useMediaServerPort, useMediaUrl } from '@/hooks/use-media-server-port'
import { SelectionContextMenuZone } from './SelectionContextMenu'
import { chatInputAPI } from './composer/chat-input-api'
import { lightboxButtonPosition } from './image-lightbox'
import { ImageAnnotationEditor } from './image-editor/ImageAnnotationEditor'
import { openImageAIEditor, useYieldToImageAIEditor } from './image-ai-editor/image-ai-editor-host'
import { ImageCompare } from './image-ai-editor/ImageCompare'
import { useAppStore } from '@/stores/app'
import type { ImageGenerationItem, MediaProviderStatus } from '@superone/shared/agent-types'
import { resolveMediaModelLabel, resolveMediaProviderLabel } from '@superone/shared/media-provider-labels'

/** Path used for gallery thumbs — prefers the downscaled preview when present. */
export function imageThumbPath(item: ImageGenerationItem): string | undefined {
  return item.previewPath ?? item.savedPath
}

/** Path used for the fullscreen viewer / download / drag — always the original when available. */
export function imageFullPath(item: ImageGenerationItem): string | undefined {
  return item.savedPath ?? item.previewPath
}

export function buildImageFileName(item: ImageGenerationItem): string {
  const slugSource = item.revisedPrompt?.trim() || `image-${item.id}`
  const slug = slugSource
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `${slug || 'generated-image'}.png`
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function ImageSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn('image-skeleton flex items-center justify-center', className)}>
      <ImageIcon className="size-6 animate-breathe text-muted-foreground" />
    </div>
  )
}

export function useImageDataUri(savedPath: string | undefined, isFailed: boolean) {
  const [dataUri, setDataUri] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  // Another file clears the last error (and, with nothing to read, the image) during render.
  const [readFor, setReadFor] = useState([savedPath, isFailed])
  if (readFor[0] !== savedPath || readFor[1] !== isFailed) {
    setReadFor([savedPath, isFailed])
    if (!savedPath || isFailed) setDataUri(null)
    setLoadError(null)
  }

  useEffect(() => {
    if (!savedPath || isFailed) return
    let cancelled = false
    window.app.readFileAsDataUri(savedPath).then((res) => {
      if (cancelled) return
      if (res.ok) setDataUri(res.dataUri)
      else setLoadError(res.error)
    })
    return () => { cancelled = true }
  }, [savedPath, isFailed])

  return { dataUri, loadError }
}

/**
 * Stream the image from the local media server (no 10MB data-URI cap).
 * Prefer this for generated gallery images — originals can be multi-MB 4K files.
 */
export function useImageMediaSrc(filePath: string | undefined, isFailed: boolean) {
  const [loadError, setLoadError] = useState(false)
  const port = useMediaServerPort()
  const src = filePath && !isFailed ? mediaUrlFor(filePath, port) : null

  const [errorFor, setErrorFor] = useState([filePath, isFailed])
  if (errorFor[0] !== filePath || errorFor[1] !== isFailed) {
    setErrorFor([filePath, isFailed])
    setLoadError(false)
  }

  return {
    src,
    loadError,
    onError: () => setLoadError(true),
    onLoad: () => setLoadError(false),
  }
}

function basename(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash >= 0 ? path.slice(slash + 1) : path
}

type Translate = (key: string, options?: Record<string, unknown>) => string

/** Put text on the clipboard and say so. */
async function copyTextWithToast(read: () => string | Promise<string>, copiedKey: string, t: Translate): Promise<void> {
  try {
    await navigator.clipboard.writeText(await read())
    toast.success(t(copiedKey))
  } catch (error) {
    toast.error(t('chat.image.copyFailed', { error: String(error) }))
  }
}

/** Put a generation prompt on the clipboard and say so; shared by the context menu and the info panel. */
export function copyImagePrompt(prompt: string, t: Translate): Promise<void> {
  return copyTextWithToast(() => prompt, 'chat.image.promptCopied', t)
}

/** An SVG file's text, through the same media URL its `<img>` loads. */
async function readSvgSource(path: string): Promise<string> {
  const res = await fetch(toMediaUrl(path))
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.text()
}

export function useImageMenuItems({ savedPath, prompt, downloadable }: { savedPath: string; prompt?: string; downloadable?: boolean }): AdaptiveMenuEntry[] {
  const { t } = useTranslation()
  const isSvg = /\.svg$/i.test(savedPath)
  const handleCopy = async () => {
    const res = isSvg
      ? { ok: await tryCopySvgAsPng(readSvgSource(savedPath)), error: 'Failed to render SVG' }
      : await window.app.clipboardWriteImage(savedPath)
    if (res.ok) toast.success(t('chat.image.copied'))
    else toast.error(t('chat.image.copyFailed', { error: res.error }))
  }
  const handleCopyPrompt = async () => {
    if (!prompt) return
    await copyImagePrompt(prompt, t)
  }
  const saveCopy = async (kind: 'save' | 'download') => {
    if (!savedPath) return
    const defaultDir = useAppStore.getState().currentFolder ?? undefined
    const res = await window.app.saveFileAs(savedPath, basename(savedPath), defaultDir)
    if (res.ok) toast.success(t(kind === 'save' ? 'chat.image.savedAs' : 'chat.image.downloaded', { path: res.savedPath }))
    else if (!res.canceled) toast.error(t(kind === 'save' ? 'chat.image.saveAsFailed' : 'chat.image.downloadFailed', { error: res.error }))
  }

  return [
    { kind: 'item', id: 'copy', label: t('chat.image.copyImage'), icon: Copy, onSelect: () => { void handleCopy() } },
    ...(isSvg
      ? ([{ kind: 'item', id: 'copySource', label: t('chat.image.copySource'), icon: Code, onSelect: () => { void copyTextWithToast(() => readSvgSource(savedPath), 'chat.image.sourceCopied', t) } }] as AdaptiveMenuEntry[])
      : []),
    ...(savedPath
      ? ([{ kind: 'item', id: 'saveAs', label: t('chat.image.saveAs'), icon: Save, onSelect: () => { void saveCopy('save') } }] as AdaptiveMenuEntry[])
      : []),
    ...(downloadable
      ? ([{ kind: 'item', id: 'download', label: t('chat.image.download'), icon: Download, onSelect: () => { void saveCopy('download') } }] as AdaptiveMenuEntry[])
      : []),
    ...(prompt
      ? ([{ kind: 'item', id: 'copyPrompt', label: t('chat.image.copyPrompt'), icon: ClipboardCopy, onSelect: () => { void handleCopyPrompt() } }] as AdaptiveMenuEntry[])
      : []),
    { kind: 'item', id: 'addToChat', label: t('chat.image.addToChat'), icon: MessageSquarePlus, onSelect: () => chatInputAPI.addImageFromPath?.(savedPath) },
    ...(savedPath
      ? ([{ kind: 'item', id: 'editWithAi', label: t('chat.imageAiEditor.editWithAi'), icon: Sparkles, onSelect: () => openImageAIEditor({ path: savedPath }) }] as AdaptiveMenuEntry[])
      : []),
    { kind: 'item', id: 'openFolder', label: t('chat.image.openFolder'), icon: FolderOpen, onSelect: () => window.app.revealFile(savedPath) },
  ]
}

/** The image menu (copy, save as, add to chat, reveal) on any picture surface. */
export function ImageContextMenu({
  savedPath,
  prompt,
  downloadable,
  fileDrag,
  className,
  children,
}: {
  savedPath: string
  prompt?: string
  downloadable?: boolean
  /** System file drag, the same gesture other in-chat images use. */
  fileDrag?: boolean
  className?: string
  children: React.ReactNode
}) {
  const items = useImageMenuItems({ savedPath, prompt, downloadable })
  return (
    <AdaptiveContextMenu items={items}>
      <div
        data-image-context-menu
        className={className}
        draggable={fileDrag || undefined}
        onDragStart={fileDrag ? (event) => beginImageFileDrag(savedPath, event) : undefined}
      >
        {children}
      </div>
    </AdaptiveContextMenu>
  )
}

const IMAGE_DRAG_ENDED_ATTR = 'data-image-drag-ended-at'

/**
 * True when this click is the one the browser synthesizes at the end of a
 * system image drag. Callers that open a viewer on click use it to stay put.
 */
export function isRecentImageDrag(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || typeof el.closest !== 'function') return false
  const host = el.closest(`[${IMAGE_DRAG_ENDED_ATTR}]`)
  const at = Number(host?.getAttribute(IMAGE_DRAG_ENDED_ATTR) ?? 0)
  return at > 0 && Date.now() - at < 200
}

/** Hand the picture to the OS as a file, matching other in-chat images. */
function beginImageFileDrag(savedPath: string, event: React.DragEvent<HTMLElement>, onEnd?: () => void) {
  event.preventDefault()
  const imgEl = event.currentTarget.querySelector('img')
  const dragImage = imgEl ? buildImageDragPng(imgEl) : null
  if (dragImage) window.app.startDrag([savedPath], { png: dragImage.buffer, scaleFactor: dragImage.scaleFactor })
  else window.app.startDrag([savedPath])
  const host = event.currentTarget
  const mark = () => {
    host.setAttribute(IMAGE_DRAG_ENDED_ATTR, String(Date.now()))
    onEnd?.()
    document.removeEventListener('mouseup', mark)
    document.removeEventListener('dragend', mark)
  }
  document.addEventListener('mouseup', mark)
  document.addEventListener('dragend', mark)
}

function buildImageDragPng(img: HTMLImageElement): { buffer: ArrayBuffer; scaleFactor: number } | null {
  if (!img.complete || img.naturalWidth === 0) return null
  const MAX = 160
  const dpr = Math.max(1, window.devicePixelRatio || 1)
  const scale = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.round(img.naturalWidth * scale)
  const h = Math.round(img.naturalHeight * scale)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(w * dpr)
  canvas.height = Math.round(h * dpr)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.scale(dpr, dpr)
  ctx.drawImage(img, 0, 0, w, h)
  let base64: string | undefined
  try {
    base64 = canvas.toDataURL('image/png').split(',')[1]
  } catch {
    return null
  }
  if (!base64) return null
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return { buffer: bytes.buffer, scaleFactor: dpr }
}

interface InteractiveProps {
  savedPath: string
  /** Receives the click so callers can defer to an enclosing anchor. */
  onOpen: (event: React.MouseEvent) => void
  className: string
  ariaLabel: string
  prompt?: string
  downloadable?: boolean
  children: React.ReactNode
}

export function ImageInteractive({ savedPath, onOpen, className, ariaLabel, prompt, downloadable, children }: InteractiveProps) {
  const dragEndRef = useRef(0)
  const menuItems = useImageMenuItems({ savedPath, prompt, downloadable })

  const handleDragStart = (e: React.DragEvent<HTMLElement>) => {
    beginImageFileDrag(savedPath, e, () => { dragEndRef.current = Date.now() })
  }

  const handleClick = (event: React.MouseEvent) => {
    if (Date.now() - dragEndRef.current < 200) return
    onOpen(event)
  }

  return (
    <AdaptiveContextMenu items={menuItems}>
        <button
          type="button"
          draggable
          onDragStart={handleDragStart}
          onClick={handleClick}
          aria-label={ariaLabel}
          className={className}
        >
          {children}
        </button>
    </AdaptiveContextMenu>
  )
}

interface ViewerProps {
  items: ImageGenerationItem[]
  index: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onIndexChange: (index: number) => void
}

const PARAM_LABEL_KEYS: Record<string, string> = {
  provider: 'chat.image.paramProvider',
  model: 'chat.image.paramModel',
  size: 'chat.image.paramSize',
  aspectRatio: 'chat.image.paramAspectRatio',
}

let mediaProvidersCache: MediaProviderStatus[] | null = null
let mediaProvidersPromise: Promise<MediaProviderStatus[]> | null = null

function useMediaProviders(enabled: boolean): MediaProviderStatus[] {
  const [providers, setProviders] = useState<MediaProviderStatus[]>(mediaProvidersCache ?? [])
  useEffect(() => {
    if (!enabled || mediaProvidersCache) return
    let cancelled = false
    if (!mediaProvidersPromise) {
      mediaProvidersPromise = window.app.getMediaProviders().then((list) => {
        mediaProvidersCache = list
        return list
      }).catch((error) => {
        mediaProvidersPromise = null
        throw error
      })
    }
    mediaProvidersPromise.then((list) => { if (!cancelled) setProviders(list) }).catch(() => {})
    return () => { cancelled = true }
  }, [enabled])
  return providers
}

function ProviderParamValue({ id, providers }: { id: string; providers: MediaProviderStatus[] }) {
  const { name, badge } = resolveMediaProviderLabel(id, providers)
  if (!badge) return <dd className="break-all text-right text-foreground">{name}</dd>
  return (
    <dd className="flex flex-wrap items-center justify-end gap-1.5">
      <span className="text-foreground">{name}</span>
      <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{badge}</span>
    </dd>
  )
}

function ModelParamValue({ id, providerId, providers }: { id: string; providerId?: string; providers: MediaProviderStatus[] }) {
  const label = resolveMediaModelLabel(id, providerId, providers)
  return <dd className="break-all text-right text-foreground" title={id}>{label}</dd>
}

function ReferenceImageThumb({ path }: { path: string }) {
  const { dataUri, loadError } = useImageDataUri(path, false)
  const name = path.split(/[/\\]/).pop() || path

  if (loadError) {
    return (
      <div
        title={`${path} — ${loadError}`}
        className="flex aspect-square w-full items-center justify-center rounded border border-destructive/30 bg-destructive/5"
      >
        <ImageIcon className="size-4 text-destructive/70" />
      </div>
    )
  }
  if (!dataUri) return <ImageSkeleton className="aspect-square w-full rounded border border-border/50" />

  return (
    <HoverCard openDelay={150} closeDelay={80}>
      <HoverCardTrigger asChild>
        <img
          src={dataUri}
          alt={name}
          className="aspect-square w-full cursor-zoom-in rounded border border-border/50 bg-muted/30 object-cover transition-colors hover:border-border"
        />
      </HoverCardTrigger>
      <HoverCardContent
        side="left"
        align="start"
        sideOffset={12}
        className="w-auto max-w-[min(42vw,520px)] overflow-hidden rounded-lg p-1.5"
      >
        <img
          src={dataUri}
          alt={name}
          className="max-h-[60vh] w-auto max-w-full rounded object-contain"
        />
        <div className="truncate px-1 pb-0.5 pt-1.5 text-xs text-muted-foreground" title={path}>
          {name}
        </div>
      </HoverCardContent>
    </HoverCard>
  )
}

export function ImageViewer({ items, index, open, onOpenChange, onIndexChange }: ViewerProps) {
  const { t } = useTranslation()
  const item = items[index]
  // Fullscreen always prefers the original; stream via media server so 4K files load.
  const fullPath = item ? imageFullPath(item) : undefined
  const fullSrc = useMediaUrl(fullPath && item?.status !== 'failed' ? fullPath : undefined) ?? null
  useYieldToImageAIEditor(open, () => onOpenChange(false))
  const [editing, setEditing] = useState(false)
  const [comparing, setComparing] = useState(false)
  // The first reference is the picture an edit started from.
  const sourceSrc = useMediaUrl(item?.status !== 'failed' ? item?.referenceImagePaths?.[0] : undefined) ?? null
  const [overrideSrc, setOverrideSrc] = useState<string | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [downloadStatus, setDownloadStatus] = useState<string | null>(null)
  const [dims, setDims] = useState<{ width: number; height: number } | null>(null)
  const [infoOpen, setInfoOpen] = useState(false)
  const providers = useMediaProviders(infoOpen)
  const providerParamId = item?.params?.find((p) => p.key === 'provider')?.value

  const menuItems = useImageMenuItems({ savedPath: fullPath ?? '', prompt: item?.revisedPrompt, downloadable: true })
  const multi = items.length > 1
  const hasPrev = index > 0
  const hasNext = index < items.length - 1
  const activeSrc = overrideSrc ?? fullSrc

  // Opening, closing or paging leaves the editor during render.
  const [viewFor, setViewFor] = useState([open, index])
  if (viewFor[0] !== open || viewFor[1] !== index) {
    setViewFor([open, index])
    setEditing(false)
    setComparing(false)
    setOverrideSrc(null)
  }

  // Another image is measured afresh.
  const [dimsFor, setDimsFor] = useState(activeSrc)
  if (dimsFor !== activeSrc) {
    setDimsFor(activeSrc)
    setDims(null)
  }
  useEffect(() => {
    if (!activeSrc) return
    const img = new Image()
    img.onload = () => setDims({ width: img.naturalWidth, height: img.naturalHeight })
    img.src = activeSrc
  }, [activeSrc])

  const handleQuickAddToChat = useCallback(async () => {
    if (!fullPath && !overrideSrc) return
    if (overrideSrc && overrideSrc.startsWith('data:') && chatInputAPI.addImageFromBase64) {
      const commaIdx = overrideSrc.indexOf(',')
      const base64 = commaIdx >= 0 ? overrideSrc.slice(commaIdx + 1) : ''
      if (base64) {
        await chatInputAPI.addImageFromBase64(base64, 'image/png', item ? buildImageFileName(item) : 'image.png')
        toast.success(t('chat.imageEditor.addedToChat'))
        onOpenChange(false)
        return
      }
    }
    if (fullPath && chatInputAPI.addImageFromPath) {
      await chatInputAPI.addImageFromPath(fullPath)
      toast.success(t('chat.imageEditor.addedToChat'))
      onOpenChange(false)
    }
  }, [fullPath, overrideSrc, item, t, onOpenChange])

  useEffect(() => {
    if (!open || editing) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && (fullPath || overrideSrc)) {
        e.preventDefault()
        e.stopPropagation()
        void handleQuickAddToChat()
        return
      }
      if (!multi) return
      if (e.key === 'ArrowLeft' && hasPrev) { e.preventDefault(); onIndexChange(index - 1) }
      else if (e.key === 'ArrowRight' && hasNext) { e.preventDefault(); onIndexChange(index + 1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, editing, multi, index, hasPrev, hasNext, onIndexChange, fullPath, overrideSrc, handleQuickAddToChat])

  const handleDownload = async () => {
    if (!fullPath || downloading) return
    setDownloading(true)
    setDownloadStatus(null)
    try {
      const defaultDir = useAppStore.getState().currentFolder ?? undefined
      const res = await window.app.saveFileAs(fullPath, buildImageFileName(item), defaultDir)
      if (res.ok) setDownloadStatus(`Saved to ${res.savedPath}`)
      else if (!res.canceled) setDownloadStatus(`Failed: ${res.error ?? 'unknown error'}`)
      setDownloading(false)
    } catch (e) {
      setDownloading(false)
      throw e
    }
  }

  if (!item) return null
  const generationMs = item.generationMs ?? null

  return (
    <Dialog open={open} onOpenChange={onOpenChange} modal={false}>
      <DialogContent
        showCloseButton={false}
        className="left-0 top-0 h-screen max-h-none w-screen max-w-none translate-x-0 translate-y-0 gap-0 overflow-hidden rounded-none border-0 bg-background/95 p-0 shadow-none sm:max-w-none"
      >
        <DialogTitle className="sr-only">{item.revisedPrompt ?? 'Generated image'}</DialogTitle>
        {editing && activeSrc ? (
          <ImageAnnotationEditor
            src={activeSrc}
            alt={item.revisedPrompt ?? 'Generated image'}
            filePath={fullPath}
            fileName={buildImageFileName(item)}
            onSavedImage={(dataUrl) => setOverrideSrc(dataUrl)}
            onExitEdit={() => setEditing(false)}
            onCloseViewer={() => onOpenChange(false)}
          />
        ) : (
          <>
            {(() => {
              const imageArea = (
                <div className="absolute inset-0 px-[5vw] py-[5vh]">
                  {activeSrc && comparing && sourceSrc ? (
                    <ImageCompare
                      before={sourceSrc}
                      after={activeSrc}
                      beforeLabel={t('chat.image.compareSource')}
                      afterLabel={t('chat.image.compareResult')}
                      label={t('chat.image.compare')}
                    />
                  ) : (
                    activeSrc && <ImagePreview src={activeSrc} alt={item.revisedPrompt ?? 'Generated image'} />
                  )}
                </div>
              )
              if (!fullPath) return imageArea
              return (
                <AdaptiveContextMenu items={menuItems}>{imageArea}</AdaptiveContextMenu>
              )
            })()}

            {multi && (
              <>
                <IconButton
                  variant="overlay"
                  size="xl"
                  disabled={!hasPrev}
                  onClick={() => onIndexChange(index - 1)}
                  style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                  className="absolute left-3 top-1/2 z-20 size-10 -translate-y-1/2 disabled:opacity-30"
                  aria-label="Previous image"
                >
                  <ChevronLeft className="size-5" />
                </IconButton>
                <IconButton
                  variant="overlay"
                  size="xl"
                  disabled={!hasNext}
                  onClick={() => onIndexChange(index + 1)}
                  style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                  className="absolute right-3 top-1/2 z-20 size-10 -translate-y-1/2 disabled:opacity-30"
                  aria-label="Next image"
                >
                  <ChevronRight className="size-5" />
                </IconButton>
                <div className="absolute left-1/2 top-3 z-20 -translate-x-1/2 rounded-full border border-border/50 bg-background/80 px-3 py-1 text-xs text-muted-foreground shadow-sm backdrop-blur-sm">
                  {index + 1} / {items.length}
                </div>
              </>
            )}

            {activeSrc && sourceSrc && (
              <IconButton
                variant="overlay"
                size="xl"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                className={lightboxButtonPosition('sixth')}
                onClick={() => setComparing((value) => !value)}
                title={t('chat.image.compare')}
                aria-label={t('chat.image.compare')}
                aria-pressed={comparing}
                data-testid="image-viewer-compare-button"
              >
                <SquareSplitHorizontal className="size-4" />
              </IconButton>
            )}

            {fullPath && (
              <IconButton
                variant="overlay"
                size="xl"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                className={lightboxButtonPosition('fifth')}
                onClick={() => void handleQuickAddToChat()}
                title={`${t('chat.image.addToChat')} (⌘↵)`}
                aria-label={t('chat.image.addToChat')}
              >
                <MessageSquarePlus className="size-4" />
              </IconButton>
            )}

            {activeSrc && (
              <IconButton
                variant="overlay"
                size="xl"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                className={lightboxButtonPosition('fourth')}
                onClick={() => setEditing(true)}
                title={t('chat.image.edit')}
                aria-label={t('chat.image.edit')}
                data-testid="image-viewer-edit-button"
              >
                <Pencil className="size-4" />
              </IconButton>
            )}

            <IconButton
              variant="overlay"
              size="xl"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              className={lightboxButtonPosition('third')}
              onClick={() => setInfoOpen((v) => !v)}
              aria-label="Image info"
              aria-expanded={infoOpen}
            >
              <Info className="size-4" />
            </IconButton>

            <IconButton
              variant="overlay"
              size="xl"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              className={lightboxButtonPosition('second')}
              onClick={handleDownload}
              disabled={downloading}
              aria-label="Download image"
            >
              {downloading ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
            </IconButton>

            <DialogClose asChild>
              <IconButton
                variant="overlay"
                size="xl"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                className={lightboxButtonPosition('close')}
                aria-label="Close"
              >
                <X className="size-4" />
              </IconButton>
            </DialogClose>

            {infoOpen && (
              <div className="absolute right-3 top-14 z-20 max-h-[80vh] w-80 overflow-y-auto rounded-md border border-border/50 bg-popover p-4 text-xs text-popover-foreground shadow-md">
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2 text-muted-foreground">
                    {dims && <span>{dims.width} × {dims.height}</span>}
                    {dims && generationMs !== null && <span className="text-border">·</span>}
                    {generationMs !== null && <span>{t('chat.image.generatedIn', { duration: formatDuration(generationMs) })}</span>}
                    {!dims && generationMs === null && !item.params?.length && !item.referenceImagePaths?.length && <span>{t('chat.image.noMetadata')}</span>}
                  </div>
                  {item.params && item.params.length > 0 && (
                    <dl className="flex flex-col gap-1 border-t pt-2">
                      {item.params.map((p) => (
                        <div key={p.key} className="flex items-baseline justify-between gap-3">
                          <dt className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                            {PARAM_LABEL_KEYS[p.key] ? t(PARAM_LABEL_KEYS[p.key]) : p.key}
                          </dt>
                          {p.key === 'provider' ? (
                            <ProviderParamValue id={p.value} providers={providers} />
                          ) : p.key === 'model' ? (
                            <ModelParamValue id={p.value} providerId={providerParamId} providers={providers} />
                          ) : (
                            <dd className="break-all text-right text-foreground">{p.value}</dd>
                          )}
                        </div>
                      ))}
                    </dl>
                  )}
                  {item.referenceImagePaths && item.referenceImagePaths.length > 0 && (
                    <div className="border-t pt-2">
                      <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t('chat.image.paramReferenceImages')}
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {item.referenceImagePaths.map((p) => (
                          <ReferenceImageThumb key={p} path={p} />
                        ))}
                      </div>
                    </div>
                  )}
                  {item.warnings && item.warnings.length > 0 && (
                    <div className="border-t pt-2">
                      <div className="mb-1 text-xs font-medium uppercase tracking-wide text-amber-600 dark:text-amber-500">
                        {t('chat.image.warnings')}
                      </div>
                      <ul className="flex list-disc flex-col gap-1 pl-4 leading-relaxed text-muted-foreground">
                        {item.warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {item.revisedPrompt && (
                    <SelectionContextMenuZone className="border-t pt-2">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                          {t('chat.image.prompt')}
                        </span>
                        <IconButton
                          size="xs"
                          variant="ghost"
                          tooltip={t('chat.image.copyPrompt')}
                          aria-label={t('chat.image.copyPrompt')}
                          onClick={() => { void copyImagePrompt(item.revisedPrompt!, t) }}
                        >
                          <ClipboardCopy />
                        </IconButton>
                      </div>
                      <div className="max-h-48 overflow-y-auto leading-relaxed">
                        {item.revisedPrompt}
                      </div>
                    </SelectionContextMenuZone>
                  )}
                </div>
              </div>
            )}

            {downloadStatus && (
              <div className="absolute right-3 top-14 z-20 max-w-70 truncate rounded-md border border-border/50 bg-background/90 px-3 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-sm">
                {downloadStatus}
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

