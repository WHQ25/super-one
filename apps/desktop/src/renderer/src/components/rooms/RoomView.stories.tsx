import { useState } from 'react'
import { RoomChatInput } from '../chat/composer/RoomChatInput'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { RoomView } from './RoomView'
import { useMessageJumpStore } from '@/stores/message-jump'
import { CopyableMarkdown } from '../chat/markdown/CopyableMarkdown'
import { fileLinkComponents } from '../chat/markdown/chat-markdown-components'
import { botApiFixture } from '../bots/bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'
import { liveRoomApi, ROOM_CONVERSATION, ROOM_MEMBERS, roomFixture, roomMessage } from './room-fixtures'
import { messageContextSuffix } from '@superone/shared/message-context-text'

const LONG = Array.from({ length: 12 }, (_, i) => `Step ${i + 1}: check the dashboard, compare the error rate against yesterday and note anything above two percent.`).join('\n')

const meta = {
  title: 'Bots/RoomView',
  component: RoomView,
  render: (args) => <div className="h-[560px] border border-border"><RoomView {...args} /></div>,
} satisfies Meta<typeof RoomView>

export default meta
type Story = StoryObj<typeof meta>

export const Empty: Story = { args: { roomId: 'room-release', api: botApiFixture([], { rooms: [roomFixture()] }) } }

export const UserAndThreeBots: Story = {
  args: { roomId: 'room-release', api: botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': ROOM_CONVERSATION } }) },
}

export const BotReplying: Story = {
  args: { roomId: 'room-release', api: botApiFixture([], { rooms: [roomFixture({ replyingBotIds: ['bot-qa'] })], roomMessages: { 'room-release': ROOM_CONVERSATION.slice(0, 1) } }) },
}

/** Members a message mentions reply at the same time: each shows its own bubble. */
export const TwoBotsReplying: Story = {
  args: { roomId: 'room-release', api: botApiFixture([], { rooms: [roomFixture({ replyingBotIds: ['bot-qa', 'bot-docs'] })], roomMessages: { 'room-release': ROOM_CONVERSATION.slice(0, 1) } }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole('status', { name: /QA is replying/ })).toBeVisible()
    await expect(canvas.getByRole('status', { name: /Docs Keeper is replying/ })).toBeVisible()
  },
}

/** A mentioned bot that did not reply is named under the message it followed; the notice is not part of the log. */
export const SkippedTurns: Story = {
  args: {
    roomId: 'room-release',
    api: botApiFixture([], {
      rooms: [roomFixture({
        notices: [
          { id: 'n1', botId: 'bot-docs', reason: 'busy', afterSeq: ROOM_CONVERSATION[1]!.seq, at: '2026-11-28T09:12:00.000Z' },
          { id: 'n2', botId: 'bot-ops', reason: 'failed', afterSeq: ROOM_CONVERSATION[3]!.seq, at: '2026-11-28T09:14:00.000Z' },
        ],
      })],
      roomMessages: { 'room-release': ROOM_CONVERSATION },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText(/Docs Keeper was busy/)).toBeVisible()
    await expect(canvas.getByText(/Ops could not reply/)).toBeVisible()
  },
}

const LONG_LOG = Array.from({ length: 18 }, (_, i) => roomMessage(
  i % 3 === 0 ? { kind: 'user' } : { kind: 'bot', botId: i % 3 === 1 ? 'bot-qa' : 'bot-ops' },
  i % 3 === 0 ? `@qa @ops status of step ${i / 3 + 1}?` : `Step ${Math.floor(i / 3) + 1} is done on my side; nothing above the error budget.`,
))
const scrolledUp = liveRoomApi(botApiFixture([], {}), LONG_LOG)

/**
 * Reading older messages: the log stays where the user scrolled to, the
 * button counts what arrived, and it takes the user to the end. Replies that
 * arrive there are not read until then.
 */
export const NewMessagesWhileScrolledUp: Story = {
  args: { roomId: 'room-release', api: scrolledUp.api },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText(/status of step 6/)).toBeVisible()
    const viewport = canvasElement.querySelector<HTMLElement>('[data-room-viewport]')!
    viewport.scrollTop = 0
    viewport.dispatchEvent(new Event('scroll'))
    await expect(await canvas.findByRole('button', { name: 'Jump to the latest message' })).toBeVisible()
    scrolledUp.arrive({ kind: 'bot', botId: 'bot-qa' }, 'The nightly run just went green.')
    scrolledUp.arrive({ kind: 'bot', botId: 'bot-ops' }, 'Deploy window is open until 18:00.')
    const jump = await canvas.findByRole('button', { name: '2 new messages' })
    await expect(viewport.scrollTop).toBe(0)
    await userEvent.click(jump)
    await expect(await canvas.findByText('Deploy window is open until 18:00.')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: /new message/ })).toBeNull()
  },
}

