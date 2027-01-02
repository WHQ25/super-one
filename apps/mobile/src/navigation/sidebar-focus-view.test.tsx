import { beforeEach, expect, jest, test } from '@jest/globals'
import { StyleSheet } from 'react-native'
import { act, fireEvent, screen, within } from '@testing-library/react-native'
import type { RelayClient } from '@superone/relay-client'
import type { DraftListEntry } from '@superone/shared/environment/draft-rpc'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import { renderWithTheme } from '../test-render'
import type * as menuHost from '../ui/menu-host'
import { WorkspaceListCache } from '../workspace-list-cache'
import { SidebarFocusView, type SidebarFocusViewProps } from './sidebar-focus-view'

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

const noop = () => {}
const confirmed = () => Promise.resolve(true)
let cache = new WorkspaceListCache()
beforeEach(() => { cache = new WorkspaceListCache() })

const localBucket: MobileEnvironmentBucket = {
  connectionId: 'local',
  environmentId: 'env-local',
  label: 'Mac Studio',
  kind: 'local',
  connection: 'connected',
  activePath: null,
  isLocalHost: true,
  projectsStatus: 'ready',
  projects: [
    {
      key: '/work/app',
      environmentId: 'env-local',
      connectionId: 'local',
      isLocalHost: true,
      project: { path: '/work/app', name: 'app', repoIdentity: 'git:git@github.com:org/app.git' },
    },
  ],
}

const remoteBucket: MobileEnvironmentBucket = {
  connectionId: 'node-1',
  environmentId: 'env-remote',
  label: 'Linux Box',
  kind: 'cli-node',
  connection: 'connected',
  activePath: 'lan',
  isLocalHost: false,
  projectsStatus: 'ready',
  projects: [
    {
      key: 'remote:node-1:/srv/app',
      environmentId: 'env-remote',
      connectionId: 'node-1',
      isLocalHost: false,
      project: { path: '/srv/app', name: 'app', repoIdentity: 'git:https://github.com/org/app.git' },
    },
  ],
}

const offlineBucket: MobileEnvironmentBucket = {
  connectionId: 'node-2',
  environmentId: 'env-offline',
  label: 'GPU Server',
  kind: 'cli-node',
  connection: 'offline',
  activePath: null,
  isLocalHost: false,
  projectsStatus: 'idle',
  projects: [],
}

const sampleDraft: DraftListEntry = {
  id: 'd1',
  title: 'Draft note',
  text: 'Draft note',
  docJson: null,
  attachments: [],
  projectPath: '/work/app',
  harness: 'codex',
  model: null,
  permissionMode: null,
  settings: { environmentId: 'env-local' },
  originSessionId: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

function makeView(overrides: Partial<SidebarFocusViewProps> = {}) {
  return (
    <SidebarFocusView
      target={{ kind: 'environment', environmentId: 'env-local' }}
      environments={[localBucket, remoteBucket, offlineBucket]}
      projects={[{ path: '/work/app', name: 'app' }]}
      client={null}
      cache={cache}
      visible
      listRevision={0}
      activeSessionId={null}
      expandedPaths={new Set()}
      onToggleProject={noop}
      pinnedSessions={[
        { sessionId: 'p1', title: 'Pinned local', projectPath: '/work/app', projectName: 'app', isPinned: true },
        { sessionId: 'p2', title: 'Pinned remote', projectPath: 'remote:node-1:/srv/app', projectName: 'app', isPinned: true },
      ]}
      drafts={[sampleDraft]}
      onOpenDraft={noop}
      onDeleteDraft={noop}
      onFocusChange={noop}
      onOpenSession={noop}
      onNewSession={noop}
      onPinSession={confirmed}
      onSettleSession={confirmed}
      onDeleteSession={confirmed}
      onSearchEnvironment={noop}
      onSearchProject={noop}
      {...overrides}
    />
  )
}

test('environment focus renders flat project list with pinned and drafts starting collapsed', async () => {
  await renderWithTheme(makeView())

  expect(screen.getByText('Mac Studio')).toBeTruthy()
  expect(screen.getByTestId('focus-environment-projects')).toBeTruthy()
  expect(screen.getByText('app')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Pinned, 1', expanded: false })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Drafts, 1', expanded: false })).toBeTruthy()
  expect(screen.getByLabelText('Search Environment')).toBeTruthy()
  expect(screen.getByLabelText('New Session')).toBeTruthy()
})

