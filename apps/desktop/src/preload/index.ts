import type { SessionTitleSearchOptions } from '@superone/shared/session-title-search'
import { windowLayoutAPI } from './window-layout-api'
import { superonePluginAPI } from './superone-plugin-api'
import { BOT_CHANNELS, type BotManagementAPI } from '@superone/shared/bot-management'
import { NOTIFICATION_CHANNEL_IPC, type NotificationChannelsAPI } from '@superone/shared/notification-channels'
import { CodexAccountIpcChannels } from '@superone/shared/codex-accounts'
import { collaborationMailbox } from './collaboration-mailbox'
import { mediaComposerAPI } from './media-composer-api'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import { AgentIpcChannels, type AgentEvent, type NativeContextMenuItemSpec, type AgentPrewarmHint, type BashOutputEvent, type CodexExternalAgentItem, type CodexMcpOauthLoginOptions, type ProviderEndpointTestResponse, type DiscoverModelsResult, type RemoteDeviceConfig, type WorktreeActivateRequest, type WorktreeHandoffResult, type WorktreeAssignResult, type BranchImportResult, type CheckoutFromSourceRequest, type CheckoutProgress, type CheckoutSource, type CheckoutSourceBranchesResult, type CheckoutSourcesInfo, type LocalBranchSource, type GitDirtyStatus, type GitInfoOptions, type HookSavePayload, type TerminalEvent, type TerminalListItem, type TerminalSnapshot, type HarnessId, type BrowserAudioState, type BrowserCertError, type BrowserDownloadItem, type BrowserOpenTabRequest, type SpeechSpeakRequest, type SpeechSpeakClip, type SpeechSpeakResult, type SpeechSavedResult, type SpeechVoiceCatalogResult, type SpeechVoicePreviewResult, type ThemeMode, type ComputerUseDisplayInfo, type ComputerUseViewfinderClaim, type ComputerUseViewfinderFrame, type RealtimeVoiceStartRequest, type RealtimeTimelineResult, type CodexVoiceSettings } from '@superone/shared/agent-types'
import type { McpbInstallRequest } from '@superone/shared/mcpb-types'
import type { MobileAppDownloads } from '@superone/shared/mobile-updates'
import type { TerminalCommandRule } from '@superone/shared/terminal-command-rules'
import type { AttachmentOriginalStatus, ControllerPairingEvent, NodePairingEvent, DshPluginInstallSource, StageAttachmentOriginalRequest, StageRemoteFileRequest, StagedRemoteFile, FileEntryKind, PinnedSessionEntry, ScheduledSend, SettledSessionPage, WindowFoldStep, WindowMiniMode } from '@superone/shared/agent-types'
import type { GitHubItemState, GitHubRefKind, GitMentionCapabilities, GitMentionRefKind, GitMentionRefsResult } from '@superone/shared/git-mention-query'
import type { ConsumerBinding, ConsumerId, Credential, EndpointOverride, Platform, ServiceEndpoint } from '@superone/shared/platform-registry'
import type { DraftListEntry, DraftUpsertRequest, EnvironmentUsageReport, EnvironmentUsageSample, ExternalCliHarnessId, ExternalCliInstallEvent, ExternalCliInstallResult, ExternalCliUpdateCheckOptions, ExternalCliUpdateInfo, PairRemoteInput, ProjectSnapshot, RepairPairingInput } from '@superone/shared/environment'
import type { UsageCountsQueryRange, UsageStatsResult } from '@superone/shared/usage-stats'
import type { IosSimulatorChrome, IosSimulatorCreateRequest, IosSimulatorDevice, IosSimulatorRuntimeOption, IosSimulatorStatus } from '@superone/shared/ios-simulator'
import type { DeviceCapture, DeviceDescriptor, DeviceFrame, DeviceInput, DeviceInputResult, DeviceState, DeviceStreamOptions, DeviceViewfinderClaim } from '@superone/shared/device'
import type { DeviceSetupKind, DeviceSetupOption } from '@superone/shared/device-setup'
import type { DeviceEnvironmentAction, DeviceEnvironmentResult, DeviceEnvironmentState } from '@superone/shared/device-environment'
import { forEachAgentEventPayload } from './agent-event-payload'
import { DeviceStreamPorts, type DeviceFramePort } from './device-stream-ports'
import { createAutomationCallInbox, type BrowserAutomationCall } from './browser-automation-inbox'
import { isGlassPlatformSupported } from '../main/window-glass'
import type { SessionCreateRequest, SessionForkRequestInput, SessionPermissionAnswer, SessionPlanAnswer, SessionQuestionAnswer, SessionSendRequest, SessionSettingsPatch } from '@superone/shared/environment/session-requests'

// Do not try to name this renderer via `process.title` here — it cannot work.
// Under `sandbox: true` preload's `process` is an Electron shim, so the assignment
// is a silent no-op; and even unsandboxed, the LaunchServices call libuv makes
// (the part Activity Monitor actually reads) is denied inside the renderer's
// seatbelt sandbox. Verified: renderer PIDs report LSDisplayName = NULL.
// Per-renderer attribution belongs in an in-app task manager built on
// `app.getAppMetrics()` + `webContents.getOSProcessId()`. See main/process-titles.ts.

// Stamped before first paint: glass surfaces differ per platform material, so
// both markers must be on <html> before the first frame is composited.
const stampRoot = (): void => {
  const root = document.documentElement
  root.dataset.platform = process.platform
  if (process.argv.includes('--superone-liquid-glass')) root.classList.add('liquid-glass')
}
if (document.documentElement) stampRoot()
else document.addEventListener('DOMContentLoaded', stampRoot, { once: true })

const agentAPI = {
  prewarm: (projectPath: string, hint?: AgentPrewarmHint) =>
    ipcRenderer.invoke(AgentIpcChannels.PREWARM, projectPath, hint),

  startRealtimeVoice: (projectPath: string, sessionId: string, request: RealtimeVoiceStartRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.START_REALTIME_VOICE, projectPath, sessionId, request) as Promise<import('@superone/shared/realtime-voice').VoiceStatus>,

  stopRealtimeVoice: (projectPath: string, sessionId: string, attemptId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.STOP_REALTIME_VOICE, projectPath, sessionId, attemptId) as Promise<void>,

  readyRealtimeVoice: (projectPath: string, sessionId: string, identity: import('@superone/shared/realtime-voice').VoiceIdentity) =>
    ipcRenderer.invoke(AgentIpcChannels.READY_REALTIME_VOICE, projectPath, sessionId, identity) as Promise<void>,

  startDoubaoVoice: (projectPath: string, sessionId: string, attemptId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.DOUBAO_VOICE_START, projectPath, sessionId, attemptId) as Promise<import('@superone/shared/realtime-voice').VoiceStatus>,

  stopDoubaoVoice: (projectPath: string, sessionId: string, attemptId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.DOUBAO_VOICE_STOP, projectPath, sessionId, attemptId) as Promise<void>,

  sendDoubaoVoiceAudio: (sessionId: string, pcm: Uint8Array) => {
    ipcRenderer.send(AgentIpcChannels.DOUBAO_VOICE_AUDIO, sessionId, pcm)
  },

  setDoubaoVoiceMuted: (sessionId: string, muted: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.DOUBAO_VOICE_MUTE, sessionId, muted) as Promise<void>,

  onDoubaoVoicePlayback: (callback: (frame: import('@superone/shared/doubao-call').DoubaoPlaybackFrame) => void) => {
    const handler = (_event: unknown, frame: import('@superone/shared/doubao-call').DoubaoPlaybackFrame): void => callback(frame)
    ipcRenderer.on(AgentIpcChannels.DOUBAO_VOICE_PLAYBACK, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.DOUBAO_VOICE_PLAYBACK, handler)
  },

  startGeminiVoice: (projectPath: string, sessionId: string, attemptId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GEMINI_VOICE_START, projectPath, sessionId, attemptId) as Promise<import('@superone/shared/realtime-voice').VoiceStatus>,

  stopGeminiVoice: (projectPath: string, sessionId: string, attemptId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GEMINI_VOICE_STOP, projectPath, sessionId, attemptId) as Promise<void>,

  sendGeminiVoiceAudio: (sessionId: string, pcm: Uint8Array) => {
    ipcRenderer.send(AgentIpcChannels.GEMINI_VOICE_AUDIO, sessionId, pcm)
  },

  onGeminiVoicePlayback: (callback: (frame: import('@superone/shared/gemini-realtime').GeminiPlaybackFrame) => void) => {
    const handler = (_event: unknown, frame: import('@superone/shared/gemini-realtime').GeminiPlaybackFrame): void => callback(frame)
    ipcRenderer.on(AgentIpcChannels.GEMINI_VOICE_PLAYBACK, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.GEMINI_VOICE_PLAYBACK, handler)
  },

  loadRealtimeTimeline: (sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.LOAD_REALTIME_TIMELINE, sessionId) as Promise<RealtimeTimelineResult | null>,

  getRealtimeTimeline: (projectPath: string, sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GET_REALTIME_TIMELINE, projectPath, sessionId) as Promise<RealtimeTimelineResult>,

  suggestedTaskLaunchOptions: (sessionId: string, taskId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SUGGESTED_TASK_LAUNCH_OPTIONS, sessionId, taskId) as Promise<import('@superone/shared/suggested-task').SuggestedTaskActionResult<import('@superone/shared/suggested-task').SuggestedTaskLaunchOptions>>,
  launchSuggestedTask: (sessionId: string, taskId: string, choice?: import('@superone/shared/suggested-task').SuggestedTaskLaunchChoice) =>
    ipcRenderer.invoke(AgentIpcChannels.LAUNCH_SUGGESTED_TASK, sessionId, taskId, choice) as Promise<import('@superone/shared/suggested-task').SuggestedTaskActionResult<{ sessionId: string }>>,


  parkSession: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PARK_SESSION, projectPath),

  activateSession: (projectPath: string, sessionId: string, worktreeCwd?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ACTIVATE_SESSION, projectPath, sessionId, worktreeCwd),

  setSessionForeground: (sessionId: string, foreground: boolean, projectPath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SET_SESSION_FOREGROUND, sessionId, foreground, projectPath),

  getLiveSnapshots: () =>
    ipcRenderer.invoke(AgentIpcChannels.GET_LIVE_SNAPSHOTS),

  onAgentEvent: (callback: (event: AgentEvent) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, payload: AgentEvent | AgentEvent[]): void => {
      forEachAgentEventPayload(payload, callback)
    }
    ipcRenderer.on(AgentIpcChannels.EVENT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.EVENT, handler)
    }
  },
}

/** Multi-environment / remote node — product path is Main EnvironmentHost. */
// Keyed by device, not one flat set: a window can hold several device panels at once,
// and a shared set handed every panel every other panel's frames for it to discard —
// four panels at 60fps meant 720 dispatches a second, 3/4 of them wasted.
const deviceFrameListeners = new Map<string, Set<(frame: DeviceFrame) => void>>()
const deviceStreamPorts = new DeviceStreamPorts(
  (deviceId, options) => ipcRenderer.send(AgentIpcChannels.ENVIRONMENT_DEVICE_STREAM_OPEN, deviceId, options),
  (deviceId) => ipcRenderer.send(AgentIpcChannels.ENVIRONMENT_DEVICE_STREAM_CLOSE, deviceId),
  deviceFrameListeners,
)

ipcRenderer.on(
  AgentIpcChannels.ENVIRONMENT_DEVICE_STREAM_PORT,
  (event, payload: { deviceId: string }) => {
    const port = event.ports[0]
    if (!port) return
    // DOM `MessagePort` types omit `close`, which Chromium does fire when main
    // closes its end. The cast is that event, not a different object.
    deviceStreamPorts.accept(payload.deviceId, port as unknown as DeviceFramePort)
  },
)

