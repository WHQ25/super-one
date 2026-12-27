/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  openFileTab,
  openNewFileTab,
  openBrowserTab,
  openMiniAppTab,
  openDeviceTab,
  closeDeviceTab,
  closeBrowserTab,
  beginMosaicRecording,
  replayMosaicOpenedPanels,
  materializeOwnedBrowserTabs,
  materializeOwnedTerminalTabs,
  revealTerminalTabInActivity,
  maximizeActivityPanel,
  toggleMaximizedActivityGroup,
  setCurrentSessionIdGetter,
  setDockApi,
  claimNewTabOmniboxFocus,
  applyDockSnapshot,
  closeGhostRoomHomePanels,
  closeGhostSideChatPanel,
  isLayoutSwapping,
  launchInGroup,
  openSideChatTab,
  restorePanelWidthAfterSideChat,
  openBotBehaviorsTab,
  openBotActionsTab,
} from './activity-panel-api'
import { remoteSessionKey, routedTerminalOwner } from '@superone/shared/remote-resource-key'
import { useActivityPanelStore } from '@/stores/activity-panel'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { useBrowserStore } from '@/stores/browser'
import { useDeviceInstanceStore } from '@/stores/device-instances'

afterEach(() => {
  setDockApi(null)
  useActivityPanelStore.setState({
    showPanel: false,
    maximized: false,
    maximizedGroupId: null,
  })
})

describe('openFileTab', () => {
  beforeEach(() => {
    useActivityPanelStore.setState({ showPanel: false, side: 'left', panelWidth: 560 })
  })

  it('strips the trailing line suffix before opening a file preview panel', () => {
    const addPanel = vi.fn()
    setDockApi({
      panels: [],
      activePanel: undefined,
      addPanel,
    } as never)

    openFileTab('src/app.ts:12')

    expect(useActivityPanelStore.getState().showPanel).toBe(true)
    expect(useActivityPanelStore.getState().revealedForTab).toBe(true)
    expect(addPanel).toHaveBeenCalledWith(expect.objectContaining({
      id: 'file:src/app.ts',
      title: 'app.ts',
      params: { filePath: 'src/app.ts' },
    }))
  })
})

describe('maximizeActivityPanel', () => {
  beforeEach(() => {
    useActivityPanelStore.setState({ showPanel: false, hasPanels: true, maximized: false, maximizedGroupId: null })
  })

  it('shows the activity area and maximizes the active Dockview group', () => {
    const maximize = vi.fn()
    const group = { id: 'group-a', panels: [] }
    const panel = {
      id: 'browser-a',
      group,
      api: { isMaximized: () => false, maximize, exitMaximized: vi.fn() },
    }
    setDockApi({ panels: [panel], groups: [group], activePanel: panel } as never)

    maximizeActivityPanel()

    expect(maximize).toHaveBeenCalledOnce()
    expect(useActivityPanelStore.getState()).toMatchObject({
      showPanel: true,
      hasPanels: true,
      maximized: true,
      maximizedGroupId: 'group-a',
    })
  })

  it('toggles the maximized group from the tab action', () => {
    let maximized = false
    const maximize = vi.fn(() => { maximized = true })
    const exitMaximized = vi.fn(() => { maximized = false })
    const group = { id: 'group-a', panels: [] }
    const panel = {
      id: 'browser-a',
      group,
      api: { isMaximized: () => maximized, maximize, exitMaximized },
    }
    setDockApi({ panels: [panel], groups: [group], activePanel: panel } as never)

    toggleMaximizedActivityGroup('browser-a')
    expect(useActivityPanelStore.getState().maximizedGroupId).toBe('group-a')

    toggleMaximizedActivityGroup('browser-a')

    expect(exitMaximized).toHaveBeenCalledOnce()
    expect(useActivityPanelStore.getState().maximizedGroupId).toBeNull()
  })
})

