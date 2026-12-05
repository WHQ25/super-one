import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useMemo, useRef, useState } from 'react'
import { TooltipProvider } from '@superone/ui/components/ui/tooltip'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { realtimeVoiceAudioLevels, resetRealtimeCallForTests, useRealtimeCallStore, type RealtimeCallActivity, type RealtimeCallState } from '@/stores/realtime-call'
import { ComposerVoiceEntry } from '../composer/ComposerVoiceEntry'
import { CodexRealtimeTranscript } from './CodexRealtimeTranscript'
import { RealtimeCallComposer } from './RealtimeCallComposer'
import { MountAfterSeed } from '../__fixtures__/mount-after-seed'

const projectPath = '/storybook/voice-composer'
const sessionId = 'voice-composer'

interface PreviewProps {
  state: RealtimeCallState
  activity?: RealtimeCallActivity
  captions?: boolean
  showLiveCaptions?: boolean
  userCaption?: string
  assistantCaption?: string
  muted?: boolean
  width?: number
  otherSession?: boolean
  paused?: boolean
  interrupted?: boolean
}

function Preview({
  state,
  activity = 'listening',
  captions = false,
  showLiveCaptions = false,
  userCaption,
  assistantCaption,
  muted = false,
  width = 620,
  otherSession = false,
  paused = false,
  interrupted = false,
}: PreviewProps) {
  useMemo(() => {
    mockIpc('app', 'getMediaServerPort', async () => 7792)
    mockIpc('app', 'trace', () => {})
    mockIpc('agent', 'loadRealtimeTimeline', async () => null)
    mockIpc('environment', 'sessionSource', async () => null)
  }, [])
  const viewportRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const previous = useChatStore.getState()
    const project = createDefaultProjectState()
    const session = createDefaultPerSessionState()
    Object.assign(session, {
      sessionProvider: 'codex',
    })
    useChatStore.setState({
      activeProject: projectPath,
      projectSessions: { ...previous.projectSessions, [projectPath]: { ...project, _activeSessionId: sessionId, _sessions: { [sessionId]: session } } },
    })
    useRealtimeCallStore.setState({
      sessionId,
      projectPath,
      state,
      activity,
      microphoneMuted: muted,
      paused, pauseReason: paused ? interrupted ? 'interrupted' : 'manual' : null, resuming: false,
    })
    realtimeVoiceAudioLevels.publish({ input: activity === 'user-speaking' ? 0.08 : 0, output: activity === 'assistant-speaking' ? 0.12 : 0 })
    if (captions || userCaption || assistantCaption) {
      const store = useCodexRealtimeViewStore.getState()
      const resolvedUser = userCaption ?? (captions ? 'Please check the changes and keep me updated. 请帮我检查改动，并告诉我进展。' : undefined)
      const resolvedAssistant = assistantCaption ?? (captions ? 'I am checking the changes. I will let you know when it is ready. 正在检查这些改动，完成后会告诉你。' : undefined)
      if (resolvedUser !== undefined) {
        if (resolvedAssistant !== undefined && showLiveCaptions) {
          store.completeTranscriptItem(sessionId, { itemId: 'u', realtimeSessionId: 'rt', role: 'user', text: resolvedUser })
        } else {
          store.startTranscriptItem(sessionId, { itemId: 'u', realtimeSessionId: 'rt', role: 'user', text: resolvedUser })
        }
      }
      if (resolvedAssistant !== undefined) {
        store.startTranscriptItem(sessionId, { itemId: 'a', realtimeSessionId: 'rt', role: 'assistant', text: resolvedAssistant })
      }
    }
    return () => {
      resetRealtimeCallForTests()
      useCodexRealtimeViewStore.setState({ sessions: {} })
      useChatStore.setState(previous)
    }
  }, [activity, assistantCaption, captions, muted, showLiveCaptions, state, paused, interrupted, userCaption])
  return (
    <div data-testid="voice-ui-preview" className="@container flex max-w-full flex-col bg-card" style={{ width, height: captions ? 420 : undefined }}>
      <MountAfterSeed><TooltipProvider>
        {captions && !showLiveCaptions && <CodexRealtimeTranscript sessionId={sessionId} scrollViewportRef={viewportRef} liquidGlass={false} threadMessages={[]} sessionStatus="idle" needsDecision={false} />}
        <RealtimeCallComposer
          showLiveCaptions={showLiveCaptions}
          onPlayback={() => useRealtimeCallStore.setState(current => ({ paused: !current.paused, pauseReason: current.paused ? null : 'manual' }))}
          onStop={() => useRealtimeCallStore.setState({ state: 'stopping' })}
        />
        {otherSession && <ComposerVoiceEntry harness="codex" projectPath={projectPath} sessionId="new-session" />}
      </TooltipProvider></MountAfterSeed>
    </div>
  )
}

