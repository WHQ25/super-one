import type { WindowLayoutAPI } from '@superone/shared/window-layout'
import type { DetailTarget, DetailUpdate } from '@superone/shared/environment/detail'
import type { CodexAccount, CodexManagedLoginStart } from '@superone/shared/codex-accounts'
import type { CollaborationMailboxAPI } from '@superone/shared/collaboration-mailbox'
import type { MediaComposerAPI } from '@superone/shared/media-composer'
import type { TerminalCommandRule } from '@superone/shared/terminal-command-rules'
import type { MobileAppDownloads } from '@superone/shared/mobile-updates'
import type { ElectronAPI } from '@electron-toolkit/preload'
import type { AppMetricsSnapshot, WindowClosePromptRequest, WindowClosePromptResponse } from '@superone/shared/agent-types'
import type { PreviewerFile } from '@superone/shared/generative-ui/native-widgets'
import type { ComputerUseDisplayInfo, ComputerUseViewfinderClaim, ComputerUseViewfinderFrame } from '@superone/shared/agent-types'
import type { AttachmentOriginalStatus, OpenCodeResources, StageAttachmentOriginalRequest, StageRemoteFileRequest, StagedRemoteFile } from '@superone/shared/agent-types'
import type { DshPluginList, DshPluginInstallResult, DshPluginInstallSource } from '@superone/shared/agent-types'
import type { CodexPluginCategoryResult, CodexPluginDetailResult, CodexPluginDirectoryResult, CodexPluginInstallTarget, CodexPluginShelfListResult } from '@superone/shared/codex-plugin-shelf'
import type { SessionTitleSearchOptions } from '@superone/shared/session-title-search'
import type { AgentEvent, AgentInfo, AgentPrewarmHint, AppSettings, AppSettingsPatch, ControllerPairingEvent, NodeHostController, NodePairingEvent, NodeHostStatus, Automation, AutomationRunStatus, BashOutputEvent, BrowserAudioState, BrowserCertError, BrowserDownloadItem, BrowserOpenTabRequest, BrowserHistoryEntry, ChatMessage, ClaudePreferences, ClaudeResources, CodexAccountStatus, CodexAuthStatus, CodexConfigRequirements, CodexHookGroup, CodexMarketplaceAddRequest, CodexMarketplaceAddResult, CodexMarketplaceUpgradeResult, CodexRateLimits, CodexRateLimitResetOutcome, CodexMcpOauthLoginResult, CodexMcpOauthLoginOptions, CodexExternalAgentItem, CodexExternalAgentImportResult, CodexAccountUsage, CodexServerDiagnostics, CodexVoiceSettings, ClaudeAccount, ClaudeRateLimits, ProviderRateLimits, CodexResources, CodexSetAuthRequest, CreateAutomationRequest, DiscoverModelsResult, FileEntryKind, FileOpResult, FileSearchResult, FileTreeEntry, NativeContextMenuItemSpec, GitDirtyStatus, GitFileContent, GitFileDiff, GitInfoOptions, GitInfoResult, GitLogEntry, GitResult, GitStatusFile, HarnessId, HookConfig, HookSavePayload, ListDirEntry, Locale, MarketplacePlugin, MarketplacePluginDetail, MarketplaceScope, McpCheckResult, McpLibraryEntry, McpServerConfig, McpServerInfo, McpServerMeta, McpToolPermission, MediaProviderStatus, SpeechSpeakRequest, SpeechSpeakClip, SpeechSpeakResult, SpeechSavedResult, SpeechVoiceCatalogResult, SpeechVoicePreviewResult, MentionSearchItem, ModelOption, PermissionMode, PinnedSessionEntry, PluginDetail, PluginInfo, PluginModReview, PluginUserConfig, ProviderEndpointTestResponse, ScheduledSend, RecentFolder, RemoteDeviceConfig, ResourceScope, SandboxInfo, SandboxProbeResult, SessionSettingsPatch, SettledSessionPage, SetupEvent, SkillDetail, SkillInfo, SlashCommandInfo, StartupData, TerminalEvent, TerminalListItem, TerminalSnapshot, ThemeMode, UpdateAutomationRequest, UpdateEvent, WorktreeActivateRequest, WorktreeInfo, WorktreeHandoffResult, WorktreeAssignResult, BranchImportResult, CheckoutFromSourceRequest, CheckoutProgress, CheckoutSource, CheckoutSourceBranchesResult, CheckoutSourcesInfo, LocalBranchSource, WindowFoldStep, WindowMiniMode, RealtimeVoiceStartRequest, RealtimeTimelineResult } from '@superone/shared/agent-types'
import type { MiniAppEntry, MiniAppHostLogEvent, MiniAppInstallMeta, MiniAppInstallResult, MiniAppPackResult, MiniAppPreviewResult, MiniAppToolInterceptOpenRequest, DevRegistryEntry, DevRegistryView } from '@superone/shared/miniapp-types'
import type { McpbInstallRequest, McpbInstalledEntry, McpbPreview } from '@superone/shared/mcpb-types'
import type { GitHubItemState, GitHubRefKind, GitMentionCapabilities, GitMentionRefKind, GitMentionRefsResult } from '@superone/shared/git-mention-query'
import type { LiveSessionSnapshot } from '@superone/shared/session-types'
import type { ModelCatalog } from '@superone/shared/model-catalog-types'
import type { ConsumerBinding, ConsumerId, Credential, EndpointOverride, Platform, ServiceEndpoint } from '@superone/shared/platform-registry'
import type {
  DraftListEntry,
  DraftOpenResult,
  DraftUpsertRequest,
  EnvironmentInstallProgress,
  EnvironmentListItem,
  EnvironmentUsageSample,
  ExternalCliHarnessId,
  ExternalCliInstallEvent,
  ExternalCliInstallResult,
  ExternalCliUpdateCheckOptions,
  ExternalCliUpdateInfo,
  ProjectSnapshot,
  SessionLoadResult,
  SupervisorSnapshot,
} from '@superone/shared/environment'
import type { IosSimulatorChrome, IosSimulatorCreateRequest, IosSimulatorDevice, IosSimulatorRuntimeOption, IosSimulatorStatus } from '@superone/shared/ios-simulator'
import type { DeviceCapture, DeviceDescriptor, DeviceFrame, DeviceInput, DeviceInputResult, DeviceState, DeviceStreamOptions, DeviceViewfinderClaim, LoadedDeviceModel } from '@superone/shared/device'
import type { DeviceSetupKind, DeviceSetupOption } from '@superone/shared/device-setup'
import type { DeviceEnvironmentAction, DeviceEnvironmentResult, DeviceEnvironmentState } from '@superone/shared/device-environment'
import type { PairRemoteInput, RepairPairingInput, SyncZoneReclaimResult, SyncZoneUsage } from '@superone/shared/environment'
import type { ReviewDetail, ReviewPatchPage, ReviewSelection, ReviewFileContentsPair, ReviewSessionData, ReviewWorkspaceData, ReviewWorkspaceFilter } from '@superone/shared/review-types'
// Re-export so renderer consumers of the preload types see the correlated shape.
export type { EnvironmentInstallProgress } from '@superone/shared/environment'


interface AgentAPI {
  prewarm(projectPath: string, hint?: AgentPrewarmHint): Promise<void>
  startRealtimeVoice(projectPath: string, sessionId: string, request: RealtimeVoiceStartRequest): Promise<import('@superone/shared/realtime-voice').VoiceStatus>
  stopRealtimeVoice(projectPath: string, sessionId: string, attemptId: string): Promise<void>
  readyRealtimeVoice(projectPath: string, sessionId: string, identity: import('@superone/shared/realtime-voice').VoiceIdentity): Promise<void>
  startDoubaoVoice(projectPath: string, sessionId: string, attemptId: string): Promise<import('@superone/shared/realtime-voice').VoiceStatus>
  stopDoubaoVoice(projectPath: string, sessionId: string, attemptId: string): Promise<void>
  /** Uplink PCM. Fire-and-forget so a live call does not wait on each chunk. */
  sendDoubaoVoiceAudio(sessionId: string, pcm: Uint8Array): void
  setDoubaoVoiceMuted(sessionId: string, muted: boolean): Promise<void>
  onDoubaoVoicePlayback(callback: (frame: import('@superone/shared/doubao-call').DoubaoPlaybackFrame) => void): () => void
  startGeminiVoice(projectPath: string, sessionId: string, attemptId: string): Promise<import('@superone/shared/realtime-voice').VoiceStatus>
  stopGeminiVoice(projectPath: string, sessionId: string, attemptId: string): Promise<void>
  sendGeminiVoiceAudio(sessionId: string, pcm: Uint8Array): void
  onGeminiVoicePlayback(callback: (frame: import('@superone/shared/gemini-realtime').GeminiPlaybackFrame) => void): () => void
  loadRealtimeTimeline(sessionId: string): Promise<RealtimeTimelineResult | null>
  getRealtimeTimeline(projectPath: string, sessionId: string): Promise<RealtimeTimelineResult>
  /** Local sessions only: the agents a pending `session_suggest_task` card can launch on, and its starting pick. */
  suggestedTaskLaunchOptions(sessionId: string, taskId: string): Promise<import('@superone/shared/suggested-task').SuggestedTaskActionResult<import('@superone/shared/suggested-task').SuggestedTaskLaunchOptions>>
  /** Local sessions only: launch a pending `session_suggest_task` card as a new session, on `choice` when given. */
  launchSuggestedTask(sessionId: string, taskId: string, choice?: import('@superone/shared/suggested-task').SuggestedTaskLaunchChoice): Promise<import('@superone/shared/suggested-task').SuggestedTaskActionResult<{ sessionId: string }>>
  parkSession(projectPath: string): Promise<{ permissionMode: PermissionMode; sandboxInfo: SandboxInfo }>
  activateSession(projectPath: string, sessionId: string, worktreeCwd?: string): Promise<{ permissionMode: PermissionMode; sandboxInfo: SandboxInfo } | undefined>
  setSessionForeground(sessionId: string, foreground: boolean, projectPath?: string): Promise<void>
  getLiveSnapshots(): Promise<LiveSessionSnapshot[]>
  onAgentEvent(callback: (event: AgentEvent) => void): () => void
}

