/**
 * Long-lived Claude Agent SDK session (desktop MessageBridge parity).
 *
 * One `query({ prompt: bridge })` stays open; each user turn is `bridge.push()`.
 * Messages arriving while a turn is in-flight are queued with `priority: 'next'`
 * and flushed when the current result arrives — same as ClaudeBackend.
 * An explicit `next` steer is pushed immediately and closes the live assistant
 * when the SDK consumes it, the same cut desktop uses. `now` is not that path.
 */

import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { query as sdkQuery, type Options, type Query, type SDKMessage, type SDKUserMessage, type SessionCronSummary } from '@anthropic-ai/claude-agent-sdk'
import { resolveMappedClaudeModelId } from '@superone/shared/agent-types'
import type { AgentEvent, ChatMessageSource } from '@superone/shared/agent-types'
import type { SessionTurnEvent } from '@superone/shared/environment'
import { MessageBridge } from './message-bridge'
import { claudeMessageOrigin } from './claude-message-origin'
import { createClaudeAgentEventMapper } from './agent-event-mapper'
import { settledClaudePermissionMode } from './permission-mode'
import { applySdkMessage, createSdkMapState } from './map-sdk-message'
import { withMcpAppsHostEnv, type ClaudeToolApps } from './mcp-apps'
import { providerSettingsEnv } from './provider-settings-env'
import { resolveSdkClaudeBinary } from './resolve-sdk-binary'
import { SessionScheduleTracker, sessionCronsStopHook } from './session-crons'
import { applyRootPermissionGuard } from './root-permission-guard'
import { resolveAskUserQuestion } from './ask-user-question-bridge'
import { mapClaudeSystemNotice } from './system-notice'
import { shutdownClaudeQuery } from './query-shutdown'
import { asQuestionPreviewFormat } from '@superone/shared/ask-user-question'
import type {
  ClaudeElicitationHandler,
  ClaudePermissionHandler,
  ClaudePlanHandler,
  ClaudeQuestionHandler,
  ClaudeQueryFn,
  ClaudeSdkTurnResult,
} from './types'
import { CLAUDE_SYSTEM_PROMPT_APPEND, composeSuperoneSystemPrompt } from '@superone/shared/superone-system-prompt'
import { isStaticHostOwnedSuperoneToolQualified } from '@superone/shared/superone-host-owned-tools'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'

export interface ClaudeLiveTurnInput {
  /** User text or prebuilt multimodal content blocks. */
  content: string | Array<Record<string, unknown>>
  messageId?: string
  clientMessageId?: string
  /** When true (default if a turn is active), use SDK priority next. */
  priorityNext?: boolean
  /** Explicit mid-turn handoff; ordinary sends remain serialized. */
  priority?: 'now' | 'next'
  beforeInput?: () => void
  /** Transcript provenance; decides the SDK `origin` (see claudeMessageOrigin). */
  source?: ChatMessageSource
  onDelta?: (text: string) => void
  onEvent?: (event: SessionTurnEvent) => void
  onAgentEvent?: (event: AgentEvent) => void
  onPermission?: ClaudePermissionHandler
  onQuestion?: ClaudeQuestionHandler
  onPlan?: ClaudePlanHandler
  /** MCP elicitation bridge; absent means the turn declines elicitations. */
  onElicitation?: ClaudeElicitationHandler
  /**
   * Called when the prompt is pushed onto the SDK input stream (a queued turn:
   * when it leaves the queue). See `TurnRunner` `onInputAccepted`.
   */
  onInputAccepted?: () => void
  signal?: AbortSignal
}

export type ClaudeInteractionHandlers = Pick<ClaudeLiveTurnInput, 'onPermission' | 'onQuestion' | 'onPlan' | 'onElicitation'>

export interface ClaudeLiveSessionOptions {
  cwd: string
  /** Native identity learned from the SDK, before output or a turn result. */
  onSessionId?: (sessionId: string) => void
  /** Receives SDK turns started by background notifications between user turns. */
  onAmbientEvent?: (event: AgentEvent) => void
  /**
   * Answers prompts raised while no user turn is active (a self-woken turn,
   * a background subagent). Read per request; absent keeps them fail-closed.
   */
  ambientInteractions?: () => ClaudeInteractionHandlers | undefined
  binaryPath?: string | null
  /** Initial resume id (prior claude-session). */
  sessionId?: string | null
  /**
   * Truncating resume (`Options.resumeSessionAt`). When set, also pass
   * `resumeDropsTurn` (prompt UUID of the discarded turn).
   */
  resumeSessionAt?: string
  /**
   * With `resumeSessionAt`: UUID of the turn this truncating resume discards.
   * On refusal (`Resume rejected by --resume-drops-turn:`), clear fork target
   * and full-resume only — never retry the same args.
   */
  resumeDropsTurn?: string
  model?: string
  effort?: string
  /** Ultracode at open (SDK `settings.ultracode`); `setUltracode` switches a running process. */
  ultracode?: boolean
  claudeFastMode?: boolean
  permissionMode?: string
  /**
   * Effective uid of the harness process for the root permission guard.
   * Defaults to `process.getuid?.()`; callers that spawn as another user (or
   * tests) can state it explicitly.
   */
  uid?: number | null
  /**
   * SuperOne sandbox mode (`off` | `on` | `auto`).
   * Mapped to Agent SDK `sandbox` (enabled + autoAllowBashIfSandboxed).
   */
  sandboxMode?: string
  additionalDirectories?: string[]
  enabledSkills?: string[]
  /** SDK toolConfig.askUserQuestion.previewFormat — node-local, empty = SDK default. */
  askUserQuestionPreviewFormat?: string
  env?: NodeJS.ProcessEnv
  systemPromptAppend?: string
  options?: Partial<Options>
  queryFn?: ClaudeQueryFn
  /** Attaches MCP App state to tool rows of tools that declare a `ui://` resource. */
  toolApps?: ClaudeToolApps
  /** Consumes system messages before they are mapped (the mod surface's `ui_*` pushes). */
  onSystem?: (system: Record<string, unknown>) => boolean
}

