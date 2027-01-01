import { create } from 'zustand'
import type { AppSettings, RecentFolder, RemoteDeviceConfig, SandboxCapability, SandboxProbeResult, SetupEvent, SettingsProvider, StartupData, AppVariant, UpdateEvent, WorktreeMode } from '@superone/shared/agent-types'
import { isConcreteHarnessId } from '@superone/shared/acp-brand'
import {
  DEFAULT_SESSION_CONTINUATION_HINT,
  readSessionContinuationHint,
  type SessionContinuationHintSettings,
} from '@superone/shared/session-continuation'
import { createHarnessThemeSlice, readHarnessThemeSettings, type HarnessThemeState } from './harness-theme'
import { remoteEnvironmentsEnabled } from '@/lib/multi-host/environment-kind'
import { loadEnvironmentItems } from '@/lib/environment-list'
import { resolveProvider } from './chat-store/helpers/provider-routing'
import type { HarnessCatalogStatus } from '@/lib/harness-visibility'
import { useFileTreeStore } from './file-tree'
import { useSourceControlStore } from './source-control'
import { disposeHighlightCache } from '@/lib/highlight-cache'
import {
  parseRemoteProjectKey,
  projectBelongsToHost,
  remoteActiveFileRoot,
  remoteProjectKey,
} from '@superone/shared/remote-resource-key'
import { logWorktreeWrite, readWorktreeSessionReader } from '@superone/shared/session-worktree-log'
import { isUnsentSession } from './chat-store/helpers/session-liveness'
import { primeSuggestionPreferences } from '@/lib/suggestion-preferences-memory'
import type { PerSessionState } from './chat-store/types'

function activeWorktreeSession(projectPath: string): { sessionId: string | null; unsent: boolean } {
  const snap = readWorktreeSessionReader<{
    projectSessions: Record<string, {
      _activeSessionId: string | null
      _sessions: Record<string, PerSessionState>
    }>
  }>()
  const project = snap?.projectSessions[projectPath]
  const sessionId = project?._activeSessionId ?? null
  const session = sessionId ? project?._sessions[sessionId] : undefined
  return { sessionId, unsent: isUnsentSession(session) }
}

export {
  parseRemoteProjectKey,
  projectBelongsToHost,
  remoteProjectKey,
} from '@superone/shared/remote-resource-key'

export type { RemoteDeviceConfig }

type AppView =
  | 'loading'
  | 'onboarding'
  | 'harness-align'
  | 'startup'
  | 'setup'
  | 'main'
  | 'settings'

export type OnboardingStep = 'welcome' | 'discover'
type InstallStatus = 'idle' | 'installing' | 'success' | 'error'
type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'preparing'
  | 'downloading'
  | 'downloading-harness'
  | 'harness-error'
  | 'ready'
  | 'up-to-date'
  | 'error'
  // macOS bundle-id bridge: the new-id build is installed by hand.
  | 'migration-required'
  | 'migration-downloading'
  | 'migration-downloaded'
  | 'migration-error'
/**
 * Machine and project the settings view reads and writes. It starts on this
 * machine each time settings opens, independent of the chat in focus, so a page
 * never silently edits another machine; the settings sidebar switches it.
 */
export interface SettingsTarget {
  /** `'local'` or a remote connection id. */
  connectionId: string
  /** A project on that machine, or null for user-level settings only. */
  projectPath: string | null
}

/** Target on `connectionId`, keeping the open project only when it lives there. */
export function settingsTargetOn(connectionId: string, currentFolder: string | null): SettingsTarget {
  return { connectionId, projectPath: currentFolder && projectBelongsToHost(currentFolder, connectionId) ? currentFolder : null }
}

export type SettingsTab = 'providers' | 'agents' | 'skills' | 'mcp' | 'plugins' | 'hooks' | 'apps' | 'preferences' | 'remote' | 'usage' | 'automations' | 'app-settings' | 'appearance' | 'storage' | 'browser' | 'computer-use' | 'terminal' | 'editor' | 'harnesses' | 'bots' | 'devices'

/** Nested config pages opened from Settings → Harnesses (reuse existing page components). */
export type HarnessConfigSection =
  | 'agents'
  | 'skills'
  | 'mcp'
  | 'hooks'
  | 'plugins'
  | 'preferences'
  | 'cloud'
  | 'models'

const PROVIDER_SETTINGS_TABS: SettingsTab[] = ['agents', 'skills', 'mcp', 'hooks', 'plugins', 'preferences']
const CURSOR_HARNESS_SECTIONS: HarnessConfigSection[] = ['cloud', 'models']
const FIRST_SETTINGS_SECTION: SettingsTab = 'app-settings'
const FIRST_PROVIDER_TAB: SettingsTab = 'agents'

function isHarnessConfigSection(tab: string): tab is HarnessConfigSection {
  return (
    (PROVIDER_SETTINGS_TABS as string[]).includes(tab)
    || (CURSOR_HARNESS_SECTIONS as string[]).includes(tab)
  )
}
export type SidebarTab = 'sessions' | 'files'
export type SidebarWorkspace = 'sessions' | 'bots'
export type LastBotTarget = { kind: 'bot'; botId: string } | { kind: 'room'; roomId: string }
export type LastSessionTarget = { projectPath: string; sessionId: string | null }

interface WorktreeState {
  pendingBaseBranch: string | null
  pendingMode: WorktreeMode
  pendingBranchName: string
  pendingCarryLocalChanges: boolean
  activePath: string | null
}

