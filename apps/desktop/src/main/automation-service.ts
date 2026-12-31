import log from './logger'
import type { AgentService } from './agent/agent-service'
import {
  getAutomation,
  listDueAutomations,
  updateAutomationRunStatus,
  updateAutomation as dbUpdateAutomation,
  computeNextRunAt,
  clearStaleRunningAutomations,
  recordAutomationFailure,
  resetAutomationFailures,
  nextAutomationRunAfter,
  onAutomationsChanged,
} from './db/db-automations'
import type { AwakeClock } from './awake-clock'
import type { BotRoutineRunner } from './bots/bot-routines'
import type { BrowserWindow } from 'electron'
import type { Automation, AgentEvent, AutomationRunStatus } from '@superone/shared/agent-types'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import { buildWebhookTriggerPrompt, type WebhookTriggerInput } from '@superone/runtime/webhooks'
import { DueTimer, isMisfire, type TickWindow } from '@superone/runtime/automations'

/** A bot routine is switched off after this many failed runs in a row. */
export const BOT_ROUTINE_MAX_FAILURES = 10
/** A run cut short by sleep is tried again this long after the machine settles. */
const SLEEP_RETRY_MS = 60_000

export interface AutomationRunEvent {
  automationId: string
  status: AutomationRunStatus
  sessionId?: string
  error?: string
  /** Owning project path so sidebars can ignore unrelated runs. */
  projectPath?: string
}

/** How one run ended. */
export interface AutomationRunResult {
  status: Extract<AutomationRunStatus, 'completed' | 'error' | 'skipped'>
  sessionId?: string
}

/** Payload for AUTOMATIONS_CHANGED — list create/update/delete. */
export interface AutomationsListChangedEvent {
  /** When set, only sidebars for this project need to re-list. Omit = refresh all. */
  projectPath?: string
}

/** Singleton bound from main so MCP handlers can notify without importing BrowserWindow. */
let boundService: AutomationService | null = null

export function bindAutomationService(service: AutomationService): void {
  boundService = service
}

/** Broadcast list mutation so open sidebars re-fetch (MCP + IPC + one-time disable). */
export function notifyAutomationsListChanged(projectPath?: string): void {
  boundService?.notifyListChanged(projectPath)
}

/** Run an automation now on the bound scheduler, for a node client's `automation.runNow`. */
export function runAutomationNow(automationId: string): Promise<AutomationRunResult> {
  if (!boundService) throw new Error('automation service is not bound')
  return boundService.runNow(automationId)
}

export function triggerAutomationFromWebhook(
  input: WebhookTriggerInput,
): Promise<{ status: 'started' | 'queued' | 'skipped' | 'error'; reason?: string; sessionId?: string }> {
  if (!boundService) return Promise.resolve({ status: 'error', reason: 'automation_service_unavailable' })
  return boundService.triggerFromWebhook(input)
}

export class AutomationService {
  private readonly timer = new DueTimer({
    tick: (window) => this.checkDue(window),
    nextDueAfter: (after) => nextAutomationRunAfter(after),
    onError: (err) => log.error('[AutomationService] scheduler error:', err),
  })
  private unsubscribeStore: (() => void) | null = null
  private runningAutomations = new Set<string>()
  private pendingWebhookTriggers = new Map<string, WebhookTriggerInput>()
  private mainWindow: BrowserWindow | null = null
  private agentService: AgentService | null = null
  private botRoutines: BotRoutineRunner | null = null
  private awake: AwakeClock | null = null

  /** Bot routines (docs/features/bots.md): run by the bot runner, gated on a full wake. */
  setBotRoutines(runner: BotRoutineRunner, awake: AwakeClock): void {
    this.botRoutines = runner
    this.awake = awake
  }

  setMainWindow(window: BrowserWindow): void {
    this.mainWindow = window
  }

  setAgentService(agentService: AgentService): void {
    this.agentService = agentService
  }

