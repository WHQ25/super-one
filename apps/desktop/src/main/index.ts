import './acp/antigravity-host-setup'
import { BOT_HARNESS_IDS } from '@superone/shared/bot'
import type { HarnessId } from '@superone/shared/agent-types'
import type { SessionTitleSearchOptions } from '@superone/shared/session-title-search'
import { getHarnessManager } from './harness/service'
import { registerAppIconIpc, setAppIconFile } from './app-icon-settings'
import { getMainPluginHost } from './kernel/main-plugin-host'
import { createReviewMainPlugin, ReviewServiceToken } from './review/review-plugin'
import { registerWindowLayoutIpc } from './window-layout-ipc'
import { setConfigResourceServices } from './mcp/config-resource-services'
import { registerSessionLinkIpc } from './environment/session-link-ipc'
import { registerComputerUseViewfinderIpc } from './computer-use/viewfinder-ipc'
import { registerMediaComposerIpc } from './media-gen/composer-ipc'
import { registerAttachmentOriginalsIpc } from './attachment-originals'
import { registerMcpAppsProviderIpc } from './mcp-apps/provider-ipc'
import { initializeMcpAppExecutor, observeRemoteMcpAppEvent, releaseMcpAppRequester } from './mcp-apps/executor'
import { codexAccountStore } from './codex/codex-account-store'
import { antigravityAccountId } from '@superone/shared/antigravity-auth'
import { registerAntigravityAuthIpc } from './acp/antigravity-auth-ipc'
import { antigravityAccountStore } from '@superone/acp/antigravity-profile'
import { registerGrokAuthIpc } from './acp/grok-auth-ipc'
import { registerCodexAccountIpc } from './codex/codex-account-ipc'
import { registerCodexUsageIpc } from './codex/codex-usage-ipc'
import { registerCodexVoiceIpc } from './codex/codex-voice-ipc'
import { superoneHome } from './superone-home'
import { registerCollaborationMailboxIpc } from './session/collaboration-mailbox-ipc'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, powerMonitor, protocol, screen, session, shell, systemPreferences, webContents } from 'electron'
import { join, dirname, basename, resolve, extname, relative, isAbsolute, sep } from 'path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { readFile, writeFile, readdir, rename, cp, rm, access, stat, mkdir } from 'fs/promises'
import { cpus, homedir, hostname, release as osRelease } from 'os'
import {
  resolveRealPath,
  isPathAtOrWithinAllowed,
  deleteCodexMcpConfig,
  saveCodexMcpConfig,
  toggleCodexMcpConfig,
} from '@superone/runtime/fs'
import {
  sanitizeGitRef,
  checkoutExistingBranch,
  localBranchList,
  readLocalBranchNames,
  parseGitStatusOutput,
  parseGitStatusFiles,
  resolveEntryStatusPair,
  GIT_TREE_STATUS_ARGS,
  type GitStatusPair,
  type ParsedGitStatus,
} from '@superone/runtime/git'
import { spawn } from 'child_process'
import { gitRun, isNotGitRepoError, type GitRunOptions } from './git/git-run'
import { logGitFailure, logSlowGit } from './git/git-diagnostics'
import { AsyncCoalescer } from '@superone/runtime/async-coalescer'
import { deferredPhoneConnection } from './node-host/deferred-phone-connection'
import type { PhoneConnection, PhoneLink } from './node-host/phone-endpoint'
import { meshActiveDomain } from './node-host/mesh-domain-ref'
import { countAddedLines } from './git/git-added-lines'
import { activateWorktree, assignBranch, getCheckedOutBranches, getHandoffPreview, getWorktreeInfo, gitErrorMessage, handoffToLocal } from './git/worktree-ops'
import { invalidateLocalGitReads, mainCheckoutOfLinkedWorktree } from './git/git-read-cache'
import { is } from '@electron-toolkit/utils'
import type { EnvironmentHost } from './environment/environment-host'
import type { DraftUpsertRequest, PairRemoteInput, RepairPairingInput } from '@superone/shared/environment'
import log from './logger'
import { startMainStallMonitor } from './diagnostics/stall-monitor'
import { packagedUserDataPath, resolveAndMigrateUserData } from './user-data-path'
import { revealPrimaryWindow, takeSingleInstanceLock, watchSecondInstance } from './single-instance'
import { createTrayController, resolveTrayIconPath } from './window/window-tray'
import { macBundleIdentifier, variant, variantId, variantDownloadUrl } from './variant'
import { getMobileAppDownloads, mobileTrackForVariant } from './mobile-app-downloads'
import { startMediaServer, getMediaServerPort } from './media/media-server'
import { getVideoFrameInfo } from './media/video-frame-info'
import { getMediaProviderStatuses } from './media-gen/settings-service'
import { reachableDevServer } from './miniapp/miniapp-dev-server'
import { getProjectAppsDir, getAppBasePath, cacheAppEntry, discoverApps, discoverProjectApps, setAllowedMedia, isMediaAllowed, appIdFromUrl, listDevRegistryView, registerDevMiniApp, unregisterDevMiniApp, installDevPointer, removeDevPointer, setDevPointerEnabled } from './miniapp/miniapp-service'
import * as devRegistry from './miniapp/dev-registry'
import { registerMiniAppProtocolHandlers } from './miniapp/miniapp-protocol'
import { attachMiniAppWebviewGuards } from './miniapp/miniapp-webview-guard'
import { MCP_APP_SCHEME_PRIVILEGES, registerMcpAppProtocol, isMcpAppUrl } from './mcp-apps/protocol'
import { attachMcpAppFrameGuards, deniesMcpAppPermission } from './mcp-apps/frame-security'
import { initMiniAppHostActionBridge, runMiniAppHostAction, settleMiniAppHostAction } from './miniapp/miniapp-host-action-bridge'
import { isPathExposableByApp } from './miniapp/miniapp-path-exposure'
import { executeMiniAppTool, hasActiveMiniAppHosts, initMiniAppHost, listMiniAppHosts, miniAppHostName, notifyMiniAppContextConsumed, postMiniAppWebviewMessage, releaseMiniAppHost, restartMiniAppHost, setMiniAppHostActionRunner, setMiniAppInputRequestOpener, startMiniAppHost, stopAllMiniAppHosts, stopMiniAppHost, stopMiniAppHostsByAppId } from './miniapp/miniapp-host'
import { setMiniAppHostReloader } from './mcp/miniapp-dev-debug-tools'
import { closeAllMiniAppState } from './miniapp/miniapp-state'
import { prepareMiniAppHostLaunch } from './miniapp/miniapp-host-launch'
import { authorizeMiniAppTools } from './miniapp/miniapp-authorization'
import { previewApp, confirmInstall, cancelInstall, uninstallApp, packApp, getInstallMeta, getPreapprovedByPath, setPreapprovedByPath } from './miniapp/miniapp-packager'
import { previewMcpbBundle, installMcpbBundle, uninstallMcpbBundle, listInstalledMcpb, revealMcpbBundle } from './mcpb/mcpb-installer'
import { initBrowserAutomation, resolveBrowserAutomation, rejectBrowserAutomation, setBrowserSessionPolicy } from './browser/browser-automation-bridge'
import { chromeBridgeHub } from './browser/chrome-bridge-hub'
import { startChromeBridge } from './browser/chrome-bridge-server'
import { registerChromeBridgeIpc } from './browser/chrome-bridge-status'
import { detachAllCdp } from './browser/browser-cdp'
import { registerBrowserPopupRedirect } from './browser/browser-popup-redirect'
import {
  cancelBrowserDownload,
  clearBrowserDownloads,
  fetchBrowserBytes,
  hasBrowserDownloadPath,
  listBrowserDownloads,
  registerBrowserDownloadCapture,
} from './browser/browser-downloads'
import { registerBrowserWebAuthn } from './browser/browser-webauthn'
import {
  clearBrowserProfileData,
  ensureBrowserProfileSession,
  initAllBrowserProfileSessions,
  isBrowserPartition,
  registerBrowserSessionHook,
} from './browser/browser-profiles'
import { setBrowserDownloadTaskHost } from './browser/browser-download-tasks'
import { initSuperoneMcpServer, registerAppTools, unregisterAppTools, unregisterAppAcrossSessions, loadPreapprovedTools, updatePreapprovedTools, refreshAppDefinitions, registerAppTemplates, submitToolIntercept, cancelToolIntercept, clearSessionPendingCalls as clearSessionPendingMiniAppCalls, setSessionHostProvider, setAppSettingsApplier, setTerminalToolDeps, addToolsChangedListener, setAppToolExecutor, sessionsAuthorizingApp, setMiniAppCatalog } from './mcp/superone-mcp-server'
import { MobileReceiveService, type MobileReceiveTarget } from './remote/mobile-receive-service'
import { inputRequestUploadTarget } from './session/input-requests'
import { openMiniAppInputRequest, type MiniAppInputRequest } from './miniapp/miniapp-input-requests'
import { startSuperoneMcpStdioBridge, stopSuperoneMcpStdioBridge } from './mcp/superone-mcp-stdio-ipc'
import {
  getComputerUsePermissionStatus,
  noteComputerUsePermissionBaseline,
  pollComputerUsePermissionStatus,
  prepareComputerUseHelper,
  recheckComputerUsePermissionStatus,
  startComputerUseHelper,
  stopComputerUseHelper,
} from './computer-use/computer-use-helper-lifecycle'
import {
  closeComputerUsePermissionFloat,
  continueComputerUsePermissionStep,
  destroyComputerUsePermissionFloat,
  pushComputerUsePermissionStatus,
  resizeComputerUsePermissionFloat,
  showComputerUsePermissionFloat,
  type PrivacyPane,
} from './computer-use/computer-use-permission-window'
import { scheduleMcpReload } from './mcp/mcp-reload-scheduler'
import { disposeGlobalWarmupManager } from './agent/warmup-manager'
import { resolveProbeCwd } from './agent/probe-cwd'
import { ensureShellPath, refreshShellPath } from './shell-path'
import { buildSafeEnv } from '@superone/runtime/spawn-env'
import { AgentService } from './agent/agent-service'
import { SessionManagerImpl } from './session/session-manager'
import { configureBotService, getBotService } from './bots/bot-service'
import { triggerBotBirthGreeting } from './bots/bot-greeting'
import { nodeHomeTurnEnded, observeNodeBotActivity } from './bots/bot-node'
import { botRoomSeats, nodeReviewThread } from './bots/bot-node-turns'
import { localRoomSeats } from './bots/bot-room-seats'
import { botAdditionalDirectories, buildBotLaunch } from './bots/bot-launch'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { BotReviewer } from './bots/bot-review'
import { BotRoutineRunner } from './bots/bot-routines'
import { BotToolsReloader } from './bots/bot-tools-reload'
import { BotVoiceCoordinator, setBotVoiceCoordinator } from './bots/bot-voice'
import { syncBotMiniApps } from './bots/bot-miniapp-sync'
import { getRoomFloor, RoomFloor, setRoomFloor } from './bots/bot-rooms'
import { BotWorkRequests, getBotWorkRequests, setBotWorkRequests } from './bots/bot-work-requests'
import { botPauseHooks } from './bots/bot-pause'
import { botComputerScopes, botDeviceGrants } from './bots/bot-control'
import { botDesktopReach, botSessionRecordsRefusal } from './bots/bot-desktop-reach'
import { setOtherMachinesPolicy } from './mcp/environment-archive-tools'
import { setHostToolReach } from './mcp/host-tool-reach'
import { setComputerUseGrantScopes } from './computer-use/grant-owner'
import { setDeviceAgentGrantsResolver } from './device-agent'
import { nodeConnectionSync } from './bots/bot-node-routines'
import { setReactionsChangedListener } from './db/db-bot-reactions'
import { copyBotMcpServers, setBotMcpSecretResolver, setBotSecretRevisionResolver, setBotToolScopeResolver } from './bots/bot-tools-scope'
import { botSecretRevision, resolveBotMcpSecrets } from './bots/bot-secrets'
import { setHostConfirmWaitsForever } from './session/host-confirm-registry'
import { collaborationStore, notifyCollaborationMailboxChanged } from './session/collaboration-mailbox'
import { setBotNotifier } from './mcp/bot-notify-tools'
import { takeDigestContext } from './bots/bot-results'
import { AwakeClock } from './awake-clock'
import { botReviewBaseline, getBotRow, isBotControlledSession, listBotRows, setBotReviewBaseline } from './db/db-bots'
import { createSandboxManager, getSandboxManager, setSandboxManager } from './environment/managed-sandbox/sandbox-manager'
import { botsRoot } from '@superone/runtime/fs/bot-home'
import { buildBotMemoryIndex } from '@superone/runtime/fs/bot-memory'
import { sep as pathSep } from 'node:path'
import { registerTerminalIpc } from './terminal/terminal-ipc'
import { resolveDesktopTerminalCwd } from './terminal/resolve-terminal-cwd'
import { TerminalManager } from './terminal/terminal-manager'
import { addTerminalCommandRule, isTerminalCommandPreapproved, listAllTerminalCommandRules, removeTerminalCommandRule } from './db/db-terminal-command-rules'
import { addSessionTerminalCommandRule, isTerminalCommandAllowedForSession } from '@superone/runtime/terminal/session-rules'
import { RemoteTerminalController } from './environment/remote-terminal-controller'
import { reachabilityChanges } from './environment/reachability-changes'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { isGitMentionRefKind, type GitMentionRefKind } from '@superone/shared/git-mention-query'
import { AUDIO_EXTENSIONS, BINARY_IMAGE_EXTENSIONS, MODEL_EXTENSIONS, OFFICE_PREVIEW_MAX_BYTES, PDF_EXTENSIONS, VIDEO_EXTENSIONS, officePreviewKind } from '@superone/shared/file-preview'
import { officeBytesSaveRefusal } from './office-save'
import { nodePtySpawner } from './terminal/pty'
import { DeviceRegistry } from './remote/device-registry'
import { createDesktopTopicHub, publishHubEvent, topicOfTerminalEvent } from './stream/desktop-topics'
import { RendererInterest } from './stream/renderer-interest'
import { LocalTopicRecovery } from './stream/topic-recovery'
import { createLocalDelivery, deliveryPolicy } from '@superone/runtime/stream'
import { localSessionEnvironmentId } from './environment/session-identity'
import { PROTOCOL_GENERATION } from '@superone/shared/environment/protocol'
import { spawnParentOf } from './session/collaboration-mailbox'
import { CHILD_STALL_CHECK_INTERVAL_MS, CollaborationChildMonitor, childActivityView } from './session/collaboration-lifecycle'
import { collaborationWakeQueue, stopCollaborationWakes } from './session/collaboration-wakes'
import { RemoteChildWatcher } from './session/collaboration-remote-watch'
import { remoteChildLabel } from './session/collaboration-remote'
import { notifyBotList, watchBotList, watchProjectList, watchSessionDeletes } from './session/session-list-watch'
import { BOT_CHANNELS } from '@superone/shared/bot-management'
import { bindSessionListNotifications } from './session/session-list-notifications'
import { readSessionListChange } from './remote/session-lists'
import { listFailedRemoteSends, localDraftStore, resolveFailedRemoteSend, saveFailedRemoteSend } from './db/db-drafts'
import { withoutDraftAttachmentBytes } from '@superone/shared/environment/draft-content'
import { installDraftOpenFlush } from './remote/draft-open-flush'
import { createPhoneSessionHost } from './remote/phone-session-host'
import { installComposerDraftMirror } from './composer-draft-mirror'
import { NotificationService } from './notifications/notification-service'
import { createNotificationSessionResolver } from './notifications/notification-session'
import { DesktopNotificationChannel } from './notifications/desktop-notification-channel'
import { CallChannel, PhonePushChannel, SmsChannel, WebhookChannel } from './notifications/remote-notification-channels'
import { NotificationChannelStore } from './notifications/notification-channel-store'
import { registerNotificationChannelIpc } from './notifications/notification-channel-ipc'
import { decryptSecret, encryptSecret } from './crypto/secret-store'
import { PresenceCoordinator } from './remote/presence-coordinator'
import { setSessionSeenReceipt } from './db/db-sessions'
import { clearSessionForkPreamble, getSessionRecord, loadSessionStateBySid, resolveProviderSessionIdForResume, saveSessionStateBySid, updateProviderSessionId } from './session/session-repo'
import { applyRealtimeTimelineEvent } from './session/realtime-timeline-repo'
import { publishVoiceRemoteEvent } from './voice/voice-remote-events'
import { SessionEventHub } from './stream/session-event-hub'
import { recordHubEvents } from './stream/hub-recorder'
import { deepseekTrajectorySource } from './deepseek/trajectory-source'
import { readAntigravitySwarmBoard, setSwarmBoardWatch } from './acp/antigravity-swarm-board'
import { clearTrajectoryWatches, setTrajectoryWatch } from './deepseek/trajectory-watch'
import { resolveDshRoute } from './deepseek/deepseek-providers'
import type { TrajectoryPayloadRef } from '@superone/shared/trajectory-types'
import {
  getSessionCollaborationRunConfig,
  getSessionCollaborationSystemPrompt,
  setSessionCollaborationCallbacks,
} from './session/session-collaboration'
import { buildAntigravityGeminiProviderConfig, buildClaudeEnv, buildRemoteActiveService, resolveChatService } from './providers/resolver'
import type { ProxyUpstream } from './providers/llm-proxy-manager'
import { shutdownAll as shutdownAllProxies } from './providers/llm-proxy-manager'
import { getBinding } from './providers/credential-store'
import type { SessionProvider } from './session/types'
import { browserPartitionForProfile, expandProviderModelEnv, REMOTE_CHANNEL_SCHEME } from '@superone/shared/agent-types'
import { randomBytes } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { claudeThirdPartyEnv, PROXY_TRANSFORMERS_ENV } from '@superone/shared/platform-registry'
import { acpAgentIdForHarness, isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { readAcpHarnessResources, refreshAcpDetectedAgents, refreshAcpModelsOnce } from './acp/acp-model-cache'
import {
  AgentIpcChannels,
  type ModelOption,
  type SaveWidgetTemplateRequest,
  type CodexExternalAgentItem,
  type CodexMcpOauthLoginOptions,
  type CodexSetAuthRequest,
  type CodexAccountStatus,
  type CodexAccountUsage,
  type CodexRateLimits,
  type ClaudeResources,
  type CodexResources,
  type StartupData,
  type FileTreeEntry,
  type FileEntryKind,
  type FileOpResult,
  type NativeContextMenuItemSpec,
  type ComputerUseDisplayInfo,
} from '@superone/shared/agent-types'
import { initUpdater, installUpdate, checkForUpdates, downloadUpdate, retryUpdateHarnessPrefetch, simulateUpdate, simulateNotAvailable, getUpdaterState, getUpdaterSnapshot, setUpdaterWindow, getUpdateMenuState, setOnMenuChange, isInstallingUpdate } from './updater'
import {
  downloadNewIdentityInstaller,
  openNewIdentityInstallerAndQuit,
  revealNewIdentityInstaller,
} from './mac-identity-migration'
import { runIdentityHandoff } from './mac-identity-handoff'
import { startWatching, stopWatching, startGitHeadWatching, stopGitHeadWatching } from './file-watcher'
import { detectTextOrBinary, maxReadableBytes } from './file-read-limits'
import { notifyWidgetReady, clearAllGates } from './generative-ui/widget-gate'
import { setBashOutputWindow, watchBashOutput, unwatchBashOutput, unwatchAll as unwatchAllBashOutputs, readBashOutputTail, getWatchedFilePath } from './bash-output-watcher'
import { setUnsavedBuffer } from './acp/acp-unsaved-buffer'
import { closeAllOpenCodeServers, reapOrphanOpenCodeServers } from './opencode/opencode-client'
import { connectOpenCodeResources } from './opencode/opencode-resources'
import { probeCursorResources } from '@superone/cursor'
import { encryptCursorApiKey, readCursorConfig, resolveCursorApiKey } from './cursor/cursor-auth'
import {
  archiveCursorAgent,
  cancelCursorRun,
  deleteCursorAgent,
  downloadCursorArtifact,
  getCursorAgent,
  getCursorRun,
  listCursorAgentMessages,
  listCursorArtifacts,
  listCursorCloudAgents,
  listCursorLocalAgents,
  listCursorRepositories,
  listCursorRuns,
  unarchiveCursorAgent,
} from './cursor/cursor-cloud'
import { getBaseProvider, updateBaseProviderConfig } from './session/session-provider-repo'
import {
  readWorkflowOutput,
  resolveAntigravityWorkflowAgentTranscripts,
} from './workflow-transcripts'
import { discoverGrokWorkflows } from './workflow-discovery'
import { readSubagentTranscript } from './agent/subagent-transcript'
import { getClaudeRateLimits } from './claude/claude-usage-service'
import { claudeAccountConfig, listAccounts as listClaudeAccounts, onClaudeAccountsChanged } from './claude/claude-account-service'
import { claudeAccountStore } from './claude/claude-account-store'
import { registerClaudeAccountIpc } from './claude/claude-account-ipc'
import { getProviderRateLimits } from './agent/provider-usage-service'
import { getRecentFolders, getRecentFoldersWithPresence, addRecentFolder, removeRecentFolder, waitForPendingProjectPurge, getProjectExtraDirs, getProjectId } from './recent-folders'
import { PATH_EXISTS_OPEN_TIMEOUT_MS, pathExistsBounded } from './path-exists-bounded'
import { registerHarnessIpcHandlers } from './harness/ipc'
import { registerIosSimulatorIpc } from './ios-simulator/ipc'
import { registerDeviceIpc, closeDevicePorts } from './device/ipc'
import { openDeviceSetup, probeDeviceSetup } from './device/setup'
import { deviceSurfaces, listAllDevices } from './device/registry'
import { disposeIosSimulatorManager } from './ios-simulator'
import { disposeAndroidDeviceManager } from './device/android'
import { disposeMirrorDeviceManager } from './device/ios-mirror'
import { attachDeviceGestureEvents } from './device/gesture-events'
import { getDb, closeDb, getCachedHarnessResources, upsertPairedDevice, recordPairedDeviceSeen, listPairedDevices, deletePairedDevice, setPairedDeviceEnabled, findPairedPhone, listPushTargets, forgetPushToken, setPairedDevicePushToken } from './db/database'
import { connectWithHarnessResourceCache } from './harness/resource-cache'
import { backfillFromHistory, getBackfillStatus, queryCounts, queryHarnessSessionRanks, queryUsage } from './usage-stats-service'
import { CodexExperimentService } from './codex/codex-experiment-service'
import { createHarnessCatalog } from './harness/harness-catalog'
import { CodexPluginsService } from './codex/codex-plugins-service'
import { fetchCodexPluginCategory, fetchCodexPluginDetail, fetchCodexPluginHome } from './codex/codex-plugin-home'
import { applyCodexInstalledCards, applyCodexInstalledPlugins, CodexPluginDirectoryError, type CodexPluginInstallTarget } from '@superone/shared/codex-plugin-shelf'
import { CodexHooksService } from './codex/codex-hooks-service'
import { CodexMarketplaceService } from './codex/codex-marketplace-service'
import { setCodexSkillsWatcherWindow } from './codex/codex-skills-watcher'
import { setCodexServiceFactory } from './session/backends/codex-backend'
import { AutomationService, bindAutomationService, notifyAutomationsListChanged } from './automation-service'
import { createRemoteWebhookDispatch } from '@superone/runtime/webhooks'
import { DesktopWebhookService, bindWebhookService, type RelayWebhookRequestFrame } from './webhooks/webhook-service'
import { createWebhookSessionSender } from './webhooks/webhook-session-sender'
import { registerWebhookIpc } from './webhooks/webhook-ipc'
import { getWebhookSecrets, isWebhookSessionActive, recordWebhookDelivery } from './db/db-webhooks'
import { ScheduledSendService } from './session/scheduled-send-service'
import { continueAfterRestart, recordRestartResumes, settleAfterRestart } from './session/restart-resume'
import { RESTART_RESUME_FILE, type RestartResumeRecord } from '@superone/runtime/session/restart-resume'
import { publishScheduledSendNotice } from './session/scheduled-send-notice'
import { createPowerManagementService, resolveLegacyRemotePowerMode } from './power-management-service'
import { listAutomationsForProject, listAllAutomations, createAutomation as dbCreateAutomation, updateAutomation as dbUpdateAutomation, deleteAutomation as dbDeleteAutomation, getAutomation as dbGetAutomation } from './db/db-automations'
import { trace, closeTraceDb } from './agent/event-trace'
import { forwardSessionWorktreeTrace, logWorktreeWrite, setSessionWorktreeLogEmitter } from '@superone/shared/session-worktree-log'
import { forwardUiStallTrace } from '@superone/shared/ui-stall-trace'
import { RemoteControlService } from './remote/remote-control-service'
import { createSystemPowerLifecycle } from './environment/environment-connectivity-monitor'
import { readProjectPreferences, saveProjectPreferences } from './claude/claude-preferences-service'
import { onAppSettingsSaved, readAppSettings, saveAppSettings } from './app-settings-service'
import { getRemoteControlledSession } from './db/db-remote-controlled-sessions'
import { getInstallId } from './install-id'
import { reportMainException, reportProcessGone } from './crash-telemetry'
import { systemDownloadDir } from './agent/browser-download-store'
import type { DetailTarget } from '@superone/shared/environment/detail'
import type { AppSettings, CheckoutFromSourceRequest, CheckoutSource, AppSettingsPatch, TerminalEvent, GitInfoResult, ThemeMode, WindowFoldStep, WindowMiniMode } from '@superone/shared/agent-types'
import type { ModUiOp, ModUiRequest } from '@superone/shared/mod-ui'
import { windowControlIpc } from './session/control-context'
import type { SessionCallMethod, SessionCallMethods, SessionCreateRequest, SessionForkRequestInput, SessionPermissionAnswer, SessionPlanAnswer, SessionQuestionAnswer, SessionSendRequest, SessionSettingsPatch } from '@superone/shared/environment/session-requests'
import { MINI_WINDOW_SIZE } from '@superone/shared/agent-types'
import { foldWindow, unfoldWindow } from './window-fold'
import { recordBrowserHistory, suggestBrowserHistory, deleteBrowserHistory } from './browser/browser-history-service'
import { initBrowserWebmcp } from './browser/browser-webmcp'
import { getSandboxCapability, probeSandboxDependencies } from './sandbox-platform'
import { ProcessTitle, WindowRole, roleArg, glassBootArgs } from './process-titles'
import {
  GLASS_BACKGROUND,
  WINDOWS_GLASS_MATERIAL,
  glassConstructorOptions,
  isGlassPlatformSupported,
  isWindowsGlassSupported,
  windowsChromeBackground,
} from './window-glass'
import { applyLocale, getSystemLocale, getCurrentLocale, initMainI18n, t } from './i18n'
import { applyAppIcon, getAppIcon } from './app-icon'
import { imageDragThumbnail } from './start-drag'
import type { PairedDevice, CreateAutomationRequest, RemoteDeviceConfig, UpdateAutomationRequest, WorktreeActivateRequest } from '@superone/shared/agent-types'
import type { RemoteControlCallbacks } from './remote/remote-control-service'
import { markStartup } from '@superone/shared/startup-marks'
import { loadRendererPage, registerRendererProtocol, RENDERER_SCHEME, RENDERER_SCHEME_PRIVILEGES, usesRendererDevServer } from './renderer-protocol'
import { PLUGIN_SCHEME_PRIVILEGES, registerPluginProtocol } from './deepseek/plugin-protocol'
import { dshPluginRoot } from './deepseek/deepseek-runtime-host'
import { migrateRendererLocalStorage } from './renderer-storage-migration'

// ESM hoists every import above, so this lands once the main bundle has evaluated.
markStartup('main-evaluated')
setSessionWorktreeLogEmitter((line) => log.debug(line))


process.on('uncaughtException', (err: Error & { code?: string }) => {
  log.error('[main] uncaughtException', {
    name: err?.name,
    code: err?.code,
    message: err?.message,
    stack: err?.stack,
    appVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
  })
  void reportMainException('uncaught_exception', err)
})

process.on('unhandledRejection', (reason) => {
  const err = (reason ?? {}) as Error & { code?: string }
  log.error('[main] unhandledRejection', {
    name: err?.name,
    code: err?.code,
    message: err?.message ?? String(reason),
    stack: err?.stack,
    appVersion: app.getVersion(),
    platform: process.platform,
  })
  void reportMainException('unhandled_rejection', reason)
})

protocol.registerSchemesAsPrivileged([
  { scheme: 'local-file', privileges: { secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'superone-app', privileges: { secure: true, supportFetchAPI: true, corsEnabled: true, standard: true } },
  RENDERER_SCHEME_PRIVILEGES,
  MCP_APP_SCHEME_PRIVILEGES,
  PLUGIN_SCHEME_PRIVILEGES,
])

// Drives app.getPath('logs') and, on macOS, the safeStorage keychain item.
// Packaged builds already carry this via extraMetadata.productName; setting it
// here keeps unpackaged runs on the same identity.
app.setName(variant().productName)
// Children and shared runtime modules inherit the exact same personal root.
process.env.SUPERONE_VARIANT = variantId()
process.env.SUPERONE_HOME = superoneHome()
if (is.dev) {
  // Honour SUPERONE_INSTANCE here too: the e2e harness passes one expecting an
  // isolated profile, and without it a test run writes into the developer's
  // own .dev-data.
  app.setPath(
    'userData',
    packagedUserDataPath({
      appData: process.cwd(),
      dataDirName: '.dev-data',
      instance: process.env.SUPERONE_INSTANCE,
    }),
  )
} else {
  // Electron resolves userData from package.json during init, before this file
  // runs, and app.setName does not move it — the side-by-side variants only
  // stay on separate profiles because of this explicit setPath.
  //
  // stable also inherits the pre-variant `super-one` tree, so this may move it
  // first. The result is authoritative: a failed migration deliberately returns
  // the legacy path rather than let the app open an empty profile.
  const userData = resolveAndMigrateUserData({
    appData: app.getPath('appData'),
    dataDirName: variant().dataDirName,
    legacyDataDirName: variant().legacyDataDirName,
    instance: process.env.SUPERONE_INSTANCE,
  })
  app.setPath('userData', userData.path)
  if (userData.action !== 'none') {
    const detail = userData.error ? ` (${userData.error})` : ''
    const line = `[userdata] ${userData.action}: using ${userData.path}${detail}`
    if (userData.action === 'kept-legacy') log.warn(line)
    else log.info(line)
  }
}

// The lock file lives in userData, so this has to follow setPath. A second
// launch of this profile exits here, before the database and port listeners.
if (!takeSingleInstanceLock(app)) {
  log.info('[startup] another instance owns this profile; exiting')
  app.exit(0)
}

const chromiumFeatures = ['PlatformHEVCDecoderSupport']
if (readAppSettings().webmcpEnabled === true) chromiumFeatures.push('WebMCP')
app.commandLine.appendSwitch('enable-features', chromiumFeatures.join(','))

/**
 * Read-only git calls behind the polling status bar. Without a timeout a git
 * that never exits (hung `core.fsmonitor`, stalled network filesystem) leaves
 * the renderer's promise unsettled forever, and the branch chip never appears.
 */
const GIT_READ_OPTS: GitRunOptions = { timeoutMs: 20_000 }
const GIT_INFO_SLOW_MS = 3_000

const agentService = new AgentService()
onClaudeAccountsChanged(() => agentService.publishClaudeAccountsChanged())
const codexService = new CodexExperimentService()
const codexPluginsService = new CodexPluginsService(codexService)
const codexHooksService = new CodexHooksService(codexService)
const codexMarketplaceService = new CodexMarketplaceService(codexService)
setCodexServiceFactory(() => codexService)
const harnessCatalog = createHarnessCatalog(codexService)


const automationService = new AutomationService()
bindAutomationService(automationService)
// `apiProviderId` carries the session's chosen credential id (dynamic-follow: null follows the global binding).
function resolveBaseProviderConfig(provider: SessionProvider, apiProviderId: string | null = null): unknown {
  if (!provider.isBase) return provider.config
  if (provider.harnessId === 'opencode' || provider.harnessId === 'cursor') return provider.config
  if (provider.harnessId === 'dsh') {
    const base = (provider.config && typeof provider.config === 'object')
      ? provider.config as Record<string, unknown>
      : {}
    const route = resolveDshRoute(apiProviderId)
    return {
      ...base,
      provider: route.provider,
      ...(route.defaultModel ? { defaultModel: route.defaultModel } : {}),
    }
  }
  if (isAcpProtocolHarness(provider.harnessId)) {
    const base = (provider.config && typeof provider.config === 'object')
      ? provider.config as Record<string, unknown>
      : {}
    const configured = typeof base.agentId === 'string' ? base.agentId : ''
    let accountId: string | undefined
    let geminiApiProvider: ReturnType<typeof buildAntigravityGeminiProviderConfig>
    if (provider.harnessId === 'acp-antigravity') {
      accountId = antigravityAccountId(apiProviderId) ?? undefined
      if (!accountId) {
        geminiApiProvider = buildAntigravityGeminiProviderConfig(
          resolveChatService('antigravity', apiProviderId),
        )
      }
    }
    return {
      ...base,
      agentId: configured || acpAgentIdForHarness(provider.harnessId),
      ...(accountId ? { accountId } : {}),
      ...(geminiApiProvider ? { geminiApiProvider } : {}),
    }
  }
  if (provider.harnessId === 'claude') {
    const account = claudeAccountConfig(apiProviderId)
    if (account) return account
  }

  const resolved = resolveChatService(provider.harnessId, apiProviderId, {
    experimentalClaudeOpenAiChatEnabled: readAppSettings().experimentalClaudeOpenAiChatEnabled,
  })
  if (!resolved) return provider.config

  if (resolved.protocol === 'openai-chat') {
    const name = resolved.brand
    const modelMapping = resolved.modelMapping ?? {}
    const prefixed: Record<string, { id: string; name?: string; description?: string }> = {}
    for (const [bucket, slot] of Object.entries(modelMapping)) {
      if (slot) prefixed[bucket] = { ...slot, id: `${name},${slot.id}` }
    }
    const transformersRaw = (resolved.extraEnv ?? {})[PROXY_TRANSFORMERS_ENV] ?? 'openai,reasoning'
    const apiBase = resolved.baseUrl.replace(/\/$/, '')
    const proxy: ProxyUpstream = {
      name,
      api_base_url: `${apiBase}/chat/completions`,
      api_key: resolved.apiKey,
      models: Object.values(modelMapping).map((s) => s?.id).filter(Boolean) as string[],
      transformerUse: transformersRaw.split(',').map((t) => t.trim()).filter(Boolean),
    }
    const env: Record<string, string> = claudeThirdPartyEnv(resolved)
    for (const [key, value] of Object.entries(resolved.extraEnv ?? {})) {
      if (key !== PROXY_TRANSFORMERS_ENV) env[key] = value
    }
    Object.assign(env, expandProviderModelEnv(prefixed))
    return {
      baseUrl: undefined,
      extraEnv: Object.keys(env).length > 0 ? env : undefined,
      proxy,
    }
  }

  const env = buildClaudeEnv(resolved)
  const { ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL, ...extraEnv } = env
  return {
    apiKey: ANTHROPIC_API_KEY,
    baseUrl: ANTHROPIC_BASE_URL,
    extraEnv: Object.keys(extraEnv).length > 0 ? extraEnv : undefined,
  }
}

/** Cheap prefix check before a bot lookup: every bot home lives under it. */
function isUnderBotsRoot(path: string | undefined): boolean {
  return !!path && path.startsWith(`${botsRoot(superoneHome())}${pathSep}`)
}

const sessionManager = new SessionManagerImpl({
  resolveProviderConfig: resolveBaseProviderConfig,
  getProjectExtraDirs,
  takeTurnContext: (sessionId) => {
    const owner = getBotService()?.sessionBot(sessionId)
    return owner && !owner.review && owner.role === 'home' ? takeDigestContext(owner.bot.id) : undefined
  },
  resolveBotLaunch: ({ sessionId, projectPath, botId }) => {
    const bots = getBotService()
    if (!bots || (!botId && !isUnderBotsRoot(projectPath))) return null
    const owner = bots.sessionBot(sessionId, projectPath)
    if (!owner || (botId && owner.bot.id !== botId)) return null
    if (!owner.review && owner.bot.homePath && owner.bot.spec) botToolsReloader?.recordLaunch(sessionId, owner.bot.homePath, owner.bot.spec.runtime.harnessId)
    return buildBotLaunch({
      bot: owner.bot,
      role: owner.role,
      review: owner.review,
      superoneHome: superoneHome(),
      memoryIndex: buildBotMemoryIndex,
      mainProjectPaths: owner.bot.isMain ? getRecentFolders().map((f) => f.path) : undefined,
    })
  },
  resolveBotAdditionalDirs: ({ sessionId, projectPath, botId }) => {
    const bots = getBotService()
    if (!bots || (!botId && !isUnderBotsRoot(projectPath))) return undefined
    const owner = bots.sessionBot(sessionId, projectPath)
    if (!owner || (botId && owner.bot.id !== botId)) return undefined
    if (!owner.bot.spec || !owner.bot.homePath) return undefined
    if (!HARNESS_CAPABILITIES[owner.bot.spec.runtime.harnessId]?.supportsAdditionalDirs) return undefined
    return botAdditionalDirectories({
      bot: owner.bot,
      role: owner.role,
      review: owner.review,
      superoneHome: superoneHome(),
      mainProjectPaths: owner.bot.isMain ? getRecentFolders().map((f) => f.path) : undefined,
    })
  },
  onSessionStateChange: (snapshot) => {
    // Do not swallow errors: Session clears dirty ids only after a successful
    // return from this hook. Rethrow so notifyStateChange retains dirty state.
    saveSessionStateBySid({
      sid: snapshot.sid,
      projectPath: snapshot.projectPath,
      providerId: snapshot.providerId,
      messages: snapshot.messages,
      totalCostUsd: snapshot.totalCostUsd,
      contextTokens: snapshot.contextTokens,
      title: snapshot.title ?? undefined,
      isWorktree: snapshot.isWorktree,
      worktreePath: snapshot.worktreePath,
      gitBranch: snapshot.gitBranch,
      apiProviderId: snapshot.apiProviderId,
      acpAgentId: snapshot.acpAgentId,
      selectedModel: snapshot.selectedModel,
      selectedEffort: snapshot.selectedEffort,
      codexServiceTier: snapshot.codexServiceTier,
      providerSessionId: snapshot.providerSessionId,
      messagePersistMode: snapshot.messagePersistMode,
    })
    // A session the user started in a bot's home is that bot's next Home Thread.
    if (isUnderBotsRoot(snapshot.projectPath)) getBotService()?.claimSession(snapshot.sid, snapshot.projectPath)
  },
  onProviderSessionIdChange: (sid, providerSessionId) => {
    try {
      const updated = updateProviderSessionId(sid, providerSessionId)
      if (!updated) {
        // Common for draft sessions: prewarm resolves the Grok id before the
        // first message creates the sessions row. saveSessionStateBySid will
        // write it on the next state change.
        log.debug(
          '[sessionManager] updateProviderSessionId no row yet sid=%s providerSessionId=%s',
          sid,
          providerSessionId,
        )
      }
    } catch (err) {
      log.warn('[sessionManager] updateProviderSessionId failed:', err)
    }
  },
  loadSession: (sessionId) => {
    const loaded = loadSessionStateBySid(sessionId)
    if (!loaded) return null
    const collaborationConfig = getSessionCollaborationRunConfig(sessionId)
    const providerSessionId = resolveProviderSessionIdForResume(loaded.record, loaded.messages)
    if (providerSessionId && providerSessionId !== loaded.record.providerSessionId) {
      updateProviderSessionId(sessionId, providerSessionId)
      log.info(
        '[sessionManager] repaired providerSessionId from message metadata sid=%s providerSessionId=%s',
        sessionId,
        providerSessionId,
      )
    }
    return {
      projectPath: loaded.record.projectPath,
      providerId: loaded.record.providerId,
      providerSessionId,
      messages: loaded.messages,
      totalCostUsd: loaded.record.totalCostUsd,
      contextTokens: loaded.record.contextTokens,
      title: loaded.record.title,
      worktreePath: loaded.record.worktreePath,
      gitBranch: loaded.record.gitBranch,
      apiProviderId: loaded.record.apiProviderId,
      acpAgentId: loaded.record.acpAgentId,
      selectedModel: loaded.record.selectedModel,
      selectedEffort: loaded.record.selectedEffort,
      permissionMode: collaborationConfig?.permissionMode,
      sandboxMode: collaborationConfig?.sandboxMode,
      codexServiceTier: collaborationConfig?.codexServiceTier ?? loaded.record.codexServiceTier,
      codexPermissionPreset: collaborationConfig?.codexPermissionPreset,
      systemPromptAppend: getSessionCollaborationSystemPrompt(sessionId)
        ?? getRemoteControlledSession(sessionId)?.controller.systemPromptAppend
        ?? undefined,
      seenCompletedMessageId: loaded.record.seenCompletedMessageId,
      pendingForkPreamble: loaded.record.forkMeta?.pendingPreamble ?? null,
    }
  },
  onForkPreambleConsumed: (sessionId) => {
    try {
      clearSessionForkPreamble(sessionId)
    } catch (err) {
      log.warn('[sessionManager] clearSessionForkPreamble failed:', err)
    }
  },
  onSeenReceipt: (sessionId, receipt) => {
    try {
      setSessionSeenReceipt(sessionId, receipt)
    } catch (err) {
      log.warn('[sessionManager] setSessionSeenReceipt failed:', err)
    }
  },
  isBotControlledSession: (sessionId) => isBotControlledSession(sessionId),
  getActiveProvider: (harnessId, apiProviderId) => {
    if (isAcpProtocolHarness(harnessId) || harnessId === 'opencode' || harnessId === 'cursor') return null
    return buildRemoteActiveService(resolveChatService(harnessId, apiProviderId ?? null, {
      experimentalClaudeOpenAiChatEnabled: readAppSettings().experimentalClaudeOpenAiChatEnabled,
    }), harnessId)
  },
  getActiveDefaultApiProviderId: (harnessId) => {
    if (harnessId === 'acp-antigravity') {
      return getBinding('chat:antigravity')?.credentialId ?? antigravityAccountStore().defaultProviderId()
    }
    if (isAcpProtocolHarness(harnessId) || harnessId === 'opencode' || harnessId === 'cursor') return null
    if (harnessId === 'dsh') return getBinding('chat:dsh')?.credentialId ?? null
    return getBinding(harnessId === 'codex' ? 'chat:codex' : 'chat:claude')?.credentialId
      ?? (harnessId === 'codex' ? codexAccountStore().defaultProviderId() : claudeAccountStore().defaultProviderId())
  },
  onBeforeInterrupt: (sessionId) => {
    clearAllGates()
    clearSessionPendingMiniAppCalls(sessionId)
  },
  onSessionDisposed: (sessionId) => {
    mainPluginHost.services.get(ReviewServiceToken)?.cleanupSession(sessionId)
  },
})
let botReviewer: BotReviewer | null = null
let botToolsReloader: BotToolsReloader | null = null
setHostConfirmWaitsForever((emitter) => {
  const id = (emitter as { id?: unknown }).id
  return typeof id === 'string' && isUnderBotsRoot((emitter as { projectPath?: string }).projectPath) && !!getBotService()?.sessionBot(id)
})
configureBotService({
  superoneHome,
  onCreated: (row) => {
    const bots = getBotService()
    if (bots) void triggerBotBirthGreeting({ bots, sessions: sessionManager }, row)
  },
  onHarnessChange: (homePath, from, to) => { copyBotMcpServers(homePath, from, to) },
  detachWorkSessions: async (sessionIds) => {
    const { detachBotWorkSession } = await import('./bots/bot-work')
    for (const sessionId of sessionIds) detachBotWorkSession(sessionId)
  },
  onHomeRemoved: (spec) => {
    void import('./bots/bot-checkouts').then(({ pruneBotCheckouts }) => pruneBotCheckouts(spec))
      .catch((err) => log.warn('[bots] pruning the checkouts of %s failed: %s', spec.name, String(err)))
  },
  clearBrowserProfile: (profileId) => clearBrowserProfileData(profileId, true),
  afterRotate: (_botId, from, to) => { collaborationStore().continueSession(from, to) },
  ...botPauseHooks({ host: sessionManager, wakes: () => collaborationWakeQueue(sessionManager), requests: getBotWorkRequests }),
  beforeRotate: (botId, homeSessionId) => {
    const bot = getBotRow(botId)
    if (bot) void botReviewer?.review(bot, homeSessionId, 'rotation')
  },
  isEnabled: () => readAppSettings().experimentalBotsEnabled === true,
  isHarnessDisabled: (harnessId) => !getHarnessManager().get(harnessId).enabled,
  defaultHarness: () => {
    const settings = readAppSettings()
    const harnesses = getHarnessManager()
    const enabled = (id: string | undefined): id is HarnessId =>
      Boolean(id && (BOT_HARNESS_IDS as readonly string[]).includes(id) && harnesses.get(id as HarnessId).enabled)
    const suggested = settings.suggestionHarness?.provider
    if (enabled(suggested)) return suggested
    for (const key of settings.harnessOrder ?? []) {
      const id = key.startsWith('acp:') ? `acp-${key.slice(4)}` : key
      if (enabled(id)) return id
    }
    return BOT_HARNESS_IDS.find((id) => harnesses.get(id).enabled) ?? 'claude'
  },
  getSession: (sessionId) => sessionManager.getSession(sessionId),
  disposeSession: (sessionId) => sessionManager.disposeSession(sessionId),
  sendToSession: async (sessionId, content, clientMessageId) => {
    const session = sessionManager.getSession(sessionId) ?? await sessionManager.resumeSession(sessionId, { passive: true })
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    await session.send({ content, clientMessageId, priority: 'next' })
  },
})
botReviewer = new BotReviewer({ sessions: sessionManager, bots: getBotService()!, superoneHome, remoteThread: (bot, sessionId) => nodeReviewThread(bot, sessionId, superoneHome), baselines: { get: botReviewBaseline, set: setBotReviewBaseline } })
const botVoiceCoordinator = new BotVoiceCoordinator({
  sessions: sessionManager,
  bots: getBotService()!,
  reviewer: botReviewer,
})
setBotVoiceCoordinator(botVoiceCoordinator)
sessionManager.realtimeVoice.onCallLifecycle((ev) => {
  if (ev.type === 'started') botVoiceCoordinator.handleCallStarted(ev.sessionId)
  else botVoiceCoordinator.handleCallEnded(ev.sessionId)
})
botToolsReloader = new BotToolsReloader({
  bots: getBotService()!,
  sessions: sessionManager,
  syncMiniApps: syncBotMiniApps,
  resolveServerSecrets: (botId, configs) => resolveBotMcpSecrets(botId, configs),
})
BotToolsReloader.setInstance(botToolsReloader)
setBotMcpSecretResolver((botId, configs) => resolveBotMcpSecrets(botId, configs))
setBotSecretRevisionResolver((botId, names) => botSecretRevision(botId, names))
setRoomFloor(new RoomFloor({
  sessions: sessionManager,
  bots: getBotService()!,
  onChanged: (roomId) => safeSend(BOT_CHANNELS.roomsChanged, roomId),
  seats: botRoomSeats(localRoomSeats({ sessions: sessionManager, bots: getBotService()! }), superoneHome),
}))
// A room made before two bots were required, or left with one by an earlier version, is deleted.
if (getBotService()?.isEnabled()) void getRoomFloor()?.closeUnderfilled().catch((err: unknown) => log.warn('[rooms] removing rooms with one bot failed: %s', String(err)))
const botWorkRequests = new BotWorkRequests({
  sessions: sessionManager,
  bots: getBotService()!,
  wake: (sessionId, notificationId, text) => collaborationWakeQueue(sessionManager).enqueue(sessionId, notificationId, text),
  cancelWakes: (sessionId, prefix) => collaborationWakeQueue(sessionManager).cancelQueued(sessionId, { prefixes: [prefix] }),
})
botWorkRequests.start()
setBotWorkRequests(botWorkRequests)
setReactionsChangedListener((sessionId) => safeSend(BOT_CHANNELS.reactionsChanged, sessionId))
setSandboxManager(createSandboxManager({
  superoneHome,
  cliVersion: () => app.getVersion(),
  host: async () => (await import('./environment')).getEnvironmentHost(),
  onChanged: () => notifyBotList(),
  // A sandbox whose bot has a routine switched on stays up for it; a paused bot runs none.
  hasSchedule: async ({ botId, environmentId }) => {
    const bot = getBotRow(botId)
    if (!bot || !getBotService()?.canRun(bot)) return false
    return (await import('./bots/bot-node-routines')).nodeBotHasEnabledRoutine(bot, environmentId)
  },
  canRun: (bot) => getBotService()?.isEnabled() === true && getBotService()!.canRun(bot),
  warn: (message) => log.warn('[bots] %s', message),
}))
// Backends are probed only when a sandbox bot exists, and off the startup path. Sandboxes with routines to run are started then.
setTimeout(() => {
  if (readAppSettings().experimentalBotsEnabled === true && listBotRows().some((bot) => bot.spec?.computer.kind === 'sandbox')) {
    void getSandboxManager()?.startIdleTimer().catch((err) => log.warn('[bots] sandbox idle timer: %s', String(err)))
  }
}, 15_000).unref?.()
// A bot's sessions browse in the bot's own profile, and on a node or in a sandbox never drive the user's own Chrome.
setBrowserSessionPolicy((sessionId) => import('./bots/bot-browser').then(({ browserSessionPolicy }) => browserSessionPolicy(sessionId)))
// A bot operates apps on this computer and takes a device only as the user allowed for that bot; the user's own standing approvals are not a bot's.
setComputerUseGrantScopes(botComputerScopes(() => macBundleIdentifier() ?? (process.platform === 'darwin' ? 'com.github.Electron' : null)))
setDeviceAgentGrantsResolver(botDeviceGrants)
// A bot on a node or in a sandbox acts on its own computer and its own session: not on this desktop's settings, files or other sessions.
setHostToolReach(botDesktopReach(() => import('./environment/bot-node-port').then(({ environmentHostBotReachDeps }) => environmentHostBotReachDeps())))
setOtherMachinesPolicy(botSessionRecordsRefusal)
setBotToolScopeResolver((sessionId) => {
  const owner = getBotService()?.isEnabled() ? getBotService()!.sessionBot(sessionId) : null
  return owner && !owner.review && owner.bot.homePath && owner.bot.spec
    ? { botId: owner.bot.id, home: owner.bot.homePath, harnessId: owner.bot.spec.runtime.harnessId }
    : null
})
const mainPluginHost = getMainPluginHost()
mainPluginHost.mount(createReviewMainPlugin({ sessionManager }))
let nodeOwnsSchedules: (connectionId: string) => boolean = () => false
const scheduledSendService = new ScheduledSendService({
  nodeOwnsSchedules: connectionId => nodeOwnsSchedules(connectionId),
  sessionManager,
  broadcast: (sessionId, scheduled, delivered) => {
    safeSend(AgentIpcChannels.SCHEDULED_SEND_CHANGED, { sessionId, scheduled, delivered })
    publishScheduledSendNotice(sessionEvents, sessionId, scheduled, delivered)
  },
  resumeDefaults: () => agentService.readDefaultSessionPrefs(),
  sendRemote: async ({ target, sessionId, text, images, clientMessageId, onAccepted }) => {
    const remote = parseRemoteProjectKey(target.projectKey)
    if (!remote) throw new Error(`not a remote project key: ${target.projectKey}`)
    const { getEnvironmentHost } = await import('./environment')
    // No optimistic bubble exists for a send nobody typed just now, so the node echoes it.
    return getEnvironmentHost().sendSessionMessage(remote.connectionId, {
      ...target.turn,
      sessionId,
      text,
      ...(images.length > 0 ? { images } : {}),
      clientMessageId,
      projectPath: target.projectKey,
      echoUserMessage: true,
      onAccepted,
    })
  },
})
function openMiniAppForm(request: MiniAppInputRequest) {
  return openMiniAppInputRequest({
    getSession: (sessionId) => sessionManager.getSession(sessionId) ?? null,
    sessionsAuthorizingApp,
  }, { ...request, appName: request.appName ?? miniAppHostName(request.projectDir, request.appId) })
}
const powerManagementService = createPowerManagementService()

function getRestartResumePath(): string {
  return join(app.getPath('userData'), RESTART_RESUME_FILE)
}

/** Turns an update restart cut off, settled at startup and continued once sessions can run. */
let restartedTurns: RestartResumeRecord | null = null

function getRemoteConfigPath(): string {
  return join(app.getPath('userData'), 'remote-config.json')
}

function readRemoteConfig(): RemoteDeviceConfig | null {
  try {
    const raw = JSON.parse(readFileSync(getRemoteConfigPath(), 'utf-8')) as Record<string, unknown>
    const { preventSleep: _legacyPreventSleep, ...config } = raw
    return rotateLegacyRemoteRoot({ relayUrl: '', ...config } as RemoteDeviceConfig)
  } catch {
    return null
  }
}

/**
 * Phones paired before per-device channel keys hold the old shared secret
 * itself. It becomes the root every new phone secret derives from only after
 * a rotation; otherwise an old phone could derive any new phone's secret. The
 * old pairings stop working and show as needing a re-pair.
 */
function rotateLegacyRemoteRoot(config: RemoteDeviceConfig): RemoteDeviceConfig {
  if (config.channelScheme === REMOTE_CHANNEL_SCHEME) return config
  const rotated: RemoteDeviceConfig = { ...config, masterSecret: randomBytes(32).toString('hex'), channelScheme: REMOTE_CHANNEL_SCHEME }
  writeFileSync(getRemoteConfigPath(), JSON.stringify(rotated))
  log.info('[RemoteControl] rotated the remote root secret for per-device channel keys; earlier phone pairings must re-pair')
  return rotated
}

function migrateLegacyRemotePowerMode(): AppSettings {
  const current = readAppSettings()
  try {
    const path = getRemoteConfigPath()
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>
    if (!Object.hasOwn(raw, 'preventSleep')) return current

    const migratedMode = resolveLegacyRemotePowerMode(current.powerMode, raw.preventSleep)
    const next = migratedMode === current.powerMode
      ? current
      : saveAppSettings({ powerMode: migratedMode })
    delete raw.preventSleep
    writeFileSync(path, JSON.stringify(raw))
    if (migratedMode !== current.powerMode) {
      log.info('[power] migrated Remote Control preventSleep to global idle-sleep mode')
    }
    return next
  } catch {
    // Missing or invalid legacy Remote Control config needs no migration.
  }
  return current
}
/**
 * Every event in main leaves through this hub; the consumers below are the
 * whole routing table (who receives which source).
 */
const sessionEvents = new SessionEventHub()
/**
 * What frontends see: every event is also published to its topic, and the
 * renderer and each phone receive the topics they follow.
 */
const topics = createDesktopTopicHub()
const localEnvironmentId = localSessionEnvironmentId()
const topicRecovery = new LocalTopicRecovery(localEnvironmentId, (terminalId) => terminalManager.get(terminalId)?.outputSequence ?? null)
sessionManager.onAny((sessionId, event, replay) => sessionEvents.publish({ event, source: 'session', sessionId, replay }))
recordHubEvents(sessionEvents, (sessionId) => sessionManager.getSession(sessionId) ?? undefined)
sessionEvents.subscribe({
  name: 'session-bookkeeping',
  sources: ['session'],
  replay: false,
  deliver: ({ event, sessionId }) => {
    const sid = sessionId!
    if (
      event.type === 'realtime_started'
      || event.type === 'realtime_transcript_item'
      || event.type === 'realtime_closed'
    ) {
      try {
        applyRealtimeTimelineEvent(sid, event)
      } catch (err) {
        log.warn('[realtime] failed to persist timeline sid=%s: %s', sid, err instanceof Error ? err.message : String(err))
      }
    }
    if (event.type === 'permission_request') {
      const alive = !!mainWindow && !mainWindow.isDestroyed()
      log.info('[hub] permission_request sid=%s projectPath=%s windowAlive=%s requestId=%s',
        sid, event.projectPath ?? '(none)', alive, event.request.requestId)
    }
  },
})
sessionEvents.subscribe({
  name: 'automations',
  sources: ['session', 'environment', 'draft', 'list', 'remote-update'],
  replay: true,
  // Drafts reach automations as rows; the change notice needs no attachment bytes.
  deliver: ({ event }) => agentService.notifyEventSubscribers(
    event.type === 'draft_changed' && event.draft ? { ...event, draft: withoutDraftAttachmentBytes(event.draft) } : event,
  ),
})
sessionEvents.subscribe({
  // A bot's row shows working / waiting for you; those follow its Home Thread's turn.
  name: 'bots',
  sources: ['session'],
  replay: false,
  deliver: ({ event, sessionId }) => {
    // Context usage and compaction carry no project path; the reviewer checks the owner on idle.
    if ((event.type === 'message_usage' || event.type === 'compact_boundary') && sessionId) {
      botReviewer?.observe(sessionId, event)
      return
    }
    if (event.type !== 'status_change' && event.type !== 'permission_request' && event.type !== 'interaction_resolved') return
    if (!isUnderBotsRoot((event as { projectPath?: string }).projectPath)) return
    notifyBotList()
    if (sessionId) botReviewer?.observe(sessionId, event)
    if (sessionId) botToolsReloader?.observe(sessionId, event)
  },
})
sessionEvents.subscribe({
  name: 'scheduled-send',
  sources: ['session', 'remote-node'],
  replay: false,
  deliver: ({ event, sessionId }) => {
    const sid = sessionId ?? event.sessionId
    if (sid) scheduledSendService.observe(sid, event)
  },
})
sessionEvents.subscribe({
  name: 'notifications',
  sources: ['session', 'environment', 'draft', 'presence', 'settings', 'remote-update', 'remote-node'],
  replay: true,
  deliver: ({ event }) => notificationService.handleEvent(event),
})
sessionEvents.subscribe({
  name: 'topics',
  sources: ['session', 'environment', 'draft', 'list', 'presence', 'settings', 'remote-node', 'remote-update'],
  replay: true,
  deliver: (hubEvent) => publishHubEvent(topics, hubEvent, {
    localEnvironmentId,
    recovery: topicRecovery,
    getSession: (sessionId) => sessionManager.getSession(sessionId),
    spawnParentOf,
  }),
})
const rendererInterest = new RendererInterest(topics.open({
  id: 'renderer',
  policy: deliveryPolicy('ipc', 'desktop'),
  sink: {
    deliver: (_topic, item) => {
      if (item.kind === 'agent') rendererAgentEventTransport.push(item.event)
      else safeSend(AgentIpcChannels.TERMINAL_EVENT, item.event)
    },
  },
}), localEnvironmentId)
const rendererInterestWindows = new Set<number>()
agentService.setSessionForegroundListener((windowId, ref, foreground, sender) => {
  if (!rendererInterestWindows.has(windowId)) {
    rendererInterestWindows.add(windowId)
    sender.once('destroyed', () => {
      rendererInterestWindows.delete(windowId)
      // A closed window never runs its views' cleanup; release what it still showed.
      for (const shown of rendererInterest.closeWindow(windowId)) sessionManager.setSessionForeground(shown.sessionId, false)
    })
  }
  rendererInterest.setShown(windowId, ref, foreground)
  // A remote session on screen is read on its machine too (a local one marks itself through setForeground).
  if (foreground && ref.environmentId !== localEnvironmentId) environmentBridgeHost?.remoteSessionShown(ref.environmentId, ref.sessionId)
})
/** A terminal event to the frontends following its terminal; responses with no terminal go to the windows. */
function publishTerminalEvent(event: TerminalEvent): void {
  const topic = topicOfTerminalEvent(event, localEnvironmentId)
  if (topic) topics.publish(topic, { kind: 'terminal', event })
  else safeSend(AgentIpcChannels.TERMINAL_EVENT, event)
}
sessionEvents.subscribe({
  // A sandbox stays up while its node's sessions stream to this desktop.
  name: 'bot-sandboxes',
  sources: ['remote-node'],
  replay: false,
  deliver: ({ event }) => {
    const projectPath = (event as { projectPath?: string }).projectPath
    const remote = projectPath ? parseRemoteProjectKey(projectPath) : null
    if (remote) getSandboxManager()?.touch(remote.connectionId)
  },
})
sessionEvents.subscribe({
  name: 'remote-mcp-apps',
  sources: ['remote-node'],
  replay: false,
  deliver: ({ event }) => observeRemoteMcpAppEvent(event),
})
const deviceRegistry = new DeviceRegistry(sessionManager)
const remoteCallbacks: RemoteControlCallbacks = {
  hostInfo: () => ({ appVersion: app.getVersion(), protocol: PROTOCOL_GENERATION.current, environmentId: localEnvironmentId }),
  openPhoneConnection: link => deferredPhoneConnection(link, async () => {
    await ensurePhoneDomain()
    return nativePhoneOpen!(link)
  }),
  onClientRegistered: ({ deviceName, deviceId, transport, firstConnect }) => {
    const name = recordPairedDeviceSeen(deviceId, deviceName)
    safeSend(AgentIpcChannels.REMOTE_DEVICE_STATUS_CHANGED, { id: deviceId, online: true, name, transport, firstConnect })
  },
  onClientDisconnected: ({ deviceId }) => {
    releaseMcpAppRequester({ kind: 'mobile', deviceId })
    safeSend(AgentIpcChannels.REMOTE_DEVICE_STATUS_CHANGED, { id: deviceId, online: false })
    sessionManager.realtimeVoice.disconnected(deviceId)
    deviceRegistry.handleDeviceDisconnected(deviceId)
  },
  onPairingCodeReceived: ({ code, deviceName }) => {
    safeSend(AgentIpcChannels.REMOTE_PAIRING_CODE_RECEIVED, { code, deviceName })
  },
  onPairingExpired: () => {
    safeSend(AgentIpcChannels.REMOTE_PAIRING_EXPIRED)
  },
  onPairingConfirmed: ({ mobileDeviceId, deviceName, keyId }) => {
    upsertPairedDevice(mobileDeviceId, deviceName, keyId)
    safeSend(AgentIpcChannels.REMOTE_DEVICE_STATUS_CHANGED, { id: mobileDeviceId, online: false })
  },
  onPairingAlreadyPaired: ({ deviceName }) => {
    safeSend(AgentIpcChannels.REMOTE_PAIRING_ALREADY_PAIRED, { deviceName })
  },
  onRelayStatusChanged: (connected) => {
    safeSend(AgentIpcChannels.REMOTE_RELAY_STATUS, connected)
    if (connected) {
      void webhookService.syncRelayRoutes()
    }
  },
  onWebhookRequest: (frame) =>
    webhookService.handleRelayWebhookFrame(frame as unknown as RelayWebhookRequestFrame) as unknown as Promise<Record<string, unknown>>,
  onWebhookSynced: (tokens) => {
    webhookService.cacheSyncedTokens(tokens)
  },
  onLanStatusChanged: (active) => {
    safeSend(AgentIpcChannels.REMOTE_LAN_STATUS, active)
  },
  onLanUploadProgress: (info) => mobileReceiveService.handleLanUploadProgress(info),
  pairedPhones: {
    byKey: (keyId) => findPairedPhone({ keyId }),
    byId: (id) => findPairedPhone({ id }),
  },
}
declare const __CF_RELAY_URL__: string
const remoteControlService = new RemoteControlService(__CF_RELAY_URL__, remoteCallbacks)
const webhookSessionSender = createWebhookSessionSender({
  getSession: (sessionId) => sessionManager.getSession(sessionId),
  resumeSession: (sessionId, opts) => sessionManager.resumeSession(sessionId, opts),
  isSessionActive: isWebhookSessionActive,
  subscribeEvents: (cb) => agentService.addEventSubscriber(cb),
  onError: (sessionId, err) => log.warn('[WebhookService] deferred session delivery failed for %s:', sessionId, err),
})
const webhookService = new DesktopWebhookService({
  triggerAutomation: (input) => automationService.triggerFromWebhook(input),
  sendToSession: (input) => webhookSessionSender.send(input),
  isSessionActive: isWebhookSessionActive,
  selfEnvironmentId: () => localEnvironmentId,
  remoteDispatch: createRemoteWebhookDispatch(async (environmentId) => {
    const { getEnvironmentHost } = await import('./environment')
    const host = getEnvironmentHost()
    const meshLink = await Promise.resolve(host?.meshMemberLink(environmentId)).catch(() => null)
    if (meshLink && 'rpc' in meshLink && typeof meshLink.rpc === 'function') {
      return {
        rpc: <T = unknown>(method: string, payload?: unknown, target?: string) =>
          meshLink.rpc(method, payload, target) as Promise<T>,
      }
    }
    try {
      const dialed = host?.memberLinks.current()?.link(environmentId)
      if (dialed?.client && typeof dialed.client.rpc === 'function') {
        return {
          rpc: <T = unknown>(method: string, payload?: unknown, target?: string) =>
            dialed.client.rpc<T>(method, payload, target),
        }
      }
    } catch {
      void 0
    }
    if (!host) return null
    return {
      rpc: <T = unknown>(method: string, payload?: unknown) => host.rpcToEnvironment<T>(environmentId, method, payload),
    }
  }),
  getRelayContext: () => remoteControlService.getWebhookRelayContext(),
  sendWebhookSync: (hookIds) => remoteControlService.sendWebhookSync(hookIds),
  resolveSecrets: (webhookId, secretNames) => getWebhookSecrets(webhookId, secretNames),
  recordDelivery: (entry) => recordWebhookDelivery(entry),
  getMainWindow: () => mainWindow,
})
bindWebhookService(webhookService)
let mainWindow: BrowserWindow | null = null
function revealMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  revealPrimaryWindow(app, mainWindow)
}
watchSecondInstance(app, revealMainWindow)
const pendingClosePrompts = new Map<string, (response: import('@superone/shared/agent-types').WindowClosePromptResponse | null) => void>()

ipcMain.handle(
  AgentIpcChannels.WINDOW_CLOSE_PROMPT_RESPOND,
  (_event, response: import('@superone/shared/agent-types').WindowClosePromptResponse) => {
    const resolve = pendingClosePrompts.get(response.requestId)
    if (!resolve) return
    pendingClosePrompts.delete(response.requestId)
    resolve(response)
  },
)

const trayController = createTrayController({
  platform: process.platform,
  isE2E: Boolean(process.env.SUPERONE_E2E),
  productName: variant().productName,
  getIconPath: () => resolveTrayIconPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    variantIcon: variant().icon,
    customAppIconPath: readAppSettings().customAppIconPath,
  }),
  readCloseAction: () => readAppSettings().closeAction,
  revealMainWindow,
  isQuitting: () => quitting,
  isInstallingUpdate,
  hasRunningWork: () => agentService.hasRunningSessions() || hasActiveMiniAppHosts(),
  performQuit,
  promptInRenderer: (request) => {
    if (process.platform === 'darwin') return Promise.resolve(null)
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow()
    }
    const target = mainWindow
    if (!target || target.isDestroyed() || target.webContents.isDestroyed() || target.webContents.isLoading()) {
      return Promise.resolve(null)
    }
    revealPrimaryWindow(app, target)
    return new Promise((resolve) => {
      pendingClosePrompts.set(request.requestId, resolve)
      target.webContents.send(AgentIpcChannels.WINDOW_CLOSE_PROMPT, request)
    })
  },
  onError: (err) => log.error('[tray] failed to initialize tray', err),
})
const miniAppSessionRefs = new Map<string, Set<string>>()
const allWindows = new Set<BrowserWindow>()
const sessionWindows = new Map<string, BrowserWindow>()
let currentThemeMode: ThemeMode = 'system'
let currentDarkTheme = true

