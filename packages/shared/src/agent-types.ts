import type { SlashCommandInfo } from './slash-command-types'
import { WINDOW_LAYOUT_IPC_CHANNELS } from './window-layout'
import type { HarnessRuntimeCapabilities, SessionAgentsEvent } from './harness/session-catalog'
// Unified message format used across IPC. Zero SDK imports.

import type { UsageForecast } from './subscription-usage'
import type { AskUserQuestionRequest, QuestionPreviewFormat } from './user-question-types'
export type { AskUserQuestionRequest, QuestionAnnotation, QuestionAnnotations, QuestionPreviewFormat, UserQuestion, UserQuestionOption } from './user-question-types'
import type { HarnessBrandPreference } from './harness-brand'
import type { SessionGoal } from './session-goal'
import type { NotificationSettings } from './notifications'
import type { McpAppHostOperation, McpAppHostRequest, ToolAppAttachment } from './mcp-apps'
import type { AgentProfileOptionCatalog, AgentProfileOptions } from './agent-launch-options'
import type { WidgetLayout } from './generative-ui/types'
import type { SchemaForm } from './schema-form'
import type { MediaVideoCapabilities } from './media-composer'
import type { SuperOneComposerOutcome } from './composer-api'
import type { InputRequestMeta, InputRequestOutput, InputRequestSubmission } from './input-request'
import type { ModAudioFrame, ModHostRequest, ModInstanceRef, ModPaneRoster, ModPlacedRow, ModScrollComponent } from './mod-ui'
import type { CodexRequestedTurnProvenance, CodexSubagentActivity, CodexSubagentConfiguration, CodexSubagentMetadata, CodexTurnProvenance } from './codex-metadata'
import type { BotAvatar } from './bot'
import type { NewSessionWorktreeSelection } from './session-location'

// --- Image attachments ---

export interface ImageAttachment {
  mimeType: string
  base64: string
  name: string
  /** Stable id linking an editor attachment chip node and its inline content block to this attachment. */
  id?: string
  /**
   * The full-size original when `base64` was downscaled for the agent to view. A desktop path on
   * this machine; a remote send rewrites it to the node's copy.
   */
  originalPath?: string
  note?: string
  /**
   * Set on the copy a transcript window carries: `base64` then holds a small
   * JPEG thumbnail, or nothing when that thumbnail would not fit (or the host
   * could not decode the picture). `mimeType` describes the thumbnail. The
   * original stays in the session zone; opening the picture fetches it, and
   * the desktop that staged it previews its local mirror.
   */
  preview?: boolean
}

/** Keeps an attachment's full-size original where the session's agent can read it. */
export interface StageAttachmentOriginalRequest {
  projectPath: string
  sessionId: string
  name: string
  mimeType: string
  /** The file on disk, when the image came from one; otherwise `bytes`. */
  sourcePath?: string
  bytes?: Uint8Array
}

/** A file on this machine, copied into a remote session's sync zone for its agent to read. */
export interface StageRemoteFileRequest {
  projectPath: string
  sessionId: string
  sourcePath: string
}

/** `path` is this machine's staged copy (its upload status key); `nodePath` is what the agent reads. */
export interface StagedRemoteFile {
  path: string
  nodePath: string
}

/** A remote original uploads to the node in the background; local ones are always ready. */
export type AttachmentOriginalStatus =
  | { state: 'ready' }
  | { state: 'uploading'; progress: number }
  | { state: 'failed'; retryable: boolean }

export interface ShareFileEncryption {
  version: number
  format: string
  key: string
}

// --- Content blocks ---

type RemoteToolType = 'read' | 'edit' | 'write' | 'notebook_edit' | 'file_change' | 'bash' | 'grep' | 'glob' | 'web_search' | 'web_fetch' | 'agent' | 'skill' | 'workflow'

type DiffTokenLine = [string, string | null][]

export interface TodoToolItem {
  content: string
  status: string
  taskId?: string
  subject?: string
  description?: string
  activeForm?: string
  owner?: string
  addBlockedBy?: string[]
  addBlocks?: string[]
}

interface ToolMeta {
  toolSummary?: string
  toolFilePath?: string
  toolLineDelta?: { added: number; removed: number }
  toolDiff?: string
  toolDiffTokens?: { added?: DiffTokenLine[]; removed?: DiffTokenLine[] }
  toolTodos?: TodoToolItem[]
}

/**
 * What a run of process (tools, reasoning) a transcript window has not loaded
 * adds to its turn's compact Detail header, so the header reads the same
 * folded or loaded.
 */
export interface ProcessFoldSummary {
  /** Window fragments behind the fold. */
  fragments: number
  /** Visible process segments, as the compact Detail threshold counts them. */
  segments: number
  toolCalls: number
  /** Changed files, distinct; at most `MAX_FOLD_FILES`. */
  files: string[]
  /** Changed files past `files`. */
  moreFiles?: number
  added: number
  removed: number
  /**
   * `contentKeys` of the first block behind the fold, and the ordinals the
   * blocks behind it take per kind, so a transcript boundary reads the folded
   * turn with the keys of the whole one.
   */
  contentKey: string
  keyCounts?: Record<string, number>
}

/** A folded run as a client renders it: the rest of fold `key` past `after` (`session.transcriptFold`). */
export interface ProcessFold extends ProcessFoldSummary {
  messageId: string
  key: string
  revision: string
  /** Last inner fragment already shown; absent until the first page. */
  after?: string
}

export interface TaskFileChange {
  path: string
  added: number
  removed: number
}

/**
 * A file an MCP tool returned by reference (an MCP `resource_link` content
 * block), as the harness collected it from the raw result.
 */
export interface McpResourceLink {
  uri: string
  name: string
  title?: string
  description?: string
  mimeType?: string
  size?: number
}

export interface BashEditDiffHunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  /** `' '` / `+` / `-` prefixed rows; the CLI drops empty rows. */
  lines: string[]
}

export interface BashEditDiffFile {
  filePath: string
  /** Empty when the file is binary, mode-only, or past the CLI's size cap. */
  hunks: BashEditDiffHunk[]
  created?: true
  deleted?: true
}

/**
 * Working-tree diff of one Bash call, as the Claude CLI reports it in the Bash
 * tool's `tool_use_result.bashEditDiff` (git snapshot before/after the command;
 * only inside a git repository, never for background or git state commands).
 */
export interface BashEditDiff {
  /** Files with rendered hunks (at most a handful). */
  files: BashEditDiffFile[]
  /** Changed files beyond `files` — binary, too large, or over the file cap. */
  moreFiles: number
  /** Absolute paths of every changed file known, shown or not (capped). */
  changedFiles?: string[]
  /** Part of the diff could not be computed. */
  unavailable?: true
  /** Collapsed remote view: totals computed before file hunks are deferred. */
  summary?: { files: number; added: number; removed: number; approximate: boolean }
  /** Per-file totals for the remote turn footer while hunks are deferred. */
  fileChanges?: TaskFileChange[]
  /** A git state command (checkout, stash, …): the diff was skipped on purpose. */
  skipped?: true
  shared?: true
}

interface AgentTaskData {
  runInBackground?: boolean
  taskUsage?: { totalTokens: number; toolUses: number; durationMs: number }
  taskToolHistory?: Array<{ toolName: string; description: string }>
  taskSummary?: string
  /** Latest `task_progress.description`; a Grok workflow phrases it `name: objective`. */
  taskDescription?: string
  taskResultText?: string
  /**
   * Terminal state from `task_notification`. The block is the only task fact a
   * remote surface receives — it has no `taskProgress` store — and a background
   * launch's `tool_result` lands long before the run ends, so without this the
   * phone cannot tell a running workflow from a finished one.
   */
  taskStatus?: 'completed' | 'failed' | 'stopped'
  /**
   * The subagent's own file edits, one row per successful child Edit/Write.
   * A progressive remote shell drops the children, so the turn's diff stat on
   * the phone has nothing else to read; desktop and legacy remotes still
   * derive the same rows from the children themselves.
   */
  taskFileChanges?: TaskFileChange[]
  /**
   * Persisted path to child transcript (Grok chat_history.jsonl / Claude agent-*.jsonl).
   * Survives history reload when live taskProgress is empty.
   */
  taskOutputFile?: string
  /** Provider thread the subagent runs in (a Codex child thread), for "open thread" navigation. */
  taskThreadId?: string
}

/** Live or persisted agent row on a Workflow tool_use (Grok snapshot or Claude). */
export interface WorkflowAgentRow {
  agentId?: string
  label: string
  toolCount: number
  tokens?: number
  state?: string
  phase?: string
}

export interface WorkflowPhaseRow {
  title: string
  detail?: string
  /** Live state from Grok workflow_updated: done | active | pending */
  state?: string
}

interface WorkflowData {
  workflowName?: string
  workflowDescription?: string
  workflowPhases?: WorkflowPhaseRow[]
  workflowCurrentPhase?: string
  workflowAgents?: WorkflowAgentRow[]
}

interface ToolUseBase {
  toolName: string
  toolUseId: string
  app?: ToolAppAttachment
  /** `session_suggest_task` only: the card's outcome, patched on by `suggested_task_updated`. */
  suggestedTask?: import('./suggested-task').SuggestedTaskState
  input: string
  status?: 'streaming' | 'complete'
  elapsedSeconds?: number
  startedAt?: number
  parentToolUseId?: string | null
  /**
   * Output streamed before the call finished (a running command). Durable, so
   * Stop, reconnects and snapshots keep the partial output; the matching
   * `tool_result` carries the final output and drops it.
   */
  liveOutput?: string
  /** Delta only: appended to `liveOutput` by `applyContentDelta`, never stored. */
  outputDelta?: string
  /** An MCP call that failed because its server needs the user to sign in. */
  authRequired?: boolean
}

export type ContentBlock = ContentBlockData & {
  remoteDetail?: string
  /**
   * A summarized call whose result in the shell is its collapsed header: the
   * row paints from it and loads `remoteDetail` when opened.
   */
  remoteHeader?: true
  /**
   * Where a block of a partial window row sits in the whole message
   * (`stampContentKey`). Carried on the block so it survives the JSON and IPC
   * bridges between the window and the view that splits rows at compactions.
   */
  windowKey?: { key: string; start: number; prefix: number }
}

/**
 * How a retracted SDK frame names the blocks it produced in our flat content
 * array. Tool blocks are keyed by id; text/thinking carry the frame's full
 * payload. `fromEnd` identifies a dead stream's suffix, withdrawn before its
 * replacement starts; omitted refs retain the refusal-fallback prefix semantics.
 */
export type RetractedBlockRef =
  | { type: 'tool_use'; toolUseId: string }
  | { type: 'tool_result'; toolUseId: string }
  | { type: 'text'; text: string; fromEnd?: boolean }
  | { type: 'thinking'; thinking: string; fromEnd?: boolean }

/**
 * `id` on `text` / `thinking` / `plan` names one provider item. A delta with an
 * `id` continues the block with the same type, parent and id wherever it sits in
 * the turn; without one, text and thinking merge positionally (see
 * `applyContentDelta`). `review` and `notice` are replaced whole by id.
 */
type ContentBlockData =
  | { type: 'text'; id?: string; text: string; parentToolUseId?: string | null; codeBlockTokens?: Array<{ language: string; tokens: DiffTokenLine[] | null }>; isPaste?: boolean; /** Persisted question snapshot for a standalone async-answer user bubble. */ codexAsyncQuestions?: CodexAsyncUserInputQuestion[] }
  | { type: 'thinking'; id?: string; thinking: string; parentToolUseId?: string | null; startedAt?: number; endedAt?: number }
  /**
   * Callout the desktop splits out of assistant text before it leaves for a remote
   * surface (`splitTextIntoBlocks`), so the phone renders a card instead of the raw
   * `★ … ───` marker lines. Desktop chat never stores one: it keeps the markers in
   * the text and splits at render time in `CopyableMarkdownPresenter`.
   */
  | { type: 'insight'; title: string; content: string; parentToolUseId?: string | null; codeBlockTokens?: Array<{ language: string; tokens: DiffTokenLine[] | null }> }
  | { type: 'tool_use' } & ToolUseBase & ToolMeta & AgentTaskData & WorkflowData
  | { type: RemoteToolType } & ToolUseBase & ToolMeta & AgentTaskData & WorkflowData
  | { type: 'tool_result'; toolUseId: string; app?: ToolAppAttachment; summary: string; remoteBody?: import('./transcript-window/tool-body').BodyVersion; outputPath?: string; isTimedOut?: boolean; isError?: boolean; /** Process exit code of a command; non-zero is an outcome, not a tool error. */ exitCode?: number; parentToolUseId?: string | null; outputTokens?: DiffTokenLine[]; todoToolName?: string; toolTodos?: TodoToolItem[]; bashEditDiff?: BashEditDiff; /** Title of the page an Artifact call names, from the structured result the model never sees. */ resultTitle?: string; /** Files an MCP tool returned by reference. */ resourceLinks?: McpResourceLink[]; /** Images a background run this call woke saved after the call returned (an Antigravity SendMessage resuming an image subagent). Display-only: the model never read them, so they stay out of `summary`. */ savedImagePaths?: string[]; /** A plugin (a Claude mod's `session.append` hook) changed the result the model read; `summary` is the changed text. */ rewrittenByPlugin?: true }
  | { type: 'bash_result'; toolUseId: string; summary: string; isError?: boolean; isTimedOut?: boolean; exitCode?: number; parentToolUseId?: string | null; outputTokens?: DiffTokenLine[]; bashEditDiff?: BashEditDiff }
  | { type: 'todo_result'; toolUseId: string; summary: string; parentToolUseId?: string | null; todoToolName?: string; toolTodos?: TodoToolItem[] }
  /** A proposed plan the agent wrote in plan mode; approval is the harness's own decision flow. */
  | { type: 'plan'; id: string; text: string; parentToolUseId?: string | null }
  /** Review mode entered or exited; `text` is the review target or the findings. */
  | { type: 'review'; id: string; phase: 'entered' | 'exited'; text: string; parentToolUseId?: string | null }
  /** A non-terminal turn notice: an error the turn continued past, or a compaction marker. */
  | { type: 'notice'; id: string; level: 'error' | 'info'; /** `omitted`: a transcript window left out a block too large for it. `fold`: process it has not loaded. */ kind?: 'compaction' | 'omitted' | 'fold'; text: string; parentToolUseId?: string | null; fold?: ProcessFold; toolBody?: import('./transcript-window/tool-body').ToolBodyRef; /** An `omitted` tool body the client is still loading. */ loading?: boolean }
  | { type: 'image'; name: string; id?: string }
  | { type: 'document'; name: string; id?: string }

// --- Session info (from system init) ---

/** Why Claude fast mode is unavailable (SDK `fast_mode_disabled_reason`). */
export type FastModeDisabledReason =
  | 'free'
  | 'preference'
  | 'extra_usage_disabled'
  | 'network_error'
  | 'unknown'
  | 'not_first_party'
  | 'disabled_by_env'
  | 'model_not_allowed'
  | 'sdk_opt_in_required'
  | 'pending'

export interface SessionInfo {
  sessionId: string
  model: string
  tools: string[]
  mcpServers: { name: string; status: string }[]
  permissionMode: PermissionMode
  slashCommands: string[]
  /**
   * Subset of `slashCommands` whose UX is bound to a local terminal
   * (`/exit`, `/statusline`, …). Host menus should hide these; the engine
   * still knows the commands. Absent when the CLI omitted the tag.
   */
  terminalSlashCommands?: string[]
  skills: string[]
  claudeCodeVersion: string
  cwd: string
  agents?: string[]
  apiKeySource?: string
  betas?: string[]
  outputStyle?: string
  availableOutputStyles?: string[]
  plugins?: { name: string; path: string }[]
  /**
   * Effort the session will send on its next request — after env overrides,
   * org caps and model-support downgrades. `null` means no effort parameter is
   * sent at all; absent on CLIs/harnesses that do not publish it. This is what
   * is *applied*, not what SuperOne asked for.
   */
  appliedEffort?: EffortLevel | null
  fastModeState?: 'off' | 'cooldown' | 'on'
  /** Present when fast mode is not active; mirrors SDK system/init + result. */
  fastModeDisabledReason?: FastModeDisabledReason
}

export interface ClaudePreferences {
  outputStyle: string
}

// --- Usage / cost tracking ---

/** How long the provider keeps a written prompt-cache entry. */
export type PromptCacheTtl = '5m' | '1h'

export interface UsageInfo {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  /** TTL of the cache this turn wrote; absent when it wrote none or the harness does not say. */
  cacheTtl?: PromptCacheTtl
}

export interface ModelUsageInfo {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  costUSD: number
  webSearchRequests?: number
  contextWindow?: number
  maxOutputTokens?: number
  /** Canonical model id used for pricing (may differ from the map key). */
  canonicalModel?: string
  /** API provider that served this model (e.g. firstParty, bedrock, vertex). */
  provider?: string
}

export const CODEX_REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] as const
export type CodexReasoningEffort = (typeof CODEX_REASONING_EFFORTS)[number]

export function readCodexReasoningEffort(value: unknown): CodexReasoningEffort | undefined {
  return CODEX_REASONING_EFFORTS.find((effort) => effort === value)
}
export type CodexCollaborationMode = 'default' | 'plan'

export interface ReasoningEffortOption {
  value: CodexReasoningEffort
  description: string
}

// --- Codex turn items (for Codex-native UI) ---

export type CodexCommandExecutionStatus = 'in_progress' | 'completed' | 'failed'
export type CodexPatchApplyStatus = 'completed' | 'failed'
export type CodexMcpToolCallStatus = 'in_progress' | 'completed' | 'failed'
export type CodexPatchChangeKind = 'add' | 'delete' | 'update'

export interface CodexUsageInfo {
  totalInputTokens: number
  totalCachedInputTokens: number
  totalCacheWriteInputTokens?: number
  totalOutputTokens: number
  lastInputTokens: number
  lastCachedInputTokens: number
  lastCacheWriteInputTokens?: number
  lastOutputTokens: number
  reasoningOutputTokens: number
  contextWindow: number
}

export interface CodexAgentMessageItem {
  id: string
  type: 'agent_message'
  text: string
  /** Background delivery does not terminate or replace the inline final response. */
  delivery?: 'async'
  /** Structured, non-blocking questions carried by async agent messages. */
  questions?: CodexAsyncUserInputQuestion[]
}

export interface CodexAsyncUserInputQuestion {
  title: string
  /** Suggested answers in display order; null means free text only. */
  options: string[] | null
}

export interface CodexReasoningItem {
  id: string
  type: 'reasoning'
  remoteDetail?: string
  text: string
  startedAt?: number
  endedAt?: number
}

export interface CodexPlanItem {
  id: string
  type: 'plan'
  text: string
}

export interface CodexCommandAction {
  type: string
  command?: string
  name?: string
  path?: string
  query?: string
}

export interface CodexCommandExecutionItem {
  remoteDetail?: string
  id: string
  type: 'command_execution'
  command: string
  /** Execution directory supplied by Codex; relative read operands resolve here. */
  cwd?: string
  aggregatedOutput: string
  exitCode?: number
  status: CodexCommandExecutionStatus
  commandActions?: CodexCommandAction[]
}

export interface CodexFileUpdateChange {
  path: string
  kind: CodexPatchChangeKind
  diff?: string
  /** This file's share of the remote header delta; the diff itself stays behind `remoteDetail`. */
  toolLineDelta?: { added: number; removed: number }
}

export interface CodexFileChangeItem {
  remoteDetail?: string
  /** Collapsed remote header; the patch bodies stay behind `remoteDetail`. */
  toolLineDelta?: { added: number; removed: number }
  id: string
  type: 'file_change'
  changes: CodexFileUpdateChange[]
  status: CodexPatchApplyStatus
}

export interface CodexMcpToolCallItem {
  remoteDetail?: string
  id: string
  type: 'mcp_tool_call'
  server: string
  tool: string
  arguments: unknown
  app?: ToolAppAttachment
  /** `session_suggest_task` only: the card's outcome, patched on by `suggested_task_updated`. */
  suggestedTask?: import('./suggested-task').SuggestedTaskState
  mcpAppUi?: { resourceUri: string; preferredModelDisplayMode?: string }
  appContext?: Record<string, unknown> | null
  result?: { content: unknown[]; structuredContent: unknown; meta?: Record<string, unknown>; isError?: boolean }
  error?: { message: string }
  /** True when the tool result carried `_meta["mcp/www_authenticate"]` (auth-rejected, not user-deny). */
  authRequired?: boolean
  status: CodexMcpToolCallStatus
}

export interface CodexWebSearchItem {
  id: string
  type: 'web_search'
  query: string
  status: CodexMcpToolCallStatus
}

export interface CodexTodoListItem {
  id: string
  type: 'todo_list'
  items: Array<{ text: string; completed: boolean }>
}

export interface CodexErrorItem {
  id: string
  type: 'error'
  message: string
}

export interface CodexReviewItem {
  id: string
  type: 'review'
  phase: 'entered' | 'exited'
  text: string
}

export interface CodexCompactionItem {
  id: string
  type: 'compaction'
}

export interface ImageGenerationItem {
  id: string
  type: 'image_generation'
  status: 'in_progress' | 'completed' | 'failed' | string
  revisedPrompt?: string
  /** Full-resolution original path (viewer / download / drag). */
  savedPath?: string
  /**
   * Downscaled preview path for gallery thumbs.
   * Falls back to `savedPath` when absent (older tool results / small images).
   */
  previewPath?: string
  note?: string
  referenceImagePaths?: string[]
  generationMs?: number
  params?: { key: string; value: string }[]
  warnings?: string[]
  failure?: {
    type: 'usageLimitExceeded'
    limitId: string
    resetsAt: number | null
  }
}

/**
 * What a fullscreen viewer's info panel shows about a generated image — everything an
 * `ImageGenerationItem` knows beyond the bytes. Both a Codex-native ImageGen and a
 * `media_generate_image` result land in this shape, so one panel covers both.
 */
export type ImageGenerationInfo = Pick<
  ImageGenerationItem,
  'revisedPrompt' | 'generationMs' | 'params' | 'referenceImagePaths' | 'warnings'
>

/**
 * A video produced by `media_generate_video`. Unlike an image it is rendered from disk rather than
 * inlined, and it stays `in_progress` across two tool calls — the submit and the status poll — so
 * the placeholder card is visible for the minutes the render takes.
 */
export interface VideoGenerationItem {
  id: string
  type: 'video_generation'
  status: 'in_progress' | 'completed' | 'failed' | string
  prompt?: string
  note?: string
  savedPath?: string
  frameImagePaths?: string[]
  params?: { key: string; value: string }[]
  warnings?: string[]
}

export interface AudioGenerationItem {
  id: string
  type: 'audio_generation'
  status: 'in_progress' | 'completed' | 'failed' | string
  savedPath?: string
  prompt?: string
  note?: string
  params?: { key: string; value: string }[]
  warnings?: string[]
}

export interface CodexPlanApprovalState {
  status: 'approved' | 'rejected'
  feedback?: string
}

export type CodexCollabTool = 'spawnAgent' | 'sendInput' | 'wait' | 'closeAgent' | 'resumeAgent'
export type CodexCollabAgentStatus = 'pendingInit' | 'running' | 'completed' | 'errored' | 'shutdown' | 'notFound'

export interface CodexCollabAgentState {
  status: CodexCollabAgentStatus
  nickname?: string
  role?: string
  message?: string
  forkedFromId?: string
  tokens?: { input: number; output: number }
  requestedConfiguration?: CodexSubagentConfiguration
  turns?: Record<string, CodexTurnProvenance>
}

export interface CodexCollabToolCallItem {
  remoteDetail?: string
  id: string
  type: 'collab_tool_call'
  tool: CodexCollabTool
  status: 'in_progress' | 'completed' | 'failed'
  senderThreadId?: string
  receiverThreadIds: string[]
  prompt?: string
  agentsStates: Record<string, CodexCollabAgentState>
  childItems?: Record<string, CodexThreadItem[]>
}

export type CodexThreadItem =
  | CodexAgentMessageItem
  | CodexReasoningItem
  | CodexPlanItem
  | CodexCommandExecutionItem
  | CodexFileChangeItem
  | CodexMcpToolCallItem
  | CodexWebSearchItem
  | CodexTodoListItem
  | CodexErrorItem
  | CodexReviewItem
  | CodexCompactionItem
  | CodexCollabToolCallItem
  | ImageGenerationItem
  | VideoGenerationItem

export interface CodexMcpServerStartup {
  name: string
  status: 'starting' | 'ready' | 'failed' | 'cancelled'
  failureReason?: 'reauthenticationRequired'
}

export interface CodexTurnInfo {
  /** Final assistant text derived from the last agent_message item. */
  finalResponse?: string
  durationMs?: number
  threadId: string | null
  turnId?: string
  rootTurnId?: string | null
  requestedProvenance?: CodexRequestedTurnProvenance
  subagents?: Record<string, CodexSubagentMetadata>
  usage: CodexUsageInfo | null
  /** Full turn usage summed across every model response and child thread. */
  turnUsage?: UsageInfo
  items: CodexThreadItem[]
  planApproval?: CodexPlanApprovalState
  model?: string
  mcpStartup?: CodexMcpServerStartup[]
}

export interface PermissionDenialInfo {
  toolName: string
  toolUseId: string
  toolInput: Record<string, unknown>
}

/** How a user-role transcript bubble entered the session (omitted = human composer). */
export type ChatMessageSource = 'user' | 'collaboration' | 'task-notification' | 'doubao-voice' | 'gemini-voice' | 'automation'

export type {
  WebhookMethod,
  WebhookTargetConcurrency,
  WebhookSessionConcurrency,
  WebhookSessionBinding,
  WebhookVerifierPreset,
  WebhookVerifierConfig,
  WebhookTarget,
  WebhookSource,
  Webhook,
  CreateWebhookRequest,
  UpdateWebhookRequest,
  WebhookDeliveryTargetResult,
  WebhookDeliveryStatus,
  WebhookDeliveryRequest,
  WebhookDeliveryResponse,
  WebhookDeliveryRecord,
  WebhookDeliveriesPage,
  WebhookDetail,
  WebhookUrlStatus,
  WebhookTestRequest,
  WebhookTestResult,
  WebhookConfirmOperation,
  WebhookConfirmTargetView,
  WebhookConfirmItem,
  WebhookConfirmPayload,
} from './webhook-types'
export {
  WEBHOOK_VERIFIER_PRESETS,
  WEBHOOK_VERIFIER_PRESET_SECRET_DEFAULTS,
  getVerifierPresetScript,
} from './webhook-verifier-presets'

export interface AutomationTriggerMessageMeta {
  automationId: string
  automationName: string
}

export interface WebhookTriggerMessageMeta {
  automationId?: string
  automationName?: string
  webhookId?: string
  webhookName?: string
  sessionKey?: string
  deliveryId: string
  receivedAt: string
  summary?: string
  payload?: unknown
}

export interface CollaborationMessageMeta {
  /** initial_task = parent-approved launch task; mailbox = session_send content shown in UI. */
  kind: 'initial_task' | 'mailbox'
  fromSessionId?: string
  /**
   * Parent title captured when the launch task was delivered. Stored with the
   * message so the phone can label the bubble without a session lookup.
   */
  fromSessionTitle?: string
  /** Project the launching session lives in, so the title can open it across projects. */
  fromProjectPath?: string
  /** Environment of a launching session on another machine; absent = the message's own host. */
  fromEnvironmentId?: string
  /** A bot launched this work session; its chip replaces the session chip. */
  fromBot?: { id: string; name: string; emoji?: string; avatar?: BotAvatar }
  /** inbound = received from peer; outbound = this session sent it. */
  direction?: 'inbound' | 'outbound'
  messageId?: string
}

/**
 * Structured turn failure. Harness-neutral: every backend that emits
 * `message_error` fills at least `raw`, and Claude additionally supplies the
 * typed SDK fields below. Drives the footer error badge and its popover.
 */
export interface AgentErrorInfo {
  /** SDK `SDKAssistantMessageError` code — `authentication_failed`, `overloaded`, … */
  code?: string
  /** HTTP status behind the failure (SDK `api_error_status`). */
  httpStatus?: number
  /** SDK `terminal_reason` — why the turn stopped (`api_error`, `prompt_too_long`, …). */
  terminalReason?: string
  /** SDK result `subtype` — `error_during_execution`, `error_max_turns`, … */
  subtype?: string
  /** Provider startup refusal; an open string so newer runtime reasons survive. */
  startupFailureReason?: string
  /** Model in play when the turn failed. */
  model?: string
  /** Upstream request id, when the SDK surfaced one. */
  requestId?: string
  /**
   * Retries burned before the turn gave up. `attempts` is the only field every
   * harness can fill; Claude additionally reports the backoff ladder and the
   * configured ceiling, Codex reports neither.
   */
  retries?: { attempts: number; delaysMs?: number[]; max?: number }
  /**
   * Unix **seconds** at which the exhausted quota window recovers. Only Claude
   * reports one (SDK `rate_limit_event.resetsAt`); it is copied onto the failure
   * so the "resume when quota returns" banner survives a reload — the live
   * `rate_limit` event is in-memory only, but message metadata is persisted.
   */
  resetsAt?: number
  /** Raw upstream text. Always present — the display fallback when nothing maps. */
  raw: string
}

/**
 * A session stalled by a provider rate limit, and whether the user armed it to
 * resume by itself once the quota window recovers.
 *
 * The row exists from the moment the turn fails (`armed: false` — banner shown,
 * nothing scheduled) and is dropped when the session takes a new turn, the user
 * dismisses it, or the queued resume is delivered.
 */
/**
 * What put the row there.
 *
 * The distinction is not cosmetic: a `rate_limit` row only describes the stall
 * it was born from, so any turn that gets anywhere retires it. A `manual` row is
 * a promise the user made to themselves and survives everything but its own
 * delivery.
 */
export type ScheduledSendSource = 'rate_limit' | 'manual'

/**
 * One row of a project's session list, in its host's own list shape: a
 * desktop's `sessionList.page` row or a node's `session.list` row. Clients
 * normalize it as they normalize a page.
 */
export type SessionListChangeRow = { sessionId: string } & Record<string, unknown>

/** A message queued to be sent to a session at a wall-clock time. */
export interface ScheduledSend {
  /** Desktop-owned schedule for a remote session, retained for cancellation after an upgrade. */
  cancelOnly?: true
  sessionId: string
  /** Epoch ms the queued message is due. */
  sendAt: number
  /** Message to send. Null/empty → the harness-neutral default (`SCHEDULED_SEND_DEFAULT_MESSAGE`). */
  message: string | null
  /** User opted in — the scheduler will send `message` at `sendAt`. */
  armed: boolean
  source: ScheduledSendSource
}

/**
 * Partial write against a session's scheduled send. Omitted fields are left
 * alone, so the composer can flip `armed` without restating the time and can
 * re-time a queued message without restating its text.
 */
export interface ScheduledSendPatch {
  sendAt?: number
  message?: string | null
  /**
   * The composer's attachments, sent with `message`. Write-only: delivery reads
   * them in main, and the row broadcast to every renderer stays free of image bytes.
   */
  attachments?: ImageAttachment[] | null
  armed?: boolean
  source?: ScheduledSendSource
}

/**
 * Enough to persist a session nobody has sent in yet.
 *
 * Arming a schedule from a fresh composer is the case the feature exists for,
 * and it is also the one case where the session has no database row: rows are
 * written by the first send. The schedule needs one to hang off, and delivery
 * needs one to resume from — hours later, quite possibly in another app run.
 *
 * A remote-node project (`remote:<connectionId>:<path>`) never gets a local
 * row: the composer creates the node session before arming, and delivery goes
 * to the node through `remoteTurn`.
 */
export interface ScheduledSendSessionInit {
  projectPath: string
  harnessId: HarnessId
  /** Set when the pane is pointed at a worktree rather than the project root. */
  worktreePath?: string | null
  /** Remote-node sessions only — the turn options the composer would send now. */
  remoteTurn?: ScheduledSendRemoteTurn
}

/**
 * Per-turn options of a remote-node send.
 *
 * The node keeps only its own session defaults; the composer's model, effort
 * and the rest travel with every send. A send the desktop makes on the user's
 * behalf hours later has to carry the same ones, so they are captured with the
 * schedule rather than guessed at delivery.
 */
export interface ScheduledSendRemoteTurn {
  providerId: string
  /** Host-absolute worktree cwd; null leaves the node session's cwd alone. */
  cwdHostPath?: string | null
  model?: string
  effort?: string
  permissionMode?: string
  additionalDirectories?: string[]
  enabledSkills?: string[]
  disabledSkills?: string[]
  apiProviderId?: string
  turnKind?: 'run'
  collaborationMode?: string
  /** Claude Ultracode toggle (`SessionSettingsPatch.ultracode`). */
  ultracode?: boolean
  /** Claude Fast Mode; session scoped. */
  claudeFastMode?: boolean
}

/**
 * Sent when the user scheduled a send without typing anything. Deliberately
 * language-neutral: the agent answers in the conversation's own language, and a
 * localized nudge here would fight the transcript.
 */
export const SCHEDULED_SEND_DEFAULT_MESSAGE = 'Continue'

export interface ModelChangeMeta {
  fromModel: string
  toModel: string
}

