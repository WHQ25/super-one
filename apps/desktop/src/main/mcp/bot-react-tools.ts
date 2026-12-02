import { BOTS_DISABLED_MESSAGE, getBotService } from '../bots/bot-service'
import { getRoomRow, listRoomMessages, roomForSession } from '../db/db-bot-rooms'
import { toggleBotMessageReaction } from '../db/db-bot-reactions'
import type { SessionManager } from '../session/types'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

function result(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], ...(isError ? { isError: true as const } : {}) }
}

function firstEmoji(raw: unknown): string | null {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed) return null
  const graphemes = Array.from(trimmed)
  if (graphemes.length === 0 || graphemes.length > 8) return null
  return trimmed
}

export async function messageReactHandler(
  args: { emoji?: string; messageId?: string; roomId?: string },
  deps: Pick<BuiltInSuperoneToolDeps, 'sessionId' | 'sessionHost'>,
) {
  const bots = getBotService()
  if (!bots?.isEnabled()) return result({ status: 'error', message: BOTS_DISABLED_MESSAGE }, true)
  const owner = bots.sessionBot(deps.sessionId)
  if (!owner || owner.review || owner.role === 'work') {
    return result({ status: 'error', message: 'message_react is for a bot\'s own sessions.' }, true)
  }
  const emoji = firstEmoji(args.emoji)
  if (!emoji) {
    return result({ status: 'error', message: 'emoji must be a non-empty emoji string.' }, true)
  }

  const bot = owner.bot
  const roomId = args.roomId?.trim() || (owner.role === 'room' ? roomForSession(deps.sessionId) : null)
  if (roomId) {
    const room = getRoomRow(roomId)
    if (!room || !room.members.some((member) => member.botId === bot.id)) {
      return result({ status: 'error', message: `You are not a member of room ${roomId}.` }, true)
    }
    const messages = listRoomMessages(roomId, { limit: 100 })
    const target = args.messageId?.trim()
      ? messages.find((m) => m.id === args.messageId!.trim())
      : [...messages].reverse().find((m) => m.sender.kind === 'user' || m.sender.botId !== bot.id)
    if (!target) {
      return result({ status: 'error', message: 'No target message found in room.' }, true)
    }
    if (target.sender.kind === 'bot' && target.sender.botId === bot.id) {
      return result({ status: 'error', message: 'Cannot react to your own message.' }, true)
    }
    const sessionKey = `room:${roomId}`
    toggleBotMessageReaction({
      botId: bot.id,
      sessionId: sessionKey,
      messageId: target.id,
      emoji,
      reactorKind: 'bot',
      reactorId: bot.id,
      reactorName: bot.name,
      messageExcerpt: target.content,
      mode: 'set',
    })
    return result({ status: 'ok', roomId, sessionId: sessionKey, messageId: target.id, emoji })
  }

  const home = bots.ensureHomeThread(bot.id)
  const host = deps.sessionHost as Pick<SessionManager, 'getSession' | 'resumeSession'> | null
  const session = host?.getSession(home.sessionId) ?? host?.resumeSession?.(home.sessionId, { passive: true })
  const messages = session?.snapshot?.messages ?? []
  const target = args.messageId?.trim()
    ? messages.find((m) => m.id === args.messageId!.trim())
    : [...messages].reverse().find((m) => m.role === 'user')
  if (!target) {
    return result({ status: 'error', message: 'No target message found in Home Thread.' }, true)
  }
  if (target.role !== 'user') {
    return result({ status: 'error', message: 'Cannot react to your own message.' }, true)
  }
  const excerpt = target.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join(' ')
  toggleBotMessageReaction({
    botId: bot.id,
    sessionId: home.sessionId,
    messageId: target.id,
    emoji,
    reactorKind: 'bot',
    reactorId: bot.id,
    reactorName: bot.name,
    messageExcerpt: excerpt,
    mode: 'set',
  })
  return result({ status: 'ok', sessionId: home.sessionId, messageId: target.id, emoji })
}
