// @vitest-environment jsdom
import { StrictMode } from 'react'
import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReviewFileDiff } from '@superone/shared/review-types'
import { ReviewDiffCanvas } from './ReviewDiffCanvas'

vi.mock('@/components/coding/FilePreview', () => ({
  FilePreview: ({ filePath }: { filePath: string }) => (
    <div data-testid="mock-file-preview">{filePath}</div>
  ),
}))

const SAMPLE_FILE: ReviewFileDiff = {
  path: 'src/demo.ts',
  status: 'modified',
  additions: 1,
  deletions: 1,
  patch: [
    'diff --git a/src/demo.ts b/src/demo.ts',
    '--- a/src/demo.ts',
    '+++ b/src/demo.ts',
    '@@ -1,3 +1,3 @@',
    ' const a = 1',
    '-const b = 2',
    '+const b = 20',
    ' const c = 3',
  ].join('\n'),
  source: 'workspace-git',
}

const IMAGE_FILE: ReviewFileDiff = {
  path: 'assets/shot.png',
  status: 'modified',
  additions: 0,
  deletions: 0,
  isBinary: true,
  patch: '',
  source: 'workspace-git',
}

function mockOffscreenIntersectionObserver() {
  let callback: IntersectionObserverCallback | null = null
  const disconnect = vi.fn()
  class FakeIntersectionObserver {
    constructor(cb: IntersectionObserverCallback) {
      callback = cb
    }
    observe() {}
    unobserve() {}
    disconnect = disconnect
    takeRecords() { return [] }
    root = null
    rootMargin = ''
    thresholds = []
  }
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    top: 2000,
    bottom: 2400,
    left: 0,
    right: 600,
    width: 600,
    height: 400,
    x: 0,
    y: 2000,
    toJSON: () => ({}),
  })
  return {
    disconnect,
    emit(isIntersecting: boolean) {
      act(() => {
        callback?.(
          [{ isIntersecting } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        )
      })
    },
  }
}

describe('ReviewDiffCanvas', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('loads only expanded, visible patches and reuses earlier pages', async () => {
    const observer = mockOffscreenIntersectionObserver()
    const getReviewPatch = vi.fn(async (_detail, offset) => ({
      patch: SAMPLE_FILE.patch, next: offset === 0 ? 1500 : undefined,
    }))
    vi.stubGlobal('app', { getReviewPatch })
    const detail = { sessionId: 'paging', path: SAMPLE_FILE.path, revision: 'first' }
    const canvas = (collapsed: boolean) => (
      <ReviewDiffCanvas file={{ ...SAMPLE_FILE, patch: '', detail }} scope="turn" workspaceRoot="/repo"
        diffStyle="split" lspAllowed={false} lazyViewport collapsed={collapsed} />
    )
    const view = render(canvas(true))
    expect(getReviewPatch).not.toHaveBeenCalled()
    view.rerender(canvas(false))
    expect(getReviewPatch).not.toHaveBeenCalled()
    observer.emit(true)
    await waitFor(() => expect(view.container.querySelector('diffs-container')).not.toBeNull())
    const controls = () => view.container.querySelectorAll('button')
    fireEvent.click(controls()[controls().length - 1])
    await waitFor(() => expect(getReviewPatch).toHaveBeenCalledWith(detail, 1500))
    await waitFor(() => expect(view.container.querySelector('diffs-container')).not.toBeNull())
    fireEvent.click(controls()[controls().length - 2])
    await waitFor(() => expect(view.container.querySelector('diffs-container')).not.toBeNull())
    expect(getReviewPatch).toHaveBeenCalledTimes(2)
  })

  it('keeps a large video metadata-only until preview is requested', () => {
    const view = render(
      <ReviewDiffCanvas file={{ ...IMAGE_FILE, path: 'clip.mp4', size: 123 }} scope="session" workspaceRoot="/repo"
        diffStyle="split" lspAllowed={false} />,
    )
    expect(view.container.textContent).toContain('123 B')
    expect(view.queryByTestId('mock-file-preview')).toBeNull()
  })

  it('gives a long path the full filename and leaves the directory to shrink', () => {
    const path = 'apps/desktop/src/renderer/src/components/chat/model-selector/useSelectorProviders.test.tsx'
    const { container } = render(
      <ReviewDiffCanvas
        file={{ ...SAMPLE_FILE, path }}
        scope="workspace"
        workspaceRoot="/repo"
        diffStyle="unified"
        lspAllowed={false}
      />,
    )

    const chip = container.querySelector('[role="button"]')
    expect(chip?.getAttribute('title')).toBe(path)
    expect(chip?.textContent).not.toContain('…')
    expect(container.querySelector('[data-file-chip-dir]')?.textContent).toBe(
      'apps/desktop/src/renderer/src/components/chat/model-selector',
    )
    expect(container.querySelector('[data-file-chip-base]')?.textContent).toBe(
      '/useSelectorProviders.test.tsx',
    )
  })

  it('mounts and unmounts cleanly in StrictMode', () => {
    const { unmount, container } = render(
      <StrictMode>
        <ReviewDiffCanvas
          file={SAMPLE_FILE}
          scope="workspace"
          workspaceRoot="/repo"
          diffStyle="split"
          lspAllowed={false}
        />
      </StrictMode>,
    )
    expect(container.querySelector('diffs-container')).not.toBeNull()
    unmount()
  })

  it('keeps FileDiff mounted when lazyViewport element leaves the viewport', () => {
    const observer = mockOffscreenIntersectionObserver()

    const { container } = render(
      <ReviewDiffCanvas
        file={SAMPLE_FILE}
        scope="workspace"
        workspaceRoot="/repo"
        diffStyle="split"
        lazyViewport
        lspAllowed={false}
      />,
    )

    expect(container.querySelector('diffs-container')).not.toBeNull()

    observer.emit(true)
    expect(container.querySelector('diffs-container')).not.toBeNull()
    expect(observer.disconnect).toHaveBeenCalled()

    observer.emit(false)
    expect(container.querySelector('diffs-container')).not.toBeNull()
  })

  it('lazily mounts media preview once and keeps it mounted after leaving viewport', async () => {
    const observer = mockOffscreenIntersectionObserver()

    const { findByTestId, queryByTestId } = render(
      <ReviewDiffCanvas
        file={IMAGE_FILE}
        scope="workspace"
        workspaceRoot="/repo"
        diffStyle="split"
        lazyViewport
        lspAllowed={false}
      />,
    )

    expect(queryByTestId('mock-file-preview')).toBeNull()

    observer.emit(true)
    expect(await findByTestId('mock-file-preview')).not.toBeNull()
    expect(observer.disconnect).toHaveBeenCalled()

    observer.emit(false)
    expect(queryByTestId('mock-file-preview')).not.toBeNull()
  })
})