const environmentAPI = {
  callAutomation: <M extends import('@superone/shared/environment/automation-rpc').AutomationCallMethod>(connectionId: string, method: M, input: import('@superone/shared/environment/automation-rpc').AutomationCallMethods[M]['input']) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_CALL_AUTOMATION, connectionId, method, input) as Promise<import('@superone/shared/environment/automation-rpc').AutomationCallMethods[M]['result']>,
  callWebhook: <M extends import('@superone/shared/environment/webhook-rpc').WebhookCallMethod>(connectionId: string, method: M, input: import('@superone/shared/environment/webhook-rpc').WebhookCallMethods[M]['input']) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_CALL_WEBHOOK, connectionId, method, input) as Promise<import('@superone/shared/environment/webhook-rpc').WebhookCallMethods[M]['result']>,
  reloadPlugins: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_RELOAD, projectPath),

  listDirectory: (projectPath: string, relativePath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.LIST_DIRECTORY, projectPath, relativePath),

  listDirectoryForAddDir: (projectPath: string, rawInput: string) =>
    ipcRenderer.invoke(AgentIpcChannels.LIST_DIRECTORY_FOR_ADD_DIR, projectPath, rawInput),

  validateAddDir: (projectPath: string, candidate: string) =>
    ipcRenderer.invoke(AgentIpcChannels.VALIDATE_ADD_DIR, projectPath, candidate),

  findLineNumber: (projectPath: string, filePath: string, text: string) =>
    ipcRenderer.invoke(AgentIpcChannels.FIND_LINE_NUMBER, projectPath, filePath, text),

  searchFiles: (projectPath: string, query: string, additionalDirs?: string[], scopeDir?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SEARCH_FILES, projectPath, query, additionalDirs, scopeDir),

  getMentionCatalog: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_MENTION_CATALOG, projectPath) as Promise<import('@superone/shared/mention-catalog').MentionCatalog>,

  searchMentions: (projectPath: string, query: string, agents: { name: string; model: string }[], additionalDirs?: string[], scopeDir?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SEARCH_MENTIONS, projectPath, query, agents, additionalDirs, scopeDir),

  disconnectSessionController: (sessionId?: string) => ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DISCONNECT_SESSION_CONTROLLER, sessionId) as Promise<void>,
  callComposer: <M extends import('@superone/shared/environment/composer-requests').ComposerCallMethod>(connectionId: string, method: M, input: import('@superone/shared/environment/composer-requests').ComposerCallMethods[M]['input']) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_CALL_COMPOSER, connectionId, method, input) as Promise<import('@superone/shared/environment/composer-requests').ComposerCallMethods[M]['result']>,
  onScheduledSendChanged: (
    callback: (event: { connectionId?: string; sessionId: string; scheduled: ScheduledSend | null; delivered: boolean }) => void,
  ) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      event: { connectionId?: string; sessionId: string; scheduled: ScheduledSend | null; delivered: boolean },
    ) => callback(event)
    ipcRenderer.on(AgentIpcChannels.SCHEDULED_SEND_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.SCHEDULED_SEND_CHANGED, handler)
    }
  },
  callSessionList: <M extends import('@superone/shared/environment/session-operations').SessionListOperationMethod>(connectionId: string, method: M, input: import('@superone/shared/environment/session-operations').SessionListOperationMethods[M]['input']) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_CALL_SESSION_LIST, connectionId, method, input) as Promise<import('@superone/shared/environment/session-operations').SessionListOperationMethods[M]['result']>,
  ...mediaComposerAPI,
  onMcpAppEscape: (callback: (event: { url: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { url: string }) => callback(data)
    ipcRenderer.on('mcpApp:escape', listener)
    return () => { ipcRenderer.removeListener('mcpApp:escape', listener) }
  },
  mcpAppRequest: (projectPath: string, sessionId: string, request: import('@superone/shared/mcp-apps').McpAppViewRequest, context?: import('@superone/shared/mcp-apps-desktop').McpAppDesktopRequestContext) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_HOST_REQUEST, projectPath, sessionId, request, context) as Promise<import('@superone/shared/mcp-apps').McpAppHostResult>,
  mcpAppRegister: (projectPath: string, sessionId: string, target: { appInstanceId: string; messageId?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_REGISTER_DOCUMENT, projectPath, sessionId, target) as Promise<import('@superone/shared/mcp-apps').McpAppHostResult<import('@superone/shared/mcp-apps-desktop').McpAppPreparedDocument>>,
  mcpAppRelease: (documentId: string) => ipcRenderer.invoke(AgentIpcChannels.MCP_APP_RELEASE_DOCUMENT, documentId) as Promise<void>,
  mcpAppCancel: (context: import('@superone/shared/mcp-apps-desktop').McpAppDesktopRequestContext) => ipcRenderer.invoke(AgentIpcChannels.MCP_APP_CANCEL_REQUEST, context) as Promise<void>,
  onMcpAppDocumentRevoked: (callback: (event: { url: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { url: string }) => callback(data)
    ipcRenderer.on('mcpApp:documentRevoked', listener)
    return () => { ipcRenderer.removeListener('mcpApp:documentRevoked', listener) }
  },
  mcpAppFileHandlers: (projectPath: string, sessionId: string, filePath: string, options?: { passive?: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_FILE_HANDLERS, projectPath, sessionId, filePath, options) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-files').McpAppFileHandlersResult>>,
  mcpAppOpenFile: (projectPath: string, sessionId: string, target: { server: string; tool: string; path: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_OPEN_FILE, projectPath, sessionId, target) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-apps').ToolAppAttachment>>,
  mcpAppCloseFile: (projectPath: string, sessionId: string, appInstanceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_CLOSE_FILE, projectPath, sessionId, appInstanceId) as Promise<void>,
  mcpAppThreadEntrypoints: (projectPath: string, sessionId: string, options?: { passive?: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_THREAD_ENTRYPOINTS, projectPath, sessionId, options) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-entrypoints').McpAppThreadEntrypointsResult>>,
  mcpAppOpenEntrypoint: (projectPath: string, sessionId: string, target: { server: string; tool: string; entrypoint: import('@superone/shared/mcp-app-entrypoints').McpAppEntrypointKind }) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_OPEN_ENTRYPOINT, projectPath, sessionId, target) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-apps').ToolAppAttachment>>,
  mcpAppGlobalEntrypoints: (projectPath: string, options?: import('@superone/shared/mcp-app-entrypoints').McpAppGlobalEntrypointsQuery) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_GLOBAL_ENTRYPOINTS, projectPath, options) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-entrypoints').McpAppGlobalEntrypointsResult>>,
  onMcpAppHostUpdated: (callback: (event: { sessionId: string; projectPath: string; appInstanceId: string; update: import('@superone/shared/mcp-apps').McpAppHostUpdate }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { sessionId: string; projectPath: string; appInstanceId: string; update: import('@superone/shared/mcp-apps').McpAppHostUpdate }) => callback(data)
    ipcRenderer.on('mcpApp:hostUpdated', listener)
    return () => { ipcRenderer.removeListener('mcpApp:hostUpdated', listener) }
  },
  mcpAppMentionSearch: (projectPath: string, sessionId: string, query: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_MENTION_SEARCH, projectPath, sessionId, query) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-mentions').McpMentionSearchResult>>,
  mcpAppMentionRead: (projectPath: string, sessionId: string, targets: Array<{ server: string; uri: string }>) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_MENTION_READ, projectPath, sessionId, targets) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-mentions').McpMentionReadResource[]>>,
  mcpFormPickResources: (sessionId: string, requestId: string, field: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_FORM_PICK_RESOURCES, sessionId, requestId, field) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/schema-form').SchemaFormResource[]>>,
  mcpFormPreviewResource: (sessionId: string, requestId: string, field: string, optionUri: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_FORM_PREVIEW_RESOURCE, sessionId, requestId, field, optionUri) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-apps').McpAppReadResult>>,
  onMcpAppResourceUpdated: (callback: (event: { appInstanceId: string; uri: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { appInstanceId: string; uri: string }) => callback(data)
    ipcRenderer.on('mcpApp:resourceUpdated', listener)
    return () => { ipcRenderer.removeListener('mcpApp:resourceUpdated', listener) }
  },
  mcpAppToolsSync: (projectPath: string, sessionId: string, payload: { viewId: string; messageId?: string; tools: unknown }) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_TOOLS_SYNC, projectPath, sessionId, payload) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<null>>,
  mcpAppToolsRespond: (response: import('@superone/shared/mcp-app-tools').McpAppToolSurfaceResponse) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_TOOLS_RESPOND, response) as Promise<boolean>,
  mcpAppToolsListForSend: (projectPath: string, sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_APP_TOOLS_LIST_FOR_SEND, projectPath, sessionId) as Promise<import('@superone/shared/mcp-app-tools').McpAppViewToolCatalog[]>,
  onMcpAppToolRequest: (callback: (request: import('@superone/shared/mcp-app-tools').McpAppToolSurfaceRequest) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: import('@superone/shared/mcp-app-tools').McpAppToolSurfaceRequest) => callback(data)
    ipcRenderer.on('mcpApp:toolRequest', listener)
    return () => { ipcRenderer.removeListener('mcpApp:toolRequest', listener) }
  },
  mcpAppsProvider: (connectionId: string, input: import('@superone/shared/environment/mcp-apps-rpc').McpAppsProviderRpcRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_MCP_APPS_PROVIDER, connectionId, input) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult>,
  mcpAppsAuthenticate: (connectionId: string, target: Pick<import('@superone/shared/environment/mcp-apps-rpc').McpAppsProviderRpcRequest, 'binding' | 'origin'>) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_MCP_APPS_AUTHENTICATE, connectionId, target) as Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<null>>,
  list: () => ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_LIST),
  getLocalId: () =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_GET_LOCAL_ID) as Promise<string>,
  // Four channels stay iOS-only: what Xcode has installed, DeviceKit artwork, making
  // a simulator, and probing for Xcode at all. Android has no equivalent of any, and
  // an empty implementation would only be a lie the panel then has to check for.
  iosSimulatorStatus: (force?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_IOS_SIMULATOR_STATUS, force) as Promise<IosSimulatorStatus>,
  iosSimulatorRuntimes: () =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_IOS_SIMULATOR_RUNTIMES) as Promise<IosSimulatorRuntimeOption[]>,
  iosSimulatorCreate: (request: IosSimulatorCreateRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_IOS_SIMULATOR_CREATE, request) as Promise<IosSimulatorDevice>,
  iosSimulatorChrome: (udid: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_IOS_SIMULATOR_CHROME, udid) as Promise<IosSimulatorChrome | null>,

  deviceList: () =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_LIST) as Promise<DeviceDescriptor[]>,
  deviceState: (deviceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_STATE, deviceId) as Promise<DeviceState>,
  deviceSetupOptions: () =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_SETUP_OPTIONS) as Promise<DeviceSetupOption[]>,
  deviceSetupOpen: (kind: DeviceSetupKind) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_SETUP_OPEN, kind) as Promise<boolean>,
  deviceBind: (sessionId: string, deviceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_BIND, sessionId, deviceId) as Promise<DeviceState>,
  deviceBoot: (sessionId: string, deviceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_BOOT, sessionId, deviceId) as Promise<DeviceState>,
  deviceDetach: (deviceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_DETACH, deviceId) as Promise<DeviceState>,
  deviceShutdown: (deviceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_SHUTDOWN, deviceId) as Promise<DeviceState>,
  deviceRelease: (deviceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_RELEASE, deviceId) as Promise<void>,
  deviceScreenshot: (deviceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_SCREENSHOT, deviceId) as Promise<DeviceCapture>,
  deviceRecordStart: (deviceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_RECORD_START, deviceId) as Promise<DeviceCapture>,
  deviceRecordStop: (deviceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_RECORD_STOP, deviceId) as Promise<DeviceCapture | null>,
  deviceInput: (deviceId: string, input: DeviceInput) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_INPUT, deviceId, input) as Promise<DeviceInputResult>,
  deviceEnvironment: (deviceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_ENVIRONMENT, deviceId) as Promise<DeviceEnvironmentState>,
  deviceConfigure: (deviceId: string, action: DeviceEnvironmentAction) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEVICE_CONFIGURE, deviceId, action) as Promise<DeviceEnvironmentResult>,
  onDeviceEnvironmentChanged: (deviceId: string, callback: () => void) => {
    const handler = (_event: Electron.IpcRendererEvent, changedId: string): void => {
      if (changedId === deviceId) callback()
    }
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_DEVICE_ENVIRONMENT_CHANGED, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_DEVICE_ENVIRONMENT_CHANGED, handler)
  },
  openDeviceStream: (deviceId: string, options?: DeviceStreamOptions) =>
    deviceStreamPorts.open(deviceId, options),
  closeDeviceStream: (deviceId: string) => {
    deviceStreamPorts.close(deviceId)
  },
  onDeviceFrame: (deviceId: string, callback: (frame: DeviceFrame) => void) => {
    const listeners = deviceFrameListeners.get(deviceId) ?? new Set()
    deviceFrameListeners.set(deviceId, listeners)
    listeners.add(callback)
    return () => {
      listeners.delete(callback)
      if (listeners.size === 0) deviceFrameListeners.delete(deviceId)
    }
  },
  onDeviceState: (
    deviceId: string,
    callback: (state: DeviceState) => void,
  ) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DeviceState): void => {
      if (state.deviceId === deviceId) callback(state)
    }
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_DEVICE_STATE, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_DEVICE_STATE, handler)
    }
  },
  /**
   * Every device's state, unfiltered.
   *
   * For the one reader that does not know which device it is waiting for: the
   * handover watches for ANY device becoming this session's, which is precisely the
   * moment before there is an id to subscribe to.
   */
  onAnyDeviceState: (callback: (state: DeviceState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DeviceState): void => {
      callback(state)
    }
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_DEVICE_STATE, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_DEVICE_STATE, handler)
    }
  },
  onDeviceViewfinderClaim: (callback: (claim: DeviceViewfinderClaim) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, claim: DeviceViewfinderClaim): void => {
      callback(claim)
    }
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_DEVICE_VIEWFINDER_CLAIM, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_DEVICE_VIEWFINDER_CLAIM, handler)
    }
  },
  onDeviceRotateGesture: (callback: (rotation: number) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, rotation: number): void => {
      callback(rotation)
    }
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_DEVICE_ROTATE_GESTURE, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_DEVICE_ROTATE_GESTURE, handler)
    }
  },
  workspaceListDir: (
    project: { environmentId: string; projectId: string },
    relativePath: string,
  ) => ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_WORKSPACE_LIST_DIR, project, relativePath),
  workspaceReadFile: (
    project: { environmentId: string; projectId: string },
    relativePath: string,
  ) => ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_WORKSPACE_READ_FILE, project, relativePath),
  workspaceTailWatchStart: (
    project: { environmentId: string; projectId: string },
    relativePath: string,
    offset?: number,
    absolutePath?: string,
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_WORKSPACE_TAIL_WATCH_START,
      project,
      relativePath,
      offset,
      absolutePath,
    ),
  workspaceTailWatchPoll: (
    watchId: string,
    project?: { environmentId: string; projectId: string },
  ) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_WORKSPACE_TAIL_WATCH_POLL, watchId, project),
  workspaceTailWatchStop: (
    watchId: string,
    project: { environmentId: string; projectId: string },
  ) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_WORKSPACE_TAIL_WATCH_STOP, watchId, project),
  pairRemote: (input: PairRemoteInput) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PAIR_REMOTE, input),
  connectWithFailover: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_CONNECT_FAILOVER, connectionId),
  startNodePairing: () =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_NODE_PAIRING_START),
  cancelNodePairing: () =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_NODE_PAIRING_CANCEL),
  onNodePairingEvent: (callback: (event: NodePairingEvent) => void) => {
    const handler = (_e: unknown, event: NodePairingEvent): void => callback(event)
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_NODE_PAIRING_EVENT, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_NODE_PAIRING_EVENT, handler)
  },
  devPairNodeCode: (code: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DEV_PAIR_NODE_CODE, code),
  /** Dev-only: status of local remote-node lab (`bun run dev:cli:lab`). */
  localLabStatus: () =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_LOCAL_LAB_STATUS) as Promise<{
      available: boolean
      baseUrl: string
      label: string
      nodeHome: string
      reachable: boolean
      environmentId?: string
      nodePublicKeyFingerprint?: string
      error?: string
      startHint: string
    }>,
  /** Dev-only: one-click pair/connect to local lab. */
  pairLocalLab: () =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PAIR_LOCAL_LAB) as Promise<{
      connectionId: string
      alreadyPaired: boolean
      persisted: boolean
      baseUrl: string
      label: string
    }>,

  // Environment management (Settings → Environments)
  sessionSource: (projectPath: string) => ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_SESSION_SOURCE, projectPath),
  sessionLinkMetadata: (refs: import('@superone/shared/environment/refs').SessionRef[]) => ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_SESSION_LINK_METADATA, refs),
  sessionLinkTarget: (ref: import('@superone/shared/environment/refs').SessionRef) => ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_SESSION_LINK_TARGET, ref),
  listItems: () => ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_LIST_ITEMS),
  addOverSsh: (input: {
    destination: string
    remoteExec?: string
    /** Default registry (`@super-one/cli`); `upload` for local dist / debug. */
    packageVersion?: string
    remotePort?: number
    remoteNodeHome?: string
    sshPort?: number
    identityFile?: string
    label?: string
  }) => ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_ADD_OVER_SSH, input),
  /** Install this desktop's CLI version on a paired node, restart it, reconnect. */
  upgradeNode: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_UPGRADE_NODE, connectionId) as Promise<{
      version: string
      warnings: string[]
    }>,
  listSshConfigHosts: () =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_LIST_SSH_CONFIG_HOSTS) as Promise<
      Array<{
        alias: string
        hostName?: string
        user?: string
        port?: number
        identityFile?: string
        display: string
      }>
    >,
  listProjects: (connectionId: string, options?: { refresh?: boolean }) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_LIST_PROJECTS,
      connectionId,
      options,
    ) as Promise<ProjectSnapshot[]>,
  openProject: (
    connectionId: string,
    projectPath: string,
    opts?: { createIfMissing?: boolean },
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_OPEN_PROJECT,
      connectionId,
      projectPath,
      opts,
    ) as Promise<ProjectSnapshot>,
  removeProject: (connectionId: string, input: { projectId?: string; path?: string }) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_REMOVE_PROJECT,
      connectionId,
      input,
    ) as Promise<{ projectId?: string; path: string; name?: string; lastActiveAt?: number }>,
  /** Edit Project: rename and/or replace the project's workspace folders. */
  updateProject: (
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
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_UPDATE_PROJECT,
      connectionId,
      input,
    ) as Promise<ProjectSnapshot>,
  /** Drafts live in the environment that owns the project — never mirrored. */
  onDraftOpenRequested: (callback: (draftId: string) => Promise<void>) => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: string, draftId: string) => {
      void Promise.resolve().then(() => callback(draftId)).then(
        () => ipcRenderer.send(AgentIpcChannels.ENVIRONMENT_DRAFT_OPEN_READY, requestId),
        (error) => ipcRenderer.send(AgentIpcChannels.ENVIRONMENT_DRAFT_OPEN_READY, requestId, error instanceof Error ? error.message : String(error)),
      )
    }
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_PREPARE_DRAFT_OPEN, listener)
    return () => { ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_PREPARE_DRAFT_OPEN, listener) }
  },
  disconnectDraft: (connectionId: string, draftId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DISCONNECT_DRAFT, connectionId, draftId) as Promise<void>,
  listDrafts: (connectionId: string, projectPath?: string) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_LIST_DRAFTS,
      connectionId,
      projectPath,
    ) as Promise<DraftListEntry[]>,
  listFailedRemoteSends: () => ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_LIST_FAILED_REMOTE_SENDS),
  saveFailedRemoteSend: (record: import('@superone/shared/send-failure').FailedRemoteSend) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_SAVE_FAILED_REMOTE_SEND, record),
  resolveFailedRemoteSend: (projectPath: string, messageId: string, draft?: DraftUpsertRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_RESOLVE_FAILED_REMOTE_SEND, projectPath, messageId, draft),
  onFailedRemoteSendResolved: (callback: (path: string, id: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, path: string, id: string) => callback(path, id)
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_FAILED_REMOTE_SEND_RESOLVED, listener)
    return () => { ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_FAILED_REMOTE_SEND_RESOLVED, listener) }
  },
  openDraft: (connectionId: string, draftId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_OPEN_DRAFT, connectionId, draftId) as Promise<import('@superone/shared/environment').DraftOpenResult>,
  closeDraft: (connectionId: string, draftId: string, leaseId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_CLOSE_DRAFT, connectionId, draftId, leaseId) as Promise<void>,
  upsertDraft: (connectionId: string, draft: DraftUpsertRequest & { leaseId?: string }) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_UPSERT_DRAFT,
      connectionId,
      draft,
    ) as Promise<DraftListEntry>,
  deleteDraft: (connectionId: string, draftId: string, leaseId?: string) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_DELETE_DRAFT,
      connectionId,
      draftId,
      leaseId,
    ) as Promise<void>,
  listSessions: (
    connectionId: string,
    projectId: string,
    options: { limit: number; offset: number; includeSettled?: boolean; rootsOnly?: boolean; parentSessionId?: string },
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_LIST_SESSIONS,
      connectionId,
      projectId,
      options,
    ) as Promise<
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
      }>
    >,
  listPinnedSessions: (connectionId: string) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_LIST_PINNED_SESSIONS,
      connectionId,
    ) as Promise<PinnedSessionEntry[]>,
  listSettledSessions: (
    connectionId: string,
    options?: { projectPath?: string; limit?: number; offset?: number },
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_LIST_SETTLED_SESSIONS,
      connectionId,
      options,
    ) as Promise<SettledSessionPage>,
  searchSessionsByTitle: (
    connectionId: string,
    query: string,
    limit?: number,
    projectPaths?: string[],
    options?: SessionTitleSearchOptions,
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_SEARCH_SESSIONS,
      connectionId,
      query,
      limit,
      projectPaths,
      options,
    ) as Promise<PinnedSessionEntry[]>,
  searchSessionContent: (
    connectionId: string,
    query: string,
    limit?: number,
    projectPaths?: string[],
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_SEARCH_SESSION_CONTENT,
      connectionId,
      query,
      limit,
      projectPaths,
    ) as Promise<import('@superone/shared/agent-types').SessionContentSearchHit[]>,
  createSession: (
    connectionId: string,
    input: SessionCreateRequest,
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_CREATE_SESSION,
      connectionId,
      input,
    ) as Promise<{
      sessionId: string
      title: string
      lastActiveAt: string
      provider?: string
      messageCount: number
    }>,
  getSession: (connectionId: string, sessionId: string, options?: { includeTranscript?: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_GET_SESSION, connectionId, sessionId, options),
  /** Node AI provider store (credentials masked). */
  listRemoteCredentials: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_LIST_CREDENTIALS, connectionId),
  listRemoteClaudeAccounts: (connectionId: string, force?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_CLAUDE_LIST_ACCOUNTS, connectionId, force),
  setRemoteDefaultClaudeAccount: (connectionId: string, credentialDir: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_CLAUDE_SET_DEFAULT_ACCOUNT, connectionId, credentialDir),
  createRemoteCredential: (connectionId: string, input: Record<string, unknown>) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_CREATE_CREDENTIAL, connectionId, input),
  updateRemoteCredential: (connectionId: string, input: Record<string, unknown>) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_UPDATE_CREDENTIAL, connectionId, input),
  deleteRemoteCredential: (connectionId: string, id: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_DELETE_CREDENTIAL, connectionId, id),
  listRemoteBindings: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_LIST_BINDINGS, connectionId),
  setRemoteBinding: (connectionId: string, binding: Record<string, unknown>) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_SET_BINDING, connectionId, binding),
  clearRemoteBinding: (connectionId: string, consumer: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_CLEAR_BINDING, connectionId, consumer),
  listRemoteCustomPlatforms: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_LIST_CUSTOM_PLATFORMS, connectionId),
  upsertRemoteCustomPlatform: (connectionId: string, def: Record<string, unknown>) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_UPSERT_CUSTOM_PLATFORM, connectionId, def),
  deleteRemoteCustomPlatform: (connectionId: string, id: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_DELETE_CUSTOM_PLATFORM, connectionId, id),
  /** Main decrypts local secrets and imports onto the node. */
  pushLocalProvidersToRemote: (connectionId: string, opts?: { replaceAll?: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_PUSH_LOCAL, connectionId, opts) as Promise<{
      credentials: number
      bindings: number
    }>,
  pullRemoteProvidersToLocal: (connectionId: string, opts?: { replaceAll?: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PROVIDER_PULL_REMOTE, connectionId, opts) as Promise<{
      credentials: number
      bindings: number
    }>,
  getRemoteAgentSettings: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_AGENT_SETTINGS_GET, connectionId),
  patchRemoteAgentSettings: (connectionId: string, patch: unknown) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_AGENT_SETTINGS_PATCH, connectionId, patch),
  probeRemoteSandbox: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_SANDBOX_PROBE, connectionId),
  listRemoteModels: (
    connectionId: string,
    harness: string,
    apiProviderId?: string | null,
    force?: boolean,
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_PROVIDER_LIST_MODELS,
      connectionId,
      harness,
      apiProviderId ?? null,
      force === true,
    ),
  sendSessionMessage: (
    connectionId: string,
    input: SessionSendRequest,
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_SEND_SESSION_MESSAGE,
      connectionId,
      input,
    ),
  readToolChunk: (connectionId: string, input: import('@superone/shared/transcript-window/tool-body').ToolChunkRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_READ_TOOL_CHUNK, connectionId, input),
  loadTranscriptFold: (connectionId: string, input: { sessionId: string; messageId: string; fold: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_LOAD_TRANSCRIPT_FOLD, connectionId, input),
  openRemoteSession: (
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
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_OPEN_REMOTE_SESSION,
      connectionId,
      input,
    ),
  subscribeDetail: (target: { environmentId: string; sessionId: string; detailRef: string }, subscriptionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_SUBSCRIBE_DETAIL, target, subscriptionId),
  unsubscribeDetail: (target: { environmentId: string; sessionId: string; detailRef: string }, subscriptionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_UNSUBSCRIBE_DETAIL, target, subscriptionId),
  patchSessionSettings: (connectionId: string, sessionId: string, patch: SessionSettingsPatch) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_PATCH_SESSION_SETTINGS, connectionId, sessionId, patch),
  callSession: (connectionId: string, sessionId: string, method: string, input: unknown) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_CALL_SESSION, connectionId, sessionId, method, input),
  interruptSession: (connectionId: string, sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_INTERRUPT_SESSION, connectionId, sessionId),
  reclaimSessionControl: (connectionId: string, sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_RECLAIM_SESSION_CONTROL, connectionId, sessionId),
  modUi: (connectionId: string, sessionId: string, op: string, request: unknown) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_MOD_UI, connectionId, sessionId, op, request),
  renameSession: (connectionId: string, sessionId: string, title: string) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_RENAME_SESSION,
      connectionId,
      sessionId,
      title,
    ),
  removeSession: (connectionId: string, sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_REMOVE_SESSION, connectionId, sessionId),
  setSessionRead: (connectionId: string, sessionId: string, read: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_SET_SESSION_READ, connectionId, sessionId, read),
  setSessionUiFlags: (
    connectionId: string,
    sessionId: string,
    flags: { isPinned?: boolean; isHidden?: boolean; isSettled?: boolean },
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_SET_SESSION_UI_FLAGS,
      connectionId,
      sessionId,
      flags,
    ),
  forkSession: (
    connectionId: string,
    input: SessionForkRequestInput,
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_FORK_SESSION,
      connectionId,
      input,
    ) as Promise<{ ok: true; sessionId: string; worktreePath?: string } | { ok: false; error: string }>,
  respondSessionPermission: (
    connectionId: string,
    input: SessionPermissionAnswer,
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_RESPOND_SESSION_PERMISSION,
      connectionId,
      input,
    ),
  respondSessionQuestion: (
    connectionId: string,
    input: SessionQuestionAnswer,
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_RESPOND_SESSION_QUESTION,
      connectionId,
      input,
    ),
  respondSessionPlan: (
    connectionId: string,
    input: SessionPlanAnswer,
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_RESPOND_SESSION_PLAN,
      connectionId,
      input,
    ),
  resumeRemoteSessionEvents: (
    connectionId: string,
    input: {
      sessionId: string
      projectPath?: string
      providerId?: string
    },
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_RESUME_REMOTE_SESSION_EVENTS,
      connectionId,
      input,
    ),
  browsePath: (connectionId: string, absolutePath: string) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_BROWSE_PATH,
      connectionId,
      absolutePath,
    ) as Promise<{
      path: string
      entries: Array<{ name: string; path: string; type: 'directory' }>
    }>,
  inspectCloneDestination: (
    connectionId: string,
    input: { remoteUrl: string; parentPath: string; directoryName?: string },
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_INSPECT_CLONE_DESTINATION,
      connectionId,
      input,
    ) as Promise<'available' | 'same-origin' | 'same-origin-registered' | 'same-origin-unregistered' | 'conflict'>,
  cloneRepository: (
    connectionId: string,
    input: {
      remoteUrl: string
      parentPath: string
      directoryName?: string
      shallow?: boolean
      ifExists?: 'reuse-or-rename' | 'reuse'
      cloneId?: string
    },
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_CLONE_REPOSITORY,
      connectionId,
      input,
    ) as Promise<{ projectId: string; path: string; name: string; lastActiveAt?: number; reused?: boolean }>,
  connect: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_CONNECT, connectionId),
  disconnect: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_DISCONNECT, connectionId),
  forget: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_FORGET, connectionId),
  rename: (connectionId: string, label: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_RENAME, connectionId, label),
  reorder: (connectionIds: string[]) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_REORDER, connectionIds) as Promise<void>,
  memory: (connectionId: string, options?: { gpu?: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_MEMORY, connectionId, options) as Promise<EnvironmentUsageSample>,
  retryNow: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_RETRY_NOW, connectionId) as Promise<
      'started' | 'already_connected' | 'blocked' | 'disposed'
    >,
  repairPairing: (input: RepairPairingInput) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_REPAIR_PAIRING, input),
  /** Re-pair over the stored SSH endpoint; the desktop mints the token itself. */
  repairPairingOverSsh: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_REPAIR_PAIRING_SSH, connectionId),

  /**
   * Node harness.resources aggregate (models + skills/commands/agents/prompts).
   * Prefer this over desktop CONNECT_* caches for remote projects.
   */
  getRemoteHarnessResources: (
    connectionId: string,
    input: {
      projectId: string
      harnessId?: string
      apiProviderId?: string | null
      force?: boolean
    },
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_HARNESS_RESOURCES,
      connectionId,
      input,
    ),

  /** Subscription usage of the node's own logins (`environment.usage`). */
  getUsage: (connectionId: string, force?: boolean) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_USAGE,
      connectionId,
      force,
    ) as Promise<EnvironmentUsageReport>,

  /** The node's Settings → Usage rows (`environment.usageStats`). */
  getUsageStats: (connectionId: string, range: UsageCountsQueryRange) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_USAGE_STATS,
      connectionId,
      range,
    ) as Promise<UsageStatsResult>,

  listRemoteCollabProfiles: (connectionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_COLLAB_LIST_PROFILES, connectionId),
  listAgentMentionEnvironments: (connectionId: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_AGENT_MENTION_ENVIRONMENTS, connectionId),

  remoteAgentProfiles: (environmentId: string, force?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.ENVIRONMENT_REMOTE_AGENT_PROFILES, environmentId, force === true),

  /** Node session_providers CRUD (multi-profile). */
  listRemoteSessionProviders: (connectionId: string, harnessId?: string) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_SESSION_PROVIDERS_LIST,
      connectionId,
      harnessId,
    ),
  getRemoteSessionProvider: (connectionId: string, id: string) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_SESSION_PROVIDERS_GET,
      connectionId,
      id,
    ),
  getRemoteSessionProviderBase: (connectionId: string, harnessId: string) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_SESSION_PROVIDERS_GET_BASE,
      connectionId,
      harnessId,
    ),
  createRemoteSessionProvider: (
    connectionId: string,
    input: { harnessId: string; name: string; config?: unknown; id?: string },
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_SESSION_PROVIDERS_CREATE,
      connectionId,
      input,
    ),
  updateRemoteSessionProvider: (
    connectionId: string,
    id: string,
    patch: { name?: string; config?: unknown },
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_SESSION_PROVIDERS_UPDATE,
      connectionId,
      id,
      patch,
    ),
  deleteRemoteSessionProvider: (connectionId: string, id: string) =>
    ipcRenderer.invoke(
      AgentIpcChannels.ENVIRONMENT_SESSION_PROVIDERS_DELETE,
      connectionId,
      id,
    ),

  onStatusEvent: (callback: (snapshot: unknown) => void) => {
    const handler = (_e: unknown, snapshot: unknown): void => callback(snapshot)
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_STATUS_EVENT, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_STATUS_EVENT, handler)
  },
  onSessionResync: (callback: (target: unknown) => void) => {
    const handler = (_e: unknown, target: unknown): void => callback(target)
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_SESSION_RESYNC_EVENT, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_SESSION_RESYNC_EVENT, handler)
  },
  onProjectsChanged: (callback: (connectionId: string) => void) => {
    const handler = (_e: unknown, connectionId: string): void => callback(connectionId)
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_PROJECTS_CHANGED_EVENT, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_PROJECTS_CHANGED_EVENT, handler)
  },
  onCloneProgress: (callback: (event: { cloneId?: string; percent: number }) => void) => {
    const handler = (_e: unknown, payload: number | { cloneId?: string; percent: number }): void => {
      if (typeof payload === 'number') {
        callback({ percent: payload })
      } else {
        callback(payload)
      }
    }
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_CLONE_PROGRESS, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_CLONE_PROGRESS, handler)
  },
  onInstallProgress: (callback: (progress: unknown) => void) => {
    const handler = (_e: unknown, progress: unknown): void => callback(progress)
    ipcRenderer.on(AgentIpcChannels.ENVIRONMENT_INSTALL_PROGRESS, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.ENVIRONMENT_INSTALL_PROGRESS, handler)
  },
}

