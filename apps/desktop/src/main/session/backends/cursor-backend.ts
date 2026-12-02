import { attachmentPrompt, buildAttachmentTurn } from '@superone/runtime/session/attachment-turn'
import { McpAppsError, type McpAppsBinding, type McpAppOrigin, type McpAppsProvider } from '@superone/shared/mcp-apps'
import { closeCompatSession, getCompatSession } from '../../mcp-apps/compat-registry'
import { validateTurnAttachments } from '@superone/shared/attachment-validation'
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
import { buildAgentErrorInfo } from '@superone/shared/agent-error'
import {
  buildCursorModelSelection,
  CursorInteractionRegistry,
  cursorPlanFollowUpText,
  mapCursorContextUsageInfo,
  readCursorConfig,
  resolveCursorContextWindow,
  type CursorPlanDecision,
  type CursorRuntimeInteractions,
} from '@superone/cursor'
import log from '../../logger'
import { DEADLINE_EXCEEDED, INTERRUPT_CANCEL_TIMEOUT_MS, withDeadline } from '../../promise-deadline'
import { mapPermissionToCursorLocal } from '../../cursor/cursor-auth'
import {
  getCursorRuntimeFactory,
  prewarmCursorWorkspace,
  type CursorRuntime,
  setCursorRuntimeFactory,
} from '../../cursor/cursor-runtime'
import { getCachedHarnessResources } from '../../db/database'
import { QueuedUserMessageQueue } from '../queued-user-message-queue'
import type { BackendCommand, BackendStartOptions, HarnessId, SendDelivery, SessionBackend, TaskNotificationSendOptions } from '../types'

export { setCursorRuntimeFactory }

/** Resolve ModelSelection from cached Cursor catalog + turn options. */
function resolveCursorModelSelection(input: {
  modelId?: string
  params?: Record<string, string> | null
  effort?: string | null
  fast?: boolean | null
}) {
  if (!input.modelId) return undefined
  const catalog = getCachedHarnessResources('cursor')
  const model = catalog?.models.find((m) => m.id === input.modelId) ?? null
  return buildCursorModelSelection({
    modelId: input.modelId,
    model,
    params: input.params,
    effort: input.effort,
    fast: input.fast,
  })
}

export class CursorBackend implements SessionBackend {
  readonly kind: HarnessId = 'cursor'

  private opts: BackendStartOptions | null = null
  private runtime: CursorRuntime | null = null
  private runtimePromise: Promise<CursorRuntime> | null = null
  private runtimeEpoch = 0
  private permissionMode: PermissionMode = 'default'
  private model: string | undefined
  private effort: string | undefined
  private modelParams: Record<string, string> = {}
  /** Estimated context occupancy after the last completed turn (see CursorTurnUsage). */
  private lastContextTokens = 0
  private started = false
  private disposed = false
  private interrupted = false
  private currentMessageId: string | null = null
  private activeTurn: { messageId: string; resolve: () => void; done: Promise<void> } | null = null
  private terminalMessageId: string | null = null
  private eventListeners = new Set<(event: AgentEvent) => void>()
  private providerSessionListeners = new Set<(id: string) => void>()
  private permissionModeListeners = new Set<(mode: PermissionMode) => void>()
  /**
   * Pending host-driven interactions (questions via SDK customTools, plan
   * approvals from `createPlan`). Owned by the backend, not the runtime, so a
   * plan decision survives the runtime rebuild that approving it triggers.
   */
  private readonly interactions = new CursorInteractionRegistry((event) => this.emit(event))
  /** Session.send bound by `bindTaskNotificationSend`; carries plan decisions back as a host turn. */
  private taskSend: ((content: string, opts?: TaskNotificationSendOptions) => Promise<void>) | null = null
  /** Identity of the send in flight; `interrupt()` flips it so async preparation cannot dispatch. */
  private activeSendOp: { cancelled: boolean } | null = null
  /**
   * Bumped whenever the conversation moves past the plan a decision refers to
   * (new user turn, interrupt, close). Checked when a decision is queued and
   * again when its follow-up is dequeued, so a stale approval can neither
   * rebuild the runtime under a newer turn nor run an implementation turn
   * nobody asked for.
   */
  private planGeneration = 0
  /**
   * Plan-decision follow-ups handed to `Session.send` but not yet consumed by
   * `send()`, keyed by the request's clientMessageId. The chain may run newer
   * turns first, so the mode switch and the staleness check happen when each
   * request is dequeued; every queued decision keeps its own identity until then.
   */
  private planFollowUps = new Map<string, { generation: number; decision: CursorPlanDecision }>()
  /** True while `/compact` is driving `agent.summarize()` and no assistant turn is open. */
  private compacting = false
  /** Set when this compaction already emitted success or failure, so a throw does not emit twice. */
  private sawCompactResult = false
  private readonly queued = new QueuedUserMessageQueue({
    isBusy: () => Boolean(this.activeTurn) || this.compacting,
    isAlive: () => this.opts !== null && !this.disposed,
    emit: (event) => this.emit(event),
    send: (request, delivery) => this.send(request, delivery),
    warn: (message, err) => log.warn(`[CursorBackend] ${message}:`, err),
  })