describe('opening tabs while a group is maximized', () => {
  const targetGroup = { id: 'group-target', panels: [] as unknown[] }

  beforeEach(() => {
    useActivityPanelStore.setState({
      showPanel: true,
      side: 'left',
      panelWidth: 560,
      maximized: true,
      maximizedGroupId: targetGroup.id,
    })
    useBrowserStore.setState({ tabs: {}, slots: {} })
  })

  it('adds new tabs inside the maximized group even when a split was requested', () => {
    const addPanel = vi.fn()
    setDockApi({ panels: [], groups: [targetGroup], activePanel: undefined, addPanel } as never)

    openNewFileTab('src/new.ts', { direction: 'right' })
    openBrowserTab('example.com', 'browser-new')
    openMiniAppTab('app-a::proj', 'app-a', 'App A')

    expect(addPanel).toHaveBeenCalledTimes(3)
    for (const [options] of addPanel.mock.calls) {
      expect(options.position).toEqual({ referenceGroup: targetGroup, direction: 'within' })
    }
  })

  it('moves an existing duplicate tab out of a hidden group', () => {
    const moveTo = vi.fn()
    const setActive = vi.fn()
    const sourceGroup = { id: 'group-hidden', panels: [] }
    const panel = {
      id: 'file:src/existing.ts',
      group: sourceGroup,
      api: { moveTo, setActive },
    }
    setDockApi({ panels: [panel], groups: [targetGroup], activePanel: panel, addPanel: vi.fn() } as never)

    openFileTab('src/existing.ts')

    expect(moveTo).toHaveBeenCalledWith({ group: targetGroup, index: 0, skipSetActive: false })
    expect(setActive).toHaveBeenCalledOnce()
  })
})

describe('mosaic-opened panels survive the return to single', () => {
  function fakeDock() {
    const panels: { id: string; api: { setActive: () => void; close: () => void } }[] = []
    const addPanel = vi.fn((spec: { id: string }) => {
      panels.push({ id: spec.id, api: { setActive: vi.fn(), close: vi.fn() } })
    })
    setDockApi({ panels, activePanel: undefined, addPanel } as never)
    return { panels, addPanel }
  }

  beforeEach(() => {
    useActivityPanelStore.setState({ showPanel: false, side: 'left', panelWidth: 560 })
    useBrowserStore.setState({ tabs: {}, slots: {} })
    replayMosaicOpenedPanels() // reset any recording state from prior tests
  })

  it('replays a browser opened during mosaic after the exit restore clobbers the dock', () => {
    const dock = fakeDock()
    beginMosaicRecording()

    openBrowserTab('example.com', 'browser-x')
    expect(dock.addPanel).toHaveBeenCalledTimes(1)
    expect(useBrowserStore.getState().tabs['browser-x']).toBeTruthy()

    // Simulate mosaic exit: restore clobbers the live dock, then we replay.
    dock.panels.length = 0
    useActivityPanelStore.setState({ showPanel: false })

    replayMosaicOpenedPanels()

    expect(dock.panels.some((p) => p.id === 'browser-x')).toBe(true)
    expect(useActivityPanelStore.getState().showPanel).toBe(true)
  })

  it('preserves an agent-opened browser as non-revealing when mosaic exits', () => {
    const dock = fakeDock()
    beginMosaicRecording()

    openBrowserTab('example.com', 'browser-agent', null, { reveal: false })
    dock.panels.length = 0
    replayMosaicOpenedPanels()

    expect(dock.panels.some((panel) => panel.id === 'browser-agent')).toBe(true)
    expect(useActivityPanelStore.getState().showPanel).toBe(false)
  })

  it('replays a mini-app opened during mosaic', () => {
    const dock = fakeDock()
    beginMosaicRecording()

    openMiniAppTab('app-a::proj', 'app-a', 'App A')
    expect(dock.addPanel).toHaveBeenCalledTimes(1)

    dock.panels.length = 0
    replayMosaicOpenedPanels()

    expect(dock.panels.some((p) => p.id === 'miniapp-app-a::proj')).toBe(true)
  })

  it('does not replay a browser that was closed during mosaic', () => {
    const dock = fakeDock()
    beginMosaicRecording()

    openBrowserTab('example.com', 'browser-x')
    closeBrowserTab('browser-x')

    dock.panels.length = 0
    replayMosaicOpenedPanels()

    expect(dock.panels.some((p) => p.id === 'browser-x')).toBe(false)
  })

  it('records nothing when a browser is opened outside mosaic', () => {
    const dock = fakeDock()
    openBrowserTab('example.com', 'browser-y')

    dock.panels.length = 0
    replayMosaicOpenedPanels()

    expect(dock.panels.length).toBe(0)
  })
})

