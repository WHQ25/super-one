import { existsSync } from 'node:fs'
import { Worker, parentPort } from 'node:worker_threads'
import { executeWebhookScriptDirect, type WebhookTriggerHandler } from './script-eval'
import {
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  MAX_WEBHOOK_TIMEOUT_MS,
  type WebhookIncomingRequest,
  type WebhookScriptExecutionResult,
  type WebhookScriptOptions,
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

type WorkerOutboundMessage =
  | {
      type: 'trigger_call'
      callId: number
      input: WebhookTriggerCallInput
    }
  | {
      type: 'eval_result'
      result: WebhookScriptExecutionResult
    }

const MAX_CONCURRENT_WORKERS = 16

export class WebhookScriptRunner {
  private readonly activeWorkers = new Set<Worker>()

  constructor(private readonly workerScriptPath?: string | null) {}

  async execute(
    script: string,
    request: WebhookIncomingRequest,
    secrets: Record<string, string> = {},
    options: WebhookScriptOptions = {},
    onTrigger?: WebhookTriggerHandler,
  ): Promise<WebhookScriptExecutionResult> {
    const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS, MAX_WEBHOOK_TIMEOUT_MS))
    if (!this.workerScriptPath || !existsSync(this.workerScriptPath)) {
      return this.executeDirectWithTimeout(script, request, secrets, { ...options, timeoutMs }, onTrigger)
    }
    if (this.activeWorkers.size >= MAX_CONCURRENT_WORKERS) {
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

    const startedAt = Date.now()
    return new Promise<WebhookScriptExecutionResult>((resolve) => {
      let settled = false
      const worker = new Worker(this.workerScriptPath!)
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
        if (msg.type === 'trigger_call') {
          const handleTrigger = async () => {
            try {
              const result: WebhookTriggerCallResult = onTrigger
                ? await onTrigger(msg.input)
                : { automationId: msg.input.target, status: 'simulated' }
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
  ): Promise<WebhookScriptExecutionResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS
    const startedAt = Date.now()
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      return await Promise.race([
        executeWebhookScriptDirect(script, request, secrets, options, onTrigger),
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
      if (timer) clearTimeout(timer)
    }
  }
}

export function startWebhookWorker(): void {
  if (!parentPort) return
  const port = parentPort
  let nextCallId = 1
  const pendingTriggers = new Map<number, (result: WebhookTriggerCallResult) => void>()

  port.on('message', (msg: WorkerInboundMessage) => {
    if (msg.type === 'trigger_result') {
      const resolver = pendingTriggers.get(msg.callId)
      if (!resolver) return
      pendingTriggers.delete(msg.callId)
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
      void executeWebhookScriptDirect(msg.script, msg.request, msg.secrets, msg.options, onTrigger).then((result) => {
        const out: WorkerOutboundMessage = { type: 'eval_result', result }
        port.postMessage(out)
      })
    }
  })
}
