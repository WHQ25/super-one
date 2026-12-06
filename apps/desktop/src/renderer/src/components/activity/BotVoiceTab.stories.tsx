import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect } from 'react'
import type { IDockviewPanelHeaderProps } from 'dockview-core'
import { expect, userEvent } from 'storybook/test'
import { TooltipProvider } from '@superone/ui/components/ui/tooltip'
import { useCodexRealtimeViewStore, type CodexConversationView } from '@/stores/codex-realtime-view'
import { BotSessionTab } from '@/components/activity/ActivityTab'
import { fakeTabApi } from '@/components/activity/activity-tab-story-api'
import { MountAfterSeed } from '../chat/__fixtures__/mount-after-seed'

function VoiceTabPreview({
  sessionId,
  initialView,
  title = 'Voice Call',
  active = true,
}: {
  sessionId: string
  initialView: CodexConversationView
  title?: string
  active?: boolean
}) {
  useEffect(() => {
    const store = useCodexRealtimeViewStore.getState()
    store.setTimeline(sessionId, {
      segments: [{ id: 's1', sourceItemId: 'i1', realtimeSessionId: 'rt-1', role: 'user', text: 'Check logs' }],
      threadMessages: [],
      activeRealtimeSessionId: null,
      hasTimeline: true,
    })
    store.setView(sessionId, initialView)
    return () => {
      useCodexRealtimeViewStore.setState({ sessions: {} })
    }
  }, [initialView, sessionId])

  return (
    <MountAfterSeed>
      <TooltipProvider>
        <BotSessionTab
          {...({
            api: fakeTabApi(title, active),
            params: {
              projectPath: '/bots/ci',
              sessionId,
              preferVoiceView: true,
              readOnly: true,
            },
          } as unknown as IDockviewPanelHeaderProps<{
            projectPath: string
            sessionId: string
            preferVoiceView?: boolean
            readOnly?: boolean
          }>)}
        />
      </TooltipProvider>
    </MountAfterSeed>
  )
}

const meta: Meta = {
  title: 'Activity/BotVoiceTab',
  decorators: [
    (Story) => (
      <div className="flex h-9 items-center gap-1 bg-background px-2">
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj

export const VoiceView: Story = {
  render: () => <VoiceTabPreview sessionId="story-voice-view" initialView="realtime" />,
}

export const SessionView: Story = {
  render: () => <VoiceTabPreview sessionId="story-session-view" initialView="thread" />,
}

export const InteractiveSwitch: Story = {
  render: () => <VoiceTabPreview sessionId="story-switch-view" initialView="realtime" />,
  play: async ({ canvasElement }) => {
    const toggle = canvasElement.querySelector('button[aria-pressed]') as HTMLButtonElement | null
    await expect(toggle).not.toBeNull()
    await expect(canvasElement.querySelector('svg.lucide-audio-lines')).not.toBeNull()
    await expect(toggle!.querySelector('svg.lucide-arrow-left-right')).not.toBeNull()
    await userEvent.click(toggle!)
    await expect(canvasElement.querySelector('svg.lucide-message-square')).not.toBeNull()
    await expect(toggle!.querySelector('svg.lucide-arrow-left-right')).not.toBeNull()
  },
}
