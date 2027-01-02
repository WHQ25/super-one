import type {
  AcpResources,
  AgentEvent,
  AgentInfo,
  AgentStatus,
  AskUserQuestionRequest,
  ChatMessage,
  ClaudeResources,
  CodexCollaborationMode,
  CodexPermissionPreset,
  CodexReasoningEffort,
  CodexResources,
  CursorResources,
  DeepseekResources,
  OpenCodeResources,
  CodexReviewTarget,
  CodexUsageInfo,
  ContextUsageInfo,
  EffortLevel,
  HarnessId,
  HarnessResourcesMap,
  ImageAttachment,
  ModelOption,
  PermissionMode,
  PermissionRequest,
  PlanApprovalRequest,
  QuestionAnnotations,
  RewindFilesResult,
  SandboxInfo,
  SandboxMode,
  SessionHistoryEntry,
  SessionRemoteControllerInfo,
  SessionInfo,
  SkillInfo,
  SlashCommandInfo,
  SubagentRetryInfo,
  TodoItem,
} from '@superone/shared/agent-types'
import type { SessionEnvironmentSelection } from '@superone/shared/session-location'
import type { ComposerBorderReminder } from '@superone/shared/composer-mode'
import type { SchemaFormValue } from '@superone/shared/schema-form'
import type { SessionActivity } from '@superone/shared/session-activity'
import type { SessionControlHolder } from '@superone/shared/environment'
import type { StoredCapabilityId } from '@superone/shared/capability-prompt-tags'
import type { ChatCoreSession } from '@superone/chat-core'
import type { BrowserAnnotation } from './helpers/browser-annotation'
import type { ImageEditDraft } from './helpers/image-edit'
import type { ReplyComment } from './helpers/reply-comments'

export type Corner = 'br' | 'bl' | 'tr' | 'tl' | 'tm' | 'rm' | 'bm' | 'lm'
export type ChatProvider = HarnessId

export interface SessionWriteTarget {
  projectPath: string
  sessionId: string
}

export interface SendMessageOptions {
  steer?: boolean
  clientMessageId?: string
}

export interface SetDraftTextOptions {
  /**
   * The write is the composer echoing its own content, so `draftJson` stays —
   * the editor writes the matching doc snapshot right after. Every other caller
   * writes plain text the snapshot knows nothing about, and must let it go.
   */
  keepDoc?: boolean
}

export type MentionKind =
  | 'file'
  | 'directory'
  | 'agent'
  | 'miniapp'
  | StoredCapabilityId
  /** Installed desktop app — value is reverse-DNS bundleId. */
  | 'desktop-app'
  /** SuperOne session archive — value is sessions.id (not provider session id). */
  | 'session'
  /** Remote machine or paired phone — value is `<role>:<id>` (see `environment-mention`). */
  | 'environment'
  /** Git ref of the project repository — value is `<kind>:<id>` (see `git-mention-query`). */
  | 'git'
  /**
   * A launchable agent / run configuration — value is the encoded provider ref
   * (`codex-base`, `acp-base:grok-build`). Not `agent`: that kind is already
   * taken by Claude's `.claude/agents` subagents.
   */
  | 'agent-profile'
  /** MCP server item from `mentions/search` — value is `<server>:<uri>` (see `mcp-app-mentions`). */
  | 'mcp-resource'
export interface Mention {
  kind: MentionKind
  value: string
  displayName: string
  upToMessageId?: string
  /** The machine a mentioned session lives on, as this desktop's connection id (`local` for this one). */
  hostConnectionId?: string
  /** That machine's absolute environment id; filled in when the draft is serialized, never stored. */
  environmentId?: string
  /** A file staged for a remote session: this machine's copy, keying its upload status. */
  uploadPath?: string | null
}

/** An ordered piece of a composed message: a text run (optionally a paste chip) or an inline attachment reference. */
export type InputSegment = { text: string; isPaste: boolean } | { attachmentId: string }

export interface MiniAppContextSlot {
  appId: string
  appName: string
  summary: string
  content: string
  mode: 'inject' | 'suggest'
  color?: string
  checked: boolean
}

