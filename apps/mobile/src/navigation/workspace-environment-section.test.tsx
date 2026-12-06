import { beforeEach, expect, jest, test } from '@jest/globals'
import { act, fireEvent, screen } from '@testing-library/react-native'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import { renderWithTheme } from '../test-render'
import { WorkspaceListCache } from '../workspace-list-cache'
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

test('renders live device header without leading chevron/lock, projects, and Add Project action only', async () => {
  const onToggle = jest.fn()
  const onAddProject = jest.fn()
  const onFocusEnvironment = jest.fn()
  await renderWithTheme(makeSection({
    onToggle,
    onAddProject,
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

  await act(async () => { fireEvent.press(screen.getByLabelText('Add Project')) })
  expect(onAddProject).toHaveBeenCalledTimes(1)
})

test('pierces input-attention project rows and shows attention badge when collapsed', async () => {
  const inputPathSet = new Set(['remote:node-1:/srv/app'])
  await renderWithTheme(makeSection({ expanded: false, inputPathSet }))

  expect(screen.getByTestId('environment-attention-env-1')).toBeTruthy()
  expect(screen.getByText('1')).toBeTruthy()
  expect(screen.getByTestId('environment-pierced-env-1')).toBeTruthy()
  expect(screen.getByText('app')).toBeTruthy()
  expect(screen.queryByText('api')).toBeNull()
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
  const firstChild = offlineRow.children[0]
  expect(typeof firstChild === 'object' && firstChild !== null && 'props' in firstChild ? firstChild.props.testID : null).toBe('environment-icon-offline')
  await act(async () => { fireEvent(offlineRow, 'longPress') })
  expect(onFocus).toHaveBeenCalledWith(offlineBucket)
})
