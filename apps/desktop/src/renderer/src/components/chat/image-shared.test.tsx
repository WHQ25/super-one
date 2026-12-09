/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { tryCopySvgAsPng } from '@/lib/clipboard'
import { useAppStore } from '@/stores/app'
import { ImageInteractive, ImageViewer } from './image-shared'
import { closeImageAIEditor, getImageAIEditorRequest } from './image-ai-editor/image-ai-editor-host'

vi.mock('@/lib/clipboard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/clipboard')>()),
  tryCopySvgAsPng: vi.fn(),
}))

beforeEach(() => {
  useAppStore.setState({ currentFolder: '/proj', liquidGlass: false })
})

function openMenu(label: string, savedPath = '/tmp/cat.png') {
  render(
    <ImageInteractive savedPath={savedPath} downloadable onOpen={() => {}} className="" ariaLabel="cat">
      <img alt="cat" />
    </ImageInteractive>,
  )
  fireEvent.contextMenu(screen.getByRole('button', { name: 'cat' }))
  return screen.getByRole('menuitem', { name: label })
}

describe('image context menu', () => {
  it('saves a copy and still offers download for a generated image', async () => {
    const saveFileAs = vi.fn<Window['app']['saveFileAs']>()
      .mockResolvedValueOnce({ ok: true, savedPath: '/out/cat.png' })
      .mockResolvedValueOnce({ ok: false, canceled: true })
    Object.assign(window.app, { saveFileAs, clipboardWriteImage: vi.fn(), revealFile: vi.fn() })

    fireEvent.click(openMenu('Save As'))
    await waitFor(() => expect(saveFileAs).toHaveBeenCalledWith('/tmp/cat.png', 'cat.png', '/proj'))

    fireEvent.contextMenu(screen.getByRole('button', { name: 'cat' }))
    expect(screen.getByRole('menuitem', { name: 'Download' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download' }))
    await waitFor(() => expect(saveFileAs).toHaveBeenCalledTimes(2))
  })

  it('copies an SVG as pixels rendered in the renderer, not through the main-process decoder', async () => {
    const clipboardWriteImage = vi.fn()
    Object.assign(window.app, { clipboardWriteImage })
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>'
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(svg))
    vi.mocked(tryCopySvgAsPng).mockResolvedValueOnce(true)
    const success = vi.spyOn(toast, 'success')

    fireEvent.click(openMenu('Copy Image', '/tmp/logo.svg'))
    await waitFor(() => expect(success).toHaveBeenCalledWith('Image copied to clipboard'))
    expect(String(fetch.mock.calls[0]?.[0])).toMatch(/\/tmp\/logo\.svg$/)
    await expect(vi.mocked(tryCopySvgAsPng).mock.calls[0]?.[0]).resolves.toBe(svg)
    expect(clipboardWriteImage).not.toHaveBeenCalled()
  })

  it('copies the source text of an SVG, and offers it only for SVG', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>'
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(svg))
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const success = vi.spyOn(toast, 'success')

    fireEvent.click(openMenu('Copy Source', '/tmp/logo.svg'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(svg))
    expect(String(fetch.mock.calls[0]?.[0])).toMatch(/\/tmp\/logo\.svg$/)
    expect(success).toHaveBeenCalledWith('SVG source copied to clipboard')

    cleanup()
    openMenu('Copy Image')
    expect(screen.queryByRole('menuitem', { name: 'Copy Source' })).toBeNull()
  })

  it('opens the AI editor on the picture', () => {
    closeImageAIEditor()
    fireEvent.click(openMenu('Edit with AI'))
    expect(getImageAIEditorRequest()).toEqual({ path: '/tmp/cat.png' })
    closeImageAIEditor()
  })

  it('starts a system file drag from the picture', () => {
    const startDrag = vi.fn()
    Object.assign(window.app, { startDrag })
    render(
      <ImageInteractive savedPath="/tmp/cat.png" onOpen={() => {}} className="" ariaLabel="cat">
        <img alt="cat" />
      </ImageInteractive>,
    )
    fireEvent.dragStart(screen.getByRole('button', { name: 'cat' }))
    expect(startDrag).toHaveBeenCalledWith(['/tmp/cat.png'])
  })
})

describe('generated image viewer', () => {
  const item = { id: 'a', type: 'image_generation' as const, status: 'completed', savedPath: '/tmp/edited.png', revisedPrompt: 'edited street' }

  it('compares an edit with the picture it started from', () => {
    render(<ImageViewer items={[{ ...item, referenceImagePaths: ['/tmp/street.png', '/tmp/street-ai-guide.png'] }]} index={0} open onOpenChange={() => {}} onIndexChange={() => {}} />)
    expect(screen.queryByTestId('image-compare')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('image-viewer-compare-button'))
    const images = screen.getByTestId('image-compare').querySelectorAll('img')
    expect(images[0]?.getAttribute('src')).toContain('edited.png')
    expect(images[1]?.getAttribute('src')).toMatch(/street\.png$/)
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Compare with Source' }), { key: 'ArrowRight' })
    expect(screen.getByRole('slider', { name: 'Compare with Source' })).toHaveAttribute('aria-valuenow', '55')
  })

  it('offers no comparison for a picture made from a prompt alone', () => {
    render(<ImageViewer items={[item]} index={0} open onOpenChange={() => {}} onIndexChange={() => {}} />)
    expect(screen.queryByTestId('image-viewer-compare-button')).not.toBeInTheDocument()
  })
})