function createRemoteDeviceConfig(): RemoteDeviceConfig {
  return {
    enabled: false,
    masterSecret: Array.from(crypto.getRandomValues(new Uint8Array(32)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(''),
    deviceId: crypto.randomUUID(),
    relayUrl: '',
  }
}

function normalizeRemoteDeviceConfig(config: RemoteDeviceConfig): RemoteDeviceConfig {
  return {
    ...config,
    relayUrl: config.relayUrl ?? '',
  }
}

interface ProjectSelectionOptions {
  connectionId?: string
  projectId?: string
  carryOpenDraft?: boolean
  useCachedProject?: boolean
  targetSessionId?: string
}

interface AppState extends HarnessThemeState {
  view: AppView
  currentFolder: string | null
  currentProjectId: string | null
  tmpFolder: string | null
  recentFolders: RecentFolder[]

  /**
   * Sidebar host filter: `local` or a remote environment connectionId.
   * Projects list reflects this host only.
   */
  selectedHostConnectionId: string
  isSwitchingHostProject: boolean
  setSelectedHostConnectionId: (connectionId: string) => void

  // Update
  updateStatus: UpdateStatus
  updateVersion: string | null
  updateProgress: number
  /** Which phase is producing updateProgress (app binary vs harness pre-fetch). */
  updatePhase: 'app' | 'harness' | null
  updateHarnessId: string | null
  updateErrorMessage: string | null
  /** Downloaded new-id installer (migration-downloaded). */
  migrationInstallerPath: string | null
  /** The migration dialog opens itself once per launch and on demand from the sidebar pill. */
  migrationDialogOpen: boolean

  // Per-project worktree state
  _worktrees: Record<string, WorktreeState>

  // Setup
  installStatus: InstallStatus
  installOutput: string

  // First-run harness onboarding
  onboardingStep: OnboardingStep
  goToOnboardingStep: (step: OnboardingStep) => void
  completeOnboarding: () => Promise<void>
  /** After pin-align gate succeeds, open main/startup. */
  finishHarnessAlign: () => Promise<void>

  // App
  appVersion: string
  appVariant: AppVariant
  alphaDownloadUrl: string

  // Sandbox
  sandboxCapability: SandboxCapability | null
  sandboxProbe: SandboxProbeResult | null
  probeSandbox: (force?: boolean) => Promise<SandboxProbeResult>

  // Settings
  settingsProvider: SettingsProvider
  settingsTab: SettingsTab
  pendingSettingsSection: string | null
  settingsProviderTabs: Record<SettingsProvider, SettingsTab>
  /** When on harnesses tab, optional nested page (preferences / mcp / …). */
  harnessConfigSection: HarnessConfigSection | null
  settingsTarget: SettingsTarget
  /** Switch the settings machine; its project falls back to none unless it is the open one. */
  setSettingsHost: (connectionId: string) => void
  setSettingsProject: (projectPath: string | null) => void
  setSettingsProvider: (provider: SettingsProvider) => void
  setHarnessConfigSection: (section: HarnessConfigSection | null) => void

  sidebarTab: SidebarTab
  setSidebarTab: (tab: SidebarTab) => void
  customSidebarTab: string | null
  setCustomSidebarTab: (tab: string | null) => void
  sidebarWorkspace: SidebarWorkspace
  setSidebarWorkspace: (workspace: SidebarWorkspace) => void
  lastBotTarget: LastBotTarget | null
  setLastBotTarget: (target: LastBotTarget | null) => void
  /**
   * The bot whose panel is open. Set as soon as the user opens a bot, and
   * cleared when they leave it for a room or another project. The Home Thread
   * can still be starting, or fail to start, without closing the panel.
   */
  viewingBotId: string | null
  setViewingBotId: (botId: string | null) => void
  /**
   * The Home Thread did not open, so the window shows this bot's Bot Home and
   * nothing that was on screen before it. Cleared once that thread is on screen,
   * or when the user opens a room or another session.
   */
  botHomeOnlyId: string | null
  setBotHomeOnlyId: (botId: string | null) => void
  /**
   * Why a bot's Home Thread did not start, kept until that thread does start.
   * Bot Home shows the message for as long as it is set.
   */
  botHomeThreadErrors: Record<string, string>
  setBotHomeThreadError: (botId: string, message: string | null) => void
  /**
   * The Home Thread this open is switching to. Set before the project changes,
   * so that change is not treated as the user leaving the bot.
   */
  viewingBotLanding: { botId: string; projectPath: string; sessionId: string } | null
  setViewingBotLanding: (landing: { botId: string; projectPath: string; sessionId: string } | null) => void
  lastSessionTarget: LastSessionTarget | null
  setLastSessionTarget: (target: LastSessionTarget | null) => void
  showSidebar: boolean
  setShowSidebar: (show: boolean) => void
  sidebarWidth: number
  setSidebarWidth: (width: number) => void

  // Bumped whenever a session is mutated outside the sidebar (e.g. header menu pin/hide/rename)
  // so the sidebar can reload its locally-held session list.
  sessionListNonce: number
  bumpSessionListNonce: () => void

  fetchRecentFolders: () => Promise<void>
  // Unified project-switch entry. Omit folderPath to prompt a system folder picker.
  // Aligns app-level currentFolder with chat-level activeProject.
  // `connectionId` defaults to selectedHostConnectionId; remote skips local openFolder.
  // False when the project did not become active: cancelled, failed or superseded.
  selectProject: (
    folderPath?: string,
    options?: ProjectSelectionOptions,
  ) => Promise<boolean>
  openTmpFolder: () => Promise<void>
  removeRecentFolder: (folderPath: string, options?: { deleteData?: boolean }) => Promise<void>
  startInstall: () => Promise<void>
  handleSetupEvent: (event: SetupEvent) => void
  continueToMain: () => Promise<void>
  /** Entering settings targets this machine unless `settingsHost` names another one. */
  navigateTo: (view: AppView, options?: { settingsHost?: string }) => void
  setSettingsTab: (tab: SettingsTab) => void
  openSettingsSection: (tab: SettingsTab, sectionId?: string | null) => void
  clearPendingSettingsSection: () => void

  // Update
  handleUpdateEvent: (event: UpdateEvent) => void
  /** Pull the updater state pushed before this renderer had a listener. */
  syncUpdateState: () => Promise<void>
  downloadUpdate: () => void
  installUpdate: () => void
  /** Retry harness pre-fetch after harness-error (app binary already local). */
  retryUpdateHarness: () => void
  dismissUpdate: () => void
  setMigrationDialogOpen: (open: boolean) => void
  migrationDownload: () => void
  migrationOpenInstaller: () => void
  migrationReveal: () => void

  // Remote control
  remoteConfig: RemoteDeviceConfig | null
  loadRemoteConfig: () => Promise<void>
  setRemoteConfig: (config: RemoteDeviceConfig) => void

  loadBrandHues: () => Promise<void>

  experimentalAgentsEnabled: boolean
  defaultLaunchPreapprovalEnabled: boolean
  setDefaultLaunchPreapprovalEnabled: (enabled: boolean) => Promise<void>
  /** Bots: the Bots sidebar group, Settings → Agent → Bots and the bot tools. */
  experimentalBotsEnabled: boolean
  setExperimentalBotsEnabled: (enabled: boolean) => Promise<void>
  /** A bot room shown over the main chat area; null shows the chat. */
  openRoomId: string | null
  setOpenRoomId: (roomId: string | null) => void
  setExperimentalAgentsEnabled: (enabled: boolean) => Promise<void>
  /** Non-Grok ACP agent ids enabled from Settings → Harnesses. */
  enabledExperimentalAgents: string[]
  setEnabledExperimentalAgents: (ids: string[]) => Promise<void>
  /**
   * Installation catalog from `listHarnesses`. `null` until the first successful
   * fetch — consumers must treat unknown as "not disabled" so session composers
   * do not flash read-only on launch.
   */
  harnessCatalog: HarnessCatalogStatus[] | null
  refreshHarnessCatalog: () => Promise<void>
  /**
   * When set, Settings → Harnesses selects this list key (catalog id or
   * `acp:…`) on open, then clears. Used by "Re-enable" deep links from chat.
   */
  harnessListFocusKey: string | null
  openHarnessSettings: (listKey: string) => void
  providersFocusId: string | null
  setProvidersFocusId: (id: string | null) => void
  experimentalClaudeOpenAiChatEnabled: boolean
  setExperimentalClaudeOpenAiChatEnabled: (enabled: boolean) => Promise<void>
  /** Remote execution environments (Other Devices + sidebar host switcher). */
  experimentalRemoteNodesEnabled: boolean
  setExperimentalRemoteNodesEnabled: (enabled: boolean) => Promise<void>
  /** Device mesh. Default off. */
  experimentalMeshEnabled: boolean
  setExperimentalMeshEnabled: (enabled: boolean) => Promise<void>

  // Terminal display settings
  terminalLightPalette: string | null
  terminalDarkPalette: string | null
  terminalFontSize: number
  terminalFontFamily: string | null
  // Mermaid diagram themes (per light/dark app chrome)
  mermaidLightTheme: string | null
  mermaidDarkTheme: string | null
  uiFontFamily: string | null
  liquidGlass: boolean
  autoExpandFileDiffs: boolean
  editorVimMode: boolean
  editorRelativeLineNumbers: boolean
  lspEnabledProjects: string[]
  lspEnabledServers: Record<string, boolean>
  customLspServers: import('@superone/shared/desktop-lsp').CustomLspServerConfig[]
  autoExpandReasoning: boolean
  detailChatMode: boolean
  sessionContinuationHint: SessionContinuationHintSettings
  setTerminalPalette: (scheme: 'light' | 'dark', id: string | null) => Promise<void>
  setMermaidTheme: (scheme: 'light' | 'dark', id: string | null) => Promise<void>
  setTerminalFontSize: (size: number) => Promise<void>
  setTerminalFontFamily: (family: string | null) => Promise<void>
  setUiFontFamily: (family: string | null) => Promise<void>
  setLiquidGlass: (enabled: boolean) => Promise<void>
  setAutoExpandFileDiffs: (enabled: boolean) => Promise<void>
  setEditorVimMode: (enabled: boolean) => Promise<void>
  setEditorRelativeLineNumbers: (enabled: boolean) => Promise<void>
  setProjectLspEnabled: (projectRoot: string, enabled: boolean) => Promise<void>
  setLspServerEnabled: (serverId: string, enabled: boolean) => Promise<void>
  setLspServerEnabledBatch: (patch: Record<string, boolean>) => Promise<void>
  upsertCustomLspServer: (config: import('@superone/shared/desktop-lsp').CustomLspServerConfig) => Promise<void>
  removeCustomLspServer: (id: string) => Promise<void>
  setAutoExpandReasoning: (enabled: boolean) => Promise<void>
  setDetailChatMode: (enabled: boolean) => Promise<void>
  setSessionContinuationHint: (patch: Partial<SessionContinuationHintSettings>) => Promise<void>

  // Worktree management
  setPendingWorktree: (projectPath: string, baseBranch: string) => void
  setPendingMode: (projectPath: string, mode: WorktreeMode) => void
  setPendingBranchName: (projectPath: string, name: string) => void
  setPendingCarryLocalChanges: (projectPath: string, carry: boolean) => void
  setActiveWorktree: (projectPath: string, path: string | null) => void
  switchToExistingWorktree: (projectPath: string, wtPath: string, gitBranch: string | null) => Promise<{ ok: true } | { ok: false; error: string }>
  clearWorktree: (projectPath: string) => Promise<void>
  /** Drop the file-tree cache only. Does not change the active session. */
  clearWorktreeMirror: (projectPath: string) => void
  clearPendingWorktree: (projectPath: string) => void
  getWorktreeState: (projectPath: string) => WorktreeState
}

function prefetchFileTree(folderPath: string): void {
  void useFileTreeStore.getState().fetchTree(folderPath)
}

/** Cached across onboarding → align so we do not re-fetch startup data. */
let pendingStartup: {
  startupData: StartupData
  folders: RecentFolder[]
} | null = null

async function runContinueToMain(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): Promise<void> {
  const [startupData, folders, settings] = await Promise.all([
    window.app.getStartupData(),
    window.app.getRecentFolders(),
    window.app.getAppSettings(),
    // Overlap the catalog fetch with startup I/O. ChatSuggestions reads it on
    // the first paint; a later fetch is what made the picker draw Claude first.
    get().refreshHarnessCatalog(),
  ])
  // Saved harness order must be in memory before the new-session page mounts.
  primeSuggestionPreferences(settings)
  set({
    recentFolders: folders,
    sandboxCapability: startupData.sandboxCapability ?? null,
    appVersion: startupData.appVersion,
    appVariant: startupData.variant,
    alphaDownloadUrl: startupData.alphaDownloadUrl,
  })
  console.info(
    '[continueToMain] cached: claude=%s codex=%s opencode=%s cursor=%s sandbox=%s',
    startupData.cached.claude ? `${startupData.cached.claude.models?.length ?? 0} models` : 'null',
    startupData.cached.codex ? `${startupData.cached.codex.models?.length ?? 0} models` : 'null',
    startupData.cached.opencode ? `${startupData.cached.opencode.models?.length ?? 0} models` : 'null',
    startupData.cached.cursor ? `${startupData.cached.cursor.models?.length ?? 0} models` : 'null',
    startupData.sandboxCapability?.supportLevel ?? 'unknown',
  )

  // Stash startup payload for post-align entry (avoid double getStartupData).
  pendingStartup = {
    startupData,
    folders,
  }

  const { CURRENT_ONBOARDING_EPOCH } = await import('@superone/shared/onboarding')
  const epoch = settings.onboardingEpoch ?? 0
  const forceOnboarding =
    import.meta.env.DEV && import.meta.env.RENDERER_VITE_FORCE_ONBOARDING === '1'
  if (forceOnboarding || epoch < CURRENT_ONBOARDING_EPOCH) {
    set({ view: 'onboarding', onboardingStep: 'welcome' })
    return
  }

  // Fallback only: pin-align when an enabled harness is not at the process pin.
  // Happy path pre-fetches during app update so this is usually a no-op skip.
  const needsAlign = await window.app.needsHarnessAlign().catch(() => true)
  if (needsAlign) {
    set({ view: 'harness-align' })
    return
  }
  await enterMainAfterGates(get, set)
}

async function enterMainAfterGates(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): Promise<void> {
  // Re-read after onboarding or harness align. The new-session draft is created
  // below, and it has to open on this order instead of Claude.
  primeSuggestionPreferences(await window.app.getAppSettings().catch(() => null))
  const pending = pendingStartup
  const startupData =
    pending?.startupData ??
    (await window.app.getStartupData())
  const folders = pending?.folders ?? (await window.app.getRecentFolders())
  pendingStartup = null

  set({
    recentFolders: folders,
    sandboxCapability: startupData.sandboxCapability ?? get().sandboxCapability,
    appVersion: startupData.appVersion ?? get().appVersion,
    appVariant: startupData.variant ?? get().appVariant,
    alphaDownloadUrl: startupData.alphaDownloadUrl ?? get().alphaDownloadUrl,
  })

  if (startupData.sandboxCapability) {
    const { invalidateDefaultPermissionModeCache } = await import('./chat')
    await invalidateDefaultPermissionModeCache()
  }
  const { useChatStore } = await import('./chat')

  if (startupData.cached?.claude) {
    useChatStore.getState().setHarnessResources('claude', startupData.cached.claude)
  }
  if (startupData.cached?.codex) {
    useChatStore.getState().setHarnessResources('codex', startupData.cached.codex)
  }
  if (startupData.cached?.opencode) {
    useChatStore.getState().setHarnessResources('opencode', startupData.cached.opencode)
  }
  if (startupData.cached?.cursor) {
    useChatStore.getState().setHarnessResources('cursor', startupData.cached.cursor)
  }
  if (startupData.cached?.['acp-grok']) {
    useChatStore.getState().setHarnessResources('acp-grok', startupData.cached['acp-grok'])
  }
  if (startupData.cached?.['acp-antigravity']) {
    useChatStore.getState().setHarnessResources('acp-antigravity', startupData.cached['acp-antigravity'])
  }
  const legacyAcp = (startupData.cached as { acp?: StartupData['cached']['acp-grok'] } | null)?.acp
  if (!startupData.cached?.['acp-grok'] && !startupData.cached?.['acp-antigravity'] && legacyAcp) {
    useChatStore.getState().setHarnessResources('acp-grok', legacyAcp)
  }

  // Catalog drives session read-only when a harness is disabled. Fire-and-forget:
  // null stays "unknown" (composer stays open) until the first successful fetch.
  void get().refreshHarnessCatalog()

  if (!get().currentFolder) {
    let opened = false
    for (const folder of folders) {
      if (folder.missing) continue
      if (await applyProjectSelection(folder.path, set)) {
        opened = true
        break
      }
    }
    if (!opened) {
      set({ view: 'startup' })
      return
    }
    set({ view: 'main' })
  } else {
    set({ view: 'main' })
  }

  await prewarmActiveSessionHarness()
}

/**
 * Prewarm the harness the restored session actually uses — and only that one.
 *
 * This used to be an unconditional `initializeHarness('claude')` from back when
 * Claude was the only harness. Under on-demand harness installs that probes a
 * runtime which users who never enabled Claude do not have on disk, so every
 * launch paid for a doomed round-trip.
 *
 * Runs after project selection because the session (and therefore its provider)
 * does not exist before it.
 */
async function prewarmActiveSessionHarness(): Promise<void> {
  const { useChatStore } = await import('./chat')
  const chat = useChatStore.getState()
  const projectPath = chat.activeProject
  if (!projectPath) return
  // Remote projects run their harnesses on the node — nothing local to warm.
  if (parseRemoteProjectKey(projectPath)) return

  const project = chat.projectSessions[projectPath]
  const sessionId = project?._activeSessionId
  const session = sessionId ? project._sessions[sessionId] : undefined
  if (!session) return

  void chat.initializeHarness(resolveProvider(session))
}

let projectSelectionGeneration = 0

async function applyProjectSelection(
  folderPath: string,
  set: (partial: Partial<AppState>) => void,
  options?: ProjectSelectionOptions,
): Promise<boolean> {
  const selectionGen = ++projectSelectionGeneration
  const connectionId =
    options?.connectionId ?? useAppStore.getState().selectedHostConnectionId ?? 'local'

  if (connectionId !== 'local') {
    try {
      const parsed = parseRemoteProjectKey(folderPath)
      const hostPath = parsed?.path ?? folderPath
      const project = options?.useCachedProject
        ? { path: hostPath, projectId: options.projectId ?? null }
        : await window.environment.openProject(connectionId, hostPath)
      if (selectionGen !== projectSelectionGeneration) return false
      const { useChatStore } = await import('./chat')
      const { useSettingsStore } = await import('./settings')
      if (selectionGen !== projectSelectionGeneration) return false
      const projectKey = remoteProjectKey(connectionId, project.path || hostPath)
      const projectId = options?.projectId ?? project.projectId
      useChatStore.getState().ensureSession(projectKey)
      void useChatStore.getState().refreshProjectExtraDirs(projectKey)
      await useChatStore.getState().focusProject(projectKey, {
        carryOpenDraft: options?.carryOpenDraft === true,
        ...(options?.targetSessionId ? { targetSessionId: options.targetSessionId } : {}),
      })
      if (selectionGen !== projectSelectionGeneration) return false
      set({
        currentFolder: projectKey,
        currentProjectId: projectId,
        selectedHostConnectionId: connectionId,
        view: useAppStore.getState().view === 'startup' ? 'main' : useAppStore.getState().view,
      })
      useSettingsStore.getState().setProviderScope(connectionId)
      return true
    } catch (error) {
      console.error('[app] failed to select remote project', {
        connectionId,
        folderPath,
        error,
      })
      return false
    }
  }

  const ok = await window.app.openFolder(folderPath)
  if (!ok || selectionGen !== projectSelectionGeneration) return false
  useAppStore.getState().fetchRecentFolders()
  const { useChatStore } = await import('./chat')
  const { useSettingsStore } = await import('./settings')
  if (selectionGen !== projectSelectionGeneration) return false
  useChatStore.getState().ensureSession(folderPath)
  void useChatStore.getState().refreshProjectExtraDirs(folderPath)
  await useChatStore.getState().focusProject(folderPath, {
    carryOpenDraft: options?.carryOpenDraft === true,
    ...(options?.targetSessionId ? { targetSessionId: options.targetSessionId } : {}),
  })
  if (selectionGen !== projectSelectionGeneration) return false
  set({ selectedHostConnectionId: 'local' })
  useSettingsStore.getState().setProviderScope('local')
  if (useAppStore.getState().view === 'startup') set({ view: 'main' })
  return true
}

/** Bumped on every host switch so stale auto-open work is dropped. */
let hostSwitchGeneration = 0

/**
 * Open the host's default project (most recently active). Used after switching
 * hosts so chat suggestions immediately show that project instead of an empty state.
 */
async function openDefaultProjectForHost(
  connectionId: string,
  set: (partial: Partial<AppState>) => void,
  generation: number,
): Promise<void> {
  if (generation !== hostSwitchGeneration) return
  if (useAppStore.getState().selectedHostConnectionId !== connectionId) return
  // User (or another path) already picked something on this host.
  if (projectBelongsToHost(useAppStore.getState().currentFolder, connectionId)
    && useAppStore.getState().currentFolder) {
    return
  }

  if (connectionId === 'local') {
    const folders = useAppStore.getState().recentFolders.filter((f) => !f.missing)
    const first = folders[0]
    if (!first) return
    if (generation !== hostSwitchGeneration) return
    await applyProjectSelection(first.path, set, { connectionId: 'local', projectId: first.id })
    return
  }

  try {
    const items = await loadEnvironmentItems()
    if (generation !== hostSwitchGeneration) return
    const host = items.find((h) => h.connectionId === connectionId)
    // Stay on the empty disconnected sidebar until the user turns the host back on.
    if (host?.desired === false) return
    const live = host?.state === 'connected' || host?.state === 'synchronizing'
    if (!live) {
      await window.environment.connect(connectionId)
    }
    if (generation !== hostSwitchGeneration) return
    const projects = await window.environment.listProjects(connectionId)
    if (generation !== hostSwitchGeneration) return
    // Node orders by last_active_at DESC; stale registry entries are not selectable.
    const first = projects.find((project) => !project.missing)
    if (!first) return
    await applyProjectSelection(remoteProjectKey(connectionId, first.path), set, {
      connectionId,
      projectId: first.projectId,
    })
  } catch {
    // Leave empty state; sidebar / Add Project still work.
  }
}




const defaultWorktreeState: WorktreeState = {
  pendingBaseBranch: null,
  pendingMode: 'branch',
  pendingBranchName: '',
  pendingCarryLocalChanges: false,
  activePath: null,
}

/** Project settings pages act on: the settings target's while settings is open, else the open project. */
export function selectSettingsProjectPath(s: Pick<AppState, 'view' | 'settingsTarget' | 'currentFolder'>): string | null {
  return s.view === 'settings' ? s.settingsTarget.projectPath : s.currentFolder
}

export const useAppStore = create<AppState>((set, get) => ({
  view: 'loading',
  currentFolder: null,
  currentProjectId: null,
  tmpFolder: null,
  recentFolders: [],
  selectedHostConnectionId: 'local',
  isSwitchingHostProject: false,
  setSelectedHostConnectionId: (connectionId) => {
    const next =
      connectionId && connectionId !== 'local' && !remoteEnvironmentsEnabled(get())
        ? 'local'
        : connectionId || 'local'
    const prev = get().selectedHostConnectionId
    if (prev === next && (get().currentFolder || get().isSwitchingHostProject)) return

    // Provider Settings + chat model selector follow the selected host store.
    const providerScope = next === 'local' ? 'local' : next
    void import('./settings').then(({ useSettingsStore }) => {
      useSettingsStore.getState().setProviderScope(providerScope)
    })

    // Host filter changed: drop a project that lives on another host so chat
    // suggestions / ProjectSelector don't keep showing the previous default.
    const folder = get().currentFolder
    if (folder && projectBelongsToHost(folder, next)) {
      set({ selectedHostConnectionId: next, isSwitchingHostProject: false })
      return
    }

    const generation = ++hostSwitchGeneration
    projectSelectionGeneration++
    // Keep the transition explicit until the target host's default project has
    // opened or the host has been confirmed empty.
    set({
      selectedHostConnectionId: next,
      isSwitchingHostProject: true,
      currentFolder: null,
      currentProjectId: null,
    })
    void (async () => {
      try {
        const { useChatStore } = await import('./chat')
        if (generation !== hostSwitchGeneration) return
        if (!projectBelongsToHost(useChatStore.getState().activeProject, next)) {
          useChatStore.setState(() => ({ activeProject: null }))
        }
        await openDefaultProjectForHost(next, set, generation)
      } finally {
        if (
          generation === hostSwitchGeneration
          && useAppStore.getState().selectedHostConnectionId === next
        ) {
          set({ isSwitchingHostProject: false })
        }
      }
    })()
  },
  _worktrees: {},
  updateStatus: 'idle',
  updateVersion: null,
  updateProgress: 0,
  updatePhase: null,
  updateHarnessId: null,
  updateErrorMessage: null,
  migrationInstallerPath: null,
  migrationDialogOpen: false,
  installStatus: 'idle',
  installOutput: '',
  onboardingStep: 'welcome',
  goToOnboardingStep: (step) => set({ onboardingStep: step }),
  completeOnboarding: async () => {
    const { CURRENT_ONBOARDING_EPOCH } = await import('@superone/shared/onboarding')
    await window.app.saveAppSettings({
      onboardingCompletedAt: Date.now(),
      onboardingEpoch: CURRENT_ONBOARDING_EPOCH,
    })
    set({ onboardingStep: 'welcome' })
    // Fallback for anyone who walked past the switch on the welcome step: the
    // preference defaults on, so leaving it on means they still want these and
    // the prompt should be spent while setup is on screen rather than mid-task.
    // Never block on it — a refused or failed prompt must not gate the app.
    void (async () => {
      const settings = await window.app.getAppSettings()
      if (!settings.notifications.enabled || settings.notificationsPrimedAt != null) return
      await window.app.saveAppSettings({ notificationsPrimedAt: Date.now() })
      await window.app.primeNotificationPermission()
    })().catch(() => {})
    // First enable may already have installed pins; only block when still misaligned.
    const needsAlign = await window.app.needsHarnessAlign().catch(() => true)
    if (needsAlign) {
      set({ view: 'harness-align' })
      return
    }
    await enterMainAfterGates(get, set)
  },
  finishHarnessAlign: async () => {
    await enterMainAfterGates(get, set)
  },
  appVersion: '',
  appVariant: 'stable',
  alphaDownloadUrl: '',
  sandboxCapability: null,
  sandboxProbe: null,
  probeSandbox: async (force?: boolean) => {
    if (!force) {
      const cached = get().sandboxProbe
      if (cached) return cached
    }
    const result = await window.app.probeSandbox()
    set({ sandboxProbe: result })
    return result
  },
  remoteConfig: null,
  settingsProvider: 'claude',
  settingsTab: FIRST_SETTINGS_SECTION,
  pendingSettingsSection: null,
  settingsProviderTabs: {
    claude: FIRST_PROVIDER_TAB,
    codex: FIRST_PROVIDER_TAB,
    cursor: FIRST_PROVIDER_TAB,
    dsh: 'mcp',
    // Session defaults are all these two have, so that is where they open.
    'acp-grok': 'preferences',
    'acp-antigravity': 'preferences',
    opencode: 'preferences',
  },
  harnessConfigSection: null,
  settingsTarget: { connectionId: 'local', projectPath: null },
  sidebarTab: 'sessions',
  setSidebarTab: (tab) => set({ sidebarTab: tab }),
  customSidebarTab: null,
  setCustomSidebarTab: (tab) => set({ customSidebarTab: tab }),
  sidebarWorkspace: 'sessions',
  setSidebarWorkspace: (workspace) => set({ sidebarWorkspace: workspace }),
  lastBotTarget: null,
  setLastBotTarget: (target) => set({ lastBotTarget: target }),
  viewingBotId: null,
  setViewingBotId: (botId) => set({ viewingBotId: botId }),
  botHomeOnlyId: null,
  setBotHomeOnlyId: (botId) => set({ botHomeOnlyId: botId }),
  botHomeThreadErrors: {},
  setBotHomeThreadError: (botId, message) => set((state) => {
    const next = { ...state.botHomeThreadErrors }
    if (message) next[botId] = message
    else delete next[botId]
    return { botHomeThreadErrors: next }
  }),
  viewingBotLanding: null,
  setViewingBotLanding: (landing) => set({ viewingBotLanding: landing }),
  lastSessionTarget: null,
  setLastSessionTarget: (target) => set({ lastSessionTarget: target }),
  showSidebar: true,
  setShowSidebar: (show) => set({ showSidebar: show }),
  sessionListNonce: 0,
  bumpSessionListNonce: () => set((s) => ({ sessionListNonce: s.sessionListNonce + 1 })),
  sidebarWidth: 320,
  setSidebarWidth: (width) => set({ sidebarWidth: width }),

  fetchRecentFolders: async () => {
    const folders = await window.app.getRecentFolders()
    set({ recentFolders: folders })
  },

  selectProject: async (folderPath, options) => {
    const connectionId = options?.connectionId ?? get().selectedHostConnectionId ?? 'local'
    // System folder picker is local-only.
    if (!folderPath && connectionId !== 'local') return false
    const path = folderPath ?? (await window.app.selectFolder())
    if (!path) return false
    return applyProjectSelection(path, set, { ...options, connectionId })
  },

  openTmpFolder: async () => {
    const tmpPath = await window.app.openTmpFolder()
    set({ tmpFolder: tmpPath })
    const { useChatStore } = await import('./chat')
    useChatStore.getState().ensureSession(tmpPath)
    await useChatStore.getState().focusProject(tmpPath)
  },

  handleUpdateEvent: (event: UpdateEvent) => {
    switch (event.type) {
      case 'checking':
        set({
          updateStatus: 'checking',
          updatePhase: null,
          updateHarnessId: null,
          updateErrorMessage: null,
        })
        break
      case 'available':
        // Stay here until the user explicitly clicks Download/Update.
        set({
          updateStatus: 'available',
          updateVersion: event.version,
          updateProgress: 0,
          updatePhase: null,
          updateHarnessId: null,
          updateErrorMessage: null,
        })
        break
      case 'not-available':
        set({ updateStatus: 'up-to-date', updatePhase: null, updateHarnessId: null })
        setTimeout(() => {
          if (get().updateStatus === 'up-to-date') set({ updateStatus: 'idle' })
        }, 3000)
        break
      case 'download-progress': {
        const phase = event.phase ?? 'app'
        set({
          updateStatus: phase === 'harness' ? 'downloading-harness' : 'downloading',
          updateProgress: event.percent,
          updatePhase: phase,
          updateHarnessId: event.harnessId ?? null,
          updateErrorMessage: null,
        })
        break
      }
      case 'downloaded':
        set({
          updateStatus: 'ready',
          updateVersion: event.version,
          updateProgress: 100,
          updatePhase: null,
          updateHarnessId: null,
          updateErrorMessage: null,
        })
        break
      case 'harness-error':
        set({
          updateStatus: 'harness-error',
          updateVersion: event.version,
          updatePhase: 'harness',
          updateErrorMessage: event.message,
        })
        break
      case 'error':
        set({
          updateStatus: 'error',
          updateErrorMessage: event.message,
          updatePhase: null,
        })
        break
      case 'identity-migration': {
        // First sighting per launch opens the dialog; later stages only update it.
        const firstSighting = !get().updateStatus.startsWith('migration-')
        const base = {
          updateVersion: event.version,
          updatePhase: null,
          updateHarnessId: null,
          ...(firstSighting && { migrationDialogOpen: true }),
        }
        switch (event.stage) {
          case 'required':
            set({ ...base, updateStatus: 'migration-required', updateProgress: 0, updateErrorMessage: null })
            break
          case 'downloading':
            set({ ...base, updateStatus: 'migration-downloading', updateProgress: event.percent, updateErrorMessage: null })
            break
          case 'downloaded':
            set({
              ...base,
              updateStatus: 'migration-downloaded',
              updateProgress: 100,
              updateErrorMessage: null,
              migrationInstallerPath: event.path,
            })
            break
          case 'error':
            set({ ...base, updateStatus: 'migration-error', updateErrorMessage: event.message })
            break
        }
        break
      }
    }
  },

  syncUpdateState: async () => {
    // The startup check normally resolves before the renderer has mounted its
    // listener, and that push is dropped for good (checks are startup-only).
    // Replay the last event so the sidebar pill still appears.
    const snapshot = await window.app.getUpdateState()
    if (!snapshot) return
    // A live event that landed while the invoke was in flight is newer — and any
    // non-idle status already reflects one, so never clobber it with the replay.
    if (get().updateStatus !== 'idle') return
    get().handleUpdateEvent(snapshot)
  },

  downloadUpdate: () => {
    // Optimistic feedback before the first download-progress event arrives.
    if (get().updateStatus === 'available') {
      set({
        updateStatus: 'preparing',
        updateProgress: 0,
        updatePhase: 'app',
        updateErrorMessage: null,
      })
    }
    void window.app.downloadUpdate()
  },

  installUpdate: () => {
    window.app.installUpdate()
  },

  retryUpdateHarness: () => {
    if (get().updateStatus !== 'harness-error') return
    set({
      updateStatus: 'downloading-harness',
      updateProgress: 0,
      updatePhase: 'harness',
      updateErrorMessage: null,
    })
    void window.app.retryUpdateHarness()
  },

  dismissUpdate: () => {
    set({
      updateStatus: 'idle',
      updatePhase: null,
      updateHarnessId: null,
      updateErrorMessage: null,
    })
  },

  setMigrationDialogOpen: (open) => set({ migrationDialogOpen: open }),

  migrationDownload: () => {
    const status = get().updateStatus
    if (status !== 'migration-required' && status !== 'migration-error') return
    set({ updateStatus: 'migration-downloading', updateProgress: 0, updateErrorMessage: null })
    void window.app.migrationDownload()
  },

  migrationOpenInstaller: () => {
    void window.app.migrationOpenInstaller()
  },

  migrationReveal: () => {
    void window.app.migrationReveal()
  },

  removeRecentFolder: async (folderPath: string, options?: { deleteData?: boolean }) => {
    const wasActive = get().currentFolder === folderPath
    void window.app.closeProject(folderPath).catch(() => {})
    disposeHighlightCache(folderPath)
    const updated = await window.app.removeRecentFolder(folderPath, options)
    // Clean up in-memory worktree state
    set((s) => {
      const { [folderPath]: _, ..._worktrees } = s._worktrees
      return { recentFolders: updated, _worktrees }
    })
    // Clean up chat store in-memory session state; clearing activeProject mirrors to currentFolder.
    const { useChatStore } = await import('./chat')
    useChatStore.setState((s) => {
      const { [folderPath]: _, ...projectSessions } = s.projectSessions
      return {
        projectSessions,
        ...(wasActive ? { activeProject: null } : {}),
      }
    })
    if (wasActive) {
      // Try each remaining folder in turn — a stale entry (deleted/renamed dir) fails to open,
      // so falling back to only updated[0] would leave activeProject null on a 'main' view and
      // blank out the status bar. Mirror continueToMain's loop: select the first that opens,
      // otherwise drop to startup.
      let opened = false
      for (const folder of updated) {
        if (await applyProjectSelection(folder.path, set)) {
          opened = true
          break
        }
      }
      if (!opened) set({ view: 'startup' })
    }
  },

  startInstall: async () => {
    set({ installStatus: 'installing', installOutput: '' })
    await window.app.installClaude()
  },

  handleSetupEvent: (event: SetupEvent) => {
    switch (event.type) {
      case 'install_output':
        set((s) => ({ installOutput: s.installOutput + event.data }))
        break
      case 'install_complete':
        set({ installStatus: event.code === 0 ? 'success' : 'error' })
        break
      case 'install_error':
        set((s) => ({
          installStatus: 'error',
          installOutput: s.installOutput + '\nError: ' + event.error,
        }))
        break
    }
  },

  continueToMain: async () => {
    const boot = runContinueToMain(get, set)
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = await Promise.race([
      boot.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), 15_000)
      }),
    ])
    if (timer) clearTimeout(timer)
    if (timedOut) {
      void boot.catch((err) => console.error('[continueToMain] failed after timeout', err))
      if (get().view === 'loading') {
        console.error('[continueToMain] timed out still on loading view')
        set({ view: 'startup' })
      }
    }
  },

  navigateTo: (view, options) => {
    if (view === 'settings' && (get().view !== 'settings' || options?.settingsHost)) {
      set({ view, settingsTarget: settingsTargetOn(options?.settingsHost ?? 'local', get().currentFolder) })
      return
    }
    set({ view })
  },
  setSettingsHost: (connectionId) => {
    if (get().settingsTarget.connectionId === connectionId) return
    set({ settingsTarget: settingsTargetOn(connectionId, get().currentFolder) })
  },
  setSettingsProject: (projectPath) => {
    set({ settingsTarget: { ...get().settingsTarget, projectPath } })
  },

  setSettingsProvider: (provider) => {
    // Provider only selects which harness's config pages to show.
    // Does not switch the active settings tab — config lives under Harnesses.
    set({ settingsProvider: provider })
  },
  setHarnessConfigSection: (section) => set({ harnessConfigSection: section }),
  setSettingsTab: (tab) => {
    // Former standalone Environments tab lives under Remote Control → Other devices.
    if ((tab as string) === 'environments') {
      set({ settingsTab: 'remote', harnessConfigSection: null })
      return
    }
    // Legacy deep links (MCP popup, sandbox settings) open the nested page
    // inside Harnesses instead of the removed sidebar provider tabs.
    if (isHarnessConfigSection(tab)) {
      set({ settingsTab: 'harnesses', harnessConfigSection: tab })
      return
    }
    // Switching any top-level settings section clears nested harness config.
    set({ settingsTab: tab, harnessConfigSection: null })
  },
  openSettingsSection: (tab, sectionId = null) => {
    get().setSettingsTab(tab)
    set({ pendingSettingsSection: sectionId })
    get().navigateTo('settings')
  },
  clearPendingSettingsSection: () => {
    if (get().pendingSettingsSection !== null) {
      set({ pendingSettingsSection: null })
    }
  },

  // Worktree management
  setPendingWorktree: (projectPath, baseBranch) => {
    const meta = activeWorktreeSession(projectPath)
    logWorktreeWrite('app.setPendingWorktree', {
      projectPath,
      sessionId: meta.sessionId,
      before: get()._worktrees[projectPath]?.activePath ?? null,
      after: null,
      unsent: meta.unsent,
    })
    set((s) => ({
      _worktrees: {
        ...s._worktrees,
        [projectPath]: {
          pendingBaseBranch: baseBranch,
          pendingMode: 'branch',
          pendingBranchName: '',
          pendingCarryLocalChanges: false,
          activePath: null,
        },
      },
    }))
  },

  setPendingMode: (projectPath, mode) => {
    set((s) => {
      const prev = s._worktrees[projectPath] ?? defaultWorktreeState
      return {
        _worktrees: {
          ...s._worktrees,
          [projectPath]: { ...prev, pendingMode: mode },
        },
      }
    })
  },

  setPendingBranchName: (projectPath, name) => {
    set((s) => {
      const prev = s._worktrees[projectPath] ?? defaultWorktreeState
      return {
        _worktrees: {
          ...s._worktrees,
          [projectPath]: { ...prev, pendingBranchName: name },
        },
      }
    })
  },

  setPendingCarryLocalChanges: (projectPath, carry) => {
    set((s) => {
      const prev = s._worktrees[projectPath] ?? defaultWorktreeState
      return {
        _worktrees: {
          ...s._worktrees,
          [projectPath]: { ...prev, pendingCarryLocalChanges: carry },
        },
      }
    })
  },

  setActiveWorktree: (projectPath, path) => {
    // Remote worktrees must stay remote keys. A bare host cwd would make the
    // file tree read this machine's disk and come back empty.
    const rooted = remoteActiveFileRoot(projectPath, path)
    const activePath = rooted === projectPath ? null : rooted
    const meta = activeWorktreeSession(projectPath)
    logWorktreeWrite('app.setActiveWorktree', {
      projectPath,
      sessionId: meta.sessionId,
      before: get()._worktrees[projectPath]?.activePath ?? null,
      after: activePath,
      unsent: meta.unsent,
    })
    set((s) => ({
      _worktrees: {
        ...s._worktrees,
        [projectPath]: {
          pendingBaseBranch: null,
          pendingMode: 'branch',
          pendingBranchName: '',
          pendingCarryLocalChanges: false,
          activePath,
        },
      },
    }))
  },

  switchToExistingWorktree: async (projectPath, wtPath, gitBranch) => {
    const result = await window.app.switchToExistingWorktree(projectPath, wtPath, gitBranch)
    if (!result.ok) return result
    const { useChatStore } = await import('./chat')
    // A bare host path would make git IPC read this machine. Wrapping twice is the same key.
    const uiWtPath = remoteActiveFileRoot(projectPath, wtPath)
    useChatStore.getState().resetSessionForWorktreeSwitch(projectPath, {
      wtPath: uiWtPath,
      gitBranch,
    })
    const meta = activeWorktreeSession(projectPath)
    logWorktreeWrite('app.switchToExistingWorktree', {
      projectPath,
      sessionId: meta.sessionId,
      before: get()._worktrees[projectPath]?.activePath ?? null,
      after: uiWtPath,
      unsent: meta.unsent,
    })
    set((s) => ({
      _worktrees: {
        ...s._worktrees,
        [projectPath]: {
          pendingBaseBranch: null,
          pendingMode: 'branch',
          pendingBranchName: '',
          pendingCarryLocalChanges: false,
          activePath: uiWtPath,
        },
      },
    }))
    return { ok: true as const }
  },

  clearPendingWorktree: (projectPath) => {
    set((s) => {
      const prev = s._worktrees[projectPath] ?? defaultWorktreeState
      return {
        _worktrees: {
          ...s._worktrees,
          [projectPath]: {
            ...prev,
            pendingBaseBranch: null,
            pendingMode: 'branch',
            pendingBranchName: '',
            pendingCarryLocalChanges: false,
          },
        },
      }
    })
  },

  clearWorktreeMirror: (projectPath) => {
    set((s) => ({
      _worktrees: {
        ...s._worktrees,
        [projectPath]: { ...defaultWorktreeState },
      },
    }))
  },

  clearWorktree: async (projectPath) => {
    await window.app.activateWorktree(projectPath, null)
    const { useChatStore } = await import('./chat')
    useChatStore.getState().resetSessionForWorktreeSwitch(projectPath)
    const meta = activeWorktreeSession(projectPath)
    logWorktreeWrite('app.clearWorktree', {
      projectPath,
      sessionId: meta.sessionId,
      before: get()._worktrees[projectPath]?.activePath ?? null,
      after: null,
      unsent: meta.unsent,
    })
    get().clearWorktreeMirror(projectPath)
  },

  getWorktreeState: (projectPath) => {
    return get()._worktrees[projectPath] ?? defaultWorktreeState
  },

  loadRemoteConfig: async () => {
    const initial = get().remoteConfig ?? createRemoteDeviceConfig()
    if (!get().remoteConfig) set({ remoteConfig: initial })
    try {
      const saved = await window.app.getRemoteConfig()
      if (saved) {
        set({ remoteConfig: normalizeRemoteDeviceConfig(saved) })
        return
      }
      await window.app.saveRemoteConfig(initial)
    } catch (err) {
      console.error('[remote] loadRemoteConfig failed:', err)
    }
  },

  setRemoteConfig: (config) => {
    set({ remoteConfig: config })
    window.app.saveRemoteConfig(config)
  },

  ...createHarnessThemeSlice(set, get),
  harnessCatalog: null,
  refreshHarnessCatalog: async () => {
    try {
      const list = await window.app.listHarnesses?.()
      if (!Array.isArray(list)) {
        set({ harnessCatalog: null })
        return
      }
      set({
        harnessCatalog: list.map((row) => ({
          id: row.id,
          enabled: Boolean(row.enabled),
          state: String(row.state ?? ''),
          ...(typeof row.runtimeVersion === 'string' && row.runtimeVersion
            ? { runtimeVersion: row.runtimeVersion }
            : {}),
        })),
      })
    } catch {
      // Keep previous snapshot on transient IPC failure — better a stale catalog
      // than flashing every open session into read-only.
    }
  },
  harnessListFocusKey: null,
  openHarnessSettings: (listKey) => {
    const patch: Partial<AppState> = {
      harnessListFocusKey: listKey,
      settingsTab: 'harnesses',
      harnessConfigSection: null,
    }
    if (isConcreteHarnessId(listKey)) {
      patch.settingsProvider = listKey
    }
    set(patch)
    get().navigateTo('settings')
  },
  providersFocusId: null,
  setProvidersFocusId: (id) => set({ providersFocusId: id }),
  experimentalAgentsEnabled: false,
  defaultLaunchPreapprovalEnabled: false,
  experimentalBotsEnabled: false,
  openRoomId: null,
  setOpenRoomId: (roomId) => set({ openRoomId: roomId }),
  enabledExperimentalAgents: [],
  experimentalClaudeOpenAiChatEnabled: false,
  experimentalRemoteNodesEnabled: false,
  experimentalMeshEnabled: false,
  terminalLightPalette: null,
  terminalDarkPalette: null,
  terminalFontSize: 14,
  terminalFontFamily: null,
  mermaidLightTheme: null,
  mermaidDarkTheme: null,
  uiFontFamily: null,
  liquidGlass: false,
  autoExpandFileDiffs: false,
  editorVimMode: false,
  editorRelativeLineNumbers: false,
  lspEnabledProjects: [],
  lspEnabledServers: {},
  customLspServers: [],
  autoExpandReasoning: true,
  detailChatMode: false,
  sessionContinuationHint: DEFAULT_SESSION_CONTINUATION_HINT,

  loadBrandHues: async () => {
    try {
      const settings = await window.app.getAppSettings()
      set({
        ...readHarnessThemeSettings(settings),
        experimentalAgentsEnabled: settings.experimentalAgentsEnabled,
        defaultLaunchPreapprovalEnabled: settings.defaultLaunchPreapprovalEnabled === true,
        experimentalBotsEnabled: settings.experimentalBotsEnabled === true,
        enabledExperimentalAgents: settings.enabledExperimentalAgents ?? [],
        experimentalClaudeOpenAiChatEnabled: settings.experimentalClaudeOpenAiChatEnabled ?? false,
        experimentalRemoteNodesEnabled: settings.experimentalRemoteNodesEnabled ?? false,
        experimentalMeshEnabled: settings.experimentalMeshEnabled === true,
        terminalLightPalette: settings.terminalLightPalette,
        terminalDarkPalette: settings.terminalDarkPalette,
        terminalFontSize: settings.terminalFontSize,
        terminalFontFamily: settings.terminalFontFamily,
        mermaidLightTheme: settings.mermaidLightTheme,
        mermaidDarkTheme: settings.mermaidDarkTheme,
        uiFontFamily: settings.uiFontFamily,
        liquidGlass: settings.liquidGlass,
        autoExpandFileDiffs: settings.autoExpandFileDiffs,
        editorVimMode: settings.editorVimMode ?? false,
        editorRelativeLineNumbers: settings.editorRelativeLineNumbers ?? false,
        lspEnabledProjects: settings.lspEnabledProjects ?? [],
        lspEnabledServers: settings.lspEnabledServers ?? {},
        customLspServers: settings.customLspServers ?? [],
        autoExpandReasoning: settings.autoExpandReasoning,
        detailChatMode: settings.detailChatMode,
        sessionContinuationHint: settings.sessionContinuationHint,
      })
    } catch (err) {
      console.error('[brand-hue] loadBrandHues failed:', err)
    }
  },

  setExperimentalAgentsEnabled: async (enabled) => {
    set({ experimentalAgentsEnabled: enabled })
    try {
      const result = await window.app.saveAppSettings({ experimentalAgentsEnabled: enabled })
      set({ experimentalAgentsEnabled: result.experimentalAgentsEnabled })
    } catch (err) {
      console.error('[experimental-agents] persist enabled failed:', err)
      throw err
    }
  },

  setDefaultLaunchPreapprovalEnabled: async (enabled) => {
    const result = await window.app.saveAppSettings({ defaultLaunchPreapprovalEnabled: enabled })
    set({ defaultLaunchPreapprovalEnabled: result.defaultLaunchPreapprovalEnabled === true })
  },

  setExperimentalBotsEnabled: async (enabled) => {
    const result = await window.app.saveAppSettings({ experimentalBotsEnabled: enabled })
    set({ experimentalBotsEnabled: result.experimentalBotsEnabled === true })
  },

  setEnabledExperimentalAgents: async (ids) => {
    set({ enabledExperimentalAgents: ids })
    try {
      const result = await window.app.saveAppSettings({
        enabledExperimentalAgents: ids,
        experimentalAgentsEnabled: false,
      })
      set({
        enabledExperimentalAgents: result.enabledExperimentalAgents ?? ids,
        experimentalAgentsEnabled: result.experimentalAgentsEnabled,
      })
    } catch (err) {
      console.error('[experimental-agents] persist per-agent list failed:', err)
      throw err
    }
  },

  setExperimentalClaudeOpenAiChatEnabled: async (enabled) => {
    set({ experimentalClaudeOpenAiChatEnabled: enabled })
    try {
      const result = await window.app.saveAppSettings({ experimentalClaudeOpenAiChatEnabled: enabled })
      set({ experimentalClaudeOpenAiChatEnabled: result.experimentalClaudeOpenAiChatEnabled })
    } catch (err) {
      console.error('[claude-openai-chat] persist enabled failed:', err)
      throw err
    }
  },

  setExperimentalMeshEnabled: async (enabled) => {
    set({ experimentalMeshEnabled: enabled })
    if (!remoteEnvironmentsEnabled(get()) && get().selectedHostConnectionId !== 'local') {
      get().setSelectedHostConnectionId('local')
    }
    try {
      const result = await window.app.saveAppSettings({ experimentalMeshEnabled: enabled })
      set({ experimentalMeshEnabled: result.experimentalMeshEnabled })
    } catch (err) {
      console.error('[device-mesh] persist enabled failed:', err)
      throw err
    }
  },

  setExperimentalRemoteNodesEnabled: async (enabled) => {
    set({ experimentalRemoteNodesEnabled: enabled })
    if (!remoteEnvironmentsEnabled(get()) && get().selectedHostConnectionId !== 'local') {
      get().setSelectedHostConnectionId('local')
    }
    try {
      const result = await window.app.saveAppSettings({ experimentalRemoteNodesEnabled: enabled })
      set({ experimentalRemoteNodesEnabled: result.experimentalRemoteNodesEnabled })
    } catch (err) {
      console.error('[remote-nodes] persist enabled failed:', err)
      throw err
    }
  },

  setTerminalFontFamily: async (family) => {
    set({ terminalFontFamily: family })
    void window.app
      .saveAppSettings({ terminalFontFamily: family })
      .catch((err) => console.error('[terminal-font] persist failed:', err))
  },

  setUiFontFamily: async (family) => {
    set({ uiFontFamily: family })
    void window.app
      .saveAppSettings({ uiFontFamily: family })
      .catch((err) => console.error('[ui-font] persist failed:', err))
  },

  setLiquidGlass: async (enabled) => {
    set({ liquidGlass: enabled })
    void window.app
      .saveAppSettings({ liquidGlass: enabled })
      .catch((err) => console.error('[liquid-glass] persist failed:', err))
  },

  setAutoExpandFileDiffs: async (enabled) => {
    set({ autoExpandFileDiffs: enabled })
    void window.app
      .saveAppSettings({ autoExpandFileDiffs: enabled })
      .catch((err) => console.error('[auto-expand-file-diffs] persist failed:', err))
  },

  setEditorVimMode: async (enabled) => {
    set({ editorVimMode: enabled })
    void window.app
      .saveAppSettings({ editorVimMode: enabled })
      .catch((err) => console.error('[editor-vim-mode] persist failed:', err))
  },

  setEditorRelativeLineNumbers: async (enabled) => {
    set({ editorRelativeLineNumbers: enabled })
    void window.app
      .saveAppSettings({ editorRelativeLineNumbers: enabled })
      .catch((err) => console.error('[editor-relative-line-numbers] persist failed:', err))
  },

  setProjectLspEnabled: async (projectRoot, enabled) => {
    const current = get().lspEnabledProjects
    const next = enabled
      ? current.includes(projectRoot) ? current : [...current, projectRoot]
      : current.filter((p) => p !== projectRoot)
    set({ lspEnabledProjects: next })
    await window.app.saveAppSettings({ lspEnabledProjects: next })
  },

  setLspServerEnabled: async (serverId, enabled) => {
    const next = { ...get().lspEnabledServers, [serverId]: enabled }
    set({ lspEnabledServers: next })
    await window.app.saveAppSettings({ lspEnabledServers: next })
  },

  setLspServerEnabledBatch: async (patch) => {
    const next = { ...get().lspEnabledServers, ...patch }
    set({ lspEnabledServers: next })
    await window.app.saveAppSettings({ lspEnabledServers: next })
  },

  upsertCustomLspServer: async (config) => {
    const current = get().customLspServers
    const idx = current.findIndex((c) => c.id === config.id)
    const next = idx >= 0 ? current.map((c) => (c.id === config.id ? config : c)) : [...current, config]
    set({ customLspServers: next })
    await window.app.saveAppSettings({ customLspServers: next })
  },

  removeCustomLspServer: async (id) => {
    const nextCustom = get().customLspServers.filter((c) => c.id !== id)
    const nextEnabled = { ...get().lspEnabledServers }
    delete nextEnabled[id]
    set({ customLspServers: nextCustom, lspEnabledServers: nextEnabled })
    await window.app.saveAppSettings({ customLspServers: nextCustom, lspEnabledServers: nextEnabled })
  },

  setAutoExpandReasoning: async (enabled) => {
    set({ autoExpandReasoning: enabled })
    void window.app
      .saveAppSettings({ autoExpandReasoning: enabled })
      .catch((err) => console.error('[auto-expand-reasoning] persist failed:', err))
  },

  setDetailChatMode: async (enabled) => {
    set({ detailChatMode: enabled })
    void window.app
      .saveAppSettings({ detailChatMode: enabled })
      .catch((err) => console.error('[detail-chat-mode] persist failed:', err))
  },

  setSessionContinuationHint: async (patch) => {
    set({ sessionContinuationHint: readSessionContinuationHint({ ...get().sessionContinuationHint, ...patch }) })
    void window.app
      .saveAppSettings({ sessionContinuationHint: patch })
      .catch((err) => console.error('[session-continuation-hint] persist failed:', err))
  },

  setTerminalPalette: async (scheme, id) => {
    set(scheme === 'dark' ? { terminalDarkPalette: id } : { terminalLightPalette: id })
    const patch = scheme === 'dark' ? { terminalDarkPalette: id } : { terminalLightPalette: id }
    void window.app
      .saveAppSettings(patch)
      .catch((err) => console.error('[terminal-palette] persist failed:', err))
  },

  setMermaidTheme: async (scheme, id) => {
    set(scheme === 'dark' ? { mermaidDarkTheme: id } : { mermaidLightTheme: id })
    const patch = scheme === 'dark' ? { mermaidDarkTheme: id } : { mermaidLightTheme: id }
    void window.app
      .saveAppSettings(patch)
      .catch((err) => console.error('[mermaid-theme] persist failed:', err))
  },

  setTerminalFontSize: async (size) => {
    set({ terminalFontSize: size })
    void window.app
      .saveAppSettings({ terminalFontSize: size })
      .catch((err) => console.error('[terminal-font] persist failed:', err))
  },
}))