describe('Cmd/Ctrl+click opens a browser tab in the background', () => {
  function fakeDock() {
    const panels: { id: string; api: { setActive: ReturnType<typeof vi.fn>; close: () => void } }[] = []
    const addPanel = vi.fn((spec: { id: string }) => {
      panels.push({ id: spec.id, api: { setActive: vi.fn(), close: vi.fn() } })
    })
    setDockApi({ panels, activePanel: undefined, addPanel } as never)
    return { panels, addPanel }
  }

  beforeEach(() => {
    useActivityPanelStore.setState({ showPanel: false, side: 'left', panelWidth: 560 })
    useBrowserStore.setState({ tabs: {}, slots: {} })
  })

  it('adds the new panel inactive so focus stays on the current tab', () => {
    const dock = fakeDock()

    openBrowserTab('example.com', 'browser-bg', null, { background: true })

    expect(dock.addPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'browser-bg', inactive: true }))
  })

  /**
   * ⌘T should land the caret in the address bar, Chrome-style. The panel's React
   * content only mounts after addPanel returns, so the open queues the intent and
   * the omnibox claims it — which means the queue itself is the contract to pin.
   */
  describe('address-bar focus handoff', () => {
    it('queues the omnibox for a blank tab the user opened in the foreground', () => {
      fakeDock()

      openBrowserTab('about:blank', 'browser-blank')

      expect(claimNewTabOmniboxFocus('browser-blank')).toBe(true)
    })

    it('is single-shot, so a remount does not re-steal the caret', () => {
      fakeDock()
      openBrowserTab('about:blank', 'browser-once')

      expect(claimNewTabOmniboxFocus('browser-once')).toBe(true)
      expect(claimNewTabOmniboxFocus('browser-once')).toBe(false)
    })

    it('leaves a tab opened at a URL alone — the page is what you came for', () => {
      fakeDock()

      openBrowserTab('example.com', 'browser-url')

      expect(claimNewTabOmniboxFocus('browser-url')).toBe(false)
    })

    it.each([
      ['background (Cmd+click)', { background: true }],
      ['agent automation', { reveal: false }],
    ])('does not queue for a %s open', (_label, opts) => {
      fakeDock()

      openBrowserTab('about:blank', 'browser-quiet', null, opts)

      expect(claimNewTabOmniboxFocus('browser-quiet')).toBe(false)
    })
  })

  it('does not steal focus when the background target tab already exists', () => {
    const dock = fakeDock()
    openBrowserTab('example.com', 'browser-bg')
    const created = dock.panels.find((p) => p.id === 'browser-bg')!
    created.api.setActive.mockClear()

    openBrowserTab('example.com', 'browser-bg', null, { background: true })

    expect(created.api.setActive).not.toHaveBeenCalled()
  })
})

