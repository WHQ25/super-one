import type { HarnessId } from '@superone/shared/agent-types'
import type { BotToolKind } from '@superone/shared/bot-management'
import { OPERATION_SCOPES } from '@superone/shared/environment'
import { requireScopes } from '@superone/runtime/server/rpc-helpers'
import type { RpcResult } from '@superone/runtime/server'
import type { RpcContext } from './handlers'
import type { NodeBotToolsReloader } from '../session/node-bot-tools'

export const BOT_TOOLS_RPC_METHODS = [
  'bot.syncSecrets',
  'bot.tools',
  'bot.reloadTools',
  'bot.toggleMcpServer',
  'bot.removeTool',
] as const

export interface BotToolsRpcContext {
  client: RpcContext['client']
  botToolsReloader?: NodeBotToolsReloader
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function isToolKind(value: unknown): value is BotToolKind {
  return value === 'mcp' || value === 'skill' || value === 'miniapp' || value === 'cli'
}

const ADMIN_ONLY_BOT_METHODS = new Set(['bot.syncSecrets', 'bot.toggleMcpServer', 'bot.removeTool'])

export async function dispatchBotToolsRpc(
  method: string,
  payload: unknown,
  ctx: BotToolsRpcContext,
): Promise<RpcResult | null> {
  if (!(BOT_TOOLS_RPC_METHODS as readonly string[]).includes(method)) return null
  const isAdminOnly = ADMIN_ONLY_BOT_METHODS.has(method)
  if (isAdminOnly && ctx.client.mesh) {
    return { error: { code: 'forbidden', message: `${method} cannot be called by mesh peers` } }
  }
  const denied = requireScopes(ctx.client, isAdminOnly ? OPERATION_SCOPES.adminNode : OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const reloader = ctx.botToolsReloader
  if (!reloader) {
    return { error: { code: 'failed_precondition', message: `${method} is not available on this node` } }
  }
  const p = asRecord(payload)
  const botId = typeof p.botId === 'string' ? p.botId.trim() : ''
  if (!botId) {
    return { error: { code: 'invalid_argument', message: 'botId is required' } }
  }

  try {
    if (method === 'bot.syncSecrets') {
      const raw = p.secrets
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { error: { code: 'invalid_argument', message: 'secrets map is required' } }
      }
      reloader.setSecrets(botId, raw as Record<string, string>)
      return { result: { ok: true } }
    }

    const harnessId = typeof p.harnessId === 'string' ? (p.harnessId as HarnessId) : null
    if (!harnessId) {
      return { error: { code: 'invalid_argument', message: 'harnessId is required' } }
    }

    if (method === 'bot.tools') {
      return { result: await reloader.botToolsView(botId, harnessId) }
    }
    if (method === 'bot.reloadTools') {
      await reloader.reloadBot(botId)
      return { result: await reloader.botToolsView(botId, harnessId) }
    }
    if (method === 'bot.toggleMcpServer') {
      const name = typeof p.name === 'string' ? p.name.trim() : ''
      if (!name || typeof p.disabled !== 'boolean') {
        return { error: { code: 'invalid_argument', message: 'name and disabled are required' } }
      }
      return { result: await reloader.toggleMcpServer(botId, harnessId, name, p.disabled) }
    }
    if (method === 'bot.removeTool') {
      const name = typeof p.name === 'string' ? p.name.trim() : ''
      if (!isToolKind(p.kind) || !name) {
        return { error: { code: 'invalid_argument', message: 'kind and name are required' } }
      }
      return { result: await reloader.removeTool(botId, harnessId, p.kind, name) }
    }
  } catch (err) {
    return { error: { code: 'failed_precondition', message: err instanceof Error ? err.message : String(err) } }
  }
  return null
}