test('the environment switcher leaves out offline hosts but keeps the focused one', async () => {
  const view = await renderWithTheme(makeView())
  await act(async () => { fireEvent.press(screen.getByTestId('sidebar-focus-title')) })
  expect(screen.getByText('Linux Box')).toBeTruthy()
  expect(screen.queryByText('GPU Server')).toBeNull()
  await view.unmount()

  await renderWithTheme(makeView({ target: { kind: 'environment', environmentId: 'env-offline' } }))
  await act(async () => { fireEvent.press(screen.getByTestId('sidebar-focus-title')) })
  expect(screen.getByText('Linux Box')).toBeTruthy()
  expect(screen.getAllByText('GPU Server').length).toBeGreaterThan(0)
})

test('project focus aggregates matching repo checkouts across environments with group headers', async () => {
  cache.store('/work/app', { rows: [{ sessionId: 's-local', title: 'Local thread' }], total: 1, revision: 0 })
  cache.store('remote:node-1:/srv/app', { rows: [{ sessionId: 's-remote', title: 'Remote thread' }], total: 1, revision: 0 })

  await renderWithTheme(makeView({
    target: { kind: 'project', folderPath: '/work/app', environmentId: 'env-local', projectKey: '/work/app' },
  }))

  expect(screen.getByTestId('focus-env-group-env-local')).toBeTruthy()
  expect(screen.getByTestId('focus-env-group-env-remote')).toBeTruthy()
  expect(screen.getByText('Local thread')).toBeTruthy()
  expect(screen.getByText('Remote thread')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Pinned, 2', expanded: false })).toBeTruthy()
})

const rows = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ sessionId: `${prefix}-${index}`, title: `${prefix} ${index}` }))
const listHeight = (group: string) => StyleSheet.flatten(within(screen.getByTestId(group)).getByTestId('active-session-list').props.style).height

test('project focus gives a long checkout the room a short one leaves', async () => {
  cache.store('/work/app', { rows: rows('local', 2), total: 2, revision: 0 })
  cache.store('remote:node-1:/srv/app', { rows: rows('remote', 30), total: 30, revision: 0 })

  await renderWithTheme(makeView({
    target: { kind: 'project', folderPath: '/work/app', environmentId: 'env-local', projectKey: '/work/app' },
  }))
  // Before the pane is laid out, every list keeps the shared cap.
  expect(listHeight('focus-env-group-env-remote')).toBe(256)

  await act(async () => {
    fireEvent(screen.getByTestId('focus-scroll'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 800 } } })
    fireEvent(screen.getByTestId('focus-project-groups'), 'layout', { nativeEvent: { layout: { x: 0, y: 8, width: 304, height: 400 } } })
  })
  // Two rows of 40 stay whole; the long list takes the pane under the two
  // host headings (38) and the checkout gaps (4), less the 16pt bottom padding.
  expect(listHeight('focus-env-group-env-local')).toBe(80)
  expect(listHeight('focus-env-group-env-remote')).toBe(800 - 8 - 16 - 38 * 2 - 4 * 2 - 80)

  // Folding the short host hands its list's room to the long one.
  await act(async () => { fireEvent.press(screen.getByTestId('focus-env-heading-env-local')) })
  await act(async () => {
    // The group has no layout handler of its own; the event reaches the wrapper that measures it.
    fireEvent(screen.getByTestId('focus-env-group-env-local'), 'layout', { nativeEvent: { layout: { x: 0, y: 8, width: 304, height: 44 } } })
  })
  expect(listHeight('focus-env-group-env-remote')).toBe(800 - 8 - 16 - 44 - 38 - 4)
})

