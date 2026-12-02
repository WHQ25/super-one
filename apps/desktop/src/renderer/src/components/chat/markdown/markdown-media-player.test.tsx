/** @vitest-environment jsdom */

import type { ReactElement } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app'
import { chatInputAPI } from '../composer/chat-input-api'
import { MarkdownVideoPlayer, videoSelectionMarkdown } from './markdown-media-player'

const CLIP = '/proj/clips/demo.mp4'

beforeEach(() => {
  useAppStore.setState({ currentFolder: '/proj', liquidGlass: false, _worktrees: {} })
  chatInputAPI.insertMention = vi.fn()
  chatInputAPI.addImageFromBase64 = vi.fn()
})

function videoOf(ui: ReactElement): HTMLVideoElement {
  const { container } = render(ui)
  const video = container.querySelector('video')
  if (!video) throw new Error('missing video')
  return video
}

describe('videoSelectionMarkdown', () => {
  it('brackets a path that would break the destination', () => {
    expect(videoSelectionMarkdown('walk through', '/clips/demo clip.mp4')).toBe('![walk through](</clips/demo clip.mp4>)')
    expect(videoSelectionMarkdown('walkthrough', CLIP)).toBe(`![walkthrough](${CLIP})`)
  })
})

describe('markdown video player', () => {
  it('saves, reveals, mentions, and copies the local file', async () => {
    const saveFileAs = vi.fn<Window['app']['saveFileAs']>().mockResolvedValue({ ok: true, savedPath: '/out/demo.mp4' })
    const revealFile = vi.fn()
    const clipboardWrite = vi.fn().mockResolvedValue(undefined)
    Object.assign(window.app, { saveFileAs, revealFile, clipboardWrite })
    const video = videoOf(
      <MarkdownVideoPlayer src="http://127.0.0.1/demo.mp4" filePath={CLIP} copyText={videoSelectionMarkdown('walkthrough', CLIP)} />,
    )

    fireEvent.contextMenu(video)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Save As' }))
    await waitFor(() => expect(saveFileAs).toHaveBeenCalledWith(CLIP, 'demo.mp4', '/proj'))

    fireEvent.contextMenu(video)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open Folder' }))
    expect(revealFile).toHaveBeenCalledWith(CLIP)

    fireEvent.contextMenu(video)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add to Chat' }))
    expect(chatInputAPI.insertMention).toHaveBeenCalledWith('file', 'clips/demo.mp4', 'demo.mp4')

    fireEvent.contextMenu(video)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Path' }))
    await waitFor(() => expect(clipboardWrite).toHaveBeenCalledWith(CLIP))

    const root = video.closest('[data-slot="markdown-video"]')
    expect(root?.getAttribute('data-copy-text')).toBe(`![walkthrough](${CLIP})`)
    expect(root?.querySelector('[data-media-player-chrome]')).not.toBeNull()
  })

  it('leaves a stream with no local file menu-less', () => {
    const video = videoOf(<MarkdownVideoPlayer src="https://example.com/clip.mp4" />)
    fireEvent.contextMenu(video)
    expect(screen.queryByRole('menuitem', { name: 'Save As' })).toBeNull()
    expect(video.closest('[data-slot="markdown-video"]')?.hasAttribute('data-copy-text')).toBe(false)
  })

  it('exposes a vertical video volume range and keeps the mute button working', () => {
    const video = videoOf(<MarkdownVideoPlayer src="http://127.0.0.1/demo.mp4" />)
    const volume = screen.getByRole('slider', { name: 'Volume' })
    expect(volume).toHaveAttribute('aria-orientation', 'vertical')
    fireEvent.change(volume, { target: { value: '0.35' } })
    expect(video.volume).toBe(0.35)
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    expect(video.muted).toBe(true)
  })

  it('drags the file out and does not treat the drag release as play', () => {
    const startDrag = vi.fn()
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    Object.assign(window.app, { startDrag })
    const video = videoOf(<MarkdownVideoPlayer src="http://127.0.0.1/demo.mp4" filePath={CLIP} />)

    fireEvent.dragStart(video)
    expect(startDrag).toHaveBeenCalledWith([CLIP])
    document.dispatchEvent(new MouseEvent('mouseup'))
    fireEvent.click(video)
    expect(play).not.toHaveBeenCalled()
  })

  it('captures the current frame image and injects frame metadata into the image note', async () => {
    const drawImage = vi.fn()
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D)
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,ZnJhbWU=')
    const getVideoFrameInfo = vi.fn().mockResolvedValue({ frameNumber: 371, totalFrames: 1950, fps: 30 })
    Object.assign(window.app, { getVideoFrameInfo })

    try {
      const video = videoOf(<MarkdownVideoPlayer src="http://127.0.0.1/demo.mp4" filePath={CLIP} />)
      Object.defineProperty(video, 'videoWidth', { value: 1920, configurable: true })
      Object.defineProperty(video, 'videoHeight', { value: 1080, configurable: true })
      Object.defineProperty(video, 'currentTime', { value: 12.34, configurable: true })
      Object.defineProperty(video, 'duration', { value: 65, configurable: true })

      fireEvent.contextMenu(video)
      fireEvent.click(screen.getByRole('menuitem', { name: 'Add Frame to Chat' }))

      await waitFor(() => {
        expect(chatInputAPI.addImageFromBase64).toHaveBeenCalledWith(
          'ZnJhbWU=',
          'image/png',
          'demo-frame-12.34s.png',
          'Video frame: clips/demo.mp4 @ 0:12.34 / 1:05.00, frame 371/1950, 30fps, 1920×1080',
        )
      })
      expect(getVideoFrameInfo).toHaveBeenCalledWith(CLIP, 12.34)
      expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 1920, 1080)
    } finally {
      getContext.mockRestore()
      toDataURL.mockRestore()
    }
  })

  it('skips adding frame when video metadata is not loaded', async () => {
    const video = videoOf(<MarkdownVideoPlayer src="http://127.0.0.1/demo.mp4" filePath={CLIP} />)
    fireEvent.contextMenu(video)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add Frame to Chat' }))

    await waitFor(() => {
      expect(chatInputAPI.addImageFromBase64).not.toHaveBeenCalled()
    })
  })

  it('pauses playback when opening the context menu', () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    try {
      const video = videoOf(<MarkdownVideoPlayer src="http://127.0.0.1/demo.mp4" filePath={CLIP} />)
      Object.defineProperty(video, 'paused', { value: false, configurable: true })
      Object.defineProperty(video, 'ended', { value: false, configurable: true })

      fireEvent.contextMenu(video)
      expect(pause).toHaveBeenCalledTimes(1)
    } finally {
      pause.mockRestore()
    }
  })
})