const NAMED = [
  { botId: 'bot-a', name: '运维助手', slug: 'bot', avatar: { emoji: '🛠️' } },
  { botId: 'bot-b', name: '文档助手', slug: 'bot-2', avatar: { emoji: '📚' } },
]

/** Bots address each other by handle (`@bot-2`); the user reads the member's name. Code keeps the handle. */
export const HandlesShownAsNames: Story = {
  args: {
    roomId: 'room-release',
    api: botApiFixture([], {
      rooms: [roomFixture({ members: NAMED })],
      roomMessages: {
        'room-release': [
          roomMessage({ kind: 'user' }, '@bot 今天能发版吗？', ['bot-a']),
          roomMessage({ kind: 'bot', botId: 'bot-a' }, '迁移已在预发环境跑完。@bot-2 请确认发布说明，句柄写作 `@bot-2`。', ['bot-b']),
          roomMessage({ kind: 'bot', botId: 'bot-b' }, '发布说明已更新，@bot 可以发版了。', ['bot-a']),
        ],
      },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText(/@文档助手 请确认发布说明/)).toBeVisible()
    await expect(canvas.getByText(/@运维助手 可以发版了/)).toBeVisible()
    await expect(canvas.getByText('@bot-2')).toBeVisible()
  },
}

const WITH_OFFLINE = [
  botFixture({ id: 'bot-ops', slug: 'ops', name: 'Ops', description: 'Runs deploys and migrations.' }),
  botFixture({ id: 'bot-docs', slug: 'docs-keeper', name: 'Docs Keeper', description: 'Keeps the release notes.', state: 'paused', pausedAt: '2026-11-28T09:00:00.000Z' }),
  botFixture({ id: 'bot-qa', slug: 'qa', name: 'QA', description: 'Runs the test suites.', harnessDisabled: true }),
]

/** A member that is paused, or whose harness is off, is marked on its messages and in the @ popup; it can still be mentioned. */
export const OfflineMembers: Story = {
  args: {
    roomId: 'room-release',
    bots: WITH_OFFLINE,
    api: botApiFixture(WITH_OFFLINE, { rooms: [roomFixture()], roomMessages: { 'room-release': ROOM_CONVERSATION } }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText(/Release notes are drafted/)).toBeVisible()
    await expect(canvasElement.querySelectorAll('[data-room-message="bot"] [data-bot-offline]')).toHaveLength(2)
    await userEvent.type(canvas.getByRole('textbox'), '@')
    const docs = await canvas.findByRole('option', { name: /Docs Keeper/ })
    await expect(within(docs).getByText('Offline')).toBeVisible()
    await expect(within(docs).getByText(/will not reply until it is back/)).toBeVisible()
    await expect(within(canvas.getByRole('option', { name: /Ops/ })).queryByText('Offline')).toBeNull()
  },
}

export const OfflineMembersNarrow: Story = {
  ...OfflineMembers,
  render: (args) => <div className="h-[560px] w-[320px] border border-border"><RoomView {...args} /></div>,
}

/** What the user forwarded is set apart from the user's own note, under the name of who wrote it. */
export const ForwardedMessages: Story = {
  args: {
    roomId: 'room-release',
    api: botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: {
        'room-release': [
          ...ROOM_CONVERSATION,
          {
            ...roomMessage({ kind: 'user' }, '@ops is this still the plan?', ['bot-ops']),
            forwarded: [
              { senderName: 'SuperBot', content: 'Rollout plan:\n\n1. Freeze main at 14:00\n2. Tag `v2.4.0`\n3. @qa signs off before the deploy' },
              { senderName: 'You', content: 'Fine by me, as long as the migration runs first.' },
            ],
          },
          { ...roomMessage({ kind: 'user' }, ''), forwarded: [{ senderName: 'QA', content: 'Smoke tests are green on staging.' }] },
        ],
      },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText('Forwarded from SuperBot, You')).toBeVisible()
    await expect(canvas.getByText('Forwarded from QA')).toBeVisible()
    await expect(canvas.getByText(/is this still the plan/)).toBeVisible()
  },
}

