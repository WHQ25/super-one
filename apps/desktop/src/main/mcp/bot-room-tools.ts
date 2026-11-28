/**
 * `room_send` (docs/features/bots.md §Group chat): a bot posts to a room it
 * belongs to from any of its own sessions. Without a room it lists its rooms.
 */

import { BOTS_DISABLED_MESSAGE, getBotService } from '../bots/bot-service'
import { getRoomFloor } from '../bots/bot-rooms'
import { getRoomRow, roomIdsForBot } from '../db-bot-rooms'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

function result(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], ...(isError ? { isError: true as const } : {}) }
}

export async function roomSendHandler(args: { roomId?: string; message?: string }, deps: Pick<BuiltInSuperoneToolDeps, 'sessionId'>) {
  const bots = getBotService()
  if (!bots?.isEnabled()) return result({ status: 'error', message: BOTS_DISABLED_MESSAGE }, true)
  const owner = bots.sessionBot(deps.sessionId)
  if (!owner || owner.review || owner.role === 'work') return result({ status: 'error', message: 'room_send is for a bot\'s own sessions.' }, true)
  const botId = owner.bot.id
  const roomId = args.roomId?.trim()
  if (!roomId) {
    const rooms = roomIdsForBot(botId).flatMap((id) => {
      const room = getRoomRow(id)
      return room ? [{ id: room.id, name: room.name, members: room.members.map((member) => member.name) }] : []
    })
    return result({ status: 'ok', rooms })
  }
  const room = getRoomRow(roomId)
  if (!room || !room.members.some((member) => member.botId === botId)) {
    return result({ status: 'error', message: `You are not a member of room ${roomId}. Call room_send without roomId to list your rooms.` }, true)
  }
  if (!args.message?.trim()) return result({ status: 'error', message: 'message is required.' }, true)
  const floor = getRoomFloor()
  if (!floor) return result({ status: 'error', message: 'Rooms are not ready yet.' }, true)
  try {
    const posted = floor.post(roomId, { kind: 'bot', botId }, args.message)
    return result({ status: 'ok', roomId, seq: posted.seq, mentioned: posted.mentions.length })
  } catch (err) {
    return result({ status: 'error', message: err instanceof Error ? err.message : String(err) }, true)
  }
}
