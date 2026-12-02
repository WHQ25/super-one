import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { readBotSpec } from '@superone/shared/bot'
import { extractRoomStructuredMentions, readRoomForwarded, type RoomForwardedMessage, type RoomMember, type RoomMessage, type RoomSender, type RoomUnread } from '@superone/shared/bot-rooms'
import { getDb } from './database'

/**
 * Rooms: group chat between the user and several bots (docs/features/bots.md
 * §Group chat). Its own store, not the collaboration mailbox: one ordered log
 * every member reads, the user as a participant, a read cursor per member, and
 * the user's read position on the room. The DDL lives here so the migration and
 * the tests build the same schema.
 */
export function ensureBotRoomsSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_rooms (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT 0,
      user_read_seq INTEGER NOT NULL DEFAULT 0,
      bot_turns_since_user INTEGER NOT NULL DEFAULT 0,
      turn_limit INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bot_room_members (
      room_id TEXT NOT NULL REFERENCES bot_rooms(id) ON DELETE CASCADE,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      joined_at TEXT NOT NULL,
      PRIMARY KEY (room_id, bot_id)
    );
    CREATE TABLE IF NOT EXISTS bot_room_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES bot_rooms(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      sender_kind TEXT NOT NULL,
      sender_bot_id TEXT,
      content TEXT NOT NULL,
      mentions_json TEXT NOT NULL DEFAULT '[]',
      forwarded_json TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (room_id, seq)
    );
    CREATE TABLE IF NOT EXISTS bot_room_cursors (
      room_id TEXT NOT NULL REFERENCES bot_rooms(id) ON DELETE CASCADE,
      bot_id TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (room_id, bot_id)
    );
  `)
  const roomCols = db.prepare('PRAGMA table_info(bot_rooms)').all() as Array<{ name: string }>
  // Null is no limit: a room made before the setting lets its bots talk until the user stops them.
  if (!roomCols.some((c) => c.name === 'turn_limit')) db.exec('ALTER TABLE bot_rooms ADD COLUMN turn_limit INTEGER')
  const messageCols = db.prepare('PRAGMA table_info(bot_room_messages)').all() as Array<{ name: string }>
  if (!messageCols.some((c) => c.name === 'forwarded_json')) db.exec('ALTER TABLE bot_room_messages ADD COLUMN forwarded_json TEXT')
  const sessionCols = db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>
  if (sessionCols.length && !sessionCols.some((c) => c.name === 'bot_room_id')) db.exec('ALTER TABLE sessions ADD COLUMN bot_room_id TEXT')
}

export interface RoomRow {
  id: string
  name: string
  lastSeq: number
  userReadSeq: number
  botTurnsSinceUser: number
  turnLimit: number | null
  createdAt: string
  updatedAt: string
  members: RoomMember[]
}

function membersOf(roomId: string): RoomMember[] {
  const rows = getDb().prepare(`
    SELECT b.id, b.name, b.slug, b.is_main, b.spec_json FROM bot_room_members m JOIN bots b ON b.id = m.bot_id
    WHERE m.room_id = ? ORDER BY m.joined_at ASC, b.name ASC
  `).all(roomId) as Array<{ id: string; name: string; slug: string; is_main: number; spec_json: string }>
  return rows.map((row) => {
    const avatar = readBotSpec(row.spec_json)?.avatar
    return { botId: row.id, name: row.name, slug: row.slug, ...(avatar ? { avatar } : {}), ...(row.is_main === 1 ? { isMain: true } : {}) }
  })
}

type DbRoom = { id: string; name: string; last_seq: number; user_read_seq: number; bot_turns_since_user: number; turn_limit: number | null; created_at: string; updated_at: string }

function mapRoom(row: DbRoom): RoomRow {
  return {
    id: row.id, name: row.name, lastSeq: row.last_seq, userReadSeq: row.user_read_seq, botTurnsSinceUser: row.bot_turns_since_user, turnLimit: row.turn_limit ?? null,
    createdAt: row.created_at, updatedAt: row.updated_at, members: membersOf(row.id),
  }
}

export function listRoomRows(): RoomRow[] {
  return (getDb().prepare('SELECT * FROM bot_rooms ORDER BY updated_at DESC, id ASC').all() as DbRoom[]).map(mapRoom)
}

export function getRoomRow(roomId: string): RoomRow | null {
  const row = getDb().prepare('SELECT * FROM bot_rooms WHERE id = ?').get(roomId) as DbRoom | undefined
  return row ? mapRoom(row) : null
}

/** Rooms a bot is a member of. */
export function roomIdsForBot(botId: string): string[] {
  return (getDb().prepare('SELECT room_id FROM bot_room_members WHERE bot_id = ?').all(botId) as Array<{ room_id: string }>).map((row) => row.room_id)
}

function setMembers(db: Database.Database, roomId: string, botIds: readonly string[], now: string): void {
  db.prepare('DELETE FROM bot_room_members WHERE room_id = ? AND bot_id NOT IN (SELECT value FROM json_each(?))').run(roomId, JSON.stringify(botIds))
  const add = db.prepare('INSERT OR IGNORE INTO bot_room_members (room_id, bot_id, joined_at) VALUES (?, ?, ?)')
  botIds.forEach((botId, index) => add.run(roomId, botId, `${now}#${String(index).padStart(3, '0')}`))
}