interface AppAPI extends WindowLayoutAPI {
  bots: import('@superone/shared/bot-management').BotManagementAPI
  notificationChannels: import('@superone/shared/notification-channels').NotificationChannelsAPI
  collaborationMailbox: CollaborationMailboxAPI
  platform: NodeJS.Platform
  supportsLiquidGlass: boolean
  connectClaude(force?: boolean, apiProviderId?: string | null): Promise<ClaudeResources>
  connectCodex(force?: boolean): Promise<CodexResources>
  connectOpenCode(force?: boolean): Promise<OpenCodeResources>
  connectCursor(force?: boolean): Promise<import('@superone/shared/agent-types').CursorResources>
  connectDeepseek(force?: boolean, apiProviderId?: string | null): Promise<import('@superone/shared/agent-types').DeepseekResources>
  readDeepseekTrajectory(
    sessionId: string,
    cursor?: number,
  ): Promise<import('@superone/shared/trajectory-types').TrajectoryResult>
  readDeepseekTrajectoryPage(
    sessionId: string,
    before: number,
    count: number,
  ): Promise<import('@superone/shared/trajectory-types').TrajectoryPageResult>
  saveTextAs(
    text: string,
    suggestedName: string,
  ): Promise<{ ok: boolean; savedPath?: string; canceled?: boolean; error?: string }>
  readDeepseekTrajectoryPayload(
    sessionId: string,
    ref: import('@superone/shared/trajectory-types').TrajectoryPayloadRef,
  ): Promise<import('@superone/shared/trajectory-types').TrajectoryPayloadResult>
  watchDeepseekTrajectory(sessionId: string, watching: boolean): Promise<{ ok: boolean }>
  onDeepseekTrajectoryChanged(callback: (sessionId: string) => void): () => void
  readSwarmBoard(
    sessionId: string,
  ): Promise<import('@superone/shared/swarm-board-types').SwarmBoardReadResult>
  watchSwarmBoard(sessionId: string, watching: boolean): Promise<{ ok: boolean }>
  onSwarmBoardChanged(callback: (sessionId: string) => void): () => void
  listDeepseekPresets(
    sessionId?: string,
  ): Promise<import('@superone/shared/agent-types').DeepseekPresetRoster>
  setCursorApiKey(apiKey: string): Promise<{ ok: true; providerId: string }>
  getCursorAuthStatus(): Promise<{ configured: boolean; apiKeyName: string | null; userEmail: string | null }>
  updateCursorBaseConfig(patch: Record<string, unknown>): Promise<{ ok: true; config: Record<string, unknown> }>
  getCursorBaseConfig(): Promise<import('@superone/cursor').CursorConfig>
  cursorListAgents(opts?: { runtime?: 'local' | 'cloud'; cwd?: string; limit?: number; cursor?: string; includeArchived?: boolean }): Promise<unknown>
  cursorListRuns(agentId: string, opts?: { runtime?: 'local' | 'cloud'; cwd?: string; limit?: number; cursor?: string }): Promise<unknown>
  cursorArchiveAgent(agentId: string): Promise<{ ok: true }>
  cursorUnarchiveAgent(agentId: string): Promise<{ ok: true }>
  cursorDeleteAgent(agentId: string): Promise<{ ok: true }>
  cursorListArtifacts(agentId: string, opts?: { cwd?: string; model?: string }): Promise<Array<{ path: string; sizeBytes: number; updatedAt: string }>>
  cursorDownloadArtifact(agentId: string, path: string, opts?: { cwd?: string; model?: string }): Promise<{ path: string; base64: string; size: number }>
  cursorListRepositories(): Promise<Array<{ url: string }>>
  cursorGetAgent(agentId: string, opts?: { cwd?: string }): Promise<unknown>
  cursorListMessages(agentId: string, opts?: { cwd?: string; limit?: number; offset?: number }): Promise<unknown>
  cursorGetRun(runId: string, opts?: { agentId?: string; cwd?: string; runtime?: 'local' | 'cloud' }): Promise<unknown>
  cursorCancelRun(runId: string, opts?: { agentId?: string; cwd?: string; runtime?: 'local' | 'cloud' }): Promise<{ ok: true }>
  cursorSdkLogin(): Promise<{ ok: true; email: string | null; apiKeyExpiresAtMs: number }>
  cursorSdkLogout(): Promise<{ ok: true }>
  cursorSdkAuthStatus(): Promise<
    | { status: 'logged-out' }
    | { status: 'logged-in'; backendUrl: string; email?: string; apiKeyExpiresAtMs?: number }
  >
  cursorGetUsage(agentId: string, opts?: { runId?: string }): Promise<{
    usage: {
      inputTokens: number
      outputTokens: number
      cacheReadTokens: number
      cacheWriteTokens: number
      totalTokens: number
      reasoningTokens?: number
    }
    cost?: { rawCostCents: number; chargedCents: number }
    runs: Array<{
      runId: string
      usage: {
        inputTokens: number
        outputTokens: number
        cacheReadTokens: number
        cacheWriteTokens: number
        totalTokens: number
        reasoningTokens?: number
      }
      cost?: { rawCostCents: number; chargedCents: number }
    }>
  }>
  cursorListSlashItems(projectPath: string): Promise<SlashCommandInfo[]>
  getStartupData(): Promise<StartupData>
  getAppMetrics(): Promise<AppMetricsSnapshot>
  probeSandbox(): Promise<SandboxProbeResult>
  selectFolder(defaultPath?: string): Promise<string | null>
  getRecentFolders(): Promise<RecentFolder[]>
  getMediaServerPort(): Promise<number>
  /** Lets a local media file anywhere on disk stream into a preview (exact path only); true when newly granted. */
  grantPreviewMedia(filePath: string): Promise<boolean>
  addRecentFolder(folderPath: string): Promise<boolean>
  removeRecentFolder(folderPath: string, options?: { deleteData?: boolean }): Promise<RecentFolder[]>
  getProjectId(folderPath: string): Promise<string | null>
  openFolder(folderPath: string): Promise<boolean>
  openTmpFolder(): Promise<string>
  closeProject(folderPath: string): Promise<void>
  checkClaude(): Promise<boolean>
  installClaude(): Promise<void>
  /** Local harness installation catalog (Settings → Harnesses). */
  listHarnesses(): Promise<Array<{
    id: string
    enabled: boolean
    state: string
    runtimeSource: string
    requiresAuth: boolean
    runtimeVersion?: string
    command?: string
    diagnostic?: { code: string; message: string }
  }>>
  enableHarness(input: {
    harnessId: string
    artifactPath?: string
    command?: string
    serverUrl?: string
    args?: string[]
    forcePin?: boolean
  }): Promise<unknown>
  disableHarness(harnessId: string): Promise<unknown>
  probeHarness(harnessId: string): Promise<unknown>
  ensureHarness(harnessId: 'claude' | 'codex'): Promise<unknown>
  installHarnessCli(harnessId: ExternalCliHarnessId): Promise<ExternalCliInstallResult>
  checkHarnessCliUpdates(opts?: ExternalCliUpdateCheckOptions): Promise<
    Partial<Record<ExternalCliHarnessId, ExternalCliUpdateInfo>>
  >
  onHarnessCliInstallEvent(callback: (event: ExternalCliInstallEvent) => void): () => void
  /** Onboarding: scan PATH for first-party harness CLIs. */
  scanHarnessClis(): Promise<{
    hits: Array<{
      harnessId: 'claude' | 'codex' | 'opencode' | 'cursor' | 'acp-grok' | 'acp-antigravity'
      command: string | null
      detected: boolean
      version?: string
    }>
    defaultSelected: Array<'claude' | 'codex' | 'opencode' | 'cursor' | 'acp-grok' | 'acp-antigravity'>
    visibleIds: Array<'claude' | 'codex' | 'opencode' | 'cursor' | 'acp-grok' | 'acp-antigravity'>
    integrationLabels: Record<
      'claude' | 'codex' | 'opencode' | 'cursor' | 'acp-grok' | 'acp-antigravity',
      { label: string }
    >
  }>
  /** Startup fallback: force pin-aligned install for every enabled Claude/Codex harness. */
  alignEnabledHarnesses(): Promise<{
    aligned: Array<{ id: 'claude' | 'codex'; runtimeVersion?: string }>
    failed: Array<{ id: 'claude' | 'codex'; error: string }>
  }>
  /** True when any enabled managed harness is not pin-aligned (skip gate UI if false). */
  needsHarnessAlign(): Promise<boolean>
  onHarnessInstallProgress(callback: (event: {
    harnessId: string
    received: number
    total: number
    phase: 'download' | 'done' | 'error'
    message?: string
  }) => void): () => void
  codexListModels(projectPath: string, apiProviderId?: string | null, force?: boolean): Promise<ModelOption[]>
  codexGetAuthStatus(projectPath: string): Promise<CodexAuthStatus>
  codexListAccounts(projectPath: string, force?: boolean): Promise<CodexAccount[]>
  codexSetDefaultAccount(projectPath: string, accountId: string): Promise<void>
  codexRemoveAccount(projectPath: string, apiProviderId: string): Promise<void>
  codexGetAccountStatus(projectPath: string, apiProviderId?: string | null): Promise<CodexAccountStatus>
  codexStartAccountLogin(projectPath: string, accountId?: string): Promise<CodexManagedLoginStart>
  codexCancelAccountLogin(projectPath: string, loginId: string): Promise<void>
  codexLogoutAccount(projectPath: string, apiProviderId?: string | null): Promise<CodexAccountStatus>
  codexGetRateLimits(projectPath: string, apiProviderId?: string | null, force?: boolean, preferCached?: boolean): Promise<CodexRateLimits | null>
  codexReadVoiceSettings(projectPath: string | null, language: string): Promise<CodexVoiceSettings>
  codexWriteVoiceSettings(projectPath: string | null, voice: string): Promise<void>
  codexGetAccountUsage(projectPath: string, apiProviderId?: string | null, threadId?: string | null, force?: boolean, preferCached?: boolean): Promise<CodexAccountUsage | null>
  codexGetServerDiagnostics(projectPath: string, apiProviderId?: string | null): Promise<CodexServerDiagnostics | null>
  codexGetConfigRequirements(projectPath: string, apiProviderId?: string | null): Promise<CodexConfigRequirements | null>
  codexConsumeRateLimitReset(projectPath: string, apiProviderId?: string | null, creditId?: string | null): Promise<CodexRateLimitResetOutcome | null>
  codexMcpServerOauthLogin(projectPath: string, serverName: string, apiProviderId?: string | null, options?: CodexMcpOauthLoginOptions): Promise<CodexMcpOauthLoginResult>
  codexDetectExternalAgentConfig(projectPath: string, apiProviderId?: string | null): Promise<CodexExternalAgentItem[]>
  codexImportExternalAgentConfig(projectPath: string, items: CodexExternalAgentItem[], apiProviderId?: string | null): Promise<CodexExternalAgentImportResult | null>
  /** `credentialDir` selects a signed-in account; omit it for the CLI's default login. */
  claudeGetRateLimits(force?: boolean, credentialDir?: string | null, preferCached?: boolean): Promise<ClaudeRateLimits | null>
  claudeListAccounts(force?: boolean): Promise<ClaudeAccount[]>
  /** Allocates a fresh credential domain, then drives `claude auth login` inside it. */
  claudeSignInAccount(email?: string | null, credentialDir?: string): Promise<ClaudeAccount | null>
  claudeSetDefaultAccount(credentialDir: string | null): Promise<void>
  claudeCancelSignIn(): Promise<void>
  claudeSignOutAccount(credentialDir: string): Promise<void>
  /** Signs the domain out and deletes it. */
  claudeRemoveAccount(credentialDir: string): Promise<void>
  providerGetRateLimits(apiProviderId: string, force?: boolean): Promise<ProviderRateLimits | null>
  acpGetRateLimits(projectPath: string, agentId: string, force?: boolean, apiProviderId?: string | null): Promise<ProviderRateLimits | null>
  /** Observe the sandbox Grok will apply; SuperOne never sets it, so this is read-only. */
  acpGetSandbox(): Promise<SandboxInfo>
  codexSetAuth(projectPath: string, request: CodexSetAuthRequest): Promise<CodexAuthStatus>
  installUpdate(): Promise<void>
  /** Post one banner so macOS asks now rather than mid-task. Resolves false when it did not post. */
  primeNotificationPermission(): Promise<boolean>
  checkForUpdates(): Promise<void>
  downloadUpdate(): Promise<void>
  /** Retry harness pre-fetch after harness-error (app binary already downloaded). */
  retryUpdateHarness(): Promise<void>
  simulateUpdate(): Promise<void>
  onUpdateEvent(callback: (event: UpdateEvent) => void): () => void
  /** Last updater event, for a renderer that mounted after it was pushed. */
  getUpdateState(): Promise<UpdateEvent | null>
  /** macOS bundle-id bridge (UpdateEvent 'identity-migration'). */
  migrationDownload(): Promise<void>
  migrationOpenInstaller(): Promise<void>
  migrationReveal(): Promise<void>
  onSetupEvent(callback: (event: SetupEvent) => void): () => void

  // Plugins
  listPlugins(projectPath: string): Promise<PluginInfo[]>
  readPlugin(projectPath: string, key: string): Promise<PluginDetail | null>
  readPluginFile(projectPath: string, pluginKey: string, relativePath: string): Promise<string | null>
  deletePlugin(projectPath: string, key: string, scope: ResourceScope): Promise<void>
  /** Enables or disables a Claude plugin (`enabledPlugins`); live Claude sessions in the project reload their plugins. */
  setPluginEnabled(projectPath: string, key: string, scope: ResourceScope, enabled: boolean): Promise<void>
  /** A mod's hooks and calls from `claude plugin validate --json`; null for remote projects or when the CLI cannot report. */
  reviewPluginMods(projectPath: string, key: string): Promise<PluginModReview | null>
  /** A plugin's `userConfig` form; null when it declares none or the project is remote. */
  readPluginConfig(projectPath: string, key: string): Promise<PluginUserConfig | null>
  savePluginConfig(projectPath: string, key: string, values: Record<string, unknown>): Promise<void>
  listMarketplacePlugins(projectPath: string): Promise<MarketplacePlugin[]>
  installPlugin(projectPath: string, key: string, scope: ResourceScope): Promise<void>
  updatePlugins(projectPath: string, updates: Array<{ key: string; scope: ResourceScope }>): Promise<void>
  /** `projectPath` of a remote project makes that node refresh its own clone. */
  updateMarketplace(name: string, projectPath?: string): Promise<void>
  getGithubStars(repoSlug: string): Promise<number | null>
  /** Repos under a GitHub user/org for the add-project picker (`owner/` search). */
  searchGithubRepos(owner: string): Promise<
    Array<{
      owner: string
      name: string
      fullName: string
      description: string | null
      private: boolean
      stars: number | null
    }>
  >
  /** Free-text GitHub repository search for the add-project picker. */
  queryGithubRepos(query: string): Promise<
    Array<{
      owner: string
      name: string
      fullName: string
      description: string | null
      private: boolean
      stars: number | null
    }>
  >
  /** Authenticated viewer's repos via `gh` (add-project GitHub default list). */
  listMyGithubRepos(
    page?: number,
    perPage?: number,
  ): Promise<{
    repos: Array<{
      owner: string
      name: string
      fullName: string
      description: string | null
      private: boolean
      stars: number | null
    }>
    hasMore: boolean
    unavailable: boolean
  }>
  cacheRemoteImage(url: string): Promise<string | null>
  resolveFavicon(url: string, isDark: boolean, force?: boolean): Promise<string | null>
  resolveLinkPreview(url: string): Promise<import('@superone/shared/web-links').LinkPreview | null>
  resolveSiteIdentity(url: string, isDark: boolean, force?: boolean): Promise<{ name: string | null; icon: string | null }>
  cacheFavicon(pageUrl: string, faviconUrl: string, isDark: boolean): Promise<void>
  addMarketplace(source: string, scope: ResourceScope, projectPath: string): Promise<void>
  removeMarketplace(name: string, scope: MarketplaceScope, projectPath: string): Promise<void>
  readMarketplacePlugin(marketplace: string, name: string, projectPath?: string): Promise<MarketplacePluginDetail | null>
  readMarketplacePluginFile(marketplace: string, name: string, relativePath: string, projectPath?: string): Promise<string | null>

