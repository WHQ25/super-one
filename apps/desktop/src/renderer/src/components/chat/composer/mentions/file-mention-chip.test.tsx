/** @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { wrapPathRefMention } from '@superone/shared/miniapp-prompt-tags'
import { useAppStore } from '@/stores/app'
import { SessionScopeProvider } from '@/stores/chat-store/session-scope'
import { openFileTab, openNewFileTab } from '@/lib/activity/activity-panel-api'
import type { NodeViewProps } from '@tiptap/react'
import { UserTextPresenter } from '@superone/chat-view/presenters/UserText'
import { DesktopUserBubblePorts } from '../../transcript/user-bubble-ports'
import { MentionChip } from './MentionChip'
import { retryOriginal, useOriginalUploads } from '../attachment-originals'

vi.mock('../attachment-originals', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  retryOriginal: vi.fn(),
}))
vi.mock('@/lib/activity/activity-panel-api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openBrowserTab: vi.fn(),
  openFileTab: vi.fn(),
  openNewFileTab: vi.fn(),
}))

const PROJECT = '/Users/me/proj'
const writeText = vi.fn<(text: string) => Promise<void>>()

beforeEach(() => {
  vi.mocked(openFileTab).mockClear()
  vi.mocked(openNewFileTab).mockClear()
  writeText.mockClear().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  useAppStore.setState({ liquidGlass: false, currentFolder: PROJECT, _worktrees: {} })
})

describe('sent file mention chip', () => {
  it('opens the file tab on click', () => {
    render(<DesktopUserBubblePorts><UserTextPresenter text={`see ${wrapPathRefMention('file', 'src/app.ts', 'app.ts')}`} /></DesktopUserBubblePorts>)
    fireEvent.click(screen.getByRole('button'))
    expect(openNewFileTab).toHaveBeenCalledWith(`${PROJECT}/src/app.ts`, { fileRoot: PROJECT })
  })

  it('offers the file chip context menu', () => {
    render(<DesktopUserBubblePorts><UserTextPresenter text={`see ${wrapPathRefMention('file', 'src/app.ts', 'app.ts')}`} /></DesktopUserBubblePorts>)
    fireEvent.contextMenu(screen.getByRole('button'))
    expect(screen.getByText('Add to Chat')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Copy Path'))
    expect(writeText).toHaveBeenCalledWith(`${PROJECT}/src/app.ts`)
  })

  it('drags from the icon only and keeps the name selectable, like FileChip', () => {
    render(<DesktopUserBubblePorts><UserTextPresenter text={`see ${wrapPathRefMention('file', 'src/app.ts', 'app.ts')}`} /></DesktopUserBubblePorts>)
    const chip = screen.getByRole('button')
    expect(chip).not.toHaveAttribute('draggable')
    expect(chip).not.toHaveClass('select-none')
    expect(chip.querySelector('.mention-chip__icon')).toHaveAttribute('draggable', 'true')
  })

  it('leaves non-file mentions inert', () => {
    render(<DesktopUserBubblePorts><UserTextPresenter text={`see ${wrapPathRefMention('directory', 'src/', 'src')}`} /></DesktopUserBubblePorts>)
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('composer file mention chip', () => {
  const renderComposerChip = (kind: string, value: string, displayName: string) =>
    render(<DesktopUserBubblePorts><MentionChip {...({ node: { attrs: { kind, value, displayName } } } as unknown as NodeViewProps)} /></DesktopUserBubblePorts>)

  it('opens the file tab on click and offers the file chip context menu', () => {
    renderComposerChip('file', 'src/app.ts', 'app.ts')
    fireEvent.click(screen.getByRole('button'))
    expect(openNewFileTab).toHaveBeenCalledWith(`${PROJECT}/src/app.ts`, { fileRoot: PROJECT })
    fireEvent.contextMenu(screen.getByRole('button'))
    fireEvent.click(screen.getByText('Copy Relative Path'))
    expect(writeText).toHaveBeenCalledWith('src/app.ts')
  })

  it('drags from the icon only and stays an atom in the editor', () => {
    renderComposerChip('file', 'src/app.ts', 'app.ts')
    const chip = screen.getByRole('button')
    expect(chip).toHaveAttribute('data-mention')
    expect(chip).toHaveAttribute('contenteditable', 'false')
    expect(chip).not.toHaveAttribute('draggable')
    expect(chip.querySelector('.mention-chip__icon')).toHaveAttribute('draggable', 'true')
  })

  it('opens the file tab and keeps context menu when ProseMirror selects the atom node before click', () => {
    render(
      <DesktopUserBubblePorts>
        <p>
          <span className="mention-chip-wrapper">
            <MentionChip {...({ node: { attrs: { kind: 'file', value: 'src/app.ts', displayName: 'app.ts' } } } as unknown as NodeViewProps)} />
          </span>
        </p>
      </DesktopUserBubblePorts>,
    )
    const chip = screen.getByRole('button')
    const wrapper = chip.closest('.mention-chip-wrapper')!
    const range = document.createRange()
    range.selectNode(wrapper)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    fireEvent.click(chip)
    expect(openNewFileTab).toHaveBeenCalledWith(`${PROJECT}/src/app.ts`, { fileRoot: PROJECT })

    fireEvent.contextMenu(chip)
    expect(screen.getByText('Copy Path')).toBeInTheDocument()
    sel.removeAllRanges()
  })

  it('leaves non-file mentions inert', () => {
    renderComposerChip('directory', 'src', 'src')
    expect(screen.queryByRole('button')).toBeNull()
  })
})


describe('remote file mention ownership', () => {
  it('opens and copies the remote path while a local project is focused', () => {
    const root = 'remote:node-b:/srv/repo'
    render(<SessionScopeProvider value={{ projectPath: root, sessionId: 'remote-chat' }}>
      <DesktopUserBubblePorts><UserTextPresenter text={wrapPathRefMention('file', 'src/app.ts', 'app.ts')} /></DesktopUserBubblePorts>
    </SessionScopeProvider>)
    fireEvent.click(screen.getByRole('button'))
    expect(openNewFileTab).toHaveBeenCalledWith('/srv/repo/src/app.ts', { fileRoot: root })
    expect(openFileTab).not.toHaveBeenCalled()
    fireEvent.contextMenu(screen.getByRole('button'))
    fireEvent.click(screen.getByText('Copy Path'))
    expect(writeText).toHaveBeenCalledWith('/srv/repo/src/app.ts')
  })
})

describe('file mention staged for a remote session', () => {
  const STAGED = '/zone/s/attachment/t/report.xlsx'
  const renderStaged = () => render(<DesktopUserBubblePorts><MentionChip {...({ node: { attrs: {
    kind: 'file', value: '/node/sync/s/attachment/t/report.xlsx', displayName: 'report.xlsx', uploadPath: STAGED,
  } } } as unknown as NodeViewProps)} /></DesktopUserBubblePorts>)

  it('shows the upload and does not open a file the node does not have yet', () => {
    useOriginalUploads.setState({ statuses: { [STAGED]: { state: 'uploading', progress: 0.4 } } })
    renderStaged()
    expect(screen.getByRole('progressbar', { hidden: true })).toHaveAttribute('aria-valuenow', '40')
    expect(screen.getByRole('button')).toHaveAttribute('aria-description', expect.stringContaining('40%'))
    fireEvent.click(screen.getByRole('button'))
    expect(openNewFileTab).not.toHaveBeenCalled()
  })

  it('retries a failed upload on click, and only when it can', () => {
    useOriginalUploads.setState({ statuses: { [STAGED]: { state: 'failed', retryable: true } } })
    const { unmount } = renderStaged()
    fireEvent.click(screen.getByRole('button'))
    expect(retryOriginal).toHaveBeenCalledWith(STAGED)
    unmount()
    vi.mocked(retryOriginal).mockClear()
    useOriginalUploads.setState({ statuses: { [STAGED]: { state: 'failed', retryable: false } } })
    renderStaged()
    fireEvent.click(screen.getByRole('button'))
    expect(retryOriginal).not.toHaveBeenCalled()
    expect(screen.getByRole('button')).toHaveAttribute('title', expect.stringContaining('Remove it'))
  })

  it('acts as a plain file chip once the node has it', () => {
    useOriginalUploads.setState({ statuses: { [STAGED]: { state: 'ready' } } })
    renderStaged()
    expect(screen.queryByRole('progressbar', { hidden: true })).toBeNull()
    expect(screen.getByRole('button').querySelector('.mention-chip__icon')).toHaveAttribute('draggable', 'true')
  })
})
