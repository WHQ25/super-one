import { beforeAll, expect, jest, test } from '@jest/globals'
import { fireEvent, screen } from '@testing-library/react-native'
import { View } from 'react-native'
import { renderWithTheme } from '../test-render'
import { MobileHeader, mobileHeaderTitle, showsMobileHeader } from './mobile-header'

const noop = () => {}

beforeAll(() => {
  const measure = View.prototype.measureInWindow as jest.Mock<typeof View.prototype.measureInWindow>
  measure.mockImplementation((callback: (x: number, y: number, width: number, height: number) => void) => callback(60, 52, 160, 24))
})

function header(overrides: Partial<Parameters<typeof MobileHeader>[0]> = {}) {
  return <MobileHeader
    route="files"
    title="Files"
    subtitle="super-one"
    provider="claude"
    deviceStatus="connectedLan"
    onBack={noop}
    onSwitchSession={noop}
    onOpenTerminal={noop}
    onOpenFiles={noop}
    {...overrides}
  />
}

test('pair and session search draw their own top row', () => {
  expect(showsMobileHeader('pair')).toBe(false)
  expect(showsMobileHeader('session-search')).toBe(false)
  expect(showsMobileHeader('chat')).toBe(true)
  expect(showsMobileHeader('workspace-device')).toBe(true)
})

test('does not show connection status or project name on non-chat headers', async () => {
  await renderWithTheme(header({ deviceStatus: 'offline' }))

  expect(screen.getByText('Files')).toBeTruthy()
  expect(screen.queryByText('Offline')).toBeNull()
  expect(screen.queryByText('super-one')).toBeNull()
})

test.each(['offline', 'connecting', 'searchingLan', 'repairRequired', 'connectedLan'] as const)(
  'keeps local settings independent of the %s device status', async (deviceStatus) => {
    await renderWithTheme(header({
      route: 'settings',
      title: 'Settings',
      hasSession: true,
      deviceStatus,
      reconnect: { attempting: true, waiting: false, delayMs: 500, nextAtMs: null },
      git: { kind: 'branch', branch: 'main', dirtyFiles: 0 },
    }))

    expect(screen.getByText('Settings')).toBeTruthy()
    expect(screen.queryByText('super-one')).toBeNull()
    expect(screen.queryByText('main')).toBeNull()
    expect(screen.queryByText(/Offline|Reconnecting|Searching local network|Re-pair Required|Connected/)).toBeNull()
  },
)

test('renders working computer and worktree branch under session title without project name or connection status', async () => {
  await renderWithTheme(header({
    route: 'chat',
    title: 'Session',
    hasSession: true,
    deviceStatus: 'offline',
    environment: {
      label: 'Mac Studio',
      kind: 'local',
      connection: 'connected',
      activePath: null,
      isLocalHost: true,
      projectsStatus: 'ready',
    },
    git: { kind: 'worktreeBranch', branch: 'fix-relay' },
  }))

  expect(screen.getByText('Session')).toBeTruthy()
  expect(screen.queryByText('super-one')).toBeNull()
  expect(screen.queryByText('Offline')).toBeNull()
  expect(screen.getByTestId('session-meta-workspace-indicator-env-name')).toHaveTextContent('Mac Studio')
  expect(screen.getByTestId('session-meta-workspace-indicator-location')).toHaveTextContent('fix-relay')
})

test('hides workspace indicator under New session title when hasSession is false even with environment and git', async () => {
  await renderWithTheme(header({
    route: 'chat',
    title: 'New session',
    hasSession: false,
    git: { kind: 'branch', branch: 'main', dirtyFiles: 0 },
    multiHostVisible: true,
    environment: {
      label: 'Mac Mini',
      kind: 'remote-desktop',
      connection: 'connected',
      activePath: 'relay',
      isLocalHost: false,
      projectsStatus: 'ready',
    },
    onPressWorkspaceIndicator: jest.fn(),
  }))

  expect(screen.getByText('New session')).toBeTruthy()
  expect(screen.queryByTestId('session-meta-workspace-indicator')).toBeNull()
  expect(screen.queryByTestId('session-meta-workspace-indicator-env-name')).toBeNull()
  expect(screen.queryByText('Mac Mini')).toBeNull()
  expect(screen.queryByText('main')).toBeNull()
})

