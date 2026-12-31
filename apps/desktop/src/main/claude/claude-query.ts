import { query, type CanUseTool, type HookCallback, type McpSdkServerConfigWithInstance, type OnElicitation, type Options, type Query, type SessionCronSummary } from '@anthropic-ai/claude-agent-sdk'
import { botClaudeProjectMcpServers, botHomeForSession } from '../bots/bot-tools-scope'
import { resolveMappedClaudeModelId } from '@superone/shared/agent-types'
import type { AgentEvent, ModelUsageInfo, PermissionMode, QuestionPreviewFormat, SandboxInfo, SchedulingProvider } from '@superone/shared/agent-types'
import { createDeadStreamLedger } from '@superone/shared/dead-stream-ledger'
import { createRetractionLedger, mapModelFallbackWire, MODEL_FALLBACK_SUBTYPES } from '@superone/shared/model-fallback-wire'
import { readTerminalSlashCommands, sdkSlashCommands } from '@superone/shared/slash-commands'
import { sessionGoalFromClaudeActive } from '@superone/shared/session-goal'
import { parseBashEditDiff } from '@superone/shared/bash-edit-diff'
import {
  buildClaudeResultFailure,
  buildClaudeResultMetadata,
  isClaudeResultError,
  isResumeDropsTurnRefusal,
  RESUME_DROPS_TURN_REFUSAL_PREFIX,
} from '@superone/claude'
import { advisorUpdateEvents, createAdvisorTracker, normalizeAdvisorFrame, type AdvisorRunUpdate } from '@superone/claude/advisor'
import { withMcpAppsHostEnv, type ClaudeToolApps } from '@superone/claude/mcp-apps'
import { mapPluginErrors, mapPluginUiMessage } from '@superone/claude/plugin-notice-wire'
import { mapClaudeSystemNotice } from '@superone/claude/system-notice'
import { rewrittenToolResultIds } from '@superone/claude/tool-result-meta'
import { buildClaudeThrownFailure } from '@superone/claude/result-failure'
import { worktreeCwdChange } from '@superone/claude/worktree-cwd'
import { logWorktreeWrite } from '@superone/shared/session-worktree-log'
import { artifactResultTitle } from '@superone/claude/artifact-result'
import { mcpResourceLinks, toolResultResourceLinks } from '@superone/claude/resource-links'
import { CLAUDE_SCHEDULING_TOOLS, sessionCronsStopHook } from '@superone/claude/session-crons'
import { ModSurface, withModDevFoldersEnv, type ModSurfaceQuery } from '@superone/claude/mod-surface'
import type { MessageBridge } from '../agent/message-bridge'
import { withSubagentResumeSignal } from '../agent/subagent-resume-signal'
import log from '../logger'
import { trace } from '../agent/event-trace'
import { createSuperoneMcpServer } from '../mcp/superone-mcp-server'
import type { WarmupManager } from '../agent/warmup-manager'
import { resolveHarnessRuntime } from '../harness/resolve-runtime'
import { makeClaudeSpawn } from './claude-spawn'
import { getSandboxCapability } from '../sandbox-platform'
import { recordClaudeStepDeltas, modelUsageInfoToDelta, subtractDelta, type UsageStepDelta } from '../usage-stats-service'
import { CLAUDE_SYSTEM_PROMPT_APPEND, composeSuperoneSystemPrompt } from '../agent/superone-system-prompt'
import { isMainThreadOnlySuperoneTool, STATIC_HOST_OWNED_SUPERONE_QUALIFIED_TOOL_NAMES, superoneBareToolName } from '@superone/shared/superone-host-owned-tools'
export { buildUserMessage } from './claude-user-message'

export { isResumeDropsTurnRefusal, RESUME_DROPS_TURN_REFUSAL_PREFIX }

export interface SessionQueryOptions {
  /** A retiring process may emit exit notices, but no more turn output. */
  isClosing?: () => boolean
  /** SuperOne session id (Session class) — distinct from SDK sessionId (resume) */
  superoneSessionId: string
  projectPath: string
  cwd: string
  model?: string
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  /** Standing dynamic-workflow orchestration (SDK `settings.ultracode`); ignored by the CLI where unavailable. */
  ultracode?: boolean
  claudeFastMode?: boolean
  permissionMode: PermissionMode
  sandboxInfo?: SandboxInfo
  canUseTool?: CanUseTool
  onElicitation?: OnElicitation
  trackPlanFile?: (filePath: string) => void
  resume?: string
  resumeSessionAt?: string
  /**
   * With `resumeSessionAt`: UUID of the turn this truncating resume discards.
   * Production paths that set `resumeSessionAt` MUST also set this. On refusal
   * (`Resume rejected by --resume-drops-turn:`), clear the fork target and
   * full-resume only — never retry the same args.
   */
  resumeDropsTurn?: string
  forkSession?: boolean
  sessionId?: string
  /** See BackendStartOptions.modelUsageBaseline. */
  modelUsageBaseline?: Record<string, ModelUsageInfo>
  abortController?: AbortController
  additionalDirectories?: string[]
  env?: Record<string, string | undefined>
  /**
   * Provider env keys that must beat the `env` blocks of the user's settings files.
   * Applied through the SDK `settings` (flag-settings) layer; see `providerSettingsEnv`.
   */
  settingsEnv?: Record<string, string>
  /** Attaches MCP App state to tool rows of tools that declare a `ui://` resource. */
  toolApps?: ClaudeToolApps
  /** Receives the session's pending crons at each turn end; see `sessionCronsStopHook`. */
  onSessionCrons?: (crons: SessionCronSummary[]) => void
  schedulingProvider?: SchedulingProvider
  taskBudget?: number
  warmupManager?: WarmupManager
  enabledSkills?: string[]
  askUserQuestionPreviewFormat?: QuestionPreviewFormat
  systemPromptAppend?: string
  /** No approval surface: SDK `permissionPrompts: 'none'` (0.3.259+). */
  unattended?: boolean
  /** User preference: route calls auto mode could not check to `canUseTool` (ignored when unattended). */
  askWhenAutoModeCannotCheck?: boolean
  /** The user's "draw mod interfaces" preference, read whenever availability is decided. */
  modUiEnabled?: () => boolean
  /** Mod folders to load from disk with hot reload (spawn-time; a change needs a new runtime). */
  modDevFolders?: string[]
}

export const denySubagentSessionRename: HookCallback = async (input) => {
  if (
    input.hook_event_name === 'PreToolUse' &&
    isMainThreadOnlySuperoneTool(input.tool_name) &&
    input.agent_id
  ) {
    const bare = superoneBareToolName(input.tool_name)
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          `${bare} is main-thread only. You are running inside a subagent (Task/Agent worker) and must not retry this call.`,
      },
    }
  }
  return {}
}

