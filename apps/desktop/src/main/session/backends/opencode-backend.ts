import type { Part } from '@opencode-ai/sdk/v2'
import { app } from 'electron'
import { join } from 'node:path'
import type {
  AgentEvent,
  AskUserQuestionRequest,
  ContextUsageInfo,
  McpServerInfo,
  MessageMetadata,
  PermissionMode,
  PermissionRequest,
  QuestionAnnotations,
  RewindFilesResult,
  SandboxInfo,
  SendMessageRequest,
} from '@superone/shared/agent-types'
import { buildAgentErrorInfo } from '@superone/shared/agent-error'
import log from '../../logger'
import { DEADLINE_EXCEEDED, INTERRUPT_CANCEL_TIMEOUT_MS, withDeadline } from '../../promise-deadline'
import { resolveComputerUseGrant, rejectComputerUseGrant } from '../../computer-use/grant-request'
import { gateTerminalTabsCall } from '../../mcp/terminal-tabs-harness-gate'
import { gateAutomationCall } from '../../mcp/automation-harness-gate'
import { dispatchOpenCodeRequest } from '../../opencode/opencode-command'
import { openCodeSteerWasRejected } from '@superone/opencode/steer-rejection'
import {
  commonPrefixLength,
  mapOpenCodePermissionRequest,
  mapOpenCodeQuestionRequest,
  openCodeAssistantMetadata,
  openCodeErrorMessage,
  openCodeToolInput,
  openCodeToolName,
  readOpenCodeConfig,
  routeOpenCodeTodoEvent,
  isOpenCodeTerminalTabsPermission,
  openCodeAutomationToolName,
  textFromOpenCodePart,
} from '@superone/opencode/event-helpers'
import {
  createOpenCodeRuntime,
  type OpenCodeRuntime,
  type OpenCodeRuntimeConfig,
  type OpenCodeRuntimeEvent,
  type OpenCodeRuntimeOptions,
} from '../../opencode/opencode-runtime'
import { OpenCodeV2TurnTranslator, type OpenCodeV2TurnAction } from '@superone/opencode/opencode-v2-event-map'
import {
  TaskNotificationFlush,
  TaskNotificationQueue,
  taskNotificationRequest,
} from '../task-notification-queue'
import { QueuedUserMessageQueue } from '../queued-user-message-queue'
import { OpenCodeSessionState } from './opencode-session-state'
import { rememberOpenCodeTurnSelection, settleOpenCodeDispatch } from './opencode-turn-dispatch'
import type { BackendCommand, BackendStartOptions, HarnessId, SendDelivery, SessionBackend, TaskNotificationInjectResult } from '../types'

type OpenCodeRuntimeFactory = (opts: OpenCodeRuntimeOptions) => Promise<OpenCodeRuntime>

let runtimeFactory: OpenCodeRuntimeFactory = createOpenCodeRuntime

export function setOpenCodeRuntimeFactory(factory: OpenCodeRuntimeFactory | null): void {
  runtimeFactory = factory ?? createOpenCodeRuntime
}

export class OpenCodeBackend implements SessionBackend {
  readonly kind: HarnessId = 'opencode'
  private runtime: OpenCodeRuntime | null = null
  private runtimePromise: Promise<OpenCodeRuntime> | null = null
  private runtimeAbortController: AbortController | null = null
  private runtimeEpoch = 0
  private opts: BackendStartOptions | null = null
  private config: OpenCodeRuntimeConfig = {}
  private permissionMode: PermissionMode = 'default'
  private started = false
  private disposed = false
  private terminalPermissionAbort = new AbortController()
  private interrupted = false
  private currentMessageId: string | null = null
  private activeTurn: { messageId: string; resolve: () => void } | null = null
  private steeringAdmissions = 0
  private readonly pendingSteerInputs = new Set<string>()
  private readonly deliveredInputs = new Set<string>()
  private deferredCompletion: { messageId: string } | null = null
  private inputAdmission: ReturnType<typeof dispatchOpenCodeRequest> | null = null
  private preparingInput = false
  private readonly steerCheckpoints: AgentEvent[] = []
  private catalogRefresh: Promise<{ opencode: import('@superone/shared/agent-types').OpenCodeResources } | null> | null = null
  private readonly nativeState = new OpenCodeSessionState(() => this.runtime, (event) => this.emit(event))
  listInbox = () => this.nativeState.listInbox()
  async reconnect() { if (!this.runtime?.reconnect) return false; await this.runtime.reconnect(); return true }
  cancelInbox = (id: string, assertControl: () => void) => this.nativeState.cancelInbox(id, assertControl)
  async updateInbox(id: string, delivery: 'steer' | 'queue', assertControl: () => void) {
    await this.runtime?.waitForConnection?.()
    const item = (await this.nativeState.listInbox()).find((item) => item.id === id)
    if (!item) throw new Error('This input is no longer pending')
    assertControl()
    let adopted: string | null = null
    if (delivery === 'steer' && !this.isTurnBusy()) {
      this.preparingInput = true
      try { await this.runtime?.prepareTurn?.(); assertControl(); this.nativeState.appendInput(item); adopted = this.adoptInboxTurn(id) }
      finally { this.preparingInput = false }
    }
    let submitted = false
    try { await this.nativeState.updateInbox(id, delivery, () => { assertControl(); submitted = true }) }
    catch (error) {
      if (adopted && (!submitted || openCodeSteerWasRejected(error))) this.fail(adopted, openCodeErrorMessage(error))
      else if (adopted && this.currentMessageId === adopted) this.emit({ type: 'content_delta', messageId: adopted,
        delta: { type: 'notice', id: 'inbox-delivery', level: 'error', text: 'Pending input delivery could not be confirmed. Stop the turn to cancel execution; the input was not resent.' } })
      throw error
    }
  }
  /** Host-held follow-ups; V2 can explicitly admit one as a native steer. */
  private readonly pendingQueued = new QueuedUserMessageQueue({
    isBusy: () => this.isTurnBusy(),
    isAlive: () => this.started && !this.disposed,
    emit: (event) => this.emit(event),
    send: (request, delivery) => this.send(request, delivery),
    warn: (message, err) => log.warn(`[OpenCodeBackend] ${message}:`, err),
  })
  private readonly pendingTaskNotifications = new TaskNotificationQueue()
  /** Overridden by Session → Session.send / _sendChain for idle flushes. */
  private taskNotificationSender: (content: string) => Promise<void> = (content) =>
    this.send(taskNotificationRequest(content))
  private readonly taskNotificationFlush = new TaskNotificationFlush(
    this.pendingTaskNotifications,
    {
      isBusy: () => this.isTurnBusy(),
      isAlive: () => this.started && !this.disposed,
      send: (content) => this.taskNotificationSender(content),
    },
    {
      logLabel: 'OpenCodeBackend',
      warn: (message) => log.warn(message),
    },
  )
  private terminalMessageId: string | null = null
  private messageRoleById = new Map<string, 'user' | 'assistant'>()
  private partById = new Map<string, Part>()
  private emittedTextByPartId = new Map<string, string>()
  private completedToolIds = new Set<string>()
  private capturedUserMessageIds = new Set<string>()
  private latestMetadata: MessageMetadata | undefined
  private lastContextTokens = 0
  private activeCompaction: { preTokens: number; startedAt: number } | null = null
  private pendingPermissions = new Map<string, { request: PermissionRequest; event: AgentEvent }>()
  private pendingQuestions = new Map<string, { request: AskUserQuestionRequest; event: AgentEvent }>()
  private readonly v2Turn = new OpenCodeV2TurnTranslator({
    contextWindow: (model) => this.runtime?.models.find((candidate) => candidate.id === model)?.contextWindow,
  })
  private listeners = new Set<(event: AgentEvent) => void>()
  private providerSessionListeners = new Set<(id: string) => void>()
  private permissionModeListeners = new Set<(mode: PermissionMode) => void>()

