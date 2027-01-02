import { beforeEach, expect, jest, test } from '@jest/globals'
import { act, fireEvent, screen, within } from '@testing-library/react-native'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import { renderWithTheme } from '../test-render'
import { WorkspaceListCache } from '../workspace-list-cache'
import { SessionActivityContext } from './use-session-activity'
import {
  OfflineEnvironmentsSection,
  WorkspaceEnvironmentSection,
  type WorkspaceEnvironmentSectionProps,
} from './workspace-environment-section'

const noop = () => {}
const confirmed = () => Promise.resolve(true)
let cache = new WorkspaceListCache()
beforeEach(() => { cache = new WorkspaceListCache() })

const liveBucket: MobileEnvironmentBucket = {
  connectionId: 'node-1',
  environmentId: 'env-1',
  label: 'Linux Box',
  kind: 'cli-node',
  connection: 'connected',
  activePath: 'lan',
  isLocalHost: false,
  projectsStatus: 'ready',
  projects: [
    {
      key: 'remote:node-1:/srv/app',
      environmentId: 'env-1',
      connectionId: 'node-1',
      isLocalHost: false,
      project: { path: '/srv/app', name: 'app' },
    },
    {
      key: 'remote:node-1:/srv/api',
      environmentId: 'env-1',
      connectionId: 'node-1',
      isLocalHost: false,
      project: { path: '/srv/api', name: 'api' },
    },
  ],
}

const offlineBucket: MobileEnvironmentBucket = {
  connectionId: 'node-2',
  environmentId: 'env-offline',
  label: 'GPU Box',
  kind: 'cli-node',
  connection: 'offline',
  activePath: null,
  isLocalHost: false,
  projectsStatus: 'idle',
  projects: [],
}

type Node = { props: Record<string, unknown>; parent: Node | null }

/** The swipe strip is hidden until revealed; VoiceOver's named actions reach the same handlers. */
function swipeActionsOf(element: Node) {
  let node: Node | null = element
  while (node && !node.props.onAccessibilityAction) node = node.parent
  if (!node) throw new Error('row has no swipe actions')
  const row = node
  return {
    names: (row.props.accessibilityActions as Array<{ name: string }>).map((action) => action.name).filter((name) => name !== 'activate'),
    run: (name: string) => act(async () => { fireEvent(row as never, 'accessibilityAction', { nativeEvent: { actionName: name } }) }),
  }
}

function makeSection(overrides: Partial<WorkspaceEnvironmentSectionProps> = {}) {
  return (
    <WorkspaceEnvironmentSection
      bucket={liveBucket}
      client={null}
      cache={cache}
      expanded
      onToggle={noop}
      expandedPaths={new Set()}
      onToggleProject={noop}
      activeSessionId={null}
      visible
      listRevision={0}
      listActionsFor={() => ({
        onOpenSession: noop,
        onPinSession: confirmed,
        onSettleSession: confirmed,
        onDeleteSession: confirmed,
      })}
      {...overrides}
    />
  )
}

test('live device header keeps an expand chevron and moves its actions behind a rightward swipe', async () => {
  const onToggle = jest.fn()
  const onAddProject = jest.fn()
  const onNewSession = jest.fn()
  const onSearch = jest.fn()
  const onSetMuted = jest.fn()
  const onFocusEnvironment = jest.fn()
  await renderWithTheme(makeSection({
    onToggle,
    onAddProject,
    onNewSession,
    onSearch,
    onSetMuted,
    onFocusEnvironment,
  }))

  expect(screen.getByText('Linux Box')).toBeTruthy()
  expect(screen.getByTestId('environment-icon-lan')).toBeTruthy()
  expect(screen.queryByTestId('environment-chevron-locked-env-1')).toBeNull()
  expect(screen.getByText('app')).toBeTruthy()
  expect(screen.getByText('api')).toBeTruthy()
  expect(screen.queryByLabelText('Search Environment')).toBeNull()
  expect(screen.queryByLabelText('New Session')).toBeNull()

  const header = screen.getByTestId('environment-header-env-1')
  const firstChild = header.children[0]
  expect(typeof firstChild === 'object' && firstChild !== null && 'props' in firstChild ? firstChild.props.testID : null).toBe('environment-icon-lan')

  await act(async () => { fireEvent.press(header) })
  expect(onToggle).toHaveBeenCalledTimes(1)

  await act(async () => { fireEvent(header, 'longPress') })
  expect(onFocusEnvironment).toHaveBeenCalledTimes(1)

  expect(screen.queryByLabelText('Add Project')).toBeNull()
  const swipe = swipeActionsOf(header as unknown as Node)
  expect(swipe.names).toEqual(['new-session', 'search', 'add-project', 'turn-off'])
  await swipe.run('new-session')
  expect(onNewSession).toHaveBeenCalledTimes(1)
  await swipe.run('search')
  expect(onSearch).toHaveBeenCalledTimes(1)
  await swipe.run('add-project')
  expect(onAddProject).toHaveBeenCalledTimes(1)
  await swipe.run('turn-off')
  expect(onSetMuted).toHaveBeenCalledWith(true)
})

