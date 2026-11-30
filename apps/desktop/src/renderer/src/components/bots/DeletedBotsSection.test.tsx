/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeletedBotSummary } from '@superone/shared/bot'
import { MAIN_BOT_FIXTURE, botFixture } from '../sidebar/bot-fixtures'
import { botApiFixture } from './bot-api-fixture'
import { DeletedBotsSection } from './DeletedBotsSection'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: { name?: string }) => (options?.name ? `${key}:${options.name}` : key), i18n: { language: 'en' } }),
}))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const deleted = (overrides: Partial<DeletedBotSummary> = {}): DeletedBotSummary => ({
  id: 'bot-docs', name: 'Docs Keeper', description: 'Keeps docs.', computer: 'host', deletedAt: '2026-11-28T09:30:00.000Z', restorable: true, ...overrides,
})
const row = (id: string) => document.querySelector(`[data-deleted-bot="${id}"]`) as HTMLElement

describe('DeletedBotsSection', () => {
  it('shows nothing while no bot is deleted, and lists a bot as soon as one is', async () => {
    const api = botApiFixture([MAIN_BOT_FIXTURE, botFixture({ id: 'bot-ci', name: 'CI Watcher' })])
    const { container } = render(<DeletedBotsSection api={api} />)
    await waitFor(() => expect(container.querySelector('[data-deleted-bots]')).toBeNull())
    await api.delete('bot-ci')
    expect(await screen.findByText('CI Watcher')).toBeTruthy()
  })

  it('restores a deleted bot back into the list', async () => {
    const api = botApiFixture([MAIN_BOT_FIXTURE], { deleted: [deleted()] })
    render(<DeletedBotsSection api={api} />)
    await screen.findByText('Docs Keeper')
    fireEvent.click(within(row('bot-docs')).getByRole('button', { name: 'settings.bots.deleted.restore' }))
    await waitFor(() => expect(row('bot-docs')).toBeNull())
    expect((await api.list()).map((bot) => bot.id)).toContain('bot-docs')
    expect(toast.success).toHaveBeenCalledWith('settings.bots.deleted.restored:Docs Keeper')
  })

  it('deletes for good only after the user confirms', async () => {
    const api = botApiFixture([MAIN_BOT_FIXTURE], { deleted: [deleted(), deleted({ id: 'bot-qa', name: 'QA' })] })
    const purge = vi.spyOn(api, 'purge')
    render(<DeletedBotsSection api={api} />)
    await screen.findByText('Docs Keeper')
    fireEvent.click(within(row('bot-docs')).getByRole('button', { name: 'settings.bots.deleted.purge' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('settings.bots.deleted.purgeDescription')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }))
    expect(purge).not.toHaveBeenCalled()

    fireEvent.click(within(row('bot-docs')).getByRole('button', { name: 'settings.bots.deleted.purge' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'settings.bots.deleted.purge' }))
    await waitFor(() => expect(row('bot-docs')).toBeNull())
    expect(purge).toHaveBeenCalledWith('bot-docs')
    expect(row('bot-qa')).not.toBeNull()
    expect((await api.list()).map((bot) => bot.id)).not.toContain('bot-docs')
  })

  it('says what stays on a paired machine when a bot that ran there is deleted for good', async () => {
    render(<DeletedBotsSection api={botApiFixture([MAIN_BOT_FIXTURE], { deleted: [deleted(), deleted({ id: 'bot-node', name: 'Builder', computer: 'remote' })] })} />)
    await screen.findByText('Builder')
    fireEvent.click(within(row('bot-docs')).getByRole('button', { name: 'settings.bots.deleted.purge' }))
    expect(within(screen.getByRole('dialog')).queryByText(/purgeElsewhere/)).toBeNull()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'common.cancel' }))
    fireEvent.click(within(row('bot-node')).getByRole('button', { name: 'settings.bots.deleted.purge' }))
    expect(within(screen.getByRole('dialog')).getByText(/settings.bots.deleted.purgeElsewhere/)).toBeTruthy()
  })

  it('offers only deletion for a bot whose home folder is gone', async () => {
    render(<DeletedBotsSection api={botApiFixture([MAIN_BOT_FIXTURE], { deleted: [deleted({ restorable: false })] })} />)
    await screen.findByText('Docs Keeper')
    expect((within(row('bot-docs')).getByRole('button', { name: 'settings.bots.deleted.restore' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(row('bot-docs')).getByText(/settings.bots.deleted.homeMissing/)).toBeTruthy()
    expect((within(row('bot-docs')).getByRole('button', { name: 'settings.bots.deleted.purge' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('says why a restore failed and keeps the bot listed', async () => {
    const api = botApiFixture([MAIN_BOT_FIXTURE], { deleted: [deleted()] })
    const list = vi.spyOn(api, 'deleted')
    vi.spyOn(api, 'restore').mockRejectedValue(new Error('Docs Keeper cannot be restored: its home folder is gone.'))
    render(<DeletedBotsSection api={api} />)
    await screen.findByText('Docs Keeper')
    fireEvent.click(within(row('bot-docs')).getByRole('button', { name: 'settings.bots.deleted.restore' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Docs Keeper cannot be restored: its home folder is gone.'))
    expect(row('bot-docs')).not.toBeNull()
    // The list is read again, so a bot that stopped being restorable shows as such.
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  })

  it('shows a load failure with a retry', async () => {
    const api = botApiFixture([MAIN_BOT_FIXTURE], { deleted: [deleted()] })
    const list = vi.spyOn(api, 'deleted').mockRejectedValueOnce(new Error('database is locked'))
    render(<DeletedBotsSection api={api} />)
    expect(await screen.findByText(/database is locked/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }))
    expect(await screen.findByText('Docs Keeper')).toBeTruthy()
    expect(list).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/database is locked/)).toBeNull()
  })
})