const terminalAPI = {
  create: (opts: { projectPath: string; sessionId?: string; cwd?: string; title?: string; cols?: number; rows?: number; openedInActivity?: boolean; bashScript?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.TERMINAL_CREATE, opts) as Promise<TerminalListItem>,

  /** Every tab here and on the followed nodes; a remote project's key reads that node's tabs. */
  list: (projectPath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.TERMINAL_LIST, projectPath) as Promise<TerminalListItem[]>,

  snapshot: (terminalId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.TERMINAL_SNAPSHOT, terminalId) as Promise<TerminalSnapshot | null>,

  write: (terminalId: string, data: string, input: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.TERMINAL_WRITE, terminalId, data, input) as Promise<void>,

  resize: (terminalId: string, cols: number, rows: number) =>
    ipcRenderer.invoke(AgentIpcChannels.TERMINAL_RESIZE, terminalId, cols, rows) as Promise<void>,

  kill: (terminalId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.TERMINAL_KILL, terminalId) as Promise<void>,

  claim: (terminalId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.TERMINAL_CLAIM, terminalId) as Promise<void>,

  listCommandRules: () =>
    ipcRenderer.invoke(AgentIpcChannels.TERMINAL_COMMAND_RULES_LIST) as Promise<TerminalCommandRule[]>,

  removeCommandRule: (projectKey: string, pattern: string) =>
    ipcRenderer.invoke(AgentIpcChannels.TERMINAL_COMMAND_RULE_REMOVE, projectKey, pattern) as Promise<boolean>,

  onTerminalEvent: (callback: (event: TerminalEvent) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, event: TerminalEvent): void => {
      callback(event)
    }
    ipcRenderer.on(AgentIpcChannels.TERMINAL_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.TERMINAL_EVENT, handler)
    }
  },
}


