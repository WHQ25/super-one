import { BOT_TOOLS_RELOAD_CONTINUE_MAX } from '@superone/shared/environment/host-action-bot-descriptors'
import { BOTS_DISABLED_MESSAGE, getBotService } from '../bots/bot-service'
import { BotToolsReloader, type BotToolsReloadScope } from '../bots/bot-tools-reload'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

export interface BotToolsReloadArgs {
  scope?: BotToolsReloadScope
  continueWith?: string
}

function reply(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    ...(isError ? { isError: true as const } : {}),
  }
}

export async function botToolsReloadHandler(args: BotToolsReloadArgs, deps: BuiltInSuperoneToolDeps) {
  const bots = getBotService()
  if (!bots?.isEnabled()) return reply({ status: 'error', message: BOTS_DISABLED_MESSAGE }, true)
  const owner = bots.sessionBot(deps.sessionId)
  if (!owner || owner.review || owner.role === 'work') {
    return reply({ status: 'error', message: 'bot_tools_reload is only available in a bot\'s own sessions.' }, true)
  }
  const scope = args?.scope ?? 'all'
  if (scope !== 'all' && scope !== 'mcp' && scope !== 'skill' && scope !== 'miniapp') {
    return reply({ status: 'error', message: 'scope must be one of: all, mcp, skill, miniapp.' }, true)
  }
  if (args?.continueWith !== undefined) {
    if (typeof args.continueWith !== 'string') {
      return reply({ status: 'error', message: 'continueWith must be a string.' }, true)
    }
    if (args.continueWith.length > BOT_TOOLS_RELOAD_CONTINUE_MAX) {
      return reply({ status: 'error', message: `continueWith must be at most ${BOT_TOOLS_RELOAD_CONTINUE_MAX} characters.` }, true)
    }
  }
  const reloader = BotToolsReloader.getInstance()
  if (!reloader) {
    return reply({ status: 'error', message: 'Bot tools reloader is not initialized.' }, true)
  }
  const result = await reloader.reloadForSession(deps.sessionId, {
    scope,
    continueWith: args?.continueWith,
    midTurn: true,
  })
  return reply(result, !result.ok)
}