  // Agents
  listAgents(projectPath: string): Promise<(AgentInfo & { scope: 'user' | 'project' })[]>
  readAgentFile(projectPath: string, name: string): Promise<string | null>

  // Skills
  listSkills(projectPath: string): Promise<SkillInfo[]>
  /** Project skills + slash commands (remote node or local project dirs). */
  listSlashResources(projectPath: string): Promise<{
    skills: SlashCommandInfo[]
    commands: SlashCommandInfo[]
  }>
  readSkill(projectPath: string, name: string, sourcePath?: string): Promise<SkillDetail | null>
  readSkillFile(projectPath: string, skillName: string, relativePath: string, sourcePath?: string): Promise<string | null>
  installSkill(sourcePath: string): Promise<SkillInfo>
  deleteSkill(projectPath: string, sourcePath: string): Promise<void>
  toggleSkill(name: string, disabled: boolean): Promise<string[]>

  // Codex Skills
  codexListSkills(projectPath: string, opts?: { forceReload?: boolean }): Promise<SkillInfo[]>
  codexReadSkill(projectPath: string, name: string, sourcePath?: string): Promise<SkillDetail | null>
  codexReadSkillFile(projectPath: string, skillName: string, relativePath: string, sourcePath?: string): Promise<string | null>
  codexDeleteSkill(projectPath: string, sourcePath: string): Promise<void>
  codexToggleSkill(projectPath: string, selector: { name?: string; path?: string }, enabled: boolean): Promise<void>

  // Codex Hooks (read-only)
  codexListHooks(projectPath: string, opts?: { forceReload?: boolean }): Promise<CodexHookGroup[]>
  codexGetMcpStatus(projectPath: string, serverName?: string): Promise<McpServerInfo[]>


  // Codex Marketplace
  codexMarketplaceAdd(projectPath: string, request: CodexMarketplaceAddRequest): Promise<CodexMarketplaceAddResult>
  codexMarketplaceRemove(projectPath: string, marketplaceName: string): Promise<void>
  codexMarketplaceUpgrade(projectPath: string, marketplaceName?: string): Promise<CodexMarketplaceUpgradeResult>

  // Codex Plugins
  codexListPlugins(projectPath: string): Promise<PluginInfo[]>
  codexReadPlugin(projectPath: string, key: string): Promise<PluginDetail | null>
  codexReadPluginFile(projectPath: string, pluginKey: string, relativePath: string): Promise<string | null>
  codexDeletePlugin(projectPath: string, key: string, scope: ResourceScope): Promise<void>
  codexListMarketplacePlugins(projectPath: string): Promise<MarketplacePlugin[]>
  codexInstallPlugin(projectPath: string, key: string, scope: ResourceScope): Promise<void>
  /** Curated public shelves. Does not include the full remote catalog. */
  codexListPluginDirectory(projectPath: string): Promise<CodexPluginDirectoryResult>
  /** One page of a curated category. Pass the previous `nextPageToken`, or null for the first page. */
  codexListPluginCategory(projectPath: string, slug: string, pageToken?: string | null): Promise<CodexPluginCategoryResult>
  /** Hosted metadata for one curated plugin. Does not read the local install. */
  codexGetPluginDetail(projectPath: string, pluginId: string): Promise<CodexPluginDetailResult>
  codexSearchPlugins(projectPath: string, searchTerm: string): Promise<CodexPluginShelfListResult>
  codexListPersonalPlugins(projectPath: string): Promise<CodexPluginShelfListResult>
  codexInstallPluginTarget(projectPath: string, target: CodexPluginInstallTarget): Promise<void>

  // Codex MCP config
  codexListMcpConfigs(projectPath: string): Promise<McpServerConfig[]>
  codexSaveMcpConfig(projectPath: string, name: string, config: Partial<Pick<McpServerConfig, 'type' | 'command' | 'args' | 'env' | 'url' | 'headers'>>, scope: ResourceScope): Promise<void>
  codexDeleteMcpConfig(projectPath: string, name: string, scope: ResourceScope): Promise<void>
  codexToggleMcpConfig(projectPath: string, name: string, disabled: boolean, scope: ResourceScope): Promise<void>

  // dsh MCP config
  dshListMcpConfigs(projectPath: string): Promise<McpServerConfig[]>
  dshSaveMcpConfig(projectPath: string, name: string, config: Partial<Pick<McpServerConfig, 'type' | 'command' | 'args' | 'env' | 'url' | 'headers'>>, scope: ResourceScope): Promise<void>
  dshDeleteMcpConfig(projectPath: string, name: string, scope: ResourceScope): Promise<void>
  dshToggleMcpConfig(projectPath: string, name: string, disabled: boolean, scope: ResourceScope): Promise<void>

  // dsh third-party plugins
  dshListPlugins(): Promise<DshPluginList>
  dshInstallPlugin(source: DshPluginInstallSource, force?: boolean): Promise<DshPluginInstallResult>
  dshSetPluginDisabled(id: string, disabled: boolean): Promise<boolean>
  dshUninstallPlugin(id: string): Promise<boolean>

  // MCP config
  listMcpConfigs(projectPath: string): Promise<McpServerConfig[]>
  saveMcpConfig(projectPath: string, name: string, config: Partial<Pick<McpServerConfig, 'type' | 'command' | 'args' | 'env' | 'url' | 'headers'>>, scope: ResourceScope): Promise<void>
  deleteMcpConfig(projectPath: string, name: string, scope: ResourceScope): Promise<void>
  toggleMcpConfig(projectPath: string, name: string, disabled: boolean, scope: ResourceScope): Promise<void>
  /** Effective Claude permission of each exact `mcp__server__tool` rule, keyed by rule name. */
  listMcpToolPermissions(projectPath: string): Promise<Record<string, McpToolPermission>>
  /** Sets or (with null) clears one Claude MCP tool's permission rule. */
  setMcpToolPermission(projectPath: string, serverName: string, toolName: string, permission: McpToolPermission | null, scope: ResourceScope): Promise<void>
  checkMcpServers(projectPath: string, harness?: HarnessId): Promise<McpCheckResult>
  getMcpMetaCache(): Promise<Record<string, McpServerMeta>>
  /** Handshake Claude/Codex/dsh MCP servers that still lack a cached brand icon. */
  probeMcpIcons(projectPath: string): Promise<void>
  oauthAuthorize(serverUrl: string, headers?: Record<string, string>, transport?: 'http' | 'sse'): Promise<Record<string, string>>

  // MCP library
  listMcpLibrary(): Promise<McpLibraryEntry[]>
  deleteMcpLibraryEntry(name: string): Promise<void>

  // MCP bundles (.mcpb)
  previewMcpb(filePath: string): Promise<McpbPreview>
  installMcpb(request: McpbInstallRequest): Promise<McpbInstalledEntry>
  uninstallMcpb(name: string): Promise<void>
  listInstalledMcpb(): Promise<McpbInstalledEntry[]>
  revealMcpb(name: string): Promise<void>

  // Hooks config
  listHooks(projectPath: string): Promise<HookConfig[]>
  saveHook(projectPath: string, payload: HookSavePayload, replaceId?: string): Promise<void>
  deleteHook(projectPath: string, id: string): Promise<void>

  // Unified AI provider platform (registry + credentials + bindings)
  listPlatforms(): Promise<Platform[]>
  createCustomPlatform(def: Platform): Promise<Platform>
  updateCustomPlatform(def: Platform): Promise<Platform>
  deleteCustomPlatform(id: string): Promise<boolean>
  listCredentials(): Promise<Credential[]>
  createCredential(input: { platformId: string; planId: string; name: string; secret?: string; secretEnv?: string; baseUrl?: string; overrides?: Record<string, EndpointOverride>; endpoints?: ServiceEndpoint[]; notes?: string }): Promise<Credential>
  updateCredential(id: string, patch: { name?: string; secret?: string; secretEnv?: string; baseUrl?: string; overrides?: Record<string, EndpointOverride>; endpoints?: ServiceEndpoint[] | null; notes?: string; sortOrder?: number }): Promise<Credential | undefined>
  deleteCredential(id: string): Promise<boolean>
  listBindings(): Promise<ConsumerBinding[]>
  setBinding(binding: ConsumerBinding): Promise<void>
  clearBinding(consumer: ConsumerId): Promise<void>
  testProviderEndpoint(data: { apiKey: string; credentialId?: string; connectionId?: string; baseUrl: string; endpoints: ServiceEndpoint[] }): Promise<ProviderEndpointTestResponse>
  discoverProviderModels(data: { apiKey: string; credentialId?: string; connectionId?: string; baseUrl: string }): Promise<DiscoverModelsResult>
  listAcpAgents(): Promise<import('@superone/shared/agent-types').AcpResources>
  grokAuth(request: import('@superone/shared/grok-auth').GrokAuthRequest): Promise<import('@superone/shared/grok-auth').GrokAuthState>
  antigravityAuth(request: import('@superone/shared/antigravity-auth').AntigravityAuthRequest): Promise<import('@superone/shared/antigravity-auth').AntigravityAccountsSnapshot>
  refreshAcpModels(agentId?: string, opts?: { force?: boolean; apiProviderId?: string | null }): Promise<import('@superone/shared/agent-types').AcpResources>

  // File operations
  moveFile(folderPath: string, srcRelPath: string, destDirRelPath: string): Promise<FileOpResult>
  copyFilesIn(folderPath: string, destDirRelPath: string, absolutePaths: string[]): Promise<FileOpResult>
  moveFilesIn(folderPath: string, destDirRelPath: string, absolutePaths: string[]): Promise<FileOpResult>
  deleteFile(folderPath: string, relPath: string): Promise<FileOpResult>
  renameFile(folderPath: string, relPath: string, newName: string): Promise<FileOpResult>
  /** Create an empty file or directory under `parentRelPath` ('' = project root); refuses to overwrite. */
  createEntry(folderPath: string, parentRelPath: string, name: string, kind: FileEntryKind): Promise<FileOpResult>
  saveFile(folderPath: string, filePath: string, content: string): Promise<FileOpResult>
  /** Write an Office package. Refuses a remote project and a non-Office path. */
  saveFileBytes(folderPath: string, filePath: string, bytes: Uint8Array): Promise<FileOpResult>
  readFileAsDataUri(absPath: string): Promise<{ ok: true; dataUri: string } | { ok: false; error: string }>
  stageAttachmentOriginal(request: StageAttachmentOriginalRequest): Promise<{ path: string; nodePath?: string }>
  attachmentOriginalStatus(paths: string[]): Promise<Record<string, AttachmentOriginalStatus>>
  retryAttachmentOriginal(path: string): Promise<void>
  /** Copy a dropped file into a remote session's sync zone; it uploads to the node in the background. */
  stageRemoteFile(request: StageRemoteFileRequest): Promise<StagedRemoteFile>
  getMediaProviders(): Promise<MediaProviderStatus[]>
  speakText(request: SpeechSpeakRequest): Promise<SpeechSpeakResult>
  onSpeechClip(listener: (clip: SpeechSpeakClip) => void): () => void
  cancelSpeech(): Promise<void>
  hasSavedSpeech(messageId: string): Promise<boolean>
  readSavedSpeech(messageId: string): Promise<SpeechSavedResult>
  onSpeechCacheCleared(listener: (messageIds: string[]) => void): () => void
  listSpeechVoices(): Promise<SpeechVoiceCatalogResult>
  previewSpeechVoice(voiceId: string): Promise<SpeechVoicePreviewResult>
  getModelCatalog(): Promise<ModelCatalog>
  refreshModelCatalog(): Promise<ModelCatalog>
  resolveWorkflowAgentTranscripts(params: { agentIds: string[]; logPath?: string }): Promise<Record<string, { agentId: string; jsonlPath: string; prompt?: string; toolCount: number; tokens?: number; resultText?: string; transcriptAvailable: true }>>
  readWorkflowOutput(filePath: string): Promise<{ summary?: string; agentCount?: number; logs: string[]; result?: unknown } | null>
  /** Project + user `.grok/workflows/*.rhai` with parsed supported args. */
  discoverGrokWorkflows(projectPath?: string | null): Promise<Array<{
    name: string
    description: string
    whenToUse?: string
    source: 'project' | 'user'
    path: string
    args: Array<{ name: string; description?: string; required?: boolean }>
    exampleJson?: string
  }>>
  saveFileAs(
    sourcePath: string,
    defaultName: string,
    defaultDir?: string,
  ): Promise<{ ok: true; savedPath: string } | { ok: false; canceled?: boolean; error?: string }>
  getVideoFrameInfo(
    filePath: string,
    currentTime: number,
  ): Promise<{ frameNumber: number; totalFrames: number | null; fps: number | null } | null>
  showInFolder(folderPath: string, relPath: string): Promise<void>
  /** Save a remote tree entry into Downloads and reveal it. */
  downloadRemoteEntry(folderPath: string, relPath: string): Promise<FileOpResult>
  /** Local copies of remote tree rows (`remote:` keys), for a drop target that needs real files; readable over `local-file://`. */
  fetchRemoteEntries(keys: string[]): Promise<Array<{ path: string; size: number; isDirectory: boolean }>>
  /** Loopback URL prefix that serves remote tree rows to `DownloadURL` drag-out; append `?key=`. */
  remoteDragDownloadBase(): Promise<string>
  showContextMenu(items: NativeContextMenuItemSpec[]): Promise<string | null>
  openExternalLink(url: string): Promise<void>
  /** Install links for the phone apps that pair with this desktop's variant. */
  getMobileAppDownloads(): Promise<MobileAppDownloads>
  clipboardRead(): Promise<string>
  clipboardWrite(text: string): Promise<void>
  clipboardWriteImage(absPath: string): Promise<{ ok: true } | { ok: false; error: string }>
  fetchBrowserImage(
    url: string,
    partition?: string,
  ): Promise<{ ok: true; base64: string; mimeType: string } | { ok: false; error: string }>
  saveBrowserImage(
    base64: string,
    mimeType: string,
    suggestedName: string,
    defaultDir?: string,
  ): Promise<{ ok: true; savedPath: string } | { ok: false; canceled?: boolean; error?: string }>
  copyBrowserImageAt(
    webContentsId: number,
    x: number,
    y: number,
  ): Promise<{ ok: true } | { ok: false; error: string }>
  writeImageFile(
    absPath: string,
    base64: string,
  ): Promise<{ ok: true; savedPath: string } | { ok: false; error: string }>
  recognizeImageText(
    base64: string,
    minConfidence?: number,
  ): Promise<
    | { ok: true; texts: Array<{ text: string; confidence: number; x: number; y: number; width: number; height: number }> }
    | { ok: false; error: string }
  >
  revealFile(absPath: string): Promise<void>
  getPathForFile(file: File): string
  startDrag(paths: string[], iconOpts?: { png: ArrayBuffer; scaleFactor?: number }): void
  pathStat(path: string): Promise<{ isFile: boolean; isDirectory: boolean } | null>

