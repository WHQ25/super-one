import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ReactNode } from 'react'
import { OrchestratorHandoffBlockPresenter } from '@superone/chat-view/presenters/OrchestratorHandoffBlock'
import { ToolBlock } from './ToolBlock'

function StoryShell({ children, width = 720 }: { children: ReactNode; width?: number }) {
  return (
    <div className="@container flex flex-col gap-2" style={{ maxWidth: width }}>
      {children}
    </div>
  )
}

const SAMPLE_PLAN = [
  '## Step 1: Fix waitForIdle in bot-voice.ts',
  '1. Replace `turnEnded` with a local `waitForIdle` helper.',
  '2. Wire IPC handlers in `bot-ipc.ts` and `index.ts`.',
  '3. Run targeted Vitest suites and verify zero errors.',
].join('\n')

const SAMPLE_REPORT = [
  'Status report:',
  '- Step 1: Done — replaced `turnEnded` with `waitForIdle` in `bot-voice.ts`.',
  '- Step 2: Done — wired `BOT_CHANNELS.startVoiceSession`.',
  '- Step 3: Done — 55/55 tests passed.',
].join('\n')

const LONG_PLAN = Array.from({ length: 18 }, (_, i) =>
  `${i + 1}. Inspect module-${i + 1}.ts, update handoff boundaries, and verify desktop + mobile transcript rendering.`,
).join('\n')

const meta: Meta = {
  title: 'Tool UI/General/OrchestratorHandoffBlock',
  parameters: { layout: 'padded' },
  decorators: [(Story) => <StoryShell><Story /></StoryShell>],
}

export default meta
type Story = StoryObj

export const HandoffSequence: Story = {
  render: () => (
    <>
      <ToolBlock
        toolName="OrchestratorDispatch"
        input={JSON.stringify({ plan: SAMPLE_PLAN })}
        result="done"
        status="complete"
      />
      <div className="rounded border border-dashed border-border/60 px-3 py-2 text-xs text-muted-foreground">
        Executor thinking, file edits, bash runs, and text output render inline here.
      </div>
      <ToolBlock
        toolName="OrchestratorReport"
        input={JSON.stringify({ reason: SAMPLE_REPORT })}
        result="done"
        status="complete"
      />
    </>
  ),
}

export const ExpandedStates: Story = {
  render: () => (
    <>
      <OrchestratorHandoffBlockPresenter
        direction="to-executor"
        params={{ plan: SAMPLE_PLAN }}
        isStreaming={false}
        defaultExpanded
      />
      <OrchestratorHandoffBlockPresenter
        direction="to-planner"
        params={{ reason: SAMPLE_REPORT }}
        isStreaming={false}
        defaultExpanded
      />
    </>
  ),
}

export const StreamingAndEmpty: Story = {
  render: () => (
    <>
      <OrchestratorHandoffBlockPresenter
        direction="to-executor"
        params={{ plan: SAMPLE_PLAN }}
        isStreaming
      />
      <OrchestratorHandoffBlockPresenter
        direction="to-planner"
        params={{ reason: SAMPLE_REPORT }}
        isStreaming
      />
      <OrchestratorHandoffBlockPresenter
        direction="to-executor"
        params={{}}
        isStreaming={false}
      />
      <OrchestratorHandoffBlockPresenter
        direction="to-planner"
        params={{}}
        isStreaming={false}
      />
    </>
  ),
}

export const ErrorAndDenied: Story = {
  render: () => (
    <>
      <OrchestratorHandoffBlockPresenter
        direction="to-executor"
        params={{ plan: SAMPLE_PLAN }}
        result="Executor failed to start: runtime exited unexpectedly"
        isStreaming={false}
        isError
        defaultExpanded
      />
      <OrchestratorHandoffBlockPresenter
        direction="to-planner"
        params={{ reason: SAMPLE_REPORT }}
        result="User denied handoff"
        isStreaming={false}
        isDenied
        defaultExpanded
      />
    </>
  ),
}

export const LongContentExpanded: Story = {
  render: () => (
    <OrchestratorHandoffBlockPresenter
      direction="to-executor"
      params={{ plan: LONG_PLAN }}
      isStreaming={false}
      defaultExpanded
    />
  ),
}

export const CompactAndNarrow: Story = {
  decorators: [(Story) => <StoryShell width={340}><Story /></StoryShell>],
  render: () => (
    <>
      <OrchestratorHandoffBlockPresenter
        direction="to-executor"
        params={{ plan: SAMPLE_PLAN }}
        isStreaming={false}
      />
      <OrchestratorHandoffBlockPresenter
        direction="to-planner"
        params={{ reason: SAMPLE_REPORT }}
        isStreaming={false}
      />
      <OrchestratorHandoffBlockPresenter
        direction="to-executor"
        params={{ plan: SAMPLE_PLAN }}
        isStreaming={false}
        allowExpand={false}
      />
    </>
  ),
}
