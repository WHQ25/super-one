/** @vitest-environment jsdom */

import { beforeAll, beforeEach, vi } from 'vitest'
import { resetEnvironmentListCache } from '@/lib/environment-list'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { DEFAULT_SIDEBAR_SETTINGS } from '@/lib/multi-host/types'
import { PROJECT_SETTLED_COLLAPSE_KEY, SIDEBAR_SECTION_COLLAPSE_KEY } from '@/components/sidebar/sidebar-section-collapse'
import { useSyncExternalStore, type HTMLAttributes, type ReactNode } from 'react'
import type { PinnedSessionEntry, SettledSessionPage } from '@superone/shared/agent-types'
import type { EnvironmentListItem } from '@superone/shared/environment'

export const sessionFixtures = { byFolder: {} as Record<string, Array<{ sessionId: string; title: string; lastActiveAt: string; messageCount: number; isHidden?: boolean; isPinned?: boolean; isSettled?: boolean; parentSessionId?: string; provider?: string; childCount?: number; unread?: boolean }>> }

let appVersion = 0
const appListeners = new Set<() => void>()
export function notifyApp() { appVersion++; appListeners.forEach((notify) => notify()) }

export const appState = {
  sidebarTab: 'sessions' as 'sessions' | 'files',
  customSidebarTab: null as string | null,
  sidebarWorkspace: 'sessions' as 'sessions' | 'bots',
  lastBotTarget: null as { kind: 'bot'; botId: string } | { kind: 'room'; roomId: string } | null,
  viewingBotId: null as string | null,
  botHomeOnlyId: null as string | null,
  botHomeThreadErrors: {} as Record<string, string>,
  viewingBotLanding: null as { botId: string; projectPath: string; sessionId: string } | null,
  lastSessionTarget: null as { projectPath: string; sessionId: string | null } | null,
  openRoomId: null as string | null,
  currentFolder: '/project-a' as string | null,
  recentFolders: [{ name: 'project-a', path: '/project-a', addedAt: '2026-03-02T00:00:00.000Z' }],
  selectedHostConnectionId: 'local',
  setSelectedHostConnectionId: vi.fn(),
  fetchRecentFolders: vi.fn(async () => {}),
  setShowSidebar: vi.fn(),
  navigateTo: vi.fn(),
  selectProject: vi.fn(async () => true),
  removeRecentFolder: vi.fn(async () => {}),
  setSidebarTab: vi.fn((tab: 'sessions' | 'files') => { appState.sidebarTab = tab; notifyApp() }),
  setCustomSidebarTab: vi.fn((tab: string | null) => { appState.customSidebarTab = tab; notifyApp() }),
  setSidebarWorkspace: vi.fn((workspace: 'sessions' | 'bots') => { appState.sidebarWorkspace = workspace; notifyApp() }),
  setLastBotTarget: vi.fn((target: { kind: 'bot'; botId: string } | { kind: 'room'; roomId: string } | null) => { appState.lastBotTarget = target; notifyApp() }),
  setViewingBotId: vi.fn((botId: string | null) => { appState.viewingBotId = botId; notifyApp() }),
  setBotHomeOnlyId: vi.fn((botId: string | null) => { appState.botHomeOnlyId = botId; notifyApp() }),
  setBotHomeThreadError: vi.fn((botId: string, message: string | null) => {
    if (message) appState.botHomeThreadErrors[botId] = message
    else delete appState.botHomeThreadErrors[botId]
    notifyApp()
  }),
  setViewingBotLanding: vi.fn((landing: { botId: string; projectPath: string; sessionId: string } | null) => { appState.viewingBotLanding = landing; notifyApp() }),
  setLastSessionTarget: vi.fn((target: { projectPath: string; sessionId: string | null } | null) => { appState.lastSessionTarget = target; notifyApp() }),
  setOpenRoomId: vi.fn((roomId: string | null) => { appState.openRoomId = roomId; notifyApp() }),
  setSettingsTab: vi.fn(),
  experimentalRemoteNodesEnabled: false,
  experimentalMeshEnabled: false,
  experimentalBotsEnabled: false,
}

