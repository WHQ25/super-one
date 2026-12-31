/**
 * Node automation scheduler + executor.
 *
 * Wakes for due rows (skipping runs missed by over a minute), spawns a session marked automation-owned, sends the prompt
 * via sendWithoutLease (no desktop control lease), awaits turn completion,
 * then updates last_run_* / next_run_at (disables one-time schedules).
 */

import type { AgentRunConfig, CodexPermissionPreset } from '@superone/shared/agent-types'
import { botRoutineTurnText, botRunSummary, buildBotNoticeMessage } from '@superone/shared/bot'
import { codexPresetForPermissionMode } from '@superone/shared/harness/harness-sandbox'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import type { SessionRuntime } from '../session/session-runtime'
import type { NodeSessionRecord } from '../session/types'
import { computeNextRunAt } from './schedule'
import { DueTimer, isMisfire, type TickWindow } from './scheduler'
import type { AutomationRecord, AutomationStore } from './store'
import { resolveAutomationWorktree } from './worktree'
import { buildWebhookTriggerPrompt, type WebhookTriggerInput } from '../webhooks'

const DEFAULT_TURN_TIMEOUT_MS = 30 * 60_000
const POLL_STATUS_MS = 100
/** A bot's turn has no deadline: an approval in it waits however long it takes (desktop parity). */
const NO_DEADLINE_MS = Number.POSITIVE_INFINITY

export interface AutomationServiceDeps {
  store: AutomationStore
  sessions: SessionRuntime
  /** Resolve absolute project path for session cwd / validation. */
  resolveProjectPath: (projectId: string) => string | null
  onWebhookSessionCreated?: (input: WebhookTriggerInput, sessionId: string) => void
  pollIntervalMs?: number
  turnTimeoutMs?: number
  /** Optional logger (defaults to console). */
  log?: {
    info: (...args: unknown[]) => void
    error: (...args: unknown[]) => void
  }
}

export function harnessFromConfig(config: AgentRunConfig): string {
  return config.type
}

/** What a run config asks of the session it starts; a config naming no permission mode runs with every permission. */
export function turnOptionsFromConfig(config: AgentRunConfig): {
  model?: string | null
  effort?: string | null
  permissionMode?: string | null
  /** Codex reads a preset, not a mode: the one a named permission mode stands for. */
  permissionPreset?: CodexPermissionPreset
  sandboxMode?: string | null
  apiProviderId?: string | null
} {
  if (config.type === 'codex') {
    const effort = config.effort ?? config.reasoningEffort ?? null
    const permissionMode =
      config.permissionMode
      ?? config.permissionPreset
      ?? 'full-access'
    return {
      model: config.model ?? null,
      effort,
      permissionMode,
      ...(config.permissionMode ? { permissionPreset: codexPresetForPermissionMode(config.permissionMode) } : {}),
      sandboxMode: null,
      apiProviderId: config.apiProviderId ?? null,
    }
  }
  if (config.type === 'claude') {
    return {
      model: config.model ?? null,
      effort: config.effort ?? null,
      permissionMode: config.permissionMode ?? 'bypassPermissions',
      sandboxMode: config.sandboxMode ?? 'off',
      apiProviderId: config.apiProviderId ?? null,
    }
  }
  // acp / opencode
  return {
    model: config.model ?? null,
    effort: config.effort ?? null,
    permissionMode: config.permissionMode ?? 'bypassPermissions',
    sandboxMode: null,
    apiProviderId: config.apiProviderId ?? null,
  }
}

export class AutomationService {
  private stopped = true
  private unsubscribeStore: (() => void) | null = null
  private readonly runningAutomations = new Set<string>()
  private readonly pendingWebhookTriggers = new Map<string, WebhookTriggerInput>()
  private readonly timer: DueTimer
  private readonly turnTimeoutMs: number
  private readonly log: NonNullable<AutomationServiceDeps['log']>

