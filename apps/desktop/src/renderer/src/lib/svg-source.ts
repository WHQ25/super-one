/** True when a picture is an SVG, judged by its file name or the URL it loads from. */
export function isSvgSource(src: string, name = ''): boolean {
  return /\.svg$/i.test(name) || /^data:image\/svg\+xml/i.test(src) || /\.svg(?:$|[?#&])/i.test(src)
}

export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/** Long edge an SVG is rendered at when it has to become pixels. */
export const SVG_RASTER_EDGE = 1536

/** Pixel size for rendering an SVG whose own size is `width`×`height`: never smaller than it declares. */
export function svgRasterSize(width: number, height: number): { width: number; height: number } {
  const w = width || 300
  const h = height || 150
  const factor = Math.max(1, SVG_RASTER_EDGE / Math.max(w, h))
  return { width: Math.round(w * factor), height: Math.round(h * factor) }
}

/** Render an SVG (any URL an `<img>` can load CORS-clean) to PNG base64. */
export async function rasterizeSvg(src: string): Promise<string> {
  const image = new Image()
  if (!src.startsWith('data:') && !src.startsWith('blob:')) image.crossOrigin = 'anonymous'
  image.src = src
  await image.decode()
  const { width, height } = svgRasterSize(image.naturalWidth, image.naturalHeight)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available')
  ctx.drawImage(image, 0, 0, width, height)
  return canvas.toDataURL('image/png').split(',')[1] ?? ''
}
