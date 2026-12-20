import { existsSync } from 'node:fs'
import { Worker, parentPort } from 'node:worker_threads'
import {
  executeWebhookScriptDirect,
  type WebhookSessionActionHandler,
  type WebhookTriggerHandler,
} from './script-eval'
import {
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  MAX_WEBHOOK_TIMEOUT_MS,
  type WebhookIncomingRequest,
  type WebhookScriptExecutionResult,
  type WebhookScriptOptions,
  type WebhookSessionActionInput,
  type WebhookSessionActionResult,
  type WebhookTriggerCallInput,
  type WebhookTriggerCallResult,
} from './types'

type WorkerInboundMessage =
  | {
      type: 'eval'
      script: string
      request: WebhookIncomingRequest
      secrets: Record<string, string>
      options: WebhookScriptOptions
    }
  | {
      type: 'trigger_result'
      callId: number
      result: WebhookTriggerCallResult
    }
  | {
      type: 'session_result'
      callId: number
      result: WebhookSessionActionResult
    }

type WorkerOutboundMessage =
  | {
      type: 'trigger_call'
      callId: number
      input: WebhookTriggerCallInput
    }
  | {
      type: 'session_call'
      callId: number
      input: WebhookSessionActionInput
    }
  | {
      type: 'eval_result'
      result: WebhookScriptExecutionResult
    }

const MAX_CONCURRENT_WORKERS = 16
const WORKER_RESOURCE_LIMITS = {
  maxOldGenerationSizeMb: 128,
  maxYoungGenerationSizeMb: 32,
  stackSizeMb: 4,
} as const

export class WebhookScriptRunner {
  private readonly activeWorkers = new Set<Worker>()
  private activeDirect = 0

  constructor(private readonly workerScriptPath?: string | null) {}

  async execute(
    script: string,
    request: WebhookIncomingRequest,
    secrets: Record<string, string> = {},
    options: WebhookScriptOptions = {},
    onTrigger?: WebhookTriggerHandler,
    onSessionAction?: WebhookSessionActionHandler,
  ): Promise<WebhookScriptExecutionResult> {
    const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS, MAX_WEBHOOK_TIMEOUT_MS))
    if (this.activeWorkers.size + this.activeDirect >= MAX_CONCURRENT_WORKERS) {
      return {
        ok: false,
        error: 'Too many concurrent webhook executions.',
        reply: { status: 429, body: JSON.stringify({ ok: false, error: 'too_many_inflight_webhooks' }) },
        triggeredTargets: [],
        simulatedTriggers: [],
        logs: [],
        durationMs: 0,
      }
    }
    if (!this.workerScriptPath || !existsSync(this.workerScriptPath)) {
      return this.executeDirectWithTimeout(script, request, secrets, { ...options, timeoutMs }, onTrigger, onSessionAction)
    }

    const startedAt = Date.now()
    return new Promise<WebhookScriptExecutionResult>((resolve) => {
      let settled = false
      const worker = new Worker(this.workerScriptPath!, { resourceLimits: WORKER_RESOURCE_LIMITS })
      this.activeWorkers.add(worker)
      worker.unref?.()

      const finish = (result: WebhookScriptExecutionResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.activeWorkers.delete(worker)
        void worker.terminate()
        resolve(result)
      }

      const timer = setTimeout(() => {
        finish({
          ok: false,
          error: `Webhook script timed out after ${timeoutMs}ms.`,
          reply: { status: 504, body: JSON.stringify({ ok: false, error: 'webhook_script_timeout' }) },
          triggeredTargets: [],
          simulatedTriggers: [],
          logs: [],
          durationMs: Date.now() - startedAt,
        })
      }, timeoutMs)
      timer.unref?.()

      worker.on('message', (msg: WorkerOutboundMessage) => {
        if (msg.type === 'eval_result') {
          finish(msg.result)
          return
        }
        if (msg.type === 'session_call') {
          const handleSession = async () => {
            const fallback = (): WebhookSessionActionResult => {
              if (msg.input.action === 'list') return []
              if (msg.input.action === 'bind') {
                return {
                  ok: true,
                  binding: {
                    key: msg.input.key,
                    sessionId: msg.input.sessionId,
                    ...(msg.input.environmentId ? { environmentId: msg.input.environmentId } : {}),
                  },
                  simulated: true,
                }
              }
              if (msg.input.action === 'unbind') return { ok: true, removed: false, simulated: true }
              return {
                kind: 'session',
                automationId: '',
                ...(msg.input.environmentId ? { environmentId: msg.input.environmentId } : {}),
                sessionKey: msg.input.target,
                status: 'simulated',
              }
            }
            try {
              const result: WebhookSessionActionResult = onSessionAction
                ? await onSessionAction(msg.input)
                : fallback()
              if (!settled) {
                const reply: WorkerInboundMessage = { type: 'session_result', callId: msg.callId, result }
                worker.postMessage(reply)
              }
            } catch (err) {
              if (!settled) {
                const reason = err instanceof Error ? err.message : String(err)
                const errorResult: WebhookSessionActionResult =
                  msg.input.action === 'list'
                    ? []
                    : msg.input.action === 'bind'
                      ? { ok: false, reason }
                      : msg.input.action === 'unbind'
                        ? { ok: false, removed: false }
                        : {
                            kind: 'session',
                            automationId: '',
                            ...(msg.input.environmentId ? { environmentId: msg.input.environmentId } : {}),
                            sessionKey: msg.input.target,
                            status: 'error',
                            reason,
                          }
                const reply: WorkerInboundMessage = { type: 'session_result', callId: msg.callId, result: errorResult }
                worker.postMessage(reply)
              }
            }
          }
          void handleSession()
          return
        }
        if (msg.type === 'trigger_call') {
          const handleTrigger = async () => {
            try {
              const result: WebhookTriggerCallResult = onTrigger
                ? await onTrigger(msg.input)
                : {
                    automationId: msg.input.target,
                    ...(msg.input.environmentId ? { environmentId: msg.input.environmentId } : {}),
                    ...(msg.input.sessionKey ? { sessionKey: msg.input.sessionKey } : {}),
                    status: 'simulated',
                  }
              if (!settled) {
                const reply: WorkerInboundMessage = { type: 'trigger_result', callId: msg.callId, result }
                worker.postMessage(reply)
              }
            } catch (err) {
              if (!settled) {
                const reply: WorkerInboundMessage = {
                  type: 'trigger_result',
                  callId: msg.callId,
                  result: {
                    automationId: msg.input.target,
                    ...(msg.input.environmentId ? { environmentId: msg.input.environmentId } : {}),
                    ...(msg.input.sessionKey ? { sessionKey: msg.input.sessionKey } : {}),
                    status: 'error',
                    reason: err instanceof Error ? err.message : String(err),
                  },
                }
                worker.postMessage(reply)
              }
            }
          }
          void handleTrigger()
        }
      })

      worker.on('error', (err) => {
        finish({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          reply: { status: 500, body: JSON.stringify({ ok: false, error: 'webhook_worker_error' }) },
          triggeredTargets: [],
          simulatedTriggers: [],
          logs: [],
          durationMs: Date.now() - startedAt,
        })
      })

      worker.on('exit', (code) => {
        if (!settled) {
          finish({
            ok: false,
            error: `Webhook worker exited unexpectedly (code ${code}).`,
            reply: { status: 500, body: JSON.stringify({ ok: false, error: 'webhook_worker_exited' }) },
            triggeredTargets: [],
            simulatedTriggers: [],
            logs: [],
            durationMs: Date.now() - startedAt,
          })
        }
      })

      const startMsg: WorkerInboundMessage = {
        type: 'eval',
        script,
        request,
        secrets,
        options: { ...options, timeoutMs },
      }
      worker.postMessage(startMsg)
    })
  }

  dispose(): void {
    for (const worker of this.activeWorkers) {
      void worker.terminate()
    }
    this.activeWorkers.clear()
  }

  private async executeDirectWithTimeout(
    script: string,
    request: WebhookIncomingRequest,
    secrets: Record<string, string>,
    options: WebhookScriptOptions,
    onTrigger?: WebhookTriggerHandler,
    onSessionAction?: WebhookSessionActionHandler,
  ): Promise<WebhookScriptExecutionResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS
    const startedAt = Date.now()
    let timer: ReturnType<typeof setTimeout> | null = null
    this.activeDirect += 1
    try {
      return await Promise.race([
        executeWebhookScriptDirect(script, request, secrets, options, onTrigger, onSessionAction),
        new Promise<WebhookScriptExecutionResult>((resolve) => {
          timer = setTimeout(() => {
            resolve({
              ok: false,
              error: `Webhook script timed out after ${timeoutMs}ms.`,
              reply: { status: 504, body: JSON.stringify({ ok: false, error: 'webhook_script_timeout' }) },
              triggeredTargets: [],
              simulatedTriggers: [],
              logs: [],
              durationMs: Date.now() - startedAt,
            })
          }, timeoutMs)
          timer.unref?.()
        }),
      ])
    } finally {
      this.activeDirect -= 1
      if (timer) clearTimeout(timer)
    }
  }
}

