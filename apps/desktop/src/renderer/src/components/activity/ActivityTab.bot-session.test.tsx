/** @vitest-environment jsdom */

import { cleanup, fireEvent, render } from '@testing-library/react'
import type { IDockviewPanelHeaderProps } from 'dockview-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from '@/stores/chat'
import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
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

function createHeaderProps(
  projectPath: string,
  sessionId: string,
  extra?: { preferVoiceView?: boolean; readOnly?: boolean },
): IDockviewPanelHeaderProps<{ projectPath: string; sessionId: string; preferVoiceView?: boolean; readOnly?: boolean }> {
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
    params: { projectPath, sessionId, ...extra },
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
    useCodexRealtimeViewStore.setState({ sessions: {} })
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

  it('shows AudioLines/MessageSquare leading icon by view and keeps fixed ArrowLeftRight switch icon', () => {
    mocks.bot = botFixture({
      id: 'bot-1',
      name: 'SuperBot',
      harnessId: 'codex',
      homePath: '/bots/home',
      homeSessionId: 'home-1',
    })
    useCodexRealtimeViewStore.getState().setTimeline('ws-1', {
      segments: [{ id: 's1', sourceItemId: 'i1', realtimeSessionId: 'voice', role: 'user', text: 'hi' }],
      threadMessages: [],
      activeRealtimeSessionId: null,
      hasTimeline: true,
    })

    const { container } = render(
      <BotSessionTab {...createHeaderProps('/bots/work', 'ws-1', { preferVoiceView: true, readOnly: true })} />,
    )
    expect(container.querySelector('svg.lucide-audio-lines')).not.toBeNull()
    expect(container.querySelector('svg.lucide-message-square')).toBeNull()
    const toggleBtn = container.querySelector('button[aria-pressed="true"]')
    expect(toggleBtn).not.toBeNull()
    expect(toggleBtn?.querySelector('svg.lucide-arrow-left-right')).not.toBeNull()

    fireEvent.click(toggleBtn!)
    expect(useCodexRealtimeViewStore.getState().sessions['ws-1']?.view).toBe('thread')
    expect(container.querySelector('svg.lucide-message-square')).not.toBeNull()
    expect(container.querySelector('svg.lucide-audio-lines')).toBeNull()
    const switchedToggleBtn = container.querySelector('button[aria-pressed="false"]')
    expect(switchedToggleBtn).not.toBeNull()
    expect(switchedToggleBtn?.querySelector('svg.lucide-arrow-left-right')).not.toBeNull()
  })

  it('uses dock maximize instead of maximizeBotWorkSession when readOnly is true', () => {
    const { container } = render(
      <BotSessionTab {...createHeaderProps('/bots/work', 'ws-1', { preferVoiceView: true, readOnly: true })} />,
    )
    const maximizeBtn = container.querySelector('svg.lucide-maximize')?.closest('button')
    expect(maximizeBtn).not.toBeNull()
    fireEvent.click(maximizeBtn!)
    expect(mocks.maximizeBotWorkSession).not.toHaveBeenCalled()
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