export interface PerSessionState extends ChatCoreSession {
  _controlLease?: import('@superone/shared/environment').ControlLease | null
  cwd: string
  _title: string | null
  /** One-shot sidebar entrance requested by a new first send; never persisted. */
  _animateInitialTitle: boolean
  messages: ChatMessage[]
  status: AgentStatus
  /** This pane has an outstanding Stop request; never persisted. */
  interruptPending: boolean
  awaitingAssistantReply: boolean
  session: SessionInfo | null
  /** Provider-side session id (Claude SDK / ACP agent). Survives harnesses with no SessionInfo. */
  _providerSessionId: string | null
  /** Authoritative spawn relationship restored from the host, including null for roots. */
  _parentSessionId?: string | null
  /** The session this one was continued in; it no longer collaborates (docs/features/session-continuation.md). */
  _continuedIn?: string | null
  _continuedFrom?: string | null
  /**
   * The dsh agent preset this session composes from — a draft until the session
   * has an agent, after which dsh's own log is authoritative and the picker
   * reads the live value instead.
   */
  dshPreset: string | null
  sessionProvider: ChatProvider | null
  totalCostUsd: number
  contextTokens: number
  contextWindow: number | null
  detailedUsage: ContextUsageInfo | null
  subagentTokens: Record<string, { input: number; output: number }>
  subagentColors: Record<string, number>
  _subagentColorsFree: number[]
  taskProgress: Record<string, {
    description: string
    taskId?: string
    lastToolName?: string
    summary?: string
    totalTokens: number
    toolUses: number
    durationMs: number
    completed?: boolean
    status?: 'completed' | 'failed' | 'stopped'
    outputFile?: string
    resultText?: string
    /** Provider-authored failure detail; never the child's own output. */
    diagnostic?: string
    retry?: SubagentRetryInfo
    toolHistory: Array<{ toolName: string; description: string }>
    workflowAgents?: Array<{ agentId?: string; label: string; toolCount: number; tokens?: number; state?: string; phase?: string }>
    workflowPhases?: Array<{ title: string; detail?: string; state?: string }>
    currentPhase?: string
  }>
  /** Live browser_download (URL) tasks keyed by taskId (bdl_*), for tool-block UI. */
  browserDownloads: Record<string, {
    status: 'progressing' | 'completed' | 'failed'
    path?: string
    filename?: string
    bytes?: number
    totalBytes?: number
    mimeType?: string
    url?: string
    error?: string
  }>
  /** Video generation status keyed by generationId, updated by media_generate_video and media_video_status results. */
  videoGenStatuses: Record<string, {
    status: string
    generationId: string
    prompt?: string
    provider?: string
    model?: string
    savedPaths?: string[]
    warnings?: string[]
    error?: string
  }>
  streamingTokens: { input: number; output: number }
  codexUsageSnapshot: CodexUsageInfo | null
  codexTurnLastUsage: CodexUsageInfo | null
  selectedModel: string
  selectedEffort?: EffortLevel
  /**
   * Cursor SDK model.params selections (param id → catalog value).
   * Active snapshot for this session's current model; per-model memory lives in
   * cursor-base harness config (`modelParamsByModel`).
   */
  cursorModelParams: Record<string, string>
  modelUserChosen: boolean
  effortUserChosen: boolean
  selectedCodexModel: string
  selectedCodexReasoningEffort?: CodexReasoningEffort
  selectedCodexServiceTier: string | null
  codexModelUserChosen: boolean
  codexReasoningEffortUserChosen: boolean
  selectedCodexPermissionPreset: CodexPermissionPreset
  selectedCodexCollaborationMode: CodexCollaborationMode
  codexPlanRejectHintActive: boolean
  chatInputFocusNonce: number
  chatInputRestoreFocusNonce: number
  preferredProvider: ChatProvider
  /**
   * True once the user picked this session's harness by hand. The empty-session
   * auto-apply reads it so a remount cannot re-impose the default harness over a
   * manual pick — component-local memory dies with the component, this does not.
   */
  harnessUserChosen: boolean
  /** Confirmed by a host init/live/node snapshot; auto-defaults may only reset renderer drafts. */
  hostSessionOwned?: boolean
  /** Selected ACP agent id when preferredProvider/sessionProvider is acp. */
  acpAgentId: string | null
  /** Selected OpenCode primary agent for this session. */
  openCodeAgentId: string | null
  /** Agent selected before switching to OpenCode's `plan`; leaving Plan returns to it. */
  openCodeAgentBeforePlan?: string | null
  /** Models from ACP session/new configOptions (category=model). */
  acpModels: ModelOption[]
  /** ACP config option id used for set_config_option (usually "model"). */
  acpModelConfigId: string | null
  acpModelsStatus: 'idle' | 'loading' | 'ready' | 'error'
  acpModelsError: string | null
  /** Modes from ACP configOptions (category=mode). */
  acpModes: ModelOption[]
  acpModeConfigId: string | null
  selectedAcpModeId: string | null
  /**
   * Window the user picked for this ACP model. The usage ring reads it ahead of
   * the catalog. Null leaves the agent's current window alone.
   */
  selectedAcpContextWindow?: number | null
  acpModesStatus: 'idle' | 'loading' | 'ready' | 'error'
  /** Slash commands from ACP available_commands_update (lazy-loaded on / popup). */
  acpSlashCommands: SlashCommandInfo[]
  acpSlashCommandsStatus: 'idle' | 'loading' | 'ready' | 'error'
  draftText: string
  /** Editor JSON snapshot (Tiptap doc) — preserves chip nodes & their inline positions across session switches, unlike the plain-text draft. */
  draftJson: object | null
  /**
   * Environment draft this empty session was restored or carried from.
   * When set, the pane is a draft surface — not a fresh ChatSuggestions landing.
   */
  draftId: string | null
  /** The draft backing a staged first message, until its host is ready or the user edits it. */
  firstSendDraft?: { projectPath: string; sessionId: string; draftId?: string }
  /**
   * The session this unsent one continues. Its host creates it on first send
   * and hands it that session's collaboration channels.
   */
  continuesFrom?: string | null
  draftRemoteDeviceId?: string | null
  /** Another device started this session through this computer's node surface; read-only here while it holds control. */
  remoteController?: SessionRemoteControllerInfo | null
  /** A session on another computer that its own user took back; read-only here until Reconnect. */
  remoteControlReleased?: boolean
  /**
   * Another device drives this session: on this computer, a phone or a
   * controller desktop holding its lease; for a session on another computer,
   * whoever drives it there (its window yields to Take over).
   */
  controlHolder?: SessionControlHolder | null
  /**
   * A phone this computer serves drives this session on another computer
   * through it. Kept apart from `controlHolder`: that host sees this computer
   * itself holding the session, so it names nobody.
   */
  routedControlHolder?: SessionControlHolder | null
  promptSuggestion: string | null
  attachments: ImageAttachment[]
  browserAnnotations: BrowserAnnotation[]
  /** Edits handed over by the AI image editor, one chip per change. */
  imageEdits: ImageEditDraft[]
  mentions: Mention[]
  pendingPermissions: PermissionRequest[]
  permissionMode: PermissionMode
  pendingQuestion: AskUserQuestionRequest | null
  pendingAsyncQuestions?: import('@superone/shared/codex-async-question').PendingCodexAsyncQuestion[]
  pendingPlanApproval: PlanApprovalRequest | null
  planApprovalOutcome: { approved: boolean; feedback?: string } | null
  slashCommandOutput: { command: string; content: string } | null
  /** Set while a local slash command runs, so the UI can show it instead of nothing. */
  runningSlashCommand: { command: string; startedAt: number } | null
  _streamingToolInputPreviews: Record<string, Record<string, unknown>>
  _pendingSlashCommand: string
  _pendingCompactUserId: string
  todos: Record<string, TodoItem>
  showTodos: boolean
  _todosUserDismissed: boolean
  _nextTodoId: number
  composerBorderTurn: ComposerBorderReminder | null
  composerBorderArmed: ComposerBorderReminder | null
  isSleeping: boolean
  isCompacting: boolean
  /** Manual Grok `/recap` in flight — show generating indicator until result/unavailable. */
  isRecapping: boolean
  compactError: string | null
  rateLimitInfo: { status: 'allowed_warning' | 'rejected'; resetsAt?: number; rateLimitType?: string; utilization?: number; errorCode?: 'credits_required'; canUserPurchaseCredits?: boolean; hasChargeableSavedPaymentMethod?: boolean } | null
  _gitBranch: string | null
  _worktreePath: string | null
  /**
   * Machine and checkout this session will use. Null on rows created before
   * the field existed; those still restore from `_worktreePath`. A new session
   * sets `{ kind: 'local' }` so it does not inherit another session's checkout.
   */
  environmentSelection?: SessionEnvironmentSelection | null
  _worktreeRemoved: boolean
  /**
   * Sandbox this ONE session's runtime is actually under, when it differs from
   * the project's.
   *
   * Normally absent: every session in a project shares the project's sandbox, and
   * `ProjectState.sandboxInfo` is the answer. A side chat breaks that — it is a
   * separate runtime that can be re-sandboxed on its own — and a badge is a
   * safety claim, so the pane that owns the divergence has to be able to say so
   * rather than repaint the project's value for everyone.
   */
  sandboxInfo?: SandboxInfo | null
  /**
   * SuperOne id of the conversation this side chat was forked from.
   *
   * Set only on side chats, which exist in `_sessions` but never in the database
   * and never as `_activeSessionId`. Read to suppress affordances that make no
   * sense inside one (forking it again, opening a side chat off a side chat).
   */
  _sideChatParentId?: string | null
  additionalDirs: string[]
  additionalDirsDirty: boolean
  apiRetry: { attempt: number; maxRetries?: number; delayMs: number; message?: string; phase?: 'retrying' | 'exhausted' | 'failed' } | null
  lastEventAt: number
  queuedMessages: ChatMessage[]
  activeCodexMessageId: string | null
  lastAssistantMessageId: string | null
  miniAppContexts: Record<string, MiniAppContextSlot>
  userSelections: string[]
  replyToEntryId: string | null
  replyToQuoteText: string | null
  replyComments: ReplyComment[]
  _historyHydrated: boolean
  /**
   * Prompts waiting on the user, copied from a remote `session_activity`
   * summary. A hydrated transcript uses the pending permission, question, and
   * plan fields instead.
   */
  activityPendingCount?: number
  /** What those prompts ask, in every locale the host renders. Same lifetime as the count. */
  activityPendingReason?: SessionActivity['pendingReason']
  /**
   * Edges of the remote transcript window this desktop holds. Null after a
   * legacy `session.load`. Local sessions leave it unset.
   */
  transcriptWindow?: {
    older: { messageId: string; key?: string } | null
    newer: { messageId: string; key?: string } | null
    total: number
    summarized?: true
  } | null
  /** Main asked for this session to be read again. Cleared when that snapshot lands. */
  transcriptResyncing?: boolean
  /** A page of older or newer history is being read into the window. */
  transcriptPaging?: boolean
  apiProviderId: string | null
}

