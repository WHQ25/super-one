import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { Loader2, ZoomIn, ZoomOut, RotateCcw } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { loadPdfjs } from '@/lib/pdfjs'

type PdfSource = { base64: string } | { url: string }

const ZOOM_STEP = 0.25
const ZOOM_MIN = 0.5
const ZOOM_MAX = 3
const RESIZE_DEBOUNCE_MS = 300

/**
 * `stage`: the first page only, fitted to the container, no toolbar — a passive
 * thumbnail for a carousel slide. `full` (default) renders every page with zoom.
 */
type PdfVariant = 'full' | 'stage'

export function PdfPreview(props: PdfSource & { className?: string; variant?: PdfVariant }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pdfRef = useRef<import('pdfjs-dist').PDFDocumentProxy | null>(null)
  const pageWidthRef = useRef(0)
  const baseScaleRef = useRef(0)
  const manualZoomRef = useRef(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [loading, setLoading] = useState(true)
  const [pageCount, setPageCount] = useState(0)
  const [zoom, setZoom] = useState(1)

  const sourceKey = 'base64' in props ? props.base64 : props.url
  const stage = props.variant === 'stage'

  const renderPages = useCallback(async (scale: number) => {
    const container = containerRef.current
    const pdf = pdfRef.current
    if (!container || !pdf) return

    container.style.transform = ''
    container.innerHTML = ''
    const dpr = window.devicePixelRatio || 1

    const last = stage ? 1 : pdf.numPages
    for (let i = 1; i <= last; i++) {
      const page = await pdf.getPage(i)
      const viewport = page.getViewport({ scale: scale * dpr })

      const canvas = document.createElement('canvas')
      canvas.width = viewport.width
      canvas.height = viewport.height
      canvas.style.width = `${viewport.width / dpr}px`
      canvas.style.height = `${viewport.height / dpr}px`
      canvas.style.display = 'block'
      container.appendChild(canvas)

      const ctx = canvas.getContext('2d')!
      await page.render({ canvas, canvasContext: ctx, viewport }).promise
    }

    baseScaleRef.current = scale
  }, [stage])

  // `sourceKey` names the document; this reads the props it came from.
  const readSource = useEffectEvent(() => ('base64' in props
    ? { data: Uint8Array.from(atob(props.base64), (c) => c.charCodeAt(0)) }
    : { url: props.url }))

  useEffect(() => {
    let cancelled = false

    async function load() {
      const container = containerRef.current
      if (!container) return

      try {
        const source = readSource()
        const pdfjs = await loadPdfjs()

        const pdf = await pdfjs.getDocument(source).promise
        if (cancelled) return

        pdfRef.current = pdf
        setPageCount(pdf.numPages)

        const containerWidth = container.clientWidth || 600
        const firstPage = await pdf.getPage(1)
        pageWidthRef.current = firstPage.getViewport({ scale: 1 }).width
        manualZoomRef.current = false
        const fitScale = (containerWidth - 32) / pageWidthRef.current
        setZoom(fitScale)

        await renderPages(fitScale)
        if (!cancelled) setLoading(false)
      } catch {
        if (!cancelled) setLoading(false)
      }
    }

    load()
    return () => { cancelled = true }
  }, [sourceKey, renderPages])

  useEffect(() => {
    if (!loading && pdfRef.current) renderPages(zoom)
  }, [zoom, loading, renderPages])

  useEffect(() => {
    const scrollEl = scrollRef.current
    const container = containerRef.current
    if (!scrollEl || !container || loading) return
    const ro = new ResizeObserver(() => {
      if (manualZoomRef.current || !pageWidthRef.current || !baseScaleRef.current) return
      const w = scrollEl.clientWidth || 600
      const fitScale = (w - 32) / pageWidthRef.current
      const ratio = fitScale / baseScaleRef.current
      container.style.transformOrigin = 'top center'
      container.style.transform = `scale(${ratio})`
      clearTimeout(debounceRef.current)
      debounceRef.current = setTimeout(() => {
        setZoom(fitScale)
      }, RESIZE_DEBOUNCE_MS)
    })
    ro.observe(scrollEl)
    return () => { ro.disconnect(); clearTimeout(debounceRef.current) }
  }, [loading])

  const zoomIn = useCallback(() => { manualZoomRef.current = true; setZoom((z) => Math.min(z + ZOOM_STEP, ZOOM_MAX)) }, [])
  const zoomOut = useCallback(() => { manualZoomRef.current = true; setZoom((z) => Math.max(z - ZOOM_STEP, ZOOM_MIN)) }, [])
  const resetZoom = useCallback(() => {
    manualZoomRef.current = false
    const scrollEl = scrollRef.current
    if (!scrollEl || !pageWidthRef.current) return
    setZoom((scrollEl.clientWidth || 600 - 32) / pageWidthRef.current)
  }, [])

  return (
    <div className={cn('relative flex flex-col overflow-hidden bg-transparent', props.className ?? 'max-h-[80vh]')}>
      {!loading && pageCount > 0 && !stage && (
        <div className="flex shrink-0 items-center justify-center gap-1 border-b px-3 py-1.5">
          <IconButton size="sm" onClick={zoomOut}>
            <ZoomOut />
          </IconButton>
          <span className="min-w-[3.5rem] text-center text-xs text-muted-foreground">{Math.round(zoom * 100)}%</span>
          <IconButton size="sm" onClick={zoomIn}>
            <ZoomIn />
          </IconButton>
          <IconButton size="sm" onClick={resetZoom}>
            <RotateCcw />
          </IconButton>
          <span className="ml-2 text-xs text-muted-foreground">{pageCount} pages</span>
        </div>
      )}
      <div ref={scrollRef} className={cn('min-h-0 flex-1 p-4', stage ? 'overflow-hidden' : 'overflow-auto')}>
        {loading && (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
            {pageCount > 0 && <span className="ml-2 text-sm text-muted-foreground">Loading {pageCount} pages...</span>}
          </div>
        )}
        <div ref={containerRef} className="mx-auto flex flex-col items-center gap-3" />
      </div>
    </div>
  )
}
