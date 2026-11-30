/** @vitest-environment jsdom */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { en } from '@superone/shared/i18n/en'
import { zh } from '@superone/shared/i18n/zh'
import { botApiFixture } from '../bots/bot-api-fixture'
import { ROOM_CONVERSATION, roomFixture } from './room-fixtures'
import { RoomView } from './RoomView'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

describe('RoomView', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn()
  })

  it('renders transcript without overlay header or card background', async () => {
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': ROOM_CONVERSATION },
    })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    expect(await screen.findByText('Can we ship 2.4 today?')).toBeTruthy()
    const root = container.querySelector('[data-room-view="room-release"]')
    expect(root?.className).not.toContain('bg-card')
    expect(container.querySelector('header')).toBeNull()
    expect(screen.queryByRole('button', { name: 'rooms.close' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'rooms.actions' })).toBeNull()
  })

  it('sends a message via Enter and supports @mention autocomplete', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': [] },
    })
    const postSpy = vi.spyOn(api, 'postRoomMessage')
    render(<RoomView roomId="room-release" api={api} bots={[]} />)

    const input = await screen.findByRole('textbox')
    await user.type(input, '@do')
    await user.click(await screen.findByRole('option', { name: /Docs Keeper/ }))
    await user.type(input, 'check notes{Enter}')

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith('room-release', '@docs-keeper check notes')
    })
  })

  it('shows stop button when a bot is replying', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([], {
      rooms: [roomFixture({ replyingBotId: 'bot-qa' })],
      roomMessages: { 'room-release': ROOM_CONVERSATION.slice(0, 1) },
    })
    const stopSpy = vi.spyOn(api, 'stopRoom')
    render(<RoomView roomId="room-release" api={api} bots={[]} />)

    const stopBtn = await screen.findByRole('button', { name: 'rooms.stop' })
    await user.click(stopBtn)
    expect(stopSpy).toHaveBeenCalledWith('room-release')
  })

  it('renders bot prose bubbles, compact user bubbles, and aligned composer styling', async () => {
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: {
        'room-release': [
          ROOM_CONVERSATION[0]!,
          {
            id: 'msg-bot-table',
            roomId: 'room-release',
            seq: 2,
            sender: { kind: 'bot', botId: 'bot-qa' },
            content: 'Summary below:\n\n| Check | Status |\n| --- | --- |\n| Tests | Pass |',
            mentions: [],
            createdAt: '2026-04-01T10:01:00.000Z',
          },
        ],
      },
    })
    const { container } = render(
      <RoomView
        roomId="room-release"
        api={api}
        bots={[]}
        renderMarkdown={(text) => <div className="chat-md"><p>{text}</p></div>}
      />,
    )

    expect(await screen.findByText('Can we ship 2.4 today?')).toBeTruthy()
    expect(container.querySelector('[data-room-log]')?.className).toContain('gap-1.5')
    const botBubble = container.querySelector('[data-room-message="bot"] [data-bot-prose-bubble]')
    expect(botBubble).not.toBeNull()
    expect(botBubble?.className).toContain('bg-muted/55')
    expect(container.querySelector('[data-room-message="bot"] [data-bot-standalone-block]')).not.toBeNull()

    const userBubble = container.querySelector('[data-room-message="user"] [data-bot-chat-message="user"] > div')
    expect(userBubble?.className).toContain('px-3')
    expect(userBubble?.className).toContain('py-1.5')
    expect(userBubble?.className).toContain('[&_.chat-md_p:first-child]:!mt-0')

    const composer = container.querySelector('[data-room-composer]')
    expect(composer?.className).toContain('rounded-xl')
    expect(composer?.className).toContain('border-border')
    expect(composer?.className).toContain('px-3')
    expect(composer?.className).toContain('py-2')

    const textarea = screen.getByRole('textbox')
    expect(textarea.getAttribute('rows')).toBe('1')
    expect(textarea.className).toContain('min-h-9')
    expect(textarea.className).toContain('leading-6')
  })

  it('uses Bot Group terminology across English and Chinese locales', () => {
    expect(en.bots.actions.newRoom).toBe('New Bot Group')
    expect(en.bots.sidebar.roomsSection).toBe('Bot Groups')
    expect(en.rooms.composerPlaceholder).toContain('Bot Group')
    expect(en.rooms.home.title).toBe('Bot Group Home')
    expect(en.settings.bots.rooms.title).toBe('Bot Groups')

    expect(zh.bots.actions.newRoom).toBe('新建 Bot Group')
    expect(zh.bots.sidebar.roomsSection).toBe('Bot Group')
    expect(zh.rooms.composerPlaceholder).toContain('Bot Group')
    expect(zh.rooms.home.title).toBe('Bot Group 主页')
    expect(zh.settings.bots.rooms.title).toBe('Bot Group')
  })
})
