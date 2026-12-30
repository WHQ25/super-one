/** @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toLocalFileUrl } from '@/lib/path-utils'
import { BeforeAfterBlock } from './BeforeAfterBlock'

const localSpec = {
  before: { savedPath: '/tmp/before.png', label: 'Old UI' },
  after: { savedPath: '/tmp/after.png', label: 'New UI' },
  note: 'Tighter button alignment',
  initialPosition: 40,
}

beforeEach(() => {
  window.app.getMediaServerPort = vi.fn(async () => 4567)
})

describe('BeforeAfterBlock', () => {
  it('drags only via the handle, hides labels and handle after drag release, and supports fullscreen zoom and slider sync', async () => {
    render(<BeforeAfterBlock spec={localSpec} title="Header Diff" toolUseId="tu-1" />)

    const slider = await screen.findByRole('slider', { name: 'Compare before and after images' })
    const beforeBadge = screen.getByText('Old UI')
    const afterBadge = screen.getByText('New UI')
    expect(slider).toHaveAttribute('aria-valuenow', '40')
    expect(beforeBadge.className).toContain('opacity-0')
    expect(afterBadge.className).toContain('opacity-0')
    expect(screen.getByText('Tighter button alignment')).toBeVisible()

    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expect(slider).toHaveAttribute('aria-valuenow', '45')
    fireEvent.keyDown(slider, { key: 'ArrowRight', shiftKey: true })
    expect(slider).toHaveAttribute('aria-valuenow', '46')
    fireEvent.keyDown(slider, { key: 'Home' })
    expect(slider).toHaveAttribute('aria-valuenow', '0')
    fireEvent.keyDown(slider, { key: 'End' })
    expect(slider).toHaveAttribute('aria-valuenow', '100')

    const stage = screen.getByTestId('image-compare')
    stage.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 200,
      bottom: 100,
      width: 200,
      height: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 50 })
    expect(slider).toHaveAttribute('aria-valuenow', '100')

    fireEvent.pointerDown(slider, { pointerId: 2, clientX: 50 })
    expect(slider).toHaveAttribute('aria-valuenow', '25')
    expect(beforeBadge.className).toContain('opacity-100')
    fireEvent.pointerMove(slider, { pointerId: 2, clientX: 150 })
    expect(slider).toHaveAttribute('aria-valuenow', '75')
    fireEvent.pointerUp(slider, { pointerId: 2 })
    expect(beforeBadge.className).toContain('opacity-0')
    expect(document.activeElement).not.toBe(slider)
    fireEvent.click(slider)
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Full Screen Comparison' }))
    const dialog = screen.getByRole('dialog')
    const modalSlider = within(dialog).getByRole('slider', { name: 'Compare before and after images' })
    expect(modalSlider).toHaveAttribute('aria-valuenow', '75')

    expect(within(dialog).getByRole('button', { name: 'Zoom In' })).toBeVisible()
    expect(within(dialog).getByRole('button', { name: 'Zoom Out' })).toBeVisible()
    expect(within(dialog).getByRole('button', { name: 'Reset Zoom' })).toBeVisible()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Zoom In' }))
    fireEvent.keyDown(modalSlider, { key: 'ArrowLeft' })
    expect(modalSlider).toHaveAttribute('aria-valuenow', '70')
    expect(slider).toHaveAttribute('aria-valuenow', '70')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset Zoom' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close Comparison' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows unavailable state when an image fails to load', async () => {
    render(<BeforeAfterBlock spec={localSpec} title="Header Diff" />)
    const img = await screen.findByAltText('Old UI')
    fireEvent.error(img)
    expect(await screen.findByText('Comparison Unavailable')).toBeVisible()
  })

  it('resolves remote project image paths through readProjectFile', async () => {
    const root = 'remote:node:/home/node/project'
    window.app.readProjectFile = vi.fn(async (_r, source) => ({
      path: source,
      content: toLocalFileUrl(`/Users/viewer/cache${source}`),
      language: 'image',
    }))

    render(
      <BeforeAfterBlock
        projectPath={root}
        spec={{
          before: { savedPath: '/home/node/before.png' },
          after: { savedPath: '/home/node/after.png' },
        }}
      />,
    )

    const beforeImg = await screen.findByAltText('Before')
    expect(beforeImg.getAttribute('src')).toContain('/Users/viewer/cache/home/node/before.png')
    expect(window.app.readProjectFile).toHaveBeenCalledWith(root, '/home/node/before.png')
    expect(window.app.readProjectFile).toHaveBeenCalledWith(root, '/home/node/after.png')
  })
})