export function buildClaudeOptions(opts: SessionQueryOptions): Options {
  // Hard gate: disabled / missing harness must throw HarnessNotReadyError rather
  // than hand the SDK an undefined path (or a disk binary that catalog disabled).
  // UI withdraws the composer; this covers mobile / automation / any other sender.
  return {
    cwd: opts.cwd,
    pathToClaudeCodeExecutable: resolveHarnessRuntime('claude'),
    model: resolveMappedClaudeModelId(opts.model, opts.env),
    effort: opts.effort,
    thinking: { type: 'adaptive', display: 'summarized' },
    promptSuggestions: true,
    includePartialMessages: true,
    forwardSubagentText: true,
    permissionMode: opts.permissionMode === 'agent' ? 'default' : opts.permissionMode,
    // Match SuperOne's own tools upstream of the harness permission engine. Without
    // this they are unknown tools to the CLI, so `auto` mode routes every one of them
    // through the classifier — paying a model round-trip per call, and letting a
    // classifier deny pre-empt the approval our executors raise themselves (see
    // STATIC_HOST_OWNED_SUPERONE_QUALIFIED_TOOL_NAMES). The canUseTool short-circuit
    // in claude-permissions stays as the backstop for remote node and computer_*.
    allowedTools: [...STATIC_HOST_OWNED_SUPERONE_QUALIFIED_TOOL_NAMES],
    ...(opts.schedulingProvider === 'superone' ? { disallowedTools: [...CLAUDE_SCHEDULING_TOOLS] } : {}),
    allowDangerouslySkipPermissions: true,
    canUseTool: opts.canUseTool,
    ...(opts.unattended ? { permissionPrompts: 'none' as const } : {}),
    // Only where a person answers. claude-permissions offers allow-once for these calls;
    // built-in, preapproved and gated SuperOne tools keep their host policy, as they do
    // against the classifier (see allowedTools above).
    ...(opts.askWhenAutoModeCannotCheck && !opts.unattended ? { askWhenAutoModeCannotCheck: true } : {}),
    onElicitation: opts.onElicitation,
    sandbox: opts.sandboxInfo?.enabled && getSandboxCapability().supportLevel !== 'unsupported'
      ? { enabled: true, autoAllowBashIfSandboxed: opts.sandboxInfo.autoAllowBash, failIfUnavailable: false }
      : undefined,
    enableFileCheckpointing: true,
    agentProgressSummaries: true,
    // ChatStatusBar lists every running background Bash/agent/workflow with its
    // own stop control, wired through to `query.stopTask`. Declaring that lets
    // Stop abort only the current turn instead of taking the whole workflow with
    // it. The CLI fails closed without this — it assumes a spared task would be
    // unstoppable from the consumer, which is exactly what we do offer.
    perTaskStopAffordance: true,
    taskBudget: opts.taskBudget ? { total: opts.taskBudget } : undefined,
    extraArgs: { 'replay-user-messages': null },
    settingSources: ['user', 'project', 'local'],
    resume: opts.resume,
    resumeSessionAt: opts.resumeSessionAt,
    resumeDropsTurn: opts.resumeDropsTurn,
    forkSession: opts.forkSession,
    sessionId: opts.sessionId,
    abortController: opts.abortController,
    additionalDirectories: opts.additionalDirectories,
    env: withModDevFoldersEnv(withMcpAppsHostEnv(opts.env), opts.modDevFolders),
    // `env` derives from the same keys as top-level `env`, so WarmupManager.keyOf
    // needs no extra field for it; `ultracode` has its own key there.
    // `bashEditDiffEnabled` is constant: the CLI only defaults it on in auto /
    // bypassPermissions mode, and the chat renders Bash edits as file rows.
    settingsDelivery: 'initialize',
    settings: {
      ...(opts.settingsEnv ? { env: opts.settingsEnv } : {}),
      bashEditDiffEnabled: true,
      ...(opts.ultracode ? { ultracode: true } : {}),
      ...(opts.claudeFastMode !== undefined ? { fastMode: opts.claudeFastMode } : {}),
    },
    spawnClaudeCodeProcess: makeClaudeSpawn({
      onStderr: (data) => {
        log.warn('[claude-cli]', data.trimEnd())
        if (data.includes('FileHistory') || data.includes('checkpoint') || data.includes('file_history')) {
          log.info('[claude-cli][checkpoint-stderr] %s', data.trimEnd())
        }
      },
    }),
    // SDK 0.3.267+ records the rendered system prompt on the first request and
    // replays it verbatim on every later launch of the same session until
    // compaction. SuperOne's append (including the collaboration block) changes
    // across app versions, so keep per-request rendering: a resumed session must
    // see the current append, not a stale one.
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: composeSuperoneSystemPrompt(CLAUDE_SYSTEM_PROMPT_APPEND, opts.systemPromptAppend),
      snapshot: false,
    },
    hooks: {
      // The SDK copies onFailure onto initialize. Stop ignores it, so only
      // this authorization matcher fails closed.
      PreToolUse: [{ hooks: [denySubagentSessionRename], onFailure: 'block' }],
      ...(opts.onSessionCrons ? { Stop: [sessionCronsStopHook(opts.onSessionCrons)] } : {}),
    },
    mcpServers: {
      'superone': createSuperoneMcpServer(opts.superoneSessionId, opts.projectPath),
      ...botClaudeProjectMcpServers(opts.superoneSessionId, opts.cwd),
    } as NonNullable<Options['mcpServers']>,
    ...(botHomeForSession(opts.superoneSessionId) ? { strictMcpConfig: true as const } : {}),
    ...(opts.enabledSkills ? { skills: opts.enabledSkills } : {}),
    ...(opts.askUserQuestionPreviewFormat
      ? { toolConfig: { askUserQuestion: { previewFormat: opts.askUserQuestionPreviewFormat } } }
      : {}),
  }
}

export interface BackgroundTaskInfo {
  toolUseId?: string
  description: string
}

export interface SessionQueryHandle {
  query: Query
  superoneMcpServer?: McpSdkServerConfigWithInstance
  /** The query's mod surface (Claude Code mods' interface); see `@superone/claude/mod-surface`. */
  modSurface: ModSurface
  iterationDone: Promise<void>
  spawnAbortController: AbortController
  activeBackgroundTasks: Map<string, BackgroundTaskInfo>
}

export function createSessionQuery(
  bridge: MessageBridge,
  options: SessionQueryOptions,
  emit: (event: AgentEvent) => void,
  getCurrentMessageId: () => string,
  getCurrentStartTime: () => number,
  getInterrupted: () => boolean,
  onSessionId?: (id: string) => void,
  onQueuedTurnStart?: (messageId: string) => void,
  onStepBoundary?: () => void,
): SessionQueryHandle {
  const timing = { pausedMs: 0 }
  const originalCanUseTool = options.canUseTool
  const timedCanUseTool: CanUseTool | undefined = originalCanUseTool
    ? async (...args) => {
        if (options.isClosing?.()) return { behavior: 'deny', message: 'Claude runtime is closing', interrupt: true }
        const start = Date.now()
        const result = await originalCanUseTool(...args)
        timing.pausedMs += Date.now() - start
        return result
      }
    : undefined

  log.info('[claude-query] createSessionQuery env=%s model=%s cwd=%s resume=%s enableFileCheckpointing=true', options.env ? Object.keys(options.env).join(',') : 'none', options.model ?? 'default', options.cwd, options.resume ?? 'none')
  log.info('[claude-query] env CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=%s CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING=%s', process.env.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING ?? 'unset', process.env.CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING ?? 'unset')
  trace('provider.query', 'create_session', { envKeys: options.env ? Object.keys(options.env) : null, model: options.model, resume: options.resume })

  const originalOnElicitation = options.onElicitation
  const sdkOptions = buildClaudeOptions({ ...options, canUseTool: timedCanUseTool,
    onElicitation: originalOnElicitation ? (...args) => options.isClosing?.()
      ? Promise.resolve({ action: 'decline' as const }) : originalOnElicitation(...args) : undefined,
  })

  let q: Query
  let spawnAbortController: AbortController
  const warm = options.warmupManager?.consume(sdkOptions, options.superoneSessionId)
  if (warm) {
    log.info('[claude-query] using prewarmed subprocess')
    q = warm.warm.query(bridge)
    spawnAbortController = warm.abortController
  } else {
    spawnAbortController = sdkOptions.abortController ?? new AbortController()
    if (!sdkOptions.abortController) sdkOptions.abortController = spawnAbortController
    q = query({ prompt: bridge, options: sdkOptions })
  }

  const activeBackgroundTasks = new Map<string, BackgroundTaskInfo>()
  const modSurface = new ModSurface({ query: q as unknown as ModSurfaceQuery, emit, enabled: options.modUiEnabled })
  const iterationDone = iterateMessages(q, {
    emit,
    getCurrentMessageId,
    getCurrentStartTime,
    getInterrupted,
    superoneSessionId: options.superoneSessionId,
    onSessionId,
    trackPlanFile: options.trackPlanFile,
    onQueuedTurnStart,
    onStepBoundary,
    bridge,
    timing,
    activeBackgroundTasks,
    modelUsageBaseline: options.modelUsageBaseline,
    toolApps: options.toolApps,
    modSurface,
    isClosing: options.isClosing,
  })

  return {
    query: q,
    superoneMcpServer: sdkOptions.mcpServers?.superone as McpSdkServerConfigWithInstance | undefined,
    modSurface,
    iterationDone,
    spawnAbortController,
    activeBackgroundTasks,
  }
}

export interface IterateMessagesOptions {
  isClosing?: () => boolean
  emit: (event: AgentEvent) => void
  getCurrentMessageId: () => string
  getCurrentStartTime: () => number
  getInterrupted: () => boolean
  superoneSessionId: string
  onSessionId?: (id: string) => void
  trackPlanFile?: (filePath: string) => void
  onQueuedTurnStart?: (messageId: string) => void
  onStepBoundary?: () => void
  bridge: MessageBridge
  timing: { pausedMs: number }
  activeBackgroundTasks?: Map<string, BackgroundTaskInfo>
  /** Cumulative usage the resumed transcript already carries; not recorded again. */
  modelUsageBaseline?: Record<string, ModelUsageInfo>
  toolApps?: ClaudeToolApps
  /** Consumes the CLI's remote-surface pushes (`ui_invalidate`, `ui_panes`, …). */
  modSurface?: ModSurface
}

