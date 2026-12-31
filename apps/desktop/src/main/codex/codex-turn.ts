import { trackCodexTurnSleep } from '@superone/codex/turn-sleep'
import { readCodexCollaborationModeName } from '@superone/codex/prompt-sample'
import { codexNativeApprovalRequest } from '@superone/codex/native-approval'
import { codexItemDuration, withCodexReasoningTiming } from '@superone/codex/item-timing'
import { claimCodexServerRequest, finishCodexServerRequest } from '@superone/codex/server-request-lifecycle'
import { mapCodexCollabItem, withCodexChildTurn } from '@superone/codex/collab-item'
import { isCodexReviewWorkerTurn, readCodexSubagentActivity, readCodexTurnProvenance } from '@superone/codex/protocol-v162'
import type { CodexSubagentActivity, CodexTurnProvenance, CodexRequestedTurnProvenance } from '@superone/shared/codex-metadata'
import { mapCodexCommandItem } from '@superone/codex/command-item'
import { readCodexMcpAppFields } from '@superone/codex/mcp-apps'
import log from '../logger'
import { botCliEnvForSession, botToolsBinPath, codexBotMcpServersForSession } from '../bots/bot-tools-scope'
import { DEADLINE_EXCEEDED, INTERRUPT_CANCEL_TIMEOUT_MS, untilAborted, withDeadline } from '../promise-deadline'
import { trace } from '../agent/event-trace'
import { ensureCodexProxyUrl } from '../providers/llm-proxy-manager'
import {
  asRecord,
  buildAppServerEnv,
  buildCollaborationMode,
  compactRecord,
  createAppServerConnection,
  getCodexProviderOverrideFor,
  isCodexAppServerConnectionError,
  JsonRpcError,
  normalizeApiKey,
  readAppServerStderrSince,
  readString,
  resolvePermissionProfile,
  type AppServerConnection,
  type CodexProviderOverride,
  type AppServerConnectionHandle,
  type AppServerNotification,
  type CodexProjectAuth,
} from './app-server-connection'
import type { NotificationInbox } from './codex-notification-dispatcher'
import { createCodexSessionDispatcher } from './codex-session-dispatcher'
import { startForkListener, cloneCollab } from './codex-fork-listener'
import type {
  AppServerUserInputQuestion,
  CodexApprovalDecision,
  CodexSession,
  CodexSteerInput,
  PendingCodexApprovalResponse,
} from './codex-session'
import { resolveCodexSessionCwd as resolveCwd, tearDownForkRuntime } from './codex-session'
export { resolveCodexSessionCwd as resolveCwd } from './codex-session'
import type {
  AgentEvent,
  AskUserQuestionRequest,
  CodexCollabAgentStatus,
  CodexCollabToolCallItem,
  CodexCompactRequest,
  CodexMcpToolCallStatus,
  CodexMcpServerStartup,
  CodexPatchApplyStatus,
  CodexPatchChangeKind,
  CodexReasoningItem,
  CodexReviewRequest,
  CodexRunRequest,
  CodexRunResult,
  CodexSandboxMode,
  CodexThreadItem,
  CodexUsageInfo,
  PermissionRequest,
  UsageInfo,
} from '@superone/shared/agent-types'
import { acceptedElicitationContent, elicitationFormRequest } from '@superone/shared/schema-form'
import { prepareCodexFormResources, codexFormWithPickedResources } from './codex-form-resources'
import { getCodexSuperoneMcpConfig } from '../mcp/superone-mcp-stdio-state'
import { isToolPreapproved, isBuiltInSuperoneTool } from '../mcp/superone-mcp-server'
import { gateTerminalTabsCall, isTerminalTabsTool } from '../mcp/terminal-tabs-harness-gate'
import { gateAutomationCall, isAutomationTool } from '../mcp/automation-harness-gate'
import {
  isHostOwnedSuperoneBareName,
  MCP_SUPERONE_TOOL_PREFIX,
  toQualifiedSuperoneToolName,
} from '../mcp/superone-host-owned-tools'
import { appendAggregatedOutput } from '@superone/shared/codex-command-output'
import { MAIN_THREAD_ONLY_SUPERONE_TOOL_NAMES } from '@superone/shared/superone-host-owned-tools'
import { resolveConfigConfirm, rejectConfigConfirm } from '../mcp/config-tools'
import { resolveVideoConfirm, rejectVideoConfirm } from '../mcp/media-tools'
import { resolveComputerUseGrant, rejectComputerUseGrant } from '../computer-use/grant-request'
import { CODEX_SYSTEM_PROMPT_APPEND, composeSuperoneSystemPrompt } from '../agent/superone-system-prompt'
import { buildCodexAttachmentInput as buildCodexQueuedInput } from '@superone/runtime/session/attachment-turn'
export { buildCodexAttachmentInput as buildCodexQueuedInput } from '@superone/runtime/session/attachment-turn'
import { buildCodexWorkspaceWriteSandboxPolicy } from '@superone/codex'
import {
  JSON_RPC_METHOD_NOT_FOUND,
  elicitationCancelResult,
  isCodexUserVerificationElicitation,
  readCodexAgentMessageDelivery,
  readCodexAsyncUserInputQuestions,
  readCodexConfigRequirements,
  readCodexErrorOverrides,
  readCodexImageGenerationFailure,
  readCodexMcpWwwAuthenticate,
} from '@superone/codex'
import { CodexTurnUsageAccumulator } from './codex-usage-accumulator'
import {
  clearCodexManagedCapabilityPolicy,
  setCodexManagedCapabilityPolicy,
} from './codex-managed-capability-policy'

const SUPERONE_MCP_TOOL_NAME_PATTERN = /run tool "([a-z0-9_]+)"/i

export const CHILD_THREAD_DISALLOWED_SUPERONE_TOOLS = new Set<string>([...MAIN_THREAD_ONLY_SUPERONE_TOOL_NAMES])

/**
 * Rewrite Codex MCP elicitation messages into Claude-style qualified names so
 * processServerRequest can auto-accept SuperOne-owned tools.
 *
 * Host-owned names (static builtins, computer_*, miniapp_list)
 * come from superone-host-owned-tools. Fixed miniapp_call and legacy mini-app
 * tools (`appId__tool`) always rewrite so isToolPreapproved can match.
 */
export function extractSuperoneMiniAppToolName(message: string, toolName?: unknown): string | null {
  if (typeof toolName === 'string') {
    if (!/^[a-z0-9_]+$/i.test(toolName)) return null
    return qualifySuperoneApprovalTool(toolName)
  }
  const match = message.match(SUPERONE_MCP_TOOL_NAME_PATTERN)
  if (!match) return null
  return qualifySuperoneApprovalTool(match[1])
}

function qualifySuperoneApprovalTool(namespacedName: string): string | null {
  const isMiniAppTool = namespacedName.includes('__')
  const isFixedMiniappCall = namespacedName === 'miniapp_call'
  if (!isMiniAppTool && !isFixedMiniappCall && !isHostOwnedSuperoneBareName(namespacedName)) return null
  return toQualifiedSuperoneToolName(namespacedName)
}

export interface CodexRunStreamCallbacks {
  onTurnMetadata?: (provenance: CodexTurnProvenance, requestedProvenance?: CodexRequestedTurnProvenance) => void
  onSubagentActivity?: (activity: CodexSubagentActivity, ownerItemId?: string) => void
  /**
   * Just before the request that submits the input (turn/start, review/start,
   * thread/compact/start): from then Codex may act on it even if the response
   * is lost. Thread setup failures come before it (see `SendDelivery`).
   */
  onInputAccepted?: () => void
  onPromptSuggestion?: (suggestion: string) => void
  onThreadStarted?: (threadId: string) => void
  /** A provider-created turn surfaced on the shared thread notification stream. */
  onTurnStarted?: (info: { turnId?: string; queued: boolean }) => void
  /**
   * A user item Codex opened that SuperOne did not send — today the
   * `<realtime_delegation>` prompt the voice agent injects into the thread.
   */
  onProviderUserMessage?: (info: { itemId: string; turnId?: string; text: string }) => void
  onItemDelta?: (phase: 'started' | 'updated' | 'completed', item: CodexThreadItem) => void
  emitForkItem?: (forkThreadId: string, phase: 'started' | 'updated' | 'completed', item: CodexThreadItem) => void
  onUsageDelta?: (usage: CodexUsageInfo) => void
  onUsageAccounted?: (threadId: string, usage: CodexUsageInfo) => void
  onSleeping?: (sleeping: boolean) => void
  onCompactionStarted?: (trigger: 'manual' | 'auto') => void
  onCompactionCompleted?: (info: {
    trigger: 'manual' | 'auto'
    preTokens: number
    postTokens?: number
    durationMs?: number
  }) => void
  onCompactionFailed?: (error: string) => void
  onInteractionResolved?: (event: Extract<AgentEvent, { type: 'interaction_resolved' }>) => void
  onPermissionRequest?: (request: PermissionRequest) => void
  onAskUserQuestion?: (request: AskUserQuestionRequest) => void
  onMcpServerStatus?: (servers: CodexMcpServerStartup[]) => void
  /** Durable queue entry accepted by Core and promoted to a turn. */
  onQueuedMessageConsumed?: (clientMessageId: string) => void
  /** Keep the notification stream attached while Core automatically drains its queue. */
  hasQueuedMessages?: () => boolean
  /** A single Core turn completed while the stream may remain attached for queued turns. */
  onTurnCompleted?: (info: { turnId?: string }) => void
  /** A single Core turn failed while Core is about to continue with queued work. */
  onTurnFailed?: (error: Error, turnId?: string) => void
}

export type ParsedApprovalRequest =
  | {
    request: PermissionRequest
    responseKind: 'decision'
  }
  | {
    request: AskUserQuestionRequest
    responseKind: 'user_input'
    questions: AppServerUserInputQuestion[]
  }
  | {
    request: PermissionRequest
    responseKind: 'elicitation'
  }

function readBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function readNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function readTextPart(value: unknown): string | null {
  const direct = readString(value)
  if (direct !== null) return direct
  const rec = asRecord(value)
  if (!rec) return null
  return readString(rec.text)
    ?? readString(rec.summaryText)
    ?? readString(rec.summary_text)
    ?? readString(rec.content)
}

function readTextParts(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((entry) => readTextPart(entry))
    .filter((entry): entry is string => entry !== null && entry.length > 0)
}

export function readItemId(rec: Record<string, unknown>): string | null {
  return readString(rec.itemId)
    ?? readString(rec.item_id)
    ?? readString(rec.id)
    ?? readString(asRecord(rec.item)?.id)
}

export function readNotificationThreadId(params: Record<string, unknown>): string | null {
  return readString(params.threadId)
    ?? readString(params.thread_id)
    ?? readString(asRecord(params.thread)?.id)
}

function readNotificationTurnId(params: Record<string, unknown>): string | null {
  return readString(params.turnId)
    ?? readString(params.turn_id)
    ?? readString(asRecord(params.turn)?.id)
}



export function readDeltaText(rec: Record<string, unknown>): string {
  return readString(rec.delta)
    ?? readString(rec.textDelta)
    ?? readString(rec.text_delta)
    ?? readString(rec.summaryTextDelta)
    ?? readString(rec.summary_text_delta)
    ?? readString(rec.summaryDelta)
    ?? readString(rec.summary_delta)
    ?? readString(rec.text)
    ?? readString(rec.summaryText)
    ?? readString(rec.summary_text)
    ?? ''
}

function mapPatchChangeKind(raw: unknown): CodexPatchChangeKind {
  const direct = readString(raw)
  if (direct === 'add' || direct === 'delete' || direct === 'update') return direct

  const rec = asRecord(raw)
  const kind = readString(rec?.type)
  if (kind === 'add' || kind === 'delete' || kind === 'update') return kind

  return 'update'
}


function mapPatchApplyStatus(raw: unknown): CodexPatchApplyStatus {
  const status = readString(raw)
  switch (status) {
    case 'failed':
    case 'declined':
      return 'failed'
    case 'completed':
    case 'in_progress':
    case 'inProgress':
    default:
      return 'completed'
  }
}

function mapMcpToolCallStatus(raw: unknown): CodexMcpToolCallStatus {
  const status = readString(raw)
  switch (status) {
    case 'in_progress':
    case 'inProgress':
      return 'in_progress'
    case 'failed':
      return 'failed'
    case 'completed':
    default:
      return 'completed'
  }
}

// Reasoning duration lives on the item (main process is the single time source),
// so it persists in message metadata and survives session switch / history reload.
// startedAt is kept from the run's first reasoning item; endedAt advances with each
// update, freezing at the last one ≈ reasoning end.
export function buildReasoningItem(id: string, text: string, previous?: CodexThreadItem): CodexReasoningItem {
  const now = Date.now()
  const startedAt = previous?.type === 'reasoning' ? (previous.startedAt ?? now) : now
  return { id, type: 'reasoning', text, startedAt, endedAt: now }
}

