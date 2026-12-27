import { OPERATION_SCOPES, type AuthScope } from '@superone/shared/environment'
import {
  asBotHomeId,
  type BotHomeCancelInput,
  type BotHomeMarkReadInput,
  type BotHomePrincipal,
  type BotHomeReadInput,
  type BotHomeReplyInput,
  type BotHomeSendInput,
  type BotHomeSubscribeInput,
} from '@superone/shared/bot-home'
import { asRecord, mapThrown, requireScopes } from '@superone/runtime/server/rpc-helpers'
import type { RpcContext, RpcResult } from '@superone/runtime/server/rpc-context'
import type { BotService } from '../bots/bot-service'
import type { BotHomeService } from '../bots/bot-home-service'
import type { DesktopExtension } from './desktop-domain'

export interface PhoneBot {
  id: string
  name: string
  emoji?: string
  isMain: boolean
  state: string
  unread: number
  homeId?: string
}

export interface DesktopBotMethodsOptions {
  home?: () => BotHomeService | null
  onHomeSendDispatched?: (input: { botId: string; invocationId: string; requestId: string; principal: BotHomePrincipal; newContext?: boolean }) => Promise<void> | void
  resolvePrincipal?: (client: RpcContext['client']) => BotHomePrincipal
}

export function principalFromRpcClient(client: RpcContext['client']): BotHomePrincipal {
  const sessionId = client.clientSessionId?.trim() || 'anonymous'
  const fingerprint = client.devicePublicKeyFingerprint?.trim()
  if (sessionId.startsWith('window:')) {
    return {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: sessionId,
      windowId: sessionId.slice('window:'.length),
    }
  }
  if (sessionId.startsWith('phone:')) {
    const deviceId = sessionId.slice('phone:'.length)
    return {
      principalId: `phone:${fingerprint || deviceId}`,
      kind: 'paired_phone',
      connectionId: sessionId,
      deviceId,
    }
  }
  if (sessionId === 'local' || sessionId === 'in-process' || sessionId === 'desktop') {
    return {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: sessionId,
    }
  }
  return {
    principalId: `controller:${fingerprint || sessionId}`,
    kind: 'controller_desktop',
    connectionId: sessionId,
    ...(fingerprint ? { deviceId: fingerprint } : {}),
  }
}

