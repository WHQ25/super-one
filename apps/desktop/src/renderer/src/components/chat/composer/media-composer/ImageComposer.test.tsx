/** @vitest-environment jsdom */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import type { MediaComposerResult } from '@superone/shared/media-composer'
import { PNG_ATTACHMENT } from '@superone/shared/test-fixtures/attachments'
import { useChatStore } from '@/stores/chat'
import { useAppStore } from '@/stores/app'
import { composerStackFor, topComposer } from '../composer-slot/composer-stack'
import type { ComposerReference } from './MediaReferences'
import { useMediaRuns } from './media-composer-runs'
import { promptToken } from './prompt-tokens'
import { api, imageResult, openComposer, openWithoutWaiting, owner, setDecision, setupMediaComposerHarness } from './media-composer-test-harness'

setupMediaComposerHarness()

const key = (field: HTMLElement, init: KeyboardEventInit) => act(() => {
  field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
})

it('generates on Enter, and Shift+Enter and Alt+Enter insert newlines instead', async () => {
  await openComposer()
  const field = screen.getByRole('textbox', { name: 'Prompt' })
  key(field, { key: 'Enter', shiftKey: true })
  key(field, { key: 'Enter', altKey: true })
  expect(api.mediaGenerate).not.toHaveBeenCalled()
  key(field, { key: 'Enter' })
  await waitFor(() => expect(api.mediaGenerate).toHaveBeenCalledTimes(1))
})

it('generates with the displayed model and retains the result and prompt through approval preemption', async () => {
  let resolve!: (result: MediaComposerResult) => void
  api.mediaGenerate.mockImplementation(() => new Promise(done => { resolve = done }))
  await openComposer()
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  expect(api.mediaGenerate).toHaveBeenCalledWith(expect.objectContaining({ ...owner, providerId: 'key', model: 'image-model', prompt: 'A mountain' }))
  setDecision(true)
  expect(screen.getByText('Decision owns the slot')).toBeInTheDocument()
  await act(async () => resolve(imageResult))
  expect(api.mediaCancel).not.toHaveBeenCalled()
  setDecision(false)
  expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveTextContent('A mountain')
  expect(screen.getByRole('button', { name: 'Insert into Draft' })).toBeEnabled()
  expect(api.mediaGenerate).toHaveBeenCalledTimes(1)
})

it('cancels when the mode chip exits and ignores a late provider result', async () => {
  let resolve!: (result: MediaComposerResult) => void
  api.mediaGenerate.mockImplementation(() => new Promise(done => { resolve = done }))
  await openComposer()
  const entry = topComposer(owner)!
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  fireEvent.click(screen.getByTitle('Exit Image Generation'))
  expect(api.mediaCancel).toHaveBeenCalledWith(expect.any(String))
  await act(async () => resolve(imageResult))
  expect(useMediaRuns.getState().runs[entry.key]).toBeUndefined()
  expect(composerStackFor(owner).base).toBeNull()
})

it('stops an in-flight image from the stop button without leaving the mode', async () => {
  api.mediaGenerate.mockImplementation(() => new Promise(() => {}))
  await openComposer()
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel Generation' }))
  expect(api.mediaCancel).toHaveBeenCalledWith(expect.any(String))
  expect(composerStackFor(owner).base).not.toBeNull()
})

it('keeps provider setup inside the model selector and retries the empty catalog', async () => {
  const user = userEvent.setup()
  api.mediaModels.mockResolvedValue([])
  await openWithoutWaiting('image', { prompt: 'A mountain' })
  await waitFor(() => expect(api.mediaModels).toHaveBeenCalled())
  expect(screen.queryByText('No image model is enabled.')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Open Providers' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Generate' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Model' }))
  expect(screen.getByText('No image model is enabled.')).toBeInTheDocument()
  const settings = screen.getByRole('button', { name: 'Open Providers' })
  const refresh = screen.getByRole('button', { name: 'Refresh models' })
  expect(settings).toBeEnabled()
  expect(settings.textContent).toBe('')
  expect(settings.compareDocumentPosition(refresh) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  expect(screen.queryByText('Open Providers')).not.toBeInTheDocument()
  const setSettingsTab = vi.spyOn(useAppStore.getState(), 'setSettingsTab').mockImplementation(() => {})
  const navigateTo = vi.spyOn(useAppStore.getState(), 'navigateTo').mockImplementation(() => {})
  await user.click(settings)
  expect(setSettingsTab).toHaveBeenCalledWith('providers')
  expect(navigateTo).toHaveBeenCalledWith('settings')
  api.mediaModels.mockResolvedValue([{ providerId: 'key', providerLabel: 'Provider', model: 'image-model', label: 'Recovered Model', default: true }])
  await user.click(refresh)
  await waitFor(() => expect(screen.queryByText('No image model is enabled.')).not.toBeInTheDocument())
  await user.keyboard('{Escape}')
  expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled()
})

it('shows catalog failures and retry loading inside the model selector', async () => {
  const user = userEvent.setup()
  api.mediaModels.mockRejectedValue(new Error('Provider catalog is unavailable'))
  await openWithoutWaiting('image')
  await act(async () => {})
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Model' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Provider catalog is unavailable')
  let resolve!: (models: []) => void
  api.mediaModels.mockImplementation(() => new Promise<[]>(done => { resolve = done }))
  await user.click(screen.getByRole('button', { name: 'Refresh models' }))
  expect(screen.getByRole('status')).toHaveTextContent('Loading models…')
  expect(screen.getByRole('button', { name: 'Refresh models' })).toBeDisabled()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  await act(async () => resolve([]))
  expect(screen.getByText('No image model is enabled.')).toBeInTheDocument()
})

it('adds dropped reference images as chips in the prompt and rejects unsupported files', async () => {
  await openComposer()
  const box = screen.getByTestId('image-prompt')
  const png = new File([Uint8Array.from(atob(PNG_ATTACHMENT.base64), c => c.charCodeAt(0))], 'ref.png', { type: 'image/png' })
  fireEvent.drop(box, { dataTransfer: { types: ['Files'], files: [png] } })
  const prompt = screen.getByRole('textbox', { name: 'Prompt' })
  expect(await within(prompt).findByRole('button', { name: /ref\.png/ })).toBeInTheDocument()
  fireEvent.drop(box, { dataTransfer: { types: ['Files'], files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] } })
  await waitFor(() => expect(within(prompt).getAllByRole('button')).toHaveLength(1))
  expect(prompt).not.toHaveTextContent('notes.txt')
})