test('project focus gathers every host\'s settled sessions under one Settled group', async () => {
  cache.store('/work/app', { rows: [{ sessionId: 's-local', title: 'Local thread' }], total: 1, revision: 0 })
  cache.store('remote:node-1:/srv/app', { rows: [{ sessionId: 's-remote', title: 'Remote thread' }], total: 1, revision: 0 })
  cache.storeSettled('/work/app', { rows: [{ sessionId: 'z-local', title: 'Done locally', isSettled: true }], total: 1, revision: 0 })
  cache.storeSettled('remote:node-1:/srv/app', {
    rows: [
      { sessionId: 'z-remote-1', title: 'Done remotely', isSettled: true },
      { sessionId: 'z-remote-2', title: 'Also done remotely', isSettled: true },
    ],
    total: 2,
    revision: 0,
  })

  await renderWithTheme(makeView({
    target: { kind: 'project', folderPath: '/work/app', environmentId: 'env-local', projectKey: '/work/app' },
  }))

  expect(screen.queryByTestId('settled-session-section')).toBeNull()
  const heading = screen.getByRole('button', { name: 'Settled, 3', expanded: false })
  expect(screen.queryByText('Done locally')).toBeNull()

  // Pinned below the scroller, as on the desktop, not at the end of its content.
  const view = screen.getByTestId('sidebar-focus-view')
  const section = screen.getByTestId('focus-settled-section')
  expect(view.children.at(-1)).toBe(section)

  await act(async () => { fireEvent.press(heading) })
  // Each host folds on its own heading, and starts folded with its count.
  const local = within(section).getByRole('button', { name: 'Mac Studio, 1', expanded: false })
  const remote = within(section).getByRole('button', { name: 'Linux Box, 2', expanded: false })
  expect(within(section).queryByText('Done locally')).toBeNull()
  expect(within(section).queryByText('Done remotely')).toBeNull()

  await act(async () => { fireEvent.press(remote) })
  expect(within(section).getByText('Done remotely')).toBeTruthy()
  expect(within(section).queryByText('Done locally')).toBeNull()
  expect(local).toBeTruthy()

  await act(async () => { fireEvent.press(within(section).getByRole('button', { name: 'Linux Box', expanded: true })) })
  expect(within(section).queryByText('Done remotely')).toBeNull()
  // The total survives while every host is folded.
  await act(async () => { fireEvent.press(within(section).getByRole('button', { name: 'Settled' })) })
  expect(screen.getByRole('button', { name: 'Settled, 3', expanded: false })).toBeTruthy()
})

test('project focus lists one host\'s settled rows without a host heading', async () => {
  cache.store('/work/app', { rows: [{ sessionId: 's-local', title: 'Local thread' }], total: 1, revision: 0 })
  cache.storeSettled('/work/app', { rows: [{ sessionId: 'z-local', title: 'Done locally', isSettled: true }], total: 1, revision: 0 })

  await renderWithTheme(makeView({
    target: { kind: 'project', folderPath: '/work/app', environmentId: 'env-local', projectKey: '/work/app' },
  }))

  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Settled, 1', expanded: false })) })
  const section = screen.getByTestId('focus-settled-section')
  expect(within(section).getByText('Done locally')).toBeTruthy()
  expect(within(section).queryByTestId('focus-env-heading-env-local')).toBeNull()
})

/** A one-finger drag from `startX` to `startX + dx`, as the responder system reports it. */
function touch(startX: number, dx: number, timeStamp: number) {
  const point = { touchActive: true, startPageX: startX, startPageY: 100, startTimeStamp: 0,
    previousPageX: startX, previousPageY: 100, previousTimeStamp: 0,
    currentPageX: startX + dx, currentPageY: 100, currentTimeStamp: timeStamp }
  return {
    nativeEvent: { touches: [{}], pageX: startX + dx, pageY: 100 },
    touchHistory: { numberActiveTouches: 1, indexOfSingleActiveTouch: 0, mostRecentTimeStamp: timeStamp, touchBank: [point] },
  }
}

type ResponderProps = Record<'onStartShouldSetResponderCapture' | 'onMoveShouldSetResponderCapture' | 'onMoveShouldSetResponder' | 'onResponderGrant' | 'onResponderRelease', (event: unknown) => boolean | void>