/** Whether a real project (not tmp) is open */
export function useHasRealProject(): boolean {
  const currentFolder = useAppStore((s) => s.currentFolder)
  const tmpFolder = useAppStore((s) => s.tmpFolder)
  return currentFolder !== null && currentFolder !== tmpFolder
}

export function selectEffectiveProjectRoot(s: AppState): string | null {
  const cf = s.currentFolder
  if (!cf) return null
  return remoteActiveFileRoot(cf, s._worktrees[cf]?.activePath ?? null)
}

export function useEffectiveProjectRoot(): string | null {
  return useAppStore(selectEffectiveProjectRoot)
}



// Reset file panel and source-control store when project changes
if (typeof window !== 'undefined') {
  window.app?.onRecentFoldersChanged?.(() => {
    useAppStore.getState().fetchRecentFolders()
  })

  // Sync brand hues / token overrides across BrowserWindows. Main process
  // broadcasts the latest AppSettings after every save; each window mirrors
  // the brand-related slices into its local store so useHarnessTheme reacts.
  window.app?.onAppSettingsChange?.((settings: AppSettings) => {
    useAppStore.setState({
      ...readHarnessThemeSettings(settings),
      experimentalAgentsEnabled: settings.experimentalAgentsEnabled,
      enabledExperimentalAgents: settings.enabledExperimentalAgents ?? [],
      experimentalClaudeOpenAiChatEnabled: settings.experimentalClaudeOpenAiChatEnabled ?? false,
      defaultLaunchPreapprovalEnabled: settings.defaultLaunchPreapprovalEnabled === true,
      experimentalBotsEnabled: settings.experimentalBotsEnabled === true,
      experimentalRemoteNodesEnabled: settings.experimentalRemoteNodesEnabled ?? false,
      experimentalMeshEnabled: settings.experimentalMeshEnabled === true,
      terminalLightPalette: settings.terminalLightPalette,
      terminalDarkPalette: settings.terminalDarkPalette,
      terminalFontSize: settings.terminalFontSize,
      terminalFontFamily: settings.terminalFontFamily,
      mermaidLightTheme: settings.mermaidLightTheme,
      mermaidDarkTheme: settings.mermaidDarkTheme,
      uiFontFamily: settings.uiFontFamily,
      liquidGlass: settings.liquidGlass,
      autoExpandFileDiffs: settings.autoExpandFileDiffs,
      editorVimMode: settings.editorVimMode ?? false,
      editorRelativeLineNumbers: settings.editorRelativeLineNumbers ?? false,
      lspEnabledProjects: settings.lspEnabledProjects ?? [],
      lspEnabledServers: settings.lspEnabledServers ?? {},
      customLspServers: settings.customLspServers ?? [],
      autoExpandReasoning: settings.autoExpandReasoning,
      detailChatMode: settings.detailChatMode,
      sessionContinuationHint: settings.sessionContinuationHint,
    })
    if (
      !remoteEnvironmentsEnabled(useAppStore.getState())
      && useAppStore.getState().selectedHostConnectionId !== 'local'
    ) {
      useAppStore.getState().setSelectedHostConnectionId('local')
    }
  })
}

