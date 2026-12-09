/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { chatInputAPI } from '../composer/chat-input-api'
import { ImageLightbox } from '../image-lightbox'
import { ImageAIEditorHost } from './ImageAIEditorHost'
import { closeImageAIEditor, getImageAIEditorRequest, openImageAIEditor } from './image-ai-editor-host'

// The editor carries the image composer; its first, uncached transform outlasts a test's timeout.
beforeAll(() => import('./ImageAIEditor'), 180_000)
afterEach(() => closeImageAIEditor())

describe('AI editor host', () => {
  it('stays out of the page until a picture is opened, then loads the editor for it', async () => {
    render(<ImageAIEditorHost />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    act(() => openImageAIEditor({ path: '/tmp/street.png' }))
    expect(await screen.findByTestId('image-ai-editor', {}, { timeout: 20000 })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Edit with AI' })).toBeInTheDocument()
    // The editor's prompt is the image composer's; nothing is marked or typed, so it cannot run yet.
    expect(screen.getByRole('textbox', { name: 'Prompt' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Generate' })).toBeDisabled()
  })

  it('closes from the toolbar and on Escape', async () => {
    render(<ImageAIEditorHost />)
    act(() => openImageAIEditor({ path: '/tmp/street.png' }))
    fireEvent.click(await screen.findByTestId('ai-editor-close', {}, { timeout: 20000 }))
    expect(getImageAIEditorRequest()).toBeNull()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    act(() => openImageAIEditor({ path: '/tmp/street.png' }))
    await screen.findByTestId('image-ai-editor', {}, { timeout: 20000 })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(getImageAIEditorRequest()).toBeNull()
  })

  it('takes over from the viewer it was opened from, and keeps its keys to itself', async () => {
    const addImageFromPath = vi.fn()
    Object.assign(chatInputAPI, { addImageFromPath })
    const onOpenChange = vi.fn()
    render(
      <>
        <ImageLightbox src="local-file:///tmp/street.png" alt="street" filePath="/tmp/street.png" open onOpenChange={onOpenChange} />
        <ImageAIEditorHost />
      </>,
    )
    // On its own, the viewer adds the picture to the chat on ⌘↵.
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(addImageFromPath).toHaveBeenCalledTimes(1)
    onOpenChange.mockClear()

    act(() => openImageAIEditor({ path: '/tmp/street.png' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    await screen.findByTestId('image-ai-editor', {}, { timeout: 20000 })
    // Even a viewer that stayed open does not see the editor's keys.
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(addImageFromPath).toHaveBeenCalledTimes(1)
    chatInputAPI.addImageFromPath = null
  })
})
