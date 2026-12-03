/**
 * Claude Agent SDK message -> SuperOne AgentEvent conversion.
 *
 * This is the Electron-free form of the desktop Claude event semantics. Hosts
 * provide the message id and side-effect hooks; the mapper owns only protocol
 * state and emits IPC-safe AgentEvents.
 */
import type { ClaudeToolApps } from './mcp-apps'
import type { AgentEvent, MessageMetadata, PromptCacheTtl } from '@superone/shared/agent-types'
import { parseBashEditDiff } from '@superone/shared/bash-edit-diff'
import { createDeadStreamLedger } from '@superone/shared/dead-stream-ledger'
import { createRetractionLedger, mapModelFallbackWire } from '@superone/shared/model-fallback-wire'
import { readTerminalSlashCommands, sdkSlashCommands } from '@superone/shared/slash-commands'
import { sessionGoalFromClaudeActive } from '@superone/shared/session-goal'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { buildClaudeResultFailure, isClaudeResultError } from './result-failure'
import { mapPluginErrors, mapPluginUiMessage } from './plugin-notice-wire'
import { artifactResultTitle } from './artifact-result'
import { mapClaudeSystemNotice } from './system-notice'
import { mcpResourceLinks, toolResultResourceLinks } from './resource-links'
import { advisorUpdateDelta, createAdvisorTracker, normalizeAdvisorFrame, type AdvisorRunUpdate } from './advisor'
import { rewrittenToolResultIds } from './tool-result-meta'

type Raw = Record<string, any>

export interface ClaudeAgentEventMapperOptions {
  messageId: string
  emit: (event: AgentEvent) => void
  now?: () => number
  startedAt?: number
  pausedMs?: () => number
  isInterrupted?: () => boolean
  onSessionId?: (sessionId: string) => void
  onStepBoundary?: () => void
  trackPlanFile?: (filePath: string) => void
  /** Attaches MCP App state to tool rows of tools that declare a `ui://` resource. */
  toolApps?: ClaudeToolApps
  /**
   * `plugin_errors` already reported by this runtime. Init repeats every turn,
   * so a long-lived process shares one set across its per-turn mappers.
   */
  reportedPluginErrors?: Set<string>
  /**
   * The terminal-bound command names this runtime's latest init gave. Only init
   * carries them, so per-turn mappers share the holder to tag later command lists.
   */
  terminalSlashCommands?: { names: string[] | undefined }
  /** Returns true for a system message another owner consumed (the mod surface's pushes). */
  onSystem?: (system: Raw) => boolean
}

export interface ClaudeAgentEventApplyResult {
  sessionId: string | null
  textDelta: string | null
  isResult: boolean
  resultIsError: boolean
  resultText: string | null
  resultError: string | null
}

export interface ClaudeAgentEventMapper {
  apply(message: SDKMessage | Record<string, unknown>): ClaudeAgentEventApplyResult
  /** Point later events at the continuation after a steer seals the live assistant. */
  retarget(messageId: string): void
}

function emptyResult(sessionId: string | null): ClaudeAgentEventApplyResult {
  return {
    sessionId,
    textDelta: null,
    isResult: false,
    resultIsError: false,
    resultText: null,
    resultError: null,
  }
}

function sessionIdOf(message: Raw): string | null {
  return typeof message.session_id === 'string' && message.session_id.length > 0
    ? message.session_id
    : null
}

function stringifyInput(input: unknown): string {
  if (typeof input === 'string') return input
  if (input == null) return ''
  try {
    return JSON.stringify(input)
  } catch {
    return ''
  }
}

export function extractClaudeToolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block: Raw) => block?.type === 'text' && block.text)
    .map((block: Raw) => String(block.text))
    .join('\n')
}

function extractBashKilled(toolUseResult: unknown): boolean | undefined {
  return (toolUseResult as Raw | undefined)?.killed === true ? true : undefined
}

function extractBashOutputPath(summaryText?: string): string | undefined {
  return summaryText?.match(/Output is being written to:\s*(\S+\.output)/)?.[1]
}

export function isClaudeToolLayerError(
  toolName: string | undefined,
  sdkIsError: boolean,
  resultText: string,
): boolean {
  const hasToolUseErrorTag = resultText.includes('<tool_use_error>')
  return toolName === 'Bash' ? hasToolUseErrorTag : sdkIsError || hasToolUseErrorTag
}