export interface ProjectState {
  _activeSessionId: string | null
  _previousSessionId: string | null
  _sessions: Record<string, PerSessionState>
  slashCommands: SlashCommandInfo[]
  _projectSkills: SlashCommandInfo[]
  _projectCommands: SlashCommandInfo[]
  agents: AgentInfo[]
  homedir: string
  sandboxInfo: SandboxInfo
  sessions: SessionHistoryEntry[]
  sessionsPage: number
  sessionsHasMore: boolean
  hasUnseenActivity: boolean
  hasPendingInteraction: boolean
  unseenCompletedSessions: Set<string>
  codexModels: ModelOption[]
  codexModelsByProvider: Record<string, ModelOption[]>
  codexModelsLoading: boolean
  /**
   * Remote-node Claude model catalog (per project). Local projects leave this empty
   * and use `harnessResources.claude.models` instead — never mix the two.
   */
  claudeModels: ModelOption[]
  claudeModelsByProvider: Record<string, ModelOption[]>
  claudeModelsLoading: boolean
  _codexSkills: SkillInfo[]
  _codexSkillsLoading: boolean
  _cursorSlashItems: SlashCommandInfo[]
  _cursorSlashItemsLoading: boolean
  /**
   * SuperOne-owned workspace folders for the project (Edit Project).
   * Harness-neutral, unlike every other dir field here — do not add a
   * codex/claude variant.
   */
  projectExtraDirs: string[]
  showDirManager: boolean
  showReviewPanel: boolean
  reviewPanelInitialMode?: 'uncommitted' | 'branch' | 'commit'
}