const appAPI = {
  collaborationMailbox,
  connectClaude: (force?: boolean, apiProviderId?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.CONNECT_CLAUDE, force, apiProviderId),

  connectCodex: (force?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.CONNECT_CODEX, force === true),

  connectOpenCode: (force?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.CONNECT_OPENCODE, force),

  connectCursor: (force?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.CONNECT_CURSOR, force),

  connectDeepseek: (force?: boolean, apiProviderId?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.CONNECT_DEEPSEEK, force, apiProviderId),

  readDeepseekTrajectory: (sessionId: string, cursor?: number) =>
    ipcRenderer.invoke(AgentIpcChannels.DEEPSEEK_TRAJECTORY, sessionId, cursor),

  readDeepseekTrajectoryPage: (sessionId: string, before: number, count: number) =>
    ipcRenderer.invoke(AgentIpcChannels.DEEPSEEK_TRAJECTORY_PAGE, sessionId, before, count),

  readDeepseekTrajectoryPayload: (sessionId: string, ref: unknown) =>
    ipcRenderer.invoke(AgentIpcChannels.DEEPSEEK_TRAJECTORY_PAYLOAD, sessionId, ref),

  watchDeepseekTrajectory: (sessionId: string, watching: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.DEEPSEEK_TRAJECTORY_WATCH, sessionId, watching),

  onDeepseekTrajectoryChanged: (callback: (sessionId: string) => void) => {
    const handler = (_event: unknown, sessionId: string) => callback(sessionId)
    ipcRenderer.on(AgentIpcChannels.DEEPSEEK_TRAJECTORY_CHANGED, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.DEEPSEEK_TRAJECTORY_CHANGED, handler)
  },

  readSwarmBoard: (sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SWARM_BOARD_READ, sessionId),

  watchSwarmBoard: (sessionId: string, watching: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.SWARM_BOARD_WATCH, sessionId, watching),

  onSwarmBoardChanged: (callback: (sessionId: string) => void) => {
    const handler = (_event: unknown, sessionId: string) => callback(sessionId)
    ipcRenderer.on(AgentIpcChannels.SWARM_BOARD_CHANGED, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.SWARM_BOARD_CHANGED, handler)
  },

  listDeepseekPresets: (sessionId?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.DEEPSEEK_PRESETS, sessionId),

  setCursorApiKey: (apiKey: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SET_CURSOR_API_KEY, apiKey),

  getCursorAuthStatus: () =>
    ipcRenderer.invoke(AgentIpcChannels.GET_CURSOR_AUTH_STATUS) as Promise<{
      configured: boolean
      apiKeyName: string | null
      userEmail: string | null
    }>,

  updateCursorBaseConfig: (patch: Record<string, unknown>) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_UPDATE_BASE_CONFIG, patch),

  getCursorBaseConfig: () =>
    ipcRenderer.invoke(AgentIpcChannels.GET_CURSOR_BASE_CONFIG),

  cursorListAgents: (opts?: { runtime?: 'local' | 'cloud'; cwd?: string; limit?: number; cursor?: string; includeArchived?: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_LIST_AGENTS, opts),

  cursorListRuns: (agentId: string, opts?: { runtime?: 'local' | 'cloud'; cwd?: string; limit?: number; cursor?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_LIST_RUNS, agentId, opts),

  cursorArchiveAgent: (agentId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_ARCHIVE_AGENT, agentId),

  cursorUnarchiveAgent: (agentId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_UNARCHIVE_AGENT, agentId),

  cursorDeleteAgent: (agentId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_DELETE_AGENT, agentId),

  cursorListArtifacts: (agentId: string, opts?: { cwd?: string; model?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_LIST_ARTIFACTS, agentId, opts),

  cursorDownloadArtifact: (agentId: string, path: string, opts?: { cwd?: string; model?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_DOWNLOAD_ARTIFACT, agentId, path, opts),

  cursorListRepositories: () =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_LIST_REPOSITORIES),
  cursorGetAgent: (agentId: string, opts?: { cwd?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_GET_AGENT, agentId, opts),
  cursorListMessages: (agentId: string, opts?: { cwd?: string; limit?: number; offset?: number }) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_LIST_MESSAGES, agentId, opts),
  cursorGetRun: (runId: string, opts?: { agentId?: string; cwd?: string; runtime?: 'local' | 'cloud' }) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_GET_RUN, runId, opts),
  cursorCancelRun: (runId: string, opts?: { agentId?: string; cwd?: string; runtime?: 'local' | 'cloud' }) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_CANCEL_RUN, runId, opts),


  cursorSdkLogin: () =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_SDK_LOGIN) as Promise<{
      ok: true
      email: string | null
      apiKeyExpiresAtMs: number
    }>,

  cursorSdkLogout: () =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_SDK_LOGOUT) as Promise<{ ok: true }>,

  cursorSdkAuthStatus: () =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_SDK_AUTH_STATUS) as Promise<
      | { status: 'logged-out' }
      | { status: 'logged-in'; backendUrl: string; email?: string; apiKeyExpiresAtMs?: number }
    >,

  cursorGetUsage: (agentId: string, opts?: { runId?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_GET_USAGE, agentId, opts),

  cursorListSlashItems: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CURSOR_LIST_SLASH_ITEMS, projectPath),

  getStartupData: () =>
    ipcRenderer.invoke(AgentIpcChannels.GET_STARTUP_DATA),

  getAppMetrics: () =>
    ipcRenderer.invoke(AgentIpcChannels.GET_APP_METRICS) as Promise<import('@superone/shared/agent-types').AppMetricsSnapshot>,

  probeSandbox: () =>
    ipcRenderer.invoke(AgentIpcChannels.SANDBOX_PROBE) as Promise<import('@superone/shared/agent-types').SandboxProbeResult>,

  selectFolder: (defaultPath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SELECT_FOLDER, defaultPath),

  getRecentFolders: () =>
    ipcRenderer.invoke(AgentIpcChannels.GET_RECENT_FOLDERS),

  getMediaServerPort: () =>
    ipcRenderer.invoke(AgentIpcChannels.MEDIA_SERVER_PORT) as Promise<number>,

  grantPreviewMedia: (filePath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GRANT_PREVIEW_MEDIA, filePath) as Promise<boolean>,

  addRecentFolder: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.ADD_RECENT_FOLDER, folderPath),

  removeRecentFolder: (folderPath: string, options?: { deleteData?: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.REMOVE_RECENT_FOLDER, folderPath, options),

  getProjectId: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GET_PROJECT_ID, folderPath) as Promise<string | null>,

  openFolder: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.OPEN_FOLDER, folderPath),

  openTmpFolder: () =>
    ipcRenderer.invoke(AgentIpcChannels.OPEN_TMP_FOLDER) as Promise<string>,

  closeProject: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CLOSE_PROJECT, folderPath),

  checkClaude: () =>
    ipcRenderer.invoke(AgentIpcChannels.SETUP_CHECK_CLAUDE),

  installClaude: () =>
    ipcRenderer.invoke(AgentIpcChannels.SETUP_INSTALL_CLAUDE),

  // Local harness installation catalog (Settings → Harnesses)
  listHarnesses: () => ipcRenderer.invoke(AgentIpcChannels.HARNESS_LIST),
  enableHarness: (input: {
    harnessId: string
    artifactPath?: string
    command?: string
    serverUrl?: string
    args?: string[]
    forcePin?: boolean
  }) => ipcRenderer.invoke(AgentIpcChannels.HARNESS_ENABLE, input),
  disableHarness: (harnessId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.HARNESS_DISABLE, harnessId),
  probeHarness: (harnessId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.HARNESS_PROBE, harnessId),
  ensureHarness: (harnessId: 'claude' | 'codex') =>
    ipcRenderer.invoke(AgentIpcChannels.HARNESS_ENSURE, harnessId),
  installHarnessCli: (harnessId: ExternalCliHarnessId) =>
    ipcRenderer.invoke(AgentIpcChannels.HARNESS_INSTALL_CLI, harnessId) as Promise<ExternalCliInstallResult>,
  checkHarnessCliUpdates: (opts?: ExternalCliUpdateCheckOptions) =>
    ipcRenderer.invoke(AgentIpcChannels.HARNESS_CHECK_CLI_UPDATES, opts) as Promise<
      Partial<Record<ExternalCliHarnessId, ExternalCliUpdateInfo>>
    >,
  onHarnessCliInstallEvent: (callback: (event: ExternalCliInstallEvent) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: ExternalCliInstallEvent): void => {
      callback(event)
    }
    ipcRenderer.on(AgentIpcChannels.HARNESS_CLI_INSTALL_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.HARNESS_CLI_INSTALL_EVENT, handler)
    }
  },
  scanHarnessClis: () =>
    ipcRenderer.invoke(AgentIpcChannels.HARNESS_SCAN_CLI) as Promise<{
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
    }>,
  alignEnabledHarnesses: () =>
    ipcRenderer.invoke(AgentIpcChannels.HARNESS_ALIGN_ENABLED) as Promise<{
      aligned: Array<{ id: 'claude' | 'codex'; runtimeVersion?: string }>
      failed: Array<{ id: 'claude' | 'codex'; error: string }>
    }>,
  needsHarnessAlign: () =>
    ipcRenderer.invoke(AgentIpcChannels.HARNESS_NEEDS_ALIGN) as Promise<boolean>,
  onHarnessInstallProgress: (
    callback: (event: {
      harnessId: string
      received: number
      total: number
      phase: 'download' | 'done' | 'error'
      message?: string
    }) => void,
  ) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      event: {
        harnessId: string
        received: number
        total: number
        phase: 'download' | 'done' | 'error'
        message?: string
      },
    ): void => {
      callback(event)
    }
    ipcRenderer.on(AgentIpcChannels.HARNESS_INSTALL_PROGRESS, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.HARNESS_INSTALL_PROGRESS, handler)
    }
  },

  codexListModels: (projectPath: string, apiProviderId?: string | null, force?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_LIST_MODELS, projectPath, apiProviderId ?? null, force ?? false),

  codexGetAuthStatus: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_GET_AUTH_STATUS, projectPath),

  codexListAccounts: (projectPath: string, force?: boolean) => ipcRenderer.invoke(CodexAccountIpcChannels.LIST, projectPath, force),

  codexSetDefaultAccount: (projectPath: string, accountId: string) => ipcRenderer.invoke(CodexAccountIpcChannels.SET_DEFAULT, projectPath, accountId),
  codexRemoveAccount: (projectPath: string, apiProviderId: string) => ipcRenderer.invoke(CodexAccountIpcChannels.REMOVE, projectPath, apiProviderId),

  codexGetAccountStatus: (projectPath: string, apiProviderId?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_GET_ACCOUNT_STATUS, projectPath, apiProviderId),

  codexStartAccountLogin: (projectPath: string, accountId?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_ACCOUNT_LOGIN_START, projectPath, accountId),

  codexCancelAccountLogin: (projectPath: string, loginId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_ACCOUNT_LOGIN_CANCEL, projectPath, loginId),

  codexLogoutAccount: (projectPath: string, apiProviderId?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_ACCOUNT_LOGOUT, projectPath, apiProviderId),

  codexGetRateLimits: (projectPath: string, apiProviderId?: string | null, force = false, preferCached = false) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_GET_RATE_LIMITS, projectPath, apiProviderId, force, preferCached),

  codexReadVoiceSettings: (projectPath: string | null, language: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_READ_VOICE_SETTINGS, projectPath, language) as Promise<CodexVoiceSettings>,
  codexWriteVoiceSettings: (projectPath: string | null, voice: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_WRITE_VOICE_SETTINGS, projectPath, voice) as Promise<void>,

  codexGetAccountUsage: (projectPath: string, apiProviderId?: string | null, threadId?: string | null, force = false, preferCached = false) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_GET_ACCOUNT_USAGE, projectPath, apiProviderId, threadId, force, preferCached),

  codexGetServerDiagnostics: (projectPath: string, apiProviderId?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_GET_SERVER_DIAGNOSTICS, projectPath, apiProviderId),

  codexGetConfigRequirements: (projectPath: string, apiProviderId?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_GET_CONFIG_REQUIREMENTS, projectPath, apiProviderId),

  codexConsumeRateLimitReset: (projectPath: string, apiProviderId?: string | null, creditId?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_CONSUME_RATE_LIMIT_RESET, projectPath, apiProviderId, creditId),

  codexMcpServerOauthLogin: (projectPath: string, serverName: string, apiProviderId?: string | null, options?: CodexMcpOauthLoginOptions) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_MCP_OAUTH_LOGIN, projectPath, serverName, apiProviderId, options),

  codexDetectExternalAgentConfig: (projectPath: string, apiProviderId?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_EXTERNAL_AGENT_DETECT, projectPath, apiProviderId),

  codexImportExternalAgentConfig: (projectPath: string, items: CodexExternalAgentItem[], apiProviderId?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_EXTERNAL_AGENT_IMPORT, projectPath, items, apiProviderId),

  claudeGetRateLimits: (force?: boolean, credentialDir?: string | null, preferCached = false) =>
    ipcRenderer.invoke(AgentIpcChannels.CLAUDE_GET_RATE_LIMITS, force, credentialDir, preferCached),

  claudeListAccounts: (force?: boolean) => ipcRenderer.invoke(AgentIpcChannels.CLAUDE_LIST_ACCOUNTS, force),
  claudeSignInAccount: (email?: string | null, dir?: string) => ipcRenderer.invoke(AgentIpcChannels.CLAUDE_SIGN_IN_ACCOUNT, email, dir),
  claudeSetDefaultAccount: (dir: string | null) => ipcRenderer.invoke(AgentIpcChannels.CLAUDE_SET_DEFAULT_ACCOUNT, dir),
  claudeCancelSignIn: () => ipcRenderer.invoke(AgentIpcChannels.CLAUDE_CANCEL_SIGN_IN),
  claudeSignOutAccount: (credentialDir: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CLAUDE_SIGN_OUT_ACCOUNT, credentialDir),
  claudeRemoveAccount: (credentialDir: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CLAUDE_REMOVE_ACCOUNT, credentialDir),

  providerGetRateLimits: (apiProviderId: string, force?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.PROVIDER_GET_RATE_LIMITS, apiProviderId, force),

  acpGetRateLimits: (projectPath: string, agentId: string, force?: boolean, apiProviderId?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.ACP_GET_RATE_LIMITS, projectPath, agentId, force, apiProviderId),

  acpGetSandbox: () => ipcRenderer.invoke(AgentIpcChannels.ACP_GET_SANDBOX),

  codexSetAuth: (
    projectPath: string,
    request: { mode: 'auto' | 'chatgpt' | 'apiKey'; apiKey?: string }
  ) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_SET_AUTH, projectPath, request),

  installUpdate: () =>
    ipcRenderer.invoke(AgentIpcChannels.UPDATER_INSTALL),

  primeNotificationPermission: () =>
    ipcRenderer.invoke(AgentIpcChannels.NOTIFICATION_PRIME),

  checkForUpdates: () =>
    ipcRenderer.invoke(AgentIpcChannels.UPDATER_CHECK),

  downloadUpdate: () =>
    ipcRenderer.invoke(AgentIpcChannels.UPDATER_DOWNLOAD),

  retryUpdateHarness: () =>
    ipcRenderer.invoke(AgentIpcChannels.UPDATER_RETRY_HARNESS),

  simulateUpdate: () =>
    ipcRenderer.invoke(AgentIpcChannels.UPDATER_SIMULATE),

  getUpdateState: () => ipcRenderer.invoke(AgentIpcChannels.UPDATER_GET_STATE),
  // macOS bundle-id bridge: manual install of the new-id build.
  migrationDownload: () => ipcRenderer.invoke(AgentIpcChannels.UPDATER_MIGRATION_DOWNLOAD),
  migrationOpenInstaller: () => ipcRenderer.invoke(AgentIpcChannels.UPDATER_MIGRATION_OPEN_INSTALLER),
  migrationReveal: () => ipcRenderer.invoke(AgentIpcChannels.UPDATER_MIGRATION_REVEAL),

  onUpdateEvent: (callback: (event: unknown) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, event: unknown): void => {
      callback(event)
    }
    ipcRenderer.on(AgentIpcChannels.UPDATER_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.UPDATER_EVENT, handler)
    }
  },

  onSetupEvent: (callback: (event: unknown) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, event: unknown): void => {
      callback(event)
    }
    ipcRenderer.on(AgentIpcChannels.SETUP_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.SETUP_EVENT, handler)
    }
  },

  // Plugins
  listPlugins: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_LIST, projectPath),
  readPlugin: (projectPath: string, key: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_READ, projectPath, key),
  readPluginFile: (projectPath: string, pluginKey: string, relativePath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_READ_FILE, projectPath, pluginKey, relativePath),
  deletePlugin: (projectPath: string, key: string, scope: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_DELETE, projectPath, key, scope),
  setPluginEnabled: (projectPath: string, key: string, scope: string, enabled: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_SET_ENABLED, projectPath, key, scope, enabled),
  reviewPluginMods: (projectPath: string, key: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_REVIEW_MODS, projectPath, key),
  readPluginConfig: (projectPath: string, key: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_READ_CONFIG, projectPath, key),
  savePluginConfig: (projectPath: string, key: string, values: Record<string, unknown>) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_SAVE_CONFIG, projectPath, key, values),
  listMarketplacePlugins: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_LIST_MARKETPLACE, projectPath),
  installPlugin: (projectPath: string, key: string, scope: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_INSTALL, projectPath, key, scope),

  updatePlugins: (projectPath: string, updates: Array<{ key: string; scope: string }>) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_UPDATE, projectPath, updates),

  updateMarketplace: (name: string, projectPath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_UPDATE_MARKETPLACE, name, projectPath),

  getGithubStars: (repoSlug: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_GITHUB_STARS, repoSlug),

  searchGithubRepos: (owner: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_GITHUB_SEARCH_REPOS, owner) as Promise<
      Array<{
        owner: string
        name: string
        fullName: string
        description: string | null
        private: boolean
        stars: number | null
      }>
    >,

  queryGithubRepos: (query: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_GITHUB_QUERY_REPOS, query) as Promise<
      Array<{
        owner: string
        name: string
        fullName: string
        description: string | null
        private: boolean
        stars: number | null
      }>
    >,

  listMyGithubRepos: (page?: number, perPage?: number) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_GITHUB_LIST_MY_REPOS, page, perPage) as Promise<{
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
    }>,

  cacheRemoteImage: (url: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CACHE_IMAGE, url),

  resolveFavicon: (url: string, isDark: boolean, force?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.RESOLVE_FAVICON, url, isDark, force),

  resolveLinkPreview: (url: string) =>
    ipcRenderer.invoke(AgentIpcChannels.RESOLVE_LINK_PREVIEW, url),

  resolveSiteIdentity: (url: string, isDark: boolean, force?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.RESOLVE_SITE_IDENTITY, url, isDark, force),

  cacheFavicon: (pageUrl: string, faviconUrl: string, isDark: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.CACHE_FAVICON, pageUrl, faviconUrl, isDark),

  addMarketplace: (source: string, scope: string, projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_ADD_MARKETPLACE, source, scope, projectPath),
  removeMarketplace: (name: string, scope: string, projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_REMOVE_MARKETPLACE, name, scope, projectPath),
  readMarketplacePlugin: (marketplace: string, name: string, projectPath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_READ_MARKETPLACE, marketplace, name, projectPath),
  readMarketplacePluginFile: (marketplace: string, name: string, relativePath: string, projectPath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PLUGINS_READ_MARKETPLACE_FILE, marketplace, name, relativePath, projectPath),

  // Agents
  listAgents: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.AGENTS_LIST, projectPath),
  readAgentFile: (projectPath: string, name: string) =>
    ipcRenderer.invoke(AgentIpcChannels.AGENTS_READ_FILE, projectPath, name),

  // Skills
  listSkills: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SKILLS_LIST, projectPath),
  listSlashResources: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SLASH_RESOURCES_LIST, projectPath) as Promise<{
      skills: Array<{ name: string; description: string; argumentHint: string; isSkill: boolean }>
      commands: Array<{ name: string; description: string; argumentHint: string; isSkill: boolean }>
    }>,
  readSkill: (projectPath: string, name: string, sourcePath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SKILLS_READ, projectPath, name, sourcePath),
  readSkillFile: (projectPath: string, skillName: string, relativePath: string, sourcePath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SKILLS_READ_FILE, projectPath, skillName, relativePath, sourcePath),
  installSkill: (sourcePath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SKILLS_INSTALL, sourcePath),
  deleteSkill: (projectPath: string, sourcePath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SKILLS_DELETE, projectPath, sourcePath),
  toggleSkill: (name: string, disabled: boolean): Promise<string[]> =>
    ipcRenderer.invoke(AgentIpcChannels.SKILLS_TOGGLE, name, disabled),

  // Codex Skills
  codexListSkills: (projectPath: string, opts?: { forceReload?: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_SKILLS_LIST, projectPath, opts),
  codexReadSkill: (projectPath: string, name: string, sourcePath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_SKILLS_READ, projectPath, name, sourcePath),
  codexReadSkillFile: (projectPath: string, skillName: string, relativePath: string, sourcePath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_SKILLS_READ_FILE, projectPath, skillName, relativePath, sourcePath),
  codexDeleteSkill: (projectPath: string, sourcePath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_SKILLS_DELETE, projectPath, sourcePath),
  codexToggleSkill: (projectPath: string, selector: { name?: string; path?: string }, enabled: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_SKILLS_TOGGLE, projectPath, selector, enabled),

  // Codex Hooks (read-only)
  codexListHooks: (projectPath: string, opts?: { forceReload?: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_HOOKS_LIST, projectPath, opts),
  codexGetMcpStatus: (projectPath: string, serverName?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_MCP_STATUS, projectPath, serverName),


  // Codex Marketplace
  codexMarketplaceAdd: (projectPath: string, request: { source: string; refName?: string; sparsePaths?: string[] }) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_MARKETPLACE_ADD, projectPath, request),
  codexMarketplaceRemove: (projectPath: string, marketplaceName: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_MARKETPLACE_REMOVE, projectPath, marketplaceName),
  codexMarketplaceUpgrade: (projectPath: string, marketplaceName?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_MARKETPLACE_UPGRADE, projectPath, marketplaceName),

  // Codex Plugins
  codexListPlugins: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_LIST, projectPath),
  codexReadPlugin: (projectPath: string, key: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_READ, projectPath, key),
  codexReadPluginFile: (projectPath: string, pluginKey: string, relativePath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_READ_FILE, projectPath, pluginKey, relativePath),
  codexDeletePlugin: (projectPath: string, key: string, scope: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_DELETE, projectPath, key, scope),
  codexListMarketplacePlugins: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_LIST_MARKETPLACE, projectPath),
  codexInstallPlugin: (projectPath: string, key: string, scope: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_INSTALL, projectPath, key, scope),
  codexListPluginDirectory: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_DIRECTORY, projectPath),
  codexListPluginCategory: (projectPath: string, slug: string, pageToken?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_CATEGORY, projectPath, slug, pageToken ?? null),
  codexGetPluginDetail: (projectPath: string, pluginId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_DETAIL, projectPath, pluginId),
  codexSearchPlugins: (projectPath: string, searchTerm: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_SEARCH, projectPath, searchTerm),
  codexListPersonalPlugins: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_PERSONAL, projectPath),
  codexInstallPluginTarget: (projectPath: string, target: { pluginName: string; remoteMarketplaceName?: string; marketplacePath?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_PLUGINS_INSTALL_TARGET, projectPath, target),

  // Codex MCP config
  codexListMcpConfigs: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_MCP_LIST_CONFIG, projectPath),
  codexSaveMcpConfig: (
    projectPath: string,
    name: string,
    config: {
      type?: 'stdio' | 'http' | 'sse'
      command?: string
      args?: string[]
      env?: Record<string, string>
      url?: string
      headers?: Record<string, string>
    },
    scope: string
  ) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_MCP_SAVE_CONFIG, projectPath, name, config, scope),
  codexDeleteMcpConfig: (projectPath: string, name: string, scope: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_MCP_DELETE_CONFIG, projectPath, name, scope),
  codexToggleMcpConfig: (projectPath: string, name: string, disabled: boolean, scope: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CODEX_MCP_TOGGLE_CONFIG, projectPath, name, disabled, scope),

  // dsh MCP config
  dshListMcpConfigs: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.DSH_MCP_LIST_CONFIG, projectPath),
  // dsh third-party plugins
  dshListPlugins: () => ipcRenderer.invoke(AgentIpcChannels.DSH_PLUGIN_LIST),
  dshInstallPlugin: (source: DshPluginInstallSource, force?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.DSH_PLUGIN_INSTALL, source, force),
  dshSetPluginDisabled: (id: string, disabled: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.DSH_PLUGIN_SET_DISABLED, id, disabled),
  dshUninstallPlugin: (id: string) => ipcRenderer.invoke(AgentIpcChannels.DSH_PLUGIN_UNINSTALL, id),

  dshSaveMcpConfig: (
    projectPath: string,
    name: string,
    config: {
      type?: 'stdio' | 'http'
      command?: string
      args?: string[]
      env?: Record<string, string>
      url?: string
      headers?: Record<string, string>
    },
    scope: string
  ) =>
    ipcRenderer.invoke(AgentIpcChannels.DSH_MCP_SAVE_CONFIG, projectPath, name, config, scope),
  dshDeleteMcpConfig: (projectPath: string, name: string, scope: string) =>
    ipcRenderer.invoke(AgentIpcChannels.DSH_MCP_DELETE_CONFIG, projectPath, name, scope),
  dshToggleMcpConfig: (projectPath: string, name: string, disabled: boolean, scope: string) =>
    ipcRenderer.invoke(AgentIpcChannels.DSH_MCP_TOGGLE_CONFIG, projectPath, name, disabled, scope),

  // MCP config
  listMcpConfigs: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_LIST_CONFIG, projectPath),
  saveMcpConfig: (
    projectPath: string,
    name: string,
    config: {
      type?: 'stdio' | 'http' | 'sse'
      command?: string
      args?: string[]
      env?: Record<string, string>
      url?: string
      headers?: Record<string, string>
    },
    scope: string
  ) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_SAVE_CONFIG, projectPath, name, config, scope),
  deleteMcpConfig: (projectPath: string, name: string, scope: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_DELETE_CONFIG, projectPath, name, scope),
  toggleMcpConfig: (projectPath: string, name: string, disabled: boolean, scope: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_TOGGLE_CONFIG, projectPath, name, disabled, scope),
  listMcpToolPermissions: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_LIST_TOOL_PERMISSIONS, projectPath),
  setMcpToolPermission: (projectPath: string, serverName: string, toolName: string, permission: string | null, scope: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_SET_TOOL_PERMISSION, projectPath, serverName, toolName, permission, scope),
  checkMcpServers: (projectPath: string, harness?: HarnessId) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_CHECK_SERVERS, projectPath, harness),
  getMcpMetaCache: () =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_META_CACHE),
  probeMcpIcons: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_PROBE_ICONS, projectPath),
  oauthAuthorize: (serverUrl: string, headers?: Record<string, string>, transport?: 'http' | 'sse') =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_OAUTH_AUTHORIZE, serverUrl, headers, transport),

  // MCP library
  listMcpLibrary: () =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_LIST_LIBRARY),
  deleteMcpLibraryEntry: (name: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCP_DELETE_LIBRARY_ENTRY, name),

  // MCP bundles (.mcpb)
  previewMcpb: (filePath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCPB_PREVIEW, filePath),
  installMcpb: (request: McpbInstallRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.MCPB_INSTALL, request),
  uninstallMcpb: (name: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCPB_UNINSTALL, name),
  listInstalledMcpb: () =>
    ipcRenderer.invoke(AgentIpcChannels.MCPB_LIST),
  revealMcpb: (name: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MCPB_REVEAL, name),

  // Hooks config
  listHooks: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.HOOKS_LIST, projectPath),
  saveHook: (projectPath: string, payload: HookSavePayload, replaceId?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.HOOKS_SAVE, projectPath, payload, replaceId),
  deleteHook: (projectPath: string, id: string) =>
    ipcRenderer.invoke(AgentIpcChannels.HOOKS_DELETE, projectPath, id),

  // Unified AI provider platform (registry + credentials + bindings)
  listPlatforms: (): Promise<Platform[]> => ipcRenderer.invoke(AgentIpcChannels.PLATFORMS_LIST),
  createCustomPlatform: (def: Platform): Promise<Platform> =>
    ipcRenderer.invoke(AgentIpcChannels.PLATFORMS_CREATE_CUSTOM, def),
  updateCustomPlatform: (def: Platform): Promise<Platform> =>
    ipcRenderer.invoke(AgentIpcChannels.PLATFORMS_UPDATE_CUSTOM, def),
  deleteCustomPlatform: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(AgentIpcChannels.PLATFORMS_DELETE_CUSTOM, id),
  listCredentials: (): Promise<Credential[]> => ipcRenderer.invoke(AgentIpcChannels.CREDENTIALS_LIST),
  createCredential: (input: {
    platformId: string
    planId: string
    name: string
    secret?: string
    secretEnv?: string
    baseUrl?: string; overrides?: Record<string, EndpointOverride>
    endpoints?: ServiceEndpoint[]
    notes?: string
  }): Promise<Credential> => ipcRenderer.invoke(AgentIpcChannels.CREDENTIALS_CREATE, input),
  updateCredential: (
    id: string,
    patch: {
      name?: string
      secret?: string
      secretEnv?: string
      baseUrl?: string; overrides?: Record<string, EndpointOverride>
      endpoints?: ServiceEndpoint[] | null
      notes?: string
      sortOrder?: number
    },
  ): Promise<Credential | undefined> => ipcRenderer.invoke(AgentIpcChannels.CREDENTIALS_UPDATE, id, patch),
  deleteCredential: (id: string): Promise<boolean> => ipcRenderer.invoke(AgentIpcChannels.CREDENTIALS_DELETE, id),
  listBindings: (): Promise<ConsumerBinding[]> => ipcRenderer.invoke(AgentIpcChannels.BINDINGS_GET),
  setBinding: (binding: ConsumerBinding): Promise<void> =>
    ipcRenderer.invoke(AgentIpcChannels.BINDINGS_SET, binding),
  clearBinding: (consumer: ConsumerId): Promise<void> =>
    ipcRenderer.invoke(AgentIpcChannels.BINDINGS_CLEAR, consumer),
  testProviderEndpoint: (data: { apiKey: string; credentialId?: string; connectionId?: string; baseUrl: string; endpoints: ServiceEndpoint[] }) =>
    ipcRenderer.invoke(AgentIpcChannels.PROVIDERS_TEST_ENDPOINT, data) as Promise<ProviderEndpointTestResponse>,
  discoverProviderModels: (data: { apiKey: string; credentialId?: string; connectionId?: string; baseUrl: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.PROVIDERS_DISCOVER_MODELS, data) as Promise<DiscoverModelsResult>,
  grokAuth: (request: import('@superone/shared/grok-auth').GrokAuthRequest) =>
    ipcRenderer.invoke('acp:grok-auth', request) as Promise<import('@superone/shared/grok-auth').GrokAuthState>,
  antigravityAuth: (request: import('@superone/shared/antigravity-auth').AntigravityAuthRequest) =>
    ipcRenderer.invoke('acp:antigravity-auth', request) as Promise<import('@superone/shared/antigravity-auth').AntigravityAccountsSnapshot>,
  listAcpAgents: () =>
    ipcRenderer.invoke(AgentIpcChannels.ACP_LIST_AGENTS) as Promise<import('@superone/shared/agent-types').AcpResources>,
  refreshAcpModels: (agentId?: string, opts?: { force?: boolean; apiProviderId?: string | null }) =>
    ipcRenderer.invoke(AgentIpcChannels.ACP_REFRESH_MODELS, agentId, opts) as Promise<import('@superone/shared/agent-types').AcpResources>,

  bots: {
    list: () => ipcRenderer.invoke(BOT_CHANNELS.list),
    agentProfiles: () => ipcRenderer.invoke(BOT_CHANNELS.agentProfiles),
    create: (input) => ipcRenderer.invoke(BOT_CHANNELS.create, input),
    openHome: (botId) => ipcRenderer.invoke(BOT_CHANNELS.openHome, botId),
    rotateHome: (botId) => ipcRenderer.invoke(BOT_CHANNELS.rotateHome, botId),
    homeOpen: (botId) => ipcRenderer.invoke(BOT_CHANNELS.homeOpen, botId),
    homeAttachment: (input) => ipcRenderer.invoke(BOT_CHANNELS.homeAttachment, input),
    homeRead: (input) => ipcRenderer.invoke(BOT_CHANNELS.homeRead, input),
    homeSubscribe: (input) => ipcRenderer.invoke(BOT_CHANNELS.homeSubscribe, input),
    homeSend: (input) => ipcRenderer.invoke(BOT_CHANNELS.homeSend, input),
    homeStageAttachment: (input) => ipcRenderer.invoke(BOT_CHANNELS.homeStageAttachment, input),
    homeLaunchSuggestion: (input) => ipcRenderer.invoke(BOT_CHANNELS.homeLaunchSuggestion, input),
    homeReply: (input) => ipcRenderer.invoke(BOT_CHANNELS.homeReply, input),
    homeMarkRead: (input) => ipcRenderer.invoke(BOT_CHANNELS.homeMarkRead, input),
    homeCancel: (input) => ipcRenderer.invoke(BOT_CHANNELS.homeCancel, input),
    onHomeChanged: (listener) => {
      const handler = (_event: unknown, botId: string) => listener(botId)
      ipcRenderer.on(BOT_CHANNELS.homeChanged, handler)
      return () => { ipcRenderer.removeListener(BOT_CHANNELS.homeChanged, handler) }
    },
    runtimes: (botId) => ipcRenderer.invoke(BOT_CHANNELS.runtimes, botId),
    behaviors: (botId, ref) => ipcRenderer.invoke(BOT_CHANNELS.behaviors, botId, ref),
    behaviorsSummary: (botId) => ipcRenderer.invoke(BOT_CHANNELS.behaviorsSummary, botId),
    savePipeline: (botId, pipeline) => ipcRenderer.invoke(BOT_CHANNELS.savePipeline, botId, pipeline),
    toggleBehaviorNode: (botId, eventType, behaviorId, enabled) => ipcRenderer.invoke(BOT_CHANNELS.toggleBehaviorNode, botId, eventType, behaviorId, enabled),
    runBehaviorTests: (botId, scope, file) => ipcRenderer.invoke(BOT_CHANNELS.runBehaviorTests, botId, scope, file),
    dryRunBehavior: (botId, input) => ipcRenderer.invoke(BOT_CHANNELS.dryRunBehavior, botId, input),
    clearBehaviorLogs: (botId, behaviorFile) => ipcRenderer.invoke(BOT_CHANNELS.clearBehaviorLogs, botId, behaviorFile),
    setBehaviorMode: (botId, mode) => ipcRenderer.invoke(BOT_CHANNELS.setBehaviorMode, botId, mode),
    commitBehaviors: (botId, message) => ipcRenderer.invoke(BOT_CHANNELS.commitBehaviors, botId, message),
    deployBehaviors: (botId, message) => ipcRenderer.invoke(BOT_CHANNELS.deployBehaviors, botId, message),
    rollbackBehaviors: (botId, commitHash) => ipcRenderer.invoke(BOT_CHANNELS.rollbackBehaviors, botId, commitHash),
    rebaseBehaviors: (botId) => ipcRenderer.invoke(BOT_CHANNELS.rebaseBehaviors, botId),
    update: (input) => ipcRenderer.invoke(BOT_CHANNELS.update, input),
    delete: (botId, options) => ipcRenderer.invoke(BOT_CHANNELS.delete, botId, options),
    deleted: () => ipcRenderer.invoke(BOT_CHANNELS.deleted),
    restore: (botId) => ipcRenderer.invoke(BOT_CHANNELS.restore, botId),
    purge: (botId) => ipcRenderer.invoke(BOT_CHANNELS.purge, botId),
    setPaused: (botId, paused) => ipcRenderer.invoke(BOT_CHANNELS.setPaused, botId, paused),
    access: (botId) => ipcRenderer.invoke(BOT_CHANNELS.access, botId),
    setAccess: (botId, change) => ipcRenderer.invoke(BOT_CHANNELS.setAccess, botId, change),
    accessDevices: () => ipcRenderer.invoke(BOT_CHANNELS.accessDevices),
    files: (botId) => ipcRenderer.invoke(BOT_CHANNELS.files, botId),
    readFile: (botId, file) => ipcRenderer.invoke(BOT_CHANNELS.readFile, botId, file),
    writeFile: (botId, file, text) => ipcRenderer.invoke(BOT_CHANNELS.writeFile, botId, file, text),
    routines: (botId) => ipcRenderer.invoke(BOT_CHANNELS.routines, botId),
    sessions: (botId) => ipcRenderer.invoke(BOT_CHANNELS.sessions, botId),
    sessionPage: (query) => ipcRenderer.invoke(BOT_CHANNELS.sessionPage, query),
    checkouts: (botId) => ipcRenderer.invoke(BOT_CHANNELS.checkouts, botId),
    tools: (botId) => ipcRenderer.invoke(BOT_CHANNELS.tools, botId),
    reloadTools: (botId) => ipcRenderer.invoke(BOT_CHANNELS.reloadTools, botId),
    removeTool: (botId, kind, name) => ipcRenderer.invoke(BOT_CHANNELS.removeTool, botId, kind, name),
    toggleMcpServer: (botId, name, disabled) => ipcRenderer.invoke(BOT_CHANNELS.toggleMcpServer, botId, name, disabled),
    deleteSecret: (botId, name) => ipcRenderer.invoke(BOT_CHANNELS.deleteSecret, botId, name),
    rooms: () => ipcRenderer.invoke(BOT_CHANNELS.rooms),
    createRoom: (input) => ipcRenderer.invoke(BOT_CHANNELS.createRoom, input),
    updateRoom: (input) => ipcRenderer.invoke(BOT_CHANNELS.updateRoom, input),
    deleteRoom: (roomId) => ipcRenderer.invoke(BOT_CHANNELS.deleteRoom, roomId),
    roomMessages: (roomId) => ipcRenderer.invoke(BOT_CHANNELS.roomMessages, roomId),
    postRoomMessage: (roomId, text, options) => ipcRenderer.invoke(BOT_CHANNELS.postRoomMessage, roomId, text, options),
    stopRoom: (roomId) => ipcRenderer.invoke(BOT_CHANNELS.stopRoom, roomId),
    markRoomRead: (roomId) => ipcRenderer.invoke(BOT_CHANNELS.markRoomRead, roomId),
    exportBot: (botId) => ipcRenderer.invoke(BOT_CHANNELS.exportBot, botId),
    importPreview: () => ipcRenderer.invoke(BOT_CHANNELS.importPreview),
    importBot: (input) => ipcRenderer.invoke(BOT_CHANNELS.importBot, input),
    importCancel: (token) => ipcRenderer.invoke(BOT_CHANNELS.importCancel, token),
    startSandbox: (botId) => ipcRenderer.invoke(BOT_CHANNELS.startSandbox, botId),
    stopSandbox: (botId) => ipcRenderer.invoke(BOT_CHANNELS.stopSandbox, botId),
    searchMessages: (query, limit) => ipcRenderer.invoke(BOT_CHANNELS.searchMessages, query, limit),
    reactions: (sessionId) => ipcRenderer.invoke(BOT_CHANNELS.reactions, sessionId),
    toggleReaction: (input) => ipcRenderer.invoke(BOT_CHANNELS.toggleReaction, input),
    onReactionsChanged: (listener) => {
      const handler = (_event: unknown, sessionId: string) => listener(sessionId)
      ipcRenderer.on(BOT_CHANNELS.reactionsChanged, handler)
      return () => { ipcRenderer.removeListener(BOT_CHANNELS.reactionsChanged, handler) }
    },
    forwardToBot: (botId, content) => ipcRenderer.invoke(BOT_CHANNELS.forwardToBot, botId, content),
    takeOverWorkSession: (sessionId) => ipcRenderer.invoke(BOT_CHANNELS.takeOverWorkSession, sessionId),
    handbackWorkSession: (sessionId, messageId) => ipcRenderer.invoke(BOT_CHANNELS.handbackWorkSession, sessionId, messageId),
    startVoiceSession: (botId) => ipcRenderer.invoke(BOT_CHANNELS.startVoiceSession, botId),
    gitOrigin: (path) => ipcRenderer.invoke(BOT_CHANNELS.gitOrigin, path),
    onRoomsChanged: (listener) => {
      const handler = (_event: unknown, roomId: string) => listener(roomId)
      ipcRenderer.on(BOT_CHANNELS.roomsChanged, handler)
      return () => { ipcRenderer.removeListener(BOT_CHANNELS.roomsChanged, handler) }
    },
    setRoutineEnabled: (automationId, enabled, botId) => ipcRenderer.invoke(BOT_CHANNELS.setRoutineEnabled, automationId, enabled, botId),
    onChanged: (listener) => {
      const handler = () => listener()
      ipcRenderer.on(BOT_CHANNELS.changed, handler)
      return () => { ipcRenderer.removeListener(BOT_CHANNELS.changed, handler) }
    },
  } satisfies BotManagementAPI,

  notificationChannels: {
    view: () => ipcRenderer.invoke(NOTIFICATION_CHANNEL_IPC.view),
    setWebhook: (config) => ipcRenderer.invoke(NOTIFICATION_CHANNEL_IPC.setWebhook, config),
    setTwilio: (config) => ipcRenderer.invoke(NOTIFICATION_CHANNEL_IPC.setTwilio, config),
    test: (channel) => ipcRenderer.invoke(NOTIFICATION_CHANNEL_IPC.test, channel),
  } satisfies NotificationChannelsAPI,

  // Session Providers (new session layer)
  sessionProviders: {
    list: () =>
      ipcRenderer.invoke(AgentIpcChannels.SESSION_PROVIDERS_LIST),
    listMentionTargets: () =>
      ipcRenderer.invoke(AgentIpcChannels.SESSION_PROVIDERS_MENTION_TARGETS) as
        Promise<import('@superone/shared/agent-types').AgentMentionTarget[]>,
    listByHarness: (harnessId: 'claude' | 'codex') =>
      ipcRenderer.invoke(AgentIpcChannels.SESSION_PROVIDERS_LIST_BY_HARNESS, harnessId),
    get: (id: string) =>
      ipcRenderer.invoke(AgentIpcChannels.SESSION_PROVIDERS_GET, id),
    getBase: (harnessId: 'claude' | 'codex') =>
      ipcRenderer.invoke(AgentIpcChannels.SESSION_PROVIDERS_GET_BASE, harnessId),
    create: (input: { harnessId: 'claude' | 'codex'; name: string; config: unknown; id?: string }) =>
      ipcRenderer.invoke(AgentIpcChannels.SESSION_PROVIDERS_CREATE, input),
    update: (id: string, patch: { name?: string; config?: unknown }) =>
      ipcRenderer.invoke(AgentIpcChannels.SESSION_PROVIDERS_UPDATE, id, patch),
    delete: (id: string) =>
      ipcRenderer.invoke(AgentIpcChannels.SESSION_PROVIDERS_DELETE, id),
  },

  // File operations
  moveFile: (folderPath: string, srcRelPath: string, destDirRelPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.FILE_MOVE, folderPath, srcRelPath, destDirRelPath),
  copyFilesIn: (folderPath: string, destDirRelPath: string, absolutePaths: string[]) =>
    ipcRenderer.invoke(AgentIpcChannels.FILE_COPY_IN, folderPath, destDirRelPath, absolutePaths),
  moveFilesIn: (folderPath: string, destDirRelPath: string, absolutePaths: string[]) =>
    ipcRenderer.invoke(AgentIpcChannels.FILE_MOVE_IN, folderPath, destDirRelPath, absolutePaths),
  deleteFile: (folderPath: string, relPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.FILE_DELETE, folderPath, relPath),
  renameFile: (folderPath: string, relPath: string, newName: string) =>
    ipcRenderer.invoke(AgentIpcChannels.FILE_RENAME, folderPath, relPath, newName),
  createEntry: (folderPath: string, parentRelPath: string, name: string, kind: FileEntryKind) =>
    ipcRenderer.invoke(AgentIpcChannels.FILE_CREATE, folderPath, parentRelPath, name, kind),
  saveFile: (folderPath: string, filePath: string, content: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SAVE_FILE, folderPath, filePath, content),
  saveFileBytes: (folderPath: string, filePath: string, bytes: Uint8Array) =>
    ipcRenderer.invoke(AgentIpcChannels.SAVE_FILE_BYTES, folderPath, filePath, bytes),
  readFileAsDataUri: (absPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.READ_FILE_AS_DATA_URI, absPath),
  stageAttachmentOriginal: (request: StageAttachmentOriginalRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.STAGE_ATTACHMENT_ORIGINAL, request) as Promise<{ path: string }>,
  attachmentOriginalStatus: (paths: string[]) =>
    ipcRenderer.invoke(AgentIpcChannels.ATTACHMENT_ORIGINAL_STATUS, paths) as Promise<Record<string, AttachmentOriginalStatus>>,
  retryAttachmentOriginal: (path: string) =>
    ipcRenderer.invoke(AgentIpcChannels.RETRY_ATTACHMENT_ORIGINAL, path) as Promise<void>,
  stageRemoteFile: (request: StageRemoteFileRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.STAGE_REMOTE_FILE, request) as Promise<StagedRemoteFile>,
  getMediaProviders: () =>
    ipcRenderer.invoke(AgentIpcChannels.MEDIA_GEN_PROVIDERS),
  speakText: (request: SpeechSpeakRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.SPEECH_SPEAK, request) as Promise<SpeechSpeakResult>,
  onSpeechClip: (listener: (clip: SpeechSpeakClip) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, clip: SpeechSpeakClip) => listener(clip)
    ipcRenderer.on(AgentIpcChannels.SPEECH_SPEAK_CLIP, handler)
    return () => { ipcRenderer.removeListener(AgentIpcChannels.SPEECH_SPEAK_CLIP, handler) }
  },
  cancelSpeech: () => ipcRenderer.invoke(AgentIpcChannels.SPEECH_SPEAK_CANCEL) as Promise<void>,
  hasSavedSpeech: (messageId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SPEECH_SPEAK_HAS_SAVED, messageId) as Promise<boolean>,
  readSavedSpeech: (messageId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SPEECH_SPEAK_SAVED, messageId) as Promise<SpeechSavedResult>,
  onSpeechCacheCleared: (listener: (messageIds: string[]) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, messageIds: unknown) => {
      listener(Array.isArray(messageIds) ? messageIds.filter((id): id is string => typeof id === 'string') : [])
    }
    ipcRenderer.on(AgentIpcChannels.SPEECH_CACHE_CLEARED, handler)
    return () => { ipcRenderer.removeListener(AgentIpcChannels.SPEECH_CACHE_CLEARED, handler) }
  },
  listSpeechVoices: () =>
    ipcRenderer.invoke(AgentIpcChannels.SPEECH_LIST_VOICES) as Promise<SpeechVoiceCatalogResult>,
  previewSpeechVoice: (voiceId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SPEECH_PREVIEW_VOICE, voiceId) as Promise<SpeechVoicePreviewResult>,
  getModelCatalog: () =>
    ipcRenderer.invoke(AgentIpcChannels.MODEL_CATALOG_GET),
  refreshModelCatalog: () =>
    ipcRenderer.invoke(AgentIpcChannels.MODEL_CATALOG_REFRESH),
  resolveWorkflowAgentTranscripts: (params: { agentIds: string[]; logPath?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.RESOLVE_WORKFLOW_AGENT_TRANSCRIPTS, params),
  readWorkflowOutput: (filePath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.READ_WORKFLOW_OUTPUT, filePath),
  discoverGrokWorkflows: (projectPath?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.DISCOVER_GROK_WORKFLOWS, projectPath) as Promise<Array<{
      name: string
      description: string
      whenToUse?: string
      source: 'project' | 'user'
      path: string
      args: Array<{ name: string; description?: string; required?: boolean }>
      exampleJson?: string
    }>>,
  saveTextAs: (text: string, suggestedName: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SAVE_TEXT_AS, text, suggestedName),

  saveFileAs: (sourcePath: string, defaultName: string, defaultDir?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.SAVE_FILE_AS, sourcePath, defaultName, defaultDir),
  getVideoFrameInfo: (filePath: string, currentTime: number) =>
    ipcRenderer.invoke(AgentIpcChannels.GET_VIDEO_FRAME_INFO, filePath, currentTime),
  showInFolder: (folderPath: string, relPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.FILE_SHOW_IN_FOLDER, folderPath, relPath),
  downloadRemoteEntry: (folderPath: string, relPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.FILE_DOWNLOAD_REMOTE, folderPath, relPath),
  fetchRemoteEntries: (keys: string[]) =>
    ipcRenderer.invoke(AgentIpcChannels.FILE_FETCH_REMOTE, keys),
  remoteDragDownloadBase: () =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_DRAG_DOWNLOAD_BASE) as Promise<string>,
  showContextMenu: (items: NativeContextMenuItemSpec[]) =>
    ipcRenderer.invoke(AgentIpcChannels.SHOW_CONTEXT_MENU, items) as Promise<string | null>,
  openExternalLink: (url: string) =>
    ipcRenderer.invoke(AgentIpcChannels.OPEN_EXTERNAL_LINK, url),
  getMobileAppDownloads: () =>
    ipcRenderer.invoke(AgentIpcChannels.MOBILE_APP_DOWNLOADS) as Promise<MobileAppDownloads>,
  clipboardRead: () =>
    ipcRenderer.invoke(AgentIpcChannels.CLIPBOARD_READ) as Promise<string>,
  clipboardWrite: (text: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CLIPBOARD_WRITE, text),
  clipboardWriteImage: (absPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CLIPBOARD_WRITE_IMAGE, absPath),
  fetchBrowserImage: (url: string, partition?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_FETCH_IMAGE, url, partition),
  saveBrowserImage: (base64: string, mimeType: string, suggestedName: string, defaultDir?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_SAVE_IMAGE, base64, mimeType, suggestedName, defaultDir),
  copyBrowserImageAt: (webContentsId: number, x: number, y: number) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_COPY_IMAGE_AT, webContentsId, x, y),
  writeImageFile: (absPath: string, base64: string) =>
    ipcRenderer.invoke(AgentIpcChannels.WRITE_IMAGE_FILE, absPath, base64),
  recognizeImageText: (base64: string, minConfidence?: number) =>
    ipcRenderer.invoke(AgentIpcChannels.RECOGNIZE_IMAGE_TEXT, base64, minConfidence),
  revealFile: (absPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.REVEAL_FILE, absPath),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  startDrag: (paths: string[], iconOpts?: { png: ArrayBuffer; scaleFactor?: number }) =>
    ipcRenderer.send(AgentIpcChannels.START_DRAG, paths, iconOpts),
  pathStat: (path: string) =>
    ipcRenderer.invoke(AgentIpcChannels.PATH_STAT, path) as Promise<{ isFile: boolean; isDirectory: boolean } | null>,

  // File watcher
  startFileWatch: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.FILE_WATCH_START, folderPath),
  stopFileWatch: () =>
    ipcRenderer.invoke(AgentIpcChannels.FILE_WATCH_STOP),
  startGitHeadWatch: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_HEAD_WATCH_START, folderPath),
  stopGitHeadWatch: () =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_HEAD_WATCH_STOP),
  onFileChangeEvent: (callback: (event: { folderPath: string }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: { folderPath: string }): void => {
      callback(event)
    }
    ipcRenderer.on(AgentIpcChannels.FILE_CHANGE_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.FILE_CHANGE_EVENT, handler)
    }
  },
  onGitHeadChange: (callback: (event: { folderPath: string }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: { folderPath: string }): void => {
      callback(event)
    }
    ipcRenderer.on(AgentIpcChannels.GIT_HEAD_CHANGE, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.GIT_HEAD_CHANGE, handler)
    }
  },
  onCodexSkillsChanged: (callback: (event: { projectPath: string }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: { projectPath: string }): void => {
      callback(event)
    }
    ipcRenderer.on(AgentIpcChannels.CODEX_SKILLS_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.CODEX_SKILLS_CHANGED, handler)
    }
  },
  onSessionChanged: (callback: (projectPath?: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, projectPath?: string): void => { callback(projectPath) }
    ipcRenderer.on(AgentIpcChannels.SESSIONS_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.SESSIONS_CHANGED, handler)
    }
  },

  // Bash output watcher
  watchBashOutput: (toolUseId: string, filePath: string, tailLines?: number) =>
    ipcRenderer.invoke(AgentIpcChannels.BASH_OUTPUT_WATCH, toolUseId, filePath, tailLines),
  unwatchBashOutput: (toolUseId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.BASH_OUTPUT_UNWATCH, toolUseId),
  readBashOutputMore: (toolUseId: string, tailLines: number): Promise<string> =>
    ipcRenderer.invoke(AgentIpcChannels.BASH_OUTPUT_READ_MORE, toolUseId, tailLines),
  readBashOutputFile: (filePath: string, tailLines: number): Promise<string> =>
    ipcRenderer.invoke(AgentIpcChannels.BASH_OUTPUT_READ_FILE, filePath, tailLines),
  readSubagentTranscript: (outputFile: string, dir?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.READ_SUBAGENT_TRANSCRIPT, outputFile, dir),
  onBashOutputEvent: (callback: (event: BashOutputEvent) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: BashOutputEvent): void => {
      callback(event)
    }
    ipcRenderer.on(AgentIpcChannels.BASH_OUTPUT_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.BASH_OUTPUT_EVENT, handler)
    }
  },

  // Settings
  getProjectPreferences: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CLAUDE_PROJECT_PREFERENCES_GET, projectPath),
  saveProjectPreferences: (projectPath: string, preferences: { outputStyle: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.CLAUDE_PROJECT_PREFERENCES_SAVE, projectPath, preferences),
  setFastMode: (enabled: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.SET_FAST_MODE, enabled),
  getAppSettings: () =>
    ipcRenderer.invoke(AgentIpcChannels.APP_SETTINGS_GET),
  saveAppSettings: (patch: Record<string, unknown>) =>
    ipcRenderer.invoke(AgentIpcChannels.APP_SETTINGS_SAVE, patch),
  onWindowClosePrompt: (callback: (request: import('@superone/shared/agent-types').WindowClosePromptRequest) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, request: import('@superone/shared/agent-types').WindowClosePromptRequest) => {
      callback(request)
    }
    ipcRenderer.on(AgentIpcChannels.WINDOW_CLOSE_PROMPT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.WINDOW_CLOSE_PROMPT, handler)
    }
  },
  respondWindowClosePrompt: (response: import('@superone/shared/agent-types').WindowClosePromptResponse) =>
    ipcRenderer.invoke(AgentIpcChannels.WINDOW_CLOSE_PROMPT_RESPOND, response),
  getNodeHostStatus: () =>
    ipcRenderer.invoke(AgentIpcChannels.NODE_HOST_STATUS),
  refreshMeshDevices: (memberKey?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_REFRESH_DEVICES, memberKey),
  getMeshDevicesView: () =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_DEVICES_VIEW),
  createMesh: (name?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_CREATE, name),
  selectMesh: (meshId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_SELECT, meshId),
  setMeshMemberController: (memberFingerprint: string, controller: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_SET_MEMBER_CONTROLLER, memberFingerprint, controller),
  setMeshWorker: (worker: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_SET_WORKER, worker),
  setMeshAdmitController: (controller: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_SET_ADMIT_CONTROLLER, controller),
  leaveMesh: (mode?: 'alone' | 'with-brought') =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_LEAVE, mode),
  previewMeshLeave: () =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_LEAVE_PREVIEW),
  setMeshMemberAdmin: (memberFingerprint: string, admin: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_SET_MEMBER_ADMIN, memberFingerprint, admin),
  setMeshGrants: (input: { memberFingerprint: string; originMember?: string; grants: Array<{ capability: string; scope?: Record<string, unknown> | null }> }) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_SET_GRANTS, input),
  getMeshRemoteGrants: (memberFingerprint: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_REMOTE_GRANTS, memberFingerprint),
  setMeshRemoteGrants: (input: { memberFingerprint: string; grants: Array<{ capability: string; scope?: Record<string, unknown> | null }> }) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_SET_REMOTE_GRANTS, input),
  removeMeshMember: (memberFingerprint: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_REMOVE_MEMBER, memberFingerprint),
  setMeshMemberSuspended: (memberFingerprint: string, suspended: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_SET_MEMBER_SUSPENDED, memberFingerprint, suspended),
  setMeshDisabledCapabilities: (disabled: string[]) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_SET_DISABLED_CAPABILITIES, disabled),
  setMeshMemberBlocks: (memberFingerprint: string, blocked: string[]) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_SET_MEMBER_BLOCKS, memberFingerprint, blocked),
  switchMeshProfile: (meshId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_SWITCH_PROFILE, meshId),
  forgetMeshProfile: (meshId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_FORGET_PROFILE, meshId),
  startMeshAdmit: (kind?: 'phone' | 'desktop') =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_START_ADMIT, kind),
  cancelMeshAdmit: () =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_CANCEL_ADMIT),
  onMeshAdmitEvent: (callback: (event: unknown) => void) => {
    const handler = (_e: unknown, event: unknown): void => callback(event)
    ipcRenderer.on(AgentIpcChannels.MESH_ADMIT_EVENT, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.MESH_ADMIT_EVENT, handler)
  },
  joinMesh: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_JOIN, input),
  joinSshNodeToMesh: (connectionId: string, roles?: { controller: boolean; worker: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_JOIN_SSH_NODE, connectionId, roles),
  handoverMesh: (toFingerprint: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MESH_HANDOVER, toFingerprint),
  listNodeHostControllers: () =>
    ipcRenderer.invoke(AgentIpcChannels.NODE_HOST_CONTROLLERS),
  removeNodeHostController: (id: string) =>
    ipcRenderer.invoke(AgentIpcChannels.NODE_HOST_REMOVE_CONTROLLER, id),
  setNodeHostControllerEnabled: (id: string, enabled: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.NODE_HOST_SET_CONTROLLER_ENABLED, id, enabled),
  releaseNodeHostSession: (sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.NODE_HOST_RELEASE_SESSION, sessionId),
  onNodeHostChanged: (callback: () => void) => {
    const handler = (): void => callback()
    ipcRenderer.on(AgentIpcChannels.NODE_HOST_CHANGED, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.NODE_HOST_CHANGED, handler)
  },
  startControllerPairing: () =>
    ipcRenderer.invoke(AgentIpcChannels.NODE_HOST_PAIRING_START),
  confirmControllerPairing: (code: string) =>
    ipcRenderer.invoke(AgentIpcChannels.NODE_HOST_PAIRING_CONFIRM, code),
  cancelControllerPairing: () =>
    ipcRenderer.invoke(AgentIpcChannels.NODE_HOST_PAIRING_CANCEL),
  onControllerPairingEvent: (callback: (event: ControllerPairingEvent) => void) => {
    const handler = (_e: unknown, event: ControllerPairingEvent): void => callback(event)
    ipcRenderer.on(AgentIpcChannels.NODE_HOST_PAIRING_EVENT, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.NODE_HOST_PAIRING_EVENT, handler)
  },
  devMintNodePairingCode: () =>
    ipcRenderer.invoke(AgentIpcChannels.NODE_HOST_DEV_MINT_CODE),
  getDefaultDownloadDir: () =>
    ipcRenderer.invoke(AgentIpcChannels.APP_DEFAULT_DOWNLOAD_DIR),
  getDoubaoVoiceSettings: () =>
    ipcRenderer.invoke(AgentIpcChannels.DOUBAO_VOICE_SETTINGS_GET) as Promise<import('@superone/shared/desktop-voice-route').DesktopVoiceSettings>,
  setDoubaoVoiceSettings: (patch: { preference?: import('@superone/shared/desktop-voice-route').DesktopVoicePreference; speaker?: string; geminiVoice?: string; apiKey?: string; geminiApiKey?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.DOUBAO_VOICE_SETTINGS_SET, patch) as Promise<import('@superone/shared/desktop-voice-route').DesktopVoiceSettings>,
  getSyncZoneUsage: () =>
    ipcRenderer.invoke(AgentIpcChannels.SYNC_ZONE_USAGE_GET),
  reclaimSyncZone: () =>
    ipcRenderer.invoke(AgentIpcChannels.SYNC_ZONE_RECLAIM),
  retrySyncZoneHandoffs: () =>
    ipcRenderer.invoke(AgentIpcChannels.SYNC_ZONE_RETRY_HANDOFFS),
  getStorageInventory: () =>
    ipcRenderer.invoke(AgentIpcChannels.STORAGE_INVENTORY_GET),
  applyStorageAction: (action: import('@superone/shared/desktop-storage').StorageApplyAction, harnessId?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.STORAGE_ACTION, action, harnessId),
  getStorageWorktrees: () =>
    ipcRenderer.invoke(AgentIpcChannels.STORAGE_WORKTREES_GET),
  removeStorageWorktrees: (paths: string[]) =>
    ipcRenderer.invoke(AgentIpcChannels.STORAGE_WORKTREES_REMOVE, paths),
  cancelStorageScan: (scope?: 'inventory' | 'worktrees' | 'all') =>
    ipcRenderer.invoke(AgentIpcChannels.STORAGE_SCAN_CANCEL, scope),
  getStorageArchivedProjects: () =>
    ipcRenderer.invoke(AgentIpcChannels.STORAGE_ARCHIVED_PROJECTS_GET),
  purgeStorageArchivedProjects: (projectIds?: string[]) =>
    ipcRenderer.invoke(AgentIpcChannels.STORAGE_ARCHIVED_PROJECTS_PURGE, projectIds),
  listLspServers: () =>
    ipcRenderer.invoke(AgentIpcChannels.LSP_LIST_SERVERS) as Promise<import('@superone/shared/desktop-lsp').LspServerInfo[]>,
  fetchLspRegistry: (forceRefresh = false) =>
    ipcRenderer.invoke(AgentIpcChannels.LSP_FETCH_REGISTRY, forceRefresh) as Promise<import('@superone/shared/desktop-lsp').LspServerInfo[]>,
  fetchLspGithubStars: (repos: string[], forceRefresh = false) =>
    ipcRenderer.invoke(AgentIpcChannels.LSP_FETCH_STARS, repos, forceRefresh) as Promise<{ hasGh: boolean; stars: Record<string, number> }>,
  detectProjectLspLanguages: (workspaceRoot: string) =>
    ipcRenderer.invoke(AgentIpcChannels.LSP_DETECT_PROJECT_LANGUAGES, workspaceRoot) as Promise<import('@superone/shared/desktop-lsp').LspProjectDetection>,
  installLspServer: (serverId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.LSP_INSTALL_SERVER, serverId) as Promise<import('@superone/shared/desktop-lsp').LspServerInfo>,
  uninstallLspServer: (serverId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.LSP_UNINSTALL_SERVER, serverId) as Promise<import('@superone/shared/desktop-lsp').LspServerInfo>,
  stopLspWorkspace: (serverId: string, workspaceRoot: string) =>
    ipcRenderer.invoke(AgentIpcChannels.LSP_STOP_WORKSPACE, serverId, workspaceRoot) as Promise<void>,
  sendLspMessage: (serverId: string, workspaceRoot: string, message: string) =>
    ipcRenderer.invoke(AgentIpcChannels.LSP_SEND_MESSAGE, serverId, workspaceRoot, message) as Promise<void>,
  onLspMessage: (callback: (payload: import('@superone/shared/desktop-lsp').LspMessageEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: import('@superone/shared/desktop-lsp').LspMessageEvent) => callback(payload)
    ipcRenderer.on(AgentIpcChannels.LSP_MESSAGE, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.LSP_MESSAGE, handler)
  },
  onLspStatusChange: (callback: (payload: { serverId: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { serverId: string }) => callback(payload)
    ipcRenderer.on(AgentIpcChannels.LSP_STATUS_EVENT, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.LSP_STATUS_EVENT, handler)
  },
  getInstallId: () => ipcRenderer.invoke(AgentIpcChannels.APP_INSTALL_ID_GET),
  openComputerUsePermissions: (
    request: boolean | 'guided' | 'accessibility' | 'screenRecording' = true,
  ) => ipcRenderer.invoke(AgentIpcChannels.COMPUTER_USE_OPEN_PERMISSIONS, request),
  recheckComputerUsePermissions: () =>
    ipcRenderer.invoke(AgentIpcChannels.COMPUTER_USE_RECHECK_PERMISSIONS),
  closeComputerUsePermissionFloat: () =>
    ipcRenderer.invoke(AgentIpcChannels.COMPUTER_USE_CLOSE_PERMISSION_FLOAT),
  resizeComputerUsePermissionFloat: (width: number, height: number) =>
    ipcRenderer.invoke(AgentIpcChannels.COMPUTER_USE_RESIZE_PERMISSION_FLOAT, width, height),
  continueComputerUsePermissionStep: () =>
    ipcRenderer.invoke(AgentIpcChannels.COMPUTER_USE_CONTINUE_PERMISSION_STEP),
  onComputerUsePermissionStatus: (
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
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      status: {
        accessibility?: string
        screenRecording?: string
        helperName?: string
        helperBundleId?: string
        helperPath?: string
        screenRecordingNeedsRelaunch?: boolean
        pane?: 'accessibility' | 'screenRecording'
        flow?: 'guided' | 'single'
      },
    ): void => {
      callback(status)
    }
    ipcRenderer.on(AgentIpcChannels.COMPUTER_USE_PERMISSION_STATUS, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.COMPUTER_USE_PERMISSION_STATUS, handler)
    }
  },
  listComputerUseRunningApps: () =>
    ipcRenderer.invoke(AgentIpcChannels.COMPUTER_USE_LIST_RUNNING_APPS) as Promise<
      Array<{ app: string; bundleId: string; pid: number; frontmost: boolean }>
    >,
  listComputerUseDisplays: () =>
    ipcRenderer.invoke(AgentIpcChannels.COMPUTER_USE_LIST_DISPLAYS) as Promise<
      ComputerUseDisplayInfo[]
    >,
  onComputerUseDisplaysChanged: (callback: () => void) => {
    const handler = (): void => callback()
    ipcRenderer.on(AgentIpcChannels.COMPUTER_USE_DISPLAYS_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.COMPUTER_USE_DISPLAYS_CHANGED, handler)
    }
  },
  getComputerUseViewfinderTarget: (sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.COMPUTER_USE_VIEWFINDER_CLAIM, sessionId) as Promise<ComputerUseViewfinderClaim | null>,
  onComputerUseViewfinderClaim: (
    callback: (claim: ComputerUseViewfinderClaim) => void,
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      claim: ComputerUseViewfinderClaim,
    ): void => callback(claim)
    ipcRenderer.on(AgentIpcChannels.COMPUTER_USE_VIEWFINDER_CLAIM, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.COMPUTER_USE_VIEWFINDER_CLAIM, handler)
    }
  },
  onComputerUseViewfinderFrame: (
    callback: (frame: ComputerUseViewfinderFrame) => void,
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      frame: ComputerUseViewfinderFrame,
    ): void => callback(frame)
    ipcRenderer.on(AgentIpcChannels.COMPUTER_USE_VIEWFINDER_FRAME, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.COMPUTER_USE_VIEWFINDER_FRAME, handler)
    }
  },
  focusComputerUseViewfinder: (sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.COMPUTER_USE_VIEWFINDER_FOCUS, sessionId) as Promise<boolean>,
  hideComputerUseViewfinder: (sessionId: string, dismissedWindowId?: number) =>
    ipcRenderer.invoke(
      AgentIpcChannels.COMPUTER_USE_VIEWFINDER_HIDE,
      sessionId,
      dismissedWindowId,
    ) as Promise<boolean>,
  restoreComputerUseViewfinder: (sessionId: string) =>
    ipcRenderer.invoke(
      AgentIpcChannels.COMPUTER_USE_VIEWFINDER_RESTORE,
      sessionId,
    ) as Promise<boolean>,
  resizeComputerUseViewfinder: (
    sessionId: string,
    windowId: number,
    width: number,
    height: number,
  ) => ipcRenderer.invoke(
    AgentIpcChannels.COMPUTER_USE_VIEWFINDER_RESIZE,
    sessionId,
    windowId,
    width,
    height,
  ) as Promise<boolean>,
  listComputerUseInstalledApps: () =>
    ipcRenderer.invoke(AgentIpcChannels.COMPUTER_USE_LIST_INSTALLED_APPS) as Promise<
      Array<{ app: string; bundleId: string; aliases: string[] }>
    >,
  grantComputerUseSessionApps: (
    sessionId: string,
    apps: Array<{ app: string; bundleId: string }>,
  ) =>
    ipcRenderer.invoke(
      AgentIpcChannels.COMPUTER_USE_GRANT_SESSION_APPS,
      sessionId,
      apps,
    ) as Promise<boolean>,
  resolveComputerUseAppIcon: (bundleId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.COMPUTER_USE_RESOLVE_APP_ICON, bundleId) as Promise<
      string | null
    >,
  recordBrowserHistory: (url: string, title: string, titleOnly?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_HISTORY_RECORD, url, title, titleOnly),
  suggestBrowserHistory: (query: string, limit?: number) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_HISTORY_SUGGEST, query, limit),
  deleteBrowserHistory: (url: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_HISTORY_DELETE, url),
  browserCertProceed: (url: string) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_CERT_PROCEED, url),
  clearBrowserProfileData: (profileId: string, removeDirectory?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_PROFILE_CLEAR_DATA, profileId, removeDirectory) as Promise<void>,
  ensureBrowserProfileSession: (profileId: string, loopbackConnectionId?: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_PROFILE_ENSURE_SESSION, profileId, loopbackConnectionId) as Promise<void>,
  browserDownloadList: () =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_DOWNLOAD_LIST) as Promise<BrowserDownloadItem[]>,
  browserDownloadCancel: (id: string) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_DOWNLOAD_CANCEL, id) as Promise<boolean>,
  browserDownloadOpen: (path: string) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_DOWNLOAD_OPEN, path) as Promise<string>,
  browserDownloadShowInFolder: (path: string) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_DOWNLOAD_SHOW_IN_FOLDER, path) as Promise<void>,
  browserDownloadClear: (id?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_DOWNLOAD_CLEAR, id) as Promise<BrowserDownloadItem[]>,
  pickAppIconFile: () =>
    ipcRenderer.invoke(AgentIpcChannels.APP_ICON_PICK_FILE),
  setAppIcon: (pngDataUri: string) =>
    ipcRenderer.invoke(AgentIpcChannels.APP_ICON_SET, pngDataUri),
  resetAppIcon: () =>
    ipcRenderer.invoke(AgentIpcChannels.APP_ICON_RESET),
  getChromeBridgeStatus: () =>
    ipcRenderer.invoke(AgentIpcChannels.CHROME_BRIDGE_STATUS) as Promise<{ connected: boolean; browsers: string[]; extensionDir: string }>,
  revealChromeExtension: () =>
    ipcRenderer.invoke(AgentIpcChannels.CHROME_BRIDGE_REVEAL) as Promise<void>,
  listChromeExtensionBrowsers: () =>
    ipcRenderer.invoke(AgentIpcChannels.CHROME_BRIDGE_LIST_BROWSERS) as Promise<string[]>,
  openChromeExtensionPage: (browserId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.CHROME_BRIDGE_OPEN_EXTENSIONS, browserId) as Promise<{ opened: boolean; url: string }>,
  onChromeBridgeStatus: (callback: (status: { connected: boolean; browsers: string[]; extensionDir: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: { connected: boolean; browsers: string[]; extensionDir: string }): void => {
      callback(status)
    }
    ipcRenderer.on(AgentIpcChannels.CHROME_BRIDGE_STATUS_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.CHROME_BRIDGE_STATUS_CHANGED, handler)
    }
  },
  onAppSettingsChange: (callback: (settings: unknown) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, settings: unknown): void => {
      callback(settings)
    }
    ipcRenderer.on(AgentIpcChannels.APP_SETTINGS_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.APP_SETTINGS_CHANGED, handler)
    }
  },
  getSystemLocale: () =>
    ipcRenderer.invoke(AgentIpcChannels.APP_SYSTEM_LOCALE) as Promise<string>,
  onLocaleChanged: (callback: (locale: 'en' | 'zh') => void) => {
    const handler = (_e: Electron.IpcRendererEvent, locale: 'en' | 'zh'): void => {
      callback(locale)
    }
    ipcRenderer.on(AgentIpcChannels.APP_LOCALE_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.APP_LOCALE_CHANGED, handler)
    }
  },

  // Logging
  getLogPath: () =>
    ipcRenderer.invoke(AgentIpcChannels.GET_LOG_PATH) as Promise<string>,

  // Usage statistics
  queryUsage: (range?: { from?: string; to?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.USAGE_QUERY, range ?? {}) as Promise<{
      rows: Array<{
        day: string
        harness: 'claude' | 'codex' | 'grok' | 'antigravity'
        model: string
        input_tokens: number
        output_tokens: number
        cache_read_tokens: number
        cache_creation_tokens: number
      }>
    }>,
  queryUsageCounts: (range?: { from?: string; to?: string; harness?: 'claude' | 'codex' | 'grok' | 'antigravity' | 'cursor' | 'opencode' }) =>
    ipcRenderer.invoke(AgentIpcChannels.USAGE_COUNTS_QUERY, range ?? {}) as Promise<{
      sessions: number
      messages: number
    }>,
  queryHarnessSessionRanks: (days?: number) =>
    ipcRenderer.invoke(AgentIpcChannels.USAGE_HARNESS_SESSION_RANKS, days ?? 7) as Promise<
      Array<{
        key: string
        provider: 'claude' | 'codex' | 'acp-grok' | 'acp-antigravity' | 'opencode' | 'cursor' | 'dsh'
        acpAgentId: string | null
        sessionCount: number
      }>
    >,
  getUsageBackfillStatus: () =>
    ipcRenderer.invoke(AgentIpcChannels.USAGE_BACKFILL_STATUS) as Promise<'done' | 'pending'>,
  onUsageBackfillDone: (callback: (summary: { scanned: number; claudeRecorded: number; codexRecorded: number; grokRecorded: number; durationMs: number }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, summary: { scanned: number; claudeRecorded: number; codexRecorded: number; grokRecorded: number; durationMs: number }): void => {
      callback(summary)
    }
    ipcRenderer.on(AgentIpcChannels.USAGE_BACKFILL_DONE, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.USAGE_BACKFILL_DONE, handler)
    }
  },

  platform: process.platform,
  supportsLiquidGlass: isGlassPlatformSupported(process.platform, process.getSystemVersion()),

  onContentZoom: (callback: (action: 'in' | 'out' | 'reset') => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, action: 'in' | 'out' | 'reset'): void => {
      callback(action)
    }
    ipcRenderer.on(AgentIpcChannels.CONTENT_ZOOM, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.CONTENT_ZOOM, handler)
    }
  },

  onNotificationActivate: (callback: (payload: { sessionId: string; projectPath?: string }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: { sessionId: string; projectPath?: string }): void => callback(payload)
    ipcRenderer.on(AgentIpcChannels.NOTIFICATION_ACTIVATE, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.NOTIFICATION_ACTIVATE, handler)
    }
  },

  onCloseTabShortcut: (callback: () => void) => {
    const handler = (): void => callback()
    ipcRenderer.on(AgentIpcChannels.CLOSE_TAB_SHORTCUT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.CLOSE_TAB_SHORTCUT, handler)
    }
  },

  onBrowserAnnotateShortcut: (callback: (webContentsId: number) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, webContentsId: number): void => {
      callback(webContentsId)
    }
    ipcRenderer.on(AgentIpcChannels.BROWSER_ANNOTATE_SHORTCUT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.BROWSER_ANNOTATE_SHORTCUT, handler)
    }
  },

  onBrowserBookmarkShortcut: (callback: (webContentsId: number) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, webContentsId: number): void => {
      callback(webContentsId)
    }
    ipcRenderer.on(AgentIpcChannels.BROWSER_BOOKMARK_SHORTCUT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.BROWSER_BOOKMARK_SHORTCUT, handler)
    }
  },

  onBrowserNewTabShortcut: (callback: () => void) => {
    const handler = (): void => callback()
    ipcRenderer.on(AgentIpcChannels.BROWSER_NEW_TAB_SHORTCUT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.BROWSER_NEW_TAB_SHORTCUT, handler)
    }
  },

  onGlobalSearchShortcut: (callback: () => void) => {
    const handler = (): void => callback()
    ipcRenderer.on(AgentIpcChannels.GLOBAL_SEARCH_SHORTCUT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.GLOBAL_SEARCH_SHORTCUT, handler)
    }
  },

  onBrowserOpenTab: (callback: (payload: BrowserOpenTabRequest) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, payload: BrowserOpenTabRequest): void => {
      callback(payload)
    }
    ipcRenderer.on(AgentIpcChannels.BROWSER_OPEN_TAB, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.BROWSER_OPEN_TAB, handler)
    }
  },

  onBrowserCertError: (callback: (payload: BrowserCertError) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, payload: BrowserCertError): void => {
      callback(payload)
    }
    ipcRenderer.on(AgentIpcChannels.BROWSER_CERT_ERROR, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.BROWSER_CERT_ERROR, handler)
    }
  },

  onBrowserAudioState: (callback: (payload: BrowserAudioState) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, payload: BrowserAudioState): void => {
      callback(payload)
    }
    ipcRenderer.on(AgentIpcChannels.BROWSER_AUDIO_STATE, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.BROWSER_AUDIO_STATE, handler)
    }
  },

  onBrowserDownloadState: (callback: (payload: BrowserDownloadItem) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, payload: BrowserDownloadItem): void => {
      callback(payload)
    }
    ipcRenderer.on(AgentIpcChannels.BROWSER_DOWNLOAD_STATE, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.BROWSER_DOWNLOAD_STATE, handler)
    }
  },

  closeWindow: () => ipcRenderer.send(AgentIpcChannels.CLOSE_WINDOW),

  // Window state
  ...windowLayoutAPI,
  setWindowChromeColors: (colors: { backgroundColor: string; symbolColor: string }) =>
    ipcRenderer.send(AgentIpcChannels.SET_WINDOW_CHROME_COLORS, colors),
  openSessionWindow: (projectPath: string, sessionId: string, title?: string, position?: { x: number; y: number }) =>
    ipcRenderer.invoke(AgentIpcChannels.OPEN_SESSION_WINDOW, projectPath, sessionId, title, position) as Promise<void>,
  convertWindowToMini: (projectPath: string, sessionId: string, title?: string, steps?: WindowFoldStep[]) =>
    ipcRenderer.invoke(AgentIpcChannels.CONVERT_WINDOW_TO_MINI, projectPath, sessionId, title, steps) as Promise<void>,
  restoreWindowFromMini: () =>
    ipcRenderer.invoke(AgentIpcChannels.RESTORE_WINDOW_FROM_MINI) as Promise<void>,
  getWindowMiniMode: () =>
    ipcRenderer.invoke(AgentIpcChannels.GET_WINDOW_MINI_MODE) as Promise<WindowMiniMode | null>,
  onWindowMiniModeChanged: (callback: (mode: WindowMiniMode | null) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, mode: WindowMiniMode | null): void => {
      callback(mode)
    }
    ipcRenderer.on(AgentIpcChannels.WINDOW_MINI_MODE_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.WINDOW_MINI_MODE_CHANGED, handler)
    }
  },
  startDragPreview: (title: string) =>
    ipcRenderer.invoke(AgentIpcChannels.DRAG_PREVIEW_START, title) as Promise<void>,
  endDragPreview: () =>
    ipcRenderer.invoke(AgentIpcChannels.DRAG_PREVIEW_END) as Promise<void>,
  onDragPreviewUpdate: (callback: (data: { title: string; dark: boolean }) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, data: { title: string; dark: boolean }): void => {
      callback(data)
    }
    ipcRenderer.on(AgentIpcChannels.DRAG_PREVIEW_UPDATE, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.DRAG_PREVIEW_UPDATE, handler)
    }
  },
  onDragPreviewZone: (callback: (zone: 'inside' | 'outside') => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, zone: 'inside' | 'outside'): void => {
      callback(zone)
    }
    ipcRenderer.on(AgentIpcChannels.DRAG_PREVIEW_ZONE, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.DRAG_PREVIEW_ZONE, handler)
    }
  },
  setWindowAlwaysOnTop: (value: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.SET_WINDOW_ALWAYS_ON_TOP, value) as Promise<boolean>,
  getTheme: () => ipcRenderer.invoke(AgentIpcChannels.GET_THEME) as Promise<{ mode: ThemeMode; dark: boolean }>,
  setTheme: (mode: ThemeMode) => ipcRenderer.invoke(AgentIpcChannels.SET_THEME, mode) as Promise<void>,
  onThemeChange: (callback: (state: { mode: ThemeMode; dark: boolean }) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, state: { mode: ThemeMode; dark: boolean }): void => callback(state)
    ipcRenderer.on(AgentIpcChannels.THEME_CHANGED, handler)
    return () => { ipcRenderer.removeListener(AgentIpcChannels.THEME_CHANGED, handler) }
  },

  // Git
  getGitBranch: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_BRANCH, folderPath),
  getGitInfo: (folderPath: string, options?: GitInfoOptions) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_INFO, folderPath, options),
  getGitIsRepo: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_IS_REPO, folderPath),
  gitInit: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_INIT, folderPath),
  getGitBranches: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_LIST_BRANCHES, folderPath),
  switchGitBranch: (folderPath: string, branch: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_SWITCH_BRANCH, folderPath, branch),
  createBranch: (folderPath: string, branch: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_CREATE_BRANCH, folderPath, branch),
  /** Is the session's recorded worktree still a usable checkout? See main/git/worktree-alive. */
  worktreeExists: (worktreePath: string, projectPath: string): Promise<boolean> =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_WORKTREE_EXISTS, worktreePath, projectPath),
  getWorktreeInfo: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_WORKTREE_INFO, folderPath),
  getCheckedOutBranches: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_CHECKED_OUT_BRANCHES, folderPath) as Promise<string[]>,
  activateWorktree: (folderPath: string, request: WorktreeActivateRequest | null) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_ACTIVATE_WORKTREE, folderPath, request),
  switchToExistingWorktree: (folderPath: string, wtPath: string, gitBranch: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_SWITCH_WORKTREE, folderPath, wtPath, gitBranch) as Promise<{ ok: true } | { ok: false; error: string }>,
  handoffToLocal: (worktreePath: string, folderPath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_HANDOFF_TO_LOCAL, worktreePath, folderPath) as Promise<WorktreeHandoffResult>,
  getHandoffPreview: (worktreePath: string, folderPath?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_HANDOFF_PREVIEW, worktreePath, folderPath) as Promise<GitDirtyStatus | null>,
  getCheckoutSources: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_CHECKOUT_SOURCES, folderPath) as Promise<CheckoutSourcesInfo>,
  listCheckoutSourceBranches: (folderPath: string, source: CheckoutSource, options?: { fetch?: boolean }) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_CHECKOUT_SOURCE_BRANCHES, folderPath, source, options) as Promise<CheckoutSourceBranchesResult>,
  getLocalBranchSources: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_LOCAL_BRANCH_SOURCES, folderPath) as Promise<Record<string, LocalBranchSource>>,
  checkoutFromSource: (request: CheckoutFromSourceRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_CHECKOUT_FROM_SOURCE, request) as Promise<BranchImportResult>,
  cancelCheckout: (operationId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_CHECKOUT_CANCEL, operationId) as Promise<void>,
  onCheckoutProgress: (callback: (progress: CheckoutProgress) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: CheckoutProgress) => callback(progress)
    ipcRenderer.on(AgentIpcChannels.GIT_CHECKOUT_PROGRESS, handler)
    return () => { ipcRenderer.removeListener(AgentIpcChannels.GIT_CHECKOUT_PROGRESS, handler) }
  },
  assignBranch: (folderPath: string, worktreePath: string, name: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_ASSIGN_BRANCH, folderPath, worktreePath, name) as Promise<WorktreeAssignResult>,

  getGitStatusFiles: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_STATUS_FILES, folderPath),
  getGitLog: (folderPath: string, query?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_LOG, folderPath, query),
  listGitMentionRefs: (folderPath: string, kind: GitMentionRefKind, query?: string): Promise<GitMentionRefsResult> =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_MENTION_REFS, folderPath, kind, query),
  listGitMentionRefsBatch: (
    folderPath: string,
    kinds: readonly GitMentionRefKind[],
    query?: string,
    perKindLimit?: number,
  ): Promise<GitMentionRefsResult> =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_MENTION_REFS_BATCH, folderPath, kinds, query, perKindLimit),
  getGitMentionCapabilities: (folderPath: string, refresh?: boolean): Promise<GitMentionCapabilities> =>
    refresh
      ? ipcRenderer.invoke(AgentIpcChannels.GIT_MENTION_CAPABILITIES, folderPath, true)
      : ipcRenderer.invoke(AgentIpcChannels.GIT_MENTION_CAPABILITIES, folderPath),
  getGitHubRefStates: (
    folderPath: string,
    repoIdentity: string | null | undefined,
    refs: ReadonlyArray<{ kind: GitHubRefKind; number: string }>,
  ): Promise<Record<string, GitHubItemState>> =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_REF_STATES, folderPath, repoIdentity, refs),
  getGitDiffFile: (folderPath: string, filePath: string, staged: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_DIFF_FILE, folderPath, filePath, staged),
  getReviewPatch: (detail: unknown, offset: number) =>
    ipcRenderer.invoke(AgentIpcChannels.REVIEW_GET_PATCH, detail, offset),
  getReviewSession: (sessionId: string, folderPath: string, fallbackMessages?: unknown[], selection?: unknown) =>
    ipcRenderer.invoke(AgentIpcChannels.REVIEW_GET_SESSION, sessionId, folderPath, fallbackMessages, selection),
  getReviewWorkspace: (folderPath: string, filter?: unknown) =>
    ipcRenderer.invoke(AgentIpcChannels.REVIEW_GET_WORKSPACE, folderPath, filter),
  getReviewFileContents: (folderPath: string, filePath: string, diskOnly?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.REVIEW_GET_FILE_CONTENTS, folderPath, filePath, diskOnly),
  getSessionProject: (sessionId: string): Promise<string | null> =>
    ipcRenderer.invoke(AgentIpcChannels.SESSION_PROJECT, sessionId),
  readProjectFile: (folderPath: string, filePath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.READ_PROJECT_FILE, folderPath, filePath),
  statPreviewFile: (root: string, filePath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.STAT_PREVIEW_FILE, root, filePath),
  composeUsdzPreview: (bytes: Uint8Array, selections: Record<string, string>) =>
    ipcRenderer.invoke(AgentIpcChannels.COMPOSE_USDZ_PREVIEW, bytes, selections),
  listDeviceModels: () => ipcRenderer.invoke(AgentIpcChannels.LIST_DEVICE_MODELS),
  loadDeviceModel: (model: string, color?: string) => ipcRenderer.invoke(AgentIpcChannels.LOAD_DEVICE_MODEL, model, color),
  setUnsavedEditorBuffer: (filePath: string, content: string | null) =>
    ipcRenderer.invoke(AgentIpcChannels.ACP_SET_UNSAVED_BUFFER, filePath, content),
  getFileTree: (folderPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_FILE_TREE, folderPath),
  listDir: (folderPath: string, dirRelPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.GIT_LIST_DIR, folderPath, dirRelPath),

  // Session history
  getComposerDrafts: () =>
    ipcRenderer.invoke(AgentIpcChannels.COMPOSER_DRAFTS_GET) as Promise<Record<string, Record<string, unknown>>>,
  publishComposerDraft: (sessionId: string, patch: Record<string, unknown>) =>
    ipcRenderer.send(AgentIpcChannels.COMPOSER_DRAFT_PUBLISH, sessionId, patch),
  onComposerDraftChanged: (callback: (sessionId: string, patch: Record<string, unknown>) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, sessionId: string, patch: Record<string, unknown>) => callback(sessionId, patch)
    ipcRenderer.on(AgentIpcChannels.COMPOSER_DRAFT_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.COMPOSER_DRAFT_CHANGED, handler)
    }
  },


  trace: (source: string, type: string, data: unknown, tag?: string) => {
    ipcRenderer.send(AgentIpcChannels.TRACE, source, type, data, tag)
  },

  submitToolIntercept: (callId: string, userInput: Record<string, unknown>) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_SUBMIT, callId, userInput),
  cancelToolIntercept: (callId: string, reason?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_CANCEL, callId, reason),
  onToolInterceptOpen: (callback: (req: MiniAppToolInterceptOpenRequest) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, req: MiniAppToolInterceptOpenRequest) => callback(req)
    ipcRenderer.on(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN, handler)
  },
  onToolInterceptClear: (callback: (projectDir: string, callIds: string[]) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, projectDir: string, callIds: string[]) => callback(projectDir, callIds)
    ipcRenderer.on(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_CLEAR, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_CLEAR, handler)
  },

  // Remote control
  getRelayStatus: () =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_GET_RELAY_STATUS) as Promise<boolean>,
  getLanStatus: () =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_GET_LAN_STATUS) as Promise<boolean>,
  getHostname: () =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_GET_HOSTNAME) as Promise<string>,
  getRemoteConfig: () =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_GET_CONFIG),
  saveRemoteConfig: (config: RemoteDeviceConfig) =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_SAVE_CONFIG, config),
  onRecentFoldersChanged: (callback: (folders: unknown[]) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, folders: unknown[]): void => {
      callback(folders)
    }
    ipcRenderer.on(AgentIpcChannels.RECENT_FOLDERS_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.RECENT_FOLDERS_CHANGED, handler)
    }
  },

  onClientRegistered: (callback: (info: { deviceName: string }) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, info: { deviceName: string }): void => {
      callback(info)
    }
    ipcRenderer.on(AgentIpcChannels.REMOTE_CLIENT_REGISTERED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.REMOTE_CLIENT_REGISTERED, handler)
    }
  },
  listPairedDevices: () =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_LIST_PAIRED),
  removePairedDevice: (id: string) =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_REMOVE_PAIRED, id),
  setPairedDeviceEnabled: (id: string, enabled: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_SET_PAIRED_ENABLED, id, enabled),
  onDeviceStatusChanged: (callback: (device: import('@superone/shared/agent-types').RemoteDeviceStatus) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, device: import('@superone/shared/agent-types').RemoteDeviceStatus): void => {
      callback(device)
    }
    ipcRenderer.on(AgentIpcChannels.REMOTE_DEVICE_STATUS_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.REMOTE_DEVICE_STATUS_CHANGED, handler)
    }
  },
  onUploadProgress: (callback: (progress: import('@superone/shared/agent-types').MobileUploadProgress) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, progress: import('@superone/shared/agent-types').MobileUploadProgress): void => {
      callback(progress)
    }
    ipcRenderer.on(AgentIpcChannels.REMOTE_UPLOAD_PROGRESS, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.REMOTE_UPLOAD_PROGRESS, handler)
    }
  },
  startPairing: (): Promise<{ channelId: string; tempKeyHex: string; relayUrl: string }> =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_START_PAIRING),
  confirmPairing: (code: string, deviceName?: string): Promise<void> =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_CONFIRM_PAIRING, code, deviceName),
  cancelPairing: (): Promise<void> =>
    ipcRenderer.invoke(AgentIpcChannels.REMOTE_CANCEL_PAIRING),
  onPairingCodeReceived: (callback: (info: { code: string; deviceName: string }) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, info: { code: string; deviceName: string }): void => {
      callback(info)
    }
    ipcRenderer.on(AgentIpcChannels.REMOTE_PAIRING_CODE_RECEIVED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.REMOTE_PAIRING_CODE_RECEIVED, handler)
    }
  },
  onPairingExpired: (callback: () => void) => {
    const handler = (): void => { callback() }
    ipcRenderer.on(AgentIpcChannels.REMOTE_PAIRING_EXPIRED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.REMOTE_PAIRING_EXPIRED, handler)
    }
  },
  onPairingAlreadyPaired: (callback: (info: { deviceName: string }) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, info: { deviceName: string }): void => { callback(info) }
    ipcRenderer.on(AgentIpcChannels.REMOTE_PAIRING_ALREADY_PAIRED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.REMOTE_PAIRING_ALREADY_PAIRED, handler)
    }
  },
  onRelayStatusChanged: (callback: (connected: boolean) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, connected: boolean): void => { callback(connected) }
    ipcRenderer.on(AgentIpcChannels.REMOTE_RELAY_STATUS, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.REMOTE_RELAY_STATUS, handler)
    }
  },
  onLanStatusChanged: (callback: (active: boolean) => void) => {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, active: boolean): void => { callback(active) }
    ipcRenderer.on(AgentIpcChannels.REMOTE_LAN_STATUS, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.REMOTE_LAN_STATUS, handler)
    }
  },

  widgetIframeReady: (widgetId: string): Promise<void> =>
    ipcRenderer.invoke(AgentIpcChannels.WIDGET_IFRAME_READY, widgetId),

  saveWidgetTemplate: (projectPath: string | null, input: import('@superone/shared/agent-types').SaveWidgetTemplateRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.WIDGET_SAVE_TEMPLATE, projectPath, input) as Promise<import('@superone/shared/agent-types').SavedWidgetTemplate>,

  // Automations
  listAutomations: (projectPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.AUTOMATIONS_LIST, projectPath) as Promise<import('@superone/shared/agent-types').Automation[]>,

  listAllAutomations: () =>
    ipcRenderer.invoke(AgentIpcChannels.AUTOMATIONS_LIST_ALL) as Promise<import('@superone/shared/agent-types').Automation[]>,

  createAutomation: (projectPath: string, data: import('@superone/shared/agent-types').CreateAutomationRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.AUTOMATIONS_CREATE, projectPath, data) as Promise<import('@superone/shared/agent-types').Automation>,

  updateAutomation: (id: string, data: import('@superone/shared/agent-types').UpdateAutomationRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.AUTOMATIONS_UPDATE, id, data) as Promise<import('@superone/shared/agent-types').Automation | undefined>,

  deleteAutomation: (id: string) =>
    ipcRenderer.invoke(AgentIpcChannels.AUTOMATIONS_DELETE, id) as Promise<boolean>,

  runAutomationNow: (id: string) =>
    ipcRenderer.invoke(AgentIpcChannels.AUTOMATIONS_RUN_NOW, id) as Promise<void>,

  listWebhooks: () =>
    ipcRenderer.invoke(AgentIpcChannels.WEBHOOKS_LIST) as Promise<import('@superone/shared/agent-types').Webhook[]>,

  getWebhook: (id: string) =>
    ipcRenderer.invoke(AgentIpcChannels.WEBHOOKS_GET, id) as Promise<import('@superone/shared/agent-types').WebhookDetail | null>,

  createWebhook: (data: import('@superone/shared/agent-types').CreateWebhookRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.WEBHOOKS_CREATE, data) as Promise<import('@superone/shared/agent-types').Webhook>,

  updateWebhook: (id: string, data: import('@superone/shared/agent-types').UpdateWebhookRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.WEBHOOKS_UPDATE, id, data) as Promise<import('@superone/shared/agent-types').Webhook | undefined>,

  deleteWebhook: (id: string) =>
    ipcRenderer.invoke(AgentIpcChannels.WEBHOOKS_DELETE, id) as Promise<boolean>,

  setWebhookSecret: (webhookId: string, name: string, value?: string, generate?: boolean) =>
    ipcRenderer.invoke(AgentIpcChannels.WEBHOOKS_SET_SECRET, webhookId, name, value, generate) as Promise<{ ok: boolean; name: string; value: string }>,

  deleteWebhookSecret: (webhookId: string, name: string) =>
    ipcRenderer.invoke(AgentIpcChannels.WEBHOOKS_DELETE_SECRET, webhookId, name) as Promise<boolean>,

  listWebhookDeliveries: (webhookId: string, opts?: { limit?: number; cursor?: string }) =>
    ipcRenderer.invoke(AgentIpcChannels.WEBHOOKS_LIST_DELIVERIES, webhookId, opts) as Promise<import('@superone/shared/agent-types').WebhookDeliveriesPage>,

  testWebhook: (input: import('@superone/shared/agent-types').WebhookTestRequest) =>
    ipcRenderer.invoke(AgentIpcChannels.WEBHOOKS_TEST, input) as Promise<import('@superone/shared/agent-types').WebhookTestResult>,

  onWebhooksChanged: (callback: (event: { webhookId?: string }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: { webhookId?: string }) => callback(event)
    ipcRenderer.on(AgentIpcChannels.WEBHOOKS_CHANGED, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.WEBHOOKS_CHANGED, handler)
  },

  onAutomationEvent: (callback: (event: { automationId: string; status: string; sessionId?: string; error?: string; projectPath?: string }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: { automationId: string; status: string; sessionId?: string; error?: string; projectPath?: string }) => callback(event)
    ipcRenderer.on(AgentIpcChannels.AUTOMATIONS_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.AUTOMATIONS_EVENT, handler)
    }
  },

  onAutomationsChanged: (callback: (event: { projectPath?: string }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: { projectPath?: string }) => callback(event ?? {})
    ipcRenderer.on(AgentIpcChannels.AUTOMATIONS_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(AgentIpcChannels.AUTOMATIONS_CHANGED, handler)
    }
  },
}