function extractTaskCreateTodo(
  toolName: string | undefined,
  toolUseResult: unknown,
  resultText: string,
): { todoToolName: string; toolTodos: Array<{ content: string; status: string; taskId?: string }> } | undefined {
  if (toolName !== 'TaskCreate') return undefined
  let task = (toolUseResult as Raw | undefined)?.task
  if (!task?.id && resultText) {
    try {
      const parsed = JSON.parse(resultText)
      if (parsed?.task?.id) task = parsed.task
    } catch {
      // Non-JSON tool output has no structured task id.
    }
  }
  if (!task?.id) return undefined
  return {
    todoToolName: 'TaskCreate',
    toolTodos: [{
      content: String(task.subject ?? ''),
      status: 'pending',
      taskId: String(task.id),
    }],
  }
}

export function buildClaudeResultMetadata(
  result: Raw,
  startedAt: number,
  pausedMs: number,
  lastAssistantUsage?: Raw | null,
  now: () => number = Date.now,
): MessageMetadata {
  const metadata: MessageMetadata = {
    durationMs: now() - startedAt - pausedMs,
    durationApiMs: result.duration_api_ms,
    costUsd: result.total_cost_usd,
    numTurns: result.num_turns,
    stopReason: result.stop_reason ?? null,
    terminalReason: result.terminal_reason,
    queuedTurnCount: typeof result.queued_turn_count === 'number' ? result.queued_turn_count : undefined,
    resultText: result.result,
    fastModeState: result.fast_mode_state,
    fastModeDisabledReason: result.fast_mode_disabled_reason,
    errorSubtype: result.subtype !== 'success' ? result.subtype : undefined,
    structuredOutput: result.structured_output,
    isError: result.is_error || undefined,
    apiErrorStatus: result.api_error_status ?? undefined,
  }

  if (result.permission_denials?.length > 0) {
    metadata.permissionDenials = result.permission_denials.map((denial: Raw) => ({
      toolName: denial.tool_name,
      toolUseId: denial.tool_use_id,
      toolInput: denial.tool_input ?? {},
    }))
  }

  const usage = lastAssistantUsage ?? result.usage
  if (usage) {
    metadata.usage = {
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
      cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
    }
    const cacheTtl = writtenCacheTtl(usage.cache_creation)
    if (cacheTtl) metadata.usage.cacheTtl = cacheTtl
  }

  if (result.modelUsage) {
    metadata.modelUsage = {}
    for (const [model, rawUsage] of Object.entries(result.modelUsage)) {
      const modelUsage = rawUsage as Raw
      metadata.modelUsage[model] = {
        inputTokens: modelUsage.inputTokens ?? 0,
        outputTokens: modelUsage.outputTokens ?? 0,
        cacheReadInputTokens: modelUsage.cacheReadInputTokens ?? 0,
        cacheCreationInputTokens: modelUsage.cacheCreationInputTokens ?? 0,
        costUSD: modelUsage.costUSD ?? 0,
        webSearchRequests: modelUsage.webSearchRequests || undefined,
        contextWindow: modelUsage.contextWindow || undefined,
        maxOutputTokens: modelUsage.maxOutputTokens || undefined,
        canonicalModel: typeof modelUsage.canonicalModel === 'string' ? modelUsage.canonicalModel : undefined,
        provider: typeof modelUsage.provider === 'string' ? modelUsage.provider : undefined,
      }
    }
  }
  return metadata
}

/** The longer TTL a turn wrote cache with; one turn writes a single TTL in practice. */
function writtenCacheTtl(cacheCreation: Raw | undefined): PromptCacheTtl | undefined {
  if ((cacheCreation?.ephemeral_1h_input_tokens ?? 0) > 0) return '1h'
  if ((cacheCreation?.ephemeral_5m_input_tokens ?? 0) > 0) return '5m'
  return undefined
}

/** SDK refusal when `resumeDropsTurn` validation fails (deterministic — do not retry). */
export const RESUME_DROPS_TURN_REFUSAL_PREFIX = 'Resume rejected by --resume-drops-turn:'

export function isResumeDropsTurnRefusal(error: string): boolean {
  return error.includes(RESUME_DROPS_TURN_REFUSAL_PREFIX)
}

