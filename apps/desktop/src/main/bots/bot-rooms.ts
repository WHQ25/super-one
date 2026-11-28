/**
 * The floor of a room (docs/features/bots.md §Group chat). On a new message
 * the host decides who gets a turn: mentioned bots; every member for a user
 * message that mentions nobody; nobody for a bot message that mentions nobody.
 * Bots may take at most `ROOM_TURN_CEILING` turns between two user messages.
 *
 * A turn is a reply: the member's room session gets the messages past its
 * cursor, labelled by sender, as one host turn once it is idle, and its reply
 * is posted as its room message. Members take turns one at a time per room,
 * so each sees what the one before it said.
 */

import type { ChatMessage } from '@superone/shared/agent-types'
import { isRoomPass, parseRoomMentions, ROOM_MESSAGE_MAX, ROOM_TURN_CEILING, roomFloor, roomTurnText, type RoomMessage, type RoomSender, type RoomSummary } from '@superone/shared/bot-rooms'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import {
  appendRoomMessage,
  deleteRoomRow,
  getRoomRow,
  listRoomMessages,
  listRoomRows,
  newestRoomSessionId,
  roomCursor,
  roomUnread,
  setRoomCursor,
  setSessionRoom,
  type RoomRow,
} from '../db-bot-rooms'
import { getBotRow } from '../db-bots'
import log from '../logger'
import { runHostReaction } from '../session/control-context'
import type { SessionManager } from '../session/types'
import { turnEnded } from './bot-review'
import type { BotService } from './bot-service'

type RoomSessions = Pick<SessionManager, 'getSession' | 'createSession' | 'resumeSession' | 'onAny'> & Partial<Pick<SessionManager, 'disposeSession'>>

export interface RoomFloorDeps {
  sessions: RoomSessions
  bots: BotService
  /** A room's log, members or state changed. */
  onChanged: (roomId: string) => void
}

/** How long a member's room session may stay busy before its turn is skipped. */
const IDLE_WAIT_MS = 10 * 60_000
const NO_DEADLINE_MS = 2 ** 31 - 1

