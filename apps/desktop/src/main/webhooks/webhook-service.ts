import { isDeepStrictEqual } from 'node:util'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BrowserWindow } from 'electron'
import {
  AgentIpcChannels,
  type Webhook,
  type WebhookDeliveryRecord,
  type WebhookDetail,
  type WebhookTarget,
  type WebhookTestRequest,
  type WebhookTestResult,
  type WebhookUrlStatus,
} from '@superone/shared/agent-types'
import {
  WebhookDispatcher,
  WebhookScriptRunner,
  buildRelayWebhookUrl,
  mintRelayWebhookTokens,
  executeWebhookVerifier,
  type WebhookIncomingRequest,
  type WebhookResolvedTarget,
  type WebhookTriggerInput,
} from '@superone/runtime/webhooks'
import { getAutomation } from '../db/db-automations'
import {
  findWebhookByHookId,
  getWebhook,
  getWebhookSecrets,
  listEnabledWebhookHookIds,
  listWebhookDeliveries,
  listWebhookSecretNames,
} from '../db/db-webhooks'
import log from '../logger'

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

export interface DesktopWebhookServiceDeps {
  triggerAutomation: (
    input: WebhookTriggerInput,
  ) => Promise<{ status: 'started' | 'queued' | 'skipped' | 'error'; reason?: string; sessionId?: string }>
  getRelayContext: () => { relayUrl: string; channelKeyHex: string; connected: boolean } | null
  sendWebhookSync?: (hookIds: readonly string[]) => boolean
  resolveSecrets?: (webhookId: string, secretNames: readonly string[]) => Record<string, string>
  recordDelivery?: (entry: WebhookDeliveryRecord) => void
  getMainWindow?: () => BrowserWindow | null
}

function resolveWorkerScriptPath(): string | null {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    return join(here, 'webhook-worker.js')
  } catch {
    return null
  }
}

export function resolveWebhookTargets(targets: readonly WebhookTarget[]): WebhookResolvedTarget[] {
  return targets.map((t) => {
    const automation = getAutomation(t.automationId)
    return {
      key: t.key,
      automationId: t.automationId,
      ...(automation ? { name: automation.name, projectPath: automation.projectPath } : {}),
      enabled: automation ? automation.enabled : false,
      ...(t.concurrency ? { concurrency: t.concurrency } : {}),
    }
  })
}

export class DesktopWebhookService {
  private readonly runner: WebhookScriptRunner
  private readonly dispatcher: WebhookDispatcher
  private readonly tokenByHookId = new Map<string, string>()
  private cachedRelayUrl = ''

  constructor(private readonly deps: DesktopWebhookServiceDeps) {
    this.runner = new WebhookScriptRunner(resolveWorkerScriptPath())
    this.dispatcher = new WebhookDispatcher({
      findByHookId: (hookId) => {
        const webhook = findWebhookByHookId(hookId)
        if (!webhook) return undefined
        return {
          webhook,
          targets: resolveWebhookTargets(webhook.targets),
        }
      },
      resolveSecrets: (webhookId, secretNames) => this.deps.resolveSecrets?.(webhookId, secretNames) ?? {},
      triggerAutomation: (input) => this.deps.triggerAutomation(input),
      recordDelivery: (entry) => {
        try {
          this.deps.recordDelivery?.(entry)
          this.notifyWebhooksChanged(entry.webhookId)
        } catch (err) {
          log.warn('[WebhookService] failed to record delivery:', err)
        }
      },
      runner: this.runner,
    })
  }

  async handleRelayWebhookFrame(frame: RelayWebhookRequestFrame): Promise<RelayWebhookResponseFrame> {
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
    const { reply } = await this.dispatcher.handleIncoming(request)
    return {
      type: 'webhook_response',
      deliveryId: frame.deliveryId,
      status: reply.status,
      ...(reply.headers ? { headers: reply.headers } : {}),
      ...(reply.body !== undefined ? { body: reply.body } : {}),
    }
  }

  cacheSyncedTokens(tokens: Record<string, string>): void {
    const relayUrl = this.deps.getRelayContext()?.relayUrl ?? ''
    if (relayUrl !== this.cachedRelayUrl) {
      this.tokenByHookId.clear()
      this.cachedRelayUrl = relayUrl
    }
    for (const [hookId, token] of Object.entries(tokens)) {
      if (token) this.tokenByHookId.set(hookId, token)
    }
  }

