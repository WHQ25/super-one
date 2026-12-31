// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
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
import { BotDmMessageRow, botDmExecutionStatus, buildDesktopBotDmSegments, hasBotDmVisibleContent } from './BotDmMessageRow'
import { isBotDmRowStreaming } from './bot-dm-segments'
import { useBotMessageReactions, useBotReactionsStore } from './bot-reactions-store'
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

describe('Bot DM streaming row', () => {
  it('keeps hover actions on a completed reply while the Home task is still running', () => {
    expect(isBotDmRowStreaming('complete', true, 'streaming')).toBe(false)
    expect(isBotDmRowStreaming('streaming', true, 'streaming')).toBe(true)
    expect(isBotDmRowStreaming('streaming', false, 'streaming')).toBe(false)
    expect(isBotDmRowStreaming('streaming', true, 'idle')).toBe(false)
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

  it('keeps one reaction and one footer when a reply mixes prose with a table', () => {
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
    const { container, getAllByRole } = render(
      <BotDmMessageRow bot={bot} message={message} sessionId="s-multi-prose" isStreaming={false} />,
    )

    const proseBubbles = container.querySelectorAll('[data-bot-prose-bubble]')
    expect(proseBubbles).toHaveLength(2)
    expect(container.querySelectorAll('[data-bot-standalone-block]')).toHaveLength(1)
    expect(getAllByRole('button', { name: 'Add reaction' })).toHaveLength(1)
    const actionBars = container.querySelectorAll('[data-bot-message-actions]')
    expect(actionBars).toHaveLength(1)
    expect(actionBars[0]!.lastElementChild?.tagName.toLowerCase()).toBe('time')
    expect(actionBars[0]!.querySelector('button[aria-label="Read aloud"], button[aria-label="chat.messageMenu.speak"]')).not.toBeNull()
  })

  it('removes turn-end media gallery and gallery widget_show rows in Bot DM while keeping files-previewer', () => {
    const bot = botFixture({ id: 'b1', name: 'SuperBot', isMain: true })
    const imageGenResult = JSON.stringify({
      images: [{ savedPath: '/tmp/generated.png', prompt: 'sunset' }],
    })
    const videoGenResult = JSON.stringify({
      videos: [{ savedPath: '/tmp/generated.mp4', prompt: 'ocean' }],
    })
    const imageGalleryWidgetResult = JSON.stringify({
      kind: 'native',
      nativeType: 'image-gallery',
      title: 'Gallery',
      images: [{ savedPath: '/tmp/gallery.png', prompt: 'art' }],
    })
    const videoGalleryWidgetResult = JSON.stringify({
      kind: 'native',
      nativeType: 'video-gallery',
      title: 'Videos',
      videos: [{ savedPath: '/tmp/gallery.mp4', prompt: 'clip' }],
    })

    const hiddenMediaOnly: ChatMessage = {
      id: 'a-hidden-media',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [
        { type: 'tool_use', toolUseId: 't-img', toolName: 'mcp__superone__media_generate_image', input: '{}' },
        { type: 'tool_result', toolUseId: 't-img', summary: imageGenResult },
        { type: 'tool_use', toolUseId: 't-vid', toolName: 'mcp__superone__media_generate_video', input: '{}' },
        { type: 'tool_result', toolUseId: 't-vid', summary: videoGenResult },
        { type: 'tool_use', toolUseId: 't-sub', toolName: 'Agent', input: JSON.stringify({ subagent_type: 'image-generator' }) },
        { type: 'tool_result', toolUseId: 't-sub', summary: 'Saved /tmp/sub.png' },
        { type: 'tool_use', toolUseId: 't-ig', toolName: 'mcp__superone__widget_show', input: '{}' },
        { type: 'tool_result', toolUseId: 't-ig', summary: imageGalleryWidgetResult },
        { type: 'tool_use', toolUseId: 't-vg', toolName: 'mcp__superone__widget_show', input: '{}' },
        { type: 'tool_result', toolUseId: 't-vg', summary: videoGalleryWidgetResult },
      ],
      createdAt: '2026-01-01T00:00:00Z',
    }
    expect(hasBotDmVisibleContent(hiddenMediaOnly)).toBe(false)

    const { container } = render(
      <BotDmMessageRow bot={bot} message={hiddenMediaOnly} sessionId="s-media-hidden" isStreaming={false} />,
    )
    expect(container.querySelector('[data-generated-media-gallery]')).toBeNull()
    expect(container.querySelector('[data-tool-block]')).toBeNull()
    expect(container.textContent).not.toContain('generated.png')
    expect(container.textContent).not.toContain('Gallery')

    const filesPreviewerResult = JSON.stringify({
      kind: 'native',
      nativeType: 'files-previewer',
      title: 'Deliverables',
      root: '/tmp',
      files: [
        { path: 'shot.png', absolutePath: '/tmp/shot.png', name: 'shot.png', kind: 'image', size: 128 },
      ],
    })
    const filesPreviewerMsg: ChatMessage = {
      id: 'a-files-previewer',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [
        { type: 'tool_use', toolUseId: 't-fp', toolName: 'mcp__superone__widget_show', input: '{}' },
        { type: 'tool_result', toolUseId: 't-fp', summary: filesPreviewerResult },
        { type: 'text', text: 'Here is the file.' },
      ],
      createdAt: '2026-01-01T00:00:01Z',
    }
    expect(hasBotDmVisibleContent(filesPreviewerMsg)).toBe(true)

    const { container: fpContainer } = render(
      <BotDmMessageRow bot={bot} message={filesPreviewerMsg} sessionId="s-fp" isStreaming={false} />,
    )
    const proseBubble = fpContainer.querySelector('[data-bot-prose-bubble]')
    const previewerCard = fpContainer.querySelector('[data-testid="files-previewer"]')
    expect(proseBubble).not.toBeNull()
    expect(previewerCard).not.toBeNull()
    expect(proseBubble!.contains(previewerCard)).toBe(false)
  })

  it('extracts standalone images, videos, audio, and reference media outside prose bubbles while keeping inline and fenced media in prose', () => {
    const md = [
      'Here is ![inline](inline.png) and [![badge](badge.png)](https://example.com) and <video src="inline.mp4"></video> inline.',
      '',
      '![photo](/tmp/photo.png)',
      '',
      '![spaced](</tmp/my shot (1).png> "Preview")',
      '',
      '![clip](/tmp/clip.mp4)',
      '',
      '![voice](/tmp/voice.mp3)',
      '',
      '![chart][ref-chart]',
      '',
      '![collapsed][]',
      '',
      '<video src="/tmp/demo.webm" controls></video>',
      '',
      '<audio controls>',
      '  <source src="/tmp/song.wav" type="audio/wav" />',
      '</audio>',
      '',
      '```md',
      '![fenced](/tmp/fenced.png)',
      '<video src="/tmp/fenced.mp4"></video>',
      '```',
      '',
      '[ref-chart]: /tmp/chart.png',
      '[collapsed]: /tmp/collapsed.png',
    ].join('\n')

    const segments = splitMarkdownProseSegments(md)
    expect(segments).toEqual([
      {
        kind: 'prose',
        text: 'Here is ![inline](inline.png) and [![badge](badge.png)](https://example.com) and <video src="inline.mp4"></video> inline.',
      },
      { kind: 'standalone', text: '![photo](/tmp/photo.png)' },
      { kind: 'standalone', text: '![spaced](</tmp/my shot (1).png> "Preview")' },
      { kind: 'standalone', text: '![clip](/tmp/clip.mp4)' },
      { kind: 'standalone', text: '![voice](/tmp/voice.mp3)' },
      { kind: 'standalone', text: '![chart][ref-chart]\n\n[ref-chart]: /tmp/chart.png' },
      { kind: 'standalone', text: '![collapsed][]\n\n[collapsed]: /tmp/collapsed.png' },
      { kind: 'standalone', text: '<video src="/tmp/demo.webm" controls></video>' },
      { kind: 'standalone', text: '<audio controls>\n  <source src="/tmp/song.wav" type="audio/wav" />\n</audio>' },
      {
        kind: 'prose',
        text: '```md\n![fenced](/tmp/fenced.png)\n<video src="/tmp/fenced.mp4"></video>\n```',
      },
    ])

    const bot = botFixture({ id: 'b1', name: 'SuperBot', isMain: true })
    const mediaOnlyMsg: ChatMessage = {
      id: 'a-media-only',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [
        {
          type: 'text',
          text: [
            '![photo](/tmp/photo.png)',
            '',
            '![clip](/tmp/clip.mp4)',
            '',
            '![voice](/tmp/voice.mp3)',
          ].join('\n'),
        },
      ],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const { container, getAllByRole } = render(
      <BotDmMessageRow bot={bot} message={mediaOnlyMsg} sessionId="s-media-only" isStreaming={false} />,
    )
    expect(container.querySelectorAll('[data-bot-prose-bubble]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-bot-standalone-block]')).toHaveLength(3)
    expect(getAllByRole('button', { name: 'Add reaction' })).toHaveLength(1)
  })

  it('renders [text1, widget_show, text2] in exact chronological DOM order as one reply', () => {
    const bot = botFixture({ id: 'b1', name: 'SuperBot', isMain: true })
    const filesPreviewerResult = JSON.stringify({
      kind: 'native',
      nativeType: 'files-previewer',
      title: 'Deliverables',
      root: '/tmp',
      files: [
        { path: 'shot.png', absolutePath: '/tmp/shot.png', name: 'shot.png', kind: 'image', size: 128 },
      ],
    })
    const message: ChatMessage = {
      id: 'a-order-widget',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [
        { type: 'text', text: 'First text block' },
        { type: 'tool_use', toolUseId: 't-fp', toolName: 'mcp__superone__widget_show', input: '{}' },
        { type: 'tool_result', toolUseId: 't-fp', summary: filesPreviewerResult },
        { type: 'text', text: 'Second text block' },
      ],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const { container, getAllByRole } = render(
      <BotDmMessageRow bot={bot} message={message} sessionId="s-order-widget" isStreaming={false} />,
    )

    const proseBubbles = container.querySelectorAll('[data-bot-prose-bubble]')
    expect(proseBubbles).toHaveLength(2)
    expect(proseBubbles[0]!.textContent).toContain('First text block')
    expect(proseBubbles[1]!.textContent).toContain('Second text block')

    const widgetNode = container.querySelector('[data-testid="files-previewer"]')
    expect(widgetNode).not.toBeNull()
    expect(proseBubbles[0]!.compareDocumentPosition(widgetNode!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(widgetNode!.compareDocumentPosition(proseBubbles[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    expect(getAllByRole('button', { name: 'Add reaction' })).toHaveLength(1)
  })

  it('merges adjacent prose around hidden non-rich tool_use without breaking reactions or copy', () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const bot = botFixture({ id: 'b1', name: 'SuperBot', isMain: true })
    const message: ChatMessage = {
      id: 'a-hidden-tool-merge',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [
        { type: 'text', text: 'Before tool' },
        { type: 'tool_use', toolUseId: 't-bash', toolName: 'Bash', input: JSON.stringify({ command: 'ls' }) },
        { type: 'tool_result', toolUseId: 't-bash', summary: 'ok' },
        { type: 'text', text: 'After tool' },
      ],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const { container, getByRole } = render(
      <BotDmMessageRow bot={bot} message={message} sessionId="s-hidden-tool" isStreaming={false} />,
    )

    const proseBubbles = container.querySelectorAll('[data-bot-prose-bubble]')
    expect(proseBubbles).toHaveLength(1)
    expect(proseBubbles[0]!.textContent).toContain('Before tool')
    expect(proseBubbles[0]!.textContent).toContain('After tool')
    expect(container.querySelector('[data-tool-block]')).toBeNull()

    const addReactionBtn = getByRole('button', { name: 'Add reaction' })
    const reactionWrapper = addReactionBtn.parentElement?.parentElement?.parentElement
    expect(reactionWrapper?.contains(proseBubbles[0]!)).toBe(true)

    fireEvent.click(getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith('Before tool\n\nAfter tool')
  })

  it('renders [text1, standalone-image-markdown, widget_show, text2] in exact chronological order', () => {
    const bot = botFixture({ id: 'b1', name: 'SuperBot', isMain: true })
    const filesPreviewerResult = JSON.stringify({
      kind: 'native',
      nativeType: 'files-previewer',
      title: 'Deliverables',
      root: '/tmp',
      files: [
        { path: 'shot.png', absolutePath: '/tmp/shot.png', name: 'shot.png', kind: 'image', size: 128 },
      ],
    })
    const message: ChatMessage = {
      id: 'a-order-mixed',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [
        { type: 'text', text: 'Intro text\n\n![photo](/tmp/photo.png)' },
        { type: 'tool_use', toolUseId: 't-fp-mixed', toolName: 'mcp__superone__widget_show', input: '{}' },
        { type: 'tool_result', toolUseId: 't-fp-mixed', summary: filesPreviewerResult },
        { type: 'text', text: 'Closing text' },
      ],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const { container } = render(
      <BotDmMessageRow bot={bot} message={message} sessionId="s-order-mixed" isStreaming={false} />,
    )

    const proseBubbles = container.querySelectorAll('[data-bot-prose-bubble]')
    const standaloneBlocks = container.querySelectorAll('[data-bot-standalone-block]')
    const widgetNode = container.querySelector('[data-testid="files-previewer"]')

    expect(proseBubbles).toHaveLength(2)
    expect(standaloneBlocks).toHaveLength(1)
    expect(widgetNode).not.toBeNull()

    expect(proseBubbles[0]!.textContent).toContain('Intro text')
    expect(proseBubbles[1]!.textContent).toContain('Closing text')

    expect(proseBubbles[0]!.compareDocumentPosition(standaloneBlocks[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(standaloneBlocks[0]!.compareDocumentPosition(widgetNode!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(widgetNode!.compareDocumentPosition(proseBubbles[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('displays legacy message.id reactions on the fallback prose segment and clears them cleanly', async () => {
    useBotReactionsStore.getState().reset()
    const toggleReaction = vi.fn(async () => ({ added: false, reactions: [] }))
    ;(window as unknown as { app?: unknown }).app = {
      bots: {
        reactions: vi.fn(async () => [
          {
            id: 'r-legacy',
            botId: 'b1',
            sessionId: 's-legacy',
            messageId: 'a-legacy',
            emoji: '👍',
            reactorKind: 'user',
            reactorId: 'user',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ]),
        toggleReaction,
      },
    }

    const bot = botFixture({ id: 'b1', name: 'SuperBot', isMain: true })
    const message: ChatMessage = {
      id: 'a-legacy',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [
        { type: 'text', text: 'First paragraph\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nLast paragraph' },
      ],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const { container } = render(
      <BotDmMessageRow bot={bot} message={message} sessionId="s-legacy" isStreaming={false} />,
    )

    await waitFor(() => {
      expect(container.querySelectorAll('[data-bot-reactions]')).toHaveLength(1)
    })

    const segs = container.querySelectorAll('[data-bot-segment-id]')
    expect(segs).toHaveLength(3)
    for (const seg of segs) {
      expect(seg.querySelector('[data-bot-reactions]')).toBeNull()
      expect(seg.querySelector('[data-bot-message-actions]')).toBeNull()
    }
    const clearBtn = container.querySelector<HTMLButtonElement>('[data-bot-reactions]')!
    expect(clearBtn.textContent).toContain('👍')

    fireEvent.click(clearBtn)
    await waitFor(() => {
      expect(toggleReaction).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: 'a-legacy', emoji: '👍', mode: 'toggle' }),
      )
    })
  })

  it('caches desktop bot DM segments per message and keeps per-message reaction slices isolated', async () => {
    const message: ChatMessage = {
      id: 'a-cache',
      role: 'assistant',
      status: 'complete',
      providerId: 'claude',
      content: [{ type: 'text', text: 'Intro\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nOutro' }],
      createdAt: '2026-01-01T00:00:00Z',
    }
    const first = buildDesktopBotDmSegments(message)
    const second = buildDesktopBotDmSegments(message)
    expect(second).toBe(first)
    expect(hasBotDmVisibleContent(message)).toBe(true)

    useBotReactionsStore.getState().reset()
    ;(window as unknown as { app?: unknown }).app = {
      bots: {
        reactions: vi.fn(async () => [
          {
            id: 'r-1',
            botId: 'b1',
            sessionId: 's-iso',
            messageId: 'm-1',
            emoji: '👍',
            reactorKind: 'user',
            reactorId: 'user',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ]),
        toggleReaction: vi.fn(async () => ({
          added: true,
          reactions: [
            {
              id: 'r-1',
              botId: 'b1',
              sessionId: 's-iso',
              messageId: 'm-1',
              emoji: '👍',
              reactorKind: 'user',
              reactorId: 'user',
              createdAt: '2026-01-01T00:00:00Z',
            },
            {
              id: 'r-2',
              botId: 'b1',
              sessionId: 's-iso',
              messageId: 'm-2',
              emoji: '🔥',
              reactorKind: 'user',
              reactorId: 'user',
              createdAt: '2026-01-01T00:00:01Z',
            },
          ],
        })),
      },
    }

    const snapshots: Array<unknown> = []
    function Probe({ id }: { id: string }) {
      const list = useBotMessageReactions('s-iso', id)
      snapshots.push(list)
      return <span>{list.length}</span>
    }

    const { rerender } = render(<Probe id="m-1" />)
    await waitFor(() => expect(snapshots.at(-1)).toHaveLength(1))
    const beforeOtherChange = snapshots.at(-1)
    rerender(<Probe id="m-1" />)
    expect(snapshots.at(-1)).toBe(beforeOtherChange)
  })
})
