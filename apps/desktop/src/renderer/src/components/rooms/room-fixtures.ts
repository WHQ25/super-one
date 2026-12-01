import type { BotManagementAPI } from '@superone/shared/bot-management'
import type { RoomMessage, RoomSummary } from '@superone/shared/bot-rooms'

export const ROOM_MEMBERS = [
  { botId: 'bot-ops', name: 'Ops', slug: 'ops', avatar: { emoji: '🛠️' } },
  { botId: 'bot-docs', name: 'Docs Keeper', slug: 'docs-keeper', avatar: { emoji: '📚' } },
  { botId: 'bot-qa', name: 'QA', slug: 'qa', avatar: { emoji: '🧪' } },
]

export function roomFixture(overrides: Partial<RoomSummary> = {}): RoomSummary {
  return { id: 'room-release', name: 'Release 2.4', members: ROOM_MEMBERS, unread: 0, waitingForUser: false, ...overrides }
}

let seq = 0
export function roomMessage(sender: RoomMessage['sender'], content: string, mentions: string[] = []): RoomMessage {
  seq += 1
  return { id: `m${seq}`, roomId: 'room-release', seq, sender, content, mentions, createdAt: new Date(Date.UTC(2026, 10, 28, 9, seq)).toISOString() }
}

export const ROOM_CONVERSATION: RoomMessage[] = [
  roomMessage({ kind: 'user' }, '@qa @docs-keeper can we ship 2.4 today?', ['bot-qa', 'bot-docs']),
  roomMessage({ kind: 'bot', botId: 'bot-qa' }, 'The e2e suite is green on main; the flaky login test passed on its retry.'),
  roomMessage({ kind: 'bot', botId: 'bot-docs' }, 'Release notes are drafted. @ops can you confirm the migration runs in under a minute?', ['bot-ops']),
  roomMessage({ kind: 'bot', botId: 'bot-ops' }, 'It ran in 41 seconds on staging. Ready when you are.'),
]

/**
 * A room whose log grows while it is open: `arrive` appends a message as the
 * host would, and a bot's message is unread until `markRoomRead`.
 */
export function liveRoomApi(base: BotManagementAPI, initial: readonly RoomMessage[], room: Partial<RoomSummary> = {}) {
  let log = [...initial]
  let unread = 0
  const listeners = new Set<(roomId: string) => void>()
  const changed = () => listeners.forEach((listener) => listener('room-release'))
  const api: BotManagementAPI = {
    ...base,
    rooms: async () => [roomFixture({ ...room, unread })],
    roomMessages: async () => log,
    markRoomRead: async () => {
      if (!unread) return
      unread = 0
      changed()
    },
    onRoomsChanged: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  return {
    api,
    unread: () => unread,
    arrive(sender: RoomMessage['sender'], content: string) {
      const seq = (log.at(-1)?.seq ?? 0) + 1
      log = [...log, { id: `live-${seq}`, roomId: 'room-release', seq, sender, content, mentions: [], createdAt: new Date(Date.UTC(2026, 10, 28, 10, seq % 60)).toISOString() }]
      if (sender.kind === 'bot') unread += 1
      changed()
    },
  }
}