  async syncRelayRoutes(): Promise<{ ok: boolean; count: number; error?: string }> {
    const ctx = this.deps.getRelayContext()
    if (!ctx) return { ok: false, count: 0, error: 'Relay not configured' }
    if (ctx.relayUrl !== this.cachedRelayUrl) {
      this.tokenByHookId.clear()
      this.cachedRelayUrl = ctx.relayUrl
    }
    const hookIds = listEnabledWebhookHookIds()
    if (hookIds.length > 1000) {
      return { ok: false, count: hookIds.length, error: `Too many enabled webhooks (${hookIds.length} > 1000)` }
    }
    this.deps.sendWebhookSync?.(hookIds)
    const missing = hookIds.filter((id) => !this.tokenByHookId.has(id))
    for (let i = 0; i < missing.length; i += 100) {
      const batch = missing.slice(i, i + 100)
      const minted = await mintRelayWebhookTokens({
        relayUrl: ctx.relayUrl,
        auth: { kind: 'channelKey', channelKeyHex: ctx.channelKeyHex },
        hookIds: batch,
      })
      if (!minted.ok) {
        log.warn('[WebhookService] failed to mint webhook tokens:', minted.message)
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
    const ctx = this.deps.getRelayContext()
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
        auth: { kind: 'channelKey', channelKeyHex: ctx.channelKeyHex },
        hookIds: [hookId],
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

  async ensureWebhookUrl(hookId: string): Promise<string | null> {
    const resolved = await this.resolveWebhookUrl(hookId)
    return resolved.webhookUrl
  }

  getWebhookUrl(hookId: string): string | null {
    const ctx = this.deps.getRelayContext()
    if (!ctx?.relayUrl) return null
    if (ctx.relayUrl !== this.cachedRelayUrl) return null
    const token = this.tokenByHookId.get(hookId)
    return token ? buildRelayWebhookUrl(ctx.relayUrl, token) : null
  }

  isRelayConnected(): boolean {
    return Boolean(this.deps.getRelayContext()?.connected)
  }

  async getWebhookDetail(id: string): Promise<WebhookDetail | null> {
    const webhook = getWebhook(id)
    if (!webhook) return null
    const resolved = await this.resolveWebhookUrl(webhook.hookId)
    let configuredNames: string[] = []
    let secrets: Record<string, string> = {}
    try {
      configuredNames = listWebhookSecretNames(webhook.id)
      const mergedNames = [...new Set([...webhook.secretNames, ...configuredNames])]
      secrets = getWebhookSecrets(webhook.id, mergedNames)
    } catch {
      log.warn('[WebhookService] unable to load webhook secrets')
    }
    const recentDeliveries = listWebhookDeliveries(webhook.id, 30)
    return {
      webhook,
      webhookUrl: resolved.webhookUrl,
      relayConnected: this.isRelayConnected(),
      webhookUrlStatus: resolved.webhookUrlStatus,
      ...(resolved.webhookUrlError ? { webhookUrlError: resolved.webhookUrlError } : {}),
      secretNames: [...new Set([...webhook.secretNames, ...configuredNames])],
      secrets,
      recentDeliveries,
    }
  }

  async testWebhook(input: WebhookTestRequest): Promise<WebhookTestResult> {
    let existing: Webhook | undefined
    if (input.webhookId?.trim()) {
      existing = getWebhook(input.webhookId.trim())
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
      storedSecrets = getWebhookSecrets(existing.id, existing.secretNames)
    }
    const secrets = { ...storedSecrets, ...(input.testSecrets ?? {}) }
    const targets = resolveWebhookTargets(input.targets ?? existing?.targets ?? [])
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
      const result = await executeWebhookVerifier(this.runner, verifier, verifierScript, request, secrets, {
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

    const res = await this.runner.execute(script, request, {}, {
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

  notifyWebhooksChanged(webhookId?: string): void {
    const win = this.deps.getMainWindow?.()
    if (!win || win.isDestroyed()) return
    win.webContents.send(AgentIpcChannels.WEBHOOKS_CHANGED, webhookId ? { webhookId } : {})
  }

  dispose(): void {
    this.runner.dispose()
  }
}

let boundWebhookService: DesktopWebhookService | null = null

export function bindWebhookService(service: DesktopWebhookService | null): void {
  boundWebhookService = service
}

export function getWebhookService(): DesktopWebhookService | null {
  return boundWebhookService
}

export function notifyWebhooksChanged(webhookId?: string): void {
  boundWebhookService?.notifyWebhooksChanged(webhookId)
}

export async function syncWebhookRoutes(): Promise<void> {
  if (!boundWebhookService) return
  await boundWebhookService.syncRelayRoutes().catch(() => {})
}