describe('browser tabs stay confined to their owner session', () => {
  function fakeDock() {
    const panels: { id: string; api: { setActive: () => void; close: () => void } }[] = []
    const addPanel = vi.fn((spec: { id: string }) => {
      panels.push({ id: spec.id, api: { setActive: vi.fn(), close: vi.fn() } })
    })
    setDockApi({ panels, activePanel: undefined, addPanel } as never)
    return { panels, addPanel }
  }

  beforeEach(() => {
    useActivityPanelStore.setState({ showPanel: false, side: 'left', panelWidth: 560 })
    useBrowserStore.setState({ tabs: {}, slots: {} })
    setCurrentSessionIdGetter(() => 'sess-visible')
  })

  afterEach(() => {
    setCurrentSessionIdGetter(null)
  })

  it('registers a background tab without adding it to the on-screen dock', () => {
    const dock = fakeDock()

    // sess-hidden's agent opens a tab while the user is viewing sess-visible.
    openBrowserTab('example.com', 'browser-bg', 'sess-hidden')

    expect(useBrowserStore.getState().tabs['browser-bg']).toMatchObject({ owner: 'sess-hidden' })
    expect(dock.addPanel).not.toHaveBeenCalled()
    expect(useActivityPanelStore.getState().showPanel).toBe(false)
  })

  it('adds a tab to the live dock when its owner is the on-screen session', () => {
    const dock = fakeDock()

    openBrowserTab('example.com', 'browser-fg', 'sess-visible')

    expect(dock.addPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'browser-fg' }))
    expect(useActivityPanelStore.getState().showPanel).toBe(true)
  })

  it('keeps the activity panel collapsed for an agent-opened browser tab', () => {
    const dock = fakeDock()

    openBrowserTab('example.com', 'browser-agent', 'sess-visible', { reveal: false })

    expect(dock.addPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'browser-agent' }))
    expect(useActivityPanelStore.getState().showPanel).toBe(false)
  })

  it('materializes a background tab into its owner panel on restore, skipping foreign and existing panels', () => {
    const dock = fakeDock()
    openBrowserTab('example.com', 'browser-bg', 'sess-hidden')
    openBrowserTab('other.com', 'browser-foreign', 'sess-other')
    expect(dock.addPanel).not.toHaveBeenCalled()

    materializeOwnedBrowserTabs('sess-hidden')

    expect(dock.panels.map((p) => p.id)).toEqual(['browser-bg'])
    expect(useActivityPanelStore.getState().showPanel).toBe(false)

    // Idempotent: a second restore does not duplicate the already-present panel.
    materializeOwnedBrowserTabs('sess-hidden')
    expect(dock.panels.map((p) => p.id)).toEqual(['browser-bg'])
  })
})

describe('agent terminal tabs stay confined to their owner session', () => {
  type FakePanel = { id: string; params?: { terminalId?: string }; api: { setActive: () => void; close: () => void } }
  function fakeDock(initial: FakePanel[] = []) {
    const panels: FakePanel[] = initial.map((panel) => ({
      ...panel,
      api: { setActive: vi.fn(), close: vi.fn(() => { panels.splice(panels.findIndex((p) => p.id === panel.id), 1) }) },
    }))
    const addPanel = vi.fn((spec: { id: string; params?: { terminalId?: string } }) => {
      panels.push({ id: spec.id, params: spec.params, api: { setActive: vi.fn(), close: vi.fn() } })
    })
    setDockApi({ panels, activePanel: undefined, addPanel } as never)
    return { panels, addPanel }
  }
  const list = vi.fn()

  beforeEach(() => {
    useActivityPanelStore.setState({ showPanel: false, side: 'left', panelWidth: 560 })
    setCurrentSessionIdGetter(() => 'sess-visible')
    list.mockReset()
    Object.defineProperty(window, 'terminal', { configurable: true, value: { list } })
  })

  afterEach(() => {
    setCurrentSessionIdGetter(null)
  })

  it('does not dock a tab whose owner is not the on-screen session', () => {
    const dock = fakeDock()

    revealTerminalTabInActivity({ terminalId: 't-bg', agentSessionId: 'sess-hidden' }, { reveal: false })

    expect(dock.addPanel).not.toHaveBeenCalled()
    expect(useActivityPanelStore.getState().showPanel).toBe(false)
  })

  it('docks a tab owned by the on-screen session without opening the panel', () => {
    const dock = fakeDock()

    revealTerminalTabInActivity({ terminalId: 't-fg', agentSessionId: 'sess-visible' }, { reveal: false })

    expect(dock.addPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'terminal-t-fg', params: { terminalId: 't-fg' } }))
    expect(useActivityPanelStore.getState().showPanel).toBe(false)
  })

  it('materializes running owned tabs on restore and drops dock tabs whose PTY died off screen', async () => {
    const dock = fakeDock([{ id: 'terminal-t-dead', params: { terminalId: 't-dead' }, api: { setActive: vi.fn(), close: vi.fn() } }])
    list.mockResolvedValue([
      { terminalId: 't-bg', status: 'running', agentSessionId: 'sess-visible', title: 'bun' },
      { terminalId: 't-exited', status: 'exited', agentSessionId: 'sess-visible' },
      { terminalId: 't-foreign', status: 'running', agentSessionId: 'sess-other' },
      { terminalId: 't-user', status: 'running' },
    ])

    materializeOwnedTerminalTabs('sess-visible')
    await vi.waitFor(() => expect(dock.panels.map((p) => p.id)).toEqual(['terminal-t-bg']))
    expect(useActivityPanelStore.getState().showPanel).toBe(false)

    // Idempotent: a second restore does not duplicate the already-present panel.
    materializeOwnedTerminalTabs('sess-visible')
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    expect(dock.panels.map((p) => p.id)).toEqual(['terminal-t-bg'])
  })

  it("docks a tab this desktop opened for a node's session when that session is on screen", async () => {
    useMultiHostSidebarStore.setState({ environments: [{ environmentId: 'env-node', connectionId: 'cli-1', label: 'node', kind: 'cli-node', connection: 'connected', projectsStatus: 'ready', projectsError: null, checkouts: [] }] })
    setCurrentSessionIdGetter(() => remoteSessionKey('cli-1', 'sess-1'))
    try {
      const dock = fakeDock()
      const item = { terminalId: 't-routed', status: 'running', agentSessionId: routedTerminalOwner('env-node', 'sess-1') }
      revealTerminalTabInActivity(item, { reveal: false })
      expect(dock.addPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'terminal-t-routed' }))

      dock.panels.splice(0)
      list.mockResolvedValue([item])
      materializeOwnedTerminalTabs(remoteSessionKey('cli-1', 'sess-1'))
      await vi.waitFor(() => expect(dock.panels.map((p) => p.id)).toEqual(['terminal-t-routed']))
    } finally {
      useMultiHostSidebarStore.setState({ environments: [] })
    }
  })

  it('leaves the dock alone when the user switched sessions before the list arrived', async () => {
    const dock = fakeDock()
    let resolve: (items: unknown[]) => void = () => {}
    list.mockReturnValue(new Promise((r) => { resolve = r }))

    materializeOwnedTerminalTabs('sess-visible')
    setCurrentSessionIdGetter(() => 'sess-other')
    resolve([{ terminalId: 't-bg', status: 'running', agentSessionId: 'sess-visible' }])
    await Promise.resolve()
    await Promise.resolve()

    expect(dock.addPanel).not.toHaveBeenCalled()
  })
})

