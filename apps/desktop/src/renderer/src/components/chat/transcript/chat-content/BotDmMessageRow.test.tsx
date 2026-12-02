// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'
import type { ChatMessage } from '@superone/shared/agent-types'
import { BOT_AVATAR_PRESETS } from '@superone/shared/bot'
import { BotMascotAvatar, resolveBotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import {
  BotChatBotBubble,
  BotChatMessageBubble,
  BotChatUserBubble,
  BotWorkingStatusBubble,
  splitMarkdownProseSegments,
} from '@superone/chat-view/presenters/BotChatTranscript'
import { BotDmMessageRow, botDmExecutionStatus, hasBotDmVisibleContent } from './BotDmMessageRow'
import { useBotReactionsStore } from './bot-reactions-store'
import { useBotSelectionStore } from './bot-selection-store'
import { botFixture } from '@/components/sidebar/bot-fixtures'

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts?.activity ? `${key}:${String(opts.activity)}` : key) as never

describe('BotMascotAvatar', () => {
  it('renders all 6 SVG presets and reacts to states', () => {
    for (const preset of BOT_AVATAR_PRESETS) {
      const { container } = render(
        <BotMascotAvatar
          bot={{ name: 'TestBot', avatar: { preset, color: '#6366f1' } }}
          state="working"
        />,
      )
      const root = container.querySelector('[data-bot-avatar]')
      expect(root?.getAttribute('data-bot-avatar')).toBe(preset)
      expect(root?.getAttribute('data-bot-state')).toBe('working')
      expect(container.querySelector('svg')).not.toBeNull()
    }
  })

  it('defaults legacy emoji 🤖 or missing avatar to a mascot preset', () => {
    const mainResolved = resolveBotAvatar({ name: 'SuperBot', isMain: true, avatar: { emoji: '🤖' } })
    expect(mainResolved.preset).toBe('visor')
    expect(mainResolved.customEmoji).toBeUndefined()

    const customResolved = resolveBotAvatar({ name: 'Rocket', avatar: { emoji: '🚀' } })
    expect(customResolved.customEmoji).toBe('🚀')
  })
})