const sessionWindowKey = (projectPath: string, sessionId: string): string =>
  `${projectPath}::${sessionId}`


/**
 * Windows that were shrunk into a mini session window in place ("Convert to Mini
 * Window" in the chat header menu) rather than spawned as one. Holds what it takes
 * to grow them back; weak so a closed window is not retained.
 */
const convertedMiniWindows = new WeakMap<
  BrowserWindow,
  {
    bounds: Electron.Rectangle
    minSize: [number, number]
    wasMaximized: boolean
    mode: WindowMiniMode
    /** The fold's choreography, kept so the unfold can retrace it edge for edge. */
    steps: WindowFoldStep[]
    trail: Electron.Rectangle[]
  }
>()

function getMainWindow(): BrowserWindow {
  if (!mainWindow) throw new Error('Main window not created yet')
  return mainWindow
}

function safeSend(channel: string, ...args: unknown[]): void {
  for (const win of allWindows) {
    if (!win.isDestroyed()) win.webContents.send(channel, ...args)
  }
}

// Every committed settings write reaches renderer subscribers, including
// writers outside `applyAppSettingsPatch` and a patch whose side effects fail.
onAppSettingsSaved((settings) => safeSend(AgentIpcChannels.APP_SETTINGS_CHANGED, settings))

function listComputerUseDisplays(): ComputerUseDisplayInfo[] {
  if (process.platform !== 'darwin') return []
  const primaryId = screen.getPrimaryDisplay().id
  return screen.getAllDisplays().map((display, index) => ({
    id: String(display.id),
    name: display.label || `Display ${index + 1}`,
    primary: display.id === primaryId,
    internal: display.internal === true,
  }))
}

function pushComputerUseDisplaysChanged(): void {
  safeSend(AgentIpcChannels.COMPUTER_USE_DISPLAYS_CHANGED)
}

// Computer Use keeps capture in the signed helper, while the visible PiP belongs to
// the session renderer alongside browser and device previews.
void Promise.all([
  import('./computer-use/viewfinder'),
  import('./computer-use/platform/macos-helper-client'),
]).then(([viewfinder, helper]) => {
  const {
    forwardComputerUseViewfinderFrame,
    setComputerUseViewfinderClaimSink,
    setComputerUseViewfinderFrameSink,
  } = viewfinder
  setComputerUseViewfinderClaimSink((claim) => {
    safeSend(AgentIpcChannels.COMPUTER_USE_VIEWFINDER_CLAIM, claim)
  })
  setComputerUseViewfinderFrameSink((frame) => {
    safeSend(AgentIpcChannels.COMPUTER_USE_VIEWFINDER_FRAME, frame)
  })
  helper.getSharedHelperClient().onEvent(forwardComputerUseViewfinderFrame)
})

// Device PiP claims do not depend on the macOS Computer Use helper. Register them
// independently so a helper import/startup failure cannot silence mobile previews.
void import('./device-agent').then(({ setDeviceAgentViewfinderClaimSink }) => {
  setDeviceAgentViewfinderClaimSink((claim) => {
    safeSend(AgentIpcChannels.ENVIRONMENT_DEVICE_VIEWFINDER_CLAIM, claim)
  })
})

/** The renderer connection's `local` tier: batching and Codex item patches. */
const rendererAgentEventTransport = createLocalDelivery((events) => {
  safeSend(AgentIpcChannels.EVENT, events)
})

/**
 * Windows matches a toast against the installer-created shortcut's
 * AppUserModelID, and NSIS writes that shortcut from `appId`. Deriving both
 * from the variant keeps them in sync; a hardcoded id would make the alpha
 * build's notifications share identity with stable and replace them.
 */
const WINDOWS_APP_USER_MODEL_ID = variant().appId

/**
 * Human-intervention notifications. Registered channels are pure transports;
 * the policy (settings, dedupe, focus suppression) lives in the service, so a
 * future mobile-push channel is `registerChannel` and nothing else.
 */
const notificationService = new NotificationService({
  readSettings: () => readAppSettings().notifications,
  // Whole-app focus: if any SuperOne window has focus the in-app UI already
  // shows the request, and an OS banner would only duplicate it.
  isAppFocused: () => [...allWindows].some((win) => !win.isDestroyed() && win.isFocused()),
  hasMobileOnline: () => remoteControlService.hasReachableDevice(),
  describeSession: createNotificationSessionResolver({
    getHost: async () => (await import('./environment')).getEnvironmentHost(),
    describeLocal: (sessionId) => {
      const session = sessionManager.getSession(sessionId)
      if (session) return { title: session.snapshot.title, projectPath: session.projectPath }
      // A collaboration child on another machine (stalled notices name it and its machine).
      const remoteChild = remoteChildLabel(sessionId)
      return remoteChild ? { title: remoteChild } : undefined
    },
  }),
  t: (key, options) => t(key, options),
  botForSession: (sessionId) => {
    const session = sessionManager.getSession(sessionId)
    if (session && !isUnderBotsRoot(session.projectPath)) return null
    const owner = getBotService()?.isEnabled() ? getBotService()!.sessionBot(sessionId) : null
    return owner && !owner.review ? { botId: owner.bot.id, name: owner.bot.name } : null
  },
})
setBotNotifier((input) => notificationService.notifyAgent(input))
const desktopNotificationChannel = new DesktopNotificationChannel({
  getIcon: () => getAppIcon(),
  onActivate: (intent) => {
    const win = mainWindow
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    app.focus({ steal: true })
    win.show()
    win.focus()
    win.webContents.send(AgentIpcChannels.NOTIFICATION_ACTIVATE, {
      sessionId: intent.sessionId,
      projectPath: intent.projectPath,
    })
  },
})
notificationService.registerChannel(desktopNotificationChannel)
// Channels away from this machine carry urgent intents only (a bot asking for the user).
let notificationChannelStore: NotificationChannelStore | null = null
const channelStore = () => (notificationChannelStore ??= new NotificationChannelStore(
  join(app.getPath('userData'), 'notification-channels.json'),
  { encrypt: encryptSecret, decrypt: decryptSecret },
))
const channelConfig = () => channelStore().read()
notificationService.registerChannel(new PhonePushChannel({
  targets: () => listPushTargets(),
  canSend: () => remoteControlService.canPushToPhones(),
  send: (messages) => remoteControlService.sendPhonePushes(messages),
  forget: (token) => forgetPushToken(token),
  body: () => t('notifications.push.body'),
}))
notificationService.registerChannel(new WebhookChannel(channelConfig))
notificationService.registerChannel(new SmsChannel(channelConfig))
notificationService.registerChannel(new CallChannel(channelConfig))

/** Spawn-child stops wake the parent; stalls notify the human. See `CollaborationChildMonitor`. */
collaborationWakeQueue(sessionManager).start()
const collaborationChildMonitor = new CollaborationChildMonitor({
  host: sessionManager,
  observeNotification: (sessionId, event) => collaborationWakeQueue(sessionManager).observe(sessionId, event),
  view: (sessionId) => childActivityView(sessionManager, sessionId).then((view) => (view === 'unreachable' ? null : view)),
  lastUserMessageAt: (sessionId) => sessionManager.getSession(sessionId)?.snapshot.lastUserMessageAt ?? null,
  notifyStalled: (sessionId) => notificationService.notifyStalled(sessionId),
  clearStalled: (sessionId) => notificationService.clearStalled(sessionId),
})
sessionEvents.subscribe({
  name: 'collaboration',
  sources: ['session'],
  replay: false,
  deliver: ({ event, sessionId }) => collaborationChildMonitor.handleEvent(sessionId!, event, false),
})
setInterval(() => {
  void collaborationChildMonitor.checkStalls()
  // Only retry failed inbox writes, including legacy records from before upgrade.
  void collaborationChildMonitor.retryStopWakeEnqueue()
}, CHILD_STALL_CHECK_INTERVAL_MS).unref()
// Children on other machines: their runs reach the monitor from the node's event log.
const remoteChildWatcher = new RemoteChildWatcher(collaborationChildMonitor)
remoteChildWatcher.start()


// Attaches itself to every session; nothing else needs the instance.
new PresenceCoordinator(sessionManager, {
  broadcastToRenderer: (event) => sessionEvents.publish({ event, source: 'presence' }),
})


const mobileReceiveService = new MobileReceiveService({
  resolveTarget: (sessionId): MobileReceiveTarget | null => {
    if (!sessionId) return null
    const session = sessionManager.getSession(sessionId)
    if (!session) return null
    const deviceId = session.lease.phoneDeviceId
    if (!deviceId) return null
    return {
      deviceId,
      deviceName: remoteControlService.getOnlineDevices().get(deviceId)?.name,
      projectPath: session.projectPath,
      allowedRoots: [
        session.projectPath,
        // Read from the catalog, not just the session snapshot: before the
        // first send the snapshot is still empty.
        ...getProjectExtraDirs(session.projectPath),
        ...session.getAdditionalDirectoriesSnapshot(),
      ],
    }
  },
  resolveInputRequestUploadDir: (sessionId, binding, fileName) =>
    inputRequestUploadTarget(sessionId, binding.requestId, binding.field, fileName),
  signLanUploadUrl: (savedPath) => remoteControlService.signLanUploadUrl(savedPath, { ttlMs: 60_000 }),
  computeRelayKey: (name) => remoteControlService.computeRelayUploadKey(name),
  signRelayUploadUrl: (key) => remoteControlService.signRelayUploadUrl(key),
  downloadAndDecryptRelayFile: (key, deviceId, onProgress) => remoteControlService.downloadAndDecryptRelayFile(key, deviceId, onProgress),
  deleteRelayFile: (key) => remoteControlService.deleteRelayFile(key),
  emitProgress: (event) => safeSend(AgentIpcChannels.REMOTE_UPLOAD_PROGRESS, event),
  now: () => Date.now(),
})
agentService.setMobileReceiveService(mobileReceiveService)

