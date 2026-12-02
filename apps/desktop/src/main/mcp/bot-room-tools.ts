/**
 * The room tools of a bot's own sessions (docs/features/bots.md §Group chat).
 * `room_send` posts to a room the bot belongs to; `room_read` reads that
 * room's log. Without a room both list the bot's rooms. A bot on a node or in
 * a sandbox calls them from there (`roomToolFromNode`); the rooms and their
 * log stay on this desktop.
 */

import { ROOM_FORWARDED_RULE, ROOM_READ_CHARS_MAX, ROOM_READ_LIMIT_DEFAULT, ROOM_READ_LIMIT_MAX, roomMemberHandle, roomMessageSize, roomMessageText } from '@superone/shared/bot-rooms'
import { BOTS_DISABLED_MESSAGE, getBotService } from '../bots/bot-service'
import { getRoomFloor } from '../bots/bot-rooms'
import type { NodeBotSession } from '../bots/bot-node'
import { getRoomRow, listRoomMessages, roomForSession, roomIdsForBot, type RoomRow } from '../db/db-bot-rooms'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

type Deps = Pick<BuiltInSuperoneToolDeps, 'sessionId'>

export interface RoomSendArgs {
  roomId?: string
  message?: string
}

export interface RoomReadArgs {
  roomId?: string
  afterSeq?: number
  beforeSeq?: number
  limit?: number
}

function result(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], ...(isError ? { isError: true as const } : {}) }
}

function failure(message: string) {
  return result({ status: 'error', message }, true)
}

type RoomTool = 'room_send' | 'room_read'

interface Caller {
  botId: string
  /** The room the calling session is a seat of. */
  seatRoomId(): string | null
}

const notOwnSession = (tool: RoomTool) => ({ error: failure(`${tool} is for a bot's own sessions.`) })

/** The bot calling from one of its own sessions on this machine, or why it may not. */
function caller(tool: RoomTool, deps: Deps): Caller | { error: ReturnType<typeof result> } {
  const bots = getBotService()
  if (!bots?.isEnabled()) return { error: failure(BOTS_DISABLED_MESSAGE) }
  const owner = bots.sessionBot(deps.sessionId)
  if (!owner || owner.review || owner.role === 'work') return notOwnSession(tool)
  return { botId: owner.bot.id, seatRoomId: () => roomForSession(deps.sessionId) }
}

/**
 * The same from a session on a node, arriving as a Host Action: one of the
 * bot's own sessions there (not a work session), on the node the bot is bound
 * to. A review fork is neither started here as the bot's nor named as its by
 * the node, so it is nobody's.
 */
async function nodeCaller(tool: RoomTool, input: { environmentId: string | null; sessionId: string }): Promise<Caller | { error: ReturnType<typeof result> }> {
  if (!getBotService()?.isEnabled()) return { error: failure(BOTS_DISABLED_MESSAGE) }
  if (!input.environmentId) return notOwnSession(tool)
  let owner: NodeBotSession | null
  try {
    owner = await (await import('../bots/bot-node')).nodeBotSession(input.environmentId, input.sessionId)
  } catch (err) {
    return { error: failure(`Could not ask the node whose session this is (${err instanceof Error ? err.message : String(err)}). Try again.`) }
  }
  if (!owner || !owner.bound || owner.role === 'work') return notOwnSession(tool)
  const { roomId } = owner
  return { botId: owner.bot.id, seatRoomId: () => roomId }
}

function roomList(botId: string) {
  const rooms = roomIdsForBot(botId).flatMap((id) => {
    const room = getRoomRow(id)
    return room ? [{ id: room.id, name: room.name, members: room.members.map((member) => ({ name: member.name, handle: roomMemberHandle(member) })), lastSeq: room.lastSeq }] : []
  })
  return result({ status: 'ok', rooms })
}

function memberRoom(tool: RoomTool, roomId: string, botId: string): RoomRow | { error: ReturnType<typeof result> } {
  const room = getRoomRow(roomId)
  if (room?.members.some((member) => member.botId === botId)) return room
  return { error: failure(`You are not a member of room ${roomId}. Call ${tool} without roomId to list your rooms.`) }
}

export async function roomSendHandler(args: RoomSendArgs, deps: Deps) {
  const from = caller('room_send', deps)
  return 'error' in from ? from.error : roomSend(args, from)
}

