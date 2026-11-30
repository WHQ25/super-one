import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import { BOT_REPLY_PREVIEW_MAX } from '@superone/shared/bot'
import { ROOM_TURN_CEILING, roomMessagePreview } from '@superone/shared/bot-rooms'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))
vi.mock('../session/control-context', () => ({ runHostReaction: (fn: () => unknown) => fn() }))

import { ensureBotsSchema } from '../db-bots'
import { createRoomRow, ensureBotRoomsSchema, getRoomRow, listRoomMessages, markRoomRead, roomUnread } from '../db-bot-rooms'
import { BotService } from './bot-service'
import { RoomFloor } from './bot-rooms'

let db: Database.Database
let home: string

/** A fake runtime per room seat: each delivered turn produces the next scripted reply of that bot. */
function harness(replies: Record<string, (turn: string) => string>) {
  const listeners = new Set<(id: string, event: AgentEvent, replay: boolean) => void>()
  const sessions = new Map<string, { botName: string; messages: ChatMessage[]; turns: string[] }>()
  const emit = (id: string, status: string) => listeners.forEach((listener) => listener(id, { type: 'status_change', status } as AgentEvent, false))
  const fake = (id: string) => ({
    get snapshot() { return { messages: sessions.get(id)!.messages } },
    isStreaming: () => false,
    getPendingInteractions: () => [],
    activityStatus: () => 'idle',
    interrupt: async () => true,
    admitTaskNotification: async (content: string) => {
      const seat = sessions.get(id)!
      seat.turns.push(content)
      setTimeout(() => {
        emit(id, 'thinking')
        seat.messages.push({ id: `${id}-${seat.messages.length}`, role: 'assistant', status: 'complete', content: [{ type: 'text', text: replies[seat.botName]!(content) }], createdAt: '', providerId: 'claude' })
        emit(id, 'idle')
      }, 0)
    },
  })
  const bots = new BotService({ superoneHome: () => home, isEnabled: () => true, defaultHarness: () => 'claude', getSession: () => null, disposeSession: async () => {} })
  const manager = {
    getSession: () => null,
    resumeSession: () => { throw new Error('no row') },
    createSession: (opts: { id: string; botId: string }) => {
      const name = bots.get(opts.botId)!.name
      sessions.set(opts.id, { botName: name, messages: [], turns: [] })
      return fake(opts.id)
    },
    onAny: (listener: (id: string, event: AgentEvent, replay: boolean) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
  }
  const changed = vi.fn()
  const floor = new RoomFloor({ sessions: manager as never, bots, onChanged: changed })
  return { floor, bots, sessions, changed }
}

const spec = (name: string) => ({ version: 1 as const, name, description: name, runtime: { harnessId: 'claude' as const }, computer: { kind: 'host' as const } })

async function settle(floor: RoomFloor, roomId: string) {
  await vi.waitFor(() => expect(floor.summary(getRoomRow(roomId)!).replyingBotId).toBeUndefined(), { timeout: 5000 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await vi.waitFor(() => expect(floor.pending(roomId)).toEqual([]), { timeout: 5000 })
}

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  ensureBotRoomsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'rooms-'))
})
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