export interface MessageMetadata {
  /** Exact content position of a compaction or accepted async answer. */
  transcriptBoundary?: import('./transcript-boundary').TranscriptBoundary
  /**
   * Set only on a message a transcript window holds in part: how many of its
   * fragments lie outside. Such a message is not the stored one; copy and export
   * fetch the whole message.
   */
  window?: { omittedBefore: number; omittedAfter: number }
  model?: string
  /** Harness-native agent used for the turn (for example an OpenCode primary agent). */
  agent?: string
  costUsd?: number
  durationMs?: number
  durationApiMs?: number
  /**
   * ISO time the turn reached a terminal state (complete, interrupted or error).
   * Stamped once by the host, so live clients and the persisted row agree.
   */
  completedAt?: string
  numTurns?: number
  usage?: UsageInfo
  modelUsage?: Record<string, ModelUsageInfo>
  stopReason?: string | null
  terminalReason?: string
  /**
   * Queued user sends still pending when this result was produced (SDK
   * `queued_turn_count`, 0.3.243+). Non-zero means another turn and another
   * result still follow, so the turn has not actually settled. Absent on
   * harnesses and SDK builds that do not report it.
   */
  queuedTurnCount?: number
  consumedTokens?: { input: number; output: number }
  codex?: CodexTurnInfo
  /** Ordering and origin of an entry in a Codex realtime conversation timeline. */
  codexTimeline?: CodexTimelineMetadata
  resultText?: string
  permissionDenials?: PermissionDenialInfo[]
  fastModeState?: 'off' | 'cooldown' | 'on'
  /** Why fast mode is off for this result (SDK `fast_mode_disabled_reason`). */
  fastModeDisabledReason?: FastModeDisabledReason
  errorSubtype?: string
  structuredOutput?: unknown
  isError?: boolean
  apiErrorStatus?: number | null
  /** Structured failure detail behind the footer error badge. */
  errorInfo?: AgentErrorInfo
  /** SDK assistant message UUID of this turn — anchor for forking at this message. */
  forkAnchorId?: string
  /**
   * Transcript provenance. Omitted / `'user'` = human composer.
   * `'collaboration'` = multi-agent collab (task or mailbox).
   * `'task-notification'` = synthetic host wake (not human).
   * `'doubao-voice'` and `'gemini-voice'` = a voice-session delegation. The bubble is the `<realtime_delegation>` envelope.
   */
  source?: ChatMessageSource
  /** A host wake carrying text the user wrote; any other host wake is hidden (see `isModelOnlyHostWake`). */
  userAuthored?: boolean
  collaboration?: CollaborationMessageMeta
  automationTrigger?: AutomationTriggerMessageMeta
  webhookTrigger?: WebhookTriggerMessageMeta
  /**
   * Grok `last_turn_summary` — one-line dashboard fragment for this assistant turn.
   * Rendered above the turn footer (not as a standalone system marker).
   */
  turnSummary?: string
  /**
   * Automatic model swap (SDK `model_fallback` / `model_refusal_fallback`, and
   * the ACP equivalent). Present only on the synthetic transcript row minted
   * for it (see `buildModelFallbackMessage`).
   */
  modelFallback?: ModelFallbackMeta
  modelChange?: ModelChangeMeta
  /**
   * A line an installed plugin wrote for the user, or a plugin that failed to
   * load. Present only on the synthetic transcript row minted for a
   * `plugin_notice` log (see `buildPluginNoticeMessage`); never sent to the model.
   */
  pluginNotice?: PluginNoticeMeta
  /** A row the host wrote into a bot's thread (what it learned, a run's result, …); never sent to the model. */
  botNotice?: import('./bot').BotNoticeMeta
  botHome?: {
    entryId: string
    liveReveal?: boolean
    sourceEnvironmentId?: string
    sourceSessionId?: string
  }
  /** A provider's plaintext notice, independent of the model's turn lifecycle. */
  systemNotice?: SystemNoticeMeta
  /**
   * A user message the host never took: the bubble stays in the transcript with
   * a failure row until it is resent or pulled back into the composer. Local to
   * the sender — the host has no copy of a message it rejected.
   */
  sendFailure?: SendFailure
}

export interface PluginNoticeMeta {
  /** The plugin's name as the harness reports it. */
  plugin: string
  /** `error`: the plugin, or one of its components, failed to load. */
  level?: 'error'
}

export interface SystemNoticeMeta {
  kind?: 'storage'
  source: string
  level: 'info' | 'notice' | 'suggestion' | 'warning'
  code?: string
  details?: Record<string, unknown>
}

export interface SendFailure {
  /** Raw failure text; the row renders a friendlier line for transport errors. */
  error: string
}

/**
 * Structured payload behind the "switched model" transcript row.
 *
 * `trigger` is an open string: the CLI ships new reasons on the wire ahead of
 * any schema, so the renderer maps known ones to prose and falls through to the
 * raw value for the rest.
 */
export interface ModelFallbackMeta {
  trigger: string
  fromModel?: string
  toModel?: string
  /**
   * `'declined'` = the model refused and nothing took over (SDK
   * `model_refusal_no_fallback`), so nothing was swapped. Absent = `'swapped'`.
   */
  outcome?: 'swapped' | 'declined'
  /**
   * `'local'` = only a subagent / side-question / background fork fell back and
   * the session model is unchanged; `'session'` = the main thread swapped.
   * Absent on older CLIs — treat as `'session'`.
   */
  scope?: 'session' | 'local'
  /** Refusal category (`'cyber'`, `'bio'`, …). Open string: new ones ship ahead of any schema. */
  refusalCategory?: string | null
}

// --- Todo items (derived from TaskCreate/TaskUpdate tool calls) ---

export interface TodoItem {
  id: string
  subject: string
  description: string
  status: 'pending' | 'in_progress' | 'completed' | 'skipped' | 'failed'
  activeForm?: string
  owner?: string
  blockedBy?: string[]
  blocks?: string[]
}

// --- Chat message ---

export interface ChatMessageContext {
  appId: string
  appName: string
  summary: string
  content: string
  color?: string
  thumbnail?: string
}

export interface ChatMessageReplyComment {
  quote: string
  text: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  status: 'streaming' | 'complete' | 'interrupted' | 'error'
  content: ContentBlock[]
  attachments?: ImageAttachment[]
  contexts?: ChatMessageContext[]
  userSelections?: string[]
  replyComments?: ChatMessageReplyComment[]
  replyToEntryId?: string
  quoteText?: string
  createdAt: string
  providerId: string
  metadata?: MessageMetadata
  checkpointId?: string
  resumePointId?: string
  rewound?: 'code' | 'conversation' | 'code_and_chat'
  _lastAppliedSeq?: number
  _lastAppliedEpoch?: number
}

// --- Video generation confirmation (MCP elicitation) ---

export interface VideoGenParams {
  prompt: string
  provider: string
  model: string
  aspectRatio: string
  resolution: string
  duration: number
  fps?: number
  seed?: number
  generateAudio: boolean
  watermark: boolean
  cameraFixed: boolean
}

export interface VideoGenReferenceImage {
  path: string
  dataUri: string
  role: 'first_frame' | 'last_frame' | 'reference'
}

export interface VideoGenProviderOption {
  id: string
  label: string
  /** `capabilities` drives which controls the desktop confirmation shows for that model. */
  models: { id: string; label: string; capabilities?: MediaVideoCapabilities }[]
  aspectRatios: string[]
  resolutions: string[]
}

/** Main-process-side reference image descriptor — path only, no bytes (renderer loads dataUri via IPC). */
export interface VideoGenReferenceImageRef {
  path: string
  role: 'first_frame' | 'last_frame' | 'reference'
}

export interface VideoGenConfirmPayload {
  params: VideoGenParams
  providers: VideoGenProviderOption[]
  referenceImages: VideoGenReferenceImageRef[]
}

/**
 * formAnswers key carrying the user-edited VideoGenParams back from a video_gen_confirm
 * response: `formAnswers[VIDEO_GEN_PARAMS_FIELD] = JSON.stringify(editedParams)`. The
 * request direction needs no such channel — the payload rides on the permission_request
 * event's `videoGenConfirm` field directly.
 */
export const VIDEO_GEN_PARAMS_FIELD = 'paramsJson'

// --- App settings (config) apply confirmation ---

export type ConfigScalarFieldType = 'boolean' | 'enum' | 'number' | 'string'

/**
 * Structured field types. Each names a domain concept the settings UI already has a real editor for
 * (env table, model-mapping slots, enabled-model list, format/capability checkboxes) so the confirm
 * dialog can render that same editor instead of a JSON textarea. Values are plain JSON objects, not
 * strings — `json` remains the untyped escape hatch and is the only one edited as raw text.
 */
export type ConfigStructuredFieldType = 'json' | 'env' | 'model-mapping' | 'models' | 'capabilities'

export type ConfigFieldType = ConfigScalarFieldType | ConfigStructuredFieldType

/** Where a structured field lives, so the renderer can resolve the real Platform/Plan to edit against. */
export interface ConfigFieldContext {
  platformId?: string
  planId?: string
  endpointId?: string
  credentialId?: string
}

export interface ConfigConfirmField {
  key: string
  domain: string
  label: string
  type: ConfigFieldType
  enumValues?: string[]
  min?: number
  max?: number
  /** True when the field can be reset to its default (empty) value. */
  clearable?: boolean
  /** Carries a credential. Rendered masked, the same way the settings form renders an API key input. */
  secret?: boolean
  note?: string
  context?: ConfigFieldContext
  currentValue: unknown
  proposedValue: unknown
}

export interface ConfigConfirmResourceOp {
  resource: string
  operation: 'create' | 'update' | 'delete'
  recordId?: string
  /** Record identity, shown for delete (and as a heading for create/update). */
  title: string
  subtitle?: string
  /** Shared context for the whole proposal (e.g. the platform/plan a credential override targets). */
  context?: ConfigFieldContext
  /** The record's editable fields for create/update; empty for delete. */
  fields: ConfigConfirmField[]
}

export interface ConfigConfirmPayload {
  /** Scalar AppSettings field changes. */
  fields?: ConfigConfirmField[]
  /** A resource create/update/delete proposal. */
  resource?: ConfigConfirmResourceOp
}

/**
 * The renderer packs the user's final (possibly edited) config values into
 * `content[CONFIG_APPLY_FIELD] = JSON.stringify({ [key]: value })` when accepting a
 * `config_confirm` request, mirroring the video-gen confirm flow's response shape.
 */
export const CONFIG_APPLY_FIELD = 'configJson'
export const SESSION_AGENT_LAUNCHES_FIELD = 'sessionAgentLaunchesJson'

export interface SessionAgentProfile {
  id: string
  name: string
  harnessId: HarnessId
  /** Built-in Profile: effective configuration is resolved from current user defaults on every launch. */
  followsDefaults?: boolean
  /**
   * ACP protocol agent id (e.g. `grok-build`). Only set when harnessId is `acp`.
   * UI brand key is derived as `acp-<short>` (e.g. `acp-grok`).
   */
  acpAgentId?: string
  /** Stable UI brand identity, e.g. `claude` / `codex` / `acp-grok` / `acp`. */
  brandKey?: string
  description?: string
  /** Effective defaults inherited when a launch omits the corresponding fields. */
  defaultConfig: SessionAgentLaunchConfig
  models: Array<{
    id: string
    name: string
    description?: string
    supportsFastMode?: boolean
    /** Codex service tiers advertised for this model (for example Fast/priority). */
    serviceTiers?: Array<{ id: string; name: string; description: string }>
    /**
     * Per-model effort. A phone has no live harness catalog, so a suggested-task
     * launch reads these instead of the union in `efforts`.
     */
    supportedEffortLevels?: readonly string[]
    supportedReasoningEfforts?: ReadonlyArray<{ value: string; description?: string }>
  }>
  efforts: string[]
  /**
   * Third-party AI keys usable for this harness. `name` is the platform label
   * shown elsewhere in the app; `keyName` is the user-defined credential entry
   * name (secondary), and `brand` drives the provider glyph. `modelEnv` is the
   * Claude slot mapping the key runs under, when it remaps the catalog.
   */
  apiProviders: Array<{ id: string; name: string; brand?: string; keyName?: string; modelEnv?: ProviderModelEnv }>
}

/**
 * One `@codex` / `@grok` row in the composer popup — a launchable agent the
 * user can name directly instead of describing to the model.
 *
 * `providerId` is what `session_collab_request({ agentId })` takes, so a
 * mention never encodes model/effort/permission: those live behind the
 * provider row and stay editable after the message is sent.
 */
export interface AgentMentionTarget {
  /** Encoded ref stored in the message tag — see `@superone/shared/agent-mention-tags`. */
  ref: string
  /** `session_providers.id`, passed verbatim as `session_collab_request.agentId`. */
  providerId: string
  harnessId: HarnessId
  /** ACP protocol agent id (e.g. `grok-build`); only set when harnessId is `acp`. */
  acpAgentId?: string
  /** The keyword typed after `@` (unique across the list). */
  slug: string
  /** Extra match keywords; never displayed. */
  aliases: string[]
  displayName: string
  /** Stable UI brand identity, e.g. `claude` / `codex` / `acp-grok`. */
  brandKey: string
  /** False once user-defined run configurations exist. */
  isBase: boolean
}

export interface SessionAgentWorktreeConfig {
  enabled: boolean
  baseBranch: string
  mode: WorktreeMode
  branchName?: string
  carryLocalChanges?: boolean
  existing?: boolean
  existingHead?: string
  worktreePath?: string
}

export interface SessionAgentLaunchConfig {
  model?: string
  effort?: string
  /** Codex only: run the child session on the model's advertised Fast service tier. */
  fastMode?: boolean
  /**
   * Explicit Codex tier from a launch UI (`priority`, `ultrafast`, …).
   * A nonempty string wins over {@link fastMode}. Null is not a pinned Standard:
   * it does not override a later Fast bolt. Absent defers to {@link fastMode}.
   */
  serviceTier?: string | null
  /** Claude Fast Mode. */
  claudeFastMode?: boolean
  /** Host-resolved tier persisted with approved collaboration grants. Not agent-editable. */
  codexServiceTier?: string | null
  /** Host-resolved native Codex default, including read-only which has no shared permission mode. */
  codexPermissionPreset?: CodexPermissionPreset
  apiProviderId?: string | null
  permissionMode?: PermissionMode
  sandboxMode?: SandboxMode
  cwd?: string
  worktree?: SessionAgentWorktreeConfig
  harnessConfig?: Record<string, unknown>
  /**
   * The harness's own settings the launch starts with, from its agent profile
   * (Codex Fast travels as {@link fastMode}). Not agent- or user-editable.
   */
  options?: Omit<AgentProfileOptions, 'fastMode'>
  title?: string
  name?: string
  role?: string
  /** Host-resolved target when the child runs on another machine. Not agent- or user-editable. */
  remote?: SessionAgentRemoteLaunch
  /**
   * Host-resolved checkout of a launch a parent on another machine approved on
   * this host: the child runs here, in a fresh worktree of that parent's
   * `origin`. Its `cwd` and `branch` are recorded before the session exists.
   * Not agent- or user-editable.
   */
  desktopCheckout?: SessionAgentRemoteLaunch
  /** Host-resolved machine of a link peer on another machine. Not agent- or user-editable. */
  remotePeer?: SessionAgentRemotePeer
  /**
   * Host-resolved machine of a parent session that runs on another machine
   * and keeps its mailbox here. Not agent- or user-editable.
   */
  remoteParent?: SessionAgentRemoteParent
}

/** A parent session on another machine whose mailbox this host keeps. */
export interface SessionAgentRemoteParent {
  environmentId: string
  /** Name of the parent's machine. */
  label: string
  /** The parent's project directory on that machine. */
  projectPath?: string
  title?: string | null
}

/** Where a link peer on another machine lives; its mailbox stays with the initiator. */
export interface SessionAgentRemotePeer {
  environmentId: string
  /** Name of the peer's machine. */
  label: string
  /** The peer's project directory on that machine. */
  projectPath?: string
}

/** How a launch runs: the part of its config the user may retune before it starts. */
export type SessionAgentLaunchSettings = Pick<
  SessionAgentLaunchConfig,
  'model' | 'effort' | 'fastMode' | 'serviceTier' | 'claudeFastMode' | 'apiProviderId' | 'permissionMode' | 'sandboxMode'
>

/**
 * Where a spawn child or handoff launched on another machine runs. The host resolves it
 * at request time so the confirm card shows the machine, whether it clones,
 * and what the child will not see.
 */
export interface SessionAgentRemoteLaunch {
  environmentId: string
  /** Name of the target machine. */
  label: string
  /** Normalized origin of the parent's repository (`host/owner/repo`). */
  repository: string
  /** Origin URL as the parent's checkout has it; what a clone uses. */
  cloneUrl: string
  /** The target's project for that repository; absent when it will be cloned. */
  projectId?: string
  projectPath?: string
  /** Set when the target has no checkout: the directory it clones into. */
  cloneInto?: string
  /** Ref the child's new worktree branch starts from on the target. */
  baseRef: string
  /** Commits of the parent's branch not on its remote; the child cannot see them. */
  unpushedCommits: number
  /** Uncommitted files in the parent's checkout; the child cannot see them. */
  uncommittedChanges: number
  /** Host-maintained: the child's node event sequence this desktop has processed. */
  eventCursor?: string
  /** Host-maintained: checkout the child runs in, recorded before its session exists. */
  cwd?: string
  /** Host-maintained: grant-owned branch of that checkout. Null when the node has no worktrees. */
  branch?: string | null
  /** Host-maintained: the run open at `eventCursor`; absent when none was. */
  run?: SessionAgentRunState
}

/**
 * What a remote child can run on another machine, from that machine's own
 * catalog (base profiles only). `supported: false` is a node too old to list
 * it; such a child runs on the target's default model and provider.
 */
export type RemoteAgentProfiles =
  | { supported: true; profiles: SessionAgentProfile[] }
  | { supported: false }

/** A collaboration child's open run as its parent's host follows it. */
export interface SessionAgentRunState {
  /** A human stopped this run; its end wakes nobody. */
  interrupted: boolean
  /** Short failure label of the run so far. */
  error?: string
}

/** Max length for the full task delivered to a collab child session. */
export const SESSION_AGENT_TASK_MAX = 100_000

/**
 * Collaboration launch mode:
 * - `spawn` — create a new child session (system prompt names its parent)
 * - `link` — mailbox with an already-existing session (turn/wake injection only)
 * - `handoff` — create a new **sibling** session that only receives the task
 *   (no mailbox, not nested under the initiator in the sidebar)
 */
export type SessionCollabLaunchMode = 'spawn' | 'link' | 'handoff'

export interface SessionAgentLaunchProposal {
  launchId: string
  /** Defaults to `spawn` when omitted (back-compat). */
  mode?: SessionCollabLaunchMode
  /**
   * Agent profile id for `spawn` / `handoff`. Empty string for `link` (no new agent).
   */
  agentId: string
  /**
   * Existing SuperOne session id to link with (`mode: "link"` only).
   * Required for link launches; ignored for spawn.
   */
  sessionId?: string
  /** Host-resolved peer title for confirm UI (`link` only). */
  peerTitle?: string
  /** Host-resolved peer project path for confirm UI (`link` only). */
  peerProjectPath?: string
  /** Host-resolved peer harness id for confirm tab label/icon (`link` only). */
  peerHarnessId?: string
  /** Host-resolved peer ACP agent id for brand icon (`link` only). */
  peerAcpAgentId?: string
  /** Host-resolved peer harness display name for confirm tabs (`link` only). */
  peerHarnessName?: string
  /** Host-resolved peer brand key for confirm tab icon (`link` only). */
  peerBrandKey?: string
  /**
   * What the launch is for, shown in the confirm UI (soft guidance: 2–3 sentences).
   * The full brief is not part of the proposal: the agent passes it to
   * session_collab_start after approval, so a rejected request is cheap to redo.
   */
  summary: string
  title: string
  name?: string
  role?: string
  config: SessionAgentLaunchConfig
}

export interface SessionAgentRequestPayload {
  launches: SessionAgentLaunchProposal[]
  profiles: SessionAgentProfile[]
}

// --- Permission request ---

export type ElicitationFormFieldType = 'string' | 'number' | 'boolean' | 'enum'

export interface ElicitationFormField {
  name: string
  type: ElicitationFormFieldType
  label: string
  description?: string
  required: boolean
  enumOptions?: string[]
  defaultValue?: string | number | boolean
}

export interface PermissionRequest {
  requestId: string
  /** Host-owned prompts survive turn events and close only on interaction_resolved. */
  lifetime?: 'session'
  toolName: string
  toolUseId?: string
  input: Record<string, unknown>
  decisionReason?: string
  /** Permission scope is not the triggering tool's input; keep both for HITL review. */
  permissionDetails?: {
    action: string
    resources: string[]
    save?: string[]
    metadata?: Record<string, unknown>
    source?: {
      toolName?: string
      toolUseId?: string
      messageId?: string
      input?: Record<string, unknown>
    }
  }
  blockedPath?: string
  allowAlwaysAllow: boolean
  /** A fresh human decision is required; saved or automatic approval cannot satisfy it. */
  requiresHumanApproval?: boolean
  /**
   * The harness asked that this prompt open on its decline option with no
   * one-key approve shortcut (Claude SDK `defaultToNo`): approving must take a
   * deliberate action, never a stray Enter.
   */
  defaultToNo?: boolean
  suggestions?: Array<Record<string, unknown>>
  toolDiff?: string
  toolDiffTokens?: { added?: DiffTokenLine[]; removed?: DiffTokenLine[] }
  toolLineDelta?: { added: number; removed: number }
  requestKind?:
    | 'mcp_elicitation'
    | 'video_gen_confirm'
    | 'config_confirm'
    | 'session_agents_confirm'
    | 'computer_use_grant'
    | 'session_cleanup_confirm'
    | 'automation_confirm'
    | 'webhook_confirm'
    | 'bot_confirm'
    | 'webmcp_trust_confirm'
    | 'device_control_confirm'
    | 'terminal_command_confirm'
    | 'mesh_confirmation'
    | 'input_request'
  serverName?: string
  message?: string
  subtitle?: string
  /** Short label for the requester, when the server supplies one; `serverName` stays its id. */
  serverLabel?: string
  /** URL-mode MCP elicitation (`x.ai/mcp/elicit` mode=url). */
  elicitationUrl?: string
  elicitationId?: string
  /**
   * Opening `elicitationUrl` is the user's consent and answers the request as
   * accepted (MCP URL mode). Absent, the card stays up after the link opens until
   * the harness reports the flow complete.
   */
  elicitationAcceptOnOpen?: boolean
  riskLevel?: 'low' | 'medium' | 'high'
  supportsAlwaysPersist?: boolean
  /** Form-mode MCP elicitation: the parsed `requestedSchema`, or why it cannot be shown. */
  schemaForm?: SchemaForm
  /** @deprecated Kept for phone builds that predate `schemaForm`; read `schemaForm`. */
  elicitationForm?: ElicitationFormField[]
  /** Present only when requestKind === 'video_gen_confirm'. */
  videoGenConfirm?: VideoGenConfirmPayload
  /** Present only when requestKind === 'config_confirm'. */
  configConfirm?: ConfigConfirmPayload
  /** Present only when requestKind === 'session_agents_confirm'. */
  sessionAgentsConfirm?: SessionAgentRequestPayload
  /** Present only when requestKind === 'webmcp_trust_confirm'. */
  webmcpTrustConfirm?: WebmcpTrustConfirmPayload
  /** Present only when requestKind === 'computer_use_grant'. */
  computerUseGrant?: ComputerUseGrantPayload
  /** Present only when requestKind === 'session_cleanup_confirm'. */
  sessionCleanupConfirm?: SessionCleanupConfirmPayload
  /** Present only when requestKind === 'automation_confirm'. */
  automationConfirm?: AutomationConfirmPayload
  webhookConfirm?: import('./webhook-types').WebhookConfirmPayload
  /** Present only when requestKind === 'bot_confirm'. */
  botConfirm?: import('./bot').BotConfirmPayload
  /** Present only when requestKind === 'input_request'; the form itself is `schemaForm`. */
  inputRequest?: InputRequestMeta
}

/** HITL payload for automation create / update / delete (structured confirm UI). */
export type AutomationConfirmOperation = 'create' | 'update' | 'delete'

/**
 * Structured agent snapshot for confirm UI — same vocabulary as collab launch
 * config (model / effort / permissionMode / sandbox). Renderer uses
 * GroupedModelEffortSelector + HarnessPermissionPopover + SandboxModePopover.
 */
export interface AutomationConfirmAgentView {
  type: AgentType
  model?: string
  effort?: string
  permissionMode?: PermissionMode
  sandboxMode?: SandboxMode
  /** Codex storage alias; UI prefers permissionMode via HarnessPermissionPopover. */
  permissionPreset?: CodexPermissionPreset
  apiProviderId?: string | null
  acpAgentId?: string | null
}

/** One automation shown in the confirm body (create target, update subject, or delete row). */
export interface AutomationConfirmItem {
  id?: string
  name: string
  scheduleSummary?: string
  /** @deprecated Prefer `agent` structured view. */
  agentType?: string
  /** @deprecated Prefer `agent` structured view. */
  agentSummary?: string
  /** Structured agent config for familiar UI chips (permission mode, model, sandbox). */
  agent?: AutomationConfirmAgentView
  enabled?: boolean
  /**
   * Short one-line preview (truncated). Prefer `prompt` for Markdown expand UI.
   * @deprecated Prefer `prompt` when full body is available.
   */
  promptPreview?: string
  /** Full prompt body for Markdown expand in create/update confirm. */
  prompt?: string
  /** A bot's routine: whose it is, and whether it runs in the Home Thread or in the background. */
  bot?: { id: string; name: string; emoji?: string }
  runTarget?: AutomationRunTarget
}

/** Field-level change for update confirms (human-readable from/to). */
export interface AutomationConfirmChange {
  field: 'name' | 'enabled' | 'schedule' | 'agent' | 'prompt' | 'runTarget'
  from?: string
  to?: string
  /** Structured agent sides when field === 'agent' (renderer uses familiar labels). */
  agentFrom?: AutomationConfirmAgentView
  agentTo?: AutomationConfirmAgentView
}

export interface AutomationConfirmPayload {
  operation: AutomationConfirmOperation
  items: AutomationConfirmItem[]
  /** Present for update — what will change if the user approves. */
  changes?: AutomationConfirmChange[]
}

/** A launch runtime as raw values: what a confirm card edits and the host saves. Unset runtime fields follow the user's defaults. */
export interface AgentProfileDraft {
  name: string
  description: string
  instructions?: string
  model?: string
  effort?: string
  permissionMode?: PermissionMode
  options?: AgentProfileOptions
}

export interface AgentProfileConfirmEditor {
  /** The agent's proposal. */
  draft: AgentProfileDraft
  /**
   * The harness's built-in agent: the model catalog its controls read, and in
   * `defaultConfig` what each unset field launches with. Absent when the harness cannot launch now.
   */
  agent?: SessionAgentProfile
  /** What the draft's model, effort and options are checked against. */
  catalog: AgentProfileOptionCatalog & { efforts?: readonly string[] }
}

/** One row in the permanent-delete confirm dialog (mirrors session_list metadata). */
export interface SessionCleanupConfirmSession {
  id: string
  title: string
  harness?: string
  acpAgentId?: string | null
  messageCount?: number
  createdAt?: string
  /** Host UI resolves path via projectId → recentFolders. */
  projectId?: string
}

export interface SessionCleanupConfirmPayload {
  sessions: SessionCleanupConfirmSession[]
}

/** HITL payload when Computer Use needs permission to touch a desktop app. */
export interface ComputerUseGrantPayload {
  app: string
  bundleId: string
  /** Tool that triggered the request (e.g. computer_snapshot). */
  toolName: string
  /** Best-effort app icon as a data: URI PNG; absent when lookup failed. */
  iconDataUri?: string
  /** Set when the asking session is not the user's own (a bot's): who asks, and the only one an "always" answer covers. */
  ownerName?: string
}

/** Persistent always-allow entry for Computer Use (Settings + AppSettings). */
export interface ComputerUseAlwaysAllowApp {
  app: string
  bundleId: string
}

/**
 * A device any session may be handed control of without asking again.
 *
 * There are exactly two answers to "may the agent drive this device", and they differ
 * in LIFETIME, not in reach: once, for the chat that asked — which needs no storage,
 * because the binding already dies with the session — or from now on, for every
 * session and every project, which is this. A grant scoped narrower than that would
 * still re-ask the next time the same user opened the same simulator from a different
 * folder, which is the friction the standing answer exists to remove.
 *
 * Per DEVICE, though: "let the agent drive my simulators" and "let it drive the phone
 * on my desk" are not the same decision. `deviceName` is carried for the toggle that
 * shows it — an id the user cannot read is a grant they cannot revoke.
 */
export interface DeviceControlGrant {
  deviceId: string
  deviceName: string
  /** Runtime the device was approved on, e.g. "iOS 26.4". Display only. */
  platformVersion?: string
}

/** Page-declared WebMCP tool annotations. Self-reported by an untrusted page — hints only. */
export interface WebmcpToolAnnotations {
  /** Page claims the tool does not change state. Never used to relax a permission check. */
  readOnlyHint?: boolean
  /** Page claims the output embeds user-generated / third-party content. */
  untrustedContentHint?: boolean
}

/**
 * A site the user allowed to expose page tools to the agent.
 *
 * `tools` pins each tool's body (description + inputSchema) as it stood when trust was granted.
 * A page may re-register an existing name with a different implementation, so trust that keyed
 * on origin alone would silently cover a tool the user never saw. A mismatch drops the origin
 * back to undecided and re-asks; a *new* name is simply learned, since the user already decided
 * they trust this site to publish tools.
 */
export interface WebmcpTrustedOrigin {
  origin: string
  tools: Record<string, string>
}

/** One page tool as summarised for the trust prompt. All text is page-authored. */
export interface WebmcpTrustToolSummary {
  name: string
  title?: string
  description: string
  annotations: WebmcpToolAnnotations
  /** Body differs from what it was when this origin was trusted. */
  changed?: boolean
}

/** Present only when requestKind === 'webmcp_trust_confirm'. */
export interface WebmcpTrustConfirmPayload {
  origin: string
  /** `first_use` — never decided. `tool_changed` — trusted, then a tool was re-registered. */
  reason: 'first_use' | 'tool_changed'
  tools: WebmcpTrustToolSummary[]
  /** Names whose body changed since the trust decision; empty on first use. */
  changedTools: string[]
}

/** Connected macOS display exposed to the Computer Use settings UI. */
export interface ComputerUseDisplayInfo {
  id: string
  name: string
  primary: boolean
  internal: boolean
}

/** Metadata for the Computer Use target rendered in the owning session's PiP. */
export interface ComputerUseViewfinderClaim {
  sessionId: string
  active: boolean
  windowId?: number
  pid?: number
  app?: string
  bundleId?: string
  title?: string
  sourceWidth?: number
  sourceHeight?: number
  cursorX?: number
  cursorY?: number
  pulse?: boolean
}

/** One compressed frame from the native ScreenCaptureKit stream. */
export interface ComputerUseViewfinderFrame {
  sessionId: string
  windowId: number
  width: number
  height: number
  /** Base64-encoded JPEG bytes, without a data-URI prefix. */
  data: string
}

export type PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk' | 'auto' | 'agent'

export type AccountApiProvider = 'firstParty' | 'bedrock' | 'vertex' | 'foundry' | 'anthropicAws' | 'anthropicGoogleCloud' | 'mantle' | 'gateway'

// --- AskUserQuestion ---

// --- Plan approval ---

export interface PlanApprovalRequest {
  requestId: string
  lifetime?: 'session'
  planContent: string
  planFilePath: string
  allowedPrompts: Array<{ tool: string; prompt: string }>
}

// --- MCP server status ---

export interface McpToolInfo {
  name: string
  description?: string
}

/** Claude Code permission rule list (`permissions.allow|ask|deny`) that holds an MCP tool's exact rule. */
export type McpToolPermission = 'allow' | 'ask' | 'deny'

export interface McpServerInfo {
  name: string
  pluginId?: string
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled'
  error?: string
  /** Tool discovery failed; independent of `status` / runtime connection. */
  toolsError?: string
  scope?: string
  toolCount?: number
  tools?: McpToolInfo[]
  resources?: Array<{ uri: string; name?: string; description?: string; mimeType?: string }>
  authStatus?: 'authenticated' | 'needs-auth' | 'unknown'
  stale?: boolean
  fetchedAt?: number
}

export interface ContextUsageCategory {
  name: string
  tokens: number
  color: string
}

export interface ContextUsageInfo {
  categories: ContextUsageCategory[]
  totalTokens: number
  maxTokens: number
  percentage: number
  model: string
}

// --- Account info ---

export interface AccountInfo {
  email?: string
  organization?: string
  subscriptionType?: string
  apiKeySource?: string
  apiProvider?: AccountApiProvider
}

// --- Slash commands ---

export type { SlashCommandInfo } from './slash-command-types'

// --- @ mention: agents & directory listing ---

export interface AgentInfo {
  name: string
  description: string
  model?: string
  source: 'user' | 'project' | 'plugin'
}

export interface ListDirEntry {
  name: string
  isDirectory: boolean
}

// --- Hook events ---

export interface HookEvent {
  hookId: string
  hookName: string
  hookEvent: string
  output?: string
  stdout?: string
  stderr?: string
  exitCode?: number
  outcome?: 'success' | 'error' | 'cancelled'
}

// --- Hooks config (settings.json#hooks) ---

export type HookScope = 'user' | 'project' | 'local'

export type HookEventName =
  | 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure' | 'PostToolBatch'
  | 'Notification' | 'UserPromptSubmit' | 'UserPromptExpansion'
  | 'SessionStart' | 'SessionEnd'
  | 'Stop' | 'StopFailure'
  | 'SubagentStart' | 'SubagentStop'
  | 'PreCompact' | 'PostCompact'
  | 'PermissionRequest' | 'PermissionDenied'
  | 'Setup' | 'TeammateIdle'
  | 'TaskCreated' | 'TaskCompleted'
  | 'Elicitation' | 'ElicitationResult'
  | 'ConfigChange'
  | 'WorktreeCreate' | 'WorktreeRemove'
  | 'InstructionsLoaded' | 'CwdChanged' | 'FileChanged'

export type HookEntryType = 'command' | 'prompt' | 'agent' | 'http' | 'mcp_tool'

interface BaseHookFields {
  if?: string
  timeout?: number
  statusMessage?: string
  once?: boolean
}

export interface CommandHookEntry extends BaseHookFields {
  type: 'command'
  command: string
  shell?: 'bash' | 'powershell'
  async?: boolean
  asyncRewake?: boolean
}

export interface PromptHookEntry extends BaseHookFields {
  type: 'prompt'
  prompt: string
  model?: string
}

export interface AgentHookEntry extends BaseHookFields {
  type: 'agent'
  prompt: string
  model?: string
}

export interface HttpHookEntry extends BaseHookFields {
  type: 'http'
  url: string
  headers?: Record<string, string>
  allowedEnvVars?: string[]
}

export interface McpToolHookEntry extends BaseHookFields {
  type: 'mcp_tool'
  server: string
  tool: string
  input?: Record<string, unknown>
}

export type HookEntry =
  | CommandHookEntry
  | PromptHookEntry
  | AgentHookEntry
  | HttpHookEntry
  | McpToolHookEntry

export interface HookConfig {
  id: string
  scope: HookScope
  event: HookEventName
  matcher?: string
  entry: HookEntry
}

export interface HookSavePayload {
  scope: HookScope
  event: HookEventName
  matcher?: string
  entry: HookEntry
}

// --- Sandbox info ---

export type SandboxMode = 'off' | 'on' | 'auto'

export interface SandboxInfo {
  enabled: boolean
  autoAllowBash: boolean
}

export type SandboxSupportLevel = 'always' | 'conditional' | 'unsupported'

