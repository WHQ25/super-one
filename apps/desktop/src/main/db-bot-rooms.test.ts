import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from './test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('./database', () => ({ getDb: getDbMock }))

import { ensureBotsSchema, insertBotRow, markBotSession } from './db-bots'
import {
  appendRoomMessage, createRoomRow, deleteRoomRow, ensureBotRoomsSchema, getRoomRow, listRoomMessages, markRoomRead,
  newestRoomSessionId, roomCursor, roomIdsForBot, roomMessageSpan, roomUnread, setRoomCursor, setSessionRoom, updateRoomRow,
} from './db-bot-rooms'

let db: Database.Database
const spec = (name: string) => ({ version: 1 as const, name, description: name, runtime: { harnessId: 'claude' as const }, computer: { kind: 'host' as const } })

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  ensureBotRoomsSchema(db)
  ensureBotRoomsSchema(db)
  getDbMock.mockReturnValue(db)
  insertBotRow({ id: 'a', slug: 'a', name: 'A', isMain: false, spec: spec('A'), homePath: '/bots/a' })
  insertBotRow({ id: 'b', slug: 'b', name: 'B', isMain: false, spec: spec('B'), homePath: '/bots/b' })
})

describe('db-bot-rooms', () => {
  it('keeps members in order and one ordered log with unread and the bots\' turn count', () => {
    const room = createRoomRow({ name: 'R', botIds: ['b', 'a'] })
    expect(room.members.map((member) => member.botId)).toEqual(['b', 'a'])
    expect(roomIdsForBot('a')).toEqual([room.id])
    appendRoomMessage(room.id, { kind: 'user' }, 'hi', [])
    appendRoomMessage(room.id, { kind: 'bot', botId: 'a' }, 'hello', [])
    appendRoomMessage(room.id, { kind: 'bot', botId: 'b' }, '@a hey', ['a'])
    expect(listRoomMessages(room.id).map((message) => [message.seq, message.content, message.mentions])).toEqual([[1, 'hi', []], [2, 'hello', []], [3, '@a hey', ['a']]])
    expect(listRoomMessages(room.id, { afterSeq: 2 }).map((message) => message.seq)).toEqual([3])
    expect(getRoomRow(room.id)!.botTurnsSinceUser).toBe(2)
    expect(roomUnread(room.id)).toBe(2)
    expect(markRoomRead(room.id)).toBe(true)
    expect(roomUnread(room.id)).toBe(0)
    appendRoomMessage(room.id, { kind: 'user' }, 'again', [])
    expect(getRoomRow(room.id)!.botTurnsSinceUser).toBe(0)
    updateRoomRow(room.id, { name: 'R2', botIds: ['a'] })
    expect(getRoomRow(room.id)).toMatchObject({ name: 'R2', members: [{ botId: 'a' }] })
  })

  it('filters the log by sender and mention, pages it either way and counts a span', () => {
    const room = createRoomRow({ name: 'R', botIds: ['a', 'b'] })
    appendRoomMessage(room.id, { kind: 'bot', botId: 'b' }, '@a first', ['a'])
    appendRoomMessage(room.id, { kind: 'bot', botId: 'a' }, 'mine', [])
    appendRoomMessage(room.id, { kind: 'user' }, 'note', [])
    appendRoomMessage(room.id, { kind: 'user' }, '@a @b both', ['a', 'b'])
    const seqs = (query: Parameters<typeof listRoomMessages>[1]) => listRoomMessages(room.id, query).map((message) => message.seq)
    expect(seqs({ notFromBot: 'a' })).toEqual([1, 3, 4])
    expect(seqs({ mentioning: 'a' })).toEqual([1, 4])
    expect(seqs({ mentioning: 'b', notFromBot: 'b' })).toEqual([4])
    expect(seqs({ limit: 2 })).toEqual([3, 4])
    expect(seqs({ limit: 2, oldestFirst: true })).toEqual([1, 2])
    expect(seqs({ beforeSeq: 3, limit: 1 })).toEqual([2])
    expect(roomMessageSpan(room.id, { afterSeq: 1, notFromBot: 'a' })).toEqual({ count: 2, fromSeq: 3, toSeq: 4 })
    expect(roomMessageSpan(room.id, { afterSeq: 4 })).toEqual({ count: 0, fromSeq: 0, toSeq: 0 })
  })

  it('moves cursors forward only and deletes the room with its seats', () => {
    const room = createRoomRow({ name: 'R', botIds: ['a'] })
    setRoomCursor(room.id, 'a', 5)
    setRoomCursor(room.id, 'a', 3)
    expect(roomCursor(room.id, 'a')).toBe(5)
    const project = db.prepare('SELECT id FROM projects LIMIT 1').get() as { id: string }
    db.prepare("INSERT INTO sessions (id, project_id, created_at) VALUES ('seat', ?, '2026')").run(project.id)
    markBotSession('seat', { botId: 'a', role: 'room' })
    setSessionRoom('seat', room.id)
    expect(newestRoomSessionId('a', room.id)).toBe('seat')
    expect(deleteRoomRow(room.id)).toEqual(['seat'])
    expect(getRoomRow(room.id)).toBeNull()
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 })
  })
})
