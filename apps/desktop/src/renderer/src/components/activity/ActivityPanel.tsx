import { useRef, useCallback, useEffect, useState } from 'react'
import { SlotSingle, useSlot, useSlotVersion } from '@superone/ui-slots/react'
import { PluginSlotErrorBoundary } from '@/lib/ui-slots'
import { Plus } from 'lucide-react'
import { DockviewReact } from 'dockview-react'
import type { DockviewReadyEvent, DockviewApi, DockviewTheme, IDockviewHeaderActionsProps, IWatermarkPanelProps } from 'dockview-core'
import 'dockview/dist/styles/dockview.css'
import { selectPanelFillsWindow, useActivityPanelStore } from '@/stores/activity-panel'
import { useActivityViewStateStore } from '@/stores/activity-view-state'
import { useActivityDropStore } from '@/stores/activity-drop'
import { useMiniAppStore } from '@/stores/miniapp'
import { useActivityPanelOnScreen } from '@/hooks/useActivityPanelOnScreen'
import { useResizeHandle } from '@/hooks/useResizeHandle'
import { registerBeforeSlotMeasure, roundedBounds, useSlotBounds } from '@/hooks/useSlotBounds'
import { setChatFloating } from '@/lib/layout-actions'
import { ACTIVITY_PANEL_TRANSITION, CARD_HEADER_CHROME, LAYOUT } from '@/lib/layout-constants'
import { ActivityHeaderGroupProvider, ActivityHeaderPrefix, ActivityHeaderRightActions, useActivityHeaderLayout } from './ActivityHeaderPrefix'
import { WindowsCaptionControls } from '@/components/shell/WindowsCaptionControls'
import { ResizeHandleLine } from '@/components/ResizeHandleLine'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from '@superone/ui/components/ui/dropdown-menu'
import { useTranslation } from 'react-i18next'
import { BOT_HOME_PANEL_PREFIX, closeBotHomeTab, closeRoomHomeTab, exitMaximizedDock, isLayoutSwapping, isModPanePanel, isPersonClosingModPane, launchInGroup, openBotHomeTab, openBotSettingsTab, openRoomHomeTab, restorePanelWidthAfterSideChat, ROOM_HOME_PANEL_PREFIX, setDockApi, SIDE_CHAT_PANEL_ID, toggleMaximizedActivityGroup, type ModPaneTabParams } from '@/lib/activity/activity-panel-api'
import { BotHomePanel } from '@/components/bots/BotHomePanel'
import { RoomHomePanel } from '@/components/rooms/RoomHomePanel'
import { leaveDeletedRoom, openRoomMemberHome } from '@/components/rooms/room-panel-actions'
import { useActiveBot } from '@/components/bots/use-active-bot'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { switchToProjectSession } from '@/stores/chat-store/helpers/switch-to-session'
import { bumpActivityDockRevision } from '@/lib/activity/activity-dock-revision'
import { connectMcpAppTabs } from '@/lib/activity/mcp-app-tabs'
import { attachChromeTabDrag } from './chrome-tab-drag'
import { watchStickyActiveTabs } from './sticky-active-tab'
import { useActivityLaunchTypes } from './activity-launch-types'
import { activityPanelComponents } from './panels'
import { activityTabComponents } from './ActivityTab'
import { ActivityLauncher } from './ActivityLauncher'
import { cn } from '@superone/ui/lib/utils'

/**
 * dockview 8 moved tab behaviour out of individual props and into a theme
 * object. `className` still points at the stylesheet in dockview-theme.css;
 * everything the theme leaves unset keeps the stylesheet's own default, which
 * is what the custom CSS already drives.
 */
const SUPERONE_DOCKVIEW_THEME: DockviewTheme = {
  name: 'superone',
  className: 'dockview-theme-superone',
  tabAnimation: 'smooth',
}

interface ActivityPanelProps {
  getMaxWidth: () => number
  /** The width limit reserves space for the docked chat. */
  floatChatOnResizeOverflow?: boolean
  /** Overrides the idle transition — the mini-window fold runs the panels on its own clock. */
  transitionMs?: number
  className?: string
}

function ActivityPrefixActions({ group, panels }: IDockviewHeaderActionsProps) {
  if (panels.length === 0) return null
  return <ActivityHeaderPrefix group={group} />
}