  async start(opts: BackendStartOptions): Promise<void> {
    if (this.disposed) throw new Error('CursorBackend already disposed')
    this.opts = opts
    this.permissionMode = opts.permissionMode
    this.model = opts.model
    this.effort = opts.effort
    // The occupancy chain follows the session: revived sessions resume from the
    // persisted value, a cleared session starts over from 0.
    if (opts.contextTokens !== undefined) this.lastContextTokens = opts.contextTokens
    this.started = true
    // Do not await Agent.create here — it often takes several seconds (sandbox
    // policy, Statsig, workspace scan). Session.send waits on start() before
    // backend.send can emit message_start / status=streaming, so blocking here
    // leaves the composer looking idle. Kick off create; send() awaits it
    // after those events. rebuild / revive pass waitForRuntime.
    const pending = this.ensureRuntime()
    void pending.catch((error) => log.debug('[CursorBackend] start runtime init failed:', error))
  }

  async rebuild(opts: BackendStartOptions): Promise<void> {
    // Rebuilding an already-closed backend is the supported revival path; a
    // close() that lands while the old runtime is still shutting down is not —
    // disposal is terminal for in-flight work and must not be undone here.
    const revival = this.disposed
    await this.closeRuntime()
    if (!revival && this.disposed) throw new Error('CursorBackend closed during rebuild')
    this.disposed = false
    this.started = false
    await this.start(opts)
    try {
      await this.ensureRuntime()
    } catch (error) {
      this.started = false
      throw error
    }
  }

  prewarm(opts: BackendStartOptions): void {
    if (this.disposed) return
    this.opts = opts
    this.permissionMode = opts.permissionMode
    this.model = opts.model
    this.effort = opts.effort
    // Official API: warm the local executor (rules/skills/MCP/ignore), not Agent.create.
    void prewarmCursorWorkspace({
      sessionId: opts.sessionId,
      cwd: opts.cwd,
      providerSessionId: opts.providerSessionId,
      permissionMode: this.permissionMode,
      sandboxEnabled: opts.sandboxInfo?.enabled ?? false,
      model: this.model ?? opts.model,
      agentName: opts.agentName,
      additionalDirectories: opts.additionalDirectories,
      systemPromptAppend: opts.systemPromptAppend,
      config: opts.config,
      onEvent: () => undefined,
    }).catch((error) => log.debug('[CursorBackend] official workspace prewarm failed:', error))
  }

  hasActiveRuntime(): boolean {
    return Boolean(this.runtime || this.runtimePromise)
  }

  async releaseRuntime(_reason: 'idle'): Promise<void> {
    if (this.activeTurn) return
    await this.closeRuntime()
  }

  private resolveContextWindow(): number {
    const catalog = getCachedHarnessResources('cursor')
    const model = catalog?.models.find((m) => m.id === this.model)
    return resolveCursorContextWindow(this.modelParams.context, model, this.model)
  }

