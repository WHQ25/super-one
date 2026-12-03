import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { BotHeartbeatRow, BotNotificationRow, BotResultCard, BotToolsReloadedRow, BotVoiceCard } from './BotNoticeRow'

const LONG = 'Checked the nightly build on main and the two release branches. main is green; release/2.4 failed in the e2e shard because the login fixture timed out twice in a row, which matches the flaky-login playbook, so I re-ran it once and it passed; release/2.3 is still red on a real type error introduced in a1b2c3d that nobody has picked up yet.'

const card = {
  title: 'Chat/BotResultCard',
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

const voiceStartedAt = '2026-02-01T10:00:00.000Z'
const onVoiceCompletedOpen = fn()

export const VoiceActive: StoryObj<typeof BotVoiceCard> = {
  render: () => (
    <div className="w-[28rem]">
      <BotVoiceCard
        meta={{ kind: 'voice', botId: 'bot-ci', voiceSessionId: 'voice-1', status: 'active', startedAt: new Date(Date.now() - 18_000).toISOString() }}
        activeVoiceSessionId="voice-1"
        onOpenSession={fn()}
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole('button')).toBeNull()
  },
}

export const VoiceCompleted: StoryObj<typeof BotVoiceCard> = {
  render: () => (
    <div className="w-[28rem]">
      <BotVoiceCard
        meta={{
          kind: 'voice',
          botId: 'bot-ci',
          voiceSessionId: 'voice-2',
          status: 'completed',
          startedAt: voiceStartedAt,
          endedAt: '2026-02-01T10:02:18.000Z',
          durationMs: 138_000,
        }}
        onOpenSession={onVoiceCompletedOpen}
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: /Voice Call.*02:18/ }))
    await expect(onVoiceCompletedOpen).toHaveBeenCalledWith('voice-2')
  },
}

export const VoiceNoDuration: StoryObj<typeof BotVoiceCard> = {
  render: () => (
    <div className="w-[28rem]">
      <BotVoiceCard
        meta={{
          kind: 'voice',
          botId: 'bot-ci',
          voiceSessionId: 'voice-4',
          status: 'completed',
          startedAt: voiceStartedAt,
        }}
        onOpenSession={fn()}
      />
    </div>
  ),
}

export const VoiceLongDuration: StoryObj<typeof BotVoiceCard> = {
  render: () => (
    <div className="w-[28rem]">
      <BotVoiceCard
        meta={{
          kind: 'voice',
          botId: 'bot-ci',
          voiceSessionId: 'voice-5',
          status: 'completed',
          startedAt: voiceStartedAt,
          durationMs: 3_725_000,
        }}
        onOpenSession={fn()}
      />
    </div>
  ),
}

export const VoiceNarrow: StoryObj<typeof BotVoiceCard> = {
  render: () => (
    <div className="w-56">
      <BotVoiceCard
        meta={{
          kind: 'voice',
          botId: 'bot-ci',
          voiceSessionId: 'voice-6',
          status: 'completed',
          startedAt: voiceStartedAt,
          durationMs: 75_000,
        }}
        onOpenSession={fn()}
      />
    </div>
  ),
}