let chatVersion = 0
const chatListeners = new Set<() => void>()
export function notifyChat() { chatVersion++; chatListeners.forEach((notify) => notify()) }

export const chatState = {
  activeProject: '/project-a' as string | null,
  resetSession: vi.fn(),
  fetchSessions: vi.fn(),
  removeSessionFromMemory: vi.fn(),
  switchSession: vi.fn(async (_sessionId: string) => {}),
  projectSessions: {} as Record<string, unknown>,
  remoteSessions: {} as Record<string, string[]>,
  agentTitles: {} as Record<string, string>,
  harnessResources: {} as Record<string, unknown>,
}

export const mockBots = {
  list: vi.fn(async () => [] as import('@superone/shared/bot').BotSummary[]),
  openHome: vi.fn(async (botId: string) => ({ botId, sessionId: `home-${botId}`, projectPath: `/bots/${botId}` })),
  rotateHome: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  setPaused: vi.fn(),
  setReviewEnabled: vi.fn(),
  access: vi.fn(async () => ({ browserProfiles: [], userChrome: false, userChromeAvailable: true, computerApps: [], computerAvailable: true, devices: [], deviceAsks: true, runsElsewhere: false, sessionRecords: false, mediaGeneration: false })),
  setAccess: vi.fn(),
  accessDevices: vi.fn(async () => []),
  files: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  routines: vi.fn(async () => []),
  checkouts: vi.fn(async () => []),
  tools: vi.fn(),
  rooms: vi.fn(async () => [] as import('@superone/shared/bot-rooms').RoomSummary[]),
  searchMessages: vi.fn(async () => [] as import('@superone/shared/bot-management').BotMessageSearchHit[]),
  onRoomsChanged: vi.fn(() => () => {}),
  createRoom: vi.fn(),
  updateRoom: vi.fn(),
  deleteRoom: vi.fn(),
  roomMessages: vi.fn(async () => []),
  postRoomMessage: vi.fn(),
  stopRoom: vi.fn(),
  markRoomRead: vi.fn(),
  exportBot: vi.fn(),
  importPreview: vi.fn(),
  importBot: vi.fn(),
  importCancel: vi.fn(),
  setRoutineEnabled: vi.fn(),
  onChanged: vi.fn(() => () => {}),
}

export const mockWindowApp = {
  bots: mockBots,
  listSessionsForFolder: vi.fn(async (folderPath: string) => sessionFixtures.byFolder[folderPath] ?? []),
  listSessionsForFolderPage: vi.fn(async (folderPath: string, limit: number, offset: number) => (sessionFixtures.byFolder[folderPath] ?? []).slice(offset, offset + limit)),
  onSessionChanged: vi.fn((_callback: () => void) => () => {}),
  listAutomations: vi.fn(async () => []),
  onAutomationsChanged: vi.fn(() => () => {}),
  onAutomationEvent: vi.fn(() => () => {}),
  getAppSettings: vi.fn(async () => ({ miniAppOrder: {} })),
  getMediaServerPort: vi.fn(async () => 0),
}