describe('openDeviceTab', () => {
  beforeEach(() => {
    useDeviceInstanceStore.setState({ byId: {} })
    Object.defineProperty(window, 'environment', {
      configurable: true,
      value: { deviceRelease: vi.fn() },
    })
  })

  /**
   * The bug this whole model exists for.
   *
   * The panel id used to be `ios-simulator-${sessionId}`, so the second "+ → Device"
   * found the first tab and merely re-activated it. A user testing a client build
   * against a merchant build could not open the second emulator at all.
   */
  it('opens a second tab in the same session rather than re-activating the first', () => {
    const addPanel = vi.fn()
    const setActive = vi.fn()
    const panels: { id: string; api: { setActive: typeof setActive }; group: { id: string } }[] = []
    setDockApi({
      panels,
      activePanel: undefined,
      addPanel: (options: { id: string }) => {
        addPanel(options)
        panels.push({ id: options.id, api: { setActive }, group: { id: 'g1' } })
      },
    } as never)

    const first = openDeviceTab('session-1', 'Device')
    const second = openDeviceTab('session-1', 'Device')

    expect(second).not.toBe(first)
    expect(addPanel).toHaveBeenCalledTimes(2)
    expect(setActive).not.toHaveBeenCalled()
    expect(Object.keys(useDeviceInstanceStore.getState().byId)).toHaveLength(2)
  })

  it('releases only the closed tab\'s device, leaving the session\'s other one alone', () => {
    const close = vi.fn()
    const panels: { id: string; api: { close: typeof close } }[] = []
    setDockApi({
      panels,
      activePanel: undefined,
      addPanel: (options: { id: string }) => { panels.push({ id: options.id, api: { close } }) },
    } as never)

    const first = openDeviceTab('session-1', 'Device')
    const second = openDeviceTab('session-1', 'Device')
    useDeviceInstanceStore.getState().point(first, 'ios-sim:sim-1')
    useDeviceInstanceStore.getState().point(second, 'android:emulator-5554')

    closeDeviceTab(first)

    expect(window.environment.deviceRelease).toHaveBeenCalledExactlyOnceWith('ios-sim:sim-1')
    expect(useDeviceInstanceStore.getState().byId[second]?.deviceId).toBe('android:emulator-5554')
  })
})

