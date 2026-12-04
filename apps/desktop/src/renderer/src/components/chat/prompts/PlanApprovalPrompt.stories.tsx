import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, type ReactNode } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import { PlanApprovalPrompt } from './PlanApprovalPrompt'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'
import { useChatStore } from '@/stores/chat'
import type { PlanApprovalRequest } from '@superone/shared/agent-types'

function StoryShell({ children, width = 720 }: { children: ReactNode; width?: number }) {
  return (
    <div className="@container" style={{ maxWidth: width }}>
      {children}
    </div>
  )
}

const AUTO_MODEL_ID = 'claude-opus-4-8'

function SeedPlanApproval({ request, autoEligible }: { request: PlanApprovalRequest | null; autoEligible?: boolean }) {
  useEffect(() => {
    const apply = (): void => {
      useChatStore.setState((s) => {
        const projectId = s.activeProject
        if (!projectId) return s
        const project = s.projectSessions[projectId]
        if (!project) return s
        const sid = project._activeSessionId
        if (!sid) return s
        const session = project._sessions[sid]
        if (!session) return s
        const existing = s.harnessResources.claude
        return {
          ...(autoEligible ? {
            harnessResources: {
              ...s.harnessResources,
              claude: {
                models: [{ id: AUTO_MODEL_ID, name: 'Opus 4.8', description: '', supportsAutoMode: true }],
                account: { subscriptionType: 'Claude Max' },
                slashCommands: existing?.slashCommands ?? [],
                skills: existing?.skills ?? [],
                commands: existing?.commands ?? [],
                agents: existing?.agents ?? [],
                outputStyles: existing?.outputStyles ?? [],
              },
            },
          } : {}),
          projectSessions: {
            ...s.projectSessions,
            [projectId]: {
              ...project,
              _sessions: {
                ...project._sessions,
                [sid]: {
                  ...session,
                  pendingPlanApproval: request,
                  ...(autoEligible ? { selectedModel: AUTO_MODEL_ID } : {}),
                },
              },
            },
          },
        }
      })
    }
    apply()
    const t = setTimeout(apply, 0)
    return () => clearTimeout(t)
  }, [request, autoEligible])
  return null
}

const SHORT_PLAN = [
  '## Plan',
  '',
  '1. Audit `Session.send()` callers.',
  '2. Move ownership lock check inside `Session.send()`.',
  '3. Delete duplicated lock checks in IPC handlers.',
].join('\n')

const LONG_PLAN = [
  '# Plan: per-session ownership',
  '',
  '> Goal: move session ownership state out of `RemoteControlService` and onto each `Session` instance.',
  '',
  '## Steps',
  '',
  '1. Add `owner` and `subscribers` fields to the `Session` class.',
  '2. Move `claim` / `release` / `subscribe` / `unsubscribe` onto `Session`.',
  '3. Centralize disconnect cleanup in `device-registry.ts`.',
  '4. Add integration tests covering the lock check.',
  '',
  '## Risk',
  '',
  '- Touching the relay protocol affects all mobile clients.',
  '- Mitigation: gate behind alpha tag for one cycle.',
].join('\n')

const meta: Meta<typeof PlanApprovalPrompt> = {
  title: 'Tool UI/Claude Code/PlanMode',
  component: PlanApprovalPrompt,
  parameters: { layout: 'padded' },
  decorators: [(Story) => <StoryShell width={820}><Story /></StoryShell>],
}

export default meta
type Story = StoryObj<typeof PlanApprovalPrompt>

export const ShortPlan: Story = {
  name: 'Approval Prompt · short plan',
  decorators: [(Story) => (
    <>
      <SeedPlanApproval request={{
        requestId: 'pa-short',
        planContent: SHORT_PLAN,
        planFilePath: '/tmp/super-one-plans/short-plan.md',
        allowedPrompts: [
          { tool: 'Bash', prompt: 'run tests' },
          { tool: 'Bash', prompt: 'install dependencies' },
        ],
      }} />
      <Story />
    </>
  )],
}

export const LongPlan: Story = {
  name: 'Approval Prompt · long plan',
  decorators: [(Story) => (
    <>
      <SeedPlanApproval request={{
        requestId: 'pa-long',
        planContent: LONG_PLAN,
        planFilePath: '/tmp/super-one-plans/per-session-ownership.md',
        allowedPrompts: [],
      }} />
      <Story />
    </>
  )],
}

export const AutoModeAfterApproval: Story = {
  name: 'Approval Prompt · auto mode',
  decorators: [(Story) => (
    <>
      <SeedPlanApproval autoEligible request={{
        requestId: 'pa-auto',
        planContent: SHORT_PLAN,
        planFilePath: '/tmp/super-one-plans/auto-plan.md',
        allowedPrompts: [],
      }} />
      <Story />
    </>
  )],
}

export const NoPending: Story = {
  name: 'Approval Prompt · no pending plan',
  decorators: [(Story) => (
    <>
      <SeedPlanApproval request={null} />
      <Story />
    </>
  )],
}

const SENDING_PLAN = { requestId: 'pa-sending', planContent: SHORT_PLAN, planFilePath: '/tmp/super-one-plans/short-plan.md', allowedPrompts: [] }

/** A remote host has not acknowledged the verdict yet: Approve reads Submitting… and both buttons are disabled. */
export const Submitting: Story = {
  name: 'Approval Prompt · submitting',
  beforeEach: () => { mockIpc('environment', 'respondSessionPlan', () => new Promise(() => {})) },
  decorators: [(Story) => <><SeedPlanApproval request={SENDING_PLAN} /><Story /></>],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click((await canvas.findAllByRole('button', { name: /approve/i }))[0]!)
    await expect((await canvas.findAllByRole('button', { name: /submitting/i }))[0]).toBeDisabled()
  },
}

/** The host refused the verdict: the prompt stays, re-enabled, and a toast reports it. */
export const SendFailed: Story = {
  name: 'Approval Prompt · send failed',
  beforeEach: () => { mockIpc('environment', 'respondSessionPlan', async () => { throw new Error('The machine went offline') }) },
  decorators: [(Story) => <><SeedPlanApproval request={{ ...SENDING_PLAN, requestId: 'pa-failed' }} /><Story /></>],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click((await canvas.findAllByRole('button', { name: /reject/i }))[0]!)
    await expect((await canvas.findAllByRole('button', { name: /reject/i }))[0]).toBeEnabled()
  },
}
