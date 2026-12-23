import { useState, useEffect, useMemo, useCallback, useRef, memo } from 'react'
import { SlotList, SlotSingle, useSlotList, useSlotVersion } from '@superone/ui-slots/react'
import { PluginSlotErrorBoundary } from '@/lib/ui-slots'
import { Plus, Settings, FolderClosed, ArrowDownUp, ArrowLeftRight, Bot, SquarePen, MessageSquare, Copy, Check, Smartphone, Wifi, Cloud, Monitor, RotateCw } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Checkbox } from '@superone/ui/components/ui/checkbox'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { useChatStore } from '@/stores/chat'
import { useAppStore, type SidebarWorkspace } from '@/stores/app'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import { parseRemoteProjectKey, projectBelongsToHost, remoteProjectKey } from '@superone/shared/remote-resource-key'
import { nodeUpgradeVersions } from '@/lib/node-upgrade'
import { useShallow } from 'zustand/react/shallow'
import { useFullscreen } from '@/hooks/useFullscreen'
import { useRemoteStatus } from '@/hooks/useRemoteStatus'
import { useHostProjects } from '@/hooks/use-host-projects'
import { loadEnvironmentItems, subscribeEnvironmentList } from '@/lib/environment-list'
import { keepViewingBot, replacementForLeftBot, viewingBotArrived } from '@/components/bots/use-active-bot'
import { arriveAtBotHome, finishBotHomeArrival, noteBotHomeThreadFailure, presentBotPanel } from '@/lib/open-bot-home'

