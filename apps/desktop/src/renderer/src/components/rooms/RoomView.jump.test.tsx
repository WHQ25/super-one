/** @vitest-environment jsdom */
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMessageJumpStore } from '@/stores/message-jump'
import { botApiFixture } from '../bots/bot-api-fixture'
import { ROOM_CONVERSATION, roomFixture } from './room-fixtures'
import { RoomView } from './RoomView'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en', language: 'en' } }),
}))

describe('RoomView message jump', () => {
  beforeEach(() => {
    useMessageJumpStore.getState().clearJump()
  })

  afterEach(() => {
    useMessageJumpStore.getState().clearJump()
    vi.restoreAllMocks()
  })

  it('scrolls to and highlights the targeted room message from global search', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    const targetMessage = ROOM_CONVERSATION[1]!
    useMessageJumpStore.getState().requestRoomMessageJump('room-release', targetMessage.id)

    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': ROOM_CONVERSATION },
    })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    await screen.findByText(/Ready when you are/)
    const row = container.querySelector(`[data-message-id="${targetMessage.id}"]`)!

    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
      expect(row.getAttribute('data-message-highlighted')).toBe('a')
      expect(useMessageJumpStore.getState().pending).toBeNull()
    })

    act(() => {
      useMessageJumpStore.getState().requestRoomMessageJump('room-release', targetMessage.id)
    })

    await waitFor(() => {
      expect(row.getAttribute('data-message-highlighted')).toBe('b')
    })
  })
})
