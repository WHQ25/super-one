/** @vitest-environment jsdom */

import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  openBotHomeTab: vi.fn(),
  openBotSettingsTab: vi.fn(),
  openRoomHomeTab: vi.fn(),
  openBrowserTab: vi.fn(),
  openDeviceTab: vi.fn(),
  openTerminalTab: vi.fn(),
  openTrajectoryTab: vi.fn(),
  focusActivePanelContent: vi.fn(),
  dockPanels: [] as Array<{ id: string }>,
  appState: {
    currentFolder: '/repo',
    experimentalBotsEnabled: false,
    openRoomId: null as string | null,
  },
  chatState: {
    activeProject: '/repo',
    projectSessions: {
      '/repo': {
        _activeSessionId: 's1',
        _sessions: { s1: { sessionProvider: 'dsh', preferredProvider: 'claude' } },
      },
    },
  } as Record<string, unknown>,
}))

vi.mock('@/lib/activity/activity-panel-api', () => ({
  botHomePanelId: (botId: string) => `bot-home:${botId}`,
  focusActivePanelContent: hoisted.focusActivePanelContent,
  getDockApi: () => ({ panels: hoisted.dockPanels }),
  openBotHomeTab: hoisted.openBotHomeTab,
  openBotSettingsTab: hoisted.openBotSettingsTab,
  openRoomHomeTab: hoisted.openRoomHomeTab,
  openBrowserTab: hoisted.openBrowserTab,
  openDeviceTab: hoisted.openDeviceTab,
  openReviewTab: vi.fn(),
  openTerminalTab: hoisted.openTerminalTab,
  openTrajectoryTab: hoisted.openTrajectoryTab,
  roomHomePanelId: (roomId: string) => `room-home:${roomId}`,
  roomLayoutKey: (roomId: string) => `room:${roomId}`,
}))

vi.mock('@/stores/app', () => ({
  useAppStore: Object.assign(
    (selector: (s: typeof hoisted.appState) => unknown) => selector(hoisted.appState),
    { getState: () => hoisted.appState },
  ),
}))

