import { describe, expect, it } from 'vitest'
import { isRoomPass, parseRoomMentions, roomFloor, roomMessagePreview, roomTurnText, type RoomMessage } from './bot-rooms'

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

  it('parses structured agent mentions, appends reminders in room turns, and formats previews', () => {
    const content = '<superone-ref><kind>agent</kind><name>QA</name><value>qa</value></superone-ref> check <superone-capability><name>Browser</name><id>browser</id></superone-capability>'
    const mentions = parseRoomMentions(
      content,
      members,
      undefined,
      [{ kind: 'agent', value: 'qa', displayName: 'QA' }],
    )
    expect(mentions).toEqual(['c'])

    const message: RoomMessage = { id: '1', roomId: 'r', seq: 1, sender: { kind: 'user' }, content, mentions, createdAt: '' }
    const text = roomTurnText({
      roomName: 'Release',
      you: 'QA',
      members,
      messages: [message],
    })
    expect(text).toContain('[User] @qa check <superone-capability><name>Browser</name><id>browser</id></superone-capability>')
    expect(text).toContain('<superone-capability-reminder>')
    expect(text).toContain('mcp__superone__browser_')
    expect(roomMessagePreview(message, members)).toBe('@QA check @Browser')
  })
})
