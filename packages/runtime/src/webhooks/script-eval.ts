import { AsyncLocalStorage } from 'node:async_hooks'
import type {
  WebhookDeliveryStatus,
  WebhookDeliveryTargetResult,
  WebhookSessionConcurrency,
} from '@superone/shared/agent-types'
import {
  computeHash,
  computeHmac,
  normalizeDigestEncoding,
  normalizeHashAlgorithm,
  safeStringEqual,
  verifyBearerToken,
  verifyHmacSignature,
  verifyStandardWebhook,
} from './crypto-helpers'
import {
  MAX_WEBHOOK_LOG_LINE_CHARS,
  MAX_WEBHOOK_LOGS,
  MAX_WEBHOOK_RESPONSE_BODY_CHARS,
  MAX_WEBHOOK_SCRIPT_CHARS,
  MAX_WEBHOOK_SUMMARY_CHARS,
  type WebhookBindSessionResult,
  type WebhookIncomingRequest,
  type WebhookResolvedTarget,
  type WebhookScriptExecutionResult,
  type WebhookScriptOptions,
  type WebhookSessionActionInput,
  type WebhookSessionActionResult,
  type WebhookSessionBindingInfo,
  type WebhookSimulatedTrigger,
  type WebhookTriggerCallInput,
  type WebhookTriggerCallResult,
  type WebhookUnbindSessionResult,
} from './types'

export type WebhookTriggerHandler = (
  input: WebhookTriggerCallInput,
) => Promise<WebhookTriggerCallResult>

export type WebhookSessionActionHandler = (
  input: WebhookSessionActionInput,
) => Promise<WebhookSessionActionResult>

function normalizeHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string') continue
    const clean = k.trim()
    if (clean) out[clean] = v
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function serializeReplyBody(raw: unknown): { body?: string; isJson: boolean } {
  if (raw === undefined || raw === null) return { isJson: false }
  if (typeof raw === 'string') {
    return {
      body: raw.length > MAX_WEBHOOK_RESPONSE_BODY_CHARS ? raw.slice(0, MAX_WEBHOOK_RESPONSE_BODY_CHARS) : raw,
      isJson: false,
    }
  }
  try {
    const text = JSON.stringify(raw)
    return {
      body: text.length > MAX_WEBHOOK_RESPONSE_BODY_CHARS ? text.slice(0, MAX_WEBHOOK_RESPONSE_BODY_CHARS) : text,
      isJson: true,
    }
  } catch {
    return { body: String(raw), isJson: false }
  }
}

function clampStatus(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 200 && raw <= 599) return raw
  return fallback
}

