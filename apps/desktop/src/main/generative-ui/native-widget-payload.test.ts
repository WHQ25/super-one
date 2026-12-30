import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { ImagePreviewDeps } from '../media-gen/image-preview'
import { buildNativeWidgetPayload } from './native-widget-payload'

/** Electron's nativeImage is the one true boundary here — everything else runs on a real temp dir. */
function stubPreviewDeps(): ImagePreviewDeps {
  return {
    // Reporting an empty image makes writeImagePreview return the original path untouched,
    // which is the "small enough, no downscale needed" branch.
    createFromPath: () => ({
      isEmpty: () => true,
      getSize: () => ({ width: 0, height: 0 }),
      resize: () => { throw new Error('unreachable') },
      toJPEG: () => Buffer.alloc(0),
    }),
    statSize: () => 1024,
    writeAtomic: () => { throw new Error('unreachable') },
    warn: () => {},
  }
}

describe('native widget payload', () => {
  let dir: string
  const deps = () => ({ outputDir: join(dir, 'out'), generationId: 'gen1', previewDeps: stubPreviewDeps() })

  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'native-widget-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  describe('image-gallery', () => {
    it('writes agent-supplied bytes to disk so a custom provider adapter lands in the standard gallery', () => {
      const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
      const built = buildNativeWidgetPayload('image-gallery', 'seedream', {
        images: [{ base64: png, mediaType: 'image/png' }],
        prompt: 'a cat on a bike',
        params: { provider: 'my-provider', model: 'seedream-4' },
      }, deps())

      expect(built.error).toBeUndefined()
      const image = built.payload!.images![0]
      expect(existsSync(image.savedPath!)).toBe(true)
      expect(image.status).toBe('completed')
      expect(image.revisedPrompt).toBe('a cat on a bike')
      expect(image.params).toEqual([
        { key: 'provider', value: 'my-provider' },
        { key: 'model', value: 'seedream-4' },
      ])
    })

    it('passes through a path the agent already has on disk without copying it', () => {
      const existing = join(dir, 'already.png')
      writeFileSync(existing, 'x')
      const granted: string[] = []
      const built = buildNativeWidgetPayload(
        'image-gallery',
        't',
        { images: [{ path: existing }] },
        { ...deps(), grantFile: (p) => granted.push(p) },
      )
      expect(built.payload!.images![0].savedPath).toBe(existing)
      expect(granted).toContain(existing)
    })

    it('accepts a mix of paths and bytes in one call, preserving order', () => {
      const existing = join(dir, 'first.png')
      writeFileSync(existing, 'x')
      const built = buildNativeWidgetPayload('image-gallery', 't', {
        images: [{ path: existing }, { base64: Buffer.from('ab').toString('base64') }],
      }, deps())
      const paths = built.payload!.images!.map((i) => i.savedPath)
      expect(paths[0]).toBe(existing)
      expect(paths[1]).not.toBe(existing)
      expect(built.payload!.images!.map((i) => i.id)).toEqual(['gen1-0', 'gen1-1'])
    })

    it('errors instead of emitting an empty gallery, which would hide the row and show nothing', () => {
      expect(buildNativeWidgetPayload('image-gallery', 't', { images: [] }, deps()).error).toMatch(/images/)
      expect(buildNativeWidgetPayload('image-gallery', 't', undefined, deps()).error).toMatch(/images/)
    })

    it('errors on a path that does not exist rather than rendering a broken thumb', () => {
      const built = buildNativeWidgetPayload('image-gallery', 't', { images: [{ path: join(dir, 'nope.png') }] }, deps())
      expect(built.error).toMatch(/nope\.png/)
      expect(built.payload).toBeUndefined()
    })

    it('names the offending index when an entry carries neither path nor base64', () => {
      const built = buildNativeWidgetPayload('image-gallery', 't', { images: [{ mediaType: 'image/png' }] }, deps())
      expect(built.error).toMatch(/images\[0\]/)
    })

    it('carries warnings through so provider caveats survive into the card', () => {
      const built = buildNativeWidgetPayload('image-gallery', 't', {
        images: [{ base64: Buffer.from('ab').toString('base64') }],
        warnings: ['seed ignored by this model'],
      }, deps())
      expect(built.payload!.images![0].warnings).toEqual(['seed ignored by this model'])
    })
  })

  describe('video-gallery', () => {
    it('persists bytes and uses the video prompt field rather than revisedPrompt', () => {
      const built = buildNativeWidgetPayload('video-gallery', 'clip', {
        videos: [{ base64: Buffer.from('mp4').toString('base64'), mediaType: 'video/mp4' }],
        prompt: 'a drone shot',
      }, deps())

      const video = built.payload!.videos![0]
      expect(existsSync(video.savedPath!)).toBe(true)
      expect(video.prompt).toBe('a drone shot')
      expect(video.type).toBe('video_generation')
      expect(built.payload!.images).toBeUndefined()
    })

    it('errors when videos is missing so the mistake is reported, not swallowed', () => {
      expect(buildNativeWidgetPayload('video-gallery', 't', { images: [] }, deps()).error).toMatch(/videos/)
    })
  })

  describe('add-to-gallery', () => {
    it('supports images only, videos only, or both in one call', () => {
      const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
      const mp4 = Buffer.from('mp4').toString('base64')
      const built = buildNativeWidgetPayload('add-to-gallery', 'mixed', {
        images: [{ base64: png, mediaType: 'image/png' }],
        videos: [{ base64: mp4, mediaType: 'video/mp4' }],
        prompt: 'a cat',
      }, deps())

      expect(built.error).toBeUndefined()
      expect(built.payload?.nativeType).toBe('add-to-gallery')
      expect(existsSync(built.payload!.images![0].savedPath!)).toBe(true)
      expect(existsSync(built.payload!.videos![0].savedPath!)).toBe(true)
    })

    it('validates all entries before writing any bytes when either array has an invalid entry', () => {
      const outDir = join(dir, 'out')
      const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
      const built = buildNativeWidgetPayload('add-to-gallery', 'bad', {
        images: [{ base64: png, mediaType: 'image/png' }],
        videos: [{ path: join(dir, 'missing.mp4') }],
      }, deps())

      expect(built.error).toMatch(/missing\.mp4/)
      expect(existsSync(outDir)).toBe(false)
    })

    it('errors when neither images nor videos is provided', () => {
      expect(buildNativeWidgetPayload('add-to-gallery', 't', {}, deps()).error).toMatch(/images.*videos/)
      expect(buildNativeWidgetPayload('add-to-gallery', 't', undefined, deps()).error).toMatch(/images.*videos/)
    })
  })

  describe('media-gallery', () => {
    it('builds mixed image, video, and audio items preserving exact order and per-item notes', () => {
      const imgPath = join(dir, 'shot.png')
      const audPath = join(dir, 'voice.mp3')
      writeFileSync(imgPath, 'img')
      writeFileSync(audPath, 'aud')
      const granted: string[] = []
      const mp4 = Buffer.from('mp4').toString('base64')
      const built = buildNativeWidgetPayload('media-gallery', 'Showcase', {
        items: [
          { path: audPath, note: '  opening voiceover  ' },
          { base64: mp4, mediaType: 'video/mp4', note: 'demo clip' },
          { path: imgPath },
        ],
        prompt: 'campaign assets',
        params: { provider: 'custom' },
        warnings: ['preview only'],
      }, { ...deps(), grantFile: (p) => granted.push(p) })

      expect(built.error).toBeUndefined()
      expect(built.payload?.nativeType).toBe('media-gallery')
      expect(built.payload?.title).toBe('Showcase')
      const media = built.payload!.media!
      expect(media).toHaveLength(3)
      expect(media.map((m) => m.type)).toEqual(['audio_generation', 'video_generation', 'image_generation'])
      expect(media.map((m) => m.id)).toEqual(['gen1-0', 'gen1-1', 'gen1-2'])
      expect(media[0].note).toBe('opening voiceover')
      expect(media[1].note).toBe('demo clip')
      expect(media[2].note).toBeUndefined()
      expect(existsSync(media[1].savedPath!)).toBe(true)
      expect(granted).toContain(audPath)
      expect(granted).toContain(imgPath)
      expect(granted).toContain(media[1].savedPath!)
    })

    it('validates all entries before persisting any bytes', () => {
      const outDir = join(dir, 'out')
      const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
      const built = buildNativeWidgetPayload('media-gallery', 'bad', {
        items: [
          { base64: png, mediaType: 'image/png' },
          { path: join(dir, 'missing.mp3') },
        ],
      }, deps())

      expect(built.error).toMatch(/missing\.mp3/)
      expect(existsSync(outDir)).toBe(false)
    })

    it('rejects non-media files, missing mediaType on base64, and overlong notes', () => {
      const txtPath = join(dir, 'readme.txt')
      writeFileSync(txtPath, 'hello')
      expect(buildNativeWidgetPayload('media-gallery', 't', { items: [{ path: txtPath }] }, deps()).error).toMatch(/not a supported/)
      expect(buildNativeWidgetPayload('media-gallery', 't', { items: [{ base64: Buffer.from('x').toString('base64'), mediaType: 'text/plain' }] }, deps()).error).toMatch(/mediaType/)
      expect(buildNativeWidgetPayload('media-gallery', 't', { items: [{ base64: Buffer.from('x').toString('base64'), mediaType: 'audio/mpeg', note: 'a'.repeat(501) }] }, deps()).error).toMatch(/note/)
    })
  })

  describe('before-after', () => {
    it('builds a comparison payload from relative path and base64 with labels, note, and initialPosition', () => {
      const beforePath = join(dir, 'before.png')
      writeFileSync(beforePath, 'old-img')
      const granted: string[] = []
      const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
      const built = buildNativeWidgetPayload('before-after', 'Header Diff', {
        before: { path: 'before.png', label: '  Old Header  ' },
        after: { base64: png, mediaType: 'image/png', label: 'New Header' },
        note: '  Tighter vertical rhythm  ',
        initialPosition: 40,
      }, { ...deps(), resolveRoot: dir, grantFile: (p) => granted.push(p) })

      expect(built.error).toBeUndefined()
      expect(built.payload?.nativeType).toBe('before-after')
      expect(built.payload?.title).toBe('Header Diff')
      const ba = built.payload!.beforeAfter!
      expect(ba.before.savedPath).toBe(beforePath)
      expect(ba.before.label).toBe('Old Header')
      expect(existsSync(ba.after.savedPath)).toBe(true)
      expect(ba.after.label).toBe('New Header')
      expect(ba.note).toBe('Tighter vertical rhythm')
      expect(ba.initialPosition).toBe(40)
      expect(granted).toContain(beforePath)
      expect(granted).toContain(ba.after.savedPath)
    })

    it('validates both entries before writing any bytes to disk', () => {
      const outDir = join(dir, 'out')
      const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
      const built = buildNativeWidgetPayload('before-after', 'bad', {
        before: { base64: png, mediaType: 'image/png' },
        after: { path: join(dir, 'missing.png') },
      }, deps())

      expect(built.error).toMatch(/missing\.png/)
      expect(existsSync(outDir)).toBe(false)
    })

    it('rejects missing sides, non-image inputs, out-of-range initialPosition, and overlong labels or notes', () => {
      const txtPath = join(dir, 'readme.txt')
      const imgPath = join(dir, 'ok.png')
      writeFileSync(txtPath, 'hello')
      writeFileSync(imgPath, 'img')
      expect(buildNativeWidgetPayload('before-after', 't', { before: { path: imgPath } }, deps()).error).toMatch(/data\.after/)
      expect(buildNativeWidgetPayload('before-after', 't', { before: { path: txtPath }, after: { path: imgPath } }, deps()).error).toMatch(/not a supported image/)
      expect(buildNativeWidgetPayload('before-after', 't', { before: { base64: Buffer.from('x').toString('base64'), mediaType: 'video/mp4' }, after: { path: imgPath } }, deps()).error).toMatch(/image\/\*/)
      expect(buildNativeWidgetPayload('before-after', 't', { before: { path: imgPath }, after: { path: imgPath }, initialPosition: 120 }, deps()).error).toMatch(/initialPosition/)
      expect(buildNativeWidgetPayload('before-after', 't', { before: { path: imgPath, label: 'a'.repeat(81) }, after: { path: imgPath } }, deps()).error).toMatch(/label/)
      expect(buildNativeWidgetPayload('before-after', 't', { before: { path: imgPath }, after: { path: imgPath }, note: 'a'.repeat(501) }, deps()).error).toMatch(/note/)
    })
  })
})