  // File watcher
  startFileWatch(folderPath: string): Promise<void>
  stopFileWatch(): Promise<void>
  startGitHeadWatch(folderPath: string): Promise<void>
  stopGitHeadWatch(): Promise<void>
  onFileChangeEvent(callback: (event: { folderPath: string }) => void): () => void
  onGitHeadChange(callback: (event: { folderPath: string }) => void): () => void
  onCodexSkillsChanged(callback: (event: { projectPath: string }) => void): () => void
  onSessionChanged(callback: (projectPath?: string) => void): () => void

  // Bash output watcher
  watchBashOutput(toolUseId: string, filePath: string, tailLines?: number): Promise<void>
  unwatchBashOutput(toolUseId: string): Promise<void>
  readBashOutputMore(toolUseId: string, tailLines: number): Promise<string>
  readBashOutputFile(filePath: string, tailLines: number): Promise<string>
  readSubagentTranscript(outputFile: string, dir?: string): Promise<Array<{ type: string; message: { content: Array<{ type: string; name?: string; input?: Record<string, unknown>; text?: string }> } }> | null>
  onBashOutputEvent(callback: (event: BashOutputEvent) => void): () => void

  // Settings
  getProjectPreferences(projectPath: string): Promise<ClaudePreferences>
  saveProjectPreferences(projectPath: string, preferences: Partial<ClaudePreferences>): Promise<ClaudePreferences>
  setFastMode(enabled: boolean): Promise<void>
  getAppSettings(): Promise<AppSettings>
  saveAppSettings(patch: AppSettingsPatch): Promise<AppSettings>
  onWindowClosePrompt(callback: (request: WindowClosePromptRequest) => void): () => void
  respondWindowClosePrompt(response: WindowClosePromptResponse): Promise<void>
  /** Node surface controller desktops run tasks through; it runs while one is paired. */
  getNodeHostStatus(): Promise<NodeHostStatus>
  /** Roster, grants, and dictation choices. Empty while experimental mesh is off. */
  refreshMeshDevices(memberKey?: string): Promise<import('@superone/shared/mesh/devices-view').MeshRefreshResult[]>
  getMeshDevicesView(): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  /** Create a personal mesh, next to the ones this device is in, and show it. */
  createMesh(name?: string): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  /** Show another mesh; every mesh stays online. */
  selectMesh(meshId: string): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  /** Personal mesh: whether a device controls the workers. */
  setMeshMemberController(memberFingerprint: string, controller: boolean): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  /** Personal mesh: whether the controllers may use this device. */
  setMeshWorker(worker: boolean): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  /** The controller role of the device that joins by the open invitation. */
  setMeshAdmitController(controller: boolean): Promise<void>
  /** Leave the active mesh alone, or with the members this desktop carried in. */
  leaveMesh(mode?: import('@superone/shared/mesh/devices-view').MeshLeaveMode): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  previewMeshLeave(): Promise<import('@superone/shared/mesh/devices-view').MeshLeavePreview>
  /** Owner only: make a member an admin with the roster key it offered, or a plain member again. */
  setMeshMemberAdmin(memberFingerprint: string, admin: boolean): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  setMeshGrants(input: { memberFingerprint: string; originMember?: string; grants: Array<{ capability: string; scope?: Record<string, unknown> | null }> }): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  getMeshRemoteGrants(memberFingerprint: string): Promise<import('@superone/shared/mesh/devices-view').MeshRemoteGrants>
  setMeshRemoteGrants(input: { memberFingerprint: string; grants: Array<{ capability: string; scope?: Record<string, unknown> | null }> }): Promise<import('@superone/shared/mesh/devices-view').MeshRemoteGrants>
  removeMeshMember(memberFingerprint: string): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  setMeshMemberSuspended(memberFingerprint: string, suspended: boolean): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  setMeshDisabledCapabilities(disabled: string[]): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  /** Local limit: capabilities this device blocks for one member, `access` included. */
  setMeshMemberBlocks(memberFingerprint: string, blocked: string[]): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  /** Return to a mesh this device left. A managed mesh takes the place of the active managed one, which is archived. */
  switchMeshProfile(meshId: string): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  forgetMeshProfile(meshId: string): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  startMeshAdmit(kind?: 'phone' | 'desktop'): Promise<import('@superone/shared/mesh/devices-view').MeshAdmitSession>
  cancelMeshAdmit(): Promise<void>
  onMeshAdmitEvent(callback: (event: import('@superone/shared/mesh/devices-view').MeshAdmitEvent) => void): () => void
  joinMesh(input: import('@superone/shared/mesh/devices-view').MeshJoinInput): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  /** Add SSH Host: run `superone mesh join` on a node added over SSH; resolves once it is admitted. */
  joinSshNodeToMesh(connectionId: string, roles?: import('@superone/shared/mesh/devices-view').MeshRoles): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  handoverMesh(toFingerprint: string): Promise<import('@superone/shared/mesh/devices-view').MeshDevicesSnapshot>
  listNodeHostControllers(): Promise<NodeHostController[]>
  removeNodeHostController(id: string): Promise<void>
  /** Keep a paired desktop out (or let it back in) without unpairing it. */
  setNodeHostControllerEnabled(id: string, enabled: boolean): Promise<void>
  /** Take a session another desktop started here back; that desktop watches until it reconnects. */
  releaseNodeHostSession(sessionId: string): Promise<void>
  /** The controller list or host status changed. */
  onNodeHostChanged(callback: () => void): () => void
  /** Show a controller QR for a phone paired with the controller; resolves to the QR text. */
  startControllerPairing(): Promise<string>
  /** The code the phone shows; rejects when it does not match. */
  confirmControllerPairing(code: string): Promise<void>
  cancelControllerPairing(): Promise<void>
  onControllerPairingEvent(callback: (event: ControllerPairingEvent) => void): () => void
  /** Development builds only. */
  devMintNodePairingCode(): Promise<string>
  /** OS Downloads folder — the effective target when `browserDownloadDir` is unset. */
  getDefaultDownloadDir(): Promise<string>
  /** Doubao speech key status, speaker, and which voice frontend the composer uses. Never returns the key. */
  getDoubaoVoiceSettings(): Promise<import('@superone/shared/desktop-voice-route').DesktopVoiceSettings>
  setDoubaoVoiceSettings(patch: { preference?: import('@superone/shared/desktop-voice-route').DesktopVoicePreference; speaker?: string; geminiVoice?: string; apiKey?: string; geminiApiKey?: string }): Promise<import('@superone/shared/desktop-voice-route').DesktopVoiceSettings>
  getSyncZoneUsage(): Promise<SyncZoneUsage>
  reclaimSyncZone(): Promise<SyncZoneReclaimResult>
  retrySyncZoneHandoffs(): Promise<{ retried: number }>
  getStorageInventory(): Promise<import('@superone/shared/desktop-storage').StorageInventory>
  applyStorageAction(action: import('@superone/shared/desktop-storage').StorageApplyAction, harnessId?: string): Promise<import('@superone/shared/desktop-storage').StorageActionResult>
  getStorageWorktrees(): Promise<import('@superone/shared/desktop-storage').StorageWorktree[]>
  removeStorageWorktrees(paths: string[]): Promise<import('@superone/shared/desktop-storage').StorageWorktreeRemoval>
  cancelStorageScan?(scope?: 'inventory' | 'worktrees' | 'all'): Promise<void>
  getStorageArchivedProjects(): Promise<import('@superone/shared/desktop-storage').StorageArchivedProject[]>
  purgeStorageArchivedProjects(projectIds?: string[]): Promise<{ purgedCount: number }>
  listLspServers(): Promise<import('@superone/shared/desktop-lsp').LspServerInfo[]>
  fetchLspRegistry(forceRefresh?: boolean): Promise<import('@superone/shared/desktop-lsp').LspServerInfo[]>
  fetchLspGithubStars(repos: string[], forceRefresh?: boolean): Promise<{ hasGh: boolean; stars: Record<string, number> }>
  detectProjectLspLanguages(workspaceRoot: string): Promise<import('@superone/shared/desktop-lsp').LspProjectDetection>
  installLspServer(serverId: string): Promise<import('@superone/shared/desktop-lsp').LspServerInfo>
  uninstallLspServer(serverId: string): Promise<import('@superone/shared/desktop-lsp').LspServerInfo>
  stopLspWorkspace(serverId: string, workspaceRoot: string): Promise<void>
  sendLspMessage(serverId: string, workspaceRoot: string, message: string): Promise<void>
  onLspMessage(callback: (payload: import('@superone/shared/desktop-lsp').LspMessageEvent) => void): () => void
  onLspStatusChange(callback: (payload: { serverId: string }) => void): () => void
  getInstallId(): Promise<string>
  /**
   * false — status only.
   * true | 'guided' — two-step onboarding float (first enable).
   * 'accessibility' | 'screenRecording' — single-permission float.
   */
  openComputerUsePermissions(
    request?: boolean | 'guided' | 'accessibility' | 'screenRecording',
  ): Promise<{
    requested: boolean
    accessibility?: string
    screenRecording?: string
    helperName?: string
    helperBundleId?: string
    helperPath?: string
    screenRecordingNeedsRelaunch?: boolean
    reason?: string
    error?: string
  }>
  /** Restart helper once and re-read TCC / runtime permission status. */
  recheckComputerUsePermissions(): Promise<{
    requested: boolean
    accessibility?: string
    screenRecording?: string
    helperName?: string
    helperBundleId?: string
    helperPath?: string
    screenRecordingNeedsRelaunch?: boolean
    reason?: string
    error?: string
  }>
  closeComputerUsePermissionFloat(): Promise<void>
  resizeComputerUsePermissionFloat(width: number, height: number): Promise<void>
  continueComputerUsePermissionStep(): Promise<void>
  onComputerUsePermissionStatus(
    callback: (status: {
      accessibility?: string
      screenRecording?: string
      helperName?: string
      helperBundleId?: string
      helperPath?: string
      screenRecordingNeedsRelaunch?: boolean
      pane?: 'accessibility' | 'screenRecording'
      flow?: 'guided' | 'single'
    }) => void,
  ): () => void
  listComputerUseRunningApps(): Promise<
    Array<{ app: string; bundleId: string; pid: number; frontmost: boolean }>
  >
  listComputerUseDisplays(): Promise<ComputerUseDisplayInfo[]>
  onComputerUseDisplaysChanged(callback: () => void): () => void
  /** Computer Use target metadata for the session-owned picture-in-picture. */
  getComputerUseViewfinderTarget(sessionId: string): Promise<ComputerUseViewfinderClaim | null>
  onComputerUseViewfinderClaim(
    callback: (claim: ComputerUseViewfinderClaim) => void,
  ): () => void
  /** Compressed frames from the native ScreenCaptureKit stream. */
  onComputerUseViewfinderFrame(
    callback: (frame: ComputerUseViewfinderFrame) => void,
  ): () => void
  /** Focus the exact native window currently shown for this session. */
  focusComputerUseViewfinder(sessionId: string): Promise<boolean>
  /** Stop native capture; a window id marks an explicit dismissal until the target changes. */
  hideComputerUseViewfinder(sessionId: string, dismissedWindowId?: number): Promise<boolean>
  /** Resume native capture for the current Computer Use preview target. */
  restoreComputerUseViewfinder(sessionId: string): Promise<boolean>
  /** Match native capture pixels to the visible Computer Use preview size. */
  resizeComputerUseViewfinder(
    sessionId: string,
    windowId: number,
    width: number,
    height: number,
  ): Promise<boolean>
  /** Best-effort PNG data URI for a macOS app bundle id; null when lookup fails. */
  listComputerUseInstalledApps(): Promise<
    Array<{ app: string; bundleId: string; aliases: string[] }>
  >
  grantComputerUseSessionApps(
    sessionId: string,
    apps: Array<{ app: string; bundleId: string }>,
  ): Promise<boolean>
  resolveComputerUseAppIcon(bundleId: string): Promise<string | null>
  recordBrowserHistory(url: string, title: string, titleOnly?: boolean): Promise<void>
  suggestBrowserHistory(query: string, limit?: number): Promise<BrowserHistoryEntry[]>
  deleteBrowserHistory(url: string | null): Promise<void>
  browserCertProceed(url: string): Promise<void>
  clearBrowserProfileData(profileId: string, removeDirectory?: boolean): Promise<void>
  /**
   * Prepare a profile's browser session. With `loopbackConnectionId`, resolves
   * once the session routes loopback hosts to that node; await it before
   * mounting a webview on that partition.
   */
  ensureBrowserProfileSession(profileId: string, loopbackConnectionId?: string | null): Promise<void>
  onBrowserCertError(callback: (payload: BrowserCertError) => void): () => void
  onBrowserAudioState(callback: (payload: BrowserAudioState) => void): () => void
  onBrowserOpenTab(callback: (payload: BrowserOpenTabRequest) => void): () => void
  browserDownloadList(): Promise<BrowserDownloadItem[]>
  browserDownloadCancel(id: string): Promise<boolean>
  browserDownloadOpen(path: string): Promise<string>
  browserDownloadShowInFolder(path: string): Promise<void>
  browserDownloadClear(id?: string): Promise<BrowserDownloadItem[]>
  onBrowserDownloadState(callback: (payload: BrowserDownloadItem) => void): () => void
  pickAppIconFile(): Promise<string | null>
  setAppIcon(pngDataUri: string): Promise<AppSettings>
  resetAppIcon(): Promise<AppSettings>
  getChromeBridgeStatus(): Promise<{ connected: boolean; browsers: string[]; extensionDir: string }>
  revealChromeExtension(): Promise<void>
  listChromeExtensionBrowsers(): Promise<string[]>
  openChromeExtensionPage(browserId: string): Promise<{ opened: boolean; url: string }>
  onChromeBridgeStatus(callback: (status: { connected: boolean; browsers: string[]; extensionDir: string }) => void): () => void
  onAppSettingsChange(callback: (settings: AppSettings) => void): () => void
  getSystemLocale(): Promise<string>
  onLocaleChanged(callback: (locale: Locale) => void): () => void