export function createDesktopBotMethods(
  bots: () => BotService | null,
  options?: DesktopBotMethodsOptions,
): DesktopExtension {
  const resolvePrincipal = options?.resolvePrincipal ?? principalFromRpcClient
  const requireHome = (): BotHomeService => {
    const service = bots()
    if (!service?.isEnabled()) {
      throw Object.assign(new Error('Bots are off on this desktop.'), { code: 'failed_precondition' })
    }
    const home = options?.home?.()
    if (!home) {
      throw Object.assign(new Error('Bot Home service is unavailable.'), { code: 'failed_precondition' })
    }
    return home
  }

  const handlers: Record<
    string,
    { scopes: readonly AuthScope[]; run: (p: Record<string, unknown>, principal: BotHomePrincipal) => unknown }
  > = {
    'bots.list': {
      scopes: OPERATION_SCOPES.readSession,
      run: (): { bots: PhoneBot[] } => {
        const service = bots()
        if (!service?.isEnabled()) return { bots: [] }
        return {
          bots: service.list().map((bot) => ({
            id: bot.id,
            name: bot.name,
            ...(bot.avatar?.emoji ? { emoji: bot.avatar.emoji } : {}),
            isMain: bot.isMain,
            state: bot.state,
            unread: bot.unread,
            ...(bot.homeId ? { homeId: bot.homeId } : {}),
          })),
        }
      },
    },
    'bots.openHome': {
      scopes: OPERATION_SCOPES.operateSession,
      run: (p) => {
        const service = bots()
        if (!service?.isEnabled()) throw Object.assign(new Error('Bots are off on this desktop.'), { code: 'failed_precondition' })
        const botId = typeof p.botId === 'string' ? p.botId : ''
        return service.openHome(botId)
      },
    },
    'bot.home.open': {
      scopes: OPERATION_SCOPES.readSession,
      run: (p, principal) => {
        const botId = typeof p.botId === 'string' ? p.botId : ''
        return requireHome().openHome(botId, principal)
      },
    },
    'bot.home.read': {
      scopes: OPERATION_SCOPES.readSession,
      run: (p, principal) => {
        const input: BotHomeReadInput = {
          ...(typeof p.botId === 'string' ? { botId: p.botId } : {}),
          ...(typeof p.homeId === 'string' ? { homeId: asBotHomeId(p.homeId) } : {}),
          ...(typeof p.beforePosition === 'number' ? { beforePosition: p.beforePosition } : {}),
          ...(typeof p.limit === 'number' ? { limit: p.limit } : {}),
        }
        return requireHome().readHome(input, principal)
      },
    },
    'bot.home.subscribe': {
      scopes: OPERATION_SCOPES.readSession,
      run: (p, principal) => {
        const input: BotHomeSubscribeInput = {
          ...(typeof p.botId === 'string' ? { botId: p.botId } : {}),
          ...(typeof p.homeId === 'string' ? { homeId: asBotHomeId(p.homeId) } : {}),
          afterChangeSeq: typeof p.afterChangeSeq === 'number' ? p.afterChangeSeq : 0,
          ...(typeof p.limit === 'number' ? { limit: p.limit } : {}),
        }
        return requireHome().subscribeHome(input, principal)
      },
    },
    'bot.home.send': {
      scopes: OPERATION_SCOPES.operateSession,
      run: async (p, principal) => {
        const input: BotHomeSendInput = {
          ...(typeof p.botId === 'string' ? { botId: p.botId } : {}),
          ...(typeof p.homeId === 'string' ? { homeId: asBotHomeId(p.homeId) } : {}),
          clientMessageId: typeof p.clientMessageId === 'string' ? p.clientMessageId : '',
          text: typeof p.text === 'string' ? p.text : '',
          ...(Array.isArray(p.attachments) ? { attachments: p.attachments as BotHomeSendInput['attachments'] } : {}),
          ...(typeof p.replyToEntryId === 'string' ? { replyToEntryId: p.replyToEntryId } : {}),
          ...(typeof p.source === 'string' ? { source: p.source as BotHomeSendInput['source'] } : {}),
          ...(p.newContext === true ? { newContext: true } : {}),
        }
        const home = requireHome()
        const result = home.sendHome(input, principal)
        if (!result.deduplicated && options?.onHomeSendDispatched) {
          await options.onHomeSendDispatched({
            botId: result.request.botId,
            invocationId: result.invocation.invocationId,
            requestId: result.request.requestId,
            principal,
            newContext: input.newContext === true,
          })
        }
        return result
      },
    },
    'bot.home.reply': {
      scopes: OPERATION_SCOPES.operateSession,
      run: (p, principal) => {
        const input: BotHomeReplyInput = {
          ...(typeof p.botId === 'string' ? { botId: p.botId } : {}),
          ...(typeof p.homeId === 'string' ? { homeId: asBotHomeId(p.homeId) } : {}),
          questionId: typeof p.questionId === 'string' ? p.questionId : '',
          ...(typeof p.expectedRevision === 'number' ? { expectedRevision: p.expectedRevision } : {}),
          answer: p.answer,
          ...(typeof p.leaseId === 'string' ? { leaseId: p.leaseId } : {}),
          ...(typeof p.generation === 'number' ? { generation: p.generation } : {}),
        }
        return requireHome().replyInteraction(input, principal)
      },
    },
    'bot.home.markRead': {
      scopes: OPERATION_SCOPES.readSession,
      run: (p, principal) => {
        const input: BotHomeMarkReadInput = {
          ...(typeof p.botId === 'string' ? { botId: p.botId } : {}),
          ...(typeof p.homeId === 'string' ? { homeId: asBotHomeId(p.homeId) } : {}),
          position: typeof p.position === 'number' ? p.position : 0,
          ...(typeof p.changeSeq === 'number' ? { changeSeq: p.changeSeq } : {}),
        }
        requireHome().markRead(input, principal)
        return { ok: true }
      },
    },
    'bot.home.cancel': {
      scopes: OPERATION_SCOPES.operateSession,
      run: (p, principal) => {
        const input: BotHomeCancelInput = {
          ...(typeof p.botId === 'string' ? { botId: p.botId } : {}),
          ...(typeof p.homeId === 'string' ? { homeId: asBotHomeId(p.homeId) } : {}),
          ...(typeof p.taskId === 'string' ? { taskId: p.taskId } : {}),
          ...(typeof p.invocationId === 'string' ? { invocationId: p.invocationId } : {}),
          ...(typeof p.runId === 'string' ? { runId: p.runId } : {}),
        }
        return requireHome().cancelWork(input, principal)
      },
    },
  }

  return {
    dispatch: async (method: string, payload: unknown, ctx: Pick<RpcContext, 'client'>): Promise<RpcResult | null> => {
      const handler = Object.hasOwn(handlers, method) ? handlers[method] : undefined
      if (!handler) return null
      const denied = requireScopes(ctx.client, handler.scopes)
      if (denied) return denied
      try {
        const principal = resolvePrincipal(ctx.client)
        return { result: await handler.run(asRecord(payload), principal) }
      } catch (err) {
        return mapThrown(err)
      }
    },
    methods: new Set(Object.keys(handlers)),
  }
}
