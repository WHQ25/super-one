import { isDeepStrictEqual } from 'node:util'
import type {
  Webhook,
  WebhookTarget,
  WebhookTestRequest,
  WebhookTestResult,
  WebhookUrlStatus,
} from '@superone/shared/agent-types'
import type { WebhookDispatcher } from './dispatcher'
import { buildRelayWebhookUrl, mintRelayWebhookTokens, type RelayWebhookAuth } from './relay-client'
import { isRemoteWebhookEnvironment } from './remote-dispatch'
import type { WebhookScriptRunner } from './script-runner'
import type { WebhookIncomingRequest, WebhookResolvedTarget } from './types'
import { executeWebhookVerifier } from './verifier'

export interface RelayWebhookRequestFrame {
  type: 'webhook_request'
  deliveryId: string
  hookId: string
  method?: string
  path?: string
  query?: Record<string, string>
  headers?: Record<string, string>
  rawBodyBase64?: string
  receivedAt?: string
}

export interface RelayWebhookResponseFrame {
  type: 'webhook_response'
  deliveryId: string
  status: number
  headers?: Record<string, string>
  body?: string
}

export interface WebhookRelayContext {
  relayUrl: string
  connected: boolean
  auth: RelayWebhookAuth
}

export interface WebhookTargetAutomationMeta {
  name: string
  projectPath: string
  enabled: boolean
}

export function resolveWebhookTargetsWithLookup(
  targets: readonly WebhookTarget[],
  lookupAutomation: (automationId: string) => WebhookTargetAutomationMeta | undefined,
  selfEnvironmentId?: string,
): WebhookResolvedTarget[] {
  return targets.map((t) => {
    const isRemote = isRemoteWebhookEnvironment(t.environmentId, selfEnvironmentId)
    const automation = isRemote ? undefined : lookupAutomation(t.automationId)
    return {
      key: t.key,
      automationId: t.automationId,
      ...(isRemote ? { environmentId: t.environmentId!.trim() } : {}),
      ...(automation ? { name: automation.name, projectPath: automation.projectPath } : {}),
      enabled: isRemote ? true : Boolean(automation?.enabled),
      ...(t.concurrency ? { concurrency: t.concurrency } : {}),
    }
  })
}

export async function handleRelayWebhookFrameWithDispatcher(
  dispatcher: WebhookDispatcher,
  frame: RelayWebhookRequestFrame,
): Promise<RelayWebhookResponseFrame> {
  const rawBody =
    typeof frame.rawBodyBase64 === 'string' && frame.rawBodyBase64.length > 0
      ? Buffer.from(frame.rawBodyBase64, 'base64').toString('utf8')
      : ''
  const request: WebhookIncomingRequest = {
    deliveryId: frame.deliveryId,
    hookId: frame.hookId,
    method: typeof frame.method === 'string' ? frame.method : 'POST',
    path: typeof frame.path === 'string' ? frame.path : '/',
    query: frame.query && typeof frame.query === 'object' ? frame.query : {},
    headers: frame.headers && typeof frame.headers === 'object' ? frame.headers : {},
    rawBody,
    receivedAt: typeof frame.receivedAt === 'string' ? frame.receivedAt : new Date().toISOString(),
  }
  const { reply } = await dispatcher.handleIncoming(request)
  return {
    type: 'webhook_response',
    deliveryId: frame.deliveryId,
    status: reply.status,
    ...(reply.headers ? { headers: reply.headers } : {}),
    ...(reply.body !== undefined ? { body: reply.body } : {}),
  }
}

export class WebhookRelayTokenManager {
  private readonly tokenByHookId = new Map<string, string>()
  private cachedRelayUrl = ''

  constructor(
    private getRelayContext: () => WebhookRelayContext | null,
    private sendWebhookSync?: (hookIds: readonly string[]) => boolean,
    private readonly opts?: {
      fetchFn?: typeof fetch
      warn?: (...args: unknown[]) => void
    },
  ) {}

  bind(opts: {
    getRelayContext: () => WebhookRelayContext | null
    sendWebhookSync?: (hookIds: readonly string[]) => boolean
  }): void {
    this.getRelayContext = opts.getRelayContext
    this.sendWebhookSync = opts.sendWebhookSync
  }

