import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { botApiFixture as api } from './bot-api-fixture'
import { BotHomePanel } from './BotHomePanel'
import { botFixture, MAIN_BOT_FIXTURE } from '../sidebar/bot-fixtures'

const meta = {
  title: 'Bots/BotHomePanel',
  component: BotHomePanel,
  args: { onOpenSettings: fn(), onOpenSession: fn(), onTitleChange: fn() },
  render: (args) => <div className="h-[680px] w-[420px] border border-border bg-card"><BotHomePanel {...args} /></div>,
} satisfies Meta<typeof BotHomePanel>

export default meta
type Story = StoryObj<typeof meta>

export const Active: Story = {
  args: {
    botId: 'bot-ci',
    api: api([
      MAIN_BOT_FIXTURE,
      botFixture({
        state: 'working',
        homeSessionId: 'home-bot-ci',
        homeSessions: [
          { sessionId: 'home-bot-ci', title: 'CI Watcher' },
          { sessionId: 'home-bot-ci-2', title: 'Release triage' },
        ],
        workSessions: [
          { sessionId: 'work-1', title: 'Investigate macOS build timeout', parentSessionId: 'home-bot-ci' },
          { sessionId: 'work-2', title: 'Check flaky e2e tests on main', parentSessionId: 'home-bot-ci-2' },
        ],
      }),
    ], {
      routines: [
        { id: 'r1', name: 'Morning CI Digest', scheduleSummary: 'Every day at 09:00', runTarget: 'isolated', enabled: true, lastRunStatus: 'completed' },
        { id: 'r2', name: 'Heartbeat Check', scheduleSummary: 'Every 30 min', runTarget: 'home', enabled: false },
      ],
    }),
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement)
    const settingsBtn = await canvas.findByRole('button', { name: 'Bot Settings' })
    await userEvent.click(settingsBtn)
    await expect(args.onOpenSettings).toHaveBeenCalledOnce()
  },
}

export const ViewingWorkSession: Story = {
  args: {
    ...Active.args,
    activeSessionId: 'work-1',
  },
}

export const Empty: Story = {
  args: {
    botId: MAIN_BOT_FIXTURE.id,
    api: api([MAIN_BOT_FIXTURE]),
  },
}

export const LongIntro: Story = {
  args: {
    botId: 'bot-ci',
    api: api([
      MAIN_BOT_FIXTURE,
      botFixture({
        description: 'Watches CI across main and release branches, triages flaky tests, summarizes root causes with logs, and opens follow-up tasks whenever a build regresses.',
      }),
    ]),
  },
}

export const NotFound: Story = {
  args: {
    botId: 'missing-bot',
    api: api([MAIN_BOT_FIXTURE]),
  },
}

export const ThreadStartFailed: Story = {
  args: {
    botId: 'bot-ci',
    api: api([MAIN_BOT_FIXTURE, botFixture()]),
    threadStartError: 'harness not ready: acp-grok. The sandbox has no grok binary, so this bot cannot start a turn until that harness is enabled inside it.',
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const alert = await canvas.findByRole('alert')
    await expect(alert).toHaveTextContent('The Home Thread did not start')
    await expect(alert).toHaveTextContent('harness not ready: acp-grok')
  },
}

export const Narrow: Story = {
  args: Active.args,
  render: (args) => <div className="h-[680px] w-80 border border-border bg-card"><BotHomePanel {...args} /></div>,
}
