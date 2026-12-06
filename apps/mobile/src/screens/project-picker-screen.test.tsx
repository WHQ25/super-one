import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent } from '@testing-library/react-native'
import type { MobileEnvironmentBucket, MobileEnvironmentProject } from '../multi-device-state'
import { renderWithTheme } from '../test-render'
import { ProjectPickerScreen } from './project-picker-screen'

function makeEnvProject(envId: string, connId: string, path: string, name: string): MobileEnvironmentProject {
  const isLocalHost = connId === 'local'
  return {
    key: isLocalHost ? path : `remote:${connId}:${path}`,
    environmentId: envId,
    connectionId: connId,
    isLocalHost,
    project: { path, name },
  }
}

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
    projects: [makeEnvProject('env-local', 'local', '/w/local-app', 'local-app')],
  },
  {
    environmentId: 'env-linux',
    connectionId: 'conn-linux',
    label: 'Linux Node',
    kind: 'cli-node',
    connection: 'connected',
    activePath: 'lan',
    isLocalHost: false,
    projectsStatus: 'ready',
    projects: [makeEnvProject('env-linux', 'conn-linux', '/srv/remote-api', 'remote-api')],
  },
  {
    environmentId: 'env-off',
    connectionId: 'conn-off',
    label: 'Sleeping Laptop',
    kind: 'remote-desktop',
    connection: 'offline',
    activePath: null,
    isLocalHost: false,
    projectsStatus: 'idle',
    projects: [],
  },
]

describe('ProjectPickerScreen', () => {
  it('renders flat single-device list when buckets are omitted', async () => {
    const onSelect = jest.fn()
    const view = await renderWithTheme(
      <ProjectPickerScreen
        projects={[{ path: '/w/app', name: 'my-app' }]}
        activePath="/w/app"
        onSelect={onSelect}
      />,
    )

    expect(view.queryByTestId('project-picker-device-chips')).toBeNull()
    await fireEvent.press(view.getByText('my-app'))
    expect(onSelect).toHaveBeenCalledWith({ path: '/w/app', name: 'my-app' })
  })

  it('lists only the chosen device\'s projects, with no device chips or heading, and emits environment selection', async () => {
    const onSelectEnvironmentProject = jest.fn()
    const view = await renderWithTheme(
      <ProjectPickerScreen
        projects={[]}
        buckets={buckets}
        environmentId="env-linux"
        activeEnvironmentId="env-local"
        activeProjectKey="/w/local-app"
        onSelect={jest.fn()}
        onSelectEnvironmentProject={onSelectEnvironmentProject}
      />,
    )

    expect(view.queryByTestId('project-picker-device-chips')).toBeNull()
    expect(view.queryByTestId('project-picker-section-env-local')).toBeNull()
    expect(view.getByTestId('project-picker-section-env-linux')).toBeTruthy()
    expect(view.queryByText('Linux Node')).toBeNull()

    await fireEvent.press(view.getByText('remote-api'))
    expect(onSelectEnvironmentProject).toHaveBeenCalledWith({
      project: { path: '/srv/remote-api', name: 'remote-api' },
      environmentId: 'env-linux',
      connectionId: 'conn-linux',
      key: 'remote:conn-linux:/srv/remote-api',
    })
  })

  it('defaults to the local device and says so when the chosen device is offline', async () => {
    const local = await renderWithTheme(
      <ProjectPickerScreen projects={[]} buckets={buckets} onSelect={jest.fn()} />,
    )
    expect(local.getByText('local-app')).toBeTruthy()
    expect(local.queryByText('remote-api')).toBeNull()
    local.unmount()

    const offline = await renderWithTheme(
      <ProjectPickerScreen projects={[]} buckets={buckets} environmentId="env-off" onSelect={jest.fn()} />,
    )
    expect(offline.getByTestId('project-picker-offline-env-off')).toBeTruthy()
  })
})