import type { MiniAppEntry, MiniAppHostLogEvent, MiniAppInstallMeta, MiniAppToolInterceptOpenRequest, DevRegistryEntry, DevRegistryView } from '@superone/shared/miniapp-types'

const miniappAPI = {
  list: (projectDir?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_LIST, projectDir) as Promise<Array<MiniAppEntry & { originHost?: string }>>,

  open: (appId: string, projectDir: string, sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_OPEN, appId, projectDir, sessionId),

  close: (appId: string, projectDir: string, sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_CLOSE, appId, projectDir, sessionId),

  authorize: (appIds: string[], projectDir: string, sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_AUTHORIZE, appIds, projectDir, sessionId) as Promise<string[]>,

  unauthorize: (appIds: string[], projectDir: string, sessionId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_UNAUTHORIZE, appIds, projectDir, sessionId),

  startDrag: (
    projectDir: string,
    appId: string,
    paths: string[],
    iconOpts?: { png: ArrayBuffer; scaleFactor?: number },
  ) => ipcRenderer.send(AgentIpcChannels.MINIAPP_START_DRAG, projectDir, appId, paths, iconOpts),

  showItemInFolder: (projectDir: string, appId: string, path: string) =>
    ipcRenderer.send(AgentIpcChannels.MINIAPP_SHOW_ITEM_IN_FOLDER, projectDir, appId, path),

  getPreloadPath: () =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_GET_PRELOAD_PATH) as Promise<string>,

  hostPostMessage: (projectDir: string, appId: string, payload: unknown) =>
    ipcRenderer.send(AgentIpcChannels.MINIAPP_HOST_POST_MESSAGE, { projectDir, appId, payload }),

  onHostMessage: (callback: (event: { appId: string; projectDir: string; payload: unknown }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: { appId: string; projectDir: string; payload: unknown }) => callback(event)
    ipcRenderer.on(AgentIpcChannels.MINIAPP_HOST_MESSAGE, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.MINIAPP_HOST_MESSAGE, handler)
  },

  onHostLog: (callback: (event: MiniAppHostLogEvent) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: MiniAppHostLogEvent) => callback(event)
    ipcRenderer.on(AgentIpcChannels.MINIAPP_HOST_LOG, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.MINIAPP_HOST_LOG, handler)
  },

  onHostAction: (
    handler: (request: { requestId: string; appId: string; projectDir: string; action: string; args: Record<string, unknown> }) => void,
  ) => {
    const listener = (_e: Electron.IpcRendererEvent, request: { requestId: string; appId: string; projectDir: string; action: string; args: Record<string, unknown> }) => handler(request)
    ipcRenderer.on(AgentIpcChannels.MINIAPP_HOST_ACTION, listener)
    return () => ipcRenderer.removeListener(AgentIpcChannels.MINIAPP_HOST_ACTION, listener)
  },

  hostActionResult: (requestId: string, result?: unknown, error?: string) =>
    ipcRenderer.send(AgentIpcChannels.MINIAPP_HOST_ACTION_RESULT, { requestId, result, error }),

  notifyContextConsumed: (appIds: string[]) =>
    ipcRenderer.send(AgentIpcChannels.MINIAPP_CONTEXT_CONSUMED, appIds),

  hostList: () =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_HOST_LIST),

  devServer: (appId: string): Promise<string | null> =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_DEV_SERVER, appId),

  hostStop: (projectDir: string, appId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_HOST_STOP, projectDir, appId),

  onHostState: (callback: (hosts: unknown[]) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { hosts: unknown[] }) => callback(data.hosts)
    ipcRenderer.on(AgentIpcChannels.MINIAPP_HOST_STATE, handler)
    return () => ipcRenderer.removeListener(AgentIpcChannels.MINIAPP_HOST_STATE, handler)
  },

  detectDev: (projectDir: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_DETECT_DEV, projectDir) as Promise<MiniAppEntry[]>,

  onDevAppReady: (callback: (projectDir: string, appId: string) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, projectDir: string, appId: string) =>
      callback(projectDir, appId)
    ipcRenderer.on('miniapp:dev-app-ready', handler)
    return () => ipcRenderer.removeListener('miniapp:dev-app-ready', handler)
  },

  preview: (s1appPath: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_PREVIEW, s1appPath),

  confirmInstall: (tempDir: string, projectDir?: string, preapprovedTools?: string[]) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_CONFIRM_INSTALL, tempDir, projectDir, preapprovedTools),

  cancelInstall: (tempDir: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_CANCEL_INSTALL, tempDir) as Promise<void>,

  uninstall: (appId: string, installDir?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_UNINSTALL, appId, installDir) as Promise<void>,

  pack: (appDir: string, outputDir: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_PACK, appDir, outputDir),

  getInstallMeta: (appId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_GET_INSTALL_META, appId) as Promise<MiniAppInstallMeta | null>,

  getPreapproved: (appId: string) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_GET_PREAPPROVED, appId) as Promise<string[]>,

  setPreapproved: (appId: string, tools: string[]) =>
    ipcRenderer.invoke(AgentIpcChannels.MINIAPP_SET_PREAPPROVED, appId, tools) as Promise<void>,

  devRegistry: {
    list: () =>
      ipcRenderer.invoke(AgentIpcChannels.MINIAPP_DEV_REGISTRY_LIST) as Promise<DevRegistryView[]>,
    add: () =>
      ipcRenderer.invoke(AgentIpcChannels.MINIAPP_DEV_REGISTRY_ADD) as Promise<DevRegistryEntry | null>,
    remove: (appId: string, cascade?: boolean) =>
      ipcRenderer.invoke(AgentIpcChannels.MINIAPP_DEV_REGISTRY_REMOVE, appId, cascade) as Promise<void>,
    install: (appId: string, scope: 'user' | 'project', projectDir?: string, force?: boolean) =>
      ipcRenderer.invoke(AgentIpcChannels.MINIAPP_DEV_REGISTRY_INSTALL, appId, scope, projectDir, force) as Promise<{ installDir: string }>,
    uninstall: (appId: string, scope: 'user' | 'project', projectDir?: string) =>
      ipcRenderer.invoke(AgentIpcChannels.MINIAPP_DEV_REGISTRY_UNINSTALL, appId, scope, projectDir) as Promise<void>,
    setEnabled: (appId: string, scope: 'user' | 'project', enabled: boolean, projectDir?: string) =>
      ipcRenderer.invoke(AgentIpcChannels.MINIAPP_DEV_REGISTRY_SET_ENABLED, appId, scope, enabled, projectDir) as Promise<void>,
    revealSource: (appId: string) =>
      ipcRenderer.invoke(AgentIpcChannels.MINIAPP_DEV_REGISTRY_REVEAL_SOURCE, appId) as Promise<void>,
  },

  registerOrigin: (input: { environmentId: string; projectId: string | null; appId: string; isDev?: boolean; devServerPort?: number }) =>
    ipcRenderer.invoke('miniapp:register-origin', input) as Promise<{ originHost: string; partition: string }>,

  envList: (environmentId: string | undefined, projectId: string | null) =>
    ipcRenderer.invoke('miniapp:env-list', environmentId, projectId) as Promise<Array<MiniAppEntry & { isDev: boolean; devServerPort?: number; originHost?: string }>>,

  envOpen: (input: { environmentId?: string; projectId: string | null; appId: string; clientId: string; sessionId?: string }) =>
    ipcRenderer.invoke('miniapp:env-open', input) as Promise<{ host: unknown; entry: MiniAppEntry & { isDev: boolean; devServerPort?: number }; originHost: string; partition: string }>,

  envClose: (input: { environmentId?: string; projectId: string | null; appId: string; clientId: string; sessionId?: string }) =>
    ipcRenderer.invoke('miniapp:env-close', input) as Promise<void>,

  envRpc: (input: { environmentId?: string; projectId: string | null; appId: string; clientId: string; sessionId?: string; invocationId: string; method: string; params?: unknown }) =>
    ipcRenderer.invoke('miniapp:env-rpc', input) as Promise<unknown>,

  envRpcCancel: (input: { environmentId?: string; projectId: string | null; appId: string; invocationId: string }) =>
    ipcRenderer.invoke('miniapp:env-rpc-cancel', input) as Promise<void>,

  envHostList: (environmentId?: string) =>
    ipcRenderer.invoke('miniapp:env-host-list', environmentId) as Promise<unknown[]>,

  envHostStop: (input: { environmentId?: string; projectId: string | null; appId: string }) =>
    ipcRenderer.invoke('miniapp:env-host-stop', input) as Promise<void>,

  envHostRestart: (input: { environmentId?: string; projectId: string | null; appId: string }) =>
    ipcRenderer.invoke('miniapp:env-host-restart', input) as Promise<unknown>,

  envDevServer: (input: { environmentId?: string; projectId: string | null; appId: string }) =>
    ipcRenderer.invoke('miniapp:env-dev-server', input) as Promise<{ running: boolean; port?: number; origin?: string }>,

  envInterceptSubmit: (input: { environmentId?: string; sessionId: string; callId: string; userInput: Record<string, unknown> }) =>
    ipcRenderer.invoke('miniapp:env-intercept-submit', input) as Promise<void>,

  envInterceptCancel: (input: { environmentId?: string; sessionId: string; callId: string; reason?: string }) =>
    ipcRenderer.invoke('miniapp:env-intercept-cancel', input) as Promise<void>,

  envUploadPreview: (input: { environmentId?: string; s1appPath: string }) =>
    ipcRenderer.invoke('miniapp:env-upload-preview', input) as Promise<unknown>,

  downloadFile: (input: { environmentId?: string; projectId: string | null; appId: string; path: string; suggestedName?: string }) =>
    ipcRenderer.invoke('miniapp:download-file', input) as Promise<{ savedPath: string | null; cancelled: boolean }>,

  remoteDragUrl: (input: { environmentId: string; projectId: string | null; appId: string; path: string }) =>
    ipcRenderer.invoke('miniapp:remote-drag-url', input) as Promise<{ downloadUrl: string; fileName: string; contentType: string }>,

  onEnvEvent: (callback: (payload: { environmentId: string; projectId: string | null; appId: string; event: { type: 'miniapp_event'; event: string; payload?: unknown; targetClientId?: string } }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: { environmentId: string; projectId: string | null; appId: string; event: { type: 'miniapp_event'; event: string; payload?: unknown; targetClientId?: string } }) => callback(payload)
    ipcRenderer.on('miniapp:env-event', handler)
    return () => ipcRenderer.removeListener('miniapp:env-event', handler)
  },

  onRemoteUiAction: (callback: (payload: { toolName: 'miniapp_open' | 'miniapp_dev_preview' | 'miniapp_dev_reload'; sessionId: string; args: Record<string, unknown>; originHost?: string; partition?: string }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: { toolName: 'miniapp_open' | 'miniapp_dev_preview' | 'miniapp_dev_reload'; sessionId: string; args: Record<string, unknown>; originHost?: string; partition?: string }) => callback(payload)
    ipcRenderer.on('miniapp:remote-ui-action', handler)
    return () => ipcRenderer.removeListener('miniapp:remote-ui-action', handler)
  },
}

