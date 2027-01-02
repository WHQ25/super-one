import { beforeEach, expect, jest, test } from '@jest/globals'
import { act, fireEvent, screen } from '@testing-library/react-native'
import { Animated, BackHandler, Keyboard } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import { renderWithTheme } from '../test-render'
import { WorkspaceDrawer, type WorkspaceDrawerProps } from './workspace-drawer'
import type { SessionListRow } from '../session-list-state'
import { WorkspaceListCache } from '../workspace-list-cache'

const seed: SessionListRow[] = [{ sessionId: 's1', title: 'Fix the drawer' }]
const noop = () => {}
const confirmed = () => Promise.resolve(true)
let cache = new WorkspaceListCache()
beforeEach(() => { cache = new WorkspaceListCache() })

const drawer = (overrides: Partial<WorkspaceDrawerProps> = {}) => (
  <SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 47, left: 0, right: 0, bottom: 34 },
  }}>
  <WorkspaceDrawer
    client={null}
    projects={[{ path: '/repo', name: 'repo' }]}
    activeProject={{ path: '/repo', name: 'repo' }}
    activeSessionId="s1"
    sessions={seed}
    cache={cache}
    visible={false}
    listRevision={0}
    onNewSession={noop}
    onOpenSession={noop}
    onPinSession={confirmed}
    onSettleSession={confirmed}
    onDeleteSession={confirmed}
    onSearch={noop}
    onAddProject={noop}
    onDismiss={noop}
    deviceName="Studio"
    deviceStatus="connectedLan"
    onDisconnect={noop}
    onOpenAppSettings={noop}
    {...overrides}
  />
  </SafeAreaProvider>
)

test('dismisses the keyboard when the drawer opens over the composer', async () => {
  const start = jest.fn()
  const spring = jest.spyOn(Animated, 'spring').mockReturnValue({ start } as never)
  const timing = jest.spyOn(Animated, 'timing').mockReturnValue({ start } as never)
  const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {})
  try {
    const view = await renderWithTheme(drawer())
    dismiss.mockClear()
    await view.rerender(drawer({ visible: true }))
    expect(dismiss).toHaveBeenCalled()
  } finally {
    dismiss.mockRestore()
    spring.mockRestore()
    timing.mockRestore()
  }
})

test('is not in the tree while hidden, so nothing sits over the chat', async () => {
  const view = await renderWithTheme(drawer())
  expect(view.queryByTestId('workspace-drawer')).toBeNull()
})

test('mounts as an overlay in the shell rather than a native modal', async () => {
  const start = jest.fn()
  const spring = jest.spyOn(Animated, 'spring').mockReturnValue({ start } as never)
  const timing = jest.spyOn(Animated, 'timing').mockReturnValue({ start } as never)
  try {
    const view = await renderWithTheme(drawer({ visible: true }))
    expect(view.getByTestId('workspace-drawer')).toBeTruthy()
  } finally {
    spring.mockRestore()
    timing.mockRestore()
  }
})

test('the hardware back button closes the drawer while it is open', async () => {
  const start = jest.fn()
  const spring = jest.spyOn(Animated, 'spring').mockReturnValue({ start } as never)
  const timing = jest.spyOn(Animated, 'timing').mockReturnValue({ start } as never)
  const onDismiss = jest.fn()
  const handlers: Array<Parameters<typeof BackHandler.addEventListener>[1]> = []
  const back = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, handler) => {
    handlers.push(handler)
    return { remove: () => { handlers.splice(handlers.indexOf(handler), 1) } }
  })
  try {
    await renderWithTheme(drawer({ visible: true, onDismiss }))
    expect(handlers).toHaveLength(1)
    const event: Parameters<Parameters<typeof BackHandler.addEventListener>[1]>[0] = { type: 'hardwareBackPress', timeStamp: 0 }
    expect(handlers[0]!(event)).toBe(true)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  } finally {
    back.mockRestore()
    spring.mockRestore()
    timing.mockRestore()
  }
})