export type ActiveSessionView = PerSessionState & ProjectState

export interface ToolRendererState {
  callId: string
  appId: string
  toolName: string
  toolUseId: string | null
  templateUrl: string
  agentInput: Record<string, unknown>
  status: 'awaiting' | 'submitted' | 'cancelled'
  environmentId?: string
  projectId?: string | null
  sessionId?: string
}

export type PersistedSessionState = {
  messages: ChatMessage[]
  totalCostUsd: number
  contextTokens: number
  isWorktree: boolean
  gitBranch: string | null
  worktreePath: string | null
  provider: ChatProvider
  providerSessionId?: string | null
  parentSessionId?: string | null
  /** The session this one was continued in. */
  continuedIn?: string | null
  continuedFrom?: string | null
  apiProviderId?: string | null
  acpAgentId?: string | null
  selectedModel?: string | null
  selectedEffort?: EffortLevel | null
  /** Codex Fast mode (service tier id); null means Fast is off for this session. */
  codexServiceTier?: string | null
  title?: string | null
  remoteController?: SessionRemoteControllerInfo | null
  permissionMode?: PermissionMode
  sandboxInfo?: SandboxInfo
  acpModels?: ModelOption[]
  acpModelConfigId?: string | null
  acpModelsStatus?: PerSessionState['acpModelsStatus']
  acpModelsError?: string | null
  acpModes?: ModelOption[]
  acpModeConfigId?: string | null
  selectedAcpModeId?: string | null
  acpModesStatus?: PerSessionState['acpModesStatus']
  acpSlashCommands?: SlashCommandInfo[]
  acpSlashCommandsStatus?: PerSessionState['acpSlashCommandsStatus']
}