interface PendingTurn {
  submitted?: boolean
  tag: string
  msg: SDKUserMessage
  input: ClaudeLiveTurnInput
  resolve: (r: ClaudeSdkTurnResult) => void
  reject: (e: unknown) => void
}

interface ActiveTurn {
  steeredNow?: boolean
  tag: string
  userUuid: string
  messageId: string
  input: ClaudeLiveTurnInput
  resolve: (r: ClaudeSdkTurnResult) => void
  reject: (e: unknown) => void
  streamedText: string
  finalText: string
  sawResult: boolean
  resultError: string | null
  cancelled?: boolean
  /** Set when a next-steer closed this assistant. The continuation keeps `messageId`. */
  sealed?: { messageId: string; text: string; beforeUserId: string }
}

interface AmbientTurn {
  messageId: string
  mapper: ReturnType<typeof createClaudeAgentEventMapper>
  /** Set by `interruptAmbient`, so the result maps to `message_interrupted`. */
  interrupted?: boolean
  /** Resolves when the turn leaves, by result, failure, or teardown. */
  ended: Promise<void>
  end: () => void
}

/** Interrupt ack plus the CLI's closing result; past it the process is presumed wedged. */
const AMBIENT_INTERRUPT_TIMEOUT_MS = 10_000

/**
 * Build SDK options shared with runClaudeSdkTurn (permissionMode, effort, skills, …).
 */