// NOTE: file-tree reset is handled by fetchTree (called from FileTree useEffect on currentFolder change).
// ActivityPanel showPanel is managed per-session by activity-view-state — do not reset here.
let _prevFolder = useAppStore.getState().currentFolder
useAppStore.subscribe((state) => {
  if (state.currentFolder === _prevFolder) return
  _prevFolder = state.currentFolder
  useSourceControlStore.getState().reset()
})

// currentFolder / currentProjectId mirror chat.activeProject — chat is the single source of
// truth for "which project". activeProject's only writers are focusProject + removeRecentFolder.
// Wired once at app boot (App.tsx / MiniWindowApp) via startProjectMirror — not at module load,
// to avoid a store-init circular-import race.
interface ChatStoreMirror {
  getState: () => { activeProject: string | null }
  subscribe: (listener: () => void) => () => void
}

let _projectMirrorStarted = false

export function startProjectMirror(chatStore: ChatStoreMirror): void {
  if (_projectMirrorStarted) return
  _projectMirrorStarted = true
  // Seed with a value that can never equal activeProject so the first sync always runs —
  // subscribe() never replays the current value, so if activeProject is already set when the
  // mirror starts (HMR store re-create, late wire-up), currentFolder would stay stale otherwise.
  let prevActiveProject: string | null | undefined = undefined
  const sync = () => {
    const projectPath = chatStore.getState().activeProject
    if (projectPath === prevActiveProject) return
    prevActiveProject = projectPath
    useAppStore.setState({ currentFolder: projectPath })
    if (!projectPath) {
      useAppStore.setState({ currentProjectId: null })
      return
    }
    // Remote projects carry their own node projectId (set by applyProjectSelection).
    // Local getProjectId only knows desktop recents — don't clobber remote ids.
    if (parseRemoteProjectKey(projectPath)) {
      return
    }
    prefetchFileTree(projectPath)
    void Promise.resolve()
      .then(() => window.app.getProjectId(projectPath))
      .then((projectId) => {
        if (chatStore.getState().activeProject === projectPath) {
          useAppStore.setState({ currentProjectId: projectId })
        }
      })
      .catch(() => {})
  }
  sync()
  chatStore.subscribe(sync)
}