function ActivityRightActions({ group, panels }: IDockviewHeaderActionsProps) {
  if (panels.length === 0) return null
  return <ActivityHeaderRightActions group={group} />
}

function ActivityWatermark({ group }: IWatermarkPanelProps) {
  const openRoomId = useAppStore((s) => s.openRoomId)
  const botHomeOnlyId = useAppStore((s) => s.botHomeOnlyId)
  const experimentalBotsEnabled = useAppStore((s) => Boolean(s.experimentalBotsEnabled))
  const activeBot = useActiveBot()
  if (openRoomId && experimentalBotsEnabled) {
    return (
      <div className="relative h-full">
        <RoomHomePanel
          roomId={openRoomId}
          onOpenBot={openRoomMemberHome}
          onDeleted={() => leaveDeletedRoom(openRoomId)}
        />
      </div>
    )
  }
  if (botHomeOnlyId) {
    return (
      <div className="relative h-full">
        <ActivityLauncher group={group} />
      </div>
    )
  }
  if (activeBot) {
    return (
      <div className="relative h-full">
        <BotHomePanel
          botId={activeBot.id}
          onOpenSettings={(bot) => openBotSettingsTab(bot.id, bot.name)}
          onOpenSession={(projectPath, sessionId) => switchToProjectSession(() => useChatStore.getState(), projectPath, sessionId)}
        />
      </div>
    )
  }
  return (
    <div className="relative h-full">
      <ActivityLauncher group={group} />
    </div>
  )
}