export const ForwardedMessagesNarrow: Story = {
  ...ForwardedMessages,
  render: (args) => <div className="h-[560px] w-[320px] border border-border"><RoomView {...args} /></div>,
}

const QUOTED_LOG = [
  roomMessage({ kind: 'user' }, `@qa can you double-check this?${messageContextSuffix({ userSelections: ['Ready when you are — the release branch is cut.'] })}`),
  roomMessage({ kind: 'user' }, messageContextSuffix({
    userSelections: ['src/release/notes.ts:L4-L5\nconst channel = "beta"\nconst rollout = 0.1'],
    replyComments: [
      { quote: 'Ready when you are', text: 'Who owns the rollback plan?' },
      { quote: 'the release branch is cut', text: 'Which commit?\nLink it here.' },
    ],
  }).trimStart()),
]

/** Quotes and comments sent with words, and with none: both show their chips instead of the tags the bots read. */
export const QuotesAndComments: Story = {
  args: { roomId: 'room-release', api: botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': QUOTED_LOG } }) },
  render: (args) => <div className="h-[560px] w-[720px] border border-border"><RoomView {...args} /></div>,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText(/double-check this/)).toBeVisible()
    await expect(canvas.queryByText(/<quote>|<reply_comments>/)).toBeNull()
  },
}

export const QuotesAndCommentsNarrow: Story = {
  ...QuotesAndComments,
  render: (args) => <div className="h-[560px] w-[320px] border border-border"><RoomView {...args} /></div>,
}

/** A group left with one bot keeps its log and takes no new message until a bot is added. */
export const NeedsMembers: Story = {
  args: {
    roomId: 'room-release',
    api: botApiFixture([], { rooms: [roomFixture({ members: ROOM_MEMBERS.slice(0, 1), needsMembers: true })], roomMessages: { 'room-release': ROOM_CONVERSATION } }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText(/needs at least 2 bots/)).toBeVisible()
    await expect(canvas.queryByRole('textbox')).toBeNull()
  },
}

export const NeedsMembersNarrow: Story = {
  ...NeedsMembers,
  render: (args) => <div className="h-[560px] w-[320px] border border-border"><RoomView {...args} /></div>,
}

/** The bots used the turn limit the user set: the room waits for the user. */
export const TurnLimitReached: Story = {
  args: { roomId: 'room-release', api: botApiFixture([], { rooms: [roomFixture({ waitingForUser: true, turnLimit: 6 })], roomMessages: { 'room-release': ROOM_CONVERSATION } }) },
}

/** A message that mentions nobody is recorded and starts no turn; the log says so. */
export const NobodyMentioned: Story = {
  args: {
    roomId: 'room-release',
    api: botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': [...ROOM_CONVERSATION, roomMessage({ kind: 'user' }, 'Thanks all, shipping after lunch.')] } }),
  },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/No bot was mentioned/)).toBeVisible()
  },
}

