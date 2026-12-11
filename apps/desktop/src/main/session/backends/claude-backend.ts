import type { CanUseTool, McpSdkServerConfigWithInstance, OnElicitation, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { sdkSlashCommands } from '@superone/shared/slash-commands'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { MessageBridge } from '../../agent/message-bridge'
import { ClaudeMcpAppsCatalog, ClaudeToolApps, createClaudeMcpAppsProvider } from '@superone/claude/mcp-apps'
import { McpAppsError, type McpAppsBinding, type McpAppOrigin, type McpAppsProvider } from '@superone/shared/mcp-apps'
import { mcpServerConfigFingerprint } from '@superone/runtime/mcp-apps/identity'
import { assertMcpAppsBindingIdentity } from '@superone/shared/mcp-app-binding'
import { HostClients } from '../../mcp-apps/host-client'
import { readClaudeMcpToken } from '../../mcp-apps/claude-mcp-token'
import { claudeHostClientConfig } from '../../mcp-apps/claude-host-config'
import { buildClaudeOptions, createSessionQuery, buildUserMessage, type SessionQueryOptions, type BackgroundTaskInfo } from '../../claude/claude-query'
import { getGlobalWarmupManager, WarmupManager } from '../../agent/warmup-manager'
import {
  createCanUseTool,
  createOnElicitation,
  rejectAllPending,
  respondToElicitation as respondToElicitationInternal,
  respondToPermission as respondToPermissionInternal,
  respondToQuestion as respondToQuestionInternal,
  dismissQuestion as dismissQuestionInternal,
  respondToPlanApproval as respondToPlanApprovalInternal,
  type PendingElicitation,
  type PendingPermission,
  type PendingQuestion,
  type PendingPlanApproval,
} from '../../claude/claude-permissions'
import { resolveVideoConfirm, rejectVideoConfirm } from '../../mcp/media-tools'
import { resolveConfigConfirm, rejectConfigConfirm } from '../../mcp/config-tools'
import { resolveComputerUseGrant, rejectComputerUseGrant } from '../../computer-use/grant-request'
import { inspectClaudeTranscript, providerSettingsEnv } from '@superone/claude'
import { settledClaudePermissionMode } from '@superone/claude/permission-mode'
import { buildSafeEnv } from '@superone/runtime/spawn-env'
import { botCliEnvForSession, botMcpServersForSession, botToolsBinPath } from '../../bots/bot-tools-scope'
import type {
  AgentEvent,
  ContextUsageInfo,
  McpServerInfo,
  PermissionMode,
  QuestionAnnotations,
  RewindFilesResult,
  SandboxInfo,
  SendMessageRequest,
} from '@superone/shared/agent-types'
import { SessionScheduleTracker } from '@superone/claude/session-crons'
import log from '../../logger'
import { DEADLINE_EXCEEDED, INTERRUPT_CANCEL_TIMEOUT_MS, withDeadline } from '../../promise-deadline'
import { trace } from '../../agent/event-trace'
import type { BackendCommand, BackendStartOptions, HarnessId, SendDelivery, SessionBackend, TaskNotificationInjectResult } from '../types'
import { QueuedUserMessageQueue } from '../queued-user-message-queue'
import { ClaudeGoalTracker } from './claude-goal-tracker'
import { readAppSettings } from '../../app-settings-service'
import { ensureProxy, type ProxyHandle, type ProxyUpstream } from '../../providers/llm-proxy-manager'
import { getSandboxCapability } from '../../sandbox-platform'
import { listSkills } from '../../skills-service'
import { hasRunningDownloadTasks } from '../../browser/browser-download-tasks'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import type { ModSurface } from '@superone/claude/mod-surface'
import { MOD_UI_UNAVAILABLE, type ModUiOp, type ModUiRequest, type ModUiResult } from '@superone/shared/mod-ui'
import { shutdownClaudeQuery } from '@superone/claude/query-shutdown'

interface ClaudeConfig {
  apiKey?: string
  baseUrl?: string
  model?: string
  extraEnv?: Record<string, string>
  proxy?: ProxyUpstream
}

/**
 * SDK control requests carry no built-in timeout — `query.interrupt()` awaits a
 * `control_response` forever if the CLI process is wedged. Stop must always be
 * able to fall through to the rebuild escape hatch.
 */
const INTERRUPT_ACK_TIMEOUT_MS = INTERRUPT_CANCEL_TIMEOUT_MS
/**
 * After the CLI acks an interrupt it must close the turn with a `result`, which
 * is the only thing that produces a terminal event. A CLI stuck mid-request can
 * ack and then never emit one, which used to leave `interrupted` latched — the
 * SDK loop then swallowed every later message while the agent kept working.
 */
const INTERRUPT_SETTLE_TIMEOUT_MS = 10_000

function invalidLocalBackendStartReason(opts: BackendStartOptions): string | null {
  if (parseRemoteProjectKey(opts.projectPath)) {
    return `remote project key: ${opts.projectPath}`
  }
  if (parseRemoteProjectKey(opts.cwd)) {
    return `remote cwd key: ${opts.cwd}`
  }
  if (!isAbsolute(opts.cwd)) {
    return `cwd must be absolute: ${opts.cwd}`
  }
  return null
}

const MCP_APPS_CATALOG_TIMEOUT_MS = 10_000

export class ClaudeBackend implements SessionBackend {
  readonly drainsOnClose = true
  private runtimeState: { closing: boolean } | null = null
  readonly kind: HarnessId = 'claude'

  private bridge: MessageBridge | null = null
  private query: Query | null = null
  private superoneMcpServer: McpSdkServerConfigWithInstance | null = null
  private hasBotMcpServers = false
  private lastMcpSetErrors = new Map<string, string>()
  private modSurface: ModSurface | null = null
  private iterationDone: Promise<void> | null = null
  private spawnAbortController: AbortController | null = null

  private currentMessageId = ''
  private currentStartTime = 0
  private interrupted = false
  private interruptSettleTimer: ReturnType<typeof setTimeout> | null = null
  private turnResolves = new Map<string, () => void>()
  private providerSessionId: string | null = null
  /** Init id of a run that has not produced conversation content yet — see `stageProviderSessionId`. */
  private stagedProviderSessionId: string | null = null
  /** SDK-inline machine notifications, released at the next step boundary. */
  private pendingInlineNotifications: Array<{ msg: SDKUserMessage; clientMessageId: string }> = []
  private pendingInstruction: string | null = null
  /** User messages stay under SuperOne control until their own turn or an explicit Steer. */
  private readonly goalTracker = new ClaudeGoalTracker()
  /** Steer tags split the live assistant at consume time. Task notifications and other tags do not. */
  private readonly steerTags = new Set<string>()
  private readonly queuedUserMessages = new QueuedUserMessageQueue({
    isBusy: () => this.turnResolves.size > 0,
    isAlive: () => Boolean(this.bridge && this.query),
    emit: (event) => this.emit(event),
    send: (request, delivery) => this.send(request, delivery),
    warn: (message, err) => log.warn('[ClaudeBackend] %s: %s', message, err instanceof Error ? err.message : String(err)),
  })

  private eventListeners = new Set<(e: AgentEvent) => void>()
  private providerSessionIdListeners = new Set<(id: string) => void>()
  private permissionModeAppliedListeners = new Set<(mode: PermissionMode) => void>()

  private pendingPermissions = new Map<string, PendingPermission>()
  private pendingQuestions = new Map<string, PendingQuestion>()
  private pendingPlanApprovals = new Map<string, PendingPlanApproval>()
  private pendingElicitations = new Map<string, PendingElicitation>()

  private canUseToolHandle: CanUseTool | null = null
  private onElicitationHandle: OnElicitation | null = null
  private trackPlanFileHandle: ((filePath: string) => void) | null = null

  private get warmupManager() { return getGlobalWarmupManager() }

  /** Tool UI metadata; Claude exposes it only through `mcpServerStatus()`. */
  private readonly mcpAppsCatalog = new ClaudeMcpAppsCatalog()
  private readonly toolApps = new ClaudeToolApps({
    catalog: this.mcpAppsCatalog,
    binding: (server) => this.mcpAppsBinding(server),
    providerSessionId: () => this.providerSessionId,
    onCatalogMiss: () => { void this.refreshMcpAppsCatalog() },
  })

  /** SuperOne's own connections for host-originated Apps; Claude's hide tool `_meta` and take no request `_meta`. */
  private readonly hostClients = new HostClients('superone-mcp-apps-host')

  private mcpAppsBinding(server: string): McpAppsBinding {
    return {
      node: 'local',
      session: this._lastStartOpts?.sessionId ?? '',
      server,
      account: this._lastStartOpts?.apiProviderId ?? undefined,
      configGeneration: 0,
      configFingerprint: mcpServerConfigFingerprint(this.mcpAppsCatalog.config(server)),
    }
  }

  /** Direct-connection config for a server Claude may share; null when it must stay on Claude's connection. */
  private hostClientConfig(server: string) {
    const cwd = this._lastStartOpts?.cwd
    return cwd && this.mcpAppsCatalog.hostServers().includes(server) ? claudeHostClientConfig(cwd, server, this.mcpAppsCatalog.config(server)) : null
  }

  private _lastStartOpts: BackendStartOptions | null = null
  /**
   * Cumulative usage of the newest result. A revive resumes from it, not from
   * `_lastStartOpts`, whose baseline predates every turn this runtime ran.
   */
  private modelUsageBaseline: BackendStartOptions['modelUsageBaseline']
  private terminalSlashCommands: string[] | undefined
  /** In-flight `rebuild()`; a revive waits for it instead of restarting the runtime it replaces. */
  private runtimeRebuild: Promise<void> | null = null
  /** Prevent a replacement from sharing the transcript with a draining process. */
  private runtimeRelease: Promise<void> | null = null
  private _spawnedAdditionalDirs: string[] = []
  private activeBackgroundTasks: Map<string, BackgroundTaskInfo> | null = null
  /** Crons the live CLI process still holds, as of the last turn end. */
  private readonly sessionSchedules = new SessionScheduleTracker((event) => this.emit(event))
  private _proxy: ProxyHandle | null = null
  private _activeRuntimeKey: string | null = null

  hasActiveRuntime(): boolean {
    return Boolean(this.bridge && this.query)
  }

  private ensurePermissionHandles(): { canUseTool: CanUseTool; trackPlanFile: (filePath: string) => void } {
    if (!this.canUseToolHandle || !this.trackPlanFileHandle) {
      const handles = createCanUseTool(
        this.pendingPermissions,
        this.pendingQuestions,
        this.pendingPlanApprovals,
        (e) => this.emit(e),
        (mode) => this.emitPermissionModeApplied(mode),
        () => this.currentMessageId,
        () => this._lastStartOpts?.sessionId ?? null,
      )
      this.canUseToolHandle = handles.canUseTool
      this.trackPlanFileHandle = handles.trackPlanFile
    }
    return { canUseTool: this.canUseToolHandle, trackPlanFile: this.trackPlanFileHandle }
  }

  private ensureOnElicitation(): OnElicitation {
    if (!this.onElicitationHandle) {
      this.onElicitationHandle = createOnElicitation(this.pendingElicitations, (e) => this.emit(e))
    }
    return this.onElicitationHandle
  }

  private syncReportedPermissionMode(mode: PermissionMode): void {
    if (this._lastStartOpts) this._lastStartOpts.permissionMode = mode
    this.emitPermissionModeApplied(mode)
  }

  private emitPermissionModeApplied(mode: PermissionMode): void {
    for (const cb of this.permissionModeAppliedListeners) {
      try { cb(mode) } catch (err) { log.warn('[ClaudeBackend] permissionModeApplied listener error:', err) }
    }
  }

  private buildQueryOptions(opts: BackendStartOptions): SessionQueryOptions {
    const config = (opts.config ?? {}) as ClaudeConfig
    const custom: Record<string, string | undefined> = { ...(config.extraEnv ?? {}) }
    if (config.apiKey) custom.ANTHROPIC_API_KEY = config.apiKey
    if (this._proxy) {
      custom.ANTHROPIC_BASE_URL = this._proxy.url
      custom.ANTHROPIC_API_KEY = this._proxy.apiKey
      if ('ANTHROPIC_AUTH_TOKEN' in custom) custom.ANTHROPIC_AUTH_TOKEN = this._proxy.apiKey
    } else if (config.baseUrl) {
      custom.ANTHROPIC_BASE_URL = config.baseUrl
    }
    const settingsEnv = providerSettingsEnv(custom)
    const { canUseTool, trackPlanFile } = this.ensurePermissionHandles()
    const claudePref = readAppSettings().agentPreference.claude
    const disabled = claudePref.disabledSkills
    let enabledSkills: string[] | undefined
    if (disabled.length > 0) {
      const all = listSkills(opts.cwd).map((s) => s.name)
      enabledSkills = all.filter((n) => !disabled.includes(n))
    }
    const baseEnv = settingsEnv ? buildSafeEnv(custom) : undefined
    const env = botToolsBinPath(opts.sessionId)
      ? botCliEnvForSession(opts.sessionId, baseEnv ?? buildSafeEnv())
      : baseEnv
    return {
      superoneSessionId: opts.sessionId,
      projectPath: opts.projectPath,
      cwd: opts.cwd,
      model: opts.model ?? config.model,
      effort: opts.effort,
      ultracode: opts.ultracode,
      claudeFastMode: opts.claudeFastMode,
      permissionMode: opts.permissionMode,
      sandboxInfo: opts.sandboxInfo,
      canUseTool,
      onElicitation: this.ensureOnElicitation(),
      trackPlanFile,
      resume: opts.providerSessionId,
      modelUsageBaseline: opts.modelUsageBaseline,
      abortController: opts.abortController,
      additionalDirectories: opts.additionalDirectories,
      env,
      settingsEnv,
      enabledSkills,
      askUserQuestionPreviewFormat: claudePref.askUserQuestionPreviewFormat,
      askWhenAutoModeCannotCheck: claudePref.askWhenAutoModeCannotCheck,
      modUiEnabled: () => readAppSettings().agentPreference.claude.drawModInterfaces,
      modDevFolders: readAppSettings().agentPreference.claude.modDevFolders,
      systemPromptAppend: opts.systemPromptAppend,
      unattended: opts.unattended,
      toolApps: this.toolApps,
      onSessionCrons: (crons) => this.sessionSchedules.report(crons),
      schedulingProvider: readAppSettings().schedulingProvider,
    }
  }

  /**
   * `init` arrives before the run has written a single conversation row, so its
   * session id is only a candidate. Adopting it unconditionally lets a run that
   * dies early (third-party key rejected, sidecar gone, spawn aborted) overwrite
   * a working resume pointer with an id whose transcript holds nothing but
   * startup rows — and the CLI resumes such a transcript *silently* with empty
   * context, so the next turn greets a full chat as a brand new session.
   *
   * A first id is adopted immediately (nothing to lose); a *replacement* waits
   * until the run proves it produced content.
   */
  private stageProviderSessionId(id: string): void {
    if (!id || id === this.providerSessionId) {
      this.stagedProviderSessionId = null
      return
    }
    if (this.providerSessionId === null) {
      this.commitProviderSessionId(id)
      return
    }
    this.stagedProviderSessionId = id
    log.info(
      '[ClaudeBackend] provider session id staged sid=%s current=%s init=%s (adopted once the run produces content)',
      this._lastStartOpts?.sessionId,
      this.providerSessionId,
      id,
    )
  }

  private commitProviderSessionId(id: string): void {
    this.stagedProviderSessionId = null
    if (!id || id === this.providerSessionId) return
    this.providerSessionId = id
    for (const cb of this.providerSessionIdListeners) {
      try { cb(id) } catch (err) { log.warn('[ClaudeBackend] providerSessionId listener error:', err) }
    }
  }

  /**
   * Diagnostic only. A resume target that is missing fails loudly in the CLI,
   * but one that exists without conversation rows resumes as an empty chat with
   * no error anywhere — this log is the only trace of that context loss.
   */
  private warnOnUnusableResumeTarget(opts: BackendStartOptions): void {
    const resumeId = opts.providerSessionId?.trim()
    if (!resumeId) return
    const state = inspectClaudeTranscript(resumeId, opts.cwd)
    if (state === 'ok' || state === 'unknown') return
    log.warn(
      '[ClaudeBackend] resume target %s sid=%s providerSessionId=%s cwd=%s — the agent will not see the stored history',
      state,
      opts.sessionId,
      resumeId,
      opts.cwd,
    )
    trace('backend.lifecycle', 'resume_target_unusable', { state, providerSessionId: resumeId, cwd: opts.cwd })
  }

  async start(opts: BackendStartOptions): Promise<void> {
    if (this.runtimeRelease) await this.runtimeRelease
    if (this.bridge) throw new Error('ClaudeBackend already started')
    const invalidStartReason = invalidLocalBackendStartReason(opts)
    if (invalidStartReason) {
      throw new Error(`ClaudeBackend cannot start a local runtime: ${invalidStartReason}`)
    }
    // A turn id belongs to the runtime that produced it. `iterateMessages` seeds
    // its open turn from `getCurrentMessageId()`, so letting a finished turn's id
    // survive a release/rebuild makes the replacement loop treat that closed
    // message as the live one — a wake that opens no turn of its own (mailbox
    // notification after the idle reaper) then streams into the previous bubble
    // with no `message_start` and no `streaming` status.
    this.currentMessageId = ''
    this.currentStartTime = 0
    this._lastStartOpts = opts
    this.modelUsageBaseline = opts.modelUsageBaseline
    this._spawnedAdditionalDirs = [...(opts.additionalDirectories ?? [])]
    const config = (opts.config ?? {}) as ClaudeConfig
    // Must be reassigned on every start, not only when a proxy exists: the same
    // backend instance is reused across provider switches, so a leftover url
    // would keep pointing ANTHROPIC_BASE_URL at the sidecar (possibly already
    // reaped by the idle sweep) after switching back to a direct provider.
    this._proxy = config.proxy ? await ensureProxy(config.proxy) : null
    this.bridge = new MessageBridge()
    this.bridge.onConsumed = (tag) => {
      if (this.steerTags.has(tag)) {
        this.splitAssistantForSteer(tag)
        return
      }
      this.emit({ type: 'queued_message_consumed', clientMessageId: tag })
    }
    this.providerSessionId = opts.providerSessionId ?? null
    this.stagedProviderSessionId = null
    this.warnOnUnusableResumeTarget(opts)

    const runtimeState = { closing: false }
    this.runtimeState = runtimeState
    const queryOptions: SessionQueryOptions = {
      ...this.buildQueryOptions(opts),
      warmupManager: this.warmupManager,
      isClosing: () => runtimeState.closing,
    }

    const handle = createSessionQuery(
      this.bridge,
      queryOptions,
      (e) => this.emit(e),
      () => this.currentMessageId,
      () => this.currentStartTime,
      () => this.interrupted,
      (id) => this.stageProviderSessionId(id),
      (messageId) => this.adoptLiveTurn(messageId),
      () => this.flushPendingInlineNotifications(),
    )

    this.query = handle.query
    this.superoneMcpServer = handle.superoneMcpServer ?? null
    this.hasBotMcpServers = false
    this.lastMcpSetErrors.clear()
    this.modSurface = handle.modSurface
    this.iterationDone = handle.iterationDone
    this.spawnAbortController = handle.spawnAbortController
    this.activeBackgroundTasks = handle.activeBackgroundTasks ?? null
    this._activeRuntimeKey = WarmupManager.keyOf(
      buildClaudeOptions(queryOptions),
      queryOptions.superoneSessionId,
    )
    const onEnded = () => {
      // An error result may be followed by process exit. Retire that query so
      // the next send retries initialization rather than writing to dead stdin.
      if (this.runtimeState === runtimeState && !runtimeState.closing) {
        void this.releaseRuntime('rebuild').catch(err => log.warn('[ClaudeBackend] exited runtime cleanup failed:', err))
      }
    }
    void handle.iterationDone.then(onEnded, onEnded)
    if (this.superoneMcpServer && typeof this.query.setMcpServers === 'function' && Object.keys(botMcpServersForSession(opts.sessionId, opts.cwd)).length > 0) {
      await this.syncBotMcpServers(this.query, opts.sessionId).catch((err) => {
        log.warn('[ClaudeBackend] initial bot MCP sync failed sid=%s: %s', opts.sessionId, String(err))
      })
    }
  }

  /**
   * Loaded on the first MCP tool call rather than at start, so sessions without
   * MCP tools pay nothing; that call still gets its View at `tool_result`.
   */
  private refreshMcpAppsCatalog(opts: { force?: boolean } = {}): Promise<void> {
    const query = this.query
    if (!query) return Promise.resolve()
    return this.mcpAppsCatalog.refresh(async () => {
      const statuses = await withDeadline(query.mcpServerStatus(), MCP_APPS_CATALOG_TIMEOUT_MS)
      return statuses === DEADLINE_EXCEEDED || query !== this.query ? undefined : statuses
    }, {
      force: opts.force,
      onError: (err) => log.warn('[ClaudeBackend] MCP Apps catalog refresh failed: %s', err instanceof Error ? err.message : String(err)),
    })
  }

  /**
   * Hold an instruction for the next turn, delivered as a transcript entry that
   * does not query.
   *
   * `shouldQuery: false` is the load-bearing field: the SDK appends the message
   * and merges it into the next user message that DOES query, so the instruction
   * arrives attached to the turn it qualifies without costing a round trip.
   * `isSynthetic` rides along as provenance only — it is undocumented in the SDK
   * types and reads as an emitter-side marker, so nothing here depends on it.
   */
  stageInstruction(text: string): void {
    this.pendingInstruction = text
  }

  /** Push the staged instruction ahead of the user message it belongs to. */
  private flushPendingInstruction(): void {
    const text = this.pendingInstruction
    if (!text || !this.bridge) return
    this.pendingInstruction = null
    this.bridge.push({
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      uuid: randomUUID(),
      session_id: this.providerSessionId ?? '',
      isSynthetic: true,
      shouldQuery: false,
    } as SDKUserMessage)
  }

  /**
   * Push a machine wake-up via Claude Agent SDK provenance
   * `origin: { kind: 'task-notification' }` (not a human composer message).
   * Uses priority `next` so an in-flight turn is not interrupted.
   *
   * Always `sent-inline` (both the immediate push and the in-turn queue land in
   * the SDK stream, never in Session.send), so Session mirrors the bubble.
   */
  async injectTaskNotification(content: string): Promise<TaskNotificationInjectResult> {
    await this.ensureRuntime()
    if (!this.bridge) throw new Error('ClaudeBackend not started')
    const userMsg: SDKUserMessage = {
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      uuid: randomUUID(),
      session_id: this.providerSessionId ?? '',
      origin: { kind: 'task-notification' },
      isSynthetic: true,
      priority: 'next',
    }
    const tag = `task-notify-${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    this.beginTurn()
    // Always handled in-process (queue or push) — never starts a Session-level turn.
    if (this.turnResolves.size > 0) {
      this.pendingInlineNotifications.push({ msg: userMsg, clientMessageId: tag })
    } else {
      this.bridge.push(userMsg, tag)
    }
    return 'sent-inline'
  }

  async send(request: SendMessageRequest, delivery?: SendDelivery): Promise<void> {
    if (this.queuedUserMessages.intercept(request, delivery)) return
    await this.ensureRuntime()
    if (!this.bridge || !this.query) throw new Error('ClaudeBackend not started')

    // A host-queued request starts a normal turn once it reaches the front. Do
    // not leak its queue priority into the SDK, where it would become SDK-owned.
    const turnRequest: SendMessageRequest = request.priority === 'next' || request.priority === 'later'
      ? { ...request, priority: undefined }
      : request

    const messageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    this.currentMessageId = messageId
    this.currentStartTime = Date.now()
    this.beginTurn()

    this.emit({
      type: 'message_start',
      message: {
        id: messageId,
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'claude',
      },
    })
    this.emit({ type: 'status_change', status: 'streaming' })

    const turnDone = new Promise<void>((resolve) => {
      this.turnResolves.set(messageId, resolve)
    })

    if (turnRequest.model) {
      // A revived runtime keeps the model this turn ran on.
      if (this._lastStartOpts) this._lastStartOpts.model = turnRequest.model
      try { await this.query.setModel(turnRequest.model) } catch (err) {
        log.debug('[ClaudeBackend] setModel skipped:', err)
      }
    }

    const userMsg = buildUserMessage(turnRequest, this.providerSessionId ?? '')
    for (const goalEvent of this.goalTracker.noteSend(turnRequest.content)) this.emit(goalEvent)
    this.flushPendingInstruction()
    // Handed to the SDK stream: from here the CLI may act on the prompt.
    delivery?.onInputAccepted()
    this.bridge.push(userMsg)
    await turnDone
  }

  private flushPendingInlineNotifications(): void {
    if (!this.bridge || this.pendingInlineNotifications.length === 0) return
    this.beginTurn()
    for (const item of this.pendingInlineNotifications) {
      this.bridge.push(item.msg, item.clientMessageId)
    }
    this.pendingInlineNotifications = []
  }

  /**
   * Point the open turn at `messageId`. A continuation (echo-detected queued
   * turn, or a steer split below) keeps the resolver of the turn it continues,
   * so `isBusy()` stays true and composer sends stay host-queued instead of
   * landing mid-turn in the SDK.
   */
  private adoptLiveTurn(messageId: string): void {
    const oldId = this.currentMessageId
    const pending = oldId ? this.turnResolves.get(oldId) : undefined
    if (pending && oldId && oldId !== messageId) this.turnResolves.delete(oldId)
    this.turnResolves.set(messageId, pending ?? (() => {}))
    this.currentMessageId = messageId
    this.currentStartTime = Date.now()
    this.interrupted = false
  }

  /**
   * Close the assistant that was streaming, then open the continuation, with
   * the user row between them. The resolver moves first: the sealed
   * `message_complete` must not finish the live turn or flush the host queue.
   * A turn that has already ended only commits the user row.
   */
  private splitAssistantForSteer(tag: string): void {
    this.steerTags.delete(tag)
    const sealedId = this.currentMessageId
    const live = Boolean(sealedId && this.turnResolves.has(sealedId))
    this.bridge?.discardConsumedTag(tag)
    if (!live || !sealedId) {
      this.emit({ type: 'queued_message_consumed', clientMessageId: tag })
      return
    }
    const nextId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    this.adoptLiveTurn(nextId)
    this.emit({ type: 'message_complete', messageId: sealedId, metadata: { queuedTurnCount: 1 } })
    this.emit({ type: 'queued_message_consumed', clientMessageId: tag })
    this.emit({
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
    this.emit({ type: 'status_change', status: 'streaming' })
  }

  /**
   * A newly started turn always outranks a stale interrupt latch. Without this
   * a queued (priority=next) send inherited `interrupted` from the previous
   * turn, and `iterateMessages` silently dropped everything the new turn
   * produced — the agent ran on while the UI stayed frozen mid-stream.
   */
  private beginTurn(): void {
    this.interrupted = false
    this.clearInterruptWatchdog()
  }

  private clearInterruptWatchdog(): void {
    if (!this.interruptSettleTimer) return
    clearTimeout(this.interruptSettleTimer)
    this.interruptSettleTimer = null
  }

  /**
   * Guarantee a terminal event for an acked-but-unsettled interrupt: emit
   * `message_interrupted` locally and replace the wedged CLI process, so the
   * renderer can always leave the streaming state.
   */
  private armInterruptWatchdog(): void {
    this.clearInterruptWatchdog()
    const messageId = this.currentMessageId
    if (!messageId) return
    this.interruptSettleTimer = setTimeout(() => {
      this.interruptSettleTimer = null
      if (!this.interrupted || this.currentMessageId !== messageId) return
      log.warn(
        '[ClaudeBackend] interrupt acked but turn never settled within %dms (messageId=%s); forcing terminal event and rebuilding runtime',
        INTERRUPT_SETTLE_TIMEOUT_MS,
        messageId,
      )
      this.emit({
        type: 'message_interrupted',
        messageId,
        metadata: { durationMs: this.currentStartTime ? Date.now() - this.currentStartTime : undefined },
      })
      void this.releaseRuntime('rebuild')
    }, INTERRUPT_SETTLE_TIMEOUT_MS)
    this.interruptSettleTimer.unref?.()
  }

  async interrupt(): Promise<void> {
    this.interrupted = true
    this.pendingInlineNotifications = []
    this.queuedUserMessages.clear()
    rejectAllPending(this.pendingPermissions, this.pendingQuestions, this.pendingPlanApprovals, this.pendingElicitations, 'backend.interrupt')
    if (this.query) {
      try {
        const query = this.query as Query & {
          cancelAsyncMessage?: (uuid: string) => Promise<boolean>
        }
        const receipt = await withDeadline(query.interrupt(), INTERRUPT_ACK_TIMEOUT_MS)
        if (receipt === DEADLINE_EXCEEDED) {
          log.warn('[ClaudeBackend] interrupt was not acked within %dms; rebuilding runtime to guarantee stop', INTERRUPT_ACK_TIMEOUT_MS)
          await this.releaseRuntime('rebuild')
          return
        }
        if (!receipt) {
          log.warn('[ClaudeBackend] interrupt receipt unavailable; rebuilding runtime to guarantee stop')
          await this.releaseRuntime('rebuild')
          return
        }
        const queued = receipt?.still_queued ?? []
        if (queued.length > 0) {
          if (!query.cancelAsyncMessage) {
            log.warn('[ClaudeBackend] interrupt left %d queued message(s), but SDK cancellation is unavailable', queued.length)
            await this.releaseRuntime('rebuild')
            return
          }
          const cancelled = await Promise.allSettled(queued.map((uuid) => query.cancelAsyncMessage!(uuid)))
          if (cancelled.some((result) => result.status === 'rejected' || result.value !== true)) {
            log.warn('[ClaudeBackend] interrupt could not cancel every queued message; rebuilding runtime')
            await this.releaseRuntime('rebuild')
            return
          }
        }
        this.armInterruptWatchdog()
      } catch (err) {
        log.debug('[ClaudeBackend] interrupt error:', err)
        await this.releaseRuntime('rebuild')
      }
    }
  }

  async close(): Promise<void> {
    await this.releaseRuntime('close')
    this.hostClients.close()
    this.eventListeners.clear()
    this.providerSessionIdListeners.clear()
    this.permissionModeAppliedListeners.clear()
  }

  async releaseRuntime(reason: 'idle' | 'rebuild' | 'close'): Promise<void> {
    if (this.runtimeRelease) return this.runtimeRelease
    const release = this.releaseRuntimeNow(reason)
    this.runtimeRelease = release
    try { await release } finally {
      if (this.runtimeRelease === release) this.runtimeRelease = null
    }
  }

  private async releaseRuntimeNow(reason: 'idle' | 'rebuild' | 'close'): Promise<void> {
    if (!this.bridge && !this.query) return
    if (reason === 'idle' && (
      this.pendingPermissions.size > 0
      || this.pendingQuestions.size > 0
      || this.pendingPlanApprovals.size > 0
      || this.pendingElicitations.size > 0
      || this.turnResolves.size > 0
      || this.pendingInlineNotifications.length > 0
      || this.queuedUserMessages.size > 0
      || this.hasActiveBackgroundTasks()
      || this.hasScheduledWakeups()
    )) return
    const interrupt = this.turnResolves.size > 0 || this.hasActiveBackgroundTasks()
    if (this.runtimeState) this.runtimeState.closing = true
    this.runtimeState = null
    // A replaced runtime carries no in-flight turn: never let the latch outlive it.
    this.beginTurn()
    this.sessionSchedules.clear(reason === 'close')
    const liveTasks = this.activeBackgroundTasks
    this.activeBackgroundTasks = null
    if (reason !== 'close' && liveTasks && liveTasks.size > 0) {
      for (const [taskId, info] of liveTasks) {
        this.emit({
          type: 'task_notification',
          taskId,
          toolUseId: info.toolUseId,
          taskStatus: 'stopped',
          outputFile: '',
          summary: `Background task terminated: agent process was ${reason === 'rebuild' ? 'restarted' : 'released'}`,
        })
      }
      liveTasks.clear()
    }
    const sid = this._lastStartOpts?.sessionId
    const acAbortedBefore = this._lastStartOpts?.abortController?.signal.aborted ?? null
    log.info('[ClaudeBackend.idle-diag] releaseRuntime begin sid=%s reason=%s abortSignalBefore=%s', sid, reason, acAbortedBefore)
    const t0 = Date.now()
    const bridge = this.bridge
    bridge?.stopAccepting()
    const query = this.query
    const iterationDone = this.iterationDone
    const spawnAbortController = this.spawnAbortController
    this.modSurface?.dispose()
    this.modSurface = null
    this.bridge = null
    this.query = null
    this.iterationDone = null
    this.spawnAbortController = null
    this._activeRuntimeKey = null
    this.stagedProviderSessionId = null
    for (const resolve of this.turnResolves.values()) resolve()
    this.turnResolves.clear()
    this.pendingInlineNotifications = []
    this.queuedUserMessages.clear()
    rejectAllPending(this.pendingPermissions, this.pendingQuestions, this.pendingPlanApprovals, this.pendingElicitations, `backend.${reason}`)
    await shutdownClaudeQuery({ query, interrupt, endInput: () => bridge?.close(true),
      iterationDone: iterationDone ?? Promise.resolve(), abort: () => spawnAbortController?.abort() })
    log.info('[ClaudeBackend.idle-diag] releaseRuntime end sid=%s totalMs=%d', sid, Date.now() - t0)
    trace('backend.lifecycle', 'runtime_released', { reason })
  }

  private async ensureRuntime(): Promise<void> {
    // The release half of a rebuild leaves no runtime while the old iteration
    // drains. Reviving then would start from `_lastStartOpts` — the options being
    // replaced (a moved cwd) — and make the rebuild's own start fail.
    while (this.runtimeRebuild || this.runtimeRelease) {
      if (this.runtimeRebuild) await this.runtimeRebuild.catch(() => {})
      else if (this.runtimeRelease) await this.runtimeRelease
      // A settings rebuild may have arrived while a natural-exit release was
      // draining. Give it ownership before reviving with the previous options.
    }
    if (this.bridge && this.query) return
    if (!this._lastStartOpts) throw new Error('ClaudeBackend not started')
    const resumeId = this.providerSessionId ?? undefined
    await this.start({
      ...this._lastStartOpts,
      abortController: new AbortController(),
      providerSessionId: resumeId,
      modelUsageBaseline: resumeId ? this.modelUsageBaseline : undefined,
    })
  }

  private async ensureQuery(): Promise<Query | null> {
    if (this.query) return this.query
    try {
      await this.ensureRuntime()
    } catch (err) {
      log.debug('[ClaudeBackend] ensureQuery revive failed:', err)
    }
    return this.query
  }

  prewarm(opts: BackendStartOptions): void {
    const invalidStartReason = invalidLocalBackendStartReason(opts)
    if (invalidStartReason) {
      log.debug('[ClaudeBackend] prewarm skipped for invalid local start:', invalidStartReason)
      return
    }
    const config = (opts.config ?? {}) as ClaudeConfig
    if (config.proxy) return
    try {
      const options = buildClaudeOptions(this.buildQueryOptions(opts))
      if (this.query && this._activeRuntimeKey === WarmupManager.keyOf(options, opts.sessionId)) return
      this.warmupManager.prewarm(options, opts.sessionId)
    } catch (err) {
      log.debug('[ClaudeBackend] prewarm failed:', err)
    }
  }

  async rebuild(opts: BackendStartOptions): Promise<void> {
    const previousRebuild = this.runtimeRebuild
    const rebuild = (async () => {
      if (previousRebuild) await previousRebuild.catch(() => {})
      await this.releaseRuntime('rebuild')
      const resumeId = this.providerSessionId ?? opts.providerSessionId
      await this.start({ ...opts, providerSessionId: resumeId })
    })()
    this.runtimeRebuild = rebuild
    try {
      await rebuild
    } finally {
      if (this.runtimeRebuild === rebuild) this.runtimeRebuild = null
    }
  }

  async setSessionMode(_modeId: string): Promise<void> {}

  /**
   * A refused switch leaves the live query on its old model, so it is reported:
   * the caller restarts the runtime, which starts from the saved model here.
   */
  async setModel(model: string): Promise<void> {
    if (this._lastStartOpts) this._lastStartOpts.model = model
    if (!this.query) return
    await this.query.setModel(model)
  }

  async setPermissionMode(mode: PermissionMode): Promise<PermissionMode | void> {
    if (this._lastStartOpts) this._lastStartOpts.permissionMode = mode
    if (!this.query) {
      trace('permission.flow', 'backend_setMode_no_query', { mode })
      return
    }
    trace('permission.flow', 'backend_setMode_sdk_call', { mode })
    try {
      const sent = mode === 'agent' ? 'default' : mode
      const settled = settledClaudePermissionMode(mode, sent, await this.query.setPermissionMode(sent))
      if (this._lastStartOpts) this._lastStartOpts.permissionMode = settled
      trace('permission.flow', 'backend_setMode_sdk_done', { mode, settled })
      return settled
    } catch (err) {
      trace('permission.flow', 'backend_setMode_sdk_error', { mode, err: (err as Error)?.message })
      throw err
    }
  }

  async setSandbox(sandboxInfo: SandboxInfo): Promise<void> {
    if (this._lastStartOpts) this._lastStartOpts.sandboxInfo = sandboxInfo
    if (!this.query) return
    const supported = getSandboxCapability().supportLevel !== 'unsupported'
    const sandbox = sandboxInfo.enabled && supported
      ? { enabled: true, autoAllowBashIfSandboxed: sandboxInfo.autoAllowBash, failIfUnavailable: false }
      : { enabled: false }
    await this.query.applyFlagSettings({ sandbox })
  }

  async setClaudeFastMode(enabled: boolean): Promise<void> {
    if (this._lastStartOpts) this._lastStartOpts.claudeFastMode = enabled
    if (!this.query) return
    await this.query.applyFlagSettings({ fastMode: enabled })
  }

  /**
   * `ultracode` alone, never with `effortLevel`: an effort change sent without
   * the ultracode key turns Ultracode off. Effort changes rebuild the query from
   * `_lastStartOpts`, which carries the toggle.
   */

  async setUltracode(enabled: boolean): Promise<void> {
    if (this._lastStartOpts) this._lastStartOpts.ultracode = enabled
    if (!this.query) return
    await this.query.applyFlagSettings({ ultracode: enabled })
  }

  async setAdditionalDirectories(dirs: string[]): Promise<boolean> {
    if (this._lastStartOpts) this._lastStartOpts.additionalDirectories = [...dirs]
    if (!this.query) return true
    if (this._spawnedAdditionalDirs.some((d) => !dirs.includes(d))) return false
    await this.query.applyFlagSettings({ permissions: { additionalDirectories: dirs } })
    return true
  }

  async stopTask(taskId: string): Promise<void> {
    if (!this.query) return
    await this.query.stopTask(taskId)
  }

  async backgroundTasks(toolUseId?: string): Promise<boolean> {
    if (!this.query) return false
    return this.query.backgroundTasks(toolUseId)
  }

  async handleCommand(cmd: BackendCommand): Promise<void> {
    if (cmd.kind !== 'claude.steer_queued') return
    if (!this.bridge || !this.query || this.turnResolves.size === 0) {
      throw new Error('Queued message can only steer an active Claude turn')
    }

    const taken = this.queuedUserMessages.take(cmd.clientMessageId)
    if (!taken) throw new Error(`Queued Claude message not found: ${cmd.clientMessageId}`)

    this.steerTags.add(cmd.clientMessageId)
    try {
      const userMsg = buildUserMessage(
        { ...taken.request, priority: 'next' },
        this.providerSessionId ?? '',
      )
      taken.delivery?.onInputAccepted()
      // Register before push: a waiting iterator consumes, and splits, inside push.
      this.bridge.push(userMsg, cmd.clientMessageId)
    } catch (error) {
      this.steerTags.delete(cmd.clientMessageId)
      this.queuedUserMessages.restore(taken)
      throw error
    }
  }

  respondToPermission(requestId: string, allow: boolean, alwaysAllow?: boolean, reason?: string, selectedSuggestions?: number[], decision?: 'cancel', formAnswers?: Record<string, unknown>): boolean {
    if (decision === 'cancel') {
      if (rejectVideoConfirm(requestId, 'User cancelled')) return true
      if (rejectConfigConfirm(requestId, 'User cancelled')) return true
      if (rejectComputerUseGrant(requestId, 'User cancelled')) return true
    }
    if (resolveVideoConfirm(requestId, allow ? 'accept' : 'decline', formAnswers)) return true
    if (resolveConfigConfirm(requestId, allow ? 'accept' : 'decline', formAnswers)) return true
    if (resolveComputerUseGrant(requestId, allow, alwaysAllow)) return true
    if (this.pendingElicitations.has(requestId)) {
      return respondToElicitationInternal(this.pendingElicitations, requestId, allow, decision, formAnswers)
    }
    return respondToPermissionInternal(this.pendingPermissions, requestId, allow, alwaysAllow, reason, selectedSuggestions)
  }

  respondToQuestion(requestId: string, answers: Record<string, string>, annotations?: QuestionAnnotations): void {
    respondToQuestionInternal(this.pendingQuestions, requestId, answers, annotations)
  }

  dismissQuestion(requestId: string): void {
    dismissQuestionInternal(this.pendingQuestions, requestId)
  }

  respondToPlanApproval(requestId: string, approved: boolean, feedback?: string): void {
    respondToPlanApprovalInternal(this.pendingPlanApprovals, requestId, approved, feedback)
  }

  async getContextUsage(): Promise<ContextUsageInfo | null> {
    const query = await this.ensureQuery()
    if (!query) return null
    try {
      const usage = await query.getContextUsage()
      return {
        categories: usage.categories.map((c) => ({ name: c.name, tokens: c.tokens, color: c.color })),
        totalTokens: usage.totalTokens,
        maxTokens: usage.maxTokens,
        percentage: usage.percentage,
        model: usage.model,
      }
    } catch {
      return null
    }
  }

  async getMcpAppsProvider(binding: McpAppsBinding, origin: McpAppOrigin): Promise<McpAppsProvider> {
    const expectedProviderSessionId = () => (
      binding.hostClient && origin.providerSessionId === 'claude-host-pending'
        ? 'claude-host-pending'
        : this.providerSessionId
    )
    const assertBinding = () => assertMcpAppsBindingIdentity(binding, origin, {
      session: this._lastStartOpts?.sessionId, providerSessionId: expectedProviderSessionId(),
      account: this._lastStartOpts?.apiProviderId,
      configFingerprint: mcpServerConfigFingerprint(this.mcpAppsCatalog.config(binding.server)),
    })
    let checkedRuntime: Query | null = null
    const query = async () => {
      const current = await this.ensureQuery()
      if (current && current !== checkedRuntime) {
        // A resumed CLI can load a different same-name server from disk. Do not
        // trust the old catalog or its refresh throttle across that boundary.
        const statuses = await withDeadline(current.mcpServerStatus(), MCP_APPS_CATALOG_TIMEOUT_MS)
        if (statuses === DEADLINE_EXCEEDED) throw new McpAppsError('not_connected', 'MCP App server identity refresh timed out')
        if (current !== this.query) throw new McpAppsError('inactive', 'MCP App runtime changed')
        this.mcpAppsCatalog.update(statuses)
        assertBinding()
        checkedRuntime = current
      }
      assertBinding()
      return current
    }
    await query()
    const native = createClaudeMcpAppsProvider(binding, {
      query,
      assertBinding,
      providerSessionId: () => this.providerSessionId,
      tools: async () => {
        await query()
        await this.refreshMcpAppsCatalog({ force: true })
        assertBinding()
        return this.mcpAppsCatalog.tools(binding.server) ?? new Map()
      },
      serverStatus: async () => {
        await query()
        await this.refreshMcpAppsCatalog()
        assertBinding()
        return this.mcpAppsCatalog.status(binding.server)
      },
    })
    if (!binding.hostClient) return native
    const credentialDir = () => (this._lastStartOpts?.config as ClaudeConfig | undefined)?.extraEnv?.CLAUDE_SECURESTORAGE_CONFIG_DIR || null
    const host = this.hostClients.provider(binding, {
      config: () => this.hostClientConfig(binding.server),
      cwd: () => this._lastStartOpts?.cwd,
      credentialScope: () => JSON.stringify([this._lastStartOpts?.apiProviderId ?? null, credentialDir()]),
      providerSessionId: expectedProviderSessionId,
      // Rechecked per request: a server Claude disconnects or disables is no longer reached directly.
      assertBinding: () => {
        assertBinding()
        if (!this.hostClientConfig(binding.server)) throw new McpAppsError('not_connected', 'This MCP server is not available to Apps in this session')
      },
      // Claude's own token, read only; Claude renews it when it reconnects the server.
      token: {
        read: (config) => readClaudeMcpToken(credentialDir(), binding.server, config),
        renew: async () => {
          const current = await query()
          if (!current) throw new McpAppsError('not_connected', 'Claude session is not running')
          const reconnected = await withDeadline(current.reconnectMcpServer(binding.server), MCP_APPS_CATALOG_TIMEOUT_MS)
          if (reconnected === DEADLINE_EXCEEDED) throw new McpAppsError('not_connected', 'Claude did not reconnect the MCP server in time')
        },
      },
      // Sign-in stays Claude's: one sign-in serves the model and host Apps.
      authenticate: native.authenticate,
      submitAuthCallback: native.submitAuthCallback,
    })
    return { ...host, dispose: () => { host.dispose(); native.dispose() } }
  }

  async getMcpAppsHostBindings(): Promise<Array<{ binding: McpAppsBinding; origin: McpAppOrigin }>> {
    if (!this._lastStartOpts?.sessionId || !(await this.ensureQuery())) return []
    await this.refreshMcpAppsCatalog({ force: true })
    const providerSessionId = this.providerSessionId ?? 'claude-host-pending'
    return this.mcpAppsCatalog.hostServers()
      .filter(server => this.hostClientConfig(server) !== null)
      .map(server => ({ binding: { ...this.mcpAppsBinding(server), hostClient: true as const }, origin: { providerSessionId } }))
  }

  async getMcpServerStatus(): Promise<McpServerInfo[]> {
    const query = await this.ensureQuery()
    if (!query) return []
    try {
      const statuses = await query.mcpServerStatus()
      if (query !== this.query) return []
      this.mcpAppsCatalog.update(statuses)
      const mapped: McpServerInfo[] = statuses.map((s) => {
        const setErr = this.lastMcpSetErrors.get(s.name)
        return {
          name: s.name,
          status: setErr && s.status === 'pending' ? 'failed' : s.status,
          error: s.error ?? setErr,
          scope: s.scope,
          toolCount: s.tools?.length,
          tools: s.tools?.map((t: { name: string; description?: string }) => ({
            name: t.name,
            description: t.description,
          })),
        }
      })
      for (const [name, error] of this.lastMcpSetErrors) {
        if (!mapped.some((s) => s.name === name)) {
          mapped.push({ name, status: 'failed', error })
        }
      }
      return mapped
    } catch {
      return []
    }
  }

  async rewindFiles(userMessageId: string, opts?: { dryRun?: boolean }): Promise<RewindFilesResult> {
    const query = await this.ensureQuery()
    if (!query) return { canRewind: false, error: 'No active session' }
    try {
      const result = await query.rewindFiles(userMessageId, opts)
      return {
        canRewind: result.canRewind,
        error: result.error,
        filesChanged: result.filesChanged,
        insertions: result.insertions,
        deletions: result.deletions,
      }
    } catch (err) {
      return { canRewind: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  private async syncBotMcpServers(query: Query, sessionId: string): Promise<void> {
    if (!this.superoneMcpServer || typeof query.setMcpServers !== 'function') return
    const botServers = botMcpServersForSession(sessionId, this._lastStartOpts?.cwd)
    if (Object.keys(botServers).length === 0 && !this.hasBotMcpServers) return
    const result = await query.setMcpServers({
      superone: this.superoneMcpServer,
      ...botServers,
    })
    this.hasBotMcpServers = Object.keys(botServers).length > 0
    this.lastMcpSetErrors.clear()
    if (result?.errors) {
      for (const [name, err] of Object.entries(result.errors)) {
        this.lastMcpSetErrors.set(name, err)
      }
    }
  }

  async reloadMcpServers(): Promise<void> {
    const query = this.query
    const sid = this._lastStartOpts?.sessionId
    if (!query || !sid) return
    await this.syncBotMcpServers(query, sid)
  }

  async reloadSkills(): Promise<void> {
    const query = this.query
    if (!query || typeof query.reloadSkills !== 'function') return
    await query.reloadSkills()
    const commands = typeof query.supportedCommands === 'function'
      ? await query.supportedCommands().catch(() => null)
      : null
    if (commands) {
      this.emit({ type: 'session_commands', commands: sdkSlashCommands(commands, this.terminalSlashCommands) })
    }
  }

  async reconnectMcp(serverName: string): Promise<void> {
    const query = await this.ensureQuery()
    if (!query) throw new Error('No active session')
    await query.reconnectMcpServer(serverName)
  }

  async toggleMcpServer(serverName: string, enabled: boolean): Promise<void> {
    const query = await this.ensureQuery()
    if (!query) throw new Error('No active session')
    await query.toggleMcpServer(serverName, enabled)
  }

  /**
   * One op on the live runtime's mod surface. Never revives a released runtime:
   * a view asking to draw must not keep an idle CLI alive. Views redraw when
   * the next runtime announces `mod_ui_state`.
   */
  async modUi<O extends ModUiOp>(op: O, request: ModUiRequest<O>): Promise<ModUiResult<O>> {
    if (!this.modSurface) throw Object.assign(new Error('No live Claude runtime for this session'), { name: MOD_UI_UNAVAILABLE })
    return this.modSurface.call(op, request)
  }

  refreshModUi(): void {
    this.modSurface?.refreshEnabled()
  }

  async reloadPlugins(): Promise<boolean> {
    const query = await this.ensureQuery()
    if (!query) return false
    try {
      const result = await query.reloadPlugins()
      this.emit({ type: 'session_commands', commands: sdkSlashCommands(result.commands, this.terminalSlashCommands) })
      if (result.error_count > 0) {
        this.emit({ type: 'plugin_notice', kind: 'toast', plugin: 'Claude Code', text: `${result.error_count} plugin error(s) on reload; run /plugin for details`, level: 'error' })
      }
      return true
    } catch {
      return false
    }
  }

  dequeueMessage(clientMessageId: string): boolean {
    if (this.queuedUserMessages.dequeue(clientMessageId)) return true
    const idx = this.pendingInlineNotifications.findIndex((p) => p.clientMessageId === clientMessageId)
    if (idx !== -1) return this.pendingInlineNotifications.splice(idx, 1).length > 0
    return this.bridge?.dequeue(clientMessageId) ?? false
  }

  getPendingInteractions(): AgentEvent[] {
    const events: AgentEvent[] = []
    for (const p of this.pendingPermissions.values()) events.push(p.event)
    for (const q of this.pendingQuestions.values()) events.push(q.event)
    for (const a of this.pendingPlanApprovals.values()) events.push(a.event)
    for (const e of this.pendingElicitations.values()) events.push(e.event)
    return events
  }

  onEvent(handler: (event: AgentEvent) => void): () => void {
    this.eventListeners.add(handler)
    return () => { this.eventListeners.delete(handler) }
  }

  onProviderSessionId(handler: (id: string) => void): () => void {
    this.providerSessionIdListeners.add(handler)
    return () => { this.providerSessionIdListeners.delete(handler) }
  }

  onPermissionModeApplied(handler: (mode: PermissionMode) => void): () => void {
    this.permissionModeAppliedListeners.add(handler)
    return () => { this.permissionModeAppliedListeners.delete(handler) }
  }

  getCurrentProviderSessionId(): string | null {
    return this.providerSessionId
  }

  hasActiveBackgroundTasks(): boolean {
    if ((this.activeBackgroundTasks?.size ?? 0) > 0) return true
    const sid = this._lastStartOpts?.sessionId
    return sid ? hasRunningDownloadTasks(sid) : false
  }

  hasScheduledWakeups(): boolean {
    return this.sessionSchedules.hasPending
  }

  private emit(rawEvent: AgentEvent): void {
    for (const event of this.goalTracker.reconcile(rawEvent)) this.emitOne(event)
  }

  private emitOne(event: AgentEvent): void {
    // Only init names the terminal-bound commands; a plugin reload's list is tagged with them.
    if (event.type === 'session_init') this.terminalSlashCommands = event.session.terminalSlashCommands
    // A revival must not start back in the directory the agent just left.
    if (event.type === 'working_directory_changed' && this._lastStartOpts) {
      this._lastStartOpts = { ...this._lastStartOpts, cwd: event.cwd }
    }
    if (
      this.stagedProviderSessionId
      && (event.type === 'content_delta' || event.type === 'message_complete' || event.type === 'message_interrupted')
    ) {
      this.commitProviderSessionId(this.stagedProviderSessionId)
    }
    if ((event.type === 'message_complete' || event.type === 'message_interrupted') && event.metadata?.modelUsage && Object.keys(event.metadata.modelUsage).length > 0) {
      this.modelUsageBaseline = event.metadata.modelUsage
    }
    if (event.type === 'permission_request') {
      log.info('[ClaudeBackend.emit] permission_request listeners=%d requestId=%s', this.eventListeners.size, event.request.requestId)
    }
    // The CLI reports its effective mode in every turn's init and in a status after
    // each change — including a fallback it picks itself (auto unavailable for the
    // model). The stream is ordered, so the latest report is the truth.
    const reportedMode = event.type === 'session_init'
      ? event.session.permissionMode
      : event.type === 'status_indicator' ? event.permissionMode : undefined
    if (reportedMode) this.syncReportedPermissionMode(reportedMode)
    for (const cb of this.eventListeners) {
      try { cb(event) } catch (err) { log.warn('[ClaudeBackend] event listener error:', err) }
    }
    if (
      event.type === 'message_complete' ||
      event.type === 'message_interrupted' ||
      event.type === 'message_error'
    ) {
      const mid = (event as { messageId?: string }).messageId ?? this.currentMessageId
      // The turn is over: the latch has served its purpose and must not leak
      // into the next one (see beginTurn).
      this.beginTurn()
      const resolve = this.turnResolves.get(mid)
      if (resolve) {
        resolve()
        this.turnResolves.delete(mid)
      }
      // Queued sends are released on the terminal event rather than from
      // send(): a continuation turn ends without any send() to flush from. A
      // consumed tag that iterateMessages has not drained yet (a queued-turn
      // echo, or a task notification) means that input is already in the SDK
      // and its turn has not opened. A steer splits at consume time and
      // discards its own tag; the moved resolver keeps the queue closed.
      if (this.turnResolves.size === 0 && (this.bridge?.consumedTags.length ?? 0) === 0) {
        this.queuedUserMessages.flush()
      }
    }
  }
}
