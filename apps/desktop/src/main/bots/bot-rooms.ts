/**
 * The floor of a room (docs/features/bots.md §Group chat). A room is a forum:
 * the log is the record, and a message gives a turn to the members it
 * mentions and to nobody else. Bots take as many turns as the user allows
 * between two user messages: the room's turn limit, or no limit when unset.
 *
 * A turn is a reply: the member's seat (`bots/bot-room-seats.ts`, a room
 * session here or on the bot's node) gets the newest messages past its cursor
 * and every one that mentions it, each with the seq and sender the log holds,
 * as one host turn once it is idle; its reply is posted as its room message.
 * What a turn leaves out the bot reads with `room_read`.
 *
 * Members reply each on their own: the ones a message mentions take their
 * turns at the same time, and one whose session is busy holds nobody else
 * up. A member takes one turn at a time; mentioned again while it replies, it
 * takes another afterwards.
 */

import { randomUUID } from 'node:crypto'
import { isRoomPass, parseRoomMentions, readRoomForwarded, roomMessageSize, ROOM_MEMBERS_MIN, ROOM_MESSAGE_MAX, ROOM_TURN_MESSAGES_MAX, roomFloor, roomMessagePreview, roomTurnLimitReached, roomTurnText, selectRoomTurnMessages, type RoomMessage, type RoomNotice, type RoomPostOptions, type RoomSender, type RoomSummary } from '@superone/shared/bot-rooms'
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
} from '../db/db-bot-rooms'
import { getBotRow } from '../db/db-bots'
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
  /** How long a member's session may stay busy before its turn is given up, and how often it is asked. */
  idleWaitMs?: number
  idlePollMs?: number
}

/** How long a member's room session may stay busy before its turn is skipped. */
const IDLE_WAIT_MS = 10 * 60_000
const IDLE_POLL_MS = 1_000
/** Notices kept per room; older ones scroll out. */
const NOTICES_MAX = 20

let current: RoomFloor | null = null

export function setRoomFloor(floor: RoomFloor | null): void {
  current = floor
}

export function getRoomFloor(): RoomFloor | null {
  return current
}

