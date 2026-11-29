import type { Meta, StoryObj } from '@storybook/react-vite'
import { BotSidebarView } from './BotSidebarView'
import { botApiFixture } from '../bots/bot-api-fixture'
import { botFixture, MAIN_BOT_FIXTURE } from './bot-fixtures'

const sampleBots = [
  MAIN_BOT_FIXTURE,
  botFixture({ unread: 3, lastReplyPreview: 'Checked CI logs and opened a fix.' }),
  botFixture({ id: 'bot-sec', slug: 'sec-auditor', name: 'Security Auditor', avatar: { emoji: '🛡️' }, lastReplyPreview: 'No new CVEs found today.' }),
]

const sampleRooms = [
  {
    id: 'room-1',
    name: 'Release Crew',
    unread: 2,
    waitingForUser: false,
    members: [
      { botId: MAIN_BOT_FIXTURE.id, name: MAIN_BOT_FIXTURE.name, slug: MAIN_BOT_FIXTURE.slug, avatar: MAIN_BOT_FIXTURE.avatar },
      { botId: 'bot-ci', name: 'CI Watcher', slug: 'ci-watcher', avatar: { emoji: '🔍' } },
    ],
  },
]

const meta = {
  title: 'Sidebar/BotSidebarView',
  component: BotSidebarView,
  decorators: [
    (Story) => (
      <div className="flex h-[560px] w-72 flex-col bg-sidebar pt-3 text-sidebar-foreground">
        <Story />
      </div>
    ),
  ],
  args: {
    bots: sampleBots,
    rooms: sampleRooms,
    activeFolder: MAIN_BOT_FIXTURE.homePath,
    activeSessionId: 'home-main',
    openHome: async (botId) => ({ sessionId: `home-${botId}`, projectPath: `/bots/${botId}` }),
    onSwitchSession: () => {},
    onOpenRoom: () => {},
    onClearRoom: () => {},
    api: {
      ...botApiFixture(sampleBots),
      searchMessages: async (q) => [
        {
          kind: 'bot',
          botId: 'bot-ci',
          botName: 'CI Watcher',
          sessionId: 'home-bot-ci',
          projectPath: '/bots/bot-ci',
          role: 'assistant',
          snippet: `Found matching logs for "${q}" in the nightly build.`,
          createdAt: new Date(Date.now() - 12 * 60_000).toISOString(),
        },
      ],
    },
  },
} satisfies Meta<typeof BotSidebarView>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
