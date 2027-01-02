import { beforeEach, expect, jest, test } from '@jest/globals'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native'
import type { RelayClient } from '@superone/relay-client'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import { renderWithTheme } from '../test-render'
import type * as menuHost from '../ui/menu-host'
import { WorkspaceSidebar, type WorkspaceSidebarProps } from './workspace-sidebar'
import type { SessionListRow } from '../session-list-state'
import { WorkspaceListCache } from '../workspace-list-cache'
import { resolveTestProject } from '../project-rpc.test-fixtures'

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}))
jest.mock('../ui/menu-host', () => {
  const actual = jest.requireActual<typeof menuHost>('../ui/menu-host')
  return {
    ...actual,
    useMenuHost: () => ({
      ...actual.useMenuHost(),
      measure: (_ref: unknown, done: (rect: { x: number; y: number; width: number; height: number }) => void) => done({ x: 16, y: 80, width: 140, height: 34 }),
    }),
  }
})

const seed: SessionListRow[] = [{ sessionId: 's1', title: 'Fix the drawer' }]
const noop = () => {}
const confirmed = () => Promise.resolve(true)
let cache = new WorkspaceListCache()
beforeEach(() => { cache = new WorkspaceListCache() })

const sidebar = (overrides: Partial<WorkspaceSidebarProps> = {}) => (
  <WorkspaceSidebar
    client={null}
    cache={cache}
    projects={[{ path: '/repo', name: 'repo' }, { path: '/other', name: 'other' }]}
    activeProject={{ path: '/repo', name: 'repo' }}
    activeSessionId="s1"
    sessions={seed}
    listRevision={0}
    onNewSession={noop}
    onOpenSession={noop}
    onPinSession={confirmed}
    onSettleSession={confirmed}
    onDeleteSession={confirmed}
    onSearch={noop}
    onAddProject={noop}
    deviceName="Studio"
    deviceStatus="connectedLan"
    onDisconnect={noop}
    onOpenSettings={noop}
    {...overrides}
  />
)

test('lists every project, not just the one the session is in', async () => {
  await renderWithTheme(sidebar())
  expect(screen.getByText('repo')).toBeTruthy()
  expect(screen.getByText('other')).toBeTruthy()
})

test('opens the active project and leaves the rest collapsed', async () => {
  await renderWithTheme(sidebar())
  expect(screen.getByText('Fix the drawer')).toBeTruthy()
})

test('carries the drawer’s search, add-project and device footer', async () => {
  const onDisconnect = jest.fn()
  const onOpenSettings = jest.fn()
  await renderWithTheme(sidebar({ onDisconnect, onOpenSettings }))
  expect(screen.getByText('Search')).toBeTruthy()
  expect(screen.getByLabelText('Add Project')).toBeTruthy()
  expect(screen.getByLabelText('New Session')).toBeTruthy()
  expect(screen.getByText('Studio')).toBeTruthy()
  expect(screen.getByText('Connected')).toBeTruthy()

  await act(async () => { fireEvent.press(screen.getByLabelText('Disconnect')) })
  expect(onDisconnect).toHaveBeenCalledTimes(1)

  await act(async () => { fireEvent.press(screen.getByLabelText('Settings')) })
  expect(onOpenSettings).toHaveBeenCalledTimes(1)
})

test('puts search and new session above the settings footer', async () => {
  await renderWithTheme(sidebar())
  const tree = JSON.stringify(screen.toJSON())
  expect(tree.indexOf('workspace-session-actions')).toBeLessThan(tree.indexOf('sidebar-device-footer'))
  expect(tree.indexOf('"Search"')).toBeLessThan(tree.indexOf('Settings'))
})

test('keeps new session available in the desktop workspace while a linked CLI session is active', async () => {
  const onNewSession = jest.fn<WorkspaceSidebarProps['onNewSession']>()
  await renderWithTheme(sidebar({ activeProject: null, activeSessionId: null, sessions: [], onNewSession }))
  await act(async () => { fireEvent.press(screen.getByLabelText('New Session')) })
  expect(onNewSession).toHaveBeenCalledWith({ path: '/repo', name: 'repo' })
})

