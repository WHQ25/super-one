import type { Meta, StoryObj } from '@storybook/react-vite'
import { BotEmptyState } from './BotEmptyState'
import { botFixture, MAIN_BOT_FIXTURE } from '../sidebar/bot-fixtures'

const meta = {
  title: 'Bots/BotEmptyState',
  component: BotEmptyState,
  render: (args) => <div className="h-[480px] border border-border bg-background"><BotEmptyState {...args} /></div>,
} satisfies Meta<typeof BotEmptyState>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: { bot: botFixture() },
}

export const MainBot: Story = {
  args: { bot: MAIN_BOT_FIXTURE },
}

export const Introducing: Story = {
  args: { bot: botFixture({ state: 'working' }) },
}
