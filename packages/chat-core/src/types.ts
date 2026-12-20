import type { ComposerBorderReminder } from '@superone/shared/composer-mode'
import type { HarnessRuntimeCapabilities } from '@superone/shared/harness/session-catalog'
import type {
  AgentStatus,
  AskUserQuestionRequest,
  ChatMessage,
  CodexCollaborationMode,
  CodexPermissionPreset,
  CodexReasoningEffort,
  CodexUsageInfo,
  EffortLevel,
  HarnessId,
  JevRunAction,
  JevRunOutcome,
  JevRunPlatform,
  McpServerInfo,
  ModelOption,
  OpenCodeAgentOption,
  PermissionMode,
  PermissionRequest,
  PlanApprovalRequest,
  RealtimeTimelineSegment,
  SessionGoal,
  SessionSchedule,
  SessionInfo,
  SlashCommandInfo,
  SubagentRetryInfo,
  TodoItem,
} from '@superone/shared/agent-types'

export type ChatProvider = HarnessId

export interface ChatCoreTaskProgressEntry {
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
  diagnostic?: string
  retry?: SubagentRetryInfo
  toolHistory: Array<{ toolName: string; description: string }>
  workflowAgents?: Array<{
    agentId?: string
    label: string
    toolCount: number
    tokens?: number
    state?: string
    phase?: string
  }>
  workflowPhases?: Array<{ title: string; detail?: string; state?: string }>
  currentPhase?: string
}

/**
 * State read or written by the event reducer. Composer, navigation and other
 * desktop-only fields deliberately stay outside this contract.
 */
