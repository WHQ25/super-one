/**
 * `notify_user` (docs/features/bots.md §Reaching the user): the one way a bot
 * reaches the user when it cannot continue without them. The host routes it to
 * the channels the user configured; the bot names nobody and picks no channel.
 * The notification links to the public Home without posting a message.
 */

import { NOTIFY_USER_MESSAGE_MAX } from '@superone/shared/environment/host-action-bot-descriptors'
import { BOTS_DISABLED_MESSAGE, getBotService } from '../bots/bot-service'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { botForNodeSession, getBotRow } from '../db/db-bots'
import { botNodeId } from '../bots/bot-node'
import type { BotNotifyOutcome } from '../notifications/notification-service'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

type Notifier = (input: { botId: string; botName: string; sessionId: string; projectPath?: string; message: string }) => BotNotifyOutcome

let notifier: Notifier | null = null

/** Bound from main to `NotificationService.notifyAgent`. */
export function setBotNotifier(next: Notifier | null): void {
  notifier = next
}

function result(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], ...(isError ? { isError: true as const } : {}) }
}

const NOT_OWN_SESSION = 'notify_user is for a bot\'s own sessions.'

/** The trimmed message, or the error reply for a bad one. */
function readMessage(args: { message?: unknown }): { message: string } | { error: ReturnType<typeof result> } {
  const message = typeof args.message === 'string' ? args.message.trim() : ''
  if (!message) return { error: result({ status: 'error', message: 'message must be a non-empty string.' }, true) }
  if (message.length > NOTIFY_USER_MESSAGE_MAX) return { error: result({ status: 'error', message: `message must be at most ${NOTIFY_USER_MESSAGE_MAX} characters.` }, true) }
  return { message }
}

export async function notifyUserHandler(args: { message: string }, deps: BuiltInSuperoneToolDeps) {
  const bots = getBotService()
  if (!bots?.isEnabled()) return result({ status: 'error', message: BOTS_DISABLED_MESSAGE }, true)
  const owner = bots.sessionBot(deps.sessionId)
  if (!owner || owner.review || owner.role === 'work') return result({ status: 'error', message: NOT_OWN_SESSION }, true)
  const read = readMessage(args)
  if ('error' in read) return read.error
  return sendAlert(owner.bot, read.message)
}

/**
 * `notify_user` from a bot's session on its node. The session is one this
 * desktop started there for the bot, or one the node's scheduler started for
 * the bot's routine (`nodeOwner`, read from the node's session record); either
 * way the bot must be bound to that node.
 */
export async function notifyUserFromNode(input: {
  environmentId: string | null
  connectionId: string
  sessionId: string
  args: { message?: unknown }
  loadNodeOwner?: () => Promise<{ botId: string; role: string } | null>
}) {
  const bots = getBotService()
  if (!bots?.isEnabled()) return result({ status: 'error', message: BOTS_DISABLED_MESSAGE }, true)
  const environmentId = input.environmentId
  const ref = environmentId ? botForNodeSession(environmentId, input.sessionId) : null
  const owner = ref ? { botId: ref.botId, role: ref.role as string } : await input.loadNodeOwner?.() ?? null
  const bot = owner ? getBotRow(owner.botId) : null
  if (!environmentId || !owner || owner.role === 'work' || !bot?.spec || botNodeId(bot) !== environmentId) return result({ status: 'error', message: NOT_OWN_SESSION }, true)
  const read = readMessage(input.args)
  if ('error' in read) return read.error
  return sendAlert(bot, read.message)
}

function sendAlert(bot: { id: string; name: string; homePath?: string | null }, message: string) {
  try {
    const outcome = notifier?.({
      botId: bot.id, botName: bot.name, sessionId: botHomeIdFor(bot.id),
      projectPath: bot.homePath ?? undefined, message,
    }) ?? 'disabled'
    return result({
      status: 'ok',
      delivered: outcome === 'delivered',
      ...(outcome === 'limited' ? { note: 'Notification rate limit reached. Wait for the user.' } : {}),
      ...(outcome === 'disabled' ? { note: 'The user turned these notifications off.' } : {}),
    })
  } catch (err) {
    return result({ status: 'error', delivered: false, message: err instanceof Error ? err.message : String(err) }, true)
  }
}
