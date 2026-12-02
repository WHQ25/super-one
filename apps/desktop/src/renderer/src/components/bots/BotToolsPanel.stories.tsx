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
        servers: [
          { name: 'github', type: 'stdio', disabled: false, status: 'connected', tools: ['search_code', 'get_issue'] },
          { name: 'sentry', type: 'http', disabled: false, status: 'failed', error: 'HTTP 401 Unauthorized' },
          { name: 'linear', type: 'http', disabled: false, status: 'missing-secret', missingSecrets: ['linear_api_key'] },
          { name: 'old-jira', type: 'stdio', disabled: true, status: 'disabled' },
        ],
        skills: ['release-notes', 'triage'],
        apps: ['ci-dashboard'],
        cliTools: ['ci-helper'],
        secrets: [
          { name: 'github_token', label: 'GitHub Token', description: 'Read-only repository scope', updatedAt: 1700000000000 },
        ],
      },
    }),
  },
}
export const HomeOnlyHarness: Story = {
  args: { botId: 'bot-ci', api: botApiFixture([botFixture()], { tools: { support: 'home-only', servers: [{ name: 'github', type: 'stdio', disabled: false, status: 'connected' }], skills: [], apps: [] } }) },
}
export const UnsupportedHarness: Story = {
  args: { botId: 'bot-ci', api: botApiFixture([botFixture()], { tools: { support: 'none', servers: [], skills: [], apps: [] } }) },
}
export const Narrow: Story = {
  args: Several.args,
  render: (args) => <div className="w-64 bg-background"><BotToolsPanel {...args} /></div>,
}