function ActivityNewTabAction({ group }: IDockviewHeaderActionsProps) {
  const types = useActivityLaunchTypes()
  return (
    <div className="flex h-full items-center px-1.5" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            className="flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            title="New tab"
          >
            <Plus className="size-[18px]" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {types.map(({ id, icon: Icon, label, shortcut, disabled, onOpen }) => (
            <DropdownMenuItem key={id} disabled={disabled} onSelect={() => launchInGroup(group, onOpen)}>
              <Icon className="size-4" />
              {label}
              {shortcut && <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut>}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export function ActivityPanel({ getMaxWidth, floatChatOnResizeOverflow, transitionMs, className }: ActivityPanelProps) {
  const { t } = useTranslation()
  const { side, panelWidth, setPanelWidthByUser, setFloatDropPreview, lockedChatWidth } = useActivityPanelStore()
  const fillsWindow = useActivityPanelStore(selectPanelFillsWindow)
  const visible = useActivityPanelOnScreen()
  const activeBot = useActiveBot()
  const activeBotId = activeBot?.id
  const activeBotName = activeBot?.name
  const showPanel = useActivityPanelStore((s) => s.showPanel)
  const hasPanels = useActivityPanelStore((s) => s.hasPanels)
  const openRoomId = useAppStore((s) => s.openRoomId)
  const botHomeOnlyId = useAppStore((s) => s.botHomeOnlyId)
  const experimentalBotsEnabled = useAppStore((s) => Boolean(s.experimentalBotsEnabled))
  const flexFill = visible && !fillsWindow && lockedChatWidth !== null
  const outerRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const apiRef = useRef<DockviewApi | null>(null)
  const [headerApi, setHeaderApi] = useState<DockviewApi | null>(null)
  const resizeObserverRef = useRef<ResizeObserver | null>(null)

  const getWidth = useCallback(() => useActivityPanelStore.getState().panelWidth, [])
  const collapseChat = useCallback(() => {
    const panel = useActivityPanelStore.getState()
    if (panel.showPanel && !selectPanelFillsWindow(panel)) {
      setChatFloating(true, { expanded: false })
    }
  }, [])
  const syncDockviewSize = useCallback(() => {
    const inner = innerRef.current
    const api = apiRef.current
    if (!inner || !api) return
    const rect = inner.getBoundingClientRect()
    const width = rect.width > 0 ? rect.width : inner.clientWidth
    const height = rect.height > 0 ? rect.height : inner.clientHeight
    if (width > 0 && height > 0 && (api.width !== width || api.height !== height)) {
      api.layout(width, height)
    }
  }, [])
  const layoutDockview = useCallback((width?: number, height?: number) => {
    const inner = innerRef.current
    if (inner) apiRef.current?.layout(width ?? inner.clientWidth, height ?? inner.clientHeight)
  }, [])
  const observeDockview = useCallback((api: DockviewApi) => {
    const inner = innerRef.current
    if (!inner) return
    resizeObserverRef.current?.disconnect()
    api.layout(inner.clientWidth, inner.clientHeight)
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0 && (api.width !== width || api.height !== height)) {
        api.layout(width, height)
      }
    })
    observer.observe(inner)
    resizeObserverRef.current = observer
  }, [])

  useEffect(() => registerBeforeSlotMeasure(syncDockviewSize), [syncDockviewSize])

  // The webview host layers are composited outside this element, so they cannot
  // inherit its rounded corners — they read these bounds to work out which of them
  // is the one sitting on a corner. Measured the same way the slots themselves are,
  // so both sides of that comparison move on the same frame.
  useSlotBounds(
    innerRef,
    'activity-panel-bounds',
    (rect) => useActivityPanelStore.getState().setBounds(roundedBounds(rect)),
    () => useActivityPanelStore.getState().setBounds(null),
  )

  const getOverflowThreshold = useCallback(() => {
    const mainArea = document.querySelector<HTMLElement>('[data-main-area]')
    const chatWidth = mainArea && mainArea.clientWidth > 0 ? mainArea.clientWidth : LAYOUT.MIN_MAIN
    return chatWidth / 3
  }, [])

  const onResizeStart = useResizeHandle({
    getWidth,
    setWidth: setPanelWidthByUser,
    minWidth: LAYOUT.MIN_AP,
    getMaxWidth,
    direction: side === 'right' ? 'rtl' : 'ltr',
    outerRef,
    innerRef,
    onResize: layoutDockview,
    getOverflowThreshold: floatChatOnResizeOverflow ? getOverflowThreshold : undefined,
    onOverflowChange: floatChatOnResizeOverflow ? setFloatDropPreview : undefined,
    onMaxWidthExceeded: floatChatOnResizeOverflow ? collapseChat : undefined,
  })

  const onReady = useCallback((event: DockviewReadyEvent) => {
    setHeaderApi(event.api)
  }, [])

  useEffect(() => {
    if (!headerApi) return
    const api = headerApi
    apiRef.current = api
    observeDockview(api)
    connectMcpAppTabs(api, toggleMaximizedActivityGroup)

    const syncHasPanels = () => useActivityPanelStore.getState().setHasPanels(api.panels.length > 0)
    syncHasPanels()

    const dAdd = api.onDidAddPanel(() => {
      syncHasPanels()
      bumpActivityDockRevision()
    })
    const d1 = api.onDidRemovePanel((panel) => {
      syncHasPanels()
      bumpActivityDockRevision()
      if (panel.id === SIDE_CHAT_PANEL_ID && !isLayoutSwapping()) {
        const { sessionId } = (panel.params ?? {}) as { sessionId?: string }
        restorePanelWidthAfterSideChat()
        void import('@/lib/side-chat-actions').then((m) => m.handleSideChatTabRemoved(sessionId))
      }
      if (isPersonClosingModPane(panel.id)) {
        void import('@/lib/mod-ui/pane-actions').then((m) => m.handleModPaneTabClosed(panel.params as ModPaneTabParams, panel.title ?? ''))
      }
      if (api.panels.length === 0) {
        useActivityPanelStore.getState().setShowPanel(false)
      }
    })

    const dActive = api.onDidActivePanelChange(({ panel, origin }) => {
      if (origin !== 'user' || !panel || !isModPanePanel(panel.id) || isLayoutSwapping()) return
      void import('@/lib/mod-ui/pane-actions').then((m) => m.handleModPaneTabActivated(panel.params as ModPaneTabParams))
    })

    const d2 = api.onWillShowOverlay((e) => {
      if (useActivityPanelStore.getState().maximized) {
        useActivityDropStore.getState().setIndicator(null)
        e.preventDefault()
        return
      }
      const data = e.options.getData()
      if (!data) return

      const setIndicator = useActivityDropStore.getState().setIndicator

      if (e.group && data.groupId === e.group.id && e.group.panels.length <= 1) {
        setIndicator(null)
        e.preventDefault()
        return
      }

      if (e.kind === 'content' && (e.position === 'top' || e.position === 'bottom') && e.group) {
        const contentEl = e.group.element.querySelector('.dv-content-container') ?? e.group.element
        const r = contentEl.getBoundingClientRect()
        const clientY = 'clientY' in e.nativeEvent ? e.nativeEvent.clientY : 0
        const TABBAR_EDGE_GUARD_PX = 24
        if (
          clientY > 0
          && r.height > 0
          && ((e.position === 'top' && clientY - r.top < TABBAR_EDGE_GUARD_PX)
            || (e.position === 'bottom' && r.bottom - clientY < TABBAR_EDGE_GUARD_PX))
        ) {
          setIndicator(null)
          e.preventDefault()
          return
        }
      }

      const activeId = e.group?.activePanel?.id
      const instanceKey = activeId?.startsWith('miniapp-') ? activeId.slice('miniapp-'.length) : null
      const slot = instanceKey ? useMiniAppStore.getState().slots[instanceKey] : null

      let area: { left: number; top: number; width: number; height: number } | null = null
      if (slot && slot.width > 0 && slot.height > 0) {
        area = { left: slot.left, top: slot.top, width: slot.width, height: slot.height }
      } else if (e.group) {
        const content = e.group.element.querySelector('.dv-content-container') ?? e.group.element
        const r = content.getBoundingClientRect()
        if (r.width > 0 && r.height > 0) area = { left: r.left, top: r.top, width: r.width, height: r.height }
      }

      if (!area) {
        setIndicator(null)
        return
      }

      const half = e.kind === 'content' ? e.position : 'center'
      const halfW = area.width / 2
      const halfH = area.height / 2
      const box =
        half === 'left' ? { left: area.left, top: area.top, width: halfW, height: area.height }
        : half === 'right' ? { left: area.left + halfW, top: area.top, width: halfW, height: area.height }
        : half === 'top' ? { left: area.left, top: area.top, width: area.width, height: halfH }
        : half === 'bottom' ? { left: area.left, top: area.top + halfH, width: area.width, height: halfH }
        : { left: area.left, top: area.top, width: area.width, height: area.height }
      setIndicator({ ...box, position: half })
    })

    const rootEl = innerRef.current
    const container = rootEl?.querySelector<HTMLElement>('.dockview-theme-superone')
    const updateSingleGroupClass = () => {
      container?.classList.toggle('single-group', api.groups.length <= 1)
    }
    updateSingleGroupClass()
    const d3 = api.onDidAddGroup(updateSingleGroupClass)
    const d4 = api.onDidRemoveGroup(updateSingleGroupClass)
    const d5 = api.onDidMaximizedGroupChange(({ group, isMaximized }) => {
      useActivityPanelStore.getState().setMaximizedGroup(isMaximized ? group.id : null)
    })

    const vs = useActivityViewStateStore.getState()
    if (vs._currentSessionId && !vs.pendingRestore) {
      useActivityViewStateStore.setState({ pendingRestore: vs._currentSessionId })
    }
    setDockApi(api)

    return () => {
      dAdd.dispose(); d1.dispose(); dActive.dispose(); d2.dispose(); d3.dispose(); d4.dispose(); d5.dispose()
      resizeObserverRef.current?.disconnect()
      resizeObserverRef.current = null
      const cur = useActivityViewStateStore.getState()._currentSessionId
      if (cur) useActivityViewStateStore.getState().park(cur)
      connectMcpAppTabs(null)
      setDockApi(null)
      apiRef.current = null
    }
  }, [headerApi, observeDockview])

  useEffect(() => {
    const root = innerRef.current
    if (!headerApi || !root) return
    const stickyTabs = watchStickyActiveTabs(root)
    const detachChromeDrag = attachChromeTabDrag(root, headerApi)
    stickyTabs.scan()
    const scan = () => stickyTabs.scan()
    const disposables = [
      headerApi.onDidAddPanel(scan),
      headerApi.onDidRemovePanel(scan),
      headerApi.onDidAddGroup(scan),
      headerApi.onDidRemoveGroup(scan),
      headerApi.onDidActivePanelChange(scan),
    ]
    return () => {
      for (const d of disposables) d.dispose()
      detachChromeDrag()
      stickyTabs.stop()
    }
  }, [headerApi])

  useEffect(() => {
    const api = apiRef.current
    if (!visible && api?.hasMaximizedGroup()) exitMaximizedDock()
  }, [visible])

  // A bot's or a group's panel is never empty: with every tab closed, its Home comes back.
  useEffect(() => {
    if (!showPanel || !headerApi || hasPanels || isLayoutSwapping()) return
    if (headerApi.panels.length > 0) return
    if (botHomeOnlyId) return
    if (openRoomId && experimentalBotsEnabled) {
      openRoomHomeTab(openRoomId, t('rooms.home.title'), { reveal: false })
      return
    }
    if (activeBotId !== undefined && activeBotName !== undefined) openBotHomeTab(activeBotId, activeBotName, { reveal: false })
  }, [showPanel, activeBotId, activeBotName, headerApi, hasPanels, openRoomId, botHomeOnlyId, experimentalBotsEnabled, t])

  useEffect(() => {
    if (showPanel || !headerApi || !hasPanels || isLayoutSwapping()) return
    if (headerApi.panels.length !== 1) return
    const only = headerApi.panels[0]
    if (!only) return
    if (only.id.startsWith(BOT_HOME_PANEL_PREFIX)) {
      closeBotHomeTab(only.id.slice(BOT_HOME_PANEL_PREFIX.length))
      return
    }
    if (only.id.startsWith(ROOM_HOME_PANEL_PREFIX)) {
      closeRoomHomeTab(only.id.slice(ROOM_HOME_PANEL_PREFIX.length))
    }
  }, [showPanel, headerApi, hasPanels])

  const ActivityOverride = useSlot('shell.activity.content')
  const activitySlotVersion = useSlotVersion('shell.activity.content')
  const { hostsWindowsCaptionControls } = useActivityHeaderLayout()
  const showOverlayCaptionControls = visible && hostsWindowsCaptionControls && (!hasPanels || Boolean(ActivityOverride))
  const dockContent = (
    <ActivityHeaderGroupProvider api={headerApi}>
      <DockviewReact
        theme={SUPERONE_DOCKVIEW_THEME}
        disableAutoResizing
        disableDnd
        disableFloatingGroups
        scrollbars="native"
        disableTabsOverflowList
        onReady={onReady}
        components={activityPanelComponents}
        tabComponents={activityTabComponents}
        watermarkComponent={ActivityWatermark}
        prefixHeaderActionsComponent={ActivityPrefixActions}
        leftHeaderActionsComponent={ActivityNewTabAction}
        rightHeaderActionsComponent={ActivityRightActions}
      />
    </ActivityHeaderGroupProvider>
  )

  return (
    <>
      <div
        ref={outerRef}
        data-activity-outer=""
        className={cn(
          'relative overflow-hidden',
          flexFill ? 'min-w-0 flex-1' : 'shrink-0 transition-[width]',
          className,
        )}
        style={{
          width: flexFill ? undefined : (visible ? (fillsWindow ? '100%' : panelWidth) : 0),
          minWidth: flexFill ? LAYOUT.MIN_AP : undefined,
          order: side === 'left' ? 0 : 2,
          transitionDuration: flexFill ? undefined : `${transitionMs ?? ACTIVITY_PANEL_TRANSITION.durationMs}ms`,
          transitionTimingFunction: flexFill ? undefined : ACTIVITY_PANEL_TRANSITION.easing,
        }}
      >
        <div ref={innerRef} data-activity-inner="" tabIndex={-1} className="flex h-full flex-col overflow-hidden outline-none focus-visible:shadow-none" style={{ width: fillsWindow || flexFill ? '100%' : panelWidth }}>
          <div className="relative min-h-0 flex-1">
            <div className={cn('h-full w-full', ActivityOverride && 'hidden')}>
              {dockContent}
            </div>
            {ActivityOverride && (
              <PluginSlotErrorBoundary resetKey={String(activitySlotVersion)} fallback={dockContent}>
                <SlotSingle name="shell.activity.content" props={{ visible }} />
              </PluginSlotErrorBoundary>
            )}
            {showOverlayCaptionControls && (
              <div className={cn('pointer-events-none absolute top-0 right-2 z-20 flex items-center', CARD_HEADER_CHROME.HEIGHT)}>
                <div className="pointer-events-auto">
                  <WindowsCaptionControls />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {visible && !fillsWindow && !flexFill && (
        <div
          data-activity-resize-handle=""
          onMouseDown={(event) => { if (event.button === 0) onResizeStart(event) }}
          className="group absolute inset-y-0 z-30 w-2 cursor-col-resize"
          style={side === 'right' ? { right: panelWidth - 4 } : { left: panelWidth - 4 }}
        >
          <ResizeHandleLine orientation="vertical" />
        </div>
      )}
    </>
  )
}
