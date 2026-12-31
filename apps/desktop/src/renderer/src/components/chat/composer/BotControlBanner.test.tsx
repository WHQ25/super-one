/** @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultPerSessionState, createDefaultProjectState, hydrateScopedSession, useChatStore } from '@/stores/chat'
import { SessionScopeProvider } from '@/stores/chat-store/session-scope'
import { useAppStore } from '@/stores/app'
import { botApiFixture } from '@/components/bots/bot-api-fixture'
import { botFixture } from '@/components/sidebar/bot-fixtures'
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

  it('calls onOpenBot when bot avatar or name is clicked, but not on surrounding text', () => {
    const onOpenBot = vi.fn()
    const onTakeOver = vi.fn()
    render(
      <BotControlBanner
        botSource={{ botId: 'b1', name: 'CI Bot', avatar: { preset: 'orb', color: '#10b981' } }}
        onOpenBot={onOpenBot}
        onTakeOver={onTakeOver}
      />,
    )

    const botButton = screen.getByRole('button', { name: 'CI Bot' })
    const avatar = botButton.querySelector('svg') ?? botButton.firstElementChild!
    fireEvent.click(avatar)
    fireEvent.click(screen.getByText('CI Bot'))
    expect(onOpenBot).toHaveBeenCalledTimes(2)
    expect(onTakeOver).not.toHaveBeenCalled()

    const statusText = screen.getByText(/is currently using this session\./)
    expect(statusText.closest('button')).toBeNull()
    fireEvent.click(statusText)
    expect(onOpenBot).toHaveBeenCalledTimes(2)
    expect(onTakeOver).not.toHaveBeenCalled()
  })

  it('disables both buttons while busy', () => {
    render(
      <BotControlBanner
        botSource={{ botId: 'b1', name: 'CI Bot' }}
        busy
        onOpenBot={() => {}}
        onTakeOver={() => {}}
      />,
    )

    expect(screen.getByRole('button', { name: 'CI Bot' })).toBeDisabled()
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

  it('opens the bot in Bot mode when clicking the bot avatar or name in ChatComposerShell', async () => {
    useAppStore.setState({ sidebarWorkspace: 'sessions', lastBotTarget: null })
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

    const openHomeMock = vi.fn().mockResolvedValue({ projectPath: '/bots/ci', sessionId: 'home-1' })
    const previousBots = window.app.bots
    Object.assign(window.app, { bots: { ...previousBots, openHome: openHomeMock } })
    try {
      render(<ChatComposerShell showTodoPopup={false} autoFocusOnMount={false} />)
      fireEvent.click(screen.getByRole('button', { name: 'CI Bot' }))
      await waitFor(() => expect(openHomeMock).toHaveBeenCalledWith('b1'))
      await waitFor(() => expect(useAppStore.getState().sidebarWorkspace).toBe('bots'))
      expect(useAppStore.getState().lastBotTarget).toEqual({ kind: 'bot', botId: 'b1' })
    } finally {
      Object.assign(window.app, { bots: previousBots })
    }
  })

  it('hides the composer behind BotControlBanner on first open of a scoped bot-controlled session on an unvisited project', async () => {
    const previousGetSession = window.environment.getSession
    const getSessionMock = vi.fn().mockResolvedValue({
      sessionId: 'work-unvisited',
      title: 'Fix CI',
      harnessId: 'claude',
      updatedAt: Date.parse('2026-02-01T00:00:00.000Z'),
      botSource: { botId: 'b1', name: 'CI Bot', avatar: { preset: 'orb', color: '#10b981' } },
      botControl: 'bot',
    })
    window.environment.getSession = getSessionMock
    try {
      hydrateScopedSession('/unvisited/project', 'work-unvisited')
      render(
        <SessionScopeProvider value={{ projectPath: '/unvisited/project', sessionId: 'work-unvisited', plainSession: true }}>
          <ChatComposerShell showTodoPopup={false} autoFocusOnMount={false} />
        </SessionScopeProvider>,
      )

      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('CI Bot is currently using this session.'))
      expect(screen.getByRole('button', { name: 'Take over' })).toBeInTheDocument()
    } finally {
      window.environment.getSession = previousGetSession
    }
  })

  it('locks a plainSession bot home session behind BotControlBanner and unlocks locally without calling takeOverWorkSession', async () => {
    const bot = botFixture({
      id: 'b-home',
      name: 'Home Bot',
      homePath: '/bots/b-home',
      homeSessionId: 'home-1',
      homeSessions: [{ sessionId: 'home-1', title: 'Main Home' }],
    })
    const takeOverMock = vi.fn().mockResolvedValue({ botControl: 'user' })
    const previousBots = window.app.bots
    const previousEnabled = useAppStore.getState().experimentalBotsEnabled
    Object.assign(window.app, {
      bots: {
        ...botApiFixture([bot]),
        takeOverWorkSession: takeOverMock,
      },
    })
    useAppStore.setState({ experimentalBotsEnabled: true })
    const project = createDefaultProjectState()
    project._activeSessionId = 'bot-home:b-home'
    project._sessions['home-1'] = createDefaultPerSessionState()
    useChatStore.setState({ activeProject: '/bots/b-home', projectSessions: { '/bots/b-home': project } })
    try {
      render(
        <SessionScopeProvider value={{ projectPath: '/bots/b-home', sessionId: 'home-1', plainSession: true }}>
          <ChatComposerShell showTodoPopup={false} autoFocusOnMount={false} />
        </SessionScopeProvider>,
      )

      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Home Bot is currently using this session.'))
      fireEvent.click(screen.getByRole('button', { name: 'Take over' }))
      await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
      expect(takeOverMock).not.toHaveBeenCalled()
    } finally {
      useAppStore.setState({ experimentalBotsEnabled: previousEnabled })
      Object.assign(window.app, { bots: previousBots })
    }
  })
})
