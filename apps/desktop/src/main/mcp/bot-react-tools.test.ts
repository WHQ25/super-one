import { beforeEach, describe, expect, it, vi } from 'vitest'

const { owner, rooms, roomMessages, roomForSessionMock, toggleMock, homeMessages } = vi.hoisted(() => ({
  owner: { value: null as { bot: { id: string; name: string }; role: string; review?: true } | null },
  rooms: new Map<string, { id: string; name: string; members: Array<{ botId: string; name: string }> }>(),
  roomMessages: new Map<string, Array<{ id: string; sender: { kind: 'user' } | { kind: 'bot'; botId: string }; content: string }>>(),
  roomForSessionMock: vi.fn<() => string | null>(() => null),
  toggleMock: vi.fn(() => ({ added: true, reactions: [] })),
  homeMessages: { value: [] as Array<{ id: string; role: 'user' | 'assistant'; content: Array<{ type: 'text'; text: string }> }> },
}))

vi.mock('../bots/bot-service', () => ({
  BOTS_DISABLED_MESSAGE: 'Bots are off.',
  getBotService: () => ({
    isEnabled: () => true,
    sessionBot: () => owner.value,
    ensureHomeThread: (botId: string) => ({ botId, sessionId: `home-${botId}`, projectPath: '/bots/home' }),
  }),
}))

vi.mock('../db/db-bot-rooms', () => ({
  getRoomRow: (id: string) => rooms.get(id) ?? null,
  listRoomMessages: (roomId: string) => roomMessages.get(roomId) ?? [],
  roomForSession: () => roomForSessionMock(),
}))

vi.mock('../db/db-bot-reactions', () => ({
  toggleBotMessageReaction: (input: unknown) => toggleMock(input),
}))

import { messageReactHandler } from './bot-react-tools'

function parse(res: { content: Array<{ text: string }> }) {
  return JSON.parse(res.content[0]!.text)
}

beforeEach(() => {
  rooms.clear()
  roomMessages.clear()
  roomForSessionMock.mockReset().mockReturnValue(null)
  toggleMock.mockReset().mockReturnValue({ added: true, reactions: [] })
  homeMessages.value = []
})

describe('message_react', () => {
  it('reacts to the latest user message in DM when messageId is omitted', async () => {
    owner.value = { bot: { id: 'b1', name: 'SuperBot' }, role: 'home' }
    homeMessages.value = [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: 'Great job!' }] },
      { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'Thanks!' }] },
    ]
    const sessionHost = {
      getSession: () => ({ snapshot: { messages: homeMessages.value } }),
    }
    const res = parse(await messageReactHandler({ emoji: '🔥' }, { sessionId: 's1', sessionHost: sessionHost as never }))
    expect(res).toEqual({ status: 'ok', sessionId: 'home-b1', messageId: 'u1', emoji: '🔥' })
    expect(toggleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: 'b1',
        sessionId: 'home-b1',
        messageId: 'u1',
        emoji: '🔥',
        reactorKind: 'bot',
        reactorId: 'b1',
        reactorName: 'SuperBot',
        mode: 'set',
      }),
    )
  })

  it('reacts to another bot or user message in a room seat', async () => {
    owner.value = { bot: { id: 'b1', name: 'Ops' }, role: 'room' }
    roomForSessionMock.mockReturnValue('r1')
    rooms.set('r1', { id: 'r1', name: 'Release', members: [{ botId: 'b1', name: 'Ops' }, { botId: 'b2', name: 'QA' }] })
    roomMessages.set('r1', [
      { id: 'rm1', sender: { kind: 'user' }, content: 'Check status' },
      { id: 'rm2', sender: { kind: 'bot', botId: 'b2' }, content: 'All green!' },
      { id: 'rm3', sender: { kind: 'bot', botId: 'b1' }, content: 'Deploying' },
    ])
    const res = parse(await messageReactHandler({ emoji: '🎉' }, { sessionId: 'room-seat-1', sessionHost: null }))
    expect(res).toEqual({ status: 'ok', roomId: 'r1', sessionId: 'room:r1', messageId: 'rm2', emoji: '🎉' })
    expect(toggleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'room:r1',
        messageId: 'rm2',
        emoji: '🎉',
        reactorKind: 'bot',
        reactorId: 'b1',
      }),
    )
  })

  it('rejects work or review sessions', async () => {
    owner.value = { bot: { id: 'b1', name: 'Ops' }, role: 'work' }
    const res = parse(await messageReactHandler({ emoji: '👍' }, { sessionId: 'w1', sessionHost: null }))
    expect(res.status).toBe('error')
    expect(toggleMock).not.toHaveBeenCalled()
  })

  it('rejects reacting to the bot own message in DM or room', async () => {
    owner.value = { bot: { id: 'b1', name: 'Ops' }, role: 'home' }
    homeMessages.value = [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: 'Hi' }] },
      { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'Hello' }] },
    ]
    const sessionHost = { getSession: () => ({ snapshot: { messages: homeMessages.value } }) }
    const dmRes = parse(await messageReactHandler({ emoji: '👍', messageId: 'a1' }, { sessionId: 's1', sessionHost: sessionHost as never }))
    expect(dmRes.status).toBe('error')

    owner.value = { bot: { id: 'b1', name: 'Ops' }, role: 'room' }
    roomForSessionMock.mockReturnValue('r1')
    rooms.set('r1', { id: 'r1', name: 'Release', members: [{ botId: 'b1', name: 'Ops' }] })
    roomMessages.set('r1', [{ id: 'rm3', sender: { kind: 'bot', botId: 'b1' }, content: 'Mine' }])
    const roomRes = parse(await messageReactHandler({ emoji: '👍', messageId: 'rm3' }, { sessionId: 'seat-1', sessionHost: null }))
    expect(roomRes.status).toBe('error')
    expect(toggleMock).not.toHaveBeenCalled()
  })
})
