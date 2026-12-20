import type {
  WebhookDetail,
  WebhookTarget,
  WebhookTestRequest,
  WebhookTestResult,
  WebhookUrlStatus,
} from '@superone/shared/agent-types'
import { SESSION_DURABLE_EVENT, type EnvironmentEventEnvelope } from '@superone/shared/environment'
import type { AutomationStore } from '../automations/store'
import { WebhookDispatcher } from './dispatcher'
import type { WebhookRemoteDispatch } from './remote-dispatch'
import { WebhookScriptRunner } from './script-runner'
import type { WebhookSecretStore } from './secret-store'
import {
  executeWebhookTestRun,
  handleRelayWebhookFrameWithDispatcher,
  resolveWebhookTargetsWithLookup,
  WebhookRelayTokenManager,
  type RelayWebhookRequestFrame,
  type RelayWebhookResponseFrame,
  type WebhookRelayContext,
} from './service-core'
import type { WebhookSessionSender } from './session-sender'
import type { WebhookStore } from './store'
import type { WebhookResolvedTarget, WebhookTriggerInput } from './types'

export type { RelayWebhookRequestFrame, RelayWebhookResponseFrame }
export type NodeWebhookRelayContext = WebhookRelayContext

export interface NodeWebhookServiceDeps {
  store: WebhookStore
  secrets: WebhookSecretStore
  automations: Pick<AutomationStore, 'get'>
  triggerAutomation: (
    input: WebhookTriggerInput,
  ) => Promise<{ status: 'started' | 'queued' | 'skipped' | 'error'; reason?: string; sessionId?: string }>
  sessionSender: WebhookSessionSender
  isSessionActive: (sessionId: string) => boolean
  remoteDispatch?: WebhookRemoteDispatch
  selfEnvironmentId?: () => string
  getRelayContext?: () => NodeWebhookRelayContext | null
  sendWebhookSync?: (hookIds: readonly string[]) => boolean
  workerScriptPath?: string | null
  fetchFn?: typeof fetch
  log?: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void }
}

export class NodeWebhookService {
  private readonly runner: WebhookScriptRunner
  private readonly dispatcher: WebhookDispatcher
  private readonly relayTokens: WebhookRelayTokenManager
  private readonly log: NonNullable<NodeWebhookServiceDeps['log']>

  constructor(private readonly deps: NodeWebhookServiceDeps) {
    this.log = deps.log ?? {
      info: (...args) => console.info('[NodeWebhookService]', ...args),
      warn: (...args) => console.warn('[NodeWebhookService]', ...args),
    }
    this.relayTokens = new WebhookRelayTokenManager(
      () => deps.getRelayContext?.() ?? null,
      deps.sendWebhookSync,
      { fetchFn: deps.fetchFn, warn: (...args) => this.log.warn(...args) },
    )
    this.runner = new WebhookScriptRunner(deps.workerScriptPath ?? null)
    this.dispatcher = new WebhookDispatcher({
      findByHookId: (hookId) => {
        const webhook = deps.store.findByHookId(hookId)
        if (!webhook) return undefined
        return { webhook, targets: this.resolveTargets(webhook.targets) }
      },
      resolveSecrets: (webhookId, secretNames) => deps.secrets.getAll(webhookId, secretNames),
      triggerAutomation: (input) => deps.triggerAutomation(input),
      sendToSession: (input) => deps.sessionSender.send(input),
      sessionBindings: {
        get: (webhookId, key) => deps.store.getSessionBinding(webhookId, key),
        list: (webhookId, prefix) => deps.store.listSessionBindings(webhookId, prefix),
        bind: (webhookId, key, sessionId, environmentId) => deps.store.bindSession(webhookId, key, sessionId, environmentId),
        unbind: (webhookId, key) => deps.store.unbindSession(webhookId, key),
      },
      isSessionActive: (sessionId) => deps.isSessionActive(sessionId),
      remoteDispatch: deps.remoteDispatch,
      selfEnvironmentId: deps.selfEnvironmentId,
      recordDelivery: (entry) => {
        try {
          deps.store.recordDelivery(entry)
        } catch (err) {
          this.log.warn('failed to record delivery:', err)
        }
      },
      runner: this.runner,
    })
  }

