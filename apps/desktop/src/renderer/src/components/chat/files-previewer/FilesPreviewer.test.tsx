/** @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeWidgetPayload, PreviewerFile } from '@superone/shared/generative-ui/native-widgets'
import { useAppStore } from '@/stores/app'
import { SessionScopeProvider } from '@/stores/chat-store/session-scope'
import { FilesPreviewer } from './FilesPreviewer'
import { previewerImageMenuPath } from './PreviewerStage'

vi.mock('@/components/coding/ModelPreview', () => ({
  ModelPreview: (props: {
    name: string
    interactive?: boolean
    initialViewState?: { cameraPosition: [number, number, number]; target: [number, number, number] } | null
    onViewStateChange?: (state: { cameraPosition: [number, number, number]; target: [number, number, number] }) => void
  }) => (
    <button
      type="button"
      data-testid={props.interactive ? 'model-fullscreen' : 'model-card'}
      data-state={JSON.stringify(props.initialViewState ?? null)}
      onClick={() => props.onViewStateChange?.({ cameraPosition: [1, 2, 3], target: [4, 5, 6] })}
    >
      {props.name}
    </button>
  ),
}))

/**
 * The card is a stage, not a workspace: arrows and dots move between files,
 * every click on the stage opens the fullscreen, and nothing inside a slide
 * can act on its own. `window.app` is the only boundary mocked.
 */
const ROOT = '/repo'
const image: PreviewerFile = { path: 'docs/diagram.png', absolutePath: '/repo/docs/diagram.png', name: 'diagram.png', kind: 'image', size: 10, note: 'Three layers' }
const text: PreviewerFile = { path: 'src/a.ts', absolutePath: '/repo/src/a.ts', name: 'a.ts', kind: 'text', size: 20, note: 'Entry point' }
const missing: PreviewerFile = { path: 'gone.md', absolutePath: '/repo/gone.md', name: 'gone.md', kind: 'missing', note: 'Not yet written' }
const clip: PreviewerFile = { path: 'demo.mp4', absolutePath: '/repo/demo.mp4', name: 'demo.mp4', kind: 'video', size: 30 }
const audio: PreviewerFile = { path: 'memo.mp3', absolutePath: '/repo/memo.mp3', name: 'memo.mp3', kind: 'audio', size: 30 }
const model: PreviewerFile = { path: 'asset.glb', absolutePath: '/repo/asset.glb', name: 'asset.glb', kind: 'model', size: 40 }

function payload(files: PreviewerFile[]): NativeWidgetPayload {
  return { kind: 'native', nativeType: 'files-previewer', title: 't', root: ROOT, files }
}

const readProjectFile = vi.fn()
const statPreviewFile = vi.fn()

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }))
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  readProjectFile.mockReset().mockImplementation((_root: string, path: string) =>
    Promise.resolve({ path, content: `// contents of ${path}\n`, language: 'typescript' }))
  statPreviewFile.mockReset()
  Object.assign(window.app, { readProjectFile, statPreviewFile })
})

afterEach(() => vi.restoreAllMocks())

const card = () => screen.getByTestId('files-previewer')
const stage = () => screen.getByTestId('previewer-stage')

describe('previewer image menu path', () => {
  it('uses a local file or its mirror, and skips inlined node bytes', () => {
    expect(previewerImageMenuPath(ROOT, image, 'local-file:///repo/docs/diagram.png')).toBe('/repo/docs/diagram.png')
    const nodeFile = { ...image, absolutePath: '/home/node/proj/shot.png', name: 'shot.png' }
    expect(previewerImageMenuPath('remote:conn:/home/node/proj', nodeFile, 'local-file:///tmp/mirror/shot.png')).toBe('/tmp/mirror/shot.png')
    expect(previewerImageMenuPath('remote:conn:/home/node/proj', nodeFile, 'data:image/png;base64,aW1n')).toBeNull()
  })
})