  constructor(private readonly deps: AutomationServiceDeps) {
    this.turnTimeoutMs = deps.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS
    this.log = deps.log ?? {
      info: (...args) => console.info('[AutomationService]', ...args),
      error: (...args) => console.error('[AutomationService]', ...args),
    }
    this.timer = new DueTimer({
      tick: (window) => this.checkDueAutomations(window),
      nextDueAfter: (after) => this.deps.store.nextRunAfter(after),
      maxWaitMs: deps.pollIntervalMs,
      onError: (err) => this.log.error('scheduler error:', err),
    })
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.log.info('starting scheduler')
    try {
      const cleared = this.deps.store.clearStaleRunning?.() ?? 0
      if (cleared > 0) {
        this.log.info(`cleared ${cleared} stale running automation(s)`)
      }
    } catch (e) {
      this.log.error('failed to clear stale running automations:', e)
    }
    this.unsubscribeStore = this.deps.store.onChange(() => this.timer.poke())
    this.timer.start()
  }

  stop(): void {
    this.stopped = true
    this.log.info('stopping scheduler')
    this.timer.stop()
    this.unsubscribeStore?.()
    this.unsubscribeStore = null
    this.runningAutomations.clear()
    this.pendingWebhookTriggers.clear()
  }

  async triggerFromWebhook(
    input: WebhookTriggerInput,
  ): Promise<{ status: 'started' | 'queued' | 'skipped' | 'error'; reason?: string; sessionId?: string }> {
    if (this.stopped) return { status: 'error', reason: 'stopped' }
    const automation = this.deps.store.get(input.automationId)
    if (!automation) return { status: 'error', reason: 'not_found' }
    if (!automation.enabled) return { status: 'skipped', reason: 'disabled' }
    if (this.runningAutomations.has(automation.id)) {
      if (input.concurrency === 'queue-latest') {
        this.pendingWebhookTriggers.set(automation.id, input)
        return { status: 'queued' }
      }
      return { status: 'skipped', reason: 'already_running' }
    }
    const promptOverride = buildWebhookTriggerPrompt(automation.prompt, input)
    type TriggerOutcome = { status: 'started' | 'skipped' | 'error'; sessionId?: string; reason?: string }
    let resolveOutcome!: (outcome: TriggerOutcome) => void
    const outcomePromise = new Promise<TriggerOutcome>((resolve) => {
      resolveOutcome = resolve
    })
    let settledOutcome = false
    const reportOutcome = (outcome: TriggerOutcome) => {
      if (settledOutcome) return
      settledOutcome = true
      clearTimeout(timeout)
      resolveOutcome(outcome)
    }
    const timeout = setTimeout(() => reportOutcome({ status: 'started' }), 5_000)
    timeout.unref?.()
    this.executeAutomation(automation, promptOverride, {
      userMessageContent: [{ type: 'text', text: automation.prompt }],
      webhookTrigger: {
        automationId: automation.id,
        automationName: automation.name,
        webhookId: input.webhookId,
        webhookName: input.webhookName,
        ...(input.sessionKey ? { sessionKey: input.sessionKey } : {}),
        deliveryId: input.deliveryId,
        receivedAt: input.receivedAt,
        ...(input.summary ? { summary: input.summary } : {}),
        ...(input.payload !== undefined ? { payload: input.payload } : {}),
      },
    }, (sid) => {
      this.deps.onWebhookSessionCreated?.(input, sid)
      reportOutcome({ status: 'started', sessionId: sid })
    }).then((result) => {
      if (result.status === 'skipped') {
        reportOutcome({ status: 'skipped', reason: 'already_running' })
      } else if (result.status === 'error') {
        reportOutcome({ status: 'error', reason: 'execution_failed' })
      } else {
        reportOutcome({ status: 'started', ...(result.sessionId ? { sessionId: result.sessionId } : {}) })
      }
    }).catch((err) => {
      const reason = err instanceof Error ? err.message : String(err)
      reportOutcome({ status: 'error', reason })
      if (!this.stopped) this.log.error(`webhook execution failed for ${automation.id}:`, err)
    })
    return outcomePromise
  }