test('the local host cannot be turned off from the phone', async () => {
  await renderWithTheme(makeSection({
    bucket: { ...liveBucket, isLocalHost: true, kind: 'local', connectionId: 'local' },
    onAddProject: noop,
    onNewSession: noop,
    onSearch: noop,
    onSetMuted: noop,
  }))
  expect(swipeActionsOf(screen.getByTestId('environment-header-env-1') as unknown as Node).names)
    .toEqual(['new-session', 'search', 'add-project'])
})

test('pierces input-attention project rows and shows a red icon corner dot when collapsed', async () => {
  const inputPathSet = new Set(['remote:node-1:/srv/app'])
  await renderWithTheme(makeSection({ expanded: false, inputPathSet }))

  const header = screen.getByTestId('environment-header-env-1')
  expect(within(header).getByTestId('sidebar-attention-dot')).toBeTruthy()
  expect(screen.queryByTestId('environment-attention-env-1')).toBeNull()
  expect(screen.getByTestId('environment-pierced-env-1')).toBeTruthy()
  expect(screen.getByText('app')).toBeTruthy()
  expect(screen.queryByText('api')).toBeNull()
})

test('shows a green corner dot on a collapsed environment for running work without piercing projects', async () => {
  const { rerender } = await renderWithTheme(
    <SessionActivityContext.Provider value={{
      run: {
        sessionId: 'run',
        projectPath: 'remote:node-1:/srv/app',
        status: 'streaming',
        provider: 'claude',
        pendingCount: 0,
        pendingReason: { en: null, zh: null },
      },
    }}>
      {makeSection({ expanded: false })}
    </SessionActivityContext.Provider>,
  )
  const header = screen.getByTestId('environment-header-env-1')
  expect(within(header).getByTestId('sidebar-running-dot')).toBeTruthy()
  expect(within(header).queryByTestId('sidebar-attention-dot')).toBeNull()
  expect(screen.queryByTestId('environment-pierced-env-1')).toBeNull()
  expect(screen.queryByText('app')).toBeNull()

  await rerender(
    <SessionActivityContext.Provider value={{
      run: {
        sessionId: 'run',
        projectPath: 'remote:node-1:/srv/app',
        status: 'streaming',
        provider: 'claude',
        pendingCount: 0,
        pendingReason: { en: null, zh: null },
      },
      unread: {
        sessionId: 'unread',
        projectPath: 'remote:node-1:/srv/api',
        status: 'idle',
        provider: 'codex',
        pendingCount: 0,
        isUnseen: true,
        pendingReason: { en: null, zh: null },
      },
    }}>
      {makeSection({ expanded: false })}
    </SessionActivityContext.Provider>,
  )
  expect(within(screen.getByTestId('environment-header-env-1')).getByTestId('sidebar-attention-dot')).toBeTruthy()
  expect(within(screen.getByTestId('environment-header-env-1')).queryByTestId('sidebar-running-dot')).toBeNull()
  expect(screen.queryByTestId('environment-pierced-env-1')).toBeNull()
})

test('renders retry affordance on project load error and empty message on empty device', async () => {
  const onRetry = jest.fn()
  const { rerender } = await renderWithTheme(makeSection({
    bucket: { ...liveBucket, projectsStatus: 'error', projectsError: 'Timeout', projects: [] },
    onRetry,
  }))

  expect(screen.getByText('Timeout')).toBeTruthy()
  await act(async () => { fireEvent.press(screen.getByTestId('environment-retry-env-1')) })
  expect(onRetry).toHaveBeenCalledTimes(1)

  await rerender(makeSection({
    bucket: { ...liveBucket, projectsStatus: 'ready', projects: [] },
  }))
  expect(screen.getByText('No projects on this environment.')).toBeTruthy()
})

