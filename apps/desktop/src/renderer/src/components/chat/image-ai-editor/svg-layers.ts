import { svgDataUrl } from '@/lib/svg-source'
import type { BoxRect } from '../image-editor/image-editor-model'

export interface SvgLayer {
  /** Position among the layer elements; the handle used to hide or isolate it. */
  index: number
  label: string
}

const NON_LAYER_TAGS = new Set(['defs', 'style', 'title', 'desc', 'metadata', 'script'])

function parse(svg: string): Document | null {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'svg') return null
  return doc
}

/**
 * The elements a person would call layers: the drawable children of the root,
 * or of the single group that wraps the whole drawing.
 */
function layerElements(doc: Document): Element[] {
  let children = Array.from(doc.documentElement.children).filter((el) => !NON_LAYER_TAGS.has(el.localName))
  while (children.length === 1 && children[0]!.localName === 'g') {
    const inner = Array.from(children[0]!.children).filter((el) => !NON_LAYER_TAGS.has(el.localName))
    if (inner.length < 2) break
    children = inner
  }
  return children
}

function layerLabel(el: Element, index: number): string {
  const label = el.getAttribute('inkscape:label') || el.getAttribute('data-name') || el.getAttribute('id')
  if (label) return label
  const title = Array.from(el.children).find((child) => child.localName === 'title')?.textContent?.trim()
  return title || `${el.localName} ${index + 1}`
}

/** Layers of an SVG, bottom first. Empty unless the drawing has at least two. */
export function parseSvgLayers(svg: string): SvgLayer[] {
  const doc = parse(svg)
  if (!doc) return []
  const elements = layerElements(doc)
  if (elements.length < 2) return []
  return elements.map((el, index) => ({ index, label: layerLabel(el, index) }))
}

/**
 * The SVG with some layers switched off. The result is only ever shown through
 * an `<img>`, so nothing inside it can run.
 */
export function svgWithLayers(svg: string, visible: (index: number) => boolean): string {
  const doc = parse(svg)
  if (!doc) return svg
  layerElements(doc).forEach((el, index) => {
    if (!visible(index)) el.setAttribute('display', 'none')
  })
  return new XMLSerializer().serializeToString(doc)
}

/** Bounding box of everything opaque enough to see, or null for an empty picture. */
export function alphaBounds(data: Uint8ClampedArray, width: number, height: number, threshold = 8): BoxRect | null {
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3]! <= threshold) continue
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      if (y > bottom) bottom = y
    }
  }
  if (right < 0) return null
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

const PROBE_SIZE = 320

/** Where one layer paints, in pixels of a `width`×`height` rendering. Null when it paints nothing. */
export async function measureSvgLayer(svg: string, index: number, width: number, height: number): Promise<BoxRect | null> {
  const scale = Math.min(1, PROBE_SIZE / Math.max(width, height))
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  const image = new Image()
  image.src = svgDataUrl(svgWithLayers(svg, (layer) => layer === index))
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(image, 0, 0, w, h)
  const box = alphaBounds(ctx.getImageData(0, 0, w, h).data, w, h)
  if (!box) return null
  return { x: (box.x * width) / w, y: (box.y * height) / h, width: (box.width * width) / w, height: (box.height * height) / h }
}