export async function iterateMessages(q: Query, opts: IterateMessagesOptions): Promise<void> {
  const { emit: rawEmit, getCurrentMessageId, getCurrentStartTime, getInterrupted, onSessionId, trackPlanFile, onQueuedTurnStart, onStepBoundary, bridge, timing, toolApps } = opts
  const emit = withSubagentResumeSignal(rawEmit)
  // Track content_block index → tool_use_id for input_json_delta correlation
  const activeToolBlocks = new Map<number, string>()
  // Track tool_use_id → tool_name so we can tag tool_result events
  const toolIdToName = new Map<string, string>()
  /**
   * Tool calls we announced but never resolved. A `tool_use` block only leaves
   * `streaming` when its `tool_result` lands, and a steer (`priority: 'now'`)
   * abandons the in-flight call without one — the row would shimmer for the rest
   * of the turn. `result.permission_denials` is the authoritative record of which
   * calls died that way; this map tells us where to send the synthetic result.
   */
  const unresolvedToolUses = new Map<string, { messageId: string; parentToolUseId: string | null }>()
  // Track the last assistant message's usage (= current context window snapshot)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the raw SDK usage frame is handed to buildClaudeResultMetadata, which takes an untyped record
  let lastAssistantUsage: any = null
  // Track the most recent top-level assistant message UUID for resumeSessionAt
  let lastTopLevelAssistantUuid = ''
  // SDK wire frame -> the blocks it put in our message, so a refusal fallback's
  // `retracted_message_uuids` / `supersedes` evict just the refused partial —
  // never the whole turn the frame belongs to.
  const retractions = createRetractionLedger()
  // Blocks a `stream_event` announced that no `assistant` frame confirmed: the
  // leftovers of an API attempt that died mid-stream and was silently retried.
  const deadStreams = createDeadStreamLedger()
  const advisorRuns = createAdvisorTracker()
  // SDK user-message uuid -> our message id (turn anchor for error attribution).
  const wireUuidToMessageId = new Map<string, string>()
  /**
   * Remember which of our messages a turn's triggering user message belongs to.
   * SDK 0.3.246+ stamps `user_message_uuid` on each turn's first assistant
   * message / stream_event and on its error result, which is what lets a failure
   * land on the bubble that caused it instead of wherever the pointer has moved.
   */
  const rememberUserMessageAnchor = (raw: unknown, ourMessageId: string): void => {
    const uuid = (raw as { user_message_uuid?: unknown } | null)?.user_message_uuid
    if (typeof uuid !== 'string' || !uuid || wireUuidToMessageId.has(uuid)) return
    wireUuidToMessageId.set(uuid, ourMessageId)
  }
  /** Our message id for the user message a result blames, when we saw that turn. */
  const resolveUserMessageAnchor = (raw: unknown): string | undefined => {
    const uuid = (raw as { user_message_uuid?: unknown } | null)?.user_message_uuid
    return typeof uuid === 'string' && uuid ? wireUuidToMessageId.get(uuid) : undefined
  }
  // Last replay user message UUID — SDK creates file-history snapshots for replay UUIDs only
  let lastReplayCheckpointId = ''
  let lastAssistantTypedError: string | undefined
  let lastAssistantRequestId: string | undefined
  let lastAssistantModel: string | undefined
  // Retry ladder for the in-flight turn. Kept until the result lands so the
  // failure can report how many retries were burned — the `apiRetry` store
  // field is cleared by the trailing idle and cannot answer this.
  const retryDelaysMs: number[] = []
  let retryMaxRetries: number | undefined
  // Latest `rate_limit_event.resetsAt` (unix seconds). The SDK reports the reset
  // time on its own message, never on the failing result, so it is stashed here
  // and copied onto a rate-limit failure — that is what lets the UI say when the
  // quota returns, and lets auto-resume know when to fire.
  let lastRateLimitResetsAt: number | undefined
  let hasRejectedRateLimit = false
  let pendingSlashOutput = ''
  let pendingSlashCommand: string | undefined
  let sysInitSlashCommands: Set<string> | undefined
  const emitSlashCommandOutput = (content: string, command?: string) => {
    const inline = opts.modSurface?.isModSlashCommand(command, sysInitSlashCommands) ?? false
    emit({
      type: 'slash_command_output',
      messageId: getCurrentMessageId(),
      content,
      ...(command ? { command } : {}),
      ...(inline ? { inline: true } : {}),
    })
  }
  // Per-step dedup: track processed step IDs (SDK message IDs) and latest step tokens
  const processedStepIds = new Set<string>()
  let messageInputTokens = 0
  let messageOutputTokens = 0
  let lastTrackedMessageId = ''
  // Subagent token accumulation per parent_tool_use_id
  const subagentTracking = new Map<string, { stepIds: Set<string>; input: number; output: number }>()
  // Per-model usage snapshot: SDK's result.modelUsage is cumulative across the
  // streaming query's lifetime — and since 0.3.277 a resumed or forked session
  // continues from the totals its transcript saved, so the first result is not
  // this step's usage. Seed from the last persisted result and diff against
  // the prior snapshot to get the step delta to record into usage_daily.
  const usageSnapshotByModel = new Map<string, UsageStepDelta>()
  for (const [model, usage] of Object.entries(opts.modelUsageBaseline ?? {})) {
    usageSnapshotByModel.set(model, modelUsageInfoToDelta(usage))
  }

  let turnMessageId = getCurrentMessageId()
  let turnActive = false
  let resultSeen = false
  let failedResultMessageId: string | undefined
  /** Queued sends still pending per the last result (SDK `queued_turn_count`). */
  let pendingQueuedTurns = 0
  let turnUserEchoSeen = false
  const timestampAppliedIds = new Set<string>()
  const reportedPluginErrors = new Set<string>()
  // Only init names the terminal-bound commands; later command lists are tagged with them.
  let terminalSlashCommands: string[] | undefined

  const activeBackgroundTasks = opts.activeBackgroundTasks ?? new Map<string, BackgroundTaskInfo>()

  const resolveSdkTimestamp = (raw: unknown): string | undefined => {
    const ts = (raw as { timestamp?: unknown } | null | undefined)?.timestamp
    return typeof ts === 'string' && ts.length > 0 ? ts : undefined
  }

  const seedMessageTimestamp = (targetMessageId: string, raw: unknown): void => {
    if (!targetMessageId || timestampAppliedIds.has(targetMessageId)) return
    const timestamp = resolveSdkTimestamp(raw)
    if (!timestamp) return
    timestampAppliedIds.add(targetMessageId)
    emit({ type: 'message_timestamp', messageId: targetMessageId, timestamp })
  }

  const resolveCreatedAt = (raw: unknown): string =>
    resolveSdkTimestamp(raw) ?? new Date().toISOString()
  const maybeEmitDeferredIdle = () => {
    if (resultSeen && pendingQueuedTurns === 0 && activeBackgroundTasks.size === 0 && turnMessageId === getCurrentMessageId()) {
      emit({ type: 'status_change', status: 'idle' })
    }
  }

  log.debug('[iterateMessages] starting iteration loop')
  try {
    for await (const sdkMsg of q) {
      const advisorUpdates = advisorRuns.observe(sdkMsg)
      const msg = normalizeAdvisorFrame(sdkMsg)
      let messageId = turnMessageId
      const emitAdvisorUpdates = (updates: AdvisorRunUpdate[]) => {
        for (const update of updates) if (update.dropped) unresolvedToolUses.delete(update.toolUseId)
        for (const event of advisorUpdateEvents(updates, messageId)) emit(event)
      }

      // Storage and hook notices belong to the process, even after Stop/result.
      const notice = msg.type === 'system' ? mapClaudeSystemNotice(msg as Record<string, unknown>) : null
      if (notice) { emit(notice); continue }
      if (opts.isClosing?.()) continue

      if (getInterrupted() && msg.type !== 'result') {
        // Mod pushes belong to the process, not the interrupted turn.
        if (msg.type === 'system') opts.modSurface?.handleSystem(msg as Record<string, unknown>)
        trace('agent.sdk', `${msg.type}_ignored_after_interrupt`, msg, messageId)
        continue
      }

      // Follow a live id the backend moved (a steer split) without treating
      // that as a new turn. Echo and result gates reset only after the turn ends.
      const latestId = getCurrentMessageId()
      if (latestId && latestId !== turnMessageId) {
        const turnEnded = !turnActive
        turnMessageId = latestId
        messageId = turnMessageId
        if (turnEnded) {
          resultSeen = false
          turnUserEchoSeen = false
        }
      }

      // `command_lifecycle` is absent from sdk.d.ts — an undeclared wire message
      // reporting queued → started → completed|cancelled for a local slash command.
      // It carries no command name, but during a long /code-review it is the only
      // traffic at all, so it is what keeps the UI from looking hung.
      const undeclared = msg as { type: string; state?: unknown; value?: unknown }
      if (undeclared.type === 'command_lifecycle') {
        const state = undeclared.state
        if (state === 'started' || state === 'completed' || state === 'cancelled' || state === 'refused') {
          emit({ type: 'slash_command_lifecycle', state })
        }
        continue
      }

      // Also undeclared: the `/goal` Stop hook pushes its verdict here after
      // every turn — a value while the condition is still unmet, null once it is
      // met or the user cleared it. `sdk.mjs` enqueues it onto the query stream
      // even though `SDKMessage` does not name it.
      if (undeclared.type === 'active_goal') {
        const goal = sessionGoalFromClaudeActive(undeclared.value)
        log.info('[goal] active_goal objective=%s reason=%s', goal?.objective ?? '(cleared)', goal?.lastReason ?? '-')
        emit({ type: 'session_goal', goal })
        continue
      }

      if ((msg.type === 'assistant' || msg.type === 'stream_event')) {
        const parent = msg.parent_tool_use_id ?? null
        if (!parent) {
          // `resultSeen`: a queued/host message re-opened the stream after the
          // previous turn settled. `!turnMessageId`: this loop has no turn at all
          // — a fresh runtime whose first traffic is a wake (mailbox / download
          // settle) that bypasses `send()` and so never minted one.
          if (resultSeen || !turnMessageId) {
            const queuedMessageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
            turnMessageId = queuedMessageId
            onQueuedTurnStart?.(queuedMessageId)
            if (bridge.consumedTags.length > 0) bridge.drainConsumedTag()
            const createdAt = resolveCreatedAt(msg)
            emit({ type: 'message_start', message: {
              id: queuedMessageId,
              role: 'assistant',
              status: 'streaming',
              content: [],
              createdAt,
              providerId: 'claude',
            } })
            if (resolveSdkTimestamp(msg)) timestampAppliedIds.add(queuedMessageId)
            emit({ type: 'status_change', status: 'streaming' })
            resultSeen = false
            turnActive = true
          }
          const latestId = getCurrentMessageId()
          if (!turnActive || latestId !== turnMessageId) {
            turnMessageId = latestId
            turnActive = true
          }
          messageId = turnMessageId
        }
      }

      trace('agent.sdk', msg.type, msg, messageId)

      // User messages carry tool results and slash command output
      if (msg.type === 'user') {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- user and replay frames are read field by field below, including message content blocks this loop does not narrow
        const userMsg = msg as any
        const parentToolUseId = userMsg.parent_tool_use_id ?? null
        const isSynthetic = userMsg.isSynthetic === true ? true : undefined
        const isReplay = userMsg.isReplay === true ? true : undefined
        const msgContent = userMsg.message?.content

        // A steer SuperOne already split discarded its tag. This remains the
        // fallback for a queued turn whose tag is still here: the second
        // top-level string replay, after the opening prompt echo.
        if (!parentToolUseId && typeof msgContent === 'string') {
          if (!turnUserEchoSeen) {
            turnUserEchoSeen = true
          } else if (bridge.consumedTags.length > 0) {
            emit({ type: 'message_complete', messageId: turnMessageId, metadata: {} })
            bridge.drainConsumedTag()
            const queuedMessageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
            turnMessageId = queuedMessageId
            messageId = queuedMessageId
            onQueuedTurnStart?.(queuedMessageId)
            const createdAt = resolveCreatedAt(userMsg)
            emit({ type: 'message_start', message: {
              id: queuedMessageId,
              role: 'assistant',
              status: 'streaming',
              content: [],
              createdAt,
              providerId: 'claude',
            } })
            if (resolveSdkTimestamp(userMsg)) timestampAppliedIds.add(queuedMessageId)
            emit({ type: 'status_change', status: 'streaming' })
            turnActive = true
          }
        }

        // Extract tool_result blocks from array content
        if (Array.isArray(msgContent)) {
          if (!parentToolUseId) retractions.recordToolResultFrame(userMsg.uuid, messageId, msgContent)
          let hasToolResult = false
          const rewritten = rewrittenToolResultIds(userMsg)
          for (const block of msgContent) {
            if (block.type === 'tool_result' && block.tool_use_id) {
              hasToolResult = true
              unresolvedToolUses.delete(block.tool_use_id)
              const toolName = toolIdToName.get(block.tool_use_id)
              const text = extractToolResultText(block.content)
              const isBash = toolName === 'Bash'
              const outputPath = isBash ? extractBashOutputPath(text) : undefined
              const isTimedOut = isBash ? extractBashKilled(userMsg.tool_use_result) : undefined
              const bashEditDiff = isBash ? extractBashEditDiff(userMsg.tool_use_result) : undefined
              const taskCreateTodo = extractTaskCreateTodo(toolName, userMsg.tool_use_result, text)
              const resultTitle = artifactResultTitle(toolName, userMsg.tool_use_result)
              const resourceLinks = toolResultResourceLinks(userMsg.tool_use_result)
              // Bash: CLI sets is_error for non-zero exits too; only <tool_use_error>
              // marks a true tool-layer failure (validation, blocked, cancelled, …).
              const isError = isToolLayerError(toolName, block.is_error === true, text)
              const app = toolApps?.toolResult(block.tool_use_id, userMsg.tool_use_result, block.is_error === true, block.content)
              emit({
                type: 'content_delta',
                messageId,
                delta: {
                  type: 'tool_result',
                  toolUseId: block.tool_use_id,
                  summary: text || '',
                  ...(outputPath ? { outputPath } : {}),
                  ...(isTimedOut ? { isTimedOut } : {}),
                  ...(bashEditDiff ? { bashEditDiff } : {}),
                  ...(isError ? { isError: true } : {}),
                  ...(taskCreateTodo ?? {}),
                  ...(resultTitle ? { resultTitle } : {}),
                  ...(resourceLinks ? { resourceLinks } : {}),
                  ...(rewritten.has(block.tool_use_id) ? { rewrittenByPlugin: true } : {}),
                  parentToolUseId,
                  ...(app ? { app } : {}),
                },
                isSynthetic,
                isReplay,
              })
              // A subagent's worktree is its own; a replayed result is history.
              const cwdChange = !parentToolUseId && !isReplay && !isError
                ? worktreeCwdChange(toolName, userMsg.tool_use_result)
                : null
              if (cwdChange) {
                logWorktreeWrite('claude-query.working_directory_changed', {
                  projectPath: null,
                  sessionId: opts.superoneSessionId,
                  before: null,
                  after: cwdChange.cwd,
                  unsent: false,
                })
                emit({ type: 'working_directory_changed', ...cwdChange })
              }
            }
          }
          if (hasToolResult && !parentToolUseId) onStepBoundary?.()
        }

        const raw = typeof msgContent === 'string' ? msgContent : ''
        if (!isReplay && raw) {
          const cmdMatch = raw.match(/<command-name>\/?([^<\s]+)<\/command-name>/)
          if (cmdMatch?.[1]) pendingSlashCommand = cmdMatch[1]
        }
        if (!isReplay && raw.includes('<local-command-stdout>')) {
          const text = raw
            .replace(/<local-command-stdout>\n?/g, '')
            .replace(/<\/local-command-stdout>\n?/g, '')
            .trim()
          if (text) {
            emitSlashCommandOutput(text, pendingSlashCommand)
          }
        }

        // SDK file-history snapshots are keyed by replay UUIDs, not new message UUIDs.
        // Use getCurrentMessageId() because user echo may arrive before sendMessage updates messageId.
        const uuid = userMsg.uuid as string | undefined
        log.info('[checkpoint] user msg: uuid=%s parent=%s isReplay=%s isSynthetic=%s', uuid ?? 'none', userMsg.parent_tool_use_id ?? 'none', userMsg.isReplay ?? false, userMsg.isSynthetic ?? false)
        if (uuid && !userMsg.parent_tool_use_id) {
          if (userMsg.isReplay) {
            lastReplayCheckpointId = uuid
          } else {
            const checkpointId = lastReplayCheckpointId || uuid
            const latestMessageId = getCurrentMessageId() || messageId
            log.info('[checkpoint] captured: checkpointId=%s resumePointId=%s messageId=%s', checkpointId, lastTopLevelAssistantUuid, latestMessageId)
            emit({ type: 'checkpoint_captured', messageId: latestMessageId, checkpointId, resumePointId: lastTopLevelAssistantUuid })
          }
        }
      }

      switch (msg.type) {
        case 'system': {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the system frame is read per subtype below, including subtypes sdk.d.ts does not declare
          const sys = msg as any
          log.debug(`[iterateMessages] system message subtype=${sys.subtype} session_id=${sys.session_id ?? '(none)'}`)
          if (sys.subtype === 'init') {
            const mcpNames = (sys.mcp_servers ?? []).map((s: { name: string; status: string }) => `${s.name}(${s.status})`).join(', ')
            const widgetTools = (sys.tools ?? []).filter((t: string) => t.startsWith('mcp__widget'))
            log.info(`[iterateMessages] init mcp_servers=[${mcpNames}] widget_tools=[${widgetTools}]`)
            if (sys.session_id) onSessionId?.(sys.session_id)
            log.info('[session_init] outputStyle=%s availableOutputStyles=%j', sys.output_style, sys.available_output_styles)
            terminalSlashCommands = readTerminalSlashCommands(sys.terminal_slash_commands)
            sysInitSlashCommands = new Set(Array.isArray(sys.slash_commands) ? sys.slash_commands : [])
            emit({
              type: 'session_init',
              session: {
                sessionId: sys.session_id ?? '',
                model: sys.model ?? '',
                tools: sys.tools ?? [],
                mcpServers: sys.mcp_servers ?? [],
                permissionMode: sys.permissionMode ?? 'default',
                slashCommands: sys.slash_commands ?? [],
                ...(terminalSlashCommands ? { terminalSlashCommands } : {}),
                skills: sys.skills ?? [],
                claudeCodeVersion: sys.claude_code_version ?? '',
                cwd: sys.cwd ?? '',
                agents: sys.agents,
                apiKeySource: sys.apiKeySource,
                betas: sys.betas,
                outputStyle: sys.output_style,
                availableOutputStyles: sys.available_output_styles,
                plugins: sys.plugins,
                ...(sys.effort !== undefined ? { appliedEffort: sys.effort } : {}),
                fastModeState: sys.fast_mode_state,
                fastModeDisabledReason: sys.fast_mode_disabled_reason,
              },
            })
            for (const notice of mapPluginErrors(sys.plugin_errors, reportedPluginErrors)) emit(notice)
          } else if (sys.subtype === 'commands_changed' && Array.isArray(sys.commands)) {
            emit({ type: 'session_commands', commands: sdkSlashCommands(sys.commands, terminalSlashCommands) })
          } else if (opts.modSurface?.handleSystem(sys)) {
            // A mod push (panes, invalidation, scroll, focus), emitted by the surface.
          } else if (sys.subtype === 'ui_log' || sys.subtype === 'ui_toast' || sys.subtype === 'ui_status') {
            const notice = mapPluginUiMessage(sys)
            if (notice) emit(notice)
          } else if (sys.subtype === 'hook_started') {
            emit({
              type: 'hook_started',
              hook: {
                hookId: sys.hook_id ?? '',
                hookName: sys.hook_name ?? '',
                hookEvent: sys.hook_event ?? '',
              },
            })
          } else if (sys.subtype === 'hook_response') {
            emit({
              type: 'hook_complete',
              hook: {
                hookId: sys.hook_id ?? '',
                hookName: sys.hook_name ?? '',
                hookEvent: sys.hook_event ?? '',
                output: sys.output ?? '',
                stdout: sys.stdout,
                stderr: sys.stderr,
                exitCode: sys.exit_code,
                outcome: sys.outcome ?? 'success',
              },
            })
          } else if (sys.subtype === 'compact_boundary') {
            emit({
              type: 'compact_boundary',
              trigger: sys.compact_metadata?.trigger ?? 'auto',
              preTokens: sys.compact_metadata?.pre_tokens ?? 0,
              postTokens: sys.compact_metadata?.post_tokens,
              durationMs: sys.compact_metadata?.duration_ms,
            })
          } else if (sys.subtype === 'status') {
            emit({
              type: 'status_indicator',
              indicator: sys.status === 'compacting' ? 'compacting' : null,
              permissionMode: sys.permissionMode,
              compactResult: sys.compact_result,
              compactError: sys.compact_error,
            })
          } else if (sys.subtype === 'session_state_changed') {
            const state = sys.state as 'idle' | 'running' | 'requires_action' | undefined
            if (state === 'idle') {
              emit({ type: 'status_change', status: 'idle' })
            } else if (state === 'running' || state === 'requires_action') {
              emit({ type: 'status_change', status: 'streaming' })
            }
          } else if (sys.subtype === 'task_started') {
            // `ambient` marks housekeeping the CLI does not surface as user work
            // (every skip_transcript task, plus auto-started live-update watchers).
            // Counting one here would hold the turn in `background` forever: nothing
            // retires it, so `maybeEmitDeferredIdle` could never fire.
            if (sys.task_id && sys.ambient !== true) activeBackgroundTasks.set(sys.task_id, { toolUseId: sys.tool_use_id, description: sys.description ?? '' })
            emit({
              type: 'task_started',
              taskId: sys.task_id ?? '',
              toolUseId: sys.tool_use_id,
              description: sys.description ?? '',
              taskType: sys.task_type,
              skipTranscript: sys.skip_transcript === true,
              ...(typeof sys.is_backgrounded === 'boolean' ? { isBackgrounded: sys.is_backgrounded } : {}),
              ...(typeof sys.spawn_depth === 'number' ? { spawnDepth: sys.spawn_depth } : {}),
            })
          } else if (sys.subtype === 'task_updated') {
            // A foreground task moved to the background (Ctrl+B, or the model's own
            // backgrounding) is registered anew: its tool_result is now only a receipt.
            const moved = sys.patch?.is_backgrounded === true && sys.task_id ? activeBackgroundTasks.get(sys.task_id) : undefined
            if (moved?.toolUseId) {
              emit({ type: 'task_started', taskId: sys.task_id, toolUseId: moved.toolUseId, description: moved.description, isBackgrounded: true })
            }
            const patchStatus = sys.patch?.status as string | undefined
            if (sys.task_id && (patchStatus === 'completed' || patchStatus === 'failed' || patchStatus === 'killed')) {
              activeBackgroundTasks.delete(sys.task_id)
              if ((patchStatus === 'failed' || patchStatus === 'killed') && sys.tool_use_id) {
                emit({
                  type: 'task_notification',
                  taskId: sys.task_id,
                  toolUseId: sys.tool_use_id,
                  taskStatus: patchStatus === 'failed' ? 'failed' : 'stopped',
                  outputFile: sys.patch?.output_file ?? '',
                  summary: sys.patch?.summary,
                })
              }
              maybeEmitDeferredIdle()
            }
          } else if (sys.subtype === 'task_progress') {
            emit({
              type: 'task_progress',
              taskId: sys.task_id ?? '',
              toolUseId: sys.tool_use_id,
              description: sys.description ?? '',
              lastToolName: sys.last_tool_name,
              summary: sys.summary,
              usage: {
                totalTokens: sys.usage?.total_tokens ?? 0,
                toolUses: sys.usage?.tool_uses ?? 0,
                durationMs: sys.usage?.duration_ms ?? 0,
              },
            })
          } else if (sys.subtype === 'task_notification') {
            if (sys.task_id) activeBackgroundTasks.delete(sys.task_id)
            const resourceLinks = mcpResourceLinks(sys.resource_links)
            emit({
              type: 'task_notification',
              taskId: sys.task_id ?? '',
              toolUseId: sys.tool_use_id,
              taskStatus: sys.status ?? 'completed',
              outputFile: sys.output_file ?? '',
              summary: sys.summary,
              ...(resourceLinks ? { resourceLinks } : {}),
              usage: sys.usage ? {
                totalTokens: sys.usage.total_tokens ?? 0,
                toolUses: sys.usage.tool_uses ?? 0,
                durationMs: sys.usage.duration_ms ?? 0,
              } : undefined,
            })
            maybeEmitDeferredIdle()
          } else if (sys.subtype === 'background_tasks_changed') {
            activeBackgroundTasks.clear()
            for (const t of (sys.tasks ?? []) as Array<{ task_id?: string; description?: string; ambient?: boolean }>) {
              if (t?.task_id && t.ambient !== true) activeBackgroundTasks.set(t.task_id, { description: t.description ?? '' })
            }
            maybeEmitDeferredIdle()
          } else if (sys.subtype === 'hook_progress') {
            emit({
              type: 'hook_progress',
              hook: {
                hookId: sys.hook_id ?? '',
                hookName: sys.hook_name ?? '',
                hookEvent: sys.hook_event ?? '',
                stdout: sys.stdout,
                stderr: sys.stderr,
                output: sys.output,
              },
            })
          } else if (sys.subtype === 'files_persisted') {
            emit({
              type: 'files_persisted',
              files: (sys.files ?? []).map((f: { filename: string; file_id: string }) => ({ filename: f.filename, fileId: f.file_id })),
              failed: (sys.failed ?? []).map((f: { filename: string; error: string }) => ({ filename: f.filename, error: f.error })),
              processedAt: sys.processed_at ?? '',
            })
          } else if (sys.subtype === 'elicitation_complete') {
            emit({
              type: 'elicitation_complete',
              mcpServerName: sys.mcp_server_name ?? '',
              elicitationId: sys.elicitation_id ?? '',
            })
          } else if (sys.subtype === 'api_retry') {
            retryDelaysMs.push(sys.retry_delay_ms ?? 0)
            retryMaxRetries = sys.max_retries ?? 3
            if (sys.error) lastAssistantTypedError = String(sys.error)
            emit({
              type: 'api_retry',
              attempt: sys.attempt ?? 1,
              maxRetries: sys.max_retries ?? 3,
              delayMs: sys.retry_delay_ms ?? 0,
            })
          } else if (MODEL_FALLBACK_SUBTYPES.has(sys.subtype)) {
            for (const mapped of mapModelFallbackWire(sys, retractions.resolve)) emit(mapped)
          } else if (sys.subtype === 'local_command_output') {
            const text = typeof sys.content === 'string' ? sys.content : ''
            if (text) {
              emitSlashCommandOutput(text, pendingSlashCommand)
            }
          }
          break
        }

        case 'auth_status': {
          const auth = msg
          emit({
            type: 'auth_status',
            isAuthenticating: auth.isAuthenticating ?? false,
            output: auth.output ?? [],
            error: auth.error,
          })
          break
        }

        case 'assistant': {
          const assistantParent = msg.parent_tool_use_id ?? null
          // Capture per-API-call usage for context window tracking
          if (msg.message?.usage) lastAssistantUsage = msg.message.usage

          const assistantError = msg.error
          if (assistantError) {
            lastAssistantTypedError = String(assistantError)
          }
          // `requestId` is a camelCase fallback that sdk.d.ts does not declare.
          const assistantRequestId = msg.request_id ?? (msg as { type: 'assistant'; requestId?: string }).requestId
          if (assistantRequestId) lastAssistantRequestId = String(assistantRequestId)
          if (msg.message?.model) lastAssistantModel = msg.message.model
          // The frame is the API attempt's authoritative block list; whatever it
          // names is no longer a dead-stream candidate.
          deadStreams.confirm(assistantParent, msg.message?.content)

          if (!assistantParent) {
            lastTopLevelAssistantUuid = msg.uuid ?? ''
            // The replacement frame after a refusal names what it supersedes;
            // evict on arrival, before its own deltas land behind the partial.
            for (const retracted of retractions.resolve(msg.supersedes)) emit(retracted)
            retractions.recordAssistantFrame(lastTopLevelAssistantUuid, messageId, msg.message?.content)
            rememberUserMessageAnchor(msg, messageId)
            seedMessageTimestamp(messageId, msg)
          }

          // Track top-level message usage (latest step snapshot, deduped by SDK message ID)
          if (!assistantParent && msg.message?.usage) {
            // Reset accumulators when a new front-end message starts
            if (messageId !== lastTrackedMessageId) {
              lastTrackedMessageId = messageId
              processedStepIds.clear()
              messageInputTokens = 0
              messageOutputTokens = 0
            }
            const stepId = msg.message?.id ?? ''
            const u = msg.message.usage
            const stepInput = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
            const isDupe = stepId && processedStepIds.has(stepId)
            if (!isDupe) {
              if (stepId) processedStepIds.add(stepId)
              messageInputTokens += stepInput
              // output_tokens from assistant messages are incomplete (partial emit);
              // accurate output comes from message_delta stream events below.
            }
            emit({
              type: 'message_usage',
              messageId,
              inputTokens: messageInputTokens,
              outputTokens: messageOutputTokens,
            })
          }

          // Track subagent token usage (latest step snapshot, deduped by SDK message ID)
          if (assistantParent && msg.message?.usage) {
            if (!subagentTracking.has(assistantParent)) {
              subagentTracking.set(assistantParent, { stepIds: new Set(), input: 0, output: 0 })
            }
            const tracker = subagentTracking.get(assistantParent)!
            const stepId = msg.message?.id ?? ''
            const u = msg.message.usage
            const stepInput = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
            const isDupe = stepId && tracker.stepIds.has(stepId)
            if (!isDupe) {
              if (stepId) tracker.stepIds.add(stepId)
              tracker.input += stepInput
            }
            emit({
              type: 'subagent_usage',
              messageId,
              parentToolUseId: assistantParent,
              inputTokens: tracker.input,
              outputTokens: tracker.output,
            })
          }

          const isSyntheticMsg = msg.message?.model === '<synthetic>'
          if (isSyntheticMsg && !assistantError && Array.isArray(msg.message?.content)) {
            const text = msg.message.content
              .map((b) => (b.type === 'text' ? b.text ?? '' : ''))
              .join('')
              .trim()
            if (text) {
              pendingSlashOutput = pendingSlashOutput ? `${pendingSlashOutput}\n${text}` : text
            }
            // Undeclared in the SDK types: the local command this stdout belongs to.
            const run = (msg as { local_command_run?: { command?: unknown } }).local_command_run
            if (typeof run?.command === 'string') pendingSlashCommand = run.command
          }

          const content = msg.message?.content
          if (Array.isArray(content)) {
            for (const block of content) {
              // Only the advisor's result rides in an assistant frame (`normalizeAdvisorFrame`).
              // eslint-disable-next-line @typescript-eslint/no-explicit-any -- normalizeAdvisorFrame injects a tool_result block the assistant content type does not include
              const advisorResult = block as any
              if (advisorResult.type === 'tool_result' && advisorResult.tool_use_id) {
                unresolvedToolUses.delete(advisorResult.tool_use_id)
                const text = extractToolResultText(advisorResult.content)
                emit({
                  type: 'content_delta',
                  messageId,
                  delta: {
                    type: 'tool_result',
                    toolUseId: advisorResult.tool_use_id,
                    summary: text || '',
                    ...(advisorResult.is_error === true ? { isError: true } : {}),
                    parentToolUseId: assistantParent,
                  },
                })
              } else if (block.type === 'text' && assistantParent && typeof block.text === 'string' && block.text) {
                emit({
                  type: 'content_delta',
                  messageId,
                  delta: { type: 'text', text: block.text, parentToolUseId: assistantParent },
                })
              } else if (block.type === 'thinking' && assistantParent && typeof block.thinking === 'string' && block.thinking) {
                const now = Date.now()
                emit({
                  type: 'content_delta',
                  messageId,
                  delta: { type: 'thinking', thinking: block.thinking, parentToolUseId: assistantParent, startedAt: now, endedAt: now },
                })
              } else if (block.type === 'tool_use') {
                toolIdToName.set(block.id ?? '', block.name ?? 'unknown')
                unresolvedToolUses.set(block.id ?? '', { messageId, parentToolUseId: assistantParent })

                if (block.name === 'Bash') {
                  const inp = typeof block.input === 'string' ? block.input : JSON.stringify(block.input ?? {})
                  log.debug(`[bash-debug] assistant tool_use input=${inp.slice(0, 200)} typeof_input=${typeof block.input}`)
                }

                // Track Write/Edit to plan files (catches auto-allowed calls that skip canUseTool)
                if (trackPlanFile && (block.name === 'Write' || block.name === 'Edit')) {
                  const inp = typeof block.input === 'object' && block.input !== null ? block.input : {}
                  const filePath = (inp as Record<string, unknown>).file_path
                  if (typeof filePath === 'string') trackPlanFile(filePath)
                }

                const app = toolApps?.toolUse(block.id ?? '', block.name ?? 'unknown', block.input)
                emit({
                  type: 'content_delta',
                  messageId,
                  delta: {
                    type: 'tool_use',
                    toolName: block.name ?? 'unknown',
                    toolUseId: block.id ?? '',
                    input: typeof block.input === 'string'
                      ? block.input
                      : JSON.stringify(block.input ?? {}),
                    parentToolUseId: assistantParent,
                    ...(app ? { app } : {}),
                  },
                })
              }
            }
          }
          emitAdvisorUpdates(advisorUpdates)

          break
        }

        case 'stream_event': {
          emitAdvisorUpdates(advisorUpdates)
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- stream events are read by their type tags below without narrowing the SDK event union
          const streamMsg = msg as any
          const event = streamMsg.event
          if (!event) break
          const streamParent = streamMsg.parent_tool_use_id ?? null
          if (!streamParent) rememberUserMessageAnchor(streamMsg, messageId)

          if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
            // Track index → toolUseId for input_json_delta correlation
            activeToolBlocks.set(event.index, event.content_block.id ?? '')
            toolIdToName.set(event.content_block.id ?? '', event.content_block.name ?? 'unknown')
            unresolvedToolUses.set(event.content_block.id ?? '', { messageId, parentToolUseId: streamParent })
            deadStreams.announceToolUse(streamParent, messageId, event.content_block.id ?? '')
            emit({
              type: 'content_delta',
              messageId,
              delta: {
                type: 'tool_use',
                toolName: event.content_block.name ?? 'unknown',
                toolUseId: event.content_block.id ?? '',
                input: '',
                status: 'streaming',
                parentToolUseId: streamParent,
              },
            })
          } else if (event.type === 'content_block_start' && event.content_block?.type === 'thinking') {
            const now = Date.now()
            emit({
              type: 'content_delta',
              messageId,
              delta: { type: 'thinking', thinking: '', parentToolUseId: streamParent, startedAt: now, endedAt: now },
            })
          } else if (event.type === 'content_block_delta') {
            if (event.delta?.type === 'text_delta' && event.delta.text) {
              deadStreams.announceText(streamParent, messageId, event.delta.text)
              emit({
                type: 'content_delta',
                messageId,
                delta: { type: 'text', text: event.delta.text, parentToolUseId: streamParent },
              })
            } else if (event.delta?.type === 'thinking_delta' && typeof event.delta.thinking === 'string') {
              deadStreams.announceThinking(streamParent, messageId, event.delta.thinking)
              emit({
                type: 'content_delta',
                messageId,
                delta: { type: 'thinking', thinking: event.delta.thinking, parentToolUseId: streamParent, endedAt: Date.now() },
              })
            } else if (event.delta?.type === 'input_json_delta' && event.delta.partial_json) {
              const toolUseId = activeToolBlocks.get(event.index) ?? ''
              const toolName = toolIdToName.get(toolUseId) ?? ''
              trace('widget.main', 'input_json_delta', { toolUseId, toolName, partialLen: event.delta.partial_json.length }, messageId)
              emit({
                type: 'tool_input_delta',
                messageId,
                toolUseId,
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
            emit({
              type: 'stream_message_start',
              messageId,
              apiMessageId: event.message?.id ?? '',
              model: event.message?.model ?? '',
              parentToolUseId: streamParent,
            })
          } else if (event.type === 'message_stop') {
            emit({
              type: 'stream_message_stop',
              messageId,
              parentToolUseId: streamParent,
            })
          } else if (event.type === 'message_delta') {
            if (event.usage?.output_tokens) {
              const finalOutput = event.usage.output_tokens as number
              if (!streamParent) {
                messageOutputTokens += finalOutput
                emit({
                  type: 'message_usage',
                  messageId,
                  inputTokens: messageInputTokens,
                  outputTokens: messageOutputTokens,
                })
              } else if (subagentTracking.has(streamParent)) {
                const tracker = subagentTracking.get(streamParent)!
                tracker.output += finalOutput
                emit({
                  type: 'subagent_usage',
                  messageId,
                  parentToolUseId: streamParent,
                  inputTokens: tracker.input,
                  outputTokens: tracker.output,
                })
              }
            }
          }
          break
        }

        case 'tool_progress': {
          const tp = msg
          const retry = tp.subagent_retry
          emit({
            type: 'tool_progress',
            messageId,
            toolUseId: tp.tool_use_id ?? '',
            toolName: tp.tool_name ?? '',
            elapsedSeconds: tp.elapsed_time_seconds ?? 0,
            parentToolUseId: tp.parent_tool_use_id ?? null,
            taskId: tp.task_id,
            subagentType: tp.subagent_type,
            ...(tp.heartbeat === true ? { heartbeat: true } : {}),
            subagentRetry: retry
              ? {
                  agentId: retry.agent_id ?? '',
                  attempt: retry.attempt ?? 0,
                  maxRetries: retry.max_retries ?? 0,
                  retryDelayMs: retry.retry_delay_ms ?? 0,
                  errorStatus: retry.error_status ?? null,
                  errorCategory: retry.error_category ?? '',
                }
              : undefined,
          })
          break
        }

        case 'tool_use_summary': {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- reads tool_use_summary fields sdk.d.ts does not declare (tool_use_id, tool_use_result, is_error)
          const raw = msg as any
          const summaryText = raw.summary as string | undefined
          if (summaryText) {
            const toolUseId = raw.preceding_tool_use_ids?.[0] ?? raw.tool_use_id ?? ''
            unresolvedToolUses.delete(toolUseId)
            const toolName = toolIdToName.get(toolUseId)
            const isBash = toolName === 'Bash'
            const outputPath = isBash ? extractBashOutputPath(summaryText) : undefined
            const isTimedOut = isBash ? extractBashKilled(raw.tool_use_result) : undefined
            const bashEditDiff = isBash ? extractBashEditDiff(raw.tool_use_result) : undefined
            const taskCreateTodo = extractTaskCreateTodo(toolName, raw.tool_use_result, summaryText)
            const resultTitle = artifactResultTitle(toolName, raw.tool_use_result)
            const resourceLinks = toolResultResourceLinks(raw.tool_use_result)
            const isError = isToolLayerError(toolName, raw.is_error === true, summaryText)
            const app = toolApps?.toolResult(toolUseId, raw.tool_use_result, raw.is_error === true)
            emit({
              type: 'content_delta',
              messageId,
              delta: { type: 'tool_result', toolUseId, summary: summaryText, ...(outputPath ? { outputPath } : {}), ...(isTimedOut ? { isTimedOut } : {}), ...(bashEditDiff ? { bashEditDiff } : {}), ...(isError ? { isError: true } : {}), ...(taskCreateTodo ?? {}), ...(resultTitle ? { resultTitle } : {}), ...(resourceLinks ? { resourceLinks } : {}), parentToolUseId: raw.parent_tool_use_id ?? null, ...(app ? { app } : {}) },
            })
          }
          break
        }

        case 'result': {
          failedResultMessageId = undefined
          if (lastReplayCheckpointId) {
            const latestMid = getCurrentMessageId() || messageId
            log.info('[checkpoint] captured (flush at result): checkpointId=%s resumePointId=%s messageId=%s', lastReplayCheckpointId, lastTopLevelAssistantUuid, latestMid)
            emit({ type: 'checkpoint_captured', messageId: latestMid, checkpointId: lastReplayCheckpointId, resumePointId: lastTopLevelAssistantUuid })
            lastReplayCheckpointId = ''
          }
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the result frame is passed to helpers that take an untyped record
          const result = msg as any
          log.debug(`[iterateMessages] result subtype=${result.subtype} session_id=${result.session_id ?? '(none)'}`)
          const metadata = buildClaudeResultMetadata(result, getCurrentStartTime(), timing.pausedMs, lastAssistantUsage)
          if (lastTopLevelAssistantUuid) metadata.forkAnchorId = lastTopLevelAssistantUuid

          try {
            if (metadata.modelUsage && Object.keys(metadata.modelUsage).length > 0) {
              const deltas: Record<string, UsageStepDelta> = {}
              for (const [model, usage] of Object.entries(metadata.modelUsage)) {
                const curr = modelUsageInfoToDelta(usage)
                const prev = usageSnapshotByModel.get(model)
                const delta = prev ? subtractDelta(curr, prev) : curr
                usageSnapshotByModel.set(model, curr)
                deltas[model] = delta
              }
              recordClaudeStepDeltas(deltas, new Date())
            }
          } catch (err) {
            log.warn('[usage-stats] failed to record Claude usage: %s', err instanceof Error ? err.message : String(err))
          }

          // A steer (`priority: 'now'`) aborts whatever tool was in flight: the SDK
          // closes the round with no tool_result for it, so the row would shimmer
          // ("Taking snapshot…") until the whole turn ends. `permission_denials` is
          // the authoritative record of those calls — mint the result the wire owes
          // us so the row lands on a denied state instead of spinning.
          for (const denial of (result.permission_denials ?? []) as { tool_use_id?: string }[]) {
            const toolUseId = denial.tool_use_id
            const pending = toolUseId ? unresolvedToolUses.get(toolUseId) : undefined
            if (!toolUseId || !pending) continue
            unresolvedToolUses.delete(toolUseId)
            emit({
              type: 'content_delta',
              messageId: pending.messageId,
              delta: {
                type: 'tool_result',
                toolUseId,
                summary: '[denied] Tool call was interrupted before it ran',
                isError: true,
                parentToolUseId: pending.parentToolUseId,
              },
            })
          }

          // Ghosts of an attempt the SDK never retried (it gave up, or the dead
          // stream was the last step). An interrupt is the one case where a
          // half-streamed block is the truth of what the user stopped — keep it.
          const ghosts = deadStreams.flush()
          if (!getInterrupted()) for (const retracted of ghosts) emit(retracted)

          if (getInterrupted()) {
            emit({ type: 'message_interrupted', messageId, metadata })
            activeBackgroundTasks.clear()
          } else if (!isClaudeResultError(result, hasRejectedRateLimit)) {
            if (pendingSlashOutput) {
              emitSlashCommandOutput(pendingSlashOutput, pendingSlashCommand)
            }
            emit({ type: 'message_complete', messageId, metadata })
          } else {
            const failure = buildClaudeResultFailure(result, {
              typedCode: lastAssistantTypedError,
              model: lastAssistantModel,
              requestId: lastAssistantRequestId,
              retries: retryDelaysMs.length > 0
                ? { attempts: retryDelaysMs.length, delaysMs: [...retryDelaysMs], ...(retryMaxRetries === undefined ? {} : { max: retryMaxRetries }) }
                : undefined,
              rejectedRateLimit: hasRejectedRateLimit,
              resetsAt: lastRateLimitResetsAt,
            })
            metadata.errorInfo = failure.errorInfo
            failedResultMessageId = resolveUserMessageAnchor(result) ?? messageId
            if (isResumeDropsTurnRefusal(failure.errorInfo.raw)) {
              // Deterministic refusal: clear any truncating fork target and full-resume only.
              // Re-sending the same resumeSessionAt + resumeDropsTurn pair fails forever.
              log.warn(
                '[claude-query] resume-drops-turn refused session=%s — clear fork target, full resume, do not retry same args: %s',
                opts.superoneSessionId,
                failure.errorInfo.raw,
              )
            }
            if (result.terminal_reason === 'api_error') {
              log.error(
                '[claude-query] API error session=%s message=%s httpStatus=%s error=%s',
                opts.superoneSessionId,
                messageId,
                metadata.apiErrorStatus ?? 'unknown',
                failure.error,
              )
            }
            emit({
              type: 'message_error',
              messageId: resolveUserMessageAnchor(result) ?? messageId,
              error: failure.error,
              errorInfo: failure.errorInfo,
            })
          }
          lastAssistantTypedError = undefined
          lastAssistantRequestId = undefined
          retryDelaysMs.length = 0
          retryMaxRetries = undefined
          hasRejectedRateLimit = false
          lastRateLimitResetsAt = undefined
          pendingSlashOutput = ''
          pendingSlashCommand = undefined
          opts.modSurface?.resetTurnModActivity()

          resultSeen = true
          turnActive = false
          // A result produced while queued sends remain is not the end of the
          // conversation turn — another turn and another result still follow.
          // Settling to idle here would flash the composer open and drop the
          // Stop button between queued turns. An interrupt drains the queue, so
          // its result is always terminal.
          pendingQueuedTurns = getInterrupted() ? 0 : (metadata.queuedTurnCount ?? 0)
          onStepBoundary?.()
          if (messageId === getCurrentMessageId()) {
            emit({
              type: 'status_change',
              status: pendingQueuedTurns > 0
                ? 'streaming'
                : activeBackgroundTasks.size === 0 ? 'idle' : 'background',
            })
          }
          break
        }

        case 'prompt_suggestion': {
          const ps = msg
          if (ps.suggestion) {
            emit({ type: 'prompt_suggestion', suggestion: ps.suggestion })
          }
          break
        }

        case 'rate_limit_event': {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- rate-limit fields are forwarded as-is to the shared rate_limit event
          const rl = (msg as any).rate_limit_info
          if (rl) {
            hasRejectedRateLimit = rl.status === 'rejected'
            lastRateLimitResetsAt = hasRejectedRateLimit && typeof rl.resetsAt === 'number'
              ? rl.resetsAt
              : undefined
            emit({
              type: 'rate_limit',
              status: rl.status,
              resetsAt: rl.resetsAt,
              rateLimitType: rl.rateLimitType,
              utilization: rl.utilization,
              overageStatus: rl.overageStatus,
              overageResetsAt: rl.overageResetsAt,
              overageDisabledReason: rl.overageDisabledReason,
              isUsingOverage: rl.isUsingOverage,
              surpassedThreshold: rl.surpassedThreshold,
              errorCode: rl.errorCode,
              canUserPurchaseCredits: rl.canUserPurchaseCredits,
              hasChargeableSavedPaymentMethod: rl.hasChargeableSavedPaymentMethod,
            })
          }
          break
        }
      }

    }
    log.debug('[iterateMessages] loop ended normally')
  } catch (err) {
    if (opts.isClosing?.()) return
    const messageId = getCurrentMessageId()
    // SDK 0.3.318 throws again when a process exits nonzero after its error
    // result. The typed result already closed this turn; keep its diagnostics.
    if (resultSeen && !turnActive && pendingQueuedTurns === 0 && failedResultMessageId
      && (!messageId || messageId === failedResultMessageId)) return
    const interrupted = getInterrupted()
    log.debug(`[iterateMessages] catch — interrupted=${interrupted}, error=${err instanceof Error ? err.message : String(err)}`)
    if (interrupted) {
      emit({ type: 'message_interrupted', messageId, metadata: { durationMs: Date.now() - getCurrentStartTime() - timing.pausedMs } })
      emit({ type: 'status_change', status: 'idle' })
      return
    }
    const failure = buildClaudeThrownFailure(err, {
      typedCode: lastAssistantTypedError, model: lastAssistantModel, requestId: lastAssistantRequestId,
      retries: retryDelaysMs.length > 0
        ? { attempts: retryDelaysMs.length, delaysMs: [...retryDelaysMs], ...(retryMaxRetries === undefined ? {} : { max: retryMaxRetries }) }
        : undefined,
      resetsAt: lastRateLimitResetsAt,
    })
    emit({
      type: 'message_error',
      messageId,
      error: failure.error,
      errorInfo: failure.errorInfo,
    })
    emit({ type: 'status_change', status: 'error' })
  }
}

/** Extract readable text from a tool_result content field. */
function extractToolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .filter((b: { type?: unknown; text?: unknown }) => b.type === 'text' && b.text)
      .map((b: { text?: unknown }) => b.text)
      .join('\n')
  }
  return ''
}

