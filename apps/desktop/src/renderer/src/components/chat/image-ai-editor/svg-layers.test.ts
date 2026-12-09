/** @vitest-environment jsdom */
import { describe, expect, it } from 'vitest'
import { mediaServerUrl, toLocalFileUrl } from '@superone/shared/path-display'
import { isSvgSource } from '@/lib/svg-source'
import { alphaBounds, parseSvgLayers, svgWithLayers } from './svg-layers'

const poster = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 120">
  <defs><filter id="grain"/></defs>
  <g id="layer-background"><rect width="90" height="120"/></g>
  <g id="layer-shapes"><circle cx="40" cy="40" r="20"/></g>
  <g><title>Headline</title><text x="5" y="100">NANO</text></g>
</svg>`

describe('svg layers', () => {
  it('lists the drawable top-level elements and names them', () => {
    expect(parseSvgLayers(poster)).toEqual([
      { index: 0, label: 'layer-background' },
      { index: 1, label: 'layer-shapes' },
      { index: 2, label: 'Headline' },
    ])
  })

  it('looks inside a single wrapping group', () => {
    const wrapped = `<svg xmlns="http://www.w3.org/2000/svg"><g id="root"><g id="a"/><g id="b"/></g></svg>`
    expect(parseSvgLayers(wrapped).map((layer) => layer.label)).toEqual(['a', 'b'])
  })

  it('offers no layers for a flat or broken drawing', () => {
    expect(parseSvgLayers('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>')).toEqual([])
    expect(parseSvgLayers('<svg><g></svg>')).toEqual([])
    expect(parseSvgLayers('<html/>')).toEqual([])
  })

  it('switches hidden layers off and leaves the rest alone', () => {
    const hidden = svgWithLayers(poster, (index) => index !== 1)
    const doc = new DOMParser().parseFromString(hidden, 'image/svg+xml')
    expect(doc.getElementById('layer-shapes')?.getAttribute('display')).toBe('none')
    expect(doc.getElementById('layer-background')?.hasAttribute('display')).toBe(false)
    expect(doc.querySelector('defs')).not.toBeNull()
  })

  it('recognises svg by file name, data url or media url', () => {
    expect(isSvgSource('http://127.0.0.1/x', 'poster.SVG')).toBe(true)
    expect(isSvgSource('data:image/svg+xml;utf8,<svg/>')).toBe(true)
    expect(isSvgSource(mediaServerUrl('/tmp/my poster.svg', 4000))).toBe(true)
    expect(isSvgSource(toLocalFileUrl('/tmp/poster.svg'))).toBe(true)
    expect(isSvgSource('http://127.0.0.1:4000/media?path=%2Ftmp%2Fposter.svg&v=2')).toBe(true)
    expect(isSvgSource('http://127.0.0.1/poster.png', 'poster.png')).toBe(false)
    expect(isSvgSource('http://127.0.0.1/poster.svgz.png')).toBe(false)
  })
})

describe('alpha bounds', () => {
  it('finds the painted rectangle and reports nothing for an empty picture', () => {
    const width = 6
    const height = 5
    const data = new Uint8ClampedArray(width * height * 4)
    for (const [x, y] of [[2, 1], [4, 3]] as const) data[(y * width + x) * 4 + 3] = 255
    expect(alphaBounds(data, width, height)).toEqual({ x: 2, y: 1, width: 3, height: 3 })
    expect(alphaBounds(new Uint8ClampedArray(width * height * 4), width, height)).toBeNull()
  })
})
