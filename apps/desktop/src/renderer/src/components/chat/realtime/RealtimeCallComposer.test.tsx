/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { resetRealtimeCallForTests, useRealtimeCallStore } from '@/stores/realtime-call'
import { RealtimeCallComposer } from './RealtimeCallComposer'

afterEach(() => {
  cleanup()
  resetRealtimeCallForTests()
  useCodexRealtimeViewStore.setState({ sessions: {} })
})

it('keeps cancellation available during negotiation, disabling mute and playback', () => {
  useRealtimeCallStore.setState({ sessionId: 'sid', state: 'starting' })
  render(<RealtimeCallComposer />)
  expect(screen.getByText('Starting voice session…')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Mute microphone' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Pause Voice' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Stop Voice Conversation' })).toBeEnabled()
})

it('retains the bar and disables every action while hanging up and leaving the slot', () => {
  useRealtimeCallStore.setState({ sessionId: 'sid', state: 'active' })
  render(<RealtimeCallComposer />)
  expect(screen.getByTestId('voice-waveform')).toBeInTheDocument()
  act(() => useRealtimeCallStore.setState({ state: 'stopping' }))
  expect(screen.getByText('Hanging up')).toBeInTheDocument()
  for (const button of within(screen.getByTestId('realtime-call-composer')).getAllByRole('button')) expect(button).toBeDisabled()
  act(() => resetRealtimeCallForTests())
  expect(screen.getByTestId('realtime-call-composer')).toHaveAttribute('data-call-state', 'stopping')
  expect(screen.getByText('Hanging up')).toBeInTheDocument()
})

it('shows a resume hint after audio interruption and prevents duplicate resume requests', () => {
  useRealtimeCallStore.setState({ sessionId: 'sid', state: 'active', paused: true, pauseReason: 'interrupted', resuming: true })
  render(<RealtimeCallComposer />)
  expect(screen.getByRole('status')).toHaveTextContent('Audio interrupted. Tap Play to continue.')
  expect(screen.getByRole('button', { name: 'Resume Voice' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Stop Voice Conversation' })).toBeEnabled()
})

it('shows only current-turn user and assistant live captions when showLiveCaptions is enabled', () => {
  useRealtimeCallStore.setState({ sessionId: 'sid', state: 'active' })
  const store = useCodexRealtimeViewStore.getState()
  store.completeTranscriptItem('sid', { itemId: 'u1', realtimeSessionId: 'rt-1', role: 'user', text: 'First question' })
  store.completeTranscriptItem('sid', { itemId: 'a1', realtimeSessionId: 'rt-1', role: 'assistant', text: 'First answer' })
  store.startTranscriptItem('sid', { itemId: 'u2', realtimeSessionId: 'rt-1', role: 'user', text: 'Second question' })

  const { container } = render(<RealtimeCallComposer showLiveCaptions />)
  const captions = screen.getByTestId('realtime-live-captions')
  expect(captions).toHaveTextContent('Second question')
  expect(captions).not.toHaveTextContent('First question')
  expect(captions).not.toHaveTextContent('First answer')
  expect(container.querySelector('[data-caption-role="user"]')).toHaveAttribute('data-streaming', 'true')
  expect(container.querySelector('[data-caption-role="assistant"]')).toBeNull()

  act(() => {
    const view = useCodexRealtimeViewStore.getState()
    view.completeTranscriptItem('sid', { itemId: 'u2', realtimeSessionId: 'rt-1', role: 'user', text: 'Second question' })
    view.startTranscriptItem('sid', { itemId: 'a2-1', realtimeSessionId: 'rt-1', role: 'assistant', text: 'Checking logs' })
    view.completeTranscriptItem('sid', { itemId: 'a2-1', realtimeSessionId: 'rt-1', role: 'assistant', text: 'Checking logs' })
    view.startTranscriptItem('sid', { itemId: 'a2-2', realtimeSessionId: 'rt-1', role: 'assistant', text: 'Found the issue' })
  })

  expect(container.querySelector('[data-caption-role="user"]')).toHaveAttribute('data-streaming', 'false')
  const assistant = container.querySelector('[data-caption-role="assistant"]')
  expect(assistant).toHaveAttribute('data-streaming', 'true')
  expect(assistant).toHaveTextContent('Found the issue')
  expect(captions).not.toHaveTextContent('Checking logs')
})

it('hides live captions when showLiveCaptions is disabled or the call stops', () => {
  useRealtimeCallStore.setState({ sessionId: 'sid', state: 'active' })
  useCodexRealtimeViewStore.getState().startTranscriptItem('sid', {
    itemId: 'u1',
    realtimeSessionId: 'rt-1',
    role: 'user',
    text: 'Hidden caption',
  })

  const { rerender } = render(<RealtimeCallComposer />)
  expect(screen.queryByTestId('realtime-live-captions')).toBeNull()

  rerender(<RealtimeCallComposer showLiveCaptions />)
  expect(screen.getByTestId('realtime-live-captions')).toHaveTextContent('Hidden caption')

  act(() => useRealtimeCallStore.setState({ state: 'stopping' }))
  expect(screen.queryByTestId('realtime-live-captions')).toBeNull()
})