function formatLogArg(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.stack || value.message
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function wrapUserScriptAsEsm(script: string, mode: 'handler' | 'verifier'): string {
  const hasDefaultExport = /\bexport\s+default\b/.test(script)
  if (hasDefaultExport) return script
  if (mode === 'verifier') {
    const hasNamedVerifyExport = /\bexport\s+(?:async\s+)?function\s+verify\b|\bexport\s+(?:const|let|var)\s+verify\b/.test(script)
    if (hasNamedVerifyExport) return `${script}\nexport default verify;\n`
    const hasNamedHandleExport = /\bexport\s+(?:async\s+)?function\s+handle\b|\bexport\s+(?:const|let|var)\s+handle\b/.test(script)
    if (hasNamedHandleExport) return `${script}\nexport default handle;\n`
    return `${script}\nexport default (typeof verify === 'function' ? verify : typeof handle === 'function' ? handle : undefined);\n`
  }
  const hasNamedHandleExport = /\bexport\s+(?:async\s+)?function\s+handle\b|\bexport\s+(?:const|let|var)\s+handle\b/.test(script)
  if (hasNamedHandleExport) return `${script}\nexport default handle;\n`
  return `${script}\nexport default (typeof handle === 'function' ? handle : undefined);\n`
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isWebResponse(value: unknown): value is Response {
  return typeof Response !== 'undefined' && value instanceof Response
}

function buildCryptoContext(
  request: WebhookIncomingRequest,
  secrets: Record<string, string>,
  nowMs?: number,
) {
  const loweredHeaders: Record<string, string> = {}
  for (const [k, v] of Object.entries(request.headers)) {
    loweredHeaders[k.toLowerCase()] = v
  }
  return Object.freeze({
    verifyHmac(opts: {
      secret: string
      algorithm?: string
      payload?: string
      signature?: string
      prefix?: string
      encoding?: string
    }): boolean {
      const secretVal = secrets[opts?.secret] ?? ''
      return verifyHmacSignature({
        secret: secretVal,
        algorithm: normalizeHashAlgorithm(opts?.algorithm),
        payload: typeof opts?.payload === 'string' ? opts.payload : request.rawBody,
        signature: opts?.signature,
        prefix: typeof opts?.prefix === 'string' ? opts.prefix : '',
        encoding: normalizeDigestEncoding(opts?.encoding),
      })
    },
    verifyStandardWebhook(secretName: string, opts?: { toleranceSeconds?: number }): boolean {
      const secretVal = secrets[secretName] ?? ''
      return verifyStandardWebhook({
        secret: secretVal,
        id: loweredHeaders['webhook-id'],
        timestamp: loweredHeaders['webhook-timestamp'],
        signature: loweredHeaders['webhook-signature'],
        rawBody: request.rawBody,
        toleranceSeconds: typeof opts?.toleranceSeconds === 'number' ? opts.toleranceSeconds : 300,
        nowMs,
      })
    },
    verifyBearer(secretName: string, headerValue?: string): boolean {
      const secretVal = secrets[secretName] ?? ''
      const candidate = typeof headerValue === 'string' ? headerValue : loweredHeaders['authorization']
      return verifyBearerToken(secretVal, candidate)
    },
    verifyHeader(secretName: string, headerName: string): boolean {
      const secretVal = secrets[secretName] ?? ''
      if (!secretVal || !headerName) return false
      const actual = loweredHeaders[headerName.toLowerCase()]
      return typeof actual === 'string' && safeStringEqual(actual, secretVal)
    },
    hmac(algorithm: string, secretName: string, data: string, encoding?: string): string {
      const secretVal = secrets[secretName] ?? ''
      if (!secretVal) return ''
      return computeHmac(
        normalizeHashAlgorithm(algorithm),
        secretVal,
        String(data ?? ''),
        normalizeDigestEncoding(encoding),
      )
    },
    sha256(data: string, encoding?: string): string {
      return computeHash('sha256', String(data ?? ''), normalizeDigestEncoding(encoding))
    },
    sha1(data: string, encoding?: string): string {
      return computeHash('sha1', String(data ?? ''), normalizeDigestEncoding(encoding))
    },
    timingSafeEqual(a: string, b: string): boolean {
      return safeStringEqual(String(a ?? ''), String(b ?? ''))
    },
  })
}

const MAX_WEBHOOK_PROMPT_CHARS = 32_768
const consoleCaptureStore = new AsyncLocalStorage<(level: string, args: unknown[]) => void>()
let consoleHookCount = 0
let savedConsole: {
  log: typeof console.log
  info: typeof console.info
  warn: typeof console.warn
  error: typeof console.error
} | null = null

function acquireConsoleCapture(): () => void {
  if (consoleHookCount === 0) {
    savedConsole = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
    }
    const orig = savedConsole
    console.log = (...args: unknown[]) => {
      const sink = consoleCaptureStore.getStore()
      if (sink) sink('log', args)
      else orig.log(...args)
    }
    console.info = (...args: unknown[]) => {
      const sink = consoleCaptureStore.getStore()
      if (sink) sink('info', args)
      else orig.info(...args)
    }
    console.warn = (...args: unknown[]) => {
      const sink = consoleCaptureStore.getStore()
      if (sink) sink('warn', args)
      else orig.warn(...args)
    }
    console.error = (...args: unknown[]) => {
      const sink = consoleCaptureStore.getStore()
      if (sink) sink('error', args)
      else orig.error(...args)
    }
  }
  consoleHookCount += 1
  let released = false
  return () => {
    if (released) return
    released = true
    consoleHookCount -= 1
    if (consoleHookCount === 0 && savedConsole) {
      console.log = savedConsole.log
      console.info = savedConsole.info
      console.warn = savedConsole.warn
      console.error = savedConsole.error
      savedConsole = null
    }
  }
}

export async function executeWebhookScriptDirect(
  script: string,
  request: WebhookIncomingRequest,
  secrets: Record<string, string> = {},
  options: WebhookScriptOptions = {},
  onTrigger?: WebhookTriggerHandler,
  onSessionAction?: WebhookSessionActionHandler,
): Promise<WebhookScriptExecutionResult> {
  const startedAt = Date.now()
  const logs: string[] = []
  const triggeredTargets: WebhookDeliveryTargetResult[] = []
  const simulatedTriggers: WebhookSimulatedTrigger[] = []

  if (typeof script !== 'string' || !script.trim()) {
    return {
      ok: false,
      error: 'Webhook script must be a non-empty string.',
      reply: { status: 500, body: JSON.stringify({ ok: false, error: 'invalid_webhook_script' }) },
      triggeredTargets,
      simulatedTriggers,
      logs,
      durationMs: Date.now() - startedAt,
    }
  }
  if (script.length > MAX_WEBHOOK_SCRIPT_CHARS) {
    return {
      ok: false,
      error: `Webhook script exceeds ${MAX_WEBHOOK_SCRIPT_CHARS} characters.`,
      reply: { status: 500, body: JSON.stringify({ ok: false, error: 'script_too_large' }) },
      triggeredTargets,
      simulatedTriggers,
      logs,
      durationMs: Date.now() - startedAt,
    }
  }

  const targets: WebhookResolvedTarget[] = [...(options.targets ?? [])]
  const loweredHeaders: Record<string, string> = {}
  for (const [k, v] of Object.entries(request.headers)) {
    loweredHeaders[k.toLowerCase()] = v
  }
  let parsedJson: unknown = null
  if (request.rawBody.trim()) {
    try {
      parsedJson = JSON.parse(request.rawBody)
    } catch {
      parsedJson = null
    }
  }

  const reqObj = Object.freeze({
    deliveryId: request.deliveryId,
    hookId: request.hookId,
    method: request.method.toUpperCase(),
    path: request.path || '/',
    query: Object.freeze({ ...request.query }),
    headers: Object.freeze(loweredHeaders),
    rawBody: request.rawBody,
    json: parsedJson,
    receivedAt: request.receivedAt,
  })

  const invokeTrigger = async (
    target: string,
    opts?: { summary?: string; payload?: unknown; dedupKey?: string; sessionKey?: string; environmentId?: string },
  ): Promise<WebhookTriggerCallResult> => {
    const cleanTarget = typeof target === 'string' ? target.trim() : ''
    if (!cleanTarget) {
      const err: WebhookTriggerCallResult = { automationId: '', status: 'error', reason: 'missing_target' }
      triggeredTargets.push(err)
      return err
    }
    const matched = targets.find((t) => t.key === cleanTarget || t.automationId === cleanTarget)
    const resolvedAutomationId = matched?.automationId ?? cleanTarget
    const targetKey = matched?.key
    const summary = typeof opts?.summary === 'string' ? opts.summary.slice(0, MAX_WEBHOOK_SUMMARY_CHARS) : undefined
    const dedupKey = typeof opts?.dedupKey === 'string' && opts.dedupKey.trim() ? opts.dedupKey.trim() : undefined
    const sessionKey = typeof opts?.sessionKey === 'string' && opts.sessionKey.trim() ? opts.sessionKey.trim() : undefined
    const environmentId = typeof opts?.environmentId === 'string' && opts.environmentId.trim()
      ? opts.environmentId.trim()
      : matched?.environmentId

    if (options.dryRun || !onTrigger) {
      const sim: WebhookSimulatedTrigger = {
        automationId: resolvedAutomationId,
        ...(targetKey ? { targetKey } : {}),
        ...(environmentId ? { environmentId } : {}),
        ...(sessionKey ? { sessionKey } : {}),
        ...(summary ? { summary } : {}),
        ...(opts?.payload !== undefined ? { payload: opts.payload } : {}),
        ...(dedupKey ? { dedupKey } : {}),
      }
      simulatedTriggers.push(sim)
      const res: WebhookTriggerCallResult = {
        automationId: resolvedAutomationId,
        ...(targetKey ? { targetKey } : {}),
        ...(environmentId ? { environmentId } : {}),
        ...(sessionKey ? { sessionKey } : {}),
        status: 'simulated',
      }
      triggeredTargets.push(res)
      return res
    }

    const res = await onTrigger({
      target: cleanTarget,
      ...(environmentId ? { environmentId } : {}),
      ...(summary ? { summary } : {}),
      ...(opts?.payload !== undefined ? { payload: opts.payload } : {}),
      ...(dedupKey ? { dedupKey } : {}),
      ...(sessionKey ? { sessionKey } : {}),
    })
    triggeredTargets.push(res)
    return res
  }

  const invokeSendToSession = async (
    target: string,
    opts?: { prompt?: string; summary?: string; payload?: unknown; dedupKey?: string; concurrency?: WebhookSessionConcurrency; environmentId?: string },
  ): Promise<WebhookTriggerCallResult> => {
    const cleanTarget = typeof target === 'string' ? target.trim() : ''
    if (!cleanTarget) {
      const err: WebhookTriggerCallResult = { kind: 'session', automationId: '', status: 'error', reason: 'missing_target' }
      triggeredTargets.push(err)
      return err
    }
    const prompt = typeof opts?.prompt === 'string' ? opts.prompt.slice(0, MAX_WEBHOOK_PROMPT_CHARS) : undefined
    const summary = typeof opts?.summary === 'string' ? opts.summary.slice(0, MAX_WEBHOOK_SUMMARY_CHARS) : undefined
    const dedupKey = typeof opts?.dedupKey === 'string' && opts.dedupKey.trim() ? opts.dedupKey.trim() : undefined
    const environmentId = typeof opts?.environmentId === 'string' && opts.environmentId.trim() ? opts.environmentId.trim() : undefined
    const concurrency: WebhookSessionConcurrency | undefined =
      opts?.concurrency === 'skip' || opts?.concurrency === 'queue-latest' || opts?.concurrency === 'queue'
        ? opts.concurrency
        : undefined

    if (options.dryRun || !onSessionAction) {
      const sim: WebhookSimulatedTrigger = {
        kind: 'session',
        automationId: '',
        sessionKey: cleanTarget,
        ...(environmentId ? { environmentId } : {}),
        ...(summary ? { summary } : {}),
        ...(opts?.payload !== undefined ? { payload: opts.payload } : {}),
        ...(dedupKey ? { dedupKey } : {}),
      }
      simulatedTriggers.push(sim)
      const res: WebhookTriggerCallResult = {
        kind: 'session',
        automationId: '',
        sessionKey: cleanTarget,
        ...(environmentId ? { environmentId } : {}),
        status: 'simulated',
      }
      triggeredTargets.push(res)
      return res
    }

    const res = (await onSessionAction({
      action: 'send',
      target: cleanTarget,
      ...(environmentId ? { environmentId } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(summary ? { summary } : {}),
      ...(opts?.payload !== undefined ? { payload: opts.payload } : {}),
      ...(dedupKey ? { dedupKey } : {}),
      ...(concurrency ? { concurrency } : {}),
    })) as WebhookTriggerCallResult
    triggeredTargets.push(res)
    return res
  }

  const invokeBindSession = async (
    key: string,
    sessionId: string,
    opts?: { environmentId?: string },
  ): Promise<WebhookBindSessionResult> => {
    const cleanKey = typeof key === 'string' ? key.trim() : ''
    const cleanSessionId = typeof sessionId === 'string' ? sessionId.trim() : ''
    const environmentId = typeof opts?.environmentId === 'string' && opts.environmentId.trim() ? opts.environmentId.trim() : undefined
    if (!cleanKey || !cleanSessionId) {
      return { ok: false, reason: 'invalid_binding' }
    }
    if (options.dryRun || !onSessionAction) {
      return {
        ok: true,
        binding: { key: cleanKey, sessionId: cleanSessionId, ...(environmentId ? { environmentId } : {}) },
        simulated: true,
      }
    }
    return (await onSessionAction({
      action: 'bind',
      key: cleanKey,
      sessionId: cleanSessionId,
      ...(environmentId ? { environmentId } : {}),
    })) as WebhookBindSessionResult
  }

  const invokeUnbindSession = async (key: string): Promise<WebhookUnbindSessionResult> => {
    const cleanKey = typeof key === 'string' ? key.trim() : ''
    if (!cleanKey) {
      return { ok: false, removed: false }
    }
    if (options.dryRun || !onSessionAction) {
      return { ok: true, removed: false, simulated: true }
    }
    return (await onSessionAction({ action: 'unbind', key: cleanKey })) as WebhookUnbindSessionResult
  }

  const invokeFindBindings = async (prefix?: string): Promise<WebhookSessionBindingInfo[]> => {
    const cleanPrefix = typeof prefix === 'string' ? prefix : undefined
    if (options.dryRun || !onSessionAction) {
      return []
    }
    return (await onSessionAction({ action: 'list', ...(cleanPrefix !== undefined ? { prefix: cleanPrefix } : {}) })) as WebhookSessionBindingInfo[]
  }

  const mode = options.mode === 'verifier' ? 'verifier' : 'handler'
  const ctx = mode === 'verifier'
    ? Object.freeze({
        nowMs: options.nowMs ?? startedAt,
        secrets: Object.freeze({ ...secrets }),
        hasSecret: (name: string) => Boolean(typeof name === 'string' && secrets[name]),
        crypto: buildCryptoContext(request, secrets, options.nowMs),
        dryRun: Boolean(options.dryRun),
      })
    : Object.freeze({
        targets: Object.freeze(targets.map((t) => Object.freeze({ ...t }))),
        trigger: invokeTrigger,
        sendToSession: invokeSendToSession,
        bindSession: invokeBindSession,
        unbindSession: invokeUnbindSession,
        findBindings: invokeFindBindings,
        dryRun: Boolean(options.dryRun),
        ...(options.verified !== undefined ? { verified: options.verified } : {}),
      })

  const pushLog = (level: string, args: unknown[]) => {
    if (logs.length >= MAX_WEBHOOK_LOGS) return
    const text = args.map(formatLogArg).join(' ')
    const line = level === 'log' ? text : `[${level}] ${text}`
    logs.push(line.length > MAX_WEBHOOK_LOG_LINE_CHARS ? `${line.slice(0, MAX_WEBHOOK_LOG_LINE_CHARS)}…` : line)
  }
  const releaseConsole = acquireConsoleCapture()

  return consoleCaptureStore.run(pushLog, async () => {
    try {
      const wrapped = wrapUserScriptAsEsm(script, mode)
      const moduleUrl = `data:text/javascript;base64,${Buffer.from(wrapped, 'utf8').toString('base64')}`
      const mod = (await import(moduleUrl)) as { default?: unknown; handle?: unknown; verify?: unknown }
      const handler = typeof mod.default === 'function'
        ? mod.default
        : mode === 'verifier' && typeof mod.verify === 'function'
          ? mod.verify
          : typeof mod.handle === 'function'
            ? mod.handle
            : null
      if (!handler) {
        return {
          ok: false,
          error: mode === 'verifier'
            ? 'Verifier script must define function verify(req, ctx) or export default function(req, ctx).'
            : 'Webhook script must define function handle(req, ctx) or export default function(req, ctx).',
          reply: { status: 500, body: JSON.stringify({ ok: false, error: 'missing_handler' }) },
          triggeredTargets,
          simulatedTriggers,
          logs,
          durationMs: Date.now() - startedAt,
        }
      }

      const rawReturn = await (handler as (req: unknown, ctx: unknown) => unknown | Promise<unknown>)(reqObj, ctx)

    if (mode === 'verifier') {
      const result = isPlainRecord(rawReturn) && !isWebResponse(rawReturn) && Object.hasOwn(rawReturn, 'ok')
        ? rawReturn
        : undefined
      if (rawReturn !== true && result?.ok !== true) {
        const reason = result?.ok === false && typeof result.reason === 'string'
          ? result.reason.slice(0, 300)
          : 'verification_failed'
        const status = result?.ok === false && result.status === 403 ? 403 : 401
        return {
          ok: true,
          reply: { status, body: JSON.stringify({ ok: false, error: reason }) },
          status: 'rejected',
          reason,
          triggeredTargets,
          simulatedTriggers,
          logs,
          durationMs: Date.now() - startedAt,
        }
      }
      return {
        ok: true,
        reply: { status: 200 },
        status: 'ok',
        verifiedData: result?.data,
        triggeredTargets,
        simulatedTriggers,
        logs,
        durationMs: Date.now() - startedAt,
      }
    }

    if (isWebResponse(rawReturn)) {
      const headers: Record<string, string> = {}
      rawReturn.headers.forEach((value, key) => {
        headers[key] = value
      })
      const bodyText = await rawReturn.text()
      const bounded = bodyText.length > MAX_WEBHOOK_RESPONSE_BODY_CHARS
        ? bodyText.slice(0, MAX_WEBHOOK_RESPONSE_BODY_CHARS)
        : bodyText
      const status: WebhookDeliveryStatus = triggeredTargets.some((t) => t.status === 'started' || t.status === 'queued' || t.status === 'simulated')
        ? 'triggered'
        : 'ok'
      return {
        ok: true,
        reply: {
          status: clampStatus(rawReturn.status, 200),
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          body: bounded,
        },
        status,
        triggeredTargets,
        simulatedTriggers,
        logs,
        durationMs: Date.now() - startedAt,
      }
    }

    if (isPlainRecord(rawReturn) && typeof rawReturn.status === 'number') {
      const httpStatus = clampStatus(rawReturn.status, 200)
      const headers = normalizeHeaders(rawReturn.headers)
      const { body, isJson } = serializeReplyBody(rawReturn.body)
      const finalHeaders = isJson && !headers?.['content-type']
        ? { ...(headers ?? {}), 'content-type': 'application/json; charset=utf-8' }
        : headers
      const status: WebhookDeliveryStatus = triggeredTargets.some((t) => t.status === 'started' || t.status === 'queued' || t.status === 'simulated')
        ? 'triggered'
        : 'ok'
      return {
        ok: true,
        reply: {
          status: httpStatus,
          ...(finalHeaders ? { headers: finalHeaders } : {}),
          ...(body !== undefined ? { body } : {}),
        },
        status,
        triggeredTargets,
        simulatedTriggers,
        logs,
        durationMs: Date.now() - startedAt,
      }
    }

    const hadTrigger = triggeredTargets.some((t) => t.status === 'started' || t.status === 'queued' || t.status === 'simulated')
    if (rawReturn === undefined || rawReturn === null) {
      return {
        ok: true,
        reply: {
          status: hadTrigger ? 202 : 200,
          body: JSON.stringify({ ok: true, ...(hadTrigger ? { triggered: triggeredTargets.length } : {}) }),
        },
        status: hadTrigger ? 'triggered' : 'ok',
        triggeredTargets,
        simulatedTriggers,
        logs,
        durationMs: Date.now() - startedAt,
      }
    }

    const { body, isJson } = serializeReplyBody(rawReturn)
    return {
      ok: true,
      reply: {
        status: hadTrigger ? 202 : 200,
        headers: { 'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8' },
        ...(body !== undefined ? { body } : {}),
      },
      status: hadTrigger ? 'triggered' : 'ok',
      triggeredTargets,
      simulatedTriggers,
      logs,
      durationMs: Date.now() - startedAt,
    }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        error: message,
        reply: { status: 500, body: JSON.stringify({ ok: false, error: 'webhook_script_error' }) },
        triggeredTargets,
        simulatedTriggers,
        logs,
        durationMs: Date.now() - startedAt,
      }
    } finally {
      releaseConsole()
    }
  })
}