test('renders offline environments without leading lock or add-project button', async () => {
  const onToggle = jest.fn()
  const onFocus = jest.fn()
  const onAddProject = jest.fn()
  const { rerender } = await renderWithTheme(makeSection({
    bucket: offlineBucket,
    onAddProject,
  }))

  expect(screen.queryByTestId('environment-chevron-locked-env-offline')).toBeNull()
  expect(screen.queryByLabelText('Add Project')).toBeNull()
  expect(screen.getByTestId('environment-icon-offline')).toBeTruthy()

  await rerender(
    <OfflineEnvironmentsSection buckets={[offlineBucket]} collapsed onToggle={onToggle} onFocusEnvironment={onFocus} />,
  )

  expect(screen.getByTestId('offline-environments-heading')).toBeTruthy()
  expect(screen.getByTestId('offline-environments-count')).toBeTruthy()
  expect(screen.getByText('1')).toBeTruthy()

  await act(async () => { fireEvent.press(screen.getByTestId('offline-environments-heading')) })
  expect(onToggle).toHaveBeenCalledTimes(1)

  await rerender(
    <OfflineEnvironmentsSection buckets={[offlineBucket]} collapsed={false} onToggle={onToggle} onFocusEnvironment={onFocus} />,
  )
  expect(screen.queryByTestId('environment-chevron-locked-env-offline')).toBeNull()
  expect(screen.getByTestId('environment-icon-offline')).toBeTruthy()
  const offlineRow = screen.getByTestId('offline-environment-row-env-offline')
  // The dimmed group leads with the host icon — no lock in front of it.
  const group = offlineRow.children[0]
  const leading = typeof group === 'object' && group !== null && 'children' in group ? group.children[0] : null
  expect(typeof leading === 'object' && leading !== null && 'props' in leading ? leading.props.testID : null).toBe('environment-icon-offline')
  await act(async () => { fireEvent(offlineRow, 'longPress') })
  expect(onFocus).toHaveBeenCalledWith(offlineBucket)
  // A host that is really offline has nothing to swipe to.
  expect(screen.queryByTestId('offline-environment-muted-env-offline')).toBeNull()
})

test('a host switched off on this phone says so and swipes to turn back on', async () => {
  const onSetMuted = jest.fn()
  const muted: MobileEnvironmentBucket = { ...liveBucket, connection: 'offline', muted: true }
  await renderWithTheme(
    <OfflineEnvironmentsSection buckets={[muted]} collapsed={false} onToggle={noop} onSetMuted={onSetMuted} />,
  )
  expect(screen.getByTestId('offline-environment-muted-env-1')).toBeTruthy()
  const swipe = swipeActionsOf(screen.getByTestId('offline-environment-row-env-1') as unknown as Node)
  expect(swipe.names).toEqual(['turn-on'])
  await swipe.run('turn-on')
  expect(onSetMuted).toHaveBeenCalledWith(muted, false)
})

const layout = (height: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height } }, persist() {} })

test('holds the project list at the cap until its rows are measured', async () => {
  const onProjectListContentHeight = jest.fn()
  await renderWithTheme(makeSection({ onProjectListContentHeight }))
  const list = screen.getByTestId('environment-projects-env-1')
  expect(list.props.style).toEqual({ maxHeight: 256, flexGrow: 0, flexShrink: 0 })
  expect(list.props.scrollEnabled).toBe(false)

  await act(async () => { fireEvent(screen.getByTestId('environment-project-rows-env-1'), 'layout', layout(119.4)) })
  expect(onProjectListContentHeight).toHaveBeenCalledWith(120)
})

test('a project list that fits keeps its own height and leaves the drag to the drawer', async () => {
  await renderWithTheme(makeSection({ projectListMaxHeight: 300, projectListContentHeight: 120 }))
  const list = screen.getByTestId('environment-projects-env-1')
  expect(list.props.style).toEqual({ height: 120, flexGrow: 0, flexShrink: 0 })
  expect(list.props.scrollEnabled).toBe(false)
  expect(screen.queryByTestId('project-list-fade-bottom')).toBeNull()
})

test('a project list past its share scrolls inside it and fades the clipped edge', async () => {
  await renderWithTheme(makeSection({ projectListMaxHeight: 300, projectListContentHeight: 900 }))
  const list = screen.getByTestId('environment-projects-env-1')
  expect(list.props.style).toEqual({ height: 300, flexGrow: 0, flexShrink: 0 })
  expect(list.props.scrollEnabled).toBe(true)
  expect(screen.getByTestId('project-list-fade-bottom')).toBeTruthy()
  expect(screen.queryByTestId('project-list-fade-top')).toBeNull()

  await act(async () => {
    fireEvent.scroll(list, { nativeEvent: { contentOffset: { y: 200 }, contentSize: { height: 900, width: 300 }, layoutMeasurement: { height: 300, width: 300 } } })
  })
  expect(screen.getByTestId('project-list-fade-top')).toBeTruthy()
})
