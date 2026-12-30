import { describe, it, expect } from 'vitest'
import {
  isNativeTemplateId,
  nativeTypeFromTemplateId,
  parseNativeWidgetResult,
} from './native-widgets'

describe('native widget template ids', () => {
  it('recognizes the reserved @native/ namespace', () => {
    expect(isNativeTemplateId('@native/action/add-to-gallery')).toBe(true)
    expect(isNativeTemplateId('@native/ui/files-previewer')).toBe(true)
    expect(isNativeTemplateId('@native/ui/media-gallery')).toBe(true)
    expect(isNativeTemplateId('@native/ui/before-after')).toBe(true)
    expect(isNativeTemplateId('@native/image-gallery')).toBe(true)
    expect(isNativeTemplateId('@native/video-gallery')).toBe(true)
  })

  it('rejects saved template ids, which can never contain the prefix', () => {
    // template-store enforces /^[a-z0-9][a-z0-9_-]*$/, so a user template cannot collide.
    expect(isNativeTemplateId('mortgage-calculator')).toBe(false)
    expect(isNativeTemplateId('native/image-gallery')).toBe(false)
  })

  it('resolves primary and legacy native template IDs and rejects unknown suffixes', () => {
    expect(nativeTypeFromTemplateId('@native/action/add-to-gallery')).toBe('add-to-gallery')
    expect(nativeTypeFromTemplateId('@native/ui/files-previewer')).toBe('files-previewer')
    expect(nativeTypeFromTemplateId('@native/ui/media-gallery')).toBe('media-gallery')
    expect(nativeTypeFromTemplateId('@native/ui/before-after')).toBe('before-after')
    expect(nativeTypeFromTemplateId('@native/ui/view')).toBe('view')
    expect(nativeTypeFromTemplateId('@native/image-gallery')).toBe('image-gallery')
    expect(nativeTypeFromTemplateId('@native/video-gallery')).toBe('video-gallery')
    expect(nativeTypeFromTemplateId('@native/files-previewer')).toBe('files-previewer')
    expect(nativeTypeFromTemplateId('@native/add-to-gallery')).toBeNull()
    expect(nativeTypeFromTemplateId('@native/image_gallery')).toBeNull()
    expect(nativeTypeFromTemplateId('@native/table')).toBeNull()
  })
})

describe('parseNativeWidgetResult — the single hide/collect predicate', () => {
  const payload = {
    kind: 'native',
    nativeType: 'image-gallery',
    title: 'seedream results',
    images: [{ id: 'g1-0', type: 'image_generation', status: 'completed', savedPath: '/tmp/a.png' }],
  }

  it('parses a native payload emitted by widget_show', () => {
    expect(parseNativeWidgetResult(JSON.stringify(payload))).toEqual(payload)
  })

  it('returns null for a code widget, so the widget block keeps rendering it', () => {
    const code = JSON.stringify({ title: 'chart', widget_code: '<svg/>', width: 800, height: 600, isSVG: true })
    expect(parseNativeWidgetResult(code)).toBeNull()
  })

  it('returns null for missing, non-JSON, and non-object results instead of throwing', () => {
    expect(parseNativeWidgetResult(undefined)).toBeNull()
    expect(parseNativeWidgetResult('')).toBeNull()
    expect(parseNativeWidgetResult('not json')).toBeNull()
    expect(parseNativeWidgetResult('"a string"')).toBeNull()
    expect(parseNativeWidgetResult('[]')).toBeNull()
  })

  it('returns null when nativeType is unknown, so a future type cannot blank the row on an old build', () => {
    const future = JSON.stringify({ ...payload, nativeType: 'table' })
    expect(parseNativeWidgetResult(future)).toBeNull()
  })

  it('drops items that are not render-ready, so hiding never trades a row for nothing', () => {
    const noPath = JSON.stringify({ ...payload, images: [{ id: 'x', type: 'image_generation', status: 'completed' }] })
    expect(parseNativeWidgetResult(noPath)).toBeNull()
  })

  it('parses add-to-gallery payloads with images, videos, or both', () => {
    const mixed = {
      kind: 'native',
      nativeType: 'add-to-gallery',
      title: 'mixed media',
      images: [{ id: 'i1', type: 'image_generation', status: 'completed', savedPath: '/tmp/a.png' }],
      videos: [{ id: 'v1', type: 'video_generation', status: 'completed', savedPath: '/tmp/b.mp4' }],
    }
    expect(parseNativeWidgetResult(JSON.stringify(mixed))).toEqual(mixed)
    const empty = { kind: 'native', nativeType: 'add-to-gallery', title: 'empty', images: [], videos: [] }
    expect(parseNativeWidgetResult(JSON.stringify(empty))).toBeNull()
  })
})

