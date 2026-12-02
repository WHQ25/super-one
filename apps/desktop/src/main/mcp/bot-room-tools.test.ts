import { beforeEach, describe, expect, it, vi } from 'vitest'

const { owner, rooms, post } = vi.hoisted(() => ({ owner: { value: null as unknown }, rooms: new Map<string, { id: string; name: string; lastSeq: number; members: Array<{ botId: string; name: string; slug: string }> }>(), post: vi.fn() }))
vi.mock('../bots/bot-service', () => ({ BOTS_DISABLED_MESSAGE: 'off', getBotService: () => ({ isEnabled: () => true, sessionBot: () => owner.value }) }))
vi.mock('../bots/bot-rooms', () => ({ getRoomFloor: () => ({ post }) }))
vi.mock('../db/db-bot-rooms', () => ({
  getRoomRow: (id: string) => rooms.get(id) ?? null,
  roomIdsForBot: (botId: string) => [...rooms.values()].filter((room) => room.members.some((member) => member.botId === botId)).map((room) => room.id),
  roomForSession: () => null,
}))

import { roomSendHandler } from './bot-room-tools'

const parse = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0]!.text)

beforeEach(() => {
  rooms.clear()
  rooms.set('r1', { id: 'r1', name: 'Release', lastSeq: 6, members: [{ botId: 'b1', name: 'Ops', slug: 'ops' }, { botId: 'b2', name: 'QA', slug: 'qa' }] })
  rooms.set('r2', { id: 'r2', name: 'Other', lastSeq: 0, members: [{ botId: 'b2', name: 'QA', slug: 'qa' }] })
  post.mockReset().mockReturnValue({ seq: 7, mentions: ['b2'] })
})

describe('room_send', () => {
  it('lists the bot\'s rooms and posts to one it belongs to', async () => {
    owner.value = { bot: { id: 'b1' }, role: 'home' }
    expect(parse(await roomSendHandler({}, { sessionId: 's' }))).toEqual({ status: 'ok', rooms: [{ id: 'r1', name: 'Release', members: [{ name: 'Ops', handle: '@ops' }, { name: 'QA', handle: '@qa' }], lastSeq: 6 }] })
    expect(parse(await roomSendHandler({ roomId: 'r1', message: '@qa status?' }, { sessionId: 's' }))).toEqual({ status: 'ok', roomId: 'r1', seq: 7, mentioned: 1 })
    expect(post).toHaveBeenCalledWith('r1', { kind: 'bot', botId: 'b1' }, '@qa status?')
    // A post that mentions nobody is recorded; the result says no turn follows.
    post.mockReturnValue({ seq: 8, mentions: [] })
    expect(parse(await roomSendHandler({ roomId: 'r1', message: 'FYI' }, { sessionId: 's' }))).toMatchObject({ status: 'ok', seq: 8, mentioned: 0, note: expect.stringContaining('nobody gets a turn') })
  })

  it('is refused for a room the bot is not in, and outside a bot\'s own sessions', async () => {
    owner.value = { bot: { id: 'b1' }, role: 'run' }
    expect(parse(await roomSendHandler({ roomId: 'r2', message: 'x' }, { sessionId: 's' })).message).toContain('not a member')
    owner.value = { bot: { id: 'b1' }, role: 'work' }
    expect(parse(await roomSendHandler({ roomId: 'r1', message: 'x' }, { sessionId: 's' })).status).toBe('error')
    expect(post).not.toHaveBeenCalled()
  })
})
