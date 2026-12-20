import {
  dispatchWebhookDispatchRpc,
  WEBHOOK_DISPATCH_RPC_METHODS,
  type ProjectsPort,
  type RpcExtensionDispatch,
} from '@superone/runtime/server'
import { AUTOMATION_RPC_METHODS, dispatchAutomationRpc, type AutomationRpcContext } from '@superone/runtime/server/rpc-automations'
import { dispatchSessionProviderRpc, SESSION_PROVIDER_RPC_METHODS } from '@superone/runtime/server/rpc-session-providers'
import type { SessionProviderStore } from '@superone/runtime/session'
import { getWebhookService } from '../webhooks/webhook-service'
import { redactedSessionProviderStore } from './desktop-session-providers'

/** This desktop's configuration stores, as its window keeps them. */
export interface DesktopConfig {
  /** The session provider profiles the window's settings edit. */
  sessionProviders: SessionProviderStore
  /** The automations the window's sidebar lists and the scheduler that runs them (`desktop-automations-port.ts`). */
  automations: Pick<AutomationRpcContext, 'automations' | 'automationService'>
}

/**
 * The CLI node's `sessionProviders.*` and `automation.*` families over this
 * desktop's own stores, so every client edits what the window edits. Profile
 * secrets stay on this desktop (`desktop-session-providers.ts`).
 */
export function createDesktopConfigMethods(config: DesktopConfig, projects: ProjectsPort): { dispatch: RpcExtensionDispatch; methods: ReadonlySet<string> } {
  const sessionProviders = redactedSessionProviderStore(config.sessionProviders)
  return {
    dispatch: async (method, payload, ctx) =>
      dispatchSessionProviderRpc(method, payload, { client: ctx.client, sessionProviders })
      ?? await dispatchAutomationRpc(method, payload, { client: ctx.client, projects, ...config.automations })
      ?? await dispatchWebhookDispatchRpc(method, payload, {
        client: ctx.client,
        sendToSession: (input) => {
          const service = getWebhookService()
          if (!service) return Promise.resolve({ status: 'error' as const, reason: 'webhook_service_unavailable' })
          return service.sendToSessionLocal(input)
        },
        isSessionActive: (sessionId) => getWebhookService()?.isSessionActiveLocal(sessionId) ?? false,
      }),
    methods: new Set([...SESSION_PROVIDER_RPC_METHODS, ...AUTOMATION_RPC_METHODS, ...WEBHOOK_DISPATCH_RPC_METHODS]),
  }
}