function replyText(messages: readonly ChatMessage[]): string {
  return messages
    .filter((message) => message.role === 'assistant' && message.providerId !== 'system')
    .flatMap((message) => message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])))
    .join('\n')
    .trim()
}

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

  constructor(private readonly deps: RoomFloorDeps) {}

  summaries(): RoomSummary[] {
    return listRoomRows().map((room) => this.summary(room))
  }

  summary(room: RoomRow): RoomSummary {
    const last = listRoomMessages(room.id, { afterSeq: room.lastSeq - 1, limit: 1 })[0]
    const replyingBotId = this.replying.get(room.id)
    return {
      id: room.id,
      name: room.name,
      members: room.members,
      unread: roomUnread(room.id),
      ...(last ? { lastMessageAt: last.createdAt } : {}),
      ...(replyingBotId ? { replyingBotId } : {}),
      waitingForUser: room.botTurnsSinceUser >= ROOM_TURN_CEILING,
    }
  }

  /**
   * A message from the user (the room view) or a bot (its reply, or
   * `room_send`). Hands the floor on and returns the stored message.
   */
  post(roomId: string, sender: RoomSender, content: string): RoomMessage {
    const room = getRoomRow(roomId)
    if (!room) throw Object.assign(new Error(`Room not found: ${roomId}`), { code: 'not_found' })
    const text = content.trim()
    if (!text) throw new Error('A room message cannot be empty.')
    if (text.length > ROOM_MESSAGE_MAX) throw new Error(`A room message is at most ${ROOM_MESSAGE_MAX} characters.`)
    if (sender.kind === 'bot' && !room.members.some((member) => member.botId === sender.botId)) {
      throw Object.assign(new Error('Only a member of the room can post to it.'), { code: 'forbidden' })
    }
    const mentions = parseRoomMentions(text, room.members, sender.kind === 'bot' ? sender.botId : undefined)
    const message = appendRoomMessage(roomId, sender, text, mentions)
    if (sender.kind === 'user') this.stopped.delete(roomId)
    this.handOn(roomId, message)
    this.deps.onChanged(roomId)
    return message
  }

  /** Stop the room: nobody else gets the floor until the user speaks again. */
  async stop(roomId: string): Promise<void> {
    this.stopped.add(roomId)
    this.queues.delete(roomId)
    const botId = this.replying.get(roomId)
    const sessionId = botId ? newestRoomSessionId(botId, roomId) : null
    const session = sessionId ? this.deps.sessions.getSession(sessionId) : null
    await session?.interrupt().catch(() => false)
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

  /** The member's seat in this room, created when it has none. */
  roomSessionId(roomId: string, botId: string): string {
    const existing = newestRoomSessionId(botId, roomId)
    if (existing) return existing
    const bot = getBotRow(botId)
    if (!bot?.spec) throw new Error(`Bot not found: ${botId}`)
    const room = getRoomRow(roomId)
    const sessionId = this.deps.bots.createBotSession(bot, 'room', `${room?.name ?? 'Room'} · ${bot.name}`)
    setSessionRoom(sessionId, roomId)
    return sessionId
  }

  private async takeTurn(room: RoomRow, botId: string): Promise<void> {
    const bot = getBotRow(botId)
    if (!bot?.spec || !bot.homePath || bot.pausedAt) return
    const member = room.members.find((item) => item.botId === botId)
    if (!member) return
    const cursor = roomCursor(room.id, botId)
    const unseen = listRoomMessages(room.id, { afterSeq: cursor }).filter((message) => !(message.sender.kind === 'bot' && message.sender.botId === botId))
    const lastSeq = listRoomMessages(room.id, { afterSeq: cursor }).at(-1)?.seq ?? cursor
    if (!unseen.length) return
    const sessionId = this.roomSessionId(room.id, botId)
    const runtime = bot.spec.runtime
    const session = this.deps.sessions.getSession(sessionId)
      ?? (() => {
        try {
          return this.deps.sessions.resumeSession(sessionId, { passive: true })
        } catch {
          return this.deps.sessions.createSession({
            id: sessionId, projectPath: bot.homePath!, providerId: baseSessionProviderId(runtime.harnessId, runtime.acpAgentId), botId,
            ...(runtime.model ? { model: runtime.model } : {}), apiProviderId: runtime.apiProviderId ?? null, acpAgentId: runtime.acpAgentId ?? null,
          })
        }
      })()
    // Delivery waits for the seat to be free, as a collaboration wake does.
    const deadline = Date.now() + IDLE_WAIT_MS
    while (session.isStreaming() || session.getPendingInteractions().length > 0 || session.activityStatus() === 'error') {
      if (Date.now() > deadline || this.stopped.has(room.id)) return
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
    this.replying.set(room.id, botId)
    this.deps.onChanged(room.id)
    const before = session.snapshot.messages.length
    const ended = turnEnded(this.deps.sessions, sessionId, NO_DEADLINE_MS)
    try {
      await runHostReaction(() => session.admitTaskNotification(
        roomTurnText({ roomName: room.name, you: member.name, members: room.members, messages: unseen }),
        { clientMessageId: `room-${room.id}-${lastSeq}-${botId}` },
      ))
    } catch (err) {
      ended.cancel()
      throw err
    }
    setRoomCursor(room.id, botId, lastSeq)
    const outcome = await ended.done
    this.replying.delete(room.id)
    if (outcome !== 'idle' || this.stopped.has(room.id)) return
    const reply = replyText(session.snapshot.messages.slice(before))
    if (isRoomPass(reply)) return
    const posted = this.post(room.id, { kind: 'bot', botId }, reply.slice(0, ROOM_MESSAGE_MAX))
    setRoomCursor(room.id, botId, posted.seq)
  }

  notify(roomId: string): void {
    this.deps.onChanged(roomId)
  }

  /** Delete a room with its log and close its members' seats. */
  async closeRoom(roomId: string): Promise<void> {
    for (const sessionId of deleteRoomRow(roomId)) {
      await this.deps.sessions.disposeSession?.(sessionId).catch(() => {})
    }
    this.queues.delete(roomId)
    this.stopped.delete(roomId)
    this.deps.onChanged(roomId)
  }

  /** For tests and diagnostics: the members still waiting for the floor. */
  pending(roomId: string): string[] {
    return [...(this.queues.get(roomId) ?? [])]
  }
}
