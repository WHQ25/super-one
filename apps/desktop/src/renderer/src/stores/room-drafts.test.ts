/** @vitest-environment jsdom */

import { afterEach, describe, expect, it } from 'vitest'
import { clearAllRoomDraftsForTests, clearRoomDraft, getRoomDraft, setRoomDraft } from './room-drafts'

describe('room drafts', () => {
  afterEach(() => clearAllRoomDraftsForTests())

  it('keeps drafts isolated by key and removes them explicitly', () => {
    const docJson = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '@A hello' }] }] }
    setRoomDraft('room:a', { text: '@A hello', docJson })
    setRoomDraft('room:b', { text: 'different', docJson: null })

    expect(getRoomDraft('room:a')).toEqual({ text: '@A hello', docJson })
    expect(getRoomDraft('room:b')).toEqual({ text: 'different', docJson: null })
    clearRoomDraft('room:a')
    expect(getRoomDraft('room:a')).toBeNull()
    expect(getRoomDraft('room:b')?.text).toBe('different')
  })

  it('ignores malformed persisted values', () => {
    localStorage.setItem('superone.room-drafts.v1', JSON.stringify({ bad: { text: 42 }, good: { text: 'ok', docJson: null } }))
    expect(getRoomDraft('bad')).toBeNull()
    expect(getRoomDraft('good')?.text).toBe('ok')
  })
})
