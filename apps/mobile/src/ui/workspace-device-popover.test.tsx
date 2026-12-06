import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render, waitFor } from '@testing-library/react-native'
import { BackHandler } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { MobileEnvironmentBucket, MobileEnvironmentProject } from '../multi-device-state'
import { MobileThemeProvider } from '../theme/context'
import { computeWorkspacePopoverFrame, WorkspaceDevicePopover } from './workspace-device-popover'

const ORIGIN = 'git:https://github.com/org/super-one.git'

const TABLET_SAFE_AREA = {
  frame: { x: 0, y: 0, width: 1024, height: 768 },
  insets: { top: 24, left: 0, right: 0, bottom: 20 },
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
const upgradeProject = makeProject('env-r2', 'conn-r2', '/old/super-one', 'super-one')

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
    label: 'Old Node',
    kind: 'cli-node',
    connection: 'needs-upgrade',
    activePath: 'relay',
    isLocalHost: false,
    projectsStatus: 'ready',
    projects: [upgradeProject],
  },
  {
    environmentId: 'env-r3',
    connectionId: 'conn-r3',
    label: 'Fresh Node',
    kind: 'remote-desktop',
    connection: 'connected',
    activePath: 'tailscale',
    isLocalHost: false,
    projectsStatus: 'ready',
    projects: [],
  },
  {
    environmentId: 'env-r4',
    connectionId: 'conn-r4',
    label: 'Offline Node',
    kind: 'cli-node',
    connection: 'offline',
    activePath: null,
    isLocalHost: false,
    projectsStatus: 'idle',
    projects: [],
  },
]

function renderPopover(ui: React.ReactElement) {
  return render(
    <SafeAreaProvider initialMetrics={TABLET_SAFE_AREA}>
      <MobileThemeProvider colorScheme="dark" locale="en">
        {ui}
      </MobileThemeProvider>
    </SafeAreaProvider>,
  )
}

describe('computeWorkspacePopoverFrame', () => {
  const viewport = { width: 1024, height: 768, top: 24, bottom: 20 }

  it('anchors below the trigger and centers horizontally within bounds', () => {
    const frame = computeWorkspacePopoverFrame({ x: 450, y: 56, width: 180, height: 24 }, viewport)
    expect(frame.width).toBe(320)
    expect(frame.left).toBe(380)
    expect(frame.top).toBe(88)
    expect(frame.maxHeight).toBe(460)
  })

  it('clamps horizontally near screen edges and flips above near bottom', () => {
    const edgeFrame = computeWorkspacePopoverFrame({ x: 960, y: 680, width: 50, height: 24 }, viewport, 320, 460, 300)
    expect(edgeFrame.left).toBe(1024 - 320 - 8)
    expect(edgeFrame.top).toBe(680 - 8 - 300)
  })

  it('uses a centered top fallback when anchor is null', () => {
    const frame = computeWorkspacePopoverFrame(null, viewport)
    expect(frame.left).toBe(Math.round((1024 - 320) / 2))
    expect(frame.top).toBe(80)
    expect(frame.width).toBe(320)
  })
})