export interface ChatCoreSession {
  messages: ChatMessage[]
  queuedMessages: ChatMessage[]
  sessionInbox?: import('@superone/shared/session-inbox').SessionInboxItem[]
  harnessConnection?: import('@superone/shared/session-inbox').HarnessConnectionState
  status: AgentStatus
  awaitingAssistantReply: boolean
  lastEventAt: number
  streamingTokens: { input: number; output: number }
  lastAssistantMessageId: string | null
  promptSuggestion: string | null
  promptSuggestions: string[]
  mcpServers: McpServerInfo[]
  mcpInitProgress: { connected: number; total: number } | null
  waitingElicitation: {
    url: string
    serverName: string
    message: string
    elicitationId?: string
  } | null
  pendingPermissions: PermissionRequest[]
  pendingQuestion: AskUserQuestionRequest | null
  /** Host-restored async decisions, retained independently of paged history. */
  pendingAsyncQuestions?: import('@superone/shared/codex-async-question').PendingCodexAsyncQuestion[]
  pendingPlanApproval: PlanApprovalRequest | null
  planApprovalOutcome: { approved: boolean; feedback?: string } | null
  permissionMode: PermissionMode
  /**
   * Each plugin's pinned status line (`plugin_notice` with kind `status`), keyed
   * by plugin name in the order the plugins first set one.
   */
  pluginStatus: Record<string, string>
  /** The previous runtime process still holds the session; the next one waits for it to exit. */
  runtimeHandoffWaiting: boolean
  apiRetry: {
    attempt: number
    maxRetries?: number
    delayMs: number
    message?: string
    phase?: 'retrying' | 'exhausted' | 'failed'
  } | null
  session: SessionInfo | null
  _providerSessionId: string | null
  sessionProvider: ChatProvider | null
  preferredProvider: ChatProvider
  cwd: string
  _worktreeRemoved: boolean
  todos: Record<string, TodoItem>
  showTodos: boolean
  _todosUserDismissed: boolean
  _nextTodoId: number
  taskProgress: Record<string, ChatCoreTaskProgressEntry>
  subagentTokens: Record<string, { input: number; output: number }>
  _streamingToolInputPreviews: Record<string, Record<string, unknown>>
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
  /**
   * What each `*_run` loop has done so far, keyed by runId. The run's tool block
   * renders these as ordinary action rows, one group per segment — the steps
   * between the start (or a resume) and the next pause; `_activeJevRunId` points
   * at the run still in flight, which is how a block that has no result yet
   * finds its own.
   */
  jevRuns: Record<string, { platform: JevRunPlatform; segments: JevRunAction[][]; outcome?: JevRunOutcome }>
  _activeJevRunId: string | null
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
  totalCostUsd: number
  contextTokens: number
  contextWindow: number | null
  codexUsageSnapshot: CodexUsageInfo | null
  codexTurnLastUsage: CodexUsageInfo | null
  composerBorderTurn: ComposerBorderReminder | null
  composerBorderArmed: ComposerBorderReminder | null
  isSleeping: boolean
  isCompacting: boolean
  /**
   * When the in-flight compaction started, so the elapsed counter survives the
   * indicator unmounting — switching sessions and back must not restart it.
   * Null whenever `isCompacting` is false.
   */
  compactingStartedAt: number | null
  isRecapping: boolean
  compactError: string | null
  _pendingCompactUserId: string
  _pendingSlashCommand: string
  slashCommandOutput: { command: string; content: string } | null
  runningSlashCommand: { command: string; startedAt: number } | null
  rateLimitInfo: {
    status: 'allowed_warning' | 'rejected'
    resetsAt?: number
    rateLimitType?: string
    utilization?: number
    errorCode?: 'credits_required'
    canUserPurchaseCredits?: boolean
    hasChargeableSavedPaymentMethod?: boolean
  } | null
  selectedModel: string
  modelUserChosen: boolean
  selectedEffort?: EffortLevel
  effortUserChosen: boolean
  /** Claude Ultracode toggle; see SessionSettingsPatch.ultracode. */
  claudeFastMode?: boolean
  ultracode: boolean
  selectedCodexModel: string
  selectedCodexReasoningEffort?: CodexReasoningEffort
  selectedCodexServiceTier: string | null
  selectedCodexPermissionPreset: CodexPermissionPreset
  selectedCodexCollaborationMode: CodexCollaborationMode
  codexModelUserChosen: boolean
  codexReasoningEffortUserChosen: boolean
  codexPlanRejectHintActive: boolean
  openCodeAgentId: string | null
  /** From the running runtime (`session_agents`); null until it reports. */
  sessionAgents: OpenCodeAgentOption[] | null
  runtimeCapabilities?: HarnessRuntimeCapabilities
  sessionSlashCommands?: SlashCommandInfo[]
  sessionModels?: ModelOption[]
  apiProviderId: string | null
  acpAgentId: string | null
  acpModels: ModelOption[]
  acpModelConfigId: string | null
  acpModelsStatus: 'idle' | 'loading' | 'ready' | 'error'
  acpModelsError: string | null
  acpModes: ModelOption[]
  acpModeConfigId: string | null
  acpModesStatus: 'idle' | 'loading' | 'ready' | 'error'
  selectedAcpModeId: string | null
  acpSlashCommands: SlashCommandInfo[]
  acpSlashCommandsStatus: 'idle' | 'loading' | 'ready' | 'error'
  /** Harness-neutral goal for this session; null when there is none. */
  sessionGoal: SessionGoal | null
  /** Timers the runtime will wake this session for. */
  sessionSchedules: SessionSchedule[]
  /**
   * Codex realtime ("voice") utterances, which are not chat messages — the desktop
   * keeps them in their own `session_realtime_timelines` row. Held here so a remote
   * viewer can render a separate spoken timeline; the desktop reads
   * its own `codex-realtime-view` store instead.
   */
  realtimeSegments: RealtimeTimelineSegment[]
  realtimeThreadMessages: ChatMessage[]
  realtimeHasTimeline: boolean
  /** Item-scoped speech still being transcribed; never persisted in snapshots. */
  realtimeLiveSegments: RealtimeTimelineSegment[]
  realtimeSessionId: string | null
}

/** Exhaustive reducer write surface. */
export type ChatCorePatch = Partial<ChatCoreSession>