  cacheSyncedTokens(tokens: Record<string, string>): void {
    const relayUrl = this.getRelayContext()?.relayUrl ?? ''
    if (relayUrl !== this.cachedRelayUrl) {
      this.tokenByHookId.clear()
      this.cachedRelayUrl = relayUrl
    }
    for (const [hookId, token] of Object.entries(tokens)) {
      if (token) this.tokenByHookId.set(hookId, token)
    }
  }

  async syncRelayRoutes(
    listEnabledHookIds: () => string[],
    listAllHookIds?: () => string[],
  ): Promise<{ ok: boolean; count: number; error?: string }> {
    const ctx = this.getRelayContext()
    if (!ctx?.relayUrl) return { ok: false, count: 0, error: 'Relay not configured' }
    if (ctx.relayUrl !== this.cachedRelayUrl) {
      this.tokenByHookId.clear()
      this.cachedRelayUrl = ctx.relayUrl
    }
    const hookIds = listEnabledHookIds()
    if (listAllHookIds) {
      const activeHookIds = new Set(listAllHookIds())
      for (const cached of this.tokenByHookId.keys()) {
        if (!activeHookIds.has(cached)) this.tokenByHookId.delete(cached)
      }
    }
    if (hookIds.length > 1000) {
      return { ok: false, count: hookIds.length, error: `Too many enabled webhooks (${hookIds.length} > 1000)` }
    }
    this.sendWebhookSync?.(hookIds)
    const missing = hookIds.filter((id) => !this.tokenByHookId.has(id))
    for (let i = 0; i < missing.length; i += 100) {
      const batch = missing.slice(i, i + 100)
      const minted = await mintRelayWebhookTokens({
        relayUrl: ctx.relayUrl,
        auth: ctx.auth,
        hookIds: batch,
        fetchFn: this.opts?.fetchFn,
      })
      if (!minted.ok) {
        this.opts?.warn?.('failed to mint webhook tokens:', minted.message)
        return { ok: false, count: hookIds.length, error: minted.message }
      }
      this.cacheSyncedTokens(minted.tokens)
    }
    return { ok: true, count: hookIds.length }
  }

  async resolveWebhookUrl(hookId: string): Promise<{
    webhookUrl: string | null
    webhookUrlStatus: WebhookUrlStatus
    webhookUrlError?: string
  }> {
    const ctx = this.getRelayContext()
    if (!ctx?.relayUrl) {
      return { webhookUrl: null, webhookUrlStatus: 'remote_unconfigured' }
    }
    if (ctx.relayUrl !== this.cachedRelayUrl) {
      this.tokenByHookId.clear()
      this.cachedRelayUrl = ctx.relayUrl
    }
    const cachedToken = this.tokenByHookId.get(hookId)
    if (cachedToken) {
      return { webhookUrl: buildRelayWebhookUrl(ctx.relayUrl, cachedToken), webhookUrlStatus: 'ready' }
    }
    try {
      const minted = await mintRelayWebhookTokens({
        relayUrl: ctx.relayUrl,
        auth: ctx.auth,
        hookIds: [hookId],
        fetchFn: this.opts?.fetchFn,
      })
      if (minted.ok && minted.tokens[hookId]) {
        const token = minted.tokens[hookId]
        this.tokenByHookId.set(hookId, token)
        return { webhookUrl: buildRelayWebhookUrl(ctx.relayUrl, token), webhookUrlStatus: 'ready' }
      }
      if (!minted.ok) {
        if (minted.status === 503) {
          return { webhookUrl: null, webhookUrlStatus: 'relay_unconfigured', webhookUrlError: minted.message }
        }
        if (minted.status === 404) {
          return { webhookUrl: null, webhookUrlStatus: 'relay_unsupported', webhookUrlError: minted.message }
        }
        if (minted.status === 0 && !ctx.connected) {
          return { webhookUrl: null, webhookUrlStatus: 'relay_offline', webhookUrlError: minted.message }
        }
        return { webhookUrl: null, webhookUrlStatus: 'mint_failed', webhookUrlError: minted.message }
      }
      return {
        webhookUrl: null,
        webhookUrlStatus: ctx.connected ? 'mint_failed' : 'relay_offline',
        webhookUrlError: 'Relay did not return a webhook token',
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        webhookUrl: null,
        webhookUrlStatus: ctx.connected ? 'mint_failed' : 'relay_offline',
        webhookUrlError: message,
      }
    }
  }

