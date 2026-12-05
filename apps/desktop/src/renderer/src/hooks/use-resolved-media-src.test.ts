/** @vitest-environment jsdom */
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useResolvedMediaSrc } from './use-resolved-media-src'

describe('useResolvedMediaSrc preview grants', () => {
  const original = window.app.grantPreviewMedia
  afterEach(() => { window.app.grantPreviewMedia = original })

  it('reloads a local file under a new URL once its grant is new', async () => {
    window.app.grantPreviewMedia = vi.fn(async () => true)
    const { result } = renderHook(() => useResolvedMediaSrc('local-file:///elsewhere/worktree/shot.png'))
    const first = result.current.displaySrc
    expect(first).toContain('/elsewhere/worktree/shot.png')
    await waitFor(() => expect(result.current.displaySrc).toBe(`${first}?granted`))
    expect(window.app.grantPreviewMedia).toHaveBeenCalledWith('/elsewhere/worktree/shot.png')
  })

  it('keeps the URL when the file was already streamable', async () => {
    window.app.grantPreviewMedia = vi.fn(async () => false)
    const { result } = renderHook(() => useResolvedMediaSrc('local-file:///project/in-root.png'))
    const first = result.current.displaySrc
    await waitFor(() => expect(window.app.grantPreviewMedia).toHaveBeenCalledTimes(1))
    expect(result.current.displaySrc).toBe(first)
  })
})
