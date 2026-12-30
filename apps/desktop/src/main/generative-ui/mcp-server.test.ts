import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The shared setup stub hardcodes userData under /tmp; native widget_show actually writes there,
// so this file needs a directory it is allowed to create.
const USER_DATA = join(tmpdir(), 'widget-mcp-userdata')
// The zone's delivery record: a table that cannot be read protects every zone file (R5).
vi.mock('../db/database', async () => (await import('../../test/fixtures/delivery-db')).deliveryDatabase())
vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'userData' ? USER_DATA : tmpdir()), getVersion: () => '0.0.0-test' },
}))
import { parseNativeWidgetResult } from '@superone/shared/generative-ui/native-widgets'
import { executeWidgetShowTool, listWidgetTemplatesHandler } from './mcp-server'
import { saveTemplate } from './template-store'
import { markZoneOwner } from '../environment/zone-owner'
import { clearAllGates, notifyWidgetReady } from './widget-gate'

const created: string[] = []

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
  rmSync(USER_DATA, { recursive: true, force: true })
})

describe('widget MCP tools', () => {
  it('lists saved project templates separately from the widget manual', async () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'widget-mcp-'))
    created.push(projectPath)
    saveTemplate(
      { project: projectPath, user: homedir() },
      {
        id: 'review-dashboard-test',
        scope: 'project',
        code: '<div>review</div>',
        title: 'Review dashboard',
      },
    )

    const result = await listWidgetTemplatesHandler({ projectPath })

    expect(result.content[0].text).toContain('review-dashboard-test')
    expect(result.content[0].text).toContain('widget_show')
  })
})