  bindRelay(opts: {
    getRelayContext: () => NodeWebhookRelayContext | null
    sendWebhookSync: (hookIds: readonly string[]) => boolean
  }): void {
    this.relayTokens.bind(opts)
  }

  sendToSessionLocal(input: Parameters<WebhookSessionSender['send']>[0]) {
    return this.deps.sessionSender.send(input)
  }

  isSessionActiveLocal(sessionId: string): boolean {
    return this.deps.isSessionActive(sessionId)
  }

  resolveTargets(targets: readonly WebhookTarget[]): WebhookResolvedTarget[] {
    return resolveWebhookTargetsWithLookup(
      targets,
      (id) => this.deps.automations.get(id),
      this.deps.selfEnvironmentId?.(),
    )
  }

  observeSessionEvent(envelope: EnvironmentEventEnvelope): void {
    if (envelope.aggregateType !== 'session') return
    if (envelope.eventType === SESSION_DURABLE_EVENT.removed) {
      this.deps.store.deleteSessionBindingsForSession(envelope.aggregateId)
      return
    }
    if (
      envelope.eventType === SESSION_DURABLE_EVENT.uiFlags
      && (envelope.payload as { isSettled?: unknown } | undefined)?.isSettled === true
    ) {
      this.deps.store.deleteSessionBindingsForSession(envelope.aggregateId)
    }
  }

  handleRelayWebhookFrame(frame: RelayWebhookRequestFrame): Promise<RelayWebhookResponseFrame> {
    return handleRelayWebhookFrameWithDispatcher(this.dispatcher, frame)
  }

  cacheSyncedTokens(tokens: Record<string, string>): void {
    this.relayTokens.cacheSyncedTokens(tokens)
  }

  syncRelayRoutes(): Promise<{ ok: boolean; count: number; error?: string }> {
    return this.relayTokens.syncRelayRoutes(
      () => this.deps.store.listEnabledHookIds(),
      () => this.deps.store.list().map((w) => w.hookId),
    )
  }

  resolveWebhookUrl(hookId: string): Promise<{
    webhookUrl: string | null
    webhookUrlStatus: WebhookUrlStatus
    webhookUrlError?: string
  }> {
    return this.relayTokens.resolveWebhookUrl(hookId)
  }

  getWebhookUrl(hookId: string): string | null {
    return this.relayTokens.getWebhookUrl(hookId)
  }

  isRelayConnected(): boolean {
    return this.relayTokens.isRelayConnected()
  }

  async getWebhookDetail(id: string): Promise<WebhookDetail | null> {
    const webhook = this.deps.store.get(id)
    if (!webhook) return null
    const resolved = await this.resolveWebhookUrl(webhook.hookId)
    let configuredNames: string[] = []
    try {
      configuredNames = this.deps.secrets.listNames(webhook.id)
    } catch {
      this.log.warn('unable to load webhook secret names')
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
      secretStatus,
      recentDeliveries: this.deps.store.listDeliveries(webhook.id, 30),
      bindings: this.deps.store.listSessionBindings(webhook.id),
    }
  }

  testWebhook(input: WebhookTestRequest): Promise<WebhookTestResult> {
    return executeWebhookTestRun(this.runner, input, {
      getWebhook: (id) => this.deps.store.get(id),
      resolveSecrets: (webhookId, secretNames) => this.deps.secrets.getAll(webhookId, secretNames),
      resolveTargets: (targets) => this.resolveTargets(targets),
    })
  }

  dispose(): void {
    this.deps.sessionSender.dispose()
    this.runner.dispose()
  }
}