test('a rightward drag goes up a level: from the left edge over a row, anywhere in the bubble phase', async () => {
  const onFocusChange = jest.fn()
  await renderWithTheme(makeView({
    target: { kind: 'project', folderPath: '/work/app', environmentId: 'env-local', projectKey: '/work/app' },
    onFocusChange,
  }))
  const handlers = screen.getByTestId('sidebar-focus-view').props as ResponderProps

  // Mid-panel: rows answer first, so the capture phase leaves the drag to them.
  handlers.onStartShouldSetResponderCapture(touch(160, 0, 0))
  expect(handlers.onMoveShouldSetResponderCapture(touch(160, 40, 10))).toBe(false)
  // Nothing below claimed it (a blank stretch), so the bubble phase takes it.
  expect(handlers.onMoveShouldSetResponder(touch(160, 40, 10))).toBe(true)

  // From the left edge the capture phase takes it even over a row, and a long enough drag goes back.
  handlers.onStartShouldSetResponderCapture(touch(10, 0, 20))
  expect(handlers.onMoveShouldSetResponderCapture(touch(10, 40, 30))).toBe(true)
  handlers.onResponderGrant(touch(10, 40, 30))
  handlers.onResponderRelease(touch(10, 80, 40))
  expect(onFocusChange).toHaveBeenCalledWith({ kind: 'environment', environmentId: 'env-local' })

  // Leftward stays the drawer's.
  handlers.onStartShouldSetResponderCapture(touch(10, 0, 50))
  expect(handlers.onMoveShouldSetResponderCapture(touch(10, -40, 60))).toBe(false)
  expect(handlers.onMoveShouldSetResponder(touch(10, -40, 60))).toBe(false)
})

test('session focus omits pinned and drafts, lists child sessions, and offers pin action', async () => {
  cache.store('/work/app', {
    rows: [
      { sessionId: 'parent-1', title: 'Coordinator', isPinned: false },
      { sessionId: 'child-1', title: 'Worker alpha', parentSessionId: 'parent-1' },
    ],
    total: 2,
    revision: 0,
  })
  const onPinSession = jest.fn(() => Promise.resolve(true))

  await renderWithTheme(makeView({
    target: { kind: 'session', folderPath: '/work/app', sessionId: 'parent-1', environmentId: 'env-local', projectKey: '/work/app' },
    environments: [localBucket],
    onPinSession,
  }))

  expect(screen.getByText('Coordinator')).toBeTruthy()
  expect(screen.getByText('Worker alpha')).toBeTruthy()
  expect(screen.queryByTestId('focus-pinned-section')).toBeNull()
  expect(screen.queryByTestId('workspace-drafts')).toBeNull()

  await act(async () => { fireEvent.press(screen.getByLabelText('Pin Session')) })
  expect(onPinSession).toHaveBeenCalledTimes(1)
})

test('offline focused environment shows offline state with CloudOff and skips RPC calls', async () => {
  const rpc = jest.fn(async () => ({ sessions: [], totalCount: 0 }))
  const client = { rpc } as unknown as RelayClient

  await renderWithTheme(makeView({
    client,
    target: { kind: 'environment', environmentId: 'env-offline' },
  }))

  expect(screen.getByText('GPU Server')).toBeTruthy()
  expect(screen.getByTestId('environment-icon-offline')).toBeTruthy()
  expect(screen.getByTestId('focus-environment-offline')).toBeTruthy()
  expect(screen.getByText('Environment Offline')).toBeTruthy()
  expect(screen.queryByLabelText('Search Environment')).toBeNull()
  expect(rpc).not.toHaveBeenCalled()
})

test('missing focused device shows empty state and error device offers retry', async () => {
  const onRetryEnvironment = jest.fn<(environmentId: string) => void>()
  const { rerender } = await renderWithTheme(makeView({
    target: { kind: 'environment', environmentId: 'env-gone' },
  }))
  expect(screen.getByTestId('focus-environment-missing')).toBeTruthy()

  await rerender(makeView({
    environments: [{ ...remoteBucket, projectsStatus: 'error', projectsError: 'RPC failed', projects: [] }],
    target: { kind: 'environment', environmentId: 'env-remote' },
    onRetryEnvironment,
  }))
  expect(screen.getByTestId('focus-environment-error')).toBeTruthy()
  await act(async () => { fireEvent.press(screen.getByLabelText('Retry')) })
  expect(onRetryEnvironment).toHaveBeenCalledWith('env-remote')
})

test('focused pinned session rows do not render projectName as a subtitle', async () => {
  await renderWithTheme(makeView())
  await act(async () => { fireEvent.press(screen.getByTestId('workspace-section-pinned')) })
  const pinnedPanel = within(screen.getByTestId('focus-pinned-panel'))
  expect(pinnedPanel.getByText('Pinned local')).toBeTruthy()
  expect(pinnedPanel.queryByText('app')).toBeNull()
})