function buildLiveOptions(
  opts: ClaudeLiveSessionOptions,
  onPermission: ClaudePermissionHandler | undefined,
  onQuestion: ClaudeQuestionHandler | undefined,
  onPlan: ClaudePlanHandler | undefined,
  onElicitation: ClaudeElicitationHandler,
  signal: AbortSignal,
  timing: { pausedMs: number },
  /** Live handles on the in-flight turn — needed to re-emit an answered tool_use. */
  turn: {
    isClosing: () => boolean
    emitAgentEvent: (event: AgentEvent) => void
    getMessageId: () => string | undefined
  },
  onSessionCrons: (crons: SessionCronSummary[]) => void,
): Options {
  const abortController = new AbortController()
  if (signal.aborted) abortController.abort()
  else signal.addEventListener('abort', () => abortController.abort(), { once: true })

  const canUseTool: CanUseTool = async (toolName, input, toolOpts) => {
    if (turn.isClosing() || signal.aborted || toolOpts.signal.aborted) {
      return { behavior: 'deny', message: 'Permission aborted' }
    }
    if (isStaticHostOwnedSuperoneToolQualified(toolName)) {
      return { behavior: 'allow' }
    }
    const interactionId =
      (typeof toolOpts.requestId === 'string' && toolOpts.requestId) ||
      (typeof toolOpts.toolUseID === 'string' && toolOpts.toolUseID) ||
      `interaction_${Date.now()}`
    if (toolName === 'AskUserQuestion') {
      return resolveAskUserQuestion({
        onQuestion,
        interactionId,
        toolName,
        toolUseId: typeof toolOpts.toolUseID === 'string' ? toolOpts.toolUseID : undefined,
        input,
        previewFormat: opts.askUserQuestionPreviewFormat,
        emitAgentEvent: turn.emitAgentEvent,
        getMessageId: turn.getMessageId,
      })
    }
    if (toolName === 'ExitPlanMode') {
      if (!onPlan) {
        return { behavior: 'deny', message: 'Plan denied by SuperOne node (no plan handler)' }
      }
      const result = await onPlan({
        interactionId,
        kind: 'plan',
        toolName,
        toolUseId: typeof toolOpts.toolUseID === 'string' ? toolOpts.toolUseID : undefined,
        input: input && typeof input === 'object' ? (input as Record<string, unknown>) : undefined,
      })
      if (result.decision === 'approve') return { behavior: 'allow', updatedInput: input }
      const feedback = result.options?.feedback
      return {
        behavior: 'deny',
        message: typeof feedback === 'string' && feedback ? feedback : 'User rejected the plan',
      }
    }
    if (!onPermission) {
      return { behavior: 'deny', message: 'Permission denied by SuperOne node (no permission handler)' }
    }
    const startedAt = Date.now()
    const decision = await onPermission({
      interactionId,
      toolName,
      toolUseId: typeof toolOpts.toolUseID === 'string' ? toolOpts.toolUseID : undefined,
      input: input && typeof input === 'object' ? (input as Record<string, unknown>) : undefined,
    }).finally(() => {
      timing.pausedMs += Date.now() - startedAt
    })
    if (decision === 'allow') return { behavior: 'allow' }
    return { behavior: 'deny', message: 'Permission denied by SuperOne node' }
  }

  const binaryPath =
    (opts.binaryPath && existsSync(opts.binaryPath) ? opts.binaryPath : null) ??
    resolveSdkClaudeBinary() ??
    undefined

  const effort =
    opts.effort === 'low' ||
    opts.effort === 'medium' ||
    opts.effort === 'high' ||
    opts.effort === 'xhigh' ||
    opts.effort === 'max'
      ? opts.effort
      : undefined

  const env = withMcpAppsHostEnv(opts.env ? { ...process.env, ...opts.env } : undefined)
  const settingsEnv = providerSettingsEnv(opts.env)

  const sandbox =
    opts.sandboxMode === 'on' || opts.sandboxMode === 'auto'
      ? {
          enabled: true as const,
          autoAllowBashIfSandboxed: opts.sandboxMode === 'auto',
          failIfUnavailable: false as const,
        }
      : undefined

  // Under root the SDK process refuses to start with permission-skipping
  // options; relax them so the turn runs instead of exiting during spawn.
  const permissions = applyRootPermissionGuard({
    permissionMode: opts.permissionMode,
    uid: opts.uid === undefined ? process.getuid?.() : opts.uid,
    env,
  })

  const base: Options = {
    cwd: opts.cwd,
    ...(binaryPath ? { pathToClaudeCodeExecutable: binaryPath } : {}),
    model: resolveMappedClaudeModelId(opts.model, env),
    ...(effort ? { effort } : {}),
    includePartialMessages: true,
    thinking: { type: 'adaptive', display: 'summarized' },
    promptSuggestions: true,
    forwardSubagentText: true,
    enableFileCheckpointing: true,
    agentProgressSummaries: true,
    extraArgs: { 'replay-user-messages': null },
    permissionMode: (permissions.permissionMode as Options['permissionMode']) || 'default',
    allowDangerouslySkipPermissions: permissions.allowDangerouslySkipPermissions,
    canUseTool,
    onElicitation: async (request, elicitOpts) => {
      const startedAt = Date.now()
      return onElicitation(request, AbortSignal.any([signal, elicitOpts.signal])).finally(() => {
        timing.pausedMs += Date.now() - startedAt
      })
    },
    abortController,
    settingSources: ['user', 'project', 'local'],
    hooks: { Stop: [sessionCronsStopHook(onSessionCrons)] },
    ...(sandbox ? { sandbox } : {}),
    ...(opts.additionalDirectories && opts.additionalDirectories.length > 0
      ? { additionalDirectories: opts.additionalDirectories }
      : {}),
    ...(opts.enabledSkills && opts.enabledSkills.length > 0
      ? { skills: opts.enabledSkills }
      : {}),
    ...(asQuestionPreviewFormat(opts.askUserQuestionPreviewFormat)
      ? { toolConfig: { askUserQuestion: { previewFormat: asQuestionPreviewFormat(opts.askUserQuestionPreviewFormat) } } }
      : {}),
    // SDK 0.3.267+ records the rendered system prompt on the first request and
    // replays it verbatim on every later launch of the same session until
    // compaction. SuperOne's append changes across app versions and the
    // collaboration block carries a per-grant credential, so keep per-request
    // rendering: a resumed session must see the current append, not a stale one.
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: composeSuperoneSystemPrompt(CLAUDE_SYSTEM_PROMPT_APPEND, opts.systemPromptAppend),
      snapshot: false,
    },
    ...(opts.sessionId ? { resume: opts.sessionId } : {}),
    ...(opts.resumeSessionAt ? { resumeSessionAt: opts.resumeSessionAt } : {}),
    ...(opts.resumeDropsTurn ? { resumeDropsTurn: opts.resumeDropsTurn } : {}),
    env,
    // Constant: the CLI only defaults the Bash working-tree diff on in auto /
    // bypassPermissions mode, and the chat renders those edits as file rows.
    settingsDelivery: 'initialize',
    settings: {
      ...(settingsEnv ? { env: settingsEnv } : {}),
      bashEditDiffEnabled: true,
      ...(opts.ultracode ? { ultracode: true } : {}),
      ...(opts.claudeFastMode !== undefined ? { fastMode: opts.claudeFastMode } : {}),
    },
  }

  return {
    ...base,
    ...(opts.options ?? {}),
    canUseTool: opts.options?.canUseTool ?? base.canUseTool,
    abortController: opts.options?.abortController ?? base.abortController,
  }
}