describe('files previewer card — remote sessions', () => {
  const REMOTE_ROOT = 'remote:conn-1:/home/node/proj'
  const nodeShot: PreviewerFile = {
    path: '/home/node/.superone/node/sync/s1/browser/shot.png',
    absolutePath: '/home/node/.superone/node/sync/s1/browser/shot.png',
    name: 'shot.png',
    kind: 'image',
    size: 12,
    note: 'the result',
  }

  it('loads a node media file through readProjectFile as a data URI instead of a file path', async () => {
    // The main process serves the mirror/artifact bytes back as a data: URI.
    readProjectFile.mockResolvedValue({
      path: nodeShot.absolutePath,
      content: 'data:image/png;base64,aW1n',
      language: 'image',
    })
    render(<FilesPreviewer payload={{ kind: 'native', nativeType: 'files-previewer', title: 't', root: REMOTE_ROOT, files: [nodeShot] }} />)
    const img = await screen.findByAltText('shot.png')
    expect(img).toHaveAttribute('src', 'data:image/png;base64,aW1n')
    // It went through readProjectFile with the remote root, never a bare file:// URL.
    expect(readProjectFile).toHaveBeenCalledWith(REMOTE_ROOT, nodeShot.absolutePath)
    fireEvent.contextMenu(img)
    expect(screen.queryByRole('menuitem', { name: 'Save As' })).toBeNull()
    const startDrag = vi.fn()
    Object.assign(window.app, { startDrag })
    fireEvent.dragStart(img)
    expect(startDrag).not.toHaveBeenCalled()
  })

  it('loads a desktop-node file through the pane remote key when the payload root is a host path', async () => {
    const shot: PreviewerFile = {
      path: '/home/node/proj/shot.png',
      absolutePath: '/home/node/proj/shot.png',
      name: 'shot.png',
      kind: 'image',
      size: 12,
      note: 'on the node',
    }
    readProjectFile.mockResolvedValue({
      path: shot.absolutePath,
      content: 'data:image/png;base64,aW1n',
      language: 'image',
    })
    render(
      <SessionScopeProvider value={{ projectPath: REMOTE_ROOT, sessionId: 's1' }}>
        <FilesPreviewer payload={{ kind: 'native', nativeType: 'files-previewer', title: 't', root: '/home/node/proj', files: [shot] }} />
      </SessionScopeProvider>,
    )
    const img = await screen.findByAltText('shot.png')
    expect(img).toHaveAttribute('src', 'data:image/png;base64,aW1n')
    expect(readProjectFile).toHaveBeenCalledWith(REMOTE_ROOT, 'shot.png')
  })
})

