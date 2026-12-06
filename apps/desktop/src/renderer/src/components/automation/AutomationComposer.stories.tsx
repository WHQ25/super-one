import type { Meta, StoryObj } from '@storybook/react'
import { useEffect } from 'react'
import type { Automation } from '@superone/shared/agent-types'
import type { HarnessInstallationStatus } from '@superone/shared/environment'
import { mockIpc } from '../../../../../.storybook/mock-ipc'
import { useAppStore } from '@/stores/app'
import { DEFAULT_AUTOMATION_SCHEDULE, useAutomationComposerStore } from '@/stores/automation-composer'
import { useChatStore } from '@/stores/chat'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { useSettingsStore } from '@/stores/settings'
import { focusEnvironments, focusLocal, focusRemote } from '@/components/sidebar/project-focus.fixtures'
import { AutomationTitleHeader } from './AutomationTitleHeader'
import { AutomationHeaderActions } from './AutomationHeaderActions'
import { AutomationPane } from './AutomationPane'
import { MountAfterSeed } from '../chat/__fixtures__/mount-after-seed'

const catalog: HarnessInstallationStatus[] = [
  { id: 'claude', enabled: true, state: 'ready', runtimeSource: 'managed', requiresAuth: true },
  { id: 'codex', enabled: true, state: 'ready', runtimeSource: 'managed', requiresAuth: true },
  { id: 'cursor', enabled: true, state: 'ready', runtimeSource: 'external', requiresAuth: true },
]

const sampleAutomation: Automation = {
  id: 'auto-1',
  name: 'Daily code review',
  prompt: 'Review commits from the last 24 hours and summarize risks.',
  agentConfig: { type: 'claude', model: 'claude-sonnet-4-6', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
  schedule: { type: 'recurring', preset: 'daily', cron: '0 9 * * *', timeOfDay: '09:00' },
  projectPath: focusLocal.pathKey,
  enabled: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

type Scenario = 'create' | 'view' | 'edit' | 'worktree' | 'error' | 'offline' | 'busy' | 'narrow'

function AutomationComposerPreview({ scenario }: { scenario: Scenario }) {
  const isView = scenario === 'view'
  const isEdit = scenario === 'edit'
  const isExisting = isView || isEdit
  const isOffline = scenario === 'offline'
  const projectPath = isOffline ? focusRemote.pathKey : focusLocal.pathKey

  useEffect(() => {
    const prevApp = useAppStore.getState()
    const prevChat = useChatStore.getState()
    const prevSettings = useSettingsStore.getState()
    const prevMulti = useMultiHostSidebarStore.getState()
    const prevAuto = useAutomationComposerStore.getState().active

    mockIpc('app', 'listHarnesses', async () => catalog)
    mockIpc('app', 'queryHarnessSessionRanks', async () => [])
    mockIpc('app', 'getAppSettings', async () => ({}))
    mockIpc('app', 'saveAppSettings', async () => {})
    mockIpc('app', 'getGitInfo', async () => ({ branch: 'main' }))
    mockIpc('app', 'getWorktreeInfo', async () => ({
      isWorktree: false,
      currentBranch: 'main',
      entries: [
        { path: projectPath, branch: 'main', head: '1111111', isMain: true, isCurrent: true },
        { path: '/Users/dev/.worktrees/super-one/nightly', branch: 'nightly', head: '2222222', isMain: false, isCurrent: false },
      ],
    }))
    mockIpc('app', 'getGitBranches', async () => ({ current: 'main', local: ['main', 'develop'], remote: [] }))
    mockIpc('app', 'getCheckedOutBranches', async () => ['main'])

    useChatStore.setState({ initializeHarness: async () => {} })
    useAppStore.setState({
      recentFolders: [{ id: focusLocal.projectId, path: focusLocal.pathKey, name: 'super-one', lastOpened: '', addedAt: '' }],
      harnessCatalog: catalog,
    })
    useSettingsStore.setState({ bindings: [], credentials: [], platforms: [], fetchProviderData: async () => {} })
    useMultiHostSidebarStore.setState({
      environments: isOffline
        ? focusEnvironments.map((bucket) => (bucket.kind === 'local' ? bucket : { ...bucket, connection: 'offline' as const }))
        : focusEnvironments,
    })
    useAutomationComposerStore.getState().setActive({
      id: 1,
      mode: isView ? 'view' : isEdit ? 'edit' : 'create',
      projectPath,
      editAutomation: isExisting ? sampleAutomation : null,
      name: isExisting ? sampleAutomation.name : '',
      prompt: isExisting ? sampleAutomation.prompt : 'Review recent commits and summarize regressions.',
      schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
      enabled: true,
      agent: {
        harnessId: 'claude',
        permissionMode: 'bypassPermissions',
        sandboxMode: 'off',
        ...(scenario === 'worktree'
          ? {
              worktree: {
                kind: 'create' as const,
                baseBranch: 'main',
                mode: 'detach' as const,
                branchName: '',
                carryLocalChanges: false,
              },
            }
          : {}),
      },
      busy: scenario === 'busy',
      running: false,
      error: scenario === 'error' ? 'Failed to reach remote execution host.' : null,
    })

    return () => {
      useAutomationComposerStore.getState().setActive(prevAuto)
      useMultiHostSidebarStore.setState(prevMulti)
      useSettingsStore.setState(prevSettings)
      useChatStore.setState(prevChat)
      useAppStore.setState(prevApp)
    }
  }, [isEdit, isExisting, isOffline, isView, projectPath, scenario])

  return (
    <div
      className="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
      style={{ width: scenario === 'narrow' ? 360 : 680, height: 500, maxWidth: '100%' }}
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
        <MountAfterSeed><AutomationTitleHeader /></MountAfterSeed>
        <MountAfterSeed><AutomationHeaderActions /></MountAfterSeed>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <MountAfterSeed><AutomationPane /></MountAfterSeed>
      </div>
    </div>
  )
}

const meta = {
  title: 'Automation/AutomationComposer',
  component: AutomationComposerPreview,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof AutomationComposerPreview>

export default meta
type Story = StoryObj<typeof meta>

export const Create: Story = { args: { scenario: 'create' } }
export const View: Story = { args: { scenario: 'view' } }
export const Edit: Story = { args: { scenario: 'edit' } }
export const WorktreeCreate: Story = { args: { scenario: 'worktree' } }
export const SaveError: Story = { args: { scenario: 'error' } }
export const OfflineHost: Story = { args: { scenario: 'offline' } }
export const Submitting: Story = { args: { scenario: 'busy' } }
export const NarrowLayout: Story = { args: { scenario: 'narrow' } }
