// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'
import type { BotAccessChange, BotAccessView } from '@superone/shared/bot-management'
import { botFixture, sandboxBotFixture } from '../sidebar/bot-fixtures'
import { BotAccessPanel } from './BotAccessPanel'

const profiles = [{ id: 'default', name: 'Default' }, { id: 'a1b2c3d4', name: 'Work' }]

function api(initial: BotAccessView) {
  let view = initial
  return {
    access: vi.fn(async () => view),
    setAccess: vi.fn(async (_botId: string, change: BotAccessChange) => {
      view = change.kind === 'user-chrome' ? { ...view, userChrome: change.allowed } : { ...view, browserProfileId: change.profileId ?? undefined }
      return view
    }),
  }
}

describe('BotAccessPanel', () => {
  it('shows a bot with nothing of the user\'s, and lets the user allow Chrome and take it back', async () => {
    const bot = botFixture()
    const bots = api({ browserProfiles: profiles, userChrome: false, userChromeAvailable: true })
    const { findByRole, getByRole } = render(<BotAccessPanel bot={bot} api={bots} />)
    const chrome = await findByRole('switch', { name: 'My Chrome' })
    expect(chrome.getAttribute('aria-checked')).toBe('false')
    expect(getByRole('combobox', { name: 'Browser Profile' }).textContent).toContain('Its own (default)')

    fireEvent.click(chrome)
    await waitFor(() => expect(getByRole('switch', { name: 'My Chrome' }).getAttribute('aria-checked')).toBe('true'))
    expect(bots.setAccess).toHaveBeenLastCalledWith(bot.id, { kind: 'user-chrome', allowed: true })
    fireEvent.click(getByRole('switch', { name: 'My Chrome' }))
    await waitFor(() => expect(getByRole('switch', { name: 'My Chrome' }).getAttribute('aria-checked')).toBe('false'))
    expect(bots.setAccess).toHaveBeenLastCalledWith(bot.id, { kind: 'user-chrome', allowed: false })
  })

  it('names the profile of the user\'s the bot was given, and warns when that bot runs elsewhere', async () => {
    const granted = { browserProfiles: profiles, browserProfileId: 'a1b2c3d4', userChrome: false, userChromeAvailable: true }
    const here = render(<BotAccessPanel bot={botFixture()} api={api(granted)} />)
    expect((await here.findByRole('combobox', { name: 'Browser Profile' })).textContent).toContain('Yours: Work')
    expect(document.querySelector('[data-bot-access-warning]')).toBeNull()
    here.unmount()

    const boxed = sandboxBotFixture({ state: 'stopped', backend: 'docker' })
    const away = render(<BotAccessPanel bot={boxed} api={api({ ...granted, userChromeAvailable: false })} />)
    await away.findByRole('combobox', { name: 'Browser Profile' })
    expect(document.querySelector('[data-bot-access-warning]')).not.toBeNull()
    // Chrome cannot be allowed for it, and the panel says why.
    expect((away.getByRole('switch', { name: 'My Chrome' }) as HTMLButtonElement).disabled).toBe(true)
    expect(document.body.textContent).toContain('Only a bot that runs on this machine can use your Chrome.')
  })

  it('says so when the grants cannot be loaded, and loads them on a retry', async () => {
    const bots = api({ browserProfiles: profiles, userChrome: true, userChromeAvailable: true })
    bots.access.mockRejectedValueOnce(new Error('ipc closed'))
    const { findByRole, findByText } = render(<BotAccessPanel bot={botFixture()} api={bots} />)
    expect(await findByText('Could not load what this bot may reach.')).toBeTruthy()
    fireEvent.click(await findByRole('button', { name: 'Retry' }))
    expect((await findByRole('switch', { name: 'My Chrome' })).getAttribute('aria-checked')).toBe('true')
  })

  it('keeps what was shown when a change is refused', async () => {
    const bots = api({ browserProfiles: profiles, userChrome: false, userChromeAvailable: true })
    bots.setAccess.mockRejectedValueOnce(new Error('refused'))
    const { findByRole, getByRole } = render(<BotAccessPanel bot={botFixture()} api={bots} />)
    fireEvent.click(await findByRole('switch', { name: 'My Chrome' }))
    await waitFor(() => expect(bots.setAccess).toHaveBeenCalledTimes(1))
    await waitFor(() => expect((getByRole('switch', { name: 'My Chrome' }) as HTMLButtonElement).disabled).toBe(false))
    expect(getByRole('switch', { name: 'My Chrome' }).getAttribute('aria-checked')).toBe('false')
  })
})