export interface ChatStore {
  projectSessions: Record<string, ProjectState>
  activeProject: string | null
  remoteSessions: Record<string, string[]>
  mountedSessions: Record<string, string[]>
  _previousFocusedSession: { projectPath: string; sessionId: string } | null

  agentTitles: Record<string, string>

  _bashOutputs: Record<string, { content: string; finished: boolean; outputPath?: string }>

  toolRenderers: Record<string, ToolRendererState>
  openToolIntercept: (state: ToolRendererState) => void
  submitToolIntercept: (callId: string, userInput: Record<string, unknown>) => void
  cancelToolIntercept: (callId: string, reason?: string) => void
  clearToolIntercepts: (callIds: string[]) => void

  isOpen: boolean
  corner: Corner
  /** In-chat dialog asking for a Cursor User API Key when send fails without one. */
  cursorApiKeyPromptOpen: boolean

  harnessResources: {
    claude: ClaudeResources | null
    codex: CodexResources | null
    'acp-grok': AcpResources | null
    'acp-antigravity': AcpResources | null
    opencode?: OpenCodeResources | null
    cursor?: CursorResources | null
    dsh?: DeepseekResources | null
  }
  initializedHarnesses: Set<HarnessId>
  /** True while a manual `refreshClaudeResources` round-trip is in flight. */
  claudeResourcesLoading: boolean
  disabledSkills: string[]

  setHarnessResources<H extends HarnessId>(harness: H, resources: HarnessResourcesMap[H]): void
  initializeHarness(harness: HarnessId, opts?: { force?: boolean }): Promise<void>
  setDisabledSkills: (list: string[]) => void

  handleAgentEvent: (event: AgentEvent) => void
  syncLiveSnapshots: (options?: { adoptSession?: { projectPath: string; sessionId: string } }) => Promise<void>

  focusProject: (projectPath: string, opts?: { carryOpenDraft?: boolean; targetSessionId?: string }) => Promise<void>
  ensureSession: (projectPath: string) => void

  sendMessage: (content: string, segments?: InputSegment[], explicitMentions?: Mention[], attachments?: ImageAttachment[], target?: SessionWriteTarget, options?: SendMessageOptions) => Promise<void>
  sendInputRequest: (requestId: string, values: Record<string, SchemaFormValue>, target?: SessionWriteTarget) => Promise<boolean>
  approveCodexPlan: () => Promise<void>
  rejectCodexPlan: (feedback?: string) => Promise<void>
  interrupt: (target?: SessionWriteTarget) => Promise<void>
  disconnectRemoteSession: () => void

  toggleOpen: () => void
  requestChatInputFocusRestore: (target?: SessionWriteTarget) => void
  setCorner: (corner: Corner) => void
  clearMessages: () => void
  resetSession: () => Promise<void>
  resetSessionForWorktreeSwitch: (projectPath: string, opts?: { wtPath?: string; gitBranch?: string | null }) => void
  removeSessionFromMemory: (projectPath: string, sessionId: string) => void
  rewindFiles: (userMessageId: string, target?: SessionWriteTarget) => Promise<RewindFilesResult>
  rewindCodeAndChat: (userMessageId: string, target?: SessionWriteTarget) => Promise<RewindFilesResult>
  rewindConversation: (userMessageId: string, target?: SessionWriteTarget) => Promise<RewindFilesResult>
  previewRewind: (checkpointId: string, target?: SessionWriteTarget) => Promise<RewindFilesResult>

