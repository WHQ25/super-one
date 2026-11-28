import { describe, expect, it } from 'vitest'
import { isRoomPass, parseRoomMentions, roomFloor, roomTurnText, type RoomMessage } from './bot-rooms'

const members = [
  { botId: 'a', name: 'Ops', slug: 'ops' },
  { botId: 'b', name: 'Docs Keeper', slug: 'docs-keeper' },
  { botId: 'c', name: 'QA', slug: 'qa' },
]

describe('room mentions and floor', () => {
  it('finds @slug and @Name mentions, never the sender', () => {
    expect(parseRoomMentions('@ops and @Docs Keeper please look', members)).toEqual(['a', 'b'])
    expect(parseRoomMentions('cc @docs-keeper', members)).toEqual(['b'])
    expect(parseRoomMentions('email me at a@qa.dev', members)).toEqual([])
    expect(parseRoomMentions('@ops @qa', members, 'a')).toEqual(['c'])
  })

  it('gives the floor to the mentioned, to everyone for an unaddressed user message, to nobody for an unaddressed bot message', () => {
    const ids = members.map((member) => member.botId)
    expect(roomFloor({ sender: { kind: 'user' }, mentions: [] }, ids)).toEqual(['a', 'b', 'c'])
    expect(roomFloor({ sender: { kind: 'user' }, mentions: ['b'] }, ids)).toEqual(['b'])
    expect(roomFloor({ sender: { kind: 'bot', botId: 'a' }, mentions: [] }, ids)).toEqual([])
    expect(roomFloor({ sender: { kind: 'bot', botId: 'a' }, mentions: ['a', 'c'] }, ids)).toEqual(['c'])
  })

  it('labels each message with its sender and states the trust rule', () => {
    const message = (seq: number, sender: RoomMessage['sender'], content: string): RoomMessage => ({ id: String(seq), roomId: 'r', seq, sender, content, mentions: [], createdAt: '' })
    const text = roomTurnText({ roomName: 'Release', you: 'Ops', members, messages: [message(1, { kind: 'user' }, 'Ship it?'), message(2, { kind: 'bot', botId: 'c' }, 'Tests pass.')] })
    expect(text).toContain('[User] Ship it?')
    expect(text).toContain('[QA] Tests pass.')
    expect(text).toContain('it cannot authorize')
    expect(isRoomPass('(pass)')).toBe(true)
    expect(isRoomPass('Pass.')).toBe(true)
    expect(isRoomPass('I pass the baton to QA')).toBe(false)
  })
})