export function mapThreadItemFromAppServer(raw: unknown, previous?: CodexThreadItem): CodexThreadItem | null {
  const rec = asRecord(raw)
  if (!rec) return null

  const type = readString(rec.type)
  const id = readString(rec.id) ?? previous?.id
  if (!type || !id) return null

  switch (type) {
    case 'agent_message':
    case 'agentMessage': {
      const text = readString(rec.text) ?? (previous?.type === 'agent_message' ? previous.text : '')
      const delivery = readCodexAgentMessageDelivery(rec.delivery)
        ?? (previous?.type === 'agent_message' ? previous.delivery : undefined)
      const questions = readCodexAsyncUserInputQuestions(rec.questions)
        ?? (previous?.type === 'agent_message' ? previous.questions : undefined)
      return {
        id,
        type: 'agent_message',
        text,
        ...(delivery ? { delivery } : {}),
        ...(questions ? { questions } : {}),
      }
    }

    case 'reasoning': {
      const directText = readString(rec.text)
      const summaryText = readTextParts(rec.summary).join('\n\n')
      const contentText = readTextParts(rec.content).join('\n\n')
      const text =
        (directText && directText.length > 0 ? directText : '')
        || summaryText
        || contentText
        || (previous?.type === 'reasoning' ? previous.text : '')
      return withCodexReasoningTiming(buildReasoningItem(id, text, previous), rec)
    }

    case 'command_execution':
    case 'commandExecution':
      return mapCodexCommandItem(id, rec, previous?.type === 'command_execution' ? previous : undefined)

    case 'file_change':
    case 'fileChange': {
      const changes = Array.isArray(rec.changes)
        ? rec.changes
            .map((entry) => {
              const change = asRecord(entry)
              const path = readString(change?.path)
              if (!path) return null
              const diff = readString(change?.diff)
              return {
                path,
                kind: mapPatchChangeKind(change?.kind),
                ...(diff !== null ? { diff } : {}),
              }
            })
            .filter((entry): entry is { path: string; kind: CodexPatchChangeKind; diff?: string } => entry !== null)
        : (previous?.type === 'file_change' ? previous.changes : [])
      return {
        id,
        type: 'file_change',
        changes,
        status: mapPatchApplyStatus(rec.status ?? (previous?.type === 'file_change' ? previous.status : undefined)),
      }
    }

    case 'mcp_tool_call':
    case 'mcpToolCall': {
      const prevMcp = previous?.type === 'mcp_tool_call' ? previous : null
      const resultRec = asRecord(rec.result)
      const errorRec = asRecord(rec.error)
      const resultMeta = asRecord(resultRec?._meta) ?? asRecord(resultRec?.meta) ?? prevMcp?.result?.meta
      const authChallenge = readCodexMcpWwwAuthenticate(resultMeta)
      return {
        id,
        type: 'mcp_tool_call',
        ...readCodexMcpAppFields(rec, prevMcp ?? undefined),
        server: readString(rec.server) ?? prevMcp?.server ?? '',
        tool: readString(rec.tool) ?? prevMcp?.tool ?? '',
        arguments: rec.arguments ?? prevMcp?.arguments ?? {},
        ...(resultRec
          ? {
              result: {
                content: Array.isArray(resultRec.content) ? resultRec.content : [],
                structuredContent: resultRec.structuredContent ?? resultRec.structured_content ?? null,
                ...(resultMeta ? { meta: resultMeta } : {}),
                ...(typeof resultRec.isError === 'boolean' ? { isError: resultRec.isError } : {}),
              },
            }
          : prevMcp?.result
          ? { result: prevMcp.result }
          : {}),
        ...(errorRec
          ? { error: { message: readString(errorRec.message) ?? 'Unknown MCP tool error' } }
          : authChallenge !== undefined
            ? { error: { message: 'MCP authentication required' } }
          : prevMcp?.error
          ? { error: prevMcp.error }
          : {}),
        ...(authChallenge !== undefined || prevMcp?.authRequired ? { authRequired: true } : {}),
        status: mapMcpToolCallStatus(rec.status ?? prevMcp?.status),
      }
    }

    case 'web_search':
    case 'webSearch': {
      const prevWeb = previous?.type === 'web_search' ? previous : null
      return {
        id,
        type: 'web_search',
        query: readString(rec.query) ?? prevWeb?.query ?? '',
        status: mapMcpToolCallStatus(rec.status ?? prevWeb?.status),
      }
    }

    case 'image_generation':
    case 'imageGeneration': {
      const prev = previous?.type === 'image_generation' ? previous : null
      const status = readString(rec.status) ?? prev?.status ?? 'in_progress'
      const revisedPrompt = readString(rec.revisedPrompt ?? rec.revised_prompt) ?? prev?.revisedPrompt
      const savedPath = readString(rec.savedPath ?? rec.saved_path) ?? prev?.savedPath
      const generationMs = codexItemDuration(rec) ?? prev?.generationMs
      const failure = readCodexImageGenerationFailure(rec.failure) ?? prev?.failure
      return {
        id,
        type: 'image_generation',
        status,
        ...(revisedPrompt ? { revisedPrompt } : {}),
        ...(savedPath ? { savedPath } : {}),
        ...(generationMs !== undefined ? { generationMs } : {}),
        ...(failure ? { failure } : {}),
      }
    }

    case 'todo_list':
    case 'todoList': {
      const items = Array.isArray(rec.items)
        ? rec.items
            .map((entry) => {
              const todo = asRecord(entry)
              const text = readString(todo?.text)
              if (!text) return null
              return { text, completed: readBoolean(todo?.completed) ?? false }
            })
            .filter((entry): entry is { text: string; completed: boolean } => entry !== null)
        : (previous?.type === 'todo_list' ? previous.items : [])
      return {
        id,
        type: 'todo_list',
        items,
      }
    }

    case 'error':
      return {
        id,
        type: 'error',
        message: readString(rec.message) ?? (previous?.type === 'error' ? previous.message : 'Unknown error'),
      }

    case 'plan': {
      const text = readString(rec.text)
      if (!text) return null
      return buildReasoningItem(id, text, previous)
    }

    case 'enteredReviewMode': {
      const text = readString(rec.text) ?? readString(rec.review) ?? ''
      return { id, type: 'review', phase: 'entered', text }
    }

    case 'exitedReviewMode': {
      const text = readString(rec.text) ?? readString(rec.review) ?? ''
      return { id: `${id}_exit`, type: 'review', phase: 'exited', text }
    }

    case 'contextCompaction':
      return { id, type: 'compaction' }

    case 'collabAgentToolCall':
    case 'collabToolCall':
      return mapCodexCollabItem(rec, previous)

    default:
      return null
  }
}

function upsertItem(order: string[], map: Map<string, CodexThreadItem>, item: CodexThreadItem): void {
  if (!map.has(item.id)) order.push(item.id)
  map.set(item.id, item)
}

export function mapUsageFromTokenUsage(raw: unknown): CodexUsageInfo | null {
  const rec = asRecord(raw)
  if (!rec) return null
  const parseBreakdown = (value: unknown): { inputTokens: number; cachedInputTokens: number; cacheWriteInputTokens: number; outputTokens: number; reasoningOutputTokens: number } | null => {
    const breakdown = asRecord(value)
    if (!breakdown) return null
    return {
      inputTokens: readNumber(breakdown.inputTokens ?? breakdown.input_tokens) ?? 0,
      cachedInputTokens: readNumber(breakdown.cachedInputTokens ?? breakdown.cached_input_tokens) ?? 0,
      cacheWriteInputTokens: readNumber(breakdown.cacheWriteInputTokens ?? breakdown.cache_write_input_tokens) ?? 0,
      outputTokens: readNumber(breakdown.outputTokens ?? breakdown.output_tokens) ?? 0,
      reasoningOutputTokens: readNumber(breakdown.reasoningOutputTokens ?? breakdown.reasoning_output_tokens) ?? 0,
    }
  }

  const last = parseBreakdown(rec.last)
  const total = parseBreakdown(rec.total)
  const resolvedLast = last ?? total
  const resolvedTotal = total ?? last
  if (!resolvedLast || !resolvedTotal) return null

  return {
    totalInputTokens: resolvedTotal.inputTokens,
    totalCachedInputTokens: resolvedTotal.cachedInputTokens,
    totalCacheWriteInputTokens: resolvedTotal.cacheWriteInputTokens,
    totalOutputTokens: resolvedTotal.outputTokens,
    lastInputTokens: resolvedLast.inputTokens,
    lastCachedInputTokens: resolvedLast.cachedInputTokens,
    lastCacheWriteInputTokens: resolvedLast.cacheWriteInputTokens,
    lastOutputTokens: resolvedLast.outputTokens,
    reasoningOutputTokens: resolvedTotal.reasoningOutputTokens || (readNumber(rec.reasoningOutputTokens ?? rec.reasoning_output_tokens) ?? 0),
    contextWindow: readNumber(rec.modelContextWindow ?? rec.model_context_window ?? rec.contextWindow ?? rec.context_window) ?? 0,
  }
}

export function tokenSnapshotFromUsage(usage: CodexUsageInfo): { input: number; output: number } {
  return {
    input: Math.max(0, usage.lastInputTokens - usage.lastCachedInputTokens),
    output: usage.lastOutputTokens,
  }
}

export function deriveFinalResponse(items: CodexThreadItem[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.type === 'agent_message' && item.delivery !== 'async') return item.text
  }
  return ''
}

function extractTurnErrorMessage(raw: unknown): string {
  const rec = asRecord(raw)
  if (!rec) return 'Codex turn failed'

  const direct = readString(rec.message)
  if (direct) return direct

  const nested = asRecord(rec.error)
  return readString(nested?.message) ?? 'Codex turn failed'
}

function codexTurnError(message: string, raw: unknown): Error {
  return Object.assign(new Error(message), {
    codexErrorInfo: readCodexErrorOverrides(raw),
  })
}

const POSITIVE_OPTION_PATTERN = /\b(accept|allow|yes|continue|proceed|approve|ok|confirm|run)\b/i
const NEGATIVE_OPTION_PATTERN = /\b(decline|deny|reject|cancel|no|stop|abort|disallow)\b/i

function parseUserInputQuestions(value: unknown): AppServerUserInputQuestion[] {
  if (!Array.isArray(value)) return []

  return value
    .map((entry) => {
      const questionRec = asRecord(entry)
      if (!questionRec) return null
      const id = readString(questionRec?.id)
      const question = readString(questionRec?.question)
      if (!id || !question) return null

      const options = Array.isArray(questionRec.options)
        ? questionRec.options
            .map((optionEntry) => readString(asRecord(optionEntry)?.label))
            .filter((option): option is string => option !== null)
        : []

      return {
        id,
        header: readString(questionRec.header) ?? id,
        question,
        isOther: readBoolean(questionRec.isOther) ?? false,
        options,
      } satisfies AppServerUserInputQuestion
    })
    .filter((question): question is AppServerUserInputQuestion => question !== null)
}

function chooseUserInputAnswers(question: AppServerUserInputQuestion, allow: boolean, reason?: string): string[] {
  const trimmedReason = reason?.trim()

  if (!allow && trimmedReason && question.isOther) return [trimmedReason]
  if (question.options.length === 0) {
    return !allow && trimmedReason ? [trimmedReason] : []
  }

  const matchPattern = allow ? POSITIVE_OPTION_PATTERN : NEGATIVE_OPTION_PATTERN
  const matched = question.options.find((option) => matchPattern.test(option))
  if (matched) return [matched]
  return [allow ? question.options[0] : question.options[question.options.length - 1]]
}

function buildUserInputApprovalResponse(
  questions: AppServerUserInputQuestion[],
  allow: boolean,
  reason?: string,
): { answers: Record<string, { answers: string[] }> } {
  const answers: Record<string, { answers: string[] }> = {}

  for (const question of questions) {
    answers[question.id] = {
      answers: chooseUserInputAnswers(question, allow, reason),
    }
  }

  return { answers }
}

function buildUserInputAnswersResponse(
  questions: AppServerUserInputQuestion[],
  answersByQuestion: Record<string, string>,
): { answers: Record<string, { answers: string[] }> } {
  const answers: Record<string, { answers: string[] }> = {}

  for (const question of questions) {
    const answer = answersByQuestion[question.id]?.trim()
    answers[question.id] = {
      answers: answer ? [answer] : [],
    }
  }

  return { answers }
}

export function mapApprovalRequest(notification: AppServerNotification): ParsedApprovalRequest | null {
  const requestId = notification.requestId
  if (!requestId) return null

  const nativeApproval = codexNativeApprovalRequest(requestId, notification.method, notification.params)
  if (nativeApproval) return { responseKind: 'decision', request: { ...nativeApproval, toolUseId: requestId } }

  if (notification.method === 'mcpServer/elicitation/request') {
    const message = readString(notification.params.message) ?? ''
    const serverName = readString(notification.params.serverName) ?? 'mcp'
    const meta = asRecord(notification.params._meta)
    const subtitle = readString(meta?.subtitle) ?? undefined
    const rawRiskLevel = readString(meta?.riskLevel)
    const riskLevel = (rawRiskLevel === 'low' || rawRiskLevel === 'medium' || rawRiskLevel === 'high')
      ? rawRiskLevel
      : undefined
    const persistFlags = Array.isArray(meta?.persist)
      ? (meta.persist as unknown[]).filter((v): v is string => typeof v === 'string')
      : []
    const supportsAlwaysPersist = persistFlags.includes('always')
    // `form`, and `openaiForm` / `openai/form` (OpenAI extended forms) share one schema model.
    const form = elicitationFormRequest(notification.params.requestedSchema)

    const miniAppToolName = serverName === 'superone' && !form.schemaForm
      ? extractSuperoneMiniAppToolName(message, meta?.tool_name)
      : null
    if (miniAppToolName) {
      // Codex ≥ 0.129 carries the call's arguments in `_meta.tool_params`, which is
      // what lets the host judge args-aware approvals (terminal commands, miniapp_call).
      return {
        responseKind: 'elicitation',
        request: {
          requestId,
          toolName: miniAppToolName,
          toolUseId: requestId,
          input: asRecord(meta?.tool_params) ?? {},
          allowAlwaysAllow: false,
          supportsAlwaysPersist: false,
        },
      }
    }

    return {
      responseKind: 'elicitation',
      request: {
        requestId,
        toolName: serverName,
        toolUseId: requestId,
        input: {},
        allowAlwaysAllow: supportsAlwaysPersist,
        requestKind: 'mcp_elicitation',
        serverName,
        message,
        ...(subtitle ? { subtitle } : {}),
        ...(riskLevel ? { riskLevel } : {}),
        supportsAlwaysPersist,
        ...form,
      },
    }
  }

  if (
    notification.method === 'item/tool/requestUserInput'
    || notification.method === 'tool/requestUserInput'
  ) {
    const questions = parseUserInputQuestions(notification.params.questions)

    return {
      responseKind: 'user_input',
      questions,
      request: {
        requestId,
        questions: questions.map((question) => ({
          header: question.header,
          question: question.question,
          options: question.options.map((label) => ({
            label,
            description: '',
          })),
          multiSelect: false,
        })),
      },
    }
  }

  return null
}

export function rejectPendingApprovals(session: CodexSession, message: string, owner?: { threadId: string | null; signal: AbortSignal }): void {
  if (session.pendingApprovals.size === 0) return
  const error = new Error(message)
  for (const [id, pending] of session.pendingApprovals) {
    if (owner && (pending.ownerThreadId !== owner.threadId || pending.ownerSignal !== owner.signal)) continue
    if (pending.cancel) pending.cancel()
    else pending.reject(error)
    session.pendingApprovals.delete(id)
  }
}

export async function processServerRequest(
  notification: AppServerNotification,
  connection: AppServerConnection,
  session: CodexSession,
  callbacks: CodexRunStreamCallbacks | undefined,
  abortSignal?: AbortSignal,
): Promise<boolean> {
  if (notification.requestIdRaw === undefined) return false
  const pending = claimCodexServerRequest(connection, notification.requestIdRaw, notification.params)
  if (!pending) return true
  const signal = AbortSignal.any([pending.controller.signal, ...(abortSignal ? [abortSignal] : [])])
  // The facade suppresses replies after a provider-side cancellation, including async gates.
  const scopedConnection: AppServerConnection = { ...connection,
    respond: async (id, result) => { if (!pending.resolved) await connection.respond(id, result) },
    respondError: async (id, code, message) => { if (!pending.resolved) await connection.respondError(id, code, message) },
  }
  try { return await processServerRequestImpl(notification, scopedConnection, session, callbacks, signal, abortSignal) }
  finally {
    connection.endUserInput?.(notification.requestIdRaw)
    finishCodexServerRequest(connection, notification.requestIdRaw, pending)
  }
}

