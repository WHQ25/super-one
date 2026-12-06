import { beforeAll, expect, jest, test } from '@jest/globals'
import { fireEvent, screen } from '@testing-library/react-native'
import { View } from 'react-native'
import { renderWithTheme } from '../test-render'
import { SessionMetaRow } from './session-meta-row'

const branch = 'refactor/unified-session-state-and-remote-control-architecture'

beforeAll(() => {
  const measure = View.prototype.measureInWindow as jest.Mock<typeof View.prototype.measureInWindow>
  measure.mockImplementation((callback: (x: number, y: number, width: number, height: number) => void) => callback(40, 64, 180, 24))
})

test('omits project name and connection status while rendering working computer and branch', async () => {
  await renderWithTheme(
    <SessionMetaRow
      deviceStatus="offline"
      reconnect={{ attempting: true, waiting: false, delayMs: 500, nextAtMs: null }}
      subtitle="super-one"
      git={{ kind: 'branch', branch: 'main', dirtyFiles: 0 }}
    />,
  )

  expect(screen.queryByText('super-one')).toBeNull()
  expect(screen.queryByText('Offline')).toBeNull()
  expect(screen.queryByText('Reconnecting…')).toBeNull()
  expect(screen.getByTestId('session-meta-workspace-indicator-env-name')).toHaveTextContent('This Device')
  expect(screen.getByTestId('session-meta-workspace-indicator-location')).toHaveTextContent('main')
})

test('keeps working computer visible and hides missing worktree label', async () => {
  await renderWithTheme(
    <SessionMetaRow
      subtitle="super-one"
      environment={{
        label: 'Mac Studio',
        kind: 'local',
        connection: 'connected',
        activePath: null,
        isLocalHost: true,
        projectsStatus: 'ready',
      }}
      git={{ kind: 'worktreeMissing' }}
    />,
  )

  expect(screen.queryByText('super-one')).toBeNull()
  expect(screen.getByTestId('session-meta-workspace-indicator-env-name')).toHaveTextContent('Mac Studio')
  expect(screen.queryByTestId('session-meta-workspace-indicator-location')).toBeNull()
  expect(screen.queryByText('Worktree Missing')).toBeNull()
})

test.each(['branch', 'worktreeBranch'] as const)('truncates long %s names on a single line', async (kind) => {
  await renderWithTheme(
    <SessionMetaRow
      subtitle="super-one"
      git={kind === 'branch' ? { kind, branch, dirtyFiles: 2 } : { kind, branch }}
    />,
  )

  const locText = screen.getByTestId('session-meta-workspace-indicator-location')
  expect(locText).toHaveTextContent(branch)
  expect(locText.props.numberOfLines).toBe(1)
  expect(locText.props.ellipsizeMode).toBe('tail')
})

test('measures anchor rect and passes it to onPressWorkspaceIndicator on tap', async () => {
  const onPressWorkspaceIndicator = jest.fn()
  await renderWithTheme(
    <SessionMetaRow
      subtitle="super-one"
      git={{ kind: 'branch', branch: 'feat/mesh', dirtyFiles: 1 }}
      multiHostVisible
      environment={{
        label: 'Linux Box',
        kind: 'cli-node',
        connection: 'connected',
        activePath: 'lan',
        isLocalHost: false,
        projectsStatus: 'ready',
      }}
      onPressWorkspaceIndicator={onPressWorkspaceIndicator}
    />,
  )

  expect(screen.queryByText('super-one')).toBeNull()
  expect(screen.getByTestId('session-meta-workspace-indicator-env-name')).toHaveTextContent('Linux Box')
  expect(screen.getByTestId('session-meta-workspace-indicator-location')).toHaveTextContent('feat/mesh')
  expect(screen.getByTestId('session-meta-workspace-indicator-dirty-dot')).toBeTruthy()
  expect(screen.getByTestId('session-meta-workspace-indicator-chevron')).toBeTruthy()

  await fireEvent.press(screen.getByTestId('session-meta-workspace-indicator'))
  expect(onPressWorkspaceIndicator).toHaveBeenCalledTimes(1)
  expect(onPressWorkspaceIndicator).toHaveBeenCalledWith(
    expect.objectContaining({ width: 180, height: 24 }),
  )
})
