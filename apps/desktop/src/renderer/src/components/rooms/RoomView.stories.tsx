import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { RoomView } from './RoomView'
import { botApiFixture } from '../bots/bot-api-fixture'
import { ROOM_CONVERSATION, roomFixture, roomMessage } from './room-fixtures'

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
  args: { roomId: 'room-release', api: botApiFixture([], { rooms: [roomFixture({ replyingBotId: 'bot-qa' })], roomMessages: { 'room-release': ROOM_CONVERSATION.slice(0, 1) } }) },
}

export const TurnCeilingReached: Story = {
  args: { roomId: 'room-release', api: botApiFixture([], { rooms: [roomFixture({ waitingForUser: true })], roomMessages: { 'room-release': ROOM_CONVERSATION } }) },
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
      rooms: [roomFixture({ replyingBotId: 'bot-ops' })],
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

export const Narrow: Story = {
  args: UserAndThreeBots.args,
  render: (args) => <div className="h-[560px] w-80 border border-border"><RoomView {...args} /></div>,
}