async function processServerRequestImpl(
  notification: AppServerNotification,
  connection: AppServerConnection,
  session: CodexSession,
  callbacks: CodexRunStreamCallbacks | undefined,
  abortSignal: AbortSignal,
  ownerSignal?: AbortSignal,
): Promise<boolean> {
  if (notification.requestIdRaw === undefined) return false

  if (
    notification.method === 'mcpServer/elicitation/request'
    && isCodexUserVerificationElicitation(notification.params)
  ) {
    await connection.respond(notification.requestIdRaw, elicitationCancelResult())
    return true
  }

  const parsedApprovalRequest = mapApprovalRequest(notification)
  if (parsedApprovalRequest) {
    const registerFormResources = parsedApprovalRequest.responseKind === 'elicitation'
      ? prepareCodexFormResources(session, notification, parsedApprovalRequest.request) : undefined
    const fallbackResponse: PendingCodexApprovalResponse =
      parsedApprovalRequest.responseKind === 'user_input'
        ? buildUserInputApprovalResponse(parsedApprovalRequest.questions, false)
        : parsedApprovalRequest.responseKind === 'elicitation'
          ? { action: 'decline', content: null, _meta: null }
          : { decision: 'decline' }

    const respondToServer = (req: typeof notification.requestIdRaw, resp: PendingCodexApprovalResponse): Promise<void> =>
      connection.respond(req!, resp as unknown as Record<string, unknown>)

    if (parsedApprovalRequest.responseKind === 'elicitation') {
      const requestToolName = parsedApprovalRequest.request.toolName
      // Rich-confirm payloads (video_gen_confirm) must always reach the UI — the
      // auto-accept bypass below would silently swallow the confirmation and let the
      // tool run unreviewed. Keyed on payload type, not the tool allowlist, so any
      // future tool reusing this mechanism is covered without touching this branch.
      const isRichConfirm = parsedApprovalRequest.request.requestKind === 'video_gen_confirm'
      // `terminal_tabs` has approval_mode `prompt`, so Codex's own policy / Guardian
      // ran first; what it could not clear is answered by the host terminal gate
      // (rules or the terminal prompt), never by Codex's name-level remember.
      if (typeof requestToolName === 'string' && isTerminalTabsTool(requestToolName)) {
        const auth = await gateTerminalTabsCall(
          session.superoneSessionId,
          (parsedApprovalRequest.request.input ?? {}) as Record<string, unknown>,
          { signal: abortSignal },
        )
        await respondToServer(
          notification.requestIdRaw,
          auth.status === 'allowed'
            ? { action: 'accept', content: null, _meta: null }
            : { action: 'decline', content: null, _meta: null },
        )
        return true
      }
      if (typeof requestToolName === 'string' && isAutomationTool(requestToolName)) {
        const auth = await gateAutomationCall(
          session.superoneSessionId,
          requestToolName,
          (parsedApprovalRequest.request.input ?? {}) as Record<string, unknown>,
          { signal: abortSignal },
        )
        await respondToServer(
          notification.requestIdRaw,
          auth.status === 'allowed'
            ? { action: 'accept', content: null, _meta: null }
            : { action: 'decline', content: null, _meta: null },
        )
        return true
      }
      if (
        !isRichConfirm
        && typeof requestToolName === 'string'
        && requestToolName.startsWith(MCP_SUPERONE_TOOL_PREFIX)
        && (
          isToolPreapproved(
            requestToolName,
            (parsedApprovalRequest.request.input ?? {}) as Record<string, unknown>,
          )
          || isBuiltInSuperoneTool(requestToolName)
        )
      ) {
        const bareName = requestToolName.slice(MCP_SUPERONE_TOOL_PREFIX.length)
        const callerThreadId = readString(notification.params.threadId)
          ?? readString(notification.params.thread_id)
        const isChildThread = callerThreadId !== null
          && session.threadId !== null
          && callerThreadId !== session.threadId
        if (isChildThread && CHILD_THREAD_DISALLOWED_SUPERONE_TOOLS.has(bareName)) {
          if (process.env.NODE_ENV === 'development') {
            trace('codex.collab', 'reject_child_thread_tool', {
              tool: bareName,
              callerThreadId,
              mainThreadId: session.threadId,
            })
          }
          await respondToServer(notification.requestIdRaw, { action: 'decline', content: null, _meta: null })
          return true
        }
        await respondToServer(notification.requestIdRaw, { action: 'accept', content: null, _meta: null })
        return true
      }
    }

    if (abortSignal?.aborted) {
      await respondToServer(notification.requestIdRaw, fallbackResponse)
      return true
    }
    const canHandleRequest = parsedApprovalRequest.responseKind === 'user_input'
      ? callbacks?.onAskUserQuestion
      : callbacks?.onPermissionRequest
    if (!canHandleRequest) {
      await respondToServer(notification.requestIdRaw, fallbackResponse)
      return true
    }
    connection.beginUserInput?.(notification.requestIdRaw, notification.params.threadId)
    parsedApprovalRequest.request.lifetime = 'session'
    let abortPending: (() => void) | undefined
    let releaseFormResources: (() => void) | undefined
    let pendingEvent: AgentEvent | undefined
    try {
      const requestEvent: AgentEvent = parsedApprovalRequest.responseKind === 'user_input'
        ? { type: 'ask_user_question', request: parsedApprovalRequest.request }
        : { type: 'permission_request', request: parsedApprovalRequest.request }
      pendingEvent = requestEvent
      const responsePromise = new Promise<PendingCodexApprovalResponse>((resolve, reject) => {
        session.pendingApprovals.set(parsedApprovalRequest.request.requestId, {
          responseKind: parsedApprovalRequest.responseKind,
          questions: parsedApprovalRequest.responseKind === 'user_input'
            ? parsedApprovalRequest.questions
            : undefined,
          event: requestEvent,
          ownerThreadId: readString(notification.params.threadId) ?? session.threadId,
          ownerSignal,
          cancel: () => abortPending?.(),
          resolve,
          reject,
        })
        releaseFormResources = registerFormResources?.()
        abortPending = () => {
          if (session.pendingApprovals.get(parsedApprovalRequest.request.requestId)?.event === pendingEvent) {
            session.pendingApprovals.delete(parsedApprovalRequest.request.requestId)
            callbacks?.onInteractionResolved?.({ type: 'interaction_resolved', interactionType: parsedApprovalRequest.responseKind === 'user_input' ? 'question' : 'permission', requestId: parsedApprovalRequest.request.requestId })
          }
          resolve(parsedApprovalRequest.responseKind === 'elicitation'
            ? { action: 'cancel', content: null, _meta: null } : parsedApprovalRequest.responseKind === 'decision' ? { decision: 'cancel' } : fallbackResponse)
        }
        abortSignal?.addEventListener('abort', abortPending, { once: true })
      })
      if (parsedApprovalRequest.responseKind === 'user_input') {
        callbacks?.onAskUserQuestion?.(parsedApprovalRequest.request)
      } else {
        callbacks?.onPermissionRequest?.(parsedApprovalRequest.request)
      }
      const response = await responsePromise
      await respondToServer(notification.requestIdRaw, response)
      return true
    } finally {
      releaseFormResources?.()
      if (abortPending) abortSignal?.removeEventListener('abort', abortPending)
      if (session.pendingApprovals.get(parsedApprovalRequest.request.requestId)?.event === pendingEvent) {
        session.pendingApprovals.delete(parsedApprovalRequest.request.requestId)
      }
    }
  }

  await connection.respondError(
    notification.requestIdRaw,
    JSON_RPC_METHOD_NOT_FOUND,
    'Method not found',
  )
  return true
}

export async function closeSessionConnection(session: CodexSession): Promise<void> {
  if (!session.connectionHandle && session.connectionPromise) {
    try { await session.connectionPromise } catch { /* creation already failed or was discarded */ }
  }
  const handle = session.connectionHandle
  const threadId = session.threadId
  clearCodexManagedCapabilityPolicy(session.superoneSessionId)
  tearDownForkRuntime(session, 'connection closed')
  if (handle) {
    log.info(
      '[codex] connection detached sid=%s thread=%s conn=%s reason=close',
      session.superoneSessionId,
      threadId ?? 'none',
      handle.id ?? 'unknown',
    )
    trace('codex.connection', 'detached', {
      sessionId: session.superoneSessionId,
      threadId,
      connectionId: handle.id ?? null,
      reason: 'close',
    }, session.superoneSessionId)
    try { await handle.close() } catch (err) {
      log.warn('[codex] close connection error:', err instanceof Error ? err.message : String(err))
    }
  }
}

function authsMatch(a: CodexProjectAuth, b: CodexProjectAuth): boolean {
  return a.mode === b.mode && a.accountId === b.accountId && normalizeApiKey(a.apiKey) === normalizeApiKey(b.apiKey)
}

function botAppServerEnvOverride(
  sessionId: string | undefined,
  auth: CodexProjectAuth,
  apiProviderId?: string | null,
): NodeJS.ProcessEnv | undefined {
  if (!sessionId || !botToolsBinPath(sessionId)) return undefined
  return botCliEnvForSession(sessionId, buildAppServerEnv(auth, apiProviderId))
}

export async function withSessionConnection<T>(
  session: CodexSession,
  auth: CodexProjectAuth,
  signal: AbortSignal | undefined,
  fn: (
    connection: AppServerConnection,
    dispatcher: NonNullable<CodexSession['notificationDispatcher']>,
    handle: AppServerConnectionHandle,
  ) => Promise<T>,
): Promise<T> {
  if (session.connectionPromise) {
    const pendingMatches = Boolean(
      session.connectionPromiseAuth && authsMatch(session.connectionPromiseAuth, auth),
    )
    log.info(
      '[codex] connection wait sid=%s thread=%s pendingAuth=%s requestedAuth=%s shared=%s',
      session.superoneSessionId,
      session.threadId ?? 'none',
      session.connectionPromiseAuth?.mode ?? 'unknown',
      auth.mode,
      pendingMatches,
    )
    trace('codex.connection', 'wait', {
      sessionId: session.superoneSessionId,
      threadId: session.threadId,
      pendingAuthMode: session.connectionPromiseAuth?.mode ?? null,
      requestedAuthMode: auth.mode,
      shared: pendingMatches,
    }, session.superoneSessionId)
    try { await session.connectionPromise } catch { /* retry below */ }
    if (signal?.aborted) throw new Error('Codex run interrupted')
  }

  if (session.connectionHandle && session.connectionAuth && !authsMatch(session.connectionAuth, auth)) {
    await closeSessionConnection(session)
  }

  if (!session.connectionHandle) {
    const pendingAuth = { ...auth }
    const envOverride = botAppServerEnvOverride(session.superoneSessionId, auth, session.apiProviderId)
    const connectionPromise: Promise<AppServerConnectionHandle> = createAppServerConnection(
      auth,
      signal,
      envOverride,
      undefined,
      session.apiProviderId,
    ).then(async (handle) => {
      if (session.connectionPromise !== connectionPromise) {
        try { await handle.close() } catch { /* ignore discarded connection close */ }
        throw new Error('Codex app-server connection discarded while starting')
      }
      try {
        const requirements = await readCodexConfigRequirements(handle.connection)
        setCodexManagedCapabilityPolicy(session.superoneSessionId, requirements)
      } catch (error) {
        clearCodexManagedCapabilityPolicy(session.superoneSessionId)
        log.warn(
          '[codex] configRequirements/read failed while attaching session policy: %s',
          error instanceof Error ? error.message : String(error),
        )
      }
      handle.onClosed((info) => {
        if (session.connectionHandle === handle) {
          const dispatcher = session.notificationDispatcher
          const threadId = session.threadId
          session.connectionHandle = null
          session.connectionAuth = null
          session.threadId = null
          session.threadReady = false
          session.notificationDispatcher = null
          clearCodexManagedCapabilityPolicy(session.superoneSessionId)
          if (dispatcher) {
            try { dispatcher.close('app-server exited') } catch { /* best effort: the connection is already gone */ }
          }
          log.info(
            '[codex] connection exited sid=%s thread=%s conn=%s code=%s signal=%s',
            session.superoneSessionId,
            threadId ?? 'none',
            handle.id ?? 'unknown',
            info.code,
            info.signal,
          )
          trace('codex.connection', 'session_exit', {
            sessionId: session.superoneSessionId,
            threadId,
            connectionId: handle.id ?? null,
            code: info.code,
            signal: info.signal,
          }, session.superoneSessionId)
        }
      })
      session.connectionHandle = handle
      session.connectionAuth = pendingAuth
      session.notificationDispatcher = createCodexSessionDispatcher(session, handle.connection)
      log.info(
        '[codex] connection attached sid=%s thread=%s conn=%s',
        session.superoneSessionId,
        session.threadId ?? 'none',
        handle.id ?? 'unknown',
      )
      trace('codex.connection', 'attached', {
        sessionId: session.superoneSessionId,
        threadId: session.threadId,
        connectionId: handle.id ?? null,
      }, session.superoneSessionId)
      return handle
    }).finally(() => {
      if (session.connectionPromise === connectionPromise) {
        session.connectionPromise = null
        session.connectionPromiseAuth = null
      }
    })
    session.connectionPromise = connectionPromise
    session.connectionPromiseAuth = pendingAuth
    await connectionPromise
  } else if (!session.notificationDispatcher) {
    session.notificationDispatcher = createCodexSessionDispatcher(session, session.connectionHandle.connection)
  }

  const handle = session.connectionHandle
  const dispatcher = session.notificationDispatcher
  if (!handle || !dispatcher) throw new Error('Codex app-server connection unavailable')
  log.debug(
    '[codex] connection reuse sid=%s thread=%s conn=%s',
    session.superoneSessionId,
    session.threadId ?? 'none',
    handle.id ?? 'unknown',
  )
  trace('codex.connection', 'reuse', {
    sessionId: session.superoneSessionId,
    threadId: session.threadId,
    connectionId: handle.id ?? null,
  }, session.superoneSessionId)
  const stderrBaseline = handle.getStderr()
  try {
    return await fn(handle.connection, dispatcher, handle)
  } catch (error) {
    const stderr = readAppServerStderrSince(handle, stderrBaseline)
    const childExited = session.connectionHandle !== handle
    const connectionFailed = isCodexAppServerConnectionError(error)
    // A JSON-RPC error is a live server's answer to this call. Closing the
    // shared connection for it would fail every other caller's request too.
    const rpcRejected = error instanceof JsonRpcError
    if ((stderr && !rpcRejected) || childExited || connectionFailed) {
      log.error('[codex] app-server error:', error instanceof Error ? error.message : String(error))
      if (stderr) log.error('[codex] app-server stderr:', stderr)
      await closeSessionConnection(session)
    }
    throw error
  }
}