describe('layout swaps vs. real closes', () => {
  it('flags a snapshot restore so removal listeners can tell a stash from a close', () => {
    const seen: boolean[] = []
    setDockApi({
      panels: [],
      activePanel: undefined,
      fromJSON: () => { seen.push(isLayoutSwapping()) },
      clear: () => { seen.push(isLayoutSwapping()) },
    } as never)

    applyDockSnapshot({ grid: {} } as never)
    applyDockSnapshot(null)

    // True only while dockview is tearing the layout down and rebuilding it...
    expect(seen).toEqual([true, true])
    // ...and never leaks past that, or a genuine close would be ignored.
    expect(isLayoutSwapping()).toBe(false)
  })

  it('clears the flag even when dockview throws mid-restore', () => {
    setDockApi({
      panels: [],
      activePanel: undefined,
      fromJSON: () => { throw new Error('corrupt layout') },
    } as never)

    expect(() => applyDockSnapshot({ grid: {} } as never)).toThrow('corrupt layout')
    expect(isLayoutSwapping()).toBe(false)
  })
})

describe('closeGhostSideChatPanel', () => {
  function seedSideChatPanel(sessionId: string | undefined) {
    const close = vi.fn()
    setDockApi({
      panels: [{ id: 'side-chat', params: sessionId ? { sessionId } : undefined, api: { close } }],
      activePanel: undefined,
    } as never)
    return close
  }

  it('drops a restored tab whose session was replaced while the layout was parked', () => {
    const close = seedSideChatPanel('old-side-chat')

    closeGhostSideChatPanel((sessionId) => sessionId === 'live-side-chat')

    expect(close).toHaveBeenCalled()
  })

  it('keeps the tab of the side chat that is actually open', () => {
    const close = seedSideChatPanel('live-side-chat')

    closeGhostSideChatPanel((sessionId) => sessionId === 'live-side-chat')

    expect(close).not.toHaveBeenCalled()
  })
})

describe('side-chat panel width', () => {
  function fakeDock(panels: unknown[] = []) {
    const addPanel = vi.fn()
    setDockApi({ panels, activePanel: undefined, addPanel } as never)
    return addPanel
  }

  beforeEach(() => {
    useActivityPanelStore.setState({ showPanel: false, side: 'left', panelWidth: 900 })
  })

  afterEach(() => {
    // The module remembers the pre-side-chat width; drain it so one case cannot
    // restore a width into the next.
    restorePanelWidthAfterSideChat()
  })

  it('pins the panel to its minimum when a side chat opens', () => {
    fakeDock()

    openSideChatTab('/p', 's1', 'Side Chat')

    expect(useActivityPanelStore.getState().panelWidth).toBe(400)
  })

  it('hands the previous width back when the side chat closes', () => {
    fakeDock()
    openSideChatTab('/p', 's1', 'Side Chat')

    restorePanelWidthAfterSideChat()

    expect(useActivityPanelStore.getState().panelWidth).toBe(900)
  })

  it('keeps a width the user chose while the side chat was open', () => {
    fakeDock()
    openSideChatTab('/p', 's1', 'Side Chat')
    useActivityPanelStore.getState().setPanelWidthByUser(720)

    restorePanelWidthAfterSideChat()

    expect(useActivityPanelStore.getState().panelWidth).toBe(720)
  })

  it('does not shrink again when the same side chat is only re-surfaced', () => {
    const setActive = vi.fn()
    fakeDock([{ id: 'side-chat', params: { sessionId: 's1' }, api: { setActive, close: vi.fn() } }])

    openSideChatTab('/p', 's1', 'Side Chat')

    expect(setActive).toHaveBeenCalledOnce()
    expect(useActivityPanelStore.getState().panelWidth).toBe(900)
  })
})