  // Logging
  getLogPath(): Promise<string>

  // Usage statistics
  queryUsage(range?: { from?: string; to?: string }): Promise<{
    rows: Array<{
      day: string
      harness: 'claude' | 'codex' | 'grok' | 'antigravity' | 'cursor' | 'opencode'
      model: string
      input_tokens: number
      output_tokens: number
      cache_read_tokens: number
      cache_creation_tokens: number
    }>
  }>
  queryUsageCounts(range?: { from?: string; to?: string; harness?: 'claude' | 'codex' | 'grok' | 'antigravity' | 'cursor' | 'opencode' }): Promise<{
    sessions: number
    messages: number
  }>
  queryHarnessSessionRanks(days?: number): Promise<import('@superone/shared/agent-types').HarnessSessionRank[]>
  getUsageBackfillStatus(): Promise<'done' | 'pending'>
  onUsageBackfillDone(callback: (summary: { scanned: number; claudeRecorded: number; codexRecorded: number; grokRecorded: number; durationMs: number }) => void): () => void

  onContentZoom(callback: (action: 'in' | 'out' | 'reset') => void): () => void

  /** Main → renderer: a notification was clicked; open this session. */
  onNotificationActivate(callback: (payload: { sessionId: string; projectPath?: string }) => void): () => void
  onCloseTabShortcut(callback: () => void): () => void

  onBrowserAnnotateShortcut(callback: (webContentsId: number) => void): () => void

  onBrowserBookmarkShortcut(callback: (webContentsId: number) => void): () => void

  onBrowserNewTabShortcut(callback: () => void): () => void
  onGlobalSearchShortcut(callback: () => void): () => void

  closeWindow(): void

  // Window state
  /** Windows only — tint the native caption-button overlay to match the title strip. */
  setWindowChromeColors(colors: { backgroundColor: string; symbolColor: string }): void
  openSessionWindow(projectPath: string, sessionId: string, title?: string, position?: { x: number; y: number }): Promise<void>
  /**
   * Fold *this* window down into a mini session window (reversible). `steps` is the
   * choreography measured from the live shell — main plays the window edges over it.
   */
  convertWindowToMini(projectPath: string, sessionId: string, title?: string, steps?: WindowFoldStep[]): Promise<void>
  /** Grow a converted mini window back into the full app; no-op elsewhere. */
  restoreWindowFromMini(): Promise<void>
  /** Current converted-mini state of this window — main is authoritative across reloads. */
  getWindowMiniMode(): Promise<WindowMiniMode | null>
  onWindowMiniModeChanged(callback: (mode: WindowMiniMode | null) => void): () => void
  startDragPreview(title: string): Promise<void>
  endDragPreview(): Promise<void>
  onDragPreviewUpdate(callback: (data: { title: string; dark: boolean }) => void): () => void
  onDragPreviewZone(callback: (zone: 'inside' | 'outside') => void): () => void
  setWindowAlwaysOnTop(value: boolean): Promise<boolean>
  getTheme(): Promise<{ mode: ThemeMode; dark: boolean }>
  setTheme(mode: ThemeMode): Promise<void>
  onThemeChange(callback: (state: { mode: ThemeMode; dark: boolean }) => void): () => void

  // Git
  getGitBranch(folderPath: string): Promise<string | null>
  getGitInfo(folderPath: string, options?: GitInfoOptions): Promise<GitInfoResult>
  getGitIsRepo(folderPath: string): Promise<boolean>
  gitInit(folderPath: string): Promise<GitResult>
  getGitBranches(folderPath: string): Promise<{ local: string[]; error?: string }>
  switchGitBranch(folderPath: string, branch: string): Promise<GitResult>
  createBranch(folderPath: string, branch: string): Promise<GitResult>
  worktreeExists(worktreePath: string, projectPath: string): Promise<boolean>
  getWorktreeInfo(folderPath: string): Promise<WorktreeInfo | null>
  getCheckedOutBranches(folderPath: string): Promise<string[]>
  activateWorktree(folderPath: string, request: WorktreeActivateRequest | null): Promise<{ ok: true; path: string } | { ok: false; error: string }>
  switchToExistingWorktree(folderPath: string, wtPath: string, gitBranch: string | null): Promise<{ ok: true } | { ok: false; error: string }>
  handoffToLocal(worktreePath: string, folderPath?: string): Promise<WorktreeHandoffResult>
  getHandoffPreview(worktreePath: string, folderPath?: string): Promise<GitDirtyStatus | null>
  /** Git remotes of a local repository and whether `gh` can read its pull requests. */
  getCheckoutSources(folderPath: string): Promise<CheckoutSourcesInfo>
  /** Branches on a checkout source, each classified against the local branch it would land on. */
  listCheckoutSourceBranches(folderPath: string, source: CheckoutSource, options?: { fetch?: boolean }): Promise<CheckoutSourceBranchesResult>
  /** Local branches checked out from a source (or behind their upstream), keyed by branch name. */
  getLocalBranchSources(folderPath: string): Promise<Record<string, LocalBranchSource>>
  /** Create or move a local branch from a checkout source; does not switch the checkout. */
  checkoutFromSource(request: CheckoutFromSourceRequest): Promise<BranchImportResult>
  /** Stop a running `checkoutFromSource` between transfer chunks; it resolves `cancelled`. */
  cancelCheckout(operationId: string): Promise<void>
  onCheckoutProgress(callback: (progress: CheckoutProgress) => void): () => void
  assignBranch(folderPath: string, worktreePath: string, name: string): Promise<WorktreeAssignResult>

  getGitStatusFiles(folderPath: string): Promise<GitStatusFile[]>
  getGitLog(folderPath: string, query?: string): Promise<GitLogEntry[]>
  /** `@git` popup rows for a local folder / worktree or a remote project key. */
  listGitMentionRefs(folderPath: string, kind: GitMentionRefKind, query?: string): Promise<GitMentionRefsResult>
  listGitMentionRefsBatch?(
    folderPath: string,
    kinds: readonly GitMentionRefKind[],
    query?: string,
    perKindLimit?: number,
  ): Promise<GitMentionRefsResult>
  /**
   * What `@git` / `@gh` may offer for this folder (repo present, gh reachable).
   * `refresh` drops the remembered answer and probes again.
   */
  getGitMentionCapabilities(folderPath: string, refresh?: boolean): Promise<GitMentionCapabilities>
  getGitHubRefStates(
    folderPath: string,
    repoIdentity: string | null | undefined,
    refs: ReadonlyArray<{ kind: GitHubRefKind; number: string }>,
  ): Promise<Record<string, GitHubItemState>>
  getGitDiffFile(folderPath: string, filePath: string, staged: boolean): Promise<GitFileDiff>
  getReviewPatch(detail: ReviewDetail, offset: number): Promise<ReviewPatchPage>
  getReviewSession(sessionId: string, folderPath: string, fallbackMessages?: ChatMessage[], selection?: ReviewSelection): Promise<ReviewSessionData>
  getReviewWorkspace(folderPath: string, filter?: ReviewWorkspaceFilter): Promise<ReviewWorkspaceData>
  getReviewFileContents(folderPath: string, filePath: string, diskOnly?: boolean): Promise<ReviewFileContentsPair>
  /** The project of a local session, or null when there is no such session. */
  getSessionProject(sessionId: string): Promise<string | null>
  readProjectFile(folderPath: string, filePath: string): Promise<GitFileContent>
  /** Re-run the files-previewer verdict for one file — retry after `missing` without reading bytes. */
  statPreviewFile(root: string, filePath: string): Promise<PreviewerFile>
  composeUsdzPreview(bytes: Uint8Array, selections: Record<string, string>): Promise<{
    archive: Uint8Array
    variants: Array<{ name: string; options: string[]; selected: string }>
  }>
  /** Simulator models (`DeviceDescriptor.model`) with a 3D body on this machine. */
  listDeviceModels(): Promise<string[]>
  /** The composed 3D body for one simulator model, in `color` where it offers it; null when it has none. */
  loadDeviceModel(model: string, color?: string): Promise<LoadedDeviceModel | null>
  setUnsavedEditorBuffer(filePath: string, content: string | null): Promise<void>
  getFileTree(folderPath: string): Promise<FileTreeEntry[]>
  listDir(folderPath: string, dirRelPath: string): Promise<FileTreeEntry[]>

  // Session history

  /** Composer drafts other windows published this run, keyed by session id. */
  getComposerDrafts(): Promise<Record<string, Record<string, unknown>>>
  publishComposerDraft(sessionId: string, patch: Record<string, unknown>): void
  onComposerDraftChanged(callback: (sessionId: string, patch: Record<string, unknown>) => void): () => void

  trace(source: string, type: string, data: unknown, tag?: string): void

  submitToolIntercept(callId: string, userInput: Record<string, unknown>): Promise<void>
  cancelToolIntercept(callId: string, reason?: string): Promise<void>
  onToolInterceptOpen(callback: (req: MiniAppToolInterceptOpenRequest) => void): () => void
  onToolInterceptClear(callback: (projectDir: string, callIds: string[]) => void): () => void

  // Remote control
  getRelayStatus(): Promise<boolean>
  getLanStatus(): Promise<boolean>
  getHostname(): Promise<string>
  getRemoteConfig(): Promise<RemoteDeviceConfig | null>
  saveRemoteConfig(config: RemoteDeviceConfig): Promise<void>
  onRecentFoldersChanged(callback: (folders: unknown[]) => void): () => void
  onClientRegistered(callback: (info: { deviceName: string }) => void): () => void
  listPairedDevices(): Promise<import('@superone/shared/agent-types').PairedDevice[]>
  removePairedDevice(id: string): Promise<void>
  /** Keep a paired phone out (or let it back in) without unpairing it. */
  setPairedDeviceEnabled(id: string, enabled: boolean): Promise<void>
  onDeviceStatusChanged(callback: (device: import('@superone/shared/agent-types').RemoteDeviceStatus) => void): () => void
  onUploadProgress(callback: (progress: import('@superone/shared/agent-types').MobileUploadProgress) => void): () => void
  startPairing(): Promise<{ channelId: string; tempKeyHex: string; relayUrl: string }>
  confirmPairing(code: string, deviceName?: string): Promise<void>
  cancelPairing(): Promise<void>
  onPairingCodeReceived(callback: (info: { code: string; deviceName: string }) => void): () => void
  onPairingExpired(callback: () => void): () => void
  onPairingAlreadyPaired(callback: (info: { deviceName: string }) => void): () => void
  onRelayStatusChanged(callback: (connected: boolean) => void): () => void
  onLanStatusChanged(callback: (active: boolean) => void): () => void

  widgetIframeReady(widgetId: string): Promise<void>
  saveWidgetTemplate(projectPath: string | null, input: import('@superone/shared/agent-types').SaveWidgetTemplateRequest): Promise<import('@superone/shared/agent-types').SavedWidgetTemplate>