/** Readers of every terminal event besides the topic hub: the domain's terminal port. */
const terminalEventListeners = new Set<(event: TerminalEvent) => void>()
const terminalManager = new TerminalManager({
  spawner: nodePtySpawner,
  onEvent: (event) => {
    for (const listener of terminalEventListeners) listener(event)
    publishTerminalEvent(event)
  },
})
const remoteTerminalController = new RemoteTerminalController({
  node: async (connectionId) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().remoteTerminalNode(connectionId)
  },
  projectId: async (projectKey) => {
    const [{ getEnvironmentHost }, { resolveRemoteProjectContext }] = await Promise.all([import('./environment'), import('./environment/remote-file-tree')])
    return (await resolveRemoteProjectContext(getEnvironmentHost(), projectKey))!.projectId
  },
  onEvent: publishTerminalEvent,
  onWatch: (connectionId, watched) => rendererInterest.watchTerminals(connectionId, watched),
})
deviceRegistry.setTerminalManager(terminalManager)
setTerminalToolDeps({
  manager: terminalManager,
  rules: {
    isPreapproved: (projectKey, sessionId, command) =>
      isTerminalCommandPreapproved(projectKey, command) || isTerminalCommandAllowedForSession(sessionId, command),
    remember: (scope, projectKey, sessionId, pattern) =>
      scope === 'project' ? addTerminalCommandRule(projectKey, pattern) : addSessionTerminalCommandRule(sessionId, pattern),
  },
})
let terminalSweepTimer: ReturnType<typeof setInterval> | null = null

function resolveTerminalCwd(projectPath: string, sessionId?: string, cwd?: string): string {
  return resolveDesktopTerminalCwd({
    projectPath,
    sessionId,
    cwd,
    getSession: (id) => sessionManager.getSession(id),
    getBotOwner: (id, path) => getBotService()?.sessionBot(id, path) ?? null,
  })
}

function isGlassEnabled(): boolean {
  return isGlassPlatformSupported(process.platform, osRelease()) && readAppSettings().liquidGlass
}

function glassWindowOptions(): Electron.BrowserWindowConstructorOptions {
  return glassConstructorOptions({
    enabled: isGlassEnabled(),
    platform: process.platform,
    release: osRelease(),
  })
}

function applyLiquidGlass(): void {
  const active = isGlassEnabled()
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    if (process.platform === 'darwin') {
      win.setVibrancy(active ? 'under-window' : null)
      win.setBackgroundColor(active ? GLASS_BACKGROUND : currentDarkTheme ? '#1c1c1c' : '#ffffff')
    } else if (process.platform === 'win32' && isWindowsGlassSupported(process.platform, osRelease())) {
      try {
        win.setBackgroundMaterial(active ? WINDOWS_GLASS_MATERIAL : 'none')
      } catch {
        // Frameless hosts (drag preview / permission float) have no material surface.
      }
    }
  }
}

/** Desktop pairing through a phone; loaded on first use. */
let desktopPairingModule: Promise<typeof import('./node-host/desktop-pairing')> | null = null
function desktopPairing(): Promise<typeof import('./node-host/desktop-pairing')> {
  desktopPairingModule ??= import('./node-host/desktop-pairing').then((module) => {
    module.configureDesktopPairing({
      setNodeHostEnabled: async (enabled) => {
        if (readAppSettings().remoteNodeAccessEnabled !== enabled) {
          await applyAppSettingsPatch({ remoteNodeAccessEnabled: enabled })
        } else if (enabled) {
          await applyNodeHostSettings(readAppSettings())
        }
      },
      send: (channel, payload) => safeSend(channel, payload),
      relayUrl: () => readRemoteConfig()?.relayUrl || __CF_RELAY_URL__,
      environmentHost: async () => (await import('./environment')).getEnvironmentHost(),
      remoteNodesEnabled: () => readAppSettings().experimentalRemoteNodesEnabled,
    })
    return module
  })
  return desktopPairingModule
}

/** Start or stop the node surface other devices run tasks through; loaded only when it is on. */
let nodeHostLoaded = false
let lspManagerLoaded = false
let phoneRpcRouter: import('@superone/runtime/mesh/member-router').MemberRpcRouter | undefined
let nativePhoneOpen: ((link: PhoneLink) => PhoneConnection) | null = null
let phoneDomainReady: Promise<void> | null = null
/** A phone-link device's name: its pairing, or for a mesh member (no pairing row) its roster entry while connected. */
function phoneLabel(deviceId: string): string | null {
  return findPairedPhone({ id: deviceId })?.deviceName ?? remoteControlService.getOnlineDevices().get(deviceId)?.name ?? null
}

function ensurePhoneDomain(): Promise<void> {
  return phoneDomainReady ??= applyNodeHostSettings(readAppSettings()).catch(error => { phoneDomainReady = null; throw error })
}
async function applyNodeHostSettings(settings: AppSettings): Promise<void> {
  nodeHostLoaded = true
  const { applyNodeHostSettings: apply, openDesktopDomain, setNodeHostAccessAllowed } = await import('./node-host/node-host-controller')
  setNodeHostAccessAllowed(readRemoteConfig()?.enabled === true)
  // The same relay the phone link uses carries the node channel across networks.
  const [{ createDesktopTerminalsPort }, { createPhoneMethods }, { createDesktopTopicNotices }, { createMemberRpcRouter }] = await Promise.all([
    import('./node-host/desktop-terminals-port'),
    import('./remote/phone-methods'),
    import('./node-host/desktop-topic-notices'),
    import('@superone/runtime/mesh/member-router'),
  ])
  const { getEnvironmentHost, setLegacyScheduleCancellation } = await import('./environment')
  const { createDesktopProvidersPort } = await import('./node-host/desktop-providers-port')
  setLegacyScheduleCancellation(sessionId => scheduledSendService.clear(sessionId))
  const environmentHost = getEnvironmentHost()
  nodeOwnsSchedules = connectionId => environmentHost.servesScheduledSends(connectionId)
  phoneRpcRouter ??= createMemberRpcRouter(environmentId => environmentHost.phoneRouteTarget(environmentId), {
    changed: (resource, lease) => environmentHost.publishPhoneControl(resource, lease,
      lease?.delegate?.startsWith('phone:') ? { kind: 'phone', label: phoneLabel(lease.delegate.slice('phone:'.length)) } : null),
    meshHome: () => meshActiveDomain()?.nodeHome ?? null,
    pairedClients: true,
    drafts: localDraftStore(),
  })
  agentService.setRoutedSessionRelease(sessionId => phoneRpcRouter!.releaseSessions(sessionId))
  const phonePorts: NonNullable<Parameters<typeof apply>[2]>['phonePorts'] = {
      rpcRouter: phoneRpcRouter,
      scheduledSends: scheduledSendService,
      topicNotices: createDesktopTopicNotices(topics, topicRecovery, localEnvironmentId, (topic, snapshot) => topic.kind === 'sessionList'
        ? { ...(snapshot as object), activities: agentService.remoteSessionActivity() } : snapshot),
      beforeDraftOpen: (draftId) => agentService.remotePrepareDraftOpen(draftId),
      bindLocalControl: (authority) => terminalManager.bindLeases(authority),
      terminals: createDesktopTerminalsPort(terminalManager, (listener) => {
        terminalEventListeners.add(listener)
        return () => terminalEventListeners.delete(listener)
      }),
      projectEdits: {
        update: (path, input) => agentService.remoteUpdateProjectDirs(path, input),
        opened: (path) => void agentService.openFolder(path),
      },
      catalog: harnessCatalog,
      resources: {
        shellReady: ensureShellPath,
        listCodexPlugins: ({ path }) => codexPluginsService.listPlugins(path),
        pluginsChanged: () => agentService.reloadLiveClaudePlugins(),
        mcpChanged: (change) => agentService.mcpConfigChanged(change),
      },
      codex: { service: codexService, plugins: codexPluginsService, marketplace: codexMarketplaceService },
      providers: createDesktopProvidersPort(await import('./providers/credential-store'), agentService),
      phoneMethods: createPhoneMethods({
        agent: agentService,
        sessions: createPhoneSessionHost(sessionManager, openMiniAppForm),
        voice: { manager: sessionManager },
        desktopPair: async (input) => (await desktopPairing()).handleDesktopPairCommand(input),
        registerPush: (deviceId, token, route) => setPairedDevicePushToken(deviceId, token, route),
        mentionTargets: () => import('./remote/environment-mention-targets').then(({ readEnvironmentMentionTargets }) =>
          readEnvironmentMentionTargets()),
      }),
      phoneLabel,
  }
  const domain = openDesktopDomain(sessionManager, phonePorts)
  const phoneMesh = await import('./remote/phone-mesh-accept')
  phoneMesh.bindPhoneMeshDomain(domain)
  remoteCallbacks.phoneMesh = () => phoneMesh.currentPhoneMeshAccept()
  remoteCallbacks.meshRoomId = () => {
    if (readAppSettings().experimentalMeshEnabled !== true) return null
    return domain.identity.publicKeyFingerprint
  }
  const { configureMeshLanBridge } = await import('./node-host/desktop-mesh-ipc')
  const { decryptPayload, encryptPayload } = await import('@superone/relay-client')
  configureMeshLanBridge({
    getLanEndpoints: () => remoteControlService.getLanEndpoints(),
    getTailscaleEndpoints: () => remoteControlService.getTailscaleEndpoints(),
    onMeshChanged: () => { void remoteControlService.refreshMeshLanAdvertiser() },
    registerLanPair: (channelId, tempKeyHex, onFrame) => {
      const key = Buffer.from(tempKeyHex, 'hex')
      remoteControlService.setLanPairHandler((ws, incomingChannel) => {
        if (incomingChannel !== channelId) return false
        ws.on('message', (raw) => {
          let parsed: { type?: unknown; data?: unknown }
          try {
            parsed = JSON.parse(raw.toString()) as { type?: unknown; data?: unknown }
          } catch {
            return
          }
          if (typeof parsed.type !== 'string') return
          let body: Record<string, unknown> | undefined
          if (typeof parsed.data === 'string') {
            try {
              const opened = decryptPayload(key, parsed.data)
              if (!opened || typeof opened !== 'object') return
              body = opened as Record<string, unknown>
            } catch {
              return
            }
          }
          onFrame({ type: parsed.type, body }, (type, replyBody) => {
            if (ws.readyState !== 1) return
            ws.send(JSON.stringify(replyBody ? { type, data: encryptPayload(key, replyBody) } : { type }))
          })
        })
        return true
      })
      return () => remoteControlService.setLanPairHandler(null)
    },
  })
  void remoteControlService.refreshMeshLanAdvertiser()
  const { openPhoneConnection } = await import('./node-host/phone-endpoint')
  nativePhoneOpen = link => openPhoneConnection(domain, link)
  await apply(settings, sessionManager, {
    relayUrl: readRemoteConfig()?.relayUrl || __CF_RELAY_URL__,
    phonePorts,
    onPhoneFrame: (frame, send, bufferedAmount) => {
      void remoteControlService.handleMeshPhoneFrame(frame, send, bufferedAmount)
    },
    onPhoneDisconnected: (deviceId) => remoteControlService.dropMeshPhoneLinks(deviceId),
  })
  // With the listener up, this desktop dials the members it has no pairing with.
  void environmentHost.memberLinks.current()?.sync()
}

async function applyAppSettingsPatch(patch: AppSettingsPatch): Promise<AppSettings> {
  const requestedPowerMode = patch.powerMode
  const previousPowerMode = requestedPowerMode === undefined
    ? undefined
    : readAppSettings().powerMode
  if (requestedPowerMode !== undefined) {
    try {
      await powerManagementService.setMode(requestedPowerMode, true)
    } catch (error) {
      // The renderer shows this, but the closed-lid path runs a privileged
      // install whose real cause (launchctl's own error) is only in this
      // message -- and a toast is gone before anyone can read it.
      log.warn(
        '[power] could not switch to %s: %s',
        requestedPowerMode,
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
  }

  let result: AppSettings
  try {
    result = saveAppSettings(patch)
  } catch (error) {
    if (previousPowerMode !== undefined) {
      await powerManagementService.setMode(previousPowerMode, false).catch(() => {})
    }
    throw error
  }
  if (result.locale) {
    await applyLocale(result.locale)
    trayController.rebuildMenu()
  }
  if (patch.themeMode !== undefined) setThemeMode(result.themeMode)
  if (patch?.liquidGlass !== undefined) {
    applyWindowAppearance()
  }
  if (patch?.cdpEnabled === false) {
    detachAllCdp()
  }
  if (patch?.chromeBridgeDisabledBrowsers !== undefined) {
    chromeBridgeHub.setDisabledBrowsers(result.chromeBridgeDisabledBrowsers)
  }
  if (patch?.experimentalClaudeOpenAiChatEnabled !== undefined) {
    sessionManager.markAllNeedsRebuild('claude')
  }
  if (patch?.remoteNodeAccessEnabled !== undefined || patch?.remoteNodeAccessPort !== undefined) {
    await applyNodeHostSettings(result)
  }
  if (patch?.experimentalMeshEnabled !== undefined) {
    if (result.experimentalMeshEnabled) {
      await (await import('./node-host/desktop-mesh-ipc')).ensureDesktopMesh().catch(() => {})
    }
    await applyNodeHostSettings(result)
  }
  if (patch?.computerUseEnabled === false) {
    // Feature off → immediately drop any lingering control chrome.
    try {
      const { hideComputerUseVisuals } = await import('./computer-use/tools')
      await hideComputerUseVisuals()
    } catch {
      // ignore
    }
  }
  if (patch?.computerUsePictureInPicture !== undefined) {
    if (!result.computerUsePictureInPicture) {
      const { releaseComputerUseViewfinder } = await import('./computer-use/viewfinder')
      releaseComputerUseViewfinder()
    }
    try {
      const { getSharedHelperClient } = await import('./computer-use/platform/macos-helper-client')
      await getSharedHelperClient().call('pip_set_enabled', {
        enabled: result.computerUsePictureInPicture,
      })
    } catch {
      // helper offline or unsupported platform
    }
  }
  if (patch?.computerUseDedicatedDisplayId !== undefined) {
    try {
      const { getSharedHelperClient } = await import('./computer-use/platform/macos-helper-client')
      await getSharedHelperClient().call('display_restore_all')
    } catch {
      // helper offline or unsupported platform
    }
  }
  if (patch?.experimentalBotsEnabled === true) {
    try {
      getBotService()?.ensureMainBot()
    } catch (err) {
      log.warn('[bots] seeding the main bot failed:', err)
    }
  }
  if (patch?.experimentalBotsEnabled !== undefined) notifyBotList()
  if (patch?.computerUseEnabled !== undefined || patch?.jevFastLoopEnabled !== undefined || patch?.experimentalBotsEnabled !== undefined) {
    // These toggles change which tools are listed (computer_*, *_run, bot_*),
    // so the change must reach every harness that injects SuperOne MCP:
    // - Claude / OpenCode: in-process createSuperoneMcpServer (+ registerComputerUseTools)
    // - Codex: HTTP initialize → createSuperoneMcpServer; also snapshots once per thread
    // - ACP: HTTP or stdio → listSuperoneMcpTools / createSuperoneMcpServer
    // Close HTTP sessions so the next MCP initialize re-registers the tool set.
    // markNeedsRebuild on ALL harnesses so the next turn re-snapshots (Codex/ACP
    // ignore tools/list_changed for the thread tool list).
    const { notifySessionToolsChanged, disposeSuperoneMcpServer } = await import('./mcp/superone-mcp-server')
    const { closeSuperoneMcpHttpSessions } = await import('./mcp/superone-mcp-http-state')
    const { harnessRecoveryForComputerUseToggle } = await import('./computer-use/harness-surface')
    const botToolsChanged = patch.experimentalBotsEnabled !== undefined
    sessionManager.forEachSession((session) => {
      const recovery = harnessRecoveryForComputerUseToggle(session.snapshot.harnessId)
      if (botToolsChanged || recovery.closeHttpSessions) {
        void closeSuperoneMcpHttpSessions(session.id)
      }
      // Drop in-process MCP instances so Claude rebuild picks up a fresh server.
      try {
        disposeSuperoneMcpServer(session.id)
      } catch {
        // ignore
      }
      if (botToolsChanged || recovery.markNeedsRebuild) {
        session.markNeedsRebuild()
      }
      if (recovery.notifyToolsChanged) {
        notifySessionToolsChanged(session.id)
      }
    })
  }
  if (
    patch?.computerUseAlwaysAllowApps !== undefined
    || patch?.computerUseAllowAllApps !== undefined
  ) {
    try {
      const { syncAllComputerUseServicesFromSettings } = await import('./computer-use/tools')
      syncAllComputerUseServicesFromSettings()
    } catch {
      // ignore if computer-use module not loaded
    }
  }
  if (patch?.dshSubagentModelSelection !== undefined) {
    const { syncDshSubagentModelSelection } = await import('./deepseek/deepseek-runtime-host')
    await syncDshSubagentModelSelection().catch((error: unknown) => {
      log.warn('[deepseek] subagent model selection sync failed', error)
    })
  }
  if (patch?.agentPreference?.claude?.drawModInterfaces !== undefined) {
    sessionManager.forEachSession((session) => session.refreshModUi())
  }
  if (patch?.agentPreference?.claude?.modDevFolders !== undefined || patch?.agentPreference?.claude?.askWhenAutoModeCannotCheck !== undefined) {
    // Spawn-time inputs (env, initialize options): the next turn starts a runtime that reads them.
    sessionManager.forEachSession((session) => {
      if (session.snapshot.harnessId === 'claude') session.markNeedsRebuild()
    })
  }
  if (patch?.webmcpTrustedOrigins !== undefined) {
    try {
      const { syncWebMcpTrustFromSettings } = await import('./mcp/webmcp-trust')
      syncWebMcpTrustFromSettings()
    } catch {
      // ignore if browser tool module is not loaded
    }
  }
  return result
}

function syncNativeAppearance(): void {
  nativeTheme.themeSource = currentThemeMode
}

function broadcastTheme(): void {
  safeSend(AgentIpcChannels.THEME_CHANGED, { mode: currentThemeMode, dark: currentDarkTheme })
}

function setThemeMode(mode: ThemeMode): void {
  if (currentThemeMode === mode) return
  currentThemeMode = mode
  syncNativeAppearance()
  currentDarkTheme = nativeTheme.shouldUseDarkColors
  applyWindowAppearance()
  broadcastTheme()
}

/**
 * Boot-time fallback only. The strip the caption buttons sit on is a themed
 * surface — `--sidebar` in the main window, `--card` in the session window — and
 * both resolve through `--brand-hue` plus any palette override, so no constant
 * here can be exact. These are the default-hue (240) values from theme.css; once
 * a renderer paints, `SET_WINDOW_CHROME_COLORS` replaces them with the colour that
 * window actually renders. Light mode runs a DARK sidebar — do not "fix" the light
 * branch back to `--background`, that is what left a white patch behind the buttons.
 */
type ChromeSurface = 'sidebar' | 'card'

function windowChromeColors(surface: ChromeSurface): { backgroundColor: string; symbolColor: string } {
  if (surface === 'card') {
    return currentDarkTheme
      ? { backgroundColor: '#171717', symbolColor: '#c8c8c8' }
      : { backgroundColor: '#fcfefe', symbolColor: '#555555' }
  }
  return currentDarkTheme
    ? { backgroundColor: '#0a0a0a', symbolColor: '#c8c8c8' }
    : { backgroundColor: '#1b252d', symbolColor: '#e4e8eb' }
}

/** `#rrggbb` / `#rrggbbaa` — anything else is rejected rather than fed to Electron. */
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/

function isSessionWindow(win: BrowserWindow): boolean {
  // A converted window renders the same mini chrome, so it wants the same `card` surface.
  if (convertedMiniWindows.has(win)) return true
  for (const w of sessionWindows.values()) {
    if (w === win) return true
  }
  return false
}

function applyWindowChromeColors(
  win: BrowserWindow,
  colors: { backgroundColor: string; symbolColor: string },
): void {
  const chromeBg = windowsChromeBackground({
    glassActive: isGlassEnabled(),
    backgroundColor: colors.backgroundColor,
  })
  win.setBackgroundColor(chromeBg)
}

function windowsChromeOptions(surface: ChromeSurface): Electron.BrowserWindowConstructorOptions {
  const { backgroundColor } = windowChromeColors(surface)
  const chromeBg = windowsChromeBackground({
    glassActive: isGlassEnabled(),
    backgroundColor,
  })
  return {
    backgroundColor: chromeBg,
    titleBarStyle: 'hidden',
  }
}

/**
 * Repaint on theme/glass change. Every window with a renderer re-reports its own
 * colour right after (the `dark` class flip is what the renderer observes), so this
 * only has to be close enough to cover that one frame.
 */
function applyWindowsChrome(): void {
  if (process.platform !== 'win32') return
  const mainColors = windowChromeColors('sidebar')
  const cardColors = windowChromeColors('card')
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    applyWindowChromeColors(win, isSessionWindow(win) ? cardColors : mainColors)
  }
}

function applyWindowAppearance(): void {
  applyLiquidGlass()
  applyWindowsChrome()
}

function attachRendererDiagnostics(win: BrowserWindow, role: string): void {
  win.webContents.on('render-process-gone', (_e, details) => {
    log.error('[window] render-process-gone role=%s reason=%s exitCode=%s', role, details.reason, details.exitCode)
    void reportProcessGone('renderer', details, { role })
  })
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame) return
    log.error('[window] did-fail-load role=%s code=%s %s url=%s', role, code, desc, url)
  })
  win.webContents.on('unresponsive', () => {
    log.error('[window] unresponsive role=%s', role)
  })
}

function createWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    revealPrimaryWindow(app, mainWindow)
    return
  }
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080, // MIN_MAIN + MIN_SIDEBAR + MIN_AP
    minHeight: 700,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 16 }, ...glassWindowOptions() }
      : { ...windowsChromeOptions('sidebar'), ...glassWindowOptions() }),
    icon: getAppIcon() ?? undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      zoomFactor: 1,
      webviewTag: true,
      additionalArguments: [roleArg(WindowRole.Main), ...glassBootArgs(isGlassEnabled())],
    }
  })

  mainWindow.webContents.setWindowOpenHandler(({ url, referrer }) => {
    // Defense in depth only: noreferrer removes the referrer. MCP App sandbox omits allow-popups.
    // Electron 44 HandlerDetails exposes no opener frame to inspect here.
    if (!isMcpAppUrl(referrer.url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== mainWindow?.webContents.getURL()) e.preventDefault()
  })

  attachMiniAppWebviewGuards(mainWindow)
  attachMcpAppFrameGuards(mainWindow.webContents)

  attachDeviceGestureEvents(mainWindow)

  mainWindow.webContents.on('before-input-event', (_e, input) => {
    if (input.control || input.meta) {
      if (input.key === '=' || input.key === '+' || input.key === '-' || input.key === '0') {
        _e.preventDefault()
        const action = input.key === '-' ? 'out' : input.key === '0' ? 'reset' : 'in'
        mainWindow?.webContents.send(AgentIpcChannels.CONTENT_ZOOM, action)
        return
      }
      // Windows/Linux have no application menu, so route the Close-Tab shortcut through
      // host-focus key input here (macOS uses the global menu accelerator instead).
      if (input.key.toLowerCase() === 'w' && input.type === 'keyDown' && process.platform !== 'darwin') {
        _e.preventDefault()
        mainWindow?.webContents.send(AgentIpcChannels.CLOSE_TAB_SHORTCUT)
        return
      }
    }
    if (!is.dev) {
      if ((input.control || input.meta) && input.key.toLowerCase() === 'r') {
        _e.preventDefault()
        return
      }
      if (input.key === 'F5') {
        _e.preventDefault()
      }
    }
  })

  // Update agentService's window reference for event forwarding
  agentService.setMainWindow(mainWindow)
  setCodexSkillsWatcherWindow(mainWindow)
  initMiniAppHost(() => mainWindow, () => getCurrentLocale())
  initMiniAppHostActionBridge(() => mainWindow)
  setMiniAppHostActionRunner(runMiniAppHostAction)
  setMiniAppInputRequestOpener(openMiniAppForm)
  setAppToolExecutor(executeMiniAppTool)
  setMiniAppHostReloader(async (projectDir, appId) => {
    const { manifest, args } = await prepareMiniAppHostLaunch(appId, projectDir)
    refreshAppDefinitions(projectDir, appId, manifest)
    return restartMiniAppHost(projectDir, appId, args)
  })
  agentService.setEnvironmentEventPublisher((event) => sessionEvents.publish({ event, source: 'environment' }))
  agentService.setSessionManager(sessionManager)
  initializeMcpAppExecutor(sessionManager, agentService, sessionEvents)
  registerMcpAppsProviderIpc(id => sessionManager.getSession(id), id => sessionManager.resumeSession(id, { passive: true }))
  automationService.setMainWindow(mainWindow)
  automationService.setAgentService(agentService)
  const awakeClock = new AwakeClock()
  awakeClock.start()
  automationService.setBotRoutines(new BotRoutineRunner({ sessions: sessionManager, bots: getBotService()!, reviewer: botReviewer }), awakeClock)
  automationService.start()
  scheduledSendService.start()
  if (restartedTurns) {
    void continueAfterRestart(restartedTurns, {
      sessions: sessionManager,
      resumeDefaults: () => agentService.readDefaultSessionPrefs(),
    })
    restartedTurns = null
  }
  setBashOutputWindow(mainWindow)

  allWindows.add(mainWindow)
  // Re-point the updater at the live window; `initUpdater` runs once, so a
  // window recreated via macOS `activate` would otherwise never see events.
  setUpdaterWindow(mainWindow)
  attachRendererDiagnostics(mainWindow, 'main')
  mainWindow.on('close', (e) => {
    if (mainWindow) {
      trayController.handleMainWindowClose(e, mainWindow)
    }
  })
  mainWindow.on('closed', () => {
    for (const [requestId, resolve] of pendingClosePrompts.entries()) {
      pendingClosePrompts.delete(requestId)
      resolve(null)
    }
    if (mainWindow) allWindows.delete(mainWindow)
    mainWindow = null
    destroyDragPreviewWindow()
    destroyComputerUsePermissionFloat()
    unwatchAllBashOutputs()
  })

  // Fullscreen state (window-specific, re-binds per window)
  mainWindow.on('enter-full-screen', () => {
    safeSend(AgentIpcChannels.FULLSCREEN_CHANGED, true)
  })
  mainWindow.on('leave-full-screen', () => {
    safeSend(AgentIpcChannels.FULLSCREEN_CHANGED, false)
  })
  mainWindow.on('maximize', () => {
    safeSend(AgentIpcChannels.MAXIMIZED_CHANGED, true)
  })
  mainWindow.on('unmaximize', () => {
    safeSend(AgentIpcChannels.MAXIMIZED_CHANGED, false)
  })

  if (is.dev && !process.env.SUPERONE_E2E && process.argv.includes('--devtools')) {
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  }

  markStartup('window-created')
  loadWindowRoute(mainWindow, '')
}

/** `''` loads the full app; a mini query loads MiniWindowApp. Dev serves from the vite URL. */
function loadWindowRoute(win: BrowserWindow, query: string): void {
  void loadRendererPage(win, 'index.html', query)
}

/** Boot route for a *spawned* mini window. A converted window keeps its URL and App tree. */
function miniWindowQuery(projectPath: string, sessionId: string, title: string | undefined): string {
  const titleQuery = title ? `&title=${encodeURIComponent(title)}` : ''
  return `?mode=miniwindow&project=${encodeURIComponent(projectPath)}&session=${encodeURIComponent(sessionId)}${titleQuery}`
}

/**
 * Fold an existing window down into a mini session window in place.
 *
 * Deliberately NOT a reload: re-running the renderer entry costs a full bundle parse,
 * store rebuild and session boot — seconds of frozen window. The renderer keeps its
 * shell mounted and collapses it panel by panel; main moves the window edges along the
 * beats it was handed, so the two read as one motion. Reversible via
 * {@link restoreWindowFromMini}, which retraces the same path backwards.
 *
 * Resolves once the window has actually landed — the renderer waits on this before
 * switching its surrounding shell, so the endpoint stays aligned with native chrome.
 */
async function convertWindowToMini(
  win: BrowserWindow,
  projectPath: string,
  sessionId: string,
  title?: string,
  steps: WindowFoldStep[] = [],
): Promise<void> {
  if (convertedMiniWindows.has(win)) return
  if (win.isFullScreen()) win.setFullScreen(false)
  const wasMaximized = win.isMaximized()
  if (wasMaximized) win.unmaximize()
  const [minWidth, minHeight] = win.getMinimumSize()
  const mode: WindowMiniMode = { projectPath, sessionId, ...(title ? { title } : {}) }
  const bounds = win.getBounds()
  convertedMiniWindows.set(win, { bounds, minSize: [minWidth, minHeight], wasMaximized, mode, steps, trail: [bounds] })

  // Minimum first: shrinking below the current minimum is a no-op otherwise.
  win.setMinimumSize(MINI_WINDOW_SIZE.minWidth, MINI_WINDOW_SIZE.minHeight)
  // Keep the native window's origin fixed. Moving x while resizing makes the compositor
  // briefly shift stale content frames, which is especially visible as text jitter.
  const final = {
    x: bounds.x,
    y: bounds.y,
    width: MINI_WINDOW_SIZE.width,
    height: MINI_WINDOW_SIZE.height,
  }
  const trail = await foldWindow(win, steps, final)
  if (win.isDestroyed()) return
  // Switch native chrome only after the resize. Changing caption geometry before the
  // first moving frame was the small flash at the beginning of every conversion.
  applyMiniChrome(win, true)
  const state = convertedMiniWindows.get(win)
  if (state) state.trail = trail
}

/** Repositions first, then resolves once the window has grown back — see {@link convertWindowToMini}. */
async function restoreWindowFromMini(win: BrowserWindow): Promise<void> {
  const prior = convertedMiniWindows.get(win)
  if (!prior) return
  convertedMiniWindows.delete(win)
  // The mini title bar's pin has no counterpart in the full app window.
  win.setAlwaysOnTop(false)
  await unfoldWindow(win, prior.trail, prior.steps)
  if (win.isDestroyed()) return
  // Only after the animation: restoring the app's minimum while the window is still
  // mini-sized makes the OS clamp it to that minimum *instantly* — the window popped
  // half open on frame one and the unfold played only the remainder.
  win.setMinimumSize(prior.minSize[0], prior.minSize[1])
  if (prior.wasMaximized) win.maximize()
  // Keep mini chrome for the whole unfold, then hand both native and renderer shells
  // back together once the original geometry is stable.
  applyMiniChrome(win, false)
  win.webContents.send(AgentIpcChannels.WINDOW_MINI_MODE_CHANGED, null)
}

/** Traffic lights / caption overlay differ between the 36px mini strip and the 40px app header. */
function applyMiniChrome(win: BrowserWindow, mini: boolean): void {
  if (process.platform === 'darwin') {
    win.setWindowButtonPosition(mini ? { x: 12, y: 12 } : { x: 16, y: 16 })
  } else if (process.platform === 'win32') {
    applyWindowChromeColors(win, windowChromeColors(mini ? 'card' : 'sidebar'))
  }
}

function createSessionWindow(projectPath: string, sessionId: string, title?: string, position?: { x: number; y: number }): void {
  const key = sessionWindowKey(projectPath, sessionId)
  const existing = sessionWindows.get(key)
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore()
    existing.focus()
    return
  }

  const win = new BrowserWindow({
    width: MINI_WINDOW_SIZE.width,
    height: MINI_WINDOW_SIZE.height,
    minWidth: MINI_WINDOW_SIZE.minWidth,
    minHeight: MINI_WINDOW_SIZE.minHeight,
    ...(position ? { x: Math.round(position.x), y: Math.round(position.y) } : {}),
    title: title ?? 'Session',
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 12 }, ...glassWindowOptions() }
      : { ...windowsChromeOptions('card'), ...glassWindowOptions() }),
    icon: getAppIcon() ?? undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      zoomFactor: 1,
      // The detached session window renders the same chat as the main window,
      // so its mini-app tool blocks mount <webview> tags too.
      webviewTag: true,
      additionalArguments: [roleArg(WindowRole.Mini), ...glassBootArgs(isGlassEnabled())],
    },
  })

  attachMiniAppWebviewGuards(win)
  attachMcpAppFrameGuards(win.webContents)
  attachDeviceGestureEvents(win)

  win.webContents.setWindowOpenHandler(({ url, referrer }) => {
    // MCP App sandbox (no allow-popups) is the boundary; referrer filtering is additional defense.
    if (!isMcpAppUrl(referrer.url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  win.webContents.on('before-input-event', (_e, input) => {
    if (!is.dev) {
      if ((input.control || input.meta) && input.key.toLowerCase() === 'r') {
        _e.preventDefault()
        return
      }
      if (input.key === 'F5') _e.preventDefault()
    }
  })

  allWindows.add(win)
  attachRendererDiagnostics(win, 'mini')
  sessionWindows.set(key, win)
  win.on('maximize', () => {
    if (!win.isDestroyed()) win.webContents.send(AgentIpcChannels.MAXIMIZED_CHANGED, true)
  })
  win.on('unmaximize', () => {
    if (!win.isDestroyed()) win.webContents.send(AgentIpcChannels.MAXIMIZED_CHANGED, false)
  })
  win.on('closed', () => {
    allWindows.delete(win)
    if (sessionWindows.get(key) === win) sessionWindows.delete(key)
  })

  loadWindowRoute(win, miniWindowQuery(projectPath, sessionId, title))
}

const DRAG_PREVIEW_WIDTH = 260
let dragPreviewWindow: BrowserWindow | null = null
let dragPreviewTimer: ReturnType<typeof setInterval> | null = null
let dragPreviewActive = false
let dragPreviewOutside = false

function ensureDragPreviewWindow(): BrowserWindow {
  if (dragPreviewWindow && !dragPreviewWindow.isDestroyed()) return dragPreviewWindow
  const win = new BrowserWindow({
    width: DRAG_PREVIEW_WIDTH,
    height: 220,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    fullscreenable: false,
    type: process.platform === 'darwin' ? 'panel' : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      zoomFactor: 1,
      backgroundThrottling: false,
      additionalArguments: [roleArg(WindowRole.Mini)],
    },
  })
  win.setIgnoreMouseEvents(true)
  loadWindowRoute(win, '?mode=dragpreview')
  dragPreviewWindow = win
  return win
}

function stopDragPreview(): void {
  if (dragPreviewTimer) {
    clearInterval(dragPreviewTimer)
    dragPreviewTimer = null
  }
  dragPreviewActive = false
  dragPreviewOutside = false
  if (dragPreviewWindow && !dragPreviewWindow.isDestroyed()) dragPreviewWindow.hide()
}

function destroyDragPreviewWindow(): void {
  stopDragPreview()
  if (dragPreviewWindow && !dragPreviewWindow.isDestroyed()) dragPreviewWindow.destroy()
  dragPreviewWindow = null
}

function startDragPreview(title: string): void {
  if (dragPreviewTimer) clearInterval(dragPreviewTimer)
  dragPreviewActive = true
  dragPreviewOutside = false
  const win = ensureDragPreviewWindow()
  const send = (): void => {
    if (!win.isDestroyed()) win.webContents.send(AgentIpcChannels.DRAG_PREVIEW_UPDATE, { title, dark: currentDarkTheme })
  }
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send)
  else send()
  dragPreviewTimer = setInterval(() => {
    if (!dragPreviewActive || !mainWindow || mainWindow.isDestroyed() || win.isDestroyed()) return
    const point = screen.getCursorScreenPoint()
    const b = mainWindow.getBounds()
    const inside = point.x >= b.x && point.x <= b.x + b.width && point.y >= b.y && point.y <= b.y + b.height
    if (inside) {
      if (dragPreviewOutside) {
        dragPreviewOutside = false
        win.hide()
        mainWindow.webContents.send(AgentIpcChannels.DRAG_PREVIEW_ZONE, 'inside')
      }
    } else {
      win.setPosition(Math.round(point.x - DRAG_PREVIEW_WIDTH / 2), Math.round(point.y + 8))
      if (!dragPreviewOutside) {
        dragPreviewOutside = true
        win.showInactive()
        mainWindow.webContents.send(AgentIpcChannels.DRAG_PREVIEW_ZONE, 'outside')
      }
    }
  }, 16)
}

let benchWindow: BrowserWindow | null = null

function createBenchWindow(): void {
  if (!is.dev) return
  if (benchWindow && !benchWindow.isDestroyed()) {
    if (benchWindow.isMinimized()) benchWindow.restore()
    benchWindow.focus()
    return
  }
  benchWindow = new BrowserWindow({
    width: 1100,
    height: 800,
    title: 'Harness Anim Bench',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 12 },
    icon: getAppIcon() ?? undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      zoomFactor: 1,
      backgroundThrottling: false,
      additionalArguments: [roleArg(WindowRole.Mini)],
    },
  })
  benchWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  allWindows.add(benchWindow)
  benchWindow.on('closed', () => {
    if (benchWindow) allWindows.delete(benchWindow)
    benchWindow = null
  })
  void loadRendererPage(benchWindow, 'bench.html')
  benchWindow.webContents.openDevTools({ mode: 'detach' })
}

function setAppMediaPermissions(appId: string, manifest: { permissions?: { media?: Array<{ kind: import('@superone/shared/miniapp-types').MiniAppMediaKind; reason: string }> } }): void {
  const entries = manifest.permissions?.media ?? []
  setAllowedMedia(appId, entries.map((e) => e.kind))
}


/**
 * Forward supervisor state changes to the renderer once per host instance.
 * Attached lazily so the environment subsystem stays unloaded until used.
 */
