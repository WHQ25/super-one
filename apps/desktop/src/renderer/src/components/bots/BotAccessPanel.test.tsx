// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'
import type { BotAccessChange, BotAccessDevice, BotAccessView } from '@superone/shared/bot-management'
import { botFixture, sandboxBotFixture } from '../sidebar/bot-fixtures'
import { BotAccessPanel } from './BotAccessPanel'
import { accessFixture, changedAccess } from './bot-api-fixture'

const profiles = [{ id: 'default', name: 'Default' }, { id: 'a1b2c3d4', name: 'Work' }]
const phone = { deviceId: 'ios-sim:4F1C', name: 'iPhone 17 Pro (iOS 26.4)' }
const tablet = { deviceId: 'ios-sim:9A2E', name: 'iPad Pro (iOS 26.4)' }

function api(initial: Partial<BotAccessView>, offered: BotAccessDevice[] = []) {
  let view = accessFixture(initial)
  return {
    access: vi.fn(async () => view),
    setAccess: vi.fn(async (_botId: string, change: BotAccessChange) => {
      view = changedAccess(view, change, offered)
      return view
    }),
    accessDevices: vi.fn(async () => offered),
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

  it('lists the apps the bot was always allowed, and takes one back', async () => {
    const bot = botFixture()
    const bots = api({ computerApps: [{ bundleId: 'com.apple.Notes', app: 'Notes' }, { bundleId: 'com.figma.Desktop', app: 'Figma' }] })
    const { findByRole, queryByRole, getByRole } = render(<BotAccessPanel bot={bot} api={bots} />)
    fireEvent.click(await findByRole('button', { name: 'Remove Notes' }))
    await waitFor(() => expect(queryByRole('button', { name: 'Remove Notes' })).toBeNull())
    expect(bots.setAccess).toHaveBeenLastCalledWith(bot.id, { kind: 'computer-app', bundleId: 'com.apple.Notes', allowed: false })
    expect(getByRole('button', { name: 'Remove Figma' })).toBeTruthy()
  })

  it('gives the bot a device from the ones on this machine, and takes it back', async () => {
    const bot = botFixture()
    const bots = api({ devices: [phone] }, [phone, tablet])
    const { findByRole, getByRole, queryByRole } = render(<BotAccessPanel bot={bot} api={bots} />)
    await findByRole('button', { name: `Remove ${phone.name}` })
    // The machine's devices are read only once the user asks for them.
    expect(bots.accessDevices).not.toHaveBeenCalled()
    fireEvent.click(getByRole('button', { name: 'Add Device' }))
    // The one it already has is not offered again.
    fireEvent.click(await findByRole('button', { name: tablet.name }))
    await findByRole('button', { name: `Remove ${tablet.name}` })
    expect(queryByRole('button', { name: phone.name })).toBeNull()
    expect(bots.setAccess).toHaveBeenLastCalledWith(bot.id, { kind: 'device', deviceId: tablet.deviceId, allowed: true })

    fireEvent.click(getByRole('button', { name: `Remove ${phone.name}` }))
    await waitFor(() => expect(queryByRole('button', { name: `Remove ${phone.name}` })).toBeNull())
    expect(bots.setAccess).toHaveBeenLastCalledWith(bot.id, { kind: 'device', deviceId: phone.deviceId, allowed: false })
  })

  it('says there is no device to add when this machine has none', async () => {
    const { findByRole, findByText } = render(<BotAccessPanel bot={botFixture()} api={api({})} />)
    fireEvent.click(await findByRole('button', { name: 'Add Device' }))
    expect(await findByText('No other device is available on this machine right now.')).toBeTruthy()
  })

  it('tells a bot that runs elsewhere apart: no app on this computer, only the devices added here', async () => {
    const boxed = sandboxBotFixture({ state: 'stopped', backend: 'docker' })
    const { findByRole } = render(<BotAccessPanel bot={boxed} api={api({ userChromeAvailable: false, computerAvailable: false, deviceAsks: false, devices: [phone] })} />)
    await findByRole('button', { name: `Remove ${phone.name}` })
    expect(document.querySelector('[data-bot-access-apps]')?.textContent).toContain('Only a bot that runs on this machine can operate apps on it.')
    expect(document.querySelector('[data-bot-access-devices]')?.textContent).toContain('it uses only the devices you add')
  })

  it('offers a bot that runs elsewhere, and no other, the session records and the generation, each off until allowed', async () => {
    const boxed = sandboxBotFixture({ state: 'stopped', backend: 'docker' })
    const bots = api({ userChromeAvailable: false, computerAvailable: false, deviceAsks: false, runsElsewhere: true })
    const { findByRole, getByRole, unmount } = render(<BotAccessPanel bot={boxed} api={bots} />)
    const records = await findByRole('switch', { name: 'My Session Records' })
    expect(records.getAttribute('aria-checked')).toBe('false')
    expect(getByRole('switch', { name: 'Speech and Image Generation' }).getAttribute('aria-checked')).toBe('false')

    fireEvent.click(records)
    await waitFor(() => expect(getByRole('switch', { name: 'My Session Records' }).getAttribute('aria-checked')).toBe('true'))
    expect(bots.setAccess).toHaveBeenLastCalledWith(boxed.id, { kind: 'session-records', allowed: true })
    fireEvent.click(getByRole('switch', { name: 'Speech and Image Generation' }))
    await waitFor(() => expect(getByRole('switch', { name: 'Speech and Image Generation' }).getAttribute('aria-checked')).toBe('true'))
    expect(bots.setAccess).toHaveBeenLastCalledWith(boxed.id, { kind: 'media-generation', allowed: true })
    fireEvent.click(getByRole('switch', { name: 'Speech and Image Generation' }))
    await waitFor(() => expect(getByRole('switch', { name: 'Speech and Image Generation' }).getAttribute('aria-checked')).toBe('false'))
    unmount()

    // A bot on this machine works where the user's sessions do: neither applies.
    const here = render(<BotAccessPanel bot={botFixture()} api={api({})} />)
    await here.findByRole('switch', { name: 'My Chrome' })
    expect(here.queryByRole('switch', { name: 'My Session Records' })).toBeNull()
    expect(here.queryByRole('switch', { name: 'Speech and Image Generation' })).toBeNull()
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