describe('parseNativeWidgetResult — files-previewer renders in place', () => {
  const file = { path: 'docs/a.png', absolutePath: '/repo/docs/a.png', name: 'a.png', kind: 'image', size: 10, note: 'the diagram' }
  const payload = { kind: 'native', nativeType: 'files-previewer', title: 'files', root: '/repo', files: [file] }

  it('parses a previewer payload with its root and rows', () => {
    expect(parseNativeWidgetResult(JSON.stringify(payload))).toEqual(payload)
  })

  it('keeps a missing row — order and count must match what the agent wrote', () => {
    const missing = { path: 'gone.txt', absolutePath: '/repo/gone.txt', name: 'gone.txt', kind: 'missing' }
    const parsed = parseNativeWidgetResult(JSON.stringify({ ...payload, files: [file, missing] }))
    expect(parsed?.files?.map((f) => f.kind)).toEqual(['image', 'missing'])
  })

  it('drops rows with an unknown kind (a payload from a newer build) rather than rendering a blank slide', () => {
    const parsed = parseNativeWidgetResult(JSON.stringify({ ...payload, files: [file, { ...file, kind: 'hologram' }] }))
    expect(parsed?.files).toHaveLength(1)
  })

  it('returns null for an empty file list or a missing root, so the ordinary tool row shows instead', () => {
    expect(parseNativeWidgetResult(JSON.stringify({ ...payload, files: [] }))).toBeNull()
    expect(parseNativeWidgetResult(JSON.stringify({ ...payload, root: undefined }))).toBeNull()
  })

  it('rejects a payload that also carries gallery items, which the turn-end collectors would show twice', () => {
    expect(parseNativeWidgetResult(JSON.stringify({ ...payload, images: [] }))).toBeNull()
  })
})

describe('parseNativeWidgetResult — media-gallery renders in place', () => {
  const image = { id: 'm1', type: 'image_generation', status: 'completed', savedPath: '/tmp/a.png', note: 'first frame' }
  const video = { id: 'm2', type: 'video_generation', status: 'completed', savedPath: '/tmp/b.mp4', note: 'clip' }
  const audio = { id: 'm3', type: 'audio_generation', status: 'completed', savedPath: '/tmp/c.mp3', note: 'narration' }
  const payload = {
    kind: 'native',
    nativeType: 'media-gallery',
    title: 'media showcase',
    media: [image, video, audio],
  }

  it('parses mixed image, video, and audio items in exact order', () => {
    expect(parseNativeWidgetResult(JSON.stringify(payload))).toEqual(payload)
  })

  it('drops items without savedPath or with unknown item types and returns null when empty', () => {
    const parsed = parseNativeWidgetResult(JSON.stringify({
      ...payload,
      media: [image, { id: 'bad', type: 'image_generation', status: 'completed' }, { id: 'u', type: 'unknown', status: 'completed', savedPath: '/tmp/x' }, audio],
    }))
    expect(parsed?.media).toEqual([image, audio])
    expect(parseNativeWidgetResult(JSON.stringify({ ...payload, media: [] }))).toBeNull()
  })

  it('rejects a payload that also carries turn-end gallery fields', () => {
    expect(parseNativeWidgetResult(JSON.stringify({ ...payload, images: [] }))).toBeNull()
    expect(parseNativeWidgetResult(JSON.stringify({ ...payload, videos: [] }))).toBeNull()
  })
})

describe('parseNativeWidgetResult — before-after renders in place', () => {
  const payload = {
    kind: 'native',
    nativeType: 'before-after',
    title: 'header diff',
    beforeAfter: {
      before: { savedPath: '/tmp/old.png', previewPath: '/tmp/old-preview.png', label: 'Old UI' },
      after: { savedPath: '/tmp/new.png', label: 'New UI' },
      note: 'Updated header spacing',
      initialPosition: 35,
    },
  }

  it('parses a valid before-after payload with labels, note, and initialPosition', () => {
    expect(parseNativeWidgetResult(JSON.stringify(payload))).toEqual(payload)
  })

  it('clamps out-of-range initialPosition and drops invalid before/after payloads', () => {
    const clamped = parseNativeWidgetResult(JSON.stringify({
      ...payload,
      beforeAfter: { ...payload.beforeAfter, initialPosition: 140 },
    }))
    expect(clamped?.beforeAfter?.initialPosition).toBe(100)
    expect(parseNativeWidgetResult(JSON.stringify({ ...payload, beforeAfter: { before: { savedPath: '' }, after: { savedPath: '/tmp/new.png' } } }))).toBeNull()
    expect(parseNativeWidgetResult(JSON.stringify({ ...payload, beforeAfter: { before: { savedPath: '/tmp/old.png' } } }))).toBeNull()
  })

  it('rejects a before-after payload that also carries turn-end gallery fields', () => {
    expect(parseNativeWidgetResult(JSON.stringify({ ...payload, images: [] }))).toBeNull()
    expect(parseNativeWidgetResult(JSON.stringify({ ...payload, videos: [] }))).toBeNull()
  })
})
