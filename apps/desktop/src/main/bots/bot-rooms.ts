/**
 * The floor of a room (docs/features/bots.md §Group chat). A room is a forum:
 * the log is the record, and a message gives a turn to the members it
 * mentions and to nobody else. Bots may take at most `ROOM_TURN_CEILING`
 * turns between two user messages.
 *
 * A turn is a reply: the member's seat (`bots/bot-room-seats.ts`, a room
 * session here or on the bot's node) gets the newest messages past its cursor
 * and every one that mentions it, each with the seq and sender the log holds,
 * as one host turn once it is idle; its reply is posted as its room message.
 * What a turn leaves out the bot reads with `room_read`. Members take turns
 * one at a time per room, so each sees what the one before it said.
 */

import { isRoomPass, parseRoomMentions, ROOM_MESSAGE_MAX, ROOM_TURN_CEILING, ROOM_TURN_MESSAGES_MAX, roomFloor, roomMessagePreview, roomTurnText, selectRoomTurnMessages, type RoomMessage, type RoomPostOptions, type RoomSender, type RoomSummary } from '@superone/shared/bot-rooms'
import {
  appendRoomMessage,
  deleteRoomRow,
  getRoomRow,
  listRoomMessages,
  listRoomRows,
  roomCursor,
  roomMessageSpan,
  roomUnread,
  setRoomCursor,
  type RoomRow,
} from '../db-bot-rooms'
import { getBotRow } from '../db-bots'
import log from '../logger'
import { localRoomSeats, type RoomSeat, type RoomSeats, type RoomSessions } from './bot-room-seats'
import type { BotService } from './bot-service'

export interface RoomFloorDeps {
  sessions: RoomSessions
  bots: BotService
  /** A room's log, members or state changed. */
  onChanged: (roomId: string) => void
  /** Where members sit; default: room sessions on this machine. */
  seats?: RoomSeats
}

/** How long a member's room session may stay busy before its turn is skipped. */
const IDLE_WAIT_MS = 10 * 60_000

let current: RoomFloor | null = null

export function setRoomFloor(floor: RoomFloor | null): void {
  current = floor
}

export function getRoomFloor(): RoomFloor | null {
  return current
}

export class RoomFloor {
  private readonly queues = new Map<string, string[]>()
  private readonly running = new Set<string>()
  private readonly replying = new Map<string, string>()
  private readonly stopped = new Set<string>()
  /** The seat taking its turn now, per room, so stop can interrupt it. */
  private readonly active = new Map<string, RoomSeat>()
  private readonly seats: RoomSeats

  constructor(private readonly deps: RoomFloorDeps) {
    this.seats = deps.seats ?? localRoomSeats(deps)
  }

  summaries(): RoomSummary[] {
    return listRoomRows().map((room) => this.summary(room))
  }

  summary(room: RoomRow): RoomSummary {
    const last = listRoomMessages(room.id, { afterSeq: room.lastSeq - 1, limit: 1 })[0]
    const lastMessagePreview = last ? roomMessagePreview(last, room.members) : undefined
    const replyingBotId = this.replying.get(room.id)
    return {
      id: room.id,
      name: room.name,
      members: room.members,
      unread: roomUnread(room.id),
      ...(last ? { lastMessageAt: last.createdAt } : {}),
      ...(lastMessagePreview ? { lastMessagePreview } : {}),
      ...(replyingBotId ? { replyingBotId } : {}),
      waitingForUser: room.botTurnsSinceUser >= ROOM_TURN_CEILING,
    }
  }

  /**
   * A message from the user (the room view) or a bot (its reply, or
   * `room_send`). Hands the floor on and returns the stored message.
   */
  post(roomId: string, sender: RoomSender, content: string, options?: RoomPostOptions): RoomMessage {
    const room = getRoomRow(roomId)
    if (!room) throw Object.assign(new Error(`Room not found: ${roomId}`), { code: 'not_found' })
    const text = content.trim()
    if (!text) throw new Error('A room message cannot be empty.')
    if (text.length > ROOM_MESSAGE_MAX) throw new Error(`A room message is at most ${ROOM_MESSAGE_MAX} characters.`)
    if (sender.kind === 'bot' && !room.members.some((member) => member.botId === sender.botId)) {
      throw Object.assign(new Error('Only a member of the room can post to it.'), { code: 'forbidden' })
    }
    const mentions = parseRoomMentions(text, room.members, sender.kind === 'bot' ? sender.botId : undefined, options?.mentions)
    const appended = appendRoomMessage(roomId, sender, text, mentions)
    const message: RoomMessage = !appended.structuredMentions?.length && options?.mentions?.length
      ? { ...appended, structuredMentions: [...options.mentions] }
      : appended
    if (sender.kind === 'user') this.stopped.delete(roomId)
    this.handOn(roomId, message)
    this.deps.onChanged(roomId)
    return message
  }