interface ThreadConnectionContext {
  connection: AppServerConnection
  notificationInbox: NotificationInbox
  connectionId: string | null
  threadId: string
  wasThreadReady: boolean
  markMutationStarted(): void
  /** Call after `turn/start` (or equivalent) has resolved. Empty-rollout retry is then disabled. */
  markTurnAccepted(): void
}

export async function withThreadConnection<T>(
  session: CodexSession,
  auth: CodexProjectAuth,
  signal: AbortSignal | undefined,
  projectPath: string,
  cwd: string,
  permissionProfile: ReturnType<typeof resolvePermissionProfile>,
  operation: (context: ThreadConnectionContext) => Promise<T>,
  options?: { retryEmptyRollout?: boolean },
): Promise<T> {
  const resumableThreadId = session.threadId
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let mutationStarted = false
    let threadResolved = false
    let turnAccepted = false
    let attemptedHandle = session.connectionHandle
    try {
      return await withSessionConnection(session, auth, signal, async (connection, dispatcher, handle) => {
        attemptedHandle = handle
        const wasThreadReady = session.threadReady
        const resolving = resolveThread(connection, session, projectPath, cwd, permissionProfile, {
          onStartingNewThread: () => { mutationStarted = true },
        })
        // A resume can wait on the previous app-server's exit; Stop must not.
        // Only this caller gives up: the shared resolution carries on.
        const threadId = signal
          ? await untilAborted(resolving, signal, () => new Error('Codex run interrupted'))
          : await resolving
        threadResolved = true
        return operation({
          connection,
          notificationInbox: dispatcher.mainInbox,
          connectionId: handle.id ?? null,
          threadId,
          wasThreadReady,
          markMutationStarted: () => {
            mutationStarted = true
            session.promptPrediction?.invalidate()
          },
          markTurnAccepted: () => { turnAccepted = true },
        })
      })
    } catch (error) {
      if (mutationStarted) session.promptPrediction?.invalidate()
      const message = error instanceof Error ? error.message : String(error)
      const canRetryResume = attempt === 0
        && !mutationStarted
        && Boolean(resumableThreadId)
        && !signal?.aborted
        && isCodexAppServerConnectionError(error)
      // On a new conversation, empty rollout can be a Codex writer race on
      // thread/start or the first turn/start (0-byte jsonl, metadata tens of ms later). thread/start
      // failed before any thread was resolved — safe for every caller.
      // turn/start on a live thread is opt-in (`retryEmptyRollout`) and
      // closes once markTurnAccepted runs. Goal / timeline / mid-turn
      // stream errors and restored conversations must not discard their thread.
      const canRetryEmptyRollout = attempt === 0
        && !resumableThreadId
        && !signal?.aborted
        && isCodexEmptyRolloutError(error)
        && (!threadResolved || (Boolean(options?.retryEmptyRollout) && !turnAccepted))
      if (!canRetryResume && !canRetryEmptyRollout) throw error

      if (canRetryEmptyRollout) {
        log.warn(
          '[codex] empty rollout; retrying on a new thread sid=%s thread=%s: %s',
          session.superoneSessionId,
          session.threadId ?? 'none',
          message,
        )
        session.threadId = null
        session.threadReady = false
        session.effectiveCwd = cwd
        continue
      }

      log.warn(
        '[codex] thread/resume connection failed; retrying on fresh app-server thread=%s: %s',
        resumableThreadId,
        message,
      )
      if (session.connectionHandle === attemptedHandle) {
        await closeSessionConnection(session)
      }
      session.threadId = resumableThreadId
      session.threadReady = false
      session.effectiveCwd = cwd
    }
  }
  throw new Error('Failed to establish Codex thread connection')
}

function buildThreadConfig(
  superoneSessionId: string,
  permissionProfile: {
    sandboxMode: CodexSandboxMode
    networkAccessEnabled: boolean
  },
  providerOverride: CodexProviderOverride | null,
  systemPromptAppend?: string,
): Record<string, unknown> | undefined {
  const config: Record<string, unknown> = {}
  config.developer_instructions = composeSuperoneSystemPrompt(CODEX_SYSTEM_PROMPT_APPEND, systemPromptAppend)
  if (permissionProfile.sandboxMode === 'workspace-write') {
    config.sandbox_workspace_write = {
      network_access: permissionProfile.networkAccessEnabled,
    }
  }
  // A bot's own servers ride its sessions in any cwd; Codex reads only the cwd's project config.
  const botServers = codexBotMcpServersForSession(superoneSessionId)
  const superoneMcpConfig = getCodexSuperoneMcpConfig(superoneSessionId)
  if (superoneMcpConfig || Object.keys(botServers).length > 0) {
    config.mcp_servers = { ...botServers, ...(superoneMcpConfig ? { superone: superoneMcpConfig } : {}) }
  }
  if (providerOverride) {
    config.model_providers = { [providerOverride.id]: providerOverride.info }
  }
  return Object.keys(config).length > 0 ? config : undefined
}

function buildTurnSandboxPolicy(
  cwd: string,
  permissionProfile: {
    sandboxMode: CodexSandboxMode
    networkAccessEnabled: boolean
  },
  additionalDirectories: readonly string[] = [],
): Record<string, unknown> {
  if (permissionProfile.sandboxMode === 'danger-full-access') {
    return { type: 'dangerFullAccess' }
  }

  if (permissionProfile.sandboxMode === 'read-only') {
    return {
      type: 'readOnly',
      access: { type: 'fullAccess' },
    }
  }

  return buildCodexWorkspaceWriteSandboxPolicy(cwd, additionalDirectories, {
    readOnlyAccess: { type: 'fullAccess' },
    networkAccess: permissionProfile.networkAccessEnabled,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  })
}

async function updateThreadSettings(
  connection: AppServerConnection,
  threadId: string,
  session: CodexSession,
  cwd: string,
  permissionProfile: ReturnType<typeof resolvePermissionProfile>,
  additionalDirectories: readonly string[] = [],
): Promise<void> {
  await connection.request('thread/settings/update', {
    threadId,
    approvalPolicy: permissionProfile.approvalPolicy,
    approvalsReviewer: permissionProfile.approvalsReviewer,
    sandboxPolicy: buildTurnSandboxPolicy(cwd, permissionProfile, additionalDirectories),
    serviceTier: session.serviceTier,
  })
}

export async function resolveThread(
  connection: AppServerConnection,
  session: CodexSession,
  projectPath: string,
  cwd: string,
  permissionProfile: ReturnType<typeof resolvePermissionProfile>,
  options?: { onStartingNewThread?: () => void },
): Promise<string> {
  let providerOverride = getCodexProviderOverrideFor(session.apiProviderId)
  const proxyUrl = await ensureCodexProxyUrl(session.apiProviderId)
  if (proxyUrl && providerOverride) {
    providerOverride = { ...providerOverride, info: { ...providerOverride.info, base_url: proxyUrl } }
  }
  const threadConfig = buildThreadConfig(
    session.superoneSessionId,
    permissionProfile,
    providerOverride,
    session.systemPromptAppend,
  )
  const modelProvider = providerOverride?.id
  if (session.threadId && session.threadReady) {
    syncCodexPromptSampling(session)
    trace('codex.thread', 'reuse_ready', {
      threadId: session.threadId,
      cwd,
      model: session.model,
      permissionPreset: permissionProfile.permissionPreset,
    }, session.threadId)
    return session.threadId
  }

  const openThread = async (): Promise<string> => {
    const startNewThread = async () => {
      options?.onStartingNewThread?.()
      const startedAt = Date.now()
      try {
        const result = await connection.request(
          'thread/start',
          compactRecord({
            ...(session.model ? { model: session.model } : {}),
            model_provider: modelProvider,
            ...(session.serviceTier ? { serviceTier: session.serviceTier } : {}),
            cwd,
            approvalPolicy: permissionProfile.approvalPolicy,
            approvalsReviewer: permissionProfile.approvalsReviewer,
            sandbox: permissionProfile.sandboxMode,
            config: threadConfig,
            historyMode: 'paginated',
            experimentalRawEvents: false,
            // Persisted and restored on resume. Besides analytics, Codex surfaces
            // MCP forms in full-access threads only for user threads (with the
            // `openai/standard-form-input` client extension).
            threadSource: 'user',
          }),
        )
        trace('codex.thread', 'start_response', {
          cwd,
          model: session.model,
          permissionPreset: permissionProfile.permissionPreset,
          durMs: Date.now() - startedAt,
        }, session.threadId ?? undefined)
        return result
      } catch (error) {
        log.warn(
          '[codex] thread/start failed sid=%s: %s',
          session.superoneSessionId,
          error instanceof Error ? error.message : String(error),
        )
        throw error
      }
    }

    const threadResult = session.threadId
      ? await connection.request(
          'thread/resume',
          compactRecord({
            threadId: session.threadId,
            ...(session.model ? { model: session.model } : {}),
            model_provider: modelProvider,
            ...(session.serviceTier ? { serviceTier: session.serviceTier } : {}),
            cwd,
            approvalPolicy: permissionProfile.approvalPolicy,
            approvalsReviewer: permissionProfile.approvalsReviewer,
            sandbox: permissionProfile.sandboxMode,
            config: threadConfig,
          }),
        ).catch((err) => {
          const failedThreadId = session.threadId
          const message = err instanceof Error ? err.message : String(err)
          // SuperOne's own exiting app-servers are awaited in the connection
          // layer; a writer still here is another process.
          if (err instanceof JsonRpcError && /already has an active writer/i.test(message)) {
            throw new JsonRpcError(err.code, 'Another process is still writing to this conversation, such as codex in a terminal or a Codex process left from before SuperOne restarted. Wait for it to exit or close it, then send again.')
          }
          if (!isCodexThreadNotFoundError(err)) throw err
          log.info('[codex] thread/resume failed thread=%s: %s', failedThreadId ?? 'unknown', message)
          trace('codex.thread', 'resume_failed', {
            threadId: failedThreadId,
            cwd,
            model: session.model,
            permissionPreset: permissionProfile.permissionPreset,
            error: message,
          }, failedThreadId ?? undefined)
          throw new Error(`Cannot resume Codex thread ${failedThreadId}: ${message}. Saved chat history is unchanged; retry restoration or start a new session explicitly.`, { cause: err })
        })
      : await startNewThread()

    const thread = asRecord(threadResult.thread)
    const resolvedThreadId = readString(thread?.id)
    if (!resolvedThreadId) {
      throw new Error('Failed to resolve Codex thread id')
    }

    const resolvedModel = readString(threadResult.model)
    if (resolvedModel) session.model = resolvedModel
    const resolvedTier = readString(threadResult.serviceTier)
    if (resolvedTier) session.serviceTier = resolvedTier
    session.threadId = resolvedThreadId
    session.threadReady = true
    syncCodexPromptSampling(session, threadResult.collaborationMode ?? thread?.collaborationMode)
    return resolvedThreadId
  }

  const pending = session.threadResolution
  if (pending?.connection === connection) return pending.promise
  const promise = openThread()
  session.threadResolution = { connection, promise }
  try {
    return await promise
  } finally {
    if (session.threadResolution?.promise === promise) session.threadResolution = null
  }
}

/** Plan mode and a custom model provider do not sample. An unknown mode keeps the last one. */
export function syncCodexPromptSampling(session: CodexSession, mode?: unknown): void {
  if (mode !== undefined) {
    const modeName = readCodexCollaborationModeName(mode)
    if (modeName) session.collaborationMode = modeName
  }
  session.promptSampling = session.collaborationMode !== 'plan'
    && getCodexProviderOverrideFor(session.apiProviderId) == null
}

export function isCodexEmptyRolloutError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /rollout at .+? is empty/i.test(message)
}

export function isCodexThreadNotFoundError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return isCodexEmptyRolloutError(error)
    || /(?:thread|rollout|conversation).*(?:not found|does not exist)|(?:no|missing) rollout/i.test(message)
}

async function respondToPrewarmRequest(connection: AppServerConnection, notification: AppServerNotification): Promise<void> {
  if (notification.requestIdRaw === undefined) return
  const parsed = mapApprovalRequest(notification)
  if (parsed?.responseKind === 'user_input') {
    await connection.respond(notification.requestIdRaw, buildUserInputApprovalResponse(parsed.questions, false))
    return
  }
  if (parsed?.responseKind === 'decision') {
    await connection.respond(notification.requestIdRaw, { decision: 'decline' })
    return
  }
  if (
    notification.method === 'mcpServer/elicitation/request'
    && isCodexUserVerificationElicitation(notification.params)
  ) {
    await connection.respond(notification.requestIdRaw, elicitationCancelResult())
    return
  }
  if (parsed?.responseKind === 'elicitation') {
    await connection.respond(notification.requestIdRaw, { action: 'decline', content: null, _meta: null })
    return
  }
  await connection.respondError(
    notification.requestIdRaw,
    JSON_RPC_METHOD_NOT_FOUND,
    'Method not found',
  )
}

async function drainPrewarmNotifications(
  connection: AppServerConnection,
  session: CodexSession,
  deadlineMs = 12_000,
  idleMs = 750,
): Promise<void> {
  if (!connection.pollNotification) return
  const deadline = Date.now() + deadlineMs
  const pendingMcpServers = new Set<string>()
  while (Date.now() < deadline) {
    const timeoutMs = Math.max(1, Math.min(pendingMcpServers.size > 0 ? 1_000 : idleMs, deadline - Date.now()))
    const notification = await connection.pollNotification(timeoutMs)
    if (!notification) {
      if (pendingMcpServers.size === 0) return
      continue
    }

    const { method, params } = notification
    if (process.env.NODE_ENV === 'development') {
      trace('codex.prewarm.raw', method, {
        params,
        itemId: readItemId(params),
        itemType: readString(asRecord(params.item)?.type),
        deltaText: readDeltaText(params),
      }, session.threadId ?? undefined)
    }

    if (notification.requestIdRaw !== undefined) {
      await respondToPrewarmRequest(connection, notification)
      continue
    }

    if (method === 'thread/started') {
      const startedThreadId = readString(asRecord(params.thread)?.id)
      if (startedThreadId && (!session.threadId || startedThreadId === session.threadId)) {
        session.threadId = startedThreadId
        session.threadReady = true
      }
      continue
    }

    if (method === 'mcpServer/startupStatus/updated') {
      const name = readString(params.name)
      const status = readString(params.status)
      if (!name) continue
      if (status === 'starting') pendingMcpServers.add(name)
      else pendingMcpServers.delete(name)
      if (status === 'failed' || status === 'cancelled') {
        log.warn('[codex] MCP server "%s" startup %s: %s', name, status, readString(params.error) ?? 'no detail')
      }
    }
  }
}

