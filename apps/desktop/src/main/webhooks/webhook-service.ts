import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BrowserWindow } from 'electron'
import {
  AgentIpcChannels,
  type WebhookDeliveryRecord,
  type WebhookDetail,
  type WebhookTarget,
  type WebhookTestRequest,
  type WebhookTestResult,
  type WebhookUrlStatus,
} from '@superone/shared/agent-types'
import {
  WebhookDispatcher,
  WebhookRelayTokenManager,
  WebhookScriptRunner,
  executeWebhookTestRun,
  handleRelayWebhookFrameWithDispatcher,
  isRemoteWebhookEnvironment,
  resolveWebhookTargetsWithLookup,
  type RelayWebhookRequestFrame,
  type RelayWebhookResponseFrame,
  type WebhookRemoteDispatch,
  type WebhookResolvedTarget,
  type WebhookSendToSessionInput,
  type WebhookSessionBindingStore,
  type WebhookTriggerInput,
} from '@superone/runtime/webhooks'
import { getAutomation } from '../db/db-automations'
import {
  bindWebhookSession,
  deleteWebhookSessionBindingsForSession,
  deleteWebhookSessionBindingsForSessions,
  findWebhookByHookId,
  getWebhook,
  getWebhookSecrets,
  getWebhookSessionBinding,
  isWebhookSessionActive,
  listEnabledWebhookHookIds,
  listWebhookDeliveries,
  listWebhookSecretNames,
  listWebhookSessionBindings,
  listWebhooks,
  unbindWebhookSession,
} from '../db/db-webhooks'
import { watchSessionDeletes, watchSessionSettles } from '../session/session-list-watch'
import log from '../logger'

export type { RelayWebhookRequestFrame, RelayWebhookResponseFrame }

export interface DesktopWebhookServiceDeps {
  triggerAutomation: (
    input: WebhookTriggerInput,
  ) => Promise<{ status: 'started' | 'queued' | 'skipped' | 'error'; reason?: string; sessionId?: string }>
  sendToSession?: (
    input: WebhookSendToSessionInput,
  ) => Promise<{ status: 'started' | 'queued' | 'skipped' | 'error'; reason?: string; sessionId?: string }>
  sessionBindings?: WebhookSessionBindingStore
  isSessionActive?: (sessionId: string) => boolean
  remoteDispatch?: WebhookRemoteDispatch
  selfEnvironmentId?: () => string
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

export function resolveWebhookTargets(
  targets: readonly WebhookTarget[],
  selfEnvironmentId?: string,
): WebhookResolvedTarget[] {
  return resolveWebhookTargetsWithLookup(targets, (id) => getAutomation(id), selfEnvironmentId)
}

export class DesktopWebhookService {
  private readonly runner: WebhookScriptRunner
  private readonly dispatcher: WebhookDispatcher
  private readonly relayTokens: WebhookRelayTokenManager
  private readonly unwatchDeletes: () => void
  private readonly unwatchSettles: () => void