test('has no new-session target when the workspace has no projects', async () => {
  await renderWithTheme(sidebar({ projects: [], activeProject: null, activeSessionId: null, sessions: [] }))
  expect(screen.queryByLabelText('New Session')).toBeNull()
  expect(screen.getByLabelText('Add Project')).toBeTruthy()
})

test('shows the mesh over the list and the connected device with its status in the footer', async () => {
  await renderWithTheme(sidebar({
    mesh: {
      name: 'Team Mesh',
      meshes: [{ meshId: 'm1', label: 'Team Mesh', status: 'connectedLan', current: true }],
      onSelect: () => {},
    },
    deviceStatus: 'connecting',
    reconnect: { attempting: true, waiting: false, delayMs: 500, nextAtMs: null },
  }))
  expect(within(screen.getByTestId('sidebar-mesh-bar')).getByText('Team Mesh')).toBeTruthy()
  // One mesh has nothing to switch to.
  expect(screen.queryByLabelText('Team Mesh, Switch Mesh')).toBeNull()
  expect(within(screen.getByTestId('sidebar-device-footer')).getByText('Studio')).toBeTruthy()
  expect(screen.getByText('Reconnecting…')).toBeTruthy()
  expect(screen.getByLabelText('Disconnect')).toBeTruthy()
  expect(screen.getByLabelText('Settings')).toBeTruthy()
  expect(screen.getByText('Fix the drawer')).toBeTruthy()
  expect(screen.queryByText(/not connected/i)).toBeNull()
})

test('switches mesh from the name at the top', async () => {
  const onSelect = jest.fn()
  await renderWithTheme(sidebar({
    mesh: {
      name: 'Home',
      meshes: [
        { meshId: 'm1', label: 'Home', status: 'connectedLan', current: true },
        { meshId: 'm2', label: 'Office', status: 'onlineCloud', current: false },
      ],
      onSelect,
    },
  }))
  await act(async () => { fireEvent.press(screen.getByLabelText('Home, Switch Mesh')) })
  await act(async () => { fireEvent.press(screen.getByText('Office')) })
  expect(onSelect).toHaveBeenCalledWith('m2')
})