export interface SandboxCapability {
  supportLevel: SandboxSupportLevel
  platform: NodeJS.Platform
  defaultMode: SandboxMode
  unsupportedReason?: string
}

export type SandboxProbeResult =
  | { ok: true }
  | { ok: false; missing: string[]; installHint: string }

export interface GitDirtyStatus {
  files: number
  insertions: number
  deletions: number
}

export interface GitInfoOptions {
  stats?: boolean
}

export interface GitInfo {
  branch: string
  dirty?: GitDirtyStatus
}

/**
 * Git itself failed on the folder (missing binary, unaccepted Xcode license,
 * dubious ownership, corrupt `.git`). Distinct from `null` — the folder may be
 * a repo, so callers must surface `error` rather than offer `git init`.
 */
export interface GitUnavailable {
  branch: null
  dirty?: never
  error: string
}

/** `getGitInfo` result: repo info, `null` for a non-repo folder, or why git could not read it. */
export type GitInfoResult = GitInfo | GitUnavailable | null

export interface GitLogEntry {
  sha: string
  parents: string[]
  message: string
  author: string
  date: string
}

export type GitResult = { ok: true } | { ok: false; error: string }

export type FileOpResult = { ok: true } | { ok: false; error: string }

/** What the file tree's "New…" actions create. */
export type FileEntryKind = 'file' | 'directory'

export type GitFileStatus = 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | 'T' | '?' | '!'

export interface FileTreeEntry {
  name: string
  path: string
  isDirectory: boolean
  children?: FileTreeEntry[]
  gitIndex?: GitFileStatus | null
  gitWorktree?: GitFileStatus | null
}

export interface GitStatusFile {
  path: string
  status: GitFileStatus
  staged: boolean
  isDirectory?: boolean
}

export interface GitFileDiff {
  path: string
  diff: string
}

export interface GitFileContent {
  path: string
  content: string
  language: string
  /** Set when the read failed; content is empty and must not be shown as a file. */
  error?: string
  readOnly?: boolean
}

export interface WorktreeEntry {
  path: string
  branch: string
  head: string
  isMain: boolean
  isCurrent: boolean
}

export interface WorktreeInfo {
  isWorktree: boolean
  currentBranch: string
  entries: WorktreeEntry[]
}

export type WorktreeMode = 'branch' | 'attach' | 'detach'

export interface WorktreeActivateRequest {
  baseBranch: string
  mode: WorktreeMode
  branchName?: string
  carryLocalChanges?: boolean
}

export type WorktreeHandoffResult =
  | { ok: true }
  | { ok: false; reason: 'not-worktree' | 'no-changes' | 'local-dirty' | 'conflict' | 'error'; error?: string }

/**
 * `git.exportBundle`: the checkout's branch as a git bundle in the host's temp
 * directory, read back with `fs.readTempFile`. `bundlePath` is null when the
 * caller already has every commit. `snapshot` is a WIP commit on top of `head`
 * holding the uncommitted work; the checkout itself is left untouched.
 */
export type GitBundleExportResult =
  | { ok: true; branch: string; head: string; snapshot: string | null; bundlePath: string | null; size: number }
  | { ok: false; reason: 'detached' | 'no-commits' | 'error'; error?: string }

/** How an import treats a local branch that has diverged from the incoming one. */
export type BranchImportConflictMode = 'stop' | 'overwrite'

export type BranchImportResult =
  | {
      ok: true
      branch: string
      head: string
      status: 'created' | 'updated' | 'unchanged'
      /** Old local tip kept here when the import overwrote a diverged branch. */
      backupBranch?: string
      snapshot: boolean
    }
  | {
      ok: false
      reason: 'unsupported' | 'detached' | 'no-commits' | 'diverged' | 'exists' | 'conflict' | 'cancelled' | 'error'
      branch?: string
      error?: string
    }

/** `git.branchTips`: a host's most recent local branches. */
export interface BranchTip {
  name: string
  head: string
  worktreePath?: string
  /** Uncommitted work in `worktreePath`. */
  dirty?: GitDirtyStatus
}

/**
 * Where a branch on a checkout source stands against the local branch it lands on.
 * `update`: the local repository does not have the tip yet.
 */
export type BranchRelation = 'new' | 'same' | 'behind' | 'ahead' | 'diverged' | 'update'

/**
 * Somewhere a branch can be checked out from. Environments are both sources
 * and targets; git remotes and pull requests only feed this computer's checkouts.
 */
export type CheckoutSource =
  /**
   * An environment's checkout of the same repository: `folderPath` is its
   * project key (`remote:<conn>:<path>`), or a local path for connection `local`.
   */
  | { kind: 'node'; connectionId: string; folderPath: string }
  /** A git remote of the local repository. */
  | { kind: 'remote'; remote: string }
  /** A GitHub pull request of the local repository's origin. */
  | { kind: 'pr' }

export interface CheckoutSourceBranch {
  /** Node/remote branch name, or the pull request number. */
  ref: string
  title: string
  detail?: string
  head: string
  /** Default local branch name. */
  localName: string
  relation: BranchRelation
  /** Commits this tip has that the same branch on the target does not. The tip is ahead. */
  behind?: number
  /** Commits the same branch on the target has that this tip does not. The tip is behind. */
  ahead?: number
  /** Node only: uncommitted work in the checkout that has the branch. */
  dirty?: GitDirtyStatus
  /** Pull request from a fork. */
  fork?: boolean
  /** Last commit (branches) or update (pull requests), ms since epoch. */
  updatedAt?: number
  /** Node only: the branch is checked out there. */
  checkedOut?: boolean
}

export type CheckoutSourceBranchesResult =
  /** `fetchedAt`: when a git remote was last fetched (its branches are as of then). */
  | { ok: true; branches: CheckoutSourceBranch[]; fetchedAt?: number }
  | { ok: false; reason: 'unsupported' | 'unavailable' | 'error'; error?: string }

export interface CheckoutFromSourceRequest {
  /** The repository that receives the branch: a local root or a node project key. */
  folderPath: string
  /** Names this run for progress events and cancellation. */
  operationId?: string
  source: CheckoutSource
  branch: Pick<CheckoutSourceBranch, 'ref' | 'head'>
  localName: string
  /** Node only: carry the checkout's uncommitted work as a WIP commit. */
  includeWorkingTree?: boolean
  onDiverged?: BranchImportConflictMode
  /** "Save as": refuse a local name that already exists. */
  createOnly?: boolean
}

export type CheckoutProgressPhase = 'bundling' | 'downloading' | 'uploading' | 'fetching' | 'applying'

/** One step of a running checkout; `done`/`total` are bytes while transferring. */
export interface CheckoutProgress {
  operationId: string
  phase: CheckoutProgressPhase
  done?: number
  total?: number
}

/** A local branch's recorded checkout source and where it stands against it. */
export interface LocalBranchSource {
  source: CheckoutSource
  ref: string
  head?: string
  relation?: BranchRelation
  behind?: number
  ahead?: number
}

export interface CheckoutSourcesInfo {
  remotes: Array<{ name: string; url: string }>
  github: boolean
}

export type WorktreeAssignResult =
  | { ok: true; branch: string }
  | { ok: false; reason: 'name-required' | 'not-detached' | 'exists' | 'checked-out' | 'error'; error?: string }

/**
 * Fork target. `worktree` branches into a fresh detached git worktree;
 * `local` branches in place, sharing the source session's working directory.
 */
export type SessionForkMode = 'worktree' | 'local'

/** Fork a session's conversation into a new independent session. */
export interface SessionForkRequest {
  /** SuperOne session id of the source session to fork. */
  sessionId: string
  /** Fork target. Defaults to `worktree`. */
  mode?: SessionForkMode
  /** Copy uncommitted changes into a new worktree. Defaults to `true`. */
  carryLocalChanges?: boolean
  /**
   * Fork the conversation up to and including this message (a `ChatMessage.id`).
   * Omit for a full copy. The source harness resolves it to a transcript
   * truncation point.
   */
  forkFromMessageId?: string
}

export type SessionForkResult =
  | { ok: true; sessionId: string; worktreePath?: string }
  | { ok: false; error: string }

/**
 * Open a side chat: an ephemeral fork of a live conversation, docked beside it.
 *
 * Only harnesses whose `HARNESS_CAPABILITIES.supportsFork` is true can serve
 * this — without a real transcript fork the child would be a blank session
 * pretending to remember the parent.
 */
export interface SideChatStartRequest {
  /** SuperOne session id of the conversation to branch from. */
  parentSessionId: string
}

export type SideChatStartResult =
  | {
    ok: true
    /** SuperOne session id of the side chat. Never written to the database. */
    sessionId: string
    projectPath: string
    cwd: string
    harnessId: HarnessId
    providerId: string
    apiProviderId: string | null
    acpAgentId: string | null
    selectedModel: string | null
    selectedEffort: string | null
    /** dsh preset the fork composes from, or null. Other harnesses always report null. */
    agentPreset: string | null
  }
  | { ok: false; error: string }

// --- Main → Renderer push events ---

/** Subagent API-retry status carried on tool_progress while a sub-agent waits out a rate-limit/backoff. */
export interface SubagentRetryInfo {
  agentId: string
  attempt: number
  maxRetries: number
  retryDelayMs: number
  errorStatus: number | null
  errorCategory: string
}

export type AgentEventBase =
  | { type: 'session_inbox_changed'; items: import('./session-inbox').SessionInboxItem[] }
  | { type: 'harness_connection_changed'; connection: import('./session-inbox').HarnessConnectionState }
  | import('./environment/draft-rpc').DraftChangedEvent
  | { type: 'remote_command_error'; command: string; message: string }
  | { type: 'remote_detail'; subscriptionId: string; revision: number; offset: number; text: string }
  | { type: 'message_start'; message: ChatMessage }
  | { type: 'user_message_appended'; message: ChatMessage }
  /** A host rebuilt authoritative history after a native rewind or fork. */
  | { type: 'transcript_replaced'; messages: ChatMessage[] }
  /** `replace`: the delta's text (or `outputDelta`) replaces the id'd block's instead of appending. */
  | { type: 'content_delta'; messageId: string; delta: ContentBlock; replace?: boolean; isSynthetic?: boolean; isReplay?: boolean }
  | { type: 'mcp_app_updated'; messageId: string; appInstanceId: string; update: import('./mcp-apps').McpAppAttachmentUpdate }
  /** A suggested-task card left `pending`; reducers patch it onto the card's row. */
  | { type: 'suggested_task_updated'; taskId: string; state: import('./suggested-task').SuggestedTaskState }
  | { type: 'tool_input_delta'; messageId: string; toolUseId: string; partialJson: string; parentToolUseId?: string | null }
  /** `heartbeat` marks a liveness-only tick (no progress happened); it must never retract a `subagentRetry` badge. */
  | { type: 'tool_progress'; messageId: string; toolUseId: string; toolName: string; elapsedSeconds: number; parentToolUseId?: string | null; taskId?: string; subagentType?: string; subagentRetry?: SubagentRetryInfo; heartbeat?: boolean }
  | { type: 'message_timestamp'; messageId: string; timestamp: string }
  /** The host could not deliver a user send it had already acknowledged (or never acknowledges). */
  | {
      type: 'user_message_send_failed'
      clientMessageId: string
      error: string
      /**
       * Assistant rows the host opened for this send before learning it never
       * reached the agent; they hold no reply, so clients drop them too.
       */
      discardedMessageIds?: string[]
    }
  /** A failed user send was taken again under the same id; its row is no longer a failed send. */
  | { type: 'user_message_send_retried'; clientMessageId: string }
  | { type: 'message_complete'; messageId: string; metadata?: MessageMetadata }
  | { type: 'message_interrupted'; messageId: string; reason?: string; metadata?: MessageMetadata }
  | { type: 'message_error'; messageId: string; error: string; errorInfo?: AgentErrorInfo; metadata?: MessageMetadata }
  | { type: 'agent_sleep'; sleeping: boolean }
  | { type: 'status_change'; status: AgentStatus; botControlled?: boolean }
  | { type: 'permission_request'; request: PermissionRequest }
  | { type: 'permission_mode_change'; mode: PermissionMode }
  | { type: 'agent_setting_change'; selectedModel?: string | null; selectedEffort?: EffortLevel | null; patch?: SessionSettingsPatch }
  | { type: 'provider_changed'; harnessId: HarnessId; provider: RemoteActiveProvider | null; connectionId?: string }
  | { type: 'session_init'; session: SessionInfo }
  /** Provider-side session id for harnesses that have no SessionInfo to report (ACP). */
  | { type: 'provider_session_id'; providerSessionId: string }
  | { type: 'ask_user_question'; request: AskUserQuestionRequest }
  | { type: 'plan_approval'; request: PlanApprovalRequest }
  | { type: 'hook_started'; hook: HookEvent }
  | { type: 'hook_complete'; hook: HookEvent }
  | {
    type: 'compact_boundary'
    boundary?: import('./transcript-boundary').TranscriptBoundary
    trigger: 'manual' | 'auto'
    preTokens: number
    postTokens?: number
    durationMs?: number
    messageId?: string
    /**
     * Transcript row id for the divider. Session assigns it before reducing, so
     * main's persisted snapshot and every live reducer (renderer, mobile)
     * materialise the same row and a later snapshot merge dedupes it by id.
     */
    id?: string
  }
  | {
    type: 'status_indicator'
    indicator: 'compacting' | null
    permissionMode?: PermissionMode
    compactResult?: 'success' | 'failed'
    compactError?: string
    /**
     * An automatic summary can fail while a manual `/compact` is still parked.
     * `auto` leaves that command's bubble id in place. Absent means the failure
     * belongs to the manual command, so the bubble stays and tracking clears.
     */
    compactTrigger?: 'manual' | 'auto'
  }
  | {
    type: 'task_started'
    taskId: string
    toolUseId?: string
    description: string
    taskType?: string
    outputFile?: string
    skipTranscript?: boolean
    /**
     * Spawned by the harness itself (Grok's goal driver) rather than by a tool
     * call, so no tool_use block will ever arrive for it. The transcript
     * synthesizes the card such a task renders into.
     */
    hostSpawned?: boolean
    /**
     * Registered in the background (true) or with the spawning tool call
     * blocking on it (false). A resumed subagent is always background. A later
     * move to the background arrives as a `task_updated` patch. Absent on
     * harnesses/CLIs that do not report it.
     */
    isBackgrounded?: boolean
    /** Subagent nesting depth: 1 for a top-level spawn, N+1 inside a depth-N agent. */
    spawnDepth?: number
  }
  | {
    type: 'task_progress'
    taskId: string
    toolUseId?: string
    description: string
    lastToolName?: string
    summary?: string
    usage: { totalTokens: number; toolUses: number; durationMs: number }
    activityText?: string
    /** Chronological tool rows (Claude JSONL / Grok chat_history). Not Grok tools_used (distinct names). */
    toolEntries?: Array<{ toolName: string; description: string }>
    /** Transcript path for live/full activity (e.g. Grok child chat_history.jsonl). */
    outputFile?: string
    workflowAgents?: WorkflowAgentRow[]
    workflowPhases?: WorkflowPhaseRow[]
    currentPhase?: string
  }
  | {
    type: 'task_notification'
    taskId: string
    toolUseId?: string
    taskStatus: 'completed' | 'failed' | 'stopped'
    outputFile: string
    summary?: string
    usage?: { totalTokens: number; toolUses: number; durationMs: number }
    resultText?: string
    /**
     * Provider-authored failure detail for a non-completed run, kept apart from
     * the child's own output on purpose: it explains why the run ended, and is
     * not something the agent said. Producers bound it to 4096 UTF-8 bytes.
     */
    diagnostic?: string
    toolEntries?: Array<{ toolName: string; description: string }>
    workflowAgents?: WorkflowAgentRow[]
    workflowPhases?: WorkflowPhaseRow[]
    currentPhase?: string
    /**
     * Files a backgrounded MCP tool call returned by reference. Its tool_result
     * was only a placeholder, so they land on that call's result block.
     */
    resourceLinks?: McpResourceLink[]
  }
  /** Host browser_download task progress / completion for chat tool UI (taskId is bdl_*). */
  | { type: 'browser_download_update'; taskId: string; status: 'progressing' | 'completed' | 'failed'; path?: string; filename?: string; bytes?: number; totalBytes?: number; mimeType?: string; url?: string; error?: string }
  /**
   * One action a `*_run` fast loop performed, while it is still running. The
   * chat shows a run as the actions it took, in the same words a single-action
   * tool call would use — the loop's own step numbers and confidences stay in
   * the trace.
   */
  | { type: 'jev_run_update'; runId: string; platform: JevRunPlatform; action?: JevRunAction; outcome?: JevRunOutcome }
  | { type: 'auth_status'; isAuthenticating: boolean; output: string[]; error?: string }
  /**
   * `command` is the slash command the output belongs to, when the wire names
   * it (Claude's synthetic stdout message carries `local_command_run`).
   */
  | { type: 'slash_command_output'; messageId: string; content: string; command?: string; inline?: boolean }
  /**
   * Undeclared SDK wire message: a local slash command's only progress signal.
   * `refused` (SDK 0.3.238) is a terminal state like completed/cancelled — a
   * cross-session peer message the receive-side policy declined.
   */
  | { type: 'slash_command_lifecycle'; state: 'started' | 'completed' | 'cancelled' | 'refused' }
  | { type: 'subagent_usage'; messageId: string; parentToolUseId: string; inputTokens: number; outputTokens: number }
  | { type: 'message_usage'; messageId: string; inputTokens: number; outputTokens: number; cacheReadTokens?: number; model?: string; codexUsage?: CodexUsageInfo; contextTokens?: number; contextWindow?: number; costUsd?: number }
  | { type: 'todos_updated'; todos: TodoItem[] }
  | { type: 'codex_thread_started'; messageId: string; threadId: string }
  | { type: 'codex_turn_metadata'; messageId: string; provenance: CodexTurnProvenance; requestedProvenance?: CodexRequestedTurnProvenance }
  | { type: 'codex_subagent_activity'; messageId: string; activity: CodexSubagentActivity }
  | { type: 'codex_mcp_startup'; messageId: string; servers: CodexMcpServerStartup[] }
  | { type: 'checkpoint_captured'; messageId: string; userMessageId?: string; checkpointId: string; resumePointId: string }
  | { type: 'init_ready'; skills: SlashCommandInfo[]; projectCommands: SlashCommandInfo[]; projectAgents: AgentInfo[]; additionalDirectories: string[]; cwd: string; homedir: string; sandboxInfo: SandboxInfo; permissionMode: PermissionMode; selectedModel?: string | null; selectedEffort?: EffortLevel | null; activeProvider?: RemoteActiveProvider | null }
  | { type: 'additional_dirs_changed'; additionalDirectories: string[]; /** SuperOne-owned project workspace folders — the same set for every harness. */ workspaceDirs: string[]; sessionAdditionalDirs: string[] }
  | { type: 'prompt_suggestion'; suggestion: string; suggestions?: string[] }
  | { type: 'rate_limit'; status: 'allowed' | 'allowed_warning' | 'rejected'; resetsAt?: number; rateLimitType?: string; utilization?: number; overageStatus?: string; overageResetsAt?: number; overageDisabledReason?: string; isUsingOverage?: boolean; surpassedThreshold?: number; errorCode?: 'credits_required'; canUserPurchaseCredits?: boolean; hasChargeableSavedPaymentMethod?: boolean }
  | { type: 'hook_progress'; hook: HookEvent }
  | { type: 'files_persisted'; files: Array<{ filename: string; fileId: string }>; failed: Array<{ filename: string; error: string }>; processedAt: string }
  | { type: 'elicitation_complete'; mcpServerName: string; elicitationId: string }
  | { type: 'stream_message_start'; messageId: string; apiMessageId: string; model: string; parentToolUseId?: string | null }
  | { type: 'stream_message_stop'; messageId: string; parentToolUseId?: string | null }
  /** `holder`: who holds `lease` (this desktop's window, one of its phones, or a controller desktop), when one does. */
  | { type: 'session_control_changed'; sessionId: string; projectPath: string; lease: import('./environment').ControlLease | null; harnessId: HarnessId; acpAgentId?: string | null; worktreePath?: string | null; gitBranch?: string | null; holder?: import('./environment').SessionControlHolder }
  /**
   * Who drives the session on its host now, as each reader sees it: null while
   * nobody does, or the reader itself does. The host records it on the session,
   * so a controller following it learns before it asks for control.
   */
  | { type: 'session_control_holder'; holder: import('./environment').SessionControlHolder | null }
  /**
   * A session another desktop started here changed hands: `released` means this
   * host took it back, so the controller watches until it reconnects. The host
   * emits it on the session, so its own UI and the controller (replaying the
   * node event log) both see it.
   */
  | { type: 'remote_control_changed'; released: boolean }
  | { type: 'interaction_resolved'; interactionType: 'permission' | 'question' | 'plan_approval'; requestId: string; approved?: boolean; feedback?: string }
  /** Host-recorded read receipt: some client looked at this completion. `messageId` null when nothing has completed yet. */
  | { type: 'session_seen'; messageId: string | null }
  /** The latest completion was marked unread. The receipt is null until something reads it again. */
  | { type: 'session_unseen' }
  | { type: 'codex_plan_approval'; messageId: string; status: 'approved' | 'rejected'; feedback?: string }
  | { type: 'api_retry'; attempt: number; maxRetries?: number; delayMs: number; message?: string; phase?: 'retrying' | 'exhausted' | 'failed' }
  /**
   * The previous runtime process still holds the session and the next one waits
   * for it to exit (`waiting: true`) until it does (`false`). Live only: a late
   * reader gets the open wait from the host's replay.
   */
  | { type: 'runtime_handoff'; waiting: boolean }
  | { type: 'mcp_status'; servers: McpServerInfo[]; init?: { connected: number; total: number } | null }
  | {
      type: 'model_fallback'
      trigger: string
      fromModel?: string
      toModel?: string
      outcome?: 'swapped' | 'declined'
      scope?: 'session' | 'local'
      refusalCategory?: string | null
    }
  /**
   * Something an installed plugin raised for the user, never for the model
   * (Claude Code mods' `$.ui.log` / `toast` / `status`, and plugin load errors).
   * `log` becomes a transcript notice row, `toast` a transient notification and
   * `status` the plugin's pinned line by the composer, which `text: null` clears.
   * `text` is plain text: render it as a text node, never as markup.
   */
  | { type: 'plugin_notice'; kind: 'log' | 'toast' | 'status'; plugin: string; text: string | null; level?: 'error'; timeoutMs?: number }
  | { type: 'plugin_notice'; kind: 'notify'; plugin: string; source: string; title: string; text: string; key?: string; delayMs?: number; fireAt?: number }
  | { type: 'plugin_notice'; kind: 'notify_cancel'; plugin: string; source: string; key?: string }
  /**
   * Claude Code mods drawn by SuperOne (`@superone/shared/mod-ui`). Transient
   * view state: never reduced into the transcript. A node delivers them
   * through its event log, a host request only while it is still awaited.
   * `mod_ui_state` says whether the session can draw mods at all.
   */
  | { type: 'mod_ui_state'; available: boolean }
  /** The pane roster the CLI holds; replaces the previous one. */
  | { type: 'mod_panes'; roster: ModPaneRoster }
  /** Placed rows in the main conversation (`$.ui.place`); replaces the previous list. */
  | { type: 'mod_placed'; rows: ModPlacedRow[] }
  /** Drawn trees may be stale: `instances` narrows it to those, absent means all. */
  | { type: 'mod_invalidate'; instances?: ModInstanceRef[] }
  /** A plugin moved a site's scroll window for `clientId`. */
  | { type: 'mod_scroll'; clientId: string; component: ModScrollComponent; instanceId: string; offset: number; followEnd?: boolean }
  /** A plugin moved a site's focus ring for `clientId`. */
  | { type: 'mod_focus'; clientId: string; component: ModScrollComponent; instanceId: string; plugin: string; key: string }
  /** The CLI asks `clientId` to act for a plugin; that client answers with the `hostReply` op. */
  | { type: 'mod_host_request'; clientId: string; requestId: string; request: ModHostRequest }
  /** A plugin's audio clip for every client that draws `Audio`; never stored or replayed. */
  | { type: 'mod_audio'; frame: ModAudioFrame }
  /**
   * Blocks the harness retracted from one of our messages (SDK
   * `retracted_message_uuids` / `supersedes` on a refusal fallback). One SDK
   * frame is a single API step, and our assistant message folds every step of
   * a turn into one flat `content` array — so eviction is per block, never per
   * message: dropping the message would take the whole turn's work with it.
   * Idempotent — blocks already gone are a no-op.
   */
  | { type: 'content_retracted'; messageId: string; blocks: RetractedBlockRef[] }
  /**
   * Host → transcript-window client: the changes to the window `holder` holds,
   * in place of the content events it summarizes. A desktop chat also receives
   * the rows that window paints (`rows`) and replaces its transcript with them.
   */
  | { type: 'transcript_window'; holder?: string; patch: import('./environment/transcript-window').TranscriptWindowPatch; rows?: ChatMessage[]; edges?: { older: { messageId: string; key?: string } | null; newer: { messageId: string; key?: string } | null; total: number } }
  | { type: 'queued_message_consumed'; clientMessageId: string }
  /** Backend → Session only: a harness-owned durable queue reloaded. Session republishes it as `queued_messages_changed`. */
  | { type: 'queued_messages_restored'; messages: Array<{ clientMessageId: string; content: string }> }
  /** The host's queued user messages, in order — every client's queue follows it, whichever client queued them. */
  | { type: 'queued_messages_changed'; messages: ChatMessage[] }
  | { type: 'worktree_missing'; worktreePath: string; fallbackCwd: string }
  /**
   * The agent moved its own working directory mid-session (Claude `EnterWorktree` /
   * `ExitWorktree`). From a backend it carries what the harness reported; Session
   * republishes it with `worktreePath` resolved against the project root (null when
   * back at the root), and every cwd-bound surface follows.
   */
  | { type: 'working_directory_changed'; cwd: string; gitBranch?: string | null; worktreePath?: string | null }
  | { type: 'session_title_changed'; sessionId: string; title: string; source: 'user' | 'agent' }
  /**
   * A project's session list gained, lost, or reordered a row — created, renamed,
   * pinned, hidden, settled, deleted, or moved by a new user message. When one
   * session changed, the host sends the change itself: `upsert` is that row as
   * the project's list page returns it, or `remove` names a session that left
   * the page. A client patches its cached list in place, even one not on
   * screen, instead of re-reading it. Without either (a bulk change) it is an
   * invalidation, and the client re-reads. Carries no top-level `sessionId`,
   * which keeps it a workspace notice for every paired device rather than one
   * session's subscribers.
   */
  | { type: 'session_list_changed'; projectPath: string; upsert?: SessionListChangeRow; remove?: string }
  /** Host-owned schedule state; attachment bytes stay on the host. */
  | { type: 'scheduled_send_changed'; sessionId: string; scheduled: ScheduledSend | null; delivered: boolean }
  /** A session's collaboration mailbox gained or lost unread mail on its host; read it again with `session.collaborationMailbox.list`. */
  | { type: 'collaboration_mailbox_changed'; sessionId: string }
  /** The host's project list gained, lost or renamed a project. Same invalidation shape as above. */
  | { type: 'project_list_changed' }
  /** A machine this host reaches came up or went away; clients read `environment.list` again. */
  | { type: 'environment_list_changed' }
  | { type: 'session_activity'; activity: import('./session-activity').SessionActivity; completed?: boolean }
  /**
   * Ultra-short one-line summary of the just-finished turn (Grok `last_turn_summary`).
   * Display-only meta — not part of the agent reply.
   */
  | { type: 'turn_summary'; summary: string; promptId?: string; messageId?: string }
  /**
   * One-sentence session recap (Grok `session_recap` / `/recap` / return-from-away).
   * Display-only meta — not part of the agent reply.
   */
  | { type: 'session_recap'; summary: string; auto?: boolean }
  /** Grok could not produce a recap (manual `/recap` spinner clear). */
  | { type: 'session_recap_unavailable' }
  /** ACP session/new or set_config_option model catalog for the active session. */
  | {
      type: 'acp_models'
      models: ModelOption[]
      selectedModelId: string | null
      configId: string | null
      status?: 'loading' | 'ready' | 'error'
      error?: string
      /** Which ACP agent produced this catalog — drop events that don't match session.acpAgentId. */
      agentId?: string | null
    }
  /** ACP configOptions with category/id "mode" for the active session. */
  | {
      type: 'acp_modes'
      modes: ModelOption[]
      selectedModeId: string | null
      configId: string | null
      status?: 'loading' | 'ready' | 'error'
      error?: string
      agentId?: string | null
    }
  /**
   * Native primary agents the session's runtime offers in its own project,
   * project-defined ones included. Supersedes the harness-level catalog, which
   * is probed outside any project, for this session.
   */
  | SessionAgentsEvent
  /** Host/runtime controls independent of the provider's agent catalog. */
  | { type: 'session_capabilities'; capabilities: HarnessRuntimeCapabilities }
  /**
   * The session runtime's own slash commands after a change (a plugin reload, a
   * mod registering one). Replaces the harness-level list, probed outside any
   * session, for the session's project. With `scope: 'session'` the list
   * belongs to this session alone (`sessionSlashCommands`) and leaves the
   * project catalog untouched.
   */
  | { type: 'session_commands'; commands: SlashCommandInfo[]; scope?: 'session' }
  /** ACP available_commands_update for slash-command popup. */
  | {
      type: 'acp_commands'
      commands: SlashCommandInfo[]
      agentId?: string | null
    }
  /**
   * Session goal snapshot, normalized across harnesses: Grok `goal_updated`,
   * Claude `active_goal`, Codex `thread/goal` transitions.
   * `goal: null` means there is no longer a goal (cleared, or condition met).
   */
  | { type: 'session_goal'; goal: SessionGoal | null }
  /** Every timer the runtime will wake this session for; `[]` when none remain. */
  | { type: 'session_schedules'; schedules: SessionSchedule[] }
  | { type: 'realtime_call_signal'; signal: import('./realtime-voice').VoiceSignal }
  | { type: 'realtime_started'; realtimeSessionId?: string; version: string }
  | { type: 'realtime_sdp'; sdp: string }
  | { type: 'realtime_transcript'; role: RealtimeTranscriptRole; text: string; final: boolean }
  /**
   * Item-scoped realtime transcript. Unlike the flat `realtime_transcript` stream,
   * every event carries the item id Codex assigns the moment a speaker starts, so
   * concurrent user/assistant transcripts stay in separate buffers and keep their
   * true start order even when a transcription finishes out of order.
   *
   * `role`/`realtimeSessionId` are only present on `started` and `completed`; a
   * `delta` identifies its buffer by `itemId` alone.
   */
  | {
      type: 'realtime_transcript_item'
      phase: 'started' | 'delta' | 'completed'
      itemId: string
      text: string
      /**
       * Doubao ASR revisions replace the line. Codex deltas omit this and append.
       */
      replace?: boolean
      role?: RealtimeTranscriptRole
      realtimeSessionId?: string
      /**
       * Wall clock of the moment the speaker opened this item, stamped locally on
       * `started` and carried onto its `completed` event. Codex publishes no
       * timestamps of its own, so this is the only ordering scale the timeline has.
       */
      startedAtMs?: number
    }
  | { type: 'realtime_error'; error: string }
  | { type: 'realtime_closed'; reason?: string }

export type JevRunPlatform = 'browser' | 'computer' | 'device'

/** An action a run performed, in the vocabulary of that platform's single-action tool. */
export interface JevRunAction {
  op: 'click' | 'type' | 'press' | 'scroll' | 'wait'
  /** What the action was aimed at: an element's label, or a scroll direction. */
  target?: string
  /** Typed text, already redacted by the emitter when it looks like a secret. */
  text?: string
  /**
   * Whether the page reacted, in the single-action tool's own words: `worked`
   * / `didnt` / `unknown` (no evidence either way). Reported once the action's
   * settle has concluded; absent while it is still being judged.
   */
  outcome?: JevRunActionOutcome
}

export type JevRunActionOutcome = 'worked' | 'didnt' | 'unknown'

export type JevRunOutcome = 'paused' | 'done' | 'aborted'

export type AgentEvent = AgentEventBase & { environmentId?: string; remoteView?: 'summary'; projectPath?: string; sessionId?: string; draftSessionId?: string; seq?: number; epoch?: number }
export type QueuedMessagesChangedEvent = Extract<AgentEvent, { type: 'queued_messages_changed' }>

export type AgentStatus = 'idle' | 'streaming' | 'background' | 'error'

export type RealtimeTranscriptRole = 'user' | 'assistant'

export type CodexTimelineProvenance =
  | 'realtime-user'
  | 'realtime-assistant'
  | 'realtime-delegated'
  | 'codex'

/** Stable identity and ordering carried across live events and provider snapshots. */
export interface CodexTimelineMetadata {
  provenance: CodexTimelineProvenance
  /** Authoritative position from Codex's thread timeline once published. */
  position?: number
  /** Local event order used until a provider position is available. */
  localOrder?: number
  realtimeSessionId?: string
  sourceItemId?: string
  turnId?: string
}

export interface RealtimeVoiceStartRequest {
  attemptId?: string
  sdp: string
  additionalDirs?: string[]
  /** Backing Codex thread selection; never overrides the realtime audio model. */
  selection?: {
    model?: string
    reasoningEffort?: CodexReasoningEffort
    serviceTier?: string | null
    /** Expected session credential. Voice must not switch accounts. */
    apiProviderId?: string | null
  }
}

/** The ChatGPT account voice preference, which Codex realtime sessions use. */
export interface CodexVoiceSettings {
  selected: string
  voices: CodexVoiceOption[]
}

export interface CodexVoiceOption {
  voice: string
  name: string
  /** Primary language/accent label supplied by ChatGPT; not a list of supported languages. */
  accent?: string
  /** Validated public HTTPS sample. */
  previewUrl?: string
}

export interface RealtimeTimelineSegment {
  id: string
  realtimeSessionId: string
  role: RealtimeTranscriptRole
  text: string
  /** Explicit origin for newly mapped entries; omitted on legacy persisted snapshots. */
  provenance?: Extract<CodexTimelineProvenance, 'realtime-user' | 'realtime-assistant'>
  /** Authoritative position from Codex's thread timeline once published. */
  position?: number
  /** Local event order used while this item is pending provider publication. */
  localOrder?: number
  /**
   * Codex realtime item id of a segment committed locally before the provider
   * published it. Lets a snapshot merge match its canonical copy by id instead of
   * by text, which a split transcript would repeat.
   */
  sourceItemId?: string
  /**
   * Epoch ms of when this utterance began, stamped by SuperOne when the realtime
   * item opened. Absent on segments recorded before timestamps existed and on any
   * provider entry SuperOne never saw start live — a timeline must degrade to plain
   * order rather than invent a scale.
   */
  startedAtMs?: number
}

