import type { Meta, StoryObj } from '@storybook/react'
import { BotRuntimesPanel } from './BotRuntimesPanel'

const meta: Meta<typeof BotRuntimesPanel> = {
  title: 'Bots/BotRuntimesPanel',
  component: BotRuntimesPanel,
  parameters: { layout: 'padded' },
}

export default meta
type Story = StoryObj<typeof BotRuntimesPanel>

export const MixedStates: Story = {
  args: {
    botId: 'bot-1',
    initialRuntimes: [
      {
        id: 'default',
        label: 'Default',
        harnessId: 'claude',
        model: 'claude-sonnet-4-6',
        isDefault: true,
        available: true,
        availabilityReason: 'ready',
        environmentId: 'local',
        modalities: ['text'],
        tools: ['files', 'bot_action'],
        permittedDestinations: ['local'],
        activeSessions: 1,
        revision: 'rev-1',
      },
      {
        id: 'reasoning',
        label: 'Reasoning',
        harnessId: 'codex',
        model: 'gpt-5',
        isDefault: false,
        available: false,
        availabilityReason: 'unauthenticated',
        environmentId: 'local',
        modalities: ['text', 'audio'],
        tools: ['files', 'bot_action'],
        permittedDestinations: ['local'],
        activeSessions: 0,
        revision: 'rev-2',
      },
      {
        id: 'budget-capped',
        label: 'High Cost',
        harnessId: 'claude',
        model: 'claude-opus-4-6',
        isDefault: false,
        available: false,
        availabilityReason: 'over_budget',
        environmentId: 'local',
        modalities: ['text'],
        tools: ['files', 'bot_action'],
        permittedDestinations: ['local'],
        activeSessions: 0,
        revision: 'rev-3',
      },
      {
        id: 'disabled-rt',
        label: 'Disabled Model',
        harnessId: 'cursor',
        isDefault: false,
        available: false,
        availabilityReason: 'disabled',
        environmentId: 'node-1',
        modalities: ['text'],
        tools: ['files', 'bot_action'],
        permittedDestinations: ['node-1'],
        activeSessions: 0,
        revision: 'rev-4',
      },
    ],
  },
}

export const NarrowLayout: Story = {
  decorators: [
    (StoryFn) => (
      <div className="w-[300px] border border-border">
        <StoryFn />
      </div>
    ),
  ],
  args: MixedStates.args,
}

export const Empty: Story = {
  args: { botId: 'bot-1', initialRuntimes: [] },
}