const host = () => {
  const request = jest.fn(async (method: string) => {
    if (method === 'sessionList.pinned') return { sessions: [{ sessionId: 'p1', title: 'Pinned one', projectPath: '/repo', projectName: 'repo', isPinned: true }] }
    if (method === 'sessionList.settled') return { sessions: [], totalCount: 0 }
    return { sessions: seed, totalCount: seed.length }
  })
  const calls = (type: string) => request.mock.calls.filter(([method]) => method === type).length
  return { client: { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient, calls }
}
const remountable = (mounted: boolean, overrides: Partial<WorkspaceSidebarProps>) => <>{mounted ? sidebar(overrides) : null}</>

test('a remount keeps the Pinned section without asking for it again', async () => {
  const { client, calls } = host()
  const { rerender } = await renderWithTheme(remountable(true, { client }))
  await waitFor(() => expect(screen.getByText('Pinned one')).toBeTruthy())
  expect(calls('sessionList.pinned')).toBe(1)
  await rerender(remountable(false, { client }))

  await rerender(remountable(true, { client }))
  expect(screen.getByText('Pinned one')).toBeTruthy()
  await act(async () => {})
  expect(calls('sessionList.pinned')).toBe(1)
  expect(calls('sessionList.page')).toBe(1)
})

test('a change in any project re-reads the Pinned section, which spans them all', async () => {
  const { client, calls } = host()
  const { rerender } = await renderWithTheme(remountable(true, { client }))
  await waitFor(() => expect(calls('sessionList.pinned')).toBe(1))

  cache.invalidate('/other')
  await rerender(remountable(true, { client, listRevision: 1 }))
  await waitFor(() => expect(calls('sessionList.pinned')).toBe(2))
  expect(calls('sessionList.page')).toBe(1)
})

test('folds pinned sessions behind the pin icon and keeps that fold across a remount', async () => {
  const { client } = host()
  const { rerender } = await renderWithTheme(remountable(true, { client }))
  await waitFor(() => expect(screen.getByText('Pinned one')).toBeTruthy())
  expect(screen.getByTestId('workspace-section-icon-pinned')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Pinned', expanded: true })).toBeTruthy()
  await act(async () => { fireEvent.press(screen.getByTestId('workspace-section-pinned')) })
  expect(screen.getByRole('button', { name: 'Pinned, 1', expanded: false })).toBeTruthy()
  expect(screen.getByTestId('workspace-section-count-pinned')).toBeTruthy()
  expect(screen.getByTestId('workspace-pinned-panel', { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(true)
  expect(screen.getByText('Pinned one', { includeHiddenElements: true })).toBeTruthy()

  await rerender(remountable(false, { client }))
  await rerender(remountable(true, { client }))
  expect(screen.getByRole('button', { name: 'Pinned, 1', expanded: false })).toBeTruthy()
})

test('a remount keeps a folded Drafts group', async () => {
  const draft = {
    id: 'draft-1', title: 'Parked note', text: 'Parked note', docJson: null, projectPath: '/repo',
    attachments: [], harness: 'codex' as const, model: null, permissionMode: null, settings: {},
    originSessionId: null, createdAt: '2026-09-12T00:00:00Z', updatedAt: '2026-09-12T00:00:00Z',
  }
  const drafts = { drafts: [draft], onOpenDraft: () => {}, onDeleteDraft: () => {} }
  const { rerender } = await renderWithTheme(remountable(true, drafts))
  expect(screen.getByTestId('workspace-section-icon-drafts')).toBeTruthy()
  await act(async () => { fireEvent.press(screen.getByTestId('workspace-section-drafts')) })
  expect(cache.draftsCollapsed).toBe(true)
  await rerender(remountable(false, drafts))
  await rerender(remountable(true, drafts))
  expect(screen.getByRole('button', { name: 'Drafts, 1', expanded: false })).toBeTruthy()
})

test('a remount keeps the projects the user had expanded', async () => {
  const { rerender } = await renderWithTheme(remountable(true, {}))
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'other' })) })
  expect(screen.getByRole('button', { name: 'other', expanded: true })).toBeTruthy()
  await rerender(remountable(false, {}))

  await rerender(remountable(true, {}))
  expect(screen.getByRole('button', { name: 'other', expanded: true })).toBeTruthy()
})

test('groups projects by environment in multi-device mode and enters focus on long-press', async () => {
  const environments: MobileEnvironmentBucket[] = [
    {
      connectionId: 'local',
      environmentId: 'env-local',
      label: 'Mac Studio',
      kind: 'local',
      connection: 'connected',
      activePath: null,
      isLocalHost: true,
      projectsStatus: 'ready',
      projects: [{ key: '/repo', environmentId: 'env-local', connectionId: 'local', isLocalHost: true, project: { path: '/repo', name: 'repo' } }],
    },
    {
      connectionId: 'node-1',
      environmentId: 'env-remote',
      label: 'Linux Box',
      kind: 'cli-node',
      connection: 'connected',
      activePath: 'lan',
      isLocalHost: false,
      projectsStatus: 'ready',
      projects: [{ key: 'remote:node-1:/srv/api', environmentId: 'env-remote', connectionId: 'node-1', isLocalHost: false, project: { path: '/srv/api', name: 'api' } }],
    },
    {
      connectionId: 'node-2',
      environmentId: 'env-offline',
      label: 'GPU Server',
      kind: 'cli-node',
      connection: 'offline',
      activePath: null,
      isLocalHost: false,
      projectsStatus: 'idle',
      projects: [],
    },
  ]

  const onAddProjectForEnvironment = jest.fn()
  await renderWithTheme(sidebar({ environments, onAddProjectForEnvironment }))
  expect(screen.getByTestId('workspace-multi-device-list')).toBeTruthy()
  expect(screen.getByText('Mac Studio')).toBeTruthy()
  expect(screen.getByText('Linux Box')).toBeTruthy()
  expect(screen.getByTestId('offline-environments-section')).toBeTruthy()
  expect(screen.queryByTestId('sidebar-device-summary')).toBeNull()
  expect(screen.queryByLabelText('Search Environment')).toBeNull()

  // Add project moved off the heading into its swipe actions.
  expect(screen.queryByLabelText('Add Project')).toBeNull()
  await act(async () => {
    fireEvent(screen.getByTestId('environment-header-env-remote'), 'accessibilityAction', { nativeEvent: { actionName: 'add-project' } })
  })
  expect(onAddProjectForEnvironment).toHaveBeenCalledWith('env-remote')

  await act(async () => { fireEvent(screen.getByTestId('environment-header-env-remote'), 'longPress') })
  expect(screen.getByTestId('sidebar-focus-bar')).toBeTruthy()
  expect(screen.getByText('api')).toBeTruthy()

  await act(async () => { fireEvent.press(screen.getByTestId('sidebar-focus-back')) })
  expect(screen.queryByTestId('sidebar-focus-bar')).toBeNull()
  expect(screen.getByTestId('workspace-multi-device-list')).toBeTruthy()
})

