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