  // Automations
  listAutomations(projectPath: string): Promise<Automation[]>
  listAllAutomations(): Promise<Automation[]>
  createAutomation(projectPath: string, data: CreateAutomationRequest): Promise<Automation>
  updateAutomation(id: string, data: UpdateAutomationRequest): Promise<Automation | undefined>
  deleteAutomation(id: string): Promise<boolean>
  runAutomationNow(id: string): Promise<void>
  listWebhooks(): Promise<import('@superone/shared/agent-types').Webhook[]>
  getWebhook(id: string): Promise<import('@superone/shared/agent-types').WebhookDetail | null>
  createWebhook(data: import('@superone/shared/agent-types').CreateWebhookRequest): Promise<import('@superone/shared/agent-types').Webhook>
  updateWebhook(id: string, data: import('@superone/shared/agent-types').UpdateWebhookRequest): Promise<import('@superone/shared/agent-types').Webhook | undefined>
  deleteWebhook(id: string): Promise<boolean>
  setWebhookSecret(webhookId: string, name: string, value?: string, generate?: boolean): Promise<{ ok: boolean; name: string; value: string }>
  deleteWebhookSecret(webhookId: string, name: string): Promise<boolean>
  listWebhookDeliveries(webhookId: string, opts?: { limit?: number; cursor?: string }): Promise<import('@superone/shared/agent-types').WebhookDeliveriesPage>
  testWebhook(input: import('@superone/shared/agent-types').WebhookTestRequest): Promise<import('@superone/shared/agent-types').WebhookTestResult>
  onWebhooksChanged(callback: (event: { webhookId?: string }) => void): () => void
  onAutomationEvent(callback: (event: { automationId: string; status: AutomationRunStatus; sessionId?: string; error?: string; projectPath?: string }) => void): () => void
  /** List mutation (create/update/delete). projectPath scopes which sidebars should re-list. */
  onAutomationsChanged(callback: (event: { projectPath?: string }) => void): () => void
}

interface MiniAppAPI {
  list(projectDir?: string): Promise<Array<MiniAppEntry & { originHost?: string }>>
  open(appId: string, projectDir: string, sessionId: string): Promise<void>
  close(appId: string, projectDir: string, sessionId: string): Promise<void>
  authorize(appIds: string[], projectDir: string, sessionId: string): Promise<string[]>
  unauthorize(appIds: string[], projectDir: string, sessionId: string): Promise<void>
  startDrag(projectDir: string, appId: string, paths: string[], iconOpts?: { png: ArrayBuffer; scaleFactor?: number }): void
  showItemInFolder(projectDir: string, appId: string, path: string): void
  getPreloadPath(): Promise<string>
  hostPostMessage(projectDir: string, appId: string, payload: unknown): void
  onHostMessage(callback: (event: { appId: string; projectDir: string; payload: unknown }) => void): () => void
  onHostLog(callback: (event: MiniAppHostLogEvent) => void): () => void
  /** The dev server a development app is hot-reloading from, or null when it serves its build. */
  devServer(appId: string): Promise<string | null>
  onHostAction(handler: (request: { requestId: string; appId: string; projectDir: string; action: string; args: Record<string, unknown> }) => void): () => void
  hostActionResult(requestId: string, result?: unknown, error?: string): void
  notifyContextConsumed(appIds: string[]): void
  hostList(): Promise<MiniAppHostInfo[]>
  hostStop(projectDir: string, appId: string): Promise<void>
  onHostState(callback: (plugins: MiniAppHostInfo[]) => void): () => void
  detectDev(projectDir: string): Promise<MiniAppEntry[]>
  onDevAppReady(callback: (projectDir: string, appId: string) => void): () => void
  preview(s1appPath: string): Promise<MiniAppPreviewResult>
  confirmInstall(tempDir: string, projectDir?: string, preapprovedTools?: string[]): Promise<MiniAppInstallResult>
  cancelInstall(tempDir: string): Promise<void>
  uninstall(appId: string, installDir?: string): Promise<void>
  pack(appDir: string, outputDir: string): Promise<MiniAppPackResult>
  getInstallMeta(appId: string): Promise<MiniAppInstallMeta | null>
  getPreapproved(appId: string): Promise<string[]>
  setPreapproved(appId: string, tools: string[]): Promise<void>
  devRegistry: {
    list(): Promise<DevRegistryView[]>
    add(): Promise<DevRegistryEntry | null>
    remove(appId: string, cascade?: boolean): Promise<void>
    install(appId: string, scope: 'user' | 'project', projectDir?: string, force?: boolean): Promise<{ installDir: string }>
    uninstall(appId: string, scope: 'user' | 'project', projectDir?: string): Promise<void>
    setEnabled(appId: string, scope: 'user' | 'project', enabled: boolean, projectDir?: string): Promise<void>
    revealSource(appId: string): Promise<void>
  }
  registerOrigin(input: { environmentId: string; projectId: string | null; appId: string; isDev?: boolean; devServerPort?: number }): Promise<{ originHost: string; partition: string }>
  envList(environmentId: string | undefined, projectId: string | null): Promise<Array<MiniAppEntry & { isDev: boolean; devServerPort?: number; originHost?: string }>>
  envOpen(input: { environmentId?: string; projectId: string | null; appId: string; clientId: string; sessionId?: string }): Promise<{ host: unknown; entry: MiniAppEntry & { isDev: boolean; devServerPort?: number }; originHost: string; partition: string }>
  envClose(input: { environmentId?: string; projectId: string | null; appId: string; clientId: string; sessionId?: string }): Promise<void>
  envRpc(input: { environmentId?: string; projectId: string | null; appId: string; clientId: string; sessionId?: string; invocationId: string; method: string; params?: unknown }): Promise<unknown>
  envRpcCancel(input: { environmentId?: string; projectId: string | null; appId: string; invocationId: string }): Promise<void>
  envHostList(environmentId?: string): Promise<MiniAppHostInfo[]>
  envHostStop(input: { environmentId?: string; projectId: string | null; appId: string }): Promise<void>
  envHostRestart(input: { environmentId?: string; projectId: string | null; appId: string }): Promise<MiniAppHostInfo>
  envDevServer(input: { environmentId?: string; projectId: string | null; appId: string }): Promise<{ running: boolean; port?: number; origin?: string }>
  envInterceptSubmit(input: { environmentId?: string; sessionId: string; callId: string; userInput: Record<string, unknown> }): Promise<void>
  envInterceptCancel(input: { environmentId?: string; sessionId: string; callId: string; reason?: string }): Promise<void>
  envUploadPreview(input: { environmentId?: string; s1appPath: string }): Promise<MiniAppPreviewResult>
  downloadFile(input: { environmentId?: string; projectId: string | null; appId: string; path: string; suggestedName?: string }): Promise<{ savedPath: string | null; cancelled: boolean }>
  remoteDragUrl(input: { environmentId: string; projectId: string | null; appId: string; path: string }): Promise<{ downloadUrl: string; fileName: string; contentType: string }>
  onEnvEvent(callback: (payload: { environmentId: string; projectId: string | null; appId: string; event: { type: 'miniapp_event'; event: string; payload?: unknown; targetClientId?: string } }) => void): () => void
  onRemoteUiAction(callback: (payload: { toolName: 'miniapp_open' | 'miniapp_dev_preview' | 'miniapp_dev_reload'; sessionId: string; args: Record<string, unknown>; originHost?: string; partition?: string }) => void): () => void
}

interface TerminalAPI {
  create(opts: { projectPath: string; sessionId?: string; cwd?: string; title?: string; cols?: number; rows?: number; openedInActivity?: boolean; bashScript?: string }): Promise<TerminalListItem>
  list(cwd?: string): Promise<TerminalListItem[]>
  snapshot(terminalId: string): Promise<TerminalSnapshot | null>
  /** `input`: typed, pasted or composed by the user, not a reply xterm sent on its own. */
  write(terminalId: string, data: string, input: boolean): Promise<void>
  resize(terminalId: string, cols: number, rows: number): Promise<void>
  kill(terminalId: string): Promise<void>
  claim(terminalId: string): Promise<void>
  /** Stored "always allow in this project" command rules, every project. */
  listCommandRules(): Promise<TerminalCommandRule[]>
  removeCommandRule(projectKey: string, pattern: string): Promise<boolean>
  onTerminalEvent(callback: (event: TerminalEvent) => void): () => void
}

/** Multi-environment / remote node — Main EnvironmentHost product path. */
export interface EnvironmentAPI extends MediaComposerAPI {
  callAutomation<M extends import('@superone/shared/environment/automation-rpc').AutomationCallMethod>(connectionId: string, method: M, input: import('@superone/shared/environment/automation-rpc').AutomationCallMethods[M]['input']): Promise<import('@superone/shared/environment/automation-rpc').AutomationCallMethods[M]['result']>
  callWebhook<M extends import('@superone/shared/environment/webhook-rpc').WebhookCallMethod>(connectionId: string, method: M, input: import('@superone/shared/environment/webhook-rpc').WebhookCallMethods[M]['input']): Promise<import('@superone/shared/environment/webhook-rpc').WebhookCallMethods[M]['result']>
  reloadPlugins(projectPath: string): Promise<boolean>
  listDirectory(projectPath: string, relativePath: string): Promise<ListDirEntry[]>
  listDirectoryForAddDir(projectPath: string, rawInput: string): Promise<{ absolutePath: string; entries: ListDirEntry[] }>
  validateAddDir(projectPath: string, candidate: string): Promise<{ ok: true } | { ok: false; reason: 'not-found' | 'not-directory' | 'same-as-project' | 'same-repo' }>
  findLineNumber(projectPath: string, filePath: string, text: string): Promise<number | null>
  searchFiles(projectPath: string, query: string, additionalDirs?: string[], scopeDir?: string): Promise<FileSearchResult[]>
  listRemoteCollabProfiles(connectionId: string): Promise<unknown>
  /** Other machines and their collaborators for `@agent <env> <name>`; null is a pane on this desktop. */
  listAgentMentionEnvironments(connectionId: string | null): Promise<import('@superone/shared/agent-environment-mention').AgentMentionEnvironment[]>
  getMentionCatalog(projectPath: string): Promise<import('@superone/shared/mention-catalog').MentionCatalog>
  searchMentions(projectPath: string, query: string, agents: { name: string; model: string }[], additionalDirs?: string[], scopeDir?: string): Promise<MentionSearchItem[]>
  disconnectSessionController(sessionId?: string): Promise<void>
  callComposer<M extends import('@superone/shared/environment/composer-requests').ComposerCallMethod>(connectionId: string, method: M, input: import('@superone/shared/environment/composer-requests').ComposerCallMethods[M]['input']): Promise<import('@superone/shared/environment/composer-requests').ComposerCallMethods[M]['result']>
  onScheduledSendChanged(callback: (event: { connectionId?: string; sessionId: string; scheduled: ScheduledSend | null; delivered: boolean }) => void): () => void
  callSessionList<M extends import('@superone/shared/environment/session-operations').SessionListOperationMethod>(connectionId: string, method: M, input: import('@superone/shared/environment/session-operations').SessionListOperationMethods[M]['input']): Promise<import('@superone/shared/environment/session-operations').SessionListOperationMethods[M]['result']>