export interface RealtimeTimelineResult {
  segments: RealtimeTimelineSegment[]
  threadMessages: ChatMessage[]
  activeRealtimeSessionId: string | null
  hasTimeline: boolean
}

// --- Renderer → Main requests ---

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * Harness-agnostic per-session settings patch broadcast across all renderer windows
 * via the `agent_setting_change` event. Each key is optional; missing keys are not touched.
 *
 * Reducer applies it as `set({ ...session, ...patch })`. To add a new harness setting,
 * extend this interface with the new field — no event-type change required, no router code,
 * the broadcast bus is generic.
 */
export interface SessionSettingsPatch {
  // Claude
  selectedModel?: string | null
  selectedEffort?: EffortLevel | null
  /** Ultracode: every substantive turn runs as a dynamic multi-agent workflow. Session-only, like Claude Code's `/effort` toggle. */
  ultracode?: boolean
  /** Claude Fast Mode; session scoped. */
  claudeFastMode?: boolean
  // Codex
  selectedCodexModel?: string | null
  selectedCodexReasoningEffort?: CodexReasoningEffort | null
  selectedCodexServiceTier?: string | null
  selectedCodexPermissionPreset?: CodexPermissionPreset | null
  selectedCodexCollaborationMode?: CodexCollaborationMode | null
  // OpenCode
  openCodeAgentId?: string | null
  // ACP session mode / Grok effort selection (replayed for mini-window)
  selectedAcpModeId?: string | null
  // Shared
  permissionMode?: PermissionMode
  sandboxInfo?: SandboxInfo
  /** null = follow global default. */
  apiProviderId?: string | null
  apiProvider?: RemoteActiveProvider | null
}

export interface SendMessageRequest {
  content: string
  model?: string
  effort?: EffortLevel
  /** Harness-native primary agent selection. */
  agent?: string
  images?: ImageAttachment[]
  additionalDirs?: string[]
  clientMessageId?: string
  assistantMessageId?: string
  sessionId?: string
  gitBranch?: string
  worktreePath?: string
  priority?: 'now' | 'next' | 'later'
  taskBudget?: number
  /** Claude: the session's Ultracode toggle, carried so a draft's first send starts with it. */
  ultracode?: boolean
  /** Claude Fast Mode; session scoped. */
  claudeFastMode?: boolean
  codex?: CodexSendExtras
  /** Body of the user message as it should appear in the bubble (overrides content blocks built from `content`). */
  userMessageContent?: ContentBlock[]
  /** Mini-app context chips attached to this user message, displayed in the bubble and persisted. */
  contexts?: ChatMessageContext[]
  /** User-selected quote chips attached to this user message, displayed in the bubble and persisted. */
  userSelections?: string[]
  replyComments?: ChatMessageReplyComment[]
  replyToEntryId?: string
  quoteText?: string
  /** null/undefined = follow global default. */
  apiProviderId?: string | null
  /** Harness used when creating a new session for this send. */
  provider?: HarnessId
  /** ACP agent id when `provider` is `acp` (e.g. `grok-build`). */
  acpAgentId?: string | null
  /** Transcript provenance for non-human or collab-originated user bubbles. */
  source?: ChatMessageSource
  /**
   * Voice-delegation stamp. The user envelope and the assistant rows of that
   * turn carry it so the voice transcript can show the work in progress.
   */
  codexTimeline?: CodexTimelineMetadata
  /** A host wake carrying text the user wrote; the transcript shows it (see `isModelOnlyHostWake`). */
  userAuthored?: boolean
  collaboration?: CollaborationMessageMeta
  automationTrigger?: AutomationTriggerMessageMeta
  webhookTrigger?: WebhookTriggerMessageMeta
  /** Cursor local: expire wedged run before this send (LocalSendOptions.force). */
  force?: boolean
  /** Cursor-specific send extras. */
  cursor?: {
    force?: boolean
    /** Full `model.params` selection map (param id → catalog value). */
    params?: Record<string, string>
    /** @deprecated Prefer `params.fast`. */
    fast?: boolean
  }
  /**
   * Submits an `agent`-output input request with this send. The host validates the
   * values, claims the request first-wins, and replaces `content` with
   * `inputRequestMessageText`. Requires `clientMessageId`; a retry with the same id
   * is accepted again.
   */
  inputRequest?: InputRequestSubmission
}

export interface CodexSendExtras {
  /** Genuine provider turn IDs supplied by an originating Codex turn. */
  parentTurnId?: string
  rootTurnId?: string
  mode?: 'run' | 'review' | 'compact'
  reviewTarget?: CodexReviewTarget
  permissionPreset?: CodexPermissionPreset
  reasoningEffort?: CodexReasoningEffort
  serviceTier?: string | null
  collaborationMode?: CodexCollaborationMode
  threadId?: string
  prompt?: string
}

export interface AgentPrewarmHint {
  effort?: SendMessageRequest['effort']
  model?: string
  additionalDirs?: string[]
  sessionId?: string
  provider?: HarnessId
  worktreePath?: string
  /** ACP agent id override for prewarm (avoids racing app-settings persistence). */
  acpAgentId?: string
}

// --- Model selection ---

export interface ModelOption {
  providerName?: string
  id: string
  name: string
  description: string
  /** Provider the id routes through, for harnesses that address a model as provider + id (dsh). */
  provider?: string
  /** Provider-reported maximum context tokens when the harness exposes it. */
  contextWindow?: number
  /** Windows the model can switch to. The picker appears only when this has more than one. */
  contextWindows?: number[]
  resolvedModel?: string
  isDefault?: boolean
  supportsEffort?: boolean
  supportedEffortLevels?: ('low' | 'medium' | 'high' | 'xhigh' | 'max')[]
  supportsAdaptiveThinking?: boolean
  supportsFastMode?: boolean
  supportsAutoMode?: boolean
  supportedReasoningEfforts?: ReasoningEffortOption[]
  defaultReasoningEffort?: CodexReasoningEffort
  /** Multi-agent runtime advertised by Codex 149. */
  multiAgentVersion?: 'disabled' | 'v1' | 'v2' | null
  /** Informational retirement timestamp from the model upgrade catalog. */
  retirementAt?: number | null
  /** App-server service tiers available for this model (for example `fast`). */
  serviceTiers?: Array<{ id: string; name: string; description: string }>
  defaultServiceTier?: string | null
  /**
   * Harness-native parameter catalog (e.g. Cursor SDK `ModelParameterDefinition`).
   * Used to rebuild provider-specific model selections (fast / effort / optimize_for).
   */
  parameters?: Array<{
    id: string
    displayName?: string
    values: Array<{ value: string; displayName?: string }>
  }>
}

export const DEFAULT_CONTEXT_WINDOW = 200_000
export const EXTENDED_CONTEXT_WINDOW = 1_000_000
export const CODEX_GPT_5_6_CONTEXT_WINDOW = 272_000

const EXTENDED_CONTEXT_RE = /\[1m\]/i
const CODEX_GPT_5_6_RE = /^gpt-5\.6(?:$|-)/i

export function modelHasExtendedContext(model: { id?: string | null; resolvedModel?: string | null } | null | undefined): boolean {
  if (!model) return false
  return EXTENDED_CONTEXT_RE.test(model.id ?? '') || EXTENDED_CONTEXT_RE.test(model.resolvedModel ?? '')
}

export function resolveModelContextWindow(model: { id?: string | null; resolvedModel?: string | null } | null | undefined): number {
  return modelHasExtendedContext(model) ? EXTENDED_CONTEXT_WINDOW : DEFAULT_CONTEXT_WINDOW
}

function positiveContextWindow(n: number | null | undefined): number | null {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null
}

function modelUsesCodexGpt56Window(model: { id?: string | null; resolvedModel?: string | null }): boolean {
  return [model.id, model.resolvedModel].some((id) => {
    const bareId = id?.split('/').at(-1)
    return bareId ? CODEX_GPT_5_6_RE.test(bareId) : false
  })
}

/**
 * Context ring denominator. Prefer models.dev over a harness row, then a window
 * the running session reported. The Claude 200k/1M constant is only a guess for
 * when nothing else named a window — reported maxTokens can include padding, but
 * they are still more specific than that constant.
 *
 * Priority:
 * 1. Codex GPT-5.6 managed window
 * 2. models.dev `contextWindow` (when `[1m]` is set, at least {@link EXTENDED_CONTEXT_WINDOW})
 * 3. `[1m]` → 1M when catalog missing
 * 4. harness-reported model option window
 * 5. session / detailed-usage maxTokens
 * 6. Claude hardcoded 200k/1M fallback (when `claudeFallback`)
 */
export function resolveRingContextWindow(input: {
  harnessId?: HarnessId | null
  modelId?: string | null
  resolvedModel?: string | null
  catalogContextWindow?: number | null
  harnessContextWindow?: number | null
  sessionContextWindow?: number | null
  detailedMaxTokens?: number | null
  claudeFallback?: boolean
  /**
   * User-selected window that outranks every catalog lookup
   * (e.g. Cursor's `context` model parameter: 300k / 1m).
   */
  selectedContextWindow?: number | null
}): number | null {
  const selected = positiveContextWindow(input.selectedContextWindow)
  if (selected != null) return selected
  const model = { id: input.modelId, resolvedModel: input.resolvedModel }
  if (input.harnessId === 'codex' && modelUsesCodexGpt56Window(model)) {
    return CODEX_GPT_5_6_CONTEXT_WINDOW
  }
  const extended = modelHasExtendedContext(model)
  const catalog = positiveContextWindow(input.catalogContextWindow)
  if (catalog != null) {
    return extended ? Math.max(catalog, EXTENDED_CONTEXT_WINDOW) : catalog
  }
  if (extended) return EXTENDED_CONTEXT_WINDOW
  const harness = positiveContextWindow(input.harnessContextWindow)
  if (harness != null) return harness
  const reported = positiveContextWindow(input.sessionContextWindow)
    ?? positiveContextWindow(input.detailedMaxTokens)
  if (reported != null) return reported
  if (input.claudeFallback) return resolveModelContextWindow(model)
  return null
}

// --- File rewind ---

export interface RewindFilesResult {
  canRewind: boolean
  /** False when the provider can only rewind code together with its conversation. */
  supportsCodeOnly?: boolean
  error?: string
  filesChanged?: string[]
  insertions?: number
  deletions?: number
  forkedSessionId?: string
}

// --- Setup events ---

export type SetupEvent =
  | { type: 'install_output'; data: string }
  | { type: 'install_complete'; code: number }
  | { type: 'install_error'; error: string }

// --- Recent folder ---

export interface RecentFolder {
  id: string          // UUID primary key
  path: string
  name: string        // basename
  lastOpened: string   // ISO timestamp — last user message time or added time
  addedAt: string      // ISO timestamp — set once on first add
  missing?: boolean   // true when the folder path no longer exists on disk
  /**
   * Project-level workspace folders, owned by SuperOne rather than by any
   * harness config file, so claude/codex/acp all see one identical set.
   * Optional: remote-mapped rows from an older node omit it — read with `?? []`.
   */
  extraDirs?: string[]
}

// --- Resource scope ---

export type ResourceScope = 'user' | 'project' | 'claudeai'

// --- Settings provider ---

/**
 * Harness whose settings page can be opened. Every harness qualifies now that
 * session defaults are owned per harness — before that, ACP and OpenCode had no
 * settings of their own and so no page to open.
 */
export type SettingsProvider = HarnessId

// ─── Agent Run Config (automation / unattended runs — all harnesses) ───
//
// Prefer unified field names shared with collab launch config:
//   model, effort, permissionMode, sandboxMode, apiProviderId, acpAgentId
// Codex legacy JSON may still store reasoningEffort / permissionPreset;
// normalize on read (see toAgentView / turnOptions helpers).

export interface ClaudeRunConfig {
  type: 'claude'
  agentName?: string
  model?: string
  effort?: EffortLevel
  permissionMode?: PermissionMode
  sandboxMode?: SandboxMode
  apiProviderId?: string | null
  worktree?: NewSessionWorktreeSelection
}

export interface CodexRunConfig {
  type: 'codex'
  model?: string
  effort?: string
  reasoningEffort?: CodexReasoningEffort
  permissionMode?: PermissionMode
  permissionPreset?: CodexPermissionPreset
  apiProviderId?: string | null
  worktree?: NewSessionWorktreeSelection
}

export interface AcpRunConfig {
  type: 'acp'
  acpAgentId?: string
  model?: string
  effort?: string
  permissionMode?: PermissionMode
  apiProviderId?: string | null
  worktree?: NewSessionWorktreeSelection
}

export interface OpenCodeRunConfig {
  type: 'opencode'
  model?: string
  effort?: string
  permissionMode?: PermissionMode
  apiProviderId?: string | null
  worktree?: NewSessionWorktreeSelection
}

export type AgentRunConfig = ClaudeRunConfig | CodexRunConfig | AcpRunConfig | OpenCodeRunConfig

// ─── Automation ───

export type AutomationScheduleType = 'one-time' | 'recurring' | 'manual'
/** `skipped`: a bot's Home Thread routine that was due while the thread was busy, waiting or in error. */
export type AutomationRunStatus = 'idle' | 'running' | 'completed' | 'error' | 'skipped'

/** Where a bot's routine runs: a fresh background session, or a turn in its Home Thread (a heartbeat). */
export type AutomationRunTarget = 'isolated' | 'home'

export interface DayScheduleEntry {
  day: number
  times: string[]
}

export type MonthlyScheduleEntry = DayScheduleEntry

export interface AutomationSchedule {
  type: AutomationScheduleType
  cron?: string
  crons?: string[]
  runAt?: string
  runAts?: string[]
  preset?: 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom'
  timeOfDay?: string
  timesOfDay?: string[]
  dayOfWeek?: number[]
  weeklySchedules?: DayScheduleEntry[]
  dayOfMonth?: number[]
  monthlySchedules?: MonthlyScheduleEntry[]
  minuteOfHour?: number
  minutesOfHour?: number[]
  summary?: string
}

export interface Automation {
  id: string
  name: string
  prompt: string
  agentConfig: AgentRunConfig
  schedule: AutomationSchedule
  projectPath: string
  enabled: boolean
  lastRunAt?: string
  lastRunStatus?: AutomationRunStatus
  lastRunSessionId?: string
  nextRunAt?: string
  /** A bot's routine (docs/features/bots.md §Working unattended). */
  botId?: string
  runTarget?: AutomationRunTarget
  /** Consecutive failed runs; a bot routine is switched off at ten. */
  failureCount?: number
  createdAt: string
  updatedAt: string
}

export interface CreateAutomationRequest {
  name: string
  prompt: string
  agentConfig: AgentRunConfig
  schedule: AutomationSchedule
  botId?: string
  runTarget?: AutomationRunTarget
}

export interface UpdateAutomationRequest extends Partial<CreateAutomationRequest> {
  enabled?: boolean
}

export type AgentType = AgentRunConfig['type']
export type ApiFormat = 'anthropic' | 'openai_chat' | 'openai_responses'

// --- Plugins ---

export interface PluginManifest {
  name: string
  version?: string
  description: string
  author?: { name: string; email?: string }
  /** Whether the plugin starts enabled with no explicit `enabledPlugins` value (default true). */
  defaultEnabled?: boolean
}

export type PluginInstallPolicy = 'NOT_AVAILABLE' | 'AVAILABLE' | 'INSTALLED_BY_DEFAULT'
export type PluginAuthPolicy = 'ON_INSTALL' | 'ON_USE'

export interface PluginAppSummary {
  id: string
  name: string
  description?: string
  installUrl?: string
  needsAuth: boolean
}

export interface PluginSkillSummary {
  name: string
  displayName?: string
  description: string
  shortDescription?: string
  path: string
  enabled: boolean
}

export interface PluginInfo {
  name: string            // e.g., "code-review"
  marketplace: string     // e.g., "claude-plugins-official"
  key: string             // e.g., "code-review@claude-plugins-official"
  scope: ResourceScope
  description: string
  displayName?: string
  longDescription?: string
  author?: string
  category?: string
  capabilities?: string[]
  websiteUrl?: string
  privacyPolicyUrl?: string
  termsOfServiceUrl?: string
  defaultPrompts?: string[]
  brandColor?: string
  iconPath?: string
  logoPath?: string
  screenshots?: string[]
  enabled?: boolean
  installPolicy?: PluginInstallPolicy
  authPolicy?: PluginAuthPolicy
  version?: string
  installPath: string
  installedAt?: string
  hasCommands: boolean
  hasAgents: boolean
  hasSkills: boolean
  hasHooks: boolean
  /** A Claude Code mod: `hooks/hooks.json` names a hooks module that runs inside the CLI. */
  hasMod?: boolean
  hasMcpServers: boolean
  latestVersion?: string
  hasUpdate: boolean
}

export interface PluginDetail extends PluginInfo {
  apps?: PluginAppSummary[]
  skills?: PluginSkillSummary[]
  mcpServers?: string[]
  mcpServerConfigs?: Record<string, unknown>
  hookEvents?: Record<string, unknown>
  files: SkillFileEntry[]
}

/**
 * A plugin's `userConfig` as a JSON schema SuperOne's schema form draws, and
 * the values saved in user settings (`pluginConfigs[id].options`). Sensitive
 * options live in Claude Code's secure storage and are listed, not edited.
 */
export interface PluginUserConfig {
  schema: { type: 'object'; properties: Record<string, Record<string, unknown>>; required: string[] }
  values: Record<string, unknown>
  sensitive: string[]
}

/** One mod module's hooks and `$` calls, as `claude plugin validate --json` reports them. */
export interface PluginModModule {
  module: string
  /** `event{matcher}` entries, e.g. `tool.call{tool=Bash}`. */
  hooks: string[]
  /** `$.noun.method` entries the module calls. */
  calls: string[]
}

/** What a person should know before enabling a mod. */
export type PluginModFlag =
  /** Hooks `tool.check` / `tool.call`: it can answer a tool call, bypassing the approval prompt. */
  | 'tool-approval'
  /** Hooks `prompt.submit`: it sees and can rewrite every prompt. */
  | 'prompt-submit'

export interface PluginModReview {
  ok: boolean
  modules: PluginModModule[]
  flags: PluginModFlag[]
  errors: string[]
  warnings: string[]
}

/** Scope of a marketplace declaration in settings.json (per Claude Code docs). */
export type MarketplaceScope = 'user' | 'project' | 'local' | 'official'

export interface MarketplacePlugin {
  name: string
  marketplace: string
  key: string              // "name@marketplace"
  description: string
  displayName?: string
  longDescription?: string
  author?: string
  category?: string
  capabilities?: string[]
  websiteUrl?: string
  privacyPolicyUrl?: string
  termsOfServiceUrl?: string
  defaultPrompts?: string[]
  brandColor?: string
  iconPath?: string
  logoPath?: string
  screenshots?: string[]
  enabled?: boolean
  installPolicy?: PluginInstallPolicy
  authPolicy?: PluginAuthPolicy
  installCount?: number
  installed: boolean
  installedScope?: ResourceScope
  marketplaceLastUpdated?: string
  marketplaceSource?: string   // e.g. "github:anthropics/claude-plugins-official" or "directory:/path"
  marketplaceScope?: MarketplaceScope
  version?: string
  hasCommands?: boolean
  hasAgents?: boolean
  hasSkills?: boolean
  hasHooks?: boolean
  hasMcpServers?: boolean
}

export interface MarketplacePluginDetail extends MarketplacePlugin {
  sourcePath: string
  files: SkillFileEntry[]
  mcpServers?: string[]
  mcpServerConfigs?: Record<string, unknown>
  hookEvents?: Record<string, unknown>
}

export interface MarketplaceSourceInfo {
  name: string
  source: 'github' | 'directory' | 'url'
  repo?: string
  path?: string
  url?: string
  installLocation: string
  lastUpdated?: string
}

// --- Skills ---

export interface SkillInfo {
  name: string
  displayName: string
  scope: ResourceScope
  description: string
  argumentHint?: string
  hasConfig: boolean
  builtin?: boolean
  sourcePath: string
  /** Codex runtime enablement; absent for legacy/Claude discovery. */
  enabled?: boolean
}

export interface SkillFileEntry {
  name: string
  isDirectory: boolean
  children?: SkillFileEntry[]
}

export interface SkillDetail extends SkillInfo {
  files: SkillFileEntry[]
}

// --- MCP config ---

export interface McpServerConfig {
  name: string
  type: 'stdio' | 'http' | 'sse'
  scope: ResourceScope
  disabled?: boolean
  // stdio fields
  command?: string
  args?: string[]
  env?: Record<string, string>
  // http fields
  url?: string
  headers?: Record<string, string>
  /** Path Grok re-reads per request. Absolute or `~/`. The secret stays in the file. */
  bearerTokenFile?: string
}

// --- MCP server metadata (from initialize) ---

export interface McpIconInfo {
  src: string
  mimeType?: string
  sizes?: string[]
  theme?: 'light' | 'dark'
}

export interface McpServerMeta {
  name: string
  version?: string
  description?: string
  websiteUrl?: string
  icons?: McpIconInfo[]
  tools?: McpToolInfo[]
}

export interface McpCheckResult {
  status: McpServerInfo[]
  meta: Record<string, McpServerMeta>
}

// --- MCP library ---

export interface McpLibraryEntry {
  name: string
  type: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  description?: string
  icons?: McpIconInfo[]
  savedAt: string
  bundleId?: string
  bundleVersion?: string
}

// --- Session history ---

export interface SessionHistoryEntry {
  sessionId: string
  title: string        // First user message, truncated
  lastActiveAt: string // File modification time
  provider?: HarnessId
  /** ACP agent id when provider is `acp` (e.g. `grok-build`) — drives brand icon. */
  acpAgentId?: string | null
  providerSessionId?: string // Claude Code SDK session UUID / Codex thread id
  selectedModel?: string | null
  gitBranch?: string
  messageCount: number // Total user + assistant messages
  isWorktree?: boolean // true if session was created in a git worktree
  worktreePath?: string // filesystem path to the worktree directory
  isPinned?: boolean   // true if session is pinned by user
  isHidden?: boolean   // true when a system row (collaboration child, scheduled shell) stays out of every list
  /** Finished. Leaves the active list and the pin strip, and sits in that project's Settled group. */
  isSettled?: boolean
  /**
   * The latest completion was marked unread. Omitted when the session is read,
   * or when the host has never stored a receipt (those rows stay read).
   */
  unread?: boolean
  /** Agent-set labels for archive list/search. Omitted when empty. */
  tags?: string[]
  isAutomation?: boolean
  automationId?: string
  /** Parent SuperOne session when this entry was created through session_start. */
  parentSessionId?: string
  continuedFrom?: string | null
  /**
   * Spawn children this page did not include. The sidebar loads them when the
   * row is expanded. Omitted when there are none.
   */
  childCount?: number
  /**
   * Another device started this session through this host's node surface.
   * While it holds control this host only watches. Omitted for local sessions.
   */
  remoteController?: SessionRemoteControllerInfo
  botSource?: SessionBotSource
  botControl?: 'bot' | 'user'
}

export interface SessionBotSource {
  botId: string
  name: string
  avatar?: BotAvatar
  isMain?: boolean
}

/** Who controls a session started on this host by another device. */
export interface SessionRemoteControllerInfo {
  /** Pairing label of the controlling device, or null when it gave none. */
  label: string | null
  /** This host took control back; the device watches until it reconnects. */
  released?: boolean
}

export interface PinnedSessionEntry extends SessionHistoryEntry {
  folderPath: string
  folderName: string
}

export interface SessionContentSearchHit {
  sessionId: string
  title: string
  folderPath: string
  folderName: string
  provider: HarnessId
  acpAgentId?: string
  messageId: string
  role: 'user' | 'assistant'
  snippet: string
  createdAt: string
  score?: number
}

/** One page of a project's settled sessions, plus how many that project has in total. */
export interface SettledSessionPage {
  sessions: PinnedSessionEntry[]
  total: number
}

export interface LoadSessionMessagesResult {
  messages: ChatMessage[]
  cursor: number | null  // Index of earliest loaded message, null if no more
  hasMore: boolean
}

// --- Per-harness global resources ---

export interface ClaudeResources {
  models: ModelOption[]
  account: AccountInfo
  slashCommands: SlashCommandInfo[]
  skills: SlashCommandInfo[]
  commands: SlashCommandInfo[]
  agents: AgentInfo[]
  outputStyles: string[]
}

export interface CodexResources {
  models: ModelOption[]
  prompts: SlashCommandInfo[]
}

export interface OpenCodeAgentOption {
  id: string
  name: string
  description?: string
  /** Optional default model slug (`provider/model`) configured on the agent. */
  modelId?: string | null
}

export interface OpenCodeResources {
  models: ModelOption[]
  agents: OpenCodeAgentOption[]
  commands: SlashCommandInfo[]
}

/** Cached CONNECT payload for the Cursor harness (`@cursor/sdk`). */
export interface CursorResources {
  models: ModelOption[]
  /** From `Cursor.me` when probe succeeds. */
  user?: {
    apiKeyName?: string
    userEmail?: string | null
    userId?: number | null
  } | null
  /** Optional `Cursor.repositories.list` for cloud create. */
  repositories?: Array<{ url: string }>
  /** True while a background re-probe is in flight. */
  probing?: boolean
  /**
   * Model ids hidden from the picker (from cursor-base harness config).
   * Empty = all catalog models enabled.
   */
  disabledModelIds?: string[]
}

/**
 * Cached resources for the DeepSeek Harness (`@deepseek-ai/dsh-*`, in-process
 * Cordis tree). Models are read live from the tree's `ctx.llm` registries and
 * cached here for pickers; permission presets come from `dsh-permission-presets`
 * and are the displayed mode vocabulary for this harness.
 */
export interface DeepseekResources {
  models: ModelOption[]
  /** dsh permission preset vocabulary shown by the mode selector. */
  permissionPresets?: Array<{ id: string; name: string; description?: string | null }>
  /** True while a background re-probe is in flight. */
  probing?: boolean
}

/**
 * DeepSeek harness: whether the agent may pick a model for each subagent it
 * starts, and from which routes. Read when a session is composed, so a change
 * reaches new sessions only.
 */
export interface DshSubagentModelSelection {
  enabled: boolean
  /** Exact provider/model routes offered; empty means none, even when enabled. */
  allowedModels: Array<{ provider: string; model: string }>
}

export interface AcpAgentDescriptor {
  id: string
  name: string
  installed: boolean
  commandPreview: string
}

/** Per-agent model catalog (persisted in harness_resource_cache, refreshed once per app open). */
export interface AcpAgentModelCatalog {
  models: ModelOption[]
  selectedModelId: string | null
  configId: string | null
  updatedAt: string
}

/** Serializable ACP session config option value (select). Nested `options` = option groups. */
export interface AcpConfigSelectValue {
  value?: string
  name?: string
  description?: string | null
  options?: AcpConfigSelectValue[]
}

/** Serializable subset of ACP SessionConfigOption for harness_resource_cache. */
export interface AcpConfigOption {
  id: string
  name: string
  description?: string | null
  category?: string | null
  type: 'select' | 'boolean' | string
  currentValue?: string | boolean | null
  options?: AcpConfigSelectValue[]
}

/**
 * Full per-agent ACP session config snapshot.
 * Prefer this over modelsByAgentId — models/modes are derived from configOptions
 * (with extraModels for agents that expose models outside configOptions, e.g. Grok).
 */
export interface AcpAgentConfigCatalog {
  configOptions: AcpConfigOption[]
  /** Non-standard model list when not present in configOptions. */
  extraModels?: ModelOption[]
  selectedModelId?: string | null
  modelConfigId?: string | null
  /**
   * Non-standard mode list when modes live outside configOptions
   * (Grok x.ai sessionConfig effort options).
   */
  extraModes?: ModelOption[]
  selectedModeId?: string | null
  /**
   * Session-mode config option id when modes use setConfigOption.
   * Explicit `null` = Grok-style effort via session/set_model + `_meta.reasoningEffort`.
   */
  modeConfigId?: string | null
  /** Last known available_commands_update list for this agent. */
  slashCommands?: SlashCommandInfo[]
  updatedAt: string
}

/** Unified session-facing catalog derived from cache (models + modes). */
export interface AcpSessionCatalog {
  configOptions: AcpConfigOption[]
  models: ModelOption[]
  selectedModelId: string | null
  modelConfigId: string | null
  modes: ModelOption[]
  selectedModeId: string | null
  modeConfigId: string | null
  slashCommands: SlashCommandInfo[]
  updatedAt: string
}

export interface AcpResources {
  agents: AcpAgentDescriptor[]
  selectedAgentId: string | null
  /** True while a background re-detect is in flight. */
  detecting?: boolean
  /**
   * @deprecated Prefer configByAgentId. Still written as a derived view for
   * older cache readers; readers should use derive helpers / getCachedAcpCatalog.
   */
  modelsByAgentId?: Record<string, AcpAgentModelCatalog>
  /** Full session configOptions keyed by agent id (grok-build, opencode, …). */
  configByAgentId?: Record<string, AcpAgentConfigCatalog>
}

/**
 * One dsh agent preset — a "mode" the user picks before a session starts.
 *
 * A preset is a whole agent composition, so switching one changes the tool
 * catalog and the system prompt. `broken` carries the registry's activation
 * diagnostic verbatim: such a preset stays on the roster but refuses to mount.
 */
export interface DeepseekPresetInfo {
  id: string
  /** Declared display name, falling back to the id. */
  name: string
  description: string | null
  order: number | null
  broken: string | null
}

/** The roster plus which preset one session currently composes from. */
export interface DeepseekPresetRoster {
  presets: DeepseekPresetInfo[]
  /** The live session's preset, or `null` when it has no agent yet. */
  current: string | null
  /** Whether the session may still switch (it has produced nothing). */
  switchable: boolean
}

export interface HarnessResourcesMap {
  claude: ClaudeResources
  codex: CodexResources
  'acp-grok': AcpResources
  'acp-antigravity': AcpResources
  opencode: OpenCodeResources
  cursor: CursorResources
  dsh: DeepseekResources
}

export type HarnessId = keyof HarnessResourcesMap

// --- Startup data (cached per-harness resources) ---

export interface StartupData {
  cached: {
    claude: ClaudeResources | null
    codex: CodexResources | null
    'acp-grok': AcpResources | null
    'acp-antigravity': AcpResources | null
    opencode?: OpenCodeResources | null
    cursor?: CursorResources | null
    dsh?: DeepseekResources | null
  }
  sandboxCapability: SandboxCapability
  appVersion: string
  /** Which side-by-side app this is. Decided at package time, not derived. */
  variant: AppVariant
  /** Direct installer link for the Alpha build on this platform. */
  alphaDownloadUrl: string
}

// --- Codex experimental integration ---

export type CodexAuthMode = 'auto' | 'chatgpt' | 'apiKey'
export type CodexApprovalMode = 'never' | 'on-request' | 'on-failure' | 'untrusted'
export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type CodexPermissionPreset = 'read-only' | 'default' | 'auto-review' | 'full-access'
export type CodexApprovalsReviewer = 'user' | 'auto_review'

export interface CodexPermissionProfile {
  approvalPolicy: CodexApprovalMode
  approvalsReviewer: CodexApprovalsReviewer
  sandboxMode: CodexSandboxMode
  networkAccessEnabled: boolean
}

export const CODEX_PERMISSION_PRESETS: Record<CodexPermissionPreset, CodexPermissionProfile> = {
  'read-only': {
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandboxMode: 'read-only',
    networkAccessEnabled: false,
  },
  default: {
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandboxMode: 'workspace-write',
    networkAccessEnabled: false,
  },
  'auto-review': {
    approvalPolicy: 'on-request',
    approvalsReviewer: 'auto_review',
    sandboxMode: 'workspace-write',
    networkAccessEnabled: false,
  },
  'full-access': {
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandboxMode: 'danger-full-access',
    networkAccessEnabled: true,
  },
}

export const CODEX_PERMISSION_PROFILE_IDS: Record<CodexPermissionPreset, string> = {
  'read-only': ':read-only',
  default: ':workspace',
  'auto-review': ':workspace',
  'full-access': ':danger-full-access',
}
export const DEFAULT_CODEX_PERMISSION_PRESET: CodexPermissionPreset = 'auto-review'
export const DEFAULT_CODEX_PERMISSION_PROFILE: CodexPermissionProfile =
  CODEX_PERMISSION_PRESETS[DEFAULT_CODEX_PERMISSION_PRESET]

export function isCodexPermissionPreset(value: string | null | undefined): value is CodexPermissionPreset {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CODEX_PERMISSION_PRESETS, value)
}

export interface CodexAuthStatus {
  mode: CodexAuthMode
  resolvedMode: 'chatgpt' | 'apiKey'
  hasEnvApiKey: boolean
  hasSessionApiKey: boolean
  isRunning: boolean
}

export type CodexAccountAuthMode =
  | 'apiKey'
  | 'chatgpt'
  | 'chatgptAuthTokens'
  | 'agentIdentity'
  | 'personalAccessToken'
  | 'amazonBedrock'
  | 'bedrockApiKey'
  | null

/** Actual Codex app-server account state; distinct from the preferred auth mode. */
export interface CodexAccountStatus {
  signedIn: boolean
  authMode: CodexAccountAuthMode
  email: string | null
  planType: string | null
  requiresOpenaiAuth: boolean
}

export interface CodexAccountLoginStartResult {
  type: 'chatgpt' | 'chatgptDeviceCode'
  loginId: string
  authUrl?: string
  verificationUrl?: string
  userCode?: string
}

export interface CodexRateLimitWindow {
  id?: string
  forecast?: UsageForecast
  usedPercent: number
  windowDurationMins: number | null
  resetsAt: number | null
}

export interface CodexMcpOauthLoginResult {
  success: boolean
  error?: string
  /** Present when login returned an authorize URL (headless clients surface this). */
  authorizationUrl?: string
}

/**
 * A remote node's MCP sign-in, waiting on the node's loopback redirect: the
 * client opens the URL and finishes with `codex.completeMcpOauth`.
 */
export interface CodexMcpOauthLoginStart {
  loginId: string
  authorizationUrl: string
}

export type CodexMcpOauthClientRegistration = 'auto' | 'cimd' | 'dcr'

