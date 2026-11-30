import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import { BOT_REPLY_PREVIEW_MAX } from '@superone/shared/bot'
import { ROOM_TURN_CEILING, ROOM_TURN_MESSAGES_MAX, roomMessagePreview } from '@superone/shared/bot-rooms'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))
vi.mock('../session/control-context', () => ({ runHostReaction: (fn: () => unknown) => fn() }))

import { ensureBotsSchema } from '../db-bots'
import { createRoomRow, ensureBotRoomsSchema, getRoomRow, listRoomMessages, markRoomRead, roomCursor, roomUnread } from '../db-bot-rooms'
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
  it('records a message that mentions nobody without a turn, and shows mentioned members the log as recorded', async () => {
    const { floor, bots, sessions } = harness({ Ops: () => 'Ops here.', Docs: () => 'Docs here.', QA: () => 'QA here.' })
    const ids = ['Ops', 'Docs', 'QA'].map((name) => bots.create({ spec: spec(name) }).id)
    const homes = ids.map((id) => bots.ensureHomeThread(id).sessionId)
    const room = createRoomRow({ name: 'Release', botIds: ids })
    floor.post(room.id, { kind: 'user' }, 'Ready to ship?')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(floor.pending(room.id)).toEqual([])
    expect(sessions.size).toBe(0)
    expect(listRoomMessages(room.id)).toHaveLength(1)

    floor.post(room.id, { kind: 'user' }, '@ops @docs @qa please answer')
    await vi.waitFor(() => expect(listRoomMessages(room.id)).toHaveLength(5), { timeout: 5000 })
    await settle(floor, room.id)
    expect(listRoomMessages(room.id).map((message) => message.content)).toEqual(['Ready to ship?', '@ops @docs @qa please answer', 'Ops here.', 'Docs here.', 'QA here.'])
    // Each bot reads what it has not seen, with the seq and sender the log holds.
    const qaSeat = [...sessions.values()].find((seat) => seat.botName === 'QA')!
    expect(qaSeat.turns[0]).toContain('<message seq="1" from="user">Ready to ship?</message>')
    expect(qaSeat.turns[0]).toContain('<message seq="3" from="bot" name="Ops" handle="@ops">Ops here.</message>')
    expect(qaSeat.turns[0]).not.toContain('Shown:')
    expect([...sessions.keys()].some((id) => homes.includes(id))).toBe(false)
    expect(roomUnread(room.id)).toBe(3)
    markRoomRead(room.id)
    expect(roomUnread(room.id)).toBe(0)
  })

  it('caps a turn at the newest unread messages, keeps an older mention and points at room_read', async () => {
    const { floor, bots, sessions } = harness({ Ops: () => 'Caught up.', QA: () => '(pass)' })
    const [ops, qa] = ['Ops', 'QA'].map((name) => bots.create({ spec: spec(name) }).id) as [string, string]
    const room = createRoomRow({ name: 'Busy', botIds: [ops, qa] })
    // A mention posted while the room is stopped starts no turn and stays unread.
    await floor.stop(room.id)
    floor.post(room.id, { kind: 'bot', botId: qa }, '@ops the old question')
    floor.post(room.id, { kind: 'bot', botId: ops }, 'A note Ops posted itself.')
    for (let n = 0; n < ROOM_TURN_MESSAGES_MAX + 4; n++) floor.post(room.id, { kind: 'user' }, `note ${n}`)
    expect(sessions.size).toBe(0)
    floor.post(room.id, { kind: 'user' }, '@ops now')
    await vi.waitFor(() => expect(listRoomMessages(room.id).at(-1)?.content).toBe('Caught up.'), { timeout: 5000 })
    await settle(floor, room.id)
    const turn = [...sessions.values()].find((seat) => seat.botName === 'Ops')!.turns[0]!
    const total = ROOM_TURN_MESSAGES_MAX + 6
    expect(turn.match(/<message /g)).toHaveLength(ROOM_TURN_MESSAGES_MAX + 1)
    expect(turn).toContain('<message seq="1" from="bot" name="QA" handle="@qa">@ops the old question</message>')
    expect(turn).not.toContain('A note Ops posted itself.')
    expect(turn).not.toContain('>note 0<')
    expect(turn).toContain(`<message seq="${total + 1}" from="user">@ops now</message>`)
    expect(turn).toContain(`Shown: ${ROOM_TURN_MESSAGES_MAX + 1} of your ${total} unread messages (seq 1-${total + 1})`)
    expect(turn).toContain(`room_read({ roomId: "${room.id}", afterSeq: 0 })`)
    // The turn moved the cursor past everything it had to read, shown or not.
    expect(roomCursor(room.id, ops)).toBe(total + 1)
  })

  it('gives a member a second turn for a mention that arrives while it replies', async () => {
    let replies = 0
    const { floor, bots, sessions } = harness({
      Ops: () => {
        replies += 1
        if (replies === 1) floor.post(roomId, { kind: 'user' }, '@ops one more thing')
        return `Answer ${replies}.`
      },
    })
    const ops = bots.create({ spec: spec('Ops') }).id
    const roomId = createRoomRow({ name: 'Release', botIds: [ops] }).id
    floor.post(roomId, { kind: 'user' }, '@ops first')
    await vi.waitFor(() => expect(listRoomMessages(roomId).map((message) => message.content)).toEqual(['@ops first', '@ops one more thing', 'Answer 1.', 'Answer 2.']), { timeout: 5000 })
    await settle(floor, roomId)
    expect(replies).toBe(2)
    // The fake runtime starts the seat anew per turn, so this is the second turn.
    const second = [...sessions.values()][0]!.turns.at(-1)!
    expect(second).toContain('<message seq="2" from="user">@ops one more thing</message>')
    // What it already read and its own first answer are not news to it.
    expect(second).not.toContain('@ops first')
    expect(second).not.toContain('Answer 1.')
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
