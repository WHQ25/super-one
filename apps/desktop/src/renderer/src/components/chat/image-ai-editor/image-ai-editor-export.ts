import { boxCenter } from '../image-editor/image-editor-model'
import {
  hasMask,
  selectionColor,
  selectionTransform,
  strokePath,
  type AiEditDocument,
  type AiFrame,
} from './image-ai-editor-model'

export interface AiEditImage {
  name: string
  mimeType: string
  base64: string
}

/** What the editor hands over: the user's intent plus the pictures that carry it. */
export interface AiEditResult {
  document: AiEditDocument
  instruction: string
  /** Pixel size of the original; every picture below shares it. */
  width: number
  height: number
  /** The original with the markup drawn on it. Absent when there is nothing to draw. */
  guide?: AiEditImage
  /** White where the brush painted, black elsewhere. Absent without paint. */
  mask?: AiEditImage
  /** PNG of the original as the editor showed it, for sources that cannot be sent as they are (SVG). */
  rasterOriginal(): AiEditImage
}

function createCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available')
  return { canvas, ctx }
}

/** The brush strokes as opaque white on transparent, at image size. */
function renderMaskLayer(doc: AiEditDocument, width: number, height: number): HTMLCanvasElement {
  const { canvas, ctx } = createCanvas(width, height)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = '#fff'
  for (const stroke of doc.strokes) {
    ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over'
    ctx.lineWidth = stroke.size
    ctx.stroke(new Path2D(strokePath(stroke)))
  }
  return canvas
}

export function renderMask(doc: AiEditDocument, width: number, height: number): HTMLCanvasElement {
  const { canvas, ctx } = createCanvas(width, height)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(renderMaskLayer(doc, width, height), 0, 0)
  return canvas
}

function strokeFrame(ctx: CanvasRenderingContext2D, frame: AiFrame, color: string, unit: number, dashed: boolean): void {
  const center = boxCenter(frame)
  ctx.save()
  ctx.translate(center.x, center.y)
  ctx.rotate(frame.rotation)
  ctx.setLineDash(dashed ? [8 * unit, 6 * unit] : [])
  const rect: [number, number, number, number] = [-frame.width / 2, -frame.height / 2, frame.width, frame.height]
  // A light halo keeps the box readable on any picture.
  ctx.lineWidth = 5 * unit
  ctx.strokeStyle = 'rgba(255,255,255,0.9)'
  ctx.strokeRect(...rect)
  ctx.lineWidth = 3 * unit
  ctx.strokeStyle = color
  ctx.strokeRect(...rect)
  ctx.restore()
}

