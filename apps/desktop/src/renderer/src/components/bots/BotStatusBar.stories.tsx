import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { BotStatusBar } from './BotStatusBar'
import { botFixture, MAIN_BOT_FIXTURE, sandboxBotFixture } from '../sidebar/bot-fixtures'

const meta = {
  title: 'Bots/BotStatusBar',
  component: BotStatusBar,
  args: { onOpenSettings: fn() },
  render: (args) => <div className="@container max-w-2xl bg-card py-2"><BotStatusBar {...args} /></div>,
} satisfies Meta<typeof BotStatusBar>

export default meta
type Story = StoryObj<typeof meta>

export const HostBot: Story = {
  args: { bot: MAIN_BOT_FIXTURE },
}

export const SandboxBot: Story = {
  args: { bot: sandboxBotFixture({ state: 'running', backend: 'docker' }) },
}

export const RemoteBot: Story = {
  args: {
    bot: botFixture({
      spec: {
        ...botFixture().spec,
        computer: { kind: 'remote', environmentId: 'env-mac-mini' },
      },
    }),
  },
}