/** The log could not be read: the reason and a retry, not an endless spinner. Retry loads it. */
export const LoadFailed: Story = {
  args: {
    roomId: 'room-release',
    api: (() => {
      const api = botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': ROOM_CONVERSATION } })
      return {
        ...api,
        // Fails until the failure is on screen, so Retry is what loads the log.
        roomMessages: async (roomId: string) => {
          if (!document.querySelector('[data-room-load-error]')) throw new Error('The node that keeps this group is offline.')
          return api.roomMessages(roomId)
        },
      }
    })(),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole('alert')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /retry/i }))
    await expect(await canvas.findByText(/can we ship 2.4 today/)).toBeVisible()
  },
}

export const MemberWaitingForApproval: Story = {
  args: {
    roomId: 'room-release',
    api: botApiFixture([], {
      rooms: [roomFixture({ replyingBotIds: ['bot-ops'] })],
      roomMessages: { 'room-release': [...ROOM_CONVERSATION, roomMessage({ kind: 'user' }, '@ops run the migration on production.', ['bot-ops'])] },
    }),
  },
}

export const LongMessages: Story = {
  args: { roomId: 'room-release', api: botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': [roomMessage({ kind: 'user' }, `@ops ${LONG}`, ['bot-ops']), roomMessage({ kind: 'bot', botId: 'bot-ops' }, LONG)] } }) },
}

export const MentionAndSend: Story = {
  args: { roomId: 'room-release', api: botApiFixture([], { rooms: [roomFixture()] }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const input = canvas.getByRole('textbox')
    await userEvent.type(input, '@do')
    await userEvent.click(await canvas.findByRole('option', { name: /Docs Keeper/ }))
    await userEvent.type(input, 'please update the notes')
    await userEvent.click(canvas.getByRole('button', { name: 'Send' }))
    await expect(await canvas.findByText('Docs Keeper')).toBeVisible()
    await expect(await canvas.findByText(/please update the notes/)).toBeVisible()
  },
}

const ref = (value: string, name: string) => `<superone-ref><kind>agent</kind><name>${name}</name><value>${value}</value></superone-ref>`

/** The user's @ chips: @all with the group mark, each member with its own avatar. Type `@` to see @all first in the popup. */
export const MentionChipsWithAvatars: Story = {
  args: {
    roomId: 'room-release',
    api: botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: {
        'room-release': [
          roomMessage({ kind: 'user' }, `${ref('all', 'all')} standup: what is left for 2.4?`, ROOM_MEMBERS.map((member) => member.botId)),
          roomMessage({ kind: 'user' }, `${ref('docs-keeper', 'Docs Keeper')} ${ref('qa', 'QA')} please pair on the notes`, ['bot-docs', 'bot-qa']),
        ],
      },
    }),
  },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByText(/please pair on the notes/)
    await expect(canvasElement.querySelectorAll('[data-room-message="user"] .mention-chip [data-bot-avatar]')).toHaveLength(2)
    const input = within(canvasElement).getByRole('textbox')
    await userEvent.type(input, '@')
    await expect((await within(canvasElement).findAllByRole('option'))[0]).toHaveTextContent('all')
  },
}

const WIDE_BLOCKS = [
  'Where each stage of a turn lives:',
  '',
  '| Stage | Desktop owner | Mobile owner | Request | Response | Persistence | Recovery | Notes |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| Compose | Chat composer | Native composer | sendMessage | accepted | message history | restore draft | Preserve user input |',
  '| Execute | Session backend | Remote transport | startTurn | content delta | event stream | reconnect | Keep the active turn visible |',
  '',
  '```mermaid',
  'flowchart LR',
  '  A[Compose message] --> B[Validate request] --> C[Start session turn] --> D[Run agent tools] --> E[Stream response] --> F[Persist history] --> G[Render transcript]',
  '```',
].join('\n')

