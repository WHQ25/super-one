import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, waitFor } from '@testing-library/react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { MobileEnvironmentBucket, MobileEnvironmentProject } from '../multi-device-state'
import { renderWithTheme } from '../test-render'
import { WorkspaceDeviceScreen } from './workspace-device-screen'

const ORIGIN = 'git:https://github.com/org/super-one.git'

const PHONE_SAFE_AREA = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
}

function renderScreen(ui: React.ReactElement) {
  return renderWithTheme(
    <SafeAreaProvider initialMetrics={PHONE_SAFE_AREA}>{ui}</SafeAreaProvider>,
  )
}

function makeProject(
  envId: string,
  connId: string,
  path: string,
  name: string,
  repoIdentity: string | null = ORIGIN,
): MobileEnvironmentProject {
  const isLocalHost = connId === 'local'
  return {
    key: isLocalHost ? path : `remote:${connId}:${path}`,
    environmentId: envId,
    connectionId: connId,
    isLocalHost,
    project: { path, name, repoIdentity, git: { branch: 'main' } },
  }
}

const localProject = makeProject('env-local', 'local', '/w/super-one', 'super-one')
const remoteProject = makeProject('env-r1', 'conn-r1', '/srv/super-one', 'super-one')

const buckets: MobileEnvironmentBucket[] = [
  {
    environmentId: 'env-local',
    connectionId: 'local',
    label: 'Mac Studio',
    kind: 'local',
    connection: 'connected',
    activePath: null,
    isLocalHost: true,
    projectsStatus: 'ready',
    projects: [localProject],
  },
  {
    environmentId: 'env-r1',
    connectionId: 'conn-r1',
    label: 'Linux Node',
    kind: 'cli-node',
    connection: 'connected',
    activePath: 'lan',
    isLocalHost: false,
    projectsStatus: 'ready',
    projects: [remoteProject],
  },
  {
    environmentId: 'env-r2',
    connectionId: 'conn-r2',
    label: 'Fresh Node',
    kind: 'remote-desktop',
    connection: 'connected',
    activePath: 'tailscale',
    isLocalHost: false,
    projectsStatus: 'ready',
    projects: [],
  },
]

describe('WorkspaceDeviceScreen', () => {
  it('renders full-viewport scroll container with safe-area bottom inset and switches branches', async () => {
    const onClose = jest.fn()
    const onSwitchBranch = jest.fn<(branch: string) => Promise<void>>(async () => {})
    const view = await renderScreen(
      <WorkspaceDeviceScreen
        onClose={onClose}
        buckets={buckets}
        currentEnvironmentId="env-local"
        currentProject={localProject}
        hasStartedSession
        branches={['main', 'feat/redesign']}
        currentBranch="main"
        onSwitchBranch={onSwitchBranch}
        onCreateBranch={jest.fn(async () => {})}
      />,
    )

    const scroll = view.getByTestId('workspace-device-screen-scroll')
    expect(scroll).toHaveStyle({ flex: 1 })
    expect(scroll.props.contentContainerStyle.paddingBottom).toBeGreaterThanOrEqual(34)
    expect(view.getByTestId('workspace-panel-env-row-readonly')).toBeTruthy()
    expect(view.queryByTestId('workspace-panel-env-chevron')).toBeNull()
    expect(view.queryByTestId('workspace-panel-device-list')).toBeNull()

    await fireEvent.press(view.getByRole('button', { name: 'feat/redesign' }))
    await waitFor(() => {
      expect(onSwitchBranch).toHaveBeenCalledWith('feat/redesign')
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })

  it('expands inline device dropdown on the same page without an inner Back button, handles clone errors and checkout switching', async () => {
    const onClose = jest.fn()
    const onSelectCheckout = jest.fn<
      (bucket: MobileEnvironmentBucket, matched: MobileEnvironmentProject) => Promise<void>
    >(async () => {})
    const onClone = jest.fn<
      (bucket: MobileEnvironmentBucket, originUrl: string) => Promise<void>
    >(async () => {
      throw new Error('Clone timed out')
    })

    const view = await renderScreen(
      <WorkspaceDeviceScreen
        onClose={onClose}
        buckets={buckets}
        currentEnvironmentId="env-local"
        currentProject={localProject}
        hasStartedSession={false}
        onSelectEnvironmentCheckout={onSelectCheckout}
        onCloneToEnvironment={onClone}
      />,
    )

    const envRow = view.getByTestId('workspace-panel-env-row')
    expect(envRow.props.accessibilityState.expanded).toBe(false)
    expect(view.queryByTestId('workspace-panel-device-list')).toBeNull()

    await fireEvent.press(envRow)
    expect(view.getByTestId('workspace-panel-env-row').props.accessibilityState.expanded).toBe(true)
    expect(view.getByTestId('workspace-panel-device-list')).toBeTruthy()
    expect(view.queryByTestId('workspace-panel-back')).toBeNull()
    expect(view.queryByRole('button', { name: 'Back' })).toBeNull()
    expect(view.getByTestId('workspace-panel-tab-local')).toBeTruthy()
    expect(view.getByTestId('workspace-panel-tab-worktree')).toBeTruthy()

    await fireEvent.press(view.getByTestId('workspace-panel-env-row'))
    expect(view.getByTestId('workspace-panel-env-row').props.accessibilityState.expanded).toBe(false)
    expect(view.queryByTestId('workspace-panel-device-list')).toBeNull()

    await fireEvent.press(view.getByTestId('workspace-panel-env-row'))
    await fireEvent.press(view.getByTestId('workspace-device-option-env-local'))
    expect(view.queryByTestId('workspace-panel-device-list')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    await fireEvent.press(view.getByTestId('workspace-panel-env-row'))
    await fireEvent.press(view.getByTestId('workspace-device-option-env-r2'))
    await waitFor(() => {
      expect(view.getByTestId('workspace-panel-device-error')).toHaveTextContent('Clone timed out')
    })
    expect(onClose).not.toHaveBeenCalled()

    await fireEvent.press(view.getByTestId('workspace-device-option-env-r1'))
    await waitFor(() => {
      expect(onSelectCheckout).toHaveBeenCalledWith(buckets[1], remoteProject)
      expect(onClose).toHaveBeenCalledTimes(1)
    })
    expect(view.queryByTestId('workspace-panel-device-list')).toBeNull()
  })

  it('keeps single-device environment header read-only with no chevron or dropdown', async () => {
    const view = await renderScreen(
      <WorkspaceDeviceScreen
        onClose={jest.fn()}
        buckets={[buckets[0]]}
        currentEnvironmentId="env-local"
        currentProject={localProject}
        hasStartedSession={false}
        initialView="devices"
      />,
    )

    expect(view.getByTestId('workspace-panel-env-row-readonly')).toBeTruthy()
    expect(view.queryByTestId('workspace-panel-env-chevron')).toBeNull()
    expect(view.queryByTestId('workspace-panel-device-list')).toBeNull()
  })

  it('disables Worktree tab for non-git repositories', async () => {
    const view = await renderScreen(
      <WorkspaceDeviceScreen
        onClose={jest.fn()}
        buckets={buckets}
        currentEnvironmentId="env-local"
        currentProject={localProject}
        isGitRepo={false}
      />,
    )

    expect(view.getByTestId('workspace-panel-tab-worktree').props.accessibilityState.disabled).toBe(true)
    expect(view.getByTestId('workspace-panel-non-git')).toBeTruthy()
  })
})