describe('the room floor', () => {
  it('gives every member one turn for an unaddressed user message, and nothing reaches their Home Threads', async () => {
    const { floor, bots, sessions } = harness({ Ops: () => 'Ops here.', Docs: () => 'Docs here.', QA: () => 'QA here.' })
    const ids = ['Ops', 'Docs', 'QA'].map((name) => bots.create({ spec: spec(name) }).id)
    const homes = ids.map((id) => bots.ensureHomeThread(id).sessionId)
    const room = createRoomRow({ name: 'Release', botIds: ids })
    floor.post(room.id, { kind: 'user' }, 'Ready to ship?')
    await vi.waitFor(() => expect(listRoomMessages(room.id)).toHaveLength(4), { timeout: 5000 })
    await settle(floor, room.id)
    expect(listRoomMessages(room.id).map((message) => message.content)).toEqual(['Ready to ship?', 'Ops here.', 'Docs here.', 'QA here.'])
    // Each bot sees what the ones before it said, labelled by sender.
    const qaSeat = [...sessions.values()].find((seat) => seat.botName === 'QA')!
    expect(qaSeat.turns[0]).toContain('[User] Ready to ship?')
    expect(qaSeat.turns[0]).toContain('[Ops] Ops here.')
    expect([...sessions.keys()].some((id) => homes.includes(id))).toBe(false)
    expect(roomUnread(room.id)).toBe(3)
    markRoomRead(room.id)
    expect(roomUnread(room.id)).toBe(0)
  })

  it('hands the floor to a mentioned bot only', async () => {
    const { floor, bots } = harness({ Ops: () => 'Done. @qa please verify.', QA: () => 'Verified.', Docs: () => 'Docs.' })
    const ids = ['Ops', 'QA', 'Docs'].map((name) => bots.create({ spec: spec(name) }).id)
    const room = createRoomRow({ name: 'Ops', botIds: ids })
    floor.post(room.id, { kind: 'user' }, '@ops deploy please')
    await vi.waitFor(() => expect(listRoomMessages(room.id)).toHaveLength(3), { timeout: 5000 })
    await settle(floor, room.id)
    expect(listRoomMessages(room.id).map((message) => message.content)).toEqual(['@ops deploy please', 'Done. @qa please verify.', 'Verified.'])
  })

  it('stops two bots that keep mentioning each other at the ceiling', async () => {
    const { floor, bots } = harness({ Ping: () => '@pong your turn', Pong: () => '@ping your turn' })
    const ids = ['Ping', 'Pong'].map((name) => bots.create({ spec: spec(name) }).id)
    const room = createRoomRow({ name: 'Loop', botIds: ids })
    floor.post(room.id, { kind: 'user' }, '@ping start')
    await vi.waitFor(() => expect(getRoomRow(room.id)!.botTurnsSinceUser).toBe(ROOM_TURN_CEILING), { timeout: 10000 })
    await settle(floor, room.id)
    expect(listRoomMessages(room.id)).toHaveLength(1 + ROOM_TURN_CEILING)
    expect(floor.summary(getRoomRow(room.id)!).waitingForUser).toBe(true)
  })

  it('refuses posts from non-members and empty messages', () => {
    const { floor, bots } = harness({})
    const member = bots.create({ spec: spec('A') }).id
    const outsider = bots.create({ spec: spec('B') }).id
    const room = createRoomRow({ name: 'R', botIds: [member] })
    expect(() => floor.post(room.id, { kind: 'bot', botId: outsider }, 'hi')).toThrow('Only a member')
    expect(() => floor.post(room.id, { kind: 'user' }, '   ')).toThrow('cannot be empty')
  })

  it('populates collapsed lastMessagePreview on room summary', () => {
    const { floor, bots } = harness({ Ops: () => 'Build   is\ngreen   now.' })
    const opsId = bots.create({ spec: spec('Ops') }).id
    const room = createRoomRow({ name: 'Release', botIds: [opsId] })
    expect(floor.summary(getRoomRow(room.id)!).lastMessagePreview).toBeUndefined()

    floor.post(room.id, { kind: 'user' }, '  Ship   status?\nPlease check  ')
    expect(floor.summary(getRoomRow(room.id)!).lastMessagePreview).toBe('Ship status? Please check')

    floor.post(room.id, { kind: 'bot', botId: opsId }, 'Build   is\ngreen   now.')
    expect(floor.summary(getRoomRow(room.id)!).lastMessagePreview).toBe('Ops: Build is green now.')

    const longPreview = roomMessagePreview(
      { sender: { kind: 'bot', botId: opsId }, content: 'x'.repeat(BOT_REPLY_PREVIEW_MAX + 20) },
      [{ botId: opsId, name: 'Ops' }],
    )
    expect(longPreview).toHaveLength(BOT_REPLY_PREVIEW_MAX)
    expect(longPreview?.endsWith('…')).toBe(true)
  })
})