  getWebhookUrl(hookId: string): string | null {
    const ctx = this.getRelayContext()
    if (!ctx?.relayUrl || ctx.relayUrl !== this.cachedRelayUrl) return null
    const token = this.tokenByHookId.get(hookId)
    return token ? buildRelayWebhookUrl(ctx.relayUrl, token) : null
  }

  isRelayConnected(): boolean {
    return Boolean(this.getRelayContext()?.connected)
  }
}

export async function executeWebhookTestRun(
  runner: WebhookScriptRunner,
  input: WebhookTestRequest,
  deps: {
    getWebhook: (id: string) => Webhook | undefined
    resolveSecrets: (webhookId: string, secretNames: readonly string[]) => Record<string, string>
    resolveTargets: (targets: readonly WebhookTarget[]) => WebhookResolvedTarget[]
  },
): Promise<WebhookTestResult> {
  let existing: Webhook | undefined
  if (input.webhookId?.trim()) {
    existing = deps.getWebhook(input.webhookId.trim())
    if (!existing) {
      return {
        ok: false,
        error: `Webhook not found: ${input.webhookId}`,
        httpReply: { status: 404, body: JSON.stringify({ error: 'webhook_not_found' }) },
        triggeredTargets: [],
        logs: [],
        durationMs: 0,
      }
    }
  }
  const script = (input.script ?? existing?.script ?? '').trim()
  if (!script) {
    return {
      ok: false,
      error: 'Provide either script or webhookId to test.',
      httpReply: { status: 400, body: JSON.stringify({ error: 'missing_script' }) },
      triggeredTargets: [],
      logs: [],
      durationMs: 0,
    }
  }
  const verifier = input.verifier ?? existing?.verifier ?? { preset: 'none' }
  const sameConfig = isDeepStrictEqual(verifier, existing?.verifier)
  const verifierScript = input.verifierScript ?? (sameConfig ? existing?.verifierScript : undefined)
  let storedSecrets: Record<string, string> = {}
  if (existing && verifier.preset !== 'none' && sameConfig
    && script === existing.script.trim() && verifierScript === existing.verifierScript) {
    storedSecrets = deps.resolveSecrets(existing.id, existing.secretNames)
  }
  const secrets = { ...storedSecrets, ...(input.testSecrets ?? {}) }
  const targets = deps.resolveTargets(input.targets ?? existing?.targets ?? [])
  const loweredHeaders: Record<string, string> = {}
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    loweredHeaders[k.toLowerCase()] = v
  }
  const request: WebhookIncomingRequest = {
    deliveryId: 'dry_run_delivery',
    hookId: existing?.hookId ?? 'whk_dry_run_preview',
    method: input.method ?? 'POST',
    path: input.path?.trim() || '/',
    query: input.query ?? {},
    headers: loweredHeaders,
    rawBody: input.body ?? '',
    receivedAt: new Date().toISOString(),
  }
  let verifiedData: unknown
  const verifierLogs: string[] = []
  if (verifier.preset !== 'none') {
    const result = await executeWebhookVerifier(runner, verifier, verifierScript, request, secrets, {
      dryRun: true,
      timeoutMs: input.timeoutMs ?? existing?.timeoutMs,
    })
    verifierLogs.push(...result.logs)
    if (!result.ok || result.status === 'rejected') {
      return {
        ok: false,
        error: result.ok ? result.reason ?? 'verification_failed' : result.error,
        httpReply: result.reply,
        triggeredTargets: [],
        logs: verifierLogs,
        durationMs: result.durationMs,
      }
    }
    verifiedData = result.verifiedData
  }
  const res = await runner.execute(script, request, {}, {
    mode: 'handler',
    dryRun: true,
    targets,
    timeoutMs: input.timeoutMs ?? existing?.timeoutMs,
    verified: verifiedData,
  })
  return {
    ok: res.ok,
    ...(!res.ok ? { error: res.error } : {}),
    httpReply: res.reply,
    triggeredTargets: res.simulatedTriggers,
    logs: [...verifierLogs, ...res.logs],
    durationMs: res.durationMs,
  }
}
