/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '@superone/shared/agent-types'
import { DEFAULT_AUTOMATION_SCHEDULE, useAutomationComposerStore } from '@/stores/automation-composer'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { focusEnvironments, focusLocal, focusRemote } from '@/components/sidebar/project-focus.fixtures'
import { AutomationTitleHeader } from './AutomationTitleHeader'
import { AutomationHeaderActions } from './AutomationHeaderActions'
import { AutomationsDockPanel } from './AutomationsDockPanel'
import { AutomationPromptComposer } from './AutomationPromptComposer'
import { AutomationScheduleControl, AutomationStatusBanner } from './AutomationScheduleControl'
import { AutomationViewBody } from './AutomationViewBody'
import { AutomationWorkDirControl } from './AutomationWorkDirControl'

const closeSpy = vi.fn()
const cancelEditSpy = vi.fn()
const enterEditSpy = vi.fn()
const runNowSpy = vi.fn(async () => true)
const toggleEnabledSpy = vi.fn(async (_next: boolean) => true)
const submitSpy = vi.fn(async () => true)

vi.mock('@/lib/automation-composer-actions', async () => {
  const actual = await vi.importActual<typeof import('@/lib/automation-composer-actions')>('@/lib/automation-composer-actions')
  return {
    ...actual,
    closeAutomationComposer: () => closeSpy(),
    cancelAutomationEdit: () => cancelEditSpy(),
    enterAutomationEditMode: () => enterEditSpy(),
    runActiveAutomationNow: () => runNowSpy(),
    toggleActiveAutomationEnabled: (next: boolean) => toggleEnabledSpy(next),
    submitActiveAutomation: () => submitSpy(),
  }
})

