import { useMobileVoice } from '../voice/use-mobile-voice'
import type { VoiceCapability } from '@superone/shared/realtime-voice'
import { sessionCreationOptions } from './session-creation-options'
import { voicePresentation } from '../voice/voice-presentation'
import { lookupSessionLinkMetadata, resolveSessionLink, sessionLinkBaseClient, type SessionLinkPreparation, type ResolvedSessionLink } from '../session-link-navigation'
import { readConnectionWorkspace, readProjects } from '../connection-workspace'
import { harnessFallbackFor, harnessOptionsForEnvironment } from '../environment-harness-options'
import { useEnvironmentHarnessOptions } from './use-environment-harness-options'
import { activatePreparedSessionLink } from '../session-link-transition'
import { hostProjectRoot, projectRpc, operateProjectSession } from '../project-rpc'
import { runtimeSessionRef } from '../runtime-session-rpc'
import type { SessionRef } from '@superone/shared/environment/refs'
import { openWidgetInputRequest } from '../widget-input-request'
import { setComposerConnection } from '../widget-composer-client'
import { findMcpAppAttachment } from '@superone/shared/mcp-apps-state'
import { invokeModUi } from '../mod-ui'
import { mobileModClientId } from '@superone/shared/mod-ui'
import { isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { codexBorderReminder, composerBorderReminder, composerMode, type ComposerBorderReminder } from '@superone/shared/composer-mode'
import type { CodexReasoningEffort } from '@superone/shared/agent-types'
import type { McpAppContextAttachment } from '@superone/shared/mcp-app-model-context'
import { PersistedWorkspace } from '../persisted-workspace'
import { composerDraftFromMessage } from '../composer-message-content'
import { networkLedger } from '../network-ledger'
import type { AgentEvent, RemoteSystemInfo } from '@superone/shared/agent-types'
import { invalidateGitResources, peekGitResource, requestGitResource } from '../git-resource-cache'
import { validateTurnAttachments } from '@superone/shared/attachment-validation'
import { refreshSessionCatalog } from '../session-catalog-refresh'
import { useNativeInputRequests } from './use-native-input-requests'
import { useComposerSend } from './use-composer-send'
import { useScheduledSend } from './use-scheduled-send'
import { useMcpAppFullscreen } from './use-mcp-app-fullscreen'
import { useTranscriptSync } from './use-transcript-sync'
import { useComposerQuoteUi } from './use-composer-quote-ui'
import { EMPTY_COMPOSER_QUOTES, hasComposerQuotes, quotesForSend, quotesFromMessage } from '../composer-quotes'
import { messageContextSuffix } from '@superone/shared/message-context-text'
import { useSessionIndicators } from './use-session-indicators'
import { useSessionContinuationHint } from './use-session-continuation-hint'
import { usePredecessorTranscript } from './use-predecessor-transcript'
import {
  continuationComposer,
  continuationReminderSuffix,
  priorContinuationComposer,
  type ContinuationHarnessTarget,
} from '../session-continuation'
import { SessionHandoffComposer } from '../prompts/SessionHandoffComposer'
import { useKeyboardVisible } from '../ui/use-keyboard-visible'
import { DeletingSessionsContext, SendingSessionContext, SessionActivityContext, useWorkspaceActivity } from './use-session-activity'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { StatusBar } from 'expo-status-bar'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { useCameraPermissions, type BarcodeScanningResult } from 'expo-camera'
import { BackHandler, Linking, useWindowDimensions, View } from 'react-native'
import { StatusBanner } from '../ui/status-banner'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'
import type { HostInbound, HostOutbound, PredecessorTranscriptState } from '@superone/chat-view'
import {
  checkRelayDesktopOnline, hostLinkOf, loadPairings, OutdatedDesktopPairingError, parseLanHostPort, parsePairQr, RelayClient,
  DesktopUpgradeRequiredError, RestoreRejectedError, savePairings, startPairingHandshake, upsertPairing, type HostLink, type SavedPairing,
} from '@superone/relay-client'
import type {
  ChatMessage, GitDirtyStatus, HarnessId, ImageAttachment, PermissionRequest,
  PlanApprovalRequest, RemoteHarnessOption,
  SandboxMode, SessionAgentProfile, SessionForkMode, SessionForkResult, TodoItem, WorktreeAssignResult,
  WorktreeHandoffResult, WorktreeInfo,
} from '@superone/shared/agent-types'
import { resolveRingContextWindow, SESSION_AGENT_LAUNCHES_FIELD } from '@superone/shared/agent-types'
import { selectedCatalogContextWindow } from '@superone/shared/model-option-params'
import { ChatRuntime } from '../runtime'
import { mcpMentionContentForModel, previewMcpMention } from '../mention-search'
import { openedSessionSelection } from '../session-restore-selection'
import { TerminalRuntime, type TerminalUi } from '../terminal-runtime'
import { randomId } from '../ids'
import { newMessageId } from '@superone/shared/message-id'
import { composerQueuedSendFields } from '../queued-send'
import { useQueuedSteerCapabilities } from '../use-queued-steer-capabilities'
import { mentionInsertText } from '../mentions'
import { McpPanel } from '../ui/mcp-panel'
import { AddDirScreen } from '../screens/add-dir-screen'
import { CollabRequestScreen } from '../screens/collab-request-screen'
import { WorkflowsPanel } from '../ui/workflows-panel'
import { workflowRunRows } from '../workflow-runs'
import { requestMcpServers, type McpServerRow } from '../mcp-status'
import { forgetEnvironmentMethods } from '../environment-methods'
import { mentionTokenFromItem } from '../mention-selection'
import { isPairingQrInput, isPhoneMeshJoinInput, normalizePairingInput } from '../pairing-input'
import { parsePhoneMeshJoinQr, startPhoneMeshJoin } from '../mesh-join'
import { movableDesktops, parseDesktopInviteQr, readPhoneMeshKeys, signDesktopJoinInstruction, type DesktopInviteQr, type PhoneMeshKeys, type RosterMemberView } from '../mesh-move'
import { MeshJoinDesktopSheet } from '../screens/mesh-join-desktop-sheet'
import { desktopPairQrKind } from '@superone/relay-client/desktop-pair'
import { usePairingDeepLink } from '../pairing-deep-link'
import { shouldSubmitFromKeyboard } from '../composer-state'
import { replaceFirstLine } from '../composer-first-line'
import { CHAT_VIEW_STATE_KEY, parseStoredChatViewStates, restoredChatWindow, type ChatViewState } from '../chat-view-state'
import { composerDraftKey, EMPTY_SESSION_COMPOSER, SessionComposerDrafts, type SessionComposerSnapshot } from '../composer-session-drafts'
import { useComposerDraft } from './use-composer-draft'
import { useMobileDraftSession } from './use-mobile-draft-session'
import { EMPTY_COMPOSER_DRAFT } from '../composer-draft-state'
import { useComposerSuggestions } from './use-composer-suggestions'
import { useMobileStyles, useMobileTheme } from '../theme/context'
import { mobileWebViewTheme } from '../theme/tokens'
import { harnessSupportsAdditionalDirs, harnessSupportsFork } from '../provider-state'
import { isManualRecapCommand, shouldInterceptGrokRecap } from '../recap-command'
import { resolveGoalCapability } from '@superone/shared/harness/harness-capabilities'
import { goalComposerAction } from '@superone/shared/session-goal'
import { sessionGoalTransitions, type GoalTransitions } from '../session-goal-actions'
import { useAutoRecap } from './use-auto-recap'
import { sandboxInfoFromMode } from '@superone/shared/harness/harness-sandbox'
import { suggestionHarnessKey } from '@superone/shared/suggestion-harness-order'
import { fileBrowserHome, joinRemotePath, parentRemotePath, resolveRemoteFilePath, type FileBrowserMode } from '../shell-state'
import { getMobileDeviceName } from '../mobile-device-name'
import { loadOrCreateMobileId, mobileKv } from '../storage'
import {
  addPhoneMeshTargets,
  loadPhoneMeshes,
  removePhoneMesh,
  renamePhoneMesh,
  storedPhoneMeshCredential,
  updatePhoneMeshMetadata,
  type StoredPhoneMesh,
} from '../mesh-channel'
import { meshContainsPairing, meshLabel, meshStatusOf, orderedMeshConnectCandidates, orphanedMeshPairingIds } from '../mesh-list'
import { EXPERIMENTAL_MESH_STORAGE_KEY, experimentalMeshFromStored, experimentalMeshStoredValue } from '../mesh-setting'
import { registerFatalChatViewError } from '../chat-view-recovery'
import { makeDirectory } from '../node-project-files'
import { pickAndUploadProjectFile, pickChatDocument, pickChatImages, pickChatPdf, showAttachmentMenu } from '../attachments'
import { ConnectedAppSettingsScreen } from '../screens/app-settings-screen'
import { describeSessionGit } from '../session-git-status'
import {
  LOCAL_WORKTREE_SELECTION,
  worktreeSelectionError,
  type NewSessionWorktreeSelection,
} from '../worktree-state'
import { foldGlassBottomInset, foldableContentInsets, isFoldedCoverWindow, isInnerFoldableWindow, shouldUseTabletMultiPane, workspaceSidebarWidth } from '../layout-state'
import { useHingePosture } from '../hinge-state'
import { WorkspaceSidebar } from './workspace-sidebar'
import { environmentListChanged, projectListChanged, sessionListChanges, type SessionListRow as SessionRow } from '../session-list-state'
import { WorkspaceListCache } from '../workspace-list-cache'
import { injectHostMessage as inject, resolveNativeRequest, type NativeActionPorts } from '../native-actions'
import { useSuggestedTaskLaunch } from './use-suggested-task-launch'
import { SuggestedTaskLaunchSheet } from '../screens/suggested-task-launch-sheet'
import { createMediaPorts } from '../media-ports'
import { cacheDownload, cacheMcpAppDownload, type CachedDownload } from '../mcp-app-downloads'
import type { ReconnectController } from '../reconnect-controller'
import { createMobileRelayConnection } from '../mobile-relay-connection'
import { retireMobileConnection } from '../mobile-connection-lifecycle'
import { isAbortError, SessionTransition, SessionTransitionSupersededError } from '../session-transition'
import { findSession, readProjectSessions } from './workspace-data'
import { useRemoteDirectory } from './use-remote-directory'
import { useProjectGitStatus } from './use-project-git-status'
import { useProjectGitInfo } from './use-project-git-info'
import { useComposerUsage } from './use-harness-usage'
import { useFileSearch } from './use-file-search'
import { completeTypedPath, usePathAutocomplete } from './use-path-autocomplete'
import { useAdditionalDirs } from './use-additional-dirs'
import { collabRequestOf, useCollabRequest } from './use-collab-request'
import { useFilePreview } from './use-file-preview'
import { usePromptCollapse } from './use-prompt-collapse'
import { collapsedPendingPrompts } from '../pending-prompt-state'
import { clearFilePreviewCache } from '../file-preview-cache-store'
import { sessionTranscriptCache } from '../session-transcript-cache'
import { loadInlineImage } from '../inline-images'
import { loadTextFile } from '../text-files'
import { loadVideoPoster } from '../video-posters'
import { cachedLinkFavicon, requestLinkFavicon } from '../link-favicons'
import { mcpAppToolsContentForModel, requestMcpApp } from '../mcp-apps'
import { NewFolderSheet } from '../prompts/NewFolderSheet'
import { FileFinderView } from '../screens/file-finder-view'
import { leaveMobileSession, sessionRemovalStatus } from '../session-exit'
import type { Project } from '../project-types'
import { BranchScreen } from '../screens/branch-screen'
import { ProjectPickerScreen } from '../screens/project-picker-screen'
import { SessionSearchScreen } from '../screens/session-search-screen'
import { AddProjectScreen } from '../screens/add-project-screen'
import { WorktreeScreen } from '../screens/worktree-screen'
import { errorMessage, isTransientChannelStatus, runUiAction, runUiActionResult } from '../ui-action'
import { FilesScreen } from '../screens/files-screen'
import { ChatScreen } from '../screens/chat-screen'
import { PairingsScreen } from '../screens/pairings-screen'
import { ConnectedTerminal } from './connected-terminal'
import { MobileNavigator, type AddProjectOrigin, type FilesOrigin, type MobileRoute as Screen, type SettingsOrigin } from './mobile-navigator'
import { MobileHeader, mobileHeaderTitle, showsMobileHeader } from './mobile-header'
import { useAddProject } from './use-add-project'
import { MobileOverlays } from './mobile-overlays'
import { MobileKeyboardFrame } from './mobile-keyboard-frame'
import { useHarnessSelection } from './use-harness-selection'
import { fetchShellDetails } from './shell-details'
import { subscribeHarnessResources, bindHarnessPersistence, markHarnessResourcesStale, peekHarnessResource, preloadHarnessResources, requestHarnessResource } from '../harness-resource-cache'
import { useReconnectOnForeground } from '../use-reconnect-on-foreground'
import { useTranscriptBackgroundFlush } from '../use-transcript-background-flush'
import { useLatestRef } from '../use-latest-ref'
import { useDepsChanged } from '../use-deps-changed'
import { useDeviceDiscovery } from './use-device-discovery'
import { useDesktopPairing } from './use-desktop-pairing'
import { isFullBleedScreen } from '../layout-state'
import { isReachable, type ReconnectInfo } from '../device-status'
import { logConnection, logRelayEventTypes, logSidebar } from '../relay-debug'
import { useDiagnosticUpload } from './use-diagnostic-upload'
import { usePushRegistration } from './use-push-registration'
import type { PushOpen } from '../push/push-registration'
import { dynamicMentionArtworkRevision, dynamicMentionArtworkSnapshot } from '../ui/mention-dynamic-artwork'
import { loadMcpIcons, mcpIconsRevision, mcpIconsSnapshot } from '../mcp-icons'
import { useMobileLocale } from '../i18n/context'
import { useOrientationLock } from './use-orientation-lock'
import { useDesktopUpgrade } from './use-desktop-upgrade'
import { useMultiDeviceEnvironments } from './use-multi-device-environments'
import { useMobileMultiDeviceActions } from './use-mobile-multi-device-actions'
import { deriveActiveEnvironmentBucket, resolveEnvironmentCacheScope, routeAddProjectCall } from './multi-device-action-helpers'
import { environmentProjectKey, findBucketForProjectKey, parseEnvironmentProjectKey } from '../multi-device-state'
import { WorkspaceDeviceScreen } from '../screens/workspace-device-screen'
import { WorkspaceDeviceMenu } from '../ui/workspace-device-menu'
import { WorkspaceDevicePopover } from '../ui/workspace-device-popover'
import type { WorktreeSessionInfo } from '../ui/worktree-session-sections'
const kv = mobileKv
/** Host-side `git worktree add` plus a transcript clone; comfortably past the 15 s read default. */
const FORK_SESSION_TIMEOUT_MS = 60_000
/** A handoff applies the worktree's diff to the main checkout; the default 15 s is for reads. */
const WORKTREE_HANDOFF_TIMEOUT_MS = 60_000

/**
 * Pair and session search have no shell header. On a portrait Duo the pane
 * only keeps a short top margin, so those screens take the rest of the clock
 * inset themselves. Every other route renders its children unchanged.
 */
function HeaderlessFoldInset(props: { lift: number; children: ReactNode }) {
  if (props.lift <= 0) return props.children
  return <View style={{ flex: 1, paddingTop: props.lift }}>{props.children}</View>
}
export function MobileApp() {
  const styles = useMobileStyles()
  const { tokens, setHarness } = useMobileTheme()
  const { locale, t } = useMobileLocale()
  const webViewTheme = useMemo(() => mobileWebViewTheme(tokens), [tokens])
  const { width, height, fontScale } = useWindowDimensions()
  const hinge = useHingePosture()
  const safeInsets = useSafeAreaInsets()
  // Read when a transcript window is requested, outside render.
  const viewportRef = useLatestRef({ width, height })
  const [screen, setScreen] = useState<Screen>('pair')
  const [paste, setPaste] = useState('')
  const [lan, setLan] = useState('')
  const [status, setStatusMessage] = useState('')
  // A relay handshake restart is internal. The header already says Connecting.
  const setStatus = (message: string) => {
    if (isTransientChannelStatus(message)) return
    setStatusMessage(message)
  }
  const [code, setCode] = useState<string | null>(null)
  const [deviceId, setDeviceId] = useState('')
  const [scannerOpen, setScannerOpen] = useState(false)
  const [cameraPermission, requestCameraPermission] = useCameraPermissions()
  const [pairings, setPairings] = useState<SavedPairing[]>([])
  const [meshEnabled, setMeshEnabled] = useState(false)
  const [meshes, setMeshes] = useState<StoredPhoneMesh[]>([])
  // A tapped push waits here until its desktop is connected.
  const [pushOpen, setPushOpen] = useState<PushOpen | null>(null)
  const pushConnectRef = useRef<string | null>(null)
  const desktopUpgrade = useDesktopUpgrade({
    reconnect: async pairingId => {
      const item = pairings.find(row => row.id === pairingId)
      if (!item) throw new Error(t('Desktop is unavailable. Choose another device.'))
      await connectToPairing(item, true)
    },
    dismiss: () => disconnectDevice(),
  })
  const [activePairingId, setActivePairingId] = useState<string | null>(null)
  const activePairingIdRef = useLatestRef(activePairingId)
  const [routedEnvironmentId, setRoutedEnvironmentId] = useState<string | null>(null)
  const routedEnvironmentIdRef = useRef<string | null>(null)
  const [connectingPairingId, setConnectingPairingId] = useState<string | null>(null)
  // A desktop can be in several meshes, so the pairing alone does not say which one the phone is in.
  const [activeMeshId, setActiveMeshId] = useState<string | null>(null)
  const [connectingMeshId, setConnectingMeshId] = useState<string | null>(null)
  const [activeTransport, setActiveTransport] = useState<'lan' | 'relay' | null>(null)
  const [reconnect, setReconnect] = useState<ReconnectInfo | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [project, setProject] = useState<Project | null>(null)
  const projectRef = useLatestRef(project)
  // The project a switch is opening. The device and harnesses on screen follow
  // it from the tap, not once its sessions and Git state have loaded.
  const [switchingProject, setSwitchingProject] = useState<Project | null>(null)
  const landingProject = switchingProject ?? project
  const [sessionId, setSessionId] = useState<string | null>(null)
  // Chat with no session is the new-session landing, so that is the title
  // whenever nothing is open — not only after the New Session button.
  const [activeSessionTitle, setActiveSessionTitle] = useState('New session')
  const harnessSelection = useHarnessSelection()
  const {
    selectedProvider,
    selectedModel,
    selectedEffort,
    setSelectedEffort,
    selectedAcpAgentId,
    models,
    efforts,
    permissionMode: permMode,
    setPermissionMode: setPermMode,
    permissionModes: permModes,
    applySystemInfo,
  } = harnessSelection
  // Empty until the host answers; the switcher hides itself below two rows.
  const [harnessOptions, setHarnessOptions] = useState<RemoteHarnessOption[]>([])
  const harnessOptionsRef = useLatestRef(harnessOptions)
  const [worktreeInfo, setWorktreeInfo] = useState<WorktreeInfo | null>(null)
  const [worktreeDirty, setWorktreeDirty] = useState<Record<string, GitDirtyStatus>>({})
  const [branches, setBranches] = useState<string[]>([])
  const [checkedOutBranches, setCheckedOutBranches] = useState<string[]>([])
  const [worktreeSelection, setWorktreeSelection] = useState<NewSessionWorktreeSelection>(LOCAL_WORKTREE_SELECTION)
  // The worktree page edits a draft so that going back discards it; only the
  // header's confirm writes it through.
  const [worktreeDraft, setWorktreeDraft] = useState<NewSessionWorktreeSelection>(LOCAL_WORKTREE_SELECTION)
  const [workspaceDirs, setWorkspaceDirs] = useState<string[]>([])
  /** The session the new-session draft continues; its first send hands it to the host. */
  const [continuesFrom, setContinuesFrom] = useState<string | null>(null)
  const [activeContinuedFrom, setActiveContinuedFrom] = useState<string | null>(null)
  const [activeContinuedIn, setActiveContinuedIn] = useState<string | null>(null)
  const [activeSourceEnvironmentId, setActiveSourceEnvironmentId] = useState<string | null>(null)
  const [predecessorTitle, setPredecessorTitle] = useState<{ sessionId: string; title: string | null } | null>(null)
  const resolvePredecessorTitle = useCallback((id: string | null): string | null => {
    if (!id) return null
    if (predecessorTitle?.sessionId === id && predecessorTitle.title) {
      return predecessorTitle.title
    }
    return sessions.find((row) => row.sessionId === id)?.title ?? null
  }, [predecessorTitle, sessions])
  const composerDraft = useComposerDraft()
  const { draft, draftRef, lastDraftChangeAtRef } = composerDraft
  const sessionDrafts = useRef(new SessionComposerDrafts()).current
  const [terminalUi, setTerminalUi] = useState<TerminalUi>({ writable: false, title: 'Terminal', tabs: [], activeId: '' })
  const [streaming, setStreaming] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [sendingSessionId, setSendingSessionId] = useState<string | null>(null)
  const [deletingSessionIds, setDeletingSessionIds] = useState<ReadonlySet<string>>(() => new Set())
  const [sessionLoading, setSessionLoading] = useState(false)
  const [hasTranscript, setHasTranscript] = useState(false)
  const [connectionState, setConnectionState] = useState<'connected' | 'reconnecting' | 'offline'>('offline')
  const [sessionSwitcherOpen, setSessionSwitcherOpen] = useState(false)
  // An MCP App View covers the transcript; back and the edge swipe close it first.
  const mcpApp = useMcpAppFullscreen(streaming)
  /**
   * Bumped whenever the host reports a session-list change, and once after a
   * reconnect — events that landed while the socket was down were never
   * delivered, so everything cached is suspect. It is only a tick: which lists
   * went stale is recorded per project in `workspaceCache`, so a change in one
   * project never costs another a request.
   */
  const [sessionListRevision, setSessionListRevision] = useState(0)
  /**
   * Session lists read over the current connection. Outlives the drawer, which
   * unmounts on every close, so opening it paints from here and re-reads only
   * what the host has invalidated since. Replaced with the client: another
   * desktop's lists are another desktop's.
   */
  const [workspaceCache, setWorkspaceCache] = useState(() => new WorkspaceListCache())
  // The same object, readable from async flows that started before a re-render.
  const workspaceCacheRef = useRef(workspaceCache)
  /** Where a session goes when it ends, fails or is removed: the workspace, open.
   *  A resident sidebar is already that workspace, so the drawer stays shut. */
  const returnToWorkspace = () => {
    setScreen('chat')
    if (!shouldUseTabletMultiPane(width, height, 'chat', !!project, hinge)) setSessionSwitcherOpen(true)
  }
  const [attachments, setAttachments] = useState<ImageAttachment[]>([])
  const attachmentsRef = useLatestRef(attachments)
  const [contextAttachments, setContextAttachments] = useState<McpAppContextAttachment[]>([])
  const [removingContextViews, setRemovingContextViews] = useState<string[]>([])
  const [contextError, setContextError] = useState('')
  const [todos, setTodos] = useState<Record<string, TodoItem>>({})
  const [promptSuggestions, setPromptSuggestions] = useState<string[]>([])
  /** A field in the chat document (the question form) holds the keyboard, not the composer. */
  const [documentInputFocused, setDocumentInputFocused] = useState(false)
  // The follow-ups are host state and come back on every runtime sync, so a
  // dismissal remembers *which* list it hid; the next turn's list still shows.
  const [hiddenPromptSuggestions, setHiddenPromptSuggestions] = useState('')
  const promptSuggestionsKey = promptSuggestions.join('\u0000')
  const [mcp, setMcp] = useState<{ open: boolean; loading: boolean; rows: McpServerRow[]; error?: string }>(
    { open: false, loading: false, rows: [] },
  )
  const [workflowsOpen, setWorkflowsOpen] = useState(false)
  const {
    sandboxInfo, sessionGoal, sessionAgents, sessionWorktree, runtimeHandoffWaiting, usage, rateLimit, cacheExpiry,
    sync: syncSessionIndicators, reset: resetSessionIndicators,
  } = useSessionIndicators()
  const [reminderArmed, setReminderArmed] = useState<ComposerBorderReminder | null>(null)
  const [reminderTurn, setReminderTurn] = useState<ComposerBorderReminder | null>(null)
  const activeComposerMode = useMemo(() => composerMode({
    text: draft,
    promptKeywords: HARNESS_CAPABILITIES[selectedProvider].promptKeywords,
    ultracode: harnessSelection.ultracode,
    codexReasoningEffort: selectedProvider === 'codex' ? selectedEffort as CodexReasoningEffort : null,
    reminderTurn: streaming ? reminderTurn : null,
    reminderArmed,
  }), [draft, selectedProvider, harnessSelection.ultracode, selectedEffort, streaming, reminderTurn, reminderArmed])
  /**
   * A sandbox picked before the session exists. There is no runtime to push it
   * to yet, so it is held here, drives the chip, and rides `create_session` —
   * without it the tap on the landing screen resolved to nothing at all.
   */
  const [pendingSandboxMode, setPendingSandboxMode] = useState<SandboxMode | null>(null)
  /**
   * The single gate for the whole goal surface: the slash row, the composer
   * intercept and the chip all hang off it, so a harness without a goal has no
   * goal UI rather than a disabled one.
   */
  const goalCapability = useMemo(
    () => resolveGoalCapability(selectedProvider, selectedAcpAgentId),
    [selectedProvider, selectedAcpAgentId],
  )
  // A live session reports its own sandbox; before one exists the chip answers
  // from the pick made here, falling back to the default the host would apply.
  const composerSandboxInfo = sessionId
    ? sandboxInfo
    : sandboxInfoFromMode(pendingSandboxMode ?? harnessSelection.defaultSandboxMode ?? 'off')
  // The phone has no models.dev catalog; the host stamps its catalog window onto each
  // model row, else a usage event's report or Claude's built-in fallback applies.
  // Cursor's picked `context` param (300k / 1m) wins; the model row carries the default.
  const cursorContextParam = harnessSelection.modelParams.context
  const ringContextWindow = useMemo(() => {
    const model = models.find((entry) => entry.id === selectedModel)
    return resolveRingContextWindow({
      harnessId: selectedProvider,
      modelId: selectedModel,
      resolvedModel: model?.resolvedModel,
      harnessContextWindow: model?.contextWindow,
      sessionContextWindow: usage.contextWindow,
      claudeFallback: selectedProvider === 'claude',
      selectedContextWindow: selectedProvider === 'cursor'
        ? selectedCatalogContextWindow(cursorContextParam, model)
        : null,
    })
  }, [models, selectedModel, selectedProvider, usage.contextWindow, cursorContextParam])
  const [perm, setPerm] = useState<PermissionRequest | null>(null)
  const [plan, setPlan] = useState<PlanApprovalRequest | null>(null)
  const mediaPorts = useMemo(() => createMediaPorts(), [])
  const webRef = useRef<WebView>(null)
  const composerQuotes = useComposerQuoteUi(webRef)
  const termRef = useRef<WebView>(null)
  const clientRef = useRef<RelayClient | null>(null)
  // What render reads of `clientRef`; every write goes through `adoptClient` or `disconnectTransport`.
  const [chatClient, setChatClient] = useState<RelayClient | null>(null)
  const adoptClient = (client: RelayClient) => {
    clientRef.current = client
    setChatClient(client)
  }
  const workspaceClient = chatClient ? sessionLinkBaseClient(chatClient) : null
  // Workspace and draft operations always use the paired desktop, even while
  // the chat client routes commands to a linked CLI environment.
  const workspaceClientRef = useMemo(() => ({ get current() {
    return clientRef.current ? sessionLinkBaseClient(clientRef.current) : null
  } }), [])
  const sessionLinkGenerationRef = useRef(0)
  const sessionLinkQueueRef = useRef<Promise<void>>(Promise.resolve())
  const sessionLinkCandidateRef = useRef<Pick<SessionLinkPreparation, 'ingest'> | null>(null)
  const runtimeRef = useRef<ChatRuntime | null>(null)
  const connectGenerationRef = useRef(0)
  const scheduledSendRef = useRef<ReturnType<typeof useScheduledSend> | null>(null)
  // What render reads of `runtimeRef`; every write goes through `adoptRuntime`.
  const [sessionRuntime, setSessionRuntime] = useState<ChatRuntime | null>(null)
  const adoptRuntime = (runtime: ChatRuntime | null) => {
    runtimeRef.current = runtime
    setSessionRuntime(runtime)
  }
  const autoRecap = useAutoRecap({
    clientRef,
    sessionId,
    projectPath: project?.path ?? null,
    sourceEnvironmentId: sessionRuntime?.sourceEnvironmentId ?? null,
    eligible: shouldInterceptGrokRecap(selectedProvider, selectedAcpAgentId) && hasTranscript,
  })
  const filePreview = useFilePreview({ clientRef, transport: activeTransport, project, sessionId, pairingId: activePairingId })
  const promptCollapse = usePromptCollapse()
  useOrientationLock({ filePreviewOpen: filePreview.state != null, hinge })
  useDiagnosticUpload(workspaceClient, connectionState === 'connected')
  usePushRegistration(workspaceClient, connectionState === 'connected', activePairingId, setPushOpen)
  const workspaceActivity = useWorkspaceActivity(workspaceClient, connectionState === 'connected', !routedEnvironmentId && screen === 'chat' && !sessionSwitcherOpen ? sessionId : null)
  const multiDevice = useMultiDeviceEnvironments({
    client: workspaceClient,
    connected: connectionState === 'connected',
    transport: activeTransport,
    fallbackLocalLabel: pairings.find((item) => item.id === activePairingId)?.hostName ?? 'Desktop',
    locale,
    kv,
    pairingId: activePairingId,
  })
  const multiDeviceRef = useLatestRef(multiDevice)
  // The device under the new-session title offers its own harnesses, not the desktop's.
  const projectEnvironment = deriveActiveEnvironmentBucket(multiDevice.buckets, landingProject?.path, multiDevice.activeEnvironmentId, routedEnvironmentId)
  const { options: projectHarnessOptions, ready: projectHarnessOptionsReady } = useEnvironmentHarnessOptions(workspaceClient, projectEnvironment, harnessOptions)
  const addProjectEnvIdRef = useRef<string | null>(null)
  const directory = useRemoteDirectory(clientRef)
  const { load: loadDirectory, path: directoryPath, items: directoryItems } = directory
  // The browser is a project tree by default; computer mode is the folder-picking
  // shape, unfenced and named after the machine.
  const [browserKind, setBrowserKind] = useState<'project' | 'computer'>('project')
  // One overlay, two questions: search a project by filename, or type a path on the
  // machine. `gotoPath` is the field's own draft — it is not where the browser is.
  const [finderOpen, setFinderOpen] = useState(false)
  const [gotoPath, setGotoPath] = useState('')
  const [folderPrompt, setFolderPrompt] = useState<{ value: string; error?: string } | null>(null)
  const gitStatus = useProjectGitStatus(clientRef)
  const { gitInfo, refresh: refreshGitInfo, replace: replaceGitInfo } = useProjectGitInfo({
    clientRef,
    projectPath: project?.path,
    sessionId,
    streaming,
    onWorktreeInfo: setWorktreeInfo,
    worktreePath: sessionWorktree.worktreePath,
  })
  const composerUsage = useComposerUsage({
    clientRef, projectPath: project?.path, provider: selectedProvider, sessionId,
    apiProviderId: harnessSelection.selectedProviderId, acpAgentId: selectedAcpAgentId,
    catalogReady: harnessSelection.catalogReady, streaming, rateLimit,
  })
  const additionalDirs = useAdditionalDirs({
    clientRef, sourceEnvironmentId: sessionRuntime?.sourceEnvironmentId, projectPath: project?.path, provider: selectedProvider, sessionId,
    projectDirs: workspaceDirs, onDirs: setWorkspaceDirs,
  })
  const [sessionVoiceCapability, setSessionVoiceCapability] = useState<VoiceCapability>()
  // The relay's event callback is built once per connection, so it cannot close
  // over this render's hook — the same reason `runtimeRef` exists.
  const mobileVoice = useMobileVoice({ clientRef,
    streaming,
    target: project && sessionId ? { projectPath: project.path, sessionId, title: activeSessionTitle, harnessId: selectedProvider } : null,
    sessionCapability: sessionVoiceCapability,
    landing: project && !sessionId ? {
      projectPath: project.path, harnessId: selectedProvider, capability: harnessSelection.realtimeVoice,
      create: async (signal) => {
        const target = await createSession(undefined, signal)
        if (!target) throw new Error('Could not create voice conversation.')
        return target
      },
    } : undefined,
    connected: connectionState === 'connected', routed: !!routedEnvironmentId, additionalDirs: additionalDirs.sessionDirs,
    providerId: harnessSelection.selectedProviderId ?? harnessSelection.defaultProviderId,
    catalogReady: harnessSelection.catalogReady,
    selection: { ...(selectedModel ? { model: selectedModel } : {}),
      ...(selectedEffort && selectedEffort !== 'persistent' ? { reasoningEffort: selectedEffort as CodexReasoningEffort } : {}),
      serviceTier: harnessSelection.serviceTier, apiProviderId: harnessSelection.selectedProviderId ?? harnessSelection.defaultProviderId },
  })
  const mobileVoiceRef = useLatestRef(mobileVoice)
  const additionalDirsRef = useLatestRef(additionalDirs)
  const termRuntimeRef = useRef<TerminalRuntime | null>(null)
  // A collaboration request is a page, not a sheet; walking away from it rejects.
  const collab = useCollabRequest({
    request: collabRequestOf(perm),
    screen,
    setScreen,
    reject: (requestId, feedback) => runUiAction(
      () => runtimeRef.current?.respondPermission(requestId, false, undefined, undefined, feedback),
      setStatus,
      'permission response failed',
    ),
  })
  const reconnectControllerRef = useRef<ReconnectController | null>(null)
  const connectionRef = useRef<{ state: 'connected' | 'reconnecting' | 'offline'; epoch: number }>({ state: 'connected', epoch: 0 })
  const sessionTransitionRef = useRef(new SessionTransition())
  const chatViewStatesRef = useRef<Record<string, ChatViewState>>({})
  const viewStateWriteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fatalReloadRef = useRef({ startedAt: 0, count: 0 })
  const mentionArtworkRevisionRef = useRef(-1)
  const mcpIconsRevisionRef = useRef(-1)
  const mentionWorktreePath = !sessionId && worktreeSelection.kind === 'existing' ? worktreeSelection.path : undefined
  const suggestions = useComposerSuggestions(runtimeRef, `${activePairingId}:${routedEnvironmentId}:${project?.path}:${sessionId}:${mentionWorktreePath ?? ''}:${selectedProvider}:${selectedAcpAgentId ?? ''}`, { client: clientRef, connected: connectionState === 'connected', projectPath: project?.path, provider: selectedProvider, acpAgentId: selectedAcpAgentId, projects, sessionId, worktreePath: mentionWorktreePath, iconStore: mobileKv })
  const { slashHits, mentionRows } = suggestions
  const remoteDrafts = useMobileDraftSession({
    kv, pairingId: activePairingId, clientRef: workspaceClientRef, composer: composerDraft, attachments, sessionId,
    project, projects, selection: harnessSelection, worktree: worktreeSelection, environmentId: routedEnvironmentId, sandbox: composerSandboxInfo,
    sessionDirs: additionalDirs.sessionDirs, restoreSessionDirs: additionalDirs.restoreSessionDirs,
    continuesFrom, setContinuesFrom,
    setWorktree: setWorktreeSelection, setSandbox: setPendingSandboxMode, setAttachments, setHarness,
    applyText: suggestions.applyProgrammatic,
    // eslint-disable-next-line react-hooks/immutability -- the draft session opens a project only from a user action, after render has declared `openProject`
    openProject: (target) => openProject(target, true, true),
    loadSettings: (provider, target, acpAgentId) => loadShellDetails(provider, target, false, false, acpAgentId),
    leaveSession: () => leaveActiveSession(),
    showDraft: (title) => { setActiveSessionTitle(title); setScreen('chat') },
    showWorkspace: returnToWorkspace, onError: setStatus,
  })
  const nativeInputs = useNativeInputRequests({
    runtimeRef, clientRef, connected: connectionState === 'connected', pairingId: routedEnvironmentId ? JSON.stringify([activePairingId, routedEnvironmentId]) : activePairingId,
    projectPath: project?.path, sessionId,
    sendOptions: {
      model: selectedModel || undefined, effort: selectedEffort || undefined,
      ...(selectedProvider === 'codex' ? { serviceTier: harnessSelection.serviceTier, collaborationMode: remoteDrafts.settings?.codexCollaborationMode ?? undefined } : {}),
      ...(selectedProvider === 'opencode' ? { agent: harnessSelection.selectedAgentId } : {}),
      modelParams: harnessSelection.modelParams,
    },
  })
  const remoteDraftsRef = useLatestRef(remoteDrafts)
  /**
   * Model/effort picks are visit-local until send. Composer text is the
   * opposite: park it per session so switching away does not leak it, and
   * switching back restores what was typed there.
   */
  const composerLocationRef = useRef({ key: composerDraftKey(null, undefined, null), sessionId: null as string | null })
  const switchComposerDraft = (nextSessionId: string | null, nextProjectPath = project?.path, environmentId = routedEnvironmentIdRef.current) => {
    const from = composerLocationRef.current.key
    const to = composerDraftKey(activePairingIdRef.current, nextProjectPath, nextSessionId, environmentId)
    if (from === to) return
    if (composerLocationRef.current.sessionId) sessionDrafts.stash(from, { ...composerDraft.exportSnapshot(), attachments: attachmentsRef.current, quotes: composerQuotes.ref.current })
    composerLocationRef.current = { key: to, sessionId: nextSessionId }
    const restored = nextSessionId ? sessionDrafts.load(to) : EMPTY_SESSION_COMPOSER
    composerDraft.replaceWith(restored)
    suggestions.applyProgrammatic(restored.text)
    setAttachments(restored.attachments)
    composerQuotes.set(restored.quotes ?? EMPTY_COMPOSER_QUOTES)
  }
  const composerSwitchRef = useLatestRef(switchComposerDraft)
  const systemInfoRequestRef = useRef(0)
  const shellDetailsRequestRef = useRef(0)
  // Files hangs off Project settings or off the session menu; back has to unwind
  // to whichever one actually opened it.
  const [filesOrigin, setFilesOrigin] = useState<FilesOrigin>('settings')
  const [settingsOrigin, setSettingsOrigin] = useState<SettingsOrigin>('chat')
  const [addProjectOrigin, setAddProjectOrigin] = useState<AddProjectOrigin>('workspace')
  const suppressReconnectRef = useRef(false)
  const scanningRef = useRef(false)
  const pairingSocketRef = useRef<WebSocket | null>(null)
  /** An admin phone scanned another mesh's Add Desktop QR. */
  const [joinDesktop, setJoinDesktop] = useState<{
    invite: DesktopInviteQr; keys: PhoneMeshKeys; self: RosterMemberView; desktops: RosterMemberView[]; busy?: boolean; error?: string
  } | null>(null)
  const pairingCancelledRef = useRef(false)
  const disconnectTransport = () => {
    retireMobileConnection({
      client: clientRef, controller: reconnectControllerRef, connection: connectionRef, suppressReconnect: suppressReconnectRef,
    })
    // Retiring clears the client ref; render follows it.
    setChatClient(clientRef.current)
  }
  useTranscriptBackgroundFlush(runtimeRef)
  useReconnectOnForeground(() => {
    networkLedger.mark('foreground')
    const client = clientRef.current
    logConnection('foreground', { state: connectionRef.current.state, transport: client?.transport ?? null })
    if (!client) return
    if (connectionRef.current.state !== 'connected') {
      reconnectControllerRef.current?.force(connectionRef.current.epoch)
      return
    }
    markHarnessResourcesStale(client)
    void client.probeConnection().then(healthy => {
      logConnection('foreground probe', { healthy, transport: client.transport })
      if (!healthy && clientRef.current === client) reconnectControllerRef.current?.force(connectionRef.current.epoch)
    })
  })
  const discovery = useDeviceDiscovery({
    pairings,
    activePairingId,
    activeTransport,
    connectionState,
    connectingPairingId,
  })
  const desktopPairing = useDesktopPairing({
    pairings,
    identity: async () => ({ deviceId: deviceId || await loadOrCreateMobileId(), deviceName: getMobileDeviceName() }),
    resolveLan: (pairingId) => discovery.resolveLan(pairingId),
    active: () => ({ pairingId: activePairingIdRef.current, client: clientRef.current }),
    meshKv: mobileKv,
  })
  const handleMeshEnabledChange = useCallback((next: boolean) => {
    setMeshEnabled(next)
    void kv.set(EXPERIMENTAL_MESH_STORAGE_KEY, experimentalMeshStoredValue(next)).catch(() => {})
    if (next) void loadPhoneMeshes(kv).then(setMeshes).catch(() => {})
  }, [])
  useEffect(() => {
    const roster = multiDevice.meshRoster
    if (!roster || roster.inMesh === false || typeof roster.meshId !== 'string' || !roster.meshId) return
    const rawMeshName = (typeof roster.meshName === 'string' && roster.meshName.trim())
      || (typeof roster.name === 'string' && roster.name.trim())
      || undefined
    const ownerFp = typeof roster.ownerFingerprint === 'string' ? roster.ownerFingerprint.toLowerCase() : null
    const owner = roster.members?.find((member) => member?.owner === true)
      ?? (ownerFp ? roster.members?.find((member) => typeof member?.key === 'string' && member.key.toLowerCase() === ownerFp) : undefined)
    const ownerName = typeof owner?.name === 'string' && owner.name.trim() ? owner.name.trim() : undefined
    if (!rawMeshName && !ownerName) return
    let active = true
    void updatePhoneMeshMetadata(roster.meshId, { meshName: rawMeshName, ownerName }, kv).then((updated) => {
      if (active && updated) setMeshes(updated)
    }).catch(() => {})
    return () => { active = false }
  }, [multiDevice.meshRoster])
  useEffect(() => {
    void loadPairings(kv).then(setPairings).catch((error) => {
      setStatus(error instanceof Error ? error.message : 'failed to load pairings')
    })
    void kv.get(EXPERIMENTAL_MESH_STORAGE_KEY).then((raw) => {
      setMeshEnabled(experimentalMeshFromStored(raw))
    }).catch(() => {})
    void loadPhoneMeshes(kv).then(setMeshes).catch(() => {})
    void loadOrCreateMobileId().then(setDeviceId).catch((error) => {
      setStatus(error instanceof Error ? error.message : 'failed to initialize device')
    })
    void kv.get(CHAT_VIEW_STATE_KEY).then((raw) => {
      if (!raw) return
      chatViewStatesRef.current = parseStoredChatViewStates(raw)
    })
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- bumping the live generation is the point: it strands whatever connection is still in flight
      ++connectGenerationRef.current
      workspaceCacheRef.current.persistence?.dispose()
      if (viewStateWriteTimerRef.current != null) clearTimeout(viewStateWriteTimerRef.current)
      disconnectTransport()
      runtimeRef.current?.dispose()
    }
  }, [])
  useEffect(() => {
    inject(webRef, webViewTheme)
    inject(termRef, webViewTheme)
  }, [webViewTheme])
  useEffect(() => {
    inject(webRef, { type: 'setViewport', fontScale, locale })
  }, [fontScale, locale])
  // The document draws the session's mods as this phone; the desktop stamps the same id.
  const modSession = useMemo<HostInbound>(() => ({
    type: 'setModSession',
    sessionId: sessionId ?? null,
    clientId: sessionId && deviceId && HARNESS_CAPABILITIES[selectedProvider]?.modUi ? mobileModClientId(deviceId) : null,
  }), [sessionId, deviceId, selectedProvider])
  useEffect(() => {
    inject(webRef, modSession)
  }, [modSession])
  const transcriptSync = useTranscriptSync(webRef, mobileVoice.state)
  const queuedSentRef = useRef<ChatMessage[] | null>(null)
  const inboxSentRef = useRef<ChatRuntime['session']['sessionInbox']>(undefined)
  const predecessorSentRef = useRef<PredecessorTranscriptState | null>(null)
  const predecessor = usePredecessorTranscript({
    clientRef: workspaceClientRef,
    connected: connectionState === 'connected',
    environmentId: activeSourceEnvironmentId ?? routedEnvironmentId,
    predecessorId: activeContinuedFrom,
    title: resolvePredecessorTitle(activeContinuedFrom),
  })
  const predecessorRef = useLatestRef(predecessor)
  const queuedSteerCapabilities = useQueuedSteerCapabilities(selectedProvider, `${activePairingId}:${routedEnvironmentId}:${sessionId}`)
  const queuedSteerRef = queuedSteerCapabilities.ref
  const promptKeywordsRef = useLatestRef(HARNESS_CAPABILITIES[selectedProvider].promptKeywords)
  const syncSheets = (runtime: ChatRuntime, hydrate = false) => {
    queuedSteerCapabilities.sync(runtime.session.runtimeCapabilities)
    suggestions.syncSessionCatalog(runtime)
    harnessSelection.syncSessionCatalog(runtime)
    setSessionVoiceCapability(runtime.realtimeVoice)
    if (connectionRef.current.epoch !== runtime.epoch) {
      connectionRef.current = { state: 'connected', epoch: runtime.epoch }
      setConnectionState('connected')
      inject(webRef, { type: 'setConnection', ...connectionRef.current })
    }
    const surfaces = nativeInputs.sync(runtime)
    // The host's Ultracode for this session; the picker and the border follow it.
    harnessSelection.setHostUltracode(runtime.session.ultracode)
    harnessSelection.setHostClaudeFastMode(runtime.session.claudeFastMode ?? (runtime.session.session?.fastModeState === 'on' || runtime.session.session?.fastModeState === 'cooldown'))
    const pending = surfaces.permission ?? surfaces.input
    const mentionArtworkRevision = dynamicMentionArtworkRevision()
    const includeMentionArtwork = hydrate || mentionArtworkRevision !== mentionArtworkRevisionRef.current
    const mentionArtwork = includeMentionArtwork ? dynamicMentionArtworkSnapshot() : undefined
    const iconsRevision = mcpIconsRevision()
    const includeMcpIcons = hydrate || iconsRevision !== mcpIconsRevisionRef.current
    const mcpIcons = includeMcpIcons ? mcpIconsSnapshot() : undefined
    // By identity: the reducer replaces the array only when the queue changes, and
    // a picture this phone queued would otherwise cross the bridge on every patch.
    const includeQueued = hydrate || runtime.session.queuedMessages !== queuedSentRef.current
    const includeInbox = hydrate || runtime.session.sessionInbox !== inboxSentRef.current
    const predecessorState = runtime.continuedFrom && predecessorRef.current.state?.sessionId === runtime.continuedFrom
      ? predecessorRef.current.state
      : null
    const includePredecessor = hydrate || predecessorState !== predecessorSentRef.current
    transcriptSync.publish(runtime, {
      hasMoreHistory: runtime.hasMoreHistory,
      historyNavigation: runtime.navigationAvailable,
      transcriptWindow: runtime.windowMode,
      hasNewerHistory: runtime.hasNewerHistory,
      continuedFrom: runtime.continuedFrom,
      predecessorTitle: predecessorState?.title ?? resolvePredecessorTitle(runtime.continuedFrom),
      ...(includePredecessor ? { predecessor: predecessorState } : {}),
      ...(mentionArtwork ? { mentionArtwork } : {}),
      ...(mcpIcons ? { mcpIcons } : {}),
      pendingPermission: pending
        ? { requestId: pending.requestId, toolName: pending.toolName, toolUseId: pending.toolUseId }
        : null,
      // Session-level facts the transcript cannot derive from a message: the
      // live-turn gate, the footer's token counter, and the compact / retry
      // indicators. Sent on every patch because each is a plain scalar.
      sessionStatus: runtime.session.status,
      streamingTokens: runtime.session.streamingTokens,
      isSleeping: runtime.session.isSleeping,
      isCompacting: runtime.session.isCompacting,
      compactingStartedAt: runtime.session.compactingStartedAt,
      isRecapping: runtime.session.isRecapping,
      compactError: runtime.session.compactError,
      apiRetry: runtime.session.apiRetry,
      pendingTurn: runtime.pendingTurn,
      projectPath: runtime.projectPath || null,
      sourceEnvironmentId: runtime.sourceEnvironmentId,
      sessionId: runtime.sessionId || null,
      // Drawn by the document in place of the composer; at most one patch is in flight, so
      // resending them with every patch costs little and survives the delivery's own hydrates.
      pendingQuestion: runtime.session.pendingQuestion,
      slashCommandOutput: runtime.session.slashCommandOutput,
      ...(includeQueued ? { queuedMessages: runtime.session.queuedMessages } : {}),
      ...(includeInbox ? { sessionInbox: runtime.session.sessionInbox ?? [] } : {}),
      harnessConnection: runtime.session.harnessConnection ?? null,
      queuedSteer: runtime.streaming && queuedSteerRef.current,
      steeringQueued: runtime.steeringQueued,
      promptKeywords: [...promptKeywordsRef.current],
    }, hydrate)
    if (includeQueued) queuedSentRef.current = runtime.session.queuedMessages
    if (includeInbox) inboxSentRef.current = runtime.session.sessionInbox
    if (includePredecessor) predecessorSentRef.current = predecessorState
    setActiveContinuedFrom(runtime.continuedFrom)
    setActiveContinuedIn(runtime.continuedIn)
    setActiveSourceEnvironmentId(runtime.sourceEnvironmentId)
    if (includeMentionArtwork) mentionArtworkRevisionRef.current = mentionArtworkRevision
    if (includeMcpIcons) mcpIconsRevisionRef.current = iconsRevision
    setHasTranscript(runtime.session.messages.length > 0)
    setStreaming(runtime.streaming)
    if (!runtime.streaming) setReminderTurn(null)
    setStopping(runtime.interrupting)
    // `streaming` also covers an awaited reply; the row only spins until the host starts the turn.
    setSendingSessionId(runtime.pendingTurn && runtime.session.status !== 'streaming' ? runtime.sessionId || null : null)
    setContextAttachments(runtime.contextAttachments)
    setTodos(runtime.session.todos)
    setPromptSuggestions(runtime.session.promptSuggestions)
    setPermMode(runtime.permissionMode)
    syncSessionIndicators(runtime)
    setPerm(surfaces.permission)
    setPlan(surfaces.showPlan ? runtime.session.pendingPlanApproval : null)
    if (runtime.sessionTitle) {
      setActiveSessionTitle(runtime.sessionTitle)
      setSessions((current) => {
        const row = current.find((item) => item.sessionId === runtime.sessionId)
        if (!row || row.title === runtime.sessionTitle) return current
        return current.map((item) => item.sessionId === runtime.sessionId
          ? { ...item, title: runtime.sessionTitle }
          : item)
      })
    }
  }
  const rememberViewState = (id: string, viewState: ChatViewState) => {
    chatViewStatesRef.current = { ...chatViewStatesRef.current, [id]: viewState }
    if (viewStateWriteTimerRef.current != null) return
    viewStateWriteTimerRef.current = setTimeout(() => {
      viewStateWriteTimerRef.current = null
      runUiAction(() => kv.set(CHAT_VIEW_STATE_KEY, JSON.stringify(chatViewStatesRef.current)), setStatus, 'failed to save view state')
    }, 250)
  }
  const suggestedTasks = useSuggestedTaskLaunch(
    () => ({ client: clientRef.current, owner: runtimeRef.current }),
    `${sessionRuntime?.sourceEnvironmentId ?? chatClient?.environmentId ?? ''}:${sessionId}`,
  )
  const nativeActionPorts: NativeActionPorts = {
    ...suggestedTasks.actions,
    ...composerQuotes.ports,
    composerOpen: request => {
      const runtime = runtimeRef.current
      if (!runtime) return Promise.reject(new Error('No active session'))
      return runtime.widgetComposers.open(request)
    },
    composerRelease: viewId => runtimeRef.current?.widgetComposers.release(viewId),
    requestInput: async (messageId, spec) => {
      const runtime = runtimeRef.current
      const client = clientRef.current
      if (!runtime || !client) throw new Error('No active session')
      await openWidgetInputRequest(client, { projectPath: runtime.projectPath, sessionId: runtime.sessionId, environmentId: runtime.sourceEnvironmentId }, messageId, spec)
    },
    subscribeDetail: async (detailRef, subscriptionId) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      return runtime.subscribeDetail(detailRef, subscriptionId)
    },
    unsubscribeDetail: async (subscriptionId) => { await runtimeRef.current?.unsubscribeDetail(subscriptionId) },
    loadNavigationIndex: async () => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      const index = await runtime.loadNavigationIndex()
      if (runtimeRef.current !== runtime) throw new Error('Session changed')
      return index
    },
    loadHistoryWindow: async (anchorId, direction) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      const result = await runtime.loadHistoryWindow(anchorId, direction)
      if (runtimeRef.current !== runtime) throw new Error('Session changed')
      return result
    },
    loadEarlier: async () => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      if (runtime.windowMode) {
        const page = await runtime.loadWindowPage('older')
        if (runtimeRef.current !== runtime) throw new Error('Session changed')
        return page
      }
      const messages = await runtime.loadEarlier()
      if (runtimeRef.current !== runtime) throw new Error('Session changed')
      return { messages, hasMoreHistory: runtime.hasMoreHistory }
    },
    loadWindowPage: async (placement) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      const page = await runtime.loadWindowPage(placement)
      if (runtimeRef.current !== runtime) throw new Error('Session changed')
      return page
    },
    loadFullMessage: async (messageId) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      return { message: await runtime.loadFullMessage(messageId) }
    },
    loadTranscriptFold: async (messageId, fold) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      await runtime.loadFold(messageId, fold)
    },
    openLink: async (url) => { await Linking.openURL(url) },
    copyText: async (text) => { await Clipboard.setStringAsync(text) },
    haptic: async (style) => {
      await Haptics.impactAsync(
        style === 'light' ? Haptics.ImpactFeedbackStyle.Light
          : style === 'heavy' ? Haptics.ImpactFeedbackStyle.Heavy
            : Haptics.ImpactFeedbackStyle.Medium,
      )
    },
    // Mirrors `clearSent`: the native editor owns the text when it is mounted,
    // and writing through `changeText` instead would leave the two out of sync.
    saveWidgetTemplate: async (input) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      await runtime.saveWidgetTemplate(input)
    },
    setDraft: async (text) => {
      if (composerDraft.editorRef.current) composerDraft.editorRef.current.replaceText(text)
      else composerDraft.changeText(text)
    },
    resendFailedMessage: async (messageId) => runUiAction(async () => {
      await runtimeRef.current?.resendFailedMessage(messageId)
    }, setStatus, 'resend failed'),
    editFailedMessage: async (messageId) => {
      const message = runtimeRef.current?.takeFailedMessage(messageId)
      if (!message) return
      const restoredDraft = composerDraftFromMessage(message, composerDraft.exportSnapshot())
      composerDraft.replaceWith(restoredDraft)
      suggestions.applyProgrammatic(restoredDraft.text)
      const restored = message.attachments ?? []
      if (restored.length) {
        setAttachments((current) => [...restored.filter((a) => !current.some((c) => c.id === a.id)), ...current])
      }
      composerQuotes.set(quotesFromMessage(message))
    },
    sessionInboxAction: async (inboxId, action) => { await runtimeRef.current?.sessionInboxAction(inboxId, action) },
    reconnectAgent: async () => { await runtimeRef.current?.reconnectAgent() },
    queuedMessageAction: async (messageId, action) => runUiAction(async () => {
      const runtime = runtimeRef.current
      if (!runtime) return
      if (action !== 'edit') return runtime.steerQueuedMessage(messageId)
      const message = runtime.session.queuedMessages.find((item) => item.id === messageId)
      if (!message) return
      // Fetched before the dequeue: the host serves a queued original only while it is queued.
      const originals = await runtime.originalAttachments(message)
      if (!runtime.session.queuedMessages.some((item) => item.id === messageId)) return
      if (!await runtime.dequeueMessage(messageId)) return
      const restoredDraft = composerDraftFromMessage(message)
      composerDraft.replaceWith(restoredDraft)
      suggestions.applyProgrammatic(restoredDraft.text)
      if (originals.length) setAttachments(originals)
      composerQuotes.set(quotesFromMessage(message))
    }, setStatus, action === 'edit' ? 'edit failed' : 'steer failed'),
    // The document's form shows its answer as sending until this settles, and a refusal inline.
    answerQuestion: async (requestId, answers, annotations) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      await runtime.answerQuestion(requestId, answers, annotations)
    },
    dismissQuestion: async (requestId) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      await runtime.dismissQuestion(requestId)
    },
    dismissSlashOutput: async () => { runtimeRef.current?.clearSlashCommandOutput() },
    documentInputFocus: async (focused) => { setDocumentInputFocused(focused) },
    codexAsyncQuestionAnswer: async (messageId, itemId, answers) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      await runtime.answerCodexAsyncQuestion(messageId, itemId, answers)
    },
    codexPlanApproval: async (messageId, status, feedback) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      await runtime.respondCodexPlan(messageId, status, feedback)
    },
    sessionLinkError: message => setStatus(message),
    sessionLinkMetadata: async refs => {
      const client = clientRef.current
      if (!client) throw new Error('not connected')
      return lookupSessionLinkMetadata(client, refs)
    },
    openSessionLink: ref => openLinkedSession(ref),
    openSession: async (targetId) => {
      const client = workspaceClientRef.current
      if (!client) throw new Error('not connected')
      // The WebView fires this and forgets, so failures go to the status line
      // like every other navigation. The transcript only carries the id; the
      // row (provider, project) comes from the host so the header and picker
      // land on the right harness.
      await runUiAction(async () => {
        const row = await findSession(client, targetId)
        if (!row) throw new Error('that session is no longer on the host')
        await openSessionAnywhere(row)
      }, setStatus, 'failed to open session')
    },
    previewFile: (path, line, root) => filePreview.open(path, line, root),
    previewImage: async (target) => { filePreview.showImage(target) },
    previewMermaid: async (svg) => { filePreview.showMermaid(svg) },
    loadImage: async (path, confirmed, root) => {
      const client = clientRef.current
      if (!client || !project) throw new Error('no active project')
      return loadInlineImage({ host: client, transport: activeTransport, projectPath: project.path, sessionId, path, root, confirmed })
    },
    loadVideoPoster: async (path, root) => {
      const client = clientRef.current
      if (!client || !project) throw new Error('no active project')
      return loadVideoPoster({ host: client, projectPath: project.path, sessionId, path, root })
    },
    loadTextFile: async (path, root) => {
      const client = clientRef.current
      if (!client || !project) throw new Error('no active project')
      return loadTextFile({ host: client, projectPath: project.path, sessionId, path, root })
    },
    loadAttachment: async (messageId, ref) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      return runtime.loadAttachment(messageId, ref)
    },
    launchBotHomeSuggestion: async ({ botId, suggestionId }) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      await runtime.launchBotHomeSuggestion(suggestionId, botId)
    },
    previewAttachment: async (messageId, ref) => {
      const runtime = runtimeRef.current
      if (!runtime) throw new Error('no active session')
      // The page opens at once; fetching the original and its failure show there.
      void filePreview.showLocalFile(ref.name, async () => {
        const { name, mimeType, base64 } = await runtime.originalAttachment(messageId, ref)
        return cacheDownload({ name, mimeType, base64 }, 'attachments')
      })
    },
    resolveFavicon: async (url, isDark) => {
      const client = clientRef.current
      if (!client) throw new Error('not connected')
      return cachedLinkFavicon(url, isDark, (href, dark) => requestLinkFavicon(client, href, dark))
    },
    mcpApp: async (request) => {
      const client = clientRef.current
      if (!client || !project || !sessionId) throw new Error('no active session')
      const app = findMcpAppAttachment(runtimeRef.current?.messages ?? [], request.appInstanceId, request.messageId)?.app
      return requestMcpApp(client, { projectPath: project.path, sessionId, environmentId: runtimeRef.current?.sourceEnvironmentId }, request, app)
    },
    modUi: async (payload) => {
      const client = clientRef.current
      if (!client || !project || !sessionId) throw new Error('no active session')
      return invokeModUi(client, { projectPath: project.path, sessionId, environmentId: runtimeRef.current?.sourceEnvironmentId }, payload)
    },
    mcpAppFullscreen: async (view) => { mcpApp.show(view) },
      mcpAppDownload: async (items) => {
      const files: CachedDownload[] = []
      for (const item of items) files.push(await cacheMcpAppDownload(item))
      filePreview.showDownloads(files)
    },
    mcpAppToolsSync: async (payload) => {
      const client = workspaceClientRef.current
      if (!client || !sessionId || routedEnvironmentId) return
      try {
        await client.rpc('mcpApps.toolsSync', {
          sessionId,
          viewId: payload.viewId,
          ...(payload.messageId ? { messageId: payload.messageId } : {}),
          tools: payload.tools,
        })
      } catch {
        // best effort: a failed sync is dropped rather than reported to the view
      }
    },
    mcpAppToolsRespond: async (response) => {
      const client = workspaceClientRef.current
      if (!client || routedEnvironmentId) return
      await client.rpc('mcpApps.toolsRespond', { response })
    },
    openFile: async (path) => {
      if (!project) throw new Error('no active project')
      const target = resolveRemoteFilePath(hostProjectRoot(project.path), path)
      setFilesOrigin('session')
      setScreen('files')
      if (!await loadDirectory(parentRemotePath(target), project.path)) throw new Error(`cannot open ${path}`)
      setStatus(`Opened ${target}`)
    },
  }
  const handleNativeRequest = async (message: Extract<HostOutbound, { type: 'requestNative' }>) => {
    inject(webRef, await resolveNativeRequest(message, nativeActionPorts))
  }
  const exitMcpAppFullscreen = () => inject(webRef, { type: 'exitMcpAppFullscreen' })
  const recoverChatView = (message: string) => {
    const now = Date.now()
    const recovery = registerFatalChatViewError(fatalReloadRef.current, now)
    fatalReloadRef.current = recovery.state
    setStatus(`chat renderer failed: ${message}`)
    if (recovery.reload) webRef.current?.reload()
  }
  const handleFatalChatViewError = (message: Extract<HostOutbound, { type: 'error' }>) => {
    recoverChatView(message.message)
  }

  /**
   * The selected harness's settings and roots for a new session in `path`:
   * painted from the cached catalogs at once, read only when none is cached.
   */
  const loadLandingSettings = (client: RelayClient, path: string) => {
    const request = ++systemInfoRequestRef.current
    const activeProvider = harnessSelection.selectedProviderRef.current
    const activeAcpAgentId = harnessSelection.selectedAcpAgentIdRef.current
    const isCurrent = () => clientRef.current === client && request === systemInfoRequestRef.current
    const applySystem = (info: RemoteSystemInfo) => applySystemInfo(activeProvider, info)
    const applyResources = (resources: { workspaceDirs?: string[] } | undefined) => setWorkspaceDirs(resources?.workspaceDirs ?? [])
    const system = peekHarnessResource(client, 'get_system_info', path, activeProvider, activeAcpAgentId)
    if (system) applySystem(system)
    else {
      refreshSessionCatalog(() => requestHarnessResource(client, 'get_system_info', path, activeProvider, false, activeAcpAgentId),
        isCurrent, applySystem, () => setStatus(t('Agent settings are unavailable. Refresh the model list and try again.')))
    }
    const resources = peekHarnessResource(client, 'get_project_resources', path, activeProvider)
    if (resources) applyResources(resources)
    else refreshSessionCatalog(() => requestHarnessResource(client, 'get_project_resources', path, activeProvider), isCurrent, applyResources, () => applyResources(undefined))
  }

  const handleChatViewMessage = (raw: string) => {
    let message: HostOutbound
    try {
      message = JSON.parse(raw) as HostOutbound
    } catch {
      return
    }
    if (transcriptSync.receive(message)) return
    if (message.type === 'ready') {
      // A new document has no View open or field focused, whatever the last one said.
      mcpApp.show(null)
      setDocumentInputFocused(false)
      inject(webRef, webViewTheme)
      inject(webRef, { type: 'setViewport', fontScale, locale })
      inject(webRef, { type: 'setConnection', ...connectionRef.current })
      inject(webRef, modSession)
      inject(webRef, composerQuotes.commentsMessage)
      // The renderer can come up while a new session is still being created.
      // Theme still has to land; hydrate waits until the runtime exists.
      if (!runtimeRef.current) return
      syncSheets(runtimeRef.current, true)
      const saved = restoredChatWindow(chatViewStatesRef.current[runtimeRef.current.sessionId])
      if (saved) inject(webRef, saved)
      return
    }
    if (message.type === 'viewState') {
      const id = runtimeRef.current?.sessionId
      if (id) rememberViewState(id, message)
      return
    }
    if (message.type === 'requestNative') {
      if (message.action === 'retryPredecessor') {
        void predecessorRef.current.retry()
        inject(webRef, { type: 'nativeActionResult', requestId: message.requestId, result: true })
        return
      }
      void handleNativeRequest(message)
      return
    }
    if (message.type === 'error' && message.fatal) handleFatalChatViewError(message)
  }
  const rememberPairing = async (row: SavedPairing) => {
    const next = upsertPairing(await loadPairings(kv), row)
    await savePairings(kv, next)
    setPairings(next)
  }
  const updatePairings = async (update: (current: SavedPairing[]) => SavedPairing[]) => {
    const next = update(await loadPairings(kv))
    await savePairings(kv, next)
    setPairings(next)
  }
  /** The fields a pairing stores for its link; the secret stays on this phone. */
  const linkFields = (link: HostLink) => ({ secret: link.credential.secretHex, keyId: link.credential.keyId, roomId: link.roomId })
  const connectWithLink = async (relayUrl: string, link: HostLink, lanHostPort?: string, hostName?: string, desktopDeviceId?: string, prepared?: SessionLinkPreparation, canAdopt = () => true, meshId: string | null = null): Promise<boolean> => {
    const preparedConnection = prepared?.connection
    networkLedger.mark('connect')
    let connectGeneration = preparedConnection ? connectGenerationRef.current : ++connectGenerationRef.current
    const activeDeviceId = deviceId || await loadOrCreateMobileId()
    if (connectGeneration !== connectGenerationRef.current) return false
    if (!deviceId) setDeviceId(activeDeviceId)
    const pairingId = desktopDeviceId || hostName || relayUrl
    const persisted = new PersistedWorkspace(kv, pairingId)
    await persisted.load()
    if (connectGeneration !== connectGenerationRef.current || !canAdopt()) { persisted.dispose(); return false }
    const hp = (lanHostPort ?? lan).trim()
    const preparedWorkspace = prepared?.workspace
    if (preparedConnection) await rememberPairing({ id: pairingId, relayUrl, ...linkFields(link), hostName, lan: hp.includes(':') ? hp : undefined,
      desktopDeviceId, environmentId: prepared?.pairing?.environmentId })
    if (connectGeneration !== connectGenerationRef.current || !canAdopt()) { persisted.dispose(); return false }
    const cache = new WorkspaceListCache(persisted)
    await remoteDraftsRef.current.park()
    if (connectGeneration !== connectGenerationRef.current || !canAdopt()) { persisted.dispose(); return false }
    if (preparedConnection) connectGeneration = ++connectGenerationRef.current
    composerSwitchRef.current(null)
    composerDraft.replaceWith(EMPTY_COMPOSER_DRAFT)
    suggestions.applyProgrammatic('')
    setAttachments([])
    composerQuotes.set(EMPTY_COMPOSER_QUOTES)
    setWorktreeSelection(LOCAL_WORKTREE_SELECTION)
    runtimeRef.current?.dispose()
    adoptRuntime(null)
    termRuntimeRef.current?.dispose()
    termRuntimeRef.current = null
    disconnectTransport()
    // eslint-disable-next-line react-hooks/immutability -- connecting runs from a user action or reconnect, after render has declared `clearActiveSession`
    clearActiveSession()
    setProjects([]); setSessions([]); setHarnessOptions([]); harnessOptionsRef.current = []; setProject(null)
    harnessSelection.clearUserChosen()
    workspaceCacheRef.current.persistence?.dispose()
    activePairingIdRef.current = pairingId
    setActivePairingId(pairingId)
    setActiveMeshId(preparedConnection ? preparedConnection.client.meshId : meshId)
    // A dial from a live workspace starts over like one from the device list.
    if (!preparedConnection) setConnectionState('offline')
    routedEnvironmentIdRef.current = null
    setRoutedEnvironmentId(null)
    // Initialize once, before showing cached data. Revalidation must never clear
    // text/attachments typed into this landing or replace a session opened there.
    if (!preparedConnection) remoteDraftsRef.current.begin()
    const initialShellRequest = shellDetailsRequestRef.current
    const cachedProjects = persisted.get<Project[]>('projects')
    let cachedProject: Project | undefined
    if (Array.isArray(cachedProjects)) {
      const validProjects = cachedProjects.filter(row => row && typeof row.path === 'string' && typeof row.name === 'string')
      cachedProject = validProjects[0]
      setProjects(validProjects)
      if (validProjects[0]) { setProject(validProjects[0]); setScreen('chat') }
    }
    // Nothing to show until the host answers: its row carries the progress.
    if (!cachedProject && !preparedConnection) setScreen('pair')
    const cachedHarnesses = persisted.get<RemoteHarnessOption[]>('harness-options')
    const validCachedHarnesses = Array.isArray(cachedHarnesses)
      ? cachedHarnesses.filter(row => row && typeof row.provider === 'string')
      : []
    if (validCachedHarnesses.length > 0) {
      harnessOptionsRef.current = validCachedHarnesses
      setHarnessOptions(validCachedHarnesses)
      if (!preparedConnection) harnessSelection.applyDefaultOption(validCachedHarnesses[0])
    }

    networkLedger.checkpoint('cache-loaded')
    // Project rows follow the host: re-read on its signal and after a redial,
    // which missed any signal sent meanwhile. A failed read keeps what is shown.
    const refreshProjects = (activeClient: RelayClient | null) => {
      if (!activeClient) return
      void readProjects(activeClient).then(rows => {
        if (connectGeneration !== connectGenerationRef.current) return
        persisted.set('projects', rows)
        setProjects(rows)
        logSidebar('projects refreshed', { count: rows.length })
      }).catch(error => logSidebar('projects refresh failed', { reason: error instanceof Error ? error.message : String(error) }))
    }
    const connectionHooks: Parameters<typeof createMobileRelayConnection>[0] = {
      // The workspace surfaces (drawer lists, drafts, activity) read the raw
      // batch on arrival: they must stay current with no session open, and a
      // batch held back while a session restores reaches only that session.
      onArrived: (events) => {
        if (connectGeneration !== connectGenerationRef.current) return
        mobileVoiceRef.current.ingest(events)
        remoteDraftsRef.current.ingest(events)
        scheduledSendRef.current?.ingest(events)
        workspaceActivity.ingest(events, client)
        additionalDirsRef.current.ingest(events)
        const listChanges = sessionListChanges(events)
        if (listChanges.length) {
          // A change carrying its row patches the cached list in place; a bare one makes it re-read.
          const remoteScopes = new Set<string>()
          let deltas = 0
          for (const change of listChanges) {
            const scope = change.environmentId && change.environmentId !== client.environmentId
              ? resolveEnvironmentCacheScope(multiDeviceRef.current.buckets, change.environmentId)
              : undefined
            if (change.delta) {
              deltas++
              cache.applyDelta(change.projectPath, change.delta, scope)
            } else {
              cache.invalidate(change.projectPath, scope)
              if (scope) remoteScopes.add(scope)
            }
          }
          for (const scope of remoteScopes) cache.invalidateEnvironment(scope)
          setSessionListRevision((n) => n + 1)
          logSidebar('lists changed', { paths: [...new Set(listChanges.map((change) => change.projectPath))].join(','), deltas, invalidations: listChanges.length - deltas })
        }
        if (projectListChanged(events)) {
          logSidebar('project list changed')
          refreshProjects(workspaceClientRef.current)
          for (const event of events) {
            if (event && typeof event === 'object') {
              const frame = event as { type?: unknown; environmentId?: unknown }
              if (frame.type === 'project_list_changed' && typeof frame.environmentId === 'string' && frame.environmentId !== client.environmentId) {
                void multiDeviceRef.current.refreshEnvironment(frame.environmentId)
              }
            }
          }
        }
        // A machine that came up gets its projects read and its workspace followed; one that went away stops.
        if (environmentListChanged(events)) {
          logSidebar('environment list changed')
          void multiDeviceRef.current.refreshReachability()
        }
      },
      onEvents: (events, epoch) => {
        if (connectGeneration !== connectGenerationRef.current) return
        sessionLinkCandidateRef.current?.ingest(events, epoch)
        logRelayEventTypes(events)
        const removed = sessionRemovalStatus(events, runtimeRef.current, epoch)
        if (removed) {
          composerSwitchRef.current(null)
          clearActiveSession()
          returnToWorkspace()
          setStatus(removed === 'Desktop disconnected this session' ? '' : removed)
          return
        }
        runtimeRef.current?.ingest(events, epoch)
        // The runtime does not reduce mod events; the document's mod client does.
        const openSession = runtimeRef.current?.sessionId
        for (const event of events as AgentEvent[]) {
          if (event?.type?.startsWith('mod_') && event.sessionId === openSession) inject(webRef, { type: 'modEvent', event })
        }
      },
      onTerminal: (payload) => termRuntimeRef.current?.ingest(payload),
      onControlLost: (resource, error) => {
        if (connectGeneration !== connectGenerationRef.current) return
        if ('terminalId' in resource) termRuntimeRef.current?.controlLost(resource, error)
        else if (runtimeRef.current?.sessionId === resource.sessionId && (runtimeRef.current.sourceEnvironmentId ?? client.environmentId) === resource.environmentId) {
          composerSwitchRef.current(null)
          clearActiveSession()
          returnToWorkspace()
          setStatus('')
        }
      },
      onWorkspaceSnapshot: (topic, snapshot) => {
        if (connectGeneration !== connectGenerationRef.current) return
        if (topic.environmentId !== client.environmentId) {
          // A late snapshot from a host switched off on this phone.
          if (multiDeviceRef.current.mutedEnvironmentIds.has(topic.environmentId)) return
          if (topic.kind === 'projects') {
            void multiDeviceRef.current.refreshEnvironment(topic.environmentId)
          } else if (topic.kind === 'sessionList') {
            cache.invalidateEnvironment(resolveEnvironmentCacheScope(multiDeviceRef.current.buckets, topic.environmentId))
            setSessionListRevision(n => n + 1)
            // The host's live rows (running, waiting for input) merge in as pushed ones: replacing would drop other hosts' rows.
            const { activities } = snapshot as { activities?: import('@superone/shared/session-activity').SessionActivity[] }
            if (Array.isArray(activities)) workspaceActivity.ingest(activities.map(activity => ({ type: 'session_activity', activity, environmentId: topic.environmentId })), client)
          }
          return
        }
        const value = snapshot as { projects?: Project[]; drafts?: import('@superone/shared/environment/draft-rpc').DraftListEntry[]; activities?: import('@superone/shared/session-activity').SessionActivity[] }
        if (topic.kind === 'projects' && Array.isArray(value.projects)) {
          persisted.set('projects', value.projects)
          setProjects(value.projects)
          void multiDeviceRef.current.refreshEnvironment(topic.environmentId)
        } else if (topic.kind === 'drafts' && Array.isArray(value.drafts)) remoteDraftsRef.current.ingestSnapshot(value.drafts)
        else if (topic.kind === 'sessionList') {
          cache.invalidateAll()
          setSessionListRevision(n => n + 1)
          if (Array.isArray(value.activities)) workspaceActivity.ingestSnapshot(value.activities, client)
        }
      },
      onWorkspaceRecovery: (topic, error) => {
        if (connectGeneration !== connectGenerationRef.current || !client.connected || error) return
        if (multiDeviceRef.current.mutedEnvironmentIds.has(topic.environmentId)) return
        void client.stopWorkspace(topic.environmentId).then(() => client.followWorkspace(topic.environmentId))
          .catch(cause => { if (connectGeneration === connectGenerationRef.current) setStatus(cause instanceof Error ? cause.message : 'Could not recover workspace') })
      },
      restore: async (activeClient) => {
        await activeClient.followWorkspace()
        setComposerConnection(activeClient, true)
        invalidateGitResources(activeClient)
        forgetEnvironmentMethods(activeClient)
        const runtime = runtimeRef.current
        const refreshDrafts = remoteDraftsRef.current.reconnect().catch((error) => {
          if (connectGeneration === connectGenerationRef.current) setStatus(error instanceof Error ? error.message : 'Could not restore drafts')
        })
        markHarnessResourcesStale(activeClient)
        refreshProjects(activeClient)
        void loadMcpIcons(activeClient, runtime?.projectPath).then(() => {
          if (runtime && runtimeRef.current === runtime) syncSheets(runtime)
        })
        if (!runtime) {
          await refreshDrafts
          return activeClient.releaseBuffer().epoch
        }
        try {
          await runtime.reopen()
        } catch (error) {
          if (!(error instanceof RestoreRejectedError)) throw error
          // The desktop answered, so the link is up; only this session cannot
          // come back. Redialling would get the same answer forever.
          logConnection('restore rejected', { reason: error.message })
          composerSwitchRef.current(null)
          clearActiveSession()
          returnToWorkspace()
          return activeClient.buffer.epoch
        }
        termRuntimeRef.current?.recover()
        return runtime.epoch
      },
      currentEpoch: (activeClient) => runtimeRef.current?.epoch ?? activeClient.buffer.epoch,
      onConnection: (state, epoch) => {
        if (connectGeneration !== connectGenerationRef.current) return
        mobileVoiceRef.current.service.connection(state === 'connected')
        setComposerConnection(client, state === 'connected')
        // A socket that was down missed every invalidation sent meanwhile.
        if (state === 'connected' && connectionRef.current?.state !== 'connected') {
          cache.invalidateAll()
          setSessionListRevision((n) => n + 1)
          logSidebar('all lists invalidated', { after: connectionRef.current?.state ?? null })
        }
        connectionRef.current = { state, epoch }
        setConnectionState(state)
        // A redial may have switched routes (LAN ↔ relay).
        if (state === 'connected') setActiveTransport(client.transport)
        if (state === 'connected') setActiveMeshId(client.meshId)
        if (state === 'connected') desktopUpgrade.clear()
        inject(webRef, { type: 'setConnection', state, epoch })
        // The row falls back to discovery's verdict now; make sure it is current.
        if (state === 'offline') void discovery.refresh({ reset: false })
        // Connection feedback has one structured home in the header/sidebar.
        // Clear unrelated transient copy instead of painting a second status row.
        setStatus('')
      },
      onStatus: () => { /* DeviceStatus + reconnect own connection feedback. */ },
      onFatalError: error => {
        if (connectGeneration !== connectGenerationRef.current) return
        if (error instanceof DesktopUpgradeRequiredError) desktopUpgrade.show(error, hostName ?? t('Desktop'), pairingId)
        else setStatus(error.message)
      },
      onReconnectInfo: setReconnect,
      isDesktopOnline: () => checkRelayDesktopOnline({ relayUrl, roomId: link.roomId }).catch(() => false),
      endpoint: { relayUrl, link, identity: { deviceId: activeDeviceId, deviceName: getMobileDeviceName() } },
      resolveLan: () => discovery.resolveLan(pairingId),
      onShutdown: () => {
        setConnectionState('offline')
        setStatus('')
        setScreen('pair')
      },
      onKicked: () => {
        // The desktop no longer accepts this phone's key: removed there, or
        // paired before per-device keys. Only a new pairing brings it back.
        setConnectionState('offline')
        setScreen('pair')
        void updatePairings(rows => rows.map(row => row.id === pairingId ? { ...row, keyId: undefined } : row))
        setStatus(t('This phone was removed from the desktop. Pair it again to reconnect.'))
      },
      suppressDisconnect: () => suppressReconnectRef.current,
      meshChannel: () => storedPhoneMeshCredential(mobileKv, link, desktopDeviceId, meshId),
    }
    const connection = preparedConnection ?? createMobileRelayConnection(connectionHooks)
    if (preparedConnection) preparedConnection.adoptHooks(connectionHooks)
    const { client, reconnectController, dial } = connection
    bindHarnessPersistence(client, persisted)
    reconnectControllerRef.current = reconnectController
    adoptClient(client)
    prepared?.adoptConnection()
    workspaceCacheRef.current = cache
    setWorkspaceCache(cache)
    if (!preparedConnection) await dial(parseLanHostPort(hp))
    if (connectGeneration !== connectGenerationRef.current) return false
    await client.followWorkspace()
    if (connectGeneration !== connectGenerationRef.current) return false
    setActiveTransport(client.transport)
    if (preparedConnection) {
      persisted.set('projects', preparedWorkspace!.projects)
      persisted.set('harness-options', preparedWorkspace!.options)
      setProjects(preparedWorkspace!.projects)
      harnessOptionsRef.current = preparedWorkspace!.options
      setHarnessOptions(preparedWorkspace!.options)
      connectionRef.current = { state: 'connected', epoch: client.buffer.epoch }
      setConnectionState('connected')
      void loadMcpIcons(client, prepared?.target.projectPath).catch(error => {
        if (clientRef.current && sessionLinkBaseClient(clientRef.current) === client) setStatus(error instanceof Error ? error.message : 'Could not load tool icons')
      })
      return true
    }
    const identity = client.rpc<{ environmentId?: string }>('environment.list', {}, { timeoutMs: 8_000 })
    // Pairing persistence may outlive this RPC; observe an early handshake refusal immediately.
    void identity.catch(() => {})
    await rememberPairing({
      id: desktopDeviceId || hostName || relayUrl,
      relayUrl,
      ...linkFields(link),
      hostName,
      lan: hp.includes(':') ? hp : undefined,
      desktopDeviceId,
    })
    if (connectGeneration !== connectGenerationRef.current) return false
    void identity.then(verified => {
      if (verified?.environmentId && connectGeneration === connectGenerationRef.current) return rememberPairing({ id: pairingId, relayUrl, ...linkFields(link), hostName, lan: hp.includes(':') ? hp : undefined, desktopDeviceId, environmentId: verified.environmentId })
    }).catch(error => { if (connectGeneration === connectGenerationRef.current) setStatus(error instanceof Error ? error.message : 'Could not save host identity') })
    // Every await here is a full round trip, and over the relay each one is
    // hundreds of milliseconds; independent requests go out together.
    // The harness list is already ordered and labelled the way the host's own
    // new-session surface shows them.
    const { projects: projectRows, options } = await readConnectionWorkspace(client)
    if (clientRef.current !== client) return false
    persisted.set('projects', projectRows)
    persisted.set('harness-options', options)
    setProjects(projectRows)
    if (clientRef.current !== client) return false
    harnessOptionsRef.current = options
    setHarnessOptions(options)
    if (shellDetailsRequestRef.current !== initialShellRequest || runtimeRef.current || sessionTransitionRef.current.isActive) return true
    harnessSelection.applyDefaultOption(options[0])
    const initialProject = projectRows.find(row => row.path === cachedProject?.path) ?? projectRows[0]
    if (initialProject) {
      // Warm only the selected harness; another provider may start a process
      // merely to list models and is loaded when the user chooses it.
      await openProject(initialProject, false)
      if (clientRef.current !== client || shellDetailsRequestRef.current !== initialShellRequest + 1 || runtimeRef.current || sessionTransitionRef.current.isActive) return true
      loadLandingSettings(client, initialProject.path)
      if (!cachedProject) setScreen('chat')
    } else {
      await loadMcpIcons(client)
      if (clientRef.current !== client) return false
      // Nothing to run a session in yet — land on the picker, which owns Add Project.
      setScreen('project-picker')
    }
    setStatus('')
    networkLedger.checkpoint('landing-ready')
    return true
  }

  /**
   * Tapping a device it could not reach used to fail with a transport error.
   * Probe once first so an offline desktop is named as such, and dial only the
   * LAN address discovery just confirmed. The address stored at pairing time is
   * a probe candidate, never a dial target: off the desktop's network it is a
   * dead route, and dialling it would time out where the relay would have
   * connected — the row said Online because the relay answered.
   */
  const connectToPairing = async (item: SavedPairing, reportErrors = false) => {
    if (connectingPairingId) return
    // Unknown link hosts open the device list without retiring the source.
    // Tapping that still-connected device should resume it, not reset its chat.
    if (item.id === activePairingIdRef.current && clientRef.current && connectionState === 'connected' && project) {
      ++sessionLinkGenerationRef.current
      setStatus('')
      setScreen('chat')
      return
    }
    const link = hostLinkOf(item)
    if (!link) {
      setStatus(t('This desktop was paired before a security update. Show a new pairing code on the desktop and scan it to reconnect.'))
      return
    }
    setConnectingPairingId(item.id)
    setConnectingMeshId(meshes.find((mesh) => meshContainsPairing(mesh, item.id, pairings))?.meshId ?? null)
    try {
      if (!isReachable(discovery.statusOf(item))) {
        await discovery.refresh({ reset: false })
        if (!isReachable(discovery.statusOf(item))) {
          if (reportErrors) throw new Error(t('Desktop is unavailable. Choose another device.'))
          return
        }
      }
      const discovered = discovery.lanAddressOf(item.id)
      const lanHostPort = discovered ? `${discovered.host}:${discovered.port}` : undefined
      await connectWithLink(item.relayUrl, link, lanHostPort, item.hostName, item.desktopDeviceId)
    } catch (error) {
      if (reportErrors) throw error
      // The device row moves from Connecting back to Offline; connection
      // failures do not create a second, page-level status message.
    } finally {
      setConnectingPairingId(null)
      setConnectingMeshId(null)
    }
  }

  /** Connects in the mesh tapped. A connection to one of its desktops made in another mesh does not count: it shows that mesh's devices. */
  const connectToMesh = async (mesh: StoredPhoneMesh, reportErrors = false) => {
    if (connectingPairingId) return
    const unavailable = () => { if (reportErrors) throw new Error(t('Desktop is unavailable. Choose another device.')) }
    const inThisMesh = mesh.meshId === activeMeshId
    const statusOf = (item: SavedPairing) => discovery.statusOf(item, { active: inThisMesh, connecting: false })
    const candidates = orderedMeshConnectCandidates(mesh, pairings, statusOf, activePairingIdRef.current)
    if (candidates.length === 0) return unavailable()
    const activeCandidate = inThisMesh ? candidates.find((item) => item.id === activePairingIdRef.current) : undefined
    if (activeCandidate && clientRef.current && connectionState === 'connected' && project) {
      ++sessionLinkGenerationRef.current
      setStatus('')
      setScreen('chat')
      return
    }
    const primary = candidates[0]!
    setConnectingPairingId(primary.id)
    setConnectingMeshId(mesh.meshId)
    try {
      let reachable = candidates.filter((item) => isReachable(statusOf(item)))
      if (reachable.length === 0) {
        await discovery.refresh({ reset: false })
        reachable = orderedMeshConnectCandidates(mesh, pairings, statusOf, activePairingIdRef.current)
          .filter((item) => isReachable(statusOf(item)))
        if (reachable.length === 0) return unavailable()
      }
      for (const candidate of reachable) {
        const link = hostLinkOf(candidate)
        if (!link) continue
        setConnectingPairingId(candidate.id)
        try {
          const discovered = discovery.lanAddressOf(candidate.id)
          const lanHostPort = discovered ? `${discovered.host}:${discovered.port}` : undefined
          await connectWithLink(candidate.relayUrl, link, lanHostPort, candidate.hostName, candidate.desktopDeviceId, undefined, undefined, mesh.meshId)
          return
        } catch {
          continue
        }
      }
      unavailable()
    } finally {
      setConnectingPairingId(null)
      setConnectingMeshId(null)
    }
  }

  const onPair = async (value: string = paste) => {
    const raw = normalizePairingInput(value)
    try {
      if (desktopPairQrKind(raw)) {
        // Another desktop's QR: this phone carries a pairing between two desktops.
        setScreen('pair')
        desktopPairing.start(raw)
        return
      }
      if (isPairingQrInput(raw)) {
        const qr = parsePairQr(raw)
        const activeDeviceId = deviceId || await loadOrCreateMobileId()
        if (!deviceId) setDeviceId(activeDeviceId)
        pairingCancelledRef.current = false
        const { code: c, done } = startPairingHandshake({
          qr,
          mobileDeviceId: activeDeviceId,
          deviceName: getMobileDeviceName(),
          // Held so Cancel can close the socket; the handshake exposes no other
          // way to abort, and clearing the code alone would leave it running.
          openSocket: (url) => {
            const socket = new WebSocket(url)
            pairingSocketRef.current = socket
            return socket as never
          },
        })
        setCode(c)
        setStatus('')
        const paired = await done
        pairingSocketRef.current = null
        setCode(null)
        await connectWithLink(paired.relayUrl || qr.relayUrl, { credential: paired.credential, roomId: paired.roomId }, undefined, paired.hostName, qr.desktopDeviceId)
        return
      }
      if (isPhoneMeshJoinInput(raw)) {
        const invite = parseDesktopInviteQr(raw)
        if (invite) {
          // No code in the QR: an admin phone has a desktop of its own mesh join that one.
          const client = clientRef.current
          if (!client) throw new Error(t('Connect to a desktop of your mesh first.'))
          const roster = await client.rpc<{ meshId?: string; members?: RosterMemberView[] }>('mesh.roster')
          const keys = await readPhoneMeshKeys(kv, roster.meshId)
          const allowed = keys ? movableDesktops(roster, keys) : null
          if (!keys || !allowed?.ok) throw new Error(t('Only a mesh admin phone can join a desktop to another mesh.'))
          setJoinDesktop({ invite, keys, self: allowed.self, desktops: allowed.desktops })
          return
        }
        const qr = parsePhoneMeshJoinQr(raw)
        const activeDeviceId = deviceId || await loadOrCreateMobileId()
        if (!deviceId) setDeviceId(activeDeviceId)
        pairingCancelledRef.current = false
        const { done } = await startPhoneMeshJoin({
          qr,
          name: getMobileDeviceName(),
          environmentId: activeDeviceId,
          openSocket: (url) => {
            const socket = new WebSocket(url)
            pairingSocketRef.current = socket
            return socket as never
          },
        })
        setCode(null)
        setStatus(t('Joining mesh…'))
        const { desktops, lanHostPort } = await done
        pairingSocketRef.current = null
        setCode(null)
        // Every desktop serves a relay room named by its key: remember each, so this
        // phone dials it directly rather than through the desktop it joined by (§9).
        await addPhoneMeshTargets(qr.meshId, desktops)
        setMeshEnabled(true)
        void loadPhoneMeshes(kv).then(setMeshes).catch(() => {})
        const targetName = desktops.find((desktop) => desktop.key.toLowerCase() === qr.to.toLowerCase())?.name
        for (const desktop of desktops) {
          if (desktop.key === qr.to) continue
          await rememberPairing({ id: desktop.key, relayUrl: qr.relayUrl, secret: '', keyId: `mesh:${desktop.key.slice(0, 16)}`, roomId: desktop.key, desktopDeviceId: desktop.key, hostName: desktop.name })
        }
        const meshLink = { credential: { keyId: `mesh:${qr.to.slice(0, 16)}`, secretHex: '' }, roomId: qr.to }
        await rememberPairing({
          id: qr.to,
          relayUrl: qr.relayUrl,
          secret: '',
          keyId: meshLink.credential.keyId,
          roomId: qr.to,
          lan: lanHostPort,
          desktopDeviceId: qr.to,
          hostName: targetName,
        })
        await connectWithLink(qr.relayUrl, meshLink, lanHostPort, targetName, qr.to, undefined, undefined, qr.meshId)
        return
      }
      const json = JSON.parse(raw) as { relayUrl?: string; url?: string; secret?: string; keyId?: string; roomId?: string }
      const url = json.relayUrl ?? json.url
      if (!url || !json.secret || !json.keyId || !json.roomId) throw new Error('JSON needs relayUrl, secret, keyId and roomId')
      await connectWithLink(url, { credential: { keyId: json.keyId, secretHex: json.secret }, roomId: json.roomId })
    } catch (e) {
      pairingSocketRef.current = null
      setCode(null)
      // A cancelled handshake fails by design; do not report it as an error.
      setStatus(pairingCancelledRef.current ? ''
        : e instanceof OutdatedDesktopPairingError ? t('Update SuperOne on the desktop, then pair again.')
        : e instanceof Error ? e.message : 'pair failed')
    }
  }

  const cancelPairing = () => {
    pairingCancelledRef.current = true
    pairingSocketRef.current?.close()
    pairingSocketRef.current = null
    setCode(null)
    setStatus('')
  }

  usePairingDeepLink(onPair)

  const openScanner = async () => {
    const permission = cameraPermission?.granted
      ? cameraPermission
      : await requestCameraPermission()
    if (!permission.granted) {
      setStatus('Camera permission is required to scan a pairing QR')
      return
    }
    scanningRef.current = false
    setScannerOpen(true)
  }

  const onBarcodeScanned = (result: BarcodeScanningResult) => {
    if (!scannerOpen || scanningRef.current) return
    scanningRef.current = true
    setScannerOpen(false)
    setPaste(result.data)
    void onPair(result.data)
  }
  const openProject = async (p: Project, parkDraft = true, transitionOwned = false, forSession = false) => {
    if (!transitionOwned) sessionTransitionRef.current.assertIdle()
    const navigation = ++sessionLinkGenerationRef.current
    restoreWorkspaceRoute(p.path)
    const client = clientRef.current
    if (!client) return
    systemInfoRequestRef.current++
    const projectRequest = ++shellDetailsRequestRef.current
    if (parkDraft && p.path !== project?.path) await remoteDrafts.park()
    if (navigation !== sessionLinkGenerationRef.current || clientRef.current !== client || projectRequest !== shellDetailsRequestRef.current) return
    const cache = workspaceCacheRef.current
    const listRevision = cache.revisionOf(p.path)
    if (p.path !== project?.path) {
      setBranches([]); setCheckedOutBranches([]); setWorktreeInfo(null); setWorktreeDirty({})
    }
    if (forSession) {
      setProject(p)
      setSessions(cache.get(p.path)?.rows ?? [])
      // The chat restores the selected harness and Git state once its transcript is up.
      // The drawer can use the cached page and fetch missing rows when it opens.
      void loadMcpIcons(client, p.path).then(() => {
        const runtime = runtimeRef.current
        if (runtime && runtime.projectPath === p.path && clientRef.current === client) syncSheets(runtime)
      })
      return
    }
    const activeProvider = harnessSelection.selectedProviderRef.current
    const activeAcpAgentId = harnessSelection.selectedAcpAgentIdRef.current
    const preloadKey = activeAcpAgentId && isAcpProtocolHarness(activeProvider)
      ? `acp:${activeAcpAgentId}`
      : suggestionHarnessKey(activeProvider, activeAcpAgentId)
    const targetBucket = findBucketForProjectKey(multiDeviceRef.current.buckets, p.path)
    const targetEnvironmentId = targetBucket?.environmentId
    if (targetEnvironmentId) multiDeviceRef.current.setActiveEnvironmentId(targetEnvironmentId)
    // The switch lands on what this connection last read of the project; the
    // reads below refresh it in place instead of holding the switch for a
    // round trip to the project's host.
    setProject(p)
    setSessions(cache.get(p.path)?.rows ?? [])
    replaceGitInfo(peekGitResource(client, 'git.status', p.path) ?? null)
    void preloadHarnessResources(client, p.path, [preloadKey])
    void loadMcpIcons(client, p.path)
    void refreshGitInfo(p.path).catch(() => {})
    runUiAction(async () => {
      const page = await readProjectSessions(client, p.path, targetEnvironmentId ? { environmentId: targetEnvironmentId } : undefined)
      // This page is the list the drawer would otherwise read again on its next open.
      cache.store(p.path, { rows: page.sessions, total: page.totalCount, revision: listRevision })
      if (clientRef.current === client && projectRef.current?.path === p.path) setSessions(page.sessions)
    }, setStatus, 'failed to load sessions')
  }

  const loadShellDetails = async (
    provider: HarnessId = harnessSelection.selectedProviderRef.current,
    p = project,
    refreshCatalog = false,
    includeWorktreeDirty = false,
    acpAgentId: string | null | undefined = harnessSelection.selectedAcpAgentIdRef.current,
  ) => {
    const client = clientRef.current
    if (!client || !p) return
    const request = ++systemInfoRequestRef.current
    const shellRequest = ++shellDetailsRequestRef.current
    const details = await fetchShellDetails(client, p.path, provider, refreshCatalog, includeWorktreeDirty, isAcpProtocolHarness(provider) ? (acpAgentId ?? null) : null)
    if (shellRequest !== shellDetailsRequestRef.current || clientRef.current !== client) return
    replaceGitInfo(details.git)
    setWorkspaceDirs(details.workspaceDirs)
    setWorktreeInfo(details.worktree)
    setWorktreeDirty(details.worktreeDirty)
    // No `current` here: the hook already remembers what the user claimed on
    // this harness, and handing it back its own rendered state is what used to
    // make the desktop's configured defaults unreachable.
    if (details.system && request === systemInfoRequestRef.current) applySystemInfo(provider, details.system)
    setBranches(details.branches)
    setCheckedOutBranches(details.checkedOutBranches)
  }

  const refreshModels = async () => {
    const client = clientRef.current
    if (!client || !project) throw new Error('Connect to a desktop to refresh models')
    const request = ++systemInfoRequestRef.current
    if (selectedProvider === 'opencode' && runtimeRef.current?.sessionId === sessionId) await runtimeRef.current.refreshResources()
    const info = await requestHarnessResource(client, 'get_system_info', project.path, selectedProvider, { force: true }, selectedAcpAgentId)
    if (request !== systemInfoRequestRef.current || clientRef.current !== client) return
    if (info.error) throw new Error(info.error)
    applySystemInfo(selectedProvider, info)
  }

  // Model and effort ride the next send. Writing them through
  // set_session_settings made a visit-local pick look like the session's
  // identity after switching away and back.
  const selectSessionModel = (model: string) => {
    harnessSelection.selectModel(model)
    setReminderArmed(null)
  }

  const selectSessionEffort = (effort: string) => {
    if (HARNESS_CAPABILITIES[selectedProvider].supportsPersistentEffort && effort === 'persistent' && sessionGoal?.status === 'active') return
    setSelectedEffort(effort)
    setReminderArmed(HARNESS_CAPABILITIES[selectedProvider].supportsPersistentEffort ? codexBorderReminder(effort as CodexReasoningEffort) : null)
  }

  const selectSessionOptionParam = (id: string, value: string) => {
    harnessSelection.setOptionParam(id, value)
    if (id === 'ultracode') setReminderArmed(value === 'true' ? 'ultracode' : null)
  }

  const selectSessionMode = (mode: string) => {
    harnessSelection.selectMode(mode)
    runtimeRef.current?.setSessionSettings(
      selectedProvider === 'dsh' ? { agentPreset: mode } : { mode },
    )
  }

  const selectSessionProvider = (apiProviderId: string | null) => {
    harnessSelection.selectProvider(apiProviderId)
    runtimeRef.current?.setSessionApiProviderId(apiProviderId)
  }

  // App settings are host-independent, so this no longer warms the shell details
  // the old project-settings screen needed.
  const resourcesPath = project?.path
  useEffect(() => {
    const client = clientRef.current
    if (!client || !resourcesPath) return
    return subscribeHarnessResources(client, (type, path, provider, value, acpAgentId) => {
      const activeProvider = harnessSelection.selectedProviderRef.current
      const activeAcpAgentId = harnessSelection.selectedAcpAgentIdRef.current
      if (clientRef.current !== client || path !== resourcesPath || provider !== activeProvider) return
      if (isAcpProtocolHarness(provider) && activeAcpAgentId && acpAgentId !== activeAcpAgentId) return
      if (type === 'get_system_info') applySystemInfo(activeProvider, value as RemoteSystemInfo)
      else setWorkspaceDirs((value as { workspaceDirs?: string[] }).workspaceDirs ?? [])
    })
  }, [connectionState, resourcesPath, selectedProvider, selectedAcpAgentId, applySystemInfo, harnessSelection.selectedProviderRef, harnessSelection.selectedAcpAgentIdRef])

  const openSettings = (origin: SettingsOrigin) => {
    setSettingsOrigin(origin)
    setScreen('settings')
  }

  const openFiles = (origin: FilesOrigin = 'settings') => {
    const p = project
    if (!p) return
    setFilesOrigin(origin)
    setBrowserKind('project')
    setFinderOpen(false)
    setScreen('files')
    runUiAction(() => loadDirectory(hostProjectRoot(p.path), p.path), setStatus, 'failed to load directory')
    // Colours are a nicety, so a repo-less folder or a git hiccup must not stop the
    // listing from appearing — this deliberately does not go through runUiAction.
    void gitStatus.refresh(p.path).catch(() => {})
  }

  const refreshFiles = () => {
    runUiAction(() => directory.reload(), setStatus, 'failed to refresh folder')
    if (browserKind === 'project' && project) void gitStatus.refresh(project.path).catch(() => {})
  }

  const createFolder = (name: string) => {
    const client = clientRef.current
    if (!client) return
    void makeDirectory(client, directoryPath, name, directory.project()).then((error) => {
      if (error) { setFolderPrompt((current) => current && { ...current, error }); return }
      setFolderPrompt(null)
      runUiAction(() => directory.load(joinRemotePath(directoryPath, name)), setStatus, 'failed to open folder')
    }).catch((cause) => {
      setFolderPrompt((current) => current && { ...current, error: cause instanceof Error ? cause.message : 'Could not create folder' })
    })
  }

  // File rows in the browser take the same path as a transcript chip: every
  // file opens the fullscreen preview, which decides how to show it.
  const previewFile = (path: string, line?: number, projectPathOverride?: string) => filePreview.open(path, line, undefined, projectPathOverride)

  const createRuntime = (client: RelayClient, environmentId: string | null = null, pairingId = activePairingIdRef.current) => {
    const runtime = new ChatRuntime(client, (_session, hydrate) => {
      if (runtimeRef.current === runtime) syncSheets(runtime, hydrate)
    }, {
      onCachedHydrate: () => { if (runtimeRef.current === runtime) setSessionLoading(false) },
      onDetail: (event) => { if (runtimeRef.current === runtime) inject(webRef, { ...event, type: 'detailUpdate' }) },
      onComposerResult: result => { if (runtimeRef.current === runtime) inject(webRef, { type: 'composerSettled', ...result }) },
      onMcpAppToolRequest: request => { if (runtimeRef.current === runtime) inject(webRef, { type: 'mcpAppToolRequest', request }) },
      onSessionRecap: (sid) => autoRecap.markRecapShown(sid),
      onCommandError: message => { if (runtimeRef.current === runtime) setStatus(message) },
      transcripts: environmentId ? {
        get: (pairingId, path, sid) => sessionTranscriptCache.get(pairingId, JSON.stringify([environmentId, path]), sid),
        put: (pairingId, path, sid, transcript) => sessionTranscriptCache.put(pairingId, JSON.stringify([environmentId, path]), sid, transcript),
        getWindow: (pairingId, path, sid) => sessionTranscriptCache.getWindow!(pairingId, JSON.stringify([environmentId, path]), sid),
        putWindow: (pairingId, path, sid, window) => sessionTranscriptCache.putWindow!(pairingId, JSON.stringify([environmentId, path]), sid, window),
      } : sessionTranscriptCache,
      pairingId: () => pairingId,
      cacheEnvironmentId: environmentId,
      transcriptWindow: { viewport: () => viewportRef.current },
    })
    return runtime
  }
  const bindRuntime = (client: RelayClient, environmentId: string | null = null, preparedRuntime?: ChatRuntime) => {
    setStatus('')
    runtimeRef.current?.dispose()
    const runtime = preparedRuntime ?? createRuntime(client, environmentId)
    adoptRuntime(runtime)
    setSessionVoiceCapability(runtime.realtimeVoice)
    setTerminalUi({ writable: false, title: 'Terminal', tabs: [], activeId: '' })
    termRuntimeRef.current?.dispose()
    const term = new TerminalRuntime(client, (paints) => {
      if (termRuntimeRef.current !== term) return
      for (const p of paints) {
        inject(termRef, p)
        if (p.kind === 'error') setStatus(p.message)
      }
      setTerminalUi((current) => {
        const next = term.ui
        return current.writable === next.writable
          && current.title === next.title
          && current.activeId === next.activeId
          && current.tabs === next.tabs
          ? current
          : next
      })
    }, { onEmpty: () => setScreen('chat') })
    termRuntimeRef.current = term
    return runtime
  }

  const refreshRuntimeCatalog = (
    runtime: ChatRuntime,
    provider: HarnessId,
    restoreSelection = false,
    acpAgentId: string | null | undefined = harnessSelection.selectedAcpAgentIdRef.current,
  ) => {
    const targetAcpAgentId = isAcpProtocolHarness(provider) ? (runtime.session.acpAgentId ?? acpAgentId ?? null) : null
    const request = ++systemInfoRequestRef.current
    refreshSessionCatalog(() => runtime.loadSystemInfo(provider, targetAcpAgentId),
      () => request === systemInfoRequestRef.current && runtimeRef.current === runtime,
      (info) => applySystemInfo(
        provider,
        info,
        restoreSelection ? openedSessionSelection(provider, {
          ...runtime.session,
          permissionMode: runtime.permissionMode,
        }) : undefined,
      ),
      (error) => setStatus(error instanceof Error ? error.message : 'Could not load agent settings'))
  }
  const resetSessionChrome = () => {
    transcriptSync.reset()
    systemInfoRequestRef.current++
    resetSessionIndicators()
    setReminderArmed(null)
    setReminderTurn(null)
    setPerm(null)
    nativeInputs.resetView()
    setPlan(null)
    promptCollapse.reset()
    setStreaming(false)
    setSendingSessionId(null)
    setHasTranscript(false)
    setTodos({})
    setPromptSuggestions([])
    setContextAttachments([])
    setRemovingContextViews([])
    setContextError('')
    setPendingSandboxMode(null)
    setActiveContinuedFrom(null)
    setActiveContinuedIn(null)
    setActiveSourceEnvironmentId(null)
    predecessorSentRef.current = null
  }
  const clearActiveSession = () => {
    if (runtimeRef.current) void clientRef.current?.stopSession().catch(() => {})
    runtimeRef.current?.dispose()
    adoptRuntime(null)
    setSessionVoiceCapability(undefined)
    termRuntimeRef.current?.dispose()
    termRuntimeRef.current = null
    setSessionId(null)
    setActiveSessionTitle('New session')
    setSessionLoading(false)
    setHasTranscript(false)
    resetSessionChrome()
    // Session-scoped folders belong to the session that had them. Left behind,
    // they would ride into the next one the landing starts.
    additionalDirsRef.current.clearSessionDirs()
  }
  const leaveActiveSession = () => {
    runUiAction(async () => {
      // Leaving clears the runtime ref synchronously; render follows it at once.
      const leaving = leaveMobileSession(clientRef.current, runtimeRef)
      setSessionRuntime(runtimeRef.current)
      try { await leaving } finally { clearActiveSession() }
    }, setStatus, 'leave session failed')
  }
  const failSessionTransition = (error: unknown) => {
    // The newer switch owns the screen. This one's failure must not clear it or toast.
    if (error instanceof SessionTransitionSupersededError || isAbortError(error)) return
    switchComposerDraft(null)
    clearActiveSession()
    returnToWorkspace()
    setStatus(errorMessage(error, 'session transition failed'))
  }
  const restoreWorkspaceRoute = (path = projects[0]?.path) => {
    const client = clientRef.current
    if (!client || !routedEnvironmentIdRef.current) return
    switchComposerDraft(null, path, null)
    leaveActiveSession()
    adoptClient(sessionLinkBaseClient(client))
    routedEnvironmentIdRef.current = null
    setRoutedEnvironmentId(null)
    // Session settings and credential ids belong to their execution host. They
    // must not override the paired desktop's defaults on its new-session page.
    harnessSelection.resetForProvider(harnessSelection.selectedProviderRef.current, harnessSelection.selectedAcpAgentIdRef.current)
    setProject(projects.find(row => row.path === path) ?? projects[0] ?? null)
  }
  /** `target` is the project the transition opens; the screen follows it until the transition ends. */
  const runWorkspaceTransition = async (action: (signal: AbortSignal) => Promise<void>, target?: Project | null) => {
    const switching = target && target.path !== project?.path ? target : null
    if (switching) setSwitchingProject(switching)
    try {
      await sessionTransitionRef.current.run(async (signal) => {
        ++sessionLinkGenerationRef.current
        await action(signal)
      })
    } finally {
      if (switching) setSwitchingProject((current) => current === switching ? null : current)
    }
  }
  const openSession = (row: SessionRow, targetProject = project) => runWorkspaceTransition(async (signal) => {
    const client = clientRef.current
    const p = targetProject
    if (!client || !p) return
    if (p.path !== project?.path) {
      await openProject(p, true, true, true)
      if (signal.aborted) return
    }
    restoreWorkspaceRoute(p.path)
    if (clientRef.current !== client) return
    await remoteDrafts.park()
    if (signal.aborted) return
    if (runtimeRef.current?.sessionId === row.sessionId && runtimeRef.current.projectPath === p.path) {
      transcriptSync.activate()
      setScreen('chat')
      return
    }
    switchComposerDraft(row.sessionId, p.path, null)
    setSessionLoading(true)
    try {
      resetSessionChrome()
      setSessionId(row.sessionId)
      setActiveSessionTitle(row.title || 'Untitled')
      const provider = (row.provider ?? 'claude') as HarnessId
      const targetAcpAgentId = row.acpAgentId ?? null
      // Until the new catalog arrives, omit model overrides and let this
      // session retain its host-owned settings instead of sending the last
      // session's model/effort with a quick first message.
      harnessSelection.resetForProvider(provider, targetAcpAgentId)
      setHarness(provider)
      const runtime = bindRuntime(client)
      setScreen('chat')
      await runtime.open(p.path, row.sessionId, undefined, signal)
      if (signal.aborted || runtimeRef.current !== runtime) return
      setSessionLoading(false)
      console.info('[SessionRestore]', runtime.restoreMetrics)
      refreshRuntimeCatalog(runtime, provider, true, targetAcpAgentId)
      // A turn may have ended while this session was not on screen — the chip
      // only watches the open session, so coming back has to re-read the tree.
      void refreshGitInfo(p.path).catch(() => {})
    } finally {
      if (!signal.aborted) setSessionLoading(false)
    }
  }).catch(failSessionTransition)

  /**
   * Open a row from a cross-project list (search, a transcript link): the row
   * names its project, which may be one the drawer has never listed.
   */
  const openSessionAnywhere = async (row: SessionRow) => {
    const target = projects.find((item) => item.path === row.projectPath)
      ?? (row.projectPath ? { path: row.projectPath, name: row.projectName ?? row.projectPath } : project)
    if (!target) throw new Error('no project for this session')
    // Project loading belongs to the switch itself. Doing it first used to reject
    // the new switch while the previous restore still held the buffer.
    await openSession(row, target)
  }

  // A push names its desktop (the saved pairing) and the session to open.
  // It is acted on as the push, the connection or the pairings change.
  const followPush = useEffectEvent(() => {
    if (!pushOpen) return
    if (pushOpen.route && pushOpen.route !== activePairingId) {
      const target = pairings.find((item) => item.id === pushOpen.route)
      if (!target) { setPushOpen(null); return }
      if (pushConnectRef.current === target.id) return
      pushConnectRef.current = target.id
      void connectToPairing(target, true)
      return
    }
    const client = workspaceClientRef.current
    if (connectionState !== 'connected' || !client) return
    pushConnectRef.current = null
    const { sessionId: targetId } = pushOpen
    setPushOpen(null)
    void runUiAction(async () => {
      const row = await findSession(client, targetId)
      if (!row) throw new Error('that session is no longer on the host')
      await openSessionAnywhere(row)
    }, setStatus, 'failed to open session')
  })
  // eslint-disable-next-line react-hooks/set-state-in-effect -- a push is consumed, or dropped, as the connection and pairings it waits for change
  useEffect(() => { followPush() }, [pushOpen, activePairingId, connectionState, pairings])

  const openLinkedSession = (ref: SessionRef): Promise<void> => {
    const generation = ++sessionLinkGenerationRef.current
    const task = sessionLinkQueueRef.current.then(async () => {
      if (generation !== sessionLinkGenerationRef.current) return
      const sourceClient = clientRef.current
      const sourceRuntime = runtimeRef.current
      if (!sourceClient) throw new Error('not connected')
      if (sourceRuntime?.sessionId === ref.sessionId && sourceRuntime.sourceEnvironmentId === ref.environmentId) return
      const connectionGeneration = connectGenerationRef.current
      const stillSource = () => generation === sessionLinkGenerationRef.current && sourceRuntime === runtimeRef.current
      const isCurrent = () => stillSource() && connectionGeneration === connectGenerationRef.current
      let resolved: ResolvedSessionLink | null = null
      try {
        resolved = await resolveSessionLink({ ref, client: sourceClient, currentPairingId: activePairingIdRef.current ?? '', pairings,
          identity: { deviceId: deviceId || await loadOrCreateMobileId(), deviceName: getMobileDeviceName() },
          activeEnvironmentId: sourceRuntime?.sourceEnvironmentId ?? sourceClient.environmentId,
          viewport: viewportRef.current,
          cachedWindow: (pairingId, target) => sessionTranscriptCache.getWindow!(pairingId,
            target.connectionId ? JSON.stringify([target.ref.environmentId, target.projectPath]) : target.projectPath, target.ref.sessionId),
          resolveLan: pairingId => discovery.resolveLan(pairingId),
          meshKv: mobileKv,
          onCandidate: candidate => { sessionLinkCandidateRef.current = candidate },
          isCurrent,
        })
        if (!isCurrent()) { resolved.retire(); return }
        // Restore owns a real subscription. Keep its cleanup and activation in
        // the same lock so stale cleanup cannot unsubscribe an ordinary restore.
        await sessionTransitionRef.current.run(async () => {
          const candidate = await resolved!.restore()
          const environmentScope = candidate.target.connectionId ? ref.environmentId : null
          await activatePreparedSessionLink(candidate, {
            isCurrent,
            createRuntime: () => createRuntime(candidate.client, environmentScope, candidate.pairing?.id ?? activePairingIdRef.current),
            parkSource: () => remoteDraftsRef.current.park(),
            adoptConnection: () => {
              const pairing = candidate.pairing!
              const link = hostLinkOf(pairing)
              if (!link) throw new Error(t('This desktop was paired before a security update. Show a new pairing code on the desktop and scan it to reconnect.'))
              return connectWithLink(pairing.relayUrl, link, pairing.lan, pairing.hostName, pairing.desktopDeviceId, candidate, stillSource)
            },
            ownsConnection: () => clientRef.current === candidate.connection?.client && !runtimeRef.current,
            // The view commits its native stream and retires the source on this channel.
            leaveSource: () => {},
            activate: detached => {
              adoptClient(candidate.client)
              const targetProject = { path: candidate.target.projectPath, name: candidate.target.projectPath.split('/').pop() || candidate.target.projectPath }
              setProject(targetProject)
              routedEnvironmentIdRef.current = environmentScope
              setRoutedEnvironmentId(environmentScope)
              switchComposerDraft(ref.sessionId, targetProject.path, environmentScope)
              resetSessionChrome()
              setSessionId(ref.sessionId)
              setActiveSessionTitle(candidate.target.title || 'Untitled')
              const provider = (candidate.target.harness || 'claude') as HarnessId
              harnessSelection.resetForProvider(provider, candidate.target.acpAgentId)
              setHarness(provider)
              const runtime = bindRuntime(candidate.client, environmentScope, detached as ChatRuntime)
              setScreen('chat')
              syncSheets(runtime, true)
              setSessionLoading(false)
              refreshRuntimeCatalog(runtime, provider, true, candidate.target.acpAgentId)
            },
          })
        })
      } catch (error) {
        resolved?.retire()
        if (!isCurrent()) return
        if (error instanceof Error && error.message.includes('Unknown session environment')) setScreen('pair')
        throw error
      }
    })
    sessionLinkQueueRef.current = task.catch(() => {})
    return task
  }

  /**
   * Runs one session-list command. The list applies its own change only when
   * this resolves true, so a rejected command leaves the row exactly as it was
   * and the status line carries the reason.
   */
  const runSessionOp = async (op: () => Promise<unknown>, fallback: string): Promise<boolean> => {
    try {
      await op()
      return true
    } catch (error) {
      setStatus(error instanceof Error && error.message ? error.message : fallback)
      return false
    }
  }

  const pinSession = async (row: SessionRow, pinned: boolean, targetProject = project) => {
    const client = workspaceClientRef.current
    const p = targetProject
    if (!client || !p) throw new Error('no active project')
    await operateProjectSession(client, p.path, row.sessionId, 'session.setUiFlags', { isPinned: pinned })
    if (p.path === project?.path) {
      setSessions((current) => current.map((item) => (
        item.sessionId === row.sessionId ? { ...item, isPinned: pinned } : item
      )))
    }
  }

  const removeSession = async (row: SessionRow, targetProject = project) => {
    const client = workspaceClientRef.current
    const p = targetProject
    if (!client || !p) throw new Error('no active project')
    await operateProjectSession(client, p.path, row.sessionId, 'session.remove', {})

    if (p.path === project?.path) setSessions((current) => current.filter((item) => item.sessionId !== row.sessionId))
    if (!routedEnvironmentIdRef.current && runtimeRef.current?.sessionId === row.sessionId && runtimeRef.current.projectPath === p.path) {
      switchComposerDraft(null)
      leaveActiveSession()
      returnToWorkspace()
    }
  }

  /**
   * Move a session into or out of the project's Settled group. The chat stays
   * open: settling finishes the harness, it does not discard the transcript.
   */
  const settleSession = async (row: SessionRow, settled: boolean, targetProject = project) => {
    const client = workspaceClientRef.current
    const p = targetProject
    if (!client || !p) throw new Error('no active project')
    await operateProjectSession(client, p.path, row.sessionId, 'session.setUiFlags', { isSettled: settled })
    if (p.path === project?.path) {
      setSessions((current) => settled
        ? current.filter((item) => item.sessionId !== row.sessionId)
        : current.some((item) => item.sessionId === row.sessionId) ? current : [row, ...current])
    }
  }

  const sessionListActions = {
    onPinSession: (p: Project, row: SessionRow, pinned: boolean) =>
      runSessionOp(() => pinSession(row, pinned, p), `failed to ${pinned ? 'pin' : 'unpin'} session`),
    onSettleSession: (p: Project, row: SessionRow, settled: boolean) =>
      runSessionOp(() => settleSession(row, settled, p), `failed to ${settled ? 'settle' : 'unsettle'} session`),
    onDeleteSession: async (p: Project, row: SessionRow) => {
      setDeletingSessionIds((current) => new Set(current).add(row.sessionId))
      const ok = await runSessionOp(() => removeSession(row, p), 'failed to delete session')
      if (!ok) {
        setDeletingSessionIds((current) => {
          const next = new Set(current)
          next.delete(row.sessionId)
          return next
        })
      }
      return ok
    },
  }

  /**
   * `continuation` opens the draft continuing the open session instead of an
   * empty one: its composer and checkout, and the old session's draft moves.
   */
  const startNewSession = (targetProject = project, continuation?: {
    from: string
    composer: SessionComposerSnapshot
    worktree: NewSessionWorktreeSelection
    keepRoute?: boolean
    targetHarness?: ContinuationHarnessTarget
  }) => runWorkspaceTransition(async (signal) => {
    const keepRoute = Boolean(continuation?.keepRoute && routedEnvironmentIdRef.current)
    const targetHarness = continuation?.targetHarness
    if (!continuation) {
      harnessSelection.clearUserChosen()
      const hostClient = clientRef.current
      const targetEnvironment = findBucketForProjectKey(multiDeviceRef.current.buckets, targetProject?.path)
      const options = hostClient ? await harnessOptionsForEnvironment(hostClient, targetEnvironment, harnessOptionsRef.current) : harnessOptionsRef.current
      if (signal.aborted) return
      const defaultOption = options[0]
      if (defaultOption) {
        harnessSelection.resetForProvider(defaultOption.provider, defaultOption.acpAgentId ?? null)
      } else {
        harnessSelection.resetForProvider(
          harnessSelection.selectedProviderRef.current,
          harnessSelection.selectedAcpAgentIdRef.current,
        )
      }
    } else if (targetHarness) {
      harnessSelection.resetForProvider(targetHarness.provider, targetHarness.acpAgentId ?? null, { userChosen: true })
      setHarness(targetHarness.provider)
    }
    if (targetProject && targetProject.path !== project?.path) {
      await openProject(targetProject, true, true)
      if (signal.aborted) return
    }
    setSessionLoading(false)
    if (!keepRoute) {
      const wasRouted = !!routedEnvironmentIdRef.current
      restoreWorkspaceRoute()
      if (wasRouted && targetProject && parseEnvironmentProjectKey(targetProject.path).isLocalHost && !projects.some(row => row.path === targetProject?.path)) targetProject = projects[0] ?? null
    }
    await remoteDrafts.park()
    const fromKey = composerLocationRef.current.key
    switchComposerDraft(null, targetProject?.path, keepRoute ? routedEnvironmentIdRef.current : null)
    if (continuation) sessionDrafts.stash(fromKey, EMPTY_SESSION_COMPOSER)
    const composer = continuation?.composer ?? EMPTY_SESSION_COMPOSER
    composerDraft.replaceWith(composer)
    setAttachments(composer.attachments)
    composerQuotes.set(composer.quotes ?? EMPTY_COMPOSER_QUOTES)
    suggestions.applyProgrammatic(composer.text)
    leaveActiveSession()
    setWorktreeSelection(continuation?.worktree ?? LOCAL_WORKTREE_SELECTION)
    setContinuesFrom(continuation?.from ?? null)
    setStatus('')
    setActiveSessionTitle('New session')
    setScreen('chat')
    remoteDrafts.begin()
    const client = clientRef.current
    if (client && targetProject) {
      if (targetHarness) {
        void loadShellDetails(targetHarness.provider, targetProject, false, false, targetHarness.acpAgentId ?? null)
      } else {
        loadLandingSettings(client, targetProject.path)
      }
    }
  }, targetProject)
  /** Open a project for a new session — the picker's only exit that keeps state. */
  const chooseProject = (target: Project) =>
    runUiAction(() => {
      if (!sessionId && remoteDrafts.activeId) {
        return runWorkspaceTransition(async (signal) => {
          await openProject(target, false, true)
          if (signal.aborted) return
          setWorktreeSelection(LOCAL_WORKTREE_SELECTION)
          setScreen('chat')
        }, target)
      }
      return startNewSession(target)
    },
      setStatus, 'failed to open project')

  const addProjectFlow = useAddProject({
    rpc: (method, payload) => {
      const client = workspaceClientRef.current
      if (!client) throw new Error('Connect to a desktop to browse projects')
      const route = routeAddProjectCall(multiDeviceRef.current.buckets, addProjectEnvIdRef.current, method, payload ?? {})
      return client.rpc(method, route.payload, route.environmentId ? { environmentId: route.environmentId } : {})
    },
    onAdded: (path) => {
      const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path
      const envId = addProjectEnvIdRef.current
      const bucket = envId ? multiDeviceRef.current.buckets.find((item) => item.environmentId === envId) : undefined
      if (bucket && !bucket.isLocalHost) {
        const key = environmentProjectKey(bucket.connectionId, path, false)
        void multiDeviceRef.current.refreshEnvironment(bucket.environmentId)
        multiDeviceRef.current.setActiveEnvironmentId(bucket.environmentId)
        chooseProject({ path: key, name })
        return
      }
      const added = { path, name }
      setProjects((current) => current.some((row) => row.path === path) ? current : [added, ...current])
      if (envId) void multiDeviceRef.current.refreshEnvironment(envId)
      chooseProject(added)
    },
  })

  /**
   * Close the Add Project flow onto whatever opened it. From the workspace that
   * is the drawer itself — it closed to make room for the flow, so back has to
   * put it back rather than drop the user on a project list.
   */
  const leaveAddProject = () => {
    if (addProjectOrigin === 'picker') { setScreen('project-picker'); return }
    leaveToWorkspace()
  }

  /**
   * Return to chat with the workspace drawer up again. Every page the drawer
   * opens closes it to take the screen, so leaving that page has to restore
   * it — unless the window is wide enough for the persistent sidebar, which
   * never went away.
   */
  const leaveToWorkspace = () => {
    setScreen('chat')
    if (!shouldUseTabletMultiPane(width, height, 'chat', !!project, hinge)) setSessionSwitcherOpen(true)
  }

  /**
   * The branch page is the only surface that shows file counts and diff stats.
   * Refresh here so an external checkout or a turn we weren't watching cannot
   * leave the dirty summary stale. The header chip only needs dirty/clean, and
   * that is kept current by turn-end and session-switch reads.
   */
  const openGitPage = () => {
    setScreen('branch')
    void refreshGitInfo(project?.path, true).catch(() => {})
    const client = clientRef.current
    const request = ++shellDetailsRequestRef.current
    if (client && project) void requestGitResource(client, 'git.branches', project.path).then(result => {
      if (clientRef.current === client && request === shellDetailsRequestRef.current) setBranches(result.branches ?? [])
    }).catch(() => {})
  }

  /** Checkout or create a branch on the paired desktop, then re-read git state. */
  const changeBranch = async (branch: string, type: 'switch_git_branch' | 'create_git_branch') => {
    const client = clientRef.current
    if (!client || !project) throw new Error('Connect to a desktop to change branches')
    const result = await projectRpc(client, project.path, type === 'switch_git_branch' ? 'git.switchBranch' : 'git.createBranch', { branch }) as { ok?: boolean; error?: string }
    if (result?.ok === false) throw new Error(result.error || 'Could not change branch')
    invalidateGitResources(client, project.path)
    await loadShellDetails()
  }
  /** Switcher pick: an ACP row also pins which agent it stood for. */
  const selectHarness = (option: RemoteHarnessOption) => {
    const client = clientRef.current
    // Mid-switch the tabs are the target device's; its catalog is what the pick needs.
    const target = landingProject
    if (!client || !target) return
    harnessSelection.markUserChosen()
    const request = ++systemInfoRequestRef.current
    const apply = (info: import('@superone/shared/agent-types').RemoteSystemInfo) => {
      if (request !== systemInfoRequestRef.current || clientRef.current !== client) return
      harnessSelection.resetForProvider(option.provider, option.acpAgentId, { userChosen: true })
      setReminderArmed(null)
      applySystemInfo(option.provider, info)
      setHarness(option.provider)
    }
    const cached = peekHarnessResource(client, 'get_system_info', target.path, option.provider, option.acpAgentId)
    if (cached) apply(cached)
    else runUiAction(async () => {
      apply(await requestHarnessResource(client, 'get_system_info', target.path, option.provider, false, option.acpAgentId))
    }, setStatus, 'failed to load agent settings')
  }
  // Switching the working device swaps the harness list; a new-session draft on
  // a harness that device cannot start — even one the user picked — moves to
  // the device's first.
  const adoptEnvironmentDefault = useEffectEvent((options: RemoteHarnessOption[]) => {
    const fallback = sessionId ? null : harnessFallbackFor(options, selectedProvider)
    if (!fallback) return
    harnessSelection.resetForProvider(fallback.provider, fallback.acpAgentId ?? null)
    void loadShellDetails(fallback.provider, project, false, false, fallback.acpAgentId ?? null)
  })
  // Judged once the project has switched too: a catalog load mid-switch would cancel the switch.
  const projectHarnessOptionsSettled = projectHarnessOptionsReady && !switchingProject
  useEffect(() => {
    if (projectHarnessOptionsSettled) adoptEnvironmentDefault(projectHarnessOptions)
  }, [projectHarnessOptions, projectHarnessOptionsSettled])
  /**
   * The first send creates the session it goes into. `turn` is that message:
   * it is painted, and the title taken from it, before the draft flush and the
   * host round trips, so the tap lands like a desktop send — bubble, title, and
   * a "Creating session…" line under it — instead of a blank wait.
   */
  const createSession = async (turn?: { clientMessageId: string; text: string; images: ImageAttachment[]; title: string; userMessageContent: import('@superone/shared/agent-types').ContentBlock[]; quotes?: Pick<ChatMessage, 'userSelections' | 'replyComments'> }, signal?: AbortSignal, forSchedule = false) => {
    const client = clientRef.current
    const p = project
    if (!client || !p) return
    const selectionError = worktreeSelectionError(worktreeSelection, branches, checkedOutBranches)
    if (selectionError) {
      setStatus(selectionError)
      return
    }
    return sessionTransitionRef.current.run(async (transitionSignal) => {
      if (signal?.aborted || transitionSignal.aborted) return
      // Voice leaves any typed text saved as a draft; it never submits a fake first turn.
      if (!turn && !forSchedule) {
        await remoteDrafts.park()
        if (signal?.aborted || transitionSignal.aborted) { remoteDrafts.begin(); return }
      }
      await client.stopSession()
      if (signal?.aborted || transitionSignal.aborted) return
      const runtime = bindRuntime(client)
      const id = (turn || forSchedule ? remoteDrafts.originSessionId : null) ?? randomId()
      // Leave the landing immediately — the first send should look like desktop,
      // not a "Starting session…" wait. Host errors still land on the status line.
      setSessionId(id)
      setActiveSessionTitle(turn?.title.slice(0, 72) || 'New session')
      setScreen('chat')
      if (turn) runtime.stageTurn(turn.clientMessageId, turn.text, turn.images, turn.userMessageContent, turn.quotes)
      const draftControl = turn || forSchedule ? await remoteDrafts.prepareSend() : {}
      if (signal?.aborted || transitionSignal.aborted) return
      await runtime.create(p.path, {
        ...draftControl,
        sessionId: id,
        ...(findBucketForProjectKey(multiDeviceRef.current.buckets, p.path)?.kind === 'cli-node' ? { headlessHost: true } : {}),
        ...(continuesFrom ? { continuesFrom } : {}),
        ...sessionCreationOptions({
          provider: selectedProvider, acpAgentId: selectedAcpAgentId, permissionMode: permMode,
          model: selectedModel, effort: selectedEffort, serviceTier: harnessSelection.serviceTier,
          worktree: worktreeSelection, branch: gitInfo?.branch,
          directories: [...workspaceDirs, ...additionalDirs.sessionDirs], sandboxMode: pendingSandboxMode,
          modeId: harnessSelection.selectedModeId,
          apiProviderId: turn ? harnessSelection.selectedProviderId : harnessSelection.selectedProviderId ?? harnessSelection.defaultProviderId,
        }),
      }, transitionSignal)
      setWorktreeSelection(LOCAL_WORKTREE_SELECTION)
      setContinuesFrom(null)
      if (runtime.sessionId !== id) setSessionId(runtime.sessionId)
      if (forSchedule) {
        // Keep this editable draft under its new session when navigating away.
        composerLocationRef.current = { key: composerDraftKey(activePairingIdRef.current, p.path, runtime.sessionId, routedEnvironmentIdRef.current), sessionId: runtime.sessionId }
      }
      // The picks made on the landing screen are already claimed in the hook —
      // the session was just created from them.
      refreshRuntimeCatalog(runtime, selectedProvider)
      return { projectPath: p.path, sessionId: runtime.sessionId, title: turn?.title || 'New session', harnessId: selectedProvider }
    }).catch(failSessionTransition)
  }

  const scheduledSend = useScheduledSend({
    client: chatClient, connected: connectionState === 'connected', projectPath: project?.path ?? null,
    sessionId, sourceEnvironmentId: sessionRuntime?.sourceEnvironmentId ?? null, runtimeRef, composer: composerDraft, attachments,
    clearAttachments: (sent) => setAttachments(current => current.filter(item => !sent.includes(item))),
    consumeDraft: remoteDrafts.consume, onError: setStatus,
    prepareSession: async () => {
      const client = clientRef.current
      let runtime = runtimeRef.current
      if (sessionTransitionRef.current.isActive) throw new Error('The conversation is still loading. Please try again when it is ready.')
      if (!runtime?.sessionId) {
        if (!harnessSelection.catalogReady) throw new Error(t('Agent settings are unavailable. Refresh the model list and try again.'))
        const created = await createSession(undefined, undefined, true)
        if (!created) throw new Error('Could not create the scheduled conversation')
        runtime = runtimeRef.current
        if (runtime?.sessionId !== created.sessionId) return null
      }
      if (!runtime || !client || clientRef.current !== client) return null
      // Arming is an explicit send decision: retain the selections for the host's later send.
      await client.controlledRpc(runtimeSessionRef(client, runtime.sessionId, runtime.sourceEnvironmentId), 'session.patchSettings', {
        settings: {
          ...(selectedModel ? { model: selectedModel } : {}), ...(selectedEffort ? { effort: selectedEffort } : {}),
          ...(selectedProvider === 'codex' ? { serviceTier: harnessSelection.serviceTier, collaborationMode: remoteDrafts.settings?.codexCollaborationMode ?? undefined } : {}),
          ...(selectedProvider === 'opencode' ? { agent: harnessSelection.selectedAgentId } : {}),
          ...(harnessSelection.claudeFastModePick !== null ? { claudeFastMode: harnessSelection.claudeFastModePick } : {}),
      ...(harnessSelection.ultracodePick !== null ? { ultracode: harnessSelection.ultracodePick } : {}),
        },
      })
      return runtime
    },
  })
  useLayoutEffect(() => { scheduledSendRef.current = scheduledSend })

  // Stable per session: the preview card reads again whenever this changes.
  const projectPath = project?.path
  const previewComposerMcpMention = useMemo(() => projectPath && sessionId
    ? (value: string) => clientRef.current ? previewMcpMention(clientRef.current, projectPath, sessionId, value) : Promise.resolve(null)
    : undefined, [projectPath, sessionId])
  const pendingSendKind = useRef<'send' | 'steer'>('send')
  const send = useComposerSend(composerDraft.editorRef, `${activePairingId}:${project?.path}:${sessionId}`, async () => {
    if (scheduledSend.controls.loading || scheduledSend.controls.busy || scheduledSend.controls.scheduled?.armed) return
    const kind = pendingSendKind.current
    pendingSendKind.current = 'send'
    const sentDraft = composerDraft.capture()
    const text = sentDraft.text.trim()
    const sentQuotes = composerQuotes.ref.current
    if (!text && attachments.length === 0 && !hasComposerQuotes(sentQuotes)) return
    validateTurnAttachments(attachments, text)
    if (sessionTransitionRef.current.isActive) {
      setStatus('The conversation is still loading. Please send again when it is ready.')
      return
    }
    if (!runtimeRef.current?.sessionId && !harnessSelection.catalogReady) {
      setStatus(t('Agent settings are unavailable. Refresh the model list and try again.'))
      return
    }
    if (transcriptSync.hasTimeline) transcriptSync.setView('thread')
    if (isManualRecapCommand(text) && shouldInterceptGrokRecap(selectedProvider, selectedAcpAgentId)) {
      const runtime = runtimeRef.current
      if (!runtime?.sessionId) return
      // The line stays in the draft: sent as a prompt it would not be a recap either.
      if (!await runtime.serves('session.recap')) {
        setStatus(t('Recap is not available on the device running this project.'))
        return
      }
      if (composerDraft.clearSent(sentDraft.revision) && !composerDraft.editorRef.current) suggestions.update('')
      void runtime.requestRecap()
      return
    }
    // Codex's goal lives in the app server, so a `/goal …` line is an RPC rather
    // than a turn — the same intercept the desktop composer makes. A `slash`
    // harness falls through and posts the line as written, which is its whole
    // lifecycle. Nothing is intercepted before a session exists: the goal needs
    // a session row to address, and the first turn is what creates one.
    if (goalCapability?.transport === 'rpc' && runtimeRef.current) {
      const action = goalComposerAction(text, goalCapability.lifecycleArgs)
      // A bare `/goal` has no objective yet; leave the line in the draft rather
      // than posting it as a prompt, since there is no goal mode to enter.
      if (action?.type === 'compose') return
      if (action?.type === 'set') {
        if (!await runtimeRef.current.serves('session.setGoal')) {
          setStatus(t('Goals are not available on the device running this project.'))
          return
        }
        if (composerDraft.clearSent(sentDraft.revision) && !composerDraft.editorRef.current) suggestions.update('')
        // eslint-disable-next-line react-hooks/immutability -- sending runs from a user action, after render has declared `runGoalTransition`
        runGoalTransition((actions) => actions.save(action.objective))
        return
      }
    }
    const clientMessageId = newMessageId('user')
    const pendingContinuationId = !runtimeRef.current ? continuesFrom : null
    if (!runtimeRef.current) {
      // The tap empties the composer, as on desktop: the staged bubble now holds
      // the message while the session round trips run. A refused create hands
      // the draft back; a refused send keeps its bubble with Resend / Edit.
      const snapshot = composerDraft.exportSnapshot()
      const cleared = composerDraft.clearSent(sentDraft.revision)
      if (cleared && !composerDraft.editorRef.current) suggestions.update('')
      setAttachments((current) => current.filter((item) => !attachments.includes(item)))
      await createSession({ clientMessageId, text, images: attachments, title: sentDraft.title, userMessageContent: sentDraft.userMessageContent, quotes: quotesForSend(sentQuotes) })
      if (!runtimeRef.current) {
        if (cleared) {
          composerDraft.replaceWith(snapshot)
          suggestions.applyProgrammatic(snapshot.text)
        }
        setAttachments((current) => [...attachments, ...current])
        return
      }
    }
    const runtime = runtimeRef.current
    if (!runtime) return
    const { needsClientMessageId: queued } = composerQueuedSendFields(runtime.session.status, selectedProvider, kind)
    // As the desktop composer does: the bubble then carries what each MCP chip sent.
    const mcpContent = clientRef.current && project && runtime.sessionId
      ? await mcpMentionContentForModel(clientRef.current, project.path, runtime.sessionId, text) : ''
    const mcpAppToolsSuffix = workspaceClientRef.current && runtime.sessionId
      ? await mcpAppToolsContentForModel(workspaceClientRef.current, runtime.sessionId, routedEnvironmentId) : ''
    if (runtimeRef.current !== runtime) return
    const quoteFields = quotesForSend(sentQuotes)
    if (!queued && reminderArmed) {
      const caps = HARNESS_CAPABILITIES[selectedProvider]
      const matches = reminderArmed === composerBorderReminder({
        promptKeywords: caps.promptKeywords,
        ultracode: harnessSelection.ultracode,
        codexReasoningEffort: caps.supportsPersistentEffort ? selectedEffort as CodexReasoningEffort : null,
      })
      if (matches) {
        setReminderTurn(reminderArmed)
        setReminderArmed(null)
      }
    }
    const continuationSuffix = pendingContinuationId
      ? continuationReminderSuffix({
          sessionId: pendingContinuationId,
          title: resolvePredecessorTitle(pendingContinuationId),
          environmentId: runtime.sourceEnvironmentId ?? routedEnvironmentIdRef.current,
        })
      : ''
    runtime.send(text + mcpContent + mcpAppToolsSuffix + continuationSuffix + messageContextSuffix(quoteFields), {
      ...quoteFields,
      userMessageContent: [...sentDraft.userMessageContent, ...(mcpContent ? [{ type: 'text' as const, text: mcpContent, isPaste: false }] : [])],
      images: attachments,
      ...(selectedProvider === 'codex' && remoteDrafts.settings?.codexCollaborationMode
        ? { collaborationMode: remoteDrafts.settings.codexCollaborationMode } : {}),
      ...(selectedModel ? { model: selectedModel } : {}),
      ...(selectedEffort ? { effort: selectedEffort } : {}),
      ...(selectedProvider === 'opencode' && harnessSelection.selectedAgentId
        ? { agent: harnessSelection.selectedAgentId }
        : {}),
      ...(selectedProvider === 'codex' ? { serviceTier: harnessSelection.serviceTier } : {}),
      ...(Object.keys(harnessSelection.modelParams).length
        ? { modelParams: harnessSelection.modelParams }
        : {}),
      ...(harnessSelection.claudeFastModePick !== null ? { claudeFastMode: harnessSelection.claudeFastModePick } : {}),
      ...(harnessSelection.ultracodePick !== null ? { ultracode: harnessSelection.ultracodePick } : {}),
      clientMessageId,
      ...(queued ? { priority: 'next' as const } : {}),
      ...(queued && kind === 'steer' ? { steer: 'now' as const } : {}),
    })
    if (composerDraft.clearSent(sentDraft.revision) && !composerDraft.editorRef.current) suggestions.update('')
    setAttachments((current) => current.filter((item) => !attachments.includes(item)))
    composerQuotes.clearSent(sentQuotes)
    await remoteDrafts.consume()
  }, setStatus)
  const sendFromComposer = (kind: 'send' | 'steer') => {
    pendingSendKind.current = kind
    void send()
    mcpApp.closeComposer()
  }

  const onDraft = (text: string) => {
    composerDraft.changeText(text)
    suggestions.update(text)
  }

  /**
   * Rewrite the composer's command line and nothing else.
   *
   * Slash commands, the folder chips and `/add-dir`'s own navigation all land
   * here: anything the user typed on a later line — including mention chips,
   * which the plain editor cannot rebuild — has to survive being sent to a
   * panel and back.
   */
  const writeCommandLine = (line: string) => {
    if (composerDraft.editorRef.current) { composerDraft.editorRef.current.replaceFirstLine(line); return }
    const next = replaceFirstLine(draftRef.current, line)
    composerDraft.changeText(next)
    suggestions.applyProgrammatic(next)
  }

  /**
   * Goal transitions for the chip and for a `/goal …` line typed into the draft.
   *
   * Built per call rather than memoised: every input it takes — which runtime is
   * mounted, the live goal, whether a turn is running — changes under it, and a
   * stale closure here would send a transition against the previous session.
   */
  const goalTransitions = (): GoalTransitions | null => {
    const runtime = runtimeRef.current
    if (!runtime?.sessionId || !goalCapability) return null
    return sessionGoalTransitions({
      capability: goalCapability,
      goal: runtime.session.sessionGoal,
      streaming: runtime.streaming,
      send: (line) => runtime.send(line),
      interrupt: () => runtime.interrupt(),
      setGoal: (objective, status) => runtime.setSessionGoal(objective, status),
      clearGoal: () => runtime.clearSessionGoal(),
    })
  }

  const runGoalTransition = (transition: (actions: GoalTransitions) => Promise<void>) => {
    const actions = goalTransitions()
    if (!actions) return
    runUiAction(() => transition(actions), setStatus, 'goal failed')
  }

  /**
   * `/mcp` reports rather than writes. The status is read each time it opens:
   * a server that failed at launch may have been fixed on the desktop since,
   * and a cached list would say otherwise.
   */
  const openMcp = () => {
    const client = clientRef.current
    if (!client || !project) return
    closeComposerPanels()
    setMcp({ open: true, loading: true, rows: [] })
    void requestMcpServers(client, project.path)
      .then(({ rows, error, unsupported }) => {
        if (clientRef.current !== client) return
        const message = unsupported ? t('MCP status is not available on the device running this project.') : error
        setMcp({ open: true, loading: false, rows, ...(message ? { error: message } : {}) })
      })
      .catch((error: unknown) => {
        if (clientRef.current !== client) return
        setMcp({ open: true, loading: false, rows: [], error: error instanceof Error ? error.message : 'Could not read MCP status' })
      })
  }

  /**
   * Read from the transcript each time it opens, so a run that finished while
   * the panel was shut is not shown as still going.
   */
  /**
   * Adding a working directory is browsing, and browsing is a page.
   *
   * A route rather than a width branch: at 768 pt and up the shell keeps the
   * session list beside it, so this is a detail panel on a tablet and a full
   * screen on a phone from one definition — as `worktree` and `branch` are.
   */
  const openAdditionalDirs = () => {
    additionalDirs.reset()
    setScreen('add-dir')
  }

  const openWorkflows = () => {
    closeComposerPanels()
    setWorkflowsOpen(true)
  }

  /**
   * One panel at a time. These three are opened by a command, so opening the
   * next one is the user saying they are done with the last — including the
   * previous command's output, which the chat document shows above the composer.
   */
  const closeComposerPanels = () => {
    setMcp((current) => ({ ...current, open: false }))
    setWorkflowsOpen(false)
    runtimeRef.current?.clearSlashCommandOutput()
  }

  const addAttachment = async (kind: 'image' | 'pdf' | 'file') => {
    try {
      const picked = kind === 'image'
        ? await pickChatImages(8 - attachments.length)
        : kind === 'file'
          ? [await pickChatDocument()].filter(Boolean) as ImageAttachment[]
          : [await pickChatPdf()].filter(Boolean) as ImageAttachment[]
      setAttachments((current) => [...current, ...picked].slice(0, 8))
    } catch (error) { setStatus(error instanceof Error ? error.message : 'attachment failed') }
  }

  /** `targetDir` lands the file in the folder the browser is showing; the composer omits it. */
  const uploadProjectFile = async (targetDir?: string) => {
    if (!project || !clientRef.current) return
    setStatus('Uploading file…')
    try {
      const saved = await pickAndUploadProjectFile({ client: clientRef.current, projectPath: project.path,
        sessionId: sessionId ?? undefined, ...(targetDir ? { targetDir } : {}) })
      setStatus(saved ? `Uploaded to ${saved}` : 'Upload cancelled')
      // The new file only exists in the listing after a re-read.
      if (targetDir && saved) await directory.reload()
    } catch (error) { setStatus(error instanceof Error ? error.message : 'upload failed') }
  }

  /** Drop the transport and everything hanging off it, back to the device list. */
  const disconnectDevice = async () => {
    ++sessionLinkGenerationRef.current
    ++connectGenerationRef.current
    workspaceCacheRef.current.persistence?.dispose()
    await remoteDrafts.park()
    filePreview.close()
    runtimeRef.current?.dispose()
    adoptRuntime(null)
    termRuntimeRef.current?.dispose()
    termRuntimeRef.current = null
    switchComposerDraft(null)
    disconnectTransport()
    clearActiveSession()
    setActivePairingId(null)
    setActiveMeshId(null)
    setActiveTransport(null)
    setReconnect(null)
    setConnectionState('offline')
    setScreen('pair')
  }

  const back = () => {
    if (screen === 'collab-request') {
      collab.leave()
      return
    }
    if (screen === 'files') {
      setScreen(filesOrigin === 'session' ? 'chat' : 'settings')
      return
    }
    if (screen === 'settings') {
      setScreen(settingsOrigin)
      return
    }
    if (screen === 'add-project') {
      // The flow walks its own steps back first; only the source step leaves.
      if (addProjectFlow.canGoBack) addProjectFlow.goBack()
      else leaveAddProject()
      return
    }
    if (screen === 'project-picker') {
      setScreen('chat')
      return
    }
    if (screen === 'add-dir') {
      // The page walks back out of browsing first; only the overview leaves.
      if (additionalDirs.canGoBack) additionalDirs.goBack()
      else setScreen('chat')
      return
    }
    if (screen === 'terminal' || screen === 'worktree' || screen === 'branch' || screen === 'workspace-device') {
      setScreen('chat')
      return
    }
    // Chat is the root above the device list, so back opens the workspace the
    // way the desktop keeps its sidebar there — it must not end the session.
    if (screen === 'chat' && !shouldUseTabletMultiPane(width, height, 'chat', !!project, hinge)) setSessionSwitcherOpen(true)
  }

  const openTerminal = () => {
    const p = project
    const runtime = runtimeRef.current
    const term = termRuntimeRef.current
    if (!p || !term) return
    setScreen('terminal')
    runUiAction(() => term.open(p.path, runtime?.sessionId), setStatus, 'terminal failed')
  }

  /**
   * The desktop's two fork entries. The host clones the transcript (and cuts a
   * detached worktree for `worktree`), then the phone lands in the child the
   * way it lands in any row from the list; the source is left untouched. The
   * chat is covered while the host works so the tap is not a silent wait.
   */
  const forkInFlight = useRef(false)
  const forkSession = (mode: SessionForkMode, carryLocalChanges?: boolean) => {
    const client = clientRef.current
    const p = project
    const sourceId = runtimeRef.current?.sessionId
    if (!client || !p || !sourceId) return
    // One fork at a time, and never on top of an open/create in progress —
    // each would otherwise mint a second copy on the host.
    if (forkInFlight.current || sessionTransitionRef.current.isActive) return
    forkInFlight.current = true
    setSessionLoading(true)
    runUiAction(async () => {
      let result: SessionForkResult
      try {
        // A worktree fork checks out the whole tree and may copy uncommitted
        // changes; the default 15 s is for reads.
        result = await client.controlledRpc(runtimeSessionRef(client, sourceId, runtimeRef.current?.sourceEnvironmentId ?? null), 'session.fork', { mode, ...(carryLocalChanges === undefined ? {} : { carryLocalChanges }) }, { timeoutMs: FORK_SESSION_TIMEOUT_MS }) as SessionForkResult
      } catch (error) {
        setSessionLoading(false)
        throw error
      } finally {
        forkInFlight.current = false
      }
      // Back, the drawer and the list stay live under the cover: if the user
      // moved on while the host worked, leave them there — the fork is in the
      // list either way, and whatever they opened owns the cover now.
      if (runtimeRef.current?.sessionId !== sourceId) return
      if (!result.ok) {
        setSessionLoading(false)
        throw new Error(result.error)
      }
      await openSession({
        sessionId: result.sessionId,
        // Mirrors the host's `forkTitle` (a fork of a fork keeps one suffix).
        title: activeSessionTitle.endsWith('(fork)') ? activeSessionTitle : `${activeSessionTitle} (fork)`,
        provider: selectedProvider,
        acpAgentId: selectedAcpAgentId,
      })
      // A fresh worktree is not in the checkout list yet; without this the
      // header's "worktree detached at …" chip has no head to show. Only the
      // worktree read — `loadShellDetails` would also bump the system-info
      // request and discard the model/effort `openSession` is restoring.
      if (result.worktreePath) {
        invalidateGitResources(client, p.path)
        void requestGitResource(client, 'git.worktreeInfo', p.path).then(setWorktreeInfo).catch(() => {})
      }
    }, setStatus, 'fork failed')
  }
  // Same gate as the desktop menu: a worktree session forks nowhere new, and a
  // harness without a transcript fork would hand back an amnesiac session.
  const canForkSession = !!sessionId && harnessSupportsFork(selectedProvider) && !sessionWorktree.isWorktree
  // A new session leaves a routed node for the workspace, so it cannot continue one there.
  // The handoff takes the composer's place, so it waits while the keyboard is up for typing.
  const keyboardVisible = useKeyboardVisible()
  const continuationHint = useSessionContinuationHint({
    clientRef: workspaceClientRef, connected: connectionState === 'connected',
    sessionId: activeContinuedIn ? null : sessionId, expiry: cacheExpiry,
    idle: !streaming && !perm && !plan && !keyboardVisible,
  })
  const currentWorktreeSelection = (): NewSessionWorktreeSelection =>
    sessionWorktree.isWorktree && sessionWorktree.worktreePath && !sessionWorktree.removed
      ? { kind: 'existing', path: sessionWorktree.worktreePath, ...(sessionWorktree.gitBranch ? { branch: sessionWorktree.gitBranch } : {}) }
      : LOCAL_WORKTREE_SELECTION
  const continueInNewSession = () => {
    if (!sessionId || !project) return
    const composer = continuationComposer({ sessionId, title: activeSessionTitle },
      { ...composerDraft.exportSnapshot(), attachments: attachmentsRef.current })
    setPredecessorTitle({ sessionId, title: activeSessionTitle })
    continuationHint.dismiss()
    runUiAction(() => startNewSession(project, {
      from: sessionId, composer, worktree: currentWorktreeSelection(), keepRoute: !!routedEnvironmentIdRef.current,
    }), setStatus, 'failed to continue in a new session')
  }
  const handOffToHarness = (option: RemoteHarnessOption) => {
    if (!sessionId || !project) return
    const composer = priorContinuationComposer(sessionId,
      { ...composerDraft.exportSnapshot(), attachments: attachmentsRef.current, quotes: composerQuotes.ref.current })
    setPredecessorTitle({ sessionId, title: activeSessionTitle })
    continuationHint.dismiss()
    runUiAction(() => startNewSession(project, {
      from: sessionId,
      composer,
      worktree: currentWorktreeSelection(),
      keepRoute: !!routedEnvironmentIdRef.current,
      targetHarness: {
        provider: option.provider,
        acpAgentId: isAcpProtocolHarness(option.provider) ? option.acpAgentId ?? null : null,
      },
    }), setStatus, 'failed to continue in a new session')
  }
  const handoffDisabledReason = activeContinuedIn
    ? 'Already handed off to a new session'
    : streaming || perm || plan
      ? 'Wait until this session is idle to hand off'
      : undefined
  useEffect(() => {
    const runtime = runtimeRef.current
    if (!runtime || !runtime.continuedFrom || predecessor.state?.sessionId !== runtime.continuedFrom) return
    if (predecessor.state === predecessorSentRef.current) return
    predecessorSentRef.current = predecessor.state
    transcriptSync.publish(runtime, {
      continuedFrom: runtime.continuedFrom,
      predecessorTitle: predecessor.state.title ?? resolvePredecessorTitle(runtime.continuedFrom),
      predecessor: predecessor.state,
    })
  }, [predecessor.state, resolvePredecessorTitle, transcriptSync])

  const activePairing = pairings.find((item) => item.id === activePairingId)
  const deviceName = activePairing?.hostName ?? 'Desktop'
  const deviceStatus = activePairing ? discovery.statusOf(activePairing) : 'offline'
  // Only meaningful inside a session: on the landing the same facts are the
  // work-dir and branch chips, which the user is still choosing between.
  const sessionGit = sessionId ? describeSessionGit({
    isWorktree: sessionWorktree.isWorktree,
    worktreePath: sessionWorktree.worktreePath,
    worktreeRemoved: sessionWorktree.removed,
    sessionBranch: sessionWorktree.gitBranch,
    projectBranch: gitInfo?.branch ?? null,
    projectHead: gitInfo?.head ?? null,
    projectDirtyFiles: gitInfo?.dirty?.files ?? 0,
    worktree: worktreeInfo,
  }) : null
  const browserMode: FileBrowserMode = browserKind === 'computer'
    ? { kind: 'computer', name: deviceName }
    : { kind: 'project', root: project ? hostProjectRoot(project.path) : '', name: project?.name ?? 'Files' }
  const fileSearch = useFileSearch(clientRef, browserKind === 'project' ? project?.path ?? '' : '')
  const pathCompletion = usePathAutocomplete(clientRef, gotoPath, finderOpen && browserKind === 'computer')
  const closeFinder = () => {
    fileSearch.reset()
    pathCompletion.reset()
    setGotoPath('')
    setFinderOpen(false)
  }
  const headerTitle = (route: Screen) => route === 'add-project' ? addProjectFlow.title
    : route === 'files' ? browserMode.name
    : mobileHeaderTitle(route, project?.name, activeSessionTitle, terminalUi.title, t)
  /**
   * Everything the workspace shows, wherever it is mounted: the modal drawer on
   * a phone in portrait, the persistent sidebar once the window is wide enough.
   * One object because they are one surface — a project reachable from only one
   * of them is the bug this replaced.
   */
  const tabletMultiPane = shouldUseTabletMultiPane(width, height, screen, !!project, hinge)
  const multiDeviceActions = useMobileMultiDeviceActions({
    client: workspaceClient,
    connected: connectionState === 'connected',
    screen,
    sidebarVisible: tabletMultiPane,
    project: landingProject,
    routedEnvironmentId,
    multiDevice,
    activitySessions: workspaceActivity.sessions,
    setStatus,
    onOpenSearchScreen: () => setScreen('session-search'),
    onOpenSettings: () => openSettings('chat'),
    onOpenProjectPicker: () => setScreen('project-picker'),
    onOpenAddProject: () => { setAddProjectOrigin('workspace'); setScreen('add-project') },
    onOpenWorkspaceDeviceScreen: () => setScreen('workspace-device'),
    onCloseWorkspaceDeviceScreen: () => setScreen('chat'),
    onChooseProject: chooseProject,
    onStartNewSession: (target) => startNewSession(target),
    onOpenSession: (row, target) => openSession(row, target),
    onPinSession: sessionListActions.onPinSession,
    onSettleSession: sessionListActions.onSettleSession,
    onDeleteSession: sessionListActions.onDeleteSession,
    onPreviewFile: previewFile,
    onOpenDirectory: (dirPath, targetProject, isRemote) => {
      if (isRemote) {
        chooseProject(targetProject)
        return
      }
      setFilesOrigin('session')
      setBrowserKind('project')
      setFinderOpen(false)
      setScreen('files')
      runUiAction(() => loadDirectory(dirPath, targetProject.path), setStatus, 'failed to load directory')
    },
    onLoadShellDetails: () => {
      if (clientRef.current && project) invalidateGitResources(clientRef.current, project.path, 'git.status')
      void loadShellDetails(selectedProvider, project, false, true)
    },
  })
  useLayoutEffect(() => { addProjectEnvIdRef.current = multiDeviceActions.addProjectEnvId })
  const isGitRepo = gitInfo ? Boolean(gitInfo.branch || gitInfo.head) : worktreeInfo ? Boolean(worktreeInfo.isWorktree || worktreeInfo.currentBranch) : null
  const activeMesh = meshes.find((mesh) => mesh.meshId === activeMeshId)
  const meshBarName = activeMesh ? meshLabel(activeMesh, pairings, locale) : multiDevice.meshName
  const workspaceList = {
    mesh: meshEnabled && meshBarName ? {
      name: meshBarName,
      meshes: meshes.map((mesh) => ({
        meshId: mesh.meshId,
        label: meshLabel(mesh, pairings, locale),
        status: meshStatusOf(mesh, pairings, discovery.statusOf, { activeMeshId, connectingMeshId }),
        current: mesh.meshId === activeMeshId,
      })),
      onSelect: (meshId: string) => {
        const mesh = meshes.find((row) => row.meshId === meshId)
        if (mesh) runUiAction(() => connectToMesh(mesh, true), setStatus, 'failed to switch mesh')
      },
    } : null,
    client: workspaceClient,
    projects,
    activeProject: multiDevice.multiHostVisible ? project : (routedEnvironmentId ? null : project),
    activeSessionId: multiDevice.multiHostVisible ? sessionId : (routedEnvironmentId ? null : sessionId),
    sessions,
    cache: workspaceCache,
    listRevision: sessionListRevision,
    drafts: remoteDrafts.rows,
    activeDraftId: remoteDrafts.activeId,
    environments: multiDevice.buckets,
    activeEnvironmentId: multiDeviceActions.activeEnvironment?.environmentId ?? null,
    inputPathSet: multiDeviceActions.inputPathSet,
    focusTarget: multiDeviceActions.focusTarget,
    onFocusChange: multiDeviceActions.setFocusTarget,
    onRetryEnvironment: multiDevice.refreshEnvironment,
    onSearchEnvironment: multiDeviceActions.onSearchEnvironment,
    onSearchProject: multiDeviceActions.onSearchProject,
    onNewSessionOnEnvironment: multiDeviceActions.onNewSessionOnEnvironment,
    onNewSessionInEnvironment: multiDeviceActions.onNewSessionInEnvironment,
    onOpenSessionInEnvironment: multiDeviceActions.onOpenSessionInEnvironment,
    onPinSessionInEnvironment: multiDeviceActions.onPinSessionInEnvironment,
    onSettleSessionInEnvironment: multiDeviceActions.onSettleSessionInEnvironment,
    onDeleteSessionInEnvironment: multiDeviceActions.onDeleteSessionInEnvironment,
    onAddProjectForEnvironment: multiDeviceActions.onAddProjectForEnvironment,
    onSetEnvironmentMuted: multiDevice.setEnvironmentMuted,
    onOpenDraft: (row: import('@superone/shared/environment/draft-rpc').DraftListEntry) => {
      const pending = runWorkspaceTransition(() => remoteDrafts.open(row))
      void pending.catch((error: unknown) => {
        const message = errorMessage(error, 'Could not open draft')
        if (message) setStatus(message)
      })
      return pending
    },
    onDeleteDraft: (row: import('@superone/shared/environment/draft-rpc').DraftListEntry) =>
      runUiAction(() => remoteDrafts.remove(row), setStatus, 'Could not delete draft'),
    onNewSession: (p: Project) => runUiAction(() => startNewSession(p), setStatus, 'failed to open project'),
    onOpenSession: (p: Project, row: SessionRow) => runUiAction(() => openSession(row, p), setStatus, 'failed to open session'),
    ...sessionListActions,
    onSearch: () => multiDeviceActions.openSearchWithScope(undefined),
    onAddProject: () => { multiDeviceActions.setAddProjectEnvId(null); setAddProjectOrigin('workspace'); setScreen('add-project') },
  }

  const sidebarWidth = workspaceSidebarWidth(width, height, hinge)
  // The Duo inner panel's window insets are the wrong size for this shell.
  // Drop the vertical edges and put a short margin back. Portrait stays a
  // drawer: the clock occupies only the top-right corner, so a header shares
  // that band instead of leaving the left of it empty. A screen with no
  // header still starts below the full inset. The landscape book keeps it.
  // Phones and iPads keep the default.
  const foldChrome = isInnerFoldableWindow(width, height) ? foldableContentInsets(safeInsets, height > width) : null
  // The cover keeps the phone top inset. Its bottom inset is the home
  // indicator, which holds the composer off the glass, so the pane reaches
  // down to a 10pt margin while the keyboard is hidden.
  const coverBottomPull = isFoldedCoverWindow(width, height) && !keyboardVisible
    ? Math.max(0, safeInsets.bottom - foldGlassBottomInset(safeInsets.bottom))
    : 0
  /** Runs a write against the started session's own worktree. */
  const worktreeSessionRpc = async <T,>(method: string, payload: Record<string, unknown> = {}, timeoutMs?: number) => {
    const client = clientRef.current
    const path = sessionWorktree.worktreePath
    if (!client || !project || !path) throw new Error('Connect to a desktop to change worktrees')
    return projectRpc<T>(client, project.path, method, { worktreePath: path, ...payload }, timeoutMs ? { timeoutMs } : {})
  }
  // Best effort: the write already landed, so a failed re-read must not report it as failed.
  const refreshAfterWorktreeWrite = async () => {
    const client = clientRef.current
    if (client && project) invalidateGitResources(client, project.path)
    await loadShellDetails(selectedProvider, project, false, true).catch(() => {})
  }
  const worktreeSessionPath = sessionWorktree.isWorktree && !sessionWorktree.removed ? sessionWorktree.worktreePath : null
  /** The worktree a started session runs in, read live like the header chip; null once it is gone. */
  const startedWorktreeSession: WorktreeSessionInfo | null = worktreeSessionPath && project ? {
    worktreePath: worktreeSessionPath,
    // Until the worktree list loads, a worktree without a snapshot branch is not yet known to be detached.
    label: sessionGit?.kind === 'worktreeBranch' ? sessionGit.branch : sessionGit?.kind === 'worktreeDetached' ? sessionGit.head : '',
    detached: sessionGit?.kind === 'worktreeDetached',
    dirty: worktreeDirty[worktreeSessionPath] ?? null,
    onAssignBranch: async (name) => {
      const result = await worktreeSessionRpc<WorktreeAssignResult>('git.worktreeAssignBranch', { name })
      if (result.ok) await refreshAfterWorktreeWrite()
      return result
    },
    loadHandoffPreview: () => worktreeSessionRpc<GitDirtyStatus | null>('git.worktreeHandoffPreview'),
    onHandoff: async () => {
      const result = await worktreeSessionRpc<WorktreeHandoffResult>('git.worktreeHandoff', {}, WORKTREE_HANDOFF_TIMEOUT_MS)
      if (result.ok) await refreshAfterWorktreeWrite()
      return result
    },
  } : null
  // The worktree draft belongs to the next new session. A started session keeps
  // its checkout; its Worktree tab only forks, as on the desktop.
  const worktreeDraftProps = sessionId ? {
    initialTab: 'local' as const,
    sessionStarted: true,
    onForkToWorktree: canForkSession ? (carryLocalChanges: boolean) => {
      multiDeviceActions.onDismissWorkspaceDevicePopover()
      if (screen === 'workspace-device') setScreen('chat')
      forkSession('worktree', carryLocalChanges)
    } : undefined,
    worktreeSession: startedWorktreeSession,
  } : {
    initialTab: worktreeSelection.kind === 'local' ? 'local' as const : 'worktree' as const,
    worktreeSelection,
    onWorktreeSelectionChange: setWorktreeSelection,
    onOpenFullWorktreePicker: () => {
      multiDeviceActions.onDismissWorkspaceDevicePopover()
      setWorktreeDraft(worktreeSelection)
      setScreen('worktree')
      if (clientRef.current && project) invalidateGitResources(clientRef.current, project.path, 'git.status')
      void loadShellDetails(selectedProvider, project, false, true)
    },
  }
  const workspaceDevicePanelProps = {
    isGitRepo,
    branches,
    currentBranch: gitInfo?.branch,
    dirty: gitInfo?.dirty,
    onSwitchBranch: (branch: string) => changeBranch(branch, 'switch_git_branch'),
    onCreateBranch: (branch: string) => changeBranch(branch, 'create_git_branch'),
    gitInfo,
    worktreeInfo,
    worktreeDirty,
    checkedOutBranches,
    onOpenFullBranchPicker: () => {
      multiDeviceActions.onDismissWorkspaceDevicePopover()
      openGitPage()
    },
    ...worktreeDraftProps,
  }

  /**
   * The header is part of each scene rather than a bar above the navigator:
   * it has to slide with the page. Mounted above the stack it appeared the
   * instant `screen` changed, which shrank the stack's frame while the outgoing
   * page was still on screen — the device list visibly dropped by half the bar
   * before New Session slid in, and the reverse jump played on the way back.
   * Inside the scene the frame is constant and the outgoing page keeps the bar
   * it had, so every gate here keys on the scene's `route`, not on `screen`.
   */
  const renderHeader = (route: Screen) => {
    const bar = (
      <MobileHeader
      pendingCount={workspaceActivity.pendingCount}
      route={route}
      title={headerTitle(route)}
      subtitle={project?.name}
      provider={selectedProvider}
      hasSession={!!sessionId}
      sessionId={sessionId}
      deviceStatus={deviceStatus}
      reconnect={reconnect}
      sidebarVisible={tabletMultiPane}
      git={sessionGit}
      environment={multiDeviceActions.headerEnvironment}
      multiHostVisible={multiDevice.multiHostVisible}
      // A worktree session whose worktree is gone (or unnamed) has nothing left to act on, and the
      // tab panel would wrongly offer the main checkout's branches; the banner under the transcript says why.
      onPressWorkspaceIndicator={(project || multiDeviceActions.headerEnvironment)
        && !(sessionId && sessionWorktree.isWorktree && (sessionWorktree.removed || !sessionWorktree.worktreePath))
        ? multiDeviceActions.onOpenWorkspaceDevice : undefined}
      newSessionDevice={!sessionId && multiDevice.multiHostVisible && multiDeviceActions.activeEnvironment
        ? { environment: multiDeviceActions.activeEnvironment, onPress: multiDeviceActions.onOpenDeviceMenu }
        : null}
      onOpenBranch={openGitPage}
      onBack={back}
      onSwitchSession={() => { if (!tabletMultiPane) setSessionSwitcherOpen(true) }}
      onOpenTerminal={openTerminal}
      onFork={route === 'chat' && canForkSession ? forkSession : undefined}
      conversationView={route === 'chat' && transcriptSync.hasTimeline ? transcriptSync.view : undefined}
      onToggleConversationView={() => transcriptSync.setView(transcriptSync.view === 'realtime' ? 'thread' : 'realtime')}
      mcpApp={route === 'chat' && mcpApp.view ? {
        title: mcpApp.view.title,
        composerOpen: mcpApp.composerOpen,
        streaming,
        unread: mcpApp.unread,
        onExit: exitMcpAppFullscreen,
        onToggleComposer: mcpApp.toggleComposer,
      } : undefined}
      terminal={route === 'terminal' ? {
        tabs: terminalUi.tabs,
        activeId: terminalUi.activeId,
        onSelect: (terminalId) => termRuntimeRef.current?.select(terminalId),
        onCreate: () => {
          const p = project
          if (!p) return
          runUiAction(() => termRuntimeRef.current?.create(p.path, runtimeRef.current?.sessionId), setStatus, 'terminal failed')
        },
        onClose: (terminalId) => termRuntimeRef.current?.closeTab(terminalId),
      } : undefined}
      onOpenFiles={() => openFiles('session')}
      onOpenFilesRoot={() => runUiAction(() => loadDirectory(fileBrowserHome(browserMode, directoryPath)), setStatus, 'failed to load directory')}
      files={route === 'files' ? { kind: browserKind, finderOpen,
        onToggleFinder: () => {
          if (finderOpen) { closeFinder(); return }
          if (browserKind === 'computer') setGotoPath(`${directoryPath.replace(/\/+$/, '')}/`)
          setFinderOpen(true)
        },
        onUploadFile: () => void uploadProjectFile(directoryPath),
        onNewFolder: () => setFolderPrompt({ value: '' }),
      } : undefined}
      onConfirm={route === 'worktree'
        ? () => { setWorktreeSelection(worktreeDraft); setScreen('chat') }
        : route === 'add-project' && addProjectFlow.confirmLabel
          ? addProjectFlow.confirm
          // Only while browsing: the overview has nothing to commit, it hands
          // off to the browser. Same slot Add Project commits from.
          : route === 'add-dir' && additionalDirs.canGoBack
            ? () => runUiAction(additionalDirs.confirm, setStatus, 'could not add that folder')
            : undefined}
      confirmLabel={route === 'add-project' ? addProjectFlow.confirmLabel ?? undefined
        : route === 'add-dir' && additionalDirs.canGoBack ? 'Add' : undefined}
      launchCount={route === 'collab-request' ? collab.open?.payload.launches.length : undefined}
      onAddProject={route === 'project-picker'
        ? () => { multiDeviceActions.setAddProjectEnvId(multiDeviceActions.projectPickerEnvFilter); setAddProjectOrigin('picker'); setScreen('add-project') }
        : undefined}
      confirmDisabled={route === 'add-project'
        ? addProjectFlow.busy
        // A folder the host has not confirmed exists cannot be added, so the
        // action stays off rather than failing after the tap.
        : route === 'add-dir'
          ? additionalDirs.busy || !additionalDirs.resolvedPath
          : !!worktreeSelectionError(worktreeDraft, branches, checkedOutBranches)}
      />
    )
    // Portrait Duo: the trailing control would otherwise sit under the clock.
    return (
      <>
        {foldChrome?.headerTrailing
          ? <View style={{ paddingRight: foldChrome.headerTrailing }}>{bar}</View>
          : bar}
        <StatusBanner message={status} onDismiss={() => setStatus('')} />
      </>
    )
  }

  // Android's back button is the hardware twin of the swipe the navigator no
  // longer accepts on chat, so it opens the workspace for the same reason.
  // While the drawer is up its own handler (registered later, so asked first) consumes back.
  useEffect(() => {
    if (screen !== 'chat' || tabletMultiPane) return
    const back = BackHandler.addEventListener('hardwareBackPress', () => { setSessionSwitcherOpen(true); return true })
    return () => back.remove()
  }, [screen, tabletMultiPane])

  // Unfolding while the phone drawer is up would leave it painted over the
  // pane that just replaced it.
  const paneChanged = useDepsChanged([tabletMultiPane])
  if (paneChanged && tabletMultiPane && sessionSwitcherOpen) setSessionSwitcherOpen(false)

  // Registered after the handler above whenever a View opens, so it is asked first; an open
  // composer is put away before the View is left.
  const { view: mcpAppView, composerOpen: mcpComposerOpen, toggleComposer: toggleMcpComposer } = mcpApp
  useEffect(() => {
    if (screen !== 'chat' || !mcpAppView) return
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (mcpComposerOpen) toggleMcpComposer()
      else exitMcpAppFullscreen()
      return true
    })
    return () => back.remove()
  }, [screen, mcpAppView, mcpComposerOpen, toggleMcpComposer])

  /**
   * The composer shows exactly one surface, chosen here.
   *
   * These are all panels a command opened, and they close each other, so the
   * chain only has to settle ties. Below them the command list and the mention
   * list take the same slot inside `ChatComposer` — which is what stops a
   * command list from being painted under the panel that command opened.
   */
  const composerOverlay = mcp.open ? (
    <McpPanel visible servers={mcp.rows} loading={mcp.loading} error={mcp.error}
      onDismiss={() => setMcp((current) => ({ ...current, open: false }))} />
    ) : workflowsOpen ? (
    <WorkflowsPanel visible onDismiss={() => setWorkflowsOpen(false)}
      runs={workflowRunRows(sessionRuntime?.session.messages ?? [])} />
  ) : undefined

  // eslint-disable-next-line react-hooks/refs -- `onReturn` reads the runtime ref when the user taps return, not while rendering
  const voiceUi = voicePresentation({ voice: mobileVoice, connected: connectionState === 'connected', sessionId,
    streaming,
    projectPath: project?.path, routed: !!routedEnvironmentId, view: transcriptSync.view,
    onStart: () => { transcriptSync.setView('realtime'); mobileVoice.start() },
    onReturn: target => runUiAction(async () => {
      if (routedEnvironmentId || target.sessionId !== sessionId || target.projectPath !== project?.path) {
        await openSessionAnywhere({ sessionId: target.sessionId, projectPath: target.projectPath, title: target.title ?? 'Voice conversation', provider: 'codex' })
      }
      if (runtimeRef.current?.sessionId === target.sessionId && runtimeRef.current.projectPath === target.projectPath) {
        transcriptSync.setView('realtime')
      }
    }, setStatus, 'failed to open voice conversation'),
    onSettings: () => { void Linking.openSettings() },
  })

  return (
    <SessionActivityContext.Provider value={workspaceActivity.sessions}>
    <SendingSessionContext.Provider value={sendingSessionId}>
    <DeletingSessionsContext.Provider value={deletingSessionIds}>
    <SafeAreaView edges={foldChrome ? ['left', 'right'] : undefined} style={styles.root}>
      <StatusBar style={tokens.scheme === 'dark' ? 'light' : 'dark'} />
      <MobileKeyboardFrame documentKeyboard={documentInputFocused}>
        {/* Scenes (and their headers) live in the detail column so the
            persistent sidebar can occupy the full window height. On a phone
            the column is the whole frame, so the bar still sits at the top. */}
        <View style={styles.contentRow}>
        {tabletMultiPane && project ? (
          <WorkspaceSidebar {...workspaceList}
            width={sidebarWidth ?? undefined}
            verticalInset={foldChrome?.sidebar}
            deviceName={deviceName}
            deviceStatus={deviceStatus}
            reconnect={reconnect}
            onDisconnect={disconnectDevice}
            onOpenSettings={() => openSettings('chat')}
          />
        ) : null}
          <View style={[styles.mainPane, foldChrome ? { paddingTop: foldChrome.detailTop - foldChrome.headerLift, paddingBottom: foldChrome.detailBottom } : null, coverBottomPull ? { marginBottom: -coverBottomPull } : null]}>

            <View style={styles.flex}>
            <MobileNavigator
            route={screen}
            filesOrigin={filesOrigin}
            settingsOrigin={settingsOrigin}
            addProjectOrigin={addProjectOrigin}
            onRouteChange={(route) => {
              // A swipe out of Add Project pops to chat without going through
              // `back`, so the drawer it was opened from is restored here too.
              if (screen === 'add-project' && route === 'chat' && addProjectOrigin === 'workspace') {
                leaveAddProject()
                return
              }
              // Session search is only reachable from the drawer, so swiping
              // it away restores the drawer the same way Cancel does.
              if (screen === 'session-search' && route === 'chat') {
                leaveToWorkspace()
                return
              }
              // Chat cannot be swiped off the stack (see MobileNavigator), so
              // reaching the device list means the transport is already gone —
              // but a stray pop must still not leave a session held open.
              if (screen === 'chat' && route === 'pair' && sessionId) {
                switchComposerDraft(null)
                leaveActiveSession()
              }
              // The swipe and Android's back button pop the request page the
              // same way the header's Back does: the request is rejected.
              if (screen === 'collab-request' && route === 'chat') collab.leave()
              setScreen(route)
            }}
            renderScene={(route) => (
              <View style={styles.flex}>
              {renderHeader(route)}
              <HeaderlessFoldInset lift={showsMobileHeader(route) ? 0 : foldChrome?.headerLift ?? 0}>
              <View style={route === 'workspace-device' || isFullBleedScreen(route) ? styles.flex : styles.page}>
      {route === 'pair' ? (
        <PairingsScreen
          scannerOpen={scannerOpen}
          paste={paste}
          lan={lan}
          code={code}
          desktopPairing={desktopPairing.state}
          onChooseDesktop={(index) => {
            const state = desktopPairing.state
            if (state?.step === 'choose' && state.candidates[index]) void desktopPairing.choose(state.qr, state.candidates[index])
          }}
          onSubmitDesktopCode={(value) => void desktopPairing.submitCode(value)}
          onCancelDesktopPairing={desktopPairing.cancel}
          pairings={pairings}
          meshEnabled={meshEnabled}
          meshes={meshes}
          statusOf={discovery.statusOf}
          reconnect={reconnect}
          activePairingId={activePairingId}
          connectingPairingId={connectingPairingId}
          activeMeshId={activeMeshId}
          connectingMeshId={connectingMeshId}
          refreshing={discovery.refreshing}
          onRefresh={() => void discovery.refresh({ reset: true })}
          onBarcodeScanned={onBarcodeScanned}
          onCancelScanner={() => setScannerOpen(false)}
          onPasteChange={setPaste}
          onLanChange={setLan}
          onPair={() => void onPair()}
          onCancelPairing={cancelPairing}
          onOpenSettings={() => openSettings('pair')}
          onOpenScanner={() => runUiAction(openScanner, setStatus, 'camera failed')}
          onConnect={(item) => void connectToPairing(item)}
          onRename={(item, name) => runUiAction(
            () => updatePairings((current) => current.map((pairing) => pairing.id === item.id ? { ...pairing, name } : pairing)),
            setStatus,
            'failed to rename device',
          )}
          onForget={(item) => runUiAction(async () => {
            if (activePairingId === item.id) await disconnectDevice()
            if (workspaceCacheRef.current.persistence?.pairingId === item.id) await workspaceCacheRef.current.persistence.forget()
            else await new PersistedWorkspace(kv, item.id).forget()
            clearFilePreviewCache(item.id)
            await updatePairings((current) => current.filter((pairing) => pairing.id !== item.id))
          }, setStatus, 'failed to forget device')}
          onConnectMesh={(mesh) => void connectToMesh(mesh)}
          onRenameMesh={(mesh, name) => runUiAction(async () => {
            setMeshes(await renamePhoneMesh(mesh.meshId, name, kv))
          }, setStatus, 'failed to rename mesh')}
          onForgetMesh={(mesh) => runUiAction(async () => {
            const remaining = await removePhoneMesh(mesh.meshId, kv)
            setMeshes(remaining)
            const orphaned = orphanedMeshPairingIds(mesh, remaining, pairings)
            if (mesh.meshId === activeMeshId || (activePairingId && orphaned.has(activePairingId))) {
              await disconnectDevice()
            }
            for (const id of orphaned) {
              if (workspaceCacheRef.current.persistence?.pairingId === id) await workspaceCacheRef.current.persistence.forget()
              else await new PersistedWorkspace(kv, id).forget()
              clearFilePreviewCache(id)
            }
            if (orphaned.size > 0) {
              await updatePairings((current) => current.filter((pairing) => !orphaned.has(pairing.id)))
            }
          }, setStatus, 'failed to forget mesh')}
        />
      ) : null}

      {route === 'settings' ? (
        <ConnectedAppSettingsScreen
          meshEnabled={meshEnabled}
          onMeshEnabledChange={handleMeshEnabledChange}
        />
      ) : null}

      {route === 'files' ? (finderOpen ? (
        browserKind === 'computer' ? <FileFinderView
          query={gotoPath}
          busy={pathCompletion.loading}
          onQuery={setGotoPath}
          finder={{
            kind: 'goto',
            suggestions: pathCompletion.suggestions,
            onComplete: (name) => setGotoPath(completeTypedPath(gotoPath, name)),
            onSubmit: () => {
              const target = gotoPath.trim().replace(/\/+$/, '') || '/'
              closeFinder()
              runUiAction(() => loadDirectory(target), setStatus, 'failed to open folder')
            },
          }}
        /> : <FileFinderView
          query={fileSearch.query}
          busy={fileSearch.searching}
          onQuery={fileSearch.setQuery}
          finder={{
            kind: 'search',
            root: project?.path ?? '',
            results: fileSearch.results,
            searched: fileSearch.searched,
            onOpenDirectory: (path) => {
              closeFinder()
              runUiAction(() => loadDirectory(path), setStatus, 'failed to load directory')
            },
            onOpenFile: (path) => runUiAction(() => previewFile(path), setStatus, 'failed to open file'),
          }}
        />
      ) : (
        <FilesScreen
          mode={browserMode}
          path={directoryPath}
          items={directoryItems}
          loading={directory.loading}
          error={directory.error}
          gitTones={gitStatus.tones}
          onRefresh={refreshFiles}
          onOpenDirectory={(path) => runUiAction(() => loadDirectory(path), setStatus, 'failed to load directory')}
          onOpenFile={(path) => runUiAction(() => previewFile(path), setStatus, 'failed to open file')}
        />
      )) : null}

      {route === 'chat' ? (
        <ChatScreen provider={selectedProvider}
          worktreeRemoved={sessionWorktree.removed}
          runtimeHandoffWaiting={runtimeHandoffWaiting}
          onForceQuitPreviousRuntime={() => runUiActionResult(() => runtimeRef.current?.forceQuitPreviousRuntime(), setStatus, 'failed to force quit')}
          scheduledSend={scheduledSend.controls}
          hasConversation={hasTranscript}
          composerMode={activeComposerMode}
          contextAttachments={contextAttachments}
          quoteChips={composerQuotes.chips}
          hasQuotes={hasComposerQuotes(composerQuotes.quotes)}
          removingContexts={contextAttachments.filter(item => removingContextViews.includes(item.appInstanceId)).map(item => item.id)}
          contextError={contextError}
          onRemoveContext={(id) => {
            const runtime = runtimeRef.current
            const item = contextAttachments.find(value => value.id === id)
            if (!runtime || !item) return
            setContextError('')
            setRemovingContextViews(value => [...value, item.appInstanceId])
            void runtime.removeContextAttachment(id).catch(error => {
              if (runtimeRef.current === runtime) setContextError(error instanceof Error ? error.message : String(error))
            }).finally(() => {
              if (runtimeRef.current === runtime) setRemovingContextViews(value => value.filter(view => view !== item.appInstanceId))
            })
          }}
          loadingConversation={sessionLoading || remoteDrafts.opening}
          composerHidden={!!mcpApp.view && !mcpApp.composerOpen && !nativeInputs.slot}
          questionDocked={nativeInputs.question}
          inputComposer={nativeInputs.slot ?? (continuationHint.visible
            ? <SessionHandoffComposer onApprove={continueInNewSession} onDismiss={continuationHint.dismiss} /> : null)}
          voiceComposer={voiceUi.composer}
          voiceEntry={voiceUi.entry}
          // The tablet keeps the session list on screen, so it has nothing to
          // pull out and the gutter stays free for the transcript.
          onEdgeSwipe={mcpApp.view ? exitMcpAppFullscreen : tabletMultiPane ? undefined : () => setSessionSwitcherOpen(true)}
          landing={!sessionId ? {
            provider: selectedProvider,
            harnessOptions: projectHarnessOptions,
            activeHarnessKey: suggestionHarnessKey(selectedProvider, selectedAcpAgentId),
            onHarness: selectHarness,
            activeProvider: harnessSelection.activeProvider,
            projectName: project?.name,
            onOpenProject: () => { multiDeviceActions.setProjectPickerEnvFilter(null); setScreen('project-picker') },
            worktreeSelection,
            worktreeInfo,
            branch: gitInfo?.branch,
            dirtyFiles: gitInfo?.dirty?.files,
            onWorkDir: multiDeviceActions.onOpenWorkspaceDevice,
            handoffFrom: continuesFrom ? { sessionId: continuesFrom, title: resolvePredecessorTitle(continuesFrom) } : null,
          } : undefined}
          selection={{ model: selectedModel, models, providerName: harnessSelection.activeProviderName,
            activeProvider: harnessSelection.activeProvider, onRefresh: refreshModels,
            effort: selectedEffort,
            efforts,
            goalActive: sessionGoal?.status === 'active',
            acpAgentId: selectedAcpAgentId,
            agents: sessionAgents ?? harnessSelection.agents, agent: harnessSelection.selectedAgentId,
            onAgent: harnessSelection.selectAgent,
            modes: harnessSelection.modes, mode: harnessSelection.selectedModeId,
            modeLabel: harnessSelection.modeLabel, modesLocked: harnessSelection.modesLocked,
            onMode: selectSessionMode,
            optionParams: harnessSelection.optionParams, onOptionParam: selectSessionOptionParam,
            providers: harnessSelection.providers, providerId: harnessSelection.selectedProviderId,
            onProvider: selectSessionProvider,
            onModel: selectSessionModel, onEffort: selectSessionEffort,
            ...(sessionId && project && (hasTranscript || !!sessionRuntime) ? {
              handoff: {
                options: projectHarnessOptions,
                activeKey: suggestionHarnessKey(selectedProvider, selectedAcpAgentId),
                disabledReason: handoffDisabledReason,
                onSelect: handOffToHarness,
              },
            } : {}),
          }}
          webRef={webRef}
          permissionModes={permModes}
          permissionMode={permMode}
          sandboxInfo={composerSandboxInfo}
          sandboxSupport={harnessSelection.sandboxSupport}
          goal={sessionGoal}
          goalCapability={goalCapability}
          // No goal mode on a phone: Edit hands the objective back as a command
          // line the user rewrites and sends, the way every other panel here
          // returns its answer to the draft.
          onGoalEdit={() => writeCommandLine(sessionGoal ? `/goal ${sessionGoal.objective}` : '/goal ')}
          onGoalClear={() => runGoalTransition((actions) => actions.clear())}
          onGoalPause={() => runGoalTransition((actions) => actions.pause())}
          onGoalResume={() => runGoalTransition((actions) => actions.resume())}
          onGoalDismiss={() => runtimeRef.current?.dismissGoal()}
          contextTokens={usage.contextTokens}
          contextWindow={ringContextWindow}
          totalCostUsd={usage.totalCostUsd}
          usage={composerUsage}
          slashHits={slashHits}
          slashCatalogStatus={suggestions.slashCatalogStatus}
          focused={documentInputFocused ? false : undefined}
          promptSuggestions={promptSuggestionsKey === hiddenPromptSuggestions ? [] : promptSuggestions}
          onPromptSuggestionsDismiss={() => setHiddenPromptSuggestions(promptSuggestionsKey)}
          // `writeCommandLine` rather than a whole-draft overwrite: it is the one
          // path that also drives the native editor, and it leaves anything the
          // user typed on a later line — mention chips included — in place.
          onPromptSuggestion={(suggestion) => writeCommandLine(suggestion)}
          mentionRows={mentionRows}
          attachments={attachments}
          // A launch-time readout, as on desktop: the
          // folder chip answers for a session being configured. Both scopes
          // travel — showing only the project's is what made a session folder
          // added here look like it had not been written.
          projectDirs={sessionId ? [] : workspaceDirs}
          sessionDirs={sessionId ? [] : additionalDirs.sessionDirs}
          onManageDirectories={openAdditionalDirs}
          canSteer={queuedSteerCapabilities.canSteer}
          todos={todos}
          onAllTodosCompleted={() => runtimeRef.current?.clearCompletedTodos()}
          collapsedPrompts={collapsedPendingPrompts({ permission: collabRequestOf(perm) ? null : perm, plan }, promptCollapse.collapsed)}
          onExpandPrompt={promptCollapse.expand}
          draft={draft}
          streaming={streaming}
          stopping={stopping}
          onWebMessage={handleChatViewMessage}
          onWebProcessError={recoverChatView}
          onPermissionMode={(mode) => runUiAction(() => {
            runtimeRef.current?.setPermissionMode(mode)
            setPermMode(mode)
          }, setStatus, 'permission mode failed')}
          onSandboxMode={(mode) => runUiAction(
            () => {
              setPendingSandboxMode(mode)
              return runtimeRef.current?.setSandboxMode(mode)
            },
            setStatus,
            'sandbox mode failed',
          )}
          nativeDraft={{ controller: composerDraft.editorRef, document: composerDraft.document.current, generation: composerDraft.generation, onError: setStatus,
            resolveFavicon: nativeActionPorts.resolveFavicon,
            onChange: (snapshot) => { composerDraft.accept(snapshot); suggestions.updateNative(snapshot.text, snapshot, snapshot.composing) } }}
          onSlash={(command) => {
            // `/mcp` and `/workflows` report rather than run: they open a panel
            // and take their own command line back out of the draft, the way the
            // desktop's `clearFirstLine` does. Leaving `/mcp` in the draft would
            // both offer to send it and keep the command list matching it.
            if (command === 'mcp') { writeCommandLine(''); openMcp(); return }
            if (command === 'add-dir' && harnessSupportsAdditionalDirs(selectedProvider)) {
              writeCommandLine('')
              openAdditionalDirs()
              return
            }
            if (command === 'workflows' && (selectedProvider === 'claude' || isAcpProtocolHarness(selectedProvider))) {
              writeCommandLine('')
              openWorkflows()
              return
            }
            if (command === 'recap' && shouldInterceptGrokRecap(selectedProvider, selectedAcpAgentId)) {
              writeCommandLine('')
              const runtime = runtimeRef.current
              if (!runtime?.sessionId) return
              void runUiAction(() => runtime.requestRecap(), setStatus, 'recap failed')
              return
            }
            // Everything else is written into the draft for the agent to run.
            writeCommandLine(`/${command} `)
          }}
          onSlashDismiss={suggestions.dismissSlash}
          onMention={(item) => {
            if (composerDraft.editorRef.current) { composerDraft.editorRef.current.insertMention(item); return }
            const value = suggestions.insert(item)
            if (value === undefined) return
            // The plain editor cannot hold an identity, so the draft records
            // what this insertion wrote and rebuilds the tag at send time.
            const token = item.navigateTo === undefined ? mentionTokenFromItem(item) : undefined
            if (token) composerDraft.recordMention(mentionInsertText(item), token)
            composerDraft.changeText(value)
          }}
          onRemoveAttachment={(attachment) => setAttachments((current) => current.filter((item) => item !== attachment))}
          onAttachmentMenu={() => showAttachmentMenu({
            image: () => void addAttachment('image'),
            pdf: () => void addAttachment('pdf'),
            ...(sessionId?.startsWith('bot-home:') ? { file: () => void addAttachment('file') } : {}),
          })}
          onAttachImage={() => void addAttachment('image')}
          onAttachPdf={() => void addAttachment('pdf')}
          onInsertSnippet={(snippet) => {
            if (composerDraft.editorRef.current) {
              composerDraft.editorRef.current.insertText(suggestions.snippetAtCursor(snippet))
              return
            }
            composerDraft.changeText(suggestions.insertSnippet(snippet))
          }}
          onDraft={onDraft}
          onCursorChange={suggestions.select}
          requestedCursor={suggestions.requestedCursor}
          mentionSearch={suggestions.mentionSearch}
          onMentionRetry={suggestions.retry}
          mentionQuery={suggestions.mentionQuery}
          mentionGroupLabels={suggestions.mentionGroupLabels}
          mcpMentions={suggestions.mcpMentions}
          previewMcpMention={previewComposerMcpMention}
          overlay={composerOverlay}
          onSubmitFromKeyboard={() => {
            const hasContent = draftRef.current.trim().length > 0 || attachments.length > 0
            if (shouldSubmitFromKeyboard({
              hasContent,
              lastTextChangeAt: lastDraftChangeAtRef.current,
              now: Date.now(),
            })) sendFromComposer('send')
          }}
          onSend={() => sendFromComposer('send')}
          onSteer={() => sendFromComposer('steer')}
          onStop={() => runUiAction(() => runtimeRef.current?.interrupt(), setStatus, 'interrupt failed')}
        />
      ) : null}

      {route === 'session-search' ? (
        <SessionSearchScreen
          client={workspaceClient}
          buckets={multiDevice.buckets}
          currentProjectKey={multiDeviceActions.currentProjectKey}
          initialScope={multiDeviceActions.searchInitialScope}
          botsEnabled={multiDeviceActions.searchBots.length > 0}
          bots={multiDeviceActions.searchBots}
          onCancel={leaveToWorkspace}
          onOpenSession={(row) => runUiAction(() => openSessionAnywhere(row), setStatus, 'failed to open session')}
          onSelectSession={multiDeviceActions.onSearchSelectSession}
          onSelectFile={multiDeviceActions.onSearchSelectFile}
          onSelectSetting={multiDeviceActions.onSearchSelectSetting}
          onSelectBot={multiDeviceActions.onSearchSelectBot}
        />
      ) : null}

      {route === 'project-picker' ? (
        <ProjectPickerScreen
          projects={projects}
          activePath={project?.path}
          buckets={multiDevice.buckets}
          activeEnvironmentId={multiDeviceActions.activeEnvironment?.environmentId ?? null}
          activeProjectKey={multiDeviceActions.currentProjectKey}
          environmentId={multiDeviceActions.projectPickerEnvFilter ?? multiDeviceActions.activeEnvironment?.environmentId ?? null}
          onSelect={chooseProject}
          onSelectEnvironmentProject={multiDeviceActions.onSelectEnvironmentProject}
        />
      ) : null}

      {route === 'add-project' ? <AddProjectScreen flow={addProjectFlow} /> : null}

      {route === 'worktree' ? (
        <WorktreeScreen
          selection={worktreeDraft}
          onSelectionChange={setWorktreeDraft}
          gitInfo={gitInfo}
          worktreeInfo={worktreeInfo}
          worktreeDirty={worktreeDirty}
          branches={branches}
          checkedOutBranches={checkedOutBranches}
        />
      ) : null}

      {route === 'branch' ? (
        <BranchScreen
          branches={branches}
          currentBranch={gitInfo?.branch}
          dirty={gitInfo?.dirty}
          onSwitch={(branch) => changeBranch(branch, 'switch_git_branch')}
          onCreate={(branch) => changeBranch(branch, 'create_git_branch')}
          onDone={() => setScreen('chat')}
        />
      ) : null}

      {route === 'workspace-device' ? (
        <WorkspaceDeviceScreen
          {...workspaceDevicePanelProps}
          onClose={() => setScreen('chat')}
        />
      ) : null}

      {route === 'collab-request' && collab.open ? (
        <CollabRequestScreen
          key={collab.open.requestId}
          payload={collab.open.payload}
          hostLabel={projectEnvironment?.label}
          onRefreshProfiles={async () => {
            const client = clientRef.current
            if (!client) throw new Error('Connect to a desktop to refresh models')
            const environmentId = runtimeRef.current?.sourceEnvironmentId ?? client.environmentId ?? undefined
            return client.rpc<SessionAgentProfile[]>('collaboration.listProfiles', { force: true }, { environmentId })
          }}
          onApprove={(launches) => {
            const { requestId } = collab.open!
            collab.answered(requestId)
            runUiAction(
              () => runtimeRef.current?.respondPermission(requestId, true, { [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify(launches) }),
              setStatus,
              'permission response failed',
            )
          }}
          onReject={(feedback) => {
            const { requestId } = collab.open!
            collab.answered(requestId)
            runUiAction(
              () => runtimeRef.current?.respondPermission(requestId, false, undefined, undefined, feedback),
              setStatus,
              'permission response failed',
            )
          }}
        />
      ) : null}

      {route === 'add-dir' ? (
        <AddDirScreen
          step={additionalDirs.step}
          projectDirs={workspaceDirs}
          sessionDirs={additionalDirs.sessionDirs}
          entries={additionalDirs.entries}
          query={additionalDirs.query}
          loading={additionalDirs.loading}
          busy={additionalDirs.busy}
          error={additionalDirs.error}
          onQuery={additionalDirs.setQuery}
          onEnter={additionalDirs.enter}
          onBrowse={additionalDirs.browse}
          onRemove={(dir, scope) => void additionalDirs.remove(dir, scope)}
        />
      ) : null}

      {route === 'terminal' ? (
        <ConnectedTerminal webRef={termRef} runtimeRef={termRuntimeRef} theme={webViewTheme}
          writable={terminalUi.writable} onStatus={setStatus} />
      ) : null}
              </View>
              </HeaderlessFoldInset>
              </View>
            )}
            />
            </View>
            {screen !== 'chat' || (mcpApp.view && !mcpApp.composerOpen && !nativeInputs.slot) ? voiceUi.controls : null}
          </View>
        </View>
      </MobileKeyboardFrame>
      <MobileOverlays
        runtimeRef={runtimeRef}
        setStatus={setStatus}
        permission={collabRequestOf(perm) ? null : perm}
        plan={plan}
        planContinueMode={selectedProvider === 'claude'
          ? (permModes.includes('auto') ? 'auto' : 'acceptEdits')
          : undefined}
        onPlanContinueMode={setPermMode}
        collapsedPrompts={promptCollapse.collapsed}
        onCollapsePrompt={promptCollapse.collapse}
        workspace={{ ...workspaceList,
          visible: sessionSwitcherOpen,
          onDismiss: () => setSessionSwitcherOpen(false),
          deviceName,
          deviceStatus,
          reconnect,
          onDisconnect: disconnectDevice,
          onOpenAppSettings: () => openSettings('chat'),
        }}
        filePreview={filePreview}
        mediaPorts={mediaPorts}
        documentPorts={nativeActionPorts}
        documentComments={composerQuotes.commentsMessage}
        previewOverlay={composerQuotes.sheet}
        desktopUpgrade={{ problem: desktopUpgrade.problem, busy: desktopUpgrade.busy, error: desktopUpgrade.error,
          onReconnect: () => void desktopUpgrade.reconnect(),
          onDismiss: () => void runUiAction(desktopUpgrade.dismiss, setStatus, 'Could not close the workspace') }}
      />
      {suggestedTasks.sheet ? <SuggestedTaskLaunchSheet {...suggestedTasks.sheet} /> : null}
      {/* Over an open file preview it renders inside the preview's window instead. */}
      {filePreview.state ? null : composerQuotes.sheet}
      {multiDeviceActions.deviceMenuAnchor ? (
        <WorkspaceDeviceMenu
          anchor={multiDeviceActions.deviceMenuAnchor}
          onDismiss={multiDeviceActions.onDismissDeviceMenu}
          buckets={multiDevice.buckets}
          currentEnvironmentId={multiDeviceActions.activeEnvironment?.environmentId ?? null}
          currentProject={multiDeviceActions.currentEnvironmentProject ?? project}
          isGitRepo={isGitRepo}
          onSelectEnvironmentCheckout={multiDeviceActions.onSelectEnvironmentCheckout}
          onCloneToEnvironment={multiDeviceActions.onCloneToEnvironment}
          onBrowseEnvironmentProjects={multiDeviceActions.onBrowseEnvironmentProjects}
        />
      ) : null}
      <WorkspaceDevicePopover
        {...workspaceDevicePanelProps}
        visible={multiDeviceActions.workspaceDevicePopoverOpen}
        anchor={multiDeviceActions.workspaceDeviceAnchor}
        onDismiss={multiDeviceActions.onDismissWorkspaceDevicePopover}
      />
      <MeshJoinDesktopSheet
        desktops={joinDesktop ? joinDesktop.desktops.map(({ key, name }) => ({ key, name })) : null}
        busy={joinDesktop?.busy}
        error={joinDesktop?.error}
        onDismiss={() => setJoinDesktop(null)}
        onSubmit={(desktopKey, code) => {
          const pending = joinDesktop
          const desktop = pending?.desktops.find((row) => row.key === desktopKey)
          const client = clientRef.current
          if (!pending || !desktop || !client) return
          setJoinDesktop({ ...pending, busy: true, error: undefined })
          void (async () => {
            try {
              const instruction = signDesktopJoinInstruction({ keys: pending.keys, self: pending.self, desktop, qr: pending.invite, code })
              // The desktop checks the instruction against its own roster and runs the join itself.
              await client.rpc('mesh.move', { step: 'run', instruction }, { environmentId: desktop.environmentId })
              setJoinDesktop(null)
              setStatus(t('The desktop is joining the mesh.'))
            } catch (error) {
              setJoinDesktop({ ...pending, busy: false, error: error instanceof Error ? error.message : String(error) })
            }
          })()
        }}
      />
      {folderPrompt ? <NewFolderSheet
        parent={directoryPath}
        value={folderPrompt.value}
        error={folderPrompt.error}
        onChange={(value) => setFolderPrompt({ value, error: undefined })}
        onSubmit={() => createFolder(folderPrompt.value.trim())}
        onDismiss={() => setFolderPrompt(null)}
      /> : null}
    </SafeAreaView>
    </DeletingSessionsContext.Provider>
    </SendingSessionContext.Provider>
    </SessionActivityContext.Provider>
  )
}