const meta: Meta<typeof RealtimeCallComposer> = {
  title: 'Chat/RealtimeCallComposer',
  component: RealtimeCallComposer,
  parameters: { layout: 'padded' },
}
export default meta
type Story = StoryObj<typeof RealtimeCallComposer>

/** Negotiation retains the same bar, with cancellation available. */
export const Connecting: Story = { render: () => <Preview state="starting" /> }
export const Listening: Story = { render: () => <Preview state="active" /> }
function AudioToSilencePreview() {
  const [silent, setSilent] = useState(false)
  return <div className="space-y-3">
    <button className="text-sm text-foreground" onClick={() => setSilent(value => !value)}>
      {silent ? 'Play audio' : 'Stop audio'}
    </button>
    <Preview state="active" activity={silent ? 'listening' : 'assistant-speaking'} />
  </div>
}
export const AudioToSilence: Story = { render: () => <AudioToSilencePreview /> }
export const Paused: Story = { render: () => <Preview state="active" paused /> }
export const AudioInterrupted: Story = { render: () => <Preview state="active" paused interrupted width={320} /> }
export const TaskRunning: Story = { render: () => <ComposerVoiceEntry harness="codex" projectPath={projectPath} sessionId={sessionId} disabled /> }
/** Muted channels turn their icon red so the state is visible at a glance. */
export const Muted: Story = { render: () => <Preview state="active" muted /> }
export const SpeakingWithCaptions: Story = { render: () => <Preview state="active" activity="user-speaking" captions /> }
export const HangingUp: Story = { render: () => <Preview state="stopping" /> }
export const NarrowSpeakingWithCaptions: Story = {
  globals: { harness: 'codex' },
  render: () => <Preview state="active" activity="assistant-speaking" captions width={320} />,
}

/** Press M to toggle the microphone; another conversation has no start-call entry. */
export const MicrophoneShortcutAndOtherSession: Story = { render: () => <Preview state="active" otherSession /> }

/** The call bar stays bounded instead of stretching across a wide chat pane. */
export const WideDesktop: Story = { render: () => <Preview state="active" activity="assistant-speaking" captions width={1120} /> }
export const NarrowListening: Story = { render: () => <Preview state="active" width={320} /> }
export const BotVoiceLiveCaptions: Story = {
  render: () => (
    <Preview
      state="active"
      activity="assistant-speaking"
      showLiveCaptions
      userCaption="帮我看看今天有哪些未完成的任务？"
      assistantCaption="正在帮你查看今天的待办事项，请稍等。"
    />
  ),
}
export const BotVoiceUserSpeakingCaption: Story = {
  render: () => (
    <Preview
      state="active"
      activity="user-speaking"
      showLiveCaptions
      userCaption="把刚才那个接口改成支持分页…"
    />
  ),
}
export const BotVoiceLiveCaptionsNarrow: Story = {
  render: () => (
    <Preview
      state="active"
      activity="assistant-speaking"
      showLiveCaptions
      userCaption="帮我看看今天有哪些未完成的任务？"
      assistantCaption="正在帮你查看今天的待办事项，目前有三个任务需要处理。"
      width={320}
    />
  ),
}
