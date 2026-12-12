/** @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MediaComposerFrame } from './MediaComposerFrame'

describe('MediaComposerFrame remote row drop', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('fetches a dropped remote image on drop and hands it over as a file', async () => {
    const fetchRemoteEntries = vi.fn(async () => [{ path: '/cache/cat.png', size: 3, isDirectory: false }])
    ;(window as unknown as { app: unknown }).app = { fetchRemoteEntries }
    vi.stubGlobal('fetch', vi.fn(async () => new Response('png', { headers: { 'Content-Type': 'image/png' } })))
    const onFiles = vi.fn()
    render(
      <MediaComposerFrame kind="image" prompt="" onPromptChange={() => {}} onSubmit={() => {}} controls={[]} actions={null} onFiles={onFiles} />,
    )
    const rows = JSON.stringify([
      { folder: 'remote:node:/repo', path: 'img/cat.png', isDirectory: false },
      { folder: 'remote:node:/repo', path: 'img', isDirectory: true },
    ])
    fireEvent.drop(screen.getByRole('textbox').closest('[class]')!.parentElement!, { dataTransfer: {
      files: [], types: ['application/x-superone-tree-entries'], getData: () => rows,
    } })
    await waitFor(() => expect(onFiles).toHaveBeenCalled())
    expect(fetchRemoteEntries).toHaveBeenCalledWith(['remote:node:/repo/img/cat.png'])
    const [files] = onFiles.mock.calls[0] as [File[]]
    expect(files.map((f) => [f.name, f.type])).toEqual([['cat.png', 'image/png']])
  })
})