let environmentBridgeHost: EnvironmentHost | null = null
function attachEnvironmentStatusBridge(host: EnvironmentHost): void {
  if (environmentBridgeHost) return
  environmentBridgeHost = host
  host.setRemoteSessionOnScreen((connectionId, sessionId) => rendererInterest.shown().some((ref) => ref.environmentId === connectionId && ref.sessionId === sessionId))
  host.onStatusChange((snapshot) => {
    safeSend(AgentIpcChannels.ENVIRONMENT_STATUS_EVENT, snapshot)
    if (snapshot.state === 'connected') remoteTerminalController.resume(snapshot.connectionId)
  })
  // Phones list machines once when they connect: tell them when one comes up or goes away.
  host.onStatusChange(reachabilityChanges(() => {
    sessionEvents.publish({ event: { type: 'environment_list_changed' }, source: 'environment' })
  }))
  // `harness enable` on the node does not change supervisor state. Reuse the
  // status event the renderer already uses to drop its environment-list cache.
  host.onHarnessCatalogChanged((snapshot) => {
    safeSend(AgentIpcChannels.ENVIRONMENT_STATUS_EVENT, snapshot)
  })
  // Remote node turns: map session.events → AgentEvent and stream into chat.
  host.setAgentEventSink((event) => {
    sessionEvents.publish({ event, source: 'remote-node' })
    publishVoiceRemoteEvent(event)
  })
  host.setFollowListener((ref, followed) => rendererInterest.follow(ref, followed))
  // Sessions and projects another client creates, renames or removes on a machine show up here.
  host.onSessionListChanged((_connectionId, projectKey) => safeSend(AgentIpcChannels.SESSIONS_CHANGED, projectKey))
  host.onProjectListChanged((connectionId) => safeSend(AgentIpcChannels.ENVIRONMENT_PROJECTS_CHANGED_EVENT, connectionId))
  // A node's account or provider catalog changed. connectionId lets the renderer
  // refresh that host without forcing a local account read.
  host.onHostCatalogChanged((connectionId) => {
    safeSend(AgentIpcChannels.EVENT, {
      type: 'provider_changed',
      harnessId: 'claude',
      provider: null,
      connectionId,
    })
  })
  // A machine's sidebar summaries (running, read) of sessions this desktop does not follow.
  host.onRemoteScheduledSendChanged((connectionId, event) => safeSend(AgentIpcChannels.SCHEDULED_SEND_CHANGED, { ...event, connectionId }))
  host.onRemoteCollaborationMailboxChanged(notifyCollaborationMailboxChanged)
  host.onRemoteSessionActivity((event) => {
    rendererAgentEventTransport.push(event)
    // A node bot's Home Thread counts its unread replies like a local one.
    const remote = parseRemoteProjectKey(event.activity.projectPath)
    if (!remote || !getBotService()?.isEnabled()) return
    const environmentId = host.environmentIdOf(remote.connectionId)
    if (observeNodeBotActivity(environmentId, event.activity, event.completed === true)) notifyBotList()
    // ...and is reviewed after enough user turns, like a local one.
    const ended = event.completed === true ? nodeHomeTurnEnded(environmentId, event.activity.sessionId) : null
    if (ended) void botReviewer?.observeRemoteTurn(ended.bot, ended.sessionId)
  })
  // A node that comes up gets its bots' routines brought in line with the bots (run settings, pause).
  const syncNodeRoutines = nodeConnectionSync()
  host.onStatusChange((snapshot) => {
    if (getBotService()?.isEnabled()) syncNodeRoutines(snapshot)
  })
  // A remote session whose missed events are gone: the chat reads its snapshot again.
  host.onRemoteSessionResync((target) => safeSend(AgentIpcChannels.ENVIRONMENT_SESSION_RESYNC_EVENT, target))
  // Auto-connect desired remotes + network-online edge wake.
  // (powerMonitor resume also wakes via registerAgentService.)
  void import('./environment/environment-connectivity-monitor')
    .then(({ attachEnvironmentConnectivityMonitor, createOnlineEdgeWatcher, createNetworkChangeWatcher, networkAddressSignature }) => {
      const online = createOnlineEdgeWatcher(() => net.isOnline())
      const addresses = createNetworkChangeWatcher(() => networkAddressSignature(networkInterfaces()))
      online.onOfflineEdge?.(() => {
        void host.wakeDesiredConnections('network-offline')
      })
      attachEnvironmentConnectivityMonitor({
        onResume: () => {
          /* resume wired in powerMonitor */
        },
        onOnlineEdge: online.onOnlineEdge,
        // Offline is owned by the offline edge; only re-probe while online.
        onNetworkChange: (handler) => addresses.onNetworkChange(() => {
          if (net.isOnline()) handler()
        }),
        startDesiredConnections: () => host.startDesiredConnections(),
        wakeDesiredConnections: (reason) => host.wakeDesiredConnections(reason),
        log: (message) => log.info(message),
      })
    })
    .catch((err) => {
      log.warn(
        '[environment] connectivity monitor failed to start: %s',
        err instanceof Error ? err.message : String(err),
      )
    })
}

