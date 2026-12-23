import { useEffect, useLayoutEffect, useCallback, useRef, useState, useSyncExternalStore, lazy, Suspense } from 'react'
import { flushSync } from 'react-dom'
import { SquareTerminal, LayoutGrid, Minimize2, PanelLeft, PanelRight, PanelLeftDashed, PanelRightDashed } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { WindowLayoutControls, useLayoutControlsWidth } from '@/components/coding/LayoutToggle'
import { ChatPanel } from '@/components/chat/ChatPanel'
import { getModChromeScheme, getModChromeTint, subscribeModChromeTint } from '@/components/chat/mod/mod-chrome-tint'
import { requestHarnessScheme } from '@/lib/mod-ui/mod-harness-scheme'
import { CodingWorkspace } from '@/components/coding/CodingWorkspace'
import { ActivityPanel } from '@/components/activity/ActivityPanel'
import { ChatFloatDropOverlay } from '@/components/activity/ChatFloatDropOverlay'
import { useActivityPanelOnScreen } from '@/hooks/useActivityPanelOnScreen'
import { SideChatConfirmDialog } from '@/components/chat/SideChatConfirmDialog'
import { RoomPane } from '@/components/rooms/RoomPane'
import { useRooms } from '@/components/rooms/use-rooms'
import { IdentityMigrationDialog } from '@/components/IdentityMigrationDialog'
import { openBrowserTab, openBotHomeTab, openBotSettingsTab, openRoomHomeTab, roomLayoutKey, botPanelLayoutKey, closeForeignBotHomeTabs, dockSessionId, getDockApi, beginMosaicRecording, replayMosaicOpenedPanels } from '@/lib/activity/activity-panel-api'
import { BotHomePanel } from '@/components/bots/BotHomePanel'
import { findActiveBot, isBotDmSession, useActiveBot } from '@/components/bots/use-active-bot'
import { useBots } from '@/components/sidebar/use-bots'
import { switchToProjectSession } from '@/stores/chat-store/helpers/switch-to-session'
import { restoreFromMaximizedBotSession, useBotSessionMaximizeStore } from '@/stores/bot-session-maximize'
import { useMosaicStore } from '@/stores/mosaic'
import { MosaicDropZone } from '@/components/mosaic/MosaicDropZone'
import { MosaicDropPreview } from '@/components/mosaic/MosaicDropPreview'
import { measureMin } from '@/lib/mosaic/mosaic-tree'
import { AppSidebar } from '@/components/sidebar/AppSidebar'
import { SidebarFrame } from '@/components/sidebar/SidebarFrame'
import { WindowsTitleBar } from '@/components/shell/WindowsTitleBar'
import { WindowCloseDialogHost } from '@/components/shell/WindowCloseDialog'
import { WindowsCaptionControls } from '@/components/shell/WindowsCaptionControls'
import { useWindowChromeSync } from '@/hooks/useWindowChromeSync'
import { StartupPage } from '@/components/onboarding/StartupPage'
import { SetupPage } from '@/components/onboarding/SetupPage'
import { OnboardingPage } from '@/components/onboarding/OnboardingPage'
import { HarnessAlignPage } from '@/components/onboarding/HarnessAlignPage'
import { ExternalLinkConfirm } from '@/components/ExternalLinkConfirm'
import { CodeCommentNoteHost } from '@/components/annotations/CodeCommentNoteHost'
import { ImageAIEditorHost } from '@/components/chat/image-ai-editor/ImageAIEditorHost'
import { MiniAppClipboardGuard } from '@/components/MiniAppClipboardGuard'
import { MiniAppMediaIndicator } from '@/components/miniapp/MiniAppMediaIndicator'
import { MiniWindowHeader } from '@/components/shell/MiniWindowApp'
import { MiniAppHostLayer } from '@/components/miniapp/MiniAppHostLayer'
import { McpAppHostLayer } from '@/components/mcp-apps/McpAppHostLayer'
import { BrowserHostLayer } from '@/components/browser/BrowserHostLayer'
import { DeviceHostLayer } from '@/components/device/DeviceHostLayer'
import { Z } from '@/lib/z-layers'
import { ComputerUseHostLayer } from '@/components/computer-use/ComputerUseHostLayer'
import { DebugPanel } from '@/components/DebugPanel'
import { useResizeHandle } from '@/hooks/useResizeHandle'
import { useAgentEvents } from '@/hooks/useAgentEvents'
import { useFullscreen } from '@/hooks/useFullscreen'
import { useReactScan } from '@/hooks/useReactScan'
import { useAgentViewfinder } from '@/hooks/useAgentViewfinder'
import { GitAutoRefresh } from '@/hooks/useGitAutoRefresh'
import { useTheme } from '@/hooks/useTheme'
import { useHarnessTheme } from '@/hooks/useHarnessTheme'
import { useMiniAppRemoteActions } from '@/hooks/useMiniAppRemoteActions'
import { useMiniAppContextConsumedRelay } from '@/hooks/useContextConsumedEvent'
import { useMobileUploadToasts } from '@/hooks/useMobileUploadToasts'
import { useMobileConnectionToasts } from '@/hooks/useMobileConnectionToasts'
import { useAppStore, startProjectMirror } from '@/stores/app'
import { useGlobalSearchStore } from '@/stores/global-search'
import { FOLD_PANEL_MS, selectMiniDriven, selectPanelsFolded, useWindowMiniModeStore } from '@/stores/window-mini-mode'
import { useDevToolsStore } from '@/stores/dev-tools'
import { selectPanelFillsWindow, useActivityPanelStore } from '@/stores/activity-panel'
import { useActivityViewStateStore } from '@/stores/activity-view-state'
import { useTerminalPanel } from '@/hooks/useTerminalPanel'
import { useTerminalStore } from '@/stores/terminal'
import { useActiveSession, useChatStore } from '@/stores/chat'
import { SessionTitleAnimated } from '@/components/sidebar/AnimatedSessionTitle'
import { HeaderSessionMenu } from '@/components/chat/HeaderSessionMenu'
import { CodexConversationViewToggle } from '@/components/chat/realtime/CodexConversationViewToggle'
import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { resolveProvider } from '@/stores/chat-store/helpers/provider-routing'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { SlotList, SlotScopeProvider } from '@superone/ui-slots/react'
import { ClientKernelProvider } from '@superone/client-kernel/react'
import { PluginSlotErrorBoundary } from '@/lib/ui-slots'
import { bindDesktopLayoutAdapter, createKeybindingContextFromEvent, getAppClientKernel } from '@/lib/client-kernel'
import { useSettingsStore } from '@/stores/settings'
import { useShallow } from 'zustand/react/shallow'
import { cn } from '@superone/ui/lib/utils'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@superone/ui/components/ui/tooltip'
import { CommandShortcut } from '@superone/ui/components/ui/command'
import { startAnalytics } from '@/lib/analytics'
import { applyCrispText } from '@/lib/font-smoothing'
import { preloadFileHighlighter } from '@/lib/diff-utils'
import { ACTIVITY_PANEL_TRANSITION, CARD_HEADER_CHROME, LAYOUT, maxPanelWidth, maxSidebarWidth } from '@/lib/layout-constants'
import { cancelSidebarChatLock, setActivityPanelShown, toggleSidebar } from '@/lib/layout-actions'
import { scheduleAllSlotBounds } from '@/hooks/useSlotBounds'
import { projectSessionKey } from '@superone/shared/remote-resource-key'

