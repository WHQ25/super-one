/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexVoiceSettings } from '@superone/shared/agent-types'
import { CodexRealtimeVoicePreference } from './CodexRealtimeVoicePreference'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

class MockAudio {
  src: string
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  play = vi.fn(() => playResult?.() ?? Promise.resolve())
  pause = vi.fn()
  load = vi.fn()
  removeAttribute = vi.fn()
  constructor(src: string) { this.src = src; players.push(this) }
}
let players: MockAudio[] = []
let playResult: (() => Promise<void>) | null = null
const SETTINGS: CodexVoiceSettings = {
  selected: 'cove',
  voices: [
    { voice: 'juniper', name: 'Juniper', accent: 'American English', previewUrl: 'https://persistent.oaistatic.com/juniper.m4a' },
    { voice: 'cove', name: 'Cove', accent: 'American English', previewUrl: 'https://persistent.oaistatic.com/cove.m4a' },
    { voice: 'spruce', name: 'Spruce', accent: 'British English' },
    { voice: 'porto', name: 'Porto' },
  ],
}
const readSettings = vi.fn(async (_projectPath: string | null, _language: string) => SETTINGS)
const writeSettings = vi.fn(async (_projectPath: string | null, _voice: string) => {})

beforeEach(() => {
  players = []
  playResult = null
  vi.clearAllMocks()
  readSettings.mockReset().mockResolvedValue(SETTINGS)
  writeSettings.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('Audio', MockAudio)
  Object.defineProperty(window, 'app', { configurable: true, value: {
    codexReadVoiceSettings: readSettings,
    codexWriteVoiceSettings: writeSettings,
  } })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

function view(props: Partial<{ projectPath: string | null; accountKey: string | null; disabled: boolean }> = {}) {
  return <CodexRealtimeVoicePreference projectPath="/repo" accountKey="codex-account:a" {...props} />
}

async function open() {
  const result = render(view())
  fireEvent.click(await screen.findByRole('button', { name: 'Cove' }))
  await screen.findByRole('dialog')
  return result
}

describe('CodexRealtimeVoicePreference', () => {
  it('shows the account selection and groups voices by upstream accent with an Other fallback', async () => {
    await open()
    expect(readSettings).toHaveBeenCalledWith('/repo', 'en')
    const american = screen.getByRole('group', { name: 'American English' })
    expect(within(american).getByRole('button', { name: 'Juniper' })).toBeTruthy()
    expect(within(american).getByRole('button', { name: 'Cove' })).toBeTruthy()
    expect(within(screen.getByRole('group', { name: 'British English' })).getByRole('button', { name: 'Spruce' })).toBeTruthy()
    expect(within(screen.getByRole('group', { name: 'Other' })).getByRole('button', { name: 'Porto' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Preview Spruce' }).hasAttribute('disabled')).toBe(true)
  })

  it('writes the account voice, stops playback and shows the new selection', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Preview Cove' }))
    fireEvent.click(screen.getByRole('button', { name: 'Juniper' }))
    await waitFor(() => expect(writeSettings).toHaveBeenCalledWith('/repo', 'juniper'))
    expect(players[0].pause).toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('button', { name: 'Juniper' })).toBeTruthy()
    expect(toast.success).toHaveBeenCalledWith('Realtime voice set to Juniper')
  })

  it('keeps the picker open and the old selection when the write fails', async () => {
    writeSettings.mockRejectedValueOnce(new Error('save failed'))
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Juniper' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('save failed'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cove' }).closest('div')?.className).toContain('bg-secondary')
  })

  it('offers retry when the account settings cannot be read', async () => {
    readSettings.mockRejectedValueOnce(new Error('ChatGPT authentication required for voice settings'))
    render(view())
    const trigger = await screen.findByRole('button', { name: 'Voices unavailable' })
    expect(trigger.hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect((await screen.findByRole('button', { name: 'Cove' })).hasAttribute('disabled')).toBe(false)
    expect(readSettings).toHaveBeenCalledTimes(2)
  })

  it('reloads for a new default account and ignores the previous response', async () => {
    let resolve!: (settings: CodexVoiceSettings) => void
    readSettings.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    const result = render(view({ accountKey: 'codex-account:old' }))
    await waitFor(() => expect(readSettings).toHaveBeenCalledTimes(1))
    result.rerender(view({ accountKey: 'codex-account:new' }))
    expect(await screen.findByRole('button', { name: 'Cove' })).toBeTruthy()
    await act(async () => resolve({ selected: 'stale', voices: [{ voice: 'stale', name: 'Stale' }] }))
    expect(screen.queryByRole('button', { name: 'Stale' })).toBeNull()
  })

  it('plays and stops without saving or closing the picker', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Preview Cove' }))
    await waitFor(() => expect(players[0].play).toHaveBeenCalled())
    expect(players[0].src).toBe('https://persistent.oaistatic.com/cove.m4a')
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(writeSettings).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Stop Cove Preview' }))
    expect(players[0].pause).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Preview Cove' })).toBeTruthy()
  })

  it('switches samples and ignores a stale play rejection', async () => {
    await open()
    let reject!: (error: Error) => void
    playResult = () => new Promise((_resolve, fail) => { reject = fail })
    fireEvent.click(screen.getByRole('button', { name: 'Preview Cove' }))
    playResult = null
    fireEvent.click(screen.getByRole('button', { name: 'Preview Juniper' }))
    await waitFor(() => expect(players[1].play).toHaveBeenCalled())
    expect(players[0].pause).toHaveBeenCalled()
    await act(async () => reject(new Error('old sample failed')))
    expect(screen.getByRole('button', { name: 'Stop Juniper Preview' })).toBeTruthy()
  })

  it('cleans up on close and unmount', async () => {
    const result = await open()
    fireEvent.click(screen.getByRole('button', { name: 'Preview Cove' }))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(players[0].pause).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cove' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Preview Cove' }))
    result.unmount()
    expect(players[1].pause).toHaveBeenCalled()
  })

  it('clears the playing state on natural completion and shows playback failures', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Preview Cove' }))
    act(() => players[0].onended?.())
    expect(screen.getByRole('button', { name: 'Preview Cove' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Preview Cove' }))
    act(() => players[1].onerror?.())
    expect(screen.getByRole('alert').textContent).toContain('Preview could not play')
    expect(screen.getByRole('button', { name: 'Preview Cove' })).toBeTruthy()
  })

  it('stops and disables playback when the control becomes disabled', async () => {
    const result = await open()
    fireEvent.click(screen.getByRole('button', { name: 'Preview Cove' }))
    result.rerender(view({ disabled: true }))
    expect(players[0].pause).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Preview Cove' }).hasAttribute('disabled')).toBe(true)
  })

  it('releases a stalled sample and allows replay after the playback deadline', async () => {
    await open()
    playResult = () => new Promise(() => {})
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: 'Preview Cove' }))
    act(() => vi.advanceTimersByTime(15_000))
    expect(players[0].pause).toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('Preview could not play')
    expect(screen.getByRole('button', { name: 'Preview Cove' }).hasAttribute('disabled')).toBe(false)
  })
})
