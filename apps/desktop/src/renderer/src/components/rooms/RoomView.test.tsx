/** @vitest-environment jsdom */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { botApiFixture } from '../bots/bot-api-fixture'
import { ROOM_CONVERSATION, roomFixture } from './room-fixtures'
import { RoomView } from './RoomView'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

describe('RoomView', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn()
  })

  it('renders transcript without overlay header or card background', async () => {
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': ROOM_CONVERSATION },
    })
    const { container } = render(<RoomView roomId="room-release" api={api} bots={[]} />)

    expect(await screen.findByText('Can we ship 2.4 today?')).toBeTruthy()
    const root = container.querySelector('[data-room-view="room-release"]')
    expect(root?.className).not.toContain('bg-card')
    expect(container.querySelector('header')).toBeNull()
    expect(screen.queryByRole('button', { name: 'rooms.close' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'rooms.actions' })).toBeNull()
  })

  it('sends a message via Enter and supports @mention autocomplete', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([], {
      rooms: [roomFixture()],
      roomMessages: { 'room-release': [] },
    })
    const postSpy = vi.spyOn(api, 'postRoomMessage')
    render(<RoomView roomId="room-release" api={api} bots={[]} />)

    const input = await screen.findByRole('textbox')
    await user.type(input, '@do')
    await user.click(await screen.findByRole('option', { name: /Docs Keeper/ }))
    await user.type(input, 'check notes{Enter}')

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith('room-release', '@docs-keeper check notes')
    })
  })

  it('shows stop button when a bot is replying', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([], {
      rooms: [roomFixture({ replyingBotId: 'bot-qa' })],
      roomMessages: { 'room-release': ROOM_CONVERSATION.slice(0, 1) },
    })
    const stopSpy = vi.spyOn(api, 'stopRoom')
    render(<RoomView roomId="room-release" api={api} bots={[]} />)

    const stopBtn = await screen.findByRole('button', { name: 'rooms.stop' })
    await user.click(stopBtn)
    expect(stopSpy).toHaveBeenCalledWith('room-release')
  })
})