export class RoomFloor {
  /** Members a message mentioned that have not started their turn yet, per room. */
  private readonly owed = new Map<string, Set<string>>()
  /** Members whose turn is under way, per room, with their seat once the turn was delivered so stop can interrupt it. */
  private readonly turns = new Map<string, Map<string, RoomSeat | null>>()
  /** Members whose turn was delivered and has not ended: each holds one of the turns left under the room's limit. */
  private readonly replying = new Map<string, Set<string>>()
  /** Bumped when a room is stopped or closed: a turn that began before posts nothing. */
  private readonly epochs = new Map<string, number>()
  private readonly stopped = new Set<string>()
  private readonly notices = new Map<string, RoomNotice[]>()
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
    const replying = this.replying.get(room.id)
    const notices = this.notices.get(room.id)
    return {
      id: room.id,
      name: room.name,
      members: room.members,
      unread: roomUnread(room.id),
      ...(last ? { lastMessageAt: last.createdAt } : {}),
      ...(lastMessagePreview ? { lastMessagePreview } : {}),
      ...(replying?.size ? { replyingBotIds: [...replying] } : {}),
      waitingForUser: roomTurnLimitReached(room),
      ...(room.turnLimit !== null ? { turnLimit: room.turnLimit } : {}),
      ...(room.members.length < ROOM_MEMBERS_MIN ? { needsMembers: true } : {}),
      ...(notices?.length ? { notices: [...notices] } : {}),
    }
  }

  /**
   * A message from the user (the room view) or a bot (its reply, or
   * `room_send`). Hands the floor on and returns the stored message.
   */
  post(roomId: string, sender: RoomSender, content: string, options?: RoomPostOptions): RoomMessage {
    const room = getRoomRow(roomId)
    if (!room) throw Object.assign(new Error(`Room not found: ${roomId}`), { code: 'not_found' })
    // A room that lost members keeps its log and takes nothing new until it is a group again.
    if (room.members.length < ROOM_MEMBERS_MIN) {
      throw Object.assign(new Error(`${room.name} has fewer than ${ROOM_MEMBERS_MIN} bots, so nobody can post to it. The user adds a bot to it first.`), { code: 'failed_precondition' })
    }
    const text = content.trim()
    // Only the user forwards: what a bot quotes is part of its own message.
    const forwarded = sender.kind === 'user' ? readRoomForwarded(options?.forwarded) : []
    if (!text && !forwarded.length) throw new Error('A room message cannot be empty.')
    if (roomMessageSize({ content: text, forwarded }) > ROOM_MESSAGE_MAX) {
      throw new Error(`A room message is at most ${ROOM_MESSAGE_MAX} characters${forwarded.length ? ', the messages it forwards included' : ''}.`)
    }
    if (sender.kind === 'bot' && !room.members.some((member) => member.botId === sender.botId)) {
      throw Object.assign(new Error('Only a member of the room can post to it.'), { code: 'forbidden' })
    }
    const mentions = parseRoomMentions(text, room.members, sender.kind === 'bot' ? sender.botId : undefined, options?.mentions)
    // Mentions come from the user's own words: a name inside a forwarded message gives nobody a turn.
    const appended = appendRoomMessage(roomId, sender, text, mentions, forwarded)
    const message: RoomMessage = !appended.structuredMentions?.length && options?.mentions?.length
      ? { ...appended, structuredMentions: [...options.mentions] }
      : appended
    if (sender.kind === 'user') this.stopped.delete(roomId)
    this.handOn(roomId, message)
    this.deps.onChanged(roomId)
    return message
  }

  /** Stop the room: nobody else gets the floor until the user speaks again, and no turn under way posts. */
  async stop(roomId: string): Promise<void> {
    this.stopped.add(roomId)
    this.endTurns(roomId)
    await Promise.all([...(this.turns.get(roomId)?.values() ?? [])].map((seat) => seat?.interrupt().catch(() => {})))
    this.deps.onChanged(roomId)
  }

  /** Nothing owed is started, and what is under way belongs to an epoch that is over. */
  private endTurns(roomId: string): void {
    this.owed.delete(roomId)
    this.epochs.set(roomId, this.epoch(roomId) + 1)
  }

  private epoch(roomId: string): number {
    return this.epochs.get(roomId) ?? 0
  }

  private handOn(roomId: string, message: RoomMessage): void {
    const room = getRoomRow(roomId)
    if (!room || this.stopped.has(roomId)) return
    const next = roomFloor(message, room.members.map((member) => member.botId))
    if (!next.length) return
    const owed = this.owed.get(roomId) ?? new Set<string>()
    for (const botId of next) owed.add(botId)
    this.owed.set(roomId, owed)
    this.start(roomId)
  }

  /** Start the turn of every member that is owed one and is not taking one. */
  private start(roomId: string): void {
    const owed = this.owed.get(roomId)
    if (!owed?.size) return
    const room = getRoomRow(roomId)
    // The limit the user set, reached since the user last spoke: the room waits for the user.
    if (!room || this.stopped.has(roomId) || room.members.length < ROOM_MEMBERS_MIN || roomTurnLimitReached(room)) {
      this.owed.delete(roomId)
      return
    }
    const turns = this.turns.get(roomId) ?? new Map<string, RoomSeat | null>()
    this.turns.set(roomId, turns)
    const epoch = this.epoch(roomId)
    for (const botId of [...owed]) {
      // One turn of a member at a time: it takes the next when this one ends.
      if (turns.has(botId)) continue
      owed.delete(botId)
      turns.set(botId, null)
      void this.takeTurn(roomId, botId, epoch)
        .catch((err) => {
          log.warn('[rooms] turn of %s in %s failed: %s', botId, roomId, String(err))
          if (epoch === this.epoch(roomId)) this.note(roomId, botId, 'failed')
        })
        .finally(() => {
          turns.delete(botId)
          if (!turns.size && this.turns.get(roomId) === turns) this.turns.delete(roomId)
          this.replying.get(roomId)?.delete(botId)
          this.deps.onChanged(roomId)
          this.start(roomId)
        })
    }
    if (!owed.size) this.owed.delete(roomId)
  }

  /** Every turn the bots have left since the user spoke is taken by a reply under way. */
  private limitHeld(roomId: string): boolean {
    const replying = this.replying.get(roomId)?.size ?? 0
    const room = getRoomRow(roomId)
    return replying > 0 && Boolean(room && roomTurnLimitReached(room, replying))
  }

  private async takeTurn(roomId: string, botId: string, epoch: number): Promise<void> {
    const live = () => epoch === this.epoch(roomId)
    const member = () => {
      const room = getRoomRow(roomId)
      return room && room.members.length >= ROOM_MEMBERS_MIN && room.members.some((item) => item.botId === botId) ? room : null
    }
    // The bot's own messages (a `room_send` from another session) are not news to it.
    const unseen = () => ({ afterSeq: roomCursor(roomId, botId), notFromBot: botId })
    const bot = getBotRow(botId)
    const joined = member()
    if (!joined || !bot?.spec || !bot.homePath || !this.deps.bots.canRun(bot)) return
    if (!roomMessageSpan(roomId, unseen()).count) return
    const seat = await this.seats.seat(joined, bot)
    if (!live()) return
    // Delivery waits for the seat to be free, as a collaboration wake does, and for a turn to be left.
    const deadline = Date.now() + (this.deps.idleWaitMs ?? IDLE_WAIT_MS)
    for (;;) {
      const busy = await seat.busy()
      if (!live()) return
      if (!busy && !this.limitHeld(roomId)) break
      if (Date.now() > deadline) {
        // Its session never came free: say so, instead of a mention nobody answers.
        if (busy) this.note(roomId, botId, 'busy')
        return
      }
      await new Promise((resolve) => setTimeout(resolve, this.deps.idlePollMs ?? IDLE_POLL_MS))
      if (!live()) return
    }
    // From here to the slot being taken nothing else runs: the limit counts this turn before any other checks it.
    const room = member()
    if (!room || roomTurnLimitReached(room)) return
    // Paused or switched off during the wait: it takes no turn, like any that would start now.
    const now = getBotRow(botId)
    if (!now || !this.deps.bots.canRun(now)) return
    // Read now, not when the turn was owed: what arrived during the wait is part of this turn.
    const unread = roomMessageSpan(roomId, unseen())
    if (!unread.count) return
    const lastSeq = roomMessageSpan(roomId, { afterSeq: unseen().afterSeq }).toSeq
    const messages = selectRoomTurnMessages(
      listRoomMessages(roomId, { ...unseen(), limit: ROOM_TURN_MESSAGES_MAX }),
      listRoomMessages(roomId, { ...unseen(), mentioning: botId, limit: ROOM_TURN_MESSAGES_MAX }),
    )
    const replying = this.replying.get(roomId) ?? new Set<string>()
    replying.add(botId)
    this.replying.set(roomId, replying)
    // Only now is the seat's turn this room's to interrupt: until here it was busy with something else.
    this.turns.get(roomId)?.set(botId, seat)
    this.deps.onChanged(roomId)
    const turn = await seat.deliver(
      roomTurnText({
        roomId,
        roomName: room.name,
        youId: botId,
        members: room.members,
        messages,
        unread,
        canRead: seat.canRead === true,
        harness: bot.spec.runtime.harnessId === 'codex' ? 'codex' : 'claude',
      }),
      `room-${roomId}-${lastSeq}-${botId}`,
    )
    setRoomCursor(roomId, botId, lastSeq)
    const { outcome, reply } = await turn.done
    replying.delete(botId)
    // Stopped meanwhile: whatever it wrote stays out of the room.
    if (!live()) return
    if (outcome !== 'idle') {
      this.note(roomId, botId, 'failed')
      return
    }
    // A room that shrank while the turn ran takes no reply; that is not a failure.
    if (isRoomPass(reply) || !member()) return
    // The cursor stays at what the turn read: a message that arrived while it ran is still unread.
    this.post(roomId, { kind: 'bot', botId }, reply.slice(0, ROOM_MESSAGE_MAX))
  }

  /** A mentioned member did not reply: shown in the room, and never part of its log. */
  private note(roomId: string, botId: string, reason: RoomNotice['reason']): void {
    const room = getRoomRow(roomId)
    if (!room) return
    const notices = [...(this.notices.get(roomId) ?? []), { id: randomUUID(), botId, reason, afterSeq: room.lastSeq, at: new Date().toISOString() }]
    this.notices.set(roomId, notices.slice(-NOTICES_MAX))
    this.deps.onChanged(roomId)
  }

  notify(roomId: string): void {
    this.deps.onChanged(roomId)
  }

  /**
   * A room needs `ROOM_MEMBERS_MIN` bots; with one it would be a Home Thread.
   * Delete the rooms among `roomIds` (every room when omitted) that have
   * fewer, with their logs. Returns the names of the rooms deleted.
   */
  async closeUnderfilled(roomIds?: readonly string[]): Promise<string[]> {
    const rooms = roomIds ? roomIds.flatMap((id) => getRoomRow(id) ?? []) : listRoomRows()
    const closed: string[] = []
    for (const room of rooms) {
      if (room.members.length >= ROOM_MEMBERS_MIN) continue
      await this.closeRoom(room.id)
      closed.push(room.name)
      log.info('[rooms] %s (%s) was left with %d bot(s) and was deleted', room.id, room.name, room.members.length)
    }
    return closed
  }

  /** Delete a room with its log and close its members' seats. */
  async closeRoom(roomId: string): Promise<void> {
    this.endTurns(roomId)
    await this.seats.close(roomId).catch((err) => log.warn('[rooms] closing the seats of %s failed: %s', roomId, String(err)))
    deleteRoomRow(roomId)
    this.stopped.delete(roomId)
    this.notices.delete(roomId)
    this.deps.onChanged(roomId)
  }

  /** For tests and diagnostics: the members owed a turn or taking one. */
  pending(roomId: string): string[] {
    return [...new Set([...(this.owed.get(roomId) ?? []), ...(this.turns.get(roomId)?.keys() ?? [])])]
  }
}