vi.mock('@/stores/chat', () => ({
  useChatStore: Object.assign(
    (selector: (s: typeof hoisted.chatState) => unknown) => selector(hoisted.chatState),
    { getState: () => hoisted.chatState },
  ),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

/** Point the active session at one harness. */
function activeHarness(provider: string | null) {
  hoisted.chatState.projectSessions = {
    '/repo': {
      _activeSessionId: provider === null ? null : 's1',
      _sessions: provider === null
        ? {}
        : { s1: { sessionProvider: provider, preferredProvider: 'claude' } },
    },
  }
}

async function launchIds() {
  const { useActivityLaunchTypes } = await import('./activity-launch-types')
  const { result } = renderHook(() => useActivityLaunchTypes())
  return result.current.map((type) => type.id)
}

beforeEach(() => {
  Object.defineProperty(window, 'app', {
    configurable: true,
    value: { platform: 'darwin' },
  })
  hoisted.appState.currentFolder = '/repo'
  hoisted.appState.experimentalBotsEnabled = false
  hoisted.appState.openRoomId = null
  hoisted.dockPanels = []
  hoisted.openBotHomeTab.mockReset()
  hoisted.openBotSettingsTab.mockReset()
  hoisted.openRoomHomeTab.mockReset()
  hoisted.openBrowserTab.mockReset()
  hoisted.openDeviceTab.mockReset()
  hoisted.openTerminalTab.mockReset()
  hoisted.openTrajectoryTab.mockReset()
  activeHarness('dsh')
})

describe('activity launcher entries', () => {
  it('offers Trajectory on a dsh session', async () => {
    expect(await launchIds()).toEqual(['browser', 'terminal', 'review', 'device', 'trajectory'])
  })

  it.each(['claude', 'codex', 'acp-grok', 'opencode', 'cursor'])(
    'hides Trajectory entirely on a %s session',
    async (provider) => {
      activeHarness(provider)

      // Absent, not disabled: a greyed-out row would imply the user could turn
      // it on, and no other harness writes a dsh log to project.
      expect(await launchIds()).toEqual(['browser', 'terminal', 'review', 'device'])
    },
  )

  it('hides Trajectory when no session is active', async () => {
    activeHarness(null)

    expect(await launchIds()).toEqual(['browser', 'terminal', 'review'])
  })

  it('opens the active dsh session when Trajectory is picked', async () => {
    const { useActivityLaunchTypes } = await import('./activity-launch-types')
    const { result } = renderHook(() => useActivityLaunchTypes())

    result.current.find((type) => type.id === 'trajectory')?.onOpen()

    expect(hoisted.openTrajectoryTab).toHaveBeenCalledWith('s1', 'trajectory.title')
  })

  it('opens a device tab for the active session', async () => {
    const { useActivityLaunchTypes } = await import('./activity-launch-types')
    const { result } = renderHook(() => useActivityLaunchTypes())

    result.current.find((type) => type.id === 'device')?.onOpen()

    expect(hoisted.openDeviceTab).toHaveBeenCalledWith('s1', 'activity.device.title')
  })

  /**
   * Dockview activates a new panel without moving DOM focus, and the panel's own
   * shortcuts are gated on the activity panel holding it — so a launcher that did
   * not hand focus over left ⌘T dead until the user clicked something.
   */
  it('hands focus to the panel it just opened', async () => {
    hoisted.focusActivePanelContent.mockClear()
    const { useActivityLaunchTypes } = await import('./activity-launch-types')
    const { result } = renderHook(() => useActivityLaunchTypes())

    result.current.find((type) => type.id === 'device')?.onOpen()

    expect(hoisted.focusActivePanelContent).toHaveBeenCalledOnce()
  })

  /**
   * One entry, not one per platform.
   *
   * There used to be two — iOS Simulator (macOS only) and Android — and both opened
   * the same tab, which then showed a picker listing both platforms anyway. So the
   * choice out here was one the user had to make again inside, and on a Mac the two
   * rows raced for the same panel id: clicking either one a second time only
   * re-activated the first tab, which is why a second device could not be opened.
   */
  it('offers the same single entry off macOS, since the picker spans both platforms', async () => {
    Object.defineProperty(window, 'app', {
      configurable: true,
      value: { platform: 'linux' },
    })
    vi.resetModules()

    expect(await launchIds()).toEqual(['browser', 'terminal', 'review', 'device', 'trajectory'])
  })

  it('offers only Bot Home, Browser, Device, and Terminal tabs on a bot session and disables Bot Home when open', async () => {
    const bot = { id: 'bot-ci', name: 'CI Watcher', homePath: '/bots/bot-ci' }
    hoisted.appState.currentFolder = '/bots/bot-ci'
    hoisted.appState.experimentalBotsEnabled = true
    Object.defineProperty(window, 'app', {
      configurable: true,
      value: {
        platform: 'darwin',
        bots: {
          list: async () => [bot],
          onChanged: () => () => {},
        },
      },
    })
    vi.resetModules()
    const { act, waitFor } = await import('@testing-library/react')
    const { bumpActivityDockRevision } = await import('@/lib/activity/activity-dock-revision')
    const { useActivityLaunchTypes } = await import('./activity-launch-types')
    const { result } = renderHook(() => useActivityLaunchTypes())

    await waitFor(() => {
      expect(result.current.map((type) => type.id)).toEqual(['bot-home', 'browser', 'device', 'terminal'])
    })

    expect(result.current.find((type) => type.id === 'bot-home')?.disabled).toBe(false)
    expect(result.current.find((type) => type.id === 'browser')?.shortcut).toBe('⌘T')

    act(() => {
      hoisted.dockPanels = [{ id: 'bot-home:bot-ci' }]
      bumpActivityDockRevision()
    })
    expect(result.current.find((type) => type.id === 'bot-home')?.disabled).toBe(true)

    act(() => {
      hoisted.dockPanels = []
      bumpActivityDockRevision()
    })
    expect(result.current.find((type) => type.id === 'bot-home')?.disabled).toBe(false)

    result.current.find((type) => type.id === 'bot-home')?.onOpen()
    expect(hoisted.openBotHomeTab).toHaveBeenCalledWith('bot-ci', 'CI Watcher')

    result.current.find((type) => type.id === 'browser')?.onOpen()
    expect(hoisted.openBrowserTab).toHaveBeenCalledOnce()

    result.current.find((type) => type.id === 'device')?.onOpen()
    expect(hoisted.openDeviceTab).toHaveBeenCalledWith('s1', 'activity.device.title')

    result.current.find((type) => type.id === 'terminal')?.onOpen()
    expect(hoisted.openTerminalTab).toHaveBeenCalledWith('/bots/bot-ci', 's1')
  })

  it('offers Group Home, browser, device and a home-folder terminal when a room is open', async () => {
    hoisted.appState.experimentalBotsEnabled = true
    hoisted.appState.openRoomId = 'room-release'
    Object.defineProperty(window, 'app', {
      configurable: true,
      value: {
        platform: 'darwin',
        bots: {
          list: async () => [],
          onChanged: () => () => {},
          rooms: async () => [{ id: 'room-release', name: 'Release 2.4', members: [], unread: 0, waitingForUser: false }],
          onRoomsChanged: () => () => {},
        },
      },
    })
    const { act, waitFor } = await import('@testing-library/react')
    const { bumpActivityDockRevision } = await import('@/lib/activity/activity-dock-revision')
    const { useActivityLaunchTypes } = await import('./activity-launch-types')
    const { result } = renderHook(() => useActivityLaunchTypes())

    await waitFor(() => {
      expect(result.current.map((type) => type.id)).toEqual(['room-home', 'browser', 'device', 'terminal'])
      hoisted.openRoomHomeTab.mockClear()
      result.current.find((type) => type.id === 'room-home')?.onOpen()
      expect(hoisted.openRoomHomeTab).toHaveBeenCalledWith('room-release', 'Release 2.4')
    })
    // The session behind the group is the last bot's: the group's tabs do not borrow it.
    result.current.find((type) => type.id === 'device')?.onOpen()
    expect(hoisted.openDeviceTab).toHaveBeenCalledWith('room:room-release', 'activity.device.title')
    result.current.find((type) => type.id === 'terminal')?.onOpen()
    expect(hoisted.openTerminalTab).toHaveBeenCalledWith('~', undefined, { cwd: '~' })

    act(() => {
      hoisted.dockPanels = [{ id: 'room-home:room-release' }, { id: 'browser:1' }]
      bumpActivityDockRevision()
    })
    expect(result.current.map((type) => type.id)).toEqual(['browser', 'device', 'terminal'])

    act(() => {
      hoisted.dockPanels = [{ id: 'browser:1' }]
      bumpActivityDockRevision()
    })
    expect(result.current.map((type) => type.id)).toEqual(['room-home', 'browser', 'device', 'terminal'])
  })
})