describe('launchInGroup', () => {
  /**
   * Dockview resolves an `addPanel` that carries no `position` against its own
   * `activeGroup` (dockviewComponent `_doAddPanel`: `else referenceGroup =
   * this.activeGroup`). The fake models that rule so the test can assert where a
   * tab actually lands rather than which arguments happened to be passed.
   */
  function seedTwoGroupDock() {
    let activeGroupId = 'group-a'
    const makeGroup = (id: string) => ({
      id,
      panels: [],
      api: {
        get isActive() { return activeGroupId === id },
        setActive: () => { activeGroupId = id },
      },
    })
    const groups = [makeGroup('group-a'), makeGroup('group-b')]
    const landings: string[] = []
    setDockApi({
      panels: [],
      groups,
      activePanel: undefined,
      addPanel: (options: { position?: { referenceGroup?: { id: string } } }) => {
        landings.push(options.position?.referenceGroup?.id ?? activeGroupId)
      },
    } as never)
    return { groups, landings }
  }

  beforeEach(() => {
    useActivityPanelStore.setState({ showPanel: false, maximized: false, maximizedGroupId: null })
    useBrowserStore.setState({ tabs: {}, slots: {} })
    setCurrentSessionIdGetter(null)
  })

  it('opens the tab in the group the launcher belongs to, not the one holding the active tab', () => {
    const { groups, landings } = seedTwoGroupDock()

    launchInGroup(groups[1] as never, () => openBrowserTab('example.com', 'browser-from-b'))

    expect(landings).toEqual(['group-b'])
  })

  it('falls back to the active group for a launcher that owns none, as ⌘T does', () => {
    const { landings } = seedTwoGroupDock()

    launchInGroup(undefined, () => openBrowserTab('example.com', 'browser-from-keyboard'))

    expect(landings).toEqual(['group-a'])
  })
})

describe('closeGhostRoomHomePanels', () => {
  it('keeps a group\'s Home tab only in that group\'s own layout', () => {
    const closeOwn = vi.fn()
    const closeOther = vi.fn()
    const closeBrowser = vi.fn()
    setDockApi({
      panels: [
        { id: 'room-home:r1', api: { close: closeOwn } },
        { id: 'room-home:r2', api: { close: closeOther } },
        { id: 'browser-1', api: { close: closeBrowser } },
      ],
      activePanel: undefined,
    } as never)

    closeGhostRoomHomePanels('room:r1')

    expect(closeOwn).not.toHaveBeenCalled()
    expect(closeOther).toHaveBeenCalled()
    expect(closeBrowser).not.toHaveBeenCalled()
  })

  it('drops a group\'s Home tab parked in a bot session\'s layout', () => {
    const close = vi.fn()
    setDockApi({ panels: [{ id: 'room-home:r1', api: { close } }], activePanel: undefined } as never)

    closeGhostRoomHomePanels('session-1')

    expect(close).toHaveBeenCalled()
  })
})

describe('openBotBehaviorsTab and openBotActionsTab', () => {
  it('opens bot behaviors and actions tabs without maximizing', () => {
    const maximize = vi.fn()
    const panels: Array<{ id: string; group: { id: string }; api: { isMaximized: () => boolean; maximize: typeof maximize } }> = []
    const addPanel = vi.fn((opts: { id: string }) => {
      panels.push({
        id: opts.id,
        group: { id: 'group-a' },
        api: { isMaximized: () => false, maximize },
      })
    })
    setDockApi({ panels, groups: [{ id: 'group-a', panels }], activePanel: undefined, addPanel } as never)

    openBotBehaviorsTab('bot-1', 'Behaviors')
    openBotActionsTab('bot-1', 'Actions')

    expect(addPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'bot-behaviors:bot-1', component: 'bot-behaviors' }))
    expect(addPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'bot-actions:bot-1', component: 'bot-actions' }))
    expect(maximize).not.toHaveBeenCalled()
    expect(useActivityPanelStore.getState().maximized).toBe(false)
    expect(useActivityPanelStore.getState().maximizedGroupId).toBeNull()
  })
})