function registerIpcHandlers(): void {
  registerMediaComposerIpc(id => sessionManager.getSession(id))
  registerAttachmentOriginalsIpc()
  registerCollaborationMailboxIpc()
  // Local harness catalog (Settings → Harnesses). Register before createWindow
  // so continueToMain's needsHarnessAlign invoke cannot race a dynamic import.
  registerHarnessIpcHandlers()
  registerIosSimulatorIpc(app.getPath('userData'))
  registerNotificationChannelIpc(ipcMain, {
    store: channelStore(),
    phones: () => listPushTargets().map((target) => ({ id: target.deviceId, name: target.deviceName })),
    test: (channelId, intent) => notificationService.testChannel(channelId, intent),
    testText: () => ({ title: 'SuperOne', body: t('notifications.push.test') }),
  })
  // The panel's own channels, one set for both platforms. Surfaces are rebuilt per
  // call rather than captured: the Android manager is constructed on first probe, so
  // a list taken at startup would be permanently iOS-only on a machine that has an
  // SDK. `listDevices` is the same enumeration the agent's `device_list` reads.
  registerDeviceIpc({
    surfaces: () => deviceSurfaces(app.getPath('userData')),
    listDevices: () => listAllDevices(app.getPath('userData')),
    setupOptions: () => probeDeviceSetup(app.getPath('userData')),
    openSetup: (kind) => openDeviceSetup(app.getPath('userData'), kind),
  })

  // Environment / remote-node product path (gateway + workspace router).
  // Lazy import keeps main boot light when environments unused.
  // NOTE: full renderer Session/store migration is a follow-up; these channels
  // make the Main path reachable without claiming UI Phase 0–3 complete.
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_LIST, async () => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().registry.list()
  })
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_GET_LOCAL_ID, async () => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().registry.getLocal().getEnvironmentId()
  })
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_WORKSPACE_LIST_DIR,
    async (_e, project: { environmentId: string; projectId: string }, relativePath: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().workspace().listDir({ project, relativePath })
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_WORKSPACE_READ_FILE,
    async (_e, project: { environmentId: string; projectId: string }, relativePath: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().workspace().readFile({ project, relativePath })
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_WORKSPACE_TAIL_WATCH_START,
    async (
      _e,
      project: { environmentId: string; projectId: string },
      relativePath: string,
      offset?: number,
      absolutePath?: string,
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().workspace().tailWatchStart({
        project,
        relativePath: relativePath ?? '',
        offset,
        ...(absolutePath ? { absolutePath } : {}),
      })
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_WORKSPACE_TAIL_WATCH_POLL,
    async (_e, watchId: string, project?: { environmentId: string; projectId: string }) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().workspace().tailWatchPoll({
        watchId,
        ...(project ? { project } : {}),
      })
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_WORKSPACE_TAIL_WATCH_STOP,
    async (_e, watchId: string, project: { environmentId: string; projectId: string }) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().workspace().tailWatchStop({ watchId, project })
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PAIR_REMOTE,
    async (
      _e,
      input: PairRemoteInput,
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().pairRemote(input)
    },
  )
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_CONNECT_FAILOVER, async (_e, connectionId: string) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().connectWithFailover(connectionId)
  })
  // Dev-only local remote-node lab (host process on loopback — not Docker SSH).
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_LOCAL_LAB_STATUS, async () => {
    const { getLocalLabStatus } = await import('./environment/local-lab')
    return getLocalLabStatus()
  })
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_PAIR_LOCAL_LAB, async () => {
    const { getEnvironmentHost } = await import('./environment')
    const { pairLocalLab } = await import('./environment/local-lab')
    const host = getEnvironmentHost()
    attachEnvironmentStatusBridge(host)
    return pairLocalLab(host)
  })

  registerSessionLinkIpc()

  // Environment management (Settings → Environments).
  // The first listItems() call also attaches the supervisor → renderer status push.
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_LIST_ITEMS, async () => {
    const { getEnvironmentHost } = await import('./environment')
    const host = getEnvironmentHost()
    attachEnvironmentStatusBridge(host)
    return host.listEnvironments()
  })
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_ADD_OVER_SSH,
    async (_e, input: Parameters<EnvironmentHost['addRemoteOverSsh']>[0]) => {
      const { getEnvironmentHost } = await import('./environment')
      const host = getEnvironmentHost()
      attachEnvironmentStatusBridge(host)
      const result = await host.addRemoteOverSsh(input, (progress) => {
        safeSend(AgentIpcChannels.ENVIRONMENT_INSTALL_PROGRESS, {
          ...progress,
          operation: 'add',
        })
      })
      // Descriptor is structured-clone safe, but drop it to keep the payload lean.
      return {
        connectionId: result.connectionId,
        persisted: result.persisted,
        warnings: result.warnings,
        installed: result.installed,
      }
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_UPGRADE_NODE,
    async (_e, connectionId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      const host = getEnvironmentHost()
      attachEnvironmentStatusBridge(host)
      return host.upgradeRemoteNode(connectionId, (progress) => {
        safeSend(AgentIpcChannels.ENVIRONMENT_INSTALL_PROGRESS, {
          ...progress,
          connectionId,
          operation: 'upgrade',
        })
      })
    },
  )
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_LIST_SSH_CONFIG_HOSTS, async () => {
    const { listSshConfigHosts } = await import('./environment/ssh-config')
    return listSshConfigHosts()
  })
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_LIST_PROJECTS, async (
    _e,
    connectionId: string,
    options?: { refresh?: boolean },
  ) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().listProjects(connectionId, options)
  })
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_OPEN_PROJECT,
    async (
      _e,
      connectionId: string,
      projectPath: string,
      opts?: { createIfMissing?: boolean },
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().openProject(connectionId, projectPath, opts)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_REMOVE_PROJECT,
    async (
      _e,
      connectionId: string,
      input: { projectId?: string; path?: string },
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().removeProject(connectionId, input)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_UPDATE_PROJECT,
    async (
      _e,
      connectionId: string,
      input: {
        projectId?: string
        path?: string
        name?: string
        extraDirs?: string[]
        addExtraDirs?: string[]
        removeExtraDirs?: string[]
      },
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      const updated = await getEnvironmentHost().updateProject(connectionId, input)
      // A rename changes the sidebar label in every window; remote rows repaint
      // off the host-projects bus instead.
      if (connectionId === 'local') {
        safeSend(AgentIpcChannels.RECENT_FOLDERS_CHANGED, getRecentFolders())
      }
      return updated
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_LIST_SESSIONS,
    async (
      _e,
      connectionId: string,
      projectId: string,
      options: { limit: number; offset: number; includeSettled?: boolean; rootsOnly?: boolean; parentSessionId?: string },
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().listSessions(connectionId, projectId, options)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_LIST_PINNED_SESSIONS,
    async (_e, connectionId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().listPinnedSessions(connectionId)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_LIST_SETTLED_SESSIONS,
    async (_e, connectionId: string, options?: { projectPath?: string; limit?: number; offset?: number }) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().listSettledSessions(connectionId, options)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_SEARCH_SESSIONS,
    async (
      _e,
      connectionId: string,
      query: string,
      limit?: number,
      projectPaths?: string[],
      options?: SessionTitleSearchOptions,
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().searchSessionsByTitle(connectionId, query, limit, projectPaths, {
        matchTags: options?.matchTags === true,
      })
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_SEARCH_SESSION_CONTENT,
    async (
      _e,
      connectionId: string,
      query: string,
      limit?: number,
      projectPaths?: string[],
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().searchSessionContent(connectionId, query, limit, projectPaths)
    },
  )
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_LIST_FAILED_REMOTE_SENDS, () => listFailedRemoteSends())
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_SAVE_FAILED_REMOTE_SEND, (_e, record) => saveFailedRemoteSend(record))
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_RESOLVE_FAILED_REMOTE_SEND, (_e, projectPath, messageId, draft) => {
    resolveFailedRemoteSend(projectPath, messageId, draft)
    safeSend(AgentIpcChannels.ENVIRONMENT_FAILED_REMOTE_SEND_RESOLVED, projectPath, messageId)
  })
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_LIST_DRAFTS,
    async (_e, connectionId: string, projectPath?: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().listDrafts(connectionId, projectPath)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_UPSERT_DRAFT,
    async (_e, connectionId: string, draft: DraftUpsertRequest) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().upsertDraft(connectionId, draft)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_DELETE_DRAFT,
    async (_e, connectionId: string, draftId: string, leaseId?: string) => {
      const { getEnvironmentHost } = await import('./environment')
      await getEnvironmentHost().deleteDraft(connectionId, draftId, leaseId)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_OPEN_DRAFT,
    async (_e, connectionId: string, draftId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().openDraft(connectionId, draftId)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_CLOSE_DRAFT,
    async (_e, connectionId: string, draftId: string, leaseId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      await getEnvironmentHost().closeDraft(connectionId, draftId, leaseId)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_DISCONNECT_DRAFT,
    async (_e, connectionId: string, draftId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      await getEnvironmentHost().disconnectDraft(connectionId, draftId)
    },
  )
  // Session operations run as the asking window, which a local grant belongs to.
  const sessionIpc = windowControlIpc(ipcMain)
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_CREATE_SESSION,
    async (
      _e,
      connectionId: string,
      input: SessionCreateRequest,
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().createSession(connectionId, input)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_GET_SESSION,
    async (_e, connectionId: string, sessionId: string, options?: { includeTranscript?: boolean }) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().getSession(connectionId, sessionId, options)
    },
  )
  /** Open a remote session in the chat: follow it and return its window, or `session.load` when that read does not apply. */
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_OPEN_REMOTE_SESSION,
    async (
      _e,
      connectionId: string,
      input: {
        sessionId: string
        projectPath?: string
        providerId?: string
        limit?: number
        before?: number
        full?: boolean
        transcript?: boolean
        viewport?: { width: number; height: number }
        anchor?: { messageId: string; key?: string }
        direction?: 'before' | 'after' | 'around'
      },
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().openRemoteSession(connectionId, input)
    },
  )
  sessionIpc.handle(AgentIpcChannels.ENVIRONMENT_READ_TOOL_CHUNK, async (_e, connectionId: string, input: import('@superone/shared/transcript-window/tool-body').ToolChunkRequest) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().readToolChunk(connectionId, input)
  })
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_LOAD_TRANSCRIPT_FOLD,
    async (_e, connectionId: string, input: { sessionId: string; messageId: string; fold: string }) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().loadRemoteFold(connectionId, input)
    },
  )
  /** Expand a summarized row: the machine that holds the session answers. */
  sessionIpc.handle(AgentIpcChannels.ENVIRONMENT_SUBSCRIBE_DETAIL, async (e, target: DetailTarget, subscriptionId: string) => {
    const { getEnvironmentHost } = await import('./environment')
    // Packets answer this window's expansion; no other window asked for them.
    const sender = e.sender
    return getEnvironmentHost().subscribeSessionDetail(target, subscriptionId, (update) => {
      if (!sender.isDestroyed()) sender.send(AgentIpcChannels.EVENT, { type: 'remote_detail', sessionId: target.sessionId, ...update })
    })
  })
  sessionIpc.handle(AgentIpcChannels.ENVIRONMENT_UNSUBSCRIBE_DETAIL, async (_e, target: DetailTarget, subscriptionId: string) => {
    const { getEnvironmentHost } = await import('./environment')
    await getEnvironmentHost().unsubscribeSessionDetail(target, subscriptionId)
  })
  // Node provider credentials (CRUD + push/pull)
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_LIST_CREDENTIALS,
    async (_e, connectionId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().listRemoteCredentials(connectionId)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_CLAUDE_LIST_ACCOUNTS,
    async (_e, connectionId: string, force?: boolean) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().listRemoteClaudeAccounts(connectionId, force === true)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_CREATE_CREDENTIAL,
    async (_e, connectionId: string, input: Record<string, unknown>) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().createRemoteCredential(connectionId, input)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_UPDATE_CREDENTIAL,
    async (_e, connectionId: string, input: Record<string, unknown>) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().updateRemoteCredential(connectionId, input)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_DELETE_CREDENTIAL,
    async (_e, connectionId: string, id: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().deleteRemoteCredential(connectionId, id)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_LIST_BINDINGS,
    async (_e, connectionId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().listRemoteBindings(connectionId)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_SET_BINDING,
    async (_e, connectionId: string, binding: Record<string, unknown>) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().setRemoteBinding(connectionId, binding)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_CLEAR_BINDING,
    async (_e, connectionId: string, consumer: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().clearRemoteBinding(connectionId, consumer)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_LIST_CUSTOM_PLATFORMS,
    async (_e, connectionId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().listRemoteCustomPlatforms(connectionId)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_UPSERT_CUSTOM_PLATFORM,
    async (_e, connectionId: string, def: Record<string, unknown>) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().upsertRemoteCustomPlatform(connectionId, def)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_DELETE_CUSTOM_PLATFORM,
    async (_e, connectionId: string, id: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().deleteRemoteCustomPlatform(connectionId, id)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_PUSH_LOCAL,
    async (_e, connectionId: string, opts?: { replaceAll?: boolean }) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().pushLocalProvidersToRemote(connectionId, opts)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_PULL_REMOTE,
    async (_e, connectionId: string, opts?: { replaceAll?: boolean }) => {
      const { getEnvironmentHost } = await import('./environment')
      const result = await getEnvironmentHost().pullRemoteProvidersToLocal(connectionId, opts)
      agentService.providerConfigChanged()
      return result
    },
  )
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_AGENT_SETTINGS_GET, async (_e, connectionId: string) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().getRemoteAgentSettings(connectionId)
  })
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_AGENT_SETTINGS_PATCH,
    async (_e, connectionId: string, patch: import('@superone/shared/environment').NodeAgentSettingsPatch) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().patchRemoteAgentSettings(connectionId, patch)
    },
  )
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_SANDBOX_PROBE, async (_e, connectionId: string) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().probeRemoteSandbox(connectionId)
  })
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_PROVIDER_LIST_MODELS,
    async (
      _e,
      connectionId: string,
      harness: string,
      apiProviderId?: string | null,
      force?: boolean,
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().listRemoteModels(connectionId, harness, apiProviderId, force === true)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_SEND_SESSION_MESSAGE,
    async (
      _e,
      connectionId: string,
      input: SessionSendRequest,
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      const host = getEnvironmentHost()
      attachEnvironmentStatusBridge(host)
      return host.sendSessionMessage(connectionId, input)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_MOD_UI,
    async (_e, connectionId: string, sessionId: string, op: ModUiOp, request: ModUiRequest) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().modUi(connectionId, sessionId, op, request)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_PATCH_SESSION_SETTINGS,
    async (_e, connectionId: string, sessionId: string, patch: SessionSettingsPatch) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().patchSessionSettings(connectionId, sessionId, patch)
    },
  )
  sessionIpc.handle(AgentIpcChannels.ENVIRONMENT_DISCONNECT_SESSION_CONTROLLER, (_event, sessionId?: string) => agentService.disconnectSessionController(sessionId))
  sessionIpc.handle(AgentIpcChannels.ENVIRONMENT_CALL_COMPOSER, async (event, connectionId: string, method: import('@superone/shared/environment/composer-requests').ComposerCallMethod, input: import('@superone/shared/environment/composer-requests').ComposerCallMethods[import('@superone/shared/environment/composer-requests').ComposerCallMethod]['input']) => {
    if (method === 'composer.open') (await import('./session/composer-windows')).retainComposerWindow(event.sender)
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().callComposer(connectionId, method, input)
  })
  sessionIpc.handle(AgentIpcChannels.ENVIRONMENT_CALL_SESSION_LIST, async (_e, connectionId: string, method: import('@superone/shared/environment/session-operations').SessionListOperationMethod, input: import('@superone/shared/environment/session-operations').SessionListOperationMethods[import('@superone/shared/environment/session-operations').SessionListOperationMethod]['input']) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().callSessionList(connectionId, method, input)
  })
  sessionIpc.handle(AgentIpcChannels.ENVIRONMENT_CALL_AUTOMATION, async (_e, connectionId: string, method: import('@superone/shared/environment/automation-rpc').AutomationCallMethod, input: import('@superone/shared/environment/automation-rpc').AutomationCallMethods[import('@superone/shared/environment/automation-rpc').AutomationCallMethod]['input']) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().callAutomation(connectionId, method, input)
  })
  sessionIpc.handle(AgentIpcChannels.ENVIRONMENT_CALL_WEBHOOK, async (_e, connectionId: string, method: import('@superone/shared/environment/webhook-rpc').WebhookCallMethod, input: import('@superone/shared/environment/webhook-rpc').WebhookCallMethods[import('@superone/shared/environment/webhook-rpc').WebhookCallMethod]['input']) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().callWebhook(connectionId, method, input)
  })
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_CALL_SESSION,
    async (_e, connectionId: string, sessionId: string, method: SessionCallMethod, input: SessionCallMethods[SessionCallMethod]['input']) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().callSession(connectionId, sessionId, method, input)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_INTERRUPT_SESSION,
    async (_e, connectionId: string, sessionId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().interruptSession(connectionId, sessionId)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_RECLAIM_SESSION_CONTROL,
    async (_e, connectionId: string, sessionId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().reclaimSessionControl(connectionId, sessionId)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_RENAME_SESSION,
    async (_e, connectionId: string, sessionId: string, title: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().renameSession(connectionId, sessionId, title)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_REMOVE_SESSION,
    async (_e, connectionId: string, sessionId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().removeSession(connectionId, sessionId)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_SET_SESSION_READ,
    async (_e, connectionId: string, sessionId: string, read: boolean) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().setSessionRead(connectionId, sessionId, read)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_SET_SESSION_UI_FLAGS,
    async (
      _e,
      connectionId: string,
      sessionId: string,
      flags: { isPinned?: boolean; isHidden?: boolean; isSettled?: boolean },
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().setSessionUiFlags(connectionId, sessionId, flags)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_FORK_SESSION,
    async (
      _e,
      connectionId: string,
      input: SessionForkRequestInput,
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().forkSession(connectionId, input)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_RESPOND_SESSION_PERMISSION,
    async (
      _e,
      connectionId: string,
      input: SessionPermissionAnswer,
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().respondSessionPermission(connectionId, input)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_RESPOND_SESSION_QUESTION,
    async (
      _e,
      connectionId: string,
      input: SessionQuestionAnswer,
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().respondSessionQuestion(connectionId, input)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_RESPOND_SESSION_PLAN,
    async (
      _e,
      connectionId: string,
      input: SessionPlanAnswer,
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().respondSessionPlan(connectionId, input)
    },
  )
  sessionIpc.handle(
    AgentIpcChannels.ENVIRONMENT_RESUME_REMOTE_SESSION_EVENTS,
    async (
      _e,
      connectionId: string,
      input: {
        sessionId: string
        projectPath?: string
        providerId?: string
      },
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().resumeRemoteSessionEvents(connectionId, input)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_BROWSE_PATH,
    async (_e, connectionId: string, absolutePath: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().browsePath(connectionId, absolutePath)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_INSPECT_CLONE_DESTINATION,
    async (
      _e,
      connectionId: string,
      input: { remoteUrl: string; parentPath: string; directoryName?: string },
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().inspectCloneDestination(connectionId, input)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_CLONE_REPOSITORY,
    async (
      e,
      connectionId: string,
      input: {
        remoteUrl: string
        parentPath: string
        directoryName?: string
        shallow?: boolean
        ifExists?: 'reuse-or-rename' | 'reuse'
        cloneId?: string
      },
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      // Reply to the requesting window only — the dialog lives there.
      return getEnvironmentHost().cloneRepository(connectionId, input, (percent) => {
        if (!e.sender.isDestroyed()) {
          e.sender.send(AgentIpcChannels.ENVIRONMENT_CLONE_PROGRESS, {
            cloneId: input.cloneId,
            percent,
          })
        }
      })
    },
  )
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_CONNECT, async (_e, connectionId: string) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().connect(connectionId)
  })
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_DISCONNECT, async (_e, connectionId: string) => {
    const { getEnvironmentHost } = await import('./environment')
    getEnvironmentHost().disconnect(connectionId)
  })
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_FORGET, async (_e, connectionId: string) => {
    const { getEnvironmentHost } = await import('./environment')
    getEnvironmentHost().forget(connectionId)
  })
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_RENAME, async (_e, connectionId: string, label: string) => {
    const { getEnvironmentHost } = await import('./environment')
    getEnvironmentHost().rename(connectionId, label)
  })
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_REORDER, async (_e, connectionIds: unknown) => {
    if (!Array.isArray(connectionIds) || connectionIds.some((id) => typeof id !== 'string')) throw new Error('connectionIds must be a string array')
    const { getEnvironmentHost } = await import('./environment')
    getEnvironmentHost().reorder(connectionIds as string[])
    // Phones list machines once per connect; this tells them to read the order again.
    sessionEvents.publish({ event: { type: 'environment_list_changed' }, source: 'environment' })
  })
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_MEMORY, async (_e, connectionId: string) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().memory(connectionId)
  })
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_RETRY_NOW, async (_e, connectionId: string) => {
    const { getEnvironmentHost } = await import('./environment')
    return getEnvironmentHost().retryNow(connectionId)
  })
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_REPAIR_PAIRING,
    async (
      _e,
      input: RepairPairingInput,
    ) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().repairPairing(input)
    },
  )
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_REPAIR_PAIRING_SSH,
    async (_e, connectionId: string) => {
      const { getEnvironmentHost } = await import('./environment')
      return getEnvironmentHost().repairPairingOverSsh(connectionId, (progress) => {
        safeSend(AgentIpcChannels.ENVIRONMENT_INSTALL_PROGRESS, {
          ...progress,
          connectionId,
          operation: 'repair',
        })
      })
    },
  )

  registerTerminalIpc({
    ipc: ipcMain, manager: terminalManager, remote: remoteTerminalController,
    resolveCwd: resolveTerminalCwd, ensureShellPath,
    ensureControl: async () => {
      if (!terminalManager.hasLeases) await applyNodeHostSettings(readAppSettings())
    },
  })
  ipcMain.handle(AgentIpcChannels.TERMINAL_COMMAND_RULES_LIST, () => listAllTerminalCommandRules())
  ipcMain.handle(AgentIpcChannels.TERMINAL_COMMAND_RULE_REMOVE, (_e, projectKey: string, pattern: string) =>
    removeTerminalCommandRule(projectKey, pattern))


  // Setup agent IPC handlers (does NOT auto-initialize)
  agentService.setCodexListModels((projectPath) => codexService.listModels(projectPath))
  agentService.setCodexProviderChanged((invalidateModelCache) => codexService.handleProviderChanged(invalidateModelCache))
  agentService.setCodexGetAuthStatus((projectPath) => codexService.getAuthStatus(projectPath))
  agentService.setHarnessUsageReader(async (request) => {
    const { readHarnessUsage, readLocalCursorUsage, readLocalOpenCodeGoUsage } = await import('@superone/runtime/usage')
    return readHarnessUsage(request, {
      claudeApiProvider: () => getCachedHarnessResources('claude')?.account?.apiProvider,
      claudeRateLimits: getClaudeRateLimits,
      claudeAccounts: () => listClaudeAccounts(),
      providerRateLimits: getProviderRateLimits,
      // Same routing as the CODEX_GET_RATE_LIMITS / CODEX_GET_ACCOUNT_STATUS IPC: a remote
      // project's Codex lives on the node, so its meter is read over the node RPC.
      codexRateLimits: async (projectPath, apiProviderId, force) => {
        if (parseRemoteProjectKey(projectPath)) {
          const { getEnvironmentHost, remoteCodexGetRateLimits } = await import('./environment')
          return (await remoteCodexGetRateLimits(getEnvironmentHost(), projectPath, apiProviderId, force)) as CodexRateLimits | null
        }
        return codexService.getRateLimits(projectPath, apiProviderId, force)
      },
      codexAccount: async (projectPath, apiProviderId) => {
        if (parseRemoteProjectKey(projectPath)) {
          const { getEnvironmentHost, remoteCodexGetAccountStatus } = await import('./environment')
          return (await remoteCodexGetAccountStatus(getEnvironmentHost(), projectPath, apiProviderId)) as CodexAccountStatus | null
        }
        return codexService.getAccountStatus(apiProviderId)
      },
      codexAccountUsage: async (projectPath, apiProviderId, sessionId, force) => {
        // A Codex session's provider id is its thread id; that is what scopes the thread estimate.
        const threadId = (sessionId ? sessionManager.getSession(sessionId)?.snapshot.providerSessionId : null) ?? null
        if (parseRemoteProjectKey(projectPath)) {
          const { getEnvironmentHost, remoteCodexGetAccountUsage } = await import('./environment')
          return (await remoteCodexGetAccountUsage(getEnvironmentHost(), projectPath, apiProviderId, threadId, force)) as CodexAccountUsage | null
        }
        return codexService.getAccountUsage(projectPath, apiProviderId, threadId, force)
      },
      acpRateLimits: async (agentId, request, force) => {
        const { getAcpRateLimits } = await import('./acp/acp-usage-service')
        return getAcpRateLimits(agentId, force, request.apiProviderId)
      },
      // These read this machine's login; a node project's session bills the node's.
      openCodeRateLimits: async (projectPath, force) => parseRemoteProjectKey(projectPath) ? null : (await readLocalOpenCodeGoUsage(force)).value,
      cursorRateLimits: async (projectPath, force) => parseRemoteProjectKey(projectPath) ? null : (await readLocalCursorUsage(force)).value,
    })
  })
  agentService.setup()

  ipcMain.on(AgentIpcChannels.TRACE, (_e, source: string, type: string, data: unknown, tag?: string) => {
    const worktreeLine = forwardSessionWorktreeTrace(source, data)
    if (worktreeLine) log.debug(worktreeLine)
    const stallLine = forwardUiStallTrace(source, data)
    if (stallLine) log.warn(stallLine)
    trace(source, type, data, tag)
  })

  // App-level IPC handlers
  ipcMain.handle(AgentIpcChannels.SELECT_FOLDER, async (_e, defaultPath?: string) => {
    const result = await dialog.showOpenDialog(getMainWindow(), {
      properties: ['openDirectory', 'createDirectory'],
      ...(defaultPath ? { defaultPath } : {}),
    })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle(AgentIpcChannels.GET_RECENT_FOLDERS, () => {
    return getRecentFoldersWithPresence()
  })

  ipcMain.handle(AgentIpcChannels.ADD_RECENT_FOLDER, async (_event, folderPath: string) => {
    if (!(await pathExistsBounded(folderPath, PATH_EXISTS_OPEN_TIMEOUT_MS))) return false
    await waitForPendingProjectPurge(folderPath)
    addRecentFolder(folderPath)
    return true
  })

  ipcMain.handle(AgentIpcChannels.REMOVE_RECENT_FOLDER, async (_event, folderPath: string, options?: { deleteData?: boolean }) => {
    removeRecentFolder(folderPath, options)
    return getRecentFoldersWithPresence()
  })

  ipcMain.handle(AgentIpcChannels.GET_PROJECT_ID, (_event, folderPath: string) => {
    return getProjectId(folderPath)
  })

  ipcMain.handle(AgentIpcChannels.OPEN_FOLDER, async (_event, folderPath: string) => {
    if (!(await pathExistsBounded(folderPath, PATH_EXISTS_OPEN_TIMEOUT_MS))) return false
    await waitForPendingProjectPurge(folderPath)
    addRecentFolder(folderPath)
    await agentService.openFolder(folderPath)
    codexService.prewarmAppServerConnection(folderPath)
    return true
  })

  ipcMain.handle(AgentIpcChannels.OPEN_TMP_FOLDER, async () => {
    const tmpPath = join(app.getPath('userData'), 'tmp')
    if (!existsSync(tmpPath)) mkdirSync(tmpPath, { recursive: true })
    await agentService.openFolder(tmpPath) // Additive
    codexService.prewarmAppServerConnection(tmpPath)
    return tmpPath
  })

  ipcMain.on(AgentIpcChannels.CLOSE_WINDOW, (event) => {
    const target = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
    if (target && !target.isDestroyed()) target.close()
  })

  ipcMain.handle(AgentIpcChannels.CLOSE_PROJECT, async (_event, folderPath: string) => {
    await agentService.closeProject(folderPath)
    codexService.closeProject(folderPath)
    gitStatusSnapshot.invalidate(folderPath)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_LIST_MODELS, async (_event, projectPath: string, apiProviderId?: string | null, force?: boolean) => {
    const remoteKey = parseRemoteProjectKey(projectPath)
    // Remote: models come only from the node provider store (never local Codex/credentials).
    if (remoteKey) {
      try {
        const { getEnvironmentHost } = await import('./environment')
        const models = (await getEnvironmentHost().listRemoteModels(
          remoteKey.connectionId,
          'codex',
          apiProviderId ?? null,
          force === true,
        )) as ModelOption[]
        return Array.isArray(models) ? models : []
      } catch (err) {
        log.warn('[CODEX_LIST_MODELS] remote listModels failed: %s', err)
        return []
      }
    }

    return harnessCatalog.listCodexModels(projectPath, apiProviderId, force)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_GET_AUTH_STATUS, async (_event, projectPath: string) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexGetAuthStatus } = await import('./environment')
      const status = await remoteCodexGetAuthStatus(getEnvironmentHost(), projectPath)
      if (status) return status
      // Fail closed with an explicit offline marker — never invent a "healthy"
      // chatgpt profile that would hide a disconnected node.
      throw new Error('Remote Codex auth status unavailable (node not connected or project unresolved)')
    }
    return codexService.getAuthStatus(projectPath)
  })

  registerCodexAccountIpc(codexService)
  registerCodexUsageIpc(codexService)
  registerCodexVoiceIpc(codexService)
  registerGrokAuthIpc()
  registerAntigravityAuthIpc({
    onCredentialsChanged: (accountId) => { void sessionManager.releaseAccountRuntimes('acp-antigravity', accountId) },
  })

  ipcMain.handle(AgentIpcChannels.CODEX_GET_SERVER_DIAGNOSTICS, async (_event, projectPath: string, apiProviderId?: string | null) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexGetServerDiagnostics } = await import('./environment')
      return remoteCodexGetServerDiagnostics(getEnvironmentHost(), projectPath, apiProviderId ?? null)
    }
    return codexService.getServerDiagnostics(projectPath, apiProviderId ?? null)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_GET_CONFIG_REQUIREMENTS, async (_event, projectPath: string, apiProviderId?: string | null) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexGetConfigRequirements } = await import('./environment')
      return remoteCodexGetConfigRequirements(getEnvironmentHost(), projectPath, apiProviderId ?? null)
    }
    return codexService.getConfigRequirements(projectPath, apiProviderId ?? null)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_CONSUME_RATE_LIMIT_RESET, async (_event, projectPath: string, apiProviderId?: string | null, creditId?: string | null) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexConsumeRateLimitReset } = await import('./environment')
      return remoteCodexConsumeRateLimitReset(
        getEnvironmentHost(),
        projectPath,
        apiProviderId ?? null,
        creditId ?? null,
      )
    }
    return codexService.consumeRateLimitReset(projectPath, apiProviderId ?? null, creditId ?? null)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_MCP_OAUTH_LOGIN, async (
    _event,
    projectPath: string,
    serverName: string,
    apiProviderId?: string | null,
    options?: CodexMcpOauthLoginOptions,
  ) => {
    if (parseRemoteProjectKey(projectPath)) {
      // The node runs Codex's sign-in; the authorization page opens in this desktop's browser.
      const { getEnvironmentHost, remoteCodexLoginMcpOauth } = await import('./environment')
      return remoteCodexLoginMcpOauth(
        getEnvironmentHost(),
        projectPath,
        serverName,
        apiProviderId ?? null,
        options,
        (url) => shell.openExternal(url),
      )
    }
    return codexService.loginMcpServerOauth(
      projectPath,
      serverName,
      apiProviderId ?? null,
      (url) => shell.openExternal(url),
      options,
    )
  })

  ipcMain.handle(AgentIpcChannels.CODEX_EXTERNAL_AGENT_DETECT, async (_event, projectPath: string, apiProviderId?: string | null) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexDetectExternalAgent } = await import('./environment')
      const result = await remoteCodexDetectExternalAgent(
        getEnvironmentHost(),
        projectPath,
        apiProviderId ?? null,
      )
      if (result && typeof result === 'object' && Array.isArray((result as { items?: unknown }).items)) {
        return (result as { items: CodexExternalAgentItem[] }).items
      }
      return Array.isArray(result) ? result : []
    }
    return codexService.detectExternalAgentConfig(projectPath, apiProviderId ?? null)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_EXTERNAL_AGENT_IMPORT, async (_event, projectPath: string, items: CodexExternalAgentItem[], apiProviderId?: string | null) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexImportExternalAgent } = await import('./environment')
      return remoteCodexImportExternalAgent(
        getEnvironmentHost(),
        projectPath,
        items,
        apiProviderId ?? null,
      )
    }
    return codexService.importExternalAgentConfig(projectPath, items, apiProviderId ?? null)
  })

  ipcMain.handle(AgentIpcChannels.CLAUDE_GET_RATE_LIMITS, (_event, force?: boolean, credentialDir?: string | null, preferCached = false) => {
    if (credentialDir) claudeAccountStore().assertManaged(credentialDir)
    return getClaudeRateLimits(force ?? false, credentialDir ?? null, preferCached)
  })

  registerClaudeAccountIpc()

  ipcMain.handle(AgentIpcChannels.PROVIDER_GET_RATE_LIMITS, (_event, apiProviderId: string, force?: boolean) => {
    return getProviderRateLimits(apiProviderId, force ?? false)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_SET_AUTH, async (_event, projectPath: string, request: CodexSetAuthRequest) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexSetAuth } = await import('./environment')
      return remoteCodexSetAuth(getEnvironmentHost(), projectPath, request)
    }
    return codexService.setAuth(projectPath, request)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_HOOKS_LIST, (_event, projectPath: string, opts?: { forceReload?: boolean }) => {
    return codexHooksService.list(projectPath, opts)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_MCP_STATUS, async (_event, projectPath: string, serverName?: string) => {
    if (parseRemoteProjectKey(projectPath)) {
      throw new Error('Codex MCP status for remote projects must be provided by the remote node')
    }
    const statuses = await codexService.withAppServerRequest(projectPath, async (request) => {
      const result = await request('mcpServerStatus/list', {
        detail: 'full',
      })
      return Array.isArray(result.data) ? result.data : []
    })
    const { mapCodexMcpStatusForIpc } = await import('./codex/codex-mcp-status')
    const mapped = statuses.map(mapCodexMcpStatusForIpc).filter((entry): entry is import('@superone/shared/agent-types').McpServerInfo => entry !== null)
    return serverName ? mapped.filter((entry) => entry.name === serverName) : mapped
  })

  ipcMain.handle(AgentIpcChannels.CODEX_MARKETPLACE_ADD, async (_event, projectPath: string, request: import('@superone/shared/agent-types').CodexMarketplaceAddRequest) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexMarketplaceAdd } = await import('./environment')
      return remoteCodexMarketplaceAdd(getEnvironmentHost(), projectPath, request)
    }
    return codexMarketplaceService.add(projectPath, request)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_MARKETPLACE_REMOVE, async (_event, projectPath: string, marketplaceName: string) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexMarketplaceRemove } = await import('./environment')
      return remoteCodexMarketplaceRemove(getEnvironmentHost(), projectPath, marketplaceName)
    }
    return codexMarketplaceService.remove(projectPath, marketplaceName)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_MARKETPLACE_UPGRADE, async (_event, projectPath: string, marketplaceName?: string) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexMarketplaceUpgrade } = await import('./environment')
      return remoteCodexMarketplaceUpgrade(getEnvironmentHost(), projectPath, marketplaceName)
    }
    return codexMarketplaceService.upgrade(projectPath, marketplaceName)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_LIST, async (_event, projectPath: string) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexPluginsList } = await import('./environment')
      const result = await remoteCodexPluginsList(getEnvironmentHost(), projectPath)
      if (result && typeof result === 'object' && Array.isArray((result as { plugins?: unknown }).plugins)) {
        return (result as { plugins: unknown[] }).plugins
      }
      return Array.isArray(result) ? result : []
    }
    return codexPluginsService.listPlugins(projectPath)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_READ, (_event, projectPath: string, key: string) => {
    // Node admin surface has no plugins.read; remote paths have no local FS.
    if (parseRemoteProjectKey(projectPath)) return null
    return codexPluginsService.readPlugin(projectPath, key)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_READ_FILE, (_event, projectPath: string, key: string, relativePath: string) => {
    if (parseRemoteProjectKey(projectPath)) return null
    return codexPluginsService.readPluginFile(projectPath, key, relativePath)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_DELETE, async (_event, projectPath: string, key: string) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexPluginsUninstall } = await import('./environment')
      await remoteCodexPluginsUninstall(getEnvironmentHost(), projectPath, key)
      return
    }
    await codexPluginsService.uninstallPlugin(projectPath, key)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_LIST_MARKETPLACE, async (_event, projectPath: string) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexPluginsList } = await import('./environment')
      const result = await remoteCodexPluginsList(getEnvironmentHost(), projectPath, {
        marketplace: true,
      })
      if (result && typeof result === 'object' && Array.isArray((result as { plugins?: unknown }).plugins)) {
        return (result as { plugins: unknown[] }).plugins
      }
      return Array.isArray(result) ? result : []
    }
    return codexPluginsService.listMarketplacePlugins(projectPath)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_INSTALL, async (_event, projectPath: string, key: string) => {
    if (parseRemoteProjectKey(projectPath)) {
      const { getEnvironmentHost, remoteCodexPluginsInstall } = await import('./environment')
      await remoteCodexPluginsInstall(getEnvironmentHost(), projectPath, key)
      return
    }
    await codexPluginsService.installPlugin(projectPath, key)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_CATEGORY, async (_event, projectPath: string, slug: string, pageToken?: string | null) => {
    const remote = Boolean(projectPath && parseRemoteProjectKey(projectPath))
    const page = await fetchCodexPluginCategory(slug, pageToken)
    if (remote) return { ...page, remote: true }
    try {
      const installed = await codexPluginsService.listInstalledIdentities(projectPath ?? '')
      return { ...page, plugins: applyCodexInstalledCards(page.plugins, installed), remote: false }
    } catch {
      return { ...page, remote: false }
    }
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_DETAIL, async (_event, projectPath: string, pluginId: string) => {
    const remote = Boolean(projectPath && parseRemoteProjectKey(projectPath))
    const plugin = await fetchCodexPluginDetail(pluginId)
    if (remote) return { plugin, remote: true }
    try {
      const installed = await codexPluginsService.listInstalledIdentities(projectPath ?? '')
      const [stamped] = applyCodexInstalledCards([plugin], installed)
      return { plugin: stamped ?? plugin, remote: false }
    } catch {
      return { plugin, remote: false }
    }
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_DIRECTORY, async (_event, projectPath: string) => {
    const remote = Boolean(projectPath && parseRemoteProjectKey(projectPath))
    const sections = await fetchCodexPluginHome()
    if (remote) return { sections, remote: true }
    try {
      const installed = await codexPluginsService.listInstalledIdentities(projectPath ?? '')
      return { sections: applyCodexInstalledPlugins(sections, installed), remote: false }
    } catch {
      return { sections, remote: false }
    }
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_SEARCH, async (_event, projectPath: string, searchTerm: string) => {
    if (projectPath && parseRemoteProjectKey(projectPath)) return { plugins: [], remote: true }
    const plugins = await codexPluginsService.searchPluginShelf(projectPath ?? '', searchTerm)
    return { plugins, remote: false }
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_PERSONAL, async (_event, projectPath: string) => {
    if (projectPath && parseRemoteProjectKey(projectPath)) return { plugins: [], remote: true }
    const plugins = await codexPluginsService.listPersonalPluginShelf(projectPath ?? '')
    return { plugins, remote: false }
  })

  ipcMain.handle(AgentIpcChannels.CODEX_PLUGINS_INSTALL_TARGET, async (_event, projectPath: string, target: CodexPluginInstallTarget) => {
    if (projectPath && parseRemoteProjectKey(projectPath)) {
      throw new Error(CodexPluginDirectoryError.remoteInstall)
    }
    await codexPluginsService.installPluginTarget(projectPath ?? '', target)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_MCP_SAVE_CONFIG, (_event, projectPath: string, name: string, config: Record<string, unknown>, scope: 'user' | 'project') => {
    saveCodexMcpConfig(name, config, scope, projectPath)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_MCP_DELETE_CONFIG, (_event, projectPath: string, name: string, scope: 'user' | 'project') => {
    deleteCodexMcpConfig(name, scope, projectPath)
  })

  ipcMain.handle(AgentIpcChannels.CODEX_MCP_TOGGLE_CONFIG, (_event, projectPath: string, name: string, disabled: boolean, scope: 'user' | 'project') => {
    toggleCodexMcpConfig(name, disabled, scope, projectPath)
  })

  ipcMain.handle(AgentIpcChannels.MCPB_PREVIEW, (_event, filePath: string) => {
    return previewMcpbBundle(filePath)
  })

  ipcMain.handle(AgentIpcChannels.MCPB_INSTALL, (_event, request: Parameters<typeof installMcpbBundle>[0]) => {
    return installMcpbBundle(request)
  })

  ipcMain.handle(AgentIpcChannels.MCPB_UNINSTALL, (_event, name: string) => {
    return uninstallMcpbBundle(name)
  })

  ipcMain.handle(AgentIpcChannels.MCPB_LIST, () => {
    return listInstalledMcpb()
  })

  ipcMain.handle(AgentIpcChannels.MCPB_REVEAL, (_event, name: string) => {
    return revealMcpbBundle(name)
  })

  // Every session pane refreshes on the same signal (its turn going idle), so
  // the requests arrive together and want the same snapshot. No TTL: a refresh
  // often follows a checkout the user just made, and must not read a stale one.
  const gitInfoCoalescer = new AsyncCoalescer<GitInfoResult>()

  ipcMain.handle(AgentIpcChannels.GIT_INFO, (_event, folderPath: string) =>
    gitInfoCoalescer.get(folderPath, async () => {
      const startedAt = Date.now()
      try {
        if (parseRemoteProjectKey(folderPath)) {
          const { getEnvironmentHost } = await import('./environment')
          const { getRemoteGitInfo } = await import('./environment/remote-file-tree')
          return getRemoteGitInfo(getEnvironmentHost(), folderPath)
        }
        let branch: string
        try {
          branch = await gitRun(folderPath, ['rev-parse', '--abbrev-ref', 'HEAD'], undefined, GIT_READ_OPTS)
        } catch {
          const ref = await gitRun(folderPath, ['symbolic-ref', 'HEAD'], undefined, GIT_READ_OPTS)
          branch = ref.replace('refs/heads/', '')
        }
        const status = await gitRun(folderPath, ['status', '--porcelain', '-uall'], undefined, GIT_READ_OPTS)
        const files = status ? status.split('\n').filter(Boolean).length : 0
        let insertions = 0
        let deletions = 0
        if (files > 0) {
          try {
            const shortstat = await gitRun(folderPath, ['diff', 'HEAD', '--shortstat'], undefined, GIT_READ_OPTS)
            const insMatch = shortstat.match(/(\d+) insertion/)
            const delMatch = shortstat.match(/(\d+) deletion/)
            if (insMatch) insertions = parseInt(insMatch[1])
            if (delMatch) deletions = parseInt(delMatch[1])
          } catch {
            /* no HEAD yet or no tracked changes */
          }
          try {
            const untrackedRaw = await gitRun(folderPath, ['ls-files', '--others', '--exclude-standard', '-z'], undefined, GIT_READ_OPTS)
            const untracked = untrackedRaw ? untrackedRaw.split('\0').filter(Boolean) : []
            for (const rel of untracked) {
              try {
                insertions += await countAddedLines(join(folderPath, rel))
              } catch {
                /* skip unreadable */
              }
            }
          } catch {
            /* no untracked or git unavailable */
          }
        }
        const elapsed = Date.now() - startedAt
        if (elapsed > GIT_INFO_SLOW_MS) logSlowGit('GIT_INFO', folderPath, elapsed, `changedFiles=${files}`)
        return {
          branch,
          ...(files > 0 ? { dirty: { files, insertions, deletions } } : {}),
        }
      } catch (err) {
        // `null` means "not a repo" and makes ChatStatusBar offer "Init Git".
        // Only git's own not-a-repository answer earns that; any other failure
        // (no binary, unaccepted Xcode license, dubious ownership) is reported
        // so the bar can show why instead of offering an init that would fail too.
        if (isNotGitRepoError(err)) return null
        logGitFailure('GIT_INFO', folderPath, err, existsSync(join(folderPath, '.git')))
        return { branch: null, error: gitErrorMessage(err) }
      }
    }),
  )

  ipcMain.handle(AgentIpcChannels.GIT_IS_REPO, async (_event, folderPath: string) => {
    if (parseRemoteProjectKey(folderPath)) {
      const { getEnvironmentHost } = await import('./environment')
      const { getRemoteGitIsRepo } = await import('./environment/remote-file-tree')
      return (await getRemoteGitIsRepo(getEnvironmentHost(), folderPath)) === true
    }
    return existsSync(join(folderPath, '.git'))
  })

  ipcMain.handle(AgentIpcChannels.GIT_INIT, async (_event, folderPath: string) => {
    if (parseRemoteProjectKey(folderPath)) {
      const { getEnvironmentHost } = await import('./environment')
      const { remoteGitInit } = await import('./environment/remote-file-tree')
      const result = await remoteGitInit(getEnvironmentHost(), folderPath)
      if (result.ok) invalidateGitReads(folderPath)
      return result
    }
    if (!existsSync(folderPath)) return { ok: false, error: 'Folder does not exist' }
    if (existsSync(join(folderPath, '.git'))) return { ok: true }
    try {
      await gitRun(folderPath, ['init'])
      invalidateGitReads(folderPath)
      return { ok: true }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      log.warn('[GIT_INIT] failed for %s: %s', folderPath, error)
      return { ok: false, error }
    }
  })

  ipcMain.handle(AgentIpcChannels.GIT_LIST_BRANCHES, async (_event, folderPath: string) => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { getRemoteGitBranches } = await import('./environment/remote-file-tree')
        return localBranchList((await getRemoteGitBranches(getEnvironmentHost(), folderPath)) ?? { error: 'not a remote project' })
      }
      const local = await readLocalBranchNames((args) => gitRun(folderPath, args))
      return { local }
    } catch (err) {
      return { local: [] as string[], error: gitErrorMessage(err) }
    }
  })

  ipcMain.handle(AgentIpcChannels.GIT_LOG, async (_event, folderPath: string, query?: string) => {
    try {
      const normalizedQuery = query?.trim().toLowerCase()
      const args = normalizedQuery
        ? ['log', '--format=%H%x00%P%x00%s%x00%an%x00%ai']
        : ['log', '--format=%H%x00%P%x00%s%x00%an%x00%ai', '-50']
      const raw = await gitRun(folderPath, args)
      if (!raw) return []
      const entries = raw.split('\n').filter(Boolean).map((line) => {
        const [sha, parents, message, author, date] = line.split('\0')
        return { sha, parents: parents ? parents.split(' ') : [], message, author, date }
      })
      if (!normalizedQuery) return entries
      return entries
        .filter((entry) =>
          entry.sha.toLowerCase().includes(normalizedQuery)
          || entry.message.toLowerCase().includes(normalizedQuery)
        )
        .slice(0, 50)
    } catch {
      return []
    }
  })

  ipcMain.handle(
    AgentIpcChannels.GIT_MENTION_REFS,
    async (_event, folderPath: string, kind: GitMentionRefKind, query?: string) => {
      if (!isGitMentionRefKind(kind)) return { ok: false, reason: 'error', error: `unknown ref kind ${String(kind)}` }
      const { resolveGitMentionRefs } = await import('./git/mention-refs')
      return resolveGitMentionRefs(folderPath, kind, query ?? '')
    },
  )

  ipcMain.handle(
    AgentIpcChannels.GIT_MENTION_REFS_BATCH,
    async (_event, folderPath: string, kinds: GitMentionRefKind[], query?: string, perKindLimit?: number) => {
      if (!Array.isArray(kinds) || kinds.some((k) => !isGitMentionRefKind(k))) {
        return { ok: false, reason: 'error', error: 'invalid ref kinds' }
      }
      const { resolveGitMentionRefsForKinds } = await import('./git/mention-refs')
      return resolveGitMentionRefsForKinds(folderPath, kinds, query ?? '', perKindLimit)
    },
  )

  ipcMain.handle(AgentIpcChannels.GIT_MENTION_CAPABILITIES, async (_event, folderPath: string, refresh?: boolean) => {
    const { resolveGitMentionCapabilities } = await import('./git/mention-refs')
    return resolveGitMentionCapabilities(folderPath, { refresh: refresh === true })
  })

  ipcMain.handle(
    AgentIpcChannels.GIT_REF_STATES,
    async (
      _event,
      folderPath: string,
      repoIdentity: string | null | undefined,
      refs: Array<{ kind: 'issue' | 'pr'; number: string }>,
    ) => {
      const { resolveGitHubRefStates } = await import('./git/mention-refs')
      return resolveGitHubRefStates(folderPath, repoIdentity, Array.isArray(refs) ? refs : [])
    },
  )

  ipcMain.handle(AgentIpcChannels.GIT_SWITCH_BRANCH, async (_event, folderPath: string, branch: string) => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { remoteSwitchBranch } = await import('./environment/remote-worktree')
        const result = await remoteSwitchBranch(getEnvironmentHost(), folderPath, branch, false)
        if (result.ok) invalidateGitReads(folderPath)
        return result
      }
      await checkoutExistingBranch((args) => gitRun(folderPath, args), branch)
      invalidateGitReads(folderPath)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: gitErrorMessage(err) }
    }
  })

  ipcMain.handle(AgentIpcChannels.GIT_CREATE_BRANCH, async (_event, folderPath: string, branch: string) => {
    if (parseRemoteProjectKey(folderPath)) {
      const { getEnvironmentHost } = await import('./environment')
      const { remoteSwitchBranch } = await import('./environment/remote-worktree')
      const result = await remoteSwitchBranch(getEnvironmentHost(), folderPath, branch, true)
      if (result.ok) invalidateGitReads(folderPath)
      return result
    }
    const safeRef = sanitizeGitRef(branch)
    try {
      await gitRun(folderPath, ['rev-parse', '--verify', 'HEAD'])
    } catch {
      return { ok: false, error: 'Cannot create a new branch before the first commit. Commit once, then create the branch.' }
    }
    try {
      await gitRun(folderPath, ['checkout', '-b', safeRef])
      invalidateGitReads(folderPath)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: gitErrorMessage(err) }
    }
  })

  ipcMain.handle(AgentIpcChannels.GIT_WORKTREE_EXISTS, async (_event, worktreePath: string, projectPath: string) => {
    const { worktreeExists } = await import('./git/worktree-alive')
    return worktreeExists(worktreePath, projectPath)
  })

  ipcMain.handle(AgentIpcChannels.GIT_WORKTREE_INFO, async (_event, folderPath: string) => {
    if (parseRemoteProjectKey(folderPath)) {
      const { getEnvironmentHost } = await import('./environment')
      const { getRemoteWorktreeInfo } = await import('./environment/remote-file-tree')
      return getRemoteWorktreeInfo(getEnvironmentHost(), folderPath)
    }
    return getWorktreeInfo(folderPath)
  })

  ipcMain.handle(AgentIpcChannels.GIT_SWITCH_WORKTREE, async (_event, folderPath: string, wtPath: string, gitBranch: string | null) => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        // Remote: no local SessionManager cwd. Renderer stores activePath; next
        // sendSessionMessage applies session.setCwd via cwdHostPath. Existence is on node.
        void gitBranch
        logWorktreeWrite('GIT_SWITCH_WORKTREE', {
          projectPath: folderPath,
          sessionId: null,
          before: null,
          after: wtPath,
          unsent: false,
        })
        return { ok: true as const }
      }
      if (!existsSync(wtPath)) return { ok: false as const, error: 'Worktree path not found' }
      await agentService.applyWorktreeSelection(folderPath, wtPath, gitBranch)
      logWorktreeWrite('GIT_SWITCH_WORKTREE', {
        projectPath: folderPath,
        sessionId: null,
        before: null,
        after: wtPath,
        unsent: false,
      })
      return { ok: true as const }
    } catch (err) {
      return { ok: false as const, error: gitErrorMessage(err) }
    }
  })

  ipcMain.handle(AgentIpcChannels.GIT_CHECKED_OUT_BRANCHES, async (_event, folderPath: string) => {
    if (parseRemoteProjectKey(folderPath)) {
      const { getEnvironmentHost } = await import('./environment')
      const { remoteCheckedOutBranches } = await import('./environment/remote-worktree')
      return (await remoteCheckedOutBranches(getEnvironmentHost(), folderPath)) ?? []
    }
    return getCheckedOutBranches(folderPath)
  })

  ipcMain.handle(AgentIpcChannels.GIT_ACTIVATE_WORKTREE, async (_event, folderPath: string, request: WorktreeActivateRequest | null) => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { remoteActivateWorktree } = await import('./environment/remote-worktree')
        const result = await remoteActivateWorktree(getEnvironmentHost(), folderPath, request)
        if (result.ok) {
          invalidateGitReads(folderPath)
          logWorktreeWrite('GIT_ACTIVATE_WORKTREE', {
            projectPath: folderPath,
            sessionId: null,
            before: null,
            after: result.path,
            unsent: false,
          })
        }
        return result
      }
      if (request === null) {
        await agentService.applyWorktreeSelection(folderPath, folderPath, null)
        invalidateGitReads(folderPath)
        logWorktreeWrite('GIT_ACTIVATE_WORKTREE', {
          projectPath: folderPath,
          sessionId: null,
          before: null,
          after: folderPath,
          unsent: false,
        })
        return { ok: true as const, path: folderPath }
      }
      const result = await activateWorktree(folderPath, request)
      await agentService.applyWorktreeSelection(folderPath, result.path, result.recordedBranch)
      invalidateGitReads(folderPath)
      logWorktreeWrite('GIT_ACTIVATE_WORKTREE', {
        projectPath: folderPath,
        sessionId: null,
        before: null,
        after: result.path,
        unsent: false,
      })
      return { ok: true as const, path: result.path }
    } catch (err) {
      return { ok: false as const, error: gitErrorMessage(err) }
    }
  })

  ipcMain.handle(AgentIpcChannels.GIT_HANDOFF_TO_LOCAL, async (_event, worktreePath: string, folderPath?: string) => {
    try {
      const projectKey =
        folderPath && parseRemoteProjectKey(folderPath)
          ? folderPath
          : parseRemoteProjectKey(worktreePath)
            ? worktreePath
            : null
      if (projectKey && parseRemoteProjectKey(projectKey)) {
        // Prefer explicit project key when provided; otherwise derive connection from worktree remote key.
        const remoteFolder =
          folderPath && parseRemoteProjectKey(folderPath)
            ? folderPath
            : (() => {
                const wt = parseRemoteProjectKey(worktreePath)
                // Project key is unknown if only worktree remote path is given — use connection + path's project via open.
                return wt ? worktreePath : null
              })()
        if (remoteFolder) {
          const { getEnvironmentHost } = await import('./environment')
          const { remoteHandoffToMain } = await import('./environment/remote-worktree')
          // folderPath should be the project key; if worktreePath is remote, pass project via folderPath arg.
          const proj =
            folderPath && parseRemoteProjectKey(folderPath) ? folderPath : remoteFolder
          const result = await remoteHandoffToMain(getEnvironmentHost(), proj, worktreePath)
          if (result.ok) invalidateGitReads(proj)
          return result
        }
      }
      const result = await handoffToLocal(worktreePath)
      if (result.ok) invalidateGitReads(worktreePath)
      return result
    } catch (err) {
      log.warn('[handoff] unexpected failure:', err)
      return { ok: false as const, reason: 'error' as const, error: gitErrorMessage(err) }
    }
  })

  ipcMain.handle(AgentIpcChannels.GIT_HANDOFF_PREVIEW, async (_event, worktreePath: string, folderPath?: string) => {
    if (folderPath && parseRemoteProjectKey(folderPath)) {
      const { getEnvironmentHost } = await import('./environment')
      const { remoteHandoffPreview } = await import('./environment/remote-worktree')
      return remoteHandoffPreview(getEnvironmentHost(), folderPath, worktreePath)
    }
    if (parseRemoteProjectKey(worktreePath)) {
      const { getEnvironmentHost } = await import('./environment')
      const { remoteHandoffPreview } = await import('./environment/remote-worktree')
      // Need project key for projectId — use worktree remote path's connection + resolve via list
      return remoteHandoffPreview(getEnvironmentHost(), worktreePath, worktreePath)
    }
    return getHandoffPreview(worktreePath)
  })

  // Checkout sources: other environments' checkouts, git remotes, pull requests.
  const checkoutSources = async () => {
    const [mod, { desktopCheckoutSourceDeps }] = await Promise.all([
      import('./git/checkout-sources'),
      import('./git/checkout-source-deps'),
    ])
    return { mod, deps: desktopCheckoutSourceDeps() }
  }
  ipcMain.handle(AgentIpcChannels.GIT_CHECKOUT_SOURCES, async (_event, folderPath: string) => {
    const { mod, deps } = await checkoutSources()
    return mod.checkoutSourcesInfo(deps, folderPath)
  })
  ipcMain.handle(AgentIpcChannels.GIT_CHECKOUT_SOURCE_BRANCHES, async (_event, folderPath: string, source: CheckoutSource, options?: { fetch?: boolean }) => {
    const { mod, deps } = await checkoutSources()
    return mod.listSourceBranches(deps, folderPath, source, { fetch: options?.fetch === true })
  })
  ipcMain.handle(AgentIpcChannels.GIT_LOCAL_BRANCH_SOURCES, async (_event, folderPath: string) => {
    const { mod, deps } = await checkoutSources()
    return mod.localBranchSources(deps, folderPath).catch(() => ({}))
  })
  const runningCheckouts = new Map<string, AbortController>()
  ipcMain.handle(AgentIpcChannels.GIT_CHECKOUT_FROM_SOURCE, async (event, request: CheckoutFromSourceRequest) => {
    const { mod, deps } = await checkoutSources()
    const operationId = typeof request.operationId === 'string' ? request.operationId : null
    const abort = new AbortController()
    if (operationId) runningCheckouts.set(operationId, abort)
    try {
      const result = await mod.checkoutFromSource(deps, request, {
        signal: abort.signal,
        onProgress: (phase, done, total) => {
          if (!operationId || event.sender.isDestroyed()) return
          event.sender.send(AgentIpcChannels.GIT_CHECKOUT_PROGRESS, { operationId, phase, done, total })
        },
      })
      if (result.ok) invalidateGitReads(request.folderPath)
      else if (result.reason === 'error') log.warn('[checkout-source] failed:', result.error)
      return result
    } finally {
      if (operationId) runningCheckouts.delete(operationId)
    }
  })
  ipcMain.handle(AgentIpcChannels.GIT_CHECKOUT_CANCEL, (_event, operationId: string) => {
    runningCheckouts.get(operationId)?.abort()
  })

  ipcMain.handle(AgentIpcChannels.GIT_ASSIGN_BRANCH, async (_event, folderPath: string, worktreePath: string, name: string) => {
    if (parseRemoteProjectKey(folderPath)) {
      const { getEnvironmentHost } = await import('./environment')
      const { remoteAssignBranch } = await import('./environment/remote-worktree')
      const result = await remoteAssignBranch(getEnvironmentHost(), folderPath, worktreePath, name)
      if (result.ok) invalidateGitReads(folderPath)
      return result
    }
    const result = await assignBranch(worktreePath, name)
    if (result.ok) {
      await agentService.applyWorktreeSelection(folderPath, worktreePath, result.branch)
      invalidateGitReads(folderPath)
    }
    return result
  })

  const EXT_LANG: Record<string, string> = {
    '.ts': 'typescript', '.tsx': 'tsx', '.js': 'javascript', '.jsx': 'jsx',
    '.py': 'python', '.rb': 'ruby', '.rs': 'rust', '.go': 'go', '.java': 'java',
    '.json': 'json', '.ipynb': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'toml',
    '.html': 'html', '.css': 'css', '.scss': 'scss', '.md': 'markdown',
    '.sh': 'bash', '.sql': 'sql', '.swift': 'swift', '.kt': 'kotlin',
    '.c': 'c', '.cpp': 'cpp', '.cs': 'csharp', '.php': 'php',
  }

  ipcMain.handle(AgentIpcChannels.GIT_STATUS_FILES, async (_event, folderPath: string) => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { getRemoteGitStatusFiles } = await import('./environment/remote-file-tree')
        return (await getRemoteGitStatusFiles(getEnvironmentHost(), folderPath)) ?? []
      }
      const raw = await gitRun(folderPath, ['status', '--porcelain=v1', '-uall'])
      if (!raw) return []
      return parseGitStatusFiles(raw)
    } catch {
      return []
    }
  })

  ipcMain.handle(AgentIpcChannels.GIT_DIFF_FILE, async (_event, folderPath: string, filePath: string, staged: boolean) => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { getRemoteGitDiffFile } = await import('./environment/remote-file-tree')
        return (
          (await getRemoteGitDiffFile(getEnvironmentHost(), folderPath, filePath, staged)) ?? {
            path: filePath,
            diff: '',
          }
        )
      }
      const args = staged
        ? ['diff', '--cached', '--', filePath]
        : ['diff', '--', filePath]
      const diff = await gitRun(folderPath, args)
      return { path: filePath, diff }
    } catch {
      return { path: filePath, diff: '' }
    }
  })

  ipcMain.handle(AgentIpcChannels.SESSION_PROJECT, async (_event, sessionId: string) => {
    // The renderer only knows the sessions it loaded; the database knows every local one.
    const { projectPathOfSession } = await import('./db/db-sessions')
    return projectPathOfSession(sessionId)
  })

  const BINARY_IMAGE_EXTS = BINARY_IMAGE_EXTENSIONS
  const PDF_EXTS = PDF_EXTENSIONS
  const VIDEO_EXTS = VIDEO_EXTENSIONS
  const AUDIO_EXTS = AUDIO_EXTENSIONS
  const MODEL_EXTS = MODEL_EXTENSIONS
  ipcMain.handle(AgentIpcChannels.STAT_PREVIEW_FILE, async (_event, root: string, filePath: string) => {
    // A remote root re-stats on the node (inline-files-previewer.md §2.2);
    // the local resolver would only ever answer `missing` for a node path.
    const { statPreviewerFileForRoot } = await import('./environment/files-previewer-context')
    const remote = await statPreviewerFileForRoot(root, filePath)
    if (remote) return remote
    const { resolvePreviewerFile } = await import('./generative-ui/files-previewer-payload')
    return resolvePreviewerFile({ path: filePath }, { root })
  })

  ipcMain.handle(AgentIpcChannels.COMPOSE_USDZ_PREVIEW, async (_event, bytes: Uint8Array, selections: Record<string, string>) => {
    const { composeUsdzPreview } = await import('./usdz-preview')
    return composeUsdzPreview(bytes, selections)
  })

  ipcMain.handle(AgentIpcChannels.LIST_DEVICE_MODELS, async () => {
    const { listDeviceModels } = await import('./device-models')
    return listDeviceModels()
  })

  ipcMain.handle(AgentIpcChannels.LOAD_DEVICE_MODEL, async (_event, model: string, color?: string) => {
    if (typeof model !== 'string') throw new Error('Device model must be a string')
    if (color !== undefined && typeof color !== 'string') throw new Error('Device model color must be a string')
    const { loadDeviceModel } = await import('./device-models')
    return loadDeviceModel(model, color)
  })

  ipcMain.handle(AgentIpcChannels.READ_PROJECT_FILE, async (_event, folderPath: string, filePath: string) => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { readRemoteProjectFile } = await import('./environment/remote-file-tree')
        return (
          (await readRemoteProjectFile(getEnvironmentHost(), folderPath, filePath)) ?? {
            path: filePath,
            content: '',
            language: 'text',
          }
        )
      }
      const ext = extname(filePath).toLowerCase()
      // Local preview reads any file on this machine, inside the folder or not.
      const fullPath = resolveRealPath(isAbsolute(filePath) ? filePath : join(folderPath, filePath))
      // The viewer streams media by path; one outside the media roots would 403.
      ;(await import('./media/media-readable-roots')).grantPreviewMedia(fullPath)
      if (BINARY_IMAGE_EXTS.has(ext)) return { path: filePath, content: '', language: 'image' }
      if (PDF_EXTS.has(ext)) return { path: filePath, content: '', language: 'pdf' }
      if (VIDEO_EXTS.has(ext)) return { path: filePath, content: '', language: 'video' }
      if (AUDIO_EXTS.has(ext)) return { path: filePath, content: '', language: 'audio' }
      if (MODEL_EXTS.has(ext)) return { path: filePath, content: '', language: 'model' }
      // Office packages are ZIP files, so the NUL sniff below would call them
      // binary. Stat first: a huge workbook must not be pulled into the viewer.
      if (officePreviewKind(filePath)) {
        const size = (await stat(fullPath)).size
        if (size > OFFICE_PREVIEW_MAX_BYTES) return { path: filePath, content: '', language: 'too-large' }
        return { path: filePath, content: '', language: 'office' }
      }
      const kind = await detectTextOrBinary(fullPath, maxReadableBytes(ext))
      if (kind === 'binary') return { path: filePath, content: '', language: 'binary' }
      if (kind === 'too-large') return { path: filePath, content: '', language: 'too-large' }
      const content = await readFile(fullPath, 'utf-8')
      if (ext === '.svg') return { path: filePath, content, language: 'svg' }
      const language = EXT_LANG[ext] ?? 'text'
      return { path: filePath, content, language }
    } catch (err) {
      return { path: filePath, content: '', language: 'text', error: (err as Error).message }
    }
  })

  ipcMain.handle(AgentIpcChannels.SAVE_FILE, async (_event, folderPath: string, filePath: string, content: string) => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { saveRemoteProjectFile } = await import('./environment/remote-file-tree')
        return (
          (await saveRemoteProjectFile(getEnvironmentHost(), folderPath, filePath, content)) ?? {
            ok: false,
            error: 'remote save failed',
          }
        )
      }
      // Absolute paths (including outside the project) are writable — local files
      // opened from chat chips. Relative paths stay sandboxed to the project.
      const isAbs = isAbsolute(filePath) || /^[A-Za-z]:[\\/]/.test(filePath)
      const fullPath = isAbs
        ? resolveRealPath(filePath)
        : validatePathInProject(folderPath, join(folderPath, filePath))
      await writeFile(fullPath, content, 'utf-8')
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle(AgentIpcChannels.SAVE_FILE_BYTES, async (_event, folderPath: string, filePath: string, bytes: Uint8Array) => {
    try {
      const view = bytes instanceof Uint8Array ? bytes : null
      const refusal = officeBytesSaveRefusal(folderPath, filePath, view?.byteLength ?? -1)
      if (refusal || !view) {
        const error = refusal === 'remote'
          ? 'Remote office files cannot be saved'
          : refusal === 'size'
            ? 'File too large to save'
            : 'Office save was refused'
        return { ok: false, error }
      }
      // Same path rules as SAVE_FILE. The bytes stay a Buffer: the string
      // channel would encode a ZIP as UTF-8 and corrupt the package.
      const isAbs = isAbsolute(filePath) || /^[A-Za-z]:[\\/]/.test(filePath)
      const fullPath = isAbs
        ? resolveRealPath(filePath)
        : validatePathInProject(folderPath, join(folderPath, filePath))
      await writeFile(fullPath, view)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  const SKIP_DIRS = new Set(['.git'])

  async function entryIsDirectory(
    dir: string,
    entry: { name: string; isDirectory(): boolean; isSymbolicLink(): boolean },
  ): Promise<boolean> {
    if (entry.isDirectory()) return true
    if (entry.isSymbolicLink()) {
      try {
        return (await stat(join(dir, entry.name))).isDirectory()
      } catch {
        return false
      }
    }
    return false
  }

  async function decorateEntries<T extends { name: string; isDirectory(): boolean; isSymbolicLink(): boolean }>(
    dir: string,
    entries: T[],
  ): Promise<{ entry: T; isDir: boolean }[]> {
    const decorated = await Promise.all(
      entries.map(async (entry) => ({ entry, isDir: await entryIsDirectory(dir, entry) })),
    )
    return decorated.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
      return a.entry.name.localeCompare(b.entry.name)
    })
  }

  const EMPTY_PARSED_STATUS: ParsedGitStatus = {
    statusMap: new Map(),
    ignoredDirs: new Set(),
    untrackedDirs: new Set(),
  }

  ipcMain.handle(AgentIpcChannels.GIT_FILE_TREE, async (_event, folderPath: string) => {
    try {
      let parsed: ParsedGitStatus = EMPTY_PARSED_STATUS
      try {
        const raw = await gitRun(folderPath, GIT_TREE_STATUS_ARGS)
        if (raw) parsed = parseGitStatusOutput(raw)
      } catch { /* not a git repo or no commits */ }

      async function walk(dir: string): Promise<FileTreeEntry[]> {
        const entries = await readdir(dir, { withFileTypes: true })
        const result: FileTreeEntry[] = []

        const sorted = await decorateEntries(dir, entries)

        for (const { entry, isDir } of sorted) {
          if (SKIP_DIRS.has(entry.name)) continue
          if (entry.name === '.DS_Store') continue

          const fullPath = join(dir, entry.name)
          const relPath = relative(folderPath, fullPath).split(/[/\\]/).join('/')

          const pair = resolveEntryStatusPair(relPath, isDir, parsed)
          if (isDir) {
            const children = await walk(fullPath)
            result.push({
              name: entry.name,
              path: relPath,
              isDirectory: true,
              children,
              gitIndex: pair.index,
              gitWorktree: pair.worktree,
            })
          } else {
            result.push({
              name: entry.name,
              path: relPath,
              isDirectory: false,
              gitIndex: pair.index,
              gitWorktree: pair.worktree,
            })
          }
        }
        return result
      }

      return await walk(folderPath)
    } catch {
      return []
    }
  })

  // Read once per directory listing, so a short TTL is what keeps a deep tree
  // expansion from re-running the status read for every folder. The file
  // watcher also invalidates this on any change (see FILE_WATCH_START).
  const GIT_STATUS_CACHE_TTL_MS = 1500
  const gitStatusSnapshot = new AsyncCoalescer<ParsedGitStatus>(GIT_STATUS_CACHE_TTL_MS)

  /** Worktree and @git reads follow the checkout. Drop them when git or the watcher says it changed. */
  function invalidateGitReads(folderPath: string): void {
    gitStatusSnapshot.invalidate(folderPath)
    invalidateLocalGitReads(folderPath)
    if (!parseRemoteProjectKey(folderPath)) return
    void import('./environment/remote-file-tree').then(({ invalidateRemoteGitReads }) => {
      invalidateRemoteGitReads(folderPath)
    })
  }

  function getGitStatusMap(folderPath: string) {
    return gitStatusSnapshot.get(folderPath, async () => {
      try {
        const raw = await gitRun(folderPath, GIT_TREE_STATUS_ARGS, undefined, GIT_READ_OPTS)
        if (raw) return parseGitStatusOutput(raw)
      } catch (err) {
        logGitFailure('GIT_STATUS_MAP', folderPath, err, existsSync(join(folderPath, '.git')))
      }
      return {
        statusMap: new Map<string, GitStatusPair>(),
        ignoredDirs: new Set<string>(),
        untrackedDirs: new Set<string>(),
      }
    })
  }

  ipcMain.handle(AgentIpcChannels.GIT_LIST_DIR, async (_event, folderPath: string, dirRelPath: string) => {
    try {
      // Remote projects use workspace RPC (not local readdir on the remote: key).
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { listRemoteFileTreeDir } = await import('./environment/remote-file-tree')
        const remoteEntries = await listRemoteFileTreeDir(
          getEnvironmentHost(),
          folderPath,
          dirRelPath ?? '',
        )
        return remoteEntries ?? []
      }

      const parsed = await getGitStatusMap(folderPath)
      const targetDir = dirRelPath ? join(folderPath, dirRelPath) : folderPath
      const entries = await readdir(targetDir, { withFileTypes: true })

      const sorted = await decorateEntries(targetDir, entries)

      const result: FileTreeEntry[] = []
      for (const { entry, isDir } of sorted) {
        if (SKIP_DIRS.has(entry.name) || entry.name === '.DS_Store') continue
        const relPath = dirRelPath ? dirRelPath + '/' + entry.name : entry.name
        const pair = resolveEntryStatusPair(relPath, isDir, parsed)
        result.push({
          name: entry.name,
          path: relPath,
          isDirectory: isDir,
          children: undefined,
          gitIndex: pair.index,
          gitWorktree: pair.worktree,
        })
      }
      return result
    } catch (err) {
      log.error('[GIT_LIST_DIR] error:', err)
      return []
    }
  })

  function validatePathInProject(folderPath: string, relPath: string): string {
    const normalizedFolder = resolve(folderPath)
    const absPath = resolve(folderPath, relPath)
    if (!absPath.startsWith(normalizedFolder + sep) && absPath !== normalizedFolder) {
      throw new Error('Path escapes project directory')
    }
    return absPath
  }

  ipcMain.handle(AgentIpcChannels.FILE_MOVE, async (_event, folderPath: string, srcRelPath: string, destDirRelPath: string): Promise<FileOpResult> => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { moveRemoteFile } = await import('./environment/remote-file-tree')
        return (
          (await moveRemoteFile(getEnvironmentHost(), folderPath, srcRelPath, destDirRelPath)) ?? {
            ok: false,
            error: 'remote move failed',
          }
        )
      }
      const srcAbs = validatePathInProject(folderPath, srcRelPath)
      const destDirAbs = validatePathInProject(folderPath, destDirRelPath)
      const destAbs = join(destDirAbs, basename(srcAbs))
      try {
        await access(destAbs)
        return { ok: false, error: `Target already exists: ${basename(srcAbs)}` }
      } catch { /* target doesn't exist, good */ }
      await rename(srcAbs, destAbs)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle(AgentIpcChannels.FILE_COPY_IN, async (_event, folderPath: string, destDirRelPath: string, absolutePaths: string[]): Promise<FileOpResult> => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { copyLocalPathsIntoRemote } = await import('./environment/remote-file-tree')
        return (
          (await copyLocalPathsIntoRemote(
            getEnvironmentHost(),
            folderPath,
            destDirRelPath,
            absolutePaths,
          )) ?? { ok: false, error: 'remote copy failed' }
        )
      }
      const destDirAbs = validatePathInProject(folderPath, destDirRelPath)
      for (const srcPath of absolutePaths) {
        const remote = parseRemoteProjectKey(srcPath)
        const name = basename(remote ? remote.path : srcPath)
        const destAbs = join(destDirAbs, name)
        try {
          await access(destAbs)
          return { ok: false, error: `Target already exists: ${name}` }
        } catch { /* doesn't exist, good */ }
        if (remote) {
          // A row dragged out of a remote tree: fetch it from the node.
          const { getEnvironmentHost } = await import('./environment')
          const { exportRemotePath } = await import('./environment/remote-file-tree')
          // A half-fetched folder would refuse every retry as "already exists".
          await exportRemotePath(getEnvironmentHost(), srcPath, destAbs).catch(async (err: unknown) => {
            await rm(destAbs, { recursive: true, force: true })
            throw err
          })
        } else {
          await cp(srcPath, destAbs, { recursive: true })
        }
      }
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle(AgentIpcChannels.FILE_MOVE_IN, async (_event, folderPath: string, destDirRelPath: string, absolutePaths: string[]): Promise<FileOpResult> => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { movePathsIntoRemote } = await import('./environment/remote-file-tree')
        return (
          (await movePathsIntoRemote(
            getEnvironmentHost(),
            folderPath,
            destDirRelPath,
            absolutePaths,
          )) ?? { ok: false, error: 'remote move failed' }
        )
      }
      const destDirAbs = validatePathInProject(folderPath, destDirRelPath)
      for (const srcPath of absolutePaths) {
        const name = basename(srcPath)
        const destAbs = join(destDirAbs, name)
        try {
          await access(destAbs)
          return { ok: false, error: `Target already exists: ${name}` }
        } catch { /* doesn't exist, good */ }
        await cp(srcPath, destAbs, { recursive: true })
        await rm(srcPath, { recursive: true })
      }
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle(AgentIpcChannels.FILE_DELETE, async (_event, folderPath: string, relPath: string): Promise<FileOpResult> => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { deleteRemoteFile } = await import('./environment/remote-file-tree')
        return (
          (await deleteRemoteFile(getEnvironmentHost(), folderPath, relPath)) ?? {
            ok: false,
            error: 'remote delete failed',
          }
        )
      }
      const absPath = validatePathInProject(folderPath, relPath)
      await shell.trashItem(absPath)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle(AgentIpcChannels.FILE_CREATE, async (_event, folderPath: string, parentRelPath: string, name: string, kind: FileEntryKind): Promise<FileOpResult> => {
    try {
      if (name.includes('/') || name.includes('\\')) {
        return { ok: false, error: 'Name cannot contain path separators' }
      }
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { createRemoteEntry } = await import('./environment/remote-file-tree')
        return (
          (await createRemoteEntry(getEnvironmentHost(), folderPath, parentRelPath, name, kind)) ?? {
            ok: false,
            error: 'remote create failed',
          }
        )
      }
      const abs = validatePathInProject(folderPath, parentRelPath ? `${parentRelPath}/${name}` : name)
      // `wx` / non-recursive mkdir both fail with EEXIST instead of clobbering.
      if (kind === 'directory') await mkdir(abs)
      else await writeFile(abs, '', { flag: 'wx' })
      return { ok: true }
    } catch (err) {
      const e = err as NodeJS.ErrnoException
      return { ok: false, error: e.code === 'EEXIST' ? `Target already exists: ${name}` : e.message }
    }
  })

  ipcMain.handle(AgentIpcChannels.FILE_RENAME, async (_event, folderPath: string, relPath: string, newName: string): Promise<FileOpResult> => {
    try {
      if (parseRemoteProjectKey(folderPath)) {
        const { getEnvironmentHost } = await import('./environment')
        const { renameRemoteFile } = await import('./environment/remote-file-tree')
        return (
          (await renameRemoteFile(getEnvironmentHost(), folderPath, relPath, newName)) ?? {
            ok: false,
            error: 'remote rename failed',
          }
        )
      }
      if (newName.includes('/') || newName.includes('\\')) {
        return { ok: false, error: 'Name cannot contain path separators' }
      }
      const oldAbs = validatePathInProject(folderPath, relPath)
      const newAbs = join(dirname(oldAbs), newName)
      if (!newAbs.startsWith(resolve(folderPath) + sep)) {
        return { ok: false, error: 'Renamed path escapes project directory' }
      }
      try {
        await access(newAbs)
        const [oldStat, newStat] = await Promise.all([stat(oldAbs), stat(newAbs)])
        if (oldStat.ino !== newStat.ino) {
          return { ok: false, error: `Target already exists: ${newName}` }
        }
      } catch { /* target doesn't exist, good */ }
      await rename(oldAbs, newAbs)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle(AgentIpcChannels.FILE_DOWNLOAD_REMOTE, async (_event, folderPath: string, relPath: string): Promise<FileOpResult> => {
    if (!parseRemoteProjectKey(folderPath) || !relPath) return { ok: false, error: 'not a remote entry' }
    const { dedupeWritePath } = await import('./file-bridge')
    const target = dedupeWritePath(join(app.getPath('downloads'), basename(relPath)))
    try {
      const { getEnvironmentHost } = await import('./environment')
      const { exportRemotePath } = await import('./environment/remote-file-tree')
      await exportRemotePath(getEnvironmentHost(), `${folderPath.replace(/\/+$/, '')}/${relPath}`, target)
      shell.showItemInFolder(target)
      return { ok: true }
    } catch (err) {
      await rm(target, { recursive: true, force: true })
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle(AgentIpcChannels.FILE_FETCH_REMOTE, async (_event, keys: string[]) => {
    const { getEnvironmentHost } = await import('./environment')
    const { localCopyOfRemotePath } = await import('./environment/remote-file-tree')
    const { mediaFileGrants } = await import('./media/media-file-grants')
    const copies: Array<{ path: string; size: number; isDirectory: boolean }> = []
    for (const key of keys) {
      if (!parseRemoteProjectKey(key)) throw new Error(`not a remote entry: ${key}`)
      const path = await localCopyOfRemotePath(getEnvironmentHost(), key)
      const info = await stat(path)
      // Grant a finished file copy so the renderer can read it as a dropped file.
      if (info.isFile()) mediaFileGrants().add(path)
      copies.push({ path, size: info.size, isDirectory: info.isDirectory() })
    }
    return copies
  })

  ipcMain.handle(AgentIpcChannels.REMOTE_DRAG_DOWNLOAD_BASE, async () => {
    const { getEnvironmentHost } = await import('./environment')
    const { remoteDragDownloadBase } = await import('./environment/remote-drag-download')
    return remoteDragDownloadBase(getEnvironmentHost)
  })

  ipcMain.handle(AgentIpcChannels.FILE_SHOW_IN_FOLDER, async (_event, folderPath: string, relPath: string) => {
    // Remote project keys are not local paths — local shell reveal would open the wrong place.
    if (typeof folderPath === 'string' && folderPath.startsWith('remote:')) {
      return
    }
    // Absolute relPath (or Windows drive path) is revealed as-is so out-of-project
    // file chips can "Show in Folder". Relative paths stay inside the project.
    const isAbs = !!relPath && (isAbsolute(relPath) || /^[A-Za-z]:[\\/]/.test(relPath))
    const absPath = isAbs
      ? resolveRealPath(relPath)
      : validatePathInProject(folderPath, relPath)
    if (relPath === '') {
      await shell.openPath(absPath)
    } else {
      shell.showItemInFolder(absPath)
    }
  })

  // Menu icons arrive as black 2x alpha masks. macOS template images take the
  // menu's text colour; Windows and Linux draw the pixels as-is, so tint them to
  // the native menu theme or they sink into a dark menu.
  const nativeMenuIcon = (dataURL: string): Electron.NativeImage => {
    if (process.platform === 'darwin') {
      const icon = nativeImage.createEmpty()
      icon.addRepresentation({ scaleFactor: 2, dataURL })
      icon.setTemplateImage(true)
      return icon
    }
    const mask = nativeImage.createFromDataURL(dataURL)
    const { width, height } = mask.getSize()
    const bitmap = mask.toBitmap()
    const level = nativeTheme.shouldUseDarkColors ? 255 : 0
    // Premultiplied BGRA: grey `level` at alpha `a` stores level·a/255 per colour channel.
    for (let i = 0; i < bitmap.length; i += 4) {
      const v = Math.round((level * bitmap[i + 3]) / 255)
      bitmap[i] = v
      bitmap[i + 1] = v
      bitmap[i + 2] = v
    }
    return nativeImage.createFromBitmap(bitmap, { width, height, scaleFactor: 2 })
  }

  ipcMain.handle(AgentIpcChannels.SHOW_CONTEXT_MENU, async (event, items: NativeContextMenuItemSpec[]) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
    return await new Promise<string | null>((resolve) => {
      let chosen: string | null = null
      const build = (specs: NativeContextMenuItemSpec[]): Electron.MenuItemConstructorOptions[] =>
        specs.map((spec) => {
          if (spec.type === 'separator') return { type: 'separator' }
          const item: Electron.MenuItemConstructorOptions = {
            // Labels are plain text (file and App names); Electron reads a single `&` as a mnemonic marker and drops it.
            label: spec.label?.replaceAll('&', '&&'),
            enabled: spec.enabled !== false,
          }
          if (spec.iconDataUrl) item.icon = nativeMenuIcon(spec.iconDataUrl)
          if (spec.submenu) item.submenu = build(spec.submenu)
          else item.click = () => { chosen = spec.id ?? null }
          return item
        })
      const menu = Menu.buildFromTemplate(build(items))
      menu.popup({ window: win, callback: () => resolve(chosen) })
    })
  })

  const startDragWithIcon = (event: Electron.IpcMainEvent, files: string[], icon: Electron.NativeImage): void => {
    if (icon.isEmpty()) {
      log.warn('[start-drag] skipped: empty drag icon for %s', files[0])
      return
    }
    event.sender.startDrag({ files, file: files[0], icon })
  }

  ipcMain.on(AgentIpcChannels.START_DRAG, (event, paths: string[], iconOpts?: { png: ArrayBuffer; scaleFactor?: number }) => {
    // Prefer a fully-sync path when every path exists locally and a PNG icon was
    // supplied. Remote tree rows drag in-page and never reach this handler.
    const run = async (): Promise<void> => {
      const files = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string' && existsSync(p)) : []
      if (files.length === 0) {
        log.warn('[start-drag] skipped: no draggable files for %o', paths)
        return
      }
      if (iconOpts?.png) {
        const icon = nativeImage.createFromBuffer(Buffer.from(iconOpts.png), {
          scaleFactor: iconOpts.scaleFactor ?? 1,
        })
        if (icon.isEmpty()) {
          log.warn('[start-drag] skipped: empty supplied icon for %s', files[0])
          return
        }
        event.sender.startDrag({ files, file: files[0], icon })
        return
      }
      const thumb = imageDragThumbnail(nativeImage.createFromPath(files[0]), files[0])
      if (thumb) {
        event.sender.startDrag({ files, file: files[0], icon: thumb })
        return
      }
      const icon = await app.getFileIcon(files[0], {
        size: files[0].endsWith('.app') ? 'normal' : 'small',
      })
      if (icon.isEmpty()) {
        log.warn('[start-drag] skipped: empty file icon for %s', files[0])
        return
      }
      event.sender.startDrag({ files, file: files[0], icon })
    }
    try {
      // Sync fast-path: all local + PNG (Computer Use float / file chips).
      if (
        iconOpts?.png &&
        Array.isArray(paths) &&
        paths.every((p) => typeof p === 'string' && existsSync(p))
      ) {
        const files = paths as string[]
        const icon = nativeImage.createFromBuffer(Buffer.from(iconOpts.png), {
          scaleFactor: iconOpts.scaleFactor ?? 1,
        })
        if (icon.isEmpty()) {
          log.warn('[start-drag] skipped: empty supplied icon for %s', files[0])
          return
        }
        event.sender.startDrag({ files, file: files[0], icon })
        return
      }
      // A picture with no canvas snapshot (the files-previewer card) still
      // needs its thumbnail before the drag gesture moves on.
      if (
        !iconOpts?.png &&
        Array.isArray(paths) &&
        paths.length > 0 &&
        paths.every((p) => typeof p === 'string' && existsSync(p))
      ) {
        const file = paths[0]
        const thumb = imageDragThumbnail(nativeImage.createFromPath(file), file)
        if (thumb) {
          event.sender.startDrag({ files: paths, file, icon: thumb })
          return
        }
      }
      void run().catch((err) => log.warn('[start-drag] failed:', err))
    } catch (err) {
      log.warn('[start-drag] failed:', err)
    }
  })

  ipcMain.on(
    AgentIpcChannels.MINIAPP_START_DRAG,
    async (
      event,
      projectDir: string,
      appId: string,
      paths: string[],
      iconOpts?: { png: ArrayBuffer; scaleFactor?: number },
    ) => {
      if (!Array.isArray(paths) || paths.length === 0) return
      if (typeof projectDir !== 'string' || typeof appId !== 'string') return
      try {
        const files: string[] = []
        for (const path of paths) {
          if (!isPathExposableByApp(projectDir, appId, path)) {
            log.warn('[miniapp start-drag] path outside app scope: %s', path)
            continue
          }
          if (existsSync(path)) files.push(path)
          else log.warn('[miniapp start-drag] file not found: %s', path)
        }
        if (files.length === 0) return
        const { nativeImage } = await import('electron')
        let icon: Electron.NativeImage
        if (iconOpts?.png) {
          // Caller-supplied icon (e.g. the runtime's filename pill).
          icon = nativeImage.createFromBuffer(Buffer.from(iconOpts.png), {
            scaleFactor: iconOpts.scaleFactor ?? 1,
          })
        } else if (/\.(png|jpe?g|gif|webp|bmp|avif|ico|tiff?)$/i.test(files[0])) {
          // Image file: build a small, faded thumbnail from the file itself.
          const full = nativeImage.createFromPath(files[0])
          if (full.isEmpty()) {
            icon = await app.getFileIcon(files[0], { size: 'small' })
          } else {
            const { width, height } = full.getSize()
            const scale = Math.min(1, 120 / Math.max(width, height))
            const small =
              scale < 1 ? full.resize({ width: Math.round(width * scale), height: Math.round(height * scale) }) : full
            try {
              const size = small.getSize()
              const bmp = small.toBitmap()
              for (let i = 3; i < bmp.length; i += 4) bmp[i] = Math.round(bmp[i] * 0.65)
              icon = nativeImage.createFromBitmap(bmp, { width: size.width, height: size.height, scaleFactor: 1 })
            } catch {
              icon = small
            }
          }
        } else {
          icon = await app.getFileIcon(files[0], { size: 'small' })
        }
        startDragWithIcon(event, files, icon)
      } catch (err) {
        log.warn('[miniapp start-drag] failed:', err)
      }
    },
  )

  ipcMain.on(AgentIpcChannels.MINIAPP_SHOW_ITEM_IN_FOLDER, (_event, projectDir: string, appId: string, path: string) => {
    if (typeof projectDir !== 'string' || typeof appId !== 'string') return
    if (!isPathExposableByApp(projectDir, appId, path)) {
      log.warn('[miniapp show-item] path outside app scope: %s', path)
      return
    }
    shell.showItemInFolder(path)
  })

  ipcMain.handle(AgentIpcChannels.PATH_STAT, async (_event, p: string): Promise<{ isFile: boolean; isDirectory: boolean } | null> => {
    try {
      const s = await stat(p)
      return { isFile: s.isFile(), isDirectory: s.isDirectory() }
    } catch {
      return null
    }
  })

  const READABLE_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'])
  const READABLE_IMAGE_MIME: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
  }
  const MAX_READABLE_IMAGE_BYTES = 10 * 1024 * 1024

  ipcMain.handle(AgentIpcChannels.READ_FILE_AS_DATA_URI, async (_event, absPath: string) => {
    try {
      if (typeof absPath !== 'string' || !isAbsolute(absPath)) {
        return { ok: false, error: 'Path must be absolute' }
      }
      const ext = extname(absPath).toLowerCase()
      if (!READABLE_IMAGE_EXTS.has(ext)) {
        return { ok: false, error: `Unsupported file extension: ${ext}` }
      }
      const info = await stat(absPath)
      if (!info.isFile()) {
        return { ok: false, error: 'Not a regular file' }
      }
      if (info.size > MAX_READABLE_IMAGE_BYTES) {
        return { ok: false, error: `File too large (${info.size} bytes)` }
      }
      const buf = await readFile(absPath)
      const mime = READABLE_IMAGE_MIME[ext] ?? 'application/octet-stream'
      return { ok: true, dataUri: `data:${mime};base64,${buf.toString('base64')}` }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle(AgentIpcChannels.MEDIA_GEN_PROVIDERS, () => getMediaProviderStatuses())

  const speechSpeakAbort = new Map<number, AbortController>()

  ipcMain.handle(AgentIpcChannels.SPEECH_SPEAK, async (event, request: { text?: unknown; messageId?: unknown }) => {
    const senderId = event.sender.id
    speechSpeakAbort.get(senderId)?.abort()
    const controller = new AbortController()
    speechSpeakAbort.set(senderId, controller)
    try {
      const { speakText } = await import('./speech/service')
      return await speakText({
        text: typeof request?.text === 'string' ? request.text : '',
        ...(typeof request?.messageId === 'string' ? { messageId: request.messageId.slice(0, 200) } : {}),
      }, {
        signal: controller.signal,
        onClip: (clip) => {
          if (event.sender.isDestroyed()) return
          event.sender.send(AgentIpcChannels.SPEECH_SPEAK_CLIP, {
            mediaType: clip.mediaType,
            audioBase64: Buffer.from(clip.bytes).toString('base64'),
            ...(clip.sampleRate != null ? { sampleRate: clip.sampleRate } : {}),
          })
        },
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      trace('speech.speak', 'error', { name: error instanceof Error ? error.name : 'Error', message, stage: 'handler' })
      return { ok: false as const, error: message }
    } finally {
      if (speechSpeakAbort.get(senderId) === controller) speechSpeakAbort.delete(senderId)
    }
  })

  ipcMain.handle(AgentIpcChannels.SPEECH_SPEAK_CANCEL, (event) => {
    speechSpeakAbort.get(event.sender.id)?.abort()
  })

  ipcMain.handle(AgentIpcChannels.SPEECH_SPEAK_HAS_SAVED, async (_event, messageId: unknown) => {
    if (typeof messageId !== 'string' || !messageId) return false
    const { hasSpeechCache } = await import('./speech/cache')
    return hasSpeechCache(messageId)
  })

  ipcMain.handle(AgentIpcChannels.SPEECH_SPEAK_SAVED, async (_event, messageId: unknown) => {
    if (typeof messageId !== 'string' || !messageId) return { ok: false as const, error: 'Missing message' }
    const { readSpeechCache } = await import('./speech/cache')
    const clips = await readSpeechCache(messageId)
    if (!clips) return { ok: false as const, error: 'No saved audio' }
    return {
      ok: true as const,
      clips: clips.map((clip) => ({ mediaType: clip.mediaType, audioBase64: Buffer.from(clip.bytes).toString('base64') })),
    }
  })

  ipcMain.handle(AgentIpcChannels.SPEECH_LIST_VOICES, async () => {
    const { listSpeechVoiceCatalog } = await import('./speech/voices')
    return listSpeechVoiceCatalog()
  })

  ipcMain.handle(AgentIpcChannels.SPEECH_PREVIEW_VOICE, async (_event, voiceId: unknown) => {
    if (typeof voiceId !== 'string') return { ok: false as const, error: 'invalid' as const }
    const { previewSpeechVoice } = await import('./speech/preview')
    return previewSpeechVoice(voiceId)
  })

  ipcMain.handle(AgentIpcChannels.MODEL_CATALOG_GET, async () => {
    const { getModelCatalog } = await import('./model-catalog')
    return getModelCatalog()
  })

  ipcMain.handle(AgentIpcChannels.MODEL_CATALOG_REFRESH, async () => {
    const { refreshModelCatalog } = await import('./model-catalog')
    return refreshModelCatalog()
  })

  ipcMain.handle(
    AgentIpcChannels.RESOLVE_WORKFLOW_AGENT_TRANSCRIPTS,
    async (_event, params: { agentIds?: unknown; logPath?: unknown }) => {
      if (!params || typeof params !== 'object' || !Array.isArray(params.agentIds)) return {}
      const agentIds = params.agentIds.filter((id): id is string => typeof id === 'string')
      const logPath = typeof params.logPath === 'string' && isAbsolute(params.logPath) ? params.logPath : undefined
      return resolveAntigravityWorkflowAgentTranscripts({ agentIds, logPath })
    },
  )

  ipcMain.handle(AgentIpcChannels.READ_WORKFLOW_OUTPUT, async (_event, filePath: string) => {
    if (typeof filePath !== 'string' || !isAbsolute(filePath)) return null
    return readWorkflowOutput(filePath)
  })

  ipcMain.handle(AgentIpcChannels.DISCOVER_GROK_WORKFLOWS, async (_event, projectPath?: string | null) => {
    const path = typeof projectPath === 'string' && projectPath.trim() ? projectPath.trim() : null
    return discoverGrokWorkflows(path)
  })

  ipcMain.handle(AgentIpcChannels.READ_SUBAGENT_TRANSCRIPT, async (_event, outputFile: string, dir?: string) => {
    if (typeof outputFile !== 'string' || !isAbsolute(outputFile)) return null
    return readSubagentTranscript(outputFile, typeof dir === 'string' ? dir : undefined)
  })

  ipcMain.handle(AgentIpcChannels.SAVE_FILE_AS, async (_event, sourcePath: string, defaultName: string, defaultDir?: string) => {
    try {
      if (typeof sourcePath !== 'string' || !isAbsolute(sourcePath)) {
        return { ok: false, error: 'Source path must be absolute' }
      }
      await access(sourcePath)
      const ext = extname(sourcePath).toLowerCase().replace(/^\./, '') || 'png'
      const name = defaultName || basename(sourcePath)
      const defaultPath = defaultDir && isAbsolute(defaultDir) ? join(defaultDir, name) : name
      const result = await dialog.showSaveDialog(mainWindow ?? undefined!, {
        defaultPath,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      })
      if (result.canceled || !result.filePath) {
        return { ok: false, canceled: true }
      }
      await cp(sourcePath, result.filePath)
      return { ok: true, savedPath: result.filePath }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle(AgentIpcChannels.GET_VIDEO_FRAME_INFO, (_event, filePath: string, currentTime: number) =>
    getVideoFrameInfo(filePath, currentTime),
  )

  ipcMain.handle(
    AgentIpcChannels.SAVE_TEXT_AS,
    async (_event, text: string, suggestedName: string) => {
      try {
        const ext = extname(suggestedName).toLowerCase().replace(/^\./, '') || 'txt'
        const result = await dialog.showSaveDialog(mainWindow ?? undefined!, {
          defaultPath: suggestedName,
          filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
        })
        if (result.canceled || !result.filePath) return { ok: false, canceled: true }
        await writeFile(result.filePath, text, 'utf8')
        return { ok: true, savedPath: result.filePath }
      } catch (err) {
        return { ok: false, error: (err as Error).message }
      }
    },
  )

  ipcMain.handle(AgentIpcChannels.OPEN_EXTERNAL_LINK, (_event, url: string) => {
    if (!/^https?:\/\//i.test(url)) {
      throw new Error(`Blocked: only http/https URLs are allowed, got: ${url}`)
    }
    return shell.openExternal(url)
  })

  ipcMain.handle(AgentIpcChannels.MOBILE_APP_DOWNLOADS, () =>
    getMobileAppDownloads(mobileTrackForVariant(variantId())))

  ipcMain.handle(AgentIpcChannels.CLIPBOARD_READ, () => {
    return clipboard.readText()
  })

  // Electron 44 replaced the clipboard module with the async W3C API: writeText
  // returns a promise now, so it has to be returned for the renderer's await to
  // mean anything, and writeImage is gone in favour of write([ClipboardItem]).
  ipcMain.handle(AgentIpcChannels.CLIPBOARD_WRITE, (_event, text: string) => {
    return clipboard.writeText(text)
  })

  ipcMain.handle(AgentIpcChannels.CLIPBOARD_WRITE_IMAGE, async (_event, absPath: string) => {
    const { nativeImage, ClipboardItem } = await import('electron')
    const img = nativeImage.createFromPath(absPath)
    if (img.isEmpty()) return { ok: false, error: 'Failed to read image' }
    // Buffer is typed over ArrayBufferLike, which BlobPart does not accept; the
    // PNG is a fresh allocation either way, so re-wrapping it costs one copy.
    const png = new Uint8Array(img.toPNG())
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })])
    return { ok: true }
  })

  ipcMain.handle(AgentIpcChannels.BROWSER_FETCH_IMAGE, async (_event, url: string, partition?: string) => {
    try {
      if (typeof url !== 'string') return { ok: false, error: 'Invalid URL' }
      const targetPartition = typeof partition === 'string' && isBrowserPartition(partition) ? partition : undefined
      const { buf, mimeType } = await fetchBrowserBytes(url, 'image/png', targetPartition)
      return { ok: true, base64: buf.toString('base64'), mimeType }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle(
    AgentIpcChannels.BROWSER_SAVE_IMAGE,
    async (_event, base64: string, mimeType: string, suggestedName: string, defaultDir?: string) => {
      try {
        const ext = (mimeType.split('/')[1]?.split('+')[0] || 'png').toLowerCase()
        const name = suggestedName || `image.${ext}`
        const defaultPath = defaultDir && isAbsolute(defaultDir) ? join(defaultDir, name) : name
        const result = await dialog.showSaveDialog(mainWindow ?? undefined!, {
          defaultPath,
          filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
        })
        if (result.canceled || !result.filePath) return { ok: false, canceled: true }
        await writeFile(result.filePath, Buffer.from(base64, 'base64'))
        return { ok: true, savedPath: result.filePath }
      } catch (err) {
        return { ok: false, error: (err as Error).message }
      }
    },
  )

  ipcMain.handle(AgentIpcChannels.BROWSER_COPY_IMAGE_AT, (_event, webContentsId: number, x: number, y: number) => {
    const contents = webContents.fromId(webContentsId)
    if (!contents) return { ok: false, error: 'No web contents' }
    contents.copyImageAt(Math.round(x), Math.round(y))
    return { ok: true }
  })

  ipcMain.handle(
    AgentIpcChannels.WRITE_IMAGE_FILE,
    async (_event, absPath: string, base64: string) => {
      try {
        if (typeof absPath !== 'string' || !isAbsolute(absPath)) {
          return { ok: false, error: 'Target path must be absolute' }
        }
        const raw = typeof base64 === 'string' ? (base64.includes(',') ? base64.split(',').pop()! : base64) : ''
        if (!raw) return { ok: false, error: 'Empty image data' }
        await writeFile(absPath, Buffer.from(raw, 'base64'))
        return { ok: true, savedPath: absPath }
      } catch (err) {
        return { ok: false, error: (err as Error).message }
      }
    },
  )

  ipcMain.handle(
    AgentIpcChannels.RECOGNIZE_IMAGE_TEXT,
    async (_event, base64: string, minConfidence = 0.2) => {
      try {
        if (process.platform !== 'darwin') {
          return { ok: false, error: 'OCR is only supported on macOS' }
        }
        const raw = typeof base64 === 'string' ? (base64.includes(',') ? base64.split(',').pop()! : base64) : ''
        if (!raw) return { ok: false, error: 'Empty image data' }
        const { getSharedHelperClient } = await import('./computer-use/platform/macos-helper-client')
        const response = await getSharedHelperClient().request(
          'ocr',
          { data: raw, minConfidence: typeof minConfidence === 'number' ? minConfidence : 0.2 },
          30_000,
        )
        if (!response.ok) {
          return { ok: false, error: response.error?.message || 'OCR failed' }
        }
        const result = response.result as {
          texts?: Array<{ text: string; confidence: number; x: number; y: number; width: number; height: number }>
        }
        return { ok: true, texts: result.texts ?? [] }
      } catch (err) {
        return { ok: false, error: (err as Error).message }
      }
    },
  )

  ipcMain.handle(AgentIpcChannels.REVEAL_FILE, (_event, absPath: string) => {
    shell.showItemInFolder(absPath)
  })

  const testInstall = process.env.TEST_INSTALL_CLAUDE === '1'

  ipcMain.handle(AgentIpcChannels.SETUP_CHECK_CLAUDE, () => {
    return true
  })

  ipcMain.handle(AgentIpcChannels.SETUP_INSTALL_CLAUDE, () => {
    const win = getMainWindow()
    const isWin = process.platform === 'win32'
    const testCmd = "printf '\\e[31mRed\\e[0m \\e[32mGreen\\e[0m \\e[33mYellow\\e[0m \\e[34mBlue\\e[0m \\e[35mPurple\\e[0m \\e[36mCyan\\e[0m \\e[1;32mBold Green\\e[0m\\n\\e[90mDim\\e[0m \\e[91mBright Red\\e[0m \\e[92mBright Green\\e[0m \\e[93mBright Yellow\\e[0m\\n'"
    const installCmd = isWin
      ? 'irm https://claude.ai/install.ps1 | iex'
      : (testInstall ? testCmd : 'curl -fsSL https://claude.ai/install.sh | bash')

    const colorEnv = buildSafeEnv({
      TERM: 'xterm-256color',
      FORCE_COLOR: '1',
      CLICOLOR_FORCE: '1',
    })
    const child = isWin
      ? spawn('powershell', ['-NoProfile', '-Command', installCmd], { env: colorEnv, argv0: ProcessTitle.Installer })
      : spawn('bash', ['-c', installCmd], { env: colorEnv, argv0: ProcessTitle.Installer })

    child.stdout.on('data', (data: Buffer) => {
      if (!win.isDestroyed()) win.webContents.send(AgentIpcChannels.SETUP_EVENT, {
        type: 'install_output',
        data: data.toString(),
      })
    })

    child.stderr.on('data', (data: Buffer) => {
      if (!win.isDestroyed()) win.webContents.send(AgentIpcChannels.SETUP_EVENT, {
        type: 'install_output',
        data: data.toString(),
      })
    })

    child.on('close', async (code) => {
      await refreshShellPath()
      if (!win.isDestroyed()) win.webContents.send(AgentIpcChannels.SETUP_EVENT, {
        type: 'install_complete',
        code: code ?? 1,
      })
    })

    child.on('error', (err) => {
      if (!win.isDestroyed()) win.webContents.send(AgentIpcChannels.SETUP_EVENT, {
        type: 'install_error',
        error: err.message,
      })
    })
  })

  ipcMain.handle(AgentIpcChannels.UPDATER_INSTALL, () => {
    installUpdate()
  })

  // Spend the macOS authorization prompt at the end of onboarding, where it
  // can be explained, instead of mid-task the first time an agent blocks.
  ipcMain.handle(AgentIpcChannels.NOTIFICATION_PRIME, () => {
    if (!readAppSettings().notifications.enabled) return false
    return desktopNotificationChannel.primePermission({
      title: t('notifications.prime.title'),
      body: t('notifications.prime.body'),
    })
  })

  ipcMain.handle(AgentIpcChannels.UPDATER_CHECK, () => {
    checkForUpdates()
  })

  ipcMain.handle(AgentIpcChannels.UPDATER_DOWNLOAD, () => {
    downloadUpdate()
  })

  ipcMain.handle(AgentIpcChannels.UPDATER_RETRY_HARNESS, () => {
    retryUpdateHarnessPrefetch()
  })

  ipcMain.handle(AgentIpcChannels.UPDATER_SIMULATE, () => {
    simulateUpdate()
  })

  ipcMain.handle(AgentIpcChannels.UPDATER_GET_STATE, () => getUpdaterSnapshot())

  ipcMain.handle(AgentIpcChannels.UPDATER_MIGRATION_DOWNLOAD, () => {
    downloadNewIdentityInstaller()
  })
  ipcMain.handle(AgentIpcChannels.UPDATER_MIGRATION_OPEN_INSTALLER, () => openNewIdentityInstallerAndQuit())
  ipcMain.handle(AgentIpcChannels.UPDATER_MIGRATION_REVEAL, () => {
    revealNewIdentityInstaller()
  })

  ipcMain.handle(AgentIpcChannels.FILE_WATCH_START, (_e, folderPath: string) => {
    startWatching(getMainWindow(), folderPath, () => {
      invalidateGitReads(folderPath)
      // The watcher follows one folder. A linked worktree's list is also keyed
      // by the main checkout, which this watch does not cover.
      const mainCheckout = mainCheckoutOfLinkedWorktree(folderPath)
      if (mainCheckout) invalidateGitReads(mainCheckout)
    })
  })

  ipcMain.handle(AgentIpcChannels.FILE_WATCH_STOP, () => {
    stopWatching()
  })

  let stopRemoteHeadWatch: (() => void) | null = null
  let remoteHeadWatchToken = 0

  ipcMain.handle(AgentIpcChannels.GIT_HEAD_WATCH_START, (_e, folderPath: string) => {
    remoteHeadWatchToken += 1
    const token = remoteHeadWatchToken
    stopRemoteHeadWatch?.()
    stopRemoteHeadWatch = null
    stopGitHeadWatching()
    if (!folderPath) return
    if (parseRemoteProjectKey(folderPath)) {
      void Promise.all([import('./environment'), import('./environment/remote-file-tree')]).then(
        ([{ getEnvironmentHost }, { startRemoteGitHeadWatch }]) => {
          if (token !== remoteHeadWatchToken) return
          stopRemoteHeadWatch = startRemoteGitHeadWatch(getEnvironmentHost(), folderPath, () => {
            invalidateGitReads(folderPath)
            const mainWin = getMainWindow()
            if (mainWin && !mainWin.isDestroyed()) {
              mainWin.webContents.send(AgentIpcChannels.GIT_HEAD_CHANGE, { folderPath })
            }
          })
        },
      )
      return
    }
    void startGitHeadWatching(getMainWindow(), folderPath, () => {
      invalidateGitReads(folderPath)
      const mainCheckout = mainCheckoutOfLinkedWorktree(folderPath)
      if (mainCheckout) invalidateGitReads(mainCheckout)
    })
  })

  ipcMain.handle(AgentIpcChannels.GIT_HEAD_WATCH_STOP, () => {
    remoteHeadWatchToken += 1
    stopRemoteHeadWatch?.()
    stopRemoteHeadWatch = null
    stopGitHeadWatching()
  })

  ipcMain.handle(AgentIpcChannels.ACP_SET_UNSAVED_BUFFER, (_e, filePath: string, content: string | null) => {
    if (typeof filePath !== 'string' || !filePath) return
    setUnsavedBuffer(filePath, content)
  })

  ipcMain.handle(AgentIpcChannels.BASH_OUTPUT_WATCH, (_e, toolUseId: string, filePath: string, tailLines?: number) => {
    watchBashOutput(toolUseId, filePath, tailLines)
  })

  ipcMain.handle(AgentIpcChannels.BASH_OUTPUT_UNWATCH, (_e, toolUseId: string) => {
    unwatchBashOutput(toolUseId)
  })

  ipcMain.handle(AgentIpcChannels.BASH_OUTPUT_READ_MORE, (_e, toolUseId: string, tailLines: number) => {
    const filePath = getWatchedFilePath(toolUseId)
    if (!filePath) return ''
    return readBashOutputTail(filePath, tailLines)
  })

  ipcMain.handle(AgentIpcChannels.BASH_OUTPUT_READ_FILE, (_e, filePath: string, tailLines: number) => {
    return readBashOutputTail(filePath, tailLines)
  })

  ipcMain.handle(AgentIpcChannels.CLAUDE_PROJECT_PREFERENCES_GET, (_e, projectPath: string) => {
    return readProjectPreferences(projectPath)
  })

  ipcMain.handle(AgentIpcChannels.CLAUDE_PROJECT_PREFERENCES_SAVE, (_e, projectPath: string, preferences) => {
    const result = saveProjectPreferences(projectPath, preferences)
    agentService.markAllNeedsRebuild()
    return result
  })

  ipcMain.handle(AgentIpcChannels.APP_SETTINGS_GET, () => readAppSettings())
  ipcMain.handle(AgentIpcChannels.APP_SETTINGS_SAVE, (_e, patch) => applyAppSettingsPatch(patch))
  ipcMain.handle(AgentIpcChannels.NODE_HOST_STATUS, async () => (await import('./node-host/node-host-controller')).nodeHostStatus())
  ipcMain.handle(AgentIpcChannels.MESH_DEVICES_VIEW, async () =>
    (await import('./node-host/desktop-mesh-ipc')).getDesktopMeshDevicesView())
  ipcMain.handle(AgentIpcChannels.MESH_CREATE, async () =>
    (await import('./node-host/desktop-mesh-ipc')).createDesktopMesh())
  ipcMain.handle(AgentIpcChannels.MESH_LEAVE, async (_e, mode: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).leaveDesktopMesh(mode === 'with-brought' ? 'with-brought' : 'alone'))
  ipcMain.handle(AgentIpcChannels.MESH_LEAVE_PREVIEW, async () =>
    (await import('./node-host/desktop-mesh-ipc')).previewDesktopMeshLeave())
  ipcMain.handle(AgentIpcChannels.MESH_SET_MEMBER_ADMIN, async (_e, fingerprint: unknown, admin: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).setDesktopMeshMemberAdmin(String(fingerprint ?? ''), admin === true))
  ipcMain.handle(AgentIpcChannels.MESH_SET_GRANTS, async (_e, input: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).setDesktopMeshGrants(input as never))
  ipcMain.handle(AgentIpcChannels.MESH_REMOTE_GRANTS, async (_e, fingerprint: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).readDesktopMeshRemoteGrants(String(fingerprint ?? '')))
  ipcMain.handle(AgentIpcChannels.MESH_SET_REMOTE_GRANTS, async (_e, input: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).setDesktopMeshRemoteGrants(input as never))
  ipcMain.handle(AgentIpcChannels.MESH_REMOVE_MEMBER, async (_e, fingerprint: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).removeDesktopMeshMember(String(fingerprint ?? '')))
  ipcMain.handle(AgentIpcChannels.MESH_SET_MEMBER_SUSPENDED, async (_e, fingerprint: unknown, suspended: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).setDesktopMeshMemberSuspended(String(fingerprint ?? ''), suspended === true))
  ipcMain.handle(AgentIpcChannels.MESH_SET_DISABLED_CAPABILITIES, async (_e, disabled: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).setDesktopMeshDisabledCapabilities(Array.isArray(disabled) ? disabled.map(String) : []))
  ipcMain.handle(AgentIpcChannels.MESH_SET_MEMBER_BLOCKS, async (_e, fingerprint: unknown, blocked: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).setDesktopMeshMemberBlocks(String(fingerprint ?? ''), Array.isArray(blocked) ? blocked.map(String) : []))
  ipcMain.handle(AgentIpcChannels.MESH_SWITCH_PROFILE, async (_e, meshId: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).switchDesktopMeshProfile(String(meshId ?? '')))
  ipcMain.handle(AgentIpcChannels.MESH_FORGET_PROFILE, async (_e, meshId: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).forgetDesktopMeshProfile(String(meshId ?? '')))
  ipcMain.handle(AgentIpcChannels.MESH_START_ADMIT, async (_e, kind: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).startDesktopMeshAdmit({
      relayUrl: readRemoteConfig()?.relayUrl || __CF_RELAY_URL__,
      ...(kind === 'phone' || kind === 'desktop' ? { kind } : {}),
      onEvent: (event) => safeSend(AgentIpcChannels.MESH_ADMIT_EVENT, event),
    }))
  ipcMain.handle(AgentIpcChannels.MESH_CANCEL_ADMIT, async () =>
    (await import('./node-host/desktop-mesh-ipc')).cancelDesktopMeshAdmit())
  ipcMain.handle(AgentIpcChannels.MESH_JOIN, async (_e, input: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).joinDesktopMesh(input as never))
  ipcMain.handle(AgentIpcChannels.MESH_JOIN_SSH_NODE, async (_e, connectionId: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).joinSshNodeToDesktopMesh({
      relayUrl: readRemoteConfig()?.relayUrl || __CF_RELAY_URL__,
      connectionId: String(connectionId ?? ''),
    }))
  ipcMain.handle(AgentIpcChannels.MESH_HANDOVER, async (_e, toFingerprint: unknown) =>
    (await import('./node-host/desktop-mesh-ipc')).handoverDesktopMesh(String(toFingerprint ?? '')))
  ipcMain.handle(AgentIpcChannels.NODE_HOST_CONTROLLERS, async () => (await desktopPairing()).listControllers())
  ipcMain.handle(AgentIpcChannels.NODE_HOST_REMOVE_CONTROLLER, async (_e, id: unknown) => (await desktopPairing()).removeController(String(id)))
  ipcMain.handle(AgentIpcChannels.NODE_HOST_SET_CONTROLLER_ENABLED, async (_e, id: unknown, enabled: unknown) =>
    (await desktopPairing()).setControllerEnabled(String(id), enabled === true))
  ipcMain.handle(AgentIpcChannels.NODE_HOST_RELEASE_SESSION, async (_e, sessionId: unknown) =>
    (await import('./node-host/node-host-controller')).releaseNodeHostSession(String(sessionId ?? '')))
  ipcMain.handle(AgentIpcChannels.NODE_HOST_PAIRING_START, async () => (await desktopPairing()).startControllerQr())
  ipcMain.handle(AgentIpcChannels.NODE_HOST_PAIRING_CONFIRM, async (_e, code: unknown) => (await desktopPairing()).confirmControllerQr(String(code ?? '')))
  ipcMain.handle(AgentIpcChannels.NODE_HOST_PAIRING_CANCEL, async () => (await desktopPairing()).cancelControllerQr())
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_NODE_PAIRING_START, async () => (await desktopPairing()).startNodeQr())
  ipcMain.handle(AgentIpcChannels.ENVIRONMENT_NODE_PAIRING_CANCEL, async () => (await desktopPairing()).cancelNodeQr())
  if (is.dev) {
    // `scripts/desktop-node-lab.ts` pairs two dev desktops without a phone.
    ipcMain.handle(AgentIpcChannels.NODE_HOST_DEV_MINT_CODE, async () => (await desktopPairing()).mintNodeCode())
    ipcMain.handle(AgentIpcChannels.ENVIRONMENT_DEV_PAIR_NODE_CODE, async (_e, code: unknown) => (await desktopPairing()).pairNodeCode(String(code ?? '')))
  }
  ipcMain.handle(AgentIpcChannels.APP_DEFAULT_DOWNLOAD_DIR, () => systemDownloadDir())
  ipcMain.handle(AgentIpcChannels.DOUBAO_VOICE_SETTINGS_GET, async () => (await import('./voice/doubao/doubao-speech-settings')).getDoubaoVoiceSettings())
  ipcMain.handle(AgentIpcChannels.DOUBAO_VOICE_SETTINGS_SET, async (_e, patch: unknown) => {
    const body = patch && typeof patch === 'object' ? patch as { preference?: 'doubao' | 'gemini'; speaker?: string; geminiVoice?: string; apiKey?: string; geminiApiKey?: string } : {}
    return (await import('./voice/doubao/doubao-speech-settings')).setDoubaoVoiceSettings(body)
  })
  ipcMain.handle(AgentIpcChannels.SYNC_ZONE_USAGE_GET, async () => (await import('./environment/session-zone-reclaim')).syncZoneUsage())
  ipcMain.handle(AgentIpcChannels.SYNC_ZONE_RECLAIM, async () => {
    const result = await (await import('./environment/session-zone-reclaim')).sweepSyncZone()
    ;(await import('./storage/storage-ipc')).invalidateDesktopStorageCache('inventory')
    return result
  })
  ipcMain.handle(AgentIpcChannels.SYNC_ZONE_RETRY_HANDOFFS, async () => {
    const transfers = (await import('./environment/environment-host')).getEnvironmentHost().artifactTransfers
    const result = transfers?.retryGivenUp() ?? { retried: 0 }
    ;(await import('./storage/storage-ipc')).invalidateDesktopStorageCache('inventory')
    return result
  })
  ipcMain.handle(AgentIpcChannels.STORAGE_INVENTORY_GET, async (event) => (await import('./storage/storage-ipc')).getDesktopStorageInventory({ senderId: event.sender.id }))
  ipcMain.handle(AgentIpcChannels.STORAGE_ACTION, async (_e, action: unknown, harnessId: unknown) => (await import('./storage/storage-ipc')).runDesktopStorageAction(action, harnessId))
  ipcMain.handle(AgentIpcChannels.STORAGE_WORKTREES_GET, async (event) => (await import('./storage/storage-ipc')).getDesktopStorageWorktrees({ senderId: event.sender.id }))
  ipcMain.handle(AgentIpcChannels.STORAGE_WORKTREES_REMOVE, async (_e, paths: unknown) => (await import('./storage/storage-ipc')).removeDesktopStorageWorktrees(paths))
  ipcMain.handle(AgentIpcChannels.STORAGE_SCAN_CANCEL, async (event, scope?: unknown) => (await import('./storage/storage-ipc')).cancelDesktopStorageScan(scope, event.sender.id))
  ipcMain.handle(AgentIpcChannels.STORAGE_ARCHIVED_PROJECTS_GET, async () => (await import('./storage/storage-ipc')).getDesktopStorageArchivedProjects())
  ipcMain.handle(AgentIpcChannels.STORAGE_ARCHIVED_PROJECTS_PURGE, async (_e, projectIds?: unknown) => (await import('./storage/storage-ipc')).purgeDesktopStorageArchivedProjects(projectIds))
  ipcMain.handle(AgentIpcChannels.LSP_LIST_SERVERS, async () => {
    lspManagerLoaded = true
    return (await import('./lsp-manager')).listLspServers()
  })
  ipcMain.handle(AgentIpcChannels.LSP_FETCH_REGISTRY, async (_e, forceRefresh?: boolean) => {
    lspManagerLoaded = true
    return (await import('./lsp-manager')).fetchLspRegistry(Boolean(forceRefresh))
  })
  ipcMain.handle(AgentIpcChannels.LSP_FETCH_STARS, async (_e, repos: string[], forceRefresh?: boolean) => {
    lspManagerLoaded = true
    return (await import('./lsp-manager')).fetchLspGithubStars(Array.isArray(repos) ? repos : [], Boolean(forceRefresh))
  })
  ipcMain.handle(AgentIpcChannels.LSP_DETECT_PROJECT_LANGUAGES, async (_e, workspaceRoot: string) => {
    lspManagerLoaded = true
    return (await import('./lsp-manager')).detectProjectLspLanguages(workspaceRoot)
  })
  ipcMain.handle(AgentIpcChannels.LSP_INSTALL_SERVER, async (_e, serverId: string) => {
    lspManagerLoaded = true
    return (await import('./lsp-manager')).installLspServer(serverId)
  })
  ipcMain.handle(AgentIpcChannels.LSP_UNINSTALL_SERVER, async (_e, serverId: string) => {
    lspManagerLoaded = true
    return (await import('./lsp-manager')).uninstallLspServer(serverId)
  })
  ipcMain.handle(AgentIpcChannels.LSP_STOP_WORKSPACE, async (_e, serverId: string, workspaceRoot: string) => {
    lspManagerLoaded = true
    return (await import('./lsp-manager')).stopLspWorkspace(serverId, workspaceRoot)
  })
  ipcMain.handle(AgentIpcChannels.LSP_SEND_MESSAGE, async (_e, serverId: string, workspaceRoot: string, message: string) => {
    lspManagerLoaded = true
    return (await import('./lsp-manager')).sendLspMessage(serverId, workspaceRoot, message)
  })

  ipcMain.handle(AgentIpcChannels.APP_INSTALL_ID_GET, () => getInstallId())
  ipcMain.handle(
    AgentIpcChannels.COMPUTER_USE_OPEN_PERMISSIONS,
    async (
      _event,
      /**
       * false — status only.
       * true | 'guided' — two-step onboarding float (first enable).
       * 'accessibility' | 'screenRecording' — single-permission float.
       */
      request: boolean | 'guided' | PrivacyPane = true,
    ) => {
      const status = await getComputerUsePermissionStatus(false)
      if (process.platform !== 'darwin') return status

      // Shared with Recheck so poll does not re-trigger missing→granted restarts.
      noteComputerUsePermissionBaseline(status)
      const pollStatus = () => pollComputerUsePermissionStatus()

      if (request === false) {
        return status
      }

      if (request === 'accessibility' || request === 'screenRecording') {
        showComputerUsePermissionFloat(status, {
          flow: 'single',
          pane: request,
          pollStatus,
        })
        return status
      }

      // true | 'guided' — full two-step onboarding
      if (status.reason === 'already_granted') return status
      showComputerUsePermissionFloat(status, {
        flow: 'guided',
        pollStatus,
      })
      return status
    },
  )
  ipcMain.handle(AgentIpcChannels.COMPUTER_USE_RECHECK_PERMISSIONS, async () => {
    // recheckComputerUsePermissionStatus notes baseline before return.
    const status = await recheckComputerUsePermissionStatus()
    if (!status.error) {
      pushComputerUsePermissionStatus(status)
    }
    return status
  })
  ipcMain.handle(AgentIpcChannels.COMPUTER_USE_CLOSE_PERMISSION_FLOAT, () => {
    closeComputerUsePermissionFloat()
  })
  ipcMain.handle(
    AgentIpcChannels.COMPUTER_USE_RESIZE_PERMISSION_FLOAT,
    (_event, width: number, height: number) => {
      resizeComputerUsePermissionFloat(width, height)
    },
  )
  ipcMain.handle(AgentIpcChannels.COMPUTER_USE_CONTINUE_PERMISSION_STEP, () => {
    continueComputerUsePermissionStep()
  })
  ipcMain.handle(AgentIpcChannels.COMPUTER_USE_LIST_RUNNING_APPS, async () => {
    if (process.platform !== 'darwin') return []
    try {
      const { getOrCreateComputerUseService } = await import('./computer-use/tools')
      // Settings UI is not session-scoped; use a dedicated service id for listing.
      const service = getOrCreateComputerUseService('__settings__')
      return await service.listRunningApps()
    } catch (err) {
      log.warn(
        '[computer-use] list running apps failed: %s',
        err instanceof Error ? err.message : String(err),
      )
      return []
    }
  })
  ipcMain.handle(AgentIpcChannels.COMPUTER_USE_LIST_DISPLAYS, () => {
    return listComputerUseDisplays()
  })
  registerComputerUseViewfinderIpc()
  ipcMain.handle(AgentIpcChannels.COMPUTER_USE_LIST_INSTALLED_APPS, async () => {
    if (process.platform !== 'darwin') return []
    try {
      const { listInstalledApps } = await import('./computer-use/resolve-installed-app')
      // Async scan — do not block the main process with sync readdir/plutil.
      const apps = await listInstalledApps()
      return apps.map((a) => ({
        app: a.app,
        bundleId: a.bundleId,
        aliases: a.aliases,
      }))
    } catch (err) {
      log.warn(
        '[computer-use] list installed apps failed: %s',
        err instanceof Error ? err.message : String(err),
      )
      return []
    }
  })
  ipcMain.handle(
    AgentIpcChannels.COMPUTER_USE_GRANT_SESSION_APPS,
    async (
      event,
      sessionId: string,
      apps: Array<{ app: string; bundleId: string }>,
    ) => {
      if (process.platform !== 'darwin') return false
      if (typeof sessionId !== 'string' || !sessionId.trim()) return false
      if (!Array.isArray(apps) || apps.length === 0 || apps.length > 16) return false
      // Only main-window / known app renderers may grant (not arbitrary web contents).
      const senderUrl = event.sender.getURL?.() ?? ''
      if (
        senderUrl
        && !senderUrl.startsWith(`${RENDERER_SCHEME}:`)
        && !senderUrl.includes('localhost')
        && !senderUrl.startsWith('app:')
      ) {
        log.warn('[computer-use] grant session apps rejected sender url=%s', senderUrl)
        return false
      }
      try {
        const {
          grantComputerUseSessionApps,
          isComputerUseEnabled,
        } = await import('./computer-use/tools')
        if (!isComputerUseEnabled()) return false
        const n = grantComputerUseSessionApps(
          sessionId.trim(),
          apps
            .filter((a) => a && typeof a.bundleId === 'string')
            .map((a) => ({
              app: typeof a.app === 'string' ? a.app : a.bundleId,
              bundleId: String(a.bundleId).trim(),
            })),
        )
        return n > 0
      } catch (err) {
        log.warn(
          '[computer-use] grant session apps failed: %s',
          err instanceof Error ? err.message : String(err),
        )
        return false
      }
    },
  )
  ipcMain.handle(
    AgentIpcChannels.COMPUTER_USE_RESOLVE_APP_ICON,
    async (_event, bundleId: string) => {
      if (process.platform !== 'darwin') return null
      if (typeof bundleId !== 'string' || !bundleId.trim()) return null
      const id = bundleId.trim()
      try {
        const { resolveAppIconDataUri, isSafeBundleId } = await import(
          './computer-use/app-icon-resolver'
        )
        if (!isSafeBundleId(id)) return null
        const uri = await resolveAppIconDataUri(id)
        log.info(
          '[computer-use] IPC resolve-app-icon %s → %s',
          id,
          uri ? `ok (${uri.length} chars)` : 'null',
        )
        return uri
      } catch (err) {
        log.warn(
          '[computer-use] resolve app icon failed for %s: %s',
          id,
          err instanceof Error ? err.message : String(err),
        )
        return null
      }
    },
  )
  ipcMain.handle(AgentIpcChannels.APP_SYSTEM_LOCALE, () => getSystemLocale())

  ipcMain.handle(AgentIpcChannels.BROWSER_HISTORY_RECORD, (_e, url: string, title: string, titleOnly?: boolean) => recordBrowserHistory(url, title, titleOnly))
  ipcMain.handle(AgentIpcChannels.BROWSER_HISTORY_SUGGEST, (_e, query: string, limit?: number) => suggestBrowserHistory(query, limit))
  ipcMain.handle(AgentIpcChannels.BROWSER_HISTORY_DELETE, (_e, url: string | null) => deleteBrowserHistory(url))
  ipcMain.handle(AgentIpcChannels.BROWSER_DOWNLOAD_LIST, () => listBrowserDownloads())
  ipcMain.handle(AgentIpcChannels.BROWSER_DOWNLOAD_CANCEL, (_e, id: string) => cancelBrowserDownload(id))
  ipcMain.handle(AgentIpcChannels.BROWSER_DOWNLOAD_OPEN, (_e, filePath: string) => {
    if (!hasBrowserDownloadPath(filePath)) return ''
    return shell.openPath(filePath)
  })
  ipcMain.handle(AgentIpcChannels.BROWSER_DOWNLOAD_SHOW_IN_FOLDER, (_e, filePath: string) => {
    if (hasBrowserDownloadPath(filePath)) shell.showItemInFolder(filePath)
  })
  ipcMain.handle(AgentIpcChannels.BROWSER_DOWNLOAD_CLEAR, (_e, id?: string) => clearBrowserDownloads(id))

  registerAppIconIpc(getMainWindow)

  ipcMain.handle(AgentIpcChannels.SET_FAST_MODE, (_e, enabled: boolean) => {
    const settingsPath = join(homedir(), '.claude', 'settings.json')
    let data: Record<string, unknown> = {}
    try {
      if (existsSync(settingsPath)) data = JSON.parse(readFileSync(settingsPath, 'utf-8'))
    } catch { /* start fresh */ }
    data.fastMode = enabled
    mkdirSync(join(homedir(), '.claude'), { recursive: true })
    writeFileSync(settingsPath, JSON.stringify(data, null, 2))
    log.info('[settings] fastMode set to %s', enabled)
  })

  ipcMain.handle(AgentIpcChannels.GET_LOG_PATH, () => {
    return log.transports.file.getFile().path
  })

  ipcMain.handle(AgentIpcChannels.USAGE_QUERY, (_e, range: { from?: string; to?: string } | undefined) => {
    return queryUsage(range ?? {})
  })
  ipcMain.handle(AgentIpcChannels.USAGE_COUNTS_QUERY, (_e, range: { from?: string; to?: string; harness?: 'claude' | 'codex' | 'grok' } | undefined) => {
    return queryCounts(range ?? {})
  })
  ipcMain.handle(AgentIpcChannels.USAGE_HARNESS_SESSION_RANKS, (_e, days: number | undefined) => {
    return queryHarnessSessionRanks(typeof days === 'number' ? days : 7)
  })
  ipcMain.handle(AgentIpcChannels.USAGE_BACKFILL_STATUS, () => {
    return getBackfillStatus()
  })

  ipcMain.handle(AgentIpcChannels.REMOTE_GET_RELAY_STATUS, () => remoteControlService.isRelayConnected())
  ipcMain.handle(AgentIpcChannels.REMOTE_GET_LAN_STATUS, () => remoteControlService.isLanActive())
  ipcMain.handle(AgentIpcChannels.REMOTE_GET_HOSTNAME, () => hostname())
  ipcMain.handle(AgentIpcChannels.REMOTE_GET_CONFIG, readRemoteConfig)
  ipcMain.handle(AgentIpcChannels.REMOTE_SAVE_CONFIG, async (_, config: RemoteDeviceConfig) => {
    // The root is main-owned once stored: a renderer holding a stale copy must not undo a rotation.
    const stored = readRemoteConfig()
    const next: RemoteDeviceConfig = stored
      ? { ...config, masterSecret: stored.masterSecret, channelScheme: REMOTE_CHANNEL_SCHEME }
      : { ...config, channelScheme: REMOTE_CHANNEL_SCHEME }
    writeFileSync(getRemoteConfigPath(), JSON.stringify(next))
    await ensurePhoneDomain()
    remoteControlService.start(next)
    // Allow Control covers desktops that run tasks here too.
    if (nodeHostLoaded) {
      void import('./node-host/node-host-controller').then(({ setNodeHostAccessAllowed }) => setNodeHostAccessAllowed(next.enabled))
    }
  })
  ipcMain.handle(AgentIpcChannels.REMOTE_LIST_PAIRED, (): PairedDevice[] => {
    const online = remoteControlService.getOnlineDevices()
    return listPairedDevices().map((row) => ({
      id: row.id,
      name: row.name,
      pairedAt: row.paired_at,
      lastSeenAt: row.last_seen_at,
      online: online.has(row.id),
      transport: online.get(row.id)?.transport,
      enabled: row.disabled === 0,
      ...(row.channel_key_id ? {} : { needsRepair: true }),
    }))
  })
  ipcMain.handle(AgentIpcChannels.REMOTE_SET_PAIRED_ENABLED, (_, id: string, enabled: boolean) => {
    setPairedDeviceEnabled(id, enabled === true)
    if (!enabled) remoteControlService.disconnectDevice(id)
  })
  ipcMain.handle(AgentIpcChannels.REMOTE_REMOVE_PAIRED, (_, id: string) => {
    deletePairedDevice(id)
    sessionManager.realtimeVoice.kicked(id)
    remoteControlService.revokeDevice(id)
  })
  ipcMain.handle(AgentIpcChannels.REMOTE_START_PAIRING, async () => {
    const config = readRemoteConfig()
    if (!config) throw new Error('Remote control not configured')
    return remoteControlService.startPairing()
  })
  ipcMain.handle(AgentIpcChannels.REMOTE_CONFIRM_PAIRING, async (_, code: string, deviceName?: string) => {
    const config = readRemoteConfig()
    if (!config) throw new Error('Remote control not configured')
    await remoteControlService.confirmPairing(code, config.masterSecret, deviceName)
  })
  ipcMain.handle(AgentIpcChannels.REMOTE_CANCEL_PAIRING, async () => {
    await remoteControlService.cancelPairing()
  })

  agentService.setRemoteControlService(remoteControlService)
  // A mobile client used to re-read a project's session list every time its
  // drawer opened, because nothing told it when the list had changed. This is
  // that signal, fanned out to every paired device (no top-level `sessionId`,
  // so `MobileBroadcaster` does not scope it to one session's subscribers); a
  // single-session write carries the changed row. Wired here rather than inside
  // `AgentService` so constructing the service in a test leaves no
  // process-wide watcher behind.
  bindSessionListNotifications(
    projectPath => safeSend(AgentIpcChannels.SESSIONS_CHANGED, projectPath),
    event => sessionEvents.publish({ event, source: 'list' }),
    (projectPath, sessionId) => readSessionListChange(projectPath, sessionId, sessionManager),
  )
  watchProjectList(() => {
    sessionEvents.publish({ event: { type: 'project_list_changed' }, source: 'list' })
  })
  watchBotList(() => safeSend(BOT_CHANNELS.changed))
  try {
    getBotService()?.ensureMainBot()
    void import('./bots/bot-work').then(({ reattachBotWorkSessions }) => {
      reattachBotWorkSessions()
    }).catch((err) => {
      log.warn('[bots] reattaching bot work sessions failed:', err)
    })
  } catch (err) {
    log.warn('[bots] seeding the main bot failed:', err)
  }
  // A deleted session takes its sync zone and transfer jobs with it
  // (docs/architecture/session-sync-zone.md §7) — off the db-layer signal, so the
  // single delete, "delete older" and session_cleanup all reclaim.
  // Housekeeping for the sync zone (docs/architecture/session-sync-zone.md §7):
  // directories whose session is provably gone, and adhoc captures nobody
  // claimed. Runs 30 s after launch — never between launch and the first
  // window — and again whenever a node connects, because a node that was
  // offline at launch is one the launch sweep could only say "keep" about.
  void Promise.all([import('./environment/session-zone-reclaim'), import('./environment')]).then(([{ createReclaimScheduler, sweepSyncZone }, { getEnvironmentHost }]) => {
    const sweep = createReclaimScheduler(() =>
      sweepSyncZone()
        .then(({ removed, freedBytes }) => {
          if (removed.length > 0 || freedBytes > 0) {
            log.info('[main] sync zone reclaimed %d session(s), %d bytes', removed.length, freedBytes)
          }
        })
        .catch((err) => log.warn('[main] sync zone reclaim failed: %s', err instanceof Error ? err.message : String(err))),
    )
    setTimeout(() => sweep.request(), 30_000).unref?.()
    getEnvironmentHost().onStatusChange((snapshot) => {
      if (snapshot.state === 'connected') sweep.request()
    })
  })

  const composerDrafts = installComposerDraftMirror(allWindows)
  watchSessionDeletes((sessionIds) => {
    composerDrafts.forget(sessionIds)
    void import('./environment/session-zone-reclaim').then(({ removeSessionZone }) =>
      Promise.all(sessionIds.map((id) => removeSessionZone(id).catch((err: unknown) => {
        log.warn('[main] sync zone cleanup failed sid=%s: %s', id, err instanceof Error ? err.message : String(err))
      }))),
    )
  })
  deviceRegistry.setDraftControl(localDraftStore())
  agentService.setPrepareDraftOpen(installDraftOpenFlush(allWindows))
  localDraftStore().watch((event) => sessionEvents.publish({ event, source: 'draft' }))

  const startupSettings = readAppSettings()
  const domainReady = ensurePhoneDomain()
  const savedRemoteConfig = readRemoteConfig()
  void domainReady.then(() => { if (savedRemoteConfig) return remoteControlService.start(savedRemoteConfig) })
    .catch(error => log.warn('[phone-endpoint] startup failed: %s', error instanceof Error ? error.message : String(error)))
  if (startupSettings.remoteNodeAccessEnabled) {
    void domainReady
      .then(async () => (await desktopPairing()).reconcileNodeHostAtStartup())
      .catch((error) => log.warn('[node-host] startup reconcile failed: %s', error instanceof Error ? error.message : String(error)))
  }

  const powerLifecycle = createSystemPowerLifecycle({
    onSuspend: () => {
      log.info('[RemoteControl] System suspending, pausing channel')
      remoteControlService.suspend()
      void import('./environment')
        .then(({ getEnvironmentHost }) => getEnvironmentHost().wakeDesiredConnections('app-suspend'))
        .catch((err) => {
          log.warn(
            '[environment] wakeDesiredConnections on suspend failed: %s',
            err instanceof Error ? err.message : String(err),
          )
        })
    },
    onResume: () => {
      log.info('[RemoteControl] System resumed, restarting channel')
      remoteControlService.resume()
      // Remote node supervisors: probe live sockets / re-dial desired connections.
      void import('./environment')
        .then(({ getEnvironmentHost }) => getEnvironmentHost().wakeDesiredConnections('app-resume'))
        .catch((err) => {
          log.warn(
            '[environment] wakeDesiredConnections on resume failed: %s',
            err instanceof Error ? err.message : String(err),
          )
        })
    },
  })
  powerMonitor.on('suspend', powerLifecycle.handleSuspend)
  powerMonitor.on('resume', powerLifecycle.handleResume)

  registerWindowLayoutIpc({ isMiniWindow: isSessionWindow })

  ipcMain.handle(AgentIpcChannels.OPEN_SESSION_WINDOW, (_e, projectPath: string, sessionId: string, title?: string, position?: { x: number; y: number }) => {
    if (!projectPath || !sessionId) return
    createSessionWindow(projectPath, sessionId, title, position)
  })

  // Both resolve when the window animation has landed — the renderer sequences its
  // shell switch off that, so keep these returning the promise.
  ipcMain.handle(AgentIpcChannels.CONVERT_WINDOW_TO_MINI, (_e, projectPath: string, sessionId: string, title?: string, steps?: WindowFoldStep[]) => {
    if (!projectPath || !sessionId) return
    const win = BrowserWindow.fromWebContents(_e.sender)
    if (!win || win.isDestroyed()) return
    return convertWindowToMini(win, projectPath, sessionId, title, Array.isArray(steps) ? steps : [])
  })

  ipcMain.handle(AgentIpcChannels.RESTORE_WINDOW_FROM_MINI, (_e) => {
    const win = BrowserWindow.fromWebContents(_e.sender)
    if (!win || win.isDestroyed()) return
    return restoreWindowFromMini(win)
  })

  // A renderer reload (dev HMR, Cmd+R) loses the in-memory swap — main stays authoritative.
  ipcMain.handle(AgentIpcChannels.GET_WINDOW_MINI_MODE, (_e): WindowMiniMode | null => {
    const win = BrowserWindow.fromWebContents(_e.sender)
    if (!win || win.isDestroyed()) return null
    return convertedMiniWindows.get(win)?.mode ?? null
  })

  ipcMain.handle(AgentIpcChannels.DRAG_PREVIEW_START, (_e, title: string) => {
    startDragPreview(title ?? '')
  })

  ipcMain.handle(AgentIpcChannels.DRAG_PREVIEW_END, () => {
    stopDragPreview()
  })

  ipcMain.handle(AgentIpcChannels.SET_WINDOW_ALWAYS_ON_TOP, (_e, value: boolean): boolean => {
    const win = BrowserWindow.fromWebContents(_e.sender)
    if (!win || win.isDestroyed()) return false
    win.setAlwaysOnTop(value)
    return win.isAlwaysOnTop()
  })

  ipcMain.on(AgentIpcChannels.SET_WINDOW_CHROME_COLORS, (_e, colors: { backgroundColor: string; symbolColor: string }): void => {
    if (process.platform !== 'win32') return
    if (!HEX_COLOR_RE.test(colors?.backgroundColor ?? '') || !HEX_COLOR_RE.test(colors?.symbolColor ?? '')) return
    const win = BrowserWindow.fromWebContents(_e.sender)
    if (!win || win.isDestroyed()) return
    applyWindowChromeColors(win, colors)
  })

  ipcMain.handle(AgentIpcChannels.GET_THEME, () => ({ mode: currentThemeMode, dark: currentDarkTheme }))

  ipcMain.handle(AgentIpcChannels.SET_THEME, (_e, mode: ThemeMode) => applyAppSettingsPatch({ themeMode: mode }))

  ipcMain.handle(AgentIpcChannels.GET_STARTUP_DATA, (): StartupData => {
    const claude = getCachedHarnessResources('claude')
    const codex = getCachedHarnessResources('codex')
    const acpGrok = readAcpHarnessResources('acp-grok')
    const acpAntigravity = readAcpHarnessResources('acp-antigravity')
    const opencode = getCachedHarnessResources('opencode')
    const cursor = getCachedHarnessResources('cursor')
    const sandboxCapability = getSandboxCapability()
    log.info(
      '[GET_STARTUP_DATA] cached: claude=%s codex=%s acp-grok=%s acp-antigravity=%s opencode=%s cursor=%s sandbox=%s',
      claude ? `${claude.models?.length ?? 0} models` : 'null',
      codex ? `${codex.models?.length ?? 0} models` : 'null',
      acpGrok ? `${acpGrok.agents?.length ?? 0} agents` : 'null',
      acpAntigravity ? `${acpAntigravity.agents?.length ?? 0} agents` : 'null',
      opencode ? `${opencode.models?.length ?? 0} models` : 'null',
      cursor ? `${cursor.models?.length ?? 0} models` : 'null',
      sandboxCapability.supportLevel,
    )
    return {
      cached: { claude, codex, 'acp-grok': acpGrok, 'acp-antigravity': acpAntigravity, opencode, cursor },
      sandboxCapability,
      appVersion: app.getVersion(),
      variant: variantId(),
      alphaDownloadUrl: variantDownloadUrl('alpha'),
    }
  })

  ipcMain.handle(AgentIpcChannels.SANDBOX_PROBE, async () => {
    return probeSandboxDependencies()
  })

  ipcMain.handle(AgentIpcChannels.CONNECT_CLAUDE, (_e, force?: boolean, apiProviderId?: string | null): Promise<ClaudeResources> =>
    harnessCatalog.connectClaude(force, apiProviderId))

  ipcMain.handle(AgentIpcChannels.CONNECT_CODEX, (_e, force?: boolean): Promise<CodexResources> => harnessCatalog.connectCodex(force === true))

  ipcMain.handle(AgentIpcChannels.CONNECT_OPENCODE, async (_e, force?: boolean) => {
    try {
      return await connectOpenCodeResources(resolveProbeCwd(), force)
    } catch (error) {
      if (force) throw error
      return { models: [], agents: [] }
    }
  })

  ipcMain.handle(AgentIpcChannels.CONNECT_CURSOR, async (_e, force?: boolean) => {
    const resources = await connectWithHarnessResourceCache('cursor', {
      force,
      isUsable: (r) => (r.models?.length ?? 0) > 0,
      probe: async () => {
        let config: unknown = {}
        try {
          config = getBaseProvider('cursor').config
        } catch {
          // base provider may not exist until migrations run
        }
        // Must decrypt vault secrets — plaintext resolve skips enc:v1: blobs and looks "unauthed".
        return probeCursorResources({
          config,
          resolveApiKey: resolveCursorApiKey,
        })
      },
      fallbackToCacheOnError: true,
      onCacheHit: (hit) => {
        log.info('[CONNECT_CURSOR] cache fresh (ageMs=%d), skipping probe', hit.ageMs)
      },
      onProbeError: (error) => {
        log.warn('[CONNECT_CURSOR] failed: %s', error instanceof Error ? error.message : String(error))
      },
    })
    log.info('[CONNECT_CURSOR] %d models', resources.models.length)
    let disabledModelIds: string[] = []
    try {
      disabledModelIds = readCursorConfig(getBaseProvider('cursor').config).disabledModelIds ?? []
    } catch {
      /* base provider may not exist yet */
    }
    return { ...resources, probing: false, disabledModelIds }
  })

  ipcMain.handle(AgentIpcChannels.CONNECT_DEEPSEEK, async (_event, _force?: boolean, apiProviderId?: string | null) => {
    // Live in-process catalog (integration plan D7): the embedded dsh tree is
    // the source of truth, so there is no disk cache to go stale — the boot
    // paid here is the same boot the first DeepSeek session needs anyway.
    try {
      const { getDeepseekRuntime, syncDshPiAiProviders, DEEPSEEK_DEFAULT_MODEL } = await import('./deepseek/deepseek-runtime-host')
      const { superoneEffortsFromDsh } = await import('@superone/deepseek/reasoning-effort')
      const runtime = await getDeepseekRuntime()
      await syncDshPiAiProviders()
      const route = resolveDshRoute(apiProviderId)
      const models = await runtime.listModels(route.provider)
      const defaultModel = route.defaultModel ?? DEEPSEEK_DEFAULT_MODEL
      log.info('[CONNECT_DEEPSEEK] provider=%s %d models', route.provider, models.length)
      return {
        models: models.map((model) => {
          // dsh's effort ids only partly overlap SuperOne's vocabulary, so the
          // picker is offered the intersection — an empty one collapses it to a
          // model-only list, which is exactly right for a `thinking: disabled`
          // deployment (it advertises `off` and nothing else).
          const supportedEffortLevels = superoneEffortsFromDsh(model.reasoningEfforts)
          return {
            id: model.id,
            name: model.name,
            provider: model.provider,
            isDefault: model.id === defaultModel,
            ...(supportedEffortLevels.length > 0
              ? { supportsEffort: true, supportedEffortLevels }
              : {}),
          }
        }),
        probing: false,
      }
    } catch (error) {
      log.warn('[CONNECT_DEEPSEEK] failed: %s', error instanceof Error ? error.message : String(error))
      return { models: [] }
    }
  })

  ipcMain.handle(AgentIpcChannels.DEEPSEEK_PRESETS, async (_event, sessionId?: string) => {
    // The roster re-reads its roots on every call, so a preset authored while
    // the app runs shows up without a restart.
    try {
      const { getDeepseekRuntime } = await import('./deepseek/deepseek-runtime-host')
      const { listDeepseekPresets } = await import('@superone/deepseek/presets')
      const runtime = await getDeepseekRuntime()
      const presets = await listDeepseekPresets(runtime.context)
      const current = sessionId ? runtime.sessionPreset(sessionId) ?? null : null
      // A session that has no live agent yet has produced nothing by
      // definition, so its pick is still a draft the next creation reads.
      const switchable = sessionId === undefined || current === null || runtime.sessionIsBlank(sessionId)
      return { presets, current, switchable }
    } catch (error) {
      log.warn('[DEEPSEEK_PRESETS] failed: %s', error instanceof Error ? error.message : String(error))
      return { presets: [], current: null, switchable: false }
    }
  })



  ipcMain.handle(
    AgentIpcChannels.DEEPSEEK_TRAJECTORY,
    async (_event, sessionId: string, cursor?: number) => {
      // The fold runs here, not in the renderer: a real session's log is mostly
      // `assistant/chunk` frames, and none of them survive the projection. It is
      // also held open across calls, so a streaming turn ships what changed
      // rather than the whole history on every poll.
      try {
        const { runtime, dshSessionId } = await deepseekTrajectorySource(sessionId)
        const read = await runtime.trajectory(dshSessionId, cursor)
        // A session that has never run a turn has no dsh log — that is a state,
        // not a failure, and the panel says so in its own words.
        if (read === null) return { ok: false, reason: 'absent' }
        return read.kind === 'full'
          ? { ok: true, kind: 'full', trajectory: read.trajectory }
          : { ok: true, kind: 'delta', delta: read.delta }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn('[DEEPSEEK_TRAJECTORY] %s failed: %s', sessionId, message)
        return { ok: false, reason: 'error', error: message }
      }
    },
  )

  ipcMain.handle(
    AgentIpcChannels.DEEPSEEK_TRAJECTORY_WATCH,
    async (event, sessionId: string, watching: boolean) => {
      await setTrajectoryWatch(event.sender, sessionId, watching)
      return { ok: true }
    },
  )

  ipcMain.handle(
    AgentIpcChannels.SWARM_BOARD_READ,
    async (_event, sessionId: string) => {
      try {
        const diskSessionId = getSessionRecord(sessionId)?.providerSessionId ?? sessionId
        const snapshot = readAntigravitySwarmBoard(diskSessionId)
        if (!snapshot) return { ok: false, reason: 'absent' }
        return { ok: true, snapshot: { ...snapshot, sessionId } }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, reason: 'error', error: message }
      }
    },
  )

  ipcMain.handle(
    AgentIpcChannels.SWARM_BOARD_WATCH,
    async (event, sessionId: string, watching: boolean) => {
      const diskSessionId = getSessionRecord(sessionId)?.providerSessionId ?? sessionId
      setSwarmBoardWatch(event.sender, diskSessionId, watching, sessionId)
      return { ok: true }
    },
  )

  ipcMain.handle(
    AgentIpcChannels.DEEPSEEK_TRAJECTORY_PAGE,
    async (_event, sessionId: string, before: number, count: number) => {
      try {
        const { runtime, dshSessionId } = await deepseekTrajectorySource(sessionId)
        const page = await runtime.trajectoryPage(dshSessionId, before, count)
        return page === null ? { ok: false, reason: 'absent' } : { ok: true, page }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn('[DEEPSEEK_TRAJECTORY_PAGE] %s failed: %s', sessionId, message)
        return { ok: false, reason: 'error', error: message }
      }
    },
  )

  ipcMain.handle(
    AgentIpcChannels.DEEPSEEK_TRAJECTORY_PAYLOAD,
    async (_event, sessionId: string, ref: TrajectoryPayloadRef) => {
      try {
        const { runtime, dshSessionId } = await deepseekTrajectorySource(sessionId)
        if (ref.kind === 'image') {
          const image = await runtime.trajectoryImage(ref.image)
          if (image === null) return { ok: false, reason: 'absent' }
          const base64 = Buffer.from(image.data).toString('base64')
          return { ok: true, kind: 'image', dataUrl: `data:${image.mediaType};base64,${base64}` }
        }
        const text = await runtime.trajectoryText(dshSessionId, ref.recordId, ref.field)
        return text === null ? { ok: false, reason: 'absent' } : { ok: true, kind: 'text', text }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn('[DEEPSEEK_TRAJECTORY_PAYLOAD] %s failed: %s', sessionId, message)
        return { ok: false, reason: 'error', error: message }
      }
    },
  )

  ipcMain.handle(AgentIpcChannels.GET_CURSOR_AUTH_STATUS, async () => {
    try {
      const config = getBaseProvider('cursor').config
      const configured = Boolean(resolveCursorApiKey(config))
      const cached = getCachedHarnessResources('cursor')
      return {
        configured,
        apiKeyName: cached?.user?.apiKeyName ?? null,
        userEmail: cached?.user?.userEmail ?? null,
      }
    } catch {
      return { configured: false, apiKeyName: null, userEmail: null }
    }
  })

  ipcMain.handle(AgentIpcChannels.SET_CURSOR_API_KEY, async (_e, apiKey: string) => {
    const plain = typeof apiKey === 'string' ? apiKey.trim() : ''
    if (!plain) throw new Error('API key is empty')
    const existing = (() => {
      try {
        return readCursorConfig(getBaseProvider('cursor').config)
      } catch {
        return {}
      }
    })()
    const provider = updateBaseProviderConfig('cursor', {
      ...existing,
      apiKey: encryptCursorApiKey(plain),
    })
    // Live sessions keep a snapshot of providerConfig from create time; refresh so the
    // next send picks up the newly saved key instead of the empty pre-auth config.
    sessionManager.markAllNeedsRebuild('cursor')
    try {
      const { probeDesktopHarness } = await import('./harness/service')
      probeDesktopHarness('cursor')
    } catch (error) {
      log.warn('[SET_CURSOR_API_KEY] probe failed: %s', error instanceof Error ? error.message : String(error))
    }
    return { ok: true as const, providerId: provider.id }
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_UPDATE_BASE_CONFIG, async (_e, patch: Record<string, unknown>) => {
    const existing = (() => {
      try {
        return readCursorConfig(getBaseProvider('cursor').config)
      } catch {
        return {}
      }
    })()
    const patchParams = readCursorConfig({ modelParamsByModel: patch.modelParamsByModel }).modelParamsByModel
    const next = {
      ...existing,
      ...patch,
      // Deep-merge per-model params so one model update does not wipe others.
      modelParamsByModel: {
        ...(existing.modelParamsByModel ?? {}),
        ...(patchParams ?? {}),
      },
      // Replace (do not union) the disabled-model list when the patch includes it.
      disabledModelIds: Object.prototype.hasOwnProperty.call(patch, 'disabledModelIds')
        ? (readCursorConfig({ disabledModelIds: patch.disabledModelIds }).disabledModelIds ?? [])
        : existing.disabledModelIds,
    }
    if (typeof patch.apiKey === 'string' && patch.apiKey && !String(patch.apiKey).startsWith('enc:')) {
      next.apiKey = encryptCursorApiKey(String(patch.apiKey))
    }
    const provider = updateBaseProviderConfig('cursor', next)
    sessionManager.markAllNeedsRebuild('cursor')
    return { ok: true as const, config: readCursorConfig(provider.config) }
  })

  ipcMain.handle(AgentIpcChannels.GET_CURSOR_BASE_CONFIG, async () => {
    try {
      return readCursorConfig(getBaseProvider('cursor').config)
    } catch {
      return {}
    }
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_LIST_SLASH_ITEMS, async (_e, projectPath: string) => {
    if (typeof projectPath !== 'string' || !projectPath || parseRemoteProjectKey(projectPath)) return []
    if (!isAbsolute(projectPath)) return []
    const knownProjects = getRecentFolders().map((f) => f.path)
    if (knownProjects.length > 0 && !isPathAtOrWithinAllowed(projectPath, knownProjects)) return []
    const { discoverCursorSkillsAndCommands } = await import('@superone/cursor')
    let homeDir: string | undefined
    try { homeDir = app.getPath('home') } catch { /* os.homedir() inside discover */ }
    return discoverCursorSkillsAndCommands(projectPath, homeDir ? { homeDir } : undefined)
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_LIST_AGENTS, async (_e, opts?: {
    runtime?: 'local' | 'cloud'
    cwd?: string
    limit?: number
    cursor?: string
    includeArchived?: boolean
  }) => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    if (opts?.runtime === 'local') {
      return listCursorLocalAgents({ cwd: opts.cwd ?? resolveProbeCwd(), limit: opts.limit, cursor: opts.cursor })
    }
    return listCursorCloudAgents({
      config,
      limit: opts?.limit,
      cursor: opts?.cursor,
      includeArchived: opts?.includeArchived,
    })
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_LIST_RUNS, async (_e, agentId: string, opts?: {
    runtime?: 'local' | 'cloud'
    cwd?: string
    limit?: number
    cursor?: string
  }) => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    return listCursorRuns(agentId, { config, ...opts })
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_ARCHIVE_AGENT, async (_e, agentId: string) => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    await archiveCursorAgent(agentId, { config })
    return { ok: true as const }
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_UNARCHIVE_AGENT, async (_e, agentId: string) => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    await unarchiveCursorAgent(agentId, { config })
    return { ok: true as const }
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_DELETE_AGENT, async (_e, agentId: string) => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    await deleteCursorAgent(agentId, { config })
    return { ok: true as const }
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_LIST_ARTIFACTS, async (_e, agentId: string, opts?: { cwd?: string; model?: string }) => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    return listCursorArtifacts(agentId, { config, cwd: opts?.cwd, model: opts?.model })
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_DOWNLOAD_ARTIFACT, async (_e, agentId: string, path: string, opts?: { cwd?: string; model?: string }) => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    const buf = await downloadCursorArtifact(agentId, path, { config, cwd: opts?.cwd, model: opts?.model })
    return { path, base64: buf.toString('base64'), size: buf.length }
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_LIST_REPOSITORIES, async () => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    return listCursorRepositories({ config })
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_GET_AGENT, async (_e, agentId: string, opts?: { cwd?: string }) => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    return getCursorAgent(agentId, { config, cwd: opts?.cwd ?? resolveProbeCwd() })
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_LIST_MESSAGES, async (_e, agentId: string, opts?: {
    cwd?: string
    limit?: number
    offset?: number
  }) => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    return listCursorAgentMessages(agentId, {
      config,
      cwd: opts?.cwd ?? resolveProbeCwd(),
      limit: opts?.limit,
      offset: opts?.offset,
    })
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_GET_RUN, async (_e, runId: string, opts?: {
    agentId?: string
    cwd?: string
    runtime?: 'local' | 'cloud'
  }) => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    return getCursorRun(runId, {
      config,
      agentId: opts?.agentId,
      cwd: opts?.cwd ?? resolveProbeCwd(),
      runtime: opts?.runtime,
    })
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_CANCEL_RUN, async (_e, runId: string, opts?: {
    agentId?: string
    cwd?: string
    runtime?: 'local' | 'cloud'
  }) => {
    let config: unknown = {}
    try { config = getBaseProvider('cursor').config } catch { /* */ }
    await cancelCursorRun(runId, {
      config,
      agentId: opts?.agentId,
      cwd: opts?.cwd ?? resolveProbeCwd(),
      runtime: opts?.runtime,
    })
    return { ok: true as const }
  })



  ipcMain.handle(AgentIpcChannels.CURSOR_SDK_LOGIN, async () => {
    const { cursorSdkLogin } = await import('@superone/cursor')
    const result = await cursorSdkLogin({
      openBrowser: (url) => { void shell.openExternal(url) },
      apiKeyName: 'SuperOne',
    })
    // Mirror minted key into SuperOne vault (same path as paste-key).
    const existing = (() => {
      try {
        return readCursorConfig(getBaseProvider('cursor').config)
      } catch {
        return {}
      }
    })()
    updateBaseProviderConfig('cursor', {
      ...existing,
      apiKey: encryptCursorApiKey(result.apiKey),
    })
    sessionManager.markAllNeedsRebuild('cursor')
    try {
      const { probeDesktopHarness } = await import('./harness/service')
      probeDesktopHarness('cursor')
    } catch (error) {
      log.warn('[CURSOR_SDK_LOGIN] probe failed: %s', error instanceof Error ? error.message : String(error))
    }
    return {
      ok: true as const,
      email: result.email ?? null,
      apiKeyExpiresAtMs: result.apiKeyExpiresAtMs,
    }
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_SDK_LOGOUT, async () => {
    const { cursorSdkLogout } = await import('@superone/cursor')
    await cursorSdkLogout()
    return { ok: true as const }
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_SDK_AUTH_STATUS, async () => {
    const { cursorSdkAuthStatus } = await import('@superone/cursor')
    return cursorSdkAuthStatus()
  })

  ipcMain.handle(AgentIpcChannels.CURSOR_GET_USAGE, async (_e, agentId: string, opts?: { runId?: string }) => {
    if (!agentId?.trim()) throw new Error('agentId required')
    const { getCursorAgentUsage } = await import('./cursor/cursor-cloud')
    const config = (() => {
      try {
        return getBaseProvider('cursor').config
      } catch {
        return {}
      }
    })()
    return getCursorAgentUsage(agentId.trim(), { config, runId: opts?.runId })
  })

  ipcMain.handle(AgentIpcChannels.WIDGET_IFRAME_READY, (_e, widgetId: string) => {
    notifyWidgetReady(widgetId)
  })

  ipcMain.handle(AgentIpcChannels.WIDGET_SAVE_TEMPLATE, async (_e, projectPath: string | null, input: SaveWidgetTemplateRequest) => {
    const { allocateTemplateId, saveTemplate } = await import('./generative-ui/template-store')
    const roots = { project: projectPath ?? undefined, user: superoneHome() }
    if (input.scope === 'project' && !roots.project) throw new Error('no project open')
    const id = allocateTemplateId(roots, input.id, input.scope)
    const saved = saveTemplate(roots, { ...input, id })
    return { id: saved.id, scope: saved.scope, version: saved.version }
  })

  initSuperoneMcpServer(() => mainWindow)
  initBrowserAutomation(() => mainWindow)
  chromeBridgeHub.setDisabledBrowsers(readAppSettings().chromeBridgeDisabledBrowsers)
  startChromeBridge()
  registerChromeBridgeIpc(ipcMain, safeSend)
  setSessionHostProvider(() => sessionManager)
  setSessionCollaborationCallbacks({
    sessionsChanged: () => {
      safeSend(AgentIpcChannels.SESSIONS_CHANGED)
      // A child may have started on another machine.
      remoteChildWatcher.wake()
    },
  })
  setAppSettingsApplier(applyAppSettingsPatch)
  setConfigResourceServices({
    providerBindingChanged: (consumer) => agentService.providerBindingChanged(consumer),
    projectPreferencesChanged: () => agentService.markAllNeedsRebuild(),
    ...(is.dev ? { setAppIcon: setAppIconFile } : {}),
  })
  setBrowserDownloadTaskHost({
    emitHostEvent(sessionId, event) {
      sessionManager.getSession(sessionId)?.emitHostEvent(event)
    },
    async injectTaskNotification(sessionId, content) {
      const session = sessionManager.getSession(sessionId)
      if (!session) throw new Error(`Session ${sessionId} not found`)
      await session.injectTaskNotification(content)
    },
  })

  // When a session's app-tool set changes (mini-app opened/closed/@-mentioned),
  // ask its backend to refresh MCP servers. Codex snapshots tools once per thread
  // and ignores `tools/list_changed`, so it needs an explicit reload to pick up
  // the new tools on the next turn; Claude refreshes attached bot MCPs only when
  // a live query already exists. Debounced per session (see mcp-reload-scheduler).
  addToolsChangedListener((sessionId) => {
    scheduleMcpReload(sessionId, () => {
      sessionManager.getSession(sessionId)?.reloadMcpServers().catch((err) =>
        log.debug('[mcp-reload] reloadMcpServers failed for %s: %s', sessionId, err instanceof Error ? err.message : String(err)),
      )
    })
  })
  startSuperoneMcpStdioBridge().catch((err) => log.error('[mcp-stdio-ipc] failed to start:', err))

  const listInstalledMiniApps = async (projectDir?: string) => {
    const apps = await discoverApps()
    if (projectDir) {
      const projectApps = await discoverProjectApps(projectDir)
      const existingIds = new Set(apps.map((a) => a.id))
      for (const app of projectApps) {
        if (!existingIds.has(app.id)) apps.push(app)
      }
    }
    for (const app of apps) {
      cacheAppEntry(app)
      setAppMediaPermissions(app.id, app.manifest)
    }
    return apps
  }
  ipcMain.handle(AgentIpcChannels.MINIAPP_LIST, (_e, projectDir?: string) => listInstalledMiniApps(projectDir))

  ipcMain.handle(AgentIpcChannels.MINIAPP_OPEN, async (_e, appId: string, projectDir: string, sessionId: string) => {
    const { manifest, basePath, args } = await prepareMiniAppHostLaunch(appId, projectDir)
    startMiniAppHost(args)
    const projectAppKey = `${projectDir}::${appId}`
    let sessions = miniAppSessionRefs.get(projectAppKey)
    if (!sessions) {
      sessions = new Set()
      miniAppSessionRefs.set(projectAppKey, sessions)
    }
    const isFirstSessionForApp = sessions.size === 0
    sessions.add(sessionId)
    if (isFirstSessionForApp) {
      setAppMediaPermissions(appId, manifest)
      registerAppTemplates(projectDir, appId, manifest.templates)
    }
    registerAppTools(sessionId, projectDir, appId, manifest.tools ?? [])
    loadPreapprovedTools(appId, basePath)
    if (manifest.tools?.length) agentService.markSessionNeedsRebuild(sessionId, 'codex')
  })

  const authorizeMiniAppsForSession = (appIds: string[], projectDir: string, sessionId: string, assertControl?: () => void) =>
    authorizeMiniAppTools(appIds, projectDir, sessionId, {
      assertControl,
      prepare: prepareMiniAppHostLaunch,
      start: startMiniAppHost,
      register: (appId, { manifest, basePath }) => {
        registerAppTemplates(projectDir, appId, manifest.templates)
        registerAppTools(sessionId, projectDir, appId, manifest.tools ?? [])
        loadPreapprovedTools(appId, basePath)
      },
      markNeedsRebuild: () => agentService.markSessionNeedsRebuild(sessionId, 'codex'),
    })
  ipcMain.handle(AgentIpcChannels.MINIAPP_AUTHORIZE, (_e, appIds: string[], projectDir: string, sessionId: string) =>
    authorizeMiniAppsForSession(appIds, projectDir, sessionId))
  // The agent's own route to the same grant: miniapp_call / miniapp_open on any installed app.
  setMiniAppCatalog({ list: listInstalledMiniApps, authorize: authorizeMiniAppsForSession })

  ipcMain.handle(AgentIpcChannels.MINIAPP_UNAUTHORIZE, async (_e, appIds: string[], _projectDir: string, sessionId: string) => {
    if (!Array.isArray(appIds) || appIds.length === 0) return
    for (const appId of appIds) {
      unregisterAppTools(sessionId, appId)
    }
    agentService.markSessionNeedsRebuild(sessionId, 'codex')
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_CLOSE, async (_e, appId: string, projectDir: string, sessionId: string) => {
    // Tools and data services stay registered for the owning session, so the
    // host is only released once no session holds this app open — and even then
    // only if it did not declare `background`, in which case it keeps running.
    const projectAppKey = `${projectDir}::${appId}`
    const sessions = miniAppSessionRefs.get(projectAppKey)
    if (sessions) {
      sessions.delete(sessionId)
      if (sessions.size === 0) {
        miniAppSessionRefs.delete(projectAppKey)
        releaseMiniAppHost(projectDir, appId)
      }
    }
  })

  ipcMain.handle(AgentIpcChannels.BROWSER_AUTOMATION_RESULT, (_e, callId: string, ok: boolean, result: unknown, error?: string) => {
    if (ok) {
      resolveBrowserAutomation(callId, result)
    } else {
      rejectBrowserAutomation(callId, error ?? 'Browser automation failed')
    }
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_SUBMIT, (_e, callId: string, userInput: Record<string, unknown>) => {
    submitToolIntercept(callId, userInput ?? {})
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_CANCEL, (_e, callId: string, reason?: string) => {
    cancelToolIntercept(callId, reason)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_GET_PRELOAD_PATH, () => {
    return join(__dirname, '../preload/miniapp-preload.js')
  })

  ipcMain.on(AgentIpcChannels.MINIAPP_HOST_POST_MESSAGE, (_e, message: { projectDir: string; appId: string; payload: unknown }) => {
    if (!message || typeof message.projectDir !== 'string' || typeof message.appId !== 'string') return
    postMiniAppWebviewMessage(message.projectDir, message.appId, message.payload)
  })

  ipcMain.on(AgentIpcChannels.MINIAPP_HOST_ACTION_RESULT, (_e, message: { requestId: string; result?: unknown; error?: string }) => {
    if (!message || typeof message.requestId !== 'string') return
    settleMiniAppHostAction(message.requestId, message.result, message.error)
  })

  ipcMain.on(AgentIpcChannels.MINIAPP_CONTEXT_CONSUMED, (_e, appIds: string[]) => {
    if (!Array.isArray(appIds)) return
    for (const appId of appIds) {
      if (typeof appId === 'string') notifyMiniAppContextConsumed(appId)
    }
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_HOST_LIST, () => listMiniAppHosts())
  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_SERVER, (_e, appId: string) => reachableDevServer(appId))
  ipcMain.handle(AgentIpcChannels.MINIAPP_HOST_STOP, (_e, projectDir: string, appId: string) => {
    stopMiniAppHost(projectDir, appId)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_DETECT_DEV, async (_e, projectDir: string) => {
    const projectApps = await discoverProjectApps(projectDir)
    for (const app of projectApps) cacheAppEntry(app)
    return projectApps
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_PREVIEW, async (_e, s1appPath: string) => {
    return previewApp(s1appPath)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_CONFIRM_INSTALL, async (_e, tempDir: string, projectDir?: string, preapprovedTools?: string[]) => {
    return confirmInstall(tempDir, projectDir ? getProjectAppsDir(projectDir) : undefined, preapprovedTools)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_CANCEL_INSTALL, async (_e, tempDir: string) => {
    return cancelInstall(tempDir)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_UNINSTALL, async (_e, appId: string, installDir?: string) => {
    const affectedSessions = unregisterAppAcrossSessions(appId)
    for (const sid of affectedSessions) agentService.markSessionNeedsRebuild(sid, 'codex')
    stopMiniAppHostsByAppId(appId)
    for (const [key] of miniAppSessionRefs) {
      if (key.endsWith(`::${appId}`)) miniAppSessionRefs.delete(key)
    }
    return uninstallApp(appId, installDir)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_PACK, async (_e, appDir: string, outputDir: string) => {
    return packApp(appDir, outputDir)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_GET_INSTALL_META, async (_e, appId: string) => {
    return getInstallMeta(appId)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_GET_PREAPPROVED, async (_e, appId: string) => {
    const basePath = getAppBasePath(appId)
    return getPreapprovedByPath(basePath)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_SET_PREAPPROVED, async (_e, appId: string, tools: string[]) => {
    const basePath = getAppBasePath(appId)
    await setPreapprovedByPath(basePath, tools)
    updatePreapprovedTools(appId, tools)
  })

  // Dev-registry (mini-app development)
  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_LIST, async () => {
    const knownProjects = getRecentFolders().map((f) => f.path)
    return listDevRegistryView(knownProjects)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_ADD, async () => {
    const result = await dialog.showOpenDialog(getMainWindow(), {
      properties: ['openDirectory'],
      title: 'Select mini-app source directory',
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return registerDevMiniApp({ directory: result.filePaths[0] })
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_REMOVE, async (_e, appId: string, cascade?: boolean) => {
    const knownProjects = getRecentFolders().map((f) => f.path)
    await unregisterDevMiniApp(appId, !!cascade, knownProjects)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_INSTALL, async (_e, appId: string, scope: 'user' | 'project', projectDir?: string, force?: boolean) => {
    const installDir = await installDevPointer({ appId, scope, projectDir, force })
    return { installDir }
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_UNINSTALL, async (_e, appId: string, scope: 'user' | 'project', projectDir?: string) => {
    await removeDevPointer({ appId, scope, projectDir })
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_SET_ENABLED, async (_e, appId: string, scope: 'user' | 'project', enabled: boolean, projectDir?: string) => {
    await setDevPointerEnabled({ appId, scope, projectDir, enabled })
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_REVEAL_SOURCE, async (_e, appId: string) => {
    const entry = await devRegistry.lookupByAppId(appId)
    if (!entry) return
    shell.showItemInFolder(entry.sourceDir)
  })

  // Automations
  ipcMain.handle(AgentIpcChannels.AUTOMATIONS_LIST, (_e, projectPath: string) => {
    return listAutomationsForProject(projectPath)
  })

  ipcMain.handle(AgentIpcChannels.AUTOMATIONS_LIST_ALL, () => {
    return listAllAutomations()
  })

  ipcMain.handle(AgentIpcChannels.AUTOMATIONS_CREATE, (_e, projectPath: string, data: CreateAutomationRequest) => {
    const created = dbCreateAutomation(projectPath, data)
    notifyAutomationsListChanged(projectPath)
    return created
  })

  ipcMain.handle(AgentIpcChannels.AUTOMATIONS_UPDATE, (_e, id: string, data: UpdateAutomationRequest) => {
    const updated = dbUpdateAutomation(id, data)
    if (updated) notifyAutomationsListChanged(updated.projectPath)
    return updated
  })

  ipcMain.handle(AgentIpcChannels.AUTOMATIONS_DELETE, (_e, id: string) => {
    const existing = dbGetAutomation(id)
    const ok = dbDeleteAutomation(id)
    if (ok) notifyAutomationsListChanged(existing?.projectPath)
    return ok
  })

  ipcMain.handle(AgentIpcChannels.AUTOMATIONS_RUN_NOW, async (_e, id: string) => {
    return automationService.runNow(id)
  })

  registerWebhookIpc()
}

app.whenReady().then(async () => {
  markStartup('app-ready')
  startMainStallMonitor()
  // Windows ties toast notifications to the Start Menu shortcut's
  // AppUserModelID, which electron-builder's NSIS target sets to `appId`. The
  // running process must declare the same id or Windows drops the toast (or
  // shows it without our icon). Must happen before any window opens.
  if (process.platform === 'win32') app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID)
  log.info(
    '[startup] appVersion=%s electron=%s platform=%s arch=%s logPath=%s',
    app.getVersion(),
    process.versions.electron,
    process.platform,
    process.arch,
    log.transports.file.getFile().path,
  )
  // Before anything can load a session, so the cut-off replies never read as interrupted.
  restartedTurns = settleAfterRestart(getRestartResumePath())

  const savedPowerMode = migrateLegacyRemotePowerMode().powerMode
  const powerStart = await powerManagementService.start(savedPowerMode)
  if (!powerStart.restored) {
    const fallbackMode = savedPowerMode === 'lid-closed-on-ac'
      ? 'prevent-idle-sleep'
      : 'system'
    await powerManagementService.setMode(fallbackMode, false).catch(() => {})
    // Persisting the fallback keeps the settings UI honest -- the mode really
    // is off. The reason is in the log above; the user is not interrupted for
    // it, since re-enabling in Settings is what reinstalls the helper anyway.
    saveAppSettings({ powerMode: fallbackMode })
  }

  // Older builds spawned detached `opencode serve` processes that survived force-quit.
  void reapOrphanOpenCodeServers().then((reaped) => {
    if (reaped > 0) log.info('[startup] reaped %d orphan opencode serve process(es)', reaped)
  })

  currentThemeMode = readAppSettings().themeMode
  syncNativeAppearance()
  currentDarkTheme = nativeTheme.shouldUseDarkColors
  nativeTheme.on('updated', () => {
    if (currentThemeMode !== 'system') return
    const nextDark = nativeTheme.shouldUseDarkColors
    if (nextDark === currentDarkTheme) return
    currentDarkTheme = nextDark
    applyWindowAppearance()
    broadcastTheme()
  })
  registerBrowserPopupRedirect()
  registerBrowserDownloadCapture()
  registerBrowserWebAuthn()
  ipcMain.handle(AgentIpcChannels.BROWSER_PROFILE_CLEAR_DATA, (_e, profileId: string, removeDirectory?: boolean) =>
    clearBrowserProfileData(profileId, removeDirectory),
  )
  ipcMain.handle(AgentIpcChannels.BROWSER_PROFILE_ENSURE_SESSION, async (_e, profileId: string, loopbackConnectionId?: string | null) => {
    ensureBrowserProfileSession(profileId)
    if (!loopbackConnectionId) return
    const partition = browserPartitionForProfile(profileId, loopbackConnectionId)
    if (!isBrowserPartition(partition)) throw new Error('Invalid loopback target')
    await (await import('./browser/loopback-browser-route')).ensureLoopbackRoute(partition)
  })

  if (process.platform === 'darwin') {
    if (is.dev) {
      // Dev keeps its repo-local helper warm; permission prompts remain explicit.
      void startComputerUseHelper({ requestPermissions: false })
    } else {
      // Installation does not launch or request permissions. The nested signed
      // bundle is only a source because TCC attributes nested apps to SuperOne.
      try {
        prepareComputerUseHelper()
      } catch (err) {
        log.warn(
          '[computer-use] failed to prepare release helper: %s',
          err instanceof Error ? err.message : String(err),
        )
      }
    }
  }

  if (is.dev && process.env.SUPERONE_BENCH) {
    ipcMain.handle(AgentIpcChannels.GET_APP_METRICS, (event) => ({
      selfPid: event.sender.getOSProcessId(),
      logicalCpuCount: Math.max(1, cpus().length),
      metrics: app.getAppMetrics(),
    }))
    createBenchWindow()
    return
  }

  await initMainI18n()
  // Before anything reads safeStorage: the keychain prompt on the first
  // new-bundle-id launch needs an explanation first.
  await runIdentityHandoff()

  if (getBackfillStatus() !== 'done') {
    setImmediate(() => {
      try {
        const summary = backfillFromHistory()
        log.info('[usage-stats] backfill done: %s', JSON.stringify(summary))
        for (const win of BrowserWindow.getAllWindows()) {
          try { win.webContents.send(AgentIpcChannels.USAGE_BACKFILL_DONE, summary) } catch { /* window may have closed */ }
        }
      } catch (err) {
        log.error('[usage-stats] backfill failed: %s', err instanceof Error ? err.message : String(err))
      }
    })
  }
  registerMiniAppProtocolHandlers(protocol)
  registerMcpAppProtocol(protocol)
  registerRendererProtocol(join(__dirname, '../renderer'))
  registerPluginProtocol(protocol, dshPluginRoot)
  registerBrowserSessionHook((ses) => {
    registerMiniAppProtocolHandlers(ses.protocol)
  })
  initAllBrowserProfileSessions()

  // Not awaited: the window must not wait on the login shell. Spawners await it.
  void ensureShellPath()
  startMediaServer().catch((err) => log.error('[media-server] failed to start:', err))
  ipcMain.handle(AgentIpcChannels.MEDIA_SERVER_PORT, () => getMediaServerPort())
  ipcMain.handle(AgentIpcChannels.GRANT_PREVIEW_MEDIA, async (_event, filePath: unknown) => {
    if (typeof filePath !== 'string' || !isAbsolute(filePath)) return false
    return (await import('./media/media-readable-roots')).grantPreviewMedia(filePath)
  })

  // Warm environment host so desired remotes auto-connect without waiting for Settings.
  void import('./environment')
    .then(({ getEnvironmentHost }) => {
      const host = getEnvironmentHost()
      attachEnvironmentStatusBridge(host)
    })
    .catch((err) => {
      log.warn(
        '[environment] startup auto-connect init failed: %s',
        err instanceof Error ? err.message : String(err),
      )
    })
  try {
    getDb()
  } catch (err) {
    log.error(
      '[startup] database init failed: %s',
      err instanceof Error ? err.message : String(err),
    )
  }
  void (async () => {
    try {
      const detected = await refreshAcpDetectedAgents()
      log.info('[acp] agent cache refreshed: %d agents', detected.agents.length)
      const withConfig = await refreshAcpModelsOnce()
      log.info(
        '[acp] config cache refreshed: %d agents with config',
        Object.keys(withConfig.configByAgentId ?? {}).length,
      )
    } catch (err) {
      log.warn('[acp] detect/refresh models failed:', err)
    }
  })()
  registerIpcHandlers()
  if (readAppSettings().webmcpEnabled === true) {
    try {
      const { syncWebMcpTrustFromSettings } = await import('./mcp/webmcp-trust')
      syncWebMcpTrustFromSettings()
    } catch {
      // Settings service already normalizes grants; leave the runtime set empty on load failure.
    }
    initBrowserWebmcp()
  }
  screen.on('display-added', pushComputerUseDisplaysChanged)
  screen.on('display-removed', pushComputerUseDisplaysChanged)
  screen.on('display-metrics-changed', pushComputerUseDisplaysChanged)
  terminalSweepTimer = setInterval(() => terminalManager.sweep(), 30_000)

  const ses = session.defaultSession
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const reqUrl = (details as { requestingUrl?: string }).requestingUrl ?? wc.getURL() ?? ''
    if (deniesMcpAppPermission(reqUrl, (details as { securityOrigin?: string }).securityOrigin)) { callback(false); return }
    const appId = appIdFromUrl(reqUrl)
    if (!appId) {
      callback(true)
      return
    }
    if (permission !== 'media') {
      callback(false)
      return
    }
    const mediaTypes = (details as { mediaTypes?: Array<'audio' | 'video'> }).mediaTypes ?? []
    if (mediaTypes.length === 0) {
      callback(false)
      return
    }
    const ok = mediaTypes.every((t) => isMediaAllowed(appId, t === 'audio' ? 'microphone' : 'camera'))
    if (!ok) {
      callback(false)
      return
    }
    if (process.platform === 'darwin') {
      // Granting the Electron permission does NOT request macOS AVFoundation
      // access. Without askForMediaAccess the OS prompt never shows and
      // getUserMedia hangs forever (no dialog, perpetual "Requesting…").
      Promise.all(
        mediaTypes.map((t) =>
          systemPreferences.askForMediaAccess(t === 'audio' ? 'microphone' : 'camera'),
        ),
      )
        .then((results) => callback(results.every(Boolean)))
        .catch(() => callback(false))
      return
    }
    callback(true)
  })
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    if (deniesMcpAppPermission(requestingOrigin, details.requestingUrl, details.securityOrigin, details.embeddingOrigin)) return false
    const appId = appIdFromUrl(requestingOrigin) ?? appIdFromUrl((details as { requestingUrl?: string }).requestingUrl ?? '')
    if (!appId) return true
    if (permission !== 'media') return false
    const mediaType = (details as { mediaType?: 'audio' | 'video' | 'unknown' }).mediaType
    const manifestOk =
      mediaType === 'audio'
        ? isMediaAllowed(appId, 'microphone')
        : mediaType === 'video'
          ? isMediaAllowed(appId, 'camera')
          : isMediaAllowed(appId, 'microphone') || isMediaAllowed(appId, 'camera')
    if (!manifestOk) return false
    if (process.platform !== 'darwin') return true
    // Only report "granted" when macOS TCC is actually granted. Returning true
    // while TCC is still not-determined short-circuits the request handler, so
    // askForMediaAccess never runs, the OS prompt never shows, and
    // getUserMedia hangs forever. Returning false here routes Chromium through
    // setPermissionRequestHandler, which prompts and then grants.
    const granted = (k: 'microphone' | 'camera') =>
      systemPreferences.getMediaAccessStatus(k) === 'granted'
    if (mediaType === 'audio') return granted('microphone')
    if (mediaType === 'video') return granted('camera')
    return granted('microphone') || granted('camera')
  })

  app.on('child-process-gone', (_e, details) => {
    log.error(
      '[startup] child-process-gone type=%s reason=%s exitCode=%s service=%s',
      details.type,
      details.reason,
      details.exitCode,
      details.serviceName ?? '',
    )
    void reportProcessGone(details.type, details)
  })

  if (!usesRendererDevServer()) {
    await migrateRendererLocalStorage(app.getPath('userData'), app.getPath('temp'))
  }
  createWindow()
  applyAppIcon(readAppSettings().customAppIconPath, allWindows)
  initUpdater(mainWindow!)

  let devUpdateToggle = false
  function buildAppMenu(): void {
    if (process.platform !== 'darwin') {
      Menu.setApplicationMenu(null)
      return
    }
    const { label: updateLabel, enabled: updateEnabled } = getUpdateMenuState()
    const sendCloseTabShortcut = (): void => {
      mainWindow?.webContents.send(AgentIpcChannels.CLOSE_TAB_SHORTCUT)
    }
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: app.name,
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { label: updateLabel, enabled: updateEnabled, click: () => {
            if (getUpdaterState() === 'identity-migration') {
              const snapshot = getUpdaterSnapshot()
              if (snapshot?.type === 'identity-migration' && snapshot.stage === 'downloaded') {
                void openNewIdentityInstallerAndQuit()
              } else {
                downloadNewIdentityInstaller()
              }
              return
            }
            if (getUpdaterState() === 'downloaded') {
              if (is.dev) {
                devUpdateToggle = false
                simulateNotAvailable()
              } else {
                installUpdate()
              }
              return
            }
            if (getUpdaterState() === 'harness-error') {
              retryUpdateHarnessPrefetch()
              return
            }
            if (getUpdaterState() === 'available') {
              downloadUpdate()
              return
            }
            if (is.dev) {
              devUpdateToggle = !devUpdateToggle
              if (devUpdateToggle) simulateUpdate()
              else simulateNotAvailable()
            } else {
              checkForUpdates()
            }
          } },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      {
        label: 'File',
        submenu: [
          {
            label: 'Close Tab',
            accelerator: 'CmdOrCtrl+W',
            click: sendCloseTabShortcut,
          },
          { role: 'close', label: 'Close Window', accelerator: 'Shift+CmdOrCtrl+W' },
        ],
      },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  }
  buildAppMenu()
  setOnMenuChange(() => {
    buildAppMenu()
    trayController.rebuildMenu()
  })
  trayController.init()

  app.on('activate', () => {
    if (!mainWindow) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

let quitting = false
let agentSessionCleanupPromise: Promise<void> | null = null

function disposeAgentSessions(): Promise<void> {
  agentSessionCleanupPromise ??= Promise.allSettled([
    agentService.dispose(),
    sessionManager.disposeAllSessions(),
  ]).then(() => undefined)
  return agentSessionCleanupPromise
}

/**
 * Sandboxes this desktop started do not outlive it: each is asked to stop, and
 * quitting waits a few seconds for that, never longer.
 */
function stopBotSandboxes(): Promise<unknown> {
  const stopping = getSandboxManager()?.stopAll()
  return stopping ? Promise.race([stopping, new Promise<void>((resolve) => setTimeout(resolve, 5000))]) : Promise.resolve()
}

function performQuit(): void {
  // An update restart goes ahead without waiting for running turns; the next
  // launch continues them instead.
  if (isInstallingUpdate()) recordRestartResumes(sessionManager, getRestartResumePath())
  trayController.destroy()
  void mainPluginHost.shutdown()
  stopCollaborationWakes()
  quitting = true
  rendererAgentEventTransport.dispose()
  destroyComputerUsePermissionFloat()
  if (terminalSweepTimer) clearInterval(terminalSweepTimer)
  stopComputerUseHelper()
  closeDevicePorts()
  shutdownAllProxies()
  terminalManager.killAll()
  remoteTerminalController.dispose()
  automationService.stop()
  webhookSessionSender.dispose()
  webhookService.dispose()
  scheduledSendService.stop()
  stopAllMiniAppHosts()
  stopWatching()
  stopGitHeadWatching()
  stopSuperoneMcpStdioBridge()
  const remoteStop = Promise.race([
    remoteControlService.stop(),
    new Promise<void>((r) => setTimeout(r, 1500)),
  ]).catch(() => {})
  Promise.allSettled([
    remoteStop,
    nodeHostLoaded ? import('./node-host/node-host-controller').then((m) => m.stopNodeHost()) : undefined,
    lspManagerLoaded ? import('./lsp-manager').then((m) => m.disposeAllLspServers()) : undefined,
    powerManagementService.dispose(),
    disposeIosSimulatorManager(),
    // Shuts down only emulators SuperOne started. Without this they survive the app
    // as headless orphans — no window to find them by, and the next launch fights
    // them for the adb port.
    disposeAndroidDeviceManager(),
    disposeMirrorDeviceManager(),
    disposeAgentSessions(),
    closeAllOpenCodeServers(),
    stopBotSandboxes(),
    // Unwinds the embedded dsh Cordis tree so JSONL persistence flushes;
    // resolves immediately when no DeepSeek session ever booted it. The
    // trajectory watches hold a listener on that runtime, so they go first.
    Promise.resolve(clearTrajectoryWatches())
      .then(() => import('./deepseek/deepseek-runtime-host'))
      .then((host) => host.disposeDeepseekRuntime()),
  ]).finally(() => {
    codexService.dispose()
    disposeGlobalWarmupManager()
    closeAllMiniAppState()
    closeDb()
    closeTraceDb()
    setTimeout(() => app.quit(), 500)
  })
}

let signalQuitting = false
const handleSignalQuit = (sig: NodeJS.Signals): void => {
  stopCollaborationWakes()
  if (signalQuitting) return
  signalQuitting = true
  rendererAgentEventTransport.dispose()
  destroyComputerUsePermissionFloat()
  log.info(`[main] received ${sig}, shutting down`)
  if (terminalSweepTimer) clearInterval(terminalSweepTimer)
  stopComputerUseHelper()
  closeDevicePorts()
  terminalManager.killAll()
  remoteTerminalController.dispose()
  closeAllMiniAppState()
  Promise.allSettled([
    remoteControlService.stop(),
    powerManagementService.dispose(),
    disposeIosSimulatorManager(),
    // Shuts down only emulators SuperOne started. Without this they survive the app
    // as headless orphans — no window to find them by, and the next launch fights
    // them for the adb port.
    disposeAndroidDeviceManager(),
    disposeMirrorDeviceManager(),
    disposeAgentSessions(),
    closeAllOpenCodeServers(),
    stopBotSandboxes(),
  ]).finally(() => process.exit(0))
  setTimeout(() => process.exit(0), 3000).unref()
}
process.once('SIGTERM', () => handleSignalQuit('SIGTERM'))
process.once('SIGINT', () => handleSignalQuit('SIGINT'))
process.once('SIGHUP', () => handleSignalQuit('SIGHUP'))

app.on('before-quit', (e) => {
  if (quitting) return
  e.preventDefault()
  const win = BrowserWindow.getFocusedWindow() ?? mainWindow ?? BrowserWindow.getAllWindows()[0]
  void trayController.requestQuit({ parentWindow: win, alwaysConfirm: false })
})