  /** Immediate run (RPC automation.runNow). Reuses execute path. */
  async runNow(automationId: string): Promise<{ sessionId?: string; status: string }> {
    const automation = this.deps.store.get(automationId)
    if (!automation) {
      throw Object.assign(new Error(`Automation not found: ${automationId}`), { code: 'not_found' })
    }
    if (this.runningAutomations.has(automationId)) {
      throw Object.assign(new Error(`Automation already running: ${automationId}`), {
        code: 'failed_precondition',
      })
    }
    return this.executeAutomation(automation)
  }

  private checkDueAutomations(window: TickWindow): void {
    if (this.stopped) return
    try {
      const due = this.deps.store.listDue(new Date(window.now).toISOString())
      for (const automation of due) {
        if (this.stopped) return
        if (this.runningAutomations.has(automation.id)) continue
        if (isMisfire(automation.nextRunAt, window)) {
          this.log.info(`skipping missed run of automation ${automation.id} (due ${automation.nextRunAt})`)
          this.settleRun(automation, 'skipped')
          continue
        }
        // Skip rows whose project no longer exists on this node.
        if (!this.deps.resolveProjectPath(automation.projectId)) continue
        this.executeAutomation(automation).catch((err) => {
          if (this.stopped) return
          this.log.error(`execution failed for ${automation.id}:`, err)
        })
      }
    } catch (e) {
      if (this.stopped) return
      // Ignore races where the host closed SQLite before stop() completed.
      const msg = e instanceof Error ? e.message : String(e)
      if (/not open|database is closed/i.test(msg)) return
      this.log.error('checkDueAutomations error:', e)
    }
  }