  private async ensureRuntime(): Promise<CursorRuntime> {
    if (this.runtime) return this.runtime
    if (this.runtimePromise) return this.runtimePromise
    if (!this.opts) throw new Error('CursorBackend not configured')
    const epoch = this.runtimeEpoch
    const opts = this.opts
    const modelId = this.model ?? opts.model
    const modelSelection = resolveCursorModelSelection({
      modelId,
      params: this.modelParams,
      effort: this.effort ?? opts.effort,
    })
    const factory = getCursorRuntimeFactory()
    const promise = factory({
      sessionId: opts.sessionId,
      cwd: opts.cwd,
      providerSessionId: opts.providerSessionId,
      permissionMode: this.permissionMode,
      sandboxEnabled: opts.sandboxInfo?.enabled ?? false,
      model: modelId,
      modelSelection,
      agentName: opts.agentName,
      additionalDirectories: opts.additionalDirectories,
      systemPromptAppend: opts.systemPromptAppend,
      config: opts.config,
      interactions: this.runtimeInteractions(),
      onEvent: (event) => {
        if (event.type === 'message_usage' && typeof event.contextTokens === 'number' && event.contextTokens > 0) {
          this.lastContextTokens = event.contextTokens
        }
        if (event.type === 'status_indicator' && event.compactResult) this.sawCompactResult = true
        this.emit(event)
      },
      onProviderSessionId: (id) => {
        opts.providerSessionId = id
        for (const cb of this.providerSessionListeners) cb(id)
      },
    }).then((runtime) => {
      if (this.disposed || epoch !== this.runtimeEpoch) {
        void runtime.close().catch(() => undefined)
        throw new Error('Cursor runtime initialization was superseded')
      }
      this.runtime = runtime
      return runtime
    }).finally(() => {
      if (this.runtimePromise === promise) this.runtimePromise = null
    })
    this.runtimePromise = promise
    return promise
  }