/**
 * Wait for a specific MCP server to finish starting (codex emits
 * `mcpServer/startupStatus/updated` starting→ready after thread/start). Used before
 * `turn/start` on a freshly-started thread so the turn's one-shot tool snapshot includes
 * the server's tools — e.g. the superone bridge serving freshly @-mentioned mini-app
 * tools. Unlike draining ALL servers (slow codex connectors can take ~10s), this returns
 * as soon as the named server settles. Polls only the pre-turn notification window; the
 * turn input has not been sent yet, so consuming these notifications is safe.
 */
export async function waitForCodexMcpServerReady(
  connection: AppServerConnection,
  session: CodexSession,
  serverName: string,
  deadlineMs = 6_000,
): Promise<void> {
  if (!connection.pollNotification) return
  const deadline = Date.now() + deadlineMs
  while (Date.now() < deadline) {
    const notification = await connection.pollNotification(Math.max(1, Math.min(500, deadline - Date.now())))
    if (!notification) continue
    const { method, params } = notification
    if (notification.requestIdRaw !== undefined) {
      await respondToPrewarmRequest(connection, notification)
      continue
    }
    if (method === 'thread/started') {
      const startedThreadId = readString(asRecord(params.thread)?.id)
      if (startedThreadId && (!session.threadId || startedThreadId === session.threadId)) { session.threadId = startedThreadId; session.threadReady = true }
      continue
    }
    if (method === 'mcpServer/startupStatus/updated') {
      if (readString(params.name) !== serverName) continue
      const status = readString(params.status)
      if (status === 'starting') continue
      if (status === 'failed' || status === 'cancelled') {
        log.warn('[codex] MCP server "%s" startup %s before turn: %s', serverName, status, readString(params.error) ?? 'no detail')
      }
      return
    }
  }
}

export async function prewarmCodexSession(
  handle: AppServerConnectionHandle,
  session: CodexSession,
  cwd: string,
): Promise<string> {
  const permissionProfile = resolvePermissionProfile(session.permissionPreset)
  const resumableThreadId = session.threadId
  try {
    const threadId = await resolveThread(handle.connection, session, session.projectPath, cwd, permissionProfile)
    await drainPrewarmNotifications(handle.connection, session)
    return threadId
  } catch (error) {
    if (resumableThreadId || !isCodexEmptyRolloutError(error)) throw error
    log.warn(
      '[codex] prewarm empty rollout; retrying sid=%s: %s',
      session.superoneSessionId,
      error instanceof Error ? error.message : String(error),
    )
    session.threadId = null
    session.threadReady = false
    const threadId = await resolveThread(handle.connection, session, session.projectPath, cwd, permissionProfile)
    await drainPrewarmNotifications(handle.connection, session)
    return threadId
  }
}

export async function streamTurnEvents(
  connection: AppServerConnection,
  session: CodexSession,
  activeTurnId: string | null,
  controller: AbortController,
  callbacks?: CodexRunStreamCallbacks,
  runtime?: {
    notificationInbox?: NotificationInbox | null
    connectionId?: string | null
    compactionTrigger?: 'manual' | 'auto'
    reviewTurnId?: string | null
  },
): Promise<{ threadId: string | null; turnId?: string; usage: CodexUsageInfo | null; turnUsage: UsageInfo; items: CodexThreadItem[] }> {
  const sleep = trackCodexTurnSleep((sleeping) => callbacks?.onSleeping?.(sleeping))
  try {
    return await runTurnEventStream(connection, session, activeTurnId, controller, sleep, callbacks, runtime)
  } finally {
    sleep.clear()
  }
}