describe('BotChatTranscript & BotDmMessageRow helpers', () => {
  it('hides ordinary tool_use and thinking in Bot DM even while streaming, keeps widget_show, and shows working status without trailing prose', () => {
    const bot = botFixture({ name: 'SuperBot', isMain: true })
    const streamingToolTurn: ChatMessage[] = [
      { id: 'u1', role: 'user', status: 'complete', providerId: 'claude', content: [{ type: 'text', text: 'Check tests' }], createdAt: '2026-01-01T00:00:00Z' },
      {
        id: 'a1',
        role: 'assistant',
        status: 'streaming',
        providerId: 'claude',
        content: [
          { type: 'thinking', thinking: 'Let me check' },
          { type: 'tool_use', toolUseId: 't1', toolName: 'Bash', input: JSON.stringify({ command: 'bun test' }) },
        ],
        createdAt: '2026-01-01T00:00:01Z',
      },
    ]

    expect(botDmExecutionStatus(streamingToolTurn, 'streaming', false, t)).toBe('bots.chat.thinking')
    expect(botDmExecutionStatus(streamingToolTurn, 'streaming', false, t, true)).toBeNull()
    expect(hasBotDmVisibleContent(streamingToolTurn[1]!)).toBe(false)

    const { container: streamingContainer } = render(
      <BotDmMessageRow bot={bot} message={streamingToolTurn[1]!} isStreaming />,
    )
    expect(streamingContainer.textContent).not.toContain('Let me check')
    expect(streamingContainer.textContent).not.toContain('Bash')

    const streamingProseTurn: ChatMessage[] = [
      streamingToolTurn[0]!,
      {
        id: 'a1-prose',
        role: 'assistant',
        status: 'streaming',
        providerId: 'claude',
        content: [
          { type: 'tool_use', toolUseId: 't1', toolName: 'Bash', input: JSON.stringify({ command: 'bun test' }) },
          { type: 'text', text: 'Running checks now.' },
        ],
        createdAt: '2026-01-01T00:00:01Z',
      },
    ]
    expect(botDmExecutionStatus(streamingProseTurn, 'streaming', false, t)).toBeNull()

    const trailingToolAfterProse: ChatMessage[] = [
      streamingToolTurn[0]!,
      {
        id: 'a1-trailing-tool',
        role: 'assistant',
        status: 'streaming',
        providerId: 'claude',
        content: [
          { type: 'text', text: 'First step done.' },
          { type: 'tool_use', toolUseId: 't2', toolName: 'Read', input: '{}' },
        ],
        createdAt: '2026-01-01T00:00:01Z',
      },
    ]
    expect(botDmExecutionStatus(trailingToolAfterProse, 'streaming', false, t)).toBe('bots.chat.thinking')

    const widgetTurn: ChatMessage = {
      id: 'a2',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [{ type: 'tool_use', toolUseId: 't2', toolName: 'mcp__superone__widget_show', input: '{}' }],
      createdAt: '2026-01-01T00:00:02Z',
    }
    expect(hasBotDmVisibleContent(widgetTurn)).toBe(true)

    const completedReply: ChatMessage[] = [
      streamingToolTurn[0]!,
      {
        id: 'a1',
        role: 'assistant',
        status: 'complete',
        providerId: 'claude',
        content: [
          { type: 'tool_use', toolUseId: 't1', toolName: 'Bash', input: JSON.stringify({ command: 'bun test' }) },
          { type: 'text', text: 'All tests passed.' },
        ],
        createdAt: '2026-01-01T00:00:02Z',
      },
    ]

    expect(botDmExecutionStatus(completedReply, 'idle', false, t)).toBeNull()
    expect(hasBotDmVisibleContent(completedReply[1]!)).toBe(true)
  })

  it('renders user bubble, bot bubble, hideAvatar mode, and three-dot working status bubble', () => {
    const { container } = render(
      <div>
        <BotChatUserBubble>Hello</BotChatUserBubble>
        <BotChatMessageBubble bot={{ name: 'SuperBot', isMain: true }}>Hi there!</BotChatMessageBubble>
        <BotChatMessageBubble bot={{ name: 'SuperBot', isMain: true }} hideAvatar>DM reply</BotChatMessageBubble>
        <BotWorkingStatusBubble bot={{ name: 'SuperBot', isMain: true }} statusText="Thinking…" />
        <BotWorkingStatusBubble hideAvatar statusText="Thinking…" />
      </div>,
    )
    expect(container.querySelector('[data-bot-chat-message="user"]')?.textContent).toBe('Hello')
    const botRows = container.querySelectorAll('[data-bot-chat-message="bot"]')
    expect(botRows[0]?.textContent).toContain('SuperBot')
    expect(botRows[1]?.textContent).toBe('DM reply')
    expect(botRows[1]?.querySelector('[data-bot-avatar]')).toBeNull()

    const workingBubbles = container.querySelectorAll('[data-bot-working-status]')
    expect(workingBubbles).toHaveLength(2)

    const roomBubble = workingBubbles[0]!
    expect(roomBubble.getAttribute('aria-label')).toBe('Thinking…')
    expect(roomBubble.querySelector('[data-bot-avatar]')).not.toBeNull()
    expect(roomBubble.textContent).toContain('SuperBot')
    expect(roomBubble.textContent).not.toContain('Thinking…')
    expect(roomBubble.querySelectorAll('.bot-working-dot')).toHaveLength(3)

    const dmBubble = workingBubbles[1]!
    expect(dmBubble.getAttribute('aria-label')).toBe('Thinking…')
    expect(dmBubble.querySelector('[data-bot-avatar]')).toBeNull()
    expect(dmBubble.textContent).toBe('')
    expect(dmBubble.querySelectorAll('.bot-working-dot')).toHaveLength(3)
  })

  it('keeps normal fenced code blocks inside prose while extracting mermaid and markdown tables as standalone', () => {
    const md = [
      'Here is the summary:',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      '| File | Status |',
      '| --- | --- |',
      '| a.ts | ok |',
      '',
      '```mermaid',
      'graph TD; A-->B;',
      '```',
      '',
      '~~~MERMAID',
      'sequenceDiagram',
      '~~~',
      '',
      'Done!',
    ].join('\n')

    const segments = splitMarkdownProseSegments(md)
    expect(segments).toEqual([
      { kind: 'prose', text: 'Here is the summary:\n\n```ts\nconst x = 1\n```' },
      { kind: 'standalone', text: '| File | Status |\n| --- | --- |\n| a.ts | ok |' },
      { kind: 'standalone', text: '```mermaid\ngraph TD; A-->B;\n```' },
      { kind: 'standalone', text: '~~~MERMAID\nsequenceDiagram\n~~~' },
      { kind: 'prose', text: 'Done!' },
    ])

    const bot = botFixture({ name: 'SuperBot', isMain: true })
    const message: ChatMessage = {
      id: 'a-rich',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [{ type: 'text', text: md }],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const { container } = render(<BotDmMessageRow bot={bot} message={message} isStreaming={false} />)
    expect(container.querySelectorAll('[data-bot-prose-bubble]')).toHaveLength(2)
    expect(container.querySelectorAll('[data-bot-standalone-block]')).toHaveLength(3)
    expect(container.querySelector('[data-bot-avatar]')).toBeNull()
  })

  it('renders BotChatBotBubble and BotChatUserBubble with unified 90% max width and overflow-safe pre styling', () => {
    const { container } = render(
      <div>
        <BotChatUserBubble>Hello</BotChatUserBubble>
        <BotChatBotBubble>World</BotChatBotBubble>
      </div>,
    )
    const userBubble = container.querySelector('[data-bot-user-bubble]')
    expect(userBubble?.className).toContain('px-4 py-2.5')
    expect(userBubble?.className).toContain('max-w-[90%]')
    expect(userBubble?.className).not.toContain('@xl:max-w-[92%]')
    expect(userBubble?.className).not.toContain('@2xl:max-w-[94%]')

    const botBubble = container.querySelector('[data-bot-prose-bubble]')
    expect(botBubble?.textContent).toBe('World')
    expect(botBubble?.className).toContain('px-4 py-2.5')
    expect(botBubble?.className).toContain('max-w-[90%]')
    expect(botBubble?.className).not.toContain('@xl:max-w-[92%]')
    expect(botBubble?.className).not.toContain('@2xl:max-w-[94%]')
    expect(botBubble?.className).toContain('[&_pre]:max-w-full')
    expect(botBubble?.className).toContain('[&_pre]:overflow-x-auto')
  })

  it('renders hover actions, timestamp, and toggles emoji reactions', async () => {
    useBotReactionsStore.getState().reset()
    const toggleReaction = vi.fn(async ({ botId, sessionId, messageId, emoji }) => ({
      added: true,
      reactions: [
        { id: 'r1', botId, sessionId, messageId, emoji, createdAt: '2026-01-01T00:00:00Z' },
      ],
    }))
    ;(window as unknown as { app?: unknown }).app = {
      bots: {
        reactions: vi.fn(async () => []),
        toggleReaction,
      },
    }

    const bot = botFixture({ id: 'b1', name: 'SuperBot', isMain: true })
    const message: ChatMessage = {
      id: 'a-actions',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [{ type: 'text', text: 'Here is the answer.' }],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const { container, getByRole } = render(
      <BotDmMessageRow bot={bot} message={message} sessionId="s-react" isStreaming={false} />,
    )

    const actions = container.querySelector('[data-bot-message-actions]')
    expect(actions).not.toBeNull()
    expect(actions?.className).toContain('h-3.5')
    expect(actions?.className).toContain('!mt-0.5')
    expect(actions?.className).not.toContain('-mb-1.5')
    expect(actions?.className).toContain('leading-none')
    expect(actions?.querySelector('time')).not.toBeNull()
    const bubble = container.querySelector('[data-bot-prose-bubble]')
    expect(bubble).not.toBeNull()
    expect(bubble!.compareDocumentPosition(actions!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    expect(container.querySelector('[data-bot-reaction-headroom]')).toBeNull()
    const addReactionBtn = getByRole('button', { name: 'Add reaction' })
    const reactionContainer = addReactionBtn.parentElement?.parentElement
    expect(reactionContainer?.className).toContain('-top-2.5')
    expect(reactionContainer?.className).toContain('-right-1.5')
    expect(reactionContainer?.className).not.toContain('-bottom-2.5')
    fireEvent.click(addReactionBtn)

    const picker = container.querySelector('[data-bot-reaction-picker]')
    expect(picker).not.toBeNull()
    expect(
      Array.from(picker!.querySelectorAll('button')).map((b) => b.textContent || b.getAttribute('aria-label')),
    ).toEqual([
      '👍',
      '❤️',
      '🎉',
      '😕',
      '👎',
      '❌',
      'More emojis',
    ])

    const thumbsUp = Array.from(picker!.querySelectorAll('button')).find((b) => b.textContent === '👍')!
    fireEvent.click(thumbsUp)

    await waitFor(() => {
      expect(toggleReaction).toHaveBeenCalledWith({
        botId: 'b1',
        sessionId: 's-react',
        messageId: 'a-actions',
        emoji: '👍',
        messageExcerpt: 'Here is the answer.',
        mode: 'set',
      })
    })
    expect(container.querySelector('[data-bot-reactions]')?.textContent).toContain('👍')
    expect(container.querySelector('[data-bot-reaction-headroom]')?.getAttribute('data-bot-reaction-headroom')).toBe('true')
    expect(getByRole('button', { name: 'Add to Chat' })).toBeTruthy()
  })

  it('displays bot + user stickers together and opens More emojis picker', async () => {
    useBotReactionsStore.getState().reset()
    const toggleReaction = vi.fn(async ({ botId, sessionId, messageId, emoji }) => ({
      added: true,
      reactions: [
        {
          id: 'r-bot',
          botId: 'b1',
          sessionId,
          messageId,
          emoji: '🔥',
          reactorKind: 'bot',
          reactorId: 'b1',
          reactorName: 'SuperBot',
          createdAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'r-user',
          botId,
          sessionId,
          messageId,
          emoji,
          reactorKind: 'user',
          reactorId: 'user',
          createdAt: '2026-01-01T00:00:01Z',
        },
      ],
    }))
    ;(window as unknown as { app?: unknown }).app = {
      bots: {
        reactions: vi.fn(async () => [
          {
            id: 'r-bot',
            botId: 'b1',
            sessionId: 's-multi',
            messageId: 'u-1',
            emoji: '🔥',
            reactorKind: 'bot',
            reactorId: 'b1',
            reactorName: 'SuperBot',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ]),
        toggleReaction,
      },
    }

    const bot = botFixture({ id: 'b1', name: 'SuperBot', isMain: true })
    const userMessage: ChatMessage = {
      id: 'u-1',
      role: 'user',
      status: 'complete',
      providerId: 'claude',
      content: [{ type: 'text', text: 'Ship it!' }],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const userView = render(
      <BotDmMessageRow bot={bot} message={userMessage} sessionId="s-multi" isStreaming={false} />,
    )
    await waitFor(() => {
      expect(userView.container.querySelector('[data-bot-reactions]')?.textContent).toContain('🔥')
    })
    expect(userView.queryByRole('button', { name: 'Add reaction' })).toBeNull()
    userView.unmount()

    const botMessage: ChatMessage = {
      id: 'u-1',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [{ type: 'text', text: 'Shipped!' }],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const { container, getByRole } = render(
      <BotDmMessageRow bot={bot} message={botMessage} sessionId="s-multi" isStreaming={false} />,
    )

    await waitFor(() => {
      expect(container.querySelector('[data-bot-reactions]')?.textContent).toContain('🔥')
    })

    fireEvent.click(getByRole('button', { name: 'Add reaction' }))
    fireEvent.click(getByRole('button', { name: 'More emojis' }))

    const emojiPicker = container.querySelector('[data-bot-emoji-picker]')
    expect(emojiPicker).not.toBeNull()
    const rocket = Array.from(emojiPicker!.querySelectorAll('button')).find((b) => b.textContent === '🚀')!
    fireEvent.click(rocket)

    await waitFor(() => {
      expect(toggleReaction).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 's-multi', messageId: 'u-1', emoji: '🚀', mode: 'set' }),
      )
    })
    const stickerTexts = Array.from(container.querySelectorAll('[data-bot-reactions]')).map((el) => el.textContent)
    expect(stickerTexts.join(' ')).toContain('🔥')
    expect(stickerTexts.join(' ')).toContain('🚀')
  })

  it('enters multi-select mode with circular check and supports single-message forward', () => {
    useBotSelectionStore.getState().clearSelection()
    useBotSelectionStore.getState().closeSingleForward()
    const bot = botFixture({ id: 'b1', name: 'SuperBot', isMain: true })
    const message: ChatMessage = {
      id: 'a-select',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [{ type: 'text', text: 'Forward me' }],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const { container, getByRole } = render(
      <BotDmMessageRow bot={bot} message={message} sessionId="s-sel" isStreaming={false} />,
    )

    fireEvent.click(getByRole('button', { name: 'Forward' }))
    expect(useBotSelectionStore.getState().singleForward).toEqual({ scopeId: 's-sel', messageId: 'a-select' })
    useBotSelectionStore.getState().closeSingleForward()

    fireEvent.click(getByRole('button', { name: 'Select' }))
    const checkbox = container.querySelector('[data-bot-select-checkbox]')
    expect(checkbox).not.toBeNull()
    expect(checkbox?.className).toContain('rounded-full')
    expect(checkbox?.getAttribute('aria-pressed')).toBe('true')
    useBotSelectionStore.getState().clearSelection()
  })

  it('anchors emoji reactions to the last prose bubble in multi-bubble replies', () => {
    const bot = botFixture({ id: 'b1', name: 'SuperBot', isMain: true })
    const message: ChatMessage = {
      id: 'a-multi-prose',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [
        {
          type: 'text',
          text: 'First part\n\n| File | Status |\n| --- | --- |\n| a.ts | ok |\n\nFinal part',
        },
        {
          type: 'text',
          text: 'Trailing summary',
        },
      ],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const { container, getByRole } = render(
      <BotDmMessageRow bot={bot} message={message} sessionId="s-multi-prose" isStreaming={false} />,
    )

    const proseBubbles = container.querySelectorAll('[data-bot-prose-bubble]')
    expect(proseBubbles).toHaveLength(3)
    const addReactionBtn = getByRole('button', { name: 'Add reaction' })
    const reactionWrapper = addReactionBtn.parentElement?.parentElement?.parentElement
    expect(reactionWrapper).not.toBeNull()
    expect(reactionWrapper?.contains(proseBubbles[0]!)).toBe(false)
    expect(reactionWrapper?.contains(proseBubbles[1]!)).toBe(false)
    expect(reactionWrapper?.contains(proseBubbles[2]!)).toBe(true)
    expect(proseBubbles[2]!.parentElement).toBe(reactionWrapper)
  })
})
