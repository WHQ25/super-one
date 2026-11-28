import type { Meta, StoryObj } from '@storybook/react-vite'
import { BotToolsPanel } from './BotToolsPanel'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'

const meta = {
  title: 'Settings/Bots/BotToolsPanel',
  component: BotToolsPanel,
  render: (args) => <div className="max-w-xl bg-background"><BotToolsPanel {...args} /></div>,
} satisfies Meta<typeof BotToolsPanel>

export default meta
type Story = StoryObj<typeof meta>

export const None: Story = { args: { botId: 'bot-ci', api: botApiFixture([botFixture()]) } }
export const Several: Story = {
  args: {
    botId: 'bot-ci',
    api: botApiFixture([botFixture()], {
      tools: {
        support: 'any-cwd',
        servers: [{ name: 'github', type: 'stdio', disabled: false }, { name: 'sentry', type: 'http', disabled: false }, { name: 'old-jira', type: 'stdio', disabled: true }],
        skills: ['release-notes', 'triage'],
        apps: ['ci-dashboard'],
      },
    }),
  },
}
export const HomeOnlyHarness: Story = {
  args: { botId: 'bot-ci', api: botApiFixture([botFixture()], { tools: { support: 'home-only', servers: [{ name: 'github', type: 'stdio', disabled: false }], skills: [], apps: [] } }) },
}
export const UnsupportedHarness: Story = {
  args: { botId: 'bot-ci', api: botApiFixture([botFixture()], { tools: { support: 'none', servers: [], skills: [], apps: [] } }) },
}
export const Narrow: Story = {
  args: Several.args,
  render: (args) => <div className="w-64 bg-background"><BotToolsPanel {...args} /></div>,
}