export interface RoomRowInput {
  name: string
  botIds: readonly string[]
  /** Null for none; left out, an existing room keeps its own. */
  turnLimit?: number | null
}

export function createRoomRow(input: RoomRowInput): RoomRow {
  const db = getDb()
  const id = randomUUID()
  const now = new Date().toISOString()
  db.transaction(() => {
    db.prepare('INSERT INTO bot_rooms (id, name, turn_limit, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, input.name, input.turnLimit ?? null, now, now)
    setMembers(db, id, input.botIds, now)
  })()
  return getRoomRow(id)!
}

export function updateRoomRow(roomId: string, input: RoomRowInput): RoomRow | null {
  const db = getDb()
  const now = new Date().toISOString()
  db.transaction(() => {
    db.prepare('UPDATE bot_rooms SET name = ?, updated_at = ? WHERE id = ?').run(input.name, now, roomId)
    if (input.turnLimit !== undefined) db.prepare('UPDATE bot_rooms SET turn_limit = ? WHERE id = ?').run(input.turnLimit, roomId)
    setMembers(db, roomId, input.botIds, now)
  })()
  return getRoomRow(roomId)
}

/** The room and its log; its members' room sessions are returned so they can be closed. */
export function deleteRoomRow(roomId: string): string[] {
  const db = getDb()
  return db.transaction(() => {
    const sessions = (db.prepare('SELECT id FROM sessions WHERE bot_room_id = ?').all(roomId) as Array<{ id: string }>).map((row) => row.id)
    db.prepare('DELETE FROM sessions WHERE bot_room_id = ?').run(roomId)
    db.prepare('DELETE FROM bot_rooms WHERE id = ?').run(roomId)
    return sessions
  })()
}

type DbMessage = { id: string; room_id: string; seq: number; sender_kind: string; sender_bot_id: string | null; content: string; mentions_json: string; forwarded_json: string | null; created_at: string }

function mapMessage(row: DbMessage): RoomMessage {
  let mentions: string[] = []
  try { mentions = JSON.parse(row.mentions_json) as string[] } catch { /* an unreadable list mentions nobody */ }
  const structuredMentions = extractRoomStructuredMentions(row.content)
  let forwarded: RoomForwardedMessage[] = []
  if (row.forwarded_json) {
    try { forwarded = readRoomForwarded(JSON.parse(row.forwarded_json)) } catch { /* an unreadable list forwards nothing */ }
  }
  return {
    id: row.id, roomId: row.room_id, seq: row.seq,
    sender: row.sender_kind === 'bot' && row.sender_bot_id ? { kind: 'bot', botId: row.sender_bot_id } : { kind: 'user' },
    content: row.content, mentions,
    ...(structuredMentions.length > 0 ? { structuredMentions } : {}),
    ...(forwarded.length > 0 ? { forwarded } : {}),
    createdAt: row.created_at,
  }
}

/**
 * Append to the log. A user message resets the bots' turn count; a bot's adds
 * one. The user's own message counts as read. `forwarded` is what the user
 * passed on with it, kept apart from `content`.
 */
export function appendRoomMessage(roomId: string, sender: RoomSender, content: string, mentions: readonly string[], forwarded: readonly RoomForwardedMessage[] = []): RoomMessage {
  const db = getDb()
  const now = new Date().toISOString()
  return db.transaction(() => {
    const room = db.prepare('SELECT last_seq FROM bot_rooms WHERE id = ?').get(roomId) as { last_seq: number } | undefined
    if (!room) throw new Error(`Room not found: ${roomId}`)
    const seq = room.last_seq + 1
    const id = randomUUID()
    db.prepare(`
      INSERT INTO bot_room_messages (id, room_id, seq, sender_kind, sender_bot_id, content, mentions_json, forwarded_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, roomId, seq, sender.kind, sender.kind === 'bot' ? sender.botId : null, content, JSON.stringify(mentions), forwarded.length ? JSON.stringify(forwarded) : null, now)
    if (sender.kind === 'user') {
      db.prepare('UPDATE bot_rooms SET last_seq = ?, user_read_seq = ?, bot_turns_since_user = 0, updated_at = ? WHERE id = ?').run(seq, seq, now, roomId)
    } else {
      db.prepare('UPDATE bot_rooms SET last_seq = ?, bot_turns_since_user = bot_turns_since_user + 1, updated_at = ? WHERE id = ?').run(seq, now, roomId)
    }
    return mapMessage(db.prepare('SELECT * FROM bot_room_messages WHERE id = ?').get(id) as DbMessage)
  })()
}

export interface RoomMessageQuery {
  afterSeq?: number
  beforeSeq?: number
  limit?: number
  /** The oldest matches instead of the newest. */
  oldestFirst?: boolean
  /** Leave out what this bot wrote. */
  notFromBot?: string
  /** Only messages that mention this bot. */
  mentioning?: string
}

function roomMessageFilter(roomId: string, query: RoomMessageQuery): { where: string; params: Array<string | number> } {
  const where = ['room_id = ?', 'seq > ?']
  const params: Array<string | number> = [roomId, query.afterSeq ?? 0]
  if (query.beforeSeq !== undefined) {
    where.push('seq < ?')
    params.push(query.beforeSeq)
  }
  if (query.notFromBot) {
    where.push('(sender_bot_id IS NULL OR sender_bot_id <> ?)')
    params.push(query.notFromBot)
  }
  if (query.mentioning) {
    where.push('EXISTS (SELECT 1 FROM json_each(mentions_json) WHERE value = ?)')
    params.push(query.mentioning)
  }
  return { where: where.join(' AND '), params }
}

/** Matching messages in seq order: the newest `limit` of them, or the oldest with `oldestFirst`. */
export function listRoomMessages(roomId: string, options: RoomMessageQuery = {}): RoomMessage[] {
  const { where, params } = roomMessageFilter(roomId, options)
  const rows = getDb().prepare(`
    SELECT * FROM (
      SELECT * FROM bot_room_messages WHERE ${where} ORDER BY seq ${options.oldestFirst ? 'ASC' : 'DESC'} LIMIT ?
    ) ORDER BY seq ASC
  `).all(...params, options.limit ?? 500) as DbMessage[]
  return rows.map(mapMessage)
}

/** How many messages match, and the span of their seq. */
export function roomMessageSpan(roomId: string, options: Omit<RoomMessageQuery, 'limit' | 'oldestFirst'> = {}): RoomUnread {
  const { where, params } = roomMessageFilter(roomId, options)
  const row = getDb().prepare(`SELECT COUNT(*) AS n, MIN(seq) AS first, MAX(seq) AS last FROM bot_room_messages WHERE ${where}`).get(...params) as { n: number; first: number | null; last: number | null }
  return { count: Number(row.n), fromSeq: row.first ?? 0, toSeq: row.last ?? 0 }
}

/** Messages from bots past the user's read position. */
export function roomUnread(roomId: string): number {
  const row = getDb().prepare(`
    SELECT COUNT(*) AS n FROM bot_room_messages m JOIN bot_rooms r ON r.id = m.room_id
    WHERE m.room_id = ? AND m.sender_kind = 'bot' AND m.seq > r.user_read_seq
  `).get(roomId) as { n: number }
  return Number(row.n)
}

export function markRoomRead(roomId: string): boolean {
  return getDb().prepare('UPDATE bot_rooms SET user_read_seq = last_seq WHERE id = ? AND user_read_seq <> last_seq').run(roomId).changes > 0
}

export function roomCursor(roomId: string, botId: string): number {
  const row = getDb().prepare('SELECT seq FROM bot_room_cursors WHERE room_id = ? AND bot_id = ?').get(roomId, botId) as { seq: number } | undefined
  return row?.seq ?? 0
}

export function setRoomCursor(roomId: string, botId: string, seq: number): void {
  getDb().prepare(`
    INSERT INTO bot_room_cursors (room_id, bot_id, seq) VALUES (?, ?, ?)
    ON CONFLICT(room_id, bot_id) DO UPDATE SET seq = MAX(seq, excluded.seq)
  `).run(roomId, botId, seq)
}

/** The bot's seat in this room: its newest `bot_role = 'room'` session for it. */
export function newestRoomSessionId(botId: string, roomId: string): string | null {
  const row = getDb().prepare(`
    SELECT id FROM sessions WHERE bot_id = ? AND bot_role = 'room' AND bot_room_id = ?
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(botId, roomId) as { id: string } | undefined
  return row?.id ?? null
}

/** Every local seat session of a room. */
export function roomSessionIds(roomId: string): string[] {
  return (getDb().prepare('SELECT id FROM sessions WHERE bot_room_id = ?').all(roomId) as Array<{ id: string }>).map((row) => row.id)
}

export function setSessionRoom(sessionId: string, roomId: string): void {
  getDb().prepare('UPDATE sessions SET bot_room_id = ? WHERE id = ?').run(roomId, sessionId)
}

export function roomForSession(sessionId: string): string | null {
  const row = getDb().prepare('SELECT bot_room_id FROM sessions WHERE id = ?').get(sessionId) as { bot_room_id: string | null } | undefined
  return row?.bot_room_id ?? null
}
