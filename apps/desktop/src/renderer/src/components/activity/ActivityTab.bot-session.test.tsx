/** @vitest-environment jsdom */

import { cleanup, fireEvent, render } from '@testing-library/react'
import type { IDockviewPanelHeaderProps } from 'dockview-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from '@/stores/chat'
import { useRealtimeCallStore } from '@/stores/realtime-call'
import { botFixture } from '@/components/sidebar/bot-fixtures'
import { BotHomeTab, BotSessionTab } from './ActivityTab'

const mocks = vi.hoisted(() => ({
  bot: null as ReturnType<typeof botFixture> | null,
  maximizeBotWorkSession: vi.fn(),
}))

vi.mock('@/components/bots/use-active-bot', () => ({
  useBotForSession: () => mocks.bot,
  useBotForProject: () => mocks.bot,
  useActiveBot: () => mocks.bot,
  isBotDmSession: () => false,
}))

vi.mock('@/stores/bot-session-maximize', () => ({
  maximizeBotWorkSession: mocks.maximizeBotWorkSession,
}))

function createHeaderProps(projectPath: string, sessionId: string): IDockviewPanelHeaderProps<{ projectPath: string; sessionId: string }> {
  return {
    api: {
      id: 'panel-1',
      title: 'Fallback Session',
      isActive: true,
      group: { id: 'group-1', element: document.createElement('div') } as never,
      onDidActiveChange: () => ({ dispose: () => {} }),
      onDidTitleChange: () => ({ dispose: () => {} }),
      close: vi.fn(),
    } as never,
    containerApi: {} as never,
    params: { projectPath, sessionId },
    tabLocation: 'header',
  }
}

describe('BotSessionTab', () => {
  beforeEach(() => {
    mocks.bot = botFixture({
      id: 'bot-1',
      name: 'SuperBot',
      harnessId: 'claude',
      homePath: '/bots/home',
      homeSessionId: 'home-1',
      workSessions: [{ sessionId: 'ws-1', projectPath: '/bots/work', title: 'Work task' }],
    })
    mocks.maximizeBotWorkSession.mockReset()
    useRealtimeCallStore.setState({ sessionId: null, state: 'idle' })
    useChatStore.setState({ projectSessions: {} })
  })

  afterEach(cleanup)

  it('uses Maximize icon and triggers maximizeBotWorkSession', () => {
    const { container } = render(<BotSessionTab {...createHeaderProps('/bots/work', 'ws-1')} />)
    const maximizeSvg = container.querySelector('svg.lucide-maximize')
    expect(maximizeSvg).not.toBeNull()
    expect(container.querySelector('svg.lucide-maximize-2')).toBeNull()
    const maximizeBtn = maximizeSvg?.closest('button')
    expect(maximizeBtn).not.toBeNull()

    fireEvent.click(maximizeBtn!)
    expect(mocks.maximizeBotWorkSession).toHaveBeenCalledWith({
      botId: 'bot-1',
      botName: 'SuperBot',
      homePath: '/bots/home',
      homeSessionId: 'home-1',
      workProjectPath: '/bots/work',
      workSessionId: 'ws-1',
      workTitle: 'Work task',
    })
  })

  it('renders live status-aware harness icon from chat store session state', () => {
    useChatStore.setState({
      projectSessions: {
        '/bots/work': {
          sessions: [{
            sessionId: 'ws-1',
            title: 'Live Work Title',
            lastActiveAt: '2026-01-01T00:00:00Z',
            provider: 'claude',
            messageCount: 1,
          }],
          _sessions: {
            'ws-1': { status: 'streaming' } as never,
          },
          unseenCompletedSessions: new Set(),
        } as never,
      },
    })

    const { container } = render(<BotSessionTab {...createHeaderProps('/bots/work', 'ws-1')} />)
    expect(container.textContent).toContain('Live Work Title')
    expect(container.querySelector('.claude-session-jump')).not.toBeNull()
  })

  it('falls back to bot harnessId when session metadata is missing and MessageSquare when unknown', () => {
    const { container, rerender } = render(<BotSessionTab {...createHeaderProps('/bots/work', 'ws-1')} />)
    expect(container.querySelector('.claude-session-idle-stage')).not.toBeNull()

    mocks.bot = null
    rerender(<BotSessionTab {...createHeaderProps('/bots/work', 'ws-unknown')} />)
    expect(container.querySelector('svg.lucide-message-square')).not.toBeNull()
  })
})

describe('BotHomeTab', () => {
  afterEach(cleanup)

  it('closes the panel when its hover close button is clicked', () => {
    const close = vi.fn()
    const props: IDockviewPanelHeaderProps<{ botId: string }> = {
      api: {
        id: 'bot-home:bot-1',
        title: 'SuperBot',
        isActive: true,
        group: { id: 'group-1', element: document.createElement('div') } as never,
        onDidActiveChange: () => ({ dispose: () => {} }),
        onDidTitleChange: () => ({ dispose: () => {} }),
        close,
      } as never,
      containerApi: {} as never,
      params: { botId: 'bot-1' },
      tabLocation: 'header',
    }
    const { container } = render(<BotHomeTab {...props} />)
    const closeBtn = container.querySelector('button[aria-label="Close"]')
    expect(closeBtn).not.toBeNull()
    fireEvent.click(closeBtn!)
    expect(close).toHaveBeenCalledOnce()
  })
})