  hasActiveRuntime(): boolean {
    return Boolean(this.runtime || this.runtimePromise)
  }

  async releaseRuntime(_reason: 'idle'): Promise<void> {
    if (this.isTurnBusy() || this.pendingQueued.size > 0) return
    if (this.getPendingInteractions().length > 0) return
    await this.closeRuntime()
  }

  async start(opts: BackendStartOptions): Promise<void> {
    if (this.disposed) throw new Error('OpenCodeBackend already disposed')
    this.opts = opts
    this.config = readOpenCodeConfig(opts.config)
    this.permissionMode = opts.permissionMode
    this.started = true
    try {
      await this.ensureRuntime()
    } catch (error) {
      this.started = false
      throw error
    }
  }

  async rebuild(opts: BackendStartOptions): Promise<void> {
    await this.closeRuntime()
    this.disposed = false
    this.started = false
    await this.start(opts)
  }

  prewarm(opts: BackendStartOptions): void {
    if (this.disposed) return
    this.opts = opts
    this.config = readOpenCodeConfig(opts.config)
    this.permissionMode = opts.permissionMode
    void this.ensureRuntime().catch((error) => log.debug('[OpenCodeBackend] prewarm failed:', error))
  }

  private async ensureRuntime(): Promise<OpenCodeRuntime> {
    if (this.runtime) return this.runtime
    if (this.runtimePromise) return this.runtimePromise
    if (!this.opts) throw new Error('OpenCodeBackend not configured')
    const epoch = this.runtimeEpoch
    const abortController = new AbortController()
    this.runtimeAbortController = abortController
    const opts = this.opts
    const promise = runtimeFactory({
      signal: abortController.signal,
      sessionId: opts.sessionId,
      cwd: opts.cwd,
      providerSessionId: opts.providerSessionId,
      permissionMode: this.permissionMode,
      config: typeof app?.getPath === 'function' ? { ...this.config, serviceHome: join(app.getPath('userData'), 'opencode-services') } : this.config,
      systemPromptAppend: opts.systemPromptAppend,
      onEvent: (event) => { if (epoch === this.runtimeEpoch && !this.disposed) this.routeEvent(event) },
    }).then(async (runtime) => {
      if (this.disposed || epoch !== this.runtimeEpoch) {
        await runtime.close().catch(() => undefined)
        throw new Error('OpenCode runtime initialization was superseded')
      }
      this.runtime = runtime
      opts.providerSessionId = runtime.sessionId
      for (const callback of this.providerSessionListeners) callback(runtime.sessionId)
      this.emit({ type: 'provider_session_id', providerSessionId: runtime.sessionId })
      this.publishRuntimeCatalog(runtime)
      for (const event of runtime.snapshotEvents) this.routeEvent(event)
      return runtime
    }).finally(() => {
      if (this.runtimePromise === promise) this.runtimePromise = null
      if (this.runtimeAbortController === abortController) this.runtimeAbortController = null
    })
    this.runtimePromise = promise
    return promise
  }

  bindTaskNotificationSend(send: (content: string) => Promise<void>): void {
    this.taskNotificationSender = send
  }

