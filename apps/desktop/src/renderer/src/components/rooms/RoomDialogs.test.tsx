/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { botApiFixture } from '../bots/bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'
import { RoomEditorDialog } from './RoomDialogs'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en', language: 'en' } }),
}))

const BOTS = [botFixture({ id: 'bot-ops', name: 'Ops' }), botFixture({ id: 'bot-qa', name: 'QA' })]

describe('RoomEditorDialog', () => {
  it('saves a group only once it has two bots', async () => {
    const user = userEvent.setup()
    const api = botApiFixture(BOTS)
    const create = vi.spyOn(api, 'createRoom')
    render(<RoomEditorDialog draft={{ name: 'Release', botIds: ['bot-ops'] }} bots={BOTS} api={api} onClose={() => {}} />)
    const save = screen.getByRole('button', { name: 'common.save' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await user.click(screen.getByRole('checkbox', { name: /QA/ }))
    expect(save.disabled).toBe(false)
    await user.click(save)
    expect(create).toHaveBeenCalledWith({ name: 'Release', botIds: ['bot-ops', 'bot-qa'], turnLimit: null })
  })

  it('sets a turn limit when the user gives one, and refuses one out of range', async () => {
    const user = userEvent.setup()
    const api = botApiFixture(BOTS)
    const update = vi.spyOn(api, 'updateRoom')
    render(<RoomEditorDialog draft={{ id: 'room-1', name: 'Release', botIds: ['bot-ops', 'bot-qa'], turnLimit: 6 }} bots={BOTS} api={api} onClose={() => {}} />)
    const save = screen.getByRole('button', { name: 'common.save' }) as HTMLButtonElement
    const limit = document.querySelector('[data-room-turn-limit]') as HTMLInputElement
    expect(limit.value).toBe('6')
    await user.clear(limit)
    await user.type(limit, '0')
    expect(save.disabled).toBe(true)
    await user.clear(limit)
    await user.type(limit, '12')
    await user.click(save)
    expect(update).toHaveBeenCalledWith({ id: 'room-1', name: 'Release', botIds: ['bot-ops', 'bot-qa'], turnLimit: 12 })
  })

  it('says why no group can be made with a single bot', () => {
    render(<RoomEditorDialog draft={{ name: 'Release', botIds: [] }} bots={BOTS.slice(0, 1)} api={botApiFixture(BOTS.slice(0, 1))} onClose={() => {}} />)
    expect(document.querySelector('[data-room-too-few-bots]')?.textContent).toBe('settings.bots.rooms.tooFewBots')
    expect((screen.getByRole('button', { name: 'common.save' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