  async send(request: SendMessageRequest, delivery?: SendDelivery): Promise<void> {
    if (!this.started || this.disposed) throw new Error('CursorBackend not started')
    if (this.queued.intercept(request, delivery)) return
    // `/compact` is not a prompt. Local agents call `summarize()` and open no
    // turn, so the model never sees the command.
    if (request.content.trim() === '/compact') {
      if (this.activeTurn) throw new Error('CursorBackend already has an active turn')
      this.compacting = true
      try {
        await this.compactNow()
      } finally {
        this.compacting = false
        this.queued.flush()
      }
      return
    }
    if (this.activeTurn) throw new Error('CursorBackend already has an active turn')

    const messageId = request.assistantMessageId
      ?? `cursor_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    this.currentMessageId = messageId
    this.interrupted = false
    this.terminalMessageId = null
    const op = { cancelled: false }
    this.activeSendOp = op

    this.emit({
      type: 'message_start',
      message: {
        id: messageId,
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'cursor',
      },
    })
    this.emit({ type: 'status_change', status: 'streaming' })

    try {
      const followUp = this.takePlanFollowUp(request)
      if (followUp === 'stale') {
        // The chain ran a newer user turn (or a Stop) between queueing and now;
        // say so instead of implementing a plan the conversation moved past.
        this.emit({
          type: 'content_delta',
          messageId,
          delta: { type: 'text', text: 'Skipped: the plan decision was superseded by a newer message before its follow-up turn started.' },
        })
        this.complete(messageId, false)
        return
      }
      if (followUp?.decision.kind === 'approved' && this.permissionMode === 'plan') {
        // Leaving plan mode rebuilds the runtime. Doing it here — inside the
        // serialized turn — means no other turn can be running underneath.
        // `agent` is Cursor's own ladder id; the renderer's generic `default`
        // that may follow maps to the same SDK config and skips the rebuild.
        try {
          await this.setPermissionMode('agent')
        } catch (error) {
          // Reported by this turn's own fail(); the mode was reverted to plan.
          const detail = error instanceof Error ? error.message : String(error)
          throw new Error(`Could not leave plan mode to implement the approved plan: ${detail}. `
            + 'Send a message such as "Implement the approved plan" to retry.')
        }
      }
      const runtime = await this.ensureRuntime()
      // Stop (or dispose) may have landed while the rebuild / runtime boot above
      // was pending: the turn is already terminal, so settle without dispatching.
      if (op.cancelled || this.disposed) {
        this.complete(messageId, true)
        return
      }
      if (request.model) this.model = request.model
      if (request.effort !== undefined) this.effort = request.effort
      if (request.cursor?.params) this.modelParams = { ...request.cursor.params }
      else if (request.cursor?.fast !== undefined) {
        this.modelParams = { ...this.modelParams, fast: request.cursor.fast ? 'true' : 'false' }
      }
      const selection = resolveCursorModelSelection({
        modelId: this.model,
        params: this.modelParams,
        effort: this.effort,
        fast: request.cursor?.fast,
      })
      if (selection) runtime.setModel(selection)

      // A fresh user turn moots any plan still awaiting a decision; the host
      // follow-up that carries that decision is the one send that keeps it.
      if (request.source !== 'task-notification') {
        this.planGeneration += 1
        this.interactions.cancelPlans('superseded by a new turn')
      }
      let resolveTurn: () => void = () => undefined
      const turnComplete = new Promise<void>((resolve) => { resolveTurn = resolve })
      this.activeTurn = { messageId, resolve: resolveTurn, done: turnComplete }

      validateTurnAttachments(request.images, request.content)
      const turn = buildAttachmentTurn(request.images, { inlineImages: true, requirePaths: true })
      const images = turn.attachments.filter(a => a.inline).map(img => ({ data: img.base64, mimeType: img.mimeType }))

      const force = Boolean(request.force || request.cursor?.force)
      const idempotencyKey = request.clientMessageId
        || request.assistantMessageId
        || messageId
      // The prompt goes to the Cursor agent here; earlier failures never sent it.
      delivery?.onInputAccepted()
      await runtime.send(messageId, attachmentPrompt(request.content, turn.note), {
        images: images.length ? images : undefined,
        force: force || undefined,
        idempotencyKey,
        previousContextTokens: this.lastContextTokens,
      })

      if (this.interrupted) this.complete(messageId, true)
      else this.complete(messageId, false)
      await turnComplete
    } catch (error) {
      if (this.interrupted) this.complete(messageId, true)
      else {
        const message = error instanceof Error ? error.message : String(error)
        // Surface force-recover hint for local busy/wedge failures.
        const busyHint = /busy|AgentBusy|wedged|active run/i.test(message)
          ? ' Use Force recover from Cursor harness settings if the agent is stuck.'
          : ''
        this.fail(messageId, `${message}${busyHint}`)
      }
    } finally {
      this.activeTurn = null
      this.currentMessageId = null
      if (this.activeSendOp === op) this.activeSendOp = null
      this.queued.flush()
    }
  }

  /**
   * Compaction emits its own indicator. A throw before that (cloud, busy, no
   * conversation) still needs a failure, or the composer hears nothing.
   * No assistant turn was opened, so the session leaves streaming from here.
   */
  private async compactNow(): Promise<void> {
    this.sawCompactResult = false
    try {
      const runtime = await this.ensureRuntime()
      await runtime.summarize(this.lastContextTokens)
    } catch (error) {
      if (!this.sawCompactResult) {
        const message = error instanceof Error ? error.message : String(error)
        this.sawCompactResult = true
        this.emit({
          type: 'status_indicator',
          indicator: null,
          compactResult: 'failed',
          compactError: message,
        })
      }
    } finally {
      this.emit({ type: 'status_change', status: 'idle' })
    }
  }

  async interrupt(): Promise<void> {
    this.interrupted = true
    if (this.activeSendOp) this.activeSendOp.cancelled = true
    // Invalidate plan decisions *before* awaiting the provider: the active send
    // may settle while cancel() is still pending, and its continuation must
    // already see the bump. Questions go too — the run stopped waiting on them.
    // Queued follow-up records are kept on purpose: `takePlanFollowUp` needs
    // them to recognise — and skip — the stale requests when the chain gets there.
    this.planGeneration += 1
    this.interactions.cancelAll('interrupted')
    // The terminal event below is what releases the UI, so the provider cancel
    // must never be able to hold it hostage.
    const cancelled = this.runtime
      ? await withDeadline(
        this.runtime.cancel().catch((error) => log.debug('[CursorBackend] interrupt failed:', error)),
        INTERRUPT_CANCEL_TIMEOUT_MS,
      )
      : undefined
    if (cancelled === DEADLINE_EXCEEDED) {
      log.warn('[CursorBackend] runtime.cancel() did not answer within %dms; settling the turn locally', INTERRUPT_CANCEL_TIMEOUT_MS)
    }
    if (this.currentMessageId) this.complete(this.currentMessageId, true)
  }

  private async closeRuntime(): Promise<void> {
    this.runtimeEpoch += 1
    const pending = this.runtimePromise
    this.runtimePromise = null
    const runtime = this.runtime ?? await pending?.catch(() => null) ?? null
    this.runtime = null
    // Questions belong to the run that asked them; plan approvals are post-turn
    // decisions and survive a rebuild (approving one is what triggers it).
    this.interactions.cancelQuestions('runtime closed')
    if (runtime) await runtime.close().catch((error) => log.debug('[CursorBackend] runtime close failed:', error))
    if (this.opts) await closeCompatSession(this.opts.sessionId)
  }

  async close(): Promise<void> {
    this.disposed = true
    this.started = false
    this.queued.clear()
    if (this.activeSendOp) this.activeSendOp.cancelled = true
    if (this.currentMessageId) this.complete(this.currentMessageId, true)
    this.planGeneration += 1
    this.planFollowUps.clear()
    this.interactions.cancelAll('session closed')
    await this.closeRuntime()
    this.eventListeners.clear()
    this.providerSessionListeners.clear()
    this.permissionModeListeners.clear()
  }

  async setModel(model: string): Promise<void> {
    this.model = model
    if (this.opts) this.opts.model = model
    const selection = resolveCursorModelSelection({
      modelId: model,
      params: this.modelParams,
      effort: this.effort,
    })
    if (selection) this.runtime?.setModel(selection)
  }

  async getMcpAppsProvider(binding: McpAppsBinding, origin: McpAppOrigin): Promise<McpAppsProvider> {
    if (binding.session !== this.opts?.sessionId) throw new McpAppsError('invalid', 'MCP App session binding mismatch')
    await this.ensureRuntime()
    const compat = getCompatSession(binding.session)
    if (!compat) throw new McpAppsError('not_connected', 'MCP Apps compatibility client unavailable')
    return compat.provider(binding, origin)
  }

  async setSessionMode(modeId: string): Promise<void> {
    if (modeId === 'plan') await this.setPermissionMode('plan')
    else if (modeId === 'agent' || modeId === 'auto') await this.setPermissionMode('agent')
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    const prevMode = this.permissionMode
    const prev = mapPermissionToCursorLocal(prevMode)
    const next = mapPermissionToCursorLocal(mode)
    this.permissionMode = mode
    if (this.opts) this.opts.permissionMode = mode
    this.runtime?.setPermissionMode(mode)
    for (const listener of this.permissionModeListeners) listener(mode)
    if (
      this.started
      && this.runtime
      && (prev.autoReview !== next.autoReview || prev.mode !== next.mode)
      && this.opts
    ) {
      try {
        await this.rebuild(this.opts)
      } catch (error) {
        this.permissionMode = prevMode
        if (this.opts) this.opts.permissionMode = prevMode
        this.runtime?.setPermissionMode(prevMode)
        for (const listener of this.permissionModeListeners) listener(prevMode)
        await this.reviveAfterFailedRebuild()
        throw error
      }
    }
  }

  async setSandbox(sandboxInfo: SandboxInfo): Promise<void> {
    const prevInfo = this.opts?.sandboxInfo
    const prevEnabled = prevInfo?.enabled ?? false
    if (this.opts) this.opts.sandboxInfo = sandboxInfo
    // Cloud agents ignore sandboxOptions; skip rebuild to avoid billed resume churn.
    if (!this.started || !this.opts || this.runtime?.isCloud) return
    if (prevEnabled === sandboxInfo.enabled) return
    try {
      await this.rebuild(this.opts)
    } catch (error) {
      if (this.opts) this.opts.sandboxInfo = prevInfo
      await this.reviveAfterFailedRebuild()
      throw error
    }
  }

  /** After a failed rebuild(), `started` may be false — revive previous opts if possible. */
  private async reviveAfterFailedRebuild(): Promise<void> {
    if (this.started || this.disposed || !this.opts) return
    try {
      await this.start(this.opts)
      await this.ensureRuntime()
    } catch (error) {
      log.debug('[CursorBackend] revive after failed rebuild failed:', error)
    }
  }

  /**
   * Cursor never raises native tool approvals to the host: the `@cursor/sdk`
   * local executor decides them itself — custom tools are auto-approved, and a
   * native action outside the configured sandbox / auto-review policy is
   * rejected non-interactively ("Local SDK runs cannot request interactive
   * approval") — and cloud runs expose no approval hook at all. So no
   * Cursor-owned `permission_request` ever exists to answer. Host-tool confirms
   * are resolved by `Session` before it gets here.
   */
  respondToPermission(): boolean {
    return false
  }

  respondToQuestion(
    requestId: string,
    answers: Record<string, string>,
    annotations?: QuestionAnnotations,
  ): void {
    this.interactions.respondToQuestion(requestId, answers, annotations)
  }

  dismissQuestion(requestId: string): void {
    this.interactions.dismissQuestion(requestId)
  }

  respondToPlanApproval(requestId: string, approved: boolean, feedback?: string): void {
    this.interactions.respondToPlanApproval(requestId, approved, feedback)
  }

  bindTaskNotificationSend(send: (content: string, opts?: TaskNotificationSendOptions) => Promise<void>): void {
    this.taskSend = send
  }

  /**
   * Bridge handed to the runtime. Questions block the SDK custom-tool call
   * until the user answers; plan approvals are raised after the turn settles
   * and then carried back to Cursor by `applyPlanDecision`.
   */
  private runtimeInteractions(): CursorRuntimeInteractions {
    return {
      askQuestion: (request) => this.interactions.askQuestion(request),
      requestPlanApproval: async (request) => {
        // A run the user interrupted may still settle as `finished`; its plan
        // must not resurface after the interrupt already cleared the UI.
        if (this.interrupted || this.disposed) return { kind: 'cancelled', reason: 'interrupted' }
        const generation = this.planGeneration
        const decision = await this.interactions.requestPlanApproval(request)
        void this.applyPlanDecision(decision, generation).catch((error) => {
          this.reportPlanFollowUpFailure(decision, generation, error)
        })
        return decision
      },
      cancelQuestions: (reason) => this.interactions.cancelQuestions(reason),
    }
  }

  /**
   * Carry a plan decision back to Cursor. The SDK already auto-resolved the
   * `createPlan` call, so the only channel left is a follow-up turn through
   * `Session.send`. Nothing is applied here beyond queueing: the mode switch
   * (approval leaves plan mode) and the final staleness check run in `send()`
   * when the chain dequeues the request, so a newer user turn that was queued
   * ahead can neither be rebuilt underneath nor followed by stale content.
   */
  private async applyPlanDecision(decision: CursorPlanDecision, generation: number): Promise<void> {
    const followUp = cursorPlanFollowUpText(decision)
    if (!followUp || this.disposed) return
    if (this.planGeneration !== generation) {
      log.info('[CursorBackend] plan decision superseded before it was queued; skipping follow-up')
      return
    }
    if (!this.taskSend) throw new Error('no task-notification sender bound')
    // The correlation id is the authorization identity of this decision — the
    // follow-up text is shared by every approval and must never stand in for it.
    const clientMessageId = `cursor-plan-${generation}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    // Consumed by send() when the chain delivers the request — however late, so
    // a stale record is still recognised (and declined) rather than executed as
    // an ordinary host message. Only a failed hand-off drops it early.
    this.planFollowUps.set(clientMessageId, { generation, decision })
    try {
      await this.taskSend(followUp, { clientMessageId })
    } catch (error) {
      this.planFollowUps.delete(clientMessageId)
      throw error
    }
  }

