/**
 * `notify_user` (docs/features/bots.md §Reaching the user): the one way a bot
 * reaches the user when it cannot continue without them. The host routes it to
 * the channels the user configured; the bot names nobody and picks no channel.
 * The message also lands in the bot's Home Thread and counts as unread.
 */

import { NOTIFY_USER_MESSAGE_MAX } from '@superone/shared/environment/host-action-bot-descriptors'
import { BOTS_DISABLED_MESSAGE, getBotService } from '../bots/bot-service'
import { buildBotNoticeMessage } from '../bots/bot-notice'
import { incrementBotUnread } from '../db-bots'
import { notifyBotList } from '../session-list-watch'
import type { BotNotifyOutcome } from '../notifications/notification-service'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'
import type { SessionManager } from '../session/types'

type Notifier = (input: { botId: string; botName: string; sessionId: string; projectPath?: string; message: string }) => BotNotifyOutcome

let notifier: Notifier | null = null

/** Bound from main to `NotificationService.notifyAgent`. */
export function setBotNotifier(next: Notifier | null): void {
  notifier = next
}

function result(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], ...(isError ? { isError: true as const } : {}) }
}

export async function notifyUserHandler(args: { message: string }, deps: BuiltInSuperoneToolDeps) {
  const bots = getBotService()
  if (!bots?.isEnabled()) return result({ status: 'error', message: BOTS_DISABLED_MESSAGE }, true)
  const owner = bots.sessionBot(deps.sessionId)
  if (!owner || owner.review || owner.role === 'work') return result({ status: 'error', message: 'notify_user is for a bot\'s own sessions.' }, true)
  const message = typeof args.message === 'string' ? args.message.trim() : ''
  if (!message) return result({ status: 'error', message: 'message must be a non-empty string.' }, true)
  if (message.length > NOTIFY_USER_MESSAGE_MAX) return result({ status: 'error', message: `message must be at most ${NOTIFY_USER_MESSAGE_MAX} characters.` }, true)
  const home = bots.ensureHomeThread(owner.bot.id)
  const outcome = notifier?.({ botId: owner.bot.id, botName: owner.bot.name, sessionId: home.sessionId, projectPath: home.projectPath, message }) ?? 'disabled'
  // The message stays in the Home Thread whatever the channels did, so the user finds it there.
  const host = deps.sessionHost as Pick<SessionManager, 'getSession' | 'resumeSession'> | null
  const session = host?.getSession(home.sessionId) ?? host?.resumeSession?.(home.sessionId, { passive: true })
  session?.appendTranscriptMessage(buildBotNoticeMessage({ kind: 'notify', botId: owner.bot.id, message, delivered: outcome === 'delivered' }, message))
  if (incrementBotUnread(home.sessionId)) notifyBotList()
  return result({
    status: 'ok',
    delivered: outcome === 'delivered',
    ...(outcome === 'limited' ? { note: 'You have reached the user several times recently; this one was kept in your Home Thread only. Wait for the user.' } : {}),
    ...(outcome === 'disabled' ? { note: 'The user turned these notifications off; the message is in your Home Thread.' } : {}),
  })
}