  editQueuedMessage: (messageId: string, target?: SessionWriteTarget) => void
  /** Resend a failed user message exactly as it originally went out. */
  resendFailedMessage: (messageId: string, target?: SessionWriteTarget) => Promise<void>
  /** Drop a failed user message from the transcript and put it back into the composer. */
  editFailedMessage: (messageId: string, target?: SessionWriteTarget) => void
  deleteQueuedMessage: (messageId: string, target?: SessionWriteTarget) => void
  steerQueuedMessage: (messageId: string, target?: SessionWriteTarget, options?: { silent?: boolean }) => Promise<boolean>
  startQueuedMessages: (target?: SessionWriteTarget) => Promise<boolean>

  setDraftText: (text: string, target?: SessionWriteTarget, opts?: SetDraftTextOptions) => void
  setDraftJson: (json: object | null, target?: SessionWriteTarget) => void

  assignSubagentColor: (toolUseId: string) => void

  setDetailedUsage: (projectPath: string, sessionId: string, usage: ContextUsageInfo | null) => void

  setSelectedModel: (model: string, target?: SessionWriteTarget) => void
  setSelectedEffort: (effort?: EffortLevel, target?: SessionWriteTarget) => void
  setClaudeFastMode: (enabled: boolean, target?: SessionWriteTarget) => void
  setUltracode: (enabled: boolean, target?: SessionWriteTarget) => void
  setCursorModelParams: (params: Record<string, string>, target?: SessionWriteTarget) => void
  setCursorModelParam: (id: string, value: string, target?: SessionWriteTarget) => void
  setFastMode: (enabled: boolean) => void
  refreshClaudeResources: (force?: boolean) => Promise<void>
  loadClaudeModels: (projectPath: string, apiProviderId: string | null, force?: boolean) => Promise<ModelOption[]>
  setSelectedCodexModel: (model: string, target?: SessionWriteTarget) => void
  setSelectedCodexReasoningEffort: (effort?: CodexReasoningEffort, target?: SessionWriteTarget) => void
  setSelectedCodexServiceTier: (tier: string | null, target?: SessionWriteTarget) => void
  setSelectedCodexPermissionPreset: (preset: CodexPermissionPreset, target?: SessionWriteTarget) => void
  setSelectedCodexCollaborationMode: (mode: CodexCollaborationMode, target?: SessionWriteTarget) => void
  loadCodexModels: (projectPath: string, apiProviderId: string | null, force?: boolean) => Promise<ModelOption[]>
  refreshCodexModels: (force?: boolean) => Promise<ModelOption[] | null>
  refreshCodexSkills: (projectPath?: string) => Promise<void>
  refreshCursorSlashItems: (projectPath?: string) => Promise<void>
  setPreferredProvider: (provider: ChatProvider, opts?: { userChosen?: boolean }) => void
  setDshPreset: (preset: string, target?: SessionWriteTarget) => Promise<void>
  setAcpAgentId: (agentId: string | null, opts?: { userChosen?: boolean }) => void
  setOpenCodeAgentId: (agentId: string | null, target?: SessionWriteTarget) => void
  setSelectedAcpMode: (modeId: string, target?: SessionWriteTarget) => void
  setSelectedAcpContextWindow: (contextWindow: number, target?: SessionWriteTarget) => Promise<boolean>
  /** Lazy-load ACP slash commands when the / popup opens (also refreshes cache). */
  ensureAcpSlashCommands: () => void

  setSessionApiProviderId: (apiProviderId: string | null, target?: SessionWriteTarget) => Promise<void>
  openProviderPopup: () => void
  openMcpPopup: () => void
  openWorkflowsPopup: () => void
  openCursorApiKeyPrompt: () => void
  closeCursorApiKeyPrompt: () => void