/** Tables and diagrams a bot posts grow into the room's side margins, centered on the message column. */
export const WideTableAndDiagram: Story = {
  args: {
    roomId: 'room-release',
    api: botApiFixture([], { rooms: [roomFixture()], roomMessages: { 'room-release': [roomMessage({ kind: 'bot', botId: 'bot-ops' }, WIDE_BLOCKS)] } }),
    renderMarkdown: (text) => <CopyableMarkdown text={text} isStreaming={false} components={fileLinkComponents} />,
  },
  render: (args) => <div className="h-[560px] w-[1200px] max-w-full border border-border"><RoomView {...args} /></div>,
  play: async ({ canvasElement }) => {
    await waitFor(() => {
      const view = (canvasElement.querySelector('[data-room-view]') as HTMLElement).getBoundingClientRect()
      const columns = [...canvasElement.querySelectorAll<HTMLElement>('[data-bot-standalone-block]')]
      expect(columns).toHaveLength(2)
      expect(columns[1]!.querySelector('[data-chat-mermaid]')).toHaveAttribute('data-chat-mermaid', 'preview')
      for (const column of columns) {
        const block = column.querySelector('[data-streamdown="table-wrapper"], [data-chat-mermaid="preview"]') as HTMLElement
        const wide = block.getBoundingClientRect()
        const box = column.getBoundingClientRect()
        expect(wide.width).toBeGreaterThan(box.width + 1)
        expect(wide.left).toBeGreaterThanOrEqual(view.left - 1)
        expect(wide.right).toBeLessThanOrEqual(view.right - 28)
        expect((wide.left + wide.right) / 2).toBeCloseTo((box.left + box.right) / 2, 0)
      }
    }, { timeout: 10_000 })
  },
}

export const Narrow: Story = {
  args: UserAndThreeBots.args,
  render: (args) => <div className="h-[560px] w-80 border border-border"><RoomView {...args} /></div>,
}

export const SelectionMenuAndReplyComments: Story = {
  args: {
    roomId: 'room-release',
    api: botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': ROOM_CONVERSATION },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const target = await canvas.findByText(/Ready when you are/)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT)
    const node = walker.nextNode()!
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, Math.min(18, node.textContent?.length ?? 0))
    selection.addRange(range)
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160 }))
    await expect(within(document.body).getByText('Add Comment')).toBeVisible()
    await userEvent.click(within(document.body).getByText('Add Comment'))
    const draft = canvasElement.querySelector<HTMLTextAreaElement>('textarea[data-plan-draft]')!
    await expect(draft).toBeVisible()
    await userEvent.type(draft, 'Verify before release')
    draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    await expect(await canvas.findByText('1 comment')).toBeVisible()
  },
}

const JUMP_LOG = Array.from({ length: 18 }, (_, i) => roomMessage(
  i % 3 === 0 ? { kind: 'user' } : { kind: 'bot', botId: i % 3 === 1 ? 'bot-qa' : 'bot-ops' },
  i % 3 === 0 ? `@qa @ops review checkpoint ${i / 3 + 1}` : `Checkpoint ${Math.floor(i / 3) + 1} verified with zero regressions.`,
))

export const JumpToHighlightedMessage: Story = {
  args: {
    roomId: 'room-jump',
    api: botApiFixture([], {
      rooms: [roomFixture({ id: 'room-jump', name: 'Release Room' })],
      roomMessages: { 'room-jump': JUMP_LOG },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText(/review checkpoint 6/)).toBeVisible()
    const target = JUMP_LOG[4]!
    useMessageJumpStore.getState().requestRoomMessageJump('room-jump', target.id)
    await waitFor(() => {
      const el = canvasElement.querySelector(`[data-message-id="${target.id}"]`)
      expect(el).toHaveAttribute('data-message-highlighted')
    })
  },
}

function DraftSwitchExample() {
  const [room, setRoom] = useState('Release')
  return (
    <div className="flex flex-col gap-4 p-4">
      <button type="button" onClick={() => setRoom(room === 'Release' ? 'Docs' : 'Release')}>
        Switch to {room === 'Release' ? 'Docs' : 'Release'}
      </button>
      <strong>{room}</strong>
      <RoomChatInput
        members={ROOM_MEMBERS}
        draftKey={`story:room-draft:${room}`}
        onSend={async () => {}}
        onStop={() => {}}
      />
    </div>
  )
}

export const RoomDrafts: Story = {
  args: { roomId: 'room-release', api: botApiFixture([], { rooms: [roomFixture()] }) },
  render: () => <DraftSwitchExample />,
}