  /** Tell renderers the automation list for a project (or all) may have changed. */
  notifyListChanged(projectPath?: string): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      const event: AutomationsListChangedEvent = projectPath ? { projectPath } : {}
      this.mainWindow.webContents.send(AgentIpcChannels.AUTOMATIONS_CHANGED, event)
    }
  }

  start(): void {
    if (this.unsubscribeStore) return
    log.info('[AutomationService] starting scheduler')
    try {
      const cleared = clearStaleRunningAutomations()
      if (cleared > 0) {
        log.warn(`[AutomationService] cleared ${cleared} stale running automation(s)`)
      }
    } catch (e) {
      log.error('[AutomationService] failed to clear stale running automations:', e)
    }
    this.unsubscribeStore = onAutomationsChanged(() => this.timer.poke())
    this.timer.start()
  }

  /** Re-arm after the machine wakes: timers do not advance while it sleeps. */
  poke(): void {
    this.timer.poke()
  }

  stop(): void {
    log.info('[AutomationService] stopping scheduler')
    this.timer.stop()
    this.unsubscribeStore?.()
    this.unsubscribeStore = null
    this.runningAutomations.clear()
    this.pendingWebhookTriggers.clear()
  }

  async triggerFromWebhook(
    input: WebhookTriggerInput,
  ): Promise<{ status: 'started' | 'queued' | 'skipped' | 'error'; reason?: string; sessionId?: string }> {
    const automation = getAutomation(input.automationId)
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
    const webhookTrigger: import('@superone/shared/agent-types').WebhookTriggerMessageMeta = {
      automationId: automation.id,
      automationName: automation.name,
      webhookId: input.webhookId,
      webhookName: input.webhookName,
      ...(input.sessionKey ? { sessionKey: input.sessionKey } : {}),
      deliveryId: input.deliveryId,
      receivedAt: input.receivedAt,
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
    }
    let resolveSessionId!: (sid: string | undefined) => void
    const sessionIdPromise = new Promise<string | undefined>((resolve) => {
      resolveSessionId = resolve
    })
    let settledSessionId = false
    const reportSessionId = (sid: string | undefined) => {
      if (settledSessionId) return
      settledSessionId = true
      clearTimeout(timeout)
      resolveSessionId(sid)
    }
    const timeout = setTimeout(() => reportSessionId(undefined), 5_000)
    timeout.unref?.()
    this.executeAutomation(automation, {
      promptOverride,
      userMessageContent: [{ type: 'text', text: automation.prompt }],
      webhookTrigger,
      onSessionCreated: reportSessionId,
    }).then((result) => {
      reportSessionId(result.sessionId)
    }).catch((err) => {
      reportSessionId(undefined)
      log.error(`[AutomationService] webhook execution failed for ${automation.id}:`, err)
    })
    const sessionId = await sessionIdPromise
    return { status: 'started', ...(sessionId ? { sessionId } : {}) }
  }

  /** Run now and settle with how the run ended. */
  async runNow(automationId: string): Promise<AutomationRunResult> {
    const automation = getAutomation(automationId)
    if (!automation) throw Object.assign(new Error(`Automation not found: ${automationId}`), { code: 'not_found' })
    if (this.runningAutomations.has(automationId)) {
      throw Object.assign(new Error(`Automation already running: ${automationId}`), { code: 'failed_precondition' })
    }
    return this.executeAutomation(automation)
  }

  /** One scheduler tick. Exposed for tests. */
  async checkDue(window: TickWindow = { now: Date.now(), previous: Number.NEGATIVE_INFINITY }): Promise<void> {
    const dueAutomations = listDueAutomations(new Date(window.now).toISOString())
    let awake: boolean | undefined
    for (const automation of dueAutomations) {
      if (this.runningAutomations.has(automation.id)) continue
      if (isMisfire(automation.nextRunAt, window)) {
        log.info(`[AutomationService] skipping missed run: ${automation.id} (${automation.name}) nextRunAt=${automation.nextRunAt}`)
        this.settleRun(automation, 'skipped')
        this.broadcastEvent({ automationId: automation.id, status: 'skipped', projectPath: automation.projectPath })
        continue
      }
      if (automation.botId) {
        // Off, paused, or the bot is gone: the routine waits, it is not run.
        if (!this.botRoutines?.mayStart(automation)) continue
        // Scheduled bot work starts only in a full wake that has settled.
        awake ??= (await this.awake?.isFullyAwake()) ?? true
        if (!awake) continue
      }
      log.info(`[AutomationService] triggering due automation: ${automation.id} (${automation.name}) nextRunAt=${automation.nextRunAt ?? 'none'}`)
      this.executeAutomation(automation).catch((err) => {
        log.error(`[AutomationService] execution failed for ${automation.id}:`, err)
      })
    }
  }

  private async executeAutomation(
    automation: Automation,
    runInput?: {
      promptOverride?: string
      userMessageContent?: import('@superone/shared/agent-types').ContentBlock[]
      webhookTrigger?: import('@superone/shared/agent-types').WebhookTriggerMessageMeta
      onSessionCreated?: (sessionId: string) => void
    },
  ): Promise<AutomationRunResult> {
    if (!this.agentService) {
      log.error('[AutomationService] agentService not set')
      return { status: 'error' }
    }

    if (automation.botId) return this.executeBotRoutine(runInput?.promptOverride ? { ...automation, prompt: runInput.promptOverride } : automation)

    const effectivePrompt = runInput?.promptOverride ?? automation.prompt

    return this.withLifecycle(automation, async () => {
      // Unified SessionManager path for all harnesses (claude / codex / acp / opencode).
      // Codex historically returns after send starts (no turn-complete wait);
      // other harnesses wait for message_complete / error on the session.
      if (automation.agentConfig.type === 'codex') {
        const result = await this.agentService!.runAutomationSession(automation.projectPath, {
          content: effectivePrompt,
          userMessageContent: runInput?.userMessageContent,
          webhookTrigger: runInput?.webhookTrigger,
          agentConfig: automation.agentConfig,
          automationId: automation.id,
          automationName: automation.name,
          onSessionCreated: runInput?.onSessionCreated,
        })
        return result.sessionId
      }

      let sdkSessionId: string | undefined
      let unsub: (() => void) | undefined
      let resolveCompletion!: () => void
      try {
        const completionPromise = new Promise<void>((resolve, reject) => {
          resolveCompletion = resolve
          unsub = this.agentService!.addEventSubscriber((event: AgentEvent) => {
            if (!sdkSessionId && event.type === 'session_init' && event.session?.sessionId && event.projectPath === automation.projectPath) {
              sdkSessionId = event.session.sessionId
            }
            if (sdkSessionId && event.sessionId === sdkSessionId) {
              if (event.type === 'message_complete' || event.type === 'message_interrupted') resolve()
              else if (event.type === 'message_error') reject(new Error('Agent message error'))
            }
          })
        })

        const result = await this.agentService!.runAutomationSession(automation.projectPath, {
          content: effectivePrompt,
          userMessageContent: runInput?.userMessageContent,
          webhookTrigger: runInput?.webhookTrigger,
          agentConfig: automation.agentConfig,
          automationId: automation.id,
          automationName: automation.name,
          onSessionCreated: (sid) => {
            sdkSessionId = sid
            runInput?.onSessionCreated?.(sid)
          },
        })
        if (result.sessionId) sdkSessionId = result.sessionId
        if (result.completed) resolveCompletion()

        await completionPromise
        return sdkSessionId
      } finally {
        unsub?.()
      }
    })
  }

  private async withLifecycle(
    automation: Automation,
    runner: () => Promise<string | undefined>,
  ): Promise<AutomationRunResult> {
    this.runningAutomations.add(automation.id)
    updateAutomationRunStatus(automation.id, 'running')
    this.broadcastEvent({
      automationId: automation.id,
      status: 'running',
      projectPath: automation.projectPath,
    })

    let sessionId: string | undefined
    try {
      sessionId = await runner()
      this.settleRun(automation, 'completed', sessionId)
      this.broadcastEvent({
        automationId: automation.id,
        status: 'completed',
        sessionId,
        projectPath: automation.projectPath,
      })
      this.notifySessionsChanged()
      log.info(`[AutomationService] completed automation: ${automation.name} (session: ${sessionId})`)
      return { status: 'completed', sessionId }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err)
      log.error(`[AutomationService] error in automation ${automation.id}:`, errorMsg)
      this.settleRun(automation, 'error', sessionId)
      this.broadcastEvent({
        automationId: automation.id,
        status: 'error',
        error: errorMsg,
        projectPath: automation.projectPath,
      })
      return { status: 'error', sessionId }
    } finally {
      this.runningAutomations.delete(automation.id)
      const queued = this.pendingWebhookTriggers.get(automation.id)
      if (queued) {
        this.pendingWebhookTriggers.delete(automation.id)
        void this.triggerFromWebhook(queued)
      }
    }
  }

  /**
   * A bot's routine: never overlaps itself, waits for its turn to end on every
   * harness, is skipped (not queued) when its Home Thread is not free, retried
   * when sleep cut it short, and switched off after ten failures in a row.
   */
  private async executeBotRoutine(automation: Automation): Promise<AutomationRunResult> {
    const runner = this.botRoutines
    if (!runner) return { status: 'error' }
    this.runningAutomations.add(automation.id)
    updateAutomationRunStatus(automation.id, 'running')
    this.broadcastEvent({ automationId: automation.id, status: 'running', projectPath: automation.projectPath })
    const startedAt = Date.now()
    try {
      const outcome = await runner.run(automation)
      if (outcome.status === 'skipped') {
        log.info('[AutomationService] skipped bot routine %s: %s', automation.name, outcome.reason)
        this.settleRun(automation, 'skipped')
        this.broadcastEvent({ automationId: automation.id, status: 'skipped', projectPath: automation.projectPath })
        return { status: 'skipped' }
      }
      if (outcome.status === 'completed') {
        resetAutomationFailures(automation.id)
        this.settleRun(automation, 'completed', outcome.sessionId)
        this.broadcastEvent({ automationId: automation.id, status: 'completed', sessionId: outcome.sessionId, projectPath: automation.projectPath })
        this.notifySessionsChanged()
        return { status: 'completed', sessionId: outcome.sessionId }
      }
      return this.botRoutineFailed(automation, startedAt, outcome.error ?? 'The run failed.', outcome.sessionId)
    } catch (err) {
      return this.botRoutineFailed(automation, startedAt, err instanceof Error ? err.message : String(err))
    } finally {
      this.runningAutomations.delete(automation.id)
      const queued = this.pendingWebhookTriggers.get(automation.id)
      if (queued) {
        this.pendingWebhookTriggers.delete(automation.id)
        void this.triggerFromWebhook(queued)
      }
    }
  }

  private botRoutineFailed(automation: Automation, startedAt: number, error: string, sessionId?: string): AutomationRunResult {
    if (this.awake?.sleptSince(startedAt)) {
      // Cut short by sleep: tried again once the machine is fully awake, not counted.
      log.info('[AutomationService] bot routine %s was cut by sleep; retrying', automation.name)
      updateAutomationRunStatus(automation.id, 'error', sessionId, new Date(Date.now() + SLEEP_RETRY_MS).toISOString())
      this.broadcastEvent({ automationId: automation.id, status: 'error', error, projectPath: automation.projectPath })
      return { status: 'error', sessionId }
    }
    const failures = recordAutomationFailure(automation.id)
    this.settleRun(automation, 'error', sessionId)
    if (failures >= BOT_ROUTINE_MAX_FAILURES) {
      log.warn('[AutomationService] switching off bot routine %s after %d failures', automation.name, failures)
      dbUpdateAutomation(automation.id, { enabled: false })
      this.notifyListChanged(automation.projectPath)
    }
    this.broadcastEvent({ automationId: automation.id, status: 'error', error, projectPath: automation.projectPath })
    return { status: 'error', sessionId }
  }

  private settleRun(automation: Automation, status: AutomationRunResult['status'], sessionId?: string): void {
    const nextRunAt = computeNextRunAt(automation.schedule, new Date())
    updateAutomationRunStatus(automation.id, status, sessionId, nextRunAt ?? null)
    if (automation.schedule.type === 'one-time' && !nextRunAt) {
      dbUpdateAutomation(automation.id, { enabled: false })
      this.notifyListChanged(automation.projectPath)
    }
  }

  private broadcastEvent(event: AutomationRunEvent): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(AgentIpcChannels.AUTOMATIONS_EVENT, event)
    }
  }

  private notifySessionsChanged(): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(AgentIpcChannels.SESSIONS_CHANGED)
    }
  }
}
