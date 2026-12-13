/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '@superone/shared/agent-types'
import { DEFAULT_AUTOMATION_SCHEDULE, useAutomationComposerStore } from '@/stores/automation-composer'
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
    })
    expect(screen.queryByRole('switch', { name: 'Enabled' })).not.toBeInTheDocument()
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
    expect(screen.getByTestId('automation-schedule-trigger')).toBeInTheDocument()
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
})