  addAttachment: (attachment: ImageAttachment, target?: SessionWriteTarget) => void
  updateAttachmentById: (id: string, attachment: ImageAttachment, target?: SessionWriteTarget) => void
  removeAttachment: (index: number, target?: SessionWriteTarget) => void
  removeAttachmentById: (id: string, target?: SessionWriteTarget) => void
  clearAttachments: (target?: SessionWriteTarget) => void
  addBrowserAnnotation: (annotation: BrowserAnnotation, target?: SessionWriteTarget) => void
  updateBrowserAnnotation: (id: string, patch: Partial<Pick<BrowserAnnotation, 'comment' | 'styleChanges' | 'screenshot'>>, target?: SessionWriteTarget) => void
  removeBrowserAnnotation: (id: string, target?: SessionWriteTarget) => void
  clearBrowserAnnotations: (target?: SessionWriteTarget) => void
  addImageEdit: (edit: ImageEditDraft, target?: SessionWriteTarget) => void

  respondToPermission: (requestId: string, allow: boolean, alwaysAllow?: boolean, reason?: string, selectedSuggestions?: number[], decision?: 'cancel', formAnswers?: Record<string, unknown>, target?: SessionWriteTarget) => Promise<boolean>
  setPermissionMode: (mode: PermissionMode, target?: SessionWriteTarget) => Promise<void>
  cyclePermissionMode: (target?: SessionWriteTarget) => void
  togglePlanModeShortcut: (target?: SessionWriteTarget) => void
  setSandboxMode: (mode: SandboxMode, target?: SessionWriteTarget) => Promise<void>

  answerQuestion: (requestId: string, answers: Record<string, string>, annotations?: QuestionAnnotations, target?: SessionWriteTarget) => Promise<void>
  dismissQuestion: (requestId: string, target?: SessionWriteTarget) => Promise<void>

  respondToPlanApproval: (requestId: string, approved: boolean, feedback?: string, postApprovalMode?: PermissionMode, target?: SessionWriteTarget) => Promise<boolean>

  dismissSlashCommandOutput: (target?: SessionWriteTarget) => void
  dismissCompactError: () => void

  toggleTodos: () => void

  addMention: (mention: Mention, target?: SessionWriteTarget) => void
  removeMention: (value: string, target?: SessionWriteTarget) => void

  fetchSessions: () => Promise<void>
  fetchSessionsPage: () => Promise<void>
  /** `via` names the caller in the session-worktree log. */
  switchSession: (sessionId: string, via?: string) => Promise<void>
  switchToSession: (projectPath: string, sessionId: string) => Promise<void>
  mountSession: (projectPath: string, sessionId: string) => Promise<void>
  unmountSession: (projectPath: string, sessionId: string) => void
  renameSession: (sessionId: string, title: string) => Promise<void>

  setMiniAppContext: (appId: string, data: { appName: string; summary: string; content: string; mode: 'inject' | 'suggest'; color?: string }, target?: SessionWriteTarget) => void
  clearMiniAppContext: (appId: string, target?: SessionWriteTarget) => void
  toggleMiniAppContext: (appId: string, target?: SessionWriteTarget) => void

  addUserSelection: (text: string, target?: SessionWriteTarget, meta?: { replyToEntryId?: string }) => void
  removeUserSelectionAt: (index: number, target?: SessionWriteTarget) => void
  clearUserSelections: (target?: SessionWriteTarget) => void
  addReplyComment: (comment: ReplyComment, target?: SessionWriteTarget) => void
  updateReplyComment: (id: string, text: string, target?: SessionWriteTarget) => void
  removeReplyComment: (id: string, target?: SessionWriteTarget) => void
  clearReplyComments: (target?: SessionWriteTarget) => void

  /** Hydrate `projectExtraDirs` from the host's project catalog (local or remote). */
  refreshProjectExtraDirs: (projectPath?: string) => Promise<void>
  addDir: (path: string, scope: 'session' | 'project', target?: SessionWriteTarget, harness?: Extract<ChatProvider, 'claude' | 'codex'>) => void
  removeDir: (path: string, scope: 'session' | 'project', target?: SessionWriteTarget, harness?: Extract<ChatProvider, 'claude' | 'codex'>) => void
  setShowDirManager: (show: boolean) => void
  setShowReviewPanel: (show: boolean, initialMode?: 'uncommitted' | 'branch' | 'commit') => void
  startCodexReview: (target: CodexReviewTarget) => void
}

export { SUBAGENT_COLOR_POOL, type SubagentColor } from '@superone/chat-view/presenters/subagent-colors'