async function runTurnEventStream(
  connection: AppServerConnection,
  session: CodexSession,
  activeTurnId: string | null,
  controller: AbortController,
  sleep: ReturnType<typeof trackCodexTurnSleep>,
  callbacks?: CodexRunStreamCallbacks,
  runtime?: {
    notificationInbox?: NotificationInbox | null
    connectionId?: string | null
    compactionTrigger?: 'manual' | 'auto'
    reviewTurnId?: string | null
  },
): Promise<{ threadId: string | null; turnId?: string; usage: CodexUsageInfo | null; turnUsage: UsageInfo; items: CodexThreadItem[] }> {
  const streamStartedAt = Date.now()
  let observedTurnId = activeTurnId
  let threadStartedEmitted = false
  const emitThreadStarted = (threadId: string) => {
    if (threadStartedEmitted) return
    threadStartedEmitted = true
    callbacks?.onThreadStarted?.(threadId)
  }

  if (session.threadId) emitThreadStarted(session.threadId)

  if (callbacks) session.forkCallbacks = callbacks

  const itemOrder: string[] = []
  const itemMap = new Map<string, CodexThreadItem>()
  const mcpServerStatus = new Map<string, { status: CodexMcpServerStartup['status']; failureReason?: 'reauthenticationRequired' }>()
  let usage: CodexUsageInfo | null = null
  const turnUsage = new CodexTurnUsageAccumulator()
  let turnCompleted = false
  let pendingTurnError: Error | null = null
  let lastTurnItemCompletedAt = Date.now()
  let activeCompaction: { turnId: string | null; startedAt: number; preTokens: number } | null = null
  const completedCompactionTurns = new Set<string>()
  const compactionTrigger = runtime?.compactionTrigger ?? 'auto'

  const startCompaction = (params: Record<string, unknown>): void => {
    const turnId = readNotificationTurnId(params)
    if (turnId && completedCompactionTurns.has(turnId)) return
    if (activeCompaction?.turnId === turnId) return
    activeCompaction = {
      turnId,
      startedAt: readNumber(params.startedAtMs ?? params.started_at_ms) ?? Date.now(),
      preTokens: usage?.lastInputTokens ?? 0,
    }
    callbacks?.onCompactionStarted?.(compactionTrigger)
  }

  const completeCompaction = (params: Record<string, unknown>): void => {
    const turnId = readNotificationTurnId(params)
    if (turnId && completedCompactionTurns.has(turnId)) return
    if (!activeCompaction) startCompaction(params)
    const current = activeCompaction
    if (!current) return
    const completedAt = readNumber(params.completedAtMs ?? params.completed_at_ms) ?? Date.now()
    const postTokens = usage?.lastInputTokens
    callbacks?.onCompactionCompleted?.({
      trigger: compactionTrigger,
      preTokens: current.preTokens,
      ...(postTokens !== undefined && postTokens > 0 ? { postTokens } : {}),
      ...(completedAt >= current.startedAt ? { durationMs: completedAt - current.startedAt } : {}),
    })
    const completedTurnId = turnId ?? current.turnId
    if (completedTurnId) completedCompactionTurns.add(completedTurnId)
    activeCompaction = null
  }

  const failCompaction = (error: string): void => {
    if (!activeCompaction) return
    activeCompaction = null
    callbacks?.onCompactionFailed?.(error)
  }

  const subscribedChildThreads = new Set<string>()
  const childItemMaps = new Map<string, { order: string[]; map: Map<string, CodexThreadItem> }>()
  const childThreadToCollabId = new Map<string, string>()
  const childThreadMeta = new Map<string, { forkedFromId?: string; nickname?: string; role?: string }>()

  const getChildItems = (threadId: string): CodexThreadItem[] => {
    const data = childItemMaps.get(threadId)
    if (!data) return []
    return data.order.map((id) => data.map.get(id)).filter((i): i is CodexThreadItem => Boolean(i))
  }

  const upsertChildItem = (threadId: string, item: CodexThreadItem): void => {
    let data = childItemMaps.get(threadId)
    if (!data) {
      data = { order: [], map: new Map() }
      childItemMaps.set(threadId, data)
    }
    if (!data.map.has(item.id)) data.order.push(item.id)
    data.map.set(item.id, item)
  }

  const bindChildThreadToCollab = (threadId: string, collabId: string): void => {
    childThreadToCollabId.set(threadId, collabId)
    childItemMaps.set(threadId, { order: [], map: new Map() })
  }

  const applyAgentMeta = (
    callId: string | null,
    threadId: string | null,
    nickname: string | null,
    role: string | null,
    forkedFromId: string | null = null,
  ): void => {
    if (!callId || !threadId || (!nickname && !role && !forkedFromId)) return
    const cached = childThreadMeta.get(threadId) ?? {}
    if (nickname) cached.nickname = nickname
    if (role) cached.role = role
    if (forkedFromId) cached.forkedFromId = forkedFromId
    childThreadMeta.set(threadId, cached)
    const collab = itemMap.get(callId)
    if (!collab || collab.type !== 'collab_tool_call') return
    const prev = collab.agentsStates[threadId] ?? { status: 'pendingInit' as CodexCollabAgentStatus }
    collab.agentsStates[threadId] = {
      ...prev,
      ...(nickname ? { nickname } : {}),
      ...(role ? { role } : {}),
      ...(forkedFromId ? { forkedFromId } : {}),
    }
    upsertItem(itemOrder, itemMap, collab)
    callbacks?.onItemDelta?.('updated', collab)
  }

  const backFillAgentMetaFromCache = (item: CodexThreadItem): void => {
    if (item.type !== 'collab_tool_call') return
    for (const tid of Object.keys(item.agentsStates)) {
      const meta = childThreadMeta.get(tid)
      if (!meta) continue
      const prev = item.agentsStates[tid]
      item.agentsStates[tid] = {
        ...prev,
        ...(meta.nickname && !prev.nickname ? { nickname: meta.nickname } : {}),
        ...(meta.role && !prev.role ? { role: meta.role } : {}),
        ...(meta.forkedFromId && !prev.forkedFromId ? { forkedFromId: meta.forkedFromId } : {}),
      }
    }
  }

  const setChildAgentStatus = (callId: string, threadId: string, status: CodexCollabAgentStatus): void => {
    const collab = itemMap.get(callId)
    if (!collab || collab.type !== 'collab_tool_call') return
    const prev = collab.agentsStates[threadId] ?? { status: 'pendingInit' as CodexCollabAgentStatus }
    if (prev.status === status) return
    collab.agentsStates[threadId] = { ...prev, status }
    upsertItem(itemOrder, itemMap, collab)
    callbacks?.onItemDelta?.('updated', collab)
  }

  const recordChildTurnProvenance = (callId: string, threadId: string, raw: unknown): void => {
    const item = itemMap.get(callId)
    if (item?.type !== 'collab_tool_call') return
    const next = withCodexChildTurn(item, threadId, raw)
    if (next === item) return
    upsertItem(itemOrder, itemMap, next)
    callbacks?.onItemDelta?.('updated', next)
  }

  const emitCollabUpdate = (collabId: string, trigger?: string): void => {
    const collab = itemMap.get(collabId)
    if (!collab || collab.type !== 'collab_tool_call') return
    const updatedChildItems: Record<string, CodexThreadItem[]> = {}
    for (const tid of collab.receiverThreadIds) {
      const items = getChildItems(tid)
      if (items.length > 0) updatedChildItems[tid] = items
    }
    const updated: CodexCollabToolCallItem = { ...collab, childItems: updatedChildItems }
    itemMap.set(collabId, updated)
    if (process.env.NODE_ENV === 'development') {
      const childCounts: Record<string, number> = {}
      for (const [tid, items] of Object.entries(updatedChildItems)) childCounts[tid] = items.length
      trace('codex.collab', 'emit_update', {
        collabId,
        trigger,
        tool: collab.tool,
        status: collab.status,
        agentIds: Object.keys(collab.agentsStates),
        receiverThreadIds: collab.receiverThreadIds,
        childItemCounts: childCounts,
      }, collabId)
    }
    callbacks?.onItemDelta?.('updated', updated)
  }

  const subscribeChildThread = async (threadId: string, collabId: string): Promise<void> => {
    if (subscribedChildThreads.has(threadId)) return
    subscribedChildThreads.add(threadId)
    bindChildThreadToCollab(threadId, collabId)
    const [resumeResult, readResult] = await Promise.allSettled([
      connection.request('thread/resume', { threadId }),
      connection.request('thread/read', { threadId, includeTurns: false }),
    ])
    if (resumeResult.status === 'fulfilled') {
      log.info('[codex] Subscribed to child thread %s for collab %s', threadId, collabId)
    } else {
      log.info('[codex] thread/resume skipped for child %s (events still tracked): %s', threadId, resumeResult.reason)
    }
    let forkedFromIdValue: string | null = null
    if (readResult.status === 'fulfilled') {
      const readRes = asRecord(readResult.value)
      const thread = asRecord(readRes?.thread)
      const nickname = readString(thread?.agentNickname ?? thread?.agent_nickname)
      const role = readString(thread?.agentRole ?? thread?.agent_role)
      const forkedFromId = readString(thread?.forkedFromId ?? thread?.forked_from_id)
      forkedFromIdValue = forkedFromId
      if (process.env.NODE_ENV === 'development') {
        trace('codex.collab', 'read_child', { threadId, collabId, nickname, role, forkedFromId }, collabId)
      }
      applyAgentMeta(collabId, threadId, nickname, role, forkedFromId)
    } else {
      log.info('[codex] thread/read failed for child %s: %s', threadId, readResult.reason)
    }
    if (process.env.NODE_ENV === 'development') {
      trace('codex.collab', 'subscribe_child', { threadId, collabId }, collabId)
    }
    if (forkedFromIdValue && session.notificationDispatcher && !session.forkListeners.has(threadId)) {
      promoteChildThreadToForkListener(threadId, collabId)
    }
  }

  const promoteChildThreadToForkListener = (threadId: string, collabId: string): void => {
    const dispatcher = session.notificationDispatcher
    if (!dispatcher) return
    if (session.forkListeners.has(threadId)) return
    const collab = itemMap.get(collabId)
    if (!collab || collab.type !== 'collab_tool_call') return
    const snapshotCollab = cloneCollab(collab)
    snapshotCollab.childItems = {
      ...(snapshotCollab.childItems ?? {}),
      [threadId]: getChildItems(threadId),
    }
    subscribedChildThreads.delete(threadId)
    childThreadToCollabId.delete(threadId)
    childItemMaps.delete(threadId)
    const inbox = dispatcher.registerForkInbox(threadId)
    const persistentCallbacks = session.forkCallbacks ?? callbacks
    if (!persistentCallbacks) {
      log.warn('[codex] fork listener skipped: no callbacks for thread=%s collab=%s', threadId, collabId)
      dispatcher.unregisterForkInbox(threadId)
      return
    }
    const handle = startForkListener({
      forkThreadId: threadId,
      collab: snapshotCollab,
      inbox,
      connection,
      session,
      callbacks: persistentCallbacks,
      onClose: () => {
        dispatcher.unregisterForkInbox(threadId)
        session.forkListeners.delete(threadId)
      },
    })
    session.forkListeners.set(threadId, handle)
    if (process.env.NODE_ENV === 'development') {
      trace('codex.fork', 'started', { collabId, forkThreadId: threadId, nickname: snapshotCollab.agentsStates[threadId]?.nickname }, collabId)
    }
  }

  const unsubscribeChildThread = async (threadId: string): Promise<void> => {
    if (!subscribedChildThreads.has(threadId)) return
    const collabId = childThreadToCollabId.get(threadId)
    try {
      await connection.notify('thread/unsubscribe', { threadId })
    } catch {
      // best effort: the child is forgotten locally even if the server missed it
    }
    if (process.env.NODE_ENV === 'development') {
      trace('codex.collab', 'unsubscribe_child', { threadId, collabId }, collabId ?? undefined)
    }
    subscribedChildThreads.delete(threadId)
    childItemMaps.delete(threadId)
    childThreadToCollabId.delete(threadId)
  }

  const handleServerRequest = (notification: AppServerNotification): Promise<boolean> =>
    processServerRequest(notification, connection, session, callbacks, controller.signal)

  const isRelevantEvent = (params: Record<string, unknown>): boolean => {
    const notifThreadId = readNotificationThreadId(params)
    if (notifThreadId && subscribedChildThreads.has(notifThreadId)) return true
    if (notifThreadId && session.threadId && notifThreadId !== session.threadId) return false
    if (!observedTurnId) return true
    const turnId = readNotificationTurnId(params)
    return !turnId || turnId === observedTurnId
  }

  const mainInbox: NotificationInbox | null = runtime?.notificationInbox
    ?? session.notificationDispatcher?.mainInbox
    ?? null
  log.info(
    '[codex] turn stream started sid=%s thread=%s turn=%s conn=%s inbox=%s',
    session.superoneSessionId,
    session.threadId ?? 'none',
    activeTurnId ?? 'pending',
    runtime?.connectionId ?? session.connectionHandle?.id ?? 'unknown',
    mainInbox ? 'dispatcher' : 'connection',
  )
  trace('codex.turn', 'stream_started', {
    sessionId: session.superoneSessionId,
    threadId: session.threadId,
    turnId: activeTurnId,
    connectionId: runtime?.connectionId ?? session.connectionHandle?.id ?? null,
    inbox: mainInbox ? 'dispatcher' : 'connection',
  }, activeTurnId ?? session.superoneSessionId)
  const readNextNotification = mainInbox
    ? () => mainInbox.next()
    : () => connection.nextNotification()

  // The pump parks on the app-server with no deadline. Unless the wait races
  // the abort signal, `controller.abort()` is inert and Stop depends entirely
  // on the app-server volunteering a turn/completed — a wedged one never does.
  // One listener for the whole stream: this races on every notification.
  const aborted = new Promise<never>((_resolve, reject) => {
    const onAbort = () => reject(new Error('Codex run interrupted'))
    if (controller.signal.aborted) onAbort()
    else controller.signal.addEventListener('abort', onAbort, { once: true })
  })
  aborted.catch(() => undefined) // no unhandled rejection once the loop is gone
  const nextNotification = (): ReturnType<typeof readNextNotification> =>
    Promise.race([readNextNotification(), aborted])

  while (!turnCompleted) {
    let notification: AppServerNotification
    try {
      notification = await nextNotification()
    } catch (error) {
      failCompaction(error instanceof Error ? error.message : String(error))
      throw error
    }
    const { method, params } = notification
    if (process.env.NODE_ENV === 'development') {
      trace('codex.raw', method, {
        params,
        itemId: readItemId(params),
        itemType: readString(asRecord(params.item)?.type),
        deltaText: readDeltaText(params),
        summaryIndex: readNumber(params.summaryIndex ?? params.summary_index),
        itemSummary: asRecord(params.item)?.summary,
        itemContent: asRecord(params.item)?.content,
      }, activeTurnId ?? session.threadId ?? undefined)
    }

    if (await handleServerRequest(notification)) {
      continue
    }

    if (method === 'thread/started') {
      const startedThreadId = readString(asRecord(params.thread)?.id)
      // Resuming a saved child View also emits thread/started. It must not replace
      // the root thread selected before this turn (even before child subscription).
      if (startedThreadId && (!session.threadId || startedThreadId === session.threadId) && !subscribedChildThreads.has(startedThreadId)) {
        session.threadId = startedThreadId
        session.threadReady = true
        emitThreadStarted(startedThreadId)
      }
      continue
    }

    if (method === 'turn/started' && isCodexReviewWorkerTurn(params.turn, runtime?.reviewTurnId)) continue

    const isQueuedTurnStart = method === 'turn/started'
      && callbacks?.hasQueuedMessages?.() === true
      && (!readNotificationThreadId(params) || readNotificationThreadId(params) === session.threadId)
    if (!isQueuedTurnStart && !isRelevantEvent(params)) {
      continue
    }

    const notifThreadId = readNotificationThreadId(params)
    const isChildThreadEvent = notifThreadId ? subscribedChildThreads.has(notifThreadId) : false

    if (isChildThreadEvent && notifThreadId) {
      const collabId = childThreadToCollabId.get(notifThreadId)
      if (!collabId) continue

      if (process.env.NODE_ENV === 'development') {
        trace('codex.collab', `child:${method}`, {
          childThreadId: notifThreadId,
          collabId,
          itemId: readItemId(params),
          itemType: readString(asRecord(params.item)?.type),
        }, collabId)
      }

      switch (method) {
        case 'item/started':
        case 'item/completed': {
          const rawItem = asRecord(params.item)
          if (!rawItem) break
          const activity = readCodexSubagentActivity(rawItem, notifThreadId, readNotificationTurnId(params))
          if (activity) {
            callbacks?.onSubagentActivity?.(activity, collabId)
            break
          }
          const itemId = readString(rawItem.id)
          const childData = childItemMaps.get(notifThreadId)
          const previous = itemId ? childData?.map.get(itemId) : undefined
          if (previous?.type === 'plan' && method === 'item/completed') {
            emitCollabUpdate(collabId, `child:${method}:plan`)
            break
          }
          const mapped = mapThreadItemFromAppServer(rawItem, previous)
          if (mapped) {
            upsertChildItem(notifThreadId, mapped)
            emitCollabUpdate(collabId, `child:${method}:${mapped.type}`)
          }
          break
        }

        case 'item/agentMessage/delta': {
          const itemId = readString(params.itemId)
          const delta = readString(params.delta) ?? ''
          if (!itemId) break
          const childData = childItemMaps.get(notifThreadId)
          const prev = childData?.map.get(itemId)
          const prevText = prev?.type === 'agent_message' ? prev.text : ''
          upsertChildItem(notifThreadId, { id: itemId, type: 'agent_message', text: `${prevText}${delta}` })
          emitCollabUpdate(collabId, 'child:agentMessage/delta')
          break
        }

        case 'item/reasoning/summaryTextDelta':
        case 'item/reasoning/summary_text_delta':
        case 'item/reasoning/summaryDelta':
        case 'item/reasoning/summary_delta':
        case 'item/reasoning/summaryPartAdded':
        case 'item/reasoning/summary_part_added':
        case 'item/reasoning/textDelta':
        case 'item/reasoning/text_delta':
        case 'item/reasoning/delta': {
          const itemId = readItemId(params)
          const delta = readDeltaText(params)
          if (!itemId) break
          const childData = childItemMaps.get(notifThreadId)
          const prev = childData?.map.get(itemId)
          const prevText = prev?.type === 'reasoning' ? prev.text : ''
          const nextText = (method === 'item/reasoning/summaryPartAdded' || method === 'item/reasoning/summary_part_added')
            ? (prevText && !prevText.endsWith('\n\n') ? `${prevText}\n\n` : prevText)
            : `${prevText}${delta}`
          upsertChildItem(notifThreadId, buildReasoningItem(itemId, nextText, prev))
          emitCollabUpdate(collabId, `child:reasoning/delta`)
          break
        }

        case 'item/commandExecution/outputDelta': {
          const itemId = readString(params.itemId)
          const delta = readString(params.delta) ?? ''
          if (!itemId) break
          const childData = childItemMaps.get(notifThreadId)
          const prev = childData?.map.get(itemId)
          const prevCmd = prev?.type === 'command_execution' ? prev : null
          upsertChildItem(notifThreadId, {
            id: itemId,
            type: 'command_execution',
            command: prevCmd?.command ?? '',
            aggregatedOutput: appendAggregatedOutput(prevCmd?.aggregatedOutput, delta),
            ...(prevCmd?.exitCode !== undefined ? { exitCode: prevCmd.exitCode } : {}),
            status: prevCmd?.status ?? 'in_progress',
            ...(prevCmd?.commandActions ? { commandActions: prevCmd.commandActions } : {}),
          })
          emitCollabUpdate(collabId, 'child:commandExecution/outputDelta')
          break
        }

        case 'turn/started':
          recordChildTurnProvenance(collabId, notifThreadId, params.turn)
          setChildAgentStatus(collabId, notifThreadId, 'running')
          break

        case 'turn/completed':
          recordChildTurnProvenance(collabId, notifThreadId, params.turn)
          setChildAgentStatus(collabId, notifThreadId, 'completed')
          break

        case 'thread/tokenUsage/updated': {
          const usage = mapUsageFromTokenUsage(params.tokenUsage ?? params)
          if (!usage) break
          turnUsage.add(notifThreadId, usage)
          callbacks?.onUsageAccounted?.(notifThreadId, usage)
          const collab = itemMap.get(collabId)
          if (!collab || collab.type !== 'collab_tool_call') break
          const prev = collab.agentsStates[notifThreadId] ?? { status: 'pendingInit' as CodexCollabAgentStatus }
          const tokens = tokenSnapshotFromUsage(usage)
          if (prev.tokens?.input === tokens.input && prev.tokens?.output === tokens.output) break
          collab.agentsStates[notifThreadId] = {
            ...prev,
            tokens,
          }
          upsertItem(itemOrder, itemMap, collab)
          callbacks?.onItemDelta?.('updated', collab)
          break
        }

        default:
          break
      }
      continue
    }

    switch (method) {
      case 'turn/started': {
        sleep.clear()
        const startedTurn = asRecord(params.turn)
        const startedTurnId = readString(startedTurn?.id) ?? readNotificationTurnId(params)
        if (startedTurnId) {
          observedTurnId = startedTurnId
          session.activeTurnId = startedTurnId
          session.steerFn = (input) => requestCodexSteer(connection, session.threadId, startedTurnId, input)
          session.interruptFn = async () => {
            await connection.request('turn/interrupt', {
              threadId: session.threadId,
              turnId: startedTurnId,
            })
          }
        }
        callbacks?.onTurnStarted?.({
          ...(startedTurnId ? { turnId: startedTurnId } : {}),
          queued: isQueuedTurnStart,
        })
        const provenance = session.threadId ? readCodexTurnProvenance(startedTurn, session.threadId) : null
        if (provenance) callbacks?.onTurnMetadata?.(provenance)
        break
      }

      case 'item/started':
      case 'item/completed': {
        const rawItem = asRecord(params.item)
        if (!rawItem) break
        if (rawItem.type === 'sleep') {
          if (!observedTurnId || readNotificationTurnId(params) === observedTurnId) sleep.update(rawItem, method === 'item/started')
          break
        }
        const activity = session.threadId ? readCodexSubagentActivity(rawItem, session.threadId, readNotificationTurnId(params) ?? observedTurnId) : null
        if (activity) {
          callbacks?.onSubagentActivity?.(activity)
          break
        }

        if (readString(rawItem.type) === 'userMessage') {
          const clientMessageId = readString(rawItem.clientId)
          if (clientMessageId && method === 'item/started') {
            callbacks?.onQueuedMessageConsumed?.(clientMessageId)
          }
          // No clientId means SuperOne never sent it: the row originated inside the
          // provider and the transcript has no other record of it.
          const itemId = readString(rawItem.id)
          if (!clientMessageId && itemId && method === 'item/started') {
            const text = (Array.isArray(rawItem.content) ? rawItem.content : [])
              .map((input) => {
                const inputRecord = asRecord(input)
                return readString(inputRecord?.type) === 'text' ? readString(inputRecord?.text) : null
              })
              .filter((part): part is string => part !== null)
              .join('\n')
            const turnId = readNotificationTurnId(params)
            callbacks?.onProviderUserMessage?.({ itemId, ...(turnId ? { turnId } : {}), text })
          }
          break
        }

        if (readString(rawItem.type) === 'contextCompaction') {
          if (method === 'item/started') startCompaction(params)
          else completeCompaction(params)
          break
        }

        const itemId = readString(rawItem.id)
        const previous = itemId ? itemMap.get(itemId) : undefined
        if (previous?.type === 'plan' && method === 'item/completed') {
          callbacks?.onItemDelta?.('completed', previous)
          lastTurnItemCompletedAt = Date.now()
          break
        }
        const mapped = mapThreadItemFromAppServer(rawItem, previous)
        if (!mapped) break

        if (mapped.type === 'image_generation' && method === 'item/completed' && mapped.generationMs === undefined) {
          mapped.generationMs = Date.now() - lastTurnItemCompletedAt
        }

        if (mapped.type === 'collab_tool_call') backFillAgentMetaFromCache(mapped)
        upsertItem(itemOrder, itemMap, mapped)
        if (mapped.type === 'mcp_tool_call' && mapped.authRequired) {
          mcpServerStatus.set(mapped.server, { status: 'failed', failureReason: 'reauthenticationRequired' })
          callbacks?.onMcpServerStatus?.(
            [...mcpServerStatus].map(([n, s]) => ({
              name: n,
              status: s.status,
              ...(s.failureReason ? { failureReason: s.failureReason } : {}),
            })),
          )
        }
        callbacks?.onItemDelta?.(method === 'item/started' ? 'started' : 'completed', mapped)
        if (method === 'item/completed') lastTurnItemCompletedAt = Date.now()

        if (mapped.type === 'collab_tool_call') {
          if (process.env.NODE_ENV === 'development') {
            trace('codex.collab', `${method === 'item/started' ? 'started' : 'completed'}:${mapped.tool}`, {
              collabId: mapped.id,
              tool: mapped.tool,
              status: mapped.status,
              prompt: mapped.prompt?.slice(0, 200),
              agentIds: Object.keys(mapped.agentsStates),
              agentStatuses: Object.fromEntries(Object.entries(mapped.agentsStates).map(([k, v]) => [k, v.status])),
              receiverThreadIds: mapped.receiverThreadIds,
            }, mapped.id)
          }
          if (method === 'item/completed' && mapped.tool === 'spawnAgent') {
            for (const tid of mapped.receiverThreadIds) {
              await subscribeChildThread(tid, mapped.id)
            }
          }
          if (method === 'item/completed' && mapped.status === 'completed' && (mapped.tool === 'sendInput' || mapped.tool === 'wait' || mapped.tool === 'resumeAgent')) {
            for (const tid of mapped.receiverThreadIds) {
              if (!session.forkListeners.has(tid) && !subscribedChildThreads.has(tid)) {
                await subscribeChildThread(tid, mapped.id)
              } else if (!session.forkListeners.has(tid) && mapped.tool === 'sendInput') {
                bindChildThreadToCollab(tid, mapped.id)
              }
              const forkHandle = session.forkListeners.get(tid)
              if (forkHandle && mapped.tool === 'sendInput') forkHandle.attachCollab(mapped)
            }
          }
          if (method === 'item/completed' && mapped.tool === 'closeAgent' && mapped.status === 'completed') {
            for (const tid of mapped.receiverThreadIds) {
              await unsubscribeChildThread(tid)
              const forkHandle = session.forkListeners.get(tid)
              if (forkHandle) {
                forkHandle.stop('close_agent')
                session.forkListeners.delete(tid)
              }
            }
          }
        }
        break
      }

      case 'item/agentMessage/delta': {
        const itemId = readString(params.itemId)
        const delta = readString(params.delta) ?? ''
        if (!itemId) break

        const previous = itemMap.get(itemId)
        const previousText = previous?.type === 'agent_message' ? previous.text : ''
        const updated: CodexThreadItem = {
          id: itemId,
          type: 'agent_message',
          text: `${previousText}${delta}`,
          ...(previous?.type === 'agent_message' && previous.delivery === 'async' ? { delivery: 'async' } : {}),
          ...(previous?.type === 'agent_message' && previous.questions ? { questions: previous.questions } : {}),
        }
        upsertItem(itemOrder, itemMap, updated)
        callbacks?.onItemDelta?.('updated', updated)
        break
      }

      case 'autoApprovalReview/strictReviewRequired': {
        const turnId = readNotificationTurnId(params) ?? observedTurnId ?? 'current'
        const item: CodexThreadItem = {
          id: `strict_review_${turnId}`,
          type: 'error',
          message: 'Codex requires strict safety review for this turn.',
        }
        upsertItem(itemOrder, itemMap, item)
        callbacks?.onItemDelta?.('completed', item)
        break
      }

      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/summary_text_delta':
      case 'item/reasoning/summaryDelta':
      case 'item/reasoning/summary_delta':
      case 'item/reasoning/summaryPartAdded':
      case 'item/reasoning/summary_part_added':
      case 'item/reasoning/textDelta':
      case 'item/reasoning/text_delta':
      case 'item/reasoning/delta': {
        const itemId = readItemId(params)
        const delta = readDeltaText(params)
        if (!itemId) break

        const previous = itemMap.get(itemId)
        const previousText = previous?.type === 'reasoning' ? previous.text : ''
        const nextText = (
          method === 'item/reasoning/summaryPartAdded'
          || method === 'item/reasoning/summary_part_added'
        )
          ? (previousText && !previousText.endsWith('\n\n') ? `${previousText}\n\n` : previousText)
          : `${previousText}${delta}`
        const updated: CodexThreadItem = buildReasoningItem(itemId, nextText, previous)
        upsertItem(itemOrder, itemMap, updated)
        callbacks?.onItemDelta?.('updated', updated)
        break
      }

      case 'item/plan/delta': {
        const itemId = readItemId(params)
        const delta = readDeltaText(params)
        if (!itemId) break

        const previous = itemMap.get(itemId)
        const previousText = previous?.type === 'plan' ? previous.text : ''
        const updated: CodexThreadItem = {
          id: itemId,
          type: 'plan',
          text: `${previousText}${delta}`,
        }
        upsertItem(itemOrder, itemMap, updated)
        callbacks?.onItemDelta?.('updated', updated)
        break
      }

      case 'item/commandExecution/outputDelta': {
        const itemId = readString(params.itemId)
        const delta = readString(params.delta) ?? ''
        if (!itemId) break

        const previous = itemMap.get(itemId)
        const previousCommand = previous?.type === 'command_execution' ? previous : null
        const updated: CodexThreadItem = {
          id: itemId,
          type: 'command_execution',
          command: previousCommand?.command ?? '',
          aggregatedOutput: appendAggregatedOutput(previousCommand?.aggregatedOutput, delta),
          ...(previousCommand?.exitCode !== undefined ? { exitCode: previousCommand.exitCode } : {}),
          status: previousCommand?.status ?? 'in_progress',
          ...(previousCommand?.commandActions ? { commandActions: previousCommand.commandActions } : {}),
        }
        upsertItem(itemOrder, itemMap, updated)
        callbacks?.onItemDelta?.('updated', updated)
        break
      }

      case 'turn/plan/updated': {
        const plan = Array.isArray(params.plan) ? params.plan : []
        if (plan.length === 0) break

        const todoId = activeTurnId ? `todo_${activeTurnId}` : 'todo_current'
        const todoItems = plan
          .map((entry) => {
            const step = asRecord(entry)
            const text = readString(step?.step)
            if (!text) return null
            return {
              text,
              completed: readString(step?.status) === 'completed',
            }
          })
          .filter((entry): entry is { text: string; completed: boolean } => entry !== null)

        if (todoItems.length === 0) break

        const updated: CodexThreadItem = {
          id: todoId,
          type: 'todo_list',
          items: todoItems,
        }
        upsertItem(itemOrder, itemMap, updated)
        callbacks?.onItemDelta?.('updated', updated)
        break
      }

      case 'thread/tokenUsage/updated': {
        const nextUsage = mapUsageFromTokenUsage(params.tokenUsage ?? params)
        if (nextUsage) {
          usage = nextUsage
          const usageThreadId = notifThreadId ?? session.threadId ?? 'main'
          turnUsage.add(usageThreadId, nextUsage)
          callbacks?.onUsageAccounted?.(usageThreadId, nextUsage)
          callbacks?.onUsageDelta?.(nextUsage)
        }
        break
      }

      case 'thread/compacted': {
        completeCompaction(params)
        break
      }

      case 'mcpServer/startupStatus/updated': {
        const name = readString(params.name)
        if (!name) break
        const raw = readString(params.status)
        const status: CodexMcpServerStartup['status'] = raw === 'ready' || raw === 'failed' || raw === 'cancelled' ? raw : 'starting'
        const failureReason = readString(params.failureReason) === 'reauthenticationRequired' ? 'reauthenticationRequired' as const : undefined
        mcpServerStatus.set(name, { status, failureReason })
        callbacks?.onMcpServerStatus?.(
          [...mcpServerStatus].map(([n, s]) => ({ name: n, status: s.status, ...(s.failureReason ? { failureReason: s.failureReason } : {}) })),
        )
        break
      }

      case 'error': {
        const willRetry = readBoolean(params.willRetry) ?? false
        if (willRetry) break
        const message = extractTurnErrorMessage(params)
        failCompaction(message)
        const error = codexTurnError(message, params)
        if (callbacks?.hasQueuedMessages?.() === true) {
          pendingTurnError = error
          break
        }
        throw error
      }

      case 'turn/completed': {
        sleep.clear()
        const completedTurn = asRecord(params.turn)
        const provenance = session.threadId ? readCodexTurnProvenance(completedTurn, session.threadId) : null
        if (provenance) callbacks?.onTurnMetadata?.(provenance)
        const status = readString(completedTurn?.status) ?? 'completed'
        const completedTurnId = readString(completedTurn?.id) ?? observedTurnId ?? undefined
        if (status === 'failed') {
          const message = extractTurnErrorMessage(completedTurn?.error ?? params)
          failCompaction(message)
          const error = pendingTurnError ?? codexTurnError(message, completedTurn?.error ?? params)
          pendingTurnError = null
          if (callbacks?.hasQueuedMessages?.() === true) {
            callbacks.onTurnFailed?.(error, completedTurnId)
            break
          }
          throw error
        }
        if (status === 'interrupted') {
          failCompaction('Codex run interrupted')
          throw new Error('Codex run interrupted')
        }
        if (activeCompaction) completeCompaction(params)
        pendingTurnError = null
        for (const id of itemOrder) {
          const item = itemMap.get(id)
          if (!item) continue
          if ('status' in item && (item as { status?: string }).status === 'in_progress') {
            const finalStatus =
              item.type === 'collab_tool_call'
                && item.tool === 'spawnAgent'
                && item.receiverThreadIds.length === 0
                && Object.keys(item.agentsStates).length === 0
                ? 'failed'
                : 'completed'
            const finalized = { ...item, status: finalStatus } as CodexThreadItem
            itemMap.set(id, finalized)
            callbacks?.onItemDelta?.('completed', finalized)
          } else if (item.type === 'todo_list' && item.items.some((i) => !i.completed)) {
            const finalized: CodexThreadItem = {
              ...item,
              items: item.items.map((i) => ({ ...i, completed: true })),
            }
            itemMap.set(id, finalized)
            callbacks?.onItemDelta?.('completed', finalized)
          }
        }
        const hasQueuedMessages = callbacks?.hasQueuedMessages?.() === true
        if (hasQueuedMessages) callbacks?.onTurnCompleted?.({ turnId: completedTurnId })
        turnCompleted = !hasQueuedMessages
        break
      }

      default:
        break
    }
  }

  const items = itemOrder
    .map((id) => itemMap.get(id))
    .filter((item): item is CodexThreadItem => Boolean(item))

  log.info(
    '[codex] turn stream completed sid=%s thread=%s turn=%s conn=%s items=%d durMs=%d',
    session.superoneSessionId,
    session.threadId ?? 'none',
    observedTurnId ?? 'unknown',
    runtime?.connectionId ?? session.connectionHandle?.id ?? 'unknown',
    items.length,
    Date.now() - streamStartedAt,
  )
  trace('codex.turn', 'stream_completed', {
    sessionId: session.superoneSessionId,
    threadId: session.threadId,
    turnId: observedTurnId,
    connectionId: runtime?.connectionId ?? session.connectionHandle?.id ?? null,
    itemCount: items.length,
    durMs: Date.now() - streamStartedAt,
  }, observedTurnId ?? session.superoneSessionId)

  return {
    threadId: session.threadId,
    ...(observedTurnId ? { turnId: observedTurnId } : {}),
    usage,
    turnUsage: turnUsage.snapshot(),
    items,
  }
}