  /**
   * Mid-turn queue only. Idle synthetic turns are owned by Session.send.
   * OpenCode has no mid-turn inject API.
   */
  async injectTaskNotification(content: string): Promise<TaskNotificationInjectResult> {
    if (!this.started || this.disposed) return 'deferred'
    const text = content.trim()
    if (!text) return 'deferred'
    if (this.activeTurn) {
      this.pendingTaskNotifications.enqueue(text)
      return 'deferred'
    }
    return 'unhandled'
  }

  private flushPendingTaskNotifications(): void {
    this.taskNotificationFlush.flush()
  }

  /**
   * Busy from the first synchronous line of `send()`, so a queued message cannot
   * slip into the window before `await ensureRuntime()` assigns `activeTurn`.
   */
  private isTurnBusy(): boolean {
    return this.preparingInput || this.currentMessageId !== null || this.activeTurn !== null || this.steeringAdmissions > 0
  }

  private beginTurn(messageId: string) {
    this.resetTurnState()
    this.terminalPermissionAbort.abort()
    this.terminalPermissionAbort = new AbortController()
    this.currentMessageId = messageId
    this.interrupted = false
    this.emit({ type: 'message_start', message: { id: messageId, role: 'assistant', status: 'streaming', content: [], createdAt: new Date().toISOString(), providerId: 'opencode' } })
    this.emit({ type: 'status_change', status: 'streaming' })
  }

  private adoptInboxTurn(id: string) {
    const messageId = `opencode_${crypto.randomUUID()}`
    this.beginTurn(messageId)
    this.v2Turn.adoptInbox(id)
    void new Promise<void>((resolve) => { this.activeTurn = { messageId, resolve } }).then(() => {
      if (this.currentMessageId !== messageId) return
      this.currentMessageId = null
      this.activeTurn = null
      this.runtime?.finishTurn?.()
      this.resetTurnState()
      this.pendingQueued.flush()
      this.flushPendingTaskNotifications()
    })
    return messageId
  }