test('auto-expands and seeds an active remote project without double-prefixing its key', async () => {
  const environments: MobileEnvironmentBucket[] = [
    {
      connectionId: 'local',
      environmentId: 'env-local',
      label: 'Mac Studio',
      kind: 'local',
      connection: 'connected',
      activePath: null,
      isLocalHost: true,
      projectsStatus: 'ready',
      projects: [{ key: '/repo', environmentId: 'env-local', connectionId: 'local', isLocalHost: true, project: { path: '/repo', name: 'repo' } }],
    },
    {
      connectionId: 'node-1',
      environmentId: 'env-remote',
      label: 'Linux Box',
      kind: 'cli-node',
      connection: 'connected',
      activePath: 'lan',
      isLocalHost: false,
      projectsStatus: 'ready',
      projects: [{ key: 'remote:node-1:/srv/api', environmentId: 'env-remote', connectionId: 'node-1', isLocalHost: false, project: { path: '/srv/api', name: 'api' } }],
    },
  ]
  const remoteSeed: SessionListRow[] = [{ sessionId: 'rs-1', title: 'Remote active session' }]

  await renderWithTheme(sidebar({
    environments,
    activeEnvironmentId: 'env-remote',
    activeProject: { path: 'remote:node-1:/srv/api', name: 'api' },
    activeSessionId: 'rs-1',
    sessions: remoteSeed,
  }))

  expect(screen.getByRole('button', { name: 'api', expanded: true })).toBeTruthy()
  expect(screen.getByText('Remote active session')).toBeTruthy()
})

