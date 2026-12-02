/**
 * `notify_user` (docs/features/bots.md §Reaching the user): the one way a bot
 * reaches the user when it cannot continue without them. The host routes it to
 * the channels the user configured; the bot names nobody and picks no channel.
 * The message also lands in the bot's Home Thread and counts as unread.
 */

import { NOTIFY_USER_MESSAGE_MAX } from '@superone/shared/environment/host-action-bot-descriptors'
import { BOTS_DISABLED_MESSAGE, getBotService } from '../bots/bot-service'
import { buildBotNoticeMessage } from '@superone/shared/bot'
import { remoteProjectKey } from '@superone/shared/remote-resource-key'
import { botForNodeSession, getBotRow, incrementBotNodeUnread, incrementBotUnread, newestBotNodeSession } from '../db/db-bots'
import { botNodeId } from '../bots/bot-node'
import { notifyBotList } from '../session/session-list-watch'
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
  const { message } = read
  const home = bots.ensureHomeThread(owner.bot.id)
  const outcome = notifier?.({ botId: owner.bot.id, botName: owner.bot.name, sessionId: home.sessionId, projectPath: home.projectPath, message }) ?? 'disabled'
  // The message stays in the Home Thread whatever the channels did, so the user finds it there.
  const host = deps.sessionHost as Pick<SessionManager, 'getSession' | 'resumeSession'> | null
  const session = host?.getSession(home.sessionId) ?? host?.resumeSession?.(home.sessionId, { passive: true })
  session?.appendTranscriptMessage(buildBotNoticeMessage({ kind: 'notify', botId: owner.bot.id, message, delivered: outcome === 'delivered' }, message))
  if (incrementBotUnread(home.sessionId)) notifyBotList()
  return outcomeReply(outcome)
}

/**
 * `notify_user` from a bot's session on its paired node, arriving as a Host
 * Action. Only a session this desktop started there for the bot (not a work
 * session) may send it, and only from the node the bot is bound to. The
 * notification links to the bot's Home Thread on the node and counts as
 * unread on its row; the node's transcript is the node's.
 */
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
  const home = newestBotNodeSession(bot.id, 'home', environmentId, bot.spec.runtime.harnessId) ?? ref
  if (!home) return result({ status: 'error', message: 'Open the bot once on the desktop to start its Home Thread there.' }, true)
  const outcome = notifier?.({
    botId: bot.id, botName: bot.name, sessionId: home.sessionId, projectPath: remoteProjectKey(input.connectionId, home.homePath), message: read.message,
  }) ?? 'disabled'
  if (incrementBotNodeUnread(home.environmentId, home.sessionId)) notifyBotList()
  return outcomeReply(outcome, false)
}

/** `inThread`: the message was also appended to the Home Thread (a bot on this machine). */
function outcomeReply(outcome: BotNotifyOutcome, inThread = true) {
  return result({
    status: 'ok',
    delivered: outcome === 'delivered',
    ...(outcome === 'limited' ? { note: inThread ? 'You have reached the user several times recently; this one was kept in your Home Thread only. Wait for the user.' : 'You have reached the user several times recently; this one was not sent. Wait for the user.' } : {}),
    ...(outcome === 'disabled' ? { note: inThread ? 'The user turned these notifications off; the message is in your Home Thread.' : 'The user turned these notifications off.' } : {}),
  })
}