  mcpAppRequest(projectPath: string, sessionId: string, request: import('@superone/shared/mcp-apps').McpAppViewRequest, context?: import('@superone/shared/mcp-apps-desktop').McpAppDesktopRequestContext): Promise<import('@superone/shared/mcp-apps').McpAppHostResult>
  mcpAppRegister(projectPath: string, sessionId: string, target: { appInstanceId: string; messageId?: string }): Promise<import('@superone/shared/mcp-apps').McpAppHostResult<import('@superone/shared/mcp-apps-desktop').McpAppPreparedDocument>>
  mcpAppRelease(documentId: string): Promise<void>
  mcpAppCancel(context: import('@superone/shared/mcp-apps-desktop').McpAppDesktopRequestContext): Promise<void>
  onMcpAppDocumentRevoked(callback: (event: { url: string }) => void): () => void
  onMcpAppEscape(callback: (event: { url: string }) => void): () => void
  /** Apps whose file entrypoint opens this file, for the given session's harness. `passive` never starts the harness. */
  mcpAppFileHandlers(projectPath: string, sessionId: string, filePath: string, options?: { passive?: boolean }): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-files').McpAppFileHandlersResult>>
  /** Calls the App's entrypoint on an absolute path; the returned View lives in memory only. */
  mcpAppOpenFile(projectPath: string, sessionId: string, target: { server: string; tool: string; path: string }): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-apps').ToolAppAttachment>>
  mcpAppCloseFile(projectPath: string, sessionId: string, appInstanceId: string): Promise<void>
  mcpAppThreadEntrypoints(projectPath: string, sessionId: string, options?: { passive?: boolean }): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-entrypoints').McpAppThreadEntrypointsResult>>
  mcpAppOpenEntrypoint(projectPath: string, sessionId: string, target: { server: string; tool: string; entrypoint: import('@superone/shared/mcp-app-entrypoints').McpAppEntrypointKind }): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-apps').ToolAppAttachment>>
  mcpAppGlobalEntrypoints(projectPath: string, options?: import('@superone/shared/mcp-app-entrypoints').McpAppGlobalEntrypointsQuery): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-entrypoints').McpAppGlobalEntrypointsResult>>
  onMcpAppHostUpdated(callback: (event: { sessionId: string; projectPath: string; appInstanceId: string; update: import('@superone/shared/mcp-apps').McpAppHostUpdate }) => void): () => void
  /** Items from every server `mentions/search` tool for the composer; may start the session's harness. */
  mcpAppMentionSearch(projectPath: string, sessionId: string, query: string): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-mentions').McpMentionSearchResult>>
  /** Text of mentioned resources for the model at send; unreadable ones come back `skipped`. */
  mcpAppMentionRead(projectPath: string, sessionId: string, targets: Array<{ server: string; uri: string }>): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-mentions').McpMentionReadResource[]>>
  /** Pending local Codex form only; paths originate in a main-process native dialog. */
  mcpFormPickResources(sessionId: string, requestId: string, field: string): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/schema-form').SchemaFormResource[]>>
  /** Reads the pending option's declared preview from its eliciting server. */
  mcpFormPreviewResource(sessionId: string, requestId: string, field: string, optionUri: string): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-apps').McpAppReadResult>>
  onMcpAppResourceUpdated(callback: (event: { appInstanceId: string; uri: string }) => void): () => void
  mcpAppToolsSync(projectPath: string, sessionId: string, payload: { viewId: string; messageId?: string; tools: unknown }): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<null>>
  mcpAppToolsRespond(response: import('@superone/shared/mcp-app-tools').McpAppToolSurfaceResponse): Promise<boolean>
  mcpAppToolsListForSend(projectPath: string, sessionId: string): Promise<import('@superone/shared/mcp-app-tools').McpAppViewToolCatalog[]>
  onMcpAppToolRequest(callback: (request: import('@superone/shared/mcp-app-tools').McpAppToolSurfaceRequest) => void): () => void
  mcpAppsProvider(connectionId: string, input: import('@superone/shared/environment/mcp-apps-rpc').McpAppsProviderRpcRequest): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult>
  /** Sign the View's MCP server in; resolves once the provider no longer reports auth_required. */
  mcpAppsAuthenticate(connectionId: string, target: Pick<import('@superone/shared/environment/mcp-apps-rpc').McpAppsProviderRpcRequest, 'binding' | 'origin'>): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<null>>
  list(): Promise<unknown[]>
  getLocalId(): Promise<string>
  /** iOS-only: is there an Xcode with a usable simctl on this machine at all. */
  iosSimulatorStatus(force?: boolean): Promise<IosSimulatorStatus>
  /** iOS-only: the runtimes Xcode has installed, for the create dialog. */
  iosSimulatorRuntimes(): Promise<IosSimulatorRuntimeOption[]>
  iosSimulatorCreate(request: IosSimulatorCreateRequest): Promise<IosSimulatorDevice>
  /** iOS-only: Apple's shipped DeviceKit artwork. Null when this model ships none. */
  iosSimulatorChrome(udid: string): Promise<IosSimulatorChrome | null>

  /** Every touch device this machine can offer, both platforms, in catalog order. */
  deviceList(): Promise<DeviceDescriptor[]>
  /** Read current ownership and readiness without binding or starting a device. */
  deviceState(deviceId: string): Promise<DeviceState>
  /** Every way a device could still be ADDED, and what stands in the way of each. */
  deviceSetupOptions(): Promise<DeviceSetupOption[]>
  /**
   * Continue a setup path outside SuperOne. Resolves false when nothing opened.
   *
   * Takes a kind, not a URL — the destination is chosen in the main process from a
   * fresh probe, so this cannot be pointed anywhere the renderer likes.
   */
  deviceSetupOpen(kind: DeviceSetupKind): Promise<boolean>
  deviceBind(sessionId: string, deviceId: string): Promise<DeviceState>
  deviceBoot(sessionId: string, deviceId: string): Promise<DeviceState>
  /** Closes the preview but leaves the device running and unowned. */
  deviceDetach(deviceId: string): Promise<DeviceState>
  /** Stops the device and unbinds whoever held it. */
  deviceShutdown(deviceId: string): Promise<DeviceState>
  /** Closing the tab: leaves a device we found running, stops one we started. */
  deviceRelease(deviceId: string): Promise<void>
  deviceScreenshot(deviceId: string): Promise<DeviceCapture>
  /** Rejects on a provider without recording — see `DEVICE_CAPABILITIES`. */
  deviceRecordStart(deviceId: string): Promise<DeviceCapture>
  /** Resolves to null when this device was not recording. */
  deviceRecordStop(deviceId: string): Promise<DeviceCapture | null>
  deviceInput(deviceId: string, input: DeviceInput): Promise<DeviceInputResult>
  deviceEnvironment(deviceId: string): Promise<DeviceEnvironmentState>
  deviceConfigure(deviceId: string, action: DeviceEnvironmentAction): Promise<DeviceEnvironmentResult>
  onDeviceEnvironmentChanged(deviceId: string, callback: () => void): () => void
  openDeviceStream(deviceId: string, options?: DeviceStreamOptions): void
  closeDeviceStream(deviceId: string): void
  onDeviceFrame(deviceId: string, callback: (frame: DeviceFrame) => void): () => void
  /** Host-owned state the panel cannot poll for: orientation and hardware keyboard. */
  onDeviceState(
    deviceId: string,
    callback: (state: DeviceState) => void,
  ): () => void
  /** Every device's state. For readers that do not yet know which device to watch. */
  onAnyDeviceState(callback: (state: DeviceState) => void): () => void
  /** Concrete device resolved by the agent tool, independent of harness event shape. */
  onDeviceViewfinderClaim(callback: (claim: DeviceViewfinderClaim) => void): () => void
  /** The host trackpad's two-finger twist, not anything the device reported. */
  onDeviceRotateGesture(callback: (rotation: number) => void): () => void
  workspaceListDir(
    project: { environmentId: string; projectId: string },
    relativePath: string,
  ): Promise<unknown>
  workspaceReadFile(
    project: { environmentId: string; projectId: string },
    relativePath: string,
  ): Promise<unknown>
  workspaceTailWatchStart(
    project: { environmentId: string; projectId: string },
    relativePath: string,
    offset?: number,
    absolutePath?: string,
  ): Promise<{ watchId: string; offset: number; relativePath: string; absolutePath?: string }>
  workspaceTailWatchPoll(
    watchId: string,
    project?: { environmentId: string; projectId: string },
  ): Promise<{ content: string; encoding: 'base64'; offset: number; size: number; missing?: boolean }>
  workspaceTailWatchStop(
    watchId: string,
    project: { environmentId: string; projectId: string },
  ): Promise<{ ok: boolean }>
  pairRemote(input: PairRemoteInput): Promise<{ connectionId: string; descriptor: unknown; persisted: boolean }>
  /** Show a node QR for a phone paired with the node; resolves to the QR text. */
  startNodePairing(): Promise<string>
  cancelNodePairing(): Promise<void>
  onNodePairingEvent(callback: (event: NodePairingEvent) => void): () => void
  /** Development builds only. */
  devPairNodeCode(code: string): Promise<void>
  connectWithFailover(connectionId: string): Promise<unknown>
  /** Dev-only: probe local remote-node lab on loopback. */
  localLabStatus(): Promise<{
    available: boolean
    baseUrl: string
    label: string
    nodeHome: string
    reachable: boolean
    environmentId?: string
    nodePublicKeyFingerprint?: string
    error?: string
    startHint: string
  }>
  /** Dev-only: mint token + pair/connect to local lab. */
  pairLocalLab(): Promise<{
    connectionId: string
    alreadyPaired: boolean
    persisted: boolean
    baseUrl: string
    label: string
  }>

