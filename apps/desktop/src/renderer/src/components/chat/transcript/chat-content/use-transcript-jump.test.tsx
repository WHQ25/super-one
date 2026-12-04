/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'
import { MESSAGE_HIGHLIGHT_DURATION_MS } from '@/hooks/useMessageHighlight'
import { useMessageJumpStore } from '@/stores/message-jump'
import { useTranscriptJump } from './chat-transcript-body'

function textMessage(id: string, role: 'user' | 'assistant' = 'assistant'): ChatMessage {
  return {
    id,
    role,
    status: 'complete',
    providerId: role === 'user' ? 'local' : 'claude',
    createdAt: '2026-12-04T00:00:00.000Z',
    content: [{ type: 'text', text: `Body ${id}` }],
  }
}

describe('useTranscriptJump', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useMessageJumpStore.getState().clearJump()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('waits until history loads, jumps centered with highlight, and clears highlight after timeout', () => {
    const stopAutoScroll = vi.fn()
    const jumpTo = vi.fn()
    useMessageJumpStore.getState().requestSessionMessageJump('sess-1', 'm-2')

    const { result, rerender } = renderHook(
      ({ messages, hydrated }: { messages: ChatMessage[]; hydrated: boolean }) => useTranscriptJump({
        displayedSessionId: 'sess-1',
        displayMessages: messages,
        pendingJump: null,
        historyHydrated: hydrated,
        stopAutoScroll,
      }),
      { initialProps: { messages: [] as ChatMessage[], hydrated: false } },
    )

    result.current.transcriptRef.current = { jumpTo, topOf: () => null }
    expect(useMessageJumpStore.getState().pending).not.toBeNull()
    expect(jumpTo).not.toHaveBeenCalled()

    rerender({ messages: [textMessage('m-1', 'user'), textMessage('m-2', 'assistant')], hydrated: true })

    expect(stopAutoScroll).toHaveBeenCalledTimes(1)
    expect(jumpTo).toHaveBeenCalledWith('m-2', { align: 'center' })
    expect(result.current.highlightedMessageId).toBe('m-2')
    expect(result.current.highlightPhase).toBe('a')
    expect(useMessageJumpStore.getState().pending).toBeNull()

    act(() => {
      useMessageJumpStore.getState().requestSessionMessageJump('sess-1', 'm-2')
    })
    expect(result.current.highlightPhase).toBe('b')

    act(() => { vi.advanceTimersByTime(MESSAGE_HIGHLIGHT_DURATION_MS) })
    expect(result.current.highlightedMessageId).toBeNull()
  })

  it('resolves quiet heartbeat folded replies to the visible heartbeat notice row', () => {
    const jumpTo = vi.fn()
    const heartbeatNotice: ChatMessage = {
      id: 'notice-1',
      role: 'assistant',
      status: 'complete',
      providerId: 'system',
      createdAt: '2026-12-04T00:00:00.000Z',
      content: [],
      metadata: {
        botNotice: {
          kind: 'heartbeat',
          botId: 'bot-1',
          automationId: 'auto-1',
          name: 'Morning check',
          quiet: true,
          replyMessageIds: ['folded-reply-1'],
        },
      },
    }
    useMessageJumpStore.getState().requestSessionMessageJump('bot-sess', 'folded-reply-1')

    const { result, rerender } = renderHook(
      ({ messages }: { messages: ChatMessage[] }) => useTranscriptJump({
        displayedSessionId: 'bot-sess',
        displayMessages: messages,
        pendingJump: null,
        historyHydrated: true,
      }),
      { initialProps: { messages: [] as ChatMessage[] } },
    )
    result.current.transcriptRef.current = { jumpTo, topOf: () => null }

    useMessageJumpStore.getState().requestSessionMessageJump('bot-sess', 'folded-reply-1')
    rerender({ messages: [heartbeatNotice, textMessage('folded-reply-1', 'assistant')] })

    expect(jumpTo).toHaveBeenCalledWith('notice-1', { align: 'center' })
    expect(result.current.highlightedMessageId).toBe('notice-1')
  })

  it('clears pending jump when history is hydrated and target message does not exist', () => {
    useMessageJumpStore.getState().requestSessionMessageJump('sess-1', 'missing-msg')

    renderHook(() => useTranscriptJump({
      displayedSessionId: 'sess-1',
      displayMessages: [textMessage('m-1', 'user')],
      pendingJump: null,
      historyHydrated: true,
    }))

    expect(useMessageJumpStore.getState().pending).toBeNull()
  })
})