// Listens from preload load, before the renderer's automation host exists.
const automationCalls = createAutomationCallInbox()
ipcRenderer.on(AgentIpcChannels.BROWSER_AUTOMATION_CALL, (_e, call: BrowserAutomationCall) => automationCalls.deliver(call))

const browserHostAPI = {
  onAutomationCall: (callback: (req: BrowserAutomationCall) => void) => automationCalls.subscribe(callback),
  sendAutomationResult: (callId: string, ok: boolean, result?: unknown, error?: string) =>
    ipcRenderer.invoke(AgentIpcChannels.BROWSER_AUTOMATION_RESULT, callId, ok, result, error),
}

declare global {
  interface Window {
    electron: typeof electronAPI
    agent: typeof agentAPI
    terminal: typeof terminalAPI
    app: typeof appAPI
    environment: typeof environmentAPI
    miniapp: typeof miniappAPI
    browserHost: typeof browserHostAPI
    superonePlugin: typeof superonePluginAPI
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('agent', agentAPI)
    contextBridge.exposeInMainWorld('terminal', terminalAPI)
    contextBridge.exposeInMainWorld('app', appAPI)
    contextBridge.exposeInMainWorld('environment', environmentAPI)
    contextBridge.exposeInMainWorld('miniapp', miniappAPI)
    contextBridge.exposeInMainWorld('browserHost', browserHostAPI)
    contextBridge.exposeInMainWorld('superonePlugin', superonePluginAPI)
  } catch (error) {
    console.error(error)
  }
} else {
  window.electron = electronAPI
  window.agent = agentAPI
  window.terminal = terminalAPI
  window.app = appAPI
  window.environment = environmentAPI
  window.miniapp = miniappAPI
  window.browserHost = browserHostAPI
  window.superonePlugin = superonePluginAPI
}