export const mockEnvironment = {
  callSessionList: vi.fn(async () => []),
  onScheduledSendChanged: vi.fn(() => () => {}),
  // Partial of the real type rather than a hand-written shape: these fixtures
  // set only the fields a case exercises, but field names and value types are
  // still checked against what the sidebar actually receives.
  listItems: vi.fn(async (): Promise<Array<Partial<EnvironmentListItem>>> => []),
  onStatusEvent: vi.fn(() => () => {}),
  onProjectsChanged: vi.fn(() => () => {}),
  connect: vi.fn(async () => {}),
  disconnect: vi.fn(async () => {}),
  upgradeNode: vi.fn(async () => ({ version: '0.50.3-alpha', warnings: [] as string[] })),
  listProjects: vi.fn(async (_connectionId?: string, _options?: { refresh?: boolean }): Promise<Array<{
    projectId: string
    path: string
    name: string
    lastActiveAt?: number
    missing?: boolean
    repoIdentity?: string
  }>> => []),
  listSessions: vi.fn(async (
    _connectionId: string,
    projectId: string,
    options?: { limit?: number; offset?: number; includeSettled?: boolean; rootsOnly?: boolean; parentSessionId?: string },
  ) => {
    // Local Environment API passes folder path as projectId during migration.
    let rows = (sessionFixtures.byFolder[projectId] ?? [])
      .filter((row) => options?.includeSettled === true || row.isSettled !== true)
    if (options?.parentSessionId) {
      rows = rows.filter((row) => row.parentSessionId === options.parentSessionId && row.isHidden !== true)
    } else if (options?.rootsOnly) {
      const counts = new Map<string, number>()
      for (const row of rows) {
        if (!row.parentSessionId || row.isHidden === true || row.isSettled === true) continue
        counts.set(row.parentSessionId, (counts.get(row.parentSessionId) ?? 0) + 1)
      }
      const roots: typeof rows = []
      for (const row of rows) {
        if (row.parentSessionId) continue
        const childCount = counts.get(row.sessionId) ?? 0
        roots.push(childCount > 0 ? { ...row, childCount } : row)
      }
      rows = roots
    }
    if (options?.limit != null) {
      const offset = options.offset ?? 0
      return rows.slice(offset, offset + options.limit)
    }
    const offset = options?.offset ?? 0
    return offset > 0 ? rows.slice(offset) : rows
  }),
  listPinnedSessions: vi.fn(
    async (_connectionId: string): Promise<PinnedSessionEntry[]> => [],
  ),
  listSettledSessions: vi.fn(async (
    _connectionId: string,
    options?: { projectPath?: string; limit?: number; offset?: number },
  ): Promise<SettledSessionPage> => {
    const rows: PinnedSessionEntry[] = []
    for (const [folderPath, sessions] of Object.entries(sessionFixtures.byFolder)) {
      const hostPath = parseRemoteProjectKey(folderPath)?.path ?? folderPath
      if (options?.projectPath && options.projectPath !== hostPath && options.projectPath !== folderPath) continue
      for (const row of sessions) {
        if (row.isSettled !== true || row.isHidden === true) continue
        rows.push({
          sessionId: row.sessionId,
          title: row.title,
          lastActiveAt: row.lastActiveAt,
          messageCount: row.messageCount,
          isSettled: true,
          folderPath,
          folderName: folderPath.split('/').filter(Boolean).pop() ?? folderPath,
        })
      }
    }
    const offset = options?.offset ?? 0
    const sessions = options?.limit == null ? rows.slice(offset) : rows.slice(offset, offset + options.limit)
    return { sessions, total: rows.length }
  }),
  setSessionUiFlags: vi.fn(async (_connectionId: string, sessionId: string, flags: { isPinned?: boolean; isHidden?: boolean; isSettled?: boolean }) => {
    sessionFixtures.byFolder = Object.fromEntries(
      Object.entries(sessionFixtures.byFolder).map(([folderPath, rows]) => [
        folderPath,
        rows.map((row) => row.sessionId === sessionId ? { ...row, ...flags } : row),
      ]),
    )
  }),
  setSessionRead: vi.fn(async () => {}),
  removeSession: vi.fn(async (_connectionId: string, _sessionId: string) => {}),
  renameSession: vi.fn(async (_connectionId: string, _sessionId: string, _title: string) => {}),
  listDrafts: vi.fn(async () => []),
  upsertDraft: vi.fn(async (draft: { id: string }) => draft),
  deleteDraft: vi.fn(async () => {}),
}