const sampleAutomation: Automation = {
  id: 'auto-1',
  name: 'Daily review',
  prompt: 'Check PRs',
  agentConfig: { type: 'claude' },
  schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
  projectPath: focusLocal.pathKey,
  enabled: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

beforeEach(() => {
  useMultiHostSidebarStore.setState({ environments: focusEnvironments })
  useAutomationComposerStore.getState().close()
  closeSpy.mockClear()
  cancelEditSpy.mockClear()
  enterEditSpy.mockClear()
  runNowSpy.mockClear()
  toggleEnabledSpy.mockClear()
  submitSpy.mockClear()
})

afterEach(() => {
  useAutomationComposerStore.getState().close()
  useMultiHostSidebarStore.setState({ environments: [] })
})

describe('AutomationComposer UI pieces', () => {
  it('shows New Automation placeholder and allows inline title editing', () => {
    useAutomationComposerStore.getState().setActive({
      id: 1,
      mode: 'create',
      projectPath: focusLocal.pathKey,
      editAutomation: null,
      name: '',
      prompt: '',
      schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
      enabled: true,
      agent: { harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
      busy: false,
      running: false,
      error: null,
    })

    render(<AutomationTitleHeader />)
    const input = screen.getByRole('textbox', { name: 'Name' })
    expect(input).toHaveAttribute('placeholder', 'New Automation')
    fireEvent.change(input, { target: { value: 'Nightly build check' } })
    expect(useAutomationComposerStore.getState().active?.name).toBe('Nightly build check')
  })

  it('opens schedule picker popover from the composer schedule trigger', async () => {
    useAutomationComposerStore.getState().setActive({
      id: 1,
      mode: 'create',
      projectPath: focusLocal.pathKey,
      editAutomation: null,
      name: '',
      prompt: '',
      schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
      enabled: true,
      agent: { harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
      busy: false,
      running: false,
      error: null,
    })

    render(<AutomationScheduleControl />)
    const trigger = screen.getByTestId('automation-schedule-trigger')
    expect(trigger).toHaveTextContent('Daily 09:00')
    fireEvent.click(trigger)
    expect(screen.getByRole('tab', { name: 'Schedule' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Webhooks' })).toBeInTheDocument()

    fireEvent.click(await screen.findByRole('button', { name: 'monthly' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Time' }))
    fireEvent.click(screen.getByRole('button', { name: '15' }))
    const day15Input = screen.getByPlaceholderText('HH:MM')
    fireEvent.change(day15Input, { target: { value: '14:30' } })
    fireEvent.blur(day15Input)

    expect(useAutomationComposerStore.getState().active?.schedule).toMatchObject({
      type: 'recurring',
      preset: 'monthly',
      dayOfMonth: [1, 15],
      monthlySchedules: [
        { day: 1, times: ['09:00', '12:00'] },
        { day: 15, times: ['14:30'] },
      ],
      crons: ['0 9 1 * *', '0 12 1 * *', '30 14 15 * *'],
    })
    expect(trigger).toHaveTextContent('Monthly 3 Times')
    expect(trigger).toHaveAttribute('title', 'Monthly Day 1 09:00, 12:00 · Day 15 14:30')

    fireEvent.click(screen.getByRole('button', { name: 'daily' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Time' }))
    expect(useAutomationComposerStore.getState().active?.schedule).toMatchObject({
      preset: 'daily',
      timesOfDay: ['09:00', '12:00'],
      crons: ['0 9 * * *', '0 12 * * *'],
    })
    expect(trigger).toHaveTextContent('Daily 2 Times')

    fireEvent.click(screen.getByRole('button', { name: 'hourly' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Time' }))
    expect(useAutomationComposerStore.getState().active?.schedule).toMatchObject({
      preset: 'hourly',
      minutesOfHour: [0, 30],
      cron: '0,30 * * * *',
    })
    expect(trigger).toHaveTextContent('Hourly 2 Times')

    fireEvent.click(screen.getByRole('button', { name: 'weekly' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Time' }))
    fireEvent.click(screen.getByRole('button', { name: 'Wed' }))
    expect(useAutomationComposerStore.getState().active?.schedule).toMatchObject({
      preset: 'weekly',
      dayOfWeek: [1, 3],
      weeklySchedules: [
        { day: 1, times: ['09:00', '12:00'] },
        { day: 3, times: ['09:00'] },
      ],
      crons: ['0 9 * * 1,3', '0 12 * * 1'],
    })
    expect(trigger).toHaveTextContent('Weekly 3 Times')

    fireEvent.click(screen.getByRole('button', { name: 'once' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Time' }))
    expect(useAutomationComposerStore.getState().active?.schedule.runAts).toHaveLength(2)
    expect(trigger).toHaveTextContent('2 Times')

    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Cron' }))
    expect(useAutomationComposerStore.getState().active?.schedule.crons).toHaveLength(2)
    expect(trigger).toHaveTextContent('2 Crons')

    const deleteButtons = screen.getAllByRole('button', { name: 'Delete' })
    fireEvent.click(deleteButtons[0]!)
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(useAutomationComposerStore.getState().active?.schedule).toEqual({ type: 'manual' })
    expect(trigger).toHaveTextContent('Manual')
  })

  it('renders header actions for create/edit, supports enable/delete/cancel/submit, and blocks offline host', () => {
    useAutomationComposerStore.getState().setActive({
      id: 1,
      mode: 'create',
      projectPath: focusRemote.pathKey,
      editAutomation: null,
      name: '',
      prompt: '',
      schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
      enabled: true,
      agent: { harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
      busy: false,
      running: false,
      error: null,
    })

    render(
      <>
        <AutomationHeaderActions />
        <AutomationStatusBanner />
      </>,
    )
    expect(screen.getByRole('button', { name: 'Create Automation' })).toBeDisabled()

    act(() => useAutomationComposerStore.getState().setPrompt('Run nightly checks'))
    const confirmButton = screen.getByRole('button', { name: 'Create Automation' })
    expect(confirmButton).toBeEnabled()
    fireEvent.click(confirmButton)
    expect(submitSpy).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(closeSpy).toHaveBeenCalledTimes(1)

    act(() => {
      useMultiHostSidebarStore.setState({
        environments: focusEnvironments.map((bucket) => (bucket.kind === 'local' ? bucket : { ...bucket, connection: 'offline' })),
      })
    })
    expect(screen.getByRole('button', { name: 'Create Automation' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Unavailable')

    act(() => {
      useMultiHostSidebarStore.setState({ environments: focusEnvironments })
      useAutomationComposerStore.getState().setActive({
        id: 2,
        mode: 'view',
        projectPath: focusRemote.pathKey,
        editAutomation: { ...sampleAutomation, projectPath: focusRemote.pathKey },
        name: sampleAutomation.name,
        prompt: sampleAutomation.prompt,
        schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
        enabled: true,
        agent: { harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
        busy: false,
        running: false,
        error: null,
      })
    })
    fireEvent.click(screen.getByRole('switch', { name: sampleAutomation.name }))
    expect(toggleEnabledSpy).toHaveBeenCalledWith(false)
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()

    act(() => {
      useAutomationComposerStore.getState().setMode('edit')
    })
    expect(screen.queryByRole('switch', { name: 'Enabled' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(cancelEditSpy).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(submitSpy).toHaveBeenCalledTimes(2)
  })

  it('renders queued-style prompt message in view mode with next run time, run now, and edit actions', () => {
    const longPrompt = `${'Check PRs and summarize every detail cleanly. '.repeat(16)}END_MARKER`
    useAutomationComposerStore.getState().setActive({
      id: 3,
      mode: 'view',
      projectPath: focusLocal.pathKey,
      editAutomation: { ...sampleAutomation, prompt: longPrompt },
      name: sampleAutomation.name,
      prompt: longPrompt,
      schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
      enabled: true,
      agent: { harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
      busy: false,
      running: false,
      error: null,
    })

    render(
      <>
        <AutomationTitleHeader />
        <AutomationHeaderActions />
        <AutomationViewBody />
        <AutomationPromptComposer />
      </>,
    )
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Daily review')
    expect(screen.getByText(/END_MARKER/)).toBeInTheDocument()
    expect(screen.getByTestId('automation-next-run')).toHaveTextContent(/Next run:/i)
    expect(screen.getByTestId('automation-schedule-trigger')).toBeEnabled()
    expect(screen.getByRole('button', { name: /attach/i })).toBeEnabled()
    expect(useAutomationComposerStore.getState().active?.prompt).toBe(longPrompt)

    fireEvent.click(screen.getByRole('button', { name: 'Run Now' }))
    expect(runNowSpy).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(enterEditSpy).toHaveBeenCalledTimes(1)
  })

  it('shows local checkout diff stats, loads worktree dirty stats, and selects existing worktrees', async () => {
    Object.assign(window.app, {
      getGitInfo: vi.fn(async (targetPath: string) => (
        targetPath === '/tmp/wt/feat-a'
          ? { branch: 'feat-a', dirty: { files: 2, insertions: 14, deletions: 3 } }
          : { branch: 'main', dirty: { files: 1, insertions: 5, deletions: 0 } }
      )),
      getWorktreeInfo: vi.fn(async () => ({
        isWorktree: false,
        currentBranch: 'main',
        entries: [
          { path: focusLocal.pathKey, branch: 'main', head: '1111111', isMain: true, isCurrent: true },
          { path: '/tmp/wt/feat-a', branch: 'feat-a', head: '2222222', isMain: false, isCurrent: false },
        ],
      })),
      getGitBranches: vi.fn(async () => ({ current: 'main', local: ['main', 'develop'], remote: [] })),
      getCheckedOutBranches: vi.fn(async () => ['main']),
    })

    useAutomationComposerStore.getState().setActive({
      id: 1,
      mode: 'create',
      projectPath: focusLocal.pathKey,
      editAutomation: null,
      name: '',
      prompt: '',
      schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
      enabled: true,
      agent: { harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
      busy: false,
      running: false,
      error: null,
    })

    render(<AutomationWorkDirControl />)
    const trigger = await screen.findByRole('button', { name: /main/i })
    fireEvent.click(trigger)

    expect(await screen.findByText('+5')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'develop' })).not.toBeInTheDocument()

    const worktreeTab = await screen.findByRole('tab', { name: 'Worktree' })
    fireEvent.mouseDown(worktreeTab)
    fireEvent.click(worktreeTab)

    const existingRow = await screen.findByText('feat-a')
    expect(await screen.findByText('+14')).toBeInTheDocument()
    expect(await screen.findByText('-3')).toBeInTheDocument()
    expect(await screen.findByText(/Worktree will detach at main/i)).toBeInTheDocument()
    expect(await screen.findByText('Worktree will be created when the automation runs')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New Branch' })).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText(/branch/i)).not.toBeInTheDocument()
    expect(useAutomationComposerStore.getState().active?.agent.worktree).toEqual({
      kind: 'create',
      baseBranch: 'main',
      mode: 'detach',
      branchName: '',
      carryLocalChanges: false,
    })

    fireEvent.click(screen.getByRole('button', { name: /Base branch/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'develop' }))
    expect(useAutomationComposerStore.getState().active?.agent.worktree).toEqual({
      kind: 'create',
      baseBranch: 'develop',
      mode: 'detach',
      branchName: '',
      carryLocalChanges: false,
    })

    fireEvent.click(existingRow)
    expect(useAutomationComposerStore.getState().active?.agent.worktree).toEqual({
      kind: 'existing',
      path: '/tmp/wt/feat-a',
      branch: 'feat-a',
    })
  })

  it('shows slash command and skill suggestions when prompt starts with / and filters interactive commands', async () => {
    const prevResources = useChatStore.getState().harnessResources
    useChatStore.setState({
      harnessResources: {
        ...prevResources,
        claude: {
          ...prevResources.claude,
          models: prevResources.claude?.models ?? [],
          account: prevResources.claude?.account ?? {},
          agents: prevResources.claude?.agents ?? [],
          outputStyles: prevResources.claude?.outputStyles ?? [],
          slashCommands: [
            { name: 'clear', description: 'Clear history', argumentHint: '', isSkill: false },
            { name: 'review-pr', description: 'Review pull request', argumentHint: '<number>', isSkill: true },
          ],
          skills: [],
          commands: [],
        },
      },
    })

    useAutomationComposerStore.getState().setActive({
      id: 9,
      mode: 'create',
      projectPath: focusLocal.pathKey,
      editAutomation: null,
      name: '',
      prompt: '/rev',
      schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
      enabled: true,
      agent: { harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
      busy: false,
      running: false,
      error: null,
    })

    try {
      render(<AutomationPromptComposer />)
      expect(await screen.findByText('Review pull request')).toBeInTheDocument()
      expect(screen.queryByText('Clear history')).not.toBeInTheDocument()
    } finally {
      useChatStore.setState({ harnessResources: prevResources })
    }
  })

  it('renders AutomationPane inside AutomationsDockPanel when active and returns on Back', () => {
    useAutomationComposerStore.getState().setActive({
      id: 10,
      mode: 'view',
      projectPath: focusLocal.pathKey,
      editAutomation: sampleAutomation,
      name: sampleAutomation.name,
      prompt: sampleAutomation.prompt,
      schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
      enabled: true,
      agent: { harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
      busy: false,
      running: false,
      error: null,
    })

    render(<AutomationsDockPanel />)

    expect(screen.getByTestId('automations-detail-pane')).toBeInTheDocument()
    expect(screen.getByTestId('automation-pane')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(closeSpy).toHaveBeenCalledTimes(1)
  })

  it('displays Manual in trigger, next run, and list row when schedule is manual without webhooks', async () => {
    const manualAutomation: Automation = {
      ...sampleAutomation,
      id: 'auto-manual',
      name: 'Manual check',
      schedule: { type: 'manual' },
      nextRunAt: undefined,
    }
    Object.assign(window.app, {
      listAllAutomations: vi.fn(async () => [manualAutomation]),
      listWebhooks: vi.fn(async () => []),
    })
    useAutomationComposerStore.getState().setActive({
      id: 11,
      mode: 'view',
      projectPath: focusLocal.pathKey,
      editAutomation: manualAutomation,
      name: manualAutomation.name,
      prompt: manualAutomation.prompt,
      schedule: { type: 'manual' },
      enabled: true,
      agent: { harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
      busy: false,
      running: false,
      error: null,
    })

    render(<AutomationsDockPanel />)

    expect(await screen.findByText('Manual check')).toBeInTheDocument()
    expect(screen.queryByTestId('automation-next-run')).not.toBeInTheDocument()
    expect(screen.getByTestId('automation-schedule-trigger')).toHaveTextContent('Manual')
    expect(screen.getAllByText('Manual').length).toBeGreaterThanOrEqual(2)
  })

  it('lists only bound webhooks as read-only and opens webhook when clicked', async () => {
    const updateWebhook = vi.fn(async () => ({}))
    const listWebhooks = vi.fn(async () => [
      {
        id: 'wh-1',
        hookId: 'whk_1',
        name: 'GitHub Router',
        enabled: true,
        methods: ['POST'],
        script: '',
        secretNames: [],
        targets: [{ key: 'daily', automationId: sampleAutomation.id, concurrency: 'skip' as const }],
        timeoutMs: 10000,
        cooldownSeconds: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'wh-2',
        hookId: 'whk_2',
        name: 'Slack Alerts',
        enabled: false,
        methods: ['POST'],
        script: '',
        secretNames: [],
        targets: [],
        timeoutMs: 10000,
        cooldownSeconds: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ])
    Object.assign(window.app, { listWebhooks, updateWebhook })
    useAutomationComposerStore.getState().setActive({
      id: 12,
      mode: 'view',
      projectPath: focusLocal.pathKey,
      editAutomation: sampleAutomation,
      name: sampleAutomation.name,
      prompt: sampleAutomation.prompt,
      schedule: { type: 'manual' },
      enabled: true,
      agent: { harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
      busy: false,
      running: false,
      error: null,
    })

    render(
      <>
        <AutomationViewBody />
        <AutomationPromptComposer />
      </>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('automation-schedule-trigger')).toHaveTextContent('Webhook')
      expect(screen.queryByTestId('automation-next-run')).not.toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('automation-schedule-trigger'))
    const webhooksTab = screen.getByRole('tab', { name: 'Webhooks' })
    fireEvent.mouseDown(webhooksTab)
    fireEvent.click(webhooksTab)

    expect(await screen.findByText('GitHub Router')).toBeInTheDocument()
    expect(screen.queryByText('Slack Alerts')).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText('Search webhooks…')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New Webhook' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /GitHub Router/ }))
    expect(updateWebhook).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(screen.queryByText('GitHub Router')).not.toBeInTheDocument()
    })
  })

  it('renders single webhook chip without prefix and expands multiple webhooks in AutomationsDockPanel', async () => {
    const singleAuto: Automation = {
      ...sampleAutomation,
      id: 'auto-single-wh',
      name: 'Single WH Auto',
      schedule: { type: 'manual' },
    }
    const multiAuto: Automation = {
      ...sampleAutomation,
      id: 'auto-multi-wh',
      name: 'Multi WH Auto',
      schedule: { type: 'manual' },
    }
    Object.assign(window.app, {
      listAllAutomations: vi.fn(async () => [singleAuto, multiAuto]),
      listWebhooks: vi.fn(async () => [
        {
          id: 'wh-a',
          hookId: 'whk_a',
          name: 'test webhook',
          enabled: true,
          methods: ['POST'],
          script: '',
          secretNames: [],
          targets: [
            { key: 'a', automationId: singleAuto.id, concurrency: 'skip' as const },
            { key: 'a2', automationId: multiAuto.id, concurrency: 'skip' as const },
          ],
          timeoutMs: 10000,
          cooldownSeconds: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'wh-b',
          hookId: 'whk_b',
          name: 'deploy webhook',
          enabled: true,
          methods: ['POST'],
          script: '',
          secretNames: [],
          targets: [{ key: 'b', automationId: multiAuto.id, concurrency: 'skip' as const }],
          timeoutMs: 10000,
          cooldownSeconds: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ]),
    })
    useAutomationComposerStore.getState().close()

    render(<AutomationsDockPanel />)

    expect(await screen.findByText('Single WH Auto')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'test webhook' })).toBeInTheDocument()
    expect(screen.queryByText('Webhook')).not.toBeInTheDocument()
    expect(screen.queryByText('Manual')).not.toBeInTheDocument()

    const multiTrigger = screen.getByRole('button', { name: '2 Webhooks' })
    expect(multiTrigger).toBeInTheDocument()
    fireEvent.click(multiTrigger)

    expect(await screen.findByRole('button', { name: 'deploy webhook' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'test webhook' })).toHaveLength(2)
  })

  it('renders triggers dropdown with schedule group, webhooks, and next run when both schedule and webhook exist', async () => {
    const scheduledAndWebhookAuto: Automation = {
      ...sampleAutomation,
      id: 'auto-mixed',
      name: 'Mixed Trigger Auto',
      enabled: true,
      schedule: { type: 'recurring', cron: '0 9 * * *', preset: 'daily', timeOfDay: '09:00', summary: 'Daily at 9:00 AM' },
    }
    Object.assign(window.app, {
      listAllAutomations: vi.fn(async () => [scheduledAndWebhookAuto]),
      listWebhooks: vi.fn(async () => [
        {
          id: 'wh-mixed',
          hookId: 'whk_mixed',
          name: 'test webhook 2',
          enabled: true,
          methods: ['POST'],
          script: '',
          secretNames: [],
          targets: [{ key: 'm', automationId: scheduledAndWebhookAuto.id, concurrency: 'skip' as const }],
          timeoutMs: 10000,
          cooldownSeconds: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ]),
    })
    useAutomationComposerStore.getState().close()

    render(<AutomationsDockPanel />)

    expect(await screen.findByText('Mixed Trigger Auto')).toBeInTheDocument()
    const triggerButton = screen.getByRole('button', { name: '2 Triggers' })
    expect(triggerButton).toBeInTheDocument()
    expect(screen.queryByText(/Next run:/)).not.toBeInTheDocument()

    fireEvent.click(triggerButton)

    expect(await screen.findByRole('button', { name: 'test webhook 2' })).toBeInTheDocument()
    expect(screen.getAllByText('Schedule').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText(/09:00/).length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('Webhooks')).toBeInTheDocument()
    expect(screen.getByText(/Next run:/)).toBeInTheDocument()
  })

  it('renders schedule type chip for timer-only automation and shows detail and next run in menu', async () => {
    const timerOnlyAuto: Automation = {
      ...sampleAutomation,
      id: 'auto-timer-only',
      name: 'Timer Only Auto',
      enabled: true,
      schedule: { type: 'recurring', cron: '0 9 * * *', preset: 'daily', timeOfDay: '09:00', summary: 'Daily at 9:00 AM' },
    }
    Object.assign(window.app, {
      listAllAutomations: vi.fn(async () => [timerOnlyAuto]),
      listWebhooks: vi.fn(async () => []),
    })
    useAutomationComposerStore.getState().close()

    render(<AutomationsDockPanel />)

    expect(await screen.findByText('Timer Only Auto')).toBeInTheDocument()
    const timerButton = screen.getByRole('button', { name: 'Daily' })
    expect(timerButton).toBeInTheDocument()
    expect(screen.queryByText(/Next run:/)).not.toBeInTheDocument()

    fireEvent.click(timerButton)

    expect(await screen.findByText(/Daily 09:00/)).toBeInTheDocument()
    expect(screen.getByText(/Next run:/)).toBeInTheDocument()
    expect(screen.queryByText('Webhooks')).not.toBeInTheDocument()
  })

  it('defaults project filter to active session folder and loads remote environment automations without environment picker', async () => {
    const prevFolder = useAppStore.getState().currentFolder
    const listProjects = vi.fn(async () => [
      { projectId: 'proj-a', path: '/srv/app-a' },
      { projectId: 'proj-b', path: '/srv/app-b' },
    ])
    const callAutomation = vi.fn(async (_conn: string, method: string, params: { projectId: string }) => {
      if (method !== 'automation.list') return {}
      if (params.projectId === 'proj-a') {
        return {
          automations: [{ ...sampleAutomation, id: 'auto-a', name: 'Remote Alpha', projectPath: '/srv/app-a' }],
        }
      }
      return {
        automations: [{ ...sampleAutomation, id: 'auto-b', name: 'Remote Beta', projectPath: '/srv/app-b' }],
      }
    })
    const win = window as unknown as { environment?: Record<string, unknown> }
    const prevEnv = win.environment
    win.environment = { ...(prevEnv ?? {}), listProjects, callAutomation }
    useAppStore.setState({ currentFolder: 'remote:node-1:/srv/app-a' })
    useAutomationComposerStore.getState().close()

    try {
      render(<AutomationsDockPanel />)
      expect(await screen.findByText('Remote Alpha')).toBeInTheDocument()
      expect(screen.queryByText('Remote Beta')).not.toBeInTheDocument()
      expect(listProjects).toHaveBeenCalledWith('node-1')

      const projectTrigger = screen.getAllByText('app-a')[0]!.closest('button')!
      fireEvent.pointerDown(projectTrigger, { button: 0, ctrlKey: false })
      fireEvent.click(projectTrigger)
      fireEvent.click(await screen.findByRole('menuitem', { name: 'app-b' }))
      expect(await screen.findByText('Remote Beta')).toBeInTheDocument()
      expect(screen.queryByText('Remote Alpha')).not.toBeInTheDocument()
    } finally {
      useAppStore.setState({ currentFolder: prevFolder })
      win.environment = prevEnv
    }
  })
})
