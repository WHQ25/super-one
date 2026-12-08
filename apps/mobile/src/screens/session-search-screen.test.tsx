import { beforeAll, expect, jest, test } from '@jest/globals'
import { fireEvent, render, screen, within } from '@testing-library/react-native'
import { StyleSheet, View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { GlobalSearchResultGroup } from '../global-search-state'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import type { SessionListRow } from '../session-list-state'
import { renderWithTheme } from '../test-render'
import { MobileThemeProvider } from '../theme/context'
import { SessionSearchScreen, SessionSearchView } from './session-search-screen'

const INSET_TOP = 59

beforeAll(() => {
  const measure = View.prototype.measureInWindow as jest.Mock<typeof View.prototype.measureInWindow>
  measure.mockImplementation((callback: (x: number, y: number, width: number, height: number) => void) => callback(330, 70, 40, 40))
})

const row: SessionListRow = {
  sessionId: 'one',
  title: 'Fix search inset',
  projectName: 'super-one',
  provider: 'codex',
}

const sampleBuckets: MobileEnvironmentBucket[] = [
  {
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
        project: { path: '/work/app', name: 'app', projectId: 'p-app' },
        key: '/work/app',
        environmentId: 'env-local',
        connectionId: 'local',
        isLocalHost: true,
      },
    ],
  },
  {
    connectionId: 'conn-node',
    environmentId: 'env-node',
    label: 'Linux Node',
    kind: 'cli-node',
    connection: 'connected',
    activePath: 'relay',
    isLocalHost: false,
    projectsStatus: 'ready',
    projects: [
      {
        project: { path: '/srv/api', name: 'api', projectId: 'p-api' },
        key: 'remote:conn-node:/srv/api',
        environmentId: 'env-node',
        connectionId: 'conn-node',
        isLocalHost: false,
      },
    ],
  },
  {
    connectionId: 'conn-off',
    environmentId: 'env-off',
    label: 'Offline Box',
    kind: 'cli-node',
    connection: 'offline',
    activePath: null,
    isLocalHost: false,
    projectsStatus: 'idle',
    projects: [],
  },
]

const sampleGroups: GlobalSearchResultGroup[] = [
  {
    id: 'sessions',
    labelKey: 'Sessions',
    items: [
      {
        kind: 'session-title',
        key: 'st-1',
        sessionId: 's1',
        title: 'Auth flow refactor',
        folderPath: '/work/app',
        folderName: 'app',
        environmentId: 'env-local',
        connectionId: 'local',
        environmentLabel: 'Mac Studio',
        row: { sessionId: 's1', title: 'Auth flow refactor', projectPath: '/work/app', projectName: 'app' },
      },
    ],
  },
  {
    id: 'session-content',
    labelKey: 'Session Messages',
    items: [
      {
        kind: 'session-content',
        key: 'sc-1',
        sessionId: 's2',
        title: 'API gateway',
        folderPath: 'remote:conn-node:/srv/api',
        folderName: 'api',
        environmentId: 'env-node',
        connectionId: 'conn-node',
        environmentLabel: 'Linux Node',
        messageId: 'm42',
        role: 'assistant',
        snippet: 'Updated auth middleware token checks',
        createdAt: '2026-12-01T10:00:00Z',
        row: { sessionId: 's2', title: 'API gateway', projectPath: 'remote:conn-node:/srv/api', projectName: 'api' },
      },
    ],
  },
  {
    id: 'files',
    labelKey: 'Files & Folders',
    items: [
      {
        kind: 'file',
        key: 'f-1',
        path: 'src/auth.ts',
        name: 'auth.ts',
        parentDir: 'src',
        isDirectory: false,
        matchIndices: [0, 1, 2, 3],
        projectKey: 'remote:conn-node:/srv/api',
        projectPath: '/srv/api',
        projectName: 'api',
        projectId: 'p-api',
        environmentId: 'env-node',
        connectionId: 'conn-node',
        environmentLabel: 'Linux Node',
      },
    ],
  },
  {
    id: 'bots',
    labelKey: 'Bots',
    items: [
      {
        kind: 'bot',
        key: 'b-1',
        botId: 'bot-1',
        name: 'Auth Reviewer',
        description: 'Checks auth PRs',
      },
    ],
  },
  {
    id: 'settings',
    labelKey: 'Settings',
    items: [
      {
        kind: 'setting',
        key: 'set-1',
        settingId: 'appearance',
        title: 'Theme',
        parentLabel: 'Appearance',
        description: 'Choose how SuperOne looks on this device.',
        iconKey: 'appearance',
      },
    ],
  },
]