test('shows workspace indicator in chat header for active session and forwards measured anchor', async () => {
  const onPressWorkspaceIndicator = jest.fn()
  await renderWithTheme(header({
    route: 'chat',
    title: 'Active session',
    hasSession: true,
    git: { kind: 'branch', branch: 'main', dirtyFiles: 0 },
    multiHostVisible: true,
    environment: {
      label: 'Mac Mini',
      kind: 'remote-desktop',
      connection: 'connected',
      activePath: 'relay',
      isLocalHost: false,
      projectsStatus: 'ready',
    },
    onPressWorkspaceIndicator,
  }))

  expect(screen.getByTestId('session-meta-workspace-indicator-env-name')).toHaveTextContent('Mac Mini')
  await fireEvent.press(screen.getByTestId('session-meta-workspace-indicator'))
  expect(onPressWorkspaceIndicator).toHaveBeenCalledTimes(1)
  expect(onPressWorkspaceIndicator).toHaveBeenCalledWith(
    expect.objectContaining({ width: 160, height: 24 }),
  )
})

test('dots the workspace menu when sessions need attention', async () => {
  await renderWithTheme(header({
    route: 'chat',
    title: 'Session',
    hasSession: true,
    pendingCount: 2,
  }))

  expect(screen.getByTestId('workspace-pending-badge')).toBeTruthy()
  expect(screen.queryByText('2')).toBeNull()
  expect(screen.getByRole('button', { name: 'Open Workspace, Sessions Need Attention' })).toBeTruthy()
})

test('hides the workspace badge when nothing is waiting', async () => {
  await renderWithTheme(header({
    route: 'chat',
    title: 'Session',
    hasSession: true,
    pendingCount: 0,
  }))

  expect(screen.queryByTestId('workspace-pending-badge')).toBeNull()
  expect(screen.getByRole('button', { name: 'Open Workspace' })).toBeTruthy()
})

test('maps chat, terminal, and workspace-device route titles through translate', () => {
  const t = (source: string) => (source === 'New session' ? 'New Session' : source === 'Workspace' ? '工作区' : source)

  expect(mobileHeaderTitle('chat', 'super-one', 'New session', '', t)).toBe('New Session')
  expect(mobileHeaderTitle('chat', 'super-one', 'Fix the relay ACK', '', t)).toBe('Fix the relay ACK')
  expect(mobileHeaderTitle('terminal', 'super-one', 'New session', 'npm run dev', t)).toBe('npm run dev')
  expect(mobileHeaderTitle('workspace-device', 'super-one', 'New session', '', t)).toBe('工作区')
})

test('files puts search, upload and new folder in a trailing menu', async () => {
  await renderWithTheme(header({
    files: {
      kind: 'project',
      finderOpen: false,
      onToggleFinder: noop,
      onUploadFile: noop,
      onNewFolder: noop,
    },
  }))

  expect(screen.getByLabelText('File Actions')).toBeTruthy()
  expect(screen.queryByLabelText('Search Files')).toBeNull()
})

test('files replaces the menu with close while search is open', async () => {
  await renderWithTheme(header({
    files: {
      kind: 'project',
      finderOpen: true,
      onToggleFinder: () => {},
      onUploadFile: () => {},
      onNewFolder: () => {},
    },
  }))

  expect(screen.getByLabelText('Close Search')).toBeTruthy()
  expect(screen.queryByLabelText('File Actions')).toBeNull()
})

test('puts terminal tabs in a trailing menu instead of a tab row', async () => {
  await renderWithTheme(header({
    route: 'terminal',
    title: 'npm run dev',
    hasSession: true,
    git: { kind: 'branch', branch: 'main', dirtyFiles: 0 },
    terminal: {
      tabs: [
        { terminalId: 'a', title: 'npm run dev', status: 'running' },
        { terminalId: 'b', title: 'vim', status: 'running' },
      ],
      activeId: 'a',
      onSelect: noop,
      onCreate: noop,
      onClose: noop,
    },
  }))

  expect(screen.getByText('npm run dev')).toBeTruthy()
  expect(screen.getByLabelText('Terminal Actions')).toBeTruthy()
  expect(screen.queryByRole('tab')).toBeNull()
  expect(screen.queryByText('vim')).toBeNull()
  expect(screen.queryByText('super-one')).toBeNull()
  expect(screen.queryByText('main')).toBeNull()
})
