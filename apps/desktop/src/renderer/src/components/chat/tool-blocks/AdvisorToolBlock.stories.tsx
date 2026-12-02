import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ReactNode } from 'react'
import { ADVISOR_REDACTED_RESULT } from '@superone/shared/claude-advisor'
import { AdvisorToolBlock } from './AdvisorToolBlock'
import { ToolBlock } from './ToolBlock'

function StoryShell({ children, width = 720 }: { children: ReactNode; width?: number }) {
  return (
    <div className="@container flex flex-col gap-2" style={{ maxWidth: width }}>
      {children}
    </div>
  )
}

const ANSWERED = JSON.stringify({ model: 'claude-fable-5-2', inputTokens: 99590, outputTokens: 13113 })
const PLAIN_ADVICE = [
  'Two things before you commit:',
  '',
  '1. `normalizeAdvisorFrame` must run before the dead-stream ledger confirms the frame.',
  '2. Check that an empty `tool_result` summary survives the remote projection.',
].join('\n')

/**
 * Goes through `ToolBlock`, not straight to the card, so these stories also cover
 * the `advisor` dispatch.
 */
function block(props: {
  toolUseId?: string
  input?: string
  result?: string
  isError?: boolean
  status?: 'streaming' | 'complete'
  startedAt?: number
  elapsedSeconds?: number
}) {
  return (
    <ToolBlock
      toolName="advisor"
      toolUseId={props.toolUseId ?? 'srvtoolu_story'}
      input={props.input ?? '{}'}
      result={props.result}
      isError={props.isError}
      status={props.status ?? 'complete'}
      startedAt={props.startedAt}
      elapsedSeconds={props.elapsedSeconds}
    />
  )
}

const meta = {
  title: 'Tool UI/General/Advisor',
  parameters: { layout: 'padded' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

/** The advisor is reading the conversation: nothing streams, the timer keeps counting. */
export const Running: Story = {
  render: () => <StoryShell>{block({ status: 'streaming', startedAt: Date.now() - 83_000 })}</StoryShell>,
}

/** Each card draws its own color from the session's subagent pool. */
export const SeveralRuns: Story = {
  render: () => (
    <StoryShell>
      {block({ toolUseId: 'srvtoolu_1', input: ANSWERED, result: ADVISOR_REDACTED_RESULT, elapsedSeconds: 141 })}
      {block({ toolUseId: 'srvtoolu_2', input: ANSWERED, result: ADVISOR_REDACTED_RESULT, elapsedSeconds: 95 })}
      {block({ toolUseId: 'srvtoolu_3', status: 'streaming', startedAt: Date.now() - 12_000 })}
    </StoryShell>
  ),
}

/** The usual outcome: the advice is encrypted for the model; duration, model and tokens remain. */
export const DoneRedacted: Story = {
  render: () => <StoryShell>{block({ input: ANSWERED, result: ADVISOR_REDACTED_RESULT, elapsedSeconds: 141 })}</StoryShell>,
}

export const DoneRedactedExpanded: Story = {
  render: () => (
    <StoryShell>
      <AdvisorToolBlock toolUseId="srvtoolu_story" input={ANSWERED} result={ADVISOR_REDACTED_RESULT} status="complete" elapsedSeconds={141} defaultExpanded />
    </StoryShell>
  ),
}

/** Result before the response ended: no model or tokens yet. */
export const DoneBeforeUsage: Story = {
  render: () => <StoryShell>{block({ result: ADVISOR_REDACTED_RESULT, elapsedSeconds: 8 })}</StoryShell>,
}

export const DonePlaintextExpanded: Story = {
  render: () => (
    <StoryShell>
      <AdvisorToolBlock toolUseId="srvtoolu_story" input={ANSWERED} result={PLAIN_ADVICE} status="complete" elapsedSeconds={95} defaultExpanded />
    </StoryShell>
  ),
}

export const Failed: Story = {
  render: () => <StoryShell>{block({ result: 'overloaded', isError: true, elapsedSeconds: 3 })}</StoryShell>,
}

export const FailedExpanded: Story = {
  render: () => (
    <StoryShell>
      <AdvisorToolBlock toolUseId="srvtoolu_story" input="{}" result="overloaded" isError status="complete" elapsedSeconds={3} defaultExpanded />
    </StoryShell>
  ),
}

/** The user stopped the turn mid-run: the call was sealed with no result. */
export const Interrupted: Story = {
  render: () => <StoryShell>{block({ status: 'complete' })}</StoryShell>,
}

export const Narrow: Story = {
  render: () => (
    <StoryShell width={300}>
      {block({ toolUseId: 'srvtoolu_narrow_1', status: 'streaming', startedAt: Date.now() - 42_000 })}
      {block({ toolUseId: 'srvtoolu_narrow_2', input: ANSWERED, result: ADVISOR_REDACTED_RESULT, elapsedSeconds: 141 })}
    </StoryShell>
  ),
}