describe('widget_show rendering a native SuperOne surface', () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
  // Called here without the tool call scope the MCP surface would give it:
  // the zone marker says the session is this desktop's own.
  beforeEach(() => markZoneOwner('sess-native', null))

  it('returns at once when no desktop view draws the session, so a phone-driven call cannot hang', async () => {
    const result = await executeWidgetShowTool(
      { title: 'phone_only', widget_code: '<div>hi</div>' },
      { sessionId: 'sess-phone', isShownOnDesktop: () => false },
    )
    expect(result.content[0]!.text).toContain('phone_only')
  })

  it('waits for the desktop frame while a desktop view draws the session', async () => {
    let settled = false
    const call = executeWidgetShowTool(
      { title: 'desktop_shown', widget_code: '<div>hi</div>' },
      { sessionId: 'sess-desktop', isShownOnDesktop: () => true },
    ).then(() => { settled = true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)
    notifyWidgetReady('desktop_shown')
    await call
    expect(settled).toBe(true)
    clearAllGates()
  })

  it('returns a payload the chat gallery owns, instead of widget code for a frame', async () => {
    const result = await executeWidgetShowTool({
      title: 'custom provider run',
      template: '@native/image-gallery',
      data: { images: [{ base64: png, mediaType: 'image/png' }], prompt: 'a cat', params: { provider: 'acme' } },
    }, { skipWidgetGate: true, sessionId: 'sess-native' })

    expect(result.isError).toBeUndefined()
    const payload = parseNativeWidgetResult(result.content[0].text)
    expect(payload?.nativeType).toBe('image-gallery')
    expect(payload!.images![0].revisedPrompt).toBe('a cat')
    created.push(dirname(payload!.images![0].savedPath!))
  })

  it('shows a file on disk only when the caller may reach it, and says no more than that it is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'widget-files-'))
    created.push(dir)
    const mine = join(dir, 'mine.png')
    const theirs = join(dir, 'theirs.png')
    writeFileSync(mine, Buffer.from(png, 'base64'))
    writeFileSync(theirs, Buffer.from(png, 'base64'))
    const show = (path: string) => executeWidgetShowTool(
      { title: 'shots', template: '@native/image-gallery', data: { images: [{ path }] } },
      { skipWidgetGate: true, sessionId: 'sess-native', fileAllowed: (candidate) => candidate === mine },
    )

    expect(parseNativeWidgetResult((await show(mine)).content[0].text)?.nativeType).toBe('image-gallery')
    const refused = await show(theirs)
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toBe(`[Error] images[0] points at a file that does not exist: ${theirs}`)
  })

  it('routes @native/video-gallery to the video surface', async () => {
    const result = await executeWidgetShowTool({
      title: 'clip',
      template: '@native/video-gallery',
      data: { videos: [{ base64: Buffer.from('mp4').toString('base64'), mediaType: 'video/mp4' }] },
    }, { skipWidgetGate: true, sessionId: 'sess-native' })

    const payload = parseNativeWidgetResult(result.content[0].text)
    expect(payload?.nativeType).toBe('video-gallery')
    created.push(dirname(payload!.videos![0].savedPath!))
  })

  it('routes @native/action/add-to-gallery with images and/or videos', async () => {
    const result = await executeWidgetShowTool({
      title: 'mixed',
      template: '@native/action/add-to-gallery',
      data: {
        images: [{ base64: png, mediaType: 'image/png' }],
        videos: [{ base64: Buffer.from('mp4').toString('base64'), mediaType: 'video/mp4' }],
        prompt: 'a cat',
      },
    }, { skipWidgetGate: true, sessionId: 'sess-native' })

    expect(result.isError).toBeUndefined()
    const payload = parseNativeWidgetResult(result.content[0].text)
    expect(payload?.nativeType).toBe('add-to-gallery')
    expect(payload?.images).toHaveLength(1)
    expect(payload?.videos).toHaveLength(1)
    created.push(dirname(payload!.images![0].savedPath!))
    created.push(dirname(payload!.videos![0].savedPath!))
  })

  it('routes @native/ui/media-gallery with mixed media and optional notes', async () => {
    const result = await executeWidgetShowTool({
      title: 'showcase',
      template: '@native/ui/media-gallery',
      data: {
        items: [
          { base64: png, mediaType: 'image/png', note: 'cover image' },
          { base64: Buffer.from('mp3').toString('base64'), mediaType: 'audio/mpeg', note: 'voiceover' },
        ],
      },
    }, { skipWidgetGate: true, sessionId: 'sess-native' })

    expect(result.isError).toBeUndefined()
    const payload = parseNativeWidgetResult(result.content[0].text)
    expect(payload?.nativeType).toBe('media-gallery')
    expect(payload?.media).toHaveLength(2)
    expect(payload?.media?.[0].type).toBe('image_generation')
    expect(payload?.media?.[0].note).toBe('cover image')
    expect(payload?.media?.[1].type).toBe('audio_generation')
    expect(payload?.media?.[1].note).toBe('voiceover')
    created.push(dirname(payload!.media![0].savedPath!))
  })

  it('routes @native/ui/before-after with base64 images and optional labels and note', async () => {
    const result = await executeWidgetShowTool({
      title: 'ui_diff',
      template: '@native/ui/before-after',
      data: {
        before: { base64: png, mediaType: 'image/png', label: 'Before' },
        after: { base64: png, mediaType: 'image/png', label: 'After' },
        note: 'Button alignment fixed',
        initialPosition: 60,
      },
    }, { skipWidgetGate: true, sessionId: 'sess-native' })

    expect(result.isError).toBeUndefined()
    const payload = parseNativeWidgetResult(result.content[0].text)
    expect(payload?.nativeType).toBe('before-after')
    expect(payload?.beforeAfter?.before.label).toBe('Before')
    expect(payload?.beforeAfter?.after.label).toBe('After')
    expect(payload?.beforeAfter?.note).toBe('Button alignment fixed')
    expect(payload?.beforeAfter?.initialPosition).toBe(60)
    created.push(dirname(payload!.beforeAfter!.before.savedPath))
  })

  it('reports an unknown native template rather than falling back to the saved-template lookup', async () => {
    const result = await executeWidgetShowTool(
      { title: 't', template: '@native/table', data: {} },
      { skipWidgetGate: true },
    )
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('@native/action/add-to-gallery')
    expect(result.content[0].text).toContain('@native/ui/files-previewer')
  })

  it('reports a bad data shape so the agent can fix the call, and renders nothing', async () => {
    const result = await executeWidgetShowTool(
      { title: 't', template: '@native/image-gallery', data: { images: [{}] } },
      { skipWidgetGate: true },
    )
    expect(result.isError).toBe(true)
    expect(parseNativeWidgetResult(result.content[0].text)).toBeNull()
  })

  it('still resolves a saved template, so the native namespace shadows nothing', async () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'widget-mcp-'))
    created.push(projectPath)
    saveTemplate({ project: projectPath, user: homedir() }, {
      id: 'plain-card-test', scope: 'project', code: '<div>card</div>', title: 'Plain card',
    })

    const result = await executeWidgetShowTool(
      { title: 't', template: 'plain-card-test' },
      { skipWidgetGate: true, projectPath },
    )
    expect(result.isError).toBeUndefined()
    expect(result.content[0].text).toContain('card')
  })

  it('advertises the native templates in the template list grouped into Native Actions and Native UI', async () => {
    const listed = await listWidgetTemplatesHandler({})
    const text = listed.content[0].text
    expect(text).toContain('## Native Actions')
    expect(text).toContain('@native/action/add-to-gallery')
    expect(text).toContain('## Native UI')
    expect(text).toContain('@native/ui/media-gallery')
    expect(text).toContain('@native/ui/before-after')
    expect(text).toContain('@native/ui/files-previewer')
    expect(text).toContain('@native/ui/view')
  })

  it('validates and returns @native/ui/view payloads without touching the filesystem', async () => {
    const ok = await executeWidgetShowTool(
      {
        title: 'kpi_panel',
        template: '@native/ui/view',
        data: {
          state: { score: 98 },
          children: [{ type: 'metric', label: 'Score', value: '{{ score }}%' }],
        },
      },
      { skipWidgetGate: true },
    )
    expect(ok.isError).toBeUndefined()
    const parsed = parseNativeWidgetResult(ok.content[0].text)
    expect(parsed).toMatchObject({ kind: 'native', nativeType: 'view', title: 'kpi_panel' })

    const bad = await executeWidgetShowTool(
      { title: 'empty_panel', template: '@native/ui/view', data: { children: [] } },
      { skipWidgetGate: true },
    )
    expect(bad.isError).toBe(true)
  })
})
