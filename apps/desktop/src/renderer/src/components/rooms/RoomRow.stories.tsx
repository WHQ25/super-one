import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { RoomRow } from '../sidebar/BotsSection'
import { roomFixture } from './room-fixtures'

const meta = {
  title: 'Sidebar/RoomRow',
  component: RoomRow,
  args: { room: roomFixture(), isActive: false, onOpen: fn() },
  render: (args) => <div className="w-72 bg-sidebar p-2 text-sidebar-foreground"><RoomRow {...args} /></div>,
} satisfies Meta<typeof RoomRow>

export default meta
type Story = StoryObj<typeof meta>

export const Idle: Story = {}
export const Unread: Story = { args: { room: roomFixture({ unread: 4 }) } }
export const Active: Story = { args: { room: roomFixture({ replyingBotIds: ['bot-qa'], unread: 1 }), isActive: true } }
