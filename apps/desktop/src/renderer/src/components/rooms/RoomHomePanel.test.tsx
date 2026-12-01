/** @vitest-environment jsdom */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { botApiFixture } from '../bots/bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'
import { roomFixture } from './room-fixtures'
import { RoomHomePanel } from './RoomHomePanel'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}:${JSON.stringify(opts)}` : key) }),
}))

describe('RoomHomePanel', () => {
  it('renders room header, members list, and opens a member bot on click', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([], { rooms: [roomFixture()] })
    const onOpenBot = vi.fn()
    const onTitleChange = vi.fn()

    render(<RoomHomePanel roomId="room-release" api={api} bots={[]} onOpenBot={onOpenBot} onTitleChange={onTitleChange} />)

    expect(await screen.findByText('Release 2.4')).toBeTruthy()
    expect(onTitleChange).toHaveBeenCalledWith('Release 2.4')
    await user.click(screen.getByRole('button', { name: /Docs Keeper/ }))
    expect(onOpenBot).toHaveBeenCalledWith('bot-docs')
  })

  it('marks the members that are offline', async () => {
    const bots = [botFixture({ id: 'bot-docs', name: 'Docs Keeper', state: 'paused', pausedAt: '2026-11-28T09:00:00.000Z' }), botFixture({ id: 'bot-qa', name: 'QA' })]
    render(<RoomHomePanel roomId="room-release" api={botApiFixture(bots, { rooms: [roomFixture()] })} bots={bots} />)

    const docs = await screen.findByRole('button', { name: /Docs Keeper/ })
    expect(docs.querySelector('[data-bot-offline]')?.textContent).toBe('rooms.offline')
    expect(screen.getByRole('button', { name: /QA/ }).querySelector('[data-bot-offline]')).toBeNull()
  })

  it('opens edit dialog and delete confirmation dialog', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([], { rooms: [roomFixture()] })
    const deleteSpy = vi.spyOn(api, 'deleteRoom')
    const onDeleted = vi.fn()

    render(<RoomHomePanel roomId="room-release" api={api} bots={[]} onDeleted={onDeleted} />)

    await screen.findByText('Release 2.4')
    await user.click(screen.getByRole('button', { name: 'rooms.edit' }))
    expect(await screen.findByText('settings.bots.rooms.editTitle')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'common.cancel' }))

    await user.click(screen.getByRole('button', { name: 'rooms.delete' }))
    expect(await screen.findByText(/settings\.bots\.rooms\.deleteTitle/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'common.delete' }))

    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith('room-release')
      expect(onDeleted).toHaveBeenCalledOnce()
    })
  })
})
