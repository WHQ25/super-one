/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'
import { ForkButton } from './ForkButton'

const { handoffMock, handbackMock, mockState } = vi.hoisted(() => ({
  handoffMock: vi.fn(),
  handbackMock: vi.fn(),
  mockState: {
    activeProject: '/repo',
    projectSessions: {
      '/repo': {
        _activeSessionId: 's-1',
        sessions: [] as Array<{ sessionId: string; botSource?: { botId: string; name: string }; botControl?: 'bot' | 'user' }>,
        _sessions: {
          's-1': {
            messages: [
              { id: 'u1', role: 'user', content: [] },
              { id: 'a1', role: 'assistant', content: [] },
              { id: 'u2', role: 'user', content: [] },
              { id: 'a2', role: 'assistant', content: [] },
            ],
          },
        },
      },
    },
  },
}))

vi.mock('@/stores/chat', () => ({
  useChatStore: Object.assign(
    (selector: (s: typeof mockState) => unknown) => selector(mockState),
    { getState: () => mockState },
  ),
}))

vi.mock('@/lib/session-continuation', () => ({
  handoffToNewSession: handoffMock,
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

afterEach(() => {
  vi.clearAllMocks()
  mockState.projectSessions['/repo'].sessions = []
})

function msg(id: string): ChatMessage {
  return {
    id,
    role: 'assistant',
    content: [],
    status: 'complete',
    createdAt: '2026-01-01T00:00:00.000Z',
    providerId: 'claude',
  }
}

describe('ForkButton', () => {
  it('hands off without cutoff when triggered on the last message', async () => {
    const user = userEvent.setup()
    render(<ForkButton message={msg('a2')} />)

    await user.click(screen.getByTitle('tooltips.fork'))
    await user.click(await screen.findByText('sidebar.contextMenu.handOffToNewSession'))

    expect(handoffMock).toHaveBeenCalledWith('/repo', 's-1', undefined)
  })

  it('hands off with upToMessageId when triggered on an earlier message', async () => {
    const user = userEvent.setup()
    render(<ForkButton message={msg('a1')} />)

    await user.click(screen.getByTitle('tooltips.fork'))
    await user.click(await screen.findByText('sidebar.contextMenu.handOffToNewSession'))

    expect(handoffMock).toHaveBeenCalledWith('/repo', 's-1', 'a1')
  })

  it('hides handback option for non-bot sessions and bot-controlled sessions', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<ForkButton message={msg('a2')} />)
    await user.click(screen.getByTitle('tooltips.fork'))
    expect(screen.queryByText('sidebar.contextMenu.handbackToBot')).toBeNull()

    mockState.projectSessions['/repo'].sessions = [
      { sessionId: 's-1', botSource: { botId: 'b1', name: 'CI Bot' }, botControl: 'bot' },
    ]
    rerender(<ForkButton message={msg('a2')} />)
    expect(screen.queryByText('sidebar.contextMenu.handbackToBot')).toBeNull()
  })

  it('shows handback option for taken-over bot sessions and calls handbackWorkSession', async () => {
    const user = userEvent.setup()
    mockState.projectSessions['/repo'].sessions = [
      { sessionId: 's-1', botSource: { botId: 'b1', name: 'CI Bot' }, botControl: 'user' },
    ]
    handbackMock.mockResolvedValue({ botControl: 'bot' })
    const previousBots = window.app?.bots
    Object.assign(window, { app: { ...window.app, bots: { ...previousBots, handbackWorkSession: handbackMock } } })
    try {
      render(<ForkButton message={msg('a2')} />)
      await user.click(screen.getByTitle('tooltips.fork'))
      await user.click(await screen.findByText('sidebar.contextMenu.handbackToBot'))
      expect(handbackMock).toHaveBeenCalledWith('s-1', 'a2')
    } finally {
      Object.assign(window, { app: { ...window.app, bots: previousBots } })
    }
  })
})