export interface CodexMcpOauthLoginOptions {
  clientRegistration?: CodexMcpOauthClientRegistration
  threadId?: string | null
  scopes?: string[] | null
  timeoutSecs?: number | null
}

export interface CodexMcpResourceReadResult {
  server: string
  uri: string
  contents: unknown[]
  originCallId: string | null
}

export interface CodexExternalAgentItem {
  itemType: string
  description: string
  cwd: string | null
  details?: unknown
}

export interface CodexExternalAgentImportResult {
  successCount: number
  failureCount: number
}

export interface CodexRateLimitResetCredit {
  id: string
  status: 'available' | 'redeeming' | 'redeemed' | 'unknown'
  title: string | null
  description: string | null
  expiresAt: number | null
}

export interface CodexRateLimits {
  quotaKey?: string
  fetchedAt?: number | null
  /** A failed refresh; the last successful reading and its timestamp are retained. */
  error?: string
  primary: CodexRateLimitWindow | null
  secondary: CodexRateLimitWindow | null
  planType: string | null
  resetCredits: number | null
  resetCreditList?: CodexRateLimitResetCredit[]
}

export type CodexRateLimitResetOutcome = 'reset' | 'nothingToReset' | 'noCredit' | 'alreadyRedeemed' | 'unknown'

export interface CodexAccountUsage {
  fetchedAt?: number | null
  error?: string
  lifetimeTokens: number | null
  peakDailyTokens: number | null
  longestRunningTurnSec: number | null
  currentStreakDays: number | null
  longestStreakDays: number | null
  threadUsage?: CodexThreadUsage | null
}

export interface CodexThreadUsageBreakdownGroup {
  model: string | null
  reasoningEffort: string | null
  speed: string | null
  estimatedUsageCreditsMicros: number
  netNewInputTokens: number | null
  cachedInputTokens: number | null
  inputTokens: number | null
  outputTokens: number | null
  totalTokens: number | null
}

export interface CodexThreadUsage {
  threadId: string
  estimatedUsageCreditsMicros: number
  estimatedUsageUsdMicros: number | null
  /** Native billing dollars, independent of the credit estimate; absent/null is unknown. */
  nativeUsageUsdMicros?: number | null
  groups: CodexThreadUsageBreakdownGroup[]
}

export interface CodexServerDiagnostics {
  process: {
    id: number
    residentMemoryBytes: number | null
    physicalFootprintBytes: number | null
  }
  gauges: Array<{ name: string; value: number }>
}

/** Selected managed settings from configRequirements/read; unknown 149+ fields stay available. */
export type CodexAllowDenyRequirement = 'allow' | 'deny'

export interface CodexBrowserUseOriginPolicy {
  access?: CodexAllowDenyRequirement | null
  downloads?: CodexAllowDenyRequirement | null
  uploads?: CodexAllowDenyRequirement | null
  fullCdpAccess?: CodexAllowDenyRequirement | null
  autoReview?: CodexAllowDenyRequirement | null
  persistentApproval?: boolean | null
  accessApprovalLifetime?: 'turn' | 'thread' | null
}

export interface CodexBrowserUseRequirements {
  allowHistoryAccess?: boolean | null
  disableAutoReview?: boolean | null
  allowGlobalPersistentApproval?: boolean | null
  defaultOriginPolicy?: CodexBrowserUseOriginPolicy | null
  origins?: Record<string, CodexBrowserUseOriginPolicy> | null
}

export interface CodexComputerUseRequirements {
  allowLockedComputerUse?: boolean | null
  allowPersistentApproval?: boolean | null
  defaultAppAccess?: CodexAllowDenyRequirement | null
  macos?: {
    bundleIds?: Record<string, CodexAllowDenyRequirement> | null
  } | null
  windows?: {
    aumids?: Record<string, CodexAllowDenyRequirement> | null
    exes?: Array<{
      publisherName: string
      productName: string
      binaryName?: string | null
      access: CodexAllowDenyRequirement
    }> | null
  } | null
}

export interface CodexConfigRequirements {
  [key: string]: unknown
  additionalDeveloperInstructions?: string | null
  allowedApprovalPolicies?: string[] | null
  allowedSandboxModes?: string[] | null
  allowedWebSearchModes?: string[] | null
  allowedPermissionProfiles?: Record<string, boolean> | null
  defaultPermissions?: string | null
  allowManagedHooksOnly?: boolean | null
  allowBrowserAndComputerUse?: boolean | null
  allowAppshots?: boolean | null
  allowRemoteControl?: boolean | null
  browserUse?: CodexBrowserUseRequirements | null
  computerUse?: CodexComputerUseRequirements | null
  inAppBrowser?: {
    allowExternalBrowserSettingsImport?: boolean | null
  } | null
  featureRequirements?: Record<string, boolean> | null
  models?: {
    newThread?: {
      model?: string | null
      modelReasoningEffort?: string | null
      serviceTier?: string | null
    } | null
  } | null
}

export interface ClaudeRateLimitWindow {
  model?: string
  id?: string
  forecast?: UsageForecast
  label: string
  usedPercent: number
  resetsAt: number | null
}

export interface ClaudeExtraUsage {
  usedDollars: number
  limitDollars: number | null
}

/** One of Anthropic's one-off usage-limit reset grants (`cedar_ember`); claimed from Claude Code, not here. */
export interface ClaudeResetGrant {
  resetsLeft: number
  /** Unix seconds after which the grant's resets lapse; `null` when it does not say. */
  expiresAt: number | null
}

export interface ClaudeRateLimits {
  quotaKey?: string
  /** A failed refresh; the last successful reading and its timestamp are retained. */
  error?: string
  windows: ClaudeRateLimitWindow[]
  extraUsage: ClaudeExtraUsage | null
  /** Usable reset grants; absent until the hourly grants read has answered. */
  resetGrants?: ClaudeResetGrant[]
  planType: string | null
  fetchedAt?: number | null
}

export interface ProviderRateLimits extends ClaudeRateLimits {
  title: string
  email?: string | null
  creditBalanceDollars?: number
  /**
   * Signed-in email when this reading already identified a first-party login.
   * Grok fills it from the CLI auth file. Gateway meters leave it unset.
   */
  account?: string | null
}

/** Which subscription meter a session's credential draws on. */
export type RemoteUsageKind = 'claude' | 'codex' | 'provider' | 'acp'

/**
 * One session's subscription meter, shaped once on the host for Remote Control.
 * Every harness (Claude OAuth, Codex ChatGPT, GLM / MiniMax gateways, Grok
 * Build) lands on the same `windows[]`, so the phone renders one gauge and
 * never learns Codex's `primary` / `secondary` shape.
 */
export interface RemoteUsage extends ProviderRateLimits {
  kind: RemoteUsageKind
  /** Signed-in account email when the meter belongs to a first-party login. */
  account: string | null
  /** Codex rate-limit reset credits still redeemable, when the account has any. */
  resetCredits?: number | null
  resetCreditList?: CodexRateLimitResetCredit[]
  /** Codex lifetime / streak stats plus the open thread's credit estimate. */
  codexAccount?: CodexAccountUsage | null
}

/**
 * One Claude credential domain, with identity verified against its own OAuth token.
 *
 * A credential domain is selected with `CLAUDE_SECURESTORAGE_CONFIG_DIR`, which redirects the
 * keychain entry and `.credentials.json`. Managed homes also isolate `CLAUDE_CONFIG_DIR` and
 * link their `projects` directory to the shared transcript root for cross-account resume.
 */
export interface ClaudeAccount {
  accountUuid?: string | null
  isDefault?: boolean
  identityStatus?: 'verified' | 'unavailable' | 'signedOut'
  /** Credential domain directory, or `null` for the CLI's own default login. */
  credentialDir: string | null
  loggedIn: boolean
  /**
   * `accountUuid|orgId`, lowercased — `null` when the account cannot be identified.
   * Plans are org-scoped, so one user with a personal org and a company org is two accounts
   * with two separate usage pools; keying on email alone would merge them.
   */
  identityKey: string | null
  email: string | null
  orgId: string | null
  orgName: string | null
  /** Plan name as the CLI reports it (e.g. "max"), or `null` when signed out. */
  subscriptionType: string | null
  /** Optional CLI transcript path; managed homes share its contents through a directory link. */
  projectsDirectory: string | null
}

/**
 * A session's `apiProviderId` normally names a third-party credential. A non-default Claude
 * account is expressed with this prefix instead, so one field keeps carrying "which credential
 * does this session use" for both kinds without a second session column.
 *
 * The CLI's own login has an explicit `cli` ID. Legacy null follows the active default.
 */
export const CLAUDE_ACCOUNT_PROVIDER_PREFIX = 'claude-account:'
export const CLAUDE_CLI_ACCOUNT_PROVIDER_ID = `${CLAUDE_ACCOUNT_PROVIDER_PREFIX}cli`

export function isClaudeAccountProvider(id: string | null | undefined): boolean {
  return !!id?.startsWith(CLAUDE_ACCOUNT_PROVIDER_PREFIX) && id.length > CLAUDE_ACCOUNT_PROVIDER_PREFIX.length
}

/** `apiProviderId` for a Claude account, or an explicit `cli` ID for the external CLI domain. */
export function claudeAccountProviderId(credentialDir: string | null): string | null {
  return credentialDir ? `${CLAUDE_ACCOUNT_PROVIDER_PREFIX}${credentialDir}` : CLAUDE_CLI_ACCOUNT_PROVIDER_ID
}

/**
 * The credential domain an `apiProviderId` names, or `null` when it is not a Claude account
 * (the default login, or a third-party credential id).
 */
export function claudeAccountCredentialDir(apiProviderId: string | null | undefined): string | null {
  if (!isClaudeAccountProvider(apiProviderId) || apiProviderId === CLAUDE_CLI_ACCOUNT_PROVIDER_ID) return null
  return apiProviderId!.slice(CLAUDE_ACCOUNT_PROVIDER_PREFIX.length) || null
}

export type CodexHookEventName =
  | 'preToolUse'
  | 'postToolUse'
  | 'permissionRequest'
  | 'preCompact'
  | 'postCompact'
  | 'sessionStart'
  | 'sessionEnd'
  | 'userPromptSubmit'
  | 'stop'

export type CodexHookHandlerType = 'command' | 'mcpTool' | 'prompt' | 'agent'

export type CodexHookSource = 'user' | 'project' | 'managed' | 'plugin' | 'unknown'

export type CodexHookTrustStatus = 'trusted' | 'untrusted' | 'unknown'

export interface CodexHookInfo {
  key: string
  eventName: CodexHookEventName
  handlerType: CodexHookHandlerType
  matcher: string | null
  command: string | null
  async: boolean | null
  server: string | null
  tool: string | null
  additionalContextLimit: number | null
  timeoutSec: number
  statusMessage: string | null
  sourcePath: string
  source: CodexHookSource
  pluginId: string | null
  displayOrder: number
  enabled: boolean
  isManaged: boolean
  trustStatus: CodexHookTrustStatus
}

export interface CodexHookGroup {
  cwd: string
  hooks: CodexHookInfo[]
  warnings: string[]
  errors: string[]
}

export interface CodexMarketplaceAddRequest {
  source: string
  refName?: string
  sparsePaths?: string[]
}

export interface CodexMarketplaceAddResult {
  marketplaceName: string
  installedRoot: string
  alreadyAdded: boolean
}

export interface CodexMarketplaceUpgradeError {
  marketplaceName: string
  message: string
}

export interface CodexMarketplaceUpgradeResult {
  selectedMarketplaces: string[]
  upgradedRoots: string[]
  errors: CodexMarketplaceUpgradeError[]
}

export type { AcpGoal, AcpGoalStatus } from './acp-goal'
export type { SessionGoal, SessionGoalStatus } from './session-goal'

export type CodexGoalStatus = 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete'

export interface CodexGoal {
  threadId: string
  objective: string
  status: CodexGoalStatus
  tokenBudget: number | null
  tokensUsed: number
  timeUsedSeconds: number
  createdAt: number
  updatedAt: number
}

export interface CodexSetAuthRequest {
  mode: CodexAuthMode
  apiKey?: string
}

export interface EndpointTestResult {
  endpointId: string
  success: boolean
  status?: number
  error?: string
}

export interface ProviderEndpointTestResponse {
  success: boolean
  results: EndpointTestResult[]
}

/**
 * Which endpoint a discovered relay model belongs on (mirrors platform-registry `EndpointSlot`).
 *
 * Non-video protocols share one endpoint per vendor family, so the family name is the slot. Video
 * wires each own an endpoint — one relay root can expose Sora's `/videos`, Ark's
 * `/contents/generations/tasks` and New API's `/video/generations` at the same time — so a video
 * model names its wire instead.
 */
export type DiscoveredProtocolFamily =
  | 'anthropic'
  | 'openai'
  | 'google'
  | 'elevenlabs'
  | 'openai-video'
  | 'ark-video'
  | 'newapi-video'
  | 'google-video'

/** Opt-in extra wires the discover pass can turn on (Codex Responses, etc.). */
export type DiscoveredExtraProtocol = 'openai-responses'

/**
 * Identified relay/aggregator lineage for a custom provider's site root.
 * `openai-compatible` is the fallback when nothing distinctive matched.
 */
export type RelayKind = 'new-api' | 'one-api' | 'sub2api' | 'openai-compatible'

export interface RelayFingerprint {
  kind: RelayKind
  name?: string
}

/**
 * A model discovered on a relay/aggregator (e.g. NewAPI OpenAI-format `/v1/models` + optional `/api/pricing`).
 * `byFamily` is the source of truth for which wire to enable on; `tasks` is the flattened union for UI filters.
 */
export interface DiscoveredOpenAiModel {
  id: string
  name?: string
  tasks: CapabilityTask[]
  byFamily: Partial<Record<DiscoveredProtocolFamily, CapabilityTask[]>>
}

export interface DiscoverModelsResult {
  models: DiscoveredOpenAiModel[]
  truncated: boolean
  sources: { pricing: 'ok' | 'unavailable'; modelsList: 'ok' | 'unavailable' }
  extras?: DiscoveredExtraProtocol[]
  relay?: RelayFingerprint
}

export interface CodexRunRequest {
  /** Request attribution; omitted for direct user work. */
  parentTurnId?: string
  rootTurnId?: string
  prompt: string
  /**
   * Echoed by Codex as the user item's `clientId`, so timeline copies of this
   * turn can be matched back to the local user message.
   */
  clientMessageId?: string
  model?: string
  reasoningEffort?: CodexReasoningEffort
  permissionPreset?: CodexPermissionPreset
  serviceTier?: string | null
  collaborationMode?: CodexCollaborationMode
  images?: ImageAttachment[]
  threadId?: string
  messageId?: string
  cwd?: string
  additionalDirectories?: string[]
}

export interface CodexRunResult {
  threadId: string | null
  turnId?: string
  finalResponse: string
  usage: CodexUsageInfo | null
  /** Full turn usage summed across every model response and child thread. */
  turnUsage?: UsageInfo
  items: CodexThreadItem[]
}

export type CodexReviewTarget =
  | { type: 'uncommittedChanges' }
  | { type: 'baseBranch'; branch: string }
  | { type: 'commit'; sha: string; title?: string }

export interface CodexReviewRequest {
  target: CodexReviewTarget
  model?: string
  reasoningEffort?: CodexReasoningEffort
  permissionPreset?: CodexPermissionPreset
  serviceTier?: string | null
  threadId?: string
  messageId?: string
  cwd?: string
  additionalDirectories?: string[]
}

export interface CodexCompactRequest {
  model?: string
  permissionPreset?: CodexPermissionPreset
  serviceTier?: string | null
  threadId?: string
  messageId?: string
  cwd?: string
  additionalDirectories?: string[]
}

// --- Update events ---

export type UpdateEvent =
  | { type: 'checking' }
  | { type: 'available'; version: string; releaseNotes?: string }
  | { type: 'not-available' }
  /** App binary and/or post-app harness pre-fetch progress. */
  | {
      type: 'download-progress'
      percent: number
      phase?: 'app' | 'harness'
      harnessId?: string
    }
  /** App + enabled harness pins ready — safe to Restart. */
  | { type: 'downloaded'; version: string }
  /** App binary ready but harness pre-fetch failed — Restart blocked. */
  | { type: 'harness-error'; version: string; message: string }
  | { type: 'error'; message: string }
  /**
   * macOS bridge build: this app runs under a retired bundle id and Squirrel
   * cannot install the new-id build over it, so the user installs it by hand.
   * `version` is the new-id release the manifest currently offers (null until
   * the manifest has been read); `path` is the downloaded installer.
   */
  | { type: 'identity-migration'; stage: 'required'; version: string | null }
  | { type: 'identity-migration'; stage: 'downloading'; version: string; percent: number }
  | { type: 'identity-migration'; stage: 'downloaded'; version: string; path: string }
  | { type: 'identity-migration'; stage: 'error'; version: string | null; message: string }

// --- Bash output events ---

export interface BashOutputEvent {
  toolUseId: string
  content: string
  finished: boolean
}

// --- API Provider types ---

export type ProviderCategory = 'model_provider' | 'cloud_platform' | 'aggregator' | 'proxy_service' | 'custom'

export type ModelBucket = 'default' | 'fable' | 'opus' | 'sonnet' | 'haiku' | 'subagent'

export const MODEL_BUCKETS: ModelBucket[] = ['default', 'fable', 'opus', 'sonnet', 'haiku', 'subagent']

export interface ProviderModelSlot {
  id: string
  name?: string
  description?: string
}

export type ProviderModelEnv = Partial<Record<ModelBucket, ProviderModelSlot>>

export interface RemoteActiveProvider {
  id: string
  name: string
  presetKey: string | null
  modelEnv: ProviderModelEnv
  forcedEffort: EffortLevel | 'auto' | null
}

export const BUCKET_ENV_KEYS: Record<ModelBucket, { id: string; name?: string; desc?: string }> = {
  default: { id: 'ANTHROPIC_MODEL' },
  fable: {
    id: 'ANTHROPIC_DEFAULT_FABLE_MODEL',
    name: 'ANTHROPIC_DEFAULT_FABLE_MODEL_NAME',
    desc: 'ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION',
  },
  opus: {
    id: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
    name: 'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
    desc: 'ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION',
  },
  sonnet: {
    id: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
    name: 'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME',
    desc: 'ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION',
  },
  haiku: {
    id: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    name: 'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME',
    desc: 'ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION',
  },
  subagent: { id: 'CLAUDE_CODE_SUBAGENT_MODEL' },
}

export function parseProviderModelEnv(raw: string | undefined): ProviderModelEnv {
  try {
    const obj = JSON.parse(raw || '{}') as Record<string, unknown>
    const result: ProviderModelEnv = {}
    for (const bucket of MODEL_BUCKETS) {
      const slot = obj[bucket]
      if (slot && typeof slot === 'object' && 'id' in slot && typeof (slot as { id: unknown }).id === 'string') {
        result[bucket] = slot as ProviderModelSlot
      }
    }
    return result
  } catch {
    return {}
  }
}

export function expandProviderModelEnv(modelEnv: ProviderModelEnv): Record<string, string> {
  const env: Record<string, string> = {}
  for (const bucket of MODEL_BUCKETS) {
    const slot = modelEnv[bucket]
    if (!slot?.id) continue
    const keys = BUCKET_ENV_KEYS[bucket]
    env[keys.id] = slot.id
    if (keys.name && slot.name) env[keys.name] = slot.name
    if (keys.desc && slot.description) env[keys.desc] = slot.description
  }
  return env
}

/**
 * Claude Code reads a trailing `[1m]` on a model id as "enable the 1M-context
 * beta": it drops the suffix off the wire id and adds
 * `anthropic-beta: context-1m-2025-08-07`. SuperOne never parses it — the
 * suffix is carried verbatim from the mapping slot / model catalog to the SDK.
 * Catalog ids never carry it, so match on the base id.
 */
export const ONE_M_SUFFIX = '[1m]'

export function hasOneM(id: string): boolean {
  return id.endsWith(ONE_M_SUFFIX)
}

export function stripOneM(id: string): string {
  return hasOneM(id) ? id.slice(0, -ONE_M_SUFFIX.length) : id
}

const MODEL_MAPPING_ENV_IDS: readonly string[] = MODEL_BUCKETS.map((bucket) => BUCKET_ENV_KEYS[bucket].id)

/** True when the env expands a {@link ProviderModelEnv} — i.e. a third-party slot mapping is live. */
export function hasProviderModelMappingEnv(env: Record<string, string | undefined> | undefined | null): boolean {
  if (!env) return false
  return MODEL_MAPPING_ENV_IDS.some((key) => !!env[key])
}

/** Which mapping slot a Claude catalog id falls into (`opus[1m]` and `opus` share one). */
export function claudeIdToBucket(id: string): ModelBucket {
  const lower = id.toLowerCase()
  if (lower.includes('fable')) return 'fable'
  if (lower.includes('opus')) return 'opus'
  if (lower.includes('sonnet')) return 'sonnet'
  if (lower.includes('haiku')) return 'haiku'
  return 'default'
}

/**
 * The model id handed to the Claude SDK when a provider model mapping is live.
 *
 * Under a mapping the session model is only a *slot selector* (`opus` picks
 * whatever `ANTHROPIC_DEFAULT_OPUS_MODEL` points at), so the 1M decision belongs
 * to the slot id — the credential editor's 1M toggle stores `qwen3.8-max[1m]`.
 * Two catalog shapes defeat that when passed through verbatim:
 *
 * - `default` (and any `[1m]` alias row): Claude Code expands it to `opus[1m]`
 *   and re-attaches the suffix to the substituted id (`kimi-for-coding[1m]`),
 *   which goes out as the `context-1m` beta. Providers key 1M entitlement off
 *   that header, so a 256K plan answers 401 even though the slot id is right.
 * - A full id such as `claude-fable-5-1[1m]`: the env mapping only rewrites
 *   aliases, so the Anthropic id reaches the provider untouched and is rejected.
 *
 * So the session model is folded onto its bucket: `opus` / `sonnet` / `haiku`
 * become the plain alias when that slot is set, everything else becomes the
 * `ANTHROPIC_MODEL` slot id itself (`opus` when only that slot exists). Slot ids
 * are untouched: one the user explicitly set to `[1m]` still reaches the
 * harness verbatim. Without a mapping the id passes through unchanged.
 */
export function resolveMappedClaudeModelId(
  model: string | undefined,
  env: Record<string, string | undefined> | undefined | null,
): string | undefined {
  if (!model || !env || !hasProviderModelMappingEnv(env)) return model
  const bucket = claudeIdToBucket(model)
  if (bucket !== 'default' && env[BUCKET_ENV_KEYS[bucket].id]) return bucket
  const defaultSlot = env[BUCKET_ENV_KEYS.default.id]
  if (defaultSlot) return defaultSlot
  if (env[BUCKET_ENV_KEYS.opus.id]) return 'opus'
  return stripOneM(model)
}

// Consumer-facing capability, orthogonal to wire protocol. See @superone/shared/platform-registry.
export type CapabilityTask = 'chat' | 'image' | 'video' | 'tts' | 'asr' | 'decision'

export interface MediaProviderStatus {
  id: string
  label: string
  providerLabel?: string
  kind: string
  categories: string[]
  defaultModel: string
  models: { id: string; label: string }[]
  apiKeyEnv?: string
  baseURL?: string
  custom: boolean
  hasKey: boolean
  hasEnvKey: boolean
}

/** The part of a `MediaProviderStatus` a viewer needs to name a provider or model. */
export type MediaProviderLabel = Pick<MediaProviderStatus, 'id' | 'label' | 'providerLabel' | 'models'>

export type ListMediaProvidersResponse = { providers: MediaProviderLabel[] } | { error: string }

export interface UpsertMediaProviderRequest {
  id?: string
  label: string
  baseURL: string
  models: string[]
  kind?: 'openai-compatible' | 'google'
}

/** Read-aloud request. The main process picks the bound TTS provider and voice. */
export interface SpeechSpeakRequest {
  text: string
  /** Chat message id. When set, the finished audio is kept for replay. */
  messageId?: string
}

/** One playable piece pushed while read-aloud is still generating. */
export interface SpeechSpeakClip {
  mediaType: string
  audioBase64: string
  /** Set when `audioBase64` is raw signed-16-bit little-endian mono PCM. */
  sampleRate?: number
}

export type SpeechSavedResult =
  | { ok: true; clips: Array<{ mediaType: string; audioBase64: string }> }
  | { ok: false; error: string }

export interface SpeechVoiceOption {
  id: string
  label: string
}

/** Voices the bound speech provider can use, plus the choice Settings will apply. */
export interface SpeechVoiceCatalog {
  credentialId: string
  voices: SpeechVoiceOption[]
  defaultVoice: string
  selectedVoice: string
  /** Account voices could not be loaded, so `voices` is the built-in fallback. */
  fallback?: boolean
  /** The provider accepts a voice id that is not in `voices`. */
  customVoice?: boolean
}

export type SpeechVoiceCatalogResult =
  | SpeechVoiceCatalog
  | { error: 'unconfigured' | 'failed' }

export type SpeechVoicePreviewResult =
  | { ok: true; mediaType: string; audioBase64: string }
  | { ok: false; error: 'unconfigured' | 'unavailable' | 'invalid' | 'not-found' | 'no-preview' | 'failed' }

export type SpeechSpeakResult =
  | { ok: true; mediaType: string; audioBase64?: string; truncated?: boolean }
  | { ok: false; error: string; cancelled?: boolean }

export interface ProcessMetricLite {
  pid: number
  type: string
  name?: string
  serviceName?: string
  cpu: { percentCPUUsage: number; idleWakeupsPerSecond: number }
  memory: { workingSetSize: number; peakWorkingSetSize: number }
}

export interface AppMetricsSnapshot {
  selfPid: number
  logicalCpuCount: number
  metrics: ProcessMetricLite[]
}

// --- IPC channel constants ---

export interface SaveWidgetTemplateRequest {
  id: string
  title: string
  code: string
  description?: string
  inputSchema?: Record<string, unknown>
  layout?: WidgetLayout
  scope: 'project' | 'user'
}

export interface SavedWidgetTemplate {
  id: string
  scope: 'project' | 'user'
  version: number
}

/**
 * The session a window converted by "Convert to Mini Window" is showing.
 * `null` on the wire means the window is (back) in full-app mode.
 */
export interface WindowMiniMode {
  projectPath: string
  sessionId: string
  title?: string
}

/** Minimum width of a single chat column, shared by the app layout and mini windows. */
export const MIN_CHAT_WIDTH = 360

/** The window a converted session folds down to. Shared so the renderer can aim at it. */
export const MINI_WINDOW_SIZE = {
  width: MIN_CHAT_WIDTH,
  height: 640,
  minWidth: MIN_CHAT_WIDTH,
  minHeight: 480,
} as const

/**
 * One beat of the mini-window fold. The renderer measures its own layout and emits the
 * beats; main only plays them, so panel widths never have to be known outside the shell.
 * Deltas are signed px; `height` is absolute (the last beat drops to mini height).
 */
export interface WindowFoldStep {
  durationMs: number
  widthDelta?: number
  height?: number
}

