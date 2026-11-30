/** @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import { BotControlBanner } from './BotControlBanner'
import { ChatComposerShell } from './ChatComposerShell'

beforeAll(() => {
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } })
  window.app.collaborationMailbox = { list: async () => [], onChanged: () => () => {} }
})

beforeEach(() => {
  useChatStore.setState({ projectSessions: {}, activeProject: null })
})

describe('BotControlBanner', () => {
  it('renders bot name and calls onTakeOver when Take over is clicked', () => {
    const onTakeOver = vi.fn()
    render(
      <BotControlBanner
        botSource={{ botId: 'b1', name: 'CI Bot', avatar: { preset: 'orb', color: '#10b981' } }}
        onTakeOver={onTakeOver}
      />,
    )

    expect(screen.getByRole('status')).toHaveTextContent('CI Bot is currently using this session.')
    fireEvent.click(screen.getByRole('button', { name: 'Take over' }))
    expect(onTakeOver).toHaveBeenCalledOnce()
  })

  it('disables the Take over button while busy', () => {
    render(
      <BotControlBanner
        botSource={{ botId: 'b1', name: 'CI Bot' }}
        busy
        onTakeOver={() => {}}
      />,
    )

    expect(screen.getByRole('button', { name: 'Take over' })).toBeDisabled()
  })
})

describe('ChatComposerShell bot control lock', () => {
  it('locks the composer when botControl is bot and unlocks after clicking Take over', async () => {
    const project = createDefaultProjectState()
    project._activeSessionId = 'work-1'
    project._sessions['work-1'] = createDefaultPerSessionState()
    project.sessions = [{
      sessionId: 'work-1',
      title: 'Fix CI',
      lastActiveAt: '2026-01-01',
      messageCount: 1,
      botSource: { botId: 'b1', name: 'CI Bot', avatar: { preset: 'orb', color: '#10b981' } },
      botControl: 'bot',
    }]
    useChatStore.setState({ activeProject: '/work/app', projectSessions: { '/work/app': project } })

    const takeOverMock = vi.fn().mockResolvedValue({ botControl: 'user' })
    const previousBots = window.app.bots
    Object.assign(window.app, { bots: { ...previousBots, takeOverWorkSession: takeOverMock } })
    try {
      render(<ChatComposerShell showTodoPopup={false} autoFocusOnMount={false} />)
      expect(screen.getByRole('status')).toHaveTextContent('CI Bot is currently using this session.')
      fireEvent.click(screen.getByRole('button', { name: 'Take over' }))
      await waitFor(() => expect(takeOverMock).toHaveBeenCalledWith('work-1'))
      await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    } finally {
      Object.assign(window.app, { bots: previousBots })
    }
  })
})
