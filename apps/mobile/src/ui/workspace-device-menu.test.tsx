import { beforeAll, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { MobileEnvironmentBucket, MobileEnvironmentProject } from '../multi-device-state'
import { MobileThemeProvider } from '../theme/context'
import { WorkspaceDeviceMenu, type WorkspaceDeviceMenuProps } from './workspace-device-menu'

beforeAll(() => {
  const measure = View.prototype.measureInWindow as jest.Mock<typeof View.prototype.measureInWindow>
  measure.mockImplementation((callback: (x: number, y: number, width: number, height: number) => void) => callback(0, 0, 390, 844))
})

const ORIGIN = 'git:https://github.com/org/super-one.git'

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

function renderMenu(overrides: Partial<WorkspaceDeviceMenuProps> = {}) {
  const props: WorkspaceDeviceMenuProps = {
    anchor: { x: 120, y: 60, width: 150, height: 20 },
    onDismiss: jest.fn(),
    buckets,
    currentEnvironmentId: 'env-local',
    currentProject: localProject,
    ...overrides,
  }
  return render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
      <MobileThemeProvider colorScheme="dark" locale="en">
        <WorkspaceDeviceMenu {...props} />
      </MobileThemeProvider>
    </SafeAreaProvider>,
  )
}

const option = (label: string) => screen.getByRole('radio', { name: label })

describe('WorkspaceDeviceMenu', () => {
  it('marks the current device, warns on upgrade, offers Clone Here and disables offline devices', async () => {
    await renderMenu()
    expect(screen.getByText('Switch Working Device')).toBeTruthy()
    expect(option('Mac Studio').props.accessibilityState).toMatchObject({ checked: true })
    expect(screen.getByText('Needs upgrade')).toBeTruthy()
    expect(screen.getByText('Clone Here')).toBeTruthy()
    expect(option('Offline Node').props.accessibilityState).toMatchObject({ disabled: true })
  })

  it('switches to a matching checkout, or clones the repo where there is none', async () => {
    const onDismiss = jest.fn()
    const onSelectEnvironmentCheckout = jest.fn<(bucket: MobileEnvironmentBucket, matched: MobileEnvironmentProject) => Promise<void>>(async () => {})
    const onCloneToEnvironment = jest.fn<(bucket: MobileEnvironmentBucket, originUrl: string) => Promise<void>>(async () => {})
    await renderMenu({ onDismiss, onSelectEnvironmentCheckout, onCloneToEnvironment })

    await act(async () => { fireEvent.press(option('Linux Node')) })
    await waitFor(() => expect(onSelectEnvironmentCheckout).toHaveBeenCalledWith(buckets[1], remoteProject))
    expect(onDismiss).toHaveBeenCalledTimes(1)

    await act(async () => { fireEvent.press(option('Fresh Node')) })
    await waitFor(() => expect(onCloneToEnvironment).toHaveBeenCalledWith(buckets[3], 'https://github.com/org/super-one.git'))
    expect(onDismiss).toHaveBeenCalledTimes(2)
  })

  it('keeps the menu open with the error when a clone fails', async () => {
    const onDismiss = jest.fn()
    const onCloneToEnvironment = jest.fn<(bucket: MobileEnvironmentBucket, originUrl: string) => Promise<void>>(async () => { throw new Error('Clone timed out') })
    await renderMenu({ onDismiss, onCloneToEnvironment })
    await act(async () => { fireEvent.press(option('Fresh Node')) })
    await waitFor(() => expect(screen.getByTestId('workspace-device-menu-error')).toHaveTextContent('Clone timed out'))
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('opens the device\'s project list when the current project cannot follow it there', async () => {
    const onDismiss = jest.fn()
    const onBrowseEnvironmentProjects = jest.fn<(bucket: MobileEnvironmentBucket) => void>()
    await renderMenu({ currentProject: null, onDismiss, onBrowseEnvironmentProjects })
    await act(async () => { fireEvent.press(option('Linux Node')) })
    expect(onBrowseEnvironmentProjects).toHaveBeenCalledWith(buckets[1])
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