function wrap(ui: React.ReactElement) {
  return (
    <SafeAreaProvider initialMetrics={{
      frame: { x: 0, y: 0, width: 390, height: 844 },
      insets: { top: INSET_TOP, left: 0, right: 0, bottom: 34 },
    }}>
      {ui}
    </SafeAreaProvider>
  )
}

function page(overrides: Partial<Parameters<typeof SessionSearchView>[0]> = {}) {
  return wrap(
    <SessionSearchView
      query=""
      onQuery={() => {}}
      busy={false}
      error=""
      results={[]}
      onOpenSession={() => {}}
      onCancel={() => {}}
      {...overrides}
    />,
  )
}

test('does not pad the notch a second time on top of the shell SafeAreaView', async () => {
  await renderWithTheme(page())
  const style = StyleSheet.flatten(screen.getByTestId('session-search-screen').props.style)
  expect(style.paddingTop ?? 0).toBe(0)
})

test('cancel sits beside the field', async () => {
  const onCancel = jest.fn()
  await renderWithTheme(page({ onCancel }))
  await fireEvent.press(screen.getByLabelText('Cancel Search'))
  expect(onCancel).toHaveBeenCalledTimes(1)
})

test('a match opens the session', async () => {
  const onOpenSession = jest.fn()
  await renderWithTheme(page({ query: 'inset', results: [row], onOpenSession }))
  await fireEvent.press(screen.getByText('Fix search inset'))
  expect(onOpenSession).toHaveBeenCalledWith(row)
})

test('an empty match names the query', async () => {
  await renderWithTheme(page({ query: 'xyzzy' }))
  expect(screen.getByText('No sessions matched “xyzzy”')).toBeTruthy()
})

test('a failed search shows the host error', async () => {
  await renderWithTheme(page({ query: 'auth', error: 'Search failed' }))
  expect(screen.getByText('Search failed')).toBeTruthy()
})

test('empty global search shows only scope tabs and an idle line, no flag syntax', async () => {
  const onScopeChange = jest.fn()
  await renderWithTheme(page({
    query: '',
    groups: [],
    scope: 'all',
    onScopeChange,
    botsEnabled: false,
    buckets: sampleBuckets,
  }))
  expect(screen.getByTestId('global-search-idle')).toBeTruthy()
  expect(screen.queryByText('-e, --env <name,...>')).toBeNull()
  expect(screen.queryByText('Quick Scopes')).toBeNull()
  expect(screen.queryByTestId('global-search-scope-bots')).toBeNull()

  await fireEvent.press(screen.getByTestId('global-search-scope-files'))
  expect(onScopeChange).toHaveBeenCalledWith('files')
})

