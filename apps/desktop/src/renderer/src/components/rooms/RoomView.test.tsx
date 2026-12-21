/** @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { en } from '@superone/shared/i18n/en'
import { zh } from '@superone/shared/i18n/zh'
import { botApiFixture } from '../bots/bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'
import { liveRoomApi, ROOM_CONVERSATION, ROOM_MEMBERS, roomFixture, roomMessage } from './room-fixtures'
import type { RoomMessage } from '@superone/shared/bot-rooms'
import { RoomView } from './RoomView'
import { RoomChatInput } from '../chat/composer/RoomChatInput'
import { useBotReactionsStore } from '../chat/transcript/chat-content/bot-reactions-store'
import { clearAllRoomDraftsForTests, getRoomDraft } from '@/stores/room-drafts'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en', language: 'en' } }),
}))

function selectTextIn(root: HTMLElement, text: string) {
  const selection = document.getSelection()!
  selection.removeAllRanges()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent!.indexOf(text)
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + text.length)
    selection.addRange(range)
    return
  }
  throw new Error(`no text ${text}`)
}

describe('RoomView', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn()
    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} } as DOMRectList)
    }
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0)
    }
    if (!document.elementFromPoint) {
      document.elementFromPoint = () => null
    }
  })

  afterEach(() => {
    clearAllRoomDraftsForTests()
    vi.restoreAllMocks()
  })

  it('counts a reply as read only once the window has focus', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const live = liveRoomApi(botApiFixture([], {}), ROOM_CONVERSATION)
    const markRoomRead = vi.spyOn(live.api, 'markRoomRead')
    render(<RoomView roomId="room-release" api={live.api} bots={[]} />)
    await screen.findByText(/Ready when you are/)

    // The room is open, the app is in the background: the reply is on screen and nobody saw it.
    act(() => live.arrive({ kind: 'bot', botId: 'bot-qa' }, 'One more thing.'))
    await screen.findByText('One more thing.')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(markRoomRead).not.toHaveBeenCalled()
    expect(live.unread()).toBe(1)

    focus.mockReturnValue(true)
    fireEvent(window, new Event('focus'))
    await waitFor(() => expect(markRoomRead).toHaveBeenCalledWith('room-release'))
    await waitFor(() => expect(live.unread()).toBe(0))
  })

  it('stays where the user scrolled to, counts what arrives, and jumps to the end when asked or when the user sends', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const live = liveRoomApi(botApiFixture([], {}), ROOM_CONVERSATION)
    const markRoomRead = vi.spyOn(live.api, 'markRoomRead')
    const { container } = render(<RoomView roomId="room-release" api={live.api} bots={[]} />)
    await screen.findByText(/Ready when you are/)
    const viewport = container.querySelector<HTMLElement>('[data-room-viewport]')!
    Object.defineProperties(viewport, {
      scrollHeight: { value: 1000, configurable: true },
      clientHeight: { value: 400, configurable: true },
      scrollTop: { value: 600, writable: true, configurable: true },
    })
    const jump = () => container.querySelector<HTMLElement>('[data-room-jump]')
    expect(jump()).toBeNull()

    // Scrolled up to read older messages: a way back, and nothing new yet.
    viewport.scrollTop = 100
    fireEvent.scroll(viewport)
    await waitFor(() => expect(jump()?.getAttribute('aria-label')).toBe('rooms.jumpToLatest'))

    act(() => live.arrive({ kind: 'bot', botId: 'bot-qa' }, 'First new one.'))
    act(() => live.arrive({ kind: 'bot', botId: 'bot-ops' }, 'Second new one.'))
    await screen.findByText('Second new one.')
    await waitFor(() => expect(jump()?.dataset.roomJump).toBe('2'))
    expect(jump()!.textContent).toBe('rooms.newMessages')
    // The log did not move, and what the user has not reached is not read.
    expect(viewport.scrollTop).toBe(100)
    expect(markRoomRead).not.toHaveBeenCalled()

    await userEvent.click(jump()!)
    expect(viewport.scrollTop).toBe(1000)
    await waitFor(() => expect(jump()).toBeNull())
    await waitFor(() => expect(markRoomRead).toHaveBeenCalledWith('room-release'))

    // The user's own message always goes to the end.
    viewport.scrollTop = 100
    fireEvent.scroll(viewport)
    await waitFor(() => expect(jump()).toBeTruthy())
    act(() => live.arrive({ kind: 'user' }, 'Thanks all.'))
    await screen.findByText('Thanks all.')
    await waitFor(() => expect(viewport.scrollTop).toBe(1000))
    expect(jump()).toBeNull()
  })

  it('says so when the user\'s last message mentioned no bot, and only then', async () => {
    const quiet: RoomMessage = { id: 'quiet', roomId: 'room-release', seq: 99, sender: { kind: 'user' }, content: 'Thanks all.', mentions: [], createdAt: new Date(0).toISOString() }
    const view = (messages: RoomMessage[]) => render(<RoomView roomId="room-release" api={botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': messages } })} bots={[]} />)

    const silent = view([...ROOM_CONVERSATION, quiet])
    expect(await screen.findByText('rooms.noMention')).toBeTruthy()
    silent.unmount()

    // A bot spoke last, or the user mentioned someone: nothing to explain.
    const answered = view(ROOM_CONVERSATION)
    await screen.findByText('@qa @docs-keeper can we ship 2.4 today?')
    expect(screen.queryByText('rooms.noMention')).toBeNull()
    answered.unmount()
    view([{ ...quiet, content: '@ops thanks', mentions: ['bot-ops'] }])
    await screen.findByText('@ops thanks')
    expect(screen.queryByText('rooms.noMention')).toBeNull()
  })

  it('draws what the user forwarded apart from the note, and copies or passes on both', async () => {
    const forward: RoomMessage = {
      id: 'fwd', roomId: 'room-release', seq: 50, sender: { kind: 'user' }, content: '', mentions: [], createdAt: new Date(0).toISOString(),
      forwarded: [{ senderName: 'SuperBot', content: 'Deploy ready.' }],
    }
    const { container } = render(<RoomView roomId="room-release" api={botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': [forward] } })} bots={[]} />)
    const block = await waitFor(() => {
      const found = container.querySelector('[data-room-forwarded]')
      expect(found).toBeTruthy()
      return found!
    })
    expect(block.textContent).toContain('rooms.forwardedFrom')
    expect(block.textContent).toContain('Deploy ready.')
    // A forward with no note still has something to copy and to forward on.
    const actions = container.querySelector('[data-room-message-actions="user"]')!
    expect(actions.querySelector('[aria-label="chat.messageMenu.copy"]')).toBeTruthy()
    expect(actions.querySelector('[aria-label="bots.forward.forward"]')).toBeTruthy()
  })

  it('shows the member\'s name where a bot wrote its handle, and copies the message as written', async () => {
    const written = 'Tests pass. @docs-keeper can you confirm? `@docs-keeper` is the handle.'
    const reply: RoomMessage = { id: 'r1', roomId: 'room-release', seq: 1, sender: { kind: 'bot', botId: 'bot-qa' }, content: written, mentions: ['bot-docs'], createdAt: new Date(0).toISOString() }
    const copy = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: copy }, configurable: true })
    const { container } = render(<RoomView roomId="room-release" api={botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': [reply] } })} bots={[]} />)

    expect(await screen.findByText('Tests pass. @Docs Keeper can you confirm? `@docs-keeper` is the handle.')).toBeTruthy()
    await userEvent.click(container.querySelector('[data-room-message-actions="bot"] [aria-label="chat.messageMenu.copy"]')!)
    await waitFor(() => expect(copy).toHaveBeenCalledWith(written))
  })

  it('shows a failed load with a way to retry instead of spinning forever', async () => {
    const fixture = botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': ROOM_CONVERSATION } })
    const roomMessages = vi.fn(fixture.roomMessages).mockRejectedValueOnce(new Error('node offline'))
    render(<RoomView roomId="room-release" api={{ ...fixture, roomMessages }} bots={[]} />)

    expect(await screen.findByText('rooms.loadFailed')).toBeTruthy()
    expect(screen.getByText('node offline')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'common.retry' }))
    expect(await screen.findByText('@qa @docs-keeper can we ship 2.4 today?')).toBeTruthy()
    expect(screen.queryByText('rooms.loadFailed')).toBeNull()
  })

  it('renders transcript without overlay header or card background', async () => {
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': ROOM_CONVERSATION },
    })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    expect(await screen.findByText('@qa @docs-keeper can we ship 2.4 today?')).toBeTruthy()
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
    await user.keyboard('check notes{Enter}')

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        'room-release',
        '<superone-ref><kind>agent</kind><name>Docs Keeper</name><value>docs-keeper</value></superone-ref> check notes',
        { mentions: [{ kind: 'agent', value: 'docs-keeper', displayName: 'Docs Keeper' }] },
      )
    })
  })

  it('restores text and mention chips after remounting and keeps room drafts separate', async () => {
    const user = userEvent.setup()
    const props = { members: ROOM_MEMBERS, onSend: vi.fn().mockResolvedValue(undefined), onStop: vi.fn() }
    const first = render(<RoomChatInput {...props} draftKey="bot-room:a" />)
    await user.type(await screen.findByRole('textbox'), '@do')
    await user.click(await screen.findByRole('option', { name: /Docs Keeper/ }))
    await user.keyboard('review notes')
    first.unmount()

    const view = render(<RoomChatInput {...props} draftKey="bot-room:a" />)
    const input = await screen.findByRole('textbox')
    expect(input).toHaveTextContent('review notes')
    expect(input.querySelector('[data-mention-kind="agent"]')).toBeTruthy()

    view.rerender(<RoomChatInput {...props} draftKey="bot-room:b" />)
    await user.type(await screen.findByRole('textbox'), 'group draft')
    view.rerender(<RoomChatInput {...props} draftKey="bot-room:a" />)
    expect(await screen.findByRole('textbox')).toHaveTextContent('review notes')
    view.rerender(<RoomChatInput {...props} draftKey="bot-room:b" />)
    expect(await screen.findByRole('textbox')).toHaveTextContent('group draft')
  })

  it('keeps the draft after a failed send and clears it after a successful retry', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn().mockRejectedValueOnce(new Error('send failed')).mockResolvedValueOnce(undefined)
    render(<RoomChatInput members={ROOM_MEMBERS} draftKey="bot-room:a" onSend={onSend} onStop={vi.fn()} />)
    const input = await screen.findByRole('textbox')
    await user.type(input, 'retry this draft{Enter}')
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(getRoomDraft('bot-room:a')?.text).toBe('retry this draft')
    expect(input).toHaveTextContent('retry this draft')

    await user.keyboard('{Enter}')
    await waitFor(() => expect(getRoomDraft('bot-room:a')).toBeNull())
    expect(onSend).toHaveBeenCalledTimes(2)
    expect(input).not.toHaveTextContent('retry this draft')
  })

  it('offers @all first, and draws each @ chip with its member\'s avatar', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': [] },
    })
    const postSpy = vi.spyOn(api, 'postRoomMessage')
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    const input = await screen.findByRole('textbox')
    await user.type(input, '@')
    const options = await screen.findAllByRole('option')
    expect(options[0]!.textContent).toContain('All Bots')
    expect(options[0]!.textContent).toContain('@all')
    expect(options[0]!.querySelector('[data-room-group-avatar]')?.getAttribute('data-room-group-avatar')).toBe('2x2')
    await user.click(options[0]!)
    await user.keyboard(' @do')
    const docsOption = await screen.findByRole('option', { name: /Docs Keeper/ })
    expect(docsOption.textContent).toContain('@docs-keeper')
    expect([...docsOption.querySelectorAll('.text-highlighted')].map((el) => el.textContent)).toEqual(['Do', '@do'])
    await user.click(docsOption)

    const chips = [...container.querySelectorAll('[data-room-composer] [data-mention-kind="agent"]')]
    expect(chips[0]!.querySelector('[data-room-group-avatar]')).toBeTruthy()
    expect(chips[1]!.querySelector('[data-bot-avatar]')).toBeTruthy()

    await user.keyboard('{Enter}')
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith('room-release', expect.stringContaining('<value>all</value>'), {
      mentions: [{ kind: 'agent', value: 'all', displayName: 'all' }, { kind: 'agent', value: 'docs-keeper', displayName: 'Docs Keeper' }],
    }))
  })

  it('draws the user\'s sent @ chips with the member\'s avatar, and @all with the group mark', async () => {
    const ref = (value: string, name: string) => `<superone-ref><kind>agent</kind><name>${name}</name><value>${value}</value></superone-ref>`
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': [roomMessage({ kind: 'user' }, `${ref('all', 'all')} ${ref('qa', 'QA')} ship it?`, ['bot-qa'])] },
    })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)
    await screen.findByText(/ship it\?/)
    const chips = [...container.querySelectorAll('[data-room-message="user"] .mention-chip')]
    expect(chips[0]!.querySelector('[data-room-group-avatar]')).toBeTruthy()
    expect(chips[1]!.querySelector('[data-bot-avatar]')?.getAttribute('data-bot-avatar')).toEqual(expect.any(String))
  })

  it('marks a member that is offline on its messages and in the @mention popup, and still lets the user mention it', async () => {
    const user = userEvent.setup()
    const bots = [
      botFixture({ id: 'bot-docs', slug: 'docs-keeper', name: 'Docs Keeper', state: 'paused', pausedAt: '2026-11-28T09:00:00.000Z' }),
      botFixture({ id: 'bot-ops', slug: 'ops', name: 'Ops', harnessDisabled: true }),
      botFixture({ id: 'bot-qa', slug: 'qa', name: 'QA' }),
    ]
    const api = botApiFixture(bots, { rooms: [roomFixture()], roomMessages: { 'room-release': ROOM_CONVERSATION } })
    const postSpy = vi.spyOn(api, 'postRoomMessage')
    const { container } = render(<RoomView roomId="room-release" api={api} bots={bots} />)

    await screen.findByText(/Release notes are drafted/)
    const marked = [...container.querySelectorAll('[data-room-message="bot"]')].filter((row) => row.querySelector('[data-bot-offline]'))
    // Paused, or its harness switched off: both are offline. QA is neither.
    expect(marked.map((row) => row.querySelector('[data-bot-chat-message="bot"] .truncate')?.textContent)).toEqual(['Docs Keeper', 'Ops'])
    expect(marked[0]!.querySelector('[data-bot-state="paused"]')).toBeTruthy()
    expect(marked[0]!.querySelector('[data-bot-offline-dot]')).toBeTruthy()

    const input = await screen.findByRole('textbox')
    await user.type(input, '@')
    const docs = await screen.findByRole('option', { name: /Docs Keeper/ })
    expect(docs.textContent).toContain('rooms.offline')
    expect(docs.querySelector('[data-bot-mention-offline]')?.textContent).toBe('rooms.offlineHint')
    expect(screen.getByRole('option', { name: /QA/ }).querySelector('[data-bot-offline]')).toBeNull()
    await user.click(docs)
    await user.keyboard('for later{Enter}')
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith('room-release', expect.stringContaining('for later'), { mentions: [{ kind: 'agent', value: 'docs-keeper', displayName: 'Docs Keeper' }] }))
  })

  it('shows built-in capabilities alongside room members in @mention popup and hides single-bot portals', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': [] },
    })
    render(<RoomView roomId="room-release" api={api} bots={[]} />)

    const input = await screen.findByRole('textbox')
    await user.type(input, '@')

    expect(await screen.findByRole('option', { name: /Docs Keeper/ })).toBeTruthy()
    expect(screen.getByText('chat.mentionPopup.capabilityBrowser')).toBeTruthy()
    expect(screen.getByText('chat.mentionPopup.capabilitySession')).toBeTruthy()
    expect(screen.getByText('chat.mentionPopup.capabilityEnvironment')).toBeTruthy()
    expect(screen.queryByText('chat.mentionPopup.capabilityMemory')).toBeNull()
    expect(screen.queryByText('chat.mentionPopup.capabilityProject')).toBeNull()
  })

  it('shows every bot that is replying, and the mentioned ones that did not', async () => {
    const api = botApiFixture([], {
      rooms: [roomFixture({
        replyingBotIds: ['bot-qa', 'bot-docs'],
        notices: [{ id: 'n1', botId: 'bot-ops', reason: 'busy', afterSeq: ROOM_CONVERSATION[0]!.seq, at: '' }],
      })],
      roomMessages: { 'room-release': ROOM_CONVERSATION.slice(0, 2) },
    })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)
    await waitFor(() => expect(container.querySelectorAll('[data-bot-working-status]')).toHaveLength(2))
    const notice = container.querySelector('[data-room-notice="busy"]')!
    expect(notice.textContent).toBe('rooms.notice.busy')
    // Under the message it followed, before the next one.
    const rows = [...container.querySelectorAll('[data-room-notice], [data-room-message-actions]')]
    expect(rows.indexOf(notice)).toBe(1)
  })

  it('takes no message in a group left with one bot', async () => {
    const api = botApiFixture([], {
      rooms: [roomFixture({ members: roomFixture().members.slice(0, 1), needsMembers: true })],
      roomMessages: { 'room-release': ROOM_CONVERSATION },
    })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)
    await waitFor(() => expect(container.querySelector('[data-room-needs-members]')?.textContent).toBe('rooms.needsMembers'))
    expect(screen.queryByRole('textbox')).toBeNull()
    // Its log is still there to read.
    expect(container.querySelectorAll('[data-room-message-actions]').length).toBeGreaterThan(0)
  })

  it('shows stop button when a bot is replying', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([], {
      rooms: [roomFixture({ replyingBotIds: ['bot-qa'] })],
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

    expect(await screen.findByText('@qa @docs-keeper can we ship 2.4 today?')).toBeTruthy()
    expect(container.querySelector('[data-room-log]')?.className).toContain('gap-1.5')
    const botBubble = container.querySelector('[data-room-message="bot"] [data-bot-prose-bubble]')
    expect(botBubble).not.toBeNull()
    expect(botBubble?.className).toContain('bg-muted/55')
    expect(container.querySelector('[data-room-message="bot"] [data-bot-standalone-block]')).not.toBeNull()

    const userBubble = container.querySelector('[data-room-message="user"] [data-bot-user-bubble]')
    expect(userBubble).not.toBeNull()
    expect(userBubble?.className).toContain('px-4')
    expect(userBubble?.className).toContain('py-2.5')
    expect(userBubble?.className).toContain('[&_.chat-md]:!my-0')
    expect(userBubble?.className).toContain('[&_.chat-md_p:first-child]:!mt-0')

    const composer = container.querySelector('[data-room-composer]')
    expect(composer?.className).toContain('rounded-xl')
    expect(composer?.className).toContain('border-border')
    expect(composer?.className).toContain('px-3')
    expect(composer?.className).toContain('py-2')

    const editor = screen.getByRole('textbox')
    expect(editor.getAttribute('contenteditable')).toBe('true')
    expect(editor.className).toContain('tiptap')
    expect(editor.className).toContain('min-h-9')
    expect(editor.className).toContain('leading-6')
  })

  it('uses Bot Group terminology across English and Chinese locales', () => {
    expect(en.bots.actions.newRoom).toBe('New Bot Group')
    expect(en.bots.sidebar.roomsSection).toBe('Bot Groups')
    expect(en.rooms.composerPlaceholder).toContain('Bot Group')
    expect(en.rooms.home.title).toBe('Group Home')
    expect(en.settings.bots.rooms.title).toBe('Bot Groups')

    expect(zh.bots.actions.newRoom).toBe('新建 Bot Group')
    expect(zh.bots.sidebar.roomsSection).toBe('Bot Group')
    expect(zh.rooms.composerPlaceholder).toContain('Bot Group')
    expect(zh.rooms.home.title).toBe('Group 主页')
    expect(zh.settings.bots.rooms.title).toBe('Bot Group')
  })

  it('anchors reactions inside prose bubble and matches Bot DM action order and date separators', async () => {
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: {
        'room-release': [
          {
            id: 'msg-day-1-user',
            roomId: 'room-release',
            seq: 1,
            sender: { kind: 'user' },
            content: 'Yesterday question',
            mentions: [],
            createdAt: '2026-04-01T10:00:00.000Z',
          },
          {
            id: 'msg-day-2-bot',
            roomId: 'room-release',
            seq: 2,
            sender: { kind: 'bot', botId: 'bot-qa' },
            content: 'Next day answer',
            mentions: [],
            createdAt: '2026-04-02T10:05:00.000Z',
          },
        ],
      },
    })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    expect(await screen.findByText('Next day answer')).toBeTruthy()

    const separators = container.querySelectorAll('[role="separator"]')
    expect(separators.length).toBe(2)

    const botRow = container.querySelector('[data-room-message="bot"]')!
    const botBubbleWrapper = botRow.querySelector('[data-bot-chat-message="bot"]')!
    const proseBubble = botRow.querySelector('[data-bot-prose-bubble]')!
    const reactionAddBtn = botRow.querySelector('button[aria-label="bots.chat.addReaction"]')
    expect(reactionAddBtn).not.toBeNull()
    expect(botBubbleWrapper.contains(reactionAddBtn)).toBe(true)
    expect(proseBubble.parentElement?.contains(reactionAddBtn)).toBe(true)
    const reactionContainer = reactionAddBtn!.parentElement?.parentElement
    expect(reactionContainer?.className).toContain('-top-2.5')
    expect(reactionContainer?.className).toContain('-right-1.5')
    expect(reactionContainer?.className).not.toContain('-bottom-2.5')

    const botActions = botRow.querySelector('[data-room-message-actions="bot"]')!
    expect(botBubbleWrapper.contains(botActions)).toBe(true)
    expect(botActions.className).toContain('h-3.5')
    expect(botActions.className).toContain('leading-none')
    expect(botActions.className).toContain('!mt-0.5')
    expect(botActions.className).not.toContain('-mb-1.5')
    expect(Array.from(botActions.children).map((el) => el.getAttribute('aria-label') ?? el.tagName.toLowerCase())).toEqual([
      'chat.messageMenu.copy',
      'chat.messageMenu.speak',
      'chat.selectionMenu.addToChat',
      'bots.forward.select',
      'bots.forward.forward',
      'time',
    ])

    const userRow = container.querySelector('[data-room-message="user"]')!
    const userActions = userRow.querySelector('[data-room-message-actions="user"]')!
    expect(userActions.className).toContain('h-3.5')
    expect(userActions.className).toContain('leading-none')
    expect(userActions.className).not.toContain('-mb-1.5')
    expect(Array.from(userActions.children).map((el) => el.getAttribute('aria-label') ?? el.tagName.toLowerCase())).toEqual([
      'time',
      'bots.forward.forward',
      'bots.forward.select',
      'chat.messageMenu.copy',
    ])
  })

  it('scales typography and container tokens on wide panes and responds to content zoom', async () => {
    let zoomCallback: ((action: 'in' | 'out' | 'reset') => void) | null = null
    const prevApp = window.app
    ;(window as unknown as { app?: unknown }).app = {
      onContentZoom: vi.fn((cb: (action: 'in' | 'out' | 'reset') => void) => {
        zoomCallback = cb
        return () => {
          zoomCallback = null
        }
      }),
    }
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 800,
      height: 600,
      top: 0,
      right: 800,
      bottom: 600,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    try {
      const api = botApiFixture([], {
        rooms: [roomFixture()],
        roomMessages: { 'room-release': ROOM_CONVERSATION },
      })
      const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)
      expect(await screen.findByText('@qa @docs-keeper can we ship 2.4 today?')).toBeTruthy()
      const root = container.querySelector('[data-room-view="room-release"]') as HTMLElement
      expect(root.style.getPropertyValue('--spacing')).toBe('0.2875rem')
      expect(root.style.getPropertyValue('--text-sm')).toBe('1.00625rem')
      expect(root.style.getPropertyValue('--container-3xl')).toBe('55.2rem')
      expect(root.style.getPropertyValue('--container-4xl')).toBe('')

      const matchesSpy = vi.spyOn(root, 'matches').mockReturnValue(true)
      try {
        act(() => zoomCallback?.('out'))
        expect(root.style.getPropertyValue('--spacing')).toBe('0.275rem')
        act(() => zoomCallback?.('reset'))
        expect(root.style.getPropertyValue('--spacing')).toBe('0.2875rem')
      } finally {
        matchesSpy.mockRestore()
      }
    } finally {
      rectSpy.mockRestore()
      ;(window as unknown as { app?: unknown }).app = prevApp
    }
  })

  it('renders per-segment reactions and action bars when a bot reply has multiple segments, and anchors legacy reactions to last prose', async () => {
    useBotReactionsStore.getState().reset()
    const prevApp = (window as unknown as { app?: unknown }).app
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: {
        'room-release': [
          {
            id: 'msg-multi-prose-bot',
            roomId: 'room-release',
            seq: 1,
            sender: { kind: 'bot', botId: 'bot-qa' },
            content: 'First paragraph\n\n| Check | Status |\n| --- | --- |\n| Tests | Pass |\n\nLast paragraph',
            mentions: [],
            createdAt: '2026-04-02T10:05:00.000Z',
          },
        ],
      },
    })
    ;(window as unknown as { app?: unknown }).app = {
      bots: {
        reactions: vi.fn(async () => [
          {
            id: 'r-bot-legacy',
            botId: 'bot-qa',
            sessionId: 'room:room-release',
            messageId: 'msg-multi-prose-bot',
            emoji: '🎉',
            reactorKind: 'bot',
            reactorId: 'bot-qa',
            reactorName: 'QA',
            createdAt: '2026-04-02T10:06:00.000Z',
          },
        ]),
        toggleReaction: api.toggleReaction,
      },
    }
    try {
      const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

      expect(await screen.findByText('Last paragraph')).toBeTruthy()
      const botRow = container.querySelector('[data-room-message="bot"]')!
      const segments = botRow.querySelectorAll('[data-bot-segment-id]')
      expect(segments).toHaveLength(3)
      expect(botRow.querySelectorAll('button[aria-label="bots.chat.addReaction"]')).toHaveLength(3)

      const actionBars = botRow.querySelectorAll('[data-room-message-actions="bot"]')
      expect(actionBars).toHaveLength(3)
      expect(actionBars[0]!.querySelector('[aria-label="chat.messageMenu.speak"]')).not.toBeNull()
      expect(actionBars[1]!.querySelector('[aria-label="chat.messageMenu.speak"]')).toBeNull()
      expect(actionBars[2]!.querySelector('[aria-label="chat.messageMenu.speak"]')).not.toBeNull()
      for (const bar of actionBars) {
        expect(bar.lastElementChild?.tagName.toLowerCase()).toBe('time')
      }

      await waitFor(() => {
        expect(segments[2]!.querySelector('[data-bot-reactions]')?.textContent).toContain('🎉')
      })
      expect(segments[0]!.querySelector('[data-bot-reactions]')).toBeNull()
      expect(segments[1]!.querySelector('[data-bot-reactions]')).toBeNull()
    } finally {
      ;(window as unknown as { app?: unknown }).app = prevApp
      useBotReactionsStore.getState().reset()
    }
  })

  it('adds mt-2 spacing between consecutive same-day bot messages but not after user messages or date separators', async () => {
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: {
        'room-release': [
          {
            id: 'msg-u1',
            roomId: 'room-release',
            seq: 1,
            sender: { kind: 'user' },
            content: 'Status?',
            mentions: [],
            createdAt: '2026-04-02T10:00:00.000Z',
          },
          {
            id: 'msg-b1',
            roomId: 'room-release',
            seq: 2,
            sender: { kind: 'bot', botId: 'bot-qa' },
            content: 'First bot reply',
            mentions: [],
            createdAt: '2026-04-02T10:01:00.000Z',
          },
          {
            id: 'msg-b2',
            roomId: 'room-release',
            seq: 3,
            sender: { kind: 'bot', botId: 'bot-docs' },
            content: 'Second bot reply',
            mentions: [],
            createdAt: '2026-04-02T10:02:00.000Z',
          },
          {
            id: 'msg-b3',
            roomId: 'room-release',
            seq: 4,
            sender: { kind: 'bot', botId: 'bot-qa' },
            content: 'Next day bot reply',
            mentions: [],
            createdAt: '2026-04-03T10:02:00.000Z',
          },
        ],
      },
    })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    expect(await screen.findByText('Next day bot reply')).toBeTruthy()
    const botRows = container.querySelectorAll('[data-room-message="bot"]')
    expect(botRows).toHaveLength(3)
    expect(botRows[0]!.className).not.toContain('mt-2')
    expect(botRows[1]!.className).toContain('mt-2')
    expect(botRows[2]!.className).not.toContain('mt-2')
  })

  it('skips markRoomRead while markRead is false', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const markRoomRead = vi.fn(async () => {})
    const api = {
      ...botApiFixture([], {
        rooms: [roomFixture({ unread: 3 })],
        roomMessages: {
          'room-release': [
            {
              id: 'msg-b1',
              roomId: 'room-release',
              seq: 1,
              sender: { kind: 'bot', botId: 'bot-qa' },
              content: 'Unread bot message',
              mentions: [],
              createdAt: '2026-04-02T10:01:00.000Z',
            },
          ],
        },
      }),
      markRoomRead,
    }
    const { rerender } = render(<RoomView roomId="room-release" api={api} bots={[]} markRead={false} />)

    expect(await screen.findByText('Unread bot message')).toBeTruthy()
    expect(markRoomRead).not.toHaveBeenCalled()

    rerender(<RoomView roomId="room-release" api={api} bots={[]} markRead />)
    await waitFor(() => expect(markRoomRead).toHaveBeenCalledWith('room-release'))
  })

  it('opens selection context menu with Copy, Add to Chat, and Add Comment (without Ask in Side Chat), and disables it in selectionMode', async () => {
    const api = botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': ROOM_CONVERSATION } })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    const botText = await screen.findByText(/Ready when you are/)
    expect(container.querySelector('[data-room-message="user"]')?.getAttribute('data-message-id')).toBe(ROOM_CONVERSATION[0]!.id)
    expect(container.querySelector('[data-room-message="bot"]')?.getAttribute('data-message-id')).toBe(ROOM_CONVERSATION[1]!.id)

    selectTextIn(botText, 'Ready when you are')
    fireEvent.contextMenu(botText, { clientX: 50, clientY: 60 })

    expect(screen.getByText('chat.selectionMenu.copy')).toBeTruthy()
    expect(screen.getByText('chat.selectionMenu.addToChat')).toBeTruthy()
    expect(screen.getByText('chat.selectionMenu.addComment')).toBeTruthy()
    expect(screen.queryByText('chat.selectionMenu.askInSideChat')).toBeNull()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByText('chat.selectionMenu.copy')).toBeNull()

    const selectBtn = container.querySelector('[data-room-message="bot"] button[aria-label="bots.forward.select"]')!
    fireEvent.click(selectBtn)
    const cancelBtn = await screen.findByRole('button', { name: 'bots.forward.cancel' })

    const evt = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 60 })
    botText.dispatchEvent(evt)
    expect(evt.defaultPrevented).toBe(false)
    expect(screen.queryByText('chat.selectionMenu.copy')).toBeNull()

    fireEvent.click(cancelBtn)
  })

  it('appends a quote chip to RoomChatInput when Add to Chat is clicked from the selection menu', async () => {
    const api = botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': ROOM_CONVERSATION } })
    const postRoomMessage = vi.spyOn(api, 'postRoomMessage')
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    const botText = await screen.findByText(/Ready when you are/)
    selectTextIn(botText, 'Ready when you are')
    fireEvent.contextMenu(botText, { clientX: 50, clientY: 60 })
    act(() => {
      screen.getByText('chat.selectionMenu.addToChat').click()
    })

    const composer = container.querySelector('[data-room-composer]')!
    expect(composer.textContent).toContain('Ready when you are')
    const sendBtn = screen.getByRole('button', { name: 'rooms.send' })
    expect((sendBtn as HTMLButtonElement).disabled).toBe(false)

    await userEvent.click(sendBtn)
    await waitFor(() => expect(postRoomMessage).toHaveBeenCalledWith(
      'room-release',
      '<quote>\nReady when you are\n</quote>',
      undefined,
    ))
  })

  it('creates sticky-note reply comments, re-opens editor from chips, sends <reply_comments>, and clears comments', async () => {
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(() => {
      const rect = new DOMRect(12, 24, 90, 16)
      return { length: 1, item: (i: number) => (i === 0 ? rect : null), [Symbol.iterator]: function* () { yield rect } } as DOMRectList
    })
    const api = botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': ROOM_CONVERSATION } })
    const postRoomMessage = vi.spyOn(api, 'postRoomMessage')
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    const botText = await screen.findByText(/Ready when you are/)
    selectTextIn(botText, 'Ready when you are')
    fireEvent.contextMenu(botText, { clientX: 50, clientY: 60 })
    act(() => {
      screen.getByText('chat.selectionMenu.addComment').click()
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[data-plan-draft]')
    expect(textarea).toBeTruthy()
    fireEvent.change(textarea!, { target: { value: 'Check this line' } })
    fireEvent.keyDown(textarea!, { key: 'Enter', metaKey: true })

    await waitFor(() => {
      expect(screen.getByText('chat.replyComments.count')).toBeTruthy()
      expect(container.querySelectorAll('svg')).toBeTruthy()
    })
    const pinButton = container.querySelector('button[aria-label*="chat.plan.comments"]')
    expect(pinButton).toBeTruthy()

    await userEvent.click(screen.getByText('chat.replyComments.count'))
    const commentBtn = await screen.findByText('Check this line')
    await userEvent.click(commentBtn)

    await waitFor(() => {
      const reopened = container.querySelector<HTMLTextAreaElement>('textarea[data-plan-draft]')
      expect(reopened).toBeTruthy()
      expect(reopened!.value).toBe('Check this line')
    })
    fireEvent.keyDown(container.querySelector('textarea[data-plan-draft]')!, { key: 'Escape' })

    const sendBtn = screen.getByRole('button', { name: 'rooms.send' })
    expect((sendBtn as HTMLButtonElement).disabled).toBe(false)
    await userEvent.click(sendBtn)

    await waitFor(() => expect(postRoomMessage).toHaveBeenCalledWith(
      'room-release',
      '<reply_comments>\nThe user commented on passages of this conversation:\n\n1. On this passage:\n> Ready when you are\nComment: Check this line\n</reply_comments>',
      undefined,
    ))
    // The composer's chip is cleared; the sent message shows the comment as its own chip.
    await waitFor(() => {
      const chips = screen.queryAllByText('chat.replyComments.count')
      expect(chips).toHaveLength(1)
      expect(chips[0]!.closest('[data-room-message="user"]')).not.toBeNull()
    })
  })

  it('renders standalone image, video, and audio attachments outside prose bubbles in room bot messages', async () => {
    const mediaReply: RoomMessage = {
      id: 'm-media',
      roomId: 'room-release',
      seq: 60,
      sender: { kind: 'bot', botId: 'bot-qa' },
      content: [
        'Rendered attachments:',
        '',
        '![shot](/tmp/shot.png)',
        '',
        '![clip](/tmp/clip.mp4)',
        '',
        '![voice](/tmp/voice.mp3)',
        '',
        '<video src="/tmp/demo.webm" controls></video>',
      ].join('\n'),
      mentions: [],
      createdAt: new Date(0).toISOString(),
    }
    const mediaOnlyReply: RoomMessage = {
      id: 'm-media-only',
      roomId: 'room-release',
      seq: 61,
      sender: { kind: 'bot', botId: 'bot-ops' },
      content: '![only](/tmp/only.png)',
      mentions: [],
      createdAt: new Date(0).toISOString(),
    }
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': [mediaReply, mediaOnlyReply] },
    })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    await screen.findByText('Rendered attachments:')
    const msgEl = container.querySelector('[data-message-id="m-media"]')!
    expect(msgEl.querySelectorAll('[data-bot-prose-bubble]')).toHaveLength(1)
    expect(msgEl.querySelectorAll('[data-bot-standalone-block]')).toHaveLength(4)

    const mediaOnlyEl = container.querySelector('[data-message-id="m-media-only"]')!
    expect(mediaOnlyEl.querySelectorAll('[data-bot-prose-bubble]')).toHaveLength(0)
    expect(mediaOnlyEl.querySelectorAll('[data-bot-standalone-block]')).toHaveLength(1)
    expect(mediaOnlyEl.querySelector('button[aria-label="bots.chat.addReaction"]')).toBeTruthy()
  })

  it('virtualizes long room histories inside VirtualTranscriptList', async () => {
    const longHistory: RoomMessage[] = Array.from({ length: 24 }, (_, idx) =>
      roomMessage(
        idx % 2 === 0 ? { kind: 'user' } : { kind: 'bot', botId: 'bot-qa' },
        `Room message #${idx + 1}`,
      ),
    )
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': longHistory },
    })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    await waitFor(() => {
      const list = container.querySelector<HTMLElement>('[data-virtual-transcript]')
      expect(list).toBeTruthy()
      expect(parseFloat(list!.style.height)).toBeGreaterThan(0)
    })
    expect(container.querySelectorAll('[data-room-message]').length).toBeLessThan(longHistory.length)
  })
})