export async function prewarmCodexConnection(
  auth: CodexProjectAuth,
  signal?: AbortSignal,
  apiProviderId?: string | null,
  sessionId?: string,
): Promise<AppServerConnectionHandle> {
  return createAppServerConnection(
    auth,
    signal,
    botAppServerEnvOverride(sessionId, auth, apiProviderId),
    undefined,
    apiProviderId,
  )
}

function buildTurnStartParams(
  session: CodexSession,
  threadId: string,
  input: Array<Record<string, unknown>>,
  request: CodexRunRequest,
  permissionProfile: ReturnType<typeof resolvePermissionProfile>,
  cwd: string,
): Record<string, unknown> {
  const collaborationMode = buildCollaborationMode(
    request.collaborationMode,
    session.model,
    session.modelReasoningEffort,
  )
  syncCodexPromptSampling(session, request.collaborationMode)
  // Application context lands before the user input, preserving the fork's cached
  // prefix. Since 0.173, omission retains the active map. Clear it on the next
  // input while keeping the developer message already recorded in the history.
  const pendingInstruction = session.pendingInstruction
  session.pendingInstruction = null
  return compactRecord({
    threadId,
    input,
    ...(request.parentTurnId ? { parentTurnId: request.parentTurnId } : {}),
    ...(request.rootTurnId ? { rootTurnId: request.rootTurnId } : {}),
    // Lands on the timeline's userMessage as `clientId`; the realtime thread
    // view keys local user rows by id, so without it every typed turn
    // renders twice once a voice timeline exists.
    ...(request.clientMessageId ? { clientUserMessageId: request.clientMessageId } : {}),
    additionalContext: pendingInstruction
      ? { superone: { value: pendingInstruction, kind: 'application' } }
      : {},
    ...(session.model ? { model: session.model } : {}),
    ...(session.serviceTier ? { serviceTier: session.serviceTier } : {}),
    ...(session.modelReasoningEffort
      ? { effort: session.modelReasoningEffort, summary: 'concise' }
      : {}),
    approvalPolicy: permissionProfile.approvalPolicy,
    approvalsReviewer: permissionProfile.approvalsReviewer,
    sandboxPolicy: buildTurnSandboxPolicy(cwd, permissionProfile, request.additionalDirectories),
    ...(collaborationMode ? { collaborationMode } : {}),
  })
}

async function requestCodexSteer(
  connection: AppServerConnection,
  threadId: string | null,
  expectedTurnId: string | null,
  input: CodexSteerInput,
): Promise<void> {
  await connection.request('turn/steer', {
    threadId,
    input: typeof input === 'string' ? [{ type: 'text', text: input }] : input,
    expectedTurnId,
    additionalContext: {},
  })
}

/**
 * Typed input while realtime voice owns the thread. Codex treats `turn/start`
 * as start-or-steer, and the voice model hears the backend's replies through
 * its handoff mirror, so this is the upstream-sanctioned "send text directly to
 * the backend agent" path. The realtime turn pump already streams every turn on
 * this thread; only the request is issued here.
 */
export async function startCodexRealtimeTypedTurn(
  session: CodexSession,
  projectPath: string,
  request: CodexRunRequest,
): Promise<{ turnId: string | null }> {
  const connection = session.connectionHandle?.connection
  const threadId = session.threadId
  if (!connection || !threadId || !session.threadReady) {
    throw new Error('Codex realtime thread is unavailable.')
  }
  const input = buildCodexQueuedInput(request.prompt, request.images)
  const permissionProfile = resolvePermissionProfile(session.permissionPreset)
  // Never `resolveCwd` here: a differing cwd would reset the thread the voice call is bound to.
  const cwd = session.effectiveCwd || projectPath
  session.promptPrediction?.invalidate()
  const result = await connection.request(
    'turn/start',
    buildTurnStartParams(session, threadId, input, request, permissionProfile, cwd),
  )
  return { turnId: readString(asRecord(result.turn)?.id) ?? null }
}

