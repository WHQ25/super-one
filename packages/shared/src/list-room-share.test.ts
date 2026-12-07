import { describe, expect, it } from 'vitest'
import { SESSION_LIST_CAP_PX, shareListRoom } from './list-room-share'

describe('shareListRoom', () => {
  it('gives the only list the whole room', () => {
    expect(shareListRoom([900], 600)).toEqual([600])
  })

  it('splits the room evenly when every list overflows its share', () => {
    expect(shareListRoom([900, 700], 600)).toEqual([300, 300])
  })

  it('keeps every list on the cap when the room cannot fit them', () => {
    expect(shareListRoom([900, 40, 700], 400)).toEqual([SESSION_LIST_CAP_PX, SESSION_LIST_CAP_PX, SESSION_LIST_CAP_PX])
  })

  it('fills the smallest remaining need before splitting the rest', () => {
    // 600 - 256 * 2 leaves 88. The first list needs 44 more, the second takes what remains.
    expect(shareListRoom([300, 900], 600)).toEqual([300, 300])
    expect(shareListRoom([300, 900], 700)).toEqual([400, 400])
  })

  it('hands a long list the room a short list leaves', () => {
    const [short, long] = shareListRoom([80, 900], 600)
    expect(long).toBe(520)
    expect(short).toBeGreaterThanOrEqual(80)
  })

  it('never goes below the cap for a list that overflows it', () => {
    expect(shareListRoom([900, 900], 0)).toEqual([SESSION_LIST_CAP_PX, SESSION_LIST_CAP_PX])
    expect(shareListRoom([900, 900], -50)).toEqual([SESSION_LIST_CAP_PX, SESSION_LIST_CAP_PX])
  })
})