test('renders grouped cross-device results with environment labels and routes selection', async () => {
  const onSelectResult = jest.fn()
  await renderWithTheme(page({
    query: 'auth',
    textQuery: 'auth',
    groups: sampleGroups,
    scope: 'all',
    onScopeChange: () => {},
    botsEnabled: true,
    buckets: sampleBuckets,
    showEnvironment: true,
    onSelectResult,
  }))

  expect(screen.getByTestId('global-search-scope-bots')).toBeTruthy()
  expect(screen.getByTestId('global-search-group-sessions')).toBeTruthy()
  expect(screen.getByTestId('global-search-group-session-content')).toBeTruthy()
  expect(screen.getByTestId('global-search-group-files')).toBeTruthy()
  expect(screen.getByTestId('global-search-group-bots')).toBeTruthy()
  expect(screen.getByTestId('global-search-group-settings')).toBeTruthy()
  expect(screen.getByText('Mac Studio')).toBeTruthy()
  const fileMeta = within(screen.getByTestId('global-search-row-meta-f-1'))
  expect(fileMeta.getByText('api')).toBeTruthy()
  expect(fileMeta.getByText('Linux Node')).toBeTruthy()

  await fireEvent.press(screen.getByTestId('global-search-row-sc-1'))
  expect(onSelectResult).toHaveBeenCalledWith(expect.objectContaining({ kind: 'session-content', sessionId: 's2', messageId: 'm42' }))

  await fireEvent.press(screen.getByTestId('global-search-row-f-1'))
  expect(onSelectResult).toHaveBeenCalledWith(expect.objectContaining({ kind: 'file', path: 'src/auth.ts', environmentId: 'env-node' }))

  await fireEvent.press(screen.getByTestId('global-search-row-set-1'))
  expect(onSelectResult).toHaveBeenCalledWith(expect.objectContaining({ kind: 'setting', settingId: 'appearance' }))
})

test('opens the filter popover with tabs, disables offline environments, and toggles selections', async () => {
  const onToggleEnvironment = jest.fn()
  const onToggleProject = jest.fn()
  const onClearEnvironmentFilter = jest.fn()

  // The popover paints in the theme's MenuHost, which reads safe-area insets.
  await render(wrap(<MobileThemeProvider colorScheme="dark" locale="en">{page({
    query: 'auth',
    textQuery: 'auth',
    groups: sampleGroups,
    scope: 'all',
    onScopeChange: () => {},
    buckets: sampleBuckets,
    environmentFilter: ['env-local'],
    projectFilter: 'default',
    currentProjectKey: '/work/app',
    activeFilterCount: 1,
    onToggleEnvironment,
    onToggleProject,
    onClearEnvironmentFilter,
    onClearProjectFilter: () => {},
  })}</MobileThemeProvider>))

  expect(screen.getByTestId('global-search-filter-badge').props.children).toBe(1)
  expect(screen.queryByTestId('global-search-env-pill')).toBeNull()
  await fireEvent.press(screen.getByTestId('global-search-filter-button'))
  expect(screen.getByTestId('global-search-filter-menu')).toBeTruthy()

  // No "Selected" tab: the menu opens on Environments with the active filter checked.
  expect(screen.queryByTestId('global-search-filter-tab-selected')).toBeNull()
  expect(screen.getByTestId('global-search-filter-tab-environments').props.accessibilityState).toMatchObject({ selected: true })
  expect(screen.getByTestId('global-search-filter-option-env:env-local').props.accessibilityState).toMatchObject({ checked: true })
  expect(screen.getByTestId('global-search-filter-option-env:env-off').props.accessibilityState).toMatchObject({ disabled: true })

  await fireEvent.press(screen.getByTestId('global-search-filter-option-env:env-node'))
  expect(onToggleEnvironment).toHaveBeenCalledWith('env-node')

  await fireEvent.press(screen.getByTestId('global-search-filter-tab-projects'))
  await fireEvent.press(screen.getByTestId('global-search-filter-option-project:/work/app'))
  expect(onToggleProject).toHaveBeenCalledWith('/work/app')

  await fireEvent.press(screen.getByTestId('global-search-filter-tab-environments'))
  await fireEvent.press(screen.getByTestId('global-search-filter-clear'))
  expect(onClearEnvironmentFilter).toHaveBeenCalledTimes(1)
})

test('SessionSearchScreen routes setting tap directly from local catalog', async () => {
  const onSelectSetting = jest.fn()
  await renderWithTheme(wrap(
    <SessionSearchScreen
      client={null}
      buckets={sampleBuckets}
      initialScope={{ query: 'theme' }}
      onOpenSession={() => {}}
      onCancel={() => {}}
      onSelectSetting={onSelectSetting}
    />,
  ))

  await fireEvent.press(screen.getByTestId('global-search-row-setting:appearance'))
  expect(onSelectSetting).toHaveBeenCalledWith('appearance')
})
