import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { BotHeartbeatRow, BotNotificationRow, BotResultCard, BotToolsReloadedRow } from './BotNoticeRow'

const LONG = 'Checked the nightly build on main and the two release branches. main is green; release/2.4 failed in the e2e shard because the login fixture timed out twice in a row, which matches the flaky-login playbook, so I re-ran it once and it passed; release/2.3 is still red on a real type error introduced in a1b2c3d that nobody has picked up yet.'

const card = {
  title: 'Chat/Bot Result Card',
  component: BotResultCard,
  parameters: { layout: 'padded' },
  args: { onOpenSession: fn() },
  decorators: [(Story) => <div className="w-[28rem]"><Story /></div>],
} satisfies Meta<typeof BotResultCard>

export default card
type CardStory = StoryObj<typeof card>

const result = (status: 'completed' | 'error', summary: string) => ({ kind: 'result' as const, botId: 'bot-ci', automationId: 'r1', name: 'Nightly build check', status, runSessionId: 'run-1', summary })

export const Completed: CardStory = {
  args: { meta: result('completed', 'All three branches are green.') },
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Open run' }))
    await expect(args.onOpenSession).toHaveBeenCalledWith('run-1')
  },
}
export const Failed: CardStory = { args: { meta: result('error', 'The run stopped: the GitHub CLI is not signed in.') } }
export const Long: CardStory = { args: { meta: result('completed', LONG) } }
export const Narrow: CardStory = { args: { meta: result('completed', LONG) }, decorators: [(Story) => <div className="w-56"><Story /></div>] }

const heartbeat = (quiet: boolean, replyText?: string) => ({ kind: 'heartbeat' as const, botId: 'bot-ci', automationId: 'hb', name: 'Heartbeat', quiet, replyMessageIds: ['m1'], ...(replyText ? { replyText } : {}) })

export const HeartbeatQuiet: StoryObj<typeof BotHeartbeatRow> = {
  render: () => <div className="w-[28rem]"><BotHeartbeatRow meta={heartbeat(true, 'Checked CI, inbox and the release board. Nothing new.')} /></div>,
}
export const HeartbeatExpanded: StoryObj<typeof BotHeartbeatRow> = {
  render: () => <div className="w-[28rem]"><BotHeartbeatRow meta={heartbeat(true, 'Checked CI, inbox and the release board. Nothing new.')} /></div>,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button'))
    await expect(within(canvasElement).getByText(/Nothing new/)).toBeVisible()
  },
}
export const HeartbeatRanATurn: StoryObj<typeof BotHeartbeatRow> = {
  render: () => <div className="w-[28rem]"><BotHeartbeatRow meta={heartbeat(false)} /></div>,
}

export const NotifyDelivered: StoryObj<typeof BotNotificationRow> = {
  render: () => <div className="w-[28rem]"><BotNotificationRow meta={{ kind: 'notify', botId: 'bot-ci', message: 'The deploy key expired. Can you sign in to GitHub again so I can finish the release?', delivered: true }} /></div>,
}
export const NotifyKeptHere: StoryObj<typeof BotNotificationRow> = {
  render: () => <div className="w-64"><BotNotificationRow meta={{ kind: 'notify', botId: 'bot-ci', message: 'Should I roll back 2.4.1? Error rate is at 4%.', delivered: false }} /></div>,
}

export const ToolsAdded: StoryObj<typeof BotToolsReloadedRow> = {
  render: () => <div className="w-[28rem]"><BotToolsReloadedRow meta={{ kind: 'tools', botId: 'bot-ci', added: ['server:github', 'skill:release-notes'], removed: [] }} /></div>,
}
export const ToolsRemoved: StoryObj<typeof BotToolsReloadedRow> = {
  render: () => <div className="w-[28rem]"><BotToolsReloadedRow meta={{ kind: 'tools', botId: 'bot-ci', added: [], removed: ['server:old-jira'] }} /></div>,
}
export const ToolsChangedNarrow: StoryObj<typeof BotToolsReloadedRow> = {
  render: () => <div className="w-48"><BotToolsReloadedRow meta={{ kind: 'tools', botId: 'bot-ci', added: ['server:linear', 'app:dashboard'], removed: ['server:jira'] }} /></div>,
}