export function startWebhookWorker(): void {
  if (!parentPort) return
  const port = parentPort
  let nextCallId = 1
  const pendingTriggers = new Map<number, (result: WebhookTriggerCallResult) => void>()
  const pendingSessionActions = new Map<number, (result: WebhookSessionActionResult) => void>()

  port.on('message', (msg: WorkerInboundMessage) => {
    if (msg.type === 'trigger_result') {
      const resolver = pendingTriggers.get(msg.callId)
      if (!resolver) return
      pendingTriggers.delete(msg.callId)
      resolver(msg.result)
      return
    }
    if (msg.type === 'session_result') {
      const resolver = pendingSessionActions.get(msg.callId)
      if (!resolver) return
      pendingSessionActions.delete(msg.callId)
      resolver(msg.result)
      return
    }
    if (msg.type === 'eval') {
      const onTrigger: WebhookTriggerHandler | undefined = msg.options.dryRun
        ? undefined
        : (input) => new Promise<WebhookTriggerCallResult>((resolve) => {
            const callId = nextCallId++
            pendingTriggers.set(callId, resolve)
            const out: WorkerOutboundMessage = { type: 'trigger_call', callId, input }
            port.postMessage(out)
          })
      const onSessionAction: WebhookSessionActionHandler | undefined = msg.options.dryRun
        ? undefined
        : (input) => new Promise<WebhookSessionActionResult>((resolve) => {
            const callId = nextCallId++
            pendingSessionActions.set(callId, resolve)
            const out: WorkerOutboundMessage = { type: 'session_call', callId, input }
            port.postMessage(out)
          })
      void executeWebhookScriptDirect(msg.script, msg.request, msg.secrets, msg.options, onTrigger, onSessionAction).then((result) => {
        const out: WorkerOutboundMessage = { type: 'eval_result', result }
        port.postMessage(out)
      })
    }
  })
}