function extractBashKilled(toolUseResult?: unknown): boolean | undefined {
  const tur = toolUseResult as { killed?: unknown } | null | undefined
  return tur?.killed === true ? true : undefined
}

/**
 * The CLI's per-command working-tree diff (`bashEditDiffEnabled`); `@internal`
 * in the SDK types, so it is read off the untyped result and validated.
 */
function extractBashEditDiff(toolUseResult?: unknown) {
  return parseBashEditDiff((toolUseResult as { bashEditDiff?: unknown } | null | undefined)?.bashEditDiff)
}

/**
 * Whether a tool_result should render as a tool-layer error in the UI.
 *
 * Bash is special: the CLI marks non-zero command exits with is_error=true and
 * content like "Exit code 1", but those are command results, not tool failures.
 * Production transcripts show <tool_use_error> only on tool-layer paths
 * (validation, blocked, cancelled parallel call, permission, …) and never on
 * plain "Exit code N" results — so for Bash we key solely off that marker.
 * Other tools keep the SDK is_error flag (plus the marker as a fallback).
 */
function isToolLayerError(toolName: string | undefined, sdkIsError: boolean, resultText: string): boolean {
  const hasToolUseErrorTag = resultText.includes('<tool_use_error>')
  if (toolName === 'Bash') return hasToolUseErrorTag
  return sdkIsError || hasToolUseErrorTag
}

