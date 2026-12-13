import type {
  WebhookDeliveryStatus,
  WebhookDeliveryTargetResult,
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
  type WebhookHttpReply,
  type WebhookIncomingRequest,
  type WebhookResolvedTarget,
  type WebhookScriptExecutionResult,
  type WebhookScriptOptions,
  type WebhookSimulatedTrigger,
  type WebhookTriggerCallInput,
  type WebhookTriggerCallResult,
} from './types'

export type WebhookTriggerHandler = (
  input: WebhookTriggerCallInput,
) => Promise<WebhookTriggerCallResult>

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

function wrapUserScriptAsEsm(script: string): string {
  const hasDefaultExport = /\bexport\s+default\b/.test(script)
  const hasNamedHandleExport = /\bexport\s+(?:async\s+)?function\s+handle\b|\bexport\s+(?:const|let|var)\s+handle\b/.test(script)
  if (hasDefaultExport) return script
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

export async function executeWebhookScriptDirect(
  script: string,
  request: WebhookIncomingRequest,
  secrets: Record<string, string> = {},
  options: WebhookScriptOptions = {},
  onTrigger?: WebhookTriggerHandler,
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
    opts?: { summary?: string; payload?: unknown; dedupKey?: string },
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

    if (options.dryRun || !onTrigger) {
      const sim: WebhookSimulatedTrigger = {
        automationId: resolvedAutomationId,
        ...(targetKey ? { targetKey } : {}),
        ...(summary ? { summary } : {}),
        ...(opts?.payload !== undefined ? { payload: opts.payload } : {}),
        ...(dedupKey ? { dedupKey } : {}),
      }
      simulatedTriggers.push(sim)
      const res: WebhookTriggerCallResult = {
        automationId: resolvedAutomationId,
        ...(targetKey ? { targetKey } : {}),
        status: 'simulated',
      }
      triggeredTargets.push(res)
      return res
    }

    const res = await onTrigger({
      target: cleanTarget,
      ...(summary ? { summary } : {}),
      ...(opts?.payload !== undefined ? { payload: opts.payload } : {}),
      ...(dedupKey ? { dedupKey } : {}),
    })
    triggeredTargets.push(res)
    return res
  }

  const ctx = Object.freeze({
    secrets: Object.freeze({ ...secrets }),
    hasSecret: (name: string) => Boolean(typeof name === 'string' && secrets[name]),
    crypto: buildCryptoContext(request, secrets, options.nowMs),
    targets: Object.freeze(targets.map((t) => Object.freeze({ ...t }))),
    trigger: invokeTrigger,
    dryRun: Boolean(options.dryRun),
  })

  const origConsole = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
  }
  const pushLog = (level: string, args: unknown[]) => {
    if (logs.length >= MAX_WEBHOOK_LOGS) return
    const text = args.map(formatLogArg).join(' ')
    const line = level === 'log' ? text : `[${level}] ${text}`
    logs.push(line.length > MAX_WEBHOOK_LOG_LINE_CHARS ? `${line.slice(0, MAX_WEBHOOK_LOG_LINE_CHARS)}…` : line)
  }
  console.log = (...args: unknown[]) => pushLog('log', args)
  console.info = (...args: unknown[]) => pushLog('info', args)
  console.warn = (...args: unknown[]) => pushLog('warn', args)
  console.error = (...args: unknown[]) => pushLog('error', args)

  try {
    const wrapped = wrapUserScriptAsEsm(script)
    const moduleUrl = `data:text/javascript;base64,${Buffer.from(wrapped, 'utf8').toString('base64')}`
    const mod = (await import(moduleUrl)) as { default?: unknown; handle?: unknown }
    const handler = typeof mod.default === 'function' ? mod.default : typeof mod.handle === 'function' ? mod.handle : null
    if (!handler) {
      return {
        ok: false,
        error: 'Webhook script must define function handle(req, ctx) or export default function(req, ctx).',
        reply: { status: 500, body: JSON.stringify({ ok: false, error: 'missing_handler' }) },
        triggeredTargets,
        simulatedTriggers,
        logs,
        durationMs: Date.now() - startedAt,
      }
    }

    const rawReturn = await (handler as (req: unknown, ctx: unknown) => unknown | Promise<unknown>)(reqObj, ctx)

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

    if (isPlainRecord(rawReturn) && typeof rawReturn.action === 'string') {
      const action = rawReturn.action
      const summary = typeof rawReturn.summary === 'string' ? rawReturn.summary.slice(0, MAX_WEBHOOK_SUMMARY_CHARS) : undefined
      const reason = typeof rawReturn.reason === 'string' ? rawReturn.reason.slice(0, 300) : undefined
      const dedupKey = typeof rawReturn.dedupKey === 'string' && rawReturn.dedupKey.trim() ? rawReturn.dedupKey.trim() : undefined

      if (action === 'reject') {
        const httpStatus = clampStatus(rawReturn.status, 401)
        return {
          ok: true,
          reply: { status: httpStatus, body: JSON.stringify({ ok: false, error: reason ?? 'rejected' }) },
          status: 'rejected',
          reason,
          summary,
          triggeredTargets,
          simulatedTriggers,
          logs,
          durationMs: Date.now() - startedAt,
        }
      }

      if (action === 'ignore') {
        const httpStatus = clampStatus(rawReturn.status, 204)
        return {
          ok: true,
          reply: httpStatus === 204 ? { status: 204 } : { status: httpStatus, body: JSON.stringify({ ok: true, ignored: true }) },
          status: 'ignored',
          reason,
          summary,
          triggeredTargets,
          simulatedTriggers,
          logs,
          durationMs: Date.now() - startedAt,
        }
      }

      if (action === 'respond') {
        const resp = isPlainRecord(rawReturn.response) ? rawReturn.response : rawReturn
        const httpStatus = clampStatus(resp.status, 200)
        const headers = normalizeHeaders(resp.headers)
        const { body, isJson } = serializeReplyBody(resp.body)
        const finalHeaders = isJson && !headers?.['content-type']
          ? { ...(headers ?? {}), 'content-type': 'application/json; charset=utf-8' }
          : headers
        return {
          ok: true,
          reply: {
            status: httpStatus,
            ...(finalHeaders ? { headers: finalHeaders } : {}),
            ...(body !== undefined ? { body } : {}),
          },
          status: triggeredTargets.length > 0 ? 'triggered' : 'ok',
          reason,
          summary,
          triggeredTargets,
          simulatedTriggers,
          logs,
          durationMs: Date.now() - startedAt,
        }
      }

      if (action === 'trigger') {
        const explicitTargets = Array.isArray(rawReturn.targets)
          ? rawReturn.targets.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          : null
        const targetKeys = explicitTargets ?? targets.filter((t) => t.enabled).map((t) => t.key)
        for (const targetKey of targetKeys) {
          await invokeTrigger(targetKey, {
            summary,
            payload: rawReturn.payload,
            dedupKey,
          })
        }
        const resp = isPlainRecord(rawReturn.response) ? rawReturn.response : undefined
        const httpStatus = clampStatus(resp?.status ?? rawReturn.status, 202)
        const headers = normalizeHeaders(resp?.headers)
        const serialized = resp && 'body' in resp
          ? serializeReplyBody(resp.body)
          : { body: JSON.stringify({ ok: true, triggered: triggeredTargets.length }), isJson: true }
        return {
          ok: true,
          reply: {
            status: httpStatus,
            ...(headers ? { headers } : {}),
            ...(serialized.body !== undefined ? { body: serialized.body } : {}),
          },
          status: triggeredTargets.some((t) => t.status === 'started' || t.status === 'queued' || t.status === 'simulated')
            ? 'triggered'
            : triggeredTargets.length > 0 && triggeredTargets.every((t) => t.status === 'skipped')
              ? 'throttled'
              : triggeredTargets.length > 0 && triggeredTargets.every((t) => t.status === 'error')
                ? 'error'
                : 'ok',
          reason,
          summary,
          dedupKey,
          triggeredTargets,
          simulatedTriggers,
          logs,
          durationMs: Date.now() - startedAt,
        }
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
    console.log = origConsole.log
    console.info = origConsole.info
    console.warn = origConsole.warn
    console.error = origConsole.error
  }
}