  sessionSource(projectPath: string): Promise<string | null>
  sessionLinkMetadata(refs: import('@superone/shared/environment/refs').SessionRef[]): Promise<import('@superone/shared/session-link').SessionLinkMetadataResult[]>
  sessionLinkTarget(ref: import('@superone/shared/environment/refs').SessionRef): Promise<import('@superone/shared/session-link').SessionLinkTarget>
  listItems(): Promise<EnvironmentListItem[]>
  addOverSsh(input: {
    destination: string
    remoteExec?: string
    packageVersion?: string
    remotePort?: number
    remoteNodeHome?: string
    sshPort?: number
    identityFile?: string
    label?: string
  }): Promise<{
    connectionId: string
    persisted: boolean
    warnings: string[]
    installed?: {
      version: string
      target: string
      sha256: string
      remoteExec: string
      source: 'registry' | 'upload'
    }
  }>
  /**
   * Bring a paired node to this desktop's version: reinstall a CLI node over
   * SSH (`nodeUpgrade.canUpgradeOverSsh`), or have a paired desktop update
   * itself (`nodeUpgrade.canUpdateApp`). Resolves once it reconnects on it.
   */
  upgradeNode(connectionId: string): Promise<{ version: string; warnings: string[] }>
  /** Host aliases from the local OpenSSH client config (~/.ssh/config). */
  listSshConfigHosts(): Promise<SshConfigHostEntry[]>
  /** Projects for sidebar: `local` or a remote connectionId (must be connected). */
  listProjects(connectionId: string, options?: { refresh?: boolean }): Promise<ProjectSnapshot[]>
  /** Open/register a project path on a host; `createIfMissing` backs "Create & Add". */
  openProject(
    connectionId: string,
    projectPath: string,
    opts?: { createIfMissing?: boolean },
  ): Promise<ProjectSnapshot>
  /** Unregister a project from a host list (does not delete disk files). */
  removeProject(
    connectionId: string,
    input: { projectId?: string; path?: string },
  ): Promise<{ projectId?: string; path: string; name?: string; lastActiveAt?: number }>
  /**
   * Edit Project: rename and/or replace the project's workspace folders.
   *
   * Both fields are independent and optional — the dialog submits one patch for
   * whatever the user touched, because each write can cost a running Claude
   * session a process rebuild.
   */
  updateProject(
    connectionId: string,
    input: {
      projectId?: string
      path?: string
      name?: string
      /** Replace the whole list (Edit Project's Save). */
      extraDirs?: string[]
      /** Append (`/add-dir`) — resolved against stored state in main. */
      addExtraDirs?: string[]
      /** Drop (`/add-dir`) — resolved against stored state in main. */
      removeExtraDirs?: string[]
    },
  ): Promise<ProjectSnapshot>
  /**
   * Unsent composer drafts owned by this environment. A remote list merges in
   * anything still queued locally for that node (`pendingSync: true`); an
   * unreachable node contributes nothing rather than a stale mirror.
   */
  listDrafts(connectionId: string, projectPath?: string): Promise<DraftListEntry[]>
  listFailedRemoteSends(): Promise<import('@superone/shared/send-failure').FailedRemoteSend[]>
  saveFailedRemoteSend(record: import('@superone/shared/send-failure').FailedRemoteSend): Promise<void>
  resolveFailedRemoteSend(projectPath: string, messageId: string, draft?: DraftUpsertRequest): Promise<void>
  onFailedRemoteSendResolved(callback: (path: string, id: string) => void): () => void
  /** Take the host's draft lease and the flushed composer. */
  openDraft(connectionId: string, draftId: string): Promise<DraftOpenResult>
  /** Release a lease from `openDraft`. */
  closeDraft(connectionId: string, draftId: string, leaseId: string): Promise<void>
  upsertDraft(connectionId: string, draft: DraftUpsertRequest & { leaseId?: string }): Promise<DraftListEntry>
  deleteDraft(connectionId: string, draftId: string, leaseId?: string): Promise<void>
  disconnectDraft(connectionId: string, draftId: string): Promise<void>
  onDraftOpenRequested(callback: (draftId: string) => Promise<void>): () => void
  /**
   * List sessions for a project on any environment (local or remote).
   * Local: connectionId `'local'`, projectId = project UUID or absolute folder path.
   */
  listSessions(
    connectionId: string,
    projectId: string,
    options: { limit: number; offset: number; includeSettled?: boolean; rootsOnly?: boolean; parentSessionId?: string },
  ): Promise<
    Array<{
      sessionId: string
      title: string
      lastActiveAt: string
      provider?: string
      messageCount: number
      isPinned?: boolean
      isHidden?: boolean
      isSettled?: boolean
      worktreePath?: string | null
      isWorktree?: boolean
      parentSessionId?: string
      childCount?: number
      gitBranch?: string
      isAutomation?: boolean
      automationId?: string
      acpAgentId?: string
      providerSessionId?: string
      tags?: string[]
    }>
  >
  /**
   * Pinned sessions across every project of one environment — the sidebar's
   * Pinned section, which follows the selected host. `folderPath` is already
   * the renderer's project key (`remote:<connectionId>:<path>` for remotes).
   */
  listPinnedSessions(connectionId: string): Promise<PinnedSessionEntry[]>
  /**
   * One page of settled sessions for one project on one environment.
   * `total` is that project's settled count, not the length of this page.
   * `folderPath` on each row is the renderer project key.
   */
  listSettledSessions(
    connectionId: string,
    options?: { projectPath?: string; limit?: number; offset?: number },
  ): Promise<SettledSessionPage>
  /**
   * Session titles on one environment. Empty `query` is the recent list.
   * `projectPaths` are host-local folder paths; omit them to span the host.
   * Order is the host's: contains matches, then subsequence, then recency.
   * `matchTags` also matches query words against session tags (global search).
   */
  searchSessionsByTitle(
    connectionId: string,
    query: string,
    limit?: number,
    projectPaths?: string[],
    options?: SessionTitleSearchOptions,
  ): Promise<PinnedSessionEntry[]>
  searchSessionContent(
    connectionId: string,
    query: string,
    limit?: number,
    projectPaths?: string[],
  ): Promise<import('@superone/shared/agent-types').SessionContentSearchHit[]>
  /** Create a session on its host environment. */
  createSession(
    connectionId: string,
    input: import('@superone/shared/environment/session-requests').SessionCreateRequest,
  ): Promise<{
    sessionId: string
    title: string
    lastActiveAt: string
    provider?: string
    messageCount: number
  }>
  getSession(connectionId: string, sessionId: string, options?: { includeTranscript?: boolean }): Promise<unknown>
  /** Node-local AI provider store. */
  listRemoteCredentials(connectionId: string): Promise<unknown>
  /** Claude subscription accounts on that node. */
  listRemoteClaudeAccounts(connectionId: string, force?: boolean): Promise<ClaudeAccount[]>
  setRemoteDefaultClaudeAccount(connectionId: string, credentialDir: string | null): Promise<void>
  createRemoteCredential(connectionId: string, input: Record<string, unknown>): Promise<unknown>
  updateRemoteCredential(connectionId: string, input: Record<string, unknown>): Promise<unknown>
  deleteRemoteCredential(connectionId: string, id: string): Promise<unknown>
  listRemoteBindings(connectionId: string): Promise<unknown>
  setRemoteBinding(connectionId: string, binding: Record<string, unknown>): Promise<unknown>
  clearRemoteBinding(connectionId: string, consumer: string): Promise<unknown>
  listRemoteCustomPlatforms(connectionId: string): Promise<unknown>
  upsertRemoteCustomPlatform(connectionId: string, def: Record<string, unknown>): Promise<unknown>
  deleteRemoteCustomPlatform(connectionId: string, id: string): Promise<unknown>
  pushLocalProvidersToRemote(
    connectionId: string,
    opts?: { replaceAll?: boolean },
  ): Promise<{ credentials: number; bindings: number }>
  pullRemoteProvidersToLocal(
    connectionId: string,
    opts?: { replaceAll?: boolean },
  ): Promise<{ credentials: number; bindings: number }>
  /** The node's agent defaults (its config.json `agent` block). */
  getRemoteAgentSettings(connectionId: string): Promise<import('@superone/shared/environment').NodeAgentSettings>
  /** Needs `node:admin`; resolves with the node's settings after the write. */
  patchRemoteAgentSettings(
    connectionId: string,
    patch: import('@superone/shared/environment').NodeAgentSettingsPatch,
  ): Promise<import('@superone/shared/environment').NodeAgentSettings>
  probeRemoteSandbox(connectionId: string): Promise<import('@superone/shared/environment').SandboxProbeRpcResult>
  listRemoteModels(
    connectionId: string,
    harness: string,
    apiProviderId?: string | null,
    force?: boolean,
  ): Promise<Array<{ id: string; name: string; description: string; isDefault?: boolean }>>
  sendSessionMessage(
    connectionId: string,
    input: import('@superone/shared/environment/session-requests').SessionSendRequest,
  ): Promise<unknown>
  /**
   * Open a remote session in the chat: main follows it, then returns its
   * snapshot. A chat open (`transcript`) reads `session.transcriptWindow`;
   * a full transcript, the realtime refresh, and an older host stay on
   * `session.load`. Events above the snapshot's version arrive as agent events.
   */
  openRemoteSession(
    connectionId: string,
    input: {
      sessionId: string
      projectPath?: string
      providerId?: string
      limit?: number
      before?: number
      full?: boolean
      /** Chat open and history paging. Full reads and the realtime refresh omit it. */
      transcript?: boolean
      viewport?: { width: number; height: number }
      anchor?: { messageId: string; key?: string }
      direction?: 'before' | 'after' | 'around'
    },
  ): Promise<SessionLoadResult>
  /** The next page behind a fold of a remote session's window: the row with the page joined in. */
  readToolChunk(connectionId: string, input: import('@superone/shared/transcript-window/tool-body').ToolChunkRequest): Promise<string>
  loadTranscriptFold(connectionId: string, input: { sessionId: string; messageId: string; fold: string }): Promise<import('@superone/shared/agent-types').ChatMessage>
  /** Expand a summarized row of a session: its revision-0 detail; packets follow as `remote_detail` events. */
  subscribeDetail(target: DetailTarget, subscriptionId: string): Promise<DetailUpdate>
  unsubscribeDetail(target: DetailTarget, subscriptionId: string): Promise<void>
  /** Change a session's durable settings; `connectionId` is `local` for this computer. */
  patchSessionSettings(
    connectionId: string,
    sessionId: string,
    patch: import('@superone/shared/environment/session-requests').SessionSettingsPatch,
  ): Promise<unknown>
  /** A session operation outside the shared node family; `connectionId` is `local` for this computer. */
  callSession<M extends import('@superone/shared/environment/session-requests').SessionCallMethod>(
    connectionId: string,
    sessionId: string,
    method: M,
    input: import('@superone/shared/environment/session-requests').SessionCallMethods[M]['input'],
  ): Promise<import('@superone/shared/environment/session-requests').SessionCallMethods[M]['result']>
  interruptSession(connectionId: string, sessionId: string): Promise<import('@superone/shared/environment').SessionInterruptReceipt | void>
  /** Control a session again after the computer it runs on took it back. */
  reclaimSessionControl(connectionId: string, sessionId: string): Promise<void>
  /** One op on a session's mod surface; `connectionId` is `local` for this computer. */
  modUi<O extends import('@superone/shared/mod-ui').ModUiOp>(
    connectionId: string,
    sessionId: string,
    op: O,
    request: import('@superone/shared/mod-ui').ModUiRequest<O>,
  ): Promise<import('@superone/shared/mod-ui').ModUiResult<O>>
  renameSession(connectionId: string, sessionId: string, title: string): Promise<unknown>
  removeSession(connectionId: string, sessionId: string): Promise<unknown>
  setSessionRead(connectionId: string, sessionId: string, read: boolean): Promise<void>
  setSessionUiFlags(
    connectionId: string,
    sessionId: string,
    flags: { isPinned?: boolean; isHidden?: boolean; isSettled?: boolean },
  ): Promise<unknown>
  /** Fork a session onto a new worktree, or beside it in the same directory. */
  forkSession(
    connectionId: string,
    input: import('@superone/shared/environment/session-requests').SessionForkRequestInput,
  ): Promise<{ ok: true; sessionId: string; worktreePath?: string } | { ok: false; error: string }>
  respondSessionPermission(
    connectionId: string,
    input: import('@superone/shared/environment/session-requests').SessionPermissionAnswer,
  ): Promise<void>
  respondSessionQuestion(
    connectionId: string,
    input: import('@superone/shared/environment/session-requests').SessionQuestionAnswer,
  ): Promise<void>
  respondSessionPlan(
    connectionId: string,
    input: import('@superone/shared/environment/session-requests').SessionPlanAnswer,
  ): Promise<void>
  /** Follow a remote session so its events reach the chat. */
  resumeRemoteSessionEvents(
    connectionId: string,
    input: {
      sessionId: string
      projectPath?: string
      providerId?: string
    },
  ): Promise<void>
  /** Directory listing for the add-project path browser. */
  browsePath(
    connectionId: string,
    absolutePath: string,
  ): Promise<{ path: string; entries: Array<{ name: string; path: string; type: 'directory' }> }>
  /** Clone a repository onto a host and register the clone as a project. */
  inspectCloneDestination(
    connectionId: string,
    input: { remoteUrl: string; parentPath: string; directoryName?: string },
  ): Promise<'available' | 'same-origin' | 'same-origin-registered' | 'same-origin-unregistered' | 'conflict'>
  cloneRepository(
    connectionId: string,
    input: {
      remoteUrl: string
      parentPath: string
      directoryName?: string
      shallow?: boolean
      ifExists?: 'reuse-or-rename' | 'reuse'
      cloneId?: string
    },
  ): Promise<{ projectId: string; path: string; name: string; lastActiveAt?: number; reused?: boolean }>
  connect(connectionId: string): Promise<unknown>
  disconnect(connectionId: string): Promise<void>
  forget(connectionId: string): Promise<void>
  /** The name this computer shows for a paired device. */
  rename(connectionId: string, label: string): Promise<void>
  /** Store the environment order. Desktop and phone list environments in it. */
  reorder(connectionIds: string[]): Promise<void>
  /** Installed memory, free memory, and one CPU sample while the host can be asked; `gpu` adds the GPU load. */
  memory(connectionId: string, options?: { gpu?: boolean }): Promise<EnvironmentUsageSample>
  retryNow(
    connectionId: string,
  ): Promise<'started' | 'already_connected' | 'blocked' | 'disposed'>
  repairPairing(input: RepairPairingInput): Promise<unknown>
  /**
   * Re-pair over the stored SSH endpoint. The desktop mints a fresh pairing
   * token on the host and keeps the same connectionId (no project-key churn).
   */
  repairPairingOverSsh(connectionId: string): Promise<unknown>

  /**
   * Node harness.resources aggregate (models + skills/commands/agents/prompts).
   * Prefer over desktop CONNECT_* caches for remote project boot.
   */
  getRemoteHarnessResources(
    connectionId: string,
    input: {
      projectId: string
      harnessId?: string
      apiProviderId?: string | null
      /** Skip the node's 24-hour catalog cache and probe again. */
      force?: boolean
    },
  ): Promise<unknown>

  /** Subscription usage of the node's own logins. `force` skips the node's short cache. */
  getUsage(
    connectionId: string,
    force?: boolean,
  ): Promise<import('@superone/shared/environment').EnvironmentUsageReport>

  /** The node's Settings → Usage rows: daily tokens per harness and model, plus counts for `range.harness`. */
  getUsageStats(
    connectionId: string,
    range: import('@superone/shared/usage-stats').UsageCountsQueryRange,
  ): Promise<import('@superone/shared/usage-stats').UsageStatsResult>

  /** Agents a collaboration child can run on another machine, from that machine's catalog. */
  /** `force` skips the target's catalog cache and probes again. */
  remoteAgentProfiles(environmentId: string, force?: boolean): Promise<import('@superone/shared/agent-types').RemoteAgentProfiles>

  /** Node session_providers list (optional harness filter). */
  listRemoteSessionProviders(
    connectionId: string,
    harnessId?: string,
  ): Promise<unknown>
  getRemoteSessionProvider(connectionId: string, id: string): Promise<unknown>
  getRemoteSessionProviderBase(connectionId: string, harnessId: string): Promise<unknown>
  createRemoteSessionProvider(
    connectionId: string,
    input: { harnessId: string; name: string; config?: unknown; id?: string },
  ): Promise<unknown>
  updateRemoteSessionProvider(
    connectionId: string,
    id: string,
    patch: { name?: string; config?: unknown },
  ): Promise<unknown>
  deleteRemoteSessionProvider(connectionId: string, id: string): Promise<unknown>

  onStatusEvent(callback: (snapshot: SupervisorSnapshot) => void): () => void
  /** A remote session whose missed events are gone: read it again with `openRemoteSession`. */
  onSessionResync(callback: (target: { connectionId: string; sessionId: string; projectPath?: string; providerId?: string }) => void): () => void
  /** A paired machine's project list changed (any client added, removed or renamed one). */
  onProjectsChanged(callback: (connectionId: string) => void): () => void
  onInstallProgress(callback: (progress: EnvironmentInstallProgress) => void): () => void
  /** Download percent of the in-flight local `cloneRepository` from this window. */
  onCloneProgress(callback: (event: { cloneId?: string; percent: number }) => void): () => void
}

/** Selectable Host from local ~/.ssh/config (see main environment/ssh-config). */
export interface SshConfigHostEntry {
  alias: string
  hostName?: string
  user?: string
  port?: number
  identityFile?: string
  display: string
}

declare global {
  interface Window {
    electron: ElectronAPI
    agent: AgentAPI
    terminal: TerminalAPI
    app: AppAPI
    environment: EnvironmentAPI
    miniapp: MiniAppAPI
    browserHost: BrowserHostAPI
    superonePlugin: SuperonePluginAPI
  }
}

export interface SuperonePluginAPI {
  listClientPlugins(): Promise<import('@superone/shared/dsh-plugin-client').DshClientPluginList>
  invoke<T = unknown>(
    pluginId: string,
    method: string,
    payload?: unknown,
  ): Promise<import('@superone/shared/dsh-plugin-client').DshPluginRpcResult<T>>
  on(pluginId: string, event: string, callback: (payload: unknown) => void): () => void
  onPluginsChanged(callback: () => void): () => void
}

export interface BrowserHostAPI {
  onAutomationCall(
    callback: (req: { callId: string; sessionId: string; op: string; input: unknown }) => void,
  ): () => void
  sendAutomationResult(callId: string, ok: boolean, result?: unknown, error?: string): void
}
