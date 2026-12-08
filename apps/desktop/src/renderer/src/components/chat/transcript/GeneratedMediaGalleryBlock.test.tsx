/** @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImageGenerationItem } from '@superone/shared/agent-types'
import { toLocalFileUrl } from '@/lib/path-utils'
import { useChatStore } from '@/stores/chat'
import { GeneratedMediaGalleryBlock } from './GeneratedMediaGalleryBlock'

const root = 'remote:node:/home/node/project'
const path = '/home/node/sync/s1/media-gen/screenshot.png'
const mirror = '/Users/viewer/Library/Application Support/SuperOne/sync/s1/media-gen/screenshot.png'
const items: ImageGenerationItem[] = [{ id: 'image', type: 'image_generation', status: 'completed', savedPath: path, revisedPrompt: 'Screenshot' }]

beforeEach(() => {
  window.app.readProjectFile = vi.fn(async (_root, source) => ({ path: source, content: toLocalFileUrl(mirror), language: 'image' }))
  window.app.saveFileAs = vi.fn(async () => ({ ok: false as const, canceled: true }))
})

describe('node gallery image paths', () => {
  it('uses the desktop mirror for the thumbnail, viewer and download', async () => {
    const { container } = render(<GeneratedMediaGalleryBlock items={items} projectPath={root} />)
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toContain('/Users/viewer/'))
    expect(window.app.readProjectFile).toHaveBeenCalledWith(root, path)
    fireEvent.click(screen.getByRole('button', { name: 'Screenshot' }))
    const dialog = screen.getByRole('dialog')
    await waitFor(() => expect(dialog.querySelector('img')?.getAttribute('src')).toContain('/Users/viewer/'))
    fireEvent.click(screen.getByRole('button', { name: 'Download image' }))
    await waitFor(() => expect(window.app.saveFileAs).toHaveBeenCalledWith(mirror, expect.any(String), undefined))
  })

  it('resolves a widget gallery, which has no project prop, against the session\'s node', async () => {
    const previous = useChatStore.getState().activeProject
    useChatStore.setState({ activeProject: root })
    try {
      const { container } = render(<GeneratedMediaGalleryBlock items={items} />)
      await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toContain('/Users/viewer/'))
      expect(window.app.readProjectFile).toHaveBeenCalledWith(root, path)
    } finally {
      useChatStore.setState({ activeProject: previous })
    }
  })

  it('does not load a foreign path while its mirror is still being fetched', () => {
    window.app.readProjectFile = vi.fn(() => new Promise<Awaited<ReturnType<typeof window.app.readProjectFile>>>(() => {}))
    const { container } = render(<GeneratedMediaGalleryBlock items={items} projectPath={root} />)
    expect(container.querySelector('img')).toBeNull()
  })

  it('shows the error tile when the file is missing', async () => {
    window.app.readProjectFile = vi.fn(async () => ({ path, content: '', language: 'text', error: 'missing' }))
    const { container } = render(<GeneratedMediaGalleryBlock items={items} projectPath={root} />)
    await waitFor(() => expect(container.querySelector('.text-destructive')).not.toBeNull())
    expect(container.querySelector('img')).toBeNull()
  })

  it('keeps local galleries synchronous without a remote file read', () => {
    const { container } = render(<GeneratedMediaGalleryBlock items={items.map(item => ({ ...item, savedPath: mirror }))} projectPath="/local/project" />)
    expect(container.querySelector('img')?.getAttribute('src')).toContain('/Users/viewer/')
    expect(window.app.readProjectFile).not.toHaveBeenCalled()
  })

  it('reuses the mirror while unrelated streamed text changes the items array', async () => {
    const { container, rerender } = render(<GeneratedMediaGalleryBlock items={items} projectPath={root} />)
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull())
    rerender(<GeneratedMediaGalleryBlock items={items.map(item => ({ ...item, revisedPrompt: 'Updated caption' }))} projectPath={root} />)
    expect(window.app.readProjectFile).toHaveBeenCalledTimes(1)
    expect(container.querySelector('img')).toHaveAttribute('alt', 'Updated caption')
  })

  it('falls back to the original when its optional thumbnail is missing', async () => {
    window.app.readProjectFile = vi.fn(async (_root, source) => source === path
      ? { path: source, content: toLocalFileUrl(mirror), language: 'image' }
      : { path: source, content: '', language: 'text', error: 'missing' })
    const { container } = render(<GeneratedMediaGalleryBlock items={items.map(item => ({ ...item, previewPath: '/node/preview.png' }))} projectPath={root} />)
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toContain('/Users/viewer/'))
  })
})

it('lists mixed media in order and swaps the preview from the sidebar', () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640)
  const { container } = render(<GeneratedMediaGalleryBlock items={[
    { id: 'clip', type: 'video_generation', status: 'completed', savedPath: '/tmp/preview.mp4', prompt: 'Animation' },
    ...items,
  ]} />)
  width.mockRestore()
  const list = screen.getByRole('list', { name: 'Media List' })
  expect(within(list).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['preview.mp4', 'screenshot.png'])
  expect(within(list).getByRole('button', { name: 'preview.mp4' })).toHaveAttribute('aria-pressed', 'true')
  const preview = container.querySelector('[data-generated-media-preview]')!
  expect(preview.querySelector('video')).toHaveAttribute('aria-label', 'Animation')
  fireEvent.click(within(list).getByRole('button', { name: 'screenshot.png' }))
  expect(preview.isConnected).toBe(false)
  expect(screen.getByRole('button', { name: 'Screenshot' })).toBeVisible()
  expect(within(list).getByRole('button', { name: 'screenshot.png' })).toHaveAttribute('aria-pressed', 'true')
})

it('renders custom title, audio player, and centered per-item note inside the card when provided', () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640)
  const { container } = render(
    <GeneratedMediaGalleryBlock
      title="Campaign Showcase"
      items={[
        { id: 'aud-1', type: 'audio_generation', status: 'completed', savedPath: '/tmp/voiceover.mp3', note: 'Opening voiceover' },
        { id: 'img-1', type: 'image_generation', status: 'completed', savedPath: '/tmp/cover.png' },
      ]}
    />,
  )
  width.mockRestore()
  expect(screen.getByText('Campaign Showcase')).toBeVisible()
  expect(container.querySelector('audio')).not.toBeNull()
  const note = container.querySelector('[data-generated-media-note]')
  const leftColumn = container.querySelector('[data-generated-media-preview]')?.parentElement?.parentElement
  const card = leftColumn?.parentElement
  const list = screen.getByRole('list', { name: 'Media List' })
  expect(note?.textContent).toBe('Opening voiceover')
  expect(note?.className).toContain('text-center')
  expect(leftColumn?.contains(note ?? null)).toBe(true)
  expect(leftColumn?.contains(list)).toBe(false)
  expect(card?.contains(note ?? null)).toBe(true)
  expect(card?.contains(list)).toBe(true)
  fireEvent.click(within(list).getByRole('button', { name: 'cover.png' }))
  expect(container.querySelector('[data-generated-media-note]')).toBeNull()
})

it('hides the header in wide and narrow modes and renders narrow dot indicators when hideHeader is set', () => {
  const wideWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640)
  const wideView = render(
    <GeneratedMediaGalleryBlock
      hideHeader
      title="Campaign Showcase"
      items={[
        { id: 'img-1', type: 'image_generation', status: 'completed', savedPath: '/tmp/cover.png', note: 'First cover' },
        { id: 'aud-1', type: 'audio_generation', status: 'completed', savedPath: '/tmp/voiceover.mp3', note: 'Second audio' },
      ]}
    />,
  )
  wideWidth.mockRestore()
  expect(screen.queryByText('Campaign Showcase')).toBeNull()
  expect(wideView.container.querySelector('[data-generated-media-counter]')).toBeNull()
  expect(wideView.container.querySelector('[data-generated-media-dots]')).toBeNull()
  expect(screen.getByRole('region', { name: 'Campaign Showcase' })).toBeVisible()
  expect(wideView.container.querySelector('[data-generated-media-note]')?.textContent).toBe('First cover')
  wideView.unmount()

  const narrowWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(320)
  const narrowView = render(
    <GeneratedMediaGalleryBlock
      hideHeader
      title="Campaign Showcase"
      items={[
        { id: 'img-1', type: 'image_generation', status: 'completed', savedPath: '/tmp/cover.png', note: 'First cover' },
        { id: 'aud-1', type: 'audio_generation', status: 'completed', savedPath: '/tmp/voiceover.mp3', note: 'Second audio' },
        { id: 'vid-1', type: 'video_generation', status: 'completed', savedPath: '/tmp/clip.mp4' },
      ]}
    />,
  )
  narrowWidth.mockRestore()
  expect(screen.queryByText('Campaign Showcase')).toBeNull()
  expect(narrowView.container.querySelector('[data-generated-media-counter]')).toBeNull()
  const dots = narrowView.container.querySelector('[data-generated-media-dots]')!
  expect(dots).not.toBeNull()
  const dotButtons = within(dots as HTMLElement).getAllByRole('button')
  expect(dotButtons).toHaveLength(3)
  expect(dotButtons[0]).toHaveAttribute('aria-current', 'true')
  fireEvent.click(dotButtons[1])
  expect(dotButtons[1]).toHaveAttribute('aria-current', 'true')
  expect(narrowView.container.querySelector('[data-generated-media-note]')?.textContent).toBe('Second audio')
})