export async function runCodexTurn(
  session: CodexSession,
  auth: CodexProjectAuth,
  projectPath: string,
  request: CodexRunRequest,
  callbacks?: CodexRunStreamCallbacks,
): Promise<CodexRunResult> {
  const input = buildCodexQueuedInput(request.prompt, request.images)

  if (session.runningController) {
    throw new Error('Codex is already running for this project')
  }

  const controller = new AbortController()
  session.runningController = controller

  try {
    const permissionProfile = resolvePermissionProfile(session.permissionPreset)
    const effectiveCwd = resolveCwd(session, projectPath, request.cwd)

    const streamed = await withThreadConnection(
      session,
      auth,
      controller.signal,
      projectPath,
      effectiveCwd,
      permissionProfile,
      async ({ connection, notificationInbox, connectionId, threadId: resolvedThreadId, wasThreadReady, markMutationStarted, markTurnAccepted }) => {
        // A freshly-started thread connects its MCP servers asynchronously after thread/start.
        // turn/start snapshots the available tools once, so wait for the superone bridge to
        // finish starting first — otherwise the first turn after an @-mention (which registers
        // mini-app tools then forces a rebuild→fresh thread) races the bridge and sees none.
        if (!wasThreadReady) {
          await waitForCodexMcpServerReady(connection, session, 'superone')
        }

        markMutationStarted()
        callbacks?.onInputAccepted?.()
        const turnStartResult = await connection.request(
          'turn/start',
          buildTurnStartParams(session, resolvedThreadId, input, request, permissionProfile, effectiveCwd),
        )
        markTurnAccepted()

        const turn = asRecord(turnStartResult.turn)
        const activeTurnId = readString(turn?.id)
        const provenance = readCodexTurnProvenance(turn, resolvedThreadId)
        if (provenance) callbacks?.onTurnMetadata?.(provenance,
          request.parentTurnId || request.rootTurnId ? { ...(request.parentTurnId ? { parentTurnId: request.parentTurnId } : {}), ...(request.rootTurnId ? { rootTurnId: request.rootTurnId } : {}) } : undefined)

        session.activeTurnId = activeTurnId
        session.steerFn = (input) => requestCodexSteer(connection, resolvedThreadId, activeTurnId, input)
        session.interruptFn = activeTurnId
          ? async () => {
              await connection.request('turn/interrupt', {
                threadId: resolvedThreadId,
                turnId: activeTurnId,
              })
            }
          : null

        try {
          return await streamTurnEvents(connection, session, activeTurnId, controller, callbacks, {
            notificationInbox,
            connectionId,
          })
        } finally {
          session.activeTurnId = null
          session.steerFn = null
          session.interruptFn = null
        }
      },
      { retryEmptyRollout: true },
    )

    return {
      threadId: streamed.threadId,
      ...(streamed.turnId ? { turnId: streamed.turnId } : {}),
      finalResponse: deriveFinalResponse(streamed.items),
      usage: streamed.usage,
      turnUsage: streamed.turnUsage,
      items: streamed.items,
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('Codex run interrupted')
    }
    throw error
  } finally {
    rejectPendingApprovals(session, 'Codex run interrupted', { threadId: session.threadId, signal: controller.signal })
    if (session.runningController === controller) {
      session.runningController = null
    }
  }
}

/** Resume a durable queue that Codex intentionally paused after interruption. */
export async function startCodexQueuedTurn(
  session: CodexSession,
  auth: CodexProjectAuth,
  projectPath: string,
  cwd: string,
  callbacks?: CodexRunStreamCallbacks,
): Promise<CodexRunResult> {
  if (session.runningController) throw new Error('Codex is already running for this project')
  const controller = new AbortController()
  session.runningController = controller
  try {
    const permissionProfile = resolvePermissionProfile(session.permissionPreset)
    const effectiveCwd = resolveCwd(session, projectPath, cwd)
    const streamed = await withThreadConnection(
      session,
      auth,
      controller.signal,
      projectPath,
      effectiveCwd,
      permissionProfile,
      async ({ connection, notificationInbox, connectionId, threadId, markMutationStarted }) => {
        markMutationStarted()
        const result = await connection.request('thread/queue/start', { threadId })
        const turnId = readString(asRecord(result.turn)?.id)
        session.activeTurnId = turnId
        session.interruptFn = turnId ? async () => {
          await connection.request('turn/interrupt', { threadId, turnId })
        } : null
        try {
          return await streamTurnEvents(connection, session, turnId, controller, callbacks, {
            notificationInbox,
            connectionId,
          })
        } finally {
          session.activeTurnId = null
          session.interruptFn = null
          session.steerFn = null
        }
      },
    )
    return {
      threadId: streamed.threadId,
      ...(streamed.turnId ? { turnId: streamed.turnId } : {}),
      finalResponse: deriveFinalResponse(streamed.items),
      usage: streamed.usage,
      turnUsage: streamed.turnUsage,
      items: streamed.items,
    }
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Codex run interrupted')
    throw error
  } finally {
    rejectPendingApprovals(session, 'Codex run interrupted', { threadId: session.threadId, signal: controller.signal })
    if (session.runningController === controller) session.runningController = null
  }
}

export async function steerCodex(session: CodexSession, input: CodexSteerInput): Promise<void> {
  if (!session.steerFn) {
    throw new Error('No active Codex turn to steer')
  }
  await session.steerFn(input)
}

export async function reviewCodexTurn(
  session: CodexSession,
  auth: CodexProjectAuth,
  projectPath: string,
  request: CodexReviewRequest,
  callbacks?: CodexRunStreamCallbacks,
): Promise<CodexRunResult> {
  if (session.runningController) {
    throw new Error('Codex is already running for this project')
  }

  const controller = new AbortController()
  session.runningController = controller

  try {
    const permissionProfile = resolvePermissionProfile(session.permissionPreset)
    const effectiveCwd = resolveCwd(session, projectPath, request.cwd)

    const streamed = await withThreadConnection(
      session,
      auth,
      controller.signal,
      projectPath,
      effectiveCwd,
      permissionProfile,
      async ({ connection, notificationInbox, connectionId, threadId: resolvedThreadId, markMutationStarted }) => {
        markMutationStarted()
        await updateThreadSettings(connection, resolvedThreadId, session, effectiveCwd, permissionProfile, request.additionalDirectories)
        callbacks?.onInputAccepted?.()
        const reviewStartResult = await connection.request('review/start', compactRecord({
          threadId: resolvedThreadId,
          delivery: 'inline',
          target: request.target,
        }))
        const turn = asRecord(reviewStartResult.turn)
        const activeTurnId = readString(turn?.id)
        const provenance = readCodexTurnProvenance(turn, resolvedThreadId)
        if (provenance) callbacks?.onTurnMetadata?.(provenance)
        session.activeTurnId = activeTurnId
        session.interruptFn = activeTurnId
          ? async () => { await connection.request('turn/interrupt', { threadId: resolvedThreadId, turnId: activeTurnId }) }
          : null
        try {
          return await streamTurnEvents(connection, session, activeTurnId, controller, callbacks, {
            notificationInbox,
            connectionId,
            reviewTurnId: activeTurnId,
          })
        } finally {
          session.activeTurnId = null
          session.steerFn = null
          session.interruptFn = null
        }
      },
    )

    return {
      threadId: streamed.threadId,
      ...(streamed.turnId ? { turnId: streamed.turnId } : {}),
      finalResponse: deriveFinalResponse(streamed.items),
      usage: streamed.usage,
      turnUsage: streamed.turnUsage,
      items: streamed.items,
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('Codex run interrupted')
    }
    throw error
  } finally {
    rejectPendingApprovals(session, 'Codex run interrupted', { threadId: session.threadId, signal: controller.signal })
    if (session.runningController === controller) {
      session.runningController = null
    }
  }
}

export async function compactCodexTurn(
  session: CodexSession,
  auth: CodexProjectAuth,
  projectPath: string,
  request: CodexCompactRequest,
  callbacks?: CodexRunStreamCallbacks,
): Promise<CodexRunResult> {
  if (session.runningController) {
    throw new Error('Codex is already running for this project')
  }

  const controller = new AbortController()
  session.runningController = controller

  try {
    const permissionProfile = resolvePermissionProfile(session.permissionPreset)
    const effectiveCwd = resolveCwd(session, projectPath, request.cwd)

    const streamed = await withThreadConnection(
      session,
      auth,
      controller.signal,
      projectPath,
      effectiveCwd,
      permissionProfile,
      async ({ connection, notificationInbox, connectionId, threadId: resolvedThreadId, markMutationStarted }) => {
        markMutationStarted()
        await updateThreadSettings(connection, resolvedThreadId, session, effectiveCwd, permissionProfile, request.additionalDirectories)
        callbacks?.onInputAccepted?.()
        await connection.request('thread/compact/start', { threadId: resolvedThreadId })

        return streamTurnEvents(connection, session, null, controller, callbacks, {
          notificationInbox,
          connectionId,
          compactionTrigger: 'manual',
        })
      },
    )

    return {
      threadId: streamed.threadId,
      ...(streamed.turnId ? { turnId: streamed.turnId } : {}),
      finalResponse: deriveFinalResponse(streamed.items),
      usage: streamed.usage,
      turnUsage: streamed.turnUsage,
      items: streamed.items,
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('Codex run interrupted')
    }
    throw error
  } finally {
    rejectPendingApprovals(session, 'Codex run interrupted', { threadId: session.threadId, signal: controller.signal })
    if (session.runningController === controller) {
      session.runningController = null
    }
  }
}

export function interruptCodex(session: CodexSession): boolean {
  const hadApprovals = session.pendingApprovals.size > 0
  rejectPendingApprovals(session, 'User interrupted')
  if (!session.runningController) return hadApprovals
  session.promptPrediction?.invalidate()
  const controller = session.runningController
  const interruptFn = session.interruptFn
  if (interruptFn) {
    // An app-server that accepts turn/interrupt and then goes quiet never
    // rejects, so the local abort has to be on a deadline rather than only on
    // the rejection path — otherwise Stop is spent and the turn streams on.
    void withDeadline(
      interruptFn().catch((err) => {
        log.warn('[codex] turn/interrupt request failed: %s', err instanceof Error ? err.message : String(err))
        controller.abort()
      }),
      INTERRUPT_CANCEL_TIMEOUT_MS,
    ).then((outcome) => {
      if (outcome !== DEADLINE_EXCEEDED) return
      log.warn('[codex] turn/interrupt did not answer within %dms; aborting the run locally', INTERRUPT_CANCEL_TIMEOUT_MS)
      controller.abort()
    })
    return true
  }
  controller.abort()
  return true
}

export function respondToCodexPermission(
  session: CodexSession,
  requestId: string,
  allow: boolean,
  alwaysAllow?: boolean,
  _reason?: string,
  decision?: 'cancel',
  formAnswers?: Record<string, unknown>,
): boolean {
  if (decision === 'cancel') {
    if (rejectVideoConfirm(requestId, 'User cancelled')) return true
    if (rejectConfigConfirm(requestId, 'User cancelled')) return true
    if (rejectComputerUseGrant(requestId, 'User cancelled')) return true
  }
  if (resolveVideoConfirm(requestId, allow ? 'accept' : 'decline', formAnswers)) return true
  if (resolveConfigConfirm(requestId, allow ? 'accept' : 'decline', formAnswers)) return true
  if (resolveComputerUseGrant(requestId, allow, alwaysAllow)) return true

  const pending = session.pendingApprovals.get(requestId)
  if (!pending) return false

  if (pending.responseKind === 'user_input') return false

  if (pending.responseKind === 'elicitation') {
    return respondToCodexElicitation(session, requestId, allow, alwaysAllow, decision, formAnswers)
  }

  session.pendingApprovals.delete(requestId)
  const resolvedDecision: CodexApprovalDecision = decision === 'cancel'
    ? 'cancel'
    : allow
      ? (alwaysAllow && pending.event.type === 'permission_request' && pending.event.request.allowAlwaysAllow && !pending.event.request.requiresHumanApproval ? 'acceptForSession' : 'accept')
      : 'decline'
  pending.resolve({ decision: resolvedDecision })
  return true
}

export function respondToCodexElicitation(
  session: CodexSession,
  requestId: string,
  allow: boolean,
  alwaysAllow?: boolean,
  decision?: 'cancel',
  formAnswers?: Record<string, unknown>,
): boolean {
  const pending = session.pendingApprovals.get(requestId)
  if (!pending || pending.responseKind !== 'elicitation') return false

  if (decision === 'cancel') {
    session.pendingApprovals.delete(requestId)
    pending.resolve({ action: 'cancel', content: null, _meta: null })
    return true
  }
  if (allow) {
    const schemaForm = pending.event.type === 'permission_request' ? pending.event.request.schemaForm : undefined
    let accepted: ReturnType<typeof acceptedElicitationContent>
    try {
      accepted = acceptedElicitationContent(codexFormWithPickedResources(session.superoneSessionId, requestId, schemaForm), formAnswers)
    } catch (error) {
      log.warn('[codex] elicitation binding changed requestId=%s: %s', requestId, error)
      return false
    }
    if (!accepted.ok) {
      log.warn('[codex] elicitation answer rejected requestId=%s: %s', requestId, accepted.reason)
      return false
    }
    session.pendingApprovals.delete(requestId)
    pending.resolve({
      action: 'accept',
      content: schemaForm ? accepted.content : null,
      // `persist` remembers an approval. A form's input is never remembered or replayed.
      _meta: alwaysAllow && !schemaForm ? { persist: 'always' } : null,
    })
    return true
  }
  session.pendingApprovals.delete(requestId)
  pending.resolve({ action: 'decline', content: null, _meta: null })
  return true
}

export function respondToCodexQuestion(
  session: CodexSession,
  requestId: string,
  answers: Record<string, string>,
): boolean {
  const pending = session.pendingApprovals.get(requestId)
  if (!pending || pending.responseKind !== 'user_input') return false

  session.pendingApprovals.delete(requestId)
  pending.resolve(buildUserInputAnswersResponse(pending.questions ?? [], answers))
  return true
}

export function dismissCodexQuestion(session: CodexSession, requestId: string): boolean {
  const pending = session.pendingApprovals.get(requestId)
  if (!pending || pending.responseKind !== 'user_input') return false

  session.pendingApprovals.delete(requestId)
  pending.resolve(buildUserInputApprovalResponse(pending.questions ?? [], false))
  return true
}

export function resetCodexSession(session: CodexSession): void {
  rejectPendingApprovals(session, 'Codex run interrupted')
  if (session.runningController) session.runningController.abort()
  session.threadId = null
  session.threadReady = false
  session.effectiveCwd = null
  session.runningController = null
  session.steerFn = null
  session.interruptFn = null
  void closeSessionConnection(session)
}