/**
 * TaskCreate's real task id is SDK-assigned and only present in its result
 * (TaskCreateOutput = { task: { id, subject } }). Surface it on the tool_result
 * delta via the existing toolTodos channel so both the desktop store and the
 * mobile broadcaster key the todo by the same id a later TaskUpdate references.
 */
function extractTaskCreateTodo(
  toolName: string | undefined,
  toolUseResult: unknown,
  resultText: string,
): { todoToolName: string; toolTodos: Array<{ content: string; status: string; taskId?: string }> } | undefined {
  if (toolName !== 'TaskCreate') return undefined
  let task = (toolUseResult as { task?: { id?: unknown; subject?: unknown } } | null | undefined)?.task
  if (!task?.id && resultText) {
    try {
      const parsed = JSON.parse(resultText)
      if (parsed?.task?.id) task = parsed.task
    } catch { /* result is not structured JSON */ }
  }
  if (!task?.id) return undefined
  return {
    todoToolName: 'TaskCreate',
    toolTodos: [{ content: String(task.subject ?? ''), status: 'pending', taskId: String(task.id) }],
  }
}

const BASH_OUTPUT_PATH_RE = /Output is being written to:\s*(\S+\.output)/

function extractBashOutputPath(summaryText?: string): string | undefined {
  if (!summaryText) return undefined
  return summaryText.match(BASH_OUTPUT_PATH_RE)?.[1]
}