export function createClaudeAgentEventMapper(
  options: ClaudeAgentEventMapperOptions,
): ClaudeAgentEventMapper {
  const now = options.now ?? Date.now
  const startedAt = options.startedAt ?? now()
  let messageId = options.messageId
  const emit = options.emit
  const activeToolBlocks = new Map<number, string>()
  const toolIdToName = new Map<string, string>()
  const processedStepIds = new Set<string>()
  const subagentTracking = new Map<string, { stepIds: Set<string>; input: number; output: number }>()
  const activeBackgroundTasks = new Map<string, { toolUseId?: string; description: string }>()
  const reportedPluginErrors = options.reportedPluginErrors ?? new Set<string>()
  const terminalNames = options.terminalSlashCommands ?? { names: undefined }
  let lastAssistantUsage: Raw | null = null
  let lastTopLevelAssistantUuid = ''
  // SDK wire frame -> the blocks it put in our message, so a refusal fallback's
  // `retracted_message_uuids` / `supersedes` evict just the refused partial —
  // never the whole turn the frame belongs to.
  const retractions = createRetractionLedger()
  // Blocks a `stream_event` announced that no `assistant` frame confirmed: the
  // leftovers of an API attempt that died mid-stream and was silently retried.
  const deadStreams = createDeadStreamLedger()
  const advisorRuns = createAdvisorTracker()
  let lastReplayCheckpointId = ''
  let lastAssistantTypedError: string | undefined
  let lastAssistantRequestId: string | undefined
  let lastAssistantModel: string | undefined
  const retryDelaysMs: number[] = []
  let retryMaxRetries: number | undefined
  let rejectedRateLimitResetsAt: number | undefined
  let hasRejectedRateLimit = false
  let pendingSlashOutput = ''
  let pendingSlashCommand: string | undefined
  let messageInputTokens = 0
  let messageOutputTokens = 0
  let resultSeen = false
  let timestampApplied = false

  const maybeEmitDeferredIdle = () => {
    if (resultSeen && activeBackgroundTasks.size === 0) {
      emit({ type: 'status_change', status: 'idle' })
    }
  }

  const emitToolResult = (
    toolUseId: string,
    content: unknown,
    sdkIsError: boolean,
    toolUseResult: unknown,
    parentToolUseId: string | null,
    flags?: { isSynthetic?: boolean; isReplay?: boolean; isRewritten?: boolean },
  ) => {
    const toolName = toolIdToName.get(toolUseId)
    const text = extractClaudeToolResultText(content)
    const isBash = toolName === 'Bash'
    const outputPath = isBash ? extractBashOutputPath(text) : undefined
    const isTimedOut = isBash ? extractBashKilled(toolUseResult) : undefined
    const bashEditDiff = isBash ? parseBashEditDiff((toolUseResult as Raw | undefined)?.bashEditDiff) : undefined
    const taskCreateTodo = extractTaskCreateTodo(toolName, toolUseResult, text)
    const resultTitle = artifactResultTitle(toolName, toolUseResult)
    const resourceLinks = toolResultResourceLinks(toolUseResult)
    const isError = isClaudeToolLayerError(toolName, sdkIsError, text)
    const app = options.toolApps?.toolResult(toolUseId, toolUseResult, sdkIsError, content)
    emit({
      type: 'content_delta',
      messageId,
      delta: {
        type: 'tool_result',
        toolUseId,
        summary: text,
        ...(outputPath ? { outputPath } : {}),
        ...(isTimedOut ? { isTimedOut } : {}),
        ...(bashEditDiff ? { bashEditDiff } : {}),
        ...(isError ? { isError: true } : {}),
        ...(taskCreateTodo ?? {}),
        ...(resultTitle ? { resultTitle } : {}),
        ...(resourceLinks ? { resourceLinks } : {}),
        ...(flags?.isRewritten ? { rewrittenByPlugin: true } : {}),
        parentToolUseId,
        ...(app ? { app } : {}),
      },
      ...(flags?.isSynthetic ? { isSynthetic: true } : {}),
      ...(flags?.isReplay ? { isReplay: true } : {}),
    })
  }

  const emitAdvisorUpdates = (updates: AdvisorRunUpdate[]) => {
    for (const update of updates) emit({ type: 'content_delta', messageId, delta: advisorUpdateDelta(update) })
  }

  const applySystem = (system: Raw) => {
    const notice = mapClaudeSystemNotice(system)
    if (notice) { emit(notice); return }
    if (options.onSystem?.(system)) return
    switch (system.subtype) {
      case 'commands_changed':
        if (Array.isArray(system.commands)) emit({ type: 'session_commands', commands: sdkSlashCommands(system.commands, terminalNames.names) })
        break
      case 'init': {
        if (typeof system.session_id === 'string' && system.session_id) {
          options.onSessionId?.(system.session_id)
        }
        const terminalSlashCommands = readTerminalSlashCommands(system.terminal_slash_commands)
        terminalNames.names = terminalSlashCommands
        emit({
          type: 'session_init',
          session: {
            sessionId: system.session_id ?? '',
            model: system.model ?? '',
            tools: system.tools ?? [],
            mcpServers: system.mcp_servers ?? [],
            permissionMode: system.permissionMode ?? 'default',
            slashCommands: system.slash_commands ?? [],
            ...(terminalSlashCommands ? { terminalSlashCommands } : {}),
            skills: system.skills ?? [],
            claudeCodeVersion: system.claude_code_version ?? '',
            cwd: system.cwd ?? '',
            agents: system.agents,
            apiKeySource: system.apiKeySource,
            betas: system.betas,
            outputStyle: system.output_style,
            availableOutputStyles: system.available_output_styles,
            plugins: system.plugins,
            ...(system.effort !== undefined ? { appliedEffort: system.effort } : {}),
            fastModeState: system.fast_mode_state,
            fastModeDisabledReason: system.fast_mode_disabled_reason,
          },
        })
        for (const notice of mapPluginErrors(system.plugin_errors, reportedPluginErrors)) emit(notice)
        break
      }
      case 'ui_log':
      case 'ui_toast':
      case 'ui_status': {
        const notice = mapPluginUiMessage(system)
        if (notice) emit(notice)
        break
      }
      case 'hook_started':
        emit({
          type: 'hook_started',
          hook: {
            hookId: system.hook_id ?? '',
            hookName: system.hook_name ?? '',
            hookEvent: system.hook_event ?? '',
          },
        })
        break
      case 'hook_response':
        emit({
          type: 'hook_complete',
          hook: {
            hookId: system.hook_id ?? '',
            hookName: system.hook_name ?? '',
            hookEvent: system.hook_event ?? '',
            output: system.output ?? '',
            stdout: system.stdout,
            stderr: system.stderr,
            exitCode: system.exit_code,
            outcome: system.outcome ?? 'success',
          },
        })
        break
      case 'compact_boundary':
        emit({
          type: 'compact_boundary',
          trigger: system.compact_metadata?.trigger ?? 'auto',
          preTokens: system.compact_metadata?.pre_tokens ?? 0,
          postTokens: system.compact_metadata?.post_tokens,
          durationMs: system.compact_metadata?.duration_ms,
        })
        break
      case 'status':
        emit({
          type: 'status_indicator',
          indicator: system.status === 'compacting' ? 'compacting' : null,
          permissionMode: system.permissionMode,
          compactResult: system.compact_result,
          compactError: system.compact_error,
        })
        break
      case 'session_state_changed':
        if (system.state === 'idle') emit({ type: 'status_change', status: 'idle' })
        if (system.state === 'running' || system.state === 'requires_action') {
          emit({ type: 'status_change', status: 'streaming' })
        }
        break
      case 'task_started':
        // `ambient` housekeeping tasks never retire, so counting one would wedge
        // the turn in `background` — see the desktop mapper for the same guard.
        if (system.task_id && system.ambient !== true) {
          activeBackgroundTasks.set(system.task_id, {
            toolUseId: system.tool_use_id,
            description: system.description ?? '',
          })
        }
        emit({
          type: 'task_started',
          taskId: system.task_id ?? '',
          toolUseId: system.tool_use_id,
          description: system.description ?? '',
          taskType: system.task_type,
          // A forked slash command (`/code-review`) is a skip_transcript task: its
          // blocks belong to the turn itself, so it must not become a subagent card.
          skipTranscript: system.skip_transcript === true,
          ...(typeof system.is_backgrounded === 'boolean' ? { isBackgrounded: system.is_backgrounded } : {}),
          ...(typeof system.spawn_depth === 'number' ? { spawnDepth: system.spawn_depth } : {}),
        })
        break
      case 'task_updated': {
        const moved = system.patch?.is_backgrounded === true && system.task_id ? activeBackgroundTasks.get(system.task_id) : undefined
        if (moved?.toolUseId) {
          emit({ type: 'task_started', taskId: system.task_id, toolUseId: moved.toolUseId, description: moved.description, isBackgrounded: true })
        }
        const status = system.patch?.status
        if (system.task_id && (status === 'completed' || status === 'failed' || status === 'killed')) {
          activeBackgroundTasks.delete(system.task_id)
          if ((status === 'failed' || status === 'killed') && system.tool_use_id) {
            emit({
              type: 'task_notification',
              taskId: system.task_id,
              toolUseId: system.tool_use_id,
              taskStatus: status === 'failed' ? 'failed' : 'stopped',
              outputFile: system.patch?.output_file ?? '',
              summary: system.patch?.summary,
            })
          }
          maybeEmitDeferredIdle()
        }
        break
      }
      case 'task_progress':
        emit({
          type: 'task_progress',
          taskId: system.task_id ?? '',
          toolUseId: system.tool_use_id,
          description: system.description ?? '',
          lastToolName: system.last_tool_name,
          summary: system.summary,
          usage: {
            totalTokens: system.usage?.total_tokens ?? 0,
            toolUses: system.usage?.tool_uses ?? 0,
            durationMs: system.usage?.duration_ms ?? 0,
          },
        })
        break
      case 'task_notification': {
        if (system.task_id) activeBackgroundTasks.delete(system.task_id)
        const resourceLinks = mcpResourceLinks(system.resource_links)
        emit({
          type: 'task_notification',
          taskId: system.task_id ?? '',
          toolUseId: system.tool_use_id,
          taskStatus: system.status ?? 'completed',
          outputFile: system.output_file ?? '',
          summary: system.summary,
          ...(resourceLinks ? { resourceLinks } : {}),
          usage: system.usage ? {
            totalTokens: system.usage.total_tokens ?? 0,
            toolUses: system.usage.tool_uses ?? 0,
            durationMs: system.usage.duration_ms ?? 0,
          } : undefined,
        })
        maybeEmitDeferredIdle()
        break
      }
      case 'background_tasks_changed':
        activeBackgroundTasks.clear()
        for (const task of system.tasks ?? []) {
          if (task?.task_id && task.ambient !== true) {
            activeBackgroundTasks.set(task.task_id, { description: task.description ?? '' })
          }
        }
        maybeEmitDeferredIdle()
        break
      case 'hook_progress':
        emit({
          type: 'hook_progress',
          hook: {
            hookId: system.hook_id ?? '',
            hookName: system.hook_name ?? '',
            hookEvent: system.hook_event ?? '',
            stdout: system.stdout,
            stderr: system.stderr,
            output: system.output,
          },
        })
        break
      case 'files_persisted':
        emit({
          type: 'files_persisted',
          files: (system.files ?? []).map((file: Raw) => ({
            filename: file.filename,
            fileId: file.file_id,
          })),
          failed: (system.failed ?? []).map((file: Raw) => ({
            filename: file.filename,
            error: file.error,
          })),
          processedAt: system.processed_at ?? '',
        })
        break
      case 'elicitation_complete':
        emit({
          type: 'elicitation_complete',
          mcpServerName: system.mcp_server_name ?? '',
          elicitationId: system.elicitation_id ?? '',
        })
        break
      case 'api_retry':
        retryDelaysMs.push(system.retry_delay_ms ?? 0)
        retryMaxRetries = system.max_retries ?? 3
        if (system.error) lastAssistantTypedError = String(system.error)
        emit({
          type: 'api_retry',
          attempt: system.attempt ?? 1,
          maxRetries: system.max_retries ?? 3,
          delayMs: system.retry_delay_ms ?? 0,
        })
        break
      case 'model_fallback':
      case 'model_refusal_fallback':
      case 'model_refusal_no_fallback':
        for (const mapped of mapModelFallbackWire(system, retractions.resolve)) emit(mapped)
        break
      case 'local_command_output':
        if (typeof system.content === 'string' && system.content) {
          emit({ type: 'slash_command_output', messageId, content: system.content })
        }
        break
    }
  }

  return {
    retarget(nextMessageId: string) {
      messageId = nextMessageId
    },
    apply(message): ClaudeAgentEventApplyResult {
      const advisorUpdates = advisorRuns.observe(message)
      const raw = normalizeAdvisorFrame(message) as Raw
      const sessionId = sessionIdOf(raw)
      const parentToolUseId = raw.parent_tool_use_id ?? null

      if (raw.type === 'user') {
        const content = raw.message?.content
        const isSynthetic = raw.isSynthetic === true
        const isReplay = raw.isReplay === true
        if (Array.isArray(content)) {
          if (!parentToolUseId) retractions.recordToolResultFrame(raw.uuid, messageId, content)
          let hasTopLevelToolResult = false
          const rewritten = rewrittenToolResultIds(raw)
          for (const block of content) {
            if (block?.type !== 'tool_result' || !block.tool_use_id) continue
            emitToolResult(
              block.tool_use_id,
              block.content,
              block.is_error === true,
              raw.tool_use_result,
              parentToolUseId,
              { isSynthetic, isReplay, isRewritten: rewritten.has(block.tool_use_id) },
            )
            if (!parentToolUseId) hasTopLevelToolResult = true
          }
          if (hasTopLevelToolResult) options.onStepBoundary?.()
        }
        if (!isReplay && typeof content === 'string' && content.includes('<local-command-stdout>')) {
          const text = content
            .replace(/<local-command-stdout>\n?/g, '')
            .replace(/<\/local-command-stdout>\n?/g, '')
            .trim()
          if (text) emit({ type: 'slash_command_output', messageId, content: text })
        }
        if (raw.uuid && !parentToolUseId) {
          if (isReplay) {
            lastReplayCheckpointId = raw.uuid
          } else {
            emit({
              type: 'checkpoint_captured',
              messageId,
              checkpointId: lastReplayCheckpointId || raw.uuid,
              resumePointId: lastTopLevelAssistantUuid,
            })
          }
        }
        return emptyResult(sessionId)
      }

      switch (raw.type) {
        // `/goal` Stop-hook snapshot: a value while the condition is still
        // unmet, null once it is met or cleared. The desktop mapper in
        // `claude-query.ts` carries the same case — both paths must stay wired
        // or the goal silently vanishes on whichever host misses it.
        case 'active_goal':
          emit({ type: 'session_goal', goal: sessionGoalFromClaudeActive(raw.value) })
          break
        case 'system':
          applySystem(raw)
          break
        case 'auth_status':
          emit({
            type: 'auth_status',
            isAuthenticating: raw.isAuthenticating ?? false,
            output: raw.output ?? [],
            error: raw.error,
          })
          break
        case 'assistant': {
          const assistantParent = raw.parent_tool_use_id ?? null
          const usage = raw.message?.usage
          if (usage) lastAssistantUsage = usage
          if (raw.error) lastAssistantTypedError = String(raw.error)
          const requestId = raw.request_id ?? raw.requestId
          if (requestId) lastAssistantRequestId = String(requestId)
          if (raw.message?.model) lastAssistantModel = String(raw.message.model)
          // The frame is the API attempt's authoritative block list; whatever it
          // names is no longer a dead-stream candidate.
          deadStreams.confirm(assistantParent, raw.message?.content)
          if (!assistantParent) {
            lastTopLevelAssistantUuid = raw.uuid ?? ''
            // The replacement frame after a refusal names what it supersedes;
            // evict on arrival, before its own deltas land behind the partial.
            for (const retracted of retractions.resolve(raw.supersedes)) emit(retracted)
            retractions.recordAssistantFrame(lastTopLevelAssistantUuid, messageId, raw.message?.content)
            if (!timestampApplied && typeof raw.timestamp === 'string' && raw.timestamp) {
              timestampApplied = true
              emit({ type: 'message_timestamp', messageId, timestamp: raw.timestamp })
            }
          }
          if (!assistantParent && usage) {
            const stepId = raw.message?.id ?? ''
            const isDupe = stepId && processedStepIds.has(stepId)
            if (!isDupe) {
              if (stepId) processedStepIds.add(stepId)
              messageInputTokens += (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
            }
            emit({ type: 'message_usage', messageId, inputTokens: messageInputTokens, outputTokens: messageOutputTokens })
          }
          if (assistantParent && usage) {
            const tracker = subagentTracking.get(assistantParent) ?? {
              stepIds: new Set<string>(),
              input: 0,
              output: 0,
            }
            subagentTracking.set(assistantParent, tracker)
            const stepId = raw.message?.id ?? ''
            if (!stepId || !tracker.stepIds.has(stepId)) {
              if (stepId) tracker.stepIds.add(stepId)
              tracker.input += (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
            }
            emit({ type: 'subagent_usage', messageId, parentToolUseId: assistantParent, inputTokens: tracker.input, outputTokens: tracker.output })
          }
          const blocks = Array.isArray(raw.message?.content) ? raw.message.content : []
          if (raw.message?.model === '<synthetic>' && !raw.error) {
            const text = blocks
              .filter((block: Raw) => block.type === 'text')
              .map((block: Raw) => block.text ?? '')
              .join('')
              .trim()
            if (text) pendingSlashOutput = pendingSlashOutput ? `${pendingSlashOutput}\n${text}` : text
            if (typeof raw.local_command_run?.command === 'string') pendingSlashCommand = raw.local_command_run.command
          }
          for (const block of blocks) {
            // Only the advisor's result rides in an assistant frame (`normalizeAdvisorFrame`).
            if (block.type === 'tool_result' && block.tool_use_id) {
              emitToolResult(block.tool_use_id, block.content, block.is_error === true, undefined, assistantParent)
            } else if (block.type === 'text' && assistantParent && block.text) {
              emit({ type: 'content_delta', messageId, delta: { type: 'text', text: block.text, parentToolUseId: assistantParent } })
            } else if (block.type === 'thinking' && assistantParent && typeof block.thinking === 'string' && block.thinking) {
              const timestamp = now()
              emit({ type: 'content_delta', messageId, delta: { type: 'thinking', thinking: block.thinking, parentToolUseId: assistantParent, startedAt: timestamp, endedAt: timestamp } })
            } else if (block.type === 'tool_use') {
              const toolUseId = block.id ?? ''
              const toolName = block.name ?? 'unknown'
              toolIdToName.set(toolUseId, toolName)
              if (options.trackPlanFile && (toolName === 'Write' || toolName === 'Edit')) {
                const filePath = block.input?.file_path
                if (typeof filePath === 'string') options.trackPlanFile(filePath)
              }
              const app = options.toolApps?.toolUse(toolUseId, toolName, block.input)
              emit({
                type: 'content_delta',
                messageId,
                delta: {
                  type: 'tool_use',
                  toolName,
                  toolUseId,
                  input: stringifyInput(block.input),
                  parentToolUseId: assistantParent,
                  ...(app ? { app } : {}),
                },
              })
            }
          }
          emitAdvisorUpdates(advisorUpdates)
          break
        }
        case 'stream_event': {
          emitAdvisorUpdates(advisorUpdates)
          const event = raw.event
          if (!event) break
          const streamParent = raw.parent_tool_use_id ?? null
          if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
            const toolUseId = event.content_block.id ?? ''
            const toolName = event.content_block.name ?? 'unknown'
            activeToolBlocks.set(event.index, toolUseId)
            toolIdToName.set(toolUseId, toolName)
            deadStreams.announceToolUse(streamParent, messageId, toolUseId)
            emit({ type: 'content_delta', messageId, delta: { type: 'tool_use', toolName, toolUseId, input: '', status: 'streaming', parentToolUseId: streamParent } })
          } else if (event.type === 'content_block_start' && event.content_block?.type === 'thinking') {
            const timestamp = now()
            emit({ type: 'content_delta', messageId, delta: { type: 'thinking', thinking: '', parentToolUseId: streamParent, startedAt: timestamp, endedAt: timestamp } })
          } else if (event.type === 'content_block_delta') {
            if (event.delta?.type === 'text_delta' && event.delta.text) {
              deadStreams.announceText(streamParent, messageId, event.delta.text)
              emit({ type: 'content_delta', messageId, delta: { type: 'text', text: event.delta.text, parentToolUseId: streamParent } })
              return { ...emptyResult(sessionId), textDelta: event.delta.text }
            }
            if (event.delta?.type === 'thinking_delta' && typeof event.delta.thinking === 'string') {
              deadStreams.announceThinking(streamParent, messageId, event.delta.thinking)
              emit({ type: 'content_delta', messageId, delta: { type: 'thinking', thinking: event.delta.thinking, parentToolUseId: streamParent, endedAt: now() } })
            } else if (event.delta?.type === 'input_json_delta' && event.delta.partial_json) {
              emit({
                type: 'tool_input_delta',
                messageId,
                toolUseId: activeToolBlocks.get(event.index) ?? '',
                partialJson: event.delta.partial_json,
                parentToolUseId: streamParent,
              })
            }
          } else if (event.type === 'content_block_stop') {
            activeToolBlocks.delete(event.index)
          } else if (event.type === 'message_start') {
            // A new attempt in this scope: whatever the previous one streamed but
            // never confirmed is a dead stream's leftovers — evict before the
            // retry's deltas land behind it.
            for (const retracted of deadStreams.begin(streamParent, messageId)) emit(retracted)
            emit({ type: 'stream_message_start', messageId, apiMessageId: event.message?.id ?? '', model: event.message?.model ?? '', parentToolUseId: streamParent })
          } else if (event.type === 'message_stop') {
            emit({ type: 'stream_message_stop', messageId, parentToolUseId: streamParent })
          } else if (event.type === 'message_delta' && event.usage?.output_tokens) {
            const outputTokens = event.usage.output_tokens as number
            if (!streamParent) {
              messageOutputTokens += outputTokens
              emit({ type: 'message_usage', messageId, inputTokens: messageInputTokens, outputTokens: messageOutputTokens })
            } else if (subagentTracking.has(streamParent)) {
              const tracker = subagentTracking.get(streamParent)!
              tracker.output += outputTokens
              emit({ type: 'subagent_usage', messageId, parentToolUseId: streamParent, inputTokens: tracker.input, outputTokens: tracker.output })
            }
          }
          break
        }
        case 'tool_progress': {
          const retry = raw.subagent_retry
          emit({
            type: 'tool_progress',
            messageId,
            toolUseId: raw.tool_use_id ?? '',
            toolName: raw.tool_name ?? '',
            elapsedSeconds: raw.elapsed_time_seconds ?? 0,
            parentToolUseId: raw.parent_tool_use_id ?? null,
            taskId: raw.task_id,
            subagentType: raw.subagent_type,
            ...(raw.heartbeat === true ? { heartbeat: true } : {}),
            subagentRetry: retry ? {
              agentId: retry.agent_id ?? '',
              attempt: retry.attempt ?? 0,
              maxRetries: retry.max_retries ?? 0,
              retryDelayMs: retry.retry_delay_ms ?? 0,
              errorStatus: retry.error_status ?? null,
              errorCategory: retry.error_category ?? '',
            } : undefined,
          })
          break
        }
        case 'tool_use_summary': {
          const summary = typeof raw.summary === 'string' ? raw.summary : ''
          if (summary) {
            const toolUseId = raw.preceding_tool_use_ids?.[0] ?? raw.tool_use_id ?? ''
            emitToolResult(toolUseId, summary, raw.is_error === true, raw.tool_use_result, raw.parent_tool_use_id ?? null)
          }
          break
        }
        case 'result': {
          if (lastReplayCheckpointId) {
            emit({ type: 'checkpoint_captured', messageId, checkpointId: lastReplayCheckpointId, resumePointId: lastTopLevelAssistantUuid })
            lastReplayCheckpointId = ''
          }
          const metadata = buildClaudeResultMetadata(
            raw,
            startedAt,
            options.pausedMs?.() ?? 0,
            lastAssistantUsage,
            now,
          )
          if (lastTopLevelAssistantUuid) metadata.forkAnchorId = lastTopLevelAssistantUuid
          const interrupted = options.isInterrupted?.() === true
          const resultIsError = isClaudeResultError(raw, hasRejectedRateLimit)
          const failure = buildClaudeResultFailure(raw, {
            typedCode: lastAssistantTypedError,
            model: lastAssistantModel,
            requestId: lastAssistantRequestId,
            retries: retryDelaysMs.length > 0
              ? { attempts: retryDelaysMs.length, delaysMs: [...retryDelaysMs], ...(retryMaxRetries === undefined ? {} : { max: retryMaxRetries }) }
              : undefined,
            rejectedRateLimit: hasRejectedRateLimit,
            resetsAt: rejectedRateLimitResetsAt,
          })
          // Ghosts of an attempt the SDK never retried (it gave up, or the dead
          // stream was the last step). An interrupt is the one case where a
          // half-streamed block is the truth of what the user stopped — keep it.
          const ghosts = deadStreams.flush()
          if (!interrupted) for (const retracted of ghosts) emit(retracted)
          if (interrupted) {
            emit({ type: 'message_interrupted', messageId, metadata })
            activeBackgroundTasks.clear()
          } else if (!resultIsError) {
            if (pendingSlashOutput) {
              emit({
                type: 'slash_command_output',
                messageId,
                content: pendingSlashOutput,
                ...(pendingSlashCommand ? { command: pendingSlashCommand } : {}),
              })
            }
            emit({ type: 'message_complete', messageId, metadata })
          } else {
            // Hosts: if isResumeDropsTurnRefusal(error), clear fork target + full-resume only (never retry same args).
            metadata.errorInfo = failure.errorInfo
            emit({ type: 'message_error', messageId, error: failure.error, errorInfo: failure.errorInfo })
          }
          lastAssistantTypedError = undefined
          lastAssistantRequestId = undefined
          lastAssistantModel = undefined
          retryDelaysMs.length = 0
          retryMaxRetries = undefined
          hasRejectedRateLimit = false
          rejectedRateLimitResetsAt = undefined
          pendingSlashOutput = ''
          pendingSlashCommand = undefined
          resultSeen = true
          options.onStepBoundary?.()
          emit({ type: 'status_change', status: activeBackgroundTasks.size === 0 ? 'idle' : 'background' })
          return {
            sessionId,
            textDelta: null,
            isResult: true,
            resultIsError,
            resultText: typeof raw.result === 'string' ? raw.result : null,
            resultError: resultIsError ? failure.error : null,
          }
        }
        case 'prompt_suggestion':
          if (raw.suggestion) emit({ type: 'prompt_suggestion', suggestion: raw.suggestion })
          break
        case 'rate_limit_event': {
          const info = raw.rate_limit_info
          if (info) {
            hasRejectedRateLimit = info.status === 'rejected'
            rejectedRateLimitResetsAt = hasRejectedRateLimit && typeof info.resetsAt === 'number'
              ? info.resetsAt
              : undefined
            emit({
              type: 'rate_limit',
              status: info.status,
              resetsAt: info.resetsAt,
              rateLimitType: info.rateLimitType,
              utilization: info.utilization,
              overageStatus: info.overageStatus,
              overageResetsAt: info.overageResetsAt,
              overageDisabledReason: info.overageDisabledReason,
              isUsingOverage: info.isUsingOverage,
              surpassedThreshold: info.surpassedThreshold,
              errorCode: info.errorCode,
              canUserPurchaseCredits: info.canUserPurchaseCredits,
              hasChargeableSavedPaymentMethod: info.hasChargeableSavedPaymentMethod,
            })
          }
          break
        }
      }
      return emptyResult(sessionId)
    },
  }
}