export const toastWarning = vi.fn()
export const toastSuccess = vi.fn()
export const toastError = vi.fn()
export const toastLoading = vi.fn((..._args: unknown[]) => 'toast-id')
vi.mock('sonner', () => ({
  toast: {
    warning: (...args: unknown[]) => toastWarning(...args),
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
    loading: (...args: unknown[]) => toastLoading(...args),
  },
}))

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => <>{children}</>,
  motion: {
    div: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
    span: ({ children, ...props }: HTMLAttributes<HTMLSpanElement>) => <span {...props}>{children}</span>,
  },
}))

vi.mock('@/stores/app', () => ({
  useAppStore: Object.assign(
    (selector: (state: typeof appState) => unknown) => {
      useSyncExternalStore((notify) => {
        appListeners.add(notify)
        return () => { appListeners.delete(notify) }
      }, () => appVersion)
      return selector(appState)
    },
    { setState: vi.fn(), getState: () => appState },
  ),
  useHasRealProject: () => true,
}))

vi.mock('@/stores/chat', () => ({
  useChatStore: Object.assign(
    (selector: (state: typeof chatState) => unknown) => {
      useSyncExternalStore((notify) => {
        chatListeners.add(notify)
        return () => { chatListeners.delete(notify) }
      }, () => chatVersion)
      return selector(chatState)
    },
    {
      getState: () => chatState,
      setState: (partial: unknown) => {
        const next = typeof partial === 'function' ? (partial as (state: typeof chatState) => unknown)(chatState) : partial
        if (next && typeof next === 'object') Object.assign(chatState, next)
        notifyChat()
      },
    },
  ),
  useActiveSession: (selector: (s: Record<string, unknown>) => unknown) => selector({}),
  isDraftSession: (id: string | null) => id === '__draft__' || (!!id && id.startsWith('__draft_')),
  selectClaudeModels: () => [],
  selectCodexModels: () => [],
  selectClaudeAccount: () => ({}),
  selectClaudeSlashCommands: () => [],
  selectClaudeSkills: () => [],
  selectClaudeCommands: () => [],
  selectClaudeAgents: () => [],
  selectClaudeOutputStyles: () => [],
}))

vi.mock('@/stores/miniapp', () => ({
  useMiniAppStore: (selector: (s: Record<string, unknown>) => unknown) => selector({ fetchApps: vi.fn(), apps: [], hosts: [] }),
}))

vi.mock('@/hooks/useFullscreen', () => ({
  useFullscreen: () => false,
}))

vi.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ mode: 'light', dark: false, setMode: vi.fn() }),
}))

vi.mock('@/components/sidebar/FileTree', () => ({
  FileTree: () => <div>FileTree</div>,
}))

vi.mock('@/components/AdaptiveContextMenu', () => ({
  AdaptiveContextMenu: ({ items, children }: { items: Array<{ kind: string; id?: string; label?: string; onSelect?: () => void }>; children: ReactNode }) => (
    <>
      {children}
      {items.filter((i) => i.kind === 'item').map((i) => (
        <button key={i.id} onClick={i.onSelect}>{i.label}</button>
      ))}
    </>
  ),
}))

vi.mock('@/components/sidebar/AppearancePopover', () => ({
  AppearancePopover: () => null,
}))

vi.mock('@/components/sidebar/AnimatedSessionTitle', () => ({
  SessionTitleAnimated: ({ fallback, className }: { fallback: string; className?: string }) => <span className={className}>{fallback}</span>,
  useSessionTitleByAgent: (_sessionId: string | null | undefined, fallback: string | null | undefined) => fallback ?? '',
}))

vi.mock('@superone/ui/components/ui/context-menu', () => ({
  ContextMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  ContextMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  ContextMenuContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  ContextMenuItem: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => <button onClick={onClick}>{children}</button>,
  ContextMenuSeparator: () => <hr />,
}))

