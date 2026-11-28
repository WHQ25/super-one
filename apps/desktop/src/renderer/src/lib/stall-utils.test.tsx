/** @vitest-environment jsdom */

import { renderHook, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from '@/stores/chat'
import { createDefaultPerSessionState, createDefaultProjectState } from '@/stores/chat-store/defaults'
import { readSessionStallLastEventAt, useStallLevel } from './stall-utils'

/**
 * A row that only needs a stall level must not *subscribe* to `lastEventAt` —
 * that field is rewritten on every content delta, so subscribing re-renders the
 * row at stream frequency. The getter form lets a caller read the value lazily
 * inside the hook's own 1s tick instead.
 */
describe('useStallLevel with a lazy source', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('reads the getter on each tick rather than on each render', () => {
    let now = Date.now()
    vi.setSystemTime(now)
    const read = vi.fn(() => now)

    const { result } = renderHook(() => useStallLevel(true, read))
    expect(result.current).toBe('normal')

    const callsAfterMount = read.mock.calls.length
    expect(callsAfterMount).toBeGreaterThan(0)

    act(() => { vi.advanceTimersByTime(1000) })
    expect(read.mock.calls.length).toBeGreaterThan(callsAfterMount)
  })

  it('escalates to warning then critical as the getter value ages', () => {
    const start = Date.now()
    vi.setSystemTime(start)
    const read = () => start

    const { result } = renderHook(() => useStallLevel(true, read))
    expect(result.current).toBe('normal')

    act(() => { vi.setSystemTime(start + 61_000); vi.advanceTimersByTime(1000) })
    expect(result.current).toBe('warning')

    act(() => { vi.setSystemTime(start + 121_000); vi.advanceTimersByTime(1000) })
    expect(result.current).toBe('critical')
  })

  it('still accepts a plain number so existing callers are unaffected', () => {
    const start = Date.now()
    vi.setSystemTime(start)

    const { result } = renderHook(() => useStallLevel(true, start - 130_000))
    expect(result.current).toBe('critical')
  })

  it('reports normal and stops ticking while inactive', () => {
    const read = vi.fn(() => Date.now() - 200_000)

    const { result } = renderHook(() => useStallLevel(false, read))
    expect(result.current).toBe('normal')

    read.mockClear()
    act(() => { vi.advanceTimersByTime(3000) })
    expect(read).not.toHaveBeenCalled()
  })
})

describe('useStallLevel during active extended thinking (#227)', () => {
  const PROJECT = '/test/project'
  const SID = 'session-thinking'

  function seedSession(
    lastEventAt: number,
    content: Array<Record<string, unknown>>,
    status: 'streaming' | 'idle' = 'streaming',
  ) {
    const session = {
      ...createDefaultPerSessionState(),
      status,
      lastEventAt,
      messages: [
        {
          id: 'msg-1',
          role: 'assistant' as const,
          status: status === 'streaming' ? ('streaming' as const) : ('complete' as const),
          content: content as never,
          createdAt: new Date(lastEventAt).toISOString(),
        },
      ],
    }
    const project = {
      ...createDefaultProjectState(),
      _activeSessionId: SID,
      _sessions: { [SID]: session },
    }
    useChatStore.setState({
      activeProject: PROJECT,
      projectSessions: { [PROJECT]: project },
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    useChatStore.setState({ activeProject: null, projectSessions: {} })
  })

  it('stays normal when the active streaming turn is in a thinking block past 120s', () => {
    const now = Date.now()
    vi.setSystemTime(now)
    seedSession(now - 150_000, [
      { type: 'thinking', thinking: 'Still working out the wordmark layout...' },
    ])

    const { result } = renderHook(() => useStallLevel(true))
    expect(result.current).toBe('normal')
    expect(readSessionStallLastEventAt(PROJECT, SID)).toBe(0)
  })

  it('stays normal when a subagent block interleaves after the main thinking block', () => {
    const now = Date.now()
    vi.setSystemTime(now)
    seedSession(now - 150_000, [
      { type: 'thinking', thinking: 'Reasoning deeply...' },
      { type: 'text', text: 'Subagent progress', parentToolUseId: 'toolu_sub_1' },
    ])

    const { result } = renderHook(() => useStallLevel(true))
    expect(result.current).toBe('normal')
  })

  it('still escalates to critical when text or tool output stalls after thinking', () => {
    const now = Date.now()
    vi.setSystemTime(now)
    seedSession(now - 150_000, [
      { type: 'thinking', thinking: 'Finished reasoning.' },
      { type: 'text', text: 'Partial answer...' },
    ])

    const { result } = renderHook(() => useStallLevel(true))
    expect(result.current).toBe('critical')
    expect(readSessionStallLastEventAt(PROJECT, SID)).toBe(now - 150_000)
  })

  it('still escalates to critical when a turn hangs before any block arrives', () => {
    const now = Date.now()
    vi.setSystemTime(now)
    seedSession(now - 150_000, [])

    const { result } = renderHook(() => useStallLevel(true))
    expect(result.current).toBe('critical')
  })
})
