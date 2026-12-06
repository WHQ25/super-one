/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { SwarmBoardSnapshot } from '@superone/shared/swarm-board-types'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('streamdown', () => ({
  Streamdown: ({ children }: { children: string }) => <div>{children}</div>,
}))

vi.mock('@/components/chat/chat-shared', () => ({
  streamdownComponents: {},
  streamdownControls: {},
  streamdownLinkSafety: {},
  streamdownPlugins: [],
  streamdownRehypePlugins: [],
}))

import { SwarmGraphTab } from './SwarmGraphTab'

function makeMultiPhaseSnapshot(): SwarmBoardSnapshot {
  return {
    sessionId: 'sess-replay',
    title: 'Multi-Phase',
    isLive: true,
    headSeq: 4,
    planHistory: [
      {
        stepIndex: 1,
        plan: {
          threads: [{ id: 't-phase1', title: 'Phase 1 Audit', tasks: ['auditor'] }],
        },
      },
      {
        stepIndex: 5,
        plan: {
          threads: [{ id: 't-phase2', title: 'Phase 2 Build', tasks: ['builder'] }],
        },
      },
    ],
    plan: {
      threads: [{ id: 't-phase2', title: 'Phase 2 Build', tasks: ['builder'] }],
    },
    members: [
      { name: 'coordinator', conversationId: 'c0', role: 'coordinator', killed: false, isWorking: false },
      { name: 'auditor', conversationId: 'c1', role: 'worker', killed: true, isWorking: false },
      { name: 'builder', conversationId: 'c2', role: 'worker', killed: false, isWorking: true },
    ],
    messages: [
      { seq: 1, agent: 'coordinator', text: '@auditor start audit', mentions: ['auditor'], isDone: false },
      { seq: 2, agent: 'auditor', text: '@coordinator [done] audit finished', mentions: ['coordinator'], isDone: true },
      { seq: 3, agent: 'coordinator', text: '@builder start build', mentions: ['builder'], isDone: false },
      { seq: 4, agent: 'builder', text: '@coordinator working on build', mentions: ['coordinator'], isDone: false },
    ],
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

describe('SwarmGraphTab', () => {
  it('shows earlier phase workspaces and preserves paused cursor during playback', () => {
    const snapshot = makeMultiPhaseSnapshot()
    const { rerender } = render(<SwarmGraphTab snapshot={snapshot} />)

    expect(screen.getByText('Phase 1 Audit')).toBeTruthy()
    expect(screen.getByText('Phase 2 Build')).toBeTruthy()
    expect(screen.getByText(/4 of 4/)).toBeTruthy()

    fireEvent.click(screen.getByLabelText('Play'))
    act(() => {
      vi.advanceTimersByTime(1850)
    })
    expect(screen.getByText(/2 of 4/)).toBeTruthy()

    fireEvent.click(screen.getByLabelText('Pause'))
    expect(screen.getByText(/2 of 4/)).toBeTruthy()
    expect(screen.getByText('Phase 1 Audit')).toBeTruthy()
    expect(screen.getByText('Phase 2 Build')).toBeTruthy()

    const updated: SwarmBoardSnapshot = {
      ...snapshot,
      headSeq: 5,
      messages: [
        ...snapshot.messages,
        { seq: 5, agent: 'builder', text: '@coordinator [done] build complete', mentions: ['coordinator'], isDone: true },
      ],
    }
    rerender(<SwarmGraphTab snapshot={updated} />)
    expect(screen.getByText(/2 of 5/)).toBeTruthy()

    fireEvent.click(screen.getByLabelText('Latest'))
    expect(screen.getByText(/5 of 5/)).toBeTruthy()
  })
})
