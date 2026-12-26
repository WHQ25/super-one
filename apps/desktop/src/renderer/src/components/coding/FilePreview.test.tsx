/** @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app'
import { useSourceControlStore } from '@/stores/source-control'
import { FilePreview, imageActionPath } from './FilePreview'
import { prefetchFilePreview, resetFilePreviewSnapshots } from './use-file-preview-data'

vi.mock('./MarkdownEditor', () => ({
  MarkdownEditor: ({ readOnly, onDirtyChange, onContentChange, onSaveFailed }: {
    readOnly?: boolean
    onDirtyChange?: (dirty: boolean) => void
    onContentChange?: (text: string) => void
    onSaveFailed?: (error: string) => void
  }) => (
    <div data-testid="markdown-editor" data-readonly={readOnly ? 'true' : 'false'}>
      <button type="button" data-testid="md-edit" onClick={() => { onContentChange?.('# edited'); onDirtyChange?.(true) }} />
      <button type="button" data-testid="md-save-fail" onClick={() => onSaveFailed?.('EACCES: permission denied')} />
    </div>
  ),
}))
vi.mock('./CodeFileEditor', () => ({
  CodeFileEditor: ({ filePath, content, gitDiff, readOnly, onDirtyChange, onContentChange, onSaved, onSaveFailed }: {
    filePath: string
    content: string
    gitDiff: string
    readOnly?: boolean
    onDirtyChange?: (dirty: boolean) => void
    onContentChange?: (text: string) => void
    onSaved?: (text: string) => void
    onSaveFailed?: (error: string) => void
  }) => (
    <div
      data-testid="code-file-editor"
      data-filepath={filePath}
      data-content={content}
      data-has-diff={gitDiff ? 'true' : 'false'}
      data-readonly={readOnly ? 'true' : 'false'}
    >
      <button type="button" data-testid="code-edit" onClick={() => { onContentChange?.('draft'); onDirtyChange?.(true) }} />
      <button type="button" data-testid="code-save" onClick={() => onSaved?.('saved')} />
      <button type="button" data-testid="code-save-fail" onClick={() => onSaveFailed?.('EACCES: permission denied')} />
    </div>
  ),
}))
vi.mock('./LspStatusPill', () => ({
  LspStatusPill: () => <div data-testid="lsp-status-pill" />,
}))

interface FakeFile {
  language: string
  content: string
  diff: string
  readOnly?: boolean
}

function stubFile({ language, content, diff, readOnly }: FakeFile) {
  const w = globalThis.window as unknown as Record<string, unknown>
  w.app = {
    getGitDiffFile: () => Promise.resolve({ path: 'f', diff }),
    readProjectFile: () => Promise.resolve({ path: 'f', content, language, ...(readOnly ? { readOnly: true } : {}) }),
    onContentZoom: () => () => {},
    setUnsavedEditorBuffer: vi.fn(() => Promise.resolve()),
    saveFile: vi.fn(() => Promise.resolve({ ok: true })),
  }
}

function tabLabels(): string[] {
  return Array.from(document.querySelectorAll('[role="tab"]')).map((el) => el.textContent ?? '')
}

describe('FilePreview unified code editor mode', () => {
  beforeEach(() => {
    useAppStore.setState({ currentFolder: '/proj' })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps a remote target file bound to its own root while the foreground project changes', async () => {
    stubFile({ language: 'typescript', content: 'remote', diff: '' })
    const read = vi.spyOn(window.app, 'readProjectFile')
    render(<FilePreview filePath="report.ts" fileRoot="remote:node:/worktree" />)
    await waitFor(() => expect(read).toHaveBeenCalledWith('remote:node:/worktree', 'report.ts'))
    useAppStore.setState({ currentFolder: '/other-project' })
    expect(read.mock.calls.every(([root]) => root === 'remote:node:/worktree')).toBe(true)
  })

  it('opens clean code files directly in the unified editor with no tab strip', async () => {
    stubFile({ language: 'typescript', content: 'const a = 1', diff: '' })
    render(<FilePreview filePath="src/app.ts" />)
    const editor = await screen.findByTestId('code-file-editor')
    expect(editor).toHaveAttribute('data-has-diff', 'false')
    expect(tabLabels()).toEqual([])
  })

  it('opens dirty code files directly in the unified editor with gitDiff and no Changes/Editor tabs', async () => {
    stubFile({ language: 'typescript', content: 'const a = 2', diff: '@@ -1 +1 @@\n-const a = 1\n+const a = 2' })
    render(<FilePreview filePath="src/app.ts" />)
    const editor = await screen.findByTestId('code-file-editor')
    expect(editor).toHaveAttribute('data-has-diff', 'true')
    expect(tabLabels()).toEqual([])
  })

  it('shows Preview + File for markdown (clean or dirty), defaulting to Preview without Changes tab', async () => {
    stubFile({ language: 'markdown', content: '# v2', diff: '@@ -1 +1 @@\n-# v1\n+# v2' })
    render(<FilePreview filePath="docs/readme.md" />)
    await waitFor(() => expect(screen.getByTestId('markdown-editor')).toBeInTheDocument())
    expect(tabLabels()).toEqual(['Preview', 'File'])
    expect(screen.getByRole('tab', { name: 'Preview' })).toHaveAttribute('data-state', 'active')
    expect(screen.getByRole('tab', { name: 'File' })).toHaveAttribute('data-state', 'inactive')
  })

  it('renders markdown preview immediately without waiting for git diff', async () => {
    const w = globalThis.window as unknown as Record<string, unknown>
    w.app = {
      getGitDiffFile: () => new Promise(() => {}),
      readProjectFile: () => Promise.resolve({ path: 'CHANGELOG.md', content: '# Changelog', language: 'markdown' }),
      onContentZoom: () => () => {},
      setUnsavedEditorBuffer: vi.fn(() => Promise.resolve()),
      saveFile: vi.fn(() => Promise.resolve({ ok: true })),
    }
    render(<FilePreview filePath="CHANGELOG.md" />)
    await waitFor(() => expect(screen.getByTestId('markdown-editor')).toBeInTheDocument())
  })

  it('shows Preview + File for a notebook, defaulting to rendered cells', async () => {
    const notebook = JSON.stringify({
      nbformat: 4,
      metadata: { language_info: { name: 'python' } },
      cells: [
        { cell_type: 'markdown', source: '# Analysis\n' },
        {
          cell_type: 'code',
          execution_count: 1,
          source: 'print("hi")',
          outputs: [{ output_type: 'stream', name: 'stdout', text: 'hi\n' }],
        },
      ],
    })
    stubFile({ language: 'json', content: notebook, diff: '@@ -1 +1 @@\n-old\n+new' })
    render(<FilePreview filePath="notebooks/analysis.ipynb" />)
    await waitFor(() => expect(screen.getByText('In [1]:')).toBeInTheDocument())
    expect(tabLabels()).toEqual(['Preview', 'File'])
    expect(screen.getByRole('tab', { name: 'Preview' })).toHaveAttribute('data-state', 'active')
    expect(screen.getByText('hi')).toBeInTheDocument()
  })

  it('falls back to a hint instead of blank output when a .ipynb is not parseable', async () => {
    stubFile({ language: 'json', content: '{ broken', diff: '' })
    render(<FilePreview filePath="notebooks/broken.ipynb" />)
    await waitFor(() => expect(screen.getByText(/Not a valid notebook/)).toBeInTheDocument())
    expect(tabLabels()).toEqual(['Preview', 'File'])
  })

  it('opens HTML directly in the unified code editor without tabs', async () => {
    stubFile({ language: 'html', content: '<html><body>hi</body></html>', diff: '' })
    render(<FilePreview filePath="index.html" />)
    await waitFor(() => expect(screen.getByTestId('code-file-editor')).toBeInTheDocument())
    expect(tabLabels()).toEqual([])
  })

  it('shows a read-only badge to the right of LspStatusPill and passes readOnly to CodeFileEditor', async () => {
    stubFile({ language: 'typescript', content: 'export const frozen = true\n', diff: '', readOnly: true })
    render(<FilePreview filePath="snapshot/config.ts" />)
    const editor = await screen.findByTestId('code-file-editor')
    expect(editor).toHaveAttribute('data-readonly', 'true')
    const badge = screen.getByTestId('file-preview-readonly-badge')
    const lsp = screen.getByTestId('lsp-status-pill')
    expect(badge).toHaveTextContent('Read Only')
    expect(Boolean(lsp.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
  })

  it('preserves unsaved draft and ACP buffer when a delayed refresh marks the file read-only, and refreshes on permission failure', async () => {
    let resolveRefresh!: (val: { path: string; content: string; language: string; readOnly?: boolean }) => void
    const readProjectFile = vi.fn()
      .mockResolvedValueOnce({ path: 'src/a.ts', content: 'v1', language: 'typescript' })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve }))
      .mockResolvedValueOnce({ path: 'src/a.ts', content: 'v1', language: 'typescript', readOnly: true })
    const setUnsavedEditorBuffer = vi.fn(() => Promise.resolve())
    let fileListener: (() => void) | undefined
    const w = globalThis.window as unknown as Record<string, unknown>
    w.app = {
      getGitDiffFile: () => Promise.resolve({ path: 'src/a.ts', diff: '' }),
      readProjectFile,
      onContentZoom: () => () => {},
      onFileChangeEvent: (cb: () => void) => { fileListener = cb; return () => {} },
      setUnsavedEditorBuffer,
      saveFile: vi.fn(() => Promise.resolve({ ok: true })),
    }

    vi.useFakeTimers()
    try {
      render(<FilePreview filePath="src/a.ts" />)
      await act(async () => { await Promise.resolve() })
      expect(screen.getByTestId('code-file-editor')).toHaveAttribute('data-content', 'v1')

      fireEvent.click(screen.getByTestId('code-edit'))
      expect(setUnsavedEditorBuffer).toHaveBeenCalledWith('/proj/src/a.ts', 'draft')

      act(() => {
        fileListener?.()
        vi.advanceTimersByTime(350)
      })
      expect(readProjectFile).toHaveBeenCalledTimes(2)

      await act(async () => {
        resolveRefresh({ path: 'src/a.ts', content: 'v1', language: 'typescript', readOnly: true })
        await Promise.resolve()
      })
      expect(screen.getByTestId('code-file-editor')).toHaveAttribute('data-readonly', 'true')
      expect(screen.getByTestId('code-file-editor')).toHaveAttribute('data-content', 'draft')
      expect(screen.getByTitle('Unsaved changes (Read Only)')).toBeInTheDocument()
      expect(setUnsavedEditorBuffer).not.toHaveBeenLastCalledWith('/proj/src/a.ts', null)

      fireEvent.click(screen.getByTestId('code-save-fail'))
      await act(async () => { await Promise.resolve() })
      expect(readProjectFile).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears stale saved draft when a clean refresh replaces the file with a read-only snapshot', async () => {
    const readProjectFile = vi.fn()
      .mockResolvedValueOnce({ path: 'src/a.ts', content: 'v1', language: 'typescript' })
      .mockResolvedValueOnce({ path: 'src/a.ts', content: 'v2-snapshot', language: 'typescript', readOnly: true })
    const w = globalThis.window as unknown as Record<string, unknown>
    w.app = {
      getGitDiffFile: () => Promise.resolve({ path: 'src/a.ts', diff: '' }),
      readProjectFile,
      onContentZoom: () => () => {},
      setUnsavedEditorBuffer: vi.fn(() => Promise.resolve()),
      saveFile: vi.fn(() => Promise.resolve({ ok: true })),
    }
    render(<FilePreview filePath="src/a.ts" />)
    await screen.findByTestId('code-file-editor')
    fireEvent.click(screen.getByTestId('code-save'))
    await waitFor(() => {
      expect(screen.getByTestId('code-file-editor')).toHaveAttribute('data-content', 'v2-snapshot')
      expect(screen.getByTestId('code-file-editor')).toHaveAttribute('data-readonly', 'true')
    })
  })

  it('hides the read-only badge and keeps writable files editable', async () => {
    stubFile({ language: 'typescript', content: 'export const mutable = true\n', diff: '' })
    render(<FilePreview filePath="src/config.ts" />)
    const editor = await screen.findByTestId('code-file-editor')
    expect(editor).toHaveAttribute('data-readonly', 'false')
    expect(screen.queryByTestId('file-preview-readonly-badge')).toBeNull()
  })

  it('shows a read-only badge and passes readOnly to MarkdownEditor for read-only markdown', async () => {
    stubFile({ language: 'markdown', content: '# Snapshot\n', diff: '', readOnly: true })
    render(<FilePreview filePath="snapshot/guide.md" />)
    const editor = await screen.findByTestId('markdown-editor')
    expect(editor).toHaveAttribute('data-readonly', 'true')
    expect(screen.getByTestId('file-preview-readonly-badge')).toHaveTextContent('Read Only')
  })
})

describe('FilePreview read failures', () => {
  beforeEach(() => {
    useAppStore.setState({ currentFolder: '/proj' })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('previews a docx instead of treating the zip as an unreadable binary', async () => {
    stubFile({ language: 'office', content: '', diff: '' })
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('nope'))
    render(<FilePreview filePath="docs/quarterly.docx" />)
    await waitFor(() => expect(screen.getByText('This document could not be opened.')).toBeInTheDocument())
    expect(screen.queryByText('Binary file — preview not supported')).not.toBeInTheDocument()
    expect(screen.queryByTestId('code-file-editor')).not.toBeInTheDocument()
  })

  it('shows the error and hides tabs instead of rendering a blank editor', async () => {
    const w = globalThis.window as unknown as Record<string, unknown>
    w.app = {
      getGitDiffFile: () => Promise.resolve({ path: 'f', diff: '' }),
      readProjectFile: () => Promise.resolve({ path: 'f', content: '', language: 'text', error: 'ENOENT: no such file' }),
      onContentZoom: () => () => {},
      setUnsavedEditorBuffer: vi.fn(() => Promise.resolve()),
      saveFile: vi.fn(() => Promise.resolve({ ok: true })),
    }
    render(<FilePreview filePath="docs/readme.md" />)
    await waitFor(() => expect(screen.getByText('Could not read this file')).toBeInTheDocument())
    expect(screen.getByText('ENOENT: no such file')).toBeInTheDocument()
    expect(screen.queryByTestId('markdown-editor')).not.toBeInTheDocument()
    expect(tabLabels()).toEqual([])
  })

  it('re-reads on Retry and derives the markdown default tab from the fresh read', async () => {
    const readProjectFile = vi.fn()
      .mockResolvedValueOnce({ path: 'f', content: '', language: 'text', error: 'remote node unreachable' })
      .mockResolvedValue({ path: 'f', content: '# hi', language: 'markdown' })
    const w = globalThis.window as unknown as Record<string, unknown>
    w.app = {
      getGitDiffFile: () => Promise.resolve({ path: 'f', diff: '' }),
      readProjectFile,
      onContentZoom: () => () => {},
      setUnsavedEditorBuffer: vi.fn(() => Promise.resolve()),
      saveFile: vi.fn(() => Promise.resolve({ ok: true })),
    }
    render(<FilePreview filePath="docs/readme.md" />)
    await waitFor(() => expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: /Retry/ }))

    await waitFor(() => expect(screen.getByTestId('markdown-editor')).toBeInTheDocument())
    expect(readProjectFile).toHaveBeenCalledTimes(2)
    expect(tabLabels()).toEqual(['Preview', 'File'])
    expect(screen.getByRole('tab', { name: 'Preview' })).toHaveAttribute('data-state', 'active')
  })
})

describe('FilePreview image menu', () => {
  beforeEach(() => {
    useAppStore.setState({ currentFolder: '/proj', liquidGlass: false })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('offers the image menu on a picture and saves a copy of the file', async () => {
    stubFile({ language: 'image', content: '', diff: '' })
    const saveFileAs = vi.fn().mockResolvedValue({ ok: true, savedPath: '/tmp/shot.png' })
    Object.assign(window.app, { saveFileAs, clipboardWriteImage: vi.fn(), revealFile: vi.fn() })
    render(<FilePreview filePath="shots/shot.png" />)

    fireEvent.contextMenu(await screen.findByRole('img', { name: 'shot.png' }))
    expect(screen.getByRole('menuitem', { name: 'Copy Image' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Add to Chat' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Open Folder' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Save As' }))
    await waitFor(() => expect(saveFileAs).toHaveBeenCalledWith('/proj/shots/shot.png', 'shot.png', '/proj'))
  })

  it('saves a remote image from its session-zone mirror, not from inlined bytes', () => {
    expect(imageActionPath('remote:node:/worktree/shots/shot.png', 'local-file:///tmp/mirror/shot.png', true)).toBe('/tmp/mirror/shot.png')
    expect(imageActionPath('/proj/shots/shot.png', '', false)).toBe('/proj/shots/shot.png')
    expect(imageActionPath('remote:node:/worktree/shots/shot.png', 'data:image/png;base64,aW1n', true)).toBeNull()
  })

  it('has no image menu when a remote picture was inlined and has no local file', async () => {
    stubFile({ language: 'image', content: 'data:image/png;base64,aW1n', diff: '' })
    render(<FilePreview filePath="shots/shot.png" fileRoot="remote:node:/worktree" />)

    fireEvent.contextMenu(await screen.findByRole('img', { name: 'shot.png' }))
    expect(screen.queryByRole('menuitem', { name: 'Save As' })).toBeNull()
  })

  it('offers the image menu on an svg preview', async () => {
    stubFile({ language: 'svg', content: '<svg xmlns="http://www.w3.org/2000/svg"/>', diff: '' })
    render(<FilePreview filePath="mark.svg" />)

    fireEvent.contextMenu(await screen.findByRole('img', { name: 'mark.svg' }))
    expect(screen.getByRole('menuitem', { name: 'Save As' })).toBeInTheDocument()
  })
})

describe('FilePreview media controls', () => {
  beforeEach(() => {
    useAppStore.setState({ currentFolder: '/proj' })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }))
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(['video', 'audio'] as const)('plays and seeks %s with the shared controls', async (kind) => {
    const filePath = kind === 'video' ? 'media/demo.mp4' : 'media/demo.mp3'
    const src = `data:${kind}/${kind === 'video' ? 'mp4' : 'mpeg'};base64,AAAA`
    stubFile({ language: kind, content: src, diff: '' })
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    const { container } = render(<FilePreview filePath={filePath} />)
    const button = await screen.findByRole('button', { name: 'Play' })
    const media = container.querySelector(kind)!
    expect(media).toHaveAttribute('src', src)
    expect(media).not.toHaveAttribute('controls')
    if (kind === 'audio') expect(screen.getByTitle('demo.mp3')).toHaveTextContent('demo.mp3')

    fireEvent.click(button)
    expect(play).toHaveBeenCalledOnce()
    Object.defineProperty(media, 'duration', { value: 120, configurable: true })
    fireEvent.loadedMetadata(media)
    fireEvent.change(screen.getByRole('slider', { name: 'Seek' }), { target: { value: '45' } })
    expect(media.currentTime).toBe(45)
  })
})

describe('FilePreview opened from the file tree', () => {
  beforeEach(() => {
    useAppStore.setState({ currentFolder: '/proj' })
    useSourceControlStore.setState({ selectedFile: null, scrollToLine: null })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reads the file and its diff once when selection and preview open together', async () => {
    stubFile({ language: 'typescript', content: 'const a = 1', diff: '' })
    const read = vi.spyOn(window.app, 'readProjectFile')
    const diff = vi.spyOn(window.app, 'getGitDiffFile')
    useSourceControlStore.getState().selectFile('src/app.ts')
    render(<FilePreview filePath="src/app.ts" />)
    await screen.findByTestId('code-file-editor')
    expect(read).toHaveBeenCalledTimes(1)
    expect(diff).toHaveBeenCalledTimes(1)
    expect(useSourceControlStore.getState().selectedFile).toBe('src/app.ts')
  })
})

describe('FilePreview remote reopen', () => {
  const root = 'remote:node:/work/app'
  type Read = { path: string; content: string; language: string }

  /** Replace the read with one the test answers by hand. */
  function holdRead() {
    let answer!: (read: Read) => void
    const readProjectFile = vi.fn(() => new Promise<Read>((resolve) => { answer = resolve }))
    ;(window.app as unknown as { readProjectFile: unknown }).readProjectFile = readProjectFile
    return { readProjectFile, answer: (read: Read) => act(async () => answer(read)) }
  }

  beforeEach(() => {
    resetFilePreviewSnapshots()
    useAppStore.setState({ currentFolder: '/proj' })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('paints a reopened remote file from memory and keeps it inert until the node answers again', async () => {
    stubFile({ language: 'markdown', content: '# doc', diff: '' })
    const first = render(<FilePreview filePath="README.md" fileRoot={root} />)
    await screen.findByTestId('markdown-editor')
    first.unmount()

    const node = holdRead()
    render(<FilePreview filePath="README.md" fileRoot={root} />)
    const editor = await screen.findByTestId('markdown-editor')
    expect(tabLabels()).toEqual(['Preview', 'File'])
    expect(node.readProjectFile).toHaveBeenCalledTimes(1)
    expect(editor.closest('[inert]')).not.toBeNull()

    await node.answer({ path: 'README.md', content: '# doc, edited on the node', language: 'markdown' })
    expect(screen.getByTestId('markdown-editor').closest('[inert]')).toBeNull()
  })

  it('reads a local file again instead of remembering it', async () => {
    stubFile({ language: 'typescript', content: 'const a = 1', diff: '' })
    const first = render(<FilePreview filePath="src/app.ts" fileRoot="/proj" />)
    await screen.findByTestId('code-file-editor')
    first.unmount()

    holdRead()
    render(<FilePreview filePath="src/app.ts" fileRoot="/proj" />)
    await act(async () => {})
    expect(screen.queryByTestId('code-file-editor')).toBeNull()
  })

  it('lets the open that follows a hover join the read the hover started', async () => {
    stubFile({ language: 'typescript', content: '', diff: '' })
    const node = holdRead()
    prefetchFilePreview(root, 'src/app.ts')
    prefetchFilePreview(root, 'src/app.ts')
    render(<FilePreview filePath="src/app.ts" fileRoot={root} />)
    await act(async () => {})
    expect(node.readProjectFile).toHaveBeenCalledTimes(1)

    await node.answer({ path: 'src/app.ts', content: 'const a = 1', language: 'typescript' })
    expect(await screen.findByTestId('code-file-editor')).toBeInTheDocument()
  })

  it('reads ahead neither media nor local files', () => {
    const node = holdRead()
    prefetchFilePreview(root, 'media/run.mp4')
    prefetchFilePreview('/proj', 'src/app.ts')
    expect(node.readProjectFile).not.toHaveBeenCalled()
  })
})