test('the hardware back button climbs out of a focus before it closes the drawer', async () => {
  const start = jest.fn()
  const spring = jest.spyOn(Animated, 'spring').mockReturnValue({ start } as never)
  const timing = jest.spyOn(Animated, 'timing').mockReturnValue({ start } as never)
  const onDismiss = jest.fn()
  const onFocusChange = jest.fn()
  const handlers: Array<Parameters<typeof BackHandler.addEventListener>[1]> = []
  const back = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, handler) => {
    handlers.push(handler)
    return { remove: () => { handlers.splice(handlers.indexOf(handler), 1) } }
  })
  try {
    await renderWithTheme(drawer({
      visible: true,
      onDismiss,
      focusTarget: { kind: 'session', folderPath: '/repo', sessionId: 's1', environmentId: null, projectKey: '/repo' },
      onFocusChange,
    }))
    const event: Parameters<Parameters<typeof BackHandler.addEventListener>[1]>[0] = { type: 'hardwareBackPress', timeStamp: 0 }
    expect(handlers.at(-1)!(event)).toBe(true)
    expect(onFocusChange).toHaveBeenCalledWith(expect.objectContaining({ kind: 'project', folderPath: '/repo' }))
    expect(onDismiss).not.toHaveBeenCalled()
  } finally {
    back.mockRestore()
    spring.mockRestore()
    timing.mockRestore()
  }
})

test('stays mounted through the close animation and leaves once it finishes', async () => {
  const callbacks: Array<(result: { finished: boolean }) => void> = []
  const start = jest.fn((done?: (result: { finished: boolean }) => void) => { if (done) callbacks.push(done) })
  const spring = jest.spyOn(Animated, 'spring').mockReturnValue({ start } as never)
  const timing = jest.spyOn(Animated, 'timing').mockReturnValue({ start } as never)
  try {
    const view = await renderWithTheme(drawer({ visible: true }))
    await view.rerender(drawer({ visible: false }))
    expect(view.getByTestId('workspace-drawer')).toBeTruthy()
    await act(async () => { for (const done of callbacks.splice(0)) done({ finished: true }) })
    expect(view.queryByTestId('workspace-drawer')).toBeNull()
  } finally {
    spring.mockRestore()
    timing.mockRestore()
  }
})

test('passes multi-device environments and footer props through the drawer', async () => {
  const start = jest.fn()
  const spring = jest.spyOn(Animated, 'spring').mockReturnValue({ start } as never)
  const timing = jest.spyOn(Animated, 'timing').mockReturnValue({ start } as never)
  const onDismiss = jest.fn()
  const onDisconnect = jest.fn()
  const onOpenAppSettings = jest.fn()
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
      label: 'Linux Node',
      kind: 'cli-node',
      connection: 'offline',
      activePath: null,
      isLocalHost: false,
      projectsStatus: 'idle',
      projects: [],
    },
  ]
  try {
    await renderWithTheme(drawer({
      visible: true,
      environments,
      mesh: {
      name: "Mac Studio's mesh",
      meshes: [{ meshId: 'm1', label: "Mac Studio's mesh", status: 'connectedLan', current: true }],
      onSelect: () => {},
    },
      onDismiss,
      onDisconnect,
      onOpenAppSettings,
    }))
    expect(screen.getByTestId('workspace-multi-device-list')).toBeTruthy()
    expect(screen.getByTestId('sidebar-device-footer')).toBeTruthy()
    expect(screen.queryByTestId('sidebar-device-summary')).toBeNull()
    expect(screen.queryByText('1 of 2 environments online')).toBeNull()
    expect(screen.getByText("Mac Studio's mesh")).toBeTruthy()
    expect(screen.getByText('Connected')).toBeTruthy()

    await act(async () => { fireEvent.press(screen.getByLabelText('Disconnect')) })
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onDisconnect).toHaveBeenCalledTimes(1)

    await act(async () => { fireEvent.press(screen.getByLabelText('Settings')) })
    expect(onDismiss).toHaveBeenCalledTimes(2)
    expect(onOpenAppSettings).toHaveBeenCalledTimes(1)

    await act(async () => { fireEvent(screen.getByTestId('environment-header-env-local'), 'longPress') })
    expect(screen.getByTestId('sidebar-focus-bar')).toBeTruthy()
  } finally {
    spring.mockRestore()
    timing.mockRestore()
  }
})