export const AgentIpcChannels = {
  // App-level channels
  CONNECT_CLAUDE: 'app:connect-claude',
  CONNECT_CODEX: 'app:connect-codex',
  CONNECT_OPENCODE: 'app:connect-opencode',
  CONNECT_CURSOR: 'app:connect-cursor',
  CONNECT_DEEPSEEK: 'app:connect-deepseek',
  DEEPSEEK_TRAJECTORY: 'app:deepseek-trajectory',
  DEEPSEEK_TRAJECTORY_PAGE: 'app:deepseek-trajectory-page',
  DEEPSEEK_TRAJECTORY_PAYLOAD: 'app:deepseek-trajectory-payload',
  DEEPSEEK_TRAJECTORY_WATCH: 'app:deepseek-trajectory-watch',
  DEEPSEEK_TRAJECTORY_CHANGED: 'app:deepseek-trajectory-changed',
  SWARM_BOARD_READ: 'app:swarm-board-read',
  SWARM_BOARD_WATCH: 'app:swarm-board-watch',
  SWARM_BOARD_CHANGED: 'app:swarm-board-changed',
  SAVE_TEXT_AS: 'app:save-text-as',
  DEEPSEEK_PRESETS: 'app:deepseek-presets',
  SET_CURSOR_API_KEY: 'app:set-cursor-api-key',
  GET_CURSOR_AUTH_STATUS: 'app:get-cursor-auth-status',
  CURSOR_LIST_AGENTS: 'app:cursor-list-agents',
  CURSOR_LIST_RUNS: 'app:cursor-list-runs',
  CURSOR_ARCHIVE_AGENT: 'app:cursor-archive-agent',
  CURSOR_UNARCHIVE_AGENT: 'app:cursor-unarchive-agent',
  CURSOR_DELETE_AGENT: 'app:cursor-delete-agent',
  CURSOR_LIST_ARTIFACTS: 'app:cursor-list-artifacts',
  CURSOR_DOWNLOAD_ARTIFACT: 'app:cursor-download-artifact',
  CURSOR_LIST_REPOSITORIES: 'app:cursor-list-repositories',
  CURSOR_UPDATE_BASE_CONFIG: 'app:cursor-update-base-config',
  GET_CURSOR_BASE_CONFIG: 'app:get-cursor-base-config',
  CURSOR_GET_AGENT: 'app:cursor-get-agent',
  CURSOR_LIST_MESSAGES: 'app:cursor-list-messages',
  CURSOR_GET_RUN: 'app:cursor-get-run',
  CURSOR_CANCEL_RUN: 'app:cursor-cancel-run',
  CURSOR_SDK_LOGIN: 'app:cursor-sdk-login',
  CURSOR_SDK_LOGOUT: 'app:cursor-sdk-logout',
  CURSOR_SDK_AUTH_STATUS: 'app:cursor-sdk-auth-status',
  CURSOR_GET_USAGE: 'app:cursor-get-usage',
  CURSOR_LIST_SLASH_ITEMS: 'app:cursor-list-slash-items',
  GET_STARTUP_DATA: 'app:get-startup-data',
  GET_APP_METRICS: 'app:get-app-metrics',
  SELECT_FOLDER: 'app:select-folder',
  GET_RECENT_FOLDERS: 'app:get-recent-folders',
  ADD_RECENT_FOLDER: 'app:add-recent-folder',
  REMOVE_RECENT_FOLDER: 'app:remove-recent-folder',
  GET_PROJECT_ID: 'app:get-project-id',
  OPEN_FOLDER: 'app:open-folder',
  OPEN_TMP_FOLDER: 'app:open-tmp-folder',
  CACHE_IMAGE: 'app:cache-image',
  RESOLVE_FAVICON: 'app:resolve-favicon',
  RESOLVE_SITE_IDENTITY: 'app:resolve-site-identity',
  RESOLVE_LINK_PREVIEW: 'app:resolve-link-preview',
  CACHE_FAVICON: 'app:cache-favicon',
  CLOSE_PROJECT: 'app:close-project',
  SETUP_CHECK_CLAUDE: 'app:setup-check-claude',
  SETUP_INSTALL_CLAUDE: 'app:setup-install-claude',
  SETUP_EVENT: 'app:setup-event',
  CODEX_LIST_MODELS: 'codex:list-models',
  CODEX_GET_AUTH_STATUS: 'codex:get-auth-status',
  CODEX_SET_AUTH: 'codex:set-auth',
  CODEX_GET_ACCOUNT_STATUS: 'codex:get-account-status',
  CODEX_ACCOUNT_LOGIN_START: 'codex:account-login-start',
  CODEX_ACCOUNT_LOGIN_CANCEL: 'codex:account-login-cancel',
  CODEX_ACCOUNT_LOGOUT: 'codex:account-logout',
  CODEX_GET_RATE_LIMITS: 'codex:get-rate-limits',
  CODEX_GET_ACCOUNT_USAGE: 'codex:get-account-usage',
  CODEX_GET_SERVER_DIAGNOSTICS: 'codex:get-server-diagnostics',
  CODEX_GET_CONFIG_REQUIREMENTS: 'codex:get-config-requirements',
  CODEX_CONSUME_RATE_LIMIT_RESET: 'codex:consume-rate-limit-reset',
  CODEX_READ_VOICE_SETTINGS: 'codex:read-voice-settings',
  CODEX_WRITE_VOICE_SETTINGS: 'codex:write-voice-settings',
  CODEX_MCP_OAUTH_LOGIN: 'codex:mcp-oauth-login',
  CODEX_EXTERNAL_AGENT_DETECT: 'codex:external-agent-detect',
  CODEX_EXTERNAL_AGENT_IMPORT: 'codex:external-agent-import',

  // Claude channels
  CLAUDE_GET_RATE_LIMITS: 'claude:get-rate-limits',
  CLAUDE_LIST_ACCOUNTS: 'claude:list-accounts',
  CLAUDE_SIGN_IN_ACCOUNT: 'claude:sign-in-account',
  CLAUDE_SIGN_OUT_ACCOUNT: 'claude:sign-out-account',
  CLAUDE_REMOVE_ACCOUNT: 'claude:remove-account',
  CLAUDE_SET_DEFAULT_ACCOUNT: 'claude:set-default-account',
  CLAUDE_CANCEL_SIGN_IN: 'claude:cancel-sign-in',

  // Third-party provider usage channels
  PROVIDER_GET_RATE_LIMITS: 'provider:get-rate-limits',
  ACP_GET_RATE_LIMITS: 'acp:get-rate-limits',

  // Agent channels
  PREWARM: 'agent:prewarm',
  START_REALTIME_VOICE: 'agent:start-realtime-voice',
  READY_REALTIME_VOICE: 'agent:ready-realtime-voice',
  STOP_REALTIME_VOICE: 'agent:stop-realtime-voice',
  DOUBAO_VOICE_START: 'agent:doubao-voice-start',
  DOUBAO_VOICE_STOP: 'agent:doubao-voice-stop',
  DOUBAO_VOICE_AUDIO: 'agent:doubao-voice-audio',
  DOUBAO_VOICE_MUTE: 'agent:doubao-voice-mute',
  /** Push: `{ type: 'pcm', pcm: Uint8Array } | { type: 'drop' }`. Not an agent event. */
  DOUBAO_VOICE_PLAYBACK: 'agent:doubao-voice-playback',
  GEMINI_VOICE_START: 'agent:gemini-voice-start',
  GEMINI_VOICE_STOP: 'agent:gemini-voice-stop',
  GEMINI_VOICE_AUDIO: 'agent:gemini-voice-audio',
  /** Push: `{ type: 'pcm', pcm: Uint8Array } | { type: 'drop' }`. Not an agent event. */
  GEMINI_VOICE_PLAYBACK: 'agent:gemini-voice-playback',
  LOAD_REALTIME_TIMELINE: 'agent:load-realtime-timeline',
  GET_REALTIME_TIMELINE: 'agent:get-realtime-timeline',
  SUGGESTED_TASK_LAUNCH_OPTIONS: 'agent:suggested-task-launch-options',
  LAUNCH_SUGGESTED_TASK: 'agent:launch-suggested-task',
  EVENT: 'agent:event',
  SANDBOX_PROBE: 'sandbox:probe',
  LIST_DIRECTORY: 'agent:list-directory',
  LIST_DIRECTORY_FOR_ADD_DIR: 'agent:list-directory-for-add-dir',
  VALIDATE_ADD_DIR: 'agent:validate-add-dir',
  FIND_LINE_NUMBER: 'agent:find-line-number',
  SEARCH_FILES: 'agent:search-files',
  SEARCH_MENTIONS: 'agent:search-mentions',
  ENVIRONMENT_MENTION_CATALOG: 'environment:mention-catalog',

  PLUGINS_RELOAD: 'plugins:reload',

  // Plugins
  PLUGINS_LIST: 'plugins:list',
  PLUGINS_READ: 'plugins:read',
  PLUGINS_READ_FILE: 'plugins:read-file',
  PLUGINS_DELETE: 'plugins:delete',
  PLUGINS_SET_ENABLED: 'plugins:set-enabled',
  PLUGINS_REVIEW_MODS: 'plugins:review-mods',
  PLUGINS_READ_CONFIG: 'plugins:read-config',
  PLUGINS_SAVE_CONFIG: 'plugins:save-config',
  PLUGINS_LIST_MARKETPLACE: 'plugins:list-marketplace',
  PLUGINS_INSTALL: 'plugins:install',
  PLUGINS_UPDATE: 'plugins:update',
  PLUGINS_UPDATE_MARKETPLACE: 'plugins:update-marketplace',
  PLUGINS_ADD_MARKETPLACE: 'plugins:add-marketplace',
  PLUGINS_REMOVE_MARKETPLACE: 'plugins:remove-marketplace',
  PLUGINS_READ_MARKETPLACE: 'plugins:read-marketplace',
  PLUGINS_READ_MARKETPLACE_FILE: 'plugins:read-marketplace-file',
  PLUGINS_GITHUB_STARS: 'plugins:github-stars',
  /** List/search public (or authenticated) GitHub repos under an owner. */
  PLUGINS_GITHUB_SEARCH_REPOS: 'plugins:github-search-repos',
  /** Free-text GitHub repository search (add-project name query). */
  PLUGINS_GITHUB_QUERY_REPOS: 'plugins:github-query-repos',
  /** Authenticated viewer's repos via `gh` (add-project default GitHub list). */
  PLUGINS_GITHUB_LIST_MY_REPOS: 'plugins:github-list-my-repos',

  // Skills
  SKILLS_LIST: 'skills:list',
  /** Project slash skills + commands (remote node or local discovery). */
  SLASH_RESOURCES_LIST: 'skills:slash-resources',
  SKILLS_READ: 'skills:read',
  SKILLS_READ_FILE: 'skills:read-file',
  SKILLS_INSTALL: 'skills:install',
  SKILLS_DELETE: 'skills:delete',
  SKILLS_TOGGLE: 'skills:toggle',

  // Codex skills
  CODEX_SKILLS_LIST: 'codex:skills-list',
  CODEX_SKILLS_READ: 'codex:skills-read',
  CODEX_SKILLS_READ_FILE: 'codex:skills-read-file',
  CODEX_SKILLS_DELETE: 'codex:skills-delete',
  CODEX_SKILLS_TOGGLE: 'codex:skills-toggle',

  // Codex hooks (read-only)
  CODEX_HOOKS_LIST: 'codex:hooks-list',
  CODEX_MCP_STATUS: 'codex:mcp-status',

  // Codex skills change notification (push to renderer)
  CODEX_SKILLS_CHANGED: 'codex:skills-changed',

  // Codex goal

  // Codex marketplace
  CODEX_MARKETPLACE_ADD: 'codex:marketplace-add',
  CODEX_MARKETPLACE_REMOVE: 'codex:marketplace-remove',
  CODEX_MARKETPLACE_UPGRADE: 'codex:marketplace-upgrade',

  // Codex plugins
  CODEX_PLUGINS_LIST: 'codex:plugins-list',
  CODEX_PLUGINS_READ: 'codex:plugins-read',
  CODEX_PLUGINS_READ_FILE: 'codex:plugins-read-file',
  CODEX_PLUGINS_DELETE: 'codex:plugins-delete',
  CODEX_PLUGINS_LIST_MARKETPLACE: 'codex:plugins-list-marketplace',
  CODEX_PLUGINS_INSTALL: 'codex:plugins-install',
  CODEX_PLUGINS_DIRECTORY: 'codex:plugins-directory',
  CODEX_PLUGINS_CATEGORY: 'codex:plugins-category',
  CODEX_PLUGINS_DETAIL: 'codex:plugins-detail',
  CODEX_PLUGINS_SEARCH: 'codex:plugins-search',
  CODEX_PLUGINS_PERSONAL: 'codex:plugins-personal',
  CODEX_PLUGINS_INSTALL_TARGET: 'codex:plugins-install-target',

  // Codex MCP config
  CODEX_MCP_LIST_CONFIG: 'codex:mcp-list-config',
  CODEX_MCP_SAVE_CONFIG: 'codex:mcp-save-config',
  CODEX_MCP_DELETE_CONFIG: 'codex:mcp-delete-config',
  CODEX_MCP_TOGGLE_CONFIG: 'codex:mcp-toggle-config',

  // dsh MCP config
  DSH_MCP_LIST_CONFIG: 'dsh:mcp-list-config',
  DSH_MCP_SAVE_CONFIG: 'dsh:mcp-save-config',
  DSH_MCP_DELETE_CONFIG: 'dsh:mcp-delete-config',
  DSH_MCP_TOGGLE_CONFIG: 'dsh:mcp-toggle-config',
  DSH_PLUGIN_LIST: 'dsh:plugin-list',
  DSH_PLUGIN_INSTALL: 'dsh:plugin-install',
  DSH_PLUGIN_SET_DISABLED: 'dsh:plugin-set-disabled',
  DSH_PLUGIN_UNINSTALL: 'dsh:plugin-uninstall',
  DSH_CLIENT_PLUGIN_LIST: 'dsh:client-plugin-list',
  DSH_PLUGIN_RPC_INVOKE: 'dsh:plugin-rpc-invoke',
  DSH_PLUGIN_RPC_EVENT: 'dsh:plugin-rpc-event',
  DSH_PLUGINS_CHANGED: 'dsh:plugins-changed',

  // MCP config
  MCP_LIST_CONFIG: 'mcp:list-config',
  MCP_SAVE_CONFIG: 'mcp:save-config',
  MCP_DELETE_CONFIG: 'mcp:delete-config',
  MCP_TOGGLE_CONFIG: 'mcp:toggle-config',
  MCP_LIST_TOOL_PERMISSIONS: 'mcp:list-tool-permissions',
  MCP_SET_TOOL_PERMISSION: 'mcp:set-tool-permission',
  MCP_CHECK_SERVERS: 'mcp:check-servers',
  MCP_META_CACHE: 'mcp:meta-cache',
  MCP_PROBE_ICONS: 'mcp:probe-icons',
  MCP_OAUTH_AUTHORIZE: 'mcp:oauth-authorize',

  // MCP library
  MCP_LIST_LIBRARY: 'mcp:list-library',
  MCP_DELETE_LIBRARY_ENTRY: 'mcp:delete-library-entry',

  // MCP bundles (.mcpb)
  MCPB_PREVIEW: 'mcpb:preview',
  MCPB_INSTALL: 'mcpb:install',
  MCPB_UNINSTALL: 'mcpb:uninstall',
  MCPB_LIST: 'mcpb:list',
  MCPB_REVEAL: 'mcpb:reveal',

  // Hooks config (settings.json#hooks)
  HOOKS_LIST: 'hooks:list',
  HOOKS_SAVE: 'hooks:save',
  HOOKS_DELETE: 'hooks:delete',

  CLAUDE_PROJECT_PREFERENCES_GET: 'claude:project-preferences-get',
  CLAUDE_PROJECT_PREFERENCES_SAVE: 'claude:project-preferences-save',

  // Agents
  AGENTS_LIST: 'agents:list',
  AGENTS_READ_FILE: 'agents:read-file',

  // Git
  GIT_BRANCH: 'app:git-branch',
  GIT_INFO: 'app:git-info',
  GIT_IS_REPO: 'app:git-is-repo',
  GIT_INIT: 'app:git-init',
  GIT_LIST_BRANCHES: 'app:git-list-branches',
  GIT_SWITCH_BRANCH: 'app:git-switch-branch',
  GIT_CREATE_BRANCH: 'app:git-create-branch',
  GIT_WORKTREE_EXISTS: 'app:git-worktree-exists',
  GIT_WORKTREE_INFO: 'app:git-worktree-info',
  GIT_ACTIVATE_WORKTREE: 'app:git-activate-worktree',
  GIT_SWITCH_WORKTREE: 'app:git-switch-worktree',
  GIT_CHECKED_OUT_BRANCHES: 'app:git-checked-out-branches',
  GIT_HANDOFF_TO_LOCAL: 'app:git-handoff-to-local',
  GIT_HANDOFF_PREVIEW: 'app:git-handoff-preview',
  GIT_CHECKOUT_SOURCES: 'app:git-checkout-sources',
  GIT_CHECKOUT_SOURCE_BRANCHES: 'app:git-checkout-source-branches',
  GIT_CHECKOUT_FROM_SOURCE: 'app:git-checkout-from-source',
  GIT_CHECKOUT_PROGRESS: 'app:git-checkout-progress',
  GIT_CHECKOUT_CANCEL: 'app:git-checkout-cancel',
  GIT_LOCAL_BRANCH_SOURCES: 'app:git-local-branch-sources',
  GIT_ASSIGN_BRANCH: 'app:git-assign-branch',
  GIT_STATUS_FILES: 'app:git-status-files',
  GIT_LOG: 'app:git-log',
  GIT_MENTION_REFS: 'app:git-mention-refs',
  GIT_MENTION_REFS_BATCH: 'app:git-mention-refs-batch',
  GIT_MENTION_CAPABILITIES: 'app:git-mention-capabilities',
  GIT_REF_STATES: 'app:git-ref-states',
  GIT_FILE_TREE: 'app:git-file-tree',
  GIT_LIST_DIR: 'app:git-list-dir',
  FILE_MOVE: 'app:file-move',
  FILE_COPY_IN: 'app:file-copy-in',
  FILE_MOVE_IN: 'app:file-move-in',
  FILE_DELETE: 'app:file-delete',
  FILE_RENAME: 'app:file-rename',
  FILE_CREATE: 'app:file-create',
  FILE_SHOW_IN_FOLDER: 'app:file-show-in-folder',
  FILE_DOWNLOAD_REMOTE: 'app:file-download-remote',
  FILE_FETCH_REMOTE: 'app:file-fetch-remote',
  SHOW_CONTEXT_MENU: 'app:show-context-menu',
  START_DRAG: 'app:start-drag',
  REMOTE_DRAG_DOWNLOAD_BASE: 'app:remote-drag-download-base',
  PATH_STAT: 'app:path-stat',
  MEDIA_SERVER_PORT: 'app:media-server-port',
  GRANT_PREVIEW_MEDIA: 'app:grant-preview-media',
  CONTENT_ZOOM: 'app:content-zoom',
  BROWSER_ANNOTATE_SHORTCUT: 'app:browser-annotate-shortcut',
  BROWSER_BOOKMARK_SHORTCUT: 'app:browser-bookmark-shortcut',
  BROWSER_NEW_TAB_SHORTCUT: 'app:browser-new-tab-shortcut',
  GLOBAL_SEARCH_SHORTCUT: 'app:global-search-shortcut',
  BROWSER_OPEN_TAB: 'app:browser-open-tab',
  CLOSE_TAB_SHORTCUT: 'app:close-tab-shortcut',
  CLOSE_WINDOW: 'app:close-window',
  ...WINDOW_LAYOUT_IPC_CHANNELS,
  OPEN_SESSION_WINDOW: 'app:open-session-window',
  /** Turn the *sender's own* window into a mini session window (and back). */
  CONVERT_WINDOW_TO_MINI: 'app:convert-window-to-mini',
  RESTORE_WINDOW_FROM_MINI: 'app:restore-window-from-mini',
  /** Push + pull of "is this window currently converted, and onto which session". */
  WINDOW_MINI_MODE_CHANGED: 'app:window-mini-mode-changed',
  GET_WINDOW_MINI_MODE: 'app:get-window-mini-mode',
  DRAG_PREVIEW_START: 'app:drag-preview-start',
  DRAG_PREVIEW_END: 'app:drag-preview-end',
  DRAG_PREVIEW_UPDATE: 'app:drag-preview-update',
  DRAG_PREVIEW_ZONE: 'app:drag-preview-zone',
  SET_WINDOW_ALWAYS_ON_TOP: 'app:set-window-always-on-top',
  SET_WINDOW_CHROME_COLORS: 'app:set-window-chrome-colors',
  GET_THEME: 'app:get-theme',
  SET_THEME: 'app:set-theme',
  THEME_CHANGED: 'app:theme-changed',
  COMPOSER_DRAFTS_GET: 'app:composer-drafts-get',
  COMPOSER_DRAFT_PUBLISH: 'app:composer-draft-publish',
  COMPOSER_DRAFT_CHANGED: 'app:composer-draft-changed',
  RECENT_FOLDERS_CHANGED: 'app:recent-folders-changed',
  OPEN_EXTERNAL_LINK: 'app:open-external-link',
  MOBILE_APP_DOWNLOADS: 'app:mobile-app-downloads',
  CLIPBOARD_READ: 'app:clipboard-read',
  CLIPBOARD_WRITE: 'app:clipboard-write',
  GIT_DIFF_FILE: 'app:git-diff-file',
  REVIEW_GET_PATCH: 'app:review-get-patch',
  REVIEW_GET_SESSION: 'app:review-get-session',
  REVIEW_GET_WORKSPACE: 'app:review-get-workspace',
  REVIEW_GET_FILE_CONTENTS: 'app:review-get-file-contents',
  SESSION_PROJECT: 'app:session-project',
  READ_PROJECT_FILE: 'app:read-project-file',
  STAT_PREVIEW_FILE: 'app:stat-preview-file',
  COMPOSE_USDZ_PREVIEW: 'app:compose-usdz-preview',
  LIST_DEVICE_MODELS: 'app:list-device-models',
  LOAD_DEVICE_MODEL: 'app:load-device-model',
  SAVE_FILE: 'app:save-file',
  /** Bytes of a local Office package. Remote projects stay on the string save. */
  SAVE_FILE_BYTES: 'app:save-file-bytes',
  READ_FILE_AS_DATA_URI: 'app:read-file-as-data-uri',
  STAGE_ATTACHMENT_ORIGINAL: 'app:stage-attachment-original',
  ATTACHMENT_ORIGINAL_STATUS: 'app:attachment-original-status',
  RETRY_ATTACHMENT_ORIGINAL: 'app:retry-attachment-original',
  STAGE_REMOTE_FILE: 'app:stage-remote-file',
  SAVE_FILE_AS: 'app:save-file-as',
  GET_VIDEO_FRAME_INFO: 'app:get-video-frame-info',
  CLIPBOARD_WRITE_IMAGE: 'app:clipboard-write-image',
  BROWSER_FETCH_IMAGE: 'app:browser-fetch-image',
  BROWSER_SAVE_IMAGE: 'app:browser-save-image',
  BROWSER_COPY_IMAGE_AT: 'app:browser-copy-image-at',
  WRITE_IMAGE_FILE: 'app:write-image-file',
  RECOGNIZE_IMAGE_TEXT: 'app:recognize-image-text',
  REVEAL_FILE: 'app:reveal-file',

  // Concurrent session management
  PARK_SESSION: 'agent:park-session',
  ACTIVATE_SESSION: 'agent:activate-session',
  SET_SESSION_FOREGROUND: 'agent:set-session-foreground',

  /** Main → renderer: the user clicked a notification; open this session. */
  NOTIFICATION_ACTIVATE: 'app:notification-activate',

  // Live session snapshots for renderer resync
  GET_LIVE_SNAPSHOTS: 'agent:get-live-snapshots',

  // Session history
  SESSIONS_CHANGED: 'sessions:changed',
  SCHEDULED_SEND_CHANGED: 'sessions:scheduled-send-changed',

  // Additional directories

  // Settings
  SET_FAST_MODE: 'app:set-fast-mode',
  APP_SETTINGS_GET: 'app:settings-get',
  APP_SETTINGS_SAVE: 'app:settings-save',
  APP_SETTINGS_CHANGED: 'app:settings-changed',
  WINDOW_CLOSE_PROMPT: 'app:window-close-prompt',
  WINDOW_CLOSE_PROMPT_RESPOND: 'app:window-close-prompt-respond',
  CHROME_BRIDGE_STATUS: 'app:chrome-bridge-status',
  CHROME_BRIDGE_REVEAL: 'app:chrome-bridge-reveal',
  CHROME_BRIDGE_STATUS_CHANGED: 'app:chrome-bridge-status-changed',
  CHROME_BRIDGE_LIST_BROWSERS: 'app:chrome-bridge-list-browsers',
  CHROME_BRIDGE_OPEN_EXTENSIONS: 'app:chrome-bridge-open-extensions',
  /**
   * Node surface served to controller desktops. It runs while one is paired
   * or a "Pair New Desktop" QR is open (see `remoteNodeAccessEnabled`).
   */
  NODE_HOST_STATUS: 'nodeHost:status',
  /** Devices screen snapshot. Empty unless experimental mesh is on. */
  MESH_REFRESH_DEVICES: 'mesh:refreshDevices',
  MESH_DEVICES_VIEW: 'mesh:devicesView',
  MESH_CREATE: 'mesh:create',
  MESH_LEAVE: 'mesh:leave',
  MESH_SET_GRANTS: 'mesh:setGrants',
  /** What a connected member grants this desktop, read and written on that member. */
  MESH_REMOTE_GRANTS: 'mesh:remoteGrants',
  MESH_SET_REMOTE_GRANTS: 'mesh:setRemoteGrants',
  MESH_REMOVE_MEMBER: 'mesh:removeMember',
  MESH_SET_MEMBER_SUSPENDED: 'mesh:setMemberSuspended',
  MESH_SET_DISABLED_CAPABILITIES: 'mesh:setDisabledCapabilities',
  MESH_START_ADMIT: 'mesh:startAdmit',
  MESH_CANCEL_ADMIT: 'mesh:cancelAdmit',
  MESH_ADMIT_EVENT: 'mesh:admitEvent',
  MESH_JOIN: 'mesh:join',
  MESH_JOIN_SSH_NODE: 'mesh:joinSshNode',
  MESH_SET_MEMBER_BLOCKS: 'mesh:setMemberBlocks',
  MESH_SET_MEMBER_ADMIN: 'mesh:setMemberAdmin',
  MESH_LEAVE_PREVIEW: 'mesh:leavePreview',
  MESH_SWITCH_PROFILE: 'mesh:switchProfile',
  MESH_FORGET_PROFILE: 'mesh:forgetProfile',
  MESH_HANDOVER: 'mesh:handover',
  MESH_SELECT: 'mesh:select',
  MESH_SET_MEMBER_CONTROLLER: 'mesh:setMemberController',
  MESH_SET_WORKER: 'mesh:setWorker',
  MESH_SET_ADMIT_CONTROLLER: 'mesh:setAdmitController',
  NODE_HOST_CONTROLLERS: 'nodeHost:controllers',
  NODE_HOST_REMOVE_CONTROLLER: 'nodeHost:removeController',
  NODE_HOST_SET_CONTROLLER_ENABLED: 'nodeHost:setControllerEnabled',
  /** Take a session another desktop started here back from it. */
  NODE_HOST_RELEASE_SESSION: 'nodeHost:releaseSession',
  /** Push: the controller list or the host status changed. */
  NODE_HOST_CHANGED: 'nodeHost:changed',
  /** Controller QR shown here; a phone paired with the controller scans it. */
  NODE_HOST_PAIRING_START: 'nodeHost:pairingStart',
  NODE_HOST_PAIRING_CONFIRM: 'nodeHost:pairingConfirm',
  NODE_HOST_PAIRING_CANCEL: 'nodeHost:pairingCancel',
  /** Push: {@link ControllerPairingEvent}. */
  NODE_HOST_PAIRING_EVENT: 'nodeHost:pairingEvent',
  /** Development builds: a node pairing code without a phone (`desktop-node-lab`). */
  NODE_HOST_DEV_MINT_CODE: 'nodeHost:devMintCode',
  /** Resolved OS Downloads folder, shown as the placeholder for an unset download directory. */
  APP_DEFAULT_DOWNLOAD_DIR: 'app:default-download-dir',
  DOUBAO_VOICE_SETTINGS_GET: 'app:doubao-voice-settings-get',
  DOUBAO_VOICE_SETTINGS_SET: 'app:doubao-voice-settings-set',
  /** What the session sync zone holds and what a sweep would free; the sweep itself. */
  SYNC_ZONE_USAGE_GET: 'app:sync-zone-usage',
  SYNC_ZONE_RECLAIM: 'app:sync-zone-reclaim',
  SYNC_ZONE_RETRY_HANDOFFS: 'app:sync-zone-retry-handoffs',
  /** Local data sizes for Settings → Storage, and one action from that page. */
  STORAGE_INVENTORY_GET: 'app:storage-inventory',
  STORAGE_ACTION: 'app:storage-action',
  STORAGE_WORKTREES_GET: 'app:storage-worktrees',
  STORAGE_WORKTREES_REMOVE: 'app:storage-worktrees-remove',
  STORAGE_SCAN_CANCEL: 'app:storage-scan-cancel',
  STORAGE_ARCHIVED_PROJECTS_GET: 'app:storage-archived-projects',
  STORAGE_ARCHIVED_PROJECTS_PURGE: 'app:storage-archived-projects-purge',
  LSP_LIST_SERVERS: 'app:lsp-list-servers',
  LSP_FETCH_REGISTRY: 'app:lsp-fetch-registry',
  LSP_FETCH_STARS: 'app:lsp-fetch-stars',
  LSP_DETECT_PROJECT_LANGUAGES: 'app:lsp-detect-project-languages',
  LSP_INSTALL_SERVER: 'app:lsp-install-server',
  LSP_UNINSTALL_SERVER: 'app:lsp-uninstall-server',
  LSP_STOP_WORKSPACE: 'app:lsp-stop-workspace',
  LSP_SEND_MESSAGE: 'app:lsp-send-message',
  LSP_MESSAGE: 'app:lsp-message',
  LSP_STATUS_EVENT: 'app:lsp-status-event',
  /** Stable per-installation id used as the analytics distinct id. */
  APP_INSTALL_ID_GET: 'app:install-id-get',
  /**
   * Read Computer Use TCC status / open permission float.
   * false — status only
   * true | 'guided' — two-step onboarding float
   * 'accessibility' | 'screenRecording' — single-pane float
   */
  COMPUTER_USE_OPEN_PERMISSIONS: 'computer-use:open-permissions',
  /** Restart helper once and re-read TCC / runtime permission status. */
  COMPUTER_USE_RECHECK_PERMISSIONS: 'computer-use:recheck-permissions',
  /** Dismiss the Computer Use permission drag float. */
  COMPUTER_USE_CLOSE_PERMISSION_FLOAT: 'computer-use:close-permission-float',
  /** Resize the permission float to match measured content size. */
  COMPUTER_USE_RESIZE_PERMISSION_FLOAT: 'computer-use:resize-permission-float',
  /** Push live permission status into the drag float. */
  COMPUTER_USE_PERMISSION_STATUS: 'computer-use:permission-status',
  /** Guided float: continue from Accessibility to Screen Recording. */
  COMPUTER_USE_CONTINUE_PERMISSION_STEP: 'computer-use:continue-permission-step',
  /** List currently running apps (for Computer Use always-allow picker). */
  COMPUTER_USE_LIST_RUNNING_APPS: 'computer-use:list-running-apps',
  /** List connected displays that can host Computer Use target windows. */
  COMPUTER_USE_LIST_DISPLAYS: 'computer-use:list-displays',
  /** Connected display topology changed (add/remove/metrics). */
  COMPUTER_USE_DISPLAYS_CHANGED: 'computer-use:displays-changed',
  /** Installed desktop apps catalog (mention popup / search). */
  COMPUTER_USE_LIST_INSTALLED_APPS: 'computer-use:list-installed-apps',
  /** Session-scoped temporary grants from @ desktop-app mentions. */
  COMPUTER_USE_GRANT_SESSION_APPS: 'computer-use:grant-session-apps',
  /** Best-effort app icon data URI for a bundle id (UI only; cached in main). */
  COMPUTER_USE_RESOLVE_APP_ICON: 'computer-use:resolve-app-icon',
  /** Main -> renderer: Computer Use target metadata for the session-owned PiP. */
  COMPUTER_USE_VIEWFINDER_CLAIM: 'computer-use:viewfinder-claim',
  /** Main -> renderer: compressed frame for the current Computer Use target. */
  COMPUTER_USE_VIEWFINDER_FRAME: 'computer-use:viewfinder-frame',
  /** Renderer -> main: focus the active window behind a Computer Use PiP. */
  COMPUTER_USE_VIEWFINDER_FOCUS: 'computer-use:viewfinder-focus',
  /** Renderer -> main: stop capture after the Computer Use PiP loses visibility. */
  COMPUTER_USE_VIEWFINDER_HIDE: 'computer-use:viewfinder-hide',
  /** Renderer -> main: resume a Computer Use PiP explicitly hidden by the user. */
  COMPUTER_USE_VIEWFINDER_RESTORE: 'computer-use:viewfinder-restore',
  /** Renderer -> main: match Computer Use capture pixels to the visible PiP size. */
  COMPUTER_USE_VIEWFINDER_RESIZE: 'computer-use:viewfinder-resize',
  BROWSER_HISTORY_RECORD: 'app:browser-history-record',
  BROWSER_HISTORY_SUGGEST: 'app:browser-history-suggest',
  BROWSER_HISTORY_DELETE: 'app:browser-history-delete',
  BROWSER_CERT_ERROR: 'app:browser-cert-error',
  BROWSER_CERT_PROCEED: 'app:browser-cert-proceed',
  BROWSER_PROFILE_CLEAR_DATA: 'app:browser-profile-clear-data',
  BROWSER_PROFILE_ENSURE_SESSION: 'app:browser-profile-ensure-session',
  /** Main -> renderer: a browser tab started or stopped producing sound. */
  BROWSER_AUDIO_STATE: 'app:browser-audio-state',
  BROWSER_DOWNLOAD_STATE: 'app:browser-download-state',
  BROWSER_DOWNLOAD_LIST: 'app:browser-download-list',
  BROWSER_DOWNLOAD_CANCEL: 'app:browser-download-cancel',
  BROWSER_DOWNLOAD_OPEN: 'app:browser-download-open',
  BROWSER_DOWNLOAD_SHOW_IN_FOLDER: 'app:browser-download-show-in-folder',
  BROWSER_DOWNLOAD_CLEAR: 'app:browser-download-clear',
  APP_SYSTEM_LOCALE: 'app:system-locale',
  APP_LOCALE_CHANGED: 'app:locale-changed',
  APP_ICON_PICK_FILE: 'app:icon-pick-file',
  APP_ICON_SET: 'app:icon-set',
  APP_ICON_RESET: 'app:icon-reset',

  // Usage statistics
  USAGE_QUERY: 'app:usage:query',
  USAGE_COUNTS_QUERY: 'app:usage:counts',
  USAGE_HARNESS_SESSION_RANKS: 'app:usage:harness-session-ranks',
  USAGE_BACKFILL_STATUS: 'app:usage:backfill-status',
  USAGE_BACKFILL_DONE: 'app:usage:backfill-done',

  // Logging
  GET_LOG_PATH: 'app:get-log-path',
  TRACE: 'app:trace',

  // Updater
  UPDATER_EVENT: 'updater:event',
  UPDATER_INSTALL: 'updater:install',
  NOTIFICATION_PRIME: 'notifications:prime',
  UPDATER_CHECK: 'updater:check',
  UPDATER_DOWNLOAD: 'updater:download',
  UPDATER_SIMULATE: 'updater:simulate',
  /** Pull the last updater event so a late/reloaded renderer can catch up. */
  UPDATER_GET_STATE: 'updater:getState',
  /** macOS bundle-id bridge (see UpdateEvent 'identity-migration'). */
  UPDATER_MIGRATION_DOWNLOAD: 'updater:migrationDownload',
  UPDATER_MIGRATION_OPEN_INSTALLER: 'updater:migrationOpenInstaller',
  UPDATER_MIGRATION_REVEAL: 'updater:migrationReveal',

  // File watcher
  FILE_WATCH_START: 'app:file-watch-start',
  FILE_WATCH_STOP: 'app:file-watch-stop',
  GIT_HEAD_WATCH_START: 'app:git-head-watch-start',
  GIT_HEAD_WATCH_STOP: 'app:git-head-watch-stop',
  FILE_CHANGE_EVENT: 'app:file-change-event',
  GIT_HEAD_CHANGE: 'app:git-head-change',

  // Unified AI provider platform (registry + credentials + bindings)
  PLATFORMS_LIST: 'platforms:list',
  PLATFORMS_CREATE_CUSTOM: 'platforms:create-custom',
  PLATFORMS_UPDATE_CUSTOM: 'platforms:update-custom',
  PLATFORMS_DELETE_CUSTOM: 'platforms:delete-custom',
  CREDENTIALS_LIST: 'credentials:list',
  CREDENTIALS_CREATE: 'credentials:create',
  CREDENTIALS_UPDATE: 'credentials:update',
  CREDENTIALS_DELETE: 'credentials:delete',
  BINDINGS_GET: 'bindings:get',
  BINDINGS_SET: 'bindings:set',
  BINDINGS_CLEAR: 'bindings:clear',
  PROVIDERS_TEST_ENDPOINT: 'providers:test-endpoint',
  PROVIDERS_DISCOVER_MODELS: 'providers:discover-models',
  ACP_LIST_AGENTS: 'acp:list-agents',
  /** Refresh ACP agent model catalogs once per app open (uses cache thereafter). */
  ACP_REFRESH_MODELS: 'acp:refresh-models',
  /** Report unsaved editor buffer content for ACP fs/read_text_file. */
  ACP_SET_UNSAVED_BUFFER: 'acp:set-unsaved-buffer',
  /** Observe the sandbox Grok will apply (SuperOne never sets it). Read-only. */
  ACP_GET_SANDBOX: 'acp:get-sandbox',

  // Media generation providers (read-only status derived from image-serving credentials)
  MEDIA_GEN_PROVIDERS: 'mediaGen:providers',
  /** Synthesize speech for a chat reply. Audio arrives on SPEECH_SPEAK_CLIP, then this returns. */
  SPEECH_SPEAK: 'speech:speak',
  /** One audio piece for the in-flight read-aloud. */
  SPEECH_SPEAK_CLIP: 'speech:speak-clip',
  /** Abort the in-flight read-aloud for this window. */
  SPEECH_SPEAK_CANCEL: 'speech:speak-cancel',
  /** Whether this message already has saved read-aloud audio. */
  SPEECH_SPEAK_HAS_SAVED: 'speech:speak-has-saved',
  /** Saved read-aloud audio for one message. */
  SPEECH_SPEAK_SAVED: 'speech:speak-saved',
  /** Saved read-aloud audio for these messages was deleted. */
  SPEECH_CACHE_CLEARED: 'speech:cache-cleared',
  /** Voices for the speech provider Settings will use. */
  SPEECH_LIST_VOICES: 'speech:list-voices',
  /** Play an ElevenLabs voice's preview clip. */
  SPEECH_PREVIEW_VOICE: 'speech:preview-voice',

  // Model catalog (models.dev, local-cached)
  MODEL_CATALOG_GET: 'modelCatalog:get',
  MODEL_CATALOG_REFRESH: 'modelCatalog:refresh',

  // Session Providers (new session_providers table)
  SESSION_PROVIDERS_LIST: 'sessionProviders:list',
  SESSION_PROVIDERS_LIST_BY_HARNESS: 'sessionProviders:list-by-harness',
  SESSION_PROVIDERS_GET: 'sessionProviders:get',
  SESSION_PROVIDERS_GET_BASE: 'sessionProviders:get-base',
  SESSION_PROVIDERS_CREATE: 'sessionProviders:create',
  SESSION_PROVIDERS_UPDATE: 'sessionProviders:update',
  SESSION_PROVIDERS_DELETE: 'sessionProviders:delete',
  /** `@codex` / `@grok` composer list — usable agents only. */
  SESSION_PROVIDERS_MENTION_TARGETS: 'sessionProviders:mention-targets',

  // Bash output watcher
  BASH_OUTPUT_WATCH: 'app:bash-output-watch',
  BASH_OUTPUT_UNWATCH: 'app:bash-output-unwatch',
  BASH_OUTPUT_EVENT: 'app:bash-output-event',
  BASH_OUTPUT_READ_MORE: 'app:bash-output-read-more',
  BASH_OUTPUT_READ_FILE: 'app:bash-output-read-file',

  // Workflow subagent transcripts
  RESOLVE_WORKFLOW_AGENT_TRANSCRIPTS: 'app:resolve-workflow-agent-transcripts',
  READ_WORKFLOW_OUTPUT: 'app:read-workflow-output',
  /** Scan project + user `.grok/workflows/*.rhai` with parsed args. */
  DISCOVER_GROK_WORKFLOWS: 'app:discover-grok-workflows',
  READ_SUBAGENT_TRANSCRIPT: 'app:read-subagent-transcript',

  // Remote control
  REMOTE_CLIENT_REGISTERED: 'remote:client-registered',
  REMOTE_LIST_PAIRED: 'remote:list-paired',
  REMOTE_REMOVE_PAIRED: 'remote:remove-paired',
  REMOTE_SET_PAIRED_ENABLED: 'remote:set-paired-enabled',
  REMOTE_DEVICE_STATUS_CHANGED: 'remote:device-status-changed',
  REMOTE_UPLOAD_PROGRESS: 'remote:upload-progress',
  REMOTE_START_PAIRING: 'remote:start-pairing',
  REMOTE_CONFIRM_PAIRING: 'remote:confirm-pairing',
  REMOTE_CANCEL_PAIRING: 'remote:cancel-pairing',
  REMOTE_PAIRING_CODE_RECEIVED: 'remote:pairing-code-received',
  REMOTE_PAIRING_EXPIRED: 'remote:pairing-expired',
  REMOTE_PAIRING_ALREADY_PAIRED: 'remote:pairing-already-paired',
  REMOTE_GET_RELAY_STATUS: 'remote:get-relay-status',
  REMOTE_GET_LAN_STATUS: 'remote:get-lan-status',
  REMOTE_GET_HOSTNAME: 'remote:get-hostname',
  REMOTE_GET_CONFIG: 'remote:get-config',
  REMOTE_SAVE_CONFIG: 'remote:save-config',
  REMOTE_RELAY_STATUS: 'remote:relay-status',
  REMOTE_LAN_STATUS: 'remote:lan-status',

  WIDGET_IFRAME_READY: 'widget:iframe-ready',
  WIDGET_SAVE_TEMPLATE: 'widget:save-template',

  // Mini-App
  MINIAPP_LIST: 'miniapp:list',
  MINIAPP_OPEN: 'miniapp:open',
  MINIAPP_CLOSE: 'miniapp:close',
  MINIAPP_AUTHORIZE: 'miniapp:authorize',
  MINIAPP_UNAUTHORIZE: 'miniapp:unauthorize',
  BROWSER_AUTOMATION_CALL: 'browser:automation-call',
  BROWSER_AUTOMATION_RESULT: 'browser:automation-result',
  MINIAPP_TOOL_INTERCEPT_OPEN: 'miniapp:tool-intercept-open',
  MINIAPP_TOOL_INTERCEPT_SUBMIT: 'miniapp:tool-intercept-submit',
  MINIAPP_TOOL_INTERCEPT_CANCEL: 'miniapp:tool-intercept-cancel',
  MINIAPP_TOOL_INTERCEPT_CLEAR: 'miniapp:tool-intercept-clear',
  MINIAPP_SHOW_ITEM_IN_FOLDER: 'miniapp:show-item-in-folder',
  MINIAPP_START_DRAG: 'miniapp:start-drag',
  MINIAPP_GET_PRELOAD_PATH: 'miniapp:get-preload-path',
  MINIAPP_HOST_POST_MESSAGE: 'miniapp:host-post-message',
  MINIAPP_HOST_MESSAGE: 'miniapp:host-message',
  /** main → renderer: stdout/stderr and failures of a development MiniApp Host. */
  MINIAPP_HOST_LOG: 'miniapp:host-log',
  MINIAPP_DEV_SERVER: 'miniapp:dev-server',
  MINIAPP_HOST_LIST: 'miniapp:host-list',
  MINIAPP_HOST_STOP: 'miniapp:host-stop',
  MINIAPP_HOST_STATE: 'miniapp:host-state',
  /** main → renderer: a MiniApp Host asks the renderer to perform a host action. */
  MINIAPP_HOST_ACTION: 'miniapp:host-action',
  /** renderer → main: result of one MINIAPP_HOST_ACTION. */
  MINIAPP_HOST_ACTION_RESULT: 'miniapp:host-action-result',
  /** renderer → main: the agent consumed a mini-app's context card. */
  MINIAPP_CONTEXT_CONSUMED: 'miniapp:context-consumed',
  MINIAPP_DETECT_DEV: 'miniapp:detect-dev',
  MINIAPP_PREVIEW: 'miniapp:preview',
  MINIAPP_CONFIRM_INSTALL: 'miniapp:confirm-install',
  MINIAPP_CANCEL_INSTALL: 'miniapp:cancel-install',
  MINIAPP_UNINSTALL: 'miniapp:uninstall',
  MINIAPP_PACK: 'miniapp:pack',
  MINIAPP_GET_INSTALL_META: 'miniapp:get-install-meta',
  MINIAPP_GET_PREAPPROVED: 'miniapp:get-preapproved',
  MINIAPP_SET_PREAPPROVED: 'miniapp:set-preapproved',
  MINIAPP_DEV_APP_READY: 'miniapp:dev-app-ready',
  MINIAPP_DEV_REGISTRY_LIST: 'miniapp:dev-registry:list',
  MINIAPP_DEV_REGISTRY_ADD: 'miniapp:dev-registry:add',
  MINIAPP_DEV_REGISTRY_REMOVE: 'miniapp:dev-registry:remove',
  MINIAPP_DEV_REGISTRY_INSTALL: 'miniapp:dev-registry:install',
  MINIAPP_DEV_REGISTRY_UNINSTALL: 'miniapp:dev-registry:uninstall',
  MINIAPP_DEV_REGISTRY_SET_ENABLED: 'miniapp:dev-registry:set-enabled',
  MINIAPP_DEV_REGISTRY_REVEAL_SOURCE: 'miniapp:dev-registry:reveal-source',

  // Automations
  AUTOMATIONS_LIST: 'automations:list',
  AUTOMATIONS_LIST_ALL: 'automations:list-all',
  AUTOMATIONS_CREATE: 'automations:create',
  AUTOMATIONS_UPDATE: 'automations:update',
  AUTOMATIONS_DELETE: 'automations:delete',
  AUTOMATIONS_RUN_NOW: 'automations:run-now',
  WEBHOOKS_LIST: 'webhooks:list',
  WEBHOOKS_GET: 'webhooks:get',
  WEBHOOKS_CREATE: 'webhooks:create',
  WEBHOOKS_UPDATE: 'webhooks:update',
  WEBHOOKS_DELETE: 'webhooks:delete',
  WEBHOOKS_SET_SECRET: 'webhooks:set-secret',
  WEBHOOKS_DELETE_SECRET: 'webhooks:delete-secret',
  WEBHOOKS_LIST_DELIVERIES: 'webhooks:list-deliveries',
  WEBHOOKS_TEST: 'webhooks:test',
  WEBHOOKS_CHANGED: 'webhooks:changed',
  /** Run lifecycle (running/completed/error) for a single automation. */
  AUTOMATIONS_EVENT: 'automations:event',
  /** List mutation (create/update/delete) — renderer should re-list. Optional projectPath scopes refresh. */
  AUTOMATIONS_CHANGED: 'automations:changed',

  // Terminal
  TERMINAL_CREATE: 'terminal:create',
  TERMINAL_LIST: 'terminal:list',
  TERMINAL_SNAPSHOT: 'terminal:snapshot',
  TERMINAL_WRITE: 'terminal:write',
  TERMINAL_RESIZE: 'terminal:resize',
  TERMINAL_KILL: 'terminal:kill',
  TERMINAL_CLAIM: 'terminal:claim',
  TERMINAL_RELEASE: 'terminal:release',
  TERMINAL_EVENT: 'terminal:event',
  /** Stored "always allow in this project" command rules (settings > Terminal). */
  TERMINAL_COMMAND_RULES_LIST: 'terminal:command-rules:list',
  TERMINAL_COMMAND_RULE_REMOVE: 'terminal:command-rules:remove',

  // Multi-environment / remote node (Main environment host)
  ENVIRONMENT_SESSION_SOURCE: 'environment:sessionSource',
  ENVIRONMENT_SESSION_LINK_METADATA: 'environment:sessionLinkMetadata',
  ENVIRONMENT_SESSION_LINK_TARGET: 'environment:sessionLinkTarget',
  ENVIRONMENT_LIST: 'environment:list',
  ENVIRONMENT_GET_LOCAL_ID: 'environment:getLocalId',
  ENVIRONMENT_WORKSPACE_LIST_DIR: 'environment:workspaceListDir',
  ENVIRONMENT_WORKSPACE_READ_FILE: 'environment:workspaceReadFile',
  /** Remote tool-output / agent-transcript byte-offset tail watch. */
  ENVIRONMENT_WORKSPACE_TAIL_WATCH_START: 'environment:workspaceTailWatchStart',
  ENVIRONMENT_WORKSPACE_TAIL_WATCH_POLL: 'environment:workspaceTailWatchPoll',
  ENVIRONMENT_WORKSPACE_TAIL_WATCH_STOP: 'environment:workspaceTailWatchStop',
  ENVIRONMENT_PAIR_REMOTE: 'environment:pairRemote',
  ENVIRONMENT_CONNECT_FAILOVER: 'environment:connectWithFailover',
  /** Dev-only: probe local remote-node lab (`bun run dev:cli:lab`). */
  ENVIRONMENT_LOCAL_LAB_STATUS: 'environment:localLabStatus',
  /** Dev-only: mint pairing token + pair/connect to local lab. */
  ENVIRONMENT_PAIR_LOCAL_LAB: 'environment:pairLocalLab',
  // Environment management UI (Settings → Environments)
  ENVIRONMENT_LIST_ITEMS: 'environment:listItems',
  ENVIRONMENT_ADD_OVER_SSH: 'environment:addOverSsh',
  /** Install this desktop's CLI on an already-paired node and restart it. */
  ENVIRONMENT_UPGRADE_NODE: 'environment:upgradeNode',
  /** Read local ~/.ssh/config Host aliases for the add-device picker. */
  ENVIRONMENT_LIST_SSH_CONFIG_HOSTS: 'environment:listSshConfigHosts',
  /** Projects for a host (`local` or remote connectionId) — sidebar project list. */
  ENVIRONMENT_LIST_PROJECTS: 'environment:listProjects',
  /** Open/register a project path on a host (local disk or remote project.open). */
  ENVIRONMENT_OPEN_PROJECT: 'environment:openProject',
  /** Unregister a project from a host list (local recents or remote project.remove). */
  ENVIRONMENT_REMOVE_PROJECT: 'environment:removeProject',
  /** Edit Project: rename and/or set the project's workspace folders. */
  ENVIRONMENT_UPDATE_PROJECT: 'environment:updateProject',
  /** List sessions for a remote project (local uses sessions:* DB IPC). */
  ENVIRONMENT_LIST_SESSIONS: 'environment:listSessions',
  /** Cross-project pinned sessions for one environment (sidebar Pinned section). */
  ENVIRONMENT_LIST_PINNED_SESSIONS: 'environment:listPinnedSessions',
  /** Cross-project settled sessions for one environment (sidebar Settled section). */
  ENVIRONMENT_LIST_SETTLED_SESSIONS: 'environment:listSettledSessions',
  /** Cross-project session title search for one environment (`@session`, plain `@`). */
  ENVIRONMENT_SEARCH_SESSIONS: 'environment:searchSessionsByTitle',
  ENVIRONMENT_SEARCH_SESSION_CONTENT: 'environment:searchSessionContent',
  /** Unsent composer drafts, stored in the environment that owns the project. */
  ENVIRONMENT_LIST_DRAFTS: 'environment:listDrafts',
  ENVIRONMENT_LIST_FAILED_REMOTE_SENDS: 'environment:listFailedRemoteSends',
  ENVIRONMENT_SAVE_FAILED_REMOTE_SEND: 'environment:saveFailedRemoteSend',
  ENVIRONMENT_RESOLVE_FAILED_REMOTE_SEND: 'environment:resolveFailedRemoteSend',
  ENVIRONMENT_FAILED_REMOTE_SEND_RESOLVED: 'environment:failedRemoteSendResolved',
  ENVIRONMENT_UPSERT_DRAFT: 'environment:upsertDraft',
  ENVIRONMENT_DELETE_DRAFT: 'environment:deleteDraft',
  ENVIRONMENT_OPEN_DRAFT: 'environment:openDraft',
  ENVIRONMENT_CLOSE_DRAFT: 'environment:closeDraft',
  ENVIRONMENT_DISCONNECT_DRAFT: 'environment:disconnectDraft',
  ENVIRONMENT_PREPARE_DRAFT_OPEN: 'environment:prepareDraftOpen',
  ENVIRONMENT_DRAFT_OPEN_READY: 'environment:draftOpenReady',
  /** Create a session on a remote project (local uses agent:create-session). */
  ENVIRONMENT_CREATE_SESSION: 'environment:createSession',
  ENVIRONMENT_GET_SESSION: 'environment:getSession',
  ENVIRONMENT_SEND_SESSION_MESSAGE: 'environment:sendSessionMessage',
  /** Open a remote session in the chat at a node snapshot (`session.load`) and follow it. */
  ENVIRONMENT_OPEN_REMOTE_SESSION: 'environment:openRemoteSession',
  ENVIRONMENT_READ_TOOL_CHUNK: 'environment:readToolChunk',
  ENVIRONMENT_LOAD_TRANSCRIPT_FOLD: 'environment:loadTranscriptFold',
  ENVIRONMENT_SUBSCRIBE_DETAIL: 'environment:subscribeDetail',
  ENVIRONMENT_UNSUBSCRIBE_DETAIL: 'environment:unsubscribeDetail',
  ENVIRONMENT_INTERRUPT_SESSION: 'environment:interruptSession',
  /** Change a session's durable settings (modes, model, effort, provider), local or remote. */
  ENVIRONMENT_PATCH_SESSION_SETTINGS: 'environment:patchSessionSettings',
  ENVIRONMENT_CALL_SESSION: 'environment:callSession',
  ENVIRONMENT_DISCONNECT_SESSION_CONTROLLER: 'environment:disconnectSessionController',
  ENVIRONMENT_CALL_COMPOSER: 'environment:callComposer',
  ENVIRONMENT_CALL_SESSION_LIST: 'environment:callSessionList',
  ENVIRONMENT_CALL_AUTOMATION: 'environment:callAutomation',
  ENVIRONMENT_CALL_WEBHOOK: 'environment:callWebhook',
  /** Take control of a remote session back after its host released it (Reconnect). */
  ENVIRONMENT_RECLAIM_SESSION_CONTROL: 'environment:reclaimSessionControl',
  /** One op on a session's mod surface (`@superone/shared/mod-ui`), local or remote. */
  ENVIRONMENT_MOD_UI: 'environment:modUi',
  ENVIRONMENT_RENAME_SESSION: 'environment:renameSession',
  ENVIRONMENT_REMOVE_SESSION: 'environment:removeSession',
  ENVIRONMENT_SET_SESSION_UI_FLAGS: 'environment:setSessionUiFlags',
  /** Mark a session's latest completion read or unread, on this desktop or a paired one. */
  ENVIRONMENT_SET_SESSION_READ: 'environment:setSessionRead',
  ENVIRONMENT_FORK_SESSION: 'environment:forkSession',
  ENVIRONMENT_RESPOND_SESSION_PERMISSION: 'environment:respondSessionPermission',
  ENVIRONMENT_RESPOND_SESSION_QUESTION: 'environment:respondSessionQuestion',
  ENVIRONMENT_RESPOND_SESSION_PLAN: 'environment:respondSessionPlan',
  ENVIRONMENT_RESUME_REMOTE_SESSION_EVENTS: 'environment:resumeRemoteSessionEvents',
  /** List directories at an absolute path for the add-project browser. */
  ENVIRONMENT_BROWSE_PATH: 'environment:browsePath',
  /** Clone a git repository onto a host and register it as a project. */
  ENVIRONMENT_CLONE_REPOSITORY: 'environment:cloneRepository',
  ENVIRONMENT_INSPECT_CLONE_DESTINATION: 'environment:inspectCloneDestination',
  /** Main → requesting renderer clone download percent (local host only). */
  ENVIRONMENT_CLONE_PROGRESS: 'environment:cloneProgress',
  ENVIRONMENT_CONNECT: 'environment:connect',
  ENVIRONMENT_DISCONNECT: 'environment:disconnect',
  ENVIRONMENT_FORGET: 'environment:forget',
  /** The name this computer shows for a paired device. */
  ENVIRONMENT_RENAME: 'environment:rename',
  /** The order every client lists environments in. */
  ENVIRONMENT_REORDER: 'environment:reorder',
  /** Installed memory and how much is free right now. */
  ENVIRONMENT_MEMORY: 'environment:memory',
  /** Explicit transient retry (does not unblock auth). */
  ENVIRONMENT_RETRY_NOW: 'environment:retryNow',
  /** Re-pair existing connectionId with a new pairing token (identity-safe). */
  ENVIRONMENT_REPAIR_PAIRING: 'environment:repairPairing',
  /** Re-pair over the stored SSH endpoint; the desktop mints the token itself. */
  ENVIRONMENT_REPAIR_PAIRING_SSH: 'environment:repairPairingOverSsh',
  /** Node QR shown here; a phone paired with the node scans it. */
  ENVIRONMENT_NODE_PAIRING_START: 'environment:nodePairingStart',
  ENVIRONMENT_NODE_PAIRING_CANCEL: 'environment:nodePairingCancel',
  /** Main → renderer push: {@link NodePairingEvent}. */
  ENVIRONMENT_NODE_PAIRING_EVENT: 'environment:nodePairingEvent',
  /** Development builds: pair a node code without a phone (`desktop-node-lab`). */
  ENVIRONMENT_DEV_PAIR_NODE_CODE: 'environment:devPairNodeCode',
  /** Main → renderer supervisor state push. */
  ENVIRONMENT_STATUS_EVENT: 'environment:statusEvent',
  /** A remote session the chat must read again (`EnvironmentHost.onRemoteSessionResync`). */
  ENVIRONMENT_SESSION_RESYNC_EVENT: 'environment:sessionResyncEvent',
  /** A paired machine's project list changed (`EnvironmentHost.onProjectListChanged`). */
  ENVIRONMENT_PROJECTS_CHANGED_EVENT: 'environment:projectsChangedEvent',
  /** Main → renderer SSH probe/install progress push. */
  ENVIRONMENT_INSTALL_PROGRESS: 'environment:installProgress',
  /** Node-local AI provider credentials (masked). */
  ENVIRONMENT_PROVIDER_LIST_CREDENTIALS: 'environment:providerListCredentials',
  /** Claude subscription accounts on the node, not the controller. */
  ENVIRONMENT_CLAUDE_LIST_ACCOUNTS: 'environment:claudeListAccounts',
  ENVIRONMENT_CLAUDE_SET_DEFAULT_ACCOUNT: 'environment:claudeSetDefaultAccount',
  ENVIRONMENT_PROVIDER_CREATE_CREDENTIAL: 'environment:providerCreateCredential',
  ENVIRONMENT_PROVIDER_UPDATE_CREDENTIAL: 'environment:providerUpdateCredential',
  ENVIRONMENT_PROVIDER_DELETE_CREDENTIAL: 'environment:providerDeleteCredential',
  ENVIRONMENT_PROVIDER_LIST_BINDINGS: 'environment:providerListBindings',
  ENVIRONMENT_PROVIDER_SET_BINDING: 'environment:providerSetBinding',
  ENVIRONMENT_PROVIDER_CLEAR_BINDING: 'environment:providerClearBinding',
  ENVIRONMENT_PROVIDER_LIST_CUSTOM_PLATFORMS: 'environment:providerListCustomPlatforms',
  ENVIRONMENT_PROVIDER_UPSERT_CUSTOM_PLATFORM: 'environment:providerUpsertCustomPlatform',
  ENVIRONMENT_PROVIDER_DELETE_CUSTOM_PLATFORM: 'environment:providerDeleteCustomPlatform',
  /** Push desktop credentials → node (Main builds plaintext bundle; renderer never sees secrets). */
  ENVIRONMENT_PROVIDER_PUSH_LOCAL: 'environment:providerPushLocal',
  /** Pull node credentials → desktop (admin). */
  ENVIRONMENT_PROVIDER_PULL_REMOTE: 'environment:providerPullRemote',
  ENVIRONMENT_PROVIDER_LIST_MODELS: 'environment:providerListModels',
  /** A node's agent defaults (`settings.get` / `settings.patch`) and its sandbox probe. */
  ENVIRONMENT_AGENT_SETTINGS_GET: 'environment:agentSettingsGet',
  ENVIRONMENT_AGENT_SETTINGS_PATCH: 'environment:agentSettingsPatch',
  ENVIRONMENT_SANDBOX_PROBE: 'environment:sandboxProbe',
  /** Remote node harness catalog (node:admin). */

  // The four things only the iOS Simulator has: whether this machine has a usable
  // Xcode, which runtimes it installed, Apple's DeviceKit artwork, and making a new
  // simulator. Android has no counterpart to any of them, so they are NOT part of
  // the neutral set below and never will be.
  ENVIRONMENT_IOS_SIMULATOR_STATUS: 'environment:iosSimulatorStatus',
  ENVIRONMENT_IOS_SIMULATOR_RUNTIMES: 'environment:iosSimulatorRuntimes',
  ENVIRONMENT_IOS_SIMULATOR_CHROME: 'environment:iosSimulatorChrome',
  ENVIRONMENT_IOS_SIMULATOR_CREATE: 'environment:iosSimulatorCreate',

  // Devices of any platform — simulators, emulators and phones through one set of
  // channels. Everything the panel does to a device it already has is here; the
  // platform is carried in the device id, and `device/ipc.ts` routes on it.
  // What this machine could still be given. Neutral on purpose: the menu that offers
  // "add a device" offers every platform's path in one list, and only one of them —
  // creating an iOS simulator — is something SuperOne finishes itself.
  ENVIRONMENT_DEVICE_SETUP_OPTIONS: 'environment:deviceSetupOptions',
  ENVIRONMENT_DEVICE_SETUP_OPEN: 'environment:deviceSetupOpen',

  ENVIRONMENT_DEVICE_LIST: 'environment:deviceList',
  ENVIRONMENT_DEVICE_BIND: 'environment:deviceBind',
  ENVIRONMENT_DEVICE_BOOT: 'environment:deviceBoot',
  ENVIRONMENT_DEVICE_DETACH: 'environment:deviceDetach',
  ENVIRONMENT_DEVICE_SHUTDOWN: 'environment:deviceShutdown',
  ENVIRONMENT_DEVICE_RELEASE: 'environment:deviceRelease',
  ENVIRONMENT_DEVICE_INPUT: 'environment:deviceInput',
  ENVIRONMENT_DEVICE_SCREENSHOT: 'environment:deviceScreenshot',
  ENVIRONMENT_DEVICE_RECORD_START: 'environment:deviceRecordStart',
  ENVIRONMENT_DEVICE_RECORD_STOP: 'environment:deviceRecordStop',
  ENVIRONMENT_DEVICE_STREAM_OPEN: 'environment:deviceStreamOpen',
  ENVIRONMENT_DEVICE_STREAM_CLOSE: 'environment:deviceStreamClose',
  ENVIRONMENT_DEVICE_STREAM_PORT: 'environment:deviceStreamPort',
  ENVIRONMENT_DEVICE_STATE: 'environment:deviceState',
  ENVIRONMENT_DEVICE_ENVIRONMENT: 'environment:deviceEnvironment',
  ENVIRONMENT_DEVICE_CONFIGURE: 'environment:deviceConfigure',
  ENVIRONMENT_DEVICE_ENVIRONMENT_CHANGED: 'environment:deviceEnvironmentChanged',
  /** Main -> renderer: the concrete device currently operated by an agent tool. */
  ENVIRONMENT_DEVICE_VIEWFINDER_CLAIM: 'environment:deviceViewfinderClaim',
  ENVIRONMENT_DEVICE_ROTATE_GESTURE: 'environment:deviceRotateGesture',

  // Local desktop harness installation catalog (Settings → Harnesses)
  HARNESS_LIST: 'harness:list',
  HARNESS_ENABLE: 'harness:enable',
  HARNESS_DISABLE: 'harness:disable',
  HARNESS_PROBE: 'harness:probe',
  HARNESS_ENSURE: 'harness:ensure',
  HARNESS_INSTALL_CLI: 'harness:installCli',
  HARNESS_CLI_INSTALL_EVENT: 'harness:cliInstallEvent',
  HARNESS_CHECK_CLI_UPDATES: 'harness:checkCliUpdates',
  /** Main → renderer progress while downloading/extracting a managed runtime. */
  HARNESS_INSTALL_PROGRESS: 'harness:installProgress',
  /** Onboarding: scan PATH for first-party harness CLIs. */
  HARNESS_SCAN_CLI: 'harness:scanCli',
  /**
   * Startup fallback: ensure every enabled managed harness matches the app pin.
   * Progress via HARNESS_INSTALL_PROGRESS. Happy path pre-fetches during update.
   */
  HARNESS_ALIGN_ENABLED: 'harness:alignEnabled',
  /** True when any enabled managed harness is not pin-aligned (skip gate UI if false). */
  HARNESS_NEEDS_ALIGN: 'harness:needsAlign',
  /** Retry harness pre-fetch after a failed atomic update package. */
  UPDATER_RETRY_HARNESS: 'updater:retryHarness',
  /** Remote Skills / MCP via node `skills.*` / `mcp.*` (EnvironmentHost). */
  ENVIRONMENT_LIST_REMOTE_SKILLS: 'environment:listRemoteSkills',
  ENVIRONMENT_GET_REMOTE_SKILL: 'environment:getRemoteSkill',
  ENVIRONMENT_READ_REMOTE_SKILL_FILE: 'environment:readRemoteSkillFile',
  ENVIRONMENT_DELETE_REMOTE_SKILL: 'environment:deleteRemoteSkill',
  ENVIRONMENT_INSTALL_REMOTE_SKILL: 'environment:installRemoteSkill',
  ENVIRONMENT_LIST_REMOTE_MCP_CONFIGS: 'environment:listRemoteMcpConfigs',
  ENVIRONMENT_SAVE_REMOTE_MCP_CONFIG: 'environment:saveRemoteMcpConfig',
  ENVIRONMENT_TOGGLE_REMOTE_MCP_CONFIG: 'environment:toggleRemoteMcpConfig',
  ENVIRONMENT_DELETE_REMOTE_MCP_CONFIG: 'environment:deleteRemoteMcpConfig',
  /** Node harness.resources aggregate (models + skills/commands/agents/prompts). */
  ENVIRONMENT_MCP_APPS_PROVIDER: 'environment:mcpApps.provider',
  MCP_APP_HOST_REQUEST: 'environment:mcpApps.hostRequest',
  MCP_APP_REGISTER_DOCUMENT: 'environment:mcpApps.registerDocument',
  MCP_APP_RELEASE_DOCUMENT: 'environment:mcpApps.releaseDocument',
  MCP_APP_CANCEL_REQUEST: 'environment:mcpApps.cancelRequest',
  /** File entrypoints: which Apps open a file, open it in one, close it. */
  MCP_APP_FILE_HANDLERS: 'environment:mcpApps.fileHandlers',
  MCP_APP_OPEN_FILE: 'environment:mcpApps.openFile',
  MCP_APP_CLOSE_FILE: 'environment:mcpApps.closeFile',
  MCP_APP_THREAD_ENTRYPOINTS: 'environment:mcpApps.threadEntrypoints',
  MCP_APP_OPEN_ENTRYPOINT: 'environment:mcpApps.openEntrypoint',
  MCP_APP_GLOBAL_ENTRYPOINTS: 'environment:mcpApps.globalEntrypoints',
  /** Composer @-mentions from servers that declare `mentions/search`. */
  MCP_APP_MENTION_SEARCH: 'environment:mcpApps.mentionSearch',
  MCP_APP_MENTION_READ: 'environment:mcpApps.mentionRead',
  MCP_APP_TOOLS_SYNC: 'environment:mcpApps.toolsSync',
  MCP_APP_TOOLS_RESPOND: 'environment:mcpApps.toolsRespond',
  MCP_APP_TOOLS_LIST_FOR_SEND: 'environment:mcpApps.toolsListForSend',
  MCP_FORM_PICK_RESOURCES: 'environment:mcpForm.pickResources',
  MCP_FORM_PREVIEW_RESOURCE: 'environment:mcpForm.previewResource',
  /** Sign a View's MCP server in through its harness (browser + optional loopback relay). */
  ENVIRONMENT_MCP_APPS_AUTHENTICATE: 'environment:mcpApps.authenticate',
  ENVIRONMENT_HARNESS_RESOURCES: 'environment:harnessResources',
  /** Node `environment.usage`: the logins on that machine, not this desktop. */
  ENVIRONMENT_USAGE: 'environment:usage',
  /** Node `environment.usageStats`: that machine's Settings → Usage rows. */
  ENVIRONMENT_USAGE_STATS: 'environment:usage-stats',
  /** Node session_providers CRUD. */
  /** Node-side collaboration agent profiles — authoritative agentIds for @-mentions on a remote session. */
  ENVIRONMENT_COLLAB_LIST_PROFILES: 'environment:collabListProfiles',
  /** Other machines and their collaborators for `@agent <env> <name>` in a pane on a connection ('' = this desktop). */
  ENVIRONMENT_AGENT_MENTION_ENVIRONMENTS: 'environment:agentMentionEnvironments',
  /** Agent profiles a remote collaboration child can run on an environmentId (RemoteAgentProfiles). */
  ENVIRONMENT_REMOTE_AGENT_PROFILES: 'environment:remoteAgentProfiles',
  ENVIRONMENT_SESSION_PROVIDERS_LIST: 'environment:sessionProvidersList',
  ENVIRONMENT_SESSION_PROVIDERS_GET: 'environment:sessionProvidersGet',
  ENVIRONMENT_SESSION_PROVIDERS_GET_BASE: 'environment:sessionProvidersGetBase',
  ENVIRONMENT_SESSION_PROVIDERS_CREATE: 'environment:sessionProvidersCreate',
  ENVIRONMENT_SESSION_PROVIDERS_UPDATE: 'environment:sessionProvidersUpdate',
  ENVIRONMENT_SESSION_PROVIDERS_DELETE: 'environment:sessionProvidersDelete',
} as const

