/**
 * Bots for the phone (docs/features/bots.md): the list its workspace shows
 * and a way to open a bot's Home Thread. Desktop-only methods; a CLI node does
 * not serve them, and a phone that finds them unserved shows no Bots group.
 */

import { OPERATION_SCOPES, type AuthScope } from '@superone/shared/environment'
import { asRecord, mapThrown, requireScopes } from '@superone/runtime/server/rpc-helpers'
import type { RpcContext, RpcResult } from '@superone/runtime/server/rpc-context'
import type { BotService } from '../bots/bot-service'
import type { DesktopExtension } from './desktop-domain'

export interface PhoneBot {
  id: string
  name: string
  emoji?: string
  isMain: boolean
  state: string
  unread: number
}

export function createDesktopBotMethods(bots: () => BotService | null): DesktopExtension {
  const handlers: Record<string, { scopes: readonly AuthScope[]; run: (p: Record<string, unknown>) => unknown }> = {
    'bots.list': {
      scopes: OPERATION_SCOPES.readSession,
      run: (): { bots: PhoneBot[] } => {
        const service = bots()
        if (!service?.isEnabled()) return { bots: [] }
        return {
          bots: service.list().map((bot) => ({
            id: bot.id, name: bot.name, ...(bot.avatar?.emoji ? { emoji: bot.avatar.emoji } : {}), isMain: bot.isMain, state: bot.state, unread: bot.unread,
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
        return service.ensureHomeThread(botId)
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
        return { result: await handler.run(asRecord(payload)) }
      } catch (err) {
        return mapThrown(err)
      }
    },
    methods: new Set(Object.keys(handlers)),
  }
}
