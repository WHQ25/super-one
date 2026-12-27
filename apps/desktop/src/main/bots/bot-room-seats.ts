/**
 * A member's seat in a room (docs/features/bots.md §Rooms): the session its
 * turns run in. The floor delivers a turn, waits for it to end and reads the
 * reply through a seat, so it never needs to know where the bot runs. A bot
 * on this machine sits in a local `room` session; a bot on a node or in a
 * sandbox sits in a session there (`bots/bot-node-turns.ts`).
 */

import type { ChatMessage } from '@superone/shared/agent-types'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { newestRoomSessionId, roomSessionIds, setSessionRoom, type RoomRow } from '../db/db-bot-rooms'
import type { BotRow } from '../db/db-bots'
import { runHostReaction } from '../session/control-context'
import type { SessionManager } from '../session/types'
import { turnEnded } from './bot-turn-wait'
import type { BotService } from './bot-service'

export interface SeatTurn {
  outcome: 'idle' | 'error' | 'timeout'
  /** The assistant text the turn wrote, trimmed. */
  reply: string
}

export interface RoomSeat {
  /**
   * Mid-turn or waiting on the user: the floor waits before delivering. A seat
   * whose last turn failed is free: the next mention is how a reply is retried.
   */
  busy(): Promise<boolean>
  /** Deliver `text` as one host turn. Resolves once the seat accepted it, with the turn's end. */
  deliver(text: string, clientMessageId: string): Promise<{ done: Promise<SeatTurn> }>
  interrupt(): Promise<void>
  /** The seat's session has `room_read`: it runs on this machine, or on a node that offers the room tools. */
  canRead?: boolean
}

export interface RoomSeats {
  /** The bot's seat in `room`, created when it has none. */
  seat(room: RoomRow, bot: BotRow): Promise<RoomSeat>
  /** A room is being deleted: close its members' seats. */
  close(roomId: string): Promise<void>
}

export type RoomSessions = Pick<SessionManager, 'getSession' | 'createSession' | 'resumeSession' | 'onAny'> & Partial<Pick<SessionManager, 'disposeSession'>>

const NO_DEADLINE_MS = 2 ** 31 - 1

export function assistantReply(messages: readonly ChatMessage[]): string {
  return messages
    .filter((message) => message.role === 'assistant' && message.providerId !== 'system')
    .flatMap((message) => message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])))
    .join('\n')
    .trim()
}

/** Seats in `room` sessions on this machine. */
export function localRoomSeats(deps: { sessions: RoomSessions; bots: BotService; recordEvidence?: import('./bot-runtime-host').BotRuntimeHost['recordEvidence'] }): RoomSeats {
  const seatSessionId = (room: RoomRow, bot: BotRow): string => {
    const existing = newestRoomSessionId(bot.id, room.id)
    if (existing) return existing
    const sessionId = deps.bots.createBotSession(bot, 'room', `${room.name} · ${bot.name}`)
    setSessionRoom(sessionId, room.id)
    return sessionId
  }
  return {
    async seat(room, bot) {
      if (!bot.spec || !bot.homePath) throw new Error(`Bot not found: ${bot.id}`)
      const sessionId = seatSessionId(room, bot)
      const runtime = bot.spec.runtime
      const session = deps.sessions.getSession(sessionId)
        ?? (() => {
          try {
            return deps.sessions.resumeSession(sessionId, { passive: true })
          } catch {
            return deps.sessions.createSession({
              id: sessionId, projectPath: bot.homePath!, providerId: baseSessionProviderId(runtime.harnessId, runtime.acpAgentId), botId: bot.id,
              ...(runtime.model ? { model: runtime.model } : {}), apiProviderId: runtime.apiProviderId ?? null, acpAgentId: runtime.acpAgentId ?? null,
            })
          }
        })()
      return {
        busy: async () => session.isStreaming() || session.getPendingInteractions().length > 0,
        async deliver(text, clientMessageId) {
          const before = session.snapshot.messages.length
          const ended = turnEnded(deps.sessions, sessionId, NO_DEADLINE_MS)
          try {
            await runHostReaction(() => session.admitTaskNotification(text, { clientMessageId }))
          } catch (err) {
            ended.cancel()
            throw err
          }
          return { done: ended.done.then((outcome) => {
            const reply = assistantReply(session.snapshot.messages.slice(before))
            deps.recordEvidence?.(bot.id,`room:${sessionId}:${clientMessageId}`, [
              { role:'room',text }, {role:'assistant',text:reply},
            ],outcome!=='idle')
            return {outcome,reply}
          }) }
        },
        interrupt: async () => { await session.interrupt().catch(() => false) },
        canRead: true,
      }
    },
    async close(roomId) {
      for (const sessionId of roomSessionIds(roomId)) {
        await deps.sessions.disposeSession?.(sessionId).catch(() => {})
      }
    },
  }
}