describe('files previewer card', () => {
  it('shows the first file with its note, counter and kind, and only reads the slide it shows', async () => {
    render(<FilesPreviewer payload={payload([image, text, missing])} />)
    expect(screen.getByTestId('previewer-counter').textContent).toBe('1 / 3')
    expect(screen.getByTestId('previewer-note').textContent).toBe('Three layers')
    expect(stage().querySelector('img')?.getAttribute('src')).toContain('diagram.png')
    // An image is a URL, not a read; the text slide is not current, so nothing was read yet.
    expect(readProjectFile).not.toHaveBeenCalled()
  })

  it('moves with the arrows and dots and reads the text slide once it is current', async () => {
    render(<FilesPreviewer payload={payload([image, text, missing])} />)
    fireEvent.click(screen.getByLabelText('Next file'))
    expect(screen.getByTestId('previewer-counter').textContent).toBe('2 / 3')
    await waitFor(() => expect(readProjectFile).toHaveBeenCalledWith(ROOT, '/repo/src/a.ts'))
    expect(screen.getByTestId('previewer-note').textContent).toBe('Entry point')

    fireEvent.click(screen.getByLabelText('3'))
    expect(screen.getByTestId('previewer-counter').textContent).toBe('3 / 3')
    expect(screen.getByLabelText('Next file')).toBeDisabled()
  })

  it('answers ← → only while the card has focus', () => {
    render(<FilesPreviewer payload={payload([image, text])} />)
    // Keys on the document (the composer's territory) do nothing.
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(card().dataset.index).toBe('0')

    card().focus()
    fireEvent.keyDown(card(), { key: 'ArrowRight' })
    expect(card().dataset.index).toBe('1')
    fireEvent.keyDown(card(), { key: 'ArrowRight' })
    expect(card().dataset.index).toBe('1')
    fireEvent.keyDown(card(), { key: 'ArrowLeft' })
    expect(card().dataset.index).toBe('0')
  })

  it('renders a single file without arrows, dots or a counter', () => {
    render(<FilesPreviewer payload={payload([image])} />)
    expect(screen.queryByTestId('previewer-counter')).toBeNull()
    expect(screen.queryByTestId('previewer-dots')).toBeNull()
    expect(screen.queryByLabelText('Next file')).toBeNull()
  })

  it('opens the fullscreen on a stage click but not on a media control bar', () => {
    render(<FilesPreviewer payload={payload([clip, image])} />)
    // Playback stays interactive without opening the preview dialog.
    fireEvent.click(stage().querySelector('video')!)
    expect(screen.queryByTestId('previewer-fullscreen')).toBeNull()

    fireEvent.click(stage())
    expect(screen.getByTestId('previewer-fullscreen')).toBeInTheDocument()
  })

  it.each([clip, audio])('keeps $kind playback and seeking interactive in the card and fullscreen', (file) => {
    render(<FilesPreviewer payload={payload([clip, audio])} />)
    if (file.kind === 'audio') fireEvent.click(screen.getByLabelText('Next file'))

    const inline = stage().querySelector<HTMLMediaElement>(file.kind)!
    const controls = within(stage())
    fireEvent.click(controls.getByRole('button', { name: 'Play' }))
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce()
    expect(screen.queryByTestId('previewer-fullscreen')).toBeNull()
    expect(inline).not.toHaveAttribute('controls')
    Object.defineProperty(inline, 'duration', { value: 120, configurable: true })
    fireEvent.loadedMetadata(inline)
    const seek = controls.getByRole('slider', { name: 'Seek' })
    fireEvent.change(seek, { target: { value: '45' } })
    fireEvent.keyDown(seek, { key: 'ArrowRight' })
    expect(inline.currentTime).toBe(45)
    expect(card().dataset.index).toBe(file.kind === 'audio' ? '1' : '0')
    expect(controls.queryByRole('button', { name: 'Full Screen' })).toBeNull()

    fireEvent.click(screen.getByLabelText('Open fullscreen'))
    const fullscreen = within(screen.getByTestId('previewer-fullscreen'))
    expect(fullscreen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
  })

  it('changes playback speed through the menu without opening the preview dialog', async () => {
    const user = userEvent.setup()
    render(<FilesPreviewer payload={payload([clip])} />)
    await user.click(within(stage()).getByRole('button', { name: 'More Options' }))
    await user.click(await screen.findByRole('menuitemradio', { name: '1.5×' }))
    expect(stage().querySelector('video')!.playbackRate).toBe(1.5)
    expect(screen.queryByTestId('previewer-fullscreen')).toBeNull()
  })

  it('shows the missing state and swaps the row in when a retry finds the file', async () => {
    statPreviewFile.mockResolvedValue({ ...missing, kind: 'markdown', size: 6 })
    readProjectFile.mockResolvedValue({ path: 'gone.md', content: '# now\n', language: 'markdown' })
    render(<FilesPreviewer payload={payload([missing])} />)
    expect(screen.getByTestId('previewer-error').textContent).toContain('File not found')

    await act(async () => { fireEvent.click(screen.getByText('Retry')) })
    // Re-stat by the absolute path: a remote root has no cwd to resolve 'gone.md' against.
    await waitFor(() => expect(statPreviewFile).toHaveBeenCalledWith(ROOT, '/repo/gone.md'))
    await waitFor(() => expect(screen.queryByTestId('previewer-error')).toBeNull())
    // The note survives the re-stat; the host does not know it.
    expect(screen.getByTestId('previewer-note').textContent).toBe('Not yet written')
    await waitFor(() => expect(readProjectFile).toHaveBeenCalledWith(ROOT, '/repo/gone.md'))
  })

  it('drags a local card image out as a file without opening fullscreen', () => {
    const startDrag = vi.fn()
    Object.assign(window.app, { startDrag })
    render(<FilesPreviewer payload={payload([image])} />)

    const img = stage().querySelector('img')!
    // CORS-clean, so the drag can snapshot formats main cannot thumbnail (SVG).
    expect(img).toHaveAttribute('crossorigin', 'anonymous')
    fireEvent.dragStart(img)
    expect(startDrag).toHaveBeenCalledWith(['/repo/docs/diagram.png'])
    expect(screen.queryByTestId('previewer-fullscreen')).toBeNull()

    // The click the browser emits when the drag ends is not "open".
    fireEvent.mouseUp(document)
    fireEvent.click(img)
    expect(screen.queryByTestId('previewer-fullscreen')).toBeNull()
  })

  it('does not start a file drag from the fullscreen image', async () => {
    const startDrag = vi.fn()
    Object.assign(window.app, { startDrag })
    render(<FilesPreviewer payload={payload([image])} />)
    fireEvent.click(screen.getByLabelText('Open fullscreen'))
    const img = await within(screen.getByTestId('previewer-fullscreen')).findByRole('img', { name: 'diagram.png' })
    fireEvent.dragStart(img)
    expect(startDrag).not.toHaveBeenCalled()
  })

  it('opens the image menu on a local picture without entering fullscreen', async () => {
    useAppStore.setState({ currentFolder: ROOT, liquidGlass: false })
    const saveFileAs = vi.fn().mockResolvedValue({ ok: true, savedPath: '/out/diagram.png' })
    Object.assign(window.app, { saveFileAs, clipboardWriteImage: vi.fn(), revealFile: vi.fn() })
    render(<FilesPreviewer payload={payload([image])} />)

    const img = stage().querySelector('img')!
    fireEvent.contextMenu(img)
    expect(screen.queryByTestId('previewer-fullscreen')).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Copy Image' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Save As' }))
    expect(screen.queryByTestId('previewer-fullscreen')).toBeNull()
    await waitFor(() => expect(saveFileAs).toHaveBeenCalledWith('/repo/docs/diagram.png', 'diagram.png', ROOT))
  })

  it('keeps the image menu in the fullscreen viewer', async () => {
    useAppStore.setState({ liquidGlass: false })
    render(<FilesPreviewer payload={payload([image])} />)
    fireEvent.click(stage())
    const fullscreen = screen.getByTestId('previewer-fullscreen')
    fireEvent.contextMenu(await within(fullscreen).findByRole('img', { name: 'diagram.png' }))
    expect(screen.getByRole('menuitem', { name: 'Save As' })).toBeInTheDocument()
  })

  it('flips an image that fails to decode into the error state without a host round trip', () => {
    render(<FilesPreviewer payload={payload([image])} />)
    fireEvent.error(stage().querySelector('img')!)
    expect(screen.getByTestId('previewer-error').textContent).toContain('Cannot be displayed')
    expect(statPreviewFile).not.toHaveBeenCalled()
  })

  it('keeps the fullscreen and the card on the same file', () => {
    render(<FilesPreviewer payload={payload([image, text, clip])} />)
    fireEvent.click(screen.getByLabelText('Next file'))
    fireEvent.click(stage())
    const fullscreen = screen.getByTestId('previewer-fullscreen')
    expect(fullscreen.textContent).toContain('2 / 3')

    // The fullscreen dots jump; closing leaves the card there.
    fireEvent.click(within(fullscreen).getByLabelText('3'))
    expect(fullscreen.textContent).toContain('3 / 3')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(card().dataset.index).toBe('2')
  })

  it('moves exactly one file per arrow key while the fullscreen is open', () => {
    render(<FilesPreviewer payload={payload([image, text, clip])} />)
    fireEvent.click(stage())
    const fullscreen = screen.getByTestId('previewer-fullscreen')
    // A real key press runs a microtask checkpoint between listeners, so React commits
    // the card's handler before the event reaches `window`. Emulate that from `document`,
    // which sits between React's root listener and the fullscreen's window listener.
    const commitBetweenListeners = () => flushSync(() => {})
    document.addEventListener('keydown', commitBetweenListeners)
    try {
      fireEvent.keyDown(within(fullscreen).getByTestId('previewer-fullscreen-stage'), { key: 'ArrowRight' })
      expect(fullscreen.textContent).toContain('2 / 3')
      fireEvent.keyDown(within(fullscreen).getByTestId('previewer-fullscreen-stage'), { key: 'ArrowLeft' })
      expect(fullscreen.textContent).toContain('1 / 3')
    } finally {
      document.removeEventListener('keydown', commitBetweenListeners)
    }
  })

  it('preserves a 3D model view between fullscreen and the card', async () => {
    render(<FilesPreviewer payload={payload([model])} />)
    await screen.findByTestId('model-card')

    fireEvent.click(screen.getByLabelText('Open fullscreen'))
    fireEvent.click(await screen.findByTestId('model-fullscreen'))

    const saved = JSON.stringify({ cameraPosition: [1, 2, 3], target: [4, 5, 6] })
    expect(screen.getByTestId('model-card')).toHaveAttribute('data-state', saved)

    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByLabelText('Open fullscreen'))
    expect(await screen.findByTestId('model-fullscreen')).toHaveAttribute('data-state', saved)
  })
})