vi.mock('@/components/sidebar/add-project/AddProjectDialog', () => ({
  AddProjectDialog: () => null,
}))
vi.mock('@/components/sidebar/AppDrawer', () => ({
  AppDrawer: () => null,
}))
vi.mock('@/components/sidebar/DraftsSection', () => ({
  DraftsSection: () => null,
}))
vi.mock('@/components/sidebar/MiniAppHostGroup', () => ({
  MiniAppHostGroup: () => null,
}))
vi.mock('@/components/usage/UsageStatusIcon', () => ({
  UsageStatusIcon: () => null,
}))
vi.mock('@/components/sidebar/UpdateStatusIcon', () => ({
  UpdateStatusIcon: () => null,
}))
vi.mock('@/components/coding/LayoutToggle', () => ({
  LayoutToggle: () => null,
}))
vi.mock('@/stores/mosaic', () => ({
  useMosaicStore: Object.assign(() => ({ mode: 'single' }), {
    getState: () => ({ focusOrReplaceFocused: () => false }),
  }),
}))

// AppSidebar pulls the real @superone/ui (radix) graph, so a cold-start
// transform is multi-second; warm once so individual cases stay under the
// default 5s timeout. The budget is generous because the full suite runs 600+
// files concurrently and this import competes for CPU with every other jsdom
// environment — 15s was tight enough to flake there while passing in isolation.
beforeAll(async () => {
  await import('./AppSidebar')
}, 60_000)

beforeEach(() => {
  vi.clearAllMocks()
  globalThis.localStorage?.removeItem(SIDEBAR_SECTION_COLLAPSE_KEY)
  globalThis.localStorage?.removeItem(PROJECT_SETTLED_COLLAPSE_KEY)
  resetEnvironmentListCache()
  useMultiHostSidebarStore.setState({
    settings: { ...DEFAULT_SIDEBAR_SETTINGS },
    environments: [],
  })
  mockWindowApp.onSessionChanged.mockImplementation(() => () => {})
  chatState.switchSession.mockImplementation(async () => {})
  mockEnvironment.listPinnedSessions.mockResolvedValue([])
  appState.sidebarTab = 'sessions'
  appState.sidebarWorkspace = 'sessions'
  appState.lastBotTarget = null
  appState.viewingBotId = null
  appState.botHomeOnlyId = null
  appState.botHomeThreadErrors = {}
  appState.viewingBotLanding = null
  appState.lastSessionTarget = null
  appState.openRoomId = null
  appState.currentFolder = '/project-a'
  appState.recentFolders = [{ name: 'project-a', path: '/project-a', addedAt: '2026-03-02T00:00:00.000Z' }]
  appState.selectedHostConnectionId = 'local'
  appState.experimentalRemoteNodesEnabled = false
  appState.experimentalMeshEnabled = false
  appState.experimentalBotsEnabled = false
  mockBots.list.mockResolvedValue([])
  mockBots.searchMessages.mockResolvedValue([])
  chatState.activeProject = '/project-a'
  sessionFixtures.byFolder = {
    '/project-a': [
      { sessionId: 'sid-1', title: 'Old Session', lastActiveAt: '2026-03-02T00:00:00.000Z', messageCount: 2 },
    ],
  }
  chatState.projectSessions = {
    '/project-a': {
      _activeSessionId: 'sid-1',
      _sessions: {
        'sid-1': {
          messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
          status: 'idle',
          pendingPermissions: [],
          pendingQuestion: null,
          pendingPlanApproval: null,
          awaitingAssistantReply: false,
          sessionProvider: 'claude',
          _gitBranch: null,
        },
      },
      unseenCompletedSessions: new Set<string>(),
    },
  }
  ;(window as unknown as { app: unknown }).app = mockWindowApp
  ;(window as unknown as { environment: unknown }).environment = mockEnvironment
})