function drawBadge(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, unit: number, bounds: { width: number; height: number }): void {
  const fontSize = 15 * unit
  ctx.save()
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif`
  const padX = 6 * unit
  const boxHeight = fontSize + 8 * unit
  const boxWidth = ctx.measureText(text).width + padX * 2
  // Sits on top of the box corner, pulled back inside the picture at the edges.
  const left = Math.max(0, Math.min(x, bounds.width - boxWidth))
  const top = Math.max(0, Math.min(y - boxHeight, bounds.height - boxHeight))
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.roundRect(left, top, boxWidth, boxHeight, 4 * unit)
  ctx.fill()
  ctx.fillStyle = '#fff'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, left + padX, top + boxHeight / 2 + unit / 2)
  ctx.restore()
}

function drawArrow(ctx: CanvasRenderingContext2D, from: { x: number; y: number }, to: { x: number; y: number }, color: string, unit: number): void {
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  const head = 12 * unit
  ctx.save()
  ctx.lineCap = 'round'
  for (const [lineWidth, style] of [[5 * unit, 'rgba(255,255,255,0.9)'], [3 * unit, color]] as const) {
    ctx.lineWidth = lineWidth
    ctx.strokeStyle = style
    ctx.beginPath()
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(to.x, to.y)
    ctx.moveTo(to.x - head * Math.cos(angle - 0.45), to.y - head * Math.sin(angle - 0.45))
    ctx.lineTo(to.x, to.y)
    ctx.lineTo(to.x - head * Math.cos(angle + 0.45), to.y - head * Math.sin(angle + 0.45))
    ctx.stroke()
  }
  ctx.restore()
}

const NAME_LIMIT = 28

/**
 * The original with the user's markup on top, at the original's exact pixel
 * size so its coordinates line up with the request text and the mask.
 */
export function renderGuide(image: CanvasImageSource, doc: AiEditDocument, width: number, height: number): HTMLCanvasElement {
  const { canvas, ctx } = createCanvas(width, height)
  ctx.drawImage(image, 0, 0, width, height)
  // Sized to stay legible after the picture is downscaled for a model.
  const unit = Math.max(1, Math.max(width, height) / 640)
  const bounds = { width, height }

  if (hasMask(doc)) {
    const layer = renderMaskLayer(doc, width, height)
    const tint = layer.getContext('2d')!
    tint.globalCompositeOperation = 'source-in'
    tint.fillStyle = '#ef4444'
    tint.fillRect(0, 0, width, height)
    ctx.save()
    ctx.globalAlpha = 0.45
    ctx.drawImage(layer, 0, 0)
    ctx.restore()
  }

  doc.selections.forEach((selection, index) => {
    const color = selectionColor(index)
    const number = String(index + 1)
    const source = { ...selection.source, rotation: 0 }
    strokeFrame(ctx, source, color, unit, false)
    if (selection.action === 'delete') {
      const { x, y, width: w, height: h } = selection.source
      ctx.save()
      ctx.lineWidth = 3 * unit
      ctx.strokeStyle = color
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x + w, y + h)
      ctx.moveTo(x + w, y)
      ctx.lineTo(x, y + h)
      ctx.stroke()
      ctx.restore()
    }
    const transform = selection.action === 'edit' ? selectionTransform(selection) : null
    if (transform) {
      strokeFrame(ctx, selection.target, color, unit, true)
      if (transform.moved) drawArrow(ctx, boxCenter(selection.source), boxCenter(selection.target), color, unit)
      const targetCenter = boxCenter(selection.target)
      drawBadge(ctx, `${number}′`, targetCenter.x - 8 * unit, targetCenter.y + 12 * unit, color, unit, bounds)
    }
    const name = selection.name.trim()
    const label = name ? `${number} ${name.length > NAME_LIMIT ? `${name.slice(0, NAME_LIMIT)}…` : name}` : number
    drawBadge(ctx, label, selection.source.x, selection.source.y, color, unit, bounds)
  })
  return canvas
}

export function canvasToImage(canvas: HTMLCanvasElement, name: string): AiEditImage {
  const base64 = canvas.toDataURL('image/png').split(',')[1] ?? ''
  return { name, mimeType: 'image/png', base64 }
}

/** File name without its extension, for naming the pictures derived from it. */
export function fileStem(name: string): string {
  const base = name.split(/[\\/]/).pop() || 'image'
  const dot = base.lastIndexOf('.')
  return (dot > 0 ? base.slice(0, dot) : base) || 'image'
}

export function buildAiEditResult(
  image: HTMLImageElement,
  size: { width: number; height: number },
  doc: AiEditDocument,
  instruction: string,
  name: string,
  /** False leaves the guide out, so the request relies on the text alone. */
  { guide = true }: { guide?: boolean } = {},
): AiEditResult {
  const stem = fileStem(name)
  const { width, height } = size
  const marked = doc.selections.length > 0 || hasMask(doc)
  return {
    document: doc,
    instruction,
    width,
    height,
    guide: guide && marked ? canvasToImage(renderGuide(image, doc, width, height), `${stem}-ai-guide.png`) : undefined,
    mask: hasMask(doc) ? canvasToImage(renderMask(doc, width, height), `${stem}-ai-mask.png`) : undefined,
    rasterOriginal: () => {
      const { canvas, ctx } = createCanvas(width, height)
      ctx.drawImage(image, 0, 0, width, height)
      return canvasToImage(canvas, `${stem}.png`)
    },
  }
}