  constructor(private readonly deps: DesktopWebhookServiceDeps) {
    this.runner = new WebhookScriptRunner(resolveWorkerScriptPath())
    this.relayTokens = new WebhookRelayTokenManager(
      () => {
        const ctx = this.deps.getRelayContext()
        if (!ctx?.relayUrl) return null
        return {
          relayUrl: ctx.relayUrl,
          connected: ctx.connected,
          auth: { kind: 'channelKey', channelKeyHex: ctx.channelKeyHex },
        }
      },
      deps.sendWebhookSync,
      { warn: (...args) => log.warn('[WebhookService]', ...args) },
    )
    const isSessionActive = deps.isSessionActive ?? isWebhookSessionActive
    const sessionBindings: WebhookSessionBindingStore = deps.sessionBindings ?? {
      get: (webhookId, key) => getWebhookSessionBinding(webhookId, key),
      list: (webhookId, prefix) => listWebhookSessionBindings(webhookId, prefix),
      bind: (webhookId, key, sessionId, environmentId) => {
        const isRemote = isRemoteWebhookEnvironment(environmentId, this.deps.selfEnvironmentId?.())
        if (!isRemote && !isSessionActive(sessionId)) {
          return { ok: false, reason: 'session_not_found' }
        }
        return bindWebhookSession(webhookId, key, sessionId, isRemote ? environmentId!.trim() : undefined)
      },
      unbind: (webhookId, key) => unbindWebhookSession(webhookId, key),
    }
    this.unwatchDeletes = watchSessionDeletes((sessionIds) => {
      try {
        deleteWebhookSessionBindingsForSessions(sessionIds)
      } catch {
        return
      }
    })
    this.unwatchSettles = watchSessionSettles((sessionId) => {
      try {
        deleteWebhookSessionBindingsForSession(sessionId)
      } catch {
        return
      }
    })
    this.dispatcher = new WebhookDispatcher({
      findByHookId: (hookId) => {
        const webhook = findWebhookByHookId(hookId)
        if (!webhook) return undefined
        return {
          webhook,
          targets: resolveWebhookTargets(webhook.targets, this.deps.selfEnvironmentId?.()),
        }
      },
      resolveSecrets: (webhookId, secretNames) => this.deps.resolveSecrets?.(webhookId, secretNames) ?? {},
      triggerAutomation: (input) => this.deps.triggerAutomation(input),
      sendToSession: this.deps.sendToSession ? (input) => this.deps.sendToSession!(input) : undefined,
      sessionBindings,
      isSessionActive,
      remoteDispatch: this.deps.remoteDispatch,
      selfEnvironmentId: this.deps.selfEnvironmentId,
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

  sendToSessionLocal(input: WebhookSendToSessionInput) {
    if (!this.deps.sendToSession) {
      return Promise.resolve({ status: 'error' as const, reason: 'session_send_unavailable' })
    }
    return this.deps.sendToSession(input)
  }

  isSessionActiveLocal(sessionId: string): boolean {
    const check = this.deps.isSessionActive ?? isWebhookSessionActive
    return check(sessionId)
  }

  handleRelayWebhookFrame(frame: RelayWebhookRequestFrame): Promise<RelayWebhookResponseFrame> {
    return handleRelayWebhookFrameWithDispatcher(this.dispatcher, frame)
  }

  cacheSyncedTokens(tokens: Record<string, string>): void {
    this.relayTokens.cacheSyncedTokens(tokens)
  }

  syncRelayRoutes(): Promise<{ ok: boolean; count: number; error?: string }> {
    return this.relayTokens.syncRelayRoutes(
      () => listEnabledWebhookHookIds(),
      () => listWebhooks().map((w) => w.hookId),
    )
  }

  resolveWebhookUrl(hookId: string): Promise<{
    webhookUrl: string | null
    webhookUrlStatus: WebhookUrlStatus
    webhookUrlError?: string
  }> {
    return this.relayTokens.resolveWebhookUrl(hookId)
  }

  async ensureWebhookUrl(hookId: string): Promise<string | null> {
    const resolved = await this.resolveWebhookUrl(hookId)
    return resolved.webhookUrl
  }

  getWebhookUrl(hookId: string): string | null {
    return this.relayTokens.getWebhookUrl(hookId)
  }

  isRelayConnected(): boolean {
    return this.relayTokens.isRelayConnected()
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
    const configured = new Set(configuredNames)
    const secretNames = [...new Set([...webhook.secretNames, ...configuredNames])]
    const secretStatus: Record<string, 'configured' | 'missing'> = {}
    for (const name of secretNames) {
      secretStatus[name] = configured.has(name) ? 'configured' : 'missing'
    }
    return {
      webhook,
      webhookUrl: resolved.webhookUrl,
      relayConnected: this.isRelayConnected(),
      webhookUrlStatus: resolved.webhookUrlStatus,
      ...(resolved.webhookUrlError ? { webhookUrlError: resolved.webhookUrlError } : {}),
      secretNames,
      secrets,
      secretStatus,
      bindings: listWebhookSessionBindings(webhook.id),
      recentDeliveries: listWebhookDeliveries(webhook.id, 30),
    }
  }

  testWebhook(input: WebhookTestRequest): Promise<WebhookTestResult> {
    return executeWebhookTestRun(this.runner, input, {
      getWebhook,
      resolveSecrets: (webhookId, secretNames) => getWebhookSecrets(webhookId, secretNames),
      resolveTargets: (targets) => resolveWebhookTargets(targets, this.deps.selfEnvironmentId?.()),
    })
  }

  notifyWebhooksChanged(webhookId?: string): void {
    const win = this.deps.getMainWindow?.()
    if (!win || win.isDestroyed()) return
    win.webContents.send(AgentIpcChannels.WEBHOOKS_CHANGED, webhookId ? { webhookId } : {})
  }

  dispose(): void {
    this.unwatchDeletes()
    this.unwatchSettles()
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