  async send(request: SendMessageRequest, delivery?: SendDelivery): Promise<void> {
    if (!this.started || this.disposed) throw new Error('OpenCodeBackend not started')
    if (this.pendingQueued.intercept(request, delivery)) return
    if (this.isTurnBusy()) throw new Error('OpenCodeBackend already has an active turn')
    this.preparingInput = true
    try { if (this.catalogRefresh) await this.catalogRefresh; if (this.runtime?.waitForConnection) await this.runtime.waitForConnection() }
    finally { this.preparingInput = false }
    if (this.disposed) throw new Error('OpenCodeBackend closed during runtime recovery')
    const messageId = request.assistantMessageId ?? `opencode_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    this.beginTurn(messageId)
    const transport = new AbortController()
    try {
      const runtime = await this.ensureRuntime()
      const turnComplete = new Promise<void>((resolve) => { this.activeTurn = { messageId, resolve } })
      await runtime.prepareTurn?.(request.clientMessageId, { ...delivery, signal: transport.signal })
      if (request.content.trim() === '/compact') {
        const usage = await runtime.getContextUsage().catch(() => null)
        this.activeCompaction = { preTokens: usage?.totalTokens ?? this.lastContextTokens, startedAt: Date.now() }
        this.emit({ type: 'status_indicator', indicator: 'compacting' })
      }
      const turn = rememberOpenCodeTurnSelection(request, this.opts)
      this.inputAdmission = dispatchOpenCodeRequest(runtime, turn, runtime.prepareTurn ? undefined : delivery?.onInputAccepted)
      await settleOpenCodeDispatch(this.inputAdmission, turnComplete, {
        native: !!runtime.prepareTurn,
        isCurrent: () => this.currentMessageId === messageId && this.runtime === runtime && !this.disposed,
        syncSettings: () => this.syncNativeSettings(runtime, request.agent),
        onLocal: content => { this.emit({ type: 'slash_command_output', messageId, content }); this.complete(messageId) },
      })
    } catch (error) {
      if (this.activeCompaction) {
        this.activeCompaction = null
        this.emit({
          type: 'status_indicator',
          indicator: null,
          compactResult: 'failed',
          compactError: error instanceof Error ? error.message : String(error),
        })
      }
      if (this.interrupted) this.complete(messageId, true)
      else this.fail(messageId, error instanceof Error ? error.message : String(error))
    } finally {
      transport.abort()
      const activeTurn = this.activeTurn as { messageId: string; resolve: () => void } | null
      if (activeTurn?.messageId === messageId) this.activeTurn = null
      this.terminalPermissionAbort.abort()
      this.currentMessageId = null
      this.inputAdmission = null
      this.runtime?.finishTurn?.()
      this.resetTurnState()
      // User-typed messages outrank host task notifications.
      if (this.steeringAdmissions === 0) this.pendingQueued.flush()
      this.flushPendingTaskNotifications()
    }
  }

  async interrupt(): Promise<void> {
    this.terminalPermissionAbort.abort()
    this.interrupted = true
    this.pendingQueued.clear()
    for (const requestId of [...this.pendingPermissions.keys()]) this.respondToPermission(requestId, false)
    for (const requestId of [...this.pendingQuestions.keys()]) this.dismissQuestion(requestId)
    // The terminal event below is what releases the UI, so the provider cancel
    // must never be able to hold it hostage.
    const cancelled = this.runtime
      ? await withDeadline(
        this.runtime.cancel().catch((error) => log.debug('[OpenCodeBackend] interrupt failed:', error)),
        INTERRUPT_CANCEL_TIMEOUT_MS,
      )
      : undefined
    if (cancelled === DEADLINE_EXCEEDED) {
      log.warn('[OpenCodeBackend] runtime.cancel() did not answer within %dms; settling the turn locally', INTERRUPT_CANCEL_TIMEOUT_MS)
    }
    if (this.currentMessageId) this.complete(this.currentMessageId, true)
  }

  private async closeRuntime(): Promise<void> {
    this.terminalPermissionAbort.abort()
    this.runtimeEpoch += 1
    const pending = this.runtimePromise
    const abortController = this.runtimeAbortController
    const runtime = this.runtime
    this.runtimePromise = null
    this.runtimeAbortController = null
    this.runtime = null
    this.nativeState.reset()
    this.pendingPermissions.clear()
    this.pendingQuestions.clear()
    abortController?.abort()
    if (runtime) await runtime.close().catch((error) => log.debug('[OpenCodeBackend] runtime close failed:', error))
    if (pending) await pending.catch(() => null)
  }

  private invalidateRuntime(): void {
    this.terminalPermissionAbort.abort()
    const runtime = this.runtime
    this.runtime = null
    this.nativeState.reset()
    this.runtimeEpoch += 1
    if (runtime) void runtime.close().catch((error) => log.debug('[OpenCodeBackend] invalid runtime close failed:', error))
  }

  async close(): Promise<void> {
    this.disposed = true
    this.started = false
    this.taskNotificationFlush.dispose()
    if (this.currentMessageId) this.complete(this.currentMessageId, true)
    await this.closeRuntime()
    this.listeners.clear()
    this.providerSessionListeners.clear()
    this.permissionModeListeners.clear()
  }

  async setModel(model: string): Promise<void> {
    if (this.opts) this.opts.model = model
    await this.runtime?.setModel(model)
  }

  async setTitle(title: string): Promise<void> {
    await this.runtime?.setTitle(title)
  }

  async setSessionMode(_modeId: string): Promise<void> {}

  /** Session only admits `default` here; it clears a legacy Plan seed before the runtime starts. */
  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.permissionMode = mode
    if (this.opts) this.opts.permissionMode = mode
  }

  async setSandbox(_sandboxInfo: SandboxInfo): Promise<void> {}

  respondToPermission(
    requestId: string,
    allow: boolean,
    alwaysAllow = false,
    _reason?: string,
    _selectedSuggestions?: number[],
    decision?: 'cancel',
  ): boolean {
    if (decision === 'cancel') {
      if (rejectComputerUseGrant(requestId, 'User cancelled')) return true
    }
    if (resolveComputerUseGrant(requestId, allow, alwaysAllow)) return true
    const pending = this.pendingPermissions.get(requestId)
    if (!pending) return false
    this.pendingPermissions.delete(requestId)
    const reply = decision === 'cancel' || !allow ? 'reject' : alwaysAllow ? 'always' : 'once'
    void this.runtime?.permissionReply(requestId, reply).catch((error) => {
      if (this.currentMessageId) this.fail(this.currentMessageId, openCodeErrorMessage(error))
    })
    this.emit({ type: 'interaction_resolved', interactionType: 'permission', requestId, approved: reply !== 'reject' })
    return true
  }

  respondToQuestion(requestId: string, answers: Record<string, string>, _annotations?: QuestionAnnotations): void {
    const pending = this.pendingQuestions.get(requestId)
    if (!pending) return
    this.pendingQuestions.delete(requestId)
    const values = pending.request.questions.map((question) => {
      const value = answers[question.question] ?? answers[question.header] ?? ''
      return question.multiSelect
        ? value.split(', ').map((item) => item.trim()).filter(Boolean)
        : value ? [value] : []
    })
    void this.runtime?.questionReply(requestId, values).catch((error) => {
      if (this.currentMessageId) this.fail(this.currentMessageId, openCodeErrorMessage(error))
    })
    this.emit({ type: 'interaction_resolved', interactionType: 'question', requestId })
  }

  dismissQuestion(requestId: string): void {
    if (!this.pendingQuestions.delete(requestId)) return
    void this.runtime?.questionReject(requestId).catch((error) => log.debug('[OpenCodeBackend] question reject failed:', error))
    this.emit({ type: 'interaction_resolved', interactionType: 'question', requestId })
  }

  respondToPlanApproval(_requestId: string, _approved: boolean, _feedback?: string): void {}
  async getContextUsage(): Promise<ContextUsageInfo | null> {
    try {
      return await (await this.ensureRuntime()).getContextUsage()
    } catch {
      return null
    }
  }
  async getMcpServerStatus(): Promise<McpServerInfo[]> { return (await this.ensureRuntime()).getMcpServerStatus() }
  async authenticateMcp(serverName: string, assertControl?: () => void): Promise<void> {
    const runtime = await this.ensureRuntime()
    assertControl?.()
    await runtime.authenticateMcp(serverName, assertControl)
    const servers = await runtime.getMcpServerStatus()
    if (this.runtime === runtime && !this.disposed) this.emit({ type: 'mcp_status', servers })
  }
  refreshResources(assertControl?: () => void) {
    if (this.catalogRefresh) return this.catalogRefresh
    if (this.isTurnBusy() || this.pendingPermissions.size || this.pendingQuestions.size) return Promise.reject(new Error('Finish the active OpenCode turn and pending interactions before refreshing catalogs'))
    const refresh = this.ensureRuntime().then(async (runtime) => {
      assertControl?.()
      if (this.disposed || this.isTurnBusy() || this.pendingPermissions.size || this.pendingQuestions.size || runtime.hasPendingAuthentication) throw new Error('Finish the active OpenCode turn and pending interactions before refreshing catalogs')
      if (!runtime.refreshResources) return null
      const priorAgent = runtime.agent
      const resources = await runtime.refreshResources(assertControl)
      if (this.disposed || this.runtime !== runtime) throw new Error('OpenCode runtime closed during catalog refresh')
      this.publishRuntimeCatalog(runtime)
      if (priorAgent !== runtime.agent) this.syncNativeSettings(runtime, priorAgent)
      return { opencode: resources }
    }).finally(() => { this.catalogRefresh = null })
    this.catalogRefresh = refresh
    return refresh
  }
  async rewindFiles(userMessageId: string, opts?: { dryRun?: boolean }): Promise<RewindFilesResult> {
    try {
      const runtime = await this.ensureRuntime()
      const changes = await runtime.diff(userMessageId)
      const result: RewindFilesResult = {
        canRewind: true,
        supportsCodeOnly: false,
        filesChanged: changes.flatMap((change) => change.file ? [change.file] : []),
        insertions: changes.reduce((total, change) => total + change.additions, 0),
        deletions: changes.reduce((total, change) => total + change.deletions, 0),
      }
      if (!opts?.dryRun) await runtime.revert(userMessageId)
      return result
    } catch (error) {
      return { canRewind: false, error: openCodeErrorMessage(error) }
    }
  }
  async reconnectMcp(serverName: string): Promise<void> { await (await this.ensureRuntime()).reconnectMcp(serverName) }
  async toggleMcpServer(serverName: string, enabled: boolean): Promise<void> { await (await this.ensureRuntime()).toggleMcpServer(serverName, enabled) }
  async reloadMcpServers(): Promise<void> { await (await this.ensureRuntime()).reloadMcpServers() }
  async reloadSkills(): Promise<void> {
    if (this.isTurnBusy() || this.pendingPermissions.size || this.pendingQuestions.size) return
    await this.refreshResources()
  }
  async reloadPlugins(): Promise<boolean> { return false }
  dequeueMessage(clientMessageId: string): boolean {
    return this.pendingQueued.dequeue(clientMessageId)
  }

  async handleCommand(cmd: BackendCommand, assertControl?: () => void): Promise<void> {
    if (cmd.kind !== 'opencode.steer_queued') return
    // Initial prompt admission must precede a steer, even when the composer
    // already shows streaming during model/agent setup.
    if (this.inputAdmission) await this.inputAdmission
    await this.runtime?.waitForConnection?.()
    const runtime = this.runtime
    if (!runtime?.steer) throw new Error('This OpenCode runtime does not support native steering')
    if (this.steeringAdmissions > 0) throw new Error('Another OpenCode steering input is being submitted')
    const messageId = this.currentMessageId
    if (!messageId || !this.activeTurn || this.interrupted || this.disposed) throw new Error('Queued message can only steer an active OpenCode turn')
    const taken = this.pendingQueued.take(cmd.clientMessageId)
    if (!taken) throw new Error(`Queued OpenCode message not found: ${cmd.clientMessageId}`)
    this.steeringAdmissions += 1
    let submitted = false
    const consumed = () => {
      if (this.disposed) return
      this.emit({ type: 'queued_message_consumed', clientMessageId: cmd.clientMessageId })
      // Native enqueue can beat the HTTP acknowledgement. Attach its fork
      // anchor only after Session has appended the consumed user bubble.
      for (const event of this.steerCheckpoints.splice(0)) this.emit(event)
    }
    try {
      const inputId = await runtime.steer(taken.request, () => {
        if (this.currentMessageId !== messageId || this.interrupted || this.disposed) throw new Error('OpenCode turn ended before steering submission')
        submitted = true
        taken.delivery?.onInputAccepted()
      }, assertControl)
      this.syncNativeSettings(runtime, taken.request.agent)
      if (this.currentMessageId === messageId && this.terminalMessageId !== messageId && !this.deliveredInputs.has(inputId)) {
        this.pendingSteerInputs.add(inputId)
      }
      consumed()
    } catch (error) {
      if (!submitted || openCodeSteerWasRejected(error)) {
        if (!this.disposed && !this.interrupted) this.pendingQueued.restore(taken)
      } else {
        // A lost response may follow durable admission. Keep the accepted user
        // transcript and remove the retryable queue entry; never auto-resend it.
        consumed()
        throw new Error('OpenCode steering delivery could not be confirmed; the input may have been accepted', { cause: error })
      }
      throw error
    } finally {
      this.steeringAdmissions -= 1
      this.flushDeferredCompletion()
      if (!this.isTurnBusy()) this.pendingQueued.flush()
    }
  }

  private flushDeferredCompletion(): void {
    const deferred = this.deferredCompletion
    if (!deferred || this.steeringAdmissions || this.pendingSteerInputs.size) return
    this.deferredCompletion = null
    this.steerCheckpoints.length = 0
    if (this.currentMessageId === deferred.messageId) this.complete(deferred.messageId)
  }
  getPendingInteractions(): AgentEvent[] {
    return [...this.pendingPermissions.values(), ...this.pendingQuestions.values()].map((entry) => entry.event).concat(this.nativeState.snapshot())
  }
  onEvent(handler: (event: AgentEvent) => void): () => void { this.listeners.add(handler); return () => this.listeners.delete(handler) }
  onProviderSessionId(handler: (id: string) => void): () => void { this.providerSessionListeners.add(handler); return () => this.providerSessionListeners.delete(handler) }
  onPermissionModeApplied(handler: (mode: PermissionMode) => void): () => void { this.permissionModeListeners.add(handler); return () => this.permissionModeListeners.delete(handler) }

  private emit(event: AgentEvent): void {
    for (const listener of this.listeners) listener(event)
  }

  private publishRuntimeCatalog(runtime: OpenCodeRuntime): void {
    this.emit({ type: 'session_agents', agents: runtime.agents, commands: runtime.commands, models: runtime.models,
      runtimeCapabilities: { harnessId: 'opencode', supportsQueuedSteer: !!runtime.steer,
        supportsStreamingToolInput: !!runtime.supportsStreamingToolInput } })
  }

  /**
   * After a dispatch the runtime has applied the turn's agent. A legacy Plan
   * launch has become the native `plan` agent, so the mode retires; the agent is
   * reported only when it differs from what the turn asked for (a seeded or
   * sticky selection).
   */
  private syncNativeSettings(runtime: OpenCodeRuntime, requestedAgent: string | undefined): void {
    if (this.permissionMode !== 'default') {
      this.permissionMode = 'default'
      if (this.opts) this.opts.permissionMode = 'default'
      for (const callback of this.permissionModeListeners) callback('default')
    }
    if (runtime.agent && runtime.agent !== requestedAgent) {
      this.emit({ type: 'agent_setting_change', patch: { openCodeAgentId: runtime.agent } })
    }
  }

  private resetTurnState(): void {
    this.terminalMessageId = null
    this.messageRoleById.clear()
    this.partById.clear()
    this.emittedTextByPartId.clear()
    this.completedToolIds.clear()
    this.capturedUserMessageIds.clear()
    this.latestMetadata = undefined
    this.v2Turn.reset()
    this.pendingSteerInputs.clear()
    this.deliveredInputs.clear()
    this.deferredCompletion = null
    this.steerCheckpoints.length = 0
  }

  private complete(messageId: string, interrupted = false): void {
    if (this.terminalMessageId === messageId) return
    if (!interrupted && !this.interrupted && (this.steeringAdmissions > 0 || this.pendingSteerInputs.size > 0)) {
      this.deferredCompletion = { messageId }
      return
    }
    this.deferredCompletion = null
    this.pendingSteerInputs.clear()
    if (interrupted || this.interrupted) this.steerCheckpoints.length = 0
    this.terminalPermissionAbort.abort()
    this.terminalMessageId = messageId
    this.emit({
      type: interrupted ? 'message_interrupted' : 'message_complete',
      messageId,
      ...(interrupted || !this.latestMetadata ? {} : { metadata: this.latestMetadata }),
    })
    this.emit({ type: 'status_change', status: 'idle' })
    if (this.activeTurn?.messageId === messageId) this.activeTurn.resolve()
  }

  private fail(messageId: string, error: string): void {
    if (this.terminalMessageId === messageId) return
    this.deferredCompletion = null
    this.pendingSteerInputs.clear()
    this.steerCheckpoints.length = 0
    this.terminalPermissionAbort.abort()
    this.terminalMessageId = messageId
    this.emit({ type: 'message_error', messageId, error, errorInfo: buildAgentErrorInfo(error) })
    this.emit({ type: 'status_change', status: 'error' })
    if (this.activeTurn?.messageId === messageId) this.activeTurn.resolve()
  }

  private roleForPart(part: Part): 'user' | 'assistant' | undefined {
    return this.messageRoleById.get(part.messageID) ?? (part.type === 'tool' ? 'assistant' : undefined)
  }

  private emitTextSnapshot(part: Part, messageId: string): void {
    const text = textFromOpenCodePart(part)
    if (text === undefined || this.roleForPart(part) !== 'assistant') return
    const previous = this.emittedTextByPartId.get(part.id) ?? ''
    const latest = previous.length > text.length && previous.startsWith(text) ? previous : text
    const delta = latest.slice(commonPrefixLength(previous, latest))
    this.emittedTextByPartId.set(part.id, latest)
    if (!delta) return
    this.emit({
      type: 'content_delta',
      messageId,
      delta: part.type === 'reasoning'
        ? { type: 'thinking', thinking: delta, startedAt: part.time.start, endedAt: part.time.end }
        : { type: 'text', text: delta },
    })
  }

  /**
   * `terminal_tabs` is left out of the SuperOne allow rules so OpenCode's own
   * permission mode sees it. OpenCode's ask carries no arguments for MCP tools,
   * but the call's input was published before the ask (1.x tool part
   * `state.input`, 2.x `session.tool.called`), so the command is read from
   * there and answered by the host terminal gate. Allow-once only: OpenCode's
   * `always` is name-level.
   */
  private gateHostPermission(
    requestId: string,
    runGate: (sessionId: string, signal: AbortSignal) => Promise<{ status: string }>,
  ): boolean {
    if (!this.opts) return false
    const runtime = this.runtime
    const messageId = this.currentMessageId
    const signal = this.terminalPermissionAbort.signal
    void runGate(this.opts.sessionId, signal).then((auth) => {
      if (signal.aborted || this.runtime !== runtime) return
      const reply = auth.status === 'allowed' ? 'once' : 'reject'
      return runtime?.permissionReply(requestId, reply)
    }).catch((error) => {
      if (!signal.aborted && this.runtime === runtime && messageId && this.currentMessageId === messageId) {
        this.fail(messageId, openCodeErrorMessage(error))
      }
    })
    return true
  }

  private gateTerminalPermission(requestId: string, permission: string, input: Record<string, unknown> | null): boolean {
    if (!isOpenCodeTerminalTabsPermission(permission) || !input) return false
    return this.gateHostPermission(requestId, (sessionId, signal) =>
      gateTerminalTabsCall(sessionId, input, { signal }),
    )
  }

  private gateAutomationPermission(requestId: string, permission: string, input: Record<string, unknown> | null): boolean {
    const toolName = openCodeAutomationToolName(permission)
    if (!toolName || !input) return false
    return this.gateHostPermission(requestId, (sessionId, signal) =>
      gateAutomationCall(sessionId, toolName, input, { signal }),
    )
  }

  /** 1.x: the tool part for `callID` carries the call's arguments. */
  private toolInputForCall(callID: string | undefined): Record<string, unknown> | null {
    if (!callID) return null
    const part = [...this.partById.values()].find((p) => p.type === 'tool' && p.callID === callID)
    return part?.type === 'tool' && 'input' in part.state && part.state.input && typeof part.state.input === 'object'
      ? part.state.input as Record<string, unknown>
      : null
  }

  private addPermission(request: PermissionRequest, permission: string, toolInput: Record<string, unknown> | null): void {
    if (this.gateTerminalPermission(request.requestId, permission, toolInput)) return
    if (this.gateAutomationPermission(request.requestId, permission, toolInput)) return
    if (this.pendingPermissions.has(request.requestId)) return
    const item = { type: 'permission_request', request } as AgentEvent
    this.pendingPermissions.set(request.requestId, { request, event: item })
    this.emit(item)
  }

  private resolvePermission(requestId: string, approved: boolean): void {
    this.pendingPermissions.delete(requestId)
    this.emit({ type: 'interaction_resolved', interactionType: 'permission', requestId, approved })
  }

  private addQuestion(request: AskUserQuestionRequest): void {
    if (this.pendingQuestions.has(request.requestId)) return
    const item = { type: 'ask_user_question', request } as AgentEvent
    this.pendingQuestions.set(request.requestId, { request, event: item })
    this.emit(item)
  }

  private resolveQuestion(requestId: string): void {
    this.pendingQuestions.delete(requestId)
    this.emit({ type: 'interaction_resolved', interactionType: 'question', requestId })
  }

  private compacted(messageId: string | null): void {
    const compaction = this.activeCompaction
    if (compaction && messageId) {
      this.emit({ type: 'slash_command_output', messageId, content: '' })
    }
    this.emit({
      type: 'compact_boundary',
      trigger: compaction ? 'manual' : 'auto',
      preTokens: compaction?.preTokens ?? this.lastContextTokens,
      ...(compaction ? { durationMs: Date.now() - compaction.startedAt } : {}),
    })
    this.emit({ type: 'status_indicator', indicator: null, compactResult: 'success' })
    this.activeCompaction = null
  }

  private applyV2Action(action: OpenCodeV2TurnAction, messageId: string | null): void {
    switch (action.type) {
      case 'agent':
        if (action.event.type === 'checkpoint_captured' && this.steeringAdmissions > 0) {
          this.steerCheckpoints.push(action.event)
          return
        }
        this.emit(action.event)
        return
      case 'step_ended':
        this.latestMetadata = action.metadata
        this.lastContextTokens = action.contextTokens
        return
      case 'permission':
        this.addPermission(action.request, action.permission, action.toolInput)
        return
      case 'permission_resolved':
        this.resolvePermission(action.requestId, action.approved)
        return
      case 'question':
        this.addQuestion(action.request)
        return
      case 'question_resolved':
        this.resolveQuestion(action.requestId)
        return
      case 'compaction_started':
        // Manual `/compact` already raised the indicator in send().
        if (!this.activeCompaction) this.emit({ type: 'status_indicator', indicator: 'compacting' })
        return
      case 'compacted':
        this.compacted(messageId)
        return
      case 'compaction_failed':
        this.activeCompaction = null
        this.emit({ type: 'status_indicator', indicator: null, compactResult: 'failed', compactError: action.error })
        return
      case 'complete':
        if (messageId) this.complete(messageId, action.interrupted)
        return
      case 'fail':
        if (messageId) this.fail(messageId, action.error)
    }
  }

  private emitTool(part: Extract<Part, { type: 'tool' }>, messageId: string): void {
    const status = part.state.status === 'completed' || part.state.status === 'error' ? 'complete' : 'streaming'
    const input = JSON.stringify(openCodeToolInput(part.tool, 'input' in part.state ? part.state.input : {}))
    this.emit({
      type: 'content_delta',
      messageId,
      delta: {
        type: 'tool_use',
        toolName: openCodeToolName(part.tool),
        toolUseId: part.callID,
        input,
        status,
        ...('time' in part.state && part.state.time.start ? { startedAt: part.state.time.start } : {}),
      },
    })
    if (status !== 'complete' || this.completedToolIds.has(part.callID)) return
    this.completedToolIds.add(part.callID)
    const summary = part.state.status === 'completed'
      ? part.state.output
      : part.state.status === 'error' ? part.state.error : ''
    this.emit({
      type: 'content_delta',
      messageId,
      delta: {
        type: 'tool_result',
        toolUseId: part.callID,
        summary,
        isError: part.state.status === 'error',
      },
    })
  }

  private routeEvent(event: OpenCodeRuntimeEvent): void {
    if (event.type === 'runtime.interrupted') {
      if (this.currentMessageId) void this.interrupt()
      return
    }
    if (event.type === 'runtime.connection' || event.type === 'runtime.inbox') { this.nativeState.route(event); return }
    if (event.type === 'runtime.interactions') {
      for (const id of event.properties.resolvedPermissions) if (this.pendingPermissions.delete(id)) this.emit({ type: 'interaction_resolved', interactionType: 'permission', requestId: id })
      for (const id of event.properties.resolvedForms) this.resolveQuestion(id)
      return
    }
    if (event.type === 'runtime.resources') {
      if (this.runtime) this.publishRuntimeCatalog(this.runtime)
      return
    }
    const messageId = this.currentMessageId
    if (event.type === 'runtime.error') {
      if (messageId) this.fail(messageId, event.properties.message)
      else this.emit({ type: 'status_change', status: 'error' })
      this.invalidateRuntime()
      return
    }
    if (event.type === 'v2') {
      const native = event.event
      if (native.type === 'session.execution.started') this.deferredCompletion = null
      if (native.type === 'session.inbox.enqueued' && this.steeringAdmissions > 0 && native.data.item.type === 'user') {
        this.pendingSteerInputs.add(native.data.inboxID)
      }
      if (native.type === 'session.inbox.delivered') {
        this.deliveredInputs.add(native.data.inboxID)
        this.pendingSteerInputs.delete(native.data.inboxID)
      }
      if (native.type === 'session.inbox.cancelled') { this.pendingSteerInputs.delete(native.data.inboxID); this.flushDeferredCompletion() }
      for (const action of this.v2Turn.apply(event.event, messageId, event.replay)) this.applyV2Action(action, messageId)
      return
    }
    if (routeOpenCodeTodoEvent(event, (item) => this.emit(item))) return

    if (event.type === 'message.updated') {
      const info = event.properties.info
      this.messageRoleById.set(info.id, info.role)
      if (info.role === 'user' && messageId && !this.capturedUserMessageIds.has(info.id)) {
        this.capturedUserMessageIds.add(info.id)
        this.emit({
          type: 'checkpoint_captured',
          messageId,
          checkpointId: info.id,
          resumePointId: info.id,
        })
      }
      if (info.role === 'assistant' && messageId) {
        this.latestMetadata = openCodeAssistantMetadata(info)
        const total = info.tokens.total
          ?? info.tokens.input + info.tokens.output + info.tokens.reasoning + info.tokens.cache.read + info.tokens.cache.write
        this.emit({
          type: 'message_usage',
          messageId,
          inputTokens: info.tokens.input + info.tokens.cache.read + info.tokens.cache.write,
          outputTokens: info.tokens.output + info.tokens.reasoning,
          contextTokens: total,
          contextWindow: this.runtime?.models.find(
            (model) => model.id === `${info.providerID}/${info.modelID}`,
          )?.contextWindow,
          costUsd: info.cost,
        })
        this.lastContextTokens = total
        for (const part of this.partById.values()) {
          if (part.messageID === info.id) this.emitTextSnapshot(part, messageId)
        }
      }
      return
    }

    if (event.type === 'message.removed') {
      this.messageRoleById.delete(event.properties.messageID)
      return
    }

    if (event.type === 'message.part.updated' && messageId) {
      const part = event.properties.part
      this.partById.set(part.id, part)
      this.emitTextSnapshot(part, messageId)
      if (part.type === 'tool' && this.roleForPart(part) === 'assistant') this.emitTool(part, messageId)
      return
    }

    if (event.type === 'message.part.delta' && messageId) {
      const part = this.partById.get(event.properties.partID)
      if (!part || this.roleForPart(part) !== 'assistant' || (part.type !== 'text' && part.type !== 'reasoning')) return
      const delta = event.properties.delta
      if (!delta) return
      const nextText = `${this.emittedTextByPartId.get(part.id) ?? part.text}${delta}`
      this.emittedTextByPartId.set(part.id, nextText)
      this.partById.set(part.id, { ...part, text: nextText })
      this.emit({
        type: 'content_delta',
        messageId,
        delta: part.type === 'reasoning'
          ? { type: 'thinking', thinking: delta, startedAt: part.time.start, endedAt: part.time.end }
          : { type: 'text', text: delta },
      })
      return
    }

    if (event.type === 'permission.asked') {
      const callID = event.properties.tool?.callID
      this.addPermission(mapOpenCodePermissionRequest({
        id: event.properties.id,
        permission: event.properties.permission,
        patterns: event.properties.patterns,
        metadata: event.properties.metadata,
        always: event.properties.always,
        toolUseId: callID,
      }), event.properties.permission, this.toolInputForCall(callID))
      return
    }

    if (event.type === 'permission.v2.asked') {
      const callID = event.properties.source?.callID
      this.addPermission(mapOpenCodePermissionRequest({
        id: event.properties.id,
        permission: event.properties.action,
        patterns: event.properties.resources,
        metadata: event.properties.metadata,
        always: event.properties.save,
        toolUseId: callID,
      }), event.properties.action, this.toolInputForCall(callID))
      return
    }

    if (event.type === 'permission.replied' || event.type === 'permission.v2.replied') {
      this.resolvePermission(event.properties.requestID, event.properties.reply !== 'reject')
      return
    }

    if (event.type === 'question.asked' || event.type === 'question.v2.asked') {
      this.addQuestion(mapOpenCodeQuestionRequest({ id: event.properties.id, questions: event.properties.questions }))
      return
    }

    if (event.type === 'question.replied' || event.type === 'question.rejected'
      || event.type === 'question.v2.replied' || event.type === 'question.v2.rejected') {
      this.resolveQuestion(event.properties.requestID)
      return
    }

    if (event.type === 'session.status') {
      const status = event.properties.status
      if (status.type === 'busy') this.emit({ type: 'status_change', status: 'streaming' })
      if (status.type === 'retry') {
        this.emit({ type: 'status_change', status: 'streaming' })
        this.emit({ type: 'api_retry', attempt: status.attempt, delayMs: Math.max(0, status.next - Date.now()), message: status.message })
      }
      if (status.type === 'idle' && messageId) this.complete(messageId)
      return
    }

    if (event.type === 'session.idle') {
      if (messageId) this.complete(messageId)
      return
    }

    if (event.type === 'session.compacted') {
      this.compacted(messageId)
      return
    }

    if (event.type === 'session.error') {
      if (messageId) this.fail(messageId, openCodeErrorMessage(event.properties.error))
    }
  }
}