  private async executeAutomation(
    automation: AutomationRecord,
    promptOverride?: string,
    webhookExtras?: {
      userMessageContent: import('@superone/shared/agent-types').ContentBlock[]
      webhookTrigger: import('@superone/shared/agent-types').WebhookTriggerMessageMeta
    },
    onSessionCreated?: (sessionId: string) => void,
  ): Promise<{ sessionId?: string; status: string }> {
    if (this.stopped) {
      return { status: 'error' }
    }
    this.runningAutomations.add(automation.id)
    try {
      this.deps.store.updateRunStatus(automation.id, 'running')
    } catch {
      this.runningAutomations.delete(automation.id)
      return { status: 'error' }
    }

    let sessionId: string | undefined
    try {
      if (this.stopped) {
        throw Object.assign(new Error('automation service stopped'), { code: 'failed_precondition' })
      }
      const projectPath = this.deps.resolveProjectPath(automation.projectId)
      if (!projectPath) {
        throw Object.assign(new Error(`project not found: ${automation.projectId}`), {
          code: 'not_found',
        })
      }

      if (automation.botId) {
        const ran = await this.executeBotRoutine(
          promptOverride ? { ...automation, prompt: promptOverride } : automation,
          projectPath,
          onSessionCreated,
          webhookExtras,
        )
        sessionId = ran.sessionId
        if (this.stopped) return { sessionId, status: 'error' }
        this.settleRun(automation, ran.status, sessionId)
        return { sessionId, status: ran.status }
      }

      const harnessId = harnessFromConfig(automation.agentConfig)
      const turnOpts = turnOptionsFromConfig(automation.agentConfig)
      const title = `[Auto] ${automation.name}`
      const resolvedWorktree = await resolveAutomationWorktree(
        projectPath,
        automation.agentConfig.worktree,
        { automationName: automation.name },
      )

      const session = this.deps.sessions.create({
        projectId: automation.projectId,
        harnessId,
        providerId: baseSessionProviderId(harnessId),
        title,
        cwd: resolvedWorktree.cwd,
        model: turnOpts.model,
        effort: turnOpts.effort,
        permissionMode: turnOpts.permissionMode,
        sandboxMode: turnOpts.sandboxMode,
        apiProviderId: turnOpts.apiProviderId,
        controllerClientSessionId: null,
        isAutomation: true,
        automationId: automation.id,
      })
      sessionId = session.sessionId
      onSessionCreated?.(sessionId)

      await this.deps.sessions.sendWithoutLease({
        sessionId: session.sessionId,
        text: promptOverride ?? automation.prompt,
        source: 'automation',
        ...(webhookExtras ? {
          userMessageContent: webhookExtras.userMessageContent,
          webhookTrigger: webhookExtras.webhookTrigger,
        } : {
          automationTrigger: {
            automationId: automation.id,
            automationName: automation.name,
          },
        }),
        model: turnOpts.model,
        effort: turnOpts.effort,
        permissionMode: turnOpts.permissionMode,
        sandboxMode: turnOpts.sandboxMode,
        requestId: `automation-${automation.id}-${Date.now()}`,
      })

      await this.awaitTurnCompletion(session.sessionId)

      if (this.stopped) return { sessionId, status: 'error' }

      this.settleRun(automation, 'completed', sessionId)
      this.log.info(`completed automation: ${automation.name} (session: ${sessionId})`)
      return { sessionId, status: 'completed' }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err)
      if (!this.stopped) {
        this.log.error(`error in automation ${automation.id}:`, errorMsg)
        try {
          this.settleRun(automation, 'error', sessionId)
        } catch {
          /* db may already be closed during shutdown */
        }
      }
      return { sessionId, status: 'error' }
    } finally {
      this.runningAutomations.delete(automation.id)
      const queued = this.pendingWebhookTriggers.get(automation.id)
      if (queued && !this.stopped) {
        this.pendingWebhookTriggers.delete(automation.id)
        void this.triggerFromWebhook(queued)
      }
    }
  }

  private settleRun(automation: AutomationRecord, status: 'completed' | 'error' | 'skipped', sessionId?: string): void {
    const nextRunAt = computeNextRunAt(automation.schedule, new Date())
    this.deps.store.updateRunStatus(automation.id, status, sessionId, nextRunAt ?? null)
    if (automation.schedule.type === 'one-time' && !nextRunAt) this.deps.store.update(automation.id, { enabled: false })
  }

  /** The bot's Home Thread on this node: its newest `home` session in the bot's home project. */
  private homeThread(botId: string, projectId: string): NodeSessionRecord | null {
    return this.deps.sessions.list(projectId).find((session) => session.botOwner?.botId === botId && session.botOwner.role === 'home' && !session.closed) ?? null
  }

  /**
   * A routine of a bot bound to this node (docs/features/bots.md §On a paired
   * node). `home` is a heartbeat: a host turn in the Home Thread, skipped when
   * the thread is busy or waiting on the user. `isolated` runs in a fresh `run`
   * session of the bot and leaves a result row in the Home Thread. Both reach
   * the desktop through the Home Thread's controller, so `notify_user` works
   * while it is connected.
   */
  private async executeBotRoutine(
    automation: AutomationRecord,
    projectPath: string,
    onSessionCreated?: (sessionId: string) => void,
    webhookExtras?: {
      userMessageContent: import('@superone/shared/agent-types').ContentBlock[]
      webhookTrigger: import('@superone/shared/agent-types').WebhookTriggerMessageMeta
    },
  ): Promise<{ sessionId?: string; status: 'completed' | 'error' | 'skipped' }> {
    const botId = automation.botId!
    const home = this.homeThread(botId, automation.projectId)
    const requestId = `automation-${automation.id}-${Date.now()}`
    if (automation.runTarget === 'home') {
      if (!home) throw Object.assign(new Error('The bot has no Home Thread on this node yet.'), { code: 'failed_precondition' })
      if (home.status === 'streaming' || home.pendingInteraction) return { sessionId: home.sessionId, status: 'skipped' }
      onSessionCreated?.(home.sessionId)
      await this.deps.sessions.sendWithoutLease({
        sessionId: home.sessionId,
        text: botRoutineTurnText(automation.name, automation.prompt),
        source: 'task-notification',
        requestId,
        ...(webhookExtras ? { webhookTrigger: webhookExtras.webhookTrigger } : {}),
      })
      await this.awaitTurnCompletion(home.sessionId, NO_DEADLINE_MS)
      const after = this.deps.sessions.get(home.sessionId)
      return { sessionId: home.sessionId, status: after?.status === 'error' ? 'error' : 'completed' }
    }
    const harnessId = harnessFromConfig(automation.agentConfig)
    const turnOpts = turnOptionsFromConfig(automation.agentConfig)
    const run = this.deps.sessions.create({
      projectId: automation.projectId,
      harnessId,
      providerId: baseSessionProviderId(harnessId),
      title: `[Routine] ${automation.name}`,
      cwd: projectPath,
      model: turnOpts.model,
      effort: turnOpts.effort,
      permissionMode: turnOpts.permissionMode,
      // Without it a Codex run takes this node's default preset, whatever the bot's mode is.
      ...(turnOpts.permissionPreset ? { permissionPreset: turnOpts.permissionPreset } : {}),
      sandboxMode: turnOpts.sandboxMode,
      apiProviderId: turnOpts.apiProviderId,
      // The desktop that owns the bot answers its Host Actions (notify_user).
      controllerClientSessionId: home?.controllerClientSessionId ?? null,
      ...(home?.hostActionToolGroups?.length ? { hostActionToolGroups: home.hostActionToolGroups } : {}),
      isAutomation: true,
      automationId: automation.id,
      botOwner: { botId, role: 'run' },
      systemPromptAppend: automation.botPrompt ?? home?.botOwner?.promptAppend ?? null,
    })
    onSessionCreated?.(run.sessionId)
    let status: 'completed' | 'error' = 'completed'
    try {
      await this.deps.sessions.sendWithoutLease({
        sessionId: run.sessionId,
        text: automation.prompt,
        model: turnOpts.model,
        effort: turnOpts.effort,
        permissionMode: turnOpts.permissionMode,
        sandboxMode: turnOpts.sandboxMode,
        requestId,
        ...(webhookExtras ? { userMessageContent: webhookExtras.userMessageContent, webhookTrigger: webhookExtras.webhookTrigger } : {}),
      })
      await this.awaitTurnCompletion(run.sessionId, NO_DEADLINE_MS)
      if (this.deps.sessions.get(run.sessionId)?.status === 'error') status = 'error'
    } catch (err) {
      status = 'error'
      this.log.error(`bot routine ${automation.id} failed:`, err instanceof Error ? err.message : String(err))
    }
    if (home && !this.stopped) {
      const summary = botRunSummary(this.deps.sessions.messages(run.sessionId))
      const notice = buildBotNoticeMessage(
        { kind: 'result', botId, automationId: automation.id, name: automation.name, status, runSessionId: run.sessionId, summary },
        `${automation.name}: ${summary}`,
      )
      // A system row: durable in the Home Thread, never sent to the model.
      this.deps.sessions.publishHarnessEvent(home.sessionId, {
        type: 'user_message_appended',
        message: { ...notice, metadata: { ...notice.metadata, systemNotice: { source: 'bot-routine', level: 'info' } } },
      })
    }
    return { sessionId: run.sessionId, status }
  }

  private async awaitTurnCompletion(sessionId: string, timeoutMs = this.turnTimeoutMs): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (this.stopped) {
        throw Object.assign(new Error('automation service stopped'), { code: 'failed_precondition' })
      }
      const s = this.deps.sessions.get(sessionId)
      if (!s) return
      if (s.status !== 'streaming') return
      await new Promise((r) => setTimeout(r, POLL_STATUS_MS))
    }
    throw Object.assign(new Error(`automation turn timed out for session ${sessionId}`), {
      code: 'failed_precondition',
    })
  }
}