test('fetches remote pinned sessions when environments arrive after local pinned already loaded', async () => {
  const request = jest.fn(async (method: string, _payload?: unknown, options?: { environmentId?: string }) => {
    if (method === 'sessionList.pinned') return { sessions: [{ sessionId: 'p-local', title: 'Pinned local', projectPath: '/repo', projectName: 'repo', isPinned: true }] }
    if (method === 'session.listPinned' && options?.environmentId === 'env-remote') {
      return [{ sessionId: 'p-remote', title: 'Pinned remote', projectPath: '/srv/api', projectName: 'api', isPinned: true }]
    }
    if (method === 'sessionList.settled' || method === 'session.listSettled') return { sessions: [], totalCount: 0 }
    if (method === 'project.list') return [{ projectId: 'proj-remote', path: '/srv/api', name: 'api' }]
    if (method === 'session.list') return []
    return { sessions: seed, totalCount: seed.length }
  })
  const client = { environmentId: 'env-local', rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient

  const { rerender } = await renderWithTheme(sidebar({ client, environments: [] }))
  await waitFor(() => expect(screen.getByText('Pinned local')).toBeTruthy())
  expect(request.mock.calls.filter(([m]) => m === 'sessionList.pinned')).toHaveLength(1)

  const environments: MobileEnvironmentBucket[] = [
    {
      connectionId: 'local',
      environmentId: 'env-local',
      label: 'Mac Studio',
      kind: 'local',
      connection: 'connected',
      activePath: null,
      isLocalHost: true,
      projectsStatus: 'ready',
      projects: [{ key: '/repo', environmentId: 'env-local', connectionId: 'local', isLocalHost: true, project: { path: '/repo', name: 'repo' } }],
    },
    {
      connectionId: 'node-1',
      environmentId: 'env-remote',
      label: 'Linux Box',
      kind: 'cli-node',
      connection: 'connected',
      activePath: 'lan',
      isLocalHost: false,
      projectsStatus: 'ready',
      projects: [{ key: 'remote:node-1:/srv/api', environmentId: 'env-remote', connectionId: 'node-1', isLocalHost: false, project: { path: '/srv/api', name: 'api' } }],
    },
  ]

  await rerender(sidebar({ client, environments }))
  await waitFor(() => expect(screen.getByText('Pinned remote')).toBeTruthy())
  expect(request.mock.calls.filter(([m]) => m === 'sessionList.pinned')).toHaveLength(1)
  expect(request.mock.calls.filter(([m]) => m === 'session.listPinned')).toHaveLength(1)
})

test('pinned session rows do not render projectName as a subtitle', async () => {
  const { client } = host()
  await renderWithTheme(sidebar({ client }))
  await waitFor(() => expect(screen.getByText('Pinned one')).toBeTruthy())
  const pinnedPanel = within(screen.getByTestId('workspace-pinned-panel'))
  expect(pinnedPanel.getByText('Pinned one')).toBeTruthy()
  expect(pinnedPanel.queryByText('repo')).toBeNull()
})

test('device project lists share the room the drawer has left and reopen at that size', async () => {
  const device = (id: string, label: string, isLocalHost: boolean): MobileEnvironmentBucket => ({
    connectionId: isLocalHost ? 'local' : id,
    environmentId: id,
    label,
    kind: isLocalHost ? 'local' : 'cli-node',
    connection: 'connected',
    activePath: isLocalHost ? null : 'lan',
    isLocalHost,
    projectsStatus: 'ready',
    projects: [{
      key: isLocalHost ? '/repo' : `remote:${id}:/srv/api`,
      environmentId: id,
      connectionId: isLocalHost ? 'local' : id,
      isLocalHost,
      project: isLocalHost ? { path: '/repo', name: 'repo' } : { path: '/srv/api', name: 'api' },
    }],
  })
  const environments = [device('env-local', 'Mac Studio', true), device('env-remote', 'Linux Box', false)]
  const layout = (rect: { y?: number; height: number }) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 280, ...rect } }, persist() {} })
  const heightOf = (id: string) => screen.getByTestId(`environment-projects-${id}`).props.style.height

  const view = await renderWithTheme(remountable(true, { environments }))
  await act(async () => { fireEvent(screen.getByTestId('workspace-list-scroll'), 'layout', layout({ height: 600 })) })
  await act(async () => { fireEvent(screen.getByTestId('workspace-multi-device-list'), 'layout', layout({ y: 8, height: 400 })) })
  await act(async () => { fireEvent(screen.getByTestId('workspace-offline-devices'), 'layout', layout({ height: 40 })) })
  await act(async () => { fireEvent(screen.getByTestId('environment-project-rows-env-local'), 'layout', layout({ height: 80 })) })
  await act(async () => { fireEvent(screen.getByTestId('environment-project-rows-env-remote'), 'layout', layout({ height: 900 })) })

  // 600 - 8 above - 40 offline - 16 padding - two 44pt headings leaves 448. The short device keeps 80.
  expect(heightOf('env-local')).toBe(80)
  expect(heightOf('env-remote')).toBe(368)
  expect(screen.getByTestId('environment-projects-env-remote').props.scrollEnabled).toBe(true)

  // Folding the short device hands its rows' room to the long one.
  await act(async () => { fireEvent.press(screen.getByTestId('environment-header-env-local')) })
  expect(heightOf('env-remote')).toBe(448)

  await view.rerender(remountable(false, { environments }))
  await view.rerender(remountable(true, { environments }))
  expect(heightOf('env-remote')).toBe(448)
})