describe('WorkspaceDevicePopover', () => {
  it('mounts floating card in MenuHost portal and dismisses on backdrop press or hardware back', async () => {
    const onDismiss = jest.fn()
    type BackListener = Parameters<typeof BackHandler.addEventListener>[1]
    const listeners: BackListener[] = []
    const backSpy = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      listeners.push(handler)
      return { remove: () => {} }
    })

    const view = await renderPopover(
      <WorkspaceDevicePopover
        visible
        anchor={{ x: 400, y: 60, width: 160, height: 24 }}
        onDismiss={onDismiss}
        buckets={buckets}
        currentEnvironmentId="env-local"
        currentProject={localProject}
        hasStartedSession
        branches={['main', 'feat/ui']}
        currentBranch="main"
        onSwitchBranch={jest.fn(async () => {})}
        onCreateBranch={jest.fn(async () => {})}
      />,
    )

    expect(view.getByTestId('workspace-device-popover-card')).toBeTruthy()
    expect(view.getByTestId('workspace-panel-env-row-readonly')).toBeTruthy()
    expect(view.queryByTestId('workspace-panel-env-chevron')).toBeNull()
    expect(view.queryByTestId('workspace-panel-device-list')).toBeNull()
    expect(view.getByText('Device locked for active session.')).toBeTruthy()

    await fireEvent.press(view.getByTestId('workspace-device-popover-backdrop'))
    expect(onDismiss).toHaveBeenCalledTimes(1)

    expect(listeners[0]?.({} as Parameters<BackListener>[0])).toBe(true)
    expect(onDismiss).toHaveBeenCalledTimes(2)

    backSpy.mockRestore()
  })

  it('expands inline device dropdown on the same page to switch checkout, upgrade-warned checkout, clone, and browse projects', async () => {
    const onDismiss = jest.fn()
    const onSelectCheckout = jest.fn<
      (bucket: MobileEnvironmentBucket, matched: MobileEnvironmentProject) => Promise<void>
    >(async () => {})
    const onClone = jest.fn<
      (bucket: MobileEnvironmentBucket, originUrl: string) => Promise<void>
    >(async () => {})
    const onBrowse = jest.fn<(bucket: MobileEnvironmentBucket) => void>()

    const view = await renderPopover(
      <WorkspaceDevicePopover
        visible
        anchor={{ x: 400, y: 60, width: 160, height: 24 }}
        onDismiss={onDismiss}
        buckets={buckets}
        currentEnvironmentId="env-local"
        currentProject={localProject}
        hasStartedSession={false}
        onSelectEnvironmentCheckout={onSelectCheckout}
        onCloneToEnvironment={onClone}
        onBrowseEnvironmentProjects={onBrowse}
      />,
    )

    expect(view.getByTestId('workspace-panel-env-row').props.accessibilityState.expanded).toBe(false)
    expect(view.queryByTestId('workspace-panel-device-list')).toBeNull()

    await fireEvent.press(view.getByTestId('workspace-panel-env-row'))
    expect(view.getByTestId('workspace-panel-env-row').props.accessibilityState.expanded).toBe(true)
    expect(view.getByTestId('workspace-panel-device-list')).toBeTruthy()
    expect(view.queryByTestId('workspace-panel-back')).toBeNull()
    expect(view.queryByRole('button', { name: 'Back' })).toBeNull()
    expect(view.getByTestId('workspace-panel-tab-local')).toBeTruthy()
    expect(view.getByTestId('workspace-panel-tab-worktree')).toBeTruthy()
    expect(view.getByTestId('workspace-device-check-env-local')).toBeTruthy()
    expect(view.getByText('Needs upgrade')).toBeTruthy()
    expect(view.getByTestId('workspace-device-clone-badge-env-r3')).toBeTruthy()
    expect(view.getByTestId('workspace-device-option-env-r4').props.accessibilityState.disabled).toBe(true)

    await fireEvent.press(view.getByTestId('workspace-panel-env-row'))
    expect(view.getByTestId('workspace-panel-env-row').props.accessibilityState.expanded).toBe(false)
    expect(view.queryByTestId('workspace-panel-device-list')).toBeNull()

    await fireEvent.press(view.getByTestId('workspace-panel-env-row'))
    await fireEvent.press(view.getByTestId('workspace-device-option-env-r1'))
    await waitFor(() => {
      expect(onSelectCheckout).toHaveBeenCalledWith(buckets[1], remoteProject)
      expect(onDismiss).toHaveBeenCalled()
    })
    expect(view.queryByTestId('workspace-panel-device-list')).toBeNull()

    onDismiss.mockClear()
    await fireEvent.press(view.getByTestId('workspace-panel-env-row'))
    await fireEvent.press(view.getByTestId('workspace-device-option-env-r2'))
    await waitFor(() => {
      expect(onSelectCheckout).toHaveBeenCalledWith(buckets[2], upgradeProject)
      expect(onDismiss).toHaveBeenCalled()
    })

    onDismiss.mockClear()
    await fireEvent.press(view.getByTestId('workspace-panel-env-row'))
    await fireEvent.press(view.getByTestId('workspace-device-option-env-r3'))
    await waitFor(() => {
      expect(onClone).toHaveBeenCalledWith(buckets[3], 'https://github.com/org/super-one.git')
      expect(onDismiss).toHaveBeenCalled()
    })

    await fireEvent.press(view.getByTestId('workspace-panel-env-row'))
    await fireEvent.press(view.getByTestId('workspace-device-browse-env-r3'))
    expect(onBrowse).toHaveBeenCalledWith(buckets[3])
  })

  it('renders nothing when visible is false', async () => {
    const view = await renderPopover(
      <WorkspaceDevicePopover
        visible={false}
        anchor={null}
        onDismiss={jest.fn()}
        buckets={buckets}
        currentEnvironmentId="env-local"
        currentProject={localProject}
      />,
    )

    expect(view.queryByTestId('workspace-device-popover-card')).toBeNull()
  })
})
