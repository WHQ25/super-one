/** @vitest-environment jsdom */

import { createRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'
import type { BotSummary } from '@superone/shared/bot'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { transcriptView } from '@superone/shared/transcript-segments'
import { botFixture } from '@/components/sidebar/bot-fixtures'
import { useBotHomeStore } from '@/stores/bot-home-store'
import { createDefaultProjectState, SessionScopeProvider, useChatStore } from '@/stores/chat'

const mocks = vi.hoisted(() => ({
  botByProject: new Map<string, BotSummary>(),
}))

vi.mock('@/components/bots/use-active-bot', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/bots/use-active-bot')>()
  return {
    ...actual,
    useBotForProject: (projectPath: string | null | undefined) => (
      projectPath ? (mocks.botByProject.get(projectPath) ?? null) : null
    ),
  }
})

vi.mock('../ChatMessage', () => ({
  ChatMessage: ({ message, hideUserActions }: { message: ChatMessage; hideUserActions?: boolean }) => (
    <div data-testid="plain-chat-message" data-hide-user-actions={hideUserActions ? 'true' : 'false'}>{message.id}</div>
  ),
  CompactingIndicator: () => null,
  CompactIndicator: () => null,
  parseCompactMarker: () => null,
  parseTurnMetaMarker: () => null,
  isRedundantTurnSummaryMarker: () => false,
  TurnMetaIndicator: () => null,
  RecappingIndicator: () => null,
}))

vi.mock('./BotDmMessageRow', () => ({
  BotDmMessageRow: ({ bot, message }: { bot: BotSummary; message: ChatMessage }) => (
    <div data-testid="bot-dm-message" data-bot-id={bot.id}>{message.id}</div>
  ),
  botDmExecutionStatus: () => null,
  hasBotDmVisibleContent: () => true,
}))

vi.mock('@/components/bots/BotEmptyState', () => ({
  BotEmptyState: ({ bot }: { bot: BotSummary }) => (
    <div data-testid="bot-empty-state" data-bot-id={bot.id} />
  ),
}))

vi.mock('../../chat-suggestions/ChatSuggestions', () => ({
  ChatSuggestions: () => <div data-testid="chat-suggestions" />,
}))

vi.mock('../SessionProviderState', () => ({
  SessionProviderState: () => <div data-testid="session-provider-state" />,
}))

vi.mock('../ChatScrollIndicator', () => ({
  ChatScrollIndicator: () => <div data-testid="chat-scroll-indicator" />,
}))