  /** Stop the room: nobody else gets the floor until the user speaks again. */
  async stop(roomId: string): Promise<void> {
    this.stopped.add(roomId)
    this.queues.delete(roomId)
    await this.active.get(roomId)?.interrupt().catch(() => {})
    this.deps.onChanged(roomId)
  }

  private handOn(roomId: string, message: RoomMessage): void {
    const room = getRoomRow(roomId)
    if (!room || this.stopped.has(roomId)) return
    const next = roomFloor(message, room.members.map((member) => member.botId))
    if (!next.length) return
    const queue = this.queues.get(roomId) ?? []
    for (const botId of next) if (!queue.includes(botId)) queue.push(botId)
    this.queues.set(roomId, queue)
    void this.drain(roomId)
  }

  private async drain(roomId: string): Promise<void> {
    if (this.running.has(roomId)) return
    this.running.add(roomId)
    try {
      for (;;) {
        const queue = this.queues.get(roomId)
        const botId = queue?.shift()
        if (!botId || this.stopped.has(roomId)) break
        const room = getRoomRow(roomId)
        // The ceiling since the user last spoke: the room waits for the user.
        if (!room || room.botTurnsSinceUser >= ROOM_TURN_CEILING) {
          this.queues.delete(roomId)
          break
        }
        await this.takeTurn(room, botId).catch((err) => log.warn('[rooms] turn of %s in %s failed: %s', botId, roomId, String(err)))
      }
    } finally {
      this.running.delete(roomId)
      this.replying.delete(roomId)
      this.deps.onChanged(roomId)
    }
  }

  private async takeTurn(room: RoomRow, botId: string): Promise<void> {
    const bot = getBotRow(botId)
    if (!bot?.spec || !bot.homePath || !this.deps.bots.canRun(bot)) return
    if (!room.members.some((member) => member.botId === botId)) return
    const cursor = roomCursor(room.id, botId)
    // The bot's own messages (a `room_send` from another session) are not news to it.
    const unseen = { afterSeq: cursor, notFromBot: botId }
    const unread = roomMessageSpan(room.id, unseen)
    if (!unread.count) return
    const lastSeq = roomMessageSpan(room.id, { afterSeq: cursor }).toSeq
    const messages = selectRoomTurnMessages(
      listRoomMessages(room.id, { ...unseen, limit: ROOM_TURN_MESSAGES_MAX }),
      listRoomMessages(room.id, { ...unseen, mentioning: botId, limit: ROOM_TURN_MESSAGES_MAX }),
    )
    const seat = await this.seats.seat(room, bot)
    // Delivery waits for the seat to be free, as a collaboration wake does.
    const deadline = Date.now() + IDLE_WAIT_MS
    while (await seat.busy()) {
      if (Date.now() > deadline || this.stopped.has(room.id)) return
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
    this.replying.set(room.id, botId)
    this.active.set(room.id, seat)
    this.deps.onChanged(room.id)
    try {
      const turn = await seat.deliver(
        roomTurnText({
          roomId: room.id,
          roomName: room.name,
          youId: botId,
          members: room.members,
          messages,
          unread,
          canRead: seat.canRead === true,
          harness: bot.spec.runtime.harnessId === 'codex' ? 'codex' : 'claude',
        }),
        `room-${room.id}-${lastSeq}-${botId}`,
      )
      setRoomCursor(room.id, botId, lastSeq)
      const { outcome, reply } = await turn.done
      this.replying.delete(room.id)
      if (outcome !== 'idle' || this.stopped.has(room.id)) return
      if (isRoomPass(reply)) return
      // The cursor stays at what the turn read: a message that arrived while it ran is still unread.
      this.post(room.id, { kind: 'bot', botId }, reply.slice(0, ROOM_MESSAGE_MAX))
    } finally {
      this.active.delete(room.id)
    }
  }

  notify(roomId: string): void {
    this.deps.onChanged(roomId)
  }

  /** Delete a room with its log and close its members' seats. */
  async closeRoom(roomId: string): Promise<void> {
    await this.seats.close(roomId).catch((err) => log.warn('[rooms] closing the seats of %s failed: %s', roomId, String(err)))
    deleteRoomRow(roomId)
    this.queues.delete(roomId)
    this.stopped.delete(roomId)
    this.deps.onChanged(roomId)
  }

  /** For tests and diagnostics: the members still waiting for the floor. */
  pending(roomId: string): string[] {
    return [...(this.queues.get(roomId) ?? [])]
  }
}