export { LAYOUT }

const { MIN_MAIN, MIN_SIDEBAR, MAX_SIDEBAR, MIN_AP, CARD_GUTTER } = LAYOUT
const ENTER_ANIMATION = { animation: 'fade-in 300ms ease-out' }

const SettingsLayout = lazy(() => import('@/components/settings/SettingsLayout').then((m) => ({ default: m.SettingsLayout })))
const GlobalSearchDialog = lazy(() => import('@/components/search/GlobalSearchDialog').then((m) => ({ default: m.GlobalSearchDialog })))

function AppContent(): React.JSX.Element {
  useAgentEvents()
  useHarnessTheme()
  useMobileUploadToasts()
  useMobileConnectionToasts()
  useMiniAppRemoteActions()
  useMiniAppContextConsumedRelay()
  // Native Computer Use frames enter the same renderer-owned viewfinder used by the
  // browser and device previews.
  useAgentViewfinder()
  const devReactScan = useDevToolsStore((s) => s.reactScan)
  useReactScan(devReactScan)
  useTheme()
  const { t } = useTranslation()
  const { view, currentFolder, showSidebar, sidebarWidth, setSidebarWidth } = useAppStore(useShallow((s) => ({ view: s.view, currentFolder: s.currentFolder, showSidebar: s.showSidebar, sidebarWidth: s.sidebarWidth, setSidebarWidth: s.setSidebarWidth })))
  const liquidGlass = useAppStore((s) => s.liquidGlass)
  const { open: terminalOpen, toggle: toggleTerminal, setOpen: setTerminalOpen } = useTerminalPanel()
  const hasTerminals = useTerminalStore(
    (s) => (currentFolder ? (s.byProject[currentFolder]?.tabs.length ?? 0) : 0) > 0,
  )
  const showActivityPanel = useActivityPanelStore((s) => s.showPanel)
  const activitySide = useActivityPanelStore((s) => s.side)
  const hasActivityPanels = useActivityPanelStore((s) => s.hasPanels)
  const activityMaximized = useActivityPanelStore((s) => s.maximized)
  const activityFillsWindow = useActivityPanelStore(selectPanelFillsWindow)
  const lockedChatWidth = useActivityPanelStore((s) => s.lockedChatWidth)
  // Whether the panel is really on screen — `showPanel` alone misses the mosaic and
  // mini-window-fold hides. See the hook for why the two must never drift apart.
  const activityOnScreen = useActivityPanelOnScreen()
  const mosaicMode = useMosaicStore((s) => s.mode)
  const mosaicRoot = useMosaicStore((s) => s.root)
  const canRestoreMosaic = useMosaicStore((s) => s.lastLayout !== null)
  const draggingSession = useMosaicStore((s) => s.draggingSession)
  const isFullscreen = useFullscreen()
  const isMac = window.app.platform === 'darwin'
  const isWindows = window.app.platform === 'win32'
  const cardTopMargin = isFullscreen ? 'mt-0' : 'mt-[5px]'
  const shellRef = useRef<HTMLDivElement>(null)
  useWindowChromeSync(shellRef)
  // The app fades in once, when it first leaves the loading screen.
  const [entering, setEntering] = useState(true)
  const onEnterAnimationEnd = (event: React.AnimationEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) setEntering(false)
  }

  // Collapse/expand the activity panel while keeping browsers & mini-apps mounted
  // (showPanel just hides the host layers, same as mosaic mode). No-op in mosaic,
  // which force-hides the panel and owns the layout itself.
  const sessionId = useActiveSession((s) => s._activeSessionId ?? s.session?.sessionId ?? '')
  const activeBot = useActiveBot()
  const isBotSession = isBotDmSession(activeBot, sessionId)
  const openRoomId = useAppStore((s) => s.openRoomId)
  const viewingBotId = useAppStore((s) => s.viewingBotId)
  const botHomeOnlyId = useAppStore((s) => s.botHomeOnlyId)
  const viewingBotLanding = useAppStore((s) => s.viewingBotLanding)
  const experimentalBotsEnabled = useAppStore((s) => Boolean(s.experimentalBotsEnabled))
  const bots = useBots(experimentalBotsEnabled)
  const isRoomActive = Boolean(openRoomId && experimentalBotsEnabled)
  const botHomeOnly = Boolean(botHomeOnlyId && experimentalBotsEnabled && !isRoomActive)
  const botHomeOnlyBot = botHomeOnly ? bots.find((bot) => bot.id === botHomeOnlyId) ?? null : null
  const rooms = useRooms(isRoomActive)
  const activeRoom = isRoomActive ? rooms.find((room) => room.id === openRoomId) ?? null : null
  // viewingBotId keeps the panel up while the Home Thread is still starting,
  // or when the bot's computer has not enabled its harness.
  const isBotPanelMode = isBotSession || isRoomActive || Boolean(viewingBotId && experimentalBotsEnabled)
  useLayoutEffect(() => {
    const prevSide = useActivityPanelStore.getState().side
    useActivityPanelStore.getState().setSideMode(isBotPanelMode ? 'bot' : 'session')
    if (useActivityPanelStore.getState().side !== prevSide) {
      scheduleAllSlotBounds()
    }
  }, [isBotPanelMode])
  const maximizedBotReturn = useBotSessionMaximizeStore((s) => s.returnTarget)
  const showRestoreToBot = Boolean(maximizedBotReturn && maximizedBotReturn.workSessionId === sessionId)
  const toggleActivityPanel = useCallback(() => {
    if (useMosaicStore.getState().mode === 'mosaic') return
    const next = !useActivityPanelStore.getState().showPanel
    if (next && isRoomActive && openRoomId && !getDockApi()?.panels.length) {
      openRoomHomeTab(openRoomId, activeRoom?.name ?? t('rooms.home.title'))
      return
    }
    if (next && activeBot && !getDockApi()?.panels.length) {
      openBotHomeTab(activeBot.id, activeBot.name)
      return
    }
    setActivityPanelShown(next)
  }, [activeBot, activeRoom?.name, isRoomActive, openRoomId, t])

  useEffect(() => {
    const unsub = window.app.onCodexSkillsChanged?.((event) => {
      void useChatStore.getState().refreshCodexSkills(event.projectPath)
    })
    return () => { unsub?.() }
  }, [])

  useEffect(() => {
    const kernel = getAppClientKernel()
    const unbindLayout = bindDesktopLayoutAdapter(kernel)
    let disposed = false
    let stop: (() => void) | undefined
    void import('@/harness-ui/dsh/plugin-loader').then(({ startDshPluginLoader }) => {
      if (disposed) return
      stop = startDshPluginLoader({ kernel })
    })
    return () => {
      disposed = true
      stop?.()
      unbindLayout()
    }
  }, [])

  // Persist unsent composers when the window is backgrounded or closing —
  // navigate-away promote only covers session switches, not quit-while-focused.
  useEffect(() => {
    let flushing = false
    const flush = () => {
      if (flushing) return
      flushing = true
      void import('@/stores/chat-store/helpers/draft-promote')
        .then(({ promoteAllUnsentDrafts }) => promoteAllUnsentDrafts(useChatStore.getState()))
        .finally(() => { flushing = false })
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  useEffect(() => {
    startProjectMirror(useChatStore)
    useAppStore.getState().loadRemoteConfig()
    useAppStore.getState().loadBrandHues()
    useSettingsStore.getState().loadDisabledSkills().catch((err) =>
      console.error('[skills] failed to load disabledSkills', err)
    )
    window.app.getAppSettings()
      .then((s) => {
        applyCrispText(s.crispText)
        if (s.analyticsEnabled) startAnalytics()
      })
      .catch((err) => console.error('[analytics] failed to load app settings', err))
    requestIdleCallback(() => preloadFileHighlighter())
  }, [])

  useEffect(() => {
    if (view === 'loading') {
      useAppStore.getState().continueToMain().catch(() => {
        useAppStore.setState({ view: 'setup' })
      })
    }
  }, [view])

  const sessionLayoutKey = useChatStore((s) => {
    const project = s.activeProject
    const sid = project ? s.projectSessions[project]?._activeSessionId : null
    return sid ? projectSessionKey(project, sid) : null
  })
  // A Bot Group, and a bot whose Home Thread is not open, keep their own tabs.
  // The chat session behind either one stays parked instead of sharing the panel.
  const activeLayoutKey = isRoomActive && openRoomId
    ? roomLayoutKey(openRoomId)
    : botHomeOnly && botHomeOnlyId
      ? botPanelLayoutKey(botHomeOnlyId)
      : sessionLayoutKey
  const prevSessionIdRef = useRef<string | null>(null)
  useEffect(() => {
    const prev = prevSessionIdRef.current
    if (prev === activeLayoutKey) return
    prevSessionIdRef.current = activeLayoutKey
    // Mosaic force-hides the global panel; parking that hidden state would
    // corrupt each tile's remembered panel/dock. Freeze per-session view state
    // while mosaic owns the layout — entry parks the seed, exit restores the tile.
    if (useMosaicStore.getState().mode === 'mosaic') return
    const view = useActivityViewStateStore.getState()
    if (prev) view.park(prev)
    if (activeLayoutKey) view.restore(activeLayoutKey)
  }, [activeLayoutKey])

  useEffect(() => {
    if (!activeLayoutKey || activeLayoutKey.startsWith('room:') || activeLayoutKey.startsWith('bot-panel:')) return
    if (dockSessionId() !== activeLayoutKey) return
    const owner = findActiveBot(bots, currentFolder, sessionId || null)
    const landingOwner = viewingBotLanding
      && projectSessionKey(viewingBotLanding.projectPath, viewingBotLanding.sessionId) === activeLayoutKey
      ? viewingBotLanding.botId
      : null
    closeForeignBotHomeTabs(owner?.id ?? landingOwner, new Set(bots.map((bot) => bot.id)))
  }, [activeLayoutKey, bots, currentFolder, sessionId, viewingBotLanding])

  useEffect(() => {
    const off = window.app.onUpdateEvent((event) => {
      useAppStore.getState().handleUpdateEvent(event)
    })
    // Subscribe first, then catch up: the startup check usually finishes before
    // this effect runs, and that event is never re-sent.
    void useAppStore.getState().syncUpdateState()
    return off
  }, [])

  useEffect(() => {
    return window.app.onNotificationActivate(({ sessionId, projectPath }) => {
      // No fallback when projectPath is missing: routing is the notification
      // payload's job, and a guess here would silently open the wrong chat.
      if (!projectPath) return
      void useChatStore.getState().switchToSession(projectPath, sessionId)
    })
  }, [])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!e.metaKey) return
      if (e.key === ',') {
        e.preventDefault()
        const { view, navigateTo } = useAppStore.getState()
        navigateTo(view === 'settings' ? 'main' : 'settings')
      } else if (e.key === 'j' && useMosaicStore.getState().mode === 'mosaic') {
        e.preventDefault()
        toggleTerminal()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [toggleTerminal])

  // New browser tab (⌘T / Ctrl+T). The renderer keydown covers app focus; the
  // IPC path fires when a browser <webview> has focus (guest keys never bubble
  // to the host, so main forwards the shortcut — see browser-popup-redirect.ts).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isBotSession) return
      const mod = isMac ? e.metaKey : e.ctrlKey
      if (!mod || e.shiftKey || e.altKey || e.key.toLowerCase() !== 't') return
      if (useAppStore.getState().view !== 'main') return
      const { showPanel, hasPanels } = useActivityPanelStore.getState()
      const inActivity = document.activeElement?.closest('[data-activity-inner],[data-browser-host],[data-miniapp-host]')
      if (!inActivity && !(showPanel && !hasPanels)) return
      e.preventDefault()
      openBrowserTab()
    }
    window.addEventListener('keydown', handler)
    const offIpc = window.app.onBrowserNewTabShortcut(() => {
      if (isBotSession) return
      const kernel = getAppClientKernel()
      if (!kernel.keybindings.dispatchShortcut('activity.newBrowserTab', createKeybindingContextFromEvent(null))) {
        openBrowserTab()
      }
    })
    return () => {
      window.removeEventListener('keydown', handler)
      offIpc()
    }
  }, [isMac, isBotSession])

  useEffect(() => {
    const triggerSearch = () => {
      const currentView = useAppStore.getState().view
      if (currentView !== 'main' && currentView !== 'settings') return
      useGlobalSearchStore.getState().toggleSearch()
    }
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const mod = isMac ? e.metaKey : e.ctrlKey
      if (!mod || e.shiftKey || e.altKey || e.code !== 'KeyK') return
      const currentView = useAppStore.getState().view
      if (currentView !== 'main' && currentView !== 'settings') return
      e.preventDefault()
      triggerSearch()
    }
    window.addEventListener('keydown', handler)
    const offIpc = window.app.onGlobalSearchShortcut?.(triggerSearch)
    return () => {
      window.removeEventListener('keydown', handler)
      offIpc?.()
    }
  }, [isMac])

  // ⌘B (Cmd/Ctrl+B) collapses/expands the activity panel; ⌘⌥B toggles the sidebar.
  // Uses e.code since Option remaps e.key to a symbol on macOS.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const mod = isMac ? e.metaKey : e.ctrlKey
      if (!mod || e.shiftKey || e.code !== 'KeyB') return
      if (e.altKey) {
        e.preventDefault()
        toggleSidebar()
        return
      }
      if (useAppStore.getState().view !== 'main') return
      e.preventDefault()
      toggleActivityPanel()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [isMac, toggleActivityPanel])

  // Mosaic is chat-only. On entry we park the seed session's live panel/dock and
  // close the global panel so a hidden panel doesn't skew layout or bounce us back
  // out; on exit each maximized tile restores its own per-session view state.
  const panelSnapshotRef = useRef<{ sessionId: string | null; terminalOpen: boolean } | null>(null)
  const prevMosaicModeRef = useRef(mosaicMode)
  useEffect(() => {
    const was = prevMosaicModeRef.current
    prevMosaicModeRef.current = mosaicMode
    if (was !== 'mosaic' && mosaicMode === 'mosaic') {
      // Capture the entering session's real panel/dock before we hide it, so
      // maximizing back to it restores correctly (mechanism-1 freezes after this).
      if (activeLayoutKey) useActivityViewStateStore.getState().park(activeLayoutKey)
      panelSnapshotRef.current = { sessionId: activeLayoutKey, terminalOpen }
      setTerminalOpen(false)
      useActivityPanelStore.getState().setShowPanel(false)
      beginMosaicRecording()
    } else if (was === 'mosaic' && mosaicMode !== 'mosaic') {
      const snap = panelSnapshotRef.current
      panelSnapshotRef.current = null
      // The maximized tile governs the activity panel: restore its own per-session
      // state. (If the active session is still resolving, mechanism-1 re-applies it
      // once it settles — this only covers exiting onto the already-active tile.)
      if (activeLayoutKey) useActivityViewStateStore.getState().restore(activeLayoutKey)
      // Browsers/mini-apps opened while mosaic hid the dock were clobbered by the
      // restore above; replay them so they survive the return to single and show.
      replayMosaicOpenedPanels()
      // Terminal is per-session; re-open the seed session's terminal we force-closed
      // on entry (a no-op in view unless that session is the maximized one).
      if (snap?.sessionId) useTerminalStore.getState().setOpen(snap.sessionId, snap.terminalOpen)
    }
  }, [mosaicMode, showActivityPanel, activeLayoutKey, terminalOpen, setTerminalOpen])

  const prevActivityShownRef = useRef(showActivityPanel)
  useEffect(() => {
    const activityRose = !prevActivityShownRef.current && showActivityPanel
    prevActivityShownRef.current = showActivityPanel
    if (mosaicMode !== 'mosaic' || !activityRose) return
    useActivityPanelStore.getState().setShowPanel(false)
  }, [mosaicMode, showActivityPanel])

  const mosaicMin = mosaicMode === 'mosaic' && mosaicRoot ? measureMin(mosaicRoot) : null
  const mosaicMinW = mosaicMin?.w ?? 0
  const mosaicMinH = mosaicMin?.h ?? 0
  // The mini-window fold drives the window itself: panels shut, window narrows to one
  // chat column, and back. Layout code that reacts to window size has to sit that out
  // — clamping against those intermediate widths would rewrite the user's panel widths,
  // and re-asserting the 1120px floor would shove the window back open mid-animation.
  const inMiniWindow = useWindowMiniModeStore(selectMiniDriven)
  // Keep the compact shell through the entire unfold, then restore the full shell only
  // after the native window has reached its original bounds.
  const compactMiniShell = useWindowMiniModeStore((s) => s.phase === 'mini' || s.phase === 'unfolding')
  // Both side panels shed as one move, from both edges at once.
  const panelsFolded = useWindowMiniModeStore(selectPanelsFolded)

  // Maximizing an activity tab is a "focus on this content" gesture: fold the
  // sidebar and collapse the floating chat so the tab gets the whole window. Only
  // a sidebar *we* folded comes back on exit — one the user closed stays closed.
  const sidebarFoldedByMaximizeRef = useRef(false)
  const prevActivityMaximizedRef = useRef(activityMaximized)
  useEffect(() => {
    const was = prevActivityMaximizedRef.current
    prevActivityMaximizedRef.current = activityMaximized
    if (was === activityMaximized || inMiniWindow) return
    const { showSidebar: sb, setShowSidebar } = useAppStore.getState()
    if (activityMaximized) {
      sidebarFoldedByMaximizeRef.current = sb
      if (sb) setShowSidebar(false)
      useChatStore.setState({ isOpen: false })
    } else if (sidebarFoldedByMaximizeRef.current) {
      sidebarFoldedByMaximizeRef.current = false
      setShowSidebar(true)
    }
  }, [activityMaximized, inMiniWindow])

  useEffect(() => {
    if (inMiniWindow) return
    let minW = view === 'main'
      ? (activityFillsWindow ? LAYOUT.MIN_AP : LAYOUT.MIN_MAIN + (showActivityPanel ? LAYOUT.MIN_AP : 0))
        + (showSidebar ? LAYOUT.MIN_SIDEBAR : 0)
        + (showSidebar || showActivityPanel ? LAYOUT.CARD_GUTTER : 0)
      : LAYOUT.MIN_MAIN + LAYOUT.MIN_SIDEBAR + LAYOUT.MIN_AP
    let minH = 700
    // In mosaic mode the open tiles dictate the floor: the window can't shrink
    // below what the current split layout needs (incl. sidebar + card margins).
    if (mosaicMinW > 0) {
      minW = Math.max(minW, mosaicMinW + (showSidebar ? LAYOUT.MIN_SIDEBAR : 0) + 10)
      minH = Math.max(minH, mosaicMinH + 10)
    }
    window.app.setMinWindowSize(minW, minH)
  }, [view, showSidebar, showActivityPanel, activityFillsWindow, mosaicMinW, mosaicMinH, inMiniWindow])

  // In mosaic mode the main area can't shrink below what the current split needs,
  // so the sidebar resize/clamp logic must reserve mosaicMinW (not just MIN_MAIN).
  const mainMinW = Math.max(MIN_MAIN, mosaicMinW)
  const mainMinWRef = useRef(mainMinW)
  useLayoutEffect(() => {
    mainMinWRef.current = mainMinW
  }, [mainMinW])
  const clampPanelsRef = useRef<() => void>(() => {})
  const sidebarRef = useRef<HTMLDivElement>(null)
  const sidebarInnerRef = useRef<HTMLDivElement>(null)
  const mainWrapperRef = useRef<HTMLDivElement>(null)

  const getLinkedPanel = useCallback((newW: number, prevW: number) => {
    const ap = useActivityPanelStore.getState()
    if (!ap.showPanel || selectPanelFillsWindow(ap) || ap.side !== 'left') return null
    const outer = document.querySelector<HTMLElement>('[data-activity-outer]')
    const inner = document.querySelector<HTMLElement>('[data-activity-inner]')
    if (!outer || !inner) return null
    const delta = newW - prevW
    if (delta === 0) return null
    const currentApW = parseFloat(outer.style.width) || ap.panelWidth
    let newApW: number
    if (delta > 0) {
      newApW = Math.max(MIN_AP, currentApW - delta)
    } else {
      const maxAp = maxPanelWidth(window.innerWidth, newW)
      newApW = Math.min(maxAp, currentApW - delta)
    }
    return { width: newApW, outer, inner }
  }, [])

  const [sidebarResizing, setSidebarResizing] = useState(false)

  const onSidebarDragEnd = useCallback(() => {
    setSidebarResizing(false)
    const outer = document.querySelector<HTMLElement>('[data-activity-outer]')
    if (!outer) return
    outer.style.transition = ''
    if (selectPanelFillsWindow(useActivityPanelStore.getState())) return
    const w = parseFloat(outer.style.width)
    if (w && w !== useActivityPanelStore.getState().panelWidth) {
      useActivityPanelStore.getState().setPanelWidth(w)
    }
  }, [])

  const baseSidebarResizeStart = useResizeHandle({
    getWidth: () => useAppStore.getState().sidebarWidth,
    setWidth: setSidebarWidth,
    minWidth: MIN_SIDEBAR,
    getMaxWidth: () => {
      const ap = useActivityPanelStore.getState()
      return maxSidebarWidth(window.innerWidth, mainMinWRef.current, ap.showPanel ? MIN_AP : 0)
    },
    direction: 'ltr',
    outerRef: sidebarRef,
    innerRef: sidebarInnerRef,
    getLinkedPanel,
    onDragEnd: onSidebarDragEnd,
  })

  const onResizeStart = useCallback((e: React.MouseEvent) => {
    setSidebarResizing(true)
    baseSidebarResizeStart(e)
  }, [baseSidebarResizeStart])

  useEffect(() => {
    let raf = 0
    let restoreTimer = 0
    let prevWidth = window.innerWidth
    const clampBody = () => {
      if (selectMiniDriven(useWindowMiniModeStore.getState())) return
      const { showSidebar: sb, sidebarWidth: sw, setSidebarWidth: setSW } = useAppStore.getState()
      const ap = useActivityPanelStore.getState()
      const curWidth = window.innerWidth
      const delta = curWidth - prevWidth
      prevWidth = curWidth

      const mainMin = mainMinWRef.current
      const fills = selectPanelFillsWindow(ap)
      const cardInset = mainWrapperRef.current?.hasAttribute('data-card-inset') ? LAYOUT.CARD_INSET : 0
      const effectiveGutter = sb ? CARD_GUTTER - cardInset : CARD_GUTTER
      if (delta !== 0 && ap.showPanel && !fills) {
        const maxAp = maxPanelWidth(curWidth, sb ? sw : 0, mainMin) + (sb ? cardInset : 0)
        ap.setPanelWidth(Math.max(MIN_AP, Math.min(ap.panelWidth + delta, maxAp)))
      }

      if (sb) {
        const maxSw = Math.min(
          MAX_SIDEBAR,
          maxSidebarWidth(curWidth, fills ? MIN_AP : mainMin, ap.showPanel && !fills ? ap.panelWidth : 0) + cardInset,
        )
        if (sw > maxSw) setSW(Math.max(MIN_SIDEBAR, maxSw))
      }

      const activityWidth = ap.showPanel && !fills ? ap.panelWidth : 0
      const contentMin = fills ? MIN_AP : mainMin
      const totalPanels = (sb ? Math.min(sw, MAX_SIDEBAR) : 0) + activityWidth
      let overflow = totalPanels + contentMin + effectiveGutter - curWidth
      if (overflow <= 0) return
      if (ap.showPanel && !fills) {
        const shrink = Math.min(overflow, ap.panelWidth - MIN_AP)
        if (shrink > 0) { ap.setPanelWidth(ap.panelWidth - shrink); overflow -= shrink }
      }
      if (overflow > 0 && sb) {
        const shrink = Math.min(overflow, sw - MIN_SIDEBAR)
        if (shrink > 0) setSW(sw - shrink)
      }
    }
    const clampPanels = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(clampBody)
    }
    const onWindowResize = () => {
      if (selectMiniDriven(useWindowMiniModeStore.getState())) return
      cancelSidebarChatLock()
      const outers = document.querySelectorAll<HTMLElement>('[data-activity-outer],[data-sidebar-outer]')
      outers.forEach((el) => { el.style.transition = 'none' })
      clearTimeout(restoreTimer)
      restoreTimer = window.setTimeout(() => { outers.forEach((el) => { el.style.transition = '' }) }, 160)
      flushSync(clampBody)
    }
    clampPanelsRef.current = clampPanels
    window.addEventListener('resize', onWindowResize)
    const unsubAP = useActivityPanelStore.subscribe((state, prev) => {
      if (state.showPanel && !prev.showPanel) {
        const { showSidebar: sb, sidebarWidth: sw } = useAppStore.getState()
        const maxAp = maxPanelWidth(window.innerWidth, sb ? sw : 0)
        const clamped = Math.max(MIN_AP, Math.min(state.panelWidth, maxAp))
        if (clamped !== state.panelWidth) {
          useActivityPanelStore.getState().setPanelWidth(clamped)
          return
        }
      }
      if (state.showPanel !== prev.showPanel || state.panelWidth !== prev.panelWidth || state.side !== prev.side) clampPanels()
    })
    const unsubApp = useAppStore.subscribe((state, prev) => {
      if (state.showSidebar !== prev.showSidebar) clampPanels()
    })
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(restoreTimer)
      window.removeEventListener('resize', onWindowResize)
      unsubAP()
      unsubApp()
    }
  }, [])

  // When the mosaic's minimum width grows (a tile/column was added), re-clamp so an
  // already-wide sidebar gives the tiles their floor back instead of clipping them.
  useEffect(() => {
    clampPanelsRef.current()
  }, [mosaicMinW])


  const hasLeftPanel = showSidebar || (showActivityPanel && activitySide === 'left')
  const layoutControlsWidth = useLayoutControlsWidth()
  const chatHeaderAvoidControls = !(showActivityPanel && activitySide === 'left') && !((isMac || isWindows) && showSidebar)
  const chatHeaderAvoidTrafficLights = isMac && !isFullscreen && !hasLeftPanel
  const chatHeaderSpacerWidth = (chatHeaderAvoidTrafficLights ? CARD_HEADER_CHROME.TRAFFIC_LIGHT_SPACER_PX : 0) + (chatHeaderAvoidControls ? layoutControlsWidth : 0)

  const getActivityMaxWidth = useCallback(() => {
    const sb = useAppStore.getState()
    return maxPanelWidth(window.innerWidth, sb.showSidebar ? sb.sidebarWidth : 0)
  }, [])

  const modChromeTint = useSyncExternalStore(
    subscribeModChromeTint,
    () => getModChromeTint(sessionId),
    () => '',
  )
  const modChromeScheme = useSyncExternalStore(
    subscribeModChromeTint,
    () => getModChromeScheme(sessionId),
    () => '' as const,
  )
  // The active session's mod theme holds the window's appearance, never the saved mode.
  useEffect(() => {
    requestHarnessScheme(modChromeScheme || null)
  }, [modChromeScheme])
  useEffect(() => () => requestHarnessScheme(null), [])
  const activeSessionProvider = useActiveSession((s) => resolveProvider({
    sessionProvider: s.sessionProvider,
    preferredProvider: s.preferredProvider,
  }))
  const isCodexSession = activeSessionProvider === 'codex'
  const activeSessionSupportsUiPlugins = HARNESS_CAPABILITIES[activeSessionProvider].supportsUiPlugins
  const hasVoiceTimeline = useCodexRealtimeViewStore((state) => (
    sessionId ? state.sessions[sessionId]?.hasTimeline === true : false
  ))

  useEffect(() => {
    useActivityPanelStore.getState().resetUserResized()
  }, [sessionId])

  if (view === 'loading') {
    return (
      <>
        <div
          className="flex h-screen flex-col items-center justify-center bg-background text-muted-foreground"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          <div className="text-sm">{t('common.loading')}</div>
        </div>
        <McpAppHostLayer />
        <MiniAppHostLayer />
        <BrowserHostLayer />
        <ComputerUseHostLayer />
        <DeviceHostLayer />
      </>
    )
  }

  const enterAnimation = entering ? ENTER_ANIMATION : undefined

  // Non-main views: keep simple titlebar layout.
  // macOS: empty h-11 row clears traffic lights + hosts MiniAppMediaIndicator.
  // Windows: WindowsTitleBar already owns the top chrome — do not stack another
  // empty toolbar or settings/startup/setup sit ~44px too low under the header.
  if (view !== 'main') {
    return (
      <>
        <div className="flex h-screen flex-col bg-background text-foreground" style={enterAnimation} onAnimationEnd={entering ? onEnterAnimationEnd : undefined}>
          <SlotScopeProvider active={false}>
            <WindowsTitleBar actions={<MiniAppMediaIndicator />} />
          </SlotScopeProvider>
          {isMac && (
            <div className="flex h-11 shrink-0 items-center justify-between px-3" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
              <div className="w-20" />
              <div />
              <div className="flex items-center gap-1.5" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
                <MiniAppMediaIndicator />
              </div>
            </div>
          )}
          {view === 'onboarding' && <OnboardingPage />}
          {view === 'harness-align' && <HarnessAlignPage />}
          {view === 'startup' && <StartupPage />}
          {view === 'setup' && <SetupPage />}
          {view === 'settings' && (
            <Suspense fallback={<div className="flex-1 bg-background" />}>
              <SettingsLayout />
            </Suspense>
          )}
        </div>
        <McpAppHostLayer />
        <MiniAppHostLayer />
        <BrowserHostLayer />
        <ComputerUseHostLayer />
        <DeviceHostLayer />
      </>
    )
  }

  // Main view: sidebar + content
  return (
    <>
    <div
      ref={shellRef}
      data-has-mod-tint={modChromeTint ? 'true' : undefined}
      data-mod-tint-scheme={modChromeTint ? modChromeScheme || undefined : undefined}
      className={cn(
        'flex h-screen flex-col overflow-hidden text-foreground',
        compactMiniShell ? (liquidGlass ? 'bg-transparent' : 'bg-card') : 'bg-sidebar',
      )}
      style={modChromeTint ? { ...enterAnimation, '--mod-backdrop-tint': modChromeTint } as React.CSSProperties : enterAnimation}
      onAnimationEnd={entering ? onEnterAnimationEnd : undefined}
    >
      <div className="group/coding relative flex min-h-0 flex-1 overflow-hidden">
      <GitAutoRefresh />
      <>
      <div className="relative flex shrink-0">
      <SidebarFrame
        open={showSidebar && !panelsFolded}
        width={sidebarWidth}
        durationMs={inMiniWindow ? FOLD_PANEL_MS : undefined}
        outerRef={sidebarRef}
        innerRef={sidebarInnerRef}
      >
        <SlotScopeProvider active={activeSessionSupportsUiPlugins} scope={{ supportsUiPlugins: activeSessionSupportsUiPlugins }}>
          <AppSidebar />
        </SlotScopeProvider>
      </SidebarFrame>
        {showSidebar && !panelsFolded && (
          <div
            data-resize-handle
            onMouseDown={onResizeStart}
            className="group absolute inset-y-0 -right-1 z-30 w-2 cursor-col-resize"
          >
            <div className={`pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-linear-to-b from-transparent via-border to-transparent transition-opacity dark:via-foreground ${sidebarResizing ? 'opacity-100 dark:opacity-40' : 'opacity-0 group-hover:opacity-100 dark:group-hover:opacity-40'}`} />
          </div>
        )}
      </div>

      <div
        ref={mainWrapperRef}
        data-main-content
        data-card-inset={!compactMiniShell && !isFullscreen ? 'true' : undefined}
        style={!compactMiniShell && !isFullscreen ? {
          transition: [
            `margin-left ${inMiniWindow ? FOLD_PANEL_MS : ACTIVITY_PANEL_TRANSITION.durationMs}ms ${ACTIVITY_PANEL_TRANSITION.easing}`,
            ...(mosaicMode !== 'mosaic' ? ['box-shadow 200ms cubic-bezier(0.4, 0, 0.2, 1)'] : []),
          ].join(', '),
        } : undefined}
        className={cn(
        'relative z-20 flex min-w-0 flex-1 overflow-hidden bg-card',
        compactMiniShell
          ? 'rounded-none border-0 shadow-none'
          : isFullscreen
          ? cn(
              'rounded-r-none border-0 shadow-none',
              showSidebar ? 'rounded-l-xl' : 'rounded-none',
            )
          : cn(
              'rounded-xl',
              cardTopMargin,
              'mb-[5px] mr-[5px]',
              !showSidebar && 'ml-[5px]',
              mosaicMode !== 'mosaic' && (sidebarResizing
                ? 'shadow-[0_10px_30px_rgba(0,0,0,0.16)]'
                : 'shadow-[0_2px_12px_rgba(0,0,0,0.06)] group-has-[[data-resize-handle]:hover]/coding:shadow-[0_10px_30px_rgba(0,0,0,0.16)]'),
            ),
      )}>
        <SlotScopeProvider active scope={{ supportsUiPlugins: activeSessionSupportsUiPlugins }}>
          <ActivityPanel
            getMaxWidth={getActivityMaxWidth}
            floatChatOnResizeOverflow={!inMiniWindow}
            transitionMs={inMiniWindow ? FOLD_PANEL_MS : undefined}
          />
        </SlotScopeProvider>

        <SideChatConfirmDialog />
        <IdentityMigrationDialog />

        <div data-main-area="" className={cn(
          'relative z-10 flex-1 flex-col overflow-hidden',
          activityFillsWindow && !inMiniWindow ? 'hidden' : 'flex',
          activityOnScreen && (activitySide === 'left' ? 'border-l border-border' : 'border-r border-border'),
        )} style={{
          order: 1,
          minWidth: inMiniWindow ? 0 : MIN_MAIN,
          ...(lockedChatWidth !== null && activityOnScreen && !activityFillsWindow && !inMiniWindow
            ? { flex: `0 1 ${lockedChatWidth}px` }
            : {}),
        }}>
        <ChatFloatDropOverlay />
        {/* Main header — drag region (hidden in mosaic; each tile carries its own) */}
        {compactMiniShell
          ? <div className="relative z-10"><MiniWindowHeader canRestore transparentBackground={liquidGlass} /></div>
          : mosaicMode !== 'mosaic' && (
        <div
          className={cn('relative z-10 flex shrink-0 items-center transition-[padding-left] duration-300 ease-in-out', CARD_HEADER_CHROME.HEIGHT, !isMac || (isFullscreen && !hasLeftPanel) ? 'pl-2' : CARD_HEADER_CHROME.MAC_PADDING_LEFT)}
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          <div
            data-layout-controls-spacer=""
            className="shrink-0 transition-[width] duration-300 ease-in-out"
            style={{ width: chatHeaderSpacerWidth }}
          />
          <HeaderTitle sessionId={sessionId} folderPath={currentFolder} roomName={isRoomActive ? (activeRoom?.name ?? t('common.loading')) : botHomeOnly ? (botHomeOnlyBot?.name ?? t('common.loading')) : null} />

          <div className="flex-1" />

          {/* Mini-app controls */}
          <div className="mr-3 flex items-center gap-1.5" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
            <SlotScopeProvider active={activeSessionSupportsUiPlugins} scope={{ projectPath: currentFolder ?? undefined, sessionId: sessionId || undefined, supportsUiPlugins: activeSessionSupportsUiPlugins }}>
              <PluginSlotErrorBoundary fallback={null}>
                <SlotList name="session.header.actions" props={{ sessionId, projectPath: currentFolder ?? null }} />
              </PluginSlotErrorBoundary>
            </SlotScopeProvider>
            <MiniAppMediaIndicator />
            <CodexConversationViewToggle sessionId={sessionId} enabled={isCodexSession || hasVoiceTimeline} />
            {(() => {
              const terminalButton = (
                <TooltipProvider delayDuration={300}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        onClick={toggleTerminal}
                        className={cn(
                          'rounded-md p-1.5 transition-colors hover:bg-muted hover:text-foreground',
                          terminalOpen ? 'text-foreground' : 'text-muted-foreground/60',
                        )}
                      >
                        <SquareTerminal
                          className={cn('size-3.5', !terminalOpen && hasTerminals && 'animate-pulse')}
                        />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top"><span>{t('tooltips.toggleTerminal')}</span> <CommandShortcut>{isMac ? '⌘J' : 'Ctrl+J'}</CommandShortcut></TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              )
              const ActivityIcon = activitySide === 'left'
                ? (showActivityPanel ? PanelRightDashed : PanelRight)
                : (showActivityPanel ? PanelLeftDashed : PanelLeft)
              const activityButton = (
                <TooltipProvider delayDuration={300}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        onClick={toggleActivityPanel}
                        className={cn(
                          'rounded-md p-1.5 transition-colors hover:bg-muted hover:text-foreground',
                          showActivityPanel ? 'text-foreground' : 'text-muted-foreground/60',
                        )}
                      >
                        <ActivityIcon className={cn('size-3.5', !showActivityPanel && hasActivityPanels && 'animate-pulse')} />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top"><span>{t(isBotPanelMode ? 'tooltips.toggleBotPanel' : 'tooltips.toggleActivityPanel')}</span> <CommandShortcut>{isMac ? '⌘B' : 'Ctrl+B'}</CommandShortcut></TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              )
              const restoreButton = showRestoreToBot ? (
                <TooltipProvider delayDuration={300}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => void restoreFromMaximizedBotSession()}
                        aria-label={t('bots.session.restoreToBot')}
                        className="rounded-md p-1.5 text-muted-foreground/60 transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <Minimize2 className="size-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top"><span>{t('bots.session.restoreToBot')}</span></TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              ) : null
              return activitySide === 'left'
                ? <>{restoreButton}{activityButton}{terminalButton}</>
                : <>{restoreButton}{terminalButton}{activityButton}</>
            })()}
            {canRestoreMosaic && (
              <TooltipProvider delayDuration={300}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      onClick={() => useMosaicStore.getState().restoreLayout()}
                      className="rounded-md p-1.5 text-muted-foreground/60 transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <LayoutGrid className="size-3.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top"><span>{t('tooltips.sessionGrid')}</span></TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
            {!(activityOnScreen && activitySide === 'right') && <WindowsCaptionControls showDivider />}
          </div>
        </div>
        )}

        {/* Content */}
        <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden">
          {!liquidGlass && (compactMiniShell || mosaicMode !== 'mosaic') && <div data-mod-edge-fade="" className="pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-linear-to-b from-card to-transparent" />}
          {isRoomActive && openRoomId ? (
            <RoomPane roomId={openRoomId} markRead={!(activityFillsWindow && !inMiniWindow)} />
          ) : botHomeOnly && botHomeOnlyId ? (
            <BotHomePanel
              botId={botHomeOnlyId}
              onOpenSettings={(bot) => openBotSettingsTab(bot.id, bot.name)}
              onOpenSession={(projectPath, sessionIdToOpen) => {
                useAppStore.getState().setBotHomeOnlyId(null)
                void switchToProjectSession(() => useChatStore.getState(), projectPath, sessionIdToOpen)
              }}
            />
          ) : (
            <CodingWorkspace mosaicMode={mosaicMode} compact={compactMiniShell} />
          )}
        </div>
        {draggingSession && mosaicMode === 'mosaic' && <MosaicDropPreview />}
      </div>
      {!compactMiniShell && <WindowLayoutControls scope="card" isFullscreen={isFullscreen} onSidebar={showSidebar && !panelsFolded} />}
      </div>
      </>
      {!compactMiniShell && (
        <WindowLayoutControls scope="window" isFullscreen={isFullscreen} onSidebar={showSidebar && !panelsFolded} />
      )}
      {activityFillsWindow && !inMiniWindow && !botHomeOnly && <ChatPanel anchorBoundaryRef={mainWrapperRef} />}
      <CodeCommentNoteHost />
      <ImageAIEditorHost />
      <ExternalLinkConfirm />
      <MiniAppClipboardGuard />
      {import.meta.env.DEV && <DebugPanel />}
      <SlotScopeProvider active={activeSessionSupportsUiPlugins} scope={{ supportsUiPlugins: activeSessionSupportsUiPlugins }}>
        <PluginSlotErrorBoundary fallback={null}>
          <SlotList name="shell.overlay.items" props={{ view }} />
        </PluginSlotErrorBoundary>
      </SlotScopeProvider>
      </div>
    </div>
    <McpAppHostLayer />
        <MiniAppHostLayer />
    <BrowserHostLayer />
    <ComputerUseHostLayer />
    <DeviceHostLayer />
    {draggingSession && mosaicMode !== 'mosaic' && (
      <MosaicSingleDropOverlay wrapperRef={mainWrapperRef} canRestoreMosaic={canRestoreMosaic} />
    )}
    </>
  )
}

function MosaicSingleDropOverlay({ wrapperRef, canRestoreMosaic }: { wrapperRef: React.RefObject<HTMLDivElement | null>; canRestoreMosaic: boolean }) {
  const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  useLayoutEffect(() => {
    const measure = () => {
      const el = wrapperRef.current
      if (el) {
        const r = el.getBoundingClientRect()
        setRect({ left: r.left, top: r.top, width: r.width, height: r.height })
      }
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [wrapperRef])
  if (!rect) return null
  return (
    <div style={{ position: 'fixed', left: rect.left, top: rect.top, width: rect.width, height: rect.height, zIndex: Z.MOSAIC_DROP }}>
      {!canRestoreMosaic && (
        <MosaicDropZone tileId={null} onDropSession={(fp, sid, edge) => useMosaicStore.getState().addTile(fp, sid, { edge })} />
      )}
      <MosaicDropPreview />
    </div>
  )
}

function HeaderTitle({ sessionId, folderPath, roomName }: { sessionId: string; folderPath: string | null; roomName?: string | null }) {
  const projectPath = useChatStore((s) => s.activeProject)
  if (roomName) {
    return (
      <div
        className="group/htitle flex min-w-0 items-center gap-1"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <span className="max-w-[300px] truncate text-xs text-muted-foreground">{roomName}</span>
      </div>
    )
  }
  return (
    <div
      className="group/htitle flex min-w-0 items-center gap-1"
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      <SessionTitleAnimated
        projectPath={projectPath}
        sessionId={sessionId}
        className="max-w-[300px] text-xs text-muted-foreground"
      />
      {sessionId && folderPath ? <HeaderSessionMenu sessionId={sessionId} folderPath={folderPath} /> : null}
    </div>
  )
}

function GlobalSearchHost() {
  const open = useGlobalSearchStore((s) => s.open)
  const [everOpened, setEverOpened] = useState(false)
  if (open && !everOpened) setEverOpened(true)
  if (!everOpened) return null
  return (
    <Suspense fallback={null}>
      <GlobalSearchDialog />
    </Suspense>
  )
}

function App(): React.JSX.Element {
  return (
    <ClientKernelProvider kernel={getAppClientKernel()}>
      <AppContent />
      <GlobalSearchHost />
      <WindowCloseDialogHost />
    </ClientKernelProvider>
  )
}

export default App