function toUserMessage(
  content: string | Array<Record<string, unknown>>,
  sessionId: string,
  priorityNext: boolean,
  source: ChatMessageSource | undefined,
): SDKUserMessage {
  const origin = claudeMessageOrigin(source)
  return {
    type: 'user',
    message: { role: 'user', content: content as never },
    parent_tool_use_id: null,
    uuid: randomUUID(),
    session_id: sessionId,
    ...(priorityNext ? { priority: 'next' as const } : {}),
    ...(origin ? { origin } : {}),
  } as SDKUserMessage
}

export class ClaudeLiveSession {
  private readonly bridge = new MessageBridge()
  /** Explicit `priority: 'next'` steers. Ordinary queued sends and `now` are not in here. */
  private readonly steerTags = new Set<string>()
  private readonly pending: PendingTurn[] = []
  private active: ActiveTurn | null = null
  private ambient: AmbientTurn | null = null
  private readonly backgroundTaskIds = new Set<string>()
  /** Crons this CLI process still holds, as of the last turn end. */
  private readonly sessionSchedules = new SessionScheduleTracker((event) => {
    // The Stop hook runs inside the turn it ends: a sent turn or a timer-started one.
    const sink = this.active?.input.onAgentEvent ?? this.opts.onAmbientEvent
    sink?.(event)
  })
  private idleSystemMapper: ReturnType<typeof createClaudeAgentEventMapper> | null = null
  private readonly reportedPluginErrors = new Set<string>()
  private readonly terminalNames: { names: string[] | undefined } = { names: undefined }
  private sdkSessionId: string | null
  private closed = false
  private draining = false
  private disposal: Promise<void> | null = null
  private readonly iterationDone: Promise<void>
  private readonly processAbort = new AbortController()
  private readonly timing = { pausedMs: 0 }
  /**
   * The live SDK query, for control requests outside a turn (MCP Apps
   * provider). Null when a test `queryFn` yields a bare message stream.
   */
  readonly query: Query | null

  /** The terminal-bound command names the latest init gave, to tag a reloaded command list. */
  get terminalSlashCommands(): string[] | undefined {
    return this.terminalNames.names
  }

  private constructor(
    private readonly opts: ClaudeLiveSessionOptions,
    queryFn: ClaudeQueryFn,
  ) {
    // Before the query starts: a waiting iterator consumes inside `push`.
    this.bridge.onConsumed = (tag) => {
      if (this.steerTags.has(tag)) this.splitAssistantForSteer(tag)
    }
    this.sdkSessionId = opts.sessionId ?? null
    // Handlers are resolved per request: the active turn's, else the ambient host's.
    const options = buildLiveOptions(
      opts,
      (req) => {
        const handler = this.interactionHandlers()?.onPermission
        return handler ? handler(req) : Promise.resolve('deny' as const)
      },
      (req) => {
        const handler = this.interactionHandlers()?.onQuestion
        return handler ? handler(req) : Promise.reject(new Error('question handler unavailable'))
      },
      (req) => {
        const handler = this.interactionHandlers()?.onPlan
        return handler ? handler(req) : Promise.reject(new Error('plan handler unavailable'))
      },
      (req, signal) => {
        const handler = this.interactionHandlers()?.onElicitation
        return handler ? handler(req, signal) : Promise.resolve({ action: 'decline' })
      },
      this.processAbort.signal,
      this.timing,
      {
        isClosing: () => this.closed,
        emitAgentEvent: (e) => (this.active ? this.active.input.onAgentEvent : this.opts.onAmbientEvent)?.(e),
        getMessageId: () => this.active ? this.active.messageId : this.ambient?.messageId,
      },
      (crons) => this.sessionSchedules.report(crons),
    )
    const q = queryFn({ prompt: this.bridge, options })
    this.query = 'mcpServerStatus' in q ? q : null
    this.iterationDone = this.iterate(q)
  }

  static open(opts: ClaudeLiveSessionOptions): ClaudeLiveSession {
    const binary =
      (opts.binaryPath && existsSync(opts.binaryPath) ? opts.binaryPath : null) ??
      resolveSdkClaudeBinary()
    if (opts.binaryPath && !existsSync(opts.binaryPath)) {
      throw new Error(`Claude binary not found: ${opts.binaryPath}`)
    }
    if (!binary && !opts.queryFn) {
      throw new Error(
        'Claude Agent SDK binary not found: reinstall platform package or set SUPERONE_CLAUDE_BINARY',
      )
    }
    const queryFn = opts.queryFn ?? sdkQuery
    return new ClaudeLiveSession(opts, queryFn)
  }

  private interactionHandlers(): ClaudeInteractionHandlers | undefined {
    if (this.closed) return undefined
    return this.active ? this.active.input : this.opts.ambientInteractions?.()
  }