const reference = (id: string): ComposerReference => ({ id, name: `${id}.png`, mediaType: 'image/png', base64: PNG_ATTACHMENT.base64 })

it('names each reference chip by its picture\'s place in the request', async () => {
  await openComposer('image', undefined, { prompt: `A dog in the style of ${promptToken('b')} with ${promptToken('a')}'s colors`, references: [reference('a'), reference('b')] })
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  const request = api.mediaGenerate.mock.calls[0]![0]
  expect(request.prompt).toBe("A dog in the style of image 2 with image 1's colors")
  expect(request.references.map((ref: ComposerReference) => ref.name)).toEqual(['a.png', 'b.png'])
  expect(request.references[0]).not.toHaveProperty('id')
})

it('drops a reference whose chip is deleted, and the prompt\'s undo brings it back in place', async () => {
  await openComposer('image', undefined, { prompt: `A dog like ${promptToken('a')} on ${promptToken('b')}`, references: [reference('a'), reference('b')] })
  const field = screen.getByRole('textbox', { name: 'Prompt' }) as HTMLElement & { editor: Editor }
  await waitFor(() => expect(within(field).getAllByRole('button')).toHaveLength(2))
  const { editor } = field
  let at = -1
  editor.state.doc.descendants((node, pos) => { if (node.attrs.id === 'a') at = pos })
  act(() => { editor.commands.deleteRange({ from: at, to: at + 1 }) })
  // A reference still in the form would come back as a chip at the end.
  await act(async () => {})
  expect(within(field).getAllByRole('button')).toHaveLength(1)
  act(() => { editor.commands.undo() })
  await waitFor(() => expect(within(field).getAllByRole('button')).toHaveLength(2))
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  const request = api.mediaGenerate.mock.calls[0]![0]
  expect(request.references.map((ref: ComposerReference) => ref.name)).toEqual(['a.png', 'b.png'])
  expect(request.prompt).toBe('A dog like image 1 on image 2')
})

it('needs words besides the chips to generate', async () => {
  await openWithoutWaiting('image', { prompt: '', references: [reference('a')] })
  await waitFor(() => expect(within(screen.getByRole('textbox', { name: 'Prompt' })).getByRole('button', { name: /a\.png/ })).toBeInTheDocument())
  await waitFor(() => expect(api.mediaModels).toHaveBeenCalled())
  expect(screen.getByRole('button', { name: 'Generate' })).toBeDisabled()
})

it('asks the agent with references named as its attachments', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  useChatStore.setState({ sendMessage: send })
  await openComposer('image', { runMode: 'agent' }, { prompt: `Recolor ${promptToken('a')}`, references: [reference('a')] })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  const [text] = send.mock.calls[0]!
  expect(text).toContain('Recolor attached image 1')
  expect(text).not.toMatch(/[\uE000\uE001]/)
})

it('switches the one send button between generating and asking the agent from its hover menu', async () => {
  await openComposer()
  expect(screen.queryByRole('button', { name: 'Add Reference Image' })).not.toBeInTheDocument()
  fireEvent.pointerEnter(screen.getByTestId('media-send'))
  fireEvent.click(await screen.findByRole('menuitemradio', { name: /Ask Agent/ }))
  expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Generate' })).not.toBeInTheDocument()
})

it('asks the agent instead of generating, leaving the chat draft untouched', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  useChatStore.setState({ sendMessage: send })
  await openComposer('image', { runMode: 'agent', aspectRatio: '16:9', size: '2K' })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  const [text, segments, , attachments, target] = send.mock.calls[0]!
  expect(text).toContain('media_generate_image')
  expect(text).toContain('A mountain')
  expect(text).toContain('- size: 2K')
  expect(segments).toEqual([{ text, isPaste: false }])
  expect(attachments).toEqual([])
  expect(target).toEqual(owner)
  expect(api.mediaGenerate).not.toHaveBeenCalled()
  await waitFor(() => expect(composerStackFor(owner).base).toBeNull())
  expect(useChatStore.getState().projectSessions[owner.projectPath]._sessions[owner.sessionId].draftText).toBe('Existing chat draft')
})

it('copies and saves the full generated file through the existing native APIs', async () => {
  const copy = vi.fn<Window['app']['clipboardWriteImage']>().mockResolvedValue({ ok: true })
  const save = vi.fn<Window['app']['saveFileAs']>().mockResolvedValue({ ok: false, canceled: true })
  window.app = Object.assign(Object.create(window.app), { clipboardWriteImage: copy, saveFileAs: save })
  await openComposer()
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Copy' }))
  await waitFor(() => expect(copy).toHaveBeenCalledWith('/generated.png'))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith('/generated.png', 'generated.png'))
})