export interface NativeContextMenuItemSpec {
  id?: string
  label?: string
  type?: 'normal' | 'separator' | 'submenu'
  enabled?: boolean
  iconDataUrl?: string
  submenu?: NativeContextMenuItemSpec[]
}

export interface FileSearchResult {
  path: string
  isDirectory: boolean
  matchIndices: number[]
  score: number
  rootPath?: string
}

export type MentionSearchItem =
  | { kind: 'file'; path: string; isDirectory: boolean; matchIndices: number[]; score: number; rootPath?: string }
  | { kind: 'agent'; name: string; model: string; matchIndices: number[]; score: number }

export type TerminalStatus = 'running' | 'exited' | 'error'

export interface TerminalSnapshot {
  terminalId: string
  cwd: string
  title: string
  status: TerminalStatus
  cols: number
  rows: number
  lastSeq: number
  ownerDeviceId: string | null
  writableByMe: boolean
  subscriberCount: number
}

/**
 * An agent holds a tab only while the command the user approved is its
 * foreground process (docs/features/terminal-agent-tools.md §5). Cleared when the
 * command exits or the user takes over.
 */
export interface TerminalAgentControl {
  sessionId: string
  command: string
  startedAt: number
}

export interface TerminalListItem {
  terminalId: string
  cwd: string
  /** Project folder this tab belongs to — used to sync desktop/mobile lists. */
  projectPath?: string
  title: string
  status: TerminalStatus
  ownerDeviceId: string | null
  /** Present while an agent session controls the tab's foreground command. */
  agentControl?: TerminalAgentControl | null
  /**
   * Session whose agent opened this tab; absent for user-opened tabs. The tab
   * belongs to that session's activity panel and is hidden from every other
   * session's tools and terminal panel.
   */
  agentSessionId?: string
  /** Opened from the activity panel's launcher; that dock shows it, not the bottom terminal panel. */
  openedInActivity?: boolean
}

export type TerminalErrorCode = 'not_owner' | 'no_terminal' | 'spawn_failed' | 'cwd_invalid'
export type TerminalCommandResultCode = 'not_owner' | 'already_claimed' | 'no_terminal'

export type TerminalEvent =
  | { type: 'terminal_snapshot'; terminalId: string; snapshot: TerminalSnapshot; ansi: string }
  | { type: 'terminal_snapshot_chunk'; terminalId: string; snapshotId: string; index: number; total: number; ansi: string; snapshot?: TerminalSnapshot }
  | { type: 'terminal_output'; terminalId: string; data: string; fromSeq: number; toSeq: number; createdAt: number }
  | { type: 'terminal_owner_changed'; terminalId: string; ownerDeviceId: string | null; writableByMe: boolean }
  | { type: 'terminal_command_result'; requestId: string; ok: boolean; terminalId?: string; code?: TerminalCommandResultCode; message?: string }
  | { type: 'terminal_exited'; terminalId: string; exitCode: number | null; signal: number | null }
  | { type: 'terminal_error'; terminalId: string; code: TerminalErrorCode; message: string }
  /** OSC title from the PTY — the running command, not the cwd basename. */
  | { type: 'terminal_title_changed'; terminalId: string; title: string }
  /** A PTY appeared — desktop tabs and other phones add it without re-listing. */
  | { type: 'terminal_created'; terminalId: string; item: TerminalListItem }
  /** Agent control granted (command started) or released (exited / user took over). */
  | { type: 'terminal_control_changed'; terminalId: string; control: TerminalAgentControl | null; reason: 'granted' | 'command_exited' | 'user_took_over' | 'terminal_exited' }

export interface RemoteEffortOption {
  value: string
  label: string
  description?: string
}

/** Provider-specific catalog projected to Remote Control clients. */
/** One primary-agent row (OpenCode build / plan / general). */
export interface RemoteAgentOption {
  id: string
  name: string
  description?: string
}

/**
 * A session mode that is NOT reasoning effort: ACP `configOptions` modes and
 * DeepSeek presets. Effort-shaped catalogs stay in `efforts` so clients can
 * render them as a slider; these are a discrete pick.
 */
export interface RemoteModeOption {
  id: string
  name: string
  description?: string
  /** DeepSeek reports presets the account cannot enter. */
  disabled?: boolean
}

/** One credential/account the harness can run on. `null` id is the host default. */
export interface RemoteProviderOption {
  id: string | null
  name: string
  brand?: string | null
  /** Favicon for a custom provider the brand registry has no mark for. */
  icon?: string
  /** Which key or account the row stands for, when several share a name. */
  keyName?: string
  /**
   * Claude slot mapping this credential runs under, so a client with no
   * credential store can fold the catalog the way the desktop selector does.
   * Absent or empty means the credential serves the Claude catalog as-is.
   */
  modelEnv?: ProviderModelEnv
}