  /**
   * Match a dequeued task-notification against its queued plan follow-up by
   * correlation id. Returns the record when it is still current, `'stale'` when
   * the plan generation moved on while it waited in the chain, `null` for any
   * other send (including host messages that merely read like a follow-up).
   */
  private takePlanFollowUp(
    request: SendMessageRequest,
  ): { generation: number; decision: CursorPlanDecision } | 'stale' | null {
    if (request.source !== 'task-notification' || !request.clientMessageId) return null
    const pending = this.planFollowUps.get(request.clientMessageId)
    if (!pending) return null
    this.planFollowUps.delete(request.clientMessageId)
    return pending.generation === this.planGeneration ? pending : 'stale'
  }

  /**
   * A plan decision whose follow-up could not even be queued must not look
   * settled: the pending prompt is already gone, so raise a transcript-visible
   * error (same `message_error` path as a failed turn) with a manual retry hint.
   * Failures *inside* the follow-up turn (mode rebuild, provider send) are
   * reported by that turn's own `fail()`. Skipped when the conversation has
   * moved past the plan — a stale failure must not mark a newer turn as failed.
   */
  private reportPlanFollowUpFailure(decision: CursorPlanDecision, generation: number, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error)
    log.warn('[CursorBackend] plan decision follow-up failed:', detail)
    if (this.disposed || this.planGeneration !== generation || this.activeTurn) return
    const text = decision.kind === 'approved'
      ? `Cursor did not start the plan implementation: ${detail}. Send a message such as "Implement the approved plan" to retry.`
      : `Cursor did not start the plan revision: ${detail}. Send your feedback as a message to have the plan revised.`
    const messageId = `cursor_plan_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    this.emit({
      type: 'message_start',
      message: {
        id: messageId,
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'cursor',
      },
    })
    this.emit({ type: 'message_error', messageId, error: text, errorInfo: buildAgentErrorInfo(text) })
    this.emit({ type: 'status_change', status: 'error' })
  }

  async getContextUsage(): Promise<ContextUsageInfo | null> {
    if (this.lastContextTokens <= 0) return null
    return mapCursorContextUsageInfo(this.lastContextTokens, {
      maxTokens: this.resolveContextWindow(),
      model: this.model,
    })
  }

  async getMcpServerStatus(): Promise<McpServerInfo[]> {
    try {
      return await (await this.ensureRuntime()).getMcpServerStatus()
    } catch {
      return []
    }
  }

  async rewindFiles(_userMessageId: string, _opts?: { dryRun?: boolean }): Promise<RewindFilesResult> {
    return {
      canRewind: false,
      filesChanged: [],
      insertions: 0,
      deletions: 0,
      error: 'Cursor SDK does not expose host rewindFiles; use SuperOne transcript fork instead.',
    }
  }

  async reconnectMcp(_serverName: string): Promise<void> {
    await this.reloadMcpServers()
  }

  async toggleMcpServer(_serverName: string, _enabled: boolean): Promise<void> {
    await this.reloadMcpServers()
  }

  async reloadMcpServers(): Promise<void> {
    const runtime = await this.ensureRuntime()
    await runtime.reload()
  }

  async reloadSkills(): Promise<void> {
    await this.reloadMcpServers()
  }

  async reloadPlugins(): Promise<boolean> {
    try {
      await (await this.ensureRuntime()).reload()
      return true
    } catch {
      return false
    }
  }

  /**
   * Expire a wedged local run (AgentBusyError recovery) by sending a no-op
   * follow-up with LocalSendOptions.force. Cloud agents have no force path —
   * local.force is ignored and would become a normal billed "Continue" send.
   */
  async forceRecover(message = 'Continue.'): Promise<void> {
    if (!this.started || this.disposed) throw new Error('CursorBackend not started')
    const runtime = await this.ensureRuntime()
    if (runtime.isCloud) {
      throw new Error(
        'Force recover is only available for Cursor local agents. Cloud runs use interrupt/cancel instead.',
      )
    }
    const messageId = `cursor_force_${Date.now()}`
    await runtime.send(messageId, message, {
      force: true,
      idempotencyKey: `force-${messageId}`,
    })
  }

  /**
   * Extra roots apply on the next local create/resume. A live runtime cannot
   * grow `local.dirs`, so the session rebuilds when this returns false.
   * Cloud agents have no extra roots; reporting applied avoids a useless rebuild.
   */
  async setAdditionalDirectories(dirs: string[]): Promise<boolean> {
    if (!this.opts) return true
    this.opts.additionalDirectories = [...dirs]
    if (!this.localDirsApply()) return true
    return !this.runtime && !this.runtimePromise
  }

  private localDirsApply(): boolean {
    if (this.runtime?.isCloud) return false
    if (!this.opts) return false
    const config = readCursorConfig(this.opts.config)
    return config.runtime !== 'cloud' && !this.opts.providerSessionId?.startsWith('bc-')
  }

  dequeueMessage(clientMessageId: string): boolean {
    return this.queued.dequeue(clientMessageId)
  }

  async handleCommand(cmd: BackendCommand): Promise<void> {
    if (cmd.kind !== 'cursor.steer_queued') return
    // Leave the item queued when this run cannot take it. Flush sends it as
    // the next ordinary message. Images are not text, and `steer` is text-only.
    const runtime = this.runtime
    if (this.compacting || !this.activeTurn || this.interrupted || this.disposed || !runtime?.steer) return
    const taken = this.queued.take(cmd.clientMessageId)
    if (!taken) throw new Error(`Queued Cursor message not found: ${cmd.clientMessageId}`)
    const text = taken.request.content.trim()
    if (!text || (taken.request.images?.length ?? 0) > 0) {
      this.queued.restore(taken)
      return
    }
    try {
      const outcome = await runtime.steer(text)
      if (outcome !== 'complete_delivered') {
        this.queued.restore(taken)
        if (!this.activeTurn && !this.compacting && !this.interrupted && !this.disposed) this.queued.flush()
        return
      }
      taken.delivery?.onInputAccepted()
      this.emit({ type: 'queued_message_consumed', clientMessageId: cmd.clientMessageId })
    } catch (error) {
      this.queued.restore(taken)
      throw error
    }
  }

  getPendingInteractions(): AgentEvent[] {
    return this.interactions.pending()
  }

  onEvent(handler: (event: AgentEvent) => void): () => void {
    this.eventListeners.add(handler)
    return () => { this.eventListeners.delete(handler) }
  }

  onProviderSessionId(handler: (id: string) => void): () => void {
    this.providerSessionListeners.add(handler)
    return () => { this.providerSessionListeners.delete(handler) }
  }

  onPermissionModeApplied(handler: (mode: PermissionMode) => void): () => void {
    this.permissionModeListeners.add(handler)
    return () => { this.permissionModeListeners.delete(handler) }
  }

  private emit(event: AgentEvent): void {
    for (const listener of this.eventListeners) listener(event)
  }

  private complete(messageId: string, interrupted = false): void {
    if (this.terminalMessageId === messageId) return
    this.terminalMessageId = messageId
    this.emit({ type: interrupted ? 'message_interrupted' : 'message_complete', messageId })
    this.emit({ type: 'status_change', status: 'idle' })
    if (this.activeTurn?.messageId === messageId) this.activeTurn.resolve()
  }

  private fail(messageId: string, error: string): void {
    if (this.terminalMessageId === messageId) return
    this.terminalMessageId = messageId
    this.emit({ type: 'message_error', messageId, error, errorInfo: buildAgentErrorInfo(error) })
    this.emit({ type: 'status_change', status: 'error' })
    if (this.activeTurn?.messageId === messageId) this.activeTurn.resolve()
  }
}