vi.mock('../RemoteTranscriptChrome', () => ({
  RemoteTranscriptChrome: () => null,
  RemoteTranscriptEdges: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

vi.mock('../../SelectionContextMenu', () => ({
  SelectionContextMenuZone: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}))

vi.mock('../VirtualTranscriptList', () => ({
  VirtualTranscriptList: ({ items }: { items: Array<{ id: string; content: React.ReactNode }> }) => (
    <div>{items.map((item) => <div key={item.id}>{item.content}</div>)}</div>
  ),
}))

vi.mock('@superone/ui/components/ui/scroll-area', () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

import { ChatTranscriptBody } from './chat-transcript-body'

const BOT_HOME = '/bots/superbot'
const BOT_DM_SESSION = 'bot-dm-1'

function makeMessages(): ChatMessage[] {
  return [
    {
      id: 'u-1',
      role: 'user',
      status: 'complete',
      providerId: 'claude',
      createdAt: '2026-01-01T00:00:00.000Z',
      content: [{ type: 'text', text: 'hello bot' }],
    },
    {
      id: 'a-1',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      createdAt: '2026-01-01T00:00:01.000Z',
      content: [{ type: 'text', text: 'hello user' }],
    },
  ]
}

function renderBody(messages: ChatMessage[], sessionId = BOT_DM_SESSION) {
  const { rows } = transcriptView(messages)
  return (
    <ChatTranscriptBody
      displayedSessionId={sessionId}
      scrollViewportRef={createRef<HTMLDivElement>()}
      transcriptRef={createRef()}
      showScrollButton={false}
      liquidGlass={false}
      displayMessages={messages}
      rows={rows}
      dateSeparatorAt={new Map()}
      modelCatalog={[]}
      outline={[]}
      messageTop={() => null}
      jumpToMessage={vi.fn()}
      historyHydrated
      hasRealtimeTimeline={false}
      sessionStatus="idle"
      awaitingAssistantReply={false}
      apiRetry={null}
      sideChatParentId={null}
      realtimeStarting={false}
      awaitingRealtimeTimeline={false}
      draftMode={false}
      onRetry={vi.fn()}
      queuedMessages={[]}
      canStartCodexQueue={false}
      canSteerQueue={false}
      queueTarget={undefined}
      startQueuedMessages={vi.fn()}
      steerQueuedMessage={vi.fn()}
      editQueuedMessage={vi.fn()}
      deleteQueuedMessage={vi.fn()}
      isCompacting={false}
      compactingStartedAt={null}
      compactError={null}
      dismissCompactError={vi.fn()}
      isRecapping={false}
    />
  )
}

beforeEach(() => {
  mocks.botByProject.clear()
  useBotHomeStore.setState({ byBotId: {} })
  mocks.botByProject.set(
    BOT_HOME,
    botFixture({ id: 'bot-1', name: 'SuperBot', homePath: BOT_HOME, homeSessionId: BOT_DM_SESSION }),
  )
  const project = createDefaultProjectState()
  project._activeSessionId = BOT_DM_SESSION
  useChatStore.setState({
    activeProject: BOT_HOME,
    projectSessions: { [BOT_HOME]: project },
  })
})

afterEach(() => {
  cleanup()
})

describe('ChatTranscriptBody bot DM fallback outside SessionScopeProvider', () => {
  it('renders BotDmMessageRow and omits plain session chrome when unscoped on an active bot project', () => {
    render(renderBody(makeMessages()))

    expect(screen.getAllByTestId('bot-dm-message')).toHaveLength(2)
    expect(screen.queryByTestId('plain-chat-message')).toBeNull()
    expect(screen.queryByTestId('session-provider-state')).toBeNull()
    expect(screen.queryByTestId('chat-scroll-indicator')).toBeNull()
  })

  it('renders BotEmptyState when unscoped and the bot DM has no messages yet', () => {
    render(renderBody([]))

    expect(screen.getByTestId('bot-empty-state')).toHaveAttribute('data-bot-id', 'bot-1')
    expect(screen.queryByTestId('chat-suggestions')).toBeNull()
  })

  it('keeps plainSession scopes on ordinary ChatMessage rows', () => {
    render(
      <SessionScopeProvider value={{ projectPath: BOT_HOME, sessionId: BOT_DM_SESSION, plainSession: true }}>
        {renderBody(makeMessages())}
      </SessionScopeProvider>,
    )

    expect(screen.getAllByTestId('plain-chat-message')).toHaveLength(2)
    expect(screen.queryByTestId('bot-dm-message')).toBeNull()
  })

  it('shows read-only empty state instead of suggestions and hides user actions when readOnly is true', () => {
    render(
      <SessionScopeProvider value={{ projectPath: BOT_HOME, sessionId: 'voice-1', plainSession: true, readOnly: true }}>
        {renderBody([], 'voice-1')}
      </SessionScopeProvider>,
    )

    expect(screen.getByRole('status')).toHaveTextContent('No session activity recorded.')
    expect(screen.queryByTestId('chat-suggestions')).toBeNull()
    expect(screen.queryByTestId('bot-empty-state')).toBeNull()

    cleanup()

    render(
      <SessionScopeProvider value={{ projectPath: BOT_HOME, sessionId: 'voice-1', plainSession: true, readOnly: true }}>
        {renderBody(makeMessages(), 'voice-1')}
      </SessionScopeProvider>,
    )

    for (const row of screen.getAllByTestId('plain-chat-message')) {
      expect(row).toHaveAttribute('data-hide-user-actions', 'true')
    }
  })

  it('keeps multi-session BotWorkingStatusLine visible after an interleaved assistant reply and expands to show step counts', () => {
    useBotHomeStore.setState({
      byBotId: {
        'bot-1': {
          botId: 'bot-1',
          projectPath: BOT_HOME,
          runtime: null,
          entries: [],
          tasks: [],
          activeActivities: [
            {
              sessionId: 'sess-1',
              environmentId: 'local',
              projectPath: BOT_HOME,
              harnessId: 'claude',
              title: '修复登录超时',
              startedAt: new Date(Date.now() - 65_000).toISOString(),
              updatedAt: new Date().toISOString(),
              signal: {
                source: 'todo',
                kind: 'custom',
                text: '正在修改重试逻辑',
                todoStep: { current: 2, total: 5 },
              },
            },
            {
              sessionId: 'sess-2',
              environmentId: 'local',
              projectPath: BOT_HOME,
              harnessId: 'codex',
              title: '调研竞品定价',
              startedAt: new Date(Date.now() - 20_000).toISOString(),
              updatedAt: new Date().toISOString(),
              signal: {
                source: 'tool',
                kind: 'browse_web',
                target: 'linear.app',
              },
            },
          ],
          pendingInteractions: [],
          suggestions: [],
          activeRevision: null,
          lastWorkingRevision: null,
          unreadCount: 0,
          readPosition: 0,
          latestChangeSeq: 1,
          hasMore: false,
          nextBeforePosition: null,
        },
      },
    })

    const { container } = render(renderBody(makeMessages(), botHomeIdFor('bot-1')))

    const toggle = container.querySelector('[data-bot-working-toggle]') as HTMLButtonElement
    expect(toggle).not.toBeNull()
    expect(toggle.textContent).toContain('正在修改重试逻辑')
    expect(toggle.textContent).not.toContain('(2/5)')
    expect(container.querySelector('[data-bot-working-count]')?.textContent).toBe('1/2')

    fireEvent.click(toggle)
    expect(container.querySelectorAll('[data-bot-activity-row]')).toHaveLength(2)
    expect(container.querySelector('[data-bot-activity-text]')?.textContent).toBe('正在修改重试逻辑 (2/5)')
  })
})