export interface RemoteSystemInfo {
  /** Host protocol support before a session exists; the chosen account is checked separately. */
  realtimeVoice?: import('./realtime-voice').VoiceCapability
  models?: ModelOption[]
  efforts?: RemoteEffortOption[]
  /** Primary agents; picking one is sent back as `send_message.agent`. */
  agents?: RemoteAgentOption[]
  selectedAgentId?: string | null
  /** Discrete session modes / presets, applied through `set_session_settings`. */
  modes?: RemoteModeOption[]
  selectedModeId?: string | null
  /** What the host calls the mode control — "Mode" for ACP, "Preset" for DeepSeek. */
  modeLabel?: string
  /** Set when the running session cannot change mode (DeepSeek locks after start). */
  modesLocked?: boolean
  modesLockedReason?: string
  /** Credentials this harness can run on. Switching sends `set_session_api_provider_id`. */
  providers?: RemoteProviderOption[]
  selectedProviderId?: string | null
  userSlashCommands?: SlashCommandInfo[]
  slashCommands?: SlashCommandInfo[]
  permissionModes?: string[]
  /** Legacy Codex alias retained for older Remote Control clients. */
  permissionPresets?: string[]
  sandboxModes?: string[]
  /**
   * Whether the *host platform* can sandbox at all — Windows cannot, and a WSL1
   * shell cannot either. A harness-level `harnessSupportsSandbox` check answers
   * a different question, so a client that only asks that one offers a toggle
   * the host would silently coerce back to `off`. Absent means the host predates
   * this and is assumed capable, which is what every macOS host reports anyway.
   */
  sandboxSupport?: SandboxSupportLevel
  account?: unknown
  activeProvider?: RemoteActiveProvider | null
  acpAgentId?: string | null
  /**
   * The host's brand hue for this harness, so a remote shell paints the
   * transcript the colour the user actually chose rather than the built-in
   * default. Null means "no override"; absent means the host predates this.
   */
  brandHue?: number | null
  /**
   * The locale the host resolved for the user. A remote shell has no settings
   * store, so this rides the harness catalog alongside `brandHue` rather than
   * as a second round trip. Absent means the host predates this.
   */
  locale?: Locale
  defaults?: {
    model?: string | null
    effort?: string | null
    permissionMode?: string | null
    /**
     * Sandbox a new session starts in, for the harnesses that own a real toggle.
     * A client configuring a session that does not exist yet has nothing else to
     * read, and `off` would claim the host runs unconfined when it does not.
     */
    sandboxMode?: SandboxMode | null
    /**
     * Codex Fast for new sessions. Not a `serviceTier` id: the tier belongs to
     * whichever model is selected, so the client resolves it against that model
     * rather than pinning an id the next model switch would invalidate.
     */
    fastMode?: boolean | null
    /** Legacy Codex aliases retained for older Remote Control clients. */
    reasoningEffort?: string | null
    permissionPreset?: string | null
  }
  error?: string
}

/**
 * A View operation as a paired device sends it: the View's identity without a session
 * key, which the host derives from the command's checked project and session. Links
 * open on the device and never cross.
 */
export type McpAppDeviceRequest = Exclude<McpAppHostOperation, { operation: 'openLink' }>
  & Pick<McpAppHostRequest, 'appInstanceId' | 'approval'>
  & { messageId: string }

/**
 * One phone diagnostic line: transport and sync facts only, never message
 * content or secrets. `at` is the phone's clock, so lines buffered offline keep
 * their real order.
 */
export type MobileLogEntry = { at: string; tag: string; fields?: Record<string, string | number | boolean | null> }

/**
 * `mine` lists the authenticated user's repositories (needs the `gh` CLI),
 * `owner` lists one account's, `query` is free-text search.
 */
export type GithubRepoSearchMode = 'mine' | 'owner' | 'query'

export interface GithubRepoHit {
  owner: string
  name: string
  fullName: string
  description: string | null
  private: boolean
  stars: number | null
}

export type SearchGithubReposResponse =
  | { repos: GithubRepoHit[]; hasMore?: boolean; /** `gh` missing or logged out. */ unavailable?: boolean }
  | { error: string }

/**
 * Directory-only listing for the add-project browser. `path` is echoed back
 * absolute (the host expands `~` against **its** home), which is what the typed
 * query resolves against.
 */
export type BrowseHostDirectoryResponse =
  | { path: string; entries: Array<{ name: string; path: string }> }
  | { error: string }

/**
 * One row of the host's harness switcher, already ordered and labelled the way
 * the desktop's `ChatSuggestions` shows it: the ACP harness is expanded into
 * one row per agent (so Grok is `Grok Build`, not `Others`), and harnesses the
 * user disabled in the catalog are absent.
 */
export interface RemoteHarnessOption {
  key: string
  provider: HarnessId
  acpAgentId: string | null
  label: string
}

export type ListHarnessOptionsResponse =
  | { options: RemoteHarnessOption[] }
  | { error: string }

/** The host's saved clone parent, shared with the desktop add-project dialog. */
export type DefaultClonePathResponse = { path: string | null } | { error: string }

/** The cloned repository, already registered as a project on the host. */
export type CloneRepositoryResponse = { path: string; name: string } | { error: string }

export interface ReadDesktopFileMetadata {
  mimeType: string
  name: string
  size: number
  modifiedAt: number
}

export type ReadDesktopFileResponse = ReadDesktopFileMetadata & (
  | { ok: true; statOnly: true }
  /** Small text returned in-band; only when the request set `preferInline`. */
  | { ok: true; inline: true; text: string }
  /** Small binary returned in-band over the relay, skipping R2 staging. */
  | { ok: true; inline: true; base64: string }
  | {
      ok: true
      url: string
      expiresAt: number
      encryption?: ShareFileEncryption
    }
)

export interface ReadDesktopFileError {
  ok: false
  error: 'forbidden_path' | 'not_found' | 'too_large' | 'no_session' | 'no_transport' | 'upload_failed' | 'internal_error'
  message?: string
}

/** A video's first frame, cut on the host, plus what the badge over it shows. */
export interface VideoPosterPayload {
  base64: string
  mimeType: string
  width: number
  height: number
  /** Clip length when the container reports one. */
  durationMs?: number
}

/**
 * `poster` is `null` when the host could not decode the clip (an unsupported
 * codec, a path outside its media roots): the phone keeps its icon chip.
 */
export type ReadVideoPosterResponse =
  | (ReadDesktopFileMetadata & { ok: true; poster: VideoPosterPayload | null })
  | ReadDesktopFileError

export type UploadFileError = {
  ok: false
  error: 'forbidden_path' | 'too_large' | 'no_session' | 'no_transport' | 'download_failed' | 'internal_error'
  message?: string
}

export type UploadFileResponse =
  | { ok: true; status: 'saved'; savedPath: string }
  | { ok: true; status: 'need_lan_put'; uploadUrl: string; savedPath: string }
  | { ok: true; status: 'need_r2_put'; uploadUrl: string; key: string; savedPath: string }
  | UploadFileError

/** `upload_file` → a file answering one field of a pending input request. */
export interface InputRequestUploadBinding {
  requestId: string
  field: string
}

export type ComposerOpenResult =
  | { ok: true; requestId: string }
  | { ok: false; error: { code: 'invalid' | 'unsupported' | 'busy' | 'not_found' | 'denied'; message: string } }

/** The legacy widget `requestInput` acknowledgement. */
export type OpenWidgetInputRequestResult = ComposerOpenResult

/** Who opens a form from the desktop renderer; the trusted container supplies it, never the frame. */
export type ComposerSource =
  | { kind: 'widget'; projectPath: string; sessionId: string; messageId: string }
  /** `sessionId` when the container is bound to one; otherwise the app's only authorized local session. */
  | { kind: 'miniapp'; projectDir: string; appId: string; sessionId?: string }

/** `window.environment.callComposer`. `viewId` scopes cancellation to one frame; `localId` is unique within it. */
export interface ComposerOpenRequest {
  source: ComposerSource
  viewId: string
  localId: string
  spec: unknown
  output?: InputRequestOutput
}

export type ComposerOutcomeResult =
  | { state: 'pending' }
  | { state: 'settled'; outcome: SuperOneComposerOutcome }
  /** Never opened by this device, already fetched, or forgotten. */
  | { state: 'unknown' }

/** Pushed only to the device that opened the form; not part of the session's event stream. */
export interface ComposerSettledEvent {
  type: 'composer_settled'
  sessionId: string
  requestId: string
  viewId: string
  localId: string
  outcome: SuperOneComposerOutcome
}

export type UploadFileCompleteResponse =
  | { ok: true; savedPath: string }
  | UploadFileError

export interface PairedDevice {
  id: string
  name: string
  pairedAt: string
  lastSeenAt: string | null
  online: boolean
  transport?: 'lan' | 'relay'
  /** False while this desktop keeps the phone out without unpairing it. */
  enabled: boolean
  /** Paired before per-device channel keys; it cannot connect until paired again. */
  needsRepair?: boolean
}

export interface RemoteDeviceStatus {
  id: string
  online: boolean
  name?: string
  transport?: 'lan' | 'relay'
  firstConnect?: boolean
}

export interface MobileUploadProgress {
  requestId: string
  deviceId: string
  deviceName?: string
  fileName: string
  targetDir: string
  savedPath?: string
  size: number
  receivedBytes: number
  status: 'receiving' | 'completed' | 'failed'
  transport: 'inline' | 'lan' | 'relay'
  error?: string
}

/** `RemoteDeviceConfig.channelScheme` once the root issues per-device channel keys. */
export const REMOTE_CHANNEL_SCHEME = 2

export interface RemoteDeviceConfig {
  enabled: boolean
  /** Host root secret. Never leaves the desktop; phones get secrets derived from it. */
  masterSecret: string
  deviceId: string
  relayUrl: string
  /** Absent on configs whose root was shared with phones directly; those are rotated. */
  channelScheme?: typeof REMOTE_CHANNEL_SCHEME
}

export type Locale = 'en' | 'zh'

/** Release channel of a build. One per side-by-side app variant. */
/**
 * Which side-by-side app a build is. Mirrors the keys of `variants.json`.
 *
 * Distinct from `UpdateChannel` on purpose: that one is a manifest channel for
 * consumers with no variant of their own (`@super-one/cli`). They used to share
 * a type because the two sets happened to match, which stopped being true the
 * moment a variant existed that publishes nothing.
 */
export type AppVariant = 'stable' | 'alpha' | 'dev'

export type UpdateChannel = 'alpha' | 'stable'

export type ThemeMode = 'system' | 'light' | 'dark'

/** SuperOne's global system-sleep policy, ordered from least to most permissive. */
export type PowerMode = 'system' | 'prevent-idle-sleep' | 'lid-closed-on-ac'

export type CloseAction = 'ask' | 'minimize-to-tray'

export type WindowClosePromptRequest =
  | { requestId: string; kind: 'close-action' }
  | { requestId: string; kind: 'quit-confirm'; hasRunningWork: boolean }

export interface WindowClosePromptResponse {
  requestId: string
  action: 'minimize-to-tray' | 'quit' | 'cancel'
}

export interface BrowserBookmark {
  id: string
  title: string
  url: string
  favicon: string | null
  groupId: string | null
  createdAt: number
}

export interface BrowserBookmarkGroup {
  id: string
  name: string
  createdAt: number
}

export interface BrowserHistoryEntry {
  url: string
  title: string
  visitCount: number
  lastVisit: number
}

export interface BrowserCertError {
  webContentsId: number
  url: string
  error: string
}

export interface BrowserAudioState {
  webContentsId: number
  audible: boolean
}

export interface BrowserOpenTabRequest {
  webContentsId: number
  url: string
  background: boolean
}

export type BrowserDownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'

export interface BrowserDownloadItem {
  id: string
  url: string
  filename: string
  path: string
  receivedBytes: number
  totalBytes: number
  state: BrowserDownloadState
  paused: boolean
  startedAt: number
  completedAt?: number
}

/**
 * Defaults a new session on this harness starts with. Owned per harness rather
 * than globally: the permission vocabularies genuinely differ (Cursor says
 * `agent`, Codex has no `acceptEdits`), so one shared value could only ever be
 * right for the harness it was written for.
 *
 * `''` means "not configured" — the harness falls back to the first mode it
 * declares in `HARNESS_LAUNCH_OPTIONS`. It is a distinct state from any real
 * mode, and the readers rely on that: a stored value that the harness no longer
 * offers is dropped rather than asserted.
 */
export interface HarnessSessionDefaults {
  /** Must be one of this harness's own `HARNESS_LAUNCH_OPTIONS.permissionModes`. */
  defaultPermissionMode: PermissionMode | ''
}

/**
 * A harness whose only app-level preferences are brand theming and the session
 * defaults above. EVERY harness needs a slot here even when it has nothing else
 * to store: the renderer persists hue/token edits per harness, and a missing
 * slot means the write is dropped by the sanitizer and then stomped by the
 * settings broadcast — the slider snaps back instead of failing loudly.
 */
export interface BrandOnlyAgentPreference extends HarnessSessionDefaults, HarnessBrandPreference {}

/** One timer that will wake a session: a cron job, a scheduled wakeup, a `/loop` tick. */
export interface SessionSchedule {
  id: string
  /** Cron expression or harness interval text, as the harness reports it. */
  schedule: string
  recurring: boolean
  /** The prompt the session runs when it fires (harness may clip it). */
  prompt: string
}

/**
 * `native`: each harness's own timer tools (Claude CronCreate / ScheduleWakeup / `/loop`).
 * `superone`: SuperOne's cross-harness scheduler; native timer tools are withheld.
 */
export type SchedulingProvider = 'native' | 'superone'

export const DEFAULT_BROWSER_PROFILE_ID = 'default'
export const BROWSER_DEFAULT_PARTITION = 'persist:browser'

export type BrowserUserAgentPreset = 'superone' | 'chrome' | 'safari' | 'mobile' | 'custom'

export interface BrowserProfile {
  id: string
  name: string
  shareWithAgent: boolean
  userAgentPreset?: BrowserUserAgentPreset | null
  userAgentCustom?: string
}

/**
 * The partition of a built-in browser tab. `loopbackConnectionId` names the
 * remote node whose `localhost` the tab means; without it loopback hosts are
 * this desktop's own. A node's tabs get their own partition per profile: the
 * proxy that routes loopback to the node is a property of the Electron session,
 * and it keeps the node's `http://localhost:3000` storage apart from the
 * desktop's origin of the same name.
 */
export function browserPartitionForProfile(profileId?: string | null, loopbackConnectionId?: string | null): string {
  const base = !profileId || profileId === DEFAULT_BROWSER_PROFILE_ID
    ? BROWSER_DEFAULT_PARTITION
    : `persist:browser-${profileId}`
  return loopbackConnectionId ? `${base}@${loopbackConnectionId}` : base
}

const BROWSER_PARTITION_RE = /^persist:browser(?:-([a-zA-Z0-9_-]{1,64}))?(?:@([a-zA-Z0-9_-]{1,64}))?$/

/** The profile and loopback target a browser partition was built from; `null` for any other partition. */
export function parseBrowserPartition(partition: string): { profileId: string; loopbackConnectionId: string | null } | null {
  const match = BROWSER_PARTITION_RE.exec(partition)
  if (!match) return null
  return { profileId: match[1] ?? DEFAULT_BROWSER_PROFILE_ID, loopbackConnectionId: match[2] ?? null }
}

export interface AppSettings {
  analyticsEnabled: boolean
  /** Global sleep policy. The highest level requires explicit user consent. */
  powerMode: PowerMode
  closeAction: CloseAction
  /**
   * Legacy master switch for experimental agents (OpenCode + non-Grok ACP).
   * Still honored as an OR when set, but the Settings UI no longer exposes it —
   * prefer per-agent enable via Settings → Harnesses (`enabledExperimentalAgents`
   * and the harness installation catalog).
   */
  experimentalAgentsEnabled: boolean
  /**
   * Per-agent enable list for experimental ACP agents (agent ids, not including
   * Grok — Grok uses the `acp-grok` harness catalog entry). OpenCode uses the
   * `opencode` harness catalog entry.
   */
  enabledExperimentalAgents: string[]
  /** Allow Claude Code to use OpenAI Chat Completions through the local protocol proxy. */
  experimentalClaudeOpenAiChatEnabled: boolean
  /**
   * Opt-in: a local same-project collaboration launch of a built-in agent at
   * the user's current defaults starts without a confirm card. Default off;
   * the first read takes the retired `experimentalAgentProfilesEnabled` value.
   */
  defaultLaunchPreapprovalEnabled: boolean
  /** Opt-in Bots: the main bot, the Bots group and page, and the bot tools. Default off. */
  experimentalBotsEnabled: boolean
  /**
   * Opt-in remote execution environments (node / Other Devices + sidebar host
   * switcher). Default off — mobile remote-control of this host stays available.
   */
  experimentalRemoteNodesEnabled: boolean
  /**
   * Opt-in device mesh (roster, capability grants, version-2 channels).
   * Default off. Legacy pairing and scope checks stay in force while this is off.
   */
  experimentalMeshEnabled: boolean
  /**
   * Allow other devices to run tasks on this computer: serve the node surface
   * (projects, harness readiness, sessions) while the app runs. Default off.
   */
  remoteNodeAccessEnabled: boolean
  /** Port the node surface listens on; null uses the per-app default. */
  remoteNodeAccessPort: number | null
  crispText: boolean
  /**
   * When the macOS notification authorization prompt was spent, or null if it
   * has not been. Persisted rather than kept in onboarding state so navigating
   * back and forth cannot ask twice, and so the onboarding switch reflects
   * something real instead of a value it made up on mount.
   */
  notificationsPrimedAt: number | null
  /**
   * When true, Edit / Write / FileChange tool blocks auto-expand to show the
   * live diff while streaming (and stay expanded when complete). When false
   * (default), only the header with line counts is shown until the user expands.
   */
  autoExpandFileDiffs: boolean
  /**
   * A desktop paired to control this one may update SuperOne here to its own
   * version (`app.update`). The update restarts the app and continues the
   * sessions it interrupts.
   */
  allowControllerAppUpdate: boolean
  editorVimMode: boolean
  editorRelativeLineNumbers: boolean
  lspEnabledProjects: string[]
  lspEnabledServers: Record<string, boolean>
  customLspServers: import('./desktop-lsp').CustomLspServerConfig[]
  /**
   * When true (default), reasoning blocks open while they stream. When false,
   * they stay collapsed until the header is clicked. Completing a block still
   * collapses it unless that block opts out.
   */
  autoExpandReasoning: boolean
  /**
   * When true (Detail Mode), completed assistant turns show the full process
   * (tools, reasoning, intermediate narration). When false (default / compact),
   * process is collapsed under a disclosure and only the trailing conclusion
   * is shown. Streaming turns always render fully.
   */
  detailChatMode: boolean
  /** Offer continuing a long session in a new one once its prompt cache expired. */
  sessionContinuationHint: import('./session-continuation').SessionContinuationHintSettings
  locale: Locale | ''
  themeMode: ThemeMode
  terminalLightPalette: string | null
  terminalDarkPalette: string | null
  terminalFontSize: number
  terminalFontFamily: string | null
  /**
   * Mermaid diagram theme for light app chrome. Null → mermaid `default`.
   * Built-in ids: default | forest | neutral | neo | redux | redux-color
   */
  mermaidLightTheme: string | null
  /**
   * Mermaid diagram theme for dark app chrome. Null → mermaid `dark`.
   * Built-in ids: dark | neutral | neo-dark | redux-dark | redux-dark-color
   */
  mermaidDarkTheme: string | null
  uiFontFamily: string | null
  liquidGlass: boolean
  cdpEnabled: boolean
  webmcpEnabled: boolean
  /** WebMCP origin + tool-name grants persisted across app sessions. */
  webmcpTrustedOrigins: WebmcpTrustedOrigin[]
  dshSubagentModelSelection: DshSubagentModelSelection
  cdpCookiesEnabled: boolean
  cdpMockEnabled: boolean
  cdpEmulateEnabled: boolean
  /**
   * Experimental fast inner loop (`browser_run` / `computer_run` / `device_run`),
   * driven by the System One decision model bound to the `decision` consumer in
   * Providers. Default off.
   */
  jevFastLoopEnabled: boolean
  /** Who owns session timers (cron, wakeups, `/loop`); see `SchedulingProvider`. Default `native`. */
  schedulingProvider: SchedulingProvider
  /**
   * Where built-in browser downloads land — both agent-driven `browser_download`
   * and files the user or page starts. Null → the OS Downloads folder.
   * A `browser_download` call may still override it per download.
   */
  browserDownloadDir: string | null
  browserUserAgentPreset: BrowserUserAgentPreset
  browserUserAgentCustom: string
  browserMultiProfileEnabled: boolean
  browserProfiles: BrowserProfile[]
  browserUserDefaultProfileId: string
  browserAgentDefaultProfileId: string | null
  chromeBridgeDisabledBrowsers: string[]
  /** Opt-in Computer Use (desktop GUI automation). Default off. */
  computerUseEnabled: boolean
  /** Show the active Computer Use target in a floating native preview. Default on. */
  computerUsePictureInPicture: boolean
  /** Optional connected display id used as a temporary Computer Use workspace. */
  computerUseDedicatedDisplayId: string | null
  /** Skip the per-app session allowlist and permit capture of all apps. Default off. */
  computerUseAllowAllApps: boolean
  /**
   * Apps permanently allowed for Computer Use across sessions.
   * Session-scoped grants live only in memory (ComputerUsePolicy).
   */
  computerUseAlwaysAllowApps: ComputerUseAlwaysAllowApp[]
  /**
   * Devices any session may take control of without a prompt.
   * The session-only answer is not persisted — ownership already dies with the session.
   */
  deviceControlGrants: DeviceControlGrant[]
  miniAppOrder: Record<string, string[]>
  customAppIconPath: string | null
  browserBookmarks: BrowserBookmark[]
  browserBookmarkGroups: BrowserBookmarkGroup[]
  /**
   * Per-connection default parent directory for GitHub/URL clone in the
   * add-project dialog. Key is environment connectionId (`local` or a remote
   * node id); value is the path query refilled on the destination step.
   */
  defaultClonePaths: Record<string, string>
  /**
   * Voice id chosen for each speech credential. A missing entry uses an owned
   * ElevenLabs voice when the account has one, otherwise the driver default
   * (Rachel, alloy, or Kore). Keyed by credential id so two accounts can keep
   * different voices.
   */
  speechVoices: Record<string, string>
  /**
   * Explicit ChatSuggestions / picker harness order. Keys are harness ids
   * (`claude`, `codex`, `acp-grok`, `acp-antigravity`, …).
   * Index 0 = default (fixed tab), 1 = secondary (menu default), then the rest.
   * Empty = no full manual order; fall back to `suggestionHarness` /
   * `secondaryHarness` pins + recent parent-session counts.
   */
  harnessOrder: string[]
  /**
   * Default ChatSuggestions harness (fixed tab / empty-session pick).
   * `null` means Auto: rank by recent parent-session count (only when
   * `harnessOrder` is empty). Kept in sync with `harnessOrder[0]` when order is set.
   */
  suggestionHarness: SuggestionHarnessPreference | null
  /**
   * Secondary ChatSuggestions harness (menu-tab default / rank #2).
   * `null` means Auto when `harnessOrder` is empty.
   * Kept in sync with `harnessOrder[1]` when order is set.
   * Ignored when equal to `suggestionHarness`.
   */
  secondaryHarness: SuggestionHarnessPreference | null
  /**
   * Last harness chosen from the ChatSuggestions dropdown slot. Survives
   * switching back to the fixed (top-ranked) slot so the menu tab label and
   * re-activation keep the user's pick instead of resetting to rank #2.
   */
  suggestionMenuHarness: SuggestionHarnessPreference | null
  /**
   * First-run harness onboarding completion timestamp.
   * `null` = not completed.
   */
  onboardingCompletedAt: number | null
  /**
   * Onboarding schema epoch. When below `CURRENT_ONBOARDING_EPOCH` (desktop),
   * the app forces Welcome → Discover again so older installs migrate harnesses.
   */
  onboardingEpoch: number
  /**
   * Human-intervention notifications (permission gates, questions, plan
   * approval, MCP elicitation). Channel-neutral on purpose: the desktop banner
   * is only the first delivery channel.
   */
  notifications: NotificationSettings
  agentPreference: {
    claude: {
      defaultModel: string
      defaultEffort: EffortLevel | ''
      defaultPermissionMode: PermissionMode | ''
      defaultSandboxMode: SandboxMode | ''
      disabledSkills: string[]
      askUserQuestionPreviewFormat: QuestionPreviewFormat
      /**
       * Where auto mode's safety check cannot run (a gateway that drops it), ask in
       * the permission prompt instead of refusing the call (SDK
       * `askWhenAutoModeCannotCheck`). Unattended sessions never ask.
       */
      askWhenAutoModeCannotCheck: boolean
      /** Draw Claude Code mods' interface (panes, band, redrawn rows). Their hooks run either way. */
      drawModInterfaces: boolean
      /** Mod folders loaded from disk with hot reload (`CLAUDE_CODE_PLUGIN_DIRS`), for developing a mod. */
      modDevFolders: string[]
    } & HarnessBrandPreference
    codex: {
      defaultModel: string
      defaultReasoningEffort: CodexReasoningEffort | ''
      defaultPermissionPreset: CodexPermissionPreset | ''
      /** Enable the model's Fast service tier for new Codex sessions. */
      defaultFastMode: boolean
    } & HarnessBrandPreference
    'acp-grok': BrandOnlyAgentPreference & {
      defaultModel: string
      defaultEffort: string
    }
    'acp-antigravity': BrandOnlyAgentPreference & {
      defaultModel: string
      defaultEffort: string
    }
    /** Cursor owns a real sandbox toggle, so it stores one of its own. */
    cursor: BrandOnlyAgentPreference & { defaultSandboxMode: SandboxMode | '' }
    dsh: BrandOnlyAgentPreference
    opencode: BrandOnlyAgentPreference
  }
}

/** ChatSuggestions fixed/dropdown harness identity. */
export interface SuggestionHarnessPreference {
  provider: HarnessId
  /** Protocol agent id for an ACP harness (`grok-build`, `antigravity`). */
  acpAgentId?: string | null
}

/** Last-N-days session counts grouped for ChatSuggestions harness ranking. */
export interface HarnessSessionRank {
  /** Stable key: a harness id (`claude`, `acp-grok`, `acp-antigravity`, …). */
  key: string
  provider: HarnessId
  acpAgentId: string | null
  sessionCount: number
}


/** State of the node surface this desktop serves to other devices. */
export interface NodeHostStatus {
  running: boolean
  /** Listening URL while running. */
  url: string | null
  environmentId: string | null
  /** Why the last start failed (port in use, …); null when it did not. */
  error: string | null
}

/**
 * A single-use pairing token another device exchanges inside this host's
 * encrypted channel. Shown once (code or QR); never logged.
 */
/** A desktop paired to run sessions on this computer. */
export interface NodeHostController {
  id: string
  label: string
  pairedAt: number
  lastUsedAt: number
  /** False while this computer keeps it out without unpairing it. */
  enabled: boolean
  /** Its OS as it reported at pairing (`process.platform`); null for older pairings. */
  platform: string | null
  /** How it is connected now; null while it is not. */
  path: NodeHostControllerPath | null
}

export type NodeHostControllerPath = 'lan' | 'tailscale' | 'relay'

/** Progress of a controller QR this computer shows (`NODE_HOST_PAIRING_EVENT`). */
export type ControllerPairingEvent =
  /** A phone scanned the QR for `controllerName`; the person types the code it shows. */
  | { type: 'request'; controllerName: string; phoneName: string }
  /** The node code went to the phone; the controller finishes pairing on its side. */
  | { type: 'granted'; controllerName: string }
  | { type: 'ended'; reason: 'expired' | 'failed' | 'rejected'; message?: string }

/** Progress of a node QR this computer shows (`ENVIRONMENT_NODE_PAIRING_EVENT`). */
export type NodePairingEvent =
  /** A phone scanned the QR for `nodeName`; show `code` for the person to type there. */
  | { type: 'offer'; code: string; nodeName: string; phoneName: string }
  /** The phone confirmed the code and handed over the node's pairing code. */
  | { type: 'pairing'; nodeName: string }
  | { type: 'paired'; nodeName: string }
  | { type: 'ended'; reason: 'expired' | 'failed' | 'rejected'; message?: string }

export interface NodeHostPairingToken {
  url: string
  /** Fields of the pairing code (`node-pairing-code.ts`): LAN hint, Tailscale address, relay room. */
  lan: { host: string; port: number }
  tailscaleHost?: string
  relay?: { url: string; room: string }
  environmentId: string
  nodePublicKeyFingerprint: string
  tokenId: string
  pairingToken: string
  /** Encrypted-channel credential the pairing runs through; `secretHex` never goes over the network. */
  channel: { keyId: string; secretHex: string }
  expiresAt: number
}

export interface AppSettingsPatch {
  analyticsEnabled?: boolean
  /** Partial patch: omitted kinds keep their current value. */
  notifications?: { enabled?: boolean; kinds?: Partial<NotificationSettings['kinds']>; channels?: NotificationSettings['channels'] }
  powerMode?: PowerMode
  closeAction?: CloseAction
  experimentalAgentsEnabled?: boolean
  enabledExperimentalAgents?: string[]
  experimentalClaudeOpenAiChatEnabled?: boolean
  defaultLaunchPreapprovalEnabled?: boolean
  experimentalBotsEnabled?: boolean
  experimentalRemoteNodesEnabled?: boolean
  experimentalMeshEnabled?: boolean
  remoteNodeAccessEnabled?: boolean
  remoteNodeAccessPort?: number | null
  crispText?: boolean
  notificationsPrimedAt?: number | null
  autoExpandFileDiffs?: boolean
  allowControllerAppUpdate?: boolean
  editorVimMode?: boolean
  editorRelativeLineNumbers?: boolean
  lspEnabledProjects?: string[]
  lspEnabledServers?: Record<string, boolean>
  customLspServers?: import('./desktop-lsp').CustomLspServerConfig[]
  autoExpandReasoning?: boolean
  detailChatMode?: boolean
  /** Merged into the stored value field by field. */
  sessionContinuationHint?: Partial<import('./session-continuation').SessionContinuationHintSettings>
  locale?: Locale | ''
  themeMode?: ThemeMode
  terminalLightPalette?: string | null
  terminalDarkPalette?: string | null
  terminalFontSize?: number
  terminalFontFamily?: string | null
  mermaidLightTheme?: string | null
  mermaidDarkTheme?: string | null
  uiFontFamily?: string | null
  liquidGlass?: boolean
  cdpEnabled?: boolean
  webmcpEnabled?: boolean
  webmcpTrustedOrigins?: WebmcpTrustedOrigin[]
  dshSubagentModelSelection?: DshSubagentModelSelection
  cdpCookiesEnabled?: boolean
  cdpMockEnabled?: boolean
  cdpEmulateEnabled?: boolean
  jevFastLoopEnabled?: boolean
  schedulingProvider?: SchedulingProvider
  /** Empty string or null resets to the OS Downloads folder. */
  browserDownloadDir?: string | null
  browserUserAgentPreset?: BrowserUserAgentPreset
  browserUserAgentCustom?: string
  browserMultiProfileEnabled?: boolean
  browserProfiles?: BrowserProfile[]
  browserUserDefaultProfileId?: string
  browserAgentDefaultProfileId?: string | null
  chromeBridgeDisabledBrowsers?: string[]
  computerUseEnabled?: boolean
  computerUsePictureInPicture?: boolean
  computerUseDedicatedDisplayId?: string | null
  computerUseAllowAllApps?: boolean
  computerUseAlwaysAllowApps?: ComputerUseAlwaysAllowApp[]
  deviceControlGrants?: DeviceControlGrant[]
  miniAppOrder?: Record<string, string[]>
  customAppIconPath?: string | null
  browserBookmarks?: BrowserBookmark[]
  browserBookmarkGroups?: BrowserBookmarkGroup[]
  /**
   * Merge into `defaultClonePaths`. Empty-string values remove that
   * connection's entry.
   */
  defaultClonePaths?: Record<string, string>
  /**
   * Merge into `speechVoices`. Empty-string values remove that credential's choice.
   */
  speechVoices?: Record<string, string>
  /**
   * Full manual harness order. When non-empty, also derives
   * `suggestionHarness` / `secondaryHarness` from indices 0 and 1.
   */
  harnessOrder?: string[]
  /** Pass `null` to clear and return to Auto (rank by parent-session count). */
  suggestionHarness?: SuggestionHarnessPreference | null
  /** Pass `null` to clear and return secondary to Auto. */
  secondaryHarness?: SuggestionHarnessPreference | null
  /** Pass `null` to clear the remembered dropdown-slot harness. */
  suggestionMenuHarness?: SuggestionHarnessPreference | null
  onboardingCompletedAt?: number | null
  onboardingEpoch?: number
  agentPreference?: {
    claude?: Partial<AppSettings['agentPreference']['claude']>
    codex?: Partial<AppSettings['agentPreference']['codex']>
    'acp-grok'?: Partial<AppSettings['agentPreference']['acp-grok']>
    'acp-antigravity'?: Partial<AppSettings['agentPreference']['acp-antigravity']>
    cursor?: Partial<BrandOnlyAgentPreference>
    dsh?: Partial<BrandOnlyAgentPreference>
    opencode?: Partial<BrandOnlyAgentPreference>
  }
}

/** One installed dsh plugin as the settings page sees it. */
export interface DshPluginInfo {
  /** Row identity — the unit every mutation addresses. */
  id: string
  /** Package name inside the plugin root. */
  name: string
  version: string
  disabled: boolean
  /**
   * Whether the row is live in the running tree. `null` when no dsh runtime is
   * up, which is different from "not mounted" and must not render as a failure.
   */
  status: 'mounted' | 'unresolved' | 'failed' | null
  /** Why it is not mounted, when it is not. */
  reason?: string
}

/** One official plugin compiled into the dsh runtime or a shipped preset. */
export interface DshBundledPluginInfo {
  /** Cordis module specifier, including an optional plugin subpath. */
  name: string
  /** Version shipped with this SuperOne build. */
  version: string
  /** `core` or the ids of shipped presets that compose this plugin. */
  scopes: string[]
}

/** The settings page's whole view of the plugin root. */
export interface DshPluginList {
  /** Read-only official plugins supplied by this build. */
  bundled: DshBundledPluginInfo[]
  /** Third-party plugins installed into the user-owned plugin root. */
  plugins: DshPluginInfo[]
  /** Set when `registry.json` itself could not be used. */
  problem?: string
  /** Absolute path of the plugin root, shown so a user can open it. */
  root: string
}

/** Where an install reads the package from. */
export type DshPluginInstallSource =
  | { kind: 'directory'; path: string }
  | { kind: 'tarball'; path: string }
  | { kind: 'npm'; name: string; version?: string }

/** What an install reported back. */
export interface DshPluginInstallResult {
  id: string
  name: string
  version: string
  /** Runtime dependencies nothing installed; non-empty means it must have bundled them. */
  unmetDependencies: string[]
  /** dsh peers whose declared range this build does not satisfy (force installs only). */
  mismatched: { name: string; wanted: string; actual: string }[]
}

export * from './swarm-board-types'
