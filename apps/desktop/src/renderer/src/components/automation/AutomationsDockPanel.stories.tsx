import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect } from 'react'
import type { Automation, Webhook } from '@superone/shared/agent-types'
import { DEFAULT_AUTOMATION_SCHEDULE, useAutomationComposerStore } from '@/stores/automation-composer'
import { AutomationsDockPanel } from './AutomationsDockPanel'

const SAMPLE_AUTOMATIONS: Automation[] = [
  {
    id: 'auto-1',
    name: 'PR Risk Review',
    prompt: 'Review incoming PR diffs and flag security regressions.',
    agentConfig: { type: 'claude', permissionMode: 'bypassPermissions' },
    schedule: { type: 'manual', summary: 'Manual' },
    projectPath: '/Users/dev/super-one',
    enabled: true,
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
  },
  {
    id: 'auto-3',
    name: 'Manual Repo Audit',
    prompt: 'Audit repository health on demand.',
    agentConfig: { type: 'claude', permissionMode: 'bypassPermissions' },
    schedule: { type: 'manual' },
    projectPath: '/Users/dev/super-one',
    enabled: true,
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
  },
  {
    id: 'auto-2',
    name: 'Morning Release Digest',
    prompt: 'Summarize merged commits and open release blockers.',
    agentConfig: { type: 'codex', permissionMode: 'auto' },
    schedule: { type: 'recurring', cron: '0 9 * * *', preset: 'daily', timeOfDay: '09:00', summary: 'Daily at 9:00 AM' },
    projectPath: '/Users/dev/backend-api',
    enabled: false,
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
  },
]

const SAMPLE_WEBHOOKS: Webhook[] = [
  {
    id: 'wh-1',
    hookId: 'whk_github_org',
    name: 'GitHub Org Router',
    enabled: true,
    methods: ['POST'],
    script: 'export default async function handle() { return { action: "trigger" } }',
    secretNames: [],
    targets: [{ key: 'pr', automationId: 'auto-1', concurrency: 'skip' }],
    timeoutMs: 10000,
    cooldownSeconds: 0,
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
  },
]

function SeedAutomationsMock({
  empty = false,
  withActiveDraft = false,
  width,
  children,
}: {
  empty?: boolean
  withActiveDraft?: boolean
  width?: number
  children: React.ReactNode
}) {
  useEffect(() => {
    const win = window as unknown as { app?: Record<string, unknown> }
    const prev = { ...win.app }
    const prevActive = useAutomationComposerStore.getState().active
    win.app = {
      ...win.app,
      listAllAutomations: async () => (empty ? [] : SAMPLE_AUTOMATIONS),
      listWebhooks: async () => (empty ? [] : SAMPLE_WEBHOOKS),
      updateAutomation: async () => SAMPLE_AUTOMATIONS[0],
      runAutomationNow: async () => {},
      onAutomationsChanged: () => () => {},
      onWebhooksChanged: () => () => {},
    }
    if (withActiveDraft) {
      useAutomationComposerStore.getState().setActive({
        id: 1,
        mode: 'view',
        projectPath: SAMPLE_AUTOMATIONS[0].projectPath,
        editAutomation: SAMPLE_AUTOMATIONS[0],
        name: SAMPLE_AUTOMATIONS[0].name,
        prompt: SAMPLE_AUTOMATIONS[0].prompt,
        schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
        enabled: true,
        agent: { harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
        busy: false,
        running: false,
        error: null,
      })
    } else {
      useAutomationComposerStore.getState().close()
    }
    return () => {
      win.app = prev
      useAutomationComposerStore.getState().setActive(prevActive)
    }
  }, [empty, withActiveDraft])
  return (
    <div className="h-[600px] border border-border" style={{ width: width ?? '100%' }}>
      {children}
    </div>
  )
}

const meta: Meta<typeof AutomationsDockPanel> = {
  title: 'Automation/AutomationsDockPanel',
  component: AutomationsDockPanel,
}

export default meta
type Story = StoryObj<typeof AutomationsDockPanel>

export const Populated: Story = {
  render: () => (
    <SeedAutomationsMock>
      <AutomationsDockPanel />
    </SeedAutomationsMock>
  ),
}

export const Empty: Story = {
  render: () => (
    <SeedAutomationsMock empty>
      <AutomationsDockPanel />
    </SeedAutomationsMock>
  ),
}

export const WideWithEditor: Story = {
  render: () => (
    <SeedAutomationsMock withActiveDraft width={960}>
      <AutomationsDockPanel />
    </SeedAutomationsMock>
  ),
}

export const NarrowWithEditor: Story = {
  render: () => (
    <SeedAutomationsMock withActiveDraft width={520}>
      <AutomationsDockPanel />
    </SeedAutomationsMock>
  ),
}
