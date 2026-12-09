/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { tryCopySvgAsPng } from '@/lib/clipboard'
import { useAppStore } from '@/stores/app'
import { ImageInteractive } from './image-shared'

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