  get sessionId(): string | null {
    return this.sdkSessionId
  }

  get isBusy(): boolean {
    return this.active != null || this.ambient != null
  }

  get hasActiveBackgroundTasks(): boolean {
    return this.backgroundTaskIds.size > 0
  }

  get hasScheduledWakeups(): boolean {
    return this.sessionSchedules.hasPending
  }

  private trackBackgroundTasks(msg: SDKMessage): void {
    if (msg.type !== 'system') return
    const system = msg as SDKMessage & {
      subtype: string
      task_id?: string
      ambient?: boolean
      patch?: { status?: string }
      tasks?: Array<{ task_id?: string; ambient?: boolean }>
    }
    if (system.subtype === 'task_started' && system.task_id && system.ambient !== true) {
      this.backgroundTaskIds.add(system.task_id)
    } else if (system.subtype === 'task_notification' && system.task_id) {
      this.backgroundTaskIds.delete(system.task_id)
    } else if (system.subtype === 'task_updated' && system.task_id && (
      system.patch?.status === 'completed' || system.patch?.status === 'failed' || system.patch?.status === 'killed'
    )) {
      this.backgroundTaskIds.delete(system.task_id)
    } else if (system.subtype === 'background_tasks_changed') {
      this.backgroundTaskIds.clear()
      for (const task of system.tasks ?? []) {
        if (task.task_id && task.ambient !== true) this.backgroundTaskIds.add(task.task_id)
      }
    }
  }

  /**
   * Send one user turn on the long-lived query.
   * Ordinary sends wait for the active result. Explicit steering is pushed
   * immediately with its native priority and tracked until its result arrives.
   */
  sendTurn(input: ClaudeLiveTurnInput): Promise<ClaudeSdkTurnResult> {
    if (this.closed) {
      return Promise.reject(new Error('Claude live session is closed'))
    }
    const tag = input.clientMessageId || randomUUID()
    const sessionId = this.sdkSessionId || ''
    const priorityNext = input.priorityNext !== false && this.isBusy
    const msg = toUserMessage(input.content, sessionId, priorityNext, input.source)
    if (input.priority) Object.assign(msg, { priority: input.priority })

    return new Promise<ClaudeSdkTurnResult>((resolve, reject) => {
      if (input.signal?.aborted) {
        reject(new Error('Claude turn interrupted'))
        return
      }
      const onAbort = () => {
        // Soft: process abort is reserved for dispose; per-turn abort rejects waiter.
        if (this.active?.tag === tag) {
          // The SDK query is shared by all turns. Keep consuming the cancelled
          // turn until its result arrives; otherwise its late output would be
          // attributed to the next queued turn.
          if (!this.active.cancelled) {
            this.active.cancelled = true
            this.active.reject(new Error('Claude turn interrupted'))
          }
        } else {
          const idx = this.pending.findIndex((p) => p.tag === tag)
          if (idx >= 0) {
            const [item] = this.pending.splice(idx, 1)
            item?.reject(new Error('Claude turn interrupted'))
          }
        }
      }
      input.signal?.addEventListener('abort', onAbort, { once: true })

      if (this.isBusy) {
        const item: PendingTurn = { tag, msg, input, resolve, reject }
        if (input.priority) {
          try {
            input.beforeInput?.()
            input.onInputAccepted?.()
            // Only next matches desktop. now still ends the SDK turn and is not a product steer.
            if (input.priority === 'next') this.steerTags.add(tag)
            this.bridge.push(msg, tag)
            if (input.priority === 'now' && this.active) this.active.steeredNow = true
            item.submitted = true
          } catch (error) {
            this.steerTags.delete(tag)
            reject(error)
            return
          }
        }
        this.pending.push(item)
        return
      }
      this.startTurn({ tag, msg, input, resolve, reject })
    })
  }

  /** File checkpoint restore. The checkpoint id is the SDK user-message UUID. */
  async rewindFiles(userMessageId: string, opts?: { dryRun?: boolean }) {
    const query = this.query
    if (!query) return { canRewind: false as const, error: 'No active session' }
    return query.rewindFiles(userMessageId, opts)
  }

  async setClaudeFastMode(enabled: boolean): Promise<void> {
    await this.query?.applyFlagSettings({ fastMode: enabled })
  }

  async backgroundTasks(toolUseId?: string): Promise<boolean> {
    const query = this.query
    if (!query) return false
    return query.backgroundTasks(toolUseId)
  }

  /**
   * Switches Ultracode in place. `ultracode` alone, never with `effortLevel`:
   * an effort change sent without the ultracode key turns Ultracode off.
   */
  async setUltracode(enabled: boolean): Promise<void> {
    await this.query?.applyFlagSettings({ ultracode: enabled })
  }

  /** Switches the model in place, mapped the way the open options map it. */
  async setModel(model: string): Promise<void> {
    const env = this.opts.env ? { ...process.env, ...this.opts.env } : undefined
    await this.query?.setModel(resolveMappedClaudeModelId(model, env))
  }