import { cn } from '@superone/ui/lib/utils'
import { Tabs, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import { FileTree } from '@/components/sidebar/FileTree'
import { useMosaicStore } from '@/stores/mosaic'
import { hasCachedFirstSend } from '@/stores/chat-store/helpers/session-liveness'
import { switchToProjectSession } from '@/stores/chat-store/helpers/switch-to-session'
import { useSidebarSessions } from '@/components/sidebar/use-sidebar-sessions'
import { ProjectSidebarRow } from '@/components/sidebar/ProjectSidebarRow'
import { CloningProjectRow } from '@/components/sidebar/CloningProjectRow'
import { useBackgroundCloneStore } from '@/stores/background-clones'
import { PinnedSessionRow } from '@/components/sidebar/PinnedSessionRow'
import { BotSidebarList, BotSidebarSearchBar } from '@/components/sidebar/BotSidebarView'
import { SIDEBAR_HEADER_BUTTON_CLASS, SidebarSearchHeader } from '@/components/sidebar/SidebarSearchHeader'
import { useGlobalSearchStore } from '@/stores/global-search'
import { botViewLocation } from '@/components/sidebar/use-open-bot'
import { useBots } from '@/components/sidebar/use-bots'
import { useRooms } from '@/components/rooms/use-rooms'
import { DraftsSection } from '@/components/sidebar/DraftsSection'
import { useScheduledSendsSync } from '@/hooks/useScheduledSendsSync'
import { useDraftsStore } from '@/stores/drafts'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import type { EnvironmentConnection, SidebarSort } from '@/lib/multi-host/types'
import { multiHostChromeVisible } from '@/lib/multi-host/environment-kind'
import { checkoutToRecentFolder } from '@/lib/multi-host/checkout-folder'
import { arrangeEnvironment } from '@/lib/multi-host/arrange-environments'
import { refreshEnvironmentCheckouts } from '@/lib/multi-host/refresh-environment'
import { presenterFor } from '@/lib/multi-host/session-hover'
import { MultiHostEnvironmentScroll } from '@/components/sidebar/multi-host/MultiHostEnvironmentScroll'
import { useLoadMultiHostCatalog } from '@/components/sidebar/multi-host/use-load-multi-host-catalog'
import { RenameSessionDialog } from '@/components/sidebar/RenameSessionDialog'
import { SidebarCollapse } from '@/components/sidebar/SidebarCollapse'
import { SidebarAttentionBadge } from '@/components/sidebar/SidebarAttentionBadge'
import { SidebarSectionLabel } from '@/components/sidebar/SidebarSectionLabel'
import { countBotAttention, countEnvironmentAttentionSessions } from '@/components/sidebar/session-state-utils'
import { sidebarSectionPanelId, useSidebarSectionCollapsed } from '@/components/sidebar/sidebar-section-collapse'
import { EditProjectDialog } from '@/components/sidebar/EditProjectDialog'
import { AddProjectDialog } from '@/components/sidebar/add-project/AddProjectDialog'
import { HostConnectionToggle } from '@/components/sidebar/HostConnectionToggle'
import { traceSidebar, useSidebarRenderTrace } from '@/components/sidebar/sidebar-trace'
import type { RecentFolder, SessionHistoryEntry } from '@superone/shared/agent-types'
import type { EnvironmentListItem } from '@superone/shared/environment'
import { getDeleteSessionRecovery, shouldSkipDeleteConfirm, setSkipDeleteConfirm } from './session-delete-helpers'
import { CARD_HEADER_CHROME } from '@/lib/layout-constants'
import { LayoutToggle } from '@/components/coding/LayoutToggle'
import { WindowsTitlebarBrand } from '@/components/shell/WindowsTitleBar'
import { useMiniAppStore } from '@/stores/miniapp'
import { AppDrawer } from '@/components/sidebar/AppDrawer'
import { SidebarFocusView } from '@/components/sidebar/SidebarFocusView'
import { useSidebarFocusStore } from '@/stores/sidebar-focus'
import { startNewSessionFromFocus } from '@/lib/new-session-from-focus'
import { startNewSessionOnCheckout } from '@/lib/start-new-session-on-checkout'
import {
  draftScopeForFocus,
  focusContextKey,
  pinnedSessionsForFocus,
  useFocusContextCollapsed,
} from '@/components/sidebar/sidebar-focus-context'
import { AppearancePopover } from '@/components/sidebar/AppearancePopover'
import { UsageStatusIcon } from '@/components/usage/UsageStatusIcon'
import { UpdateStatusIcon } from '@/components/sidebar/UpdateStatusIcon'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@superone/ui/components/ui/tooltip'
import { CommandShortcut } from '@superone/ui/components/ui/command'

const isMac = window.app.platform === 'darwin'

const EMPTY_SESSIONS: SessionHistoryEntry[] = []

const DefaultAppSidebar = memo(function DefaultAppSidebar() {
  const { t } = useTranslation()
  const {
    navigateTo,
    selectProject,
    removeRecentFolder,
    setSidebarTab,
    setCustomSidebarTab,
    setSidebarWorkspace,
    setLastBotTarget,
    setLastSessionTarget,
    setViewingBotId,
    setBotHomeOnlyId,
    setViewingBotLanding,
    setOpenRoomId,
    setSelectedHostConnectionId,
  } = useAppStore(
    useShallow((s) => ({
      navigateTo: s.navigateTo,
      selectProject: s.selectProject,
      removeRecentFolder: s.removeRecentFolder,
      setSidebarTab: s.setSidebarTab,
      setCustomSidebarTab: s.setCustomSidebarTab,
      setSidebarWorkspace: s.setSidebarWorkspace,
      setLastBotTarget: s.setLastBotTarget,
      setLastSessionTarget: s.setLastSessionTarget,
      setViewingBotId: s.setViewingBotId,
      setBotHomeOnlyId: s.setBotHomeOnlyId,
      setViewingBotLanding: s.setViewingBotLanding,
      setOpenRoomId: s.setOpenRoomId,
      setSelectedHostConnectionId: s.setSelectedHostConnectionId,
    })),
  )
  const sidebarTab = useAppStore((s) => s.sidebarTab)
  const customSidebarTab = useAppStore((s) => s.customSidebarTab)
  const sidebarWorkspace = useAppStore((s) => s.sidebarWorkspace)
  const lastBotTarget = useAppStore((s) => s.lastBotTarget)
  const viewingBotId = useAppStore((s) => s.viewingBotId)
  const botHomeOnlyId = useAppStore((s) => s.botHomeOnlyId)
  const viewingBotLanding = useAppStore((s) => s.viewingBotLanding)
  const lastSessionTarget = useAppStore((s) => s.lastSessionTarget)
  const currentFolder = useAppStore((s) => s.currentFolder)
  const recentFolders = useAppStore((s) => s.recentFolders)
  const selectedHostConnectionId = useAppStore((s) => s.selectedHostConnectionId)
  const hasDrafts = useDraftsStore(
    (s) => (s.byConnection[selectedHostConnectionId]?.length ?? 0) > 0,
  )
  const experimentalRemoteNodesEnabled = useAppStore((s) => s.experimentalRemoteNodesEnabled)
  const experimentalBotsEnabled = useAppStore((s) => s.experimentalBotsEnabled)
  const bots = useBots(experimentalBotsEnabled)
  const rooms = useRooms(experimentalBotsEnabled)
  const openRoomId = useAppStore((s) => s.openRoomId)
  const isMac = window.app.platform === 'darwin'
  const localHostLabel = isMac ? t('sidebar.thisMac') : t('sidebar.thisPc')
  const switchSession = useChatStore((s) => s.switchSession)

  const [filesMounted, setExplorerMounted] = useState(sidebarTab === 'files')
  if (sidebarTab === 'files' && !filesMounted) setExplorerMounted(true)

  const registeredSidebarTabs = useSlotList('sidebar.tabs')
  useEffect(() => {
    if (registeredSidebarTabs.length === 0 && customSidebarTab !== null) {
      setCustomSidebarTab(null)
    }
  }, [registeredSidebarTabs.length, customSidebarTab, setCustomSidebarTab])
  const activeSidebarTab =
    customSidebarTab && registeredSidebarTabs.length > 0 ? customSidebarTab : sidebarTab
  const isCustomSidebarTab = activeSidebarTab !== 'sessions' && activeSidebarTab !== 'files'
  const handleSelectSidebarTab = useCallback(
    (tabId: string) => {
      if (tabId === 'sessions' || tabId === 'files') {
        setCustomSidebarTab(null)
        setSidebarTab(tabId)
        return
      }
      setCustomSidebarTab(tabId)
    },
    [setSidebarTab, setCustomSidebarTab],
  )

  const fetchApps = useMiniAppStore((s) => s.fetchApps)
  const activeMiniAppEnvId = currentFolder ? parseRemoteProjectKey(currentFolder)?.connectionId : undefined
  useEffect(() => { fetchApps(currentFolder ?? undefined, activeMiniAppEnvId) }, [fetchApps, currentFolder, activeMiniAppEnvId])

  // Both halves of the sidebar read queued sends — the drafts group to mark a
  // row, the project rows to order them — so the subscription lives here rather
  // than in either one.
  useScheduledSendsSync()

  const [sortMode, setSortMode] = useState<SidebarSort>(() => useMultiHostSidebarStore.getState().settings.sort)
  const [frozenRecentOrder, setFrozenRecentOrder] = useState<string[] | null>(null)
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(
    () => new Set(useMultiHostSidebarStore.getState().settings.expandedProjectKeys),
  )
  const [deleteTarget, setDeleteTarget] = useState<{ sessionId: string; title: string; folderPath: string; provider: import('@superone/shared/agent-types').HarnessId } | null>(null)
  const [copiedCmd, setCopiedCmd] = useState<'cd' | 'resume' | null>(null)
  const [removeTarget, setRemoveTarget] = useState<{
    name: string
    path: string
    id?: string
  } | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [removeDeleteData, setRemoveDeleteData] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [renameTarget, setRenameTarget] = useState<{ sessionId: string; title: string; folderPath: string } | null>(null)
  const [editProjectTarget, setEditProjectTarget] = useState<RecentFolder | null>(null)
  const [hostItems, setHostItems] = useState<EnvironmentListItem[]>([])
  /**
   * Nodes whose CLI is installing. The environment row's leading icon shows
   * the loading bars. `disconnect` drops the socket first, so project loads wait.
   */
  const [upgradingNodes, setUpgradingNodes] = useState<Readonly<Record<string, {
    label: string
    remoteVersion: string | null
    targetVersion: string
    /** A paired desktop updating its app, not a CLI node being reinstalled. */
    desktop: boolean
  }>>>({})
  const upgradingLabels = useMemo(() => {
    const labels: Record<string, string> = {}
    for (const [connectionId, node] of Object.entries(upgradingNodes)) {
      labels[connectionId] = t(node.desktop ? 'sidebar.hostDesktopUpdating' : 'sidebar.hostUpgrading', {
        label: node.label,
        ...nodeUpgradeVersions(node, t),
      })
    }
    return labels
  }, [upgradingNodes, t])
  // Shared with ChatSuggestions / ProjectSelector — never re-implement this fetch.
  const {
    projects: hostProjects,
    loading: hostProjectsLoading,
    error: hostProjectsError,
    refresh: refreshHostProjectsRaw,
  } = useHostProjects({ paused: upgradingNodes[selectedHostConnectionId] != null })
  /**
   * Nodes already handled this app run. An upgrade restarts the node, so
   * retrying on every render would take the host down repeatedly. Failures are
   * removed from the set so selecting the host again retries once.
   */
  const handledOutdatedHostsRef = useRef<Set<string>>(new Set())
  const [openProjectDialogOpen, setOpenProjectDialogOpen] = useState(false)
  const [addConnectionId, setAddConnectionId] = useState('local')
  /** Connect or disconnect requested from the host-name power button. */
  const [connectionBusy, setConnectionBusy] = useState<'connect' | 'disconnect' | null>(null)
  const [connectionBusyId, setConnectionBusyId] = useState<string | null>(null)
  const [refreshingConnectionId, setRefreshingConnectionId] = useState<string | null>(null)
  const [openingSession, setOpeningSession] = useState<{ folderPath: string; sessionId: string } | null>(null)
  const backgroundCloneTasks = useBackgroundCloneStore((s) => s.tasks)
  const visibleCloneTasks = useMemo(
    () => backgroundCloneTasks.filter((task) => task.backgrounded && task.connectionId === selectedHostConnectionId),
    [backgroundCloneTasks, selectedHostConnectionId],
  )
  const fetchRecentFolders = useAppStore((s) => s.fetchRecentFolders)
  const expandedFoldersRef = useRef(expandedFolders)
  const collapsedEnvironmentIds = useMultiHostSidebarStore((s) => s.settings.collapsedEnvironmentIds)
  const environments = useMultiHostSidebarStore((s) => s.environments)
  const sidebarFocus = useSidebarFocusStore((s) => s.target)
  const multiHostChrome = multiHostChromeVisible(experimentalRemoteNodesEnabled, hostItems)
  useLoadMultiHostCatalog(experimentalRemoteNodesEnabled)
  const catalogFolders = useMemo(
    () => environments.flatMap((bucket) => bucket.checkouts.map((checkout) => checkoutToRecentFolder(checkout))),
    [environments],
  )
  const sessionProjects = multiHostChrome && catalogFolders.length > 0 ? catalogFolders : hostProjects
  // Row callbacks read the list at click time. `recentFolders` is a new array after
  // every local open, and a callback that depends on it renders every row again.
  const sessionProjectsRef = useRef(sessionProjects)
  useEffect(() => { sessionProjectsRef.current = sessionProjects }, [sessionProjects])
  const pinnedConnectionIds = multiHostChrome
    ? ['local', ...hostItems.map((host) => host.connectionId).filter((id) => id !== 'local')]
    : undefined
  const {
    currentActiveSid, folderSessions, folderSessionsHasMore, folderChildSessions, folderChildHasMore,
    loadingFolders, folderSessionsRef,
    pinnedSessions, pinnedStatuses, settledSessions, settledHasMore, settledCounts, loadFolderSessions,
    loadMoreFolderSessions, loadChildSessions, loadMoreChildSessions, loadMoreSettledSessions, refreshFolderSessions, refreshPinned, handlePinSession,
    handleSettleSession, handleSettleAllIdleSessions, executeDeleteSession,
  } = useSidebarSessions({
    currentFolder,
    selectedHostConnectionId,
    hostProjects: sessionProjects,
    pinnedConnectionIds,
  })
  const [pinnedCollapsed, togglePinnedCollapsed] = useSidebarSectionCollapsed('pinned')
  const [skipConfirm, setSkipConfirm] = useState(false)

  // Environments for the host switcher (local + paired remotes).
  // Skip listing remotes when the experiment is off.
  const [hostItemsFor, setHostItemsFor] = useState(experimentalRemoteNodesEnabled)
  if (hostItemsFor !== experimentalRemoteNodesEnabled) {
    setHostItemsFor(experimentalRemoteNodesEnabled)
    if (!experimentalRemoteNodesEnabled) setHostItems([])
  }
  useEffect(() => {
    if (!experimentalRemoteNodesEnabled) return
    let cancelled = false
    const refresh = () => {
      void loadEnvironmentItems().then((items) => {
        if (!cancelled) setHostItems(items)
      }).catch(() => {
        if (!cancelled) setHostItems([])
      })
    }
    refresh()
    const unsub = subscribeEnvironmentList(refresh)
    return () => {
      cancelled = true
      unsub()
    }
  }, [experimentalRemoteNodesEnabled])

  // Force local host when the experiment is disabled.
  useEffect(() => {
    if (!experimentalRemoteNodesEnabled && selectedHostConnectionId !== 'local') {
      setSelectedHostConnectionId('local')
    }
  }, [experimentalRemoteNodesEnabled, selectedHostConnectionId, setSelectedHostConnectionId])

  const refreshHostProjects = useCallback(() => {
    if (selectedHostConnectionId === 'local' || hostProjectsLoading) return
    refreshHostProjectsRaw({ force: true })
  }, [selectedHostConnectionId, hostProjectsLoading, refreshHostProjectsRaw])

  const selectedHost = useMemo(
    () => hostItems.find((host) => host.connectionId === selectedHostConnectionId) ?? null,
    [hostItems, selectedHostConnectionId],
  )
  const hostLive = selectedHost?.state === 'connected' || selectedHost?.state === 'synchronizing'
  const hostConnecting = selectedHost?.state === 'connecting'
  // Keep the offline note up while disconnect finishes. Hide it only for the
  // connect click, which should show the project list loading instead.
  const hostTurnedOff = selectedHost?.desired === false && connectionBusy !== 'connect'

  const toggleHostConnection = useCallback(() => {
    if (selectedHostConnectionId === 'local' || connectionBusy) return
    const turningOff = hostLive || hostConnecting
    setConnectionBusy(turningOff ? 'disconnect' : 'connect')
    const request = turningOff
      ? window.environment.disconnect(selectedHostConnectionId)
      : window.environment.connect(selectedHostConnectionId).then(() => undefined)
    void request.catch((err: unknown) => {
      toast.error(t(turningOff ? 'sidebar.hostDisconnectFailed' : 'sidebar.hostConnectFailed', {
        message: err instanceof Error ? err.message : String(err),
      }))
    }).finally(() => {
      setConnectionBusy(null)
    })
  }, [selectedHostConnectionId, connectionBusy, hostLive, hostConnecting, t])

  // Drop selection if the remote host was forgotten.
  useEffect(() => {
    if (selectedHostConnectionId === 'local') return
    if (hostItems.length === 0) return
    if (!hostItems.some((h) => h.connectionId === selectedHostConnectionId)) {
      setSelectedHostConnectionId('local')
    }
  }, [hostItems, selectedHostConnectionId, setSelectedHostConnectionId])

  useEffect(() => {
    expandedFoldersRef.current = expandedFolders
  }, [expandedFolders])

  // Group-by, sort and which rows are open survive a reload. The host filter does not.
  useEffect(() => {
    useMultiHostSidebarStore.getState().setSort(sortMode)
  }, [sortMode])
  useEffect(() => {
    useMultiHostSidebarStore.getState().setExpandedProjectKeys([...expandedFolders])
  }, [expandedFolders])

  // Persisted expanded rows survive a restart; load their first page once their host is ready.
  useEffect(() => {
    if (multiHostChrome) {
      for (const bucket of environments) {
        if (bucket.connection === 'offline') continue
        for (const checkout of bucket.checkouts) {
          if (checkout.missing || !expandedFolders.has(checkout.pathKey)) continue
          if (folderSessionsRef.current[checkout.pathKey]) continue
          void loadFolderSessions(checkout.pathKey, 'expand')
        }
      }
      return
    }
    if (hostTurnedOff) return
    for (const folder of recentFolders) {
      if (folder.missing || !expandedFolders.has(folder.path)) continue
      if (folderSessionsRef.current[folder.path]) continue
      void loadFolderSessions(folder.path, 'expand')
    }
  }, [expandedFolders, multiHostChrome, environments, recentFolders, hostTurnedOff, loadFolderSessions, folderSessionsRef])

  const toggleExpand = useCallback((folderPath: string) => {
    // Expanding a folder only reveals its sessions. Selecting one is a row click.
    // The ref updates here, not only in the effect: one click can expand a merged
    // project and each of its checkouts before React runs the state updaters.
    const isExpanded = expandedFoldersRef.current.has(folderPath)
    const nextRef = new Set(expandedFoldersRef.current)
    if (isExpanded) nextRef.delete(folderPath)
    else nextRef.add(folderPath)
    expandedFoldersRef.current = nextRef
    setExpandedFolders((prev) => {
      const next = new Set(prev)
      if (next.has(folderPath)) next.delete(folderPath)
      else next.add(folderPath)
      return next
    })
    if (!isExpanded) {
      // A merged header is `group:<mergeKey>`. Its checkouts load on their own path keys.
      if (folderPath.startsWith('group:')) return
      const startedAt = performance.now()
      traceSidebar('project_expand:start', { folderPath, wasExpanded: isExpanded }, folderPath)
      requestAnimationFrame(() => {
        traceSidebar('project_expand:frame', {
          folderPath,
          sinceStartMs: Math.round((performance.now() - startedAt) * 100) / 100,
        }, folderPath)
      })
      void loadFolderSessions(folderPath, 'expand').then(() => {
        traceSidebar('project_expand:end', {
          folderPath,
          elapsedMs: Math.round((performance.now() - startedAt) * 100) / 100,
        }, folderPath)
      })
    } else {
      traceSidebar('project_expand:collapse', { folderPath, wasExpanded: isExpanded }, folderPath)
    }
  }, [loadFolderSessions])

  const handleSwitchSession = useCallback(async (
    folderPath: string,
    sessionId: string,
    options?: { revealProject?: boolean },
  ) => {
    // Opening a session leaves any bot room that was drawn over the chat.
    useAppStore.getState().setOpenRoomId?.(null)
    useAutomationComposerStore.getState().close()
    if (useMosaicStore.getState().focusOrReplaceFocused(folderPath, sessionId)) return
    const ps = useChatStore.getState().projectSessions[folderPath]
    const currentSid = ps?._activeSessionId
    if (folderPath === currentFolder && currentSid === sessionId) return
    // Rows rendered inside a collapsed project stay reachable on purpose;
    // expanding on click would reshuffle the list the user just aimed at.
    if (options?.revealProject !== false) {
      setExpandedFolders((prev) => prev.has(folderPath) ? prev : new Set([...prev, folderPath]))
    }
    const remote = parseRemoteProjectKey(folderPath)
    const project = remote
      ? sessionProjectsRef.current.find((p) => p.path === folderPath)
      : undefined
    if (remote && hasCachedFirstSend(ps?._sessions[sessionId])) {
      await switchToProjectSession(useChatStore.getState, folderPath, sessionId, project?.id)
      return
    }
    if (!folderSessionsRef.current[folderPath]) void loadFolderSessions(folderPath, 'switch')
    // A local resume is on this machine. The glyph spinner only covers a remote
    // hydrate, which sits beside the title long enough to read as loading.
    if (remote) setOpeningSession({ folderPath, sessionId })
    try {
      if (folderPath !== currentFolder || folderPath !== useChatStore.getState().activeProject) {
        const selected = await selectProject(folderPath, {
          connectionId: remote?.connectionId ?? 'local',
          projectId: project?.id,
          targetSessionId: sessionId,
        })
        // Another project is still active; switching there would open this
        // session's id as a new session of that project.
        if (!selected) return
      }
      await switchSession(sessionId, 'sidebar')
    } finally {
      setOpeningSession((current) => (
        current?.folderPath === folderPath && current.sessionId === sessionId ? null : current
      ))
    }
  }, [selectProject, switchSession, currentFolder, loadFolderSessions, folderSessionsRef])

  // The dialog closes at once; the row carries the progress, as it does when the confirm is skipped.
  const handleDeleteSession = useCallback(() => {
    if (!deleteTarget) return
    if (skipConfirm) setSkipDeleteConfirm()
    setDeleteTarget(null)
    setSkipConfirm(false)
    void executeDeleteSession(deleteTarget)
  }, [deleteTarget, skipConfirm, executeDeleteSession])

  const deleteTargetCli = getDeleteSessionRecovery(deleteTarget?.provider ?? 'claude', deleteTarget?.sessionId ?? '')


  // The recent order is frozen while the sidebar is open: new folders go on top,
  // removed ones drop out, and switching back to "recent" re-reads the order.
  if (frozenRecentOrder === null && recentFolders.length > 0) {
    setFrozenRecentOrder(recentFolders.map((f) => f.path))
  }
  if (frozenRecentOrder) {
    const known = new Set(frozenRecentOrder)
    const current = new Set(recentFolders.map((f) => f.path))
    const added = recentFolders.map((f) => f.path).filter((p) => !known.has(p))
    const kept = frozenRecentOrder.filter((p) => current.has(p))
    if (added.length > 0 || kept.length !== frozenRecentOrder.length) setFrozenRecentOrder([...added, ...kept])
  }
  const [prevSortMode, setPrevSortMode] = useState(sortMode)
  if (prevSortMode !== sortMode) {
    setPrevSortMode(sortMode)
    if (prevSortMode !== 'recent' && sortMode === 'recent') setFrozenRecentOrder(recentFolders.map((f) => f.path))
  }

  // useHostProjects already resolves local → recentFolders, remote → project.list.
  const sourceFolders = hostProjects

  const sortedFolders = useMemo(() => {
    if (sortMode === 'added') {
      return [...sourceFolders].sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime())
    }
    if (selectedHostConnectionId !== 'local') {
      return [...sourceFolders].sort(
        (a, b) => new Date(b.lastOpened).getTime() - new Date(a.lastOpened).getTime(),
      )
    }
    if (!frozenRecentOrder) return sourceFolders
    const indexMap = new Map(frozenRecentOrder.map((p, i) => [p, i]))
    return [...sourceFolders].sort((a, b) => {
      const ai = indexMap.get(a.path) ?? -1
      const bi = indexMap.get(b.path) ?? -1
      if (ai === -1 && bi === -1) return 0
      if (ai === -1) return -1
      if (bi === -1) return 1
      return ai - bi
    })
  }, [sourceFolders, sortMode, frozenRecentOrder, selectedHostConnectionId])

  const remoteHosts = useMemo(
    () =>
      experimentalRemoteNodesEnabled
        ? hostItems.filter((h) => h.kind === 'remote')
        : [],
    [hostItems, experimentalRemoteNodesEnabled],
  )

  // Keep the node on the desktop's version without asking. Releases are
  // frequent and a stale node breaks model discovery and agent turns outright.
  // A CLI node is reinstalled over SSH; a paired desktop updates itself unless
  // its user turned that off. Either restart continues the sessions running
  // there. The install shows on the environment row; a toast reports the outcome.
  useEffect(() => {
    for (const host of remoteHosts) {
      const upgrade = host.nodeUpgrade
      if (!upgrade) continue
      if (handledOutdatedHostsRef.current.has(host.connectionId)) continue
      handledOutdatedHostsRef.current.add(host.connectionId)

      if (!upgrade.canUpgradeOverSsh && !upgrade.canUpdateApp) {
        toast.warning(
          t('sidebar.hostOutdatedManual', { label: host.label, ...nodeUpgradeVersions(upgrade, t) }),
        )
        continue
      }

      const connectionId = host.connectionId
      // eslint-disable-next-line react-hooks/set-state-in-effect -- marks the upgrade this effect starts right below; the start (IPC, toasts) belongs in the effect
      setUpgradingNodes((current) => (
        current[connectionId]
          ? current
          : {
              ...current,
              [connectionId]: {
                label: host.label,
                remoteVersion: upgrade.remoteVersion,
                targetVersion: upgrade.targetVersion,
                desktop: !upgrade.canUpgradeOverSsh,
              },
            }
      ))
      void (async () => {
        try {
          const result = await window.environment.upgradeNode(connectionId)
          toast.success(
            t(upgrade.canUpgradeOverSsh ? 'sidebar.hostUpgraded' : 'sidebar.hostDesktopUpdated', { label: host.label, version: result.version }),
          )
          for (const w of result.warnings) toast.warning(w)
        } catch (err) {
          // A desktop that refused (updates off, or its feed has another
          // version) refuses again; its Environments row can retry by hand.
          if (upgrade.canUpgradeOverSsh) handledOutdatedHostsRef.current.delete(connectionId)
          toast.error(
            t('sidebar.hostUpgradeFailed', {
              label: host.label,
              error: err instanceof Error ? err.message : String(err),
            }),
          )
        } finally {
          setUpgradingNodes((current) => {
            if (!current[connectionId]) return current
            const { [connectionId]: _, ...next } = current
            return next
          })
          // Node restarted underneath us — reload its project list on the new socket.
          refreshHostProjectsRaw({ force: true })
          void refreshEnvironmentCheckouts(connectionId).catch(() => {})
        }
      })()
    }
  }, [remoteHosts, t, refreshHostProjectsRaw])

  const selectedHostLabel = useMemo(() => {
    if (selectedHostConnectionId === 'local') return localHostLabel
    return (
      remoteHosts.find((h) => h.connectionId === selectedHostConnectionId)?.label ?? localHostLabel
    )
  }, [selectedHostConnectionId, localHostLabel, remoteHosts])

  const expandedTraceState = useMemo(() => Array.from(expandedFolders).sort().map((folderPath) => {
    const cached = folderSessions[folderPath] ?? []
    return {
      folderPath,
      cachedCount: cached.length,
      hiddenCount: cached.filter((session) => session.isHidden).length,
      inMemoryCount: 0,
      liveCount: 0,
      unseenCount: 0,
      activeSessionId: currentFolder === folderPath ? currentActiveSid ?? null : null,
    }
  }), [expandedFolders, folderSessions, currentFolder, currentActiveSid])

  const handleRemoveProject = useCallback((folder: RecentFolder) => {
    setRemoveError(null)
    setRemoveDeleteData(false)
    setRemoveTarget({ name: folder.name, path: folder.path, id: folder.id })
  }, [])

  const confirmRemoveProject = useCallback(async () => {
    if (!removeTarget || removeBusy) return
    setRemoveBusy(true)
    setRemoveError(null)
    try {
      const remoteTarget = parseRemoteProjectKey(removeTarget.path)
      if (!remoteTarget) {
        await removeRecentFolder(removeTarget.path, { deleteData: removeDeleteData })
      } else {
        await window.environment.removeProject(remoteTarget.connectionId, {
          projectId: removeTarget.id,
          path: removeTarget.path,
        })
        // EnvironmentHost drops the row from its project cache on removeProject,
        // so one bus signal repaints every useHostProjects instance (sidebar
        // included) without an optimistic local copy.
        const { notifyHostProjectsChanged } = await import('@/lib/host-projects-bus')
        notifyHostProjectsChanged()
        // Clear in-memory chat state for this remote project key (always, not only when active).
        const { useChatStore } = await import('@/stores/chat')
        const wasActive = useAppStore.getState().currentFolder === removeTarget.path
        useChatStore.setState((s) => {
          const { [removeTarget.path]: _, ...projectSessions } = s.projectSessions
          return {
            projectSessions,
            ...(wasActive || s.activeProject === removeTarget.path
              ? { activeProject: null }
              : {}),
          }
        })
        if (wasActive) {
          useAppStore.setState({ currentFolder: null, currentProjectId: null })
        }
      }
      setExpandedFolders((prev) => {
        const next = new Set(prev)
        next.delete(removeTarget.path)
        return next
      })
      setRemoveTarget(null)
    } catch (err) {
      setRemoveError(err instanceof Error ? err.message : String(err))
    } finally {
      setRemoveBusy(false)
    }
  }, [removeTarget, removeBusy, removeDeleteData, removeRecentFolder])

  const handleRequestRenameSession = useCallback((target: { sessionId: string; title: string; folderPath: string }) => {
    setRenameTarget(target)
  }, [])

  const handleRequestDeleteSession = useCallback((target: { sessionId: string; title: string; folderPath: string; provider: import('@superone/shared/agent-types').HarnessId }) => {
    if (shouldSkipDeleteConfirm()) {
      void executeDeleteSession(target)
    } else {
      setDeleteTarget(target)
    }
  }, [executeDeleteSession])

  const handleNewSession = useCallback((folderPath: string) => {
    const projectId = sessionProjectsRef.current.find((project) => project.path === folderPath)?.id
    void startNewSessionOnCheckout(folderPath, projectId).then(() => {
      if (!parseRemoteProjectKey(folderPath)) return
      setExpandedFolders((prev) => (prev.has(folderPath) ? prev : new Set([...prev, folderPath])))
    })
  }, [])

  const refreshOneEnvironment = useCallback((connectionId: string) => {
    setRefreshingConnectionId(connectionId)
    void refreshEnvironmentCheckouts(connectionId).catch((err: unknown) => {
      toast.error(err instanceof Error ? err.message : String(err))
    }).finally(() => {
      setRefreshingConnectionId((current) => (current === connectionId ? null : current))
    })
  }, [])

  const toggleEnvironmentConnection = useCallback((connectionId: string, connection: EnvironmentConnection) => {
    if (connectionBusyId) return
    const turningOff = connection !== 'offline'
    setConnectionBusyId(connectionId)
    const request = turningOff
      ? window.environment.disconnect(connectionId)
      : window.environment.connect(connectionId).then(() => undefined)
    void request.catch((err: unknown) => {
      toast.error(t(turningOff ? 'sidebar.hostDisconnectFailed' : 'sidebar.hostConnectFailed', {
        message: err instanceof Error ? err.message : String(err),
      }))
    }).finally(() => {
      setConnectionBusyId((current) => (current === connectionId ? null : current))
    })
  }, [connectionBusyId, t])

  // The hover card, not the experiment flag, carries the project and environment.
  // A local pin uses this machine even when the catalog is not loaded.
  const localHoverEnvironment = useMemo(() => ({
    label: localHostLabel,
    kind: 'local' as const,
    connection: 'connected' as const,
  }), [localHostLabel])
  const pinPresentation = (session: (typeof pinnedSessions)[number]) => {
    const bucket = environments.find((item) => projectBelongsToHost(session.folderPath, item.connectionId))
    if (bucket) {
      const checkout = bucket.checkouts.find((item) => item.pathKey === session.folderPath)
      const projectName = checkout?.name ?? session.folderName
      return presenterFor(bucket, projectName, session.folderPath, checkout?.repoIdentity ?? null)(session)
    }
    if (parseRemoteProjectKey(session.folderPath)) return null
    return presenterFor(localHoverEnvironment, session.folderName, session.folderPath)(session)
  }

  const draftConnectionIds = useMemo(() => (multiHostChrome
    ? ['local', ...hostItems.map((host) => host.connectionId).filter((id) => id !== 'local')]
    : [selectedHostConnectionId]), [multiHostChrome, hostItems, selectedHostConnectionId])
  const offlineDraftConnectionIds = useMemo(() => (
    multiHostChrome
      ? environments.filter((bucket) => bucket.connection === 'offline').map((bucket) => bucket.connectionId)
      : hostTurnedOff ? draftConnectionIds : []
  ), [multiHostChrome, environments, hostTurnedOff, draftConnectionIds])

  useSidebarRenderTrace({
    sidebarTab,
    currentFolder,
    recentFolderCount: sortedFolders.length,
    pinnedCount: pinnedSessions.length,
    expanded: expandedTraceState,
  })

  const hasBots = bots.length > 0
  const isBotMode = hasBots && sidebarWorkspace === 'bots'
  const showBotList = isBotMode && activeSidebarTab === 'sessions'
  const sessionAttentionCheckouts = useMemo(() => {
    const botHomePaths = new Set(bots.map((bot) => bot.homePath))
    const keys = new Set<string>()
    for (const bucket of environments) {
      for (const checkout of bucket.checkouts) {
        if (!botHomePaths.has(checkout.pathKey)) keys.add(checkout.pathKey)
      }
    }
    for (const project of sessionProjects) {
      if (!botHomePaths.has(project.path)) keys.add(project.path)
    }
    return [...keys].map((pathKey) => ({ pathKey }))
  }, [bots, environments, sessionProjects])
  const sessionAttentionCount = useChatStore((state) => (
    isBotMode
      ? countEnvironmentAttentionSessions(state.projectSessions, sessionAttentionCheckouts, folderSessions, folderChildSessions)
      : 0
  ))
  const botAttentionCount = useMemo(() => (
    hasBots && !isBotMode ? countBotAttention(bots, rooms) : 0
  ), [hasBots, isBotMode, bots, rooms])
  const workspaceAttentionCount = isBotMode ? sessionAttentionCount : botAttentionCount
  const togglePrimaryOnClickRef = useRef(false)

  const prevNavRef = useRef<{ roomId: string | null; folder: string | null; sessionId: string | null | undefined; botsReady: boolean }>({
    roomId: openRoomId,
    folder: currentFolder,
    sessionId: currentActiveSid,
    botsReady: bots.length > 0,
  })
  const previousBotsRef = useRef(bots)
  const leaveBotRequest = useRef<symbol | null>(null)
  useEffect(() => {
    const prev = prevNavRef.current
    const navChanged = prev.roomId !== openRoomId || prev.folder !== currentFolder || prev.sessionId !== currentActiveSid
    const botsJustLoaded = !prev.botsReady && bots.length > 0
    prevNavRef.current = { roomId: openRoomId, folder: currentFolder, sessionId: currentActiveSid, botsReady: bots.length > 0 }

    const previousBots = previousBotsRef.current
    previousBotsRef.current = bots
    const viewedBotLeft = Boolean(
      viewingBotId
      && previousBots.some((bot) => bot.id === viewingBotId)
      && !bots.some((bot) => bot.id === viewingBotId),
    )
    if (viewedBotLeft && viewingBotId && !openRoomId) {
      const next = replacementForLeftBot(bots, viewingBotId, { folder: currentFolder, sessionId: currentActiveSid })
      useAppStore.getState().setBotHomeThreadError(viewingBotId, null)
      if (!next) {
        setViewingBotId(null)
        setBotHomeOnlyId(null)
        setViewingBotLanding(null)
        return
      }
      const alreadyHome = Boolean(
        currentActiveSid && (currentFolder === next.homePath || currentActiveSid === next.homeSessionId),
      )
      presentBotPanel(next.id)
      if (alreadyHome) return
      const request = Symbol()
      leaveBotRequest.current = request
      void window.app.bots.openHome(next.id).then(async (home) => {
        if (leaveBotRequest.current !== request || useAppStore.getState().viewingBotId !== next.id) return
        arriveAtBotHome(next.id, home)
        await handleSwitchSession(home.projectPath, home.sessionId)
        if (leaveBotRequest.current !== request || useAppStore.getState().viewingBotId !== next.id) return
        finishBotHomeArrival(next.id)
      }).catch((err: unknown) => {
        if (leaveBotRequest.current !== request) return
        noteBotHomeThreadFailure(next.id, err)
      })
      return
    }

    if (openRoomId) {
      if (viewingBotId) setViewingBotId(null)
      if (botHomeOnlyId) setBotHomeOnlyId(null)
      if (viewingBotLanding) setViewingBotLanding(null)
      setLastBotTarget({ kind: 'room', roomId: openRoomId })
      if (navChanged || botsJustLoaded) setSidebarWorkspace('bots')
      return
    }
    if (!currentFolder) return
    const matchedBot = bots.find((bot) => bot.homePath === currentFolder)
      ?? bots.find((bot) => bot.homeSessionId && bot.homeSessionId === currentActiveSid)
    if (matchedBot && !viewingBotId) {
      setLastBotTarget({ kind: 'bot', botId: matchedBot.id })
      if (navChanged || botsJustLoaded) setSidebarWorkspace('bots')
      return
    }
    // Bot Home stays up while its Home Thread is missing. A folder or session
    // change is either that thread landing, or the user opening another session.
    const viewing = viewingBotId ? bots.find((bot) => bot.id === viewingBotId) ?? { id: viewingBotId, homePath: null, homeSessionId: null } : null
    const folderChanged = prev.folder !== currentFolder
    const sessionChanged = prev.sessionId !== currentActiveSid
    const nav = { folderChanged, sessionChanged, currentFolder, currentSessionId: currentActiveSid, viewing, landing: viewingBotLanding }
    if (keepViewingBot(nav)) {
      if (viewing && botHomeOnlyId && viewingBotArrived(nav)) setBotHomeOnlyId(null)
      if (viewing) setLastBotTarget({ kind: 'bot', botId: viewing.id })
      if (navChanged || botsJustLoaded) setSidebarWorkspace('bots')
      return
    }
    if (viewingBotId) setViewingBotId(null)
    if (botHomeOnlyId) setBotHomeOnlyId(null)
    if (viewingBotLanding) setViewingBotLanding(null)
    if (matchedBot) {
      setLastBotTarget({ kind: 'bot', botId: matchedBot.id })
      if (navChanged || botsJustLoaded) setSidebarWorkspace('bots')
      return
    }
    if (experimentalBotsEnabled && bots.length === 0) return
    setLastSessionTarget({ projectPath: currentFolder, sessionId: currentActiveSid ?? null })
    if (navChanged) setSidebarWorkspace('sessions')
  }, [
    openRoomId,
    currentFolder,
    currentActiveSid,
    bots,
    experimentalBotsEnabled,
    viewingBotId,
    botHomeOnlyId,
    viewingBotLanding,
    setLastBotTarget,
    setViewingBotId,
    setBotHomeOnlyId,
    setViewingBotLanding,
    setLastSessionTarget,
    setSidebarWorkspace,
    handleSwitchSession,
  ])

  const switchWorkspace = useCallback(async (next: SidebarWorkspace) => {
    if (next === 'bots') {
      if (bots.length === 0) return
      setCustomSidebarTab(null)
      setSidebarTab('sessions')
      setSidebarWorkspace('bots')
      if (lastBotTarget?.kind === 'room' && rooms.some((room) => room.id === lastBotTarget.roomId)) {
        setOpenRoomId(lastBotTarget.roomId)
        return
      }
      const targetBot = (
        lastBotTarget?.kind === 'bot' ? bots.find((bot) => bot.id === lastBotTarget.botId) : null
      ) ?? bots.find((bot) => bot.isMain) ?? bots[0]
      if (!targetBot) return
      const alreadyHome = Boolean(currentActiveSid && (currentFolder === targetBot.homePath || currentActiveSid === targetBot.homeSessionId))
      presentBotPanel(targetBot.id)
      if (alreadyHome) return
      try {
        const home = await window.app.bots.openHome(targetBot.id)
        arriveAtBotHome(targetBot.id, home)
        await handleSwitchSession(home.projectPath, home.sessionId)
        finishBotHomeArrival(targetBot.id)
      } catch (err) {
        noteBotHomeThreadFailure(targetBot.id, err)
      }
      return
    }

    setViewingBotId(null)
    setBotHomeOnlyId(null)
    setViewingBotLanding(null)
    setSidebarWorkspace('sessions')
    setCustomSidebarTab(null)
    setSidebarTab('sessions')
    setOpenRoomId(null)
    if (lastSessionTarget) {
      if (lastSessionTarget.sessionId) {
        await handleSwitchSession(lastSessionTarget.projectPath, lastSessionTarget.sessionId)
      } else {
        await selectProject(lastSessionTarget.projectPath)
      }
      return
    }
    const onBotFolder = Boolean(currentFolder && bots.some((bot) => bot.homePath === currentFolder))
    if (onBotFolder && sortedFolders[0]) {
      await selectProject(sortedFolders[0].path)
    }
  }, [
    bots,
    rooms,
    lastBotTarget,
    lastSessionTarget,
    currentFolder,
    currentActiveSid,
    sortedFolders,
    setSidebarWorkspace,
    setSidebarTab,
    setCustomSidebarTab,
    setOpenRoomId,
    setViewingBotId,
    setBotHomeOnlyId,
    setViewingBotLanding,
    handleSwitchSession,
    selectProject,
  ])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey : e.ctrlKey
      if (!mod || e.shiftKey || e.altKey) return
      if (e.key === '1') {
        e.preventDefault()
        if (activeSidebarTab !== 'sessions') {
          handleSelectSidebarTab('sessions')
          return
        }
        if (hasBots) {
          void switchWorkspace(sidebarWorkspace === 'bots' ? 'sessions' : 'bots')
        }
        return
      }
      if (e.key === '2') {
        e.preventDefault()
        handleSelectSidebarTab(activeSidebarTab === 'files' ? 'sessions' : 'files')
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [isMac, hasBots, sidebarWorkspace, activeSidebarTab, switchWorkspace, handleSelectSidebarTab])

  const showSessionFocus = !showBotList && sidebarTab === 'sessions' && sidebarFocus != null
  const focusContext = sidebarFocus && sidebarFocus.kind !== 'session' ? sidebarFocus : null
  const focusPinned = useMemo(
    () => (focusContext ? pinnedSessionsForFocus(pinnedSessions, focusContext, environments) : pinnedSessions),
    [focusContext, pinnedSessions, environments],
  )
  const focusDrafts = useMemo(
    () => (focusContext ? draftScopeForFocus(focusContext, environments) : null),
    [focusContext, environments],
  )
  const focusCollapsed = useFocusContextCollapsed(focusContextKey(sidebarFocus))
  const pinnedForList = focusContext ? focusPinned : pinnedSessions
  const pinnedIsCollapsed = focusContext ? focusCollapsed.pinned : pinnedCollapsed
  const togglePinnedSection = focusContext ? focusCollapsed.togglePinned : togglePinnedCollapsed
  const showPinned = !showBotList && pinnedForList.length > 0 && sidebarTab === 'sessions' && (!showSessionFocus || focusContext)
  const showDrafts = !showBotList && sidebarTab === 'sessions' && (!showSessionFocus || focusContext)
  const pinnedAndDrafts = (showPinned || showDrafts) ? (
    <>
      {showPinned && (
        <div className="flex min-w-0 flex-col px-2 pt-1 pb-1">
          <SidebarSectionLabel
            section="pinned"
            count={pinnedForList.length}
            collapsed={pinnedIsCollapsed}
            onToggle={togglePinnedSection}
          >
            {t('sidebar.pinned')}
          </SidebarSectionLabel>
          <SidebarCollapse id={sidebarSectionPanelId('pinned')} open={!pinnedIsCollapsed}>
              {pinnedForList.map((s) => {
                const [pinStatus, pinUnseenFlag] = (pinnedStatuses[s.sessionId] ?? ':0').split(':')
                const presentation = pinPresentation(s)
                return (
                  <PinnedSessionRow
                    key={s.sessionId}
                    session={s}
                    isActive={currentFolder === s.folderPath && currentActiveSid === s.sessionId}
                    status={pinStatus}
                    isUnseen={pinUnseenFlag === '1'}
                    opening={openingSession?.folderPath === s.folderPath && openingSession.sessionId === s.sessionId}
                    hover={presentation?.hover}
                    environmentOffline={presentation?.environmentOffline}
                    onSwitchSession={handleSwitchSession}
                    onPinSession={handlePinSession}
                    onSettleSession={handleSettleSession}
                    onRenameSession={handleRequestRenameSession}
                    onDeleteSession={handleRequestDeleteSession}
                  />
                )
              })}
          </SidebarCollapse>
        </div>
      )}
      {showDrafts && (
        <div className="min-w-0 px-2">
          <DraftsSection
            connectionIds={focusDrafts ? focusDrafts.connectionIds : draftConnectionIds}
            offlineConnectionIds={focusDrafts ? focusDrafts.offlineConnectionIds : offlineDraftConnectionIds}
            projectKey={focusDrafts?.projectKey}
            projectKeys={focusDrafts?.projectKeys}
            collapsed={focusContext ? focusCollapsed.drafts : undefined}
            onToggleCollapsed={focusContext ? focusCollapsed.toggleDrafts : undefined}
          />
        </div>
      )}
    </>
  ) : null

  return (
    <>
      <div className={cn('mx-2 mb-1 shrink-0', !isMac && 'pt-2')}>
        {isBotMode ? (
          <BotSidebarSearchBar
            bots={bots}
            openHome={(botId) => window.app.bots.openHome(botId)}
            onSwitchSession={handleSwitchSession}
            onOpenRoom={(roomId) => { useAutomationComposerStore.getState().close(); setOpenRoomId(roomId) }}
            onClearRoom={() => setOpenRoomId(null)}
            location={botViewLocation(openRoomId, currentActiveSid)}
          />
        ) : (
          <SidebarSearchHeader
            label={t('globalSearch.triggerLabel')}
            shortcutHint={isMac ? '⌘K' : 'Ctrl+K'}
            onSearchClick={() => useGlobalSearchStore.getState().openSearch({ scope: 'all' })}
            action={(
              <TooltipProvider delayDuration={300}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      aria-label={t('sidebar.newSession')}
                      onClick={() => void startNewSessionFromFocus()}
                      className={SIDEBAR_HEADER_BUTTON_CLASS}
                    >
                      <SquarePen className="size-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    <span>{t('sidebar.newSession')}</span>{' '}
                    <CommandShortcut>{isMac ? '⌘N' : 'Ctrl+N'}</CommandShortcut>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
          />
        )}
      </div>
      <Tabs value={activeSidebarTab} onValueChange={handleSelectSidebarTab} className="mx-1.5 mb-1 shrink-0">
        <TabsList className="sidebar-session-tabs">
          <TabsTrigger
            value="sessions"
            className="py-2"
            data-workspace-mode={isBotMode ? 'bots' : 'sessions'}
            title={hasBots ? `${t('bots.sidebar.switchWorkspace')} (${isMac ? '⌘1' : 'Ctrl+1'})` : undefined}
            onMouseDownCapture={() => {
              togglePrimaryOnClickRef.current = activeSidebarTab === 'sessions'
            }}
            onClick={(e) => {
              const shouldToggle = e.detail === 0 ? activeSidebarTab === 'sessions' : togglePrimaryOnClickRef.current
              togglePrimaryOnClickRef.current = false
              if (hasBots && shouldToggle) {
                void switchWorkspace(sidebarWorkspace === 'bots' ? 'sessions' : 'bots')
              }
            }}
          >
            {isBotMode ? <Bot className="size-3.5 shrink-0" /> : <MessageSquare className="size-3.5 shrink-0" />}
            <span>{isBotMode ? t('sidebar.bots') : t('sidebar.tabs.sessions')}</span>
            {hasBots && (
              workspaceAttentionCount > 0
                ? <SidebarAttentionBadge count={workspaceAttentionCount} slot="workspace-attention-count" />
                : <ArrowLeftRight className="size-3 shrink-0 opacity-50" />
            )}
          </TabsTrigger>
          <TabsTrigger value="files" className="py-2">
            <FolderClosed className="size-3.5" />
            {t('sidebar.tabs.files')}
          </TabsTrigger>
          <PluginSlotErrorBoundary fallback={null}>
            <SlotList
              name="sidebar.tabs"
              props={{ area: 'tab', activeTab: activeSidebarTab, onSelectTab: handleSelectSidebarTab }}
            />
          </PluginSlotErrorBoundary>
        </TabsList>
      </Tabs>

      <AppDrawer />
      <PluginSlotErrorBoundary fallback={null}>
        <SlotList name="sidebar.drawer" props={{ open: true }} />
      </PluginSlotErrorBoundary>

      {showBotList ? (
        <BotSidebarList
          query=""
          bots={bots}
          activeFolder={currentFolder}
          activeSessionId={currentActiveSid ?? null}
          openHome={(botId) => window.app.bots.openHome(botId)}
          onSwitchSession={handleSwitchSession}
          rooms={rooms}
          activeRoomId={openRoomId}
          onOpenRoom={(roomId) => { useAutomationComposerStore.getState().close(); setOpenRoomId(roomId) }}
          onClearRoom={() => setOpenRoomId(null)}
        />
      ) : (
        <>

      {!showSessionFocus && !isCustomSidebarTab && pinnedAndDrafts}

      {filesMounted && (
        <div className={cn('min-h-0 flex-1', activeSidebarTab !== 'files' && 'hidden')}>
          <FileTree />
        </div>
      )}

      {isCustomSidebarTab && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <PluginSlotErrorBoundary fallback={null}>
            <SlotList
              name="sidebar.tabs"
              props={{ area: 'content', activeTab: activeSidebarTab, onSelectTab: handleSelectSidebarTab }}
            />
          </PluginSlotErrorBoundary>
        </div>
      )}

      {isCustomSidebarTab ? null : showSessionFocus ? (
        <SidebarFocusView
          belowBar={focusContext ? pinnedAndDrafts : null}
          environments={environments}
          sort={sortMode}
          expandedProjectKeys={expandedFolders}
          folders={sortedFolders}
          localHostLabel={localHostLabel}
          folderSessions={folderSessions}
          sessionsHasMore={folderSessionsHasMore}
          onLoadMoreSessions={loadMoreFolderSessions}
          childSessions={folderChildSessions}
          childSessionsHasMore={folderChildHasMore}
          onLoadChildSessions={loadChildSessions}
          onLoadMoreChildSessions={loadMoreChildSessions}
          settledSessions={settledSessions}
          settledHasMore={settledHasMore}
          settledCounts={settledCounts}
          onLoadMoreSettled={loadMoreSettledSessions}
          loadingFolders={loadingFolders}
          openingSession={openingSession}
          onToggleProject={toggleExpand}
          onSwitchSession={handleSwitchSession}
          onPinSession={handlePinSession}
          onSettleSession={handleSettleSession}
          onRenameSession={handleRequestRenameSession}
          onDeleteSession={handleRequestDeleteSession}
          onEditProject={setEditProjectTarget}
          onRemoveProject={handleRemoveProject}
          onNewSession={handleNewSession}
          onSettleAllIdleSessions={handleSettleAllIdleSessions}
          onRefreshEnvironment={refreshOneEnvironment}
          onToggleConnection={toggleEnvironmentConnection}
          onAddProject={(connectionId) => {
            setAddConnectionId(connectionId)
            setOpenProjectDialogOpen(true)
          }}
          connectionBusyId={connectionBusyId}
          refreshingConnectionId={refreshingConnectionId}
          upgradingLabels={upgradingLabels}
          onLoadFolderSessions={(folderPath) => { void loadFolderSessions(folderPath, 'expand') }}
        />
      ) : (
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', activeSidebarTab !== 'sessions' && 'hidden')}>
      {!multiHostChrome && (
      <div className="flex items-center justify-between px-1.5 pt-1.5 pb-0.5">
        <span className="truncate px-1.5 py-0.5 text-sm font-medium text-sidebar-foreground/70">
          {t('sidebar.projects')}
        </span>
        <div className="flex items-center gap-0.5">
          <IconButton
            size="sm"
            tooltip={t('sidebar.addProject.title')}
            onClick={() => {
              setAddConnectionId(selectedHostConnectionId)
              setOpenProjectDialogOpen(true)
            }}
          >
            <Plus />
          </IconButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                size="sm"
                tooltip={t('sidebar.sort.title')}
              >
                <ArrowDownUp />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem onClick={() => setSortMode('recent')} className="text-xs">
                {sortMode === 'recent' ? '✓ ' : '   '}{t('sidebar.sort.recent')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortMode('added')} className="text-xs">
                {sortMode === 'added' ? '✓ ' : '   '}{t('sidebar.sort.added')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {selectedHostConnectionId !== 'local' && (
            <>
              <IconButton
                size="sm"
                tooltip={t('common.refresh')}
                disabled={hostProjectsLoading || hostTurnedOff}
                onClick={refreshHostProjects}
              >
                <RotateCw className={cn(hostProjectsLoading && 'animate-spin')} />
              </IconButton>
              <HostConnectionToggle
                connected={hostLive || hostConnecting}
                busy={connectionBusy !== null}
                spinning={hostConnecting}
                onToggle={toggleHostConnection}
              />
            </>
          )}
        </div>
      </div>
      )}

      <div className="min-h-0 min-w-0 flex-1">
        {multiHostChrome ? (
          environments.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-4 text-xs text-sidebar-foreground/70">
              {t('common.loading')}
            </div>
          ) : (
            <MultiHostEnvironmentScroll
                environments={environments}
                groupBy="environment"
                sort={sortMode}
                expandedProjectKeys={expandedFolders}
                collapsedEnvironmentIds={collapsedEnvironmentIds}
                folderSessions={folderSessions}
                sessionsHasMore={folderSessionsHasMore}
                onLoadMoreSessions={loadMoreFolderSessions}
                childSessions={folderChildSessions}
                childSessionsHasMore={folderChildHasMore}
                onLoadChildSessions={loadChildSessions}
                onLoadMoreChildSessions={loadMoreChildSessions}
                settledSessions={settledSessions}
                settledHasMore={settledHasMore}
                settledCounts={settledCounts}
                onLoadMoreSettled={loadMoreSettledSessions}
                loadingFolders={loadingFolders}
                openingSession={openingSession}
                onToggleProject={toggleExpand}
                onToggleEnvironment={(environmentId) => useMultiHostSidebarStore.getState().toggleEnvironmentExpanded(environmentId)}
                onMoveEnvironment={(activeId, overId) => { void arrangeEnvironment(activeId, overId) }}
                onSwitchSession={handleSwitchSession}
                onPinSession={handlePinSession}
                onSettleSession={handleSettleSession}
                onRenameSession={handleRequestRenameSession}
                onDeleteSession={handleRequestDeleteSession}
                onEditProject={setEditProjectTarget}
                onRemoveProject={handleRemoveProject}
                onNewSession={handleNewSession}
                onSettleAllIdleSessions={handleSettleAllIdleSessions}
                onRefreshEnvironment={refreshOneEnvironment}
                onToggleConnection={toggleEnvironmentConnection}
                onAddProject={(connectionId) => {
                  setAddConnectionId(connectionId)
                  setOpenProjectDialogOpen(true)
                }}
                connectionBusyId={connectionBusyId}
                refreshingConnectionId={refreshingConnectionId}
                upgradingLabels={upgradingLabels}
              />
          )
        ) : selectedHostConnectionId !== 'local' && hostProjectsError && !hostTurnedOff ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center text-xs text-sidebar-foreground/70">
            <Button
              variant="outline"
              size="sm"
              className="h-7 border-sidebar-border bg-sidebar text-sidebar-foreground hover:bg-sidebar-hover"
              onClick={refreshHostProjects}
            >
              {t('common.retry')}
            </Button>
            <span className="break-words px-2">{hostProjectsError}</span>
          </div>
        ) : hostProjectsLoading && !hostTurnedOff ? (
          <div className="flex flex-1 items-center justify-center p-4 text-xs text-sidebar-foreground/70">
            {t('common.loading')}
          </div>
        ) : (
          <ScrollArea type="scroll" edgeFade className="sidebar-scroll h-full">
            <div className="flex w-0 min-w-full flex-col px-2 pb-1.5 [&>*]:min-w-0">
              {hostTurnedOff ? (
                <div className="flex flex-col items-center justify-center gap-1 p-4 text-center text-xs text-sidebar-foreground/70">
                  <span>{t('sidebar.hostDisconnected')}</span>
                  <span className="break-words px-2">{t('sidebar.hostConnectHint')}</span>
                </div>
              ) : (
                <>
                  {visibleCloneTasks.map((task) => (
                    <CloningProjectRow
                      key={task.cloneId}
                      name={task.directoryName}
                      progress={task.progress}
                    />
                  ))}
                  {sortedFolders.map((folder) => {
                    return (
                      <ProjectSidebarRow
                        key={folder.path}
                        folder={folder}
                        isExpanded={expandedFolders.has(folder.path)}
                        sessions={folderSessions[folder.path] ?? EMPTY_SESSIONS}
                        sessionsHasMore={folderSessionsHasMore[folder.path] ?? false}
                        onLoadMoreSessions={loadMoreFolderSessions}
                        childSessions={folderChildSessions[folder.path]}
                        childSessionsHasMore={folderChildHasMore[folder.path]}
                        onLoadChildSessions={loadChildSessions}
                        onLoadMoreChildSessions={loadMoreChildSessions}
                        settledSessions={settledSessions}
                        settledHasMore={settledHasMore[folder.path] ?? false}
                        settledCount={settledCounts[folder.path]}
                        onLoadMoreSettled={loadMoreSettledSessions}
                        sessionsLoading={loadingFolders[folder.path] === true}
                        openingSessionId={openingSession?.folderPath === folder.path ? openingSession.sessionId : null}
                        onToggleExpand={toggleExpand}
                        onSwitchSession={handleSwitchSession}
                        onPinSession={handlePinSession}
                        onSettleSession={handleSettleSession}
                        onEditProject={setEditProjectTarget}
                        onRemoveProject={handleRemoveProject}
                        onRenameSession={handleRequestRenameSession}
                        onDeleteSession={handleRequestDeleteSession}
                        onNewSession={handleNewSession}
                        onSettleAllIdleSessions={handleSettleAllIdleSessions}
                        sessionPresentation={presenterFor(
                          localHoverEnvironment,
                          folder.name,
                          folder.path,
                          environments.flatMap((b) => b.checkouts).find((c) => c.pathKey === folder.path)?.repoIdentity ?? null,
                        )}
                      />
                    )
                  })}
                </>
              )}
              {!hostTurnedOff && sortedFolders.length === 0 && visibleCloneTasks.length === 0 && !hasDrafts && (
                <div className="flex flex-1 items-center justify-center p-4 text-xs text-sidebar-foreground/70">
                  {t('sidebar.empty')}
                </div>
              )}
            </div>
          </ScrollArea>
        )}
      </div>
      </div>
      )}
        </>
      )}

      <div className="flex items-center gap-1 px-3 py-2">
        <TooltipProvider delayDuration={300}>
          <Tooltip>
            <TooltipTrigger asChild>
              <IconButton size="sm" onClick={() => navigateTo('settings')}>
                <Settings />
              </IconButton>
            </TooltipTrigger>
            <TooltipContent side="top"><span>{t('sidebar.settings')}</span> <CommandShortcut>{isMac ? '⌘,' : 'Ctrl+,'}</CommandShortcut></TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <AppearancePopover />
        <RemoteStatusIcon />
        <UsageStatusIcon />
        <UpdateStatusIcon />
        <PluginSlotErrorBoundary fallback={null}>
          <SlotList name="sidebar.footer.actions" props={{}} />
        </PluginSlotErrorBoundary>
      </div>

      <AddProjectDialog
        open={openProjectDialogOpen}
        onOpenChange={setOpenProjectDialogOpen}
        connectionId={addConnectionId}
        hostLabel={addConnectionId === 'local' ? localHostLabel : (remoteHosts.find((host) => host.connectionId === addConnectionId)?.label ?? selectedHostLabel)}
        onOpened={(project) => {
          if (addConnectionId === 'local') {
            void fetchRecentFolders()
            void selectProject(project.path)
          } else {
            // One bus signal refreshes every useHostProjects instance (this
            // sidebar included), then select the new project.
            void import('@/lib/host-projects-bus').then(({ notifyHostProjectsChanged }) => {
              notifyHostProjectsChanged()
            })
            void selectProject(remoteProjectKey(addConnectionId, project.path), {
              connectionId: addConnectionId,
              projectId: project.projectId,
            })
          }
        }}
      />

      {/* Delete session confirmation dialog */}
      <Dialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) { setDeleteTarget(null); setCopiedCmd(null) } }}>
        <DialogContent showCloseButton={false} className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('sidebar.deleteSession.title')}</DialogTitle>
            <DialogDescription asChild>
              <div className="min-w-0">
                <span className="font-medium text-foreground">{deleteTarget?.title}</span> {t('sidebar.deleteSession.descriptionPrefix')} {deleteTargetCli.cliName}{t('sidebar.deleteSession.descriptionSuffix')}
                <div className="mt-2 flex min-w-0 flex-col gap-1">
                  {([
                    ['cd', `cd ${deleteTarget?.folderPath}`],
                    ['resume', deleteTargetCli.resumeCommand],
                  ] as const).map(([key, cmd]) => (
                    <code
                      key={key}
                      onClick={() => {
                        navigator.clipboard.writeText(cmd)
                        setCopiedCmd(key)
                        setTimeout(() => setCopiedCmd((v) => v === key ? null : v), 2000)
                      }}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-md bg-muted px-3 py-2 text-xs text-foreground transition-colors hover:bg-muted/80"
                    >
                      <span className="min-w-0 truncate">{cmd}</span>
                      {copiedCmd === key
                        ? <Check className="size-3.5 shrink-0 text-success" />
                        : <Copy className="size-3.5 shrink-0 text-muted-foreground" />
                      }
                    </code>
                  ))}
                </div>
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-row items-center gap-2">
            <label className="mr-auto flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <Checkbox checked={skipConfirm} onCheckedChange={(v) => setSkipConfirm(v === true)} />
              {t('sidebar.deleteSession.dontAsk')}
            </label>
            <Button variant="outline" onClick={() => { setDeleteTarget(null); setSkipConfirm(false) }}>{t('common.cancel')}</Button>
            <Button variant="destructive" onClick={handleDeleteSession}>{t('sidebar.deleteSession.delete')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Remove project confirmation dialog */}
      <Dialog
        open={!!removeTarget}
        onOpenChange={(open) => {
          if (!open && !removeBusy) {
            setRemoveTarget(null)
            setRemoveError(null)
          }
        }}
      >
        <DialogContent showCloseButton={false} className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('sidebar.removeProject.title')}</DialogTitle>
            <DialogDescription>
              <span className="font-medium text-foreground">{removeTarget?.name}</span>{' '}
              {removeTarget && !parseRemoteProjectKey(removeTarget.path)
                ? (removeDeleteData ? t('sidebar.removeProject.description') : t('sidebar.removeProject.descriptionKeepHistory'))
                : t('sidebar.removeProject.description')}
            </DialogDescription>
          </DialogHeader>
          {removeTarget && !parseRemoteProjectKey(removeTarget.path) ? (
            <label className="flex items-start gap-2.5 text-sm text-foreground cursor-pointer select-none">
              <Checkbox
                checked={removeDeleteData}
                disabled={removeBusy}
                onCheckedChange={(checked) => setRemoveDeleteData(checked === true)}
                className="mt-0.5"
                data-testid="remove-project-delete-data"
              />
              <span className="leading-snug text-muted-foreground">{t('sidebar.removeProject.deleteDataLabel')}</span>
            </label>
          ) : null}
          {removeError ? (
            <p className="text-sm text-destructive break-words">{removeError}</p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={removeBusy}
              onClick={() => {
                setRemoveTarget(null)
                setRemoveError(null)
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={removeBusy}
              onClick={() => {
                void confirmRemoveProject()
              }}
            >
              {t('sidebar.removeProject.remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RenameSessionDialog
        target={renameTarget}
        onClose={() => setRenameTarget(null)}
        onRenamed={(target) => { refreshFolderSessions(target.folderPath); refreshPinned() }}
      />

      <EditProjectDialog
        target={editProjectTarget}
        onClose={() => setEditProjectTarget(null)}
        onSaved={(saved) => {
          void fetchRecentFolders()
          // Pinned rows label off the SQL join `p.name AS folder_name`, so a
          // rename only shows there after a refetch.
          refreshPinned()
          void import('@/lib/host-projects-bus').then(({ notifyHostProjectsChanged }) => {
            notifyHostProjectsChanged()
          })
          void useChatStore.getState().refreshProjectExtraDirs(saved.path)
        }}
      />
    </>
  )
})

function RemoteStatusIcon() {
  const { t } = useTranslation()
  const remoteEnabled = useAppStore((s) => s.remoteConfig?.enabled ?? false)
  const { navigateTo, setSettingsTab } = useAppStore(useShallow((s) => ({ navigateTo: s.navigateTo, setSettingsTab: s.setSettingsTab })))
  const { hostname, relayConnected, lanActive } = useRemoteStatus(remoteEnabled)
  const [onlineDevices, setOnlineDevices] = useState<Array<{ id: string; name: string; transport?: 'lan' | 'relay' }>>([])

  const [devicesFor, setDevicesFor] = useState(remoteEnabled)
  if (devicesFor !== remoteEnabled) {
    setDevicesFor(remoteEnabled)
    if (!remoteEnabled) setOnlineDevices([])
  }

  useEffect(() => {
    if (!remoteEnabled) return
    let cancelled = false
    const refreshDevices = async (): Promise<void> => {
      const devices = await window.app.listPairedDevices()
      if (cancelled) return
      setOnlineDevices(devices.filter((d) => d.online).map((d) => ({ id: d.id, name: d.name, transport: d.transport })))
    }
    void refreshDevices()
    const unsubDevice = window.app.onDeviceStatusChanged(() => { void refreshDevices() })
    return () => {
      cancelled = true
      unsubDevice()
    }
  }, [remoteEnabled])

  if (!remoteEnabled) return null

  const reachable = relayConnected || lanActive

  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <IconButton
            size="sm"
            className="relative"
            onClick={() => { setSettingsTab('remote'); navigateTo('settings') }}
          >
            <Smartphone />
            <span className={cn('absolute top-1 right-1 size-1.5 rounded-full', reachable ? 'bg-success' : 'bg-error')} />
          </IconButton>
        </TooltipTrigger>
        <TooltipContent side="top">
          <div className="flex min-w-44 flex-col gap-1.5 text-xs">
            <div className="flex items-center gap-1.5">
              <Monitor className="size-3 shrink-0 opacity-60" />
              <span className="truncate font-mono">{hostname || '—'}</span>
            </div>
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <Cloud className={cn('size-3', relayConnected ? 'text-success' : 'opacity-40')} />
                <span className={cn(relayConnected ? 'text-success' : 'opacity-60')}>
                  {relayConnected ? t('sidebar.remote.connected') : t('sidebar.remote.disconnected')}
                </span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Wifi className={cn('size-3', lanActive ? 'text-success' : 'opacity-40')} />
                <span className={cn(lanActive ? 'text-success' : 'opacity-60')}>
                  {lanActive ? t('sidebar.remote.lanActive') : t('sidebar.remote.lanInactive')}
                </span>
              </span>
            </div>
            {onlineDevices.length > 0 && (
              <div className="flex flex-col gap-0.5 border-t border-border/40 pt-1.5">
                {onlineDevices.map((d) => (
                  <div key={d.id} className="flex items-center justify-between gap-3">
                    <span>{d.name}</span>
                    {d.transport === 'lan' ? <Wifi className="size-3 text-success" /> : <Cloud className="size-3 text-sky-500" />}
                  </div>
                ))}
              </div>
            )}
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export const AppSidebar = memo(function AppSidebar() {
  const isFullscreen = useFullscreen()
  const sidebarSlotVersion = useSlotVersion('shell.sidebar.content')
  const isWindows = window.app?.platform === 'win32'
  return (
    <div className="flex h-full w-full shrink-0 select-none flex-col bg-sidebar text-sidebar-foreground">
      {isMac && (
        <div
          className={cn('shrink-0', isFullscreen ? CARD_HEADER_CHROME.HEIGHT : 'h-11')}
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        />
      )}
      {isWindows && (
        <div
          data-windows-sidebar-header=""
          className={cn('flex shrink-0 items-center gap-3 pl-3 pr-2', isFullscreen ? CARD_HEADER_CHROME.HEIGHT : 'h-11')}
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          <WindowsTitlebarBrand showLayoutControls />
          <LayoutToggle placement="sidebar" />
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <PluginSlotErrorBoundary resetKey={String(sidebarSlotVersion)} fallback={() => <DefaultAppSidebar />}>
          <SlotSingle name="shell.sidebar.content" props={{}} fallback={DefaultAppSidebar} />
        </PluginSlotErrorBoundary>
      </div>
    </div>
  )
})
