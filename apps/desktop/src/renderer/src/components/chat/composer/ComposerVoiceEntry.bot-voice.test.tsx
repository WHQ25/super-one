/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDoubaoVoicePreference } from '@/stores/doubao-voice-preference'
import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { useRealtimeCallStore, type StartRealtimeCallOptions } from '@/stores/realtime-call'
import { ComposerVoiceEntry } from './ComposerVoiceEntry'

const mocks = vi.hoisted(() => ({
  startDoubaoCall: vi.fn(async (_options: StartRealtimeCallOptions) => {}),
  startGeminiCall: vi.fn(async (_options: StartRealtimeCallOptions) => {}),
  startRealtimeCall: vi.fn(async (_options: StartRealtimeCallOptions) => {}),
  switchToSession: vi.fn(async () => {}),
  focusOrReplaceFocused: vi.fn(() => false),
  toastError: vi.fn(),
}))

vi.mock('@/stores/realtime-call', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/realtime-call')>()
  return {
    ...actual,
    startDoubaoCall: mocks.startDoubaoCall,
    startGeminiCall: mocks.startGeminiCall,
    startRealtimeCall: mocks.startRealtimeCall,
  }
})

vi.mock('@/stores/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/chat')>()
  return {
    ...actual,
    useChatStore: Object.assign(actual.useChatStore, {
      getState: () => ({ switchToSession: mocks.switchToSession }),
    }),
  }
})

vi.mock('../../mosaic/mosaic-store', () => ({
  useMosaicStore: { getState: () => ({ focusOrReplaceFocused: mocks.focusOrReplaceFocused }) },
}))

vi.mock('sonner', () => ({
  toast: { error: mocks.toastError },
}))

describe('ComposerVoiceEntry bot voice mode', () => {
  beforeEach(() => {
    useDoubaoVoicePreference.setState({ preference: 'doubao', configured: true, geminiConfigured: false })
    useCodexRealtimeViewStore.setState({ sessions: {} })
    useRealtimeCallStore.setState({
      sessionId: null,
      ownerHomeSessionId: null,
      projectPath: null,
      state: 'idle',
      startedAtMs: null,
    })
    mocks.startDoubaoCall.mockClear()
    mocks.startGeminiCall.mockClear()
    mocks.startRealtimeCall.mockClear()
    mocks.switchToSession.mockClear()
    mocks.focusOrReplaceFocused.mockReset().mockReturnValue(false)
    mocks.toastError.mockClear()
  })

  afterEach(cleanup)

  it('starts an isolated bot voice session before opening the call and never switches Home Thread view', async () => {
    const startVoiceSession = vi.fn(async () => ({
      botId: 'bot-1',
      sessionId: 'voice-1',
      projectPath: '/bots/bot-1',
      homeSessionId: 'home-1',
    }))
    Object.assign(window, {
      app: {
        ...(window.app ?? {}),
        bots: { startVoiceSession },
      },
    })

    render(
      <ComposerVoiceEntry
        harness="claude"
        projectPath="/bots/bot-1"
        sessionId="home-1"
        botVoiceId="bot-1"
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Conversation' }))
    await waitFor(() => expect(startVoiceSession).toHaveBeenCalledWith('bot-1'))
    await waitFor(() => expect(mocks.startDoubaoCall).toHaveBeenCalledTimes(1))

    const callArg = mocks.startDoubaoCall.mock.calls[0]![0]
    expect(callArg).toMatchObject({
      projectPath: '/bots/bot-1',
      sessionId: 'voice-1',
      ownerHomeSessionId: 'home-1',
    })
    expect(callArg.prepareSession).toBeUndefined()
    expect(useCodexRealtimeViewStore.getState().sessions['home-1']?.view).toBeUndefined()
  })

  it('toasts redacted error if startVoiceSession fails', async () => {
    const startVoiceSession = vi.fn(async () => {
      throw new Error('Bot is paused')
    })
    Object.assign(window, {
      app: {
        ...(window.app ?? {}),
        bots: { startVoiceSession },
      },
    })

    render(
      <ComposerVoiceEntry
        harness="claude"
        projectPath="/bots/bot-1"
        sessionId="home-1"
        botVoiceId="bot-1"
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Conversation' }))
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Bot is paused'))
    expect(mocks.startDoubaoCall).not.toHaveBeenCalled()
  })

  it('returns to ownerHomeSessionId without flipping Home Thread to realtime view', async () => {
    useCodexRealtimeViewStore.getState().setView('home-1', 'thread')
    useRealtimeCallStore.setState({
      sessionId: 'voice-1',
      ownerHomeSessionId: 'home-1',
      projectPath: '/bots/bot-1',
      state: 'active',
    })

    render(
      <ComposerVoiceEntry
        harness="claude"
        projectPath="/other"
        sessionId="other-1"
      />,
    )

    fireEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(mocks.switchToSession).toHaveBeenCalledWith('/bots/bot-1', 'home-1'))
    expect(useCodexRealtimeViewStore.getState().sessions['home-1']?.view).toBe('thread')
  })
})