function roomSend(args: RoomSendArgs, from: Caller) {
  const roomId = args.roomId?.trim()
  if (!roomId) return roomList(from.botId)
  const room = memberRoom('room_send', roomId, from.botId)
  if ('error' in room) return room.error
  if (!args.message?.trim()) return failure('message is required.')
  const floor = getRoomFloor()
  if (!floor) return failure('Rooms are not ready yet.')
  try {
    const posted = floor.post(roomId, { kind: 'bot', botId: from.botId }, args.message)
    return result({
      status: 'ok', roomId, seq: posted.seq, mentioned: posted.mentions.length,
      ...(posted.mentions.length ? {} : { note: 'Recorded. It mentions no member, so nobody gets a turn from it.' }),
    })
  } catch (err) {
    return failure(err instanceof Error ? err.message : String(err))
  }
}

export async function roomReadHandler(args: RoomReadArgs, deps: Deps) {
  const from = caller('room_read', deps)
  return 'error' in from ? from.error : roomRead(args, from)
}

/**
 * `room_send` or `room_read` from a bot's session on its node. The arguments
 * crossed a machine boundary, so each is read as its type or not at all.
 */
export async function roomToolFromNode(tool: RoomTool, args: Record<string, unknown>, input: { environmentId: string | null; sessionId: string }) {
  const from = await nodeCaller(tool, input)
  if ('error' in from) return from.error
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
  const whole = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : undefined)
  return tool === 'room_send'
    ? roomSend({ roomId: text(args.roomId), message: text(args.message) }, from)
    : roomRead({ roomId: text(args.roomId), afterSeq: whole(args.afterSeq), beforeSeq: whole(args.beforeSeq), limit: whole(args.limit) }, from)
}

/** Read-only: the bot's delivery cursor and the floor stay as they are. */
function roomRead(args: RoomReadArgs, from: Caller) {
  const roomId = args.roomId?.trim() || from.seatRoomId()
  if (!roomId) return roomList(from.botId)
  const room = memberRoom('room_read', roomId, from.botId)
  if ('error' in room) return room.error
  const limit = Math.min(Math.max(1, Math.trunc(args.limit ?? ROOM_READ_LIMIT_DEFAULT)), ROOM_READ_LIMIT_MAX)
  const forward = args.afterSeq !== undefined
  // One past the page tells whether the log goes on in the reading direction.
  const rows = listRoomMessages(roomId, {
    ...(args.afterSeq !== undefined ? { afterSeq: args.afterSeq } : {}),
    ...(args.beforeSeq !== undefined ? { beforeSeq: args.beforeSeq } : {}),
    limit: limit + 1,
    oldestFirst: forward,
  })
  // Reading forward keeps the oldest; reading back keeps the newest. The size cap drops from the far end.
  const ordered = forward ? rows : [...rows].reverse()
  const page: typeof rows = []
  let chars = 0
  for (const message of ordered) {
    if (page.length >= limit || (page.length > 0 && chars + roomMessageSize(message) > ROOM_READ_CHARS_MAX)) break
    page.push(message)
    chars += roomMessageSize(message)
  }
  if (!forward) page.reverse()
  const more = page.length < rows.length && page.length > 0
    ? forward ? { afterSeq: page.at(-1)!.seq } : { beforeSeq: page[0]!.seq }
    : undefined
  return result({
    status: 'ok',
    roomId,
    name: room.name,
    lastSeq: room.lastSeq,
    messages: page.map((message) => {
      const sender = message.sender
      const bot = sender.kind === 'bot' ? room.members.find((member) => member.botId === sender.botId) : undefined
      const handle = roomMemberHandle(bot)
      return {
        seq: message.seq,
        from: sender.kind,
        ...(sender.kind === 'bot' ? { name: bot?.name ?? 'a former member', ...(handle ? { handle } : {}) } : {}),
        ...(sender.kind === 'bot' && sender.botId === from.botId ? { you: true } : {}),
        ...(message.mentions.includes(from.botId) ? { mentionsYou: true } : {}),
        at: message.createdAt,
        text: roomMessageText(message),
      }
    }),
    ...(more ? { more } : {}),
    ...(page.some((message) => message.forwarded?.length) ? { note: ROOM_FORWARDED_RULE } : {}),
  })
}