  /**
   * Switches the permission mode in place and resolves with the mode now in
   * effect; rejects one the model cannot take (auto).
   */
  async setPermissionMode(mode: string): Promise<string> {
    if (!this.query) return mode
    const sent = mode as NonNullable<Options['permissionMode']>
    return settledClaudePermissionMode(mode, sent, await this.query.setPermissionMode(sent))
  }

  /**
   * Stop a turn Claude started on its own (user turns stop through their
   * signal). Resolves false when the CLI did not settle it in time: the turn
   * is then closed locally and the caller must replace the process.
   */
  async interruptAmbient(timeoutMs = AMBIENT_INTERRUPT_TIMEOUT_MS): Promise<boolean> {
    const ambient = this.ambient
    if (this.closed || this.active || !ambient) return true
    ambient.interrupted = true
    const query = this.query
    let timer: ReturnType<typeof setTimeout> | undefined
    const stopped = await Promise.race([
      query
        ? query.interrupt().then(() => ambient.ended).then(() => true, () => false)
        : Promise.resolve(false),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs) }),
    ]).finally(() => clearTimeout(timer))
    if (!stopped) this.interruptAmbientLocally(ambient)
    return stopped
  }

  /** Give a still-open ambient bubble its terminal event without waiting for the CLI. */
  private interruptAmbientLocally(ambient: AmbientTurn): void {
    if (this.ambient !== ambient) return
    this.endAmbient()
    this.opts.onAmbientEvent?.({ type: 'message_interrupted', messageId: ambient.messageId })
  }

  private endAmbient(): void {
    const ambient = this.ambient
    this.ambient = null
    ambient?.end()
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal
    this.disposal = this.disposeQuery()
    return this.disposal
  }

  private async disposeQuery(): Promise<void> {
    const interrupt = this.isBusy || this.hasActiveBackgroundTasks
    this.closed = true
    this.draining = true
    this.bridge.stopAccepting()
    for (const p of this.pending.splice(0)) {
      p.reject(new Error('Claude live session disposed'))
    }
    if (this.active) {
      this.active.reject(new Error('Claude live session disposed'))
      this.active = null
    }
    if (this.ambient) this.interruptAmbientLocally(this.ambient)
    this.backgroundTaskIds.clear()
    this.sessionSchedules.clear(true)
    try {
      await shutdownClaudeQuery({ query: this.query, interrupt,
        endInput: () => this.bridge.close(true), iterationDone: this.iterationDone,
        abort: () => this.processAbort.abort() })
    } finally { this.draining = false }
  }

  private startTurn(item: PendingTurn): void {
    if (!item.submitted) item.input.beforeInput?.()
    const messageId = item.input.messageId || `assistant-${item.tag}`
    this.active = {
      tag: item.tag,
      userUuid: item.msg.uuid ?? item.tag,
      messageId,
      input: item.input,
      resolve: item.resolve,
      reject: item.reject,
      streamedText: '',
      finalText: '',
      sawResult: false,
      resultError: null,
    }
    // Rebuild message session_id if we learned it after open.
    if (this.sdkSessionId && item.msg.session_id !== this.sdkSessionId) {
      item.msg = { ...item.msg, session_id: this.sdkSessionId }
    }
    // Handed to the SDK: from here the CLI may act on the prompt.
    if (!item.submitted) {
      item.input.onInputAccepted?.()
      this.bridge.push(item.msg, item.tag)
    }
  }

  private flushPending(): void {
    if (this.isBusy || this.closed) return
    const next = this.pending.shift()
    if (!next) return
    this.startTurn(next)
  }

  private completeActive(ok: boolean): void {
    const cur = this.active
    if (!cur) return
    this.active = null
    if (!ok) {
      cur.reject(new Error(cur.resultError || 'Claude turn failed'))
    } else {
      const finalText = cur.finalText || cur.streamedText
      const assistantSegments = this.segmentsFor(cur, finalText)
      cur.resolve({
        finalText,
        sessionId: this.sdkSessionId,
        ...(assistantSegments ? { assistantSegments } : {}),
      })
    }
    this.flushPending()
  }

  /**
   * Close the assistant that was streaming and open the continuation. The
   * host already appended the user and emitted `queued_message_consumed` from
   * `onInputAccepted`, so this does not emit that event again. The active
   * promise stays open until the continuation's result.
   */
  private splitAssistantForSteer(tag: string): void {
    this.steerTags.delete(tag)
    this.bridge.discardConsumedTag(tag)
    const cur = this.active
    if (!cur || cur.cancelled) return
    const sealedId = cur.messageId
    const nextId = randomUUID()
    cur.sealed = { messageId: sealedId, text: cur.streamedText, beforeUserId: tag }
    cur.streamedText = ''
    cur.messageId = nextId
    const mapper = (cur as ActiveTurn & { _mapper?: ReturnType<typeof createClaudeAgentEventMapper> })._mapper
    mapper?.retarget(nextId)
    const emit = cur.input.onAgentEvent
    if (!emit) return
    emit({ type: 'message_complete', messageId: sealedId, metadata: { queuedTurnCount: 1 } })
    emit({
      type: 'message_start',
      message: {
        id: nextId,
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'claude',
      },
    })
    emit({ type: 'status_change', status: 'streaming' })
  }

  /** Prefix from the snapshot; the rest is what streamed after the cut, or the result suffix. */
  private segmentsFor(cur: ActiveTurn, finalText: string): ClaudeSdkTurnResult['assistantSegments'] {
    const sealed = cur.sealed
    if (!sealed) return undefined
    let continuation = cur.streamedText
    if (!continuation && finalText) {
      continuation = sealed.text && finalText.startsWith(sealed.text)
        ? finalText.slice(sealed.text.length)
        : finalText
    }
    return [
      { id: sealed.messageId, text: sealed.text, beforeUserId: sealed.beforeUserId },
      { id: cur.messageId, text: continuation },
    ]
  }

  private applyAmbientMessage(msg: SDKMessage): void {
    if (!this.ambient && (
      (msg.type === 'assistant' || msg.type === 'stream_event')
      && !(msg as { parent_tool_use_id?: string | null }).parent_tool_use_id
    )) {
      const messageId = `ambient-${randomUUID()}`
      this.opts.onAmbientEvent?.({
        type: 'message_start',
        message: { id: messageId, role: 'assistant', status: 'streaming', content: [], createdAt: new Date().toISOString(), providerId: 'claude' },
      })
      this.opts.onAmbientEvent?.({ type: 'status_change', status: 'streaming' })
      let end!: () => void
      const ended = new Promise<void>((resolve) => { end = resolve })
      const ambient: AmbientTurn = {
        messageId,
        ended,
        end,
        mapper: createClaudeAgentEventMapper({ messageId, emit: (event) => this.opts.onAmbientEvent?.(event), isInterrupted: () => ambient.interrupted === true, toolApps: this.opts.toolApps, reportedPluginErrors: this.reportedPluginErrors, terminalSlashCommands: this.terminalNames, onSystem: this.opts.onSystem }),
      }
      this.ambient = ambient
    }
    if (!this.ambient) return
    const applied = this.ambient.mapper.apply(msg)
    if (applied.sessionId) this.sdkSessionId = applied.sessionId
    if (applied.isResult) {
      this.endAmbient()
      this.flushPending()
    }
  }

  private failAmbient(error: string): void {
    const ambient = this.ambient
    if (!ambient) return
    this.endAmbient()
    this.opts.onAmbientEvent?.({ type: 'message_error', messageId: ambient.messageId, error })
  }

  private async iterate(q: AsyncIterable<SDKMessage>): Promise<void> {
    try {
      for await (const msg of q) {
        if (this.closed) {
          const notice = this.draining && msg.type === 'system' ? mapClaudeSystemNotice(msg as Record<string, unknown>) : null
          if (notice) this.opts.onAmbientEvent?.(notice)
          continue
        }
        // Init can arrive while idle, or while draining an interrupted turn.
        // Persist its identity before any mapper emits output or tool activity.
        const sessionId = (msg as { session_id?: string }).session_id?.trim()
        if (sessionId && sessionId !== this.sdkSessionId) {
          this.sdkSessionId = sessionId
          this.opts.onSessionId?.(sessionId)
        }
        this.trackBackgroundTasks(msg)
        const cur = this.active
        if (!cur) {
          // Claude may wake itself when a background task completes. Such a
          // turn has no composer send, but still needs its own durable bubble.
          if (!this.ambient && msg.type === 'system') {
            this.idleSystemMapper ??= createClaudeAgentEventMapper({
              messageId: '',
              emit: (event) => this.opts.onAmbientEvent?.(event),
              reportedPluginErrors: this.reportedPluginErrors,
              terminalSlashCommands: this.terminalNames,
              onSystem: this.opts.onSystem,
            })
            this.idleSystemMapper.apply(msg)
          } else {
            this.applyAmbientMessage(msg)
          }
          continue
        }

        // A resumed SDK process can complete its own recovery/meta turn before
        // consuming the user message we just pushed. Only a result belonging to
        // that message may settle its SuperOne turn.
        const tagged = msg as SDKMessage & { user_message_uuid?: string; user_message_uuids?: string[] }
        const uuids = tagged.user_message_uuids ?? (tagged.user_message_uuid ? [tagged.user_message_uuid] : null)
        if ((uuids && !uuids.includes(cur.userUuid)) || (this.ambient && !uuids)) {
          this.applyAmbientMessage(msg)
          continue
        }
        if (msg.type === 'result') {
          const result = msg as SDKMessage & { num_turns?: number; is_error?: boolean }
          if (!uuids && this.opts.sessionId && result.num_turns === 0 && result.is_error === false && !cur.sawResult && !cur.streamedText) continue
        }

        if (cur.cancelled) {
          // Drain the SDK's current turn before allowing the next bridge
          // message to become active. A shared query cannot safely switch
          // ownership in the middle of a result stream. Mod pushes belong to
          // the process, not the turn, so they still go out.
          if (msg.type === 'system') {
            const notice = mapClaudeSystemNotice(msg as Record<string, unknown>)
            if (notice) this.opts.onAmbientEvent?.(notice)
            else this.opts.onSystem?.(msg as Record<string, unknown>)
          }
          if (msg.type === 'result') {
            this.active = null
            this.flushPending()
          }
          continue
        }

        const useAgentEvents = typeof cur.input.onAgentEvent === 'function'
        const useOnEvent = typeof cur.input.onEvent === 'function' && !useAgentEvents

        // Per-turn mappers (message id may change each turn).
        if (!(cur as ActiveTurn & { _mapper?: ReturnType<typeof createClaudeAgentEventMapper> })._mapper) {
          const holder = cur as ActiveTurn & {
            _mapper?: ReturnType<typeof createClaudeAgentEventMapper>
            _state?: ReturnType<typeof createSdkMapState>
          }
          if (useAgentEvents) {
            holder._mapper = createClaudeAgentEventMapper({
              messageId: cur.messageId,
              emit: event => {
                if (cur.steeredNow && event.type === 'message_complete' &&
                    (event.metadata?.terminalReason === 'aborted_tools' || event.metadata?.terminalReason === 'aborted_streaming')) {
                  const { terminalReason: _steered, ...metadata } = event.metadata
                  cur.input.onAgentEvent!({ ...event, metadata })
                } else cur.input.onAgentEvent!(event)
              },
              startedAt: Date.now(),
              pausedMs: () => this.timing.pausedMs,
              isInterrupted: () => cur.input.signal?.aborted === true,
              toolApps: this.opts.toolApps,
              reportedPluginErrors: this.reportedPluginErrors,
              terminalSlashCommands: this.terminalNames,
              onSystem: this.opts.onSystem,
            })
          } else {
            holder._state = createSdkMapState(cur.messageId)
          }
        }

        const holder = cur as ActiveTurn & {
          _mapper?: ReturnType<typeof createClaudeAgentEventMapper>
          _state?: ReturnType<typeof createSdkMapState>
        }

        const applied = holder._mapper
          ? holder._mapper.apply(msg)
          : applySdkMessage(msg, holder._state!, (ev) => cur.input.onEvent?.(ev))

        if (applied.sessionId) this.sdkSessionId = applied.sessionId
        if (applied.textDelta) {
          cur.streamedText += applied.textDelta
          if (!useAgentEvents) {
            if (useOnEvent) {
              cur.input.onEvent?.({
                kind: 'text',
                blockId: cur.messageId,
                delta: applied.textDelta,
              })
            } else {
              cur.input.onDelta?.(applied.textDelta)
            }
          }
        }

        if (applied.isResult) {
          // Steer Soon can fold into the active prompt. One native result may
          // acknowledge several sends; none may wait forever for another result.
          if (uuids) {
            for (let index = this.pending.length - 1; index >= 0; index--) {
              const pending = this.pending[index]!
              if (!pending.submitted || !pending.msg.uuid || !uuids.includes(pending.msg.uuid)) continue
              this.pending.splice(index, 1)
              if (applied.resultIsError) pending.reject(new Error(applied.resultError || 'Claude turn failed'))
              else pending.resolve({ finalText: '', sessionId: this.sdkSessionId, skipAssistantTranscript: true })
            }
          }
          cur.sawResult = true
          if (applied.resultIsError) {
            cur.resultError = applied.resultError || 'Claude turn failed'
            this.completeActive(false)
          } else {
            cur.finalText =
              applied.resultText ??
              (cur.streamedText.length > 0 ? cur.streamedText : cur.finalText)
            this.completeActive(true)
          }
        }
      }
    } catch (err) {
      this.failAmbient(err instanceof Error ? err.message : String(err))
      if (this.active) {
        if (!this.active.cancelled) {
          this.active.reject(err instanceof Error ? err : new Error(String(err)))
        }
        this.active = null
      }
      for (const p of this.pending.splice(0)) {
        p.reject(err instanceof Error ? err : new Error(String(err)))
      }
    } finally {
      if (!this.closed) {
        this.failAmbient('Claude SDK stream ended before the background turn completed')
        this.active?.reject(new Error('Claude SDK stream ended before the user turn completed'))
        this.active = null
        for (const pending of this.pending.splice(0)) pending.reject(new Error('Claude SDK stream ended before the queued turn started'))
      }
      this.closed = true
      this.bridge.close()
    }
  }
}

/** Test helper: open a live session with injectable query (no real binary). */
export function openClaudeLiveSessionForTests(
  opts: ClaudeLiveSessionOptions & { queryFn: ClaudeQueryFn },
): ClaudeLiveSession {
  return ClaudeLiveSession.open(opts)
}
