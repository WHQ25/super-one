import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { botApiFixture as api } from '../../bots/bot-api-fixture'
import { BotsPage } from './BotsPage'
import { MAIN_BOT_FIXTURE } from '../../sidebar/bot-fixtures'

const USER_MD = '- Prefer concise replies.\n- Always run affected tests before committing.\n'

const meta = {
  title: 'Settings/BotsPage',
  component: BotsPage,
  args: { onOpenNotifications: fn() },
  render: (args) => <div className="h-[640px] bg-background"><BotsPage {...args} /></div>,
} satisfies Meta<typeof BotsPage>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: { api: api([MAIN_BOT_FIXTURE], { user: USER_MD }) },
}

export const EditAndSave: Story = {
  args: { api: api([MAIN_BOT_FIXTURE], { user: USER_MD }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const editor = await canvas.findByRole('textbox')
    const save = canvas.getByRole('button', { name: 'Save' })
    await expect(save).toBeDisabled()
    await userEvent.type(editor, '- Use bun instead of npm.\n')
    await expect(save).toBeEnabled()
    await userEvent.click(save)
    await expect(save).toBeDisabled()
  },
}

export const Empty: Story = {
  args: { api: api([]) },
}

const DELETED = [
  { id: 'bot-docs', name: 'Docs Keeper', description: 'Keeps the docs in step with the code.', avatar: { emoji: '📚' }, computer: 'host' as const, deletedAt: '2026-11-28T09:30:00.000Z', restorable: true },
  { id: 'bot-box', name: 'Release notes and changelog curator for the mobile and desktop apps', description: 'Runs in a sandbox.', computer: 'sandbox' as const, deletedAt: '2026-11-20T18:00:00.000Z', restorable: true },
  { id: 'bot-gone', name: 'Nightly', description: 'Its folder was removed by hand.', computer: 'host' as const, deletedAt: '2026-10-02T08:00:00.000Z', restorable: false },
]

/** Deleted bots keep their home: each can be restored, or deleted for good. One without a folder can only be deleted. */
export const DeletedBots: Story = {
  args: { api: api([MAIN_BOT_FIXTURE], { user: USER_MD, deleted: DELETED }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText('Docs Keeper')).toBeVisible()
    const gone = canvasElement.querySelector('[data-deleted-bot="bot-gone"]') as HTMLElement
    await expect(within(gone).getByRole('button', { name: 'Restore' })).toBeDisabled()
    await expect(within(gone).getByText(/cannot be restored/)).toBeVisible()
  },
}

export const RestoreDeletedBot: Story = {
  args: { api: api([MAIN_BOT_FIXTURE], { user: USER_MD, deleted: DELETED }) },
  play: async ({ canvasElement }) => {
    const row = await within(canvasElement).findByText('Docs Keeper')
    const docs = row.closest('[data-deleted-bot]') as HTMLElement
    await userEvent.click(within(docs).getByRole('button', { name: 'Restore' }))
    await expect(canvasElement.querySelector('[data-deleted-bot="bot-docs"]')).toBeNull()
  },
}

export const PurgeDeletedBot: Story = {
  args: { api: api([MAIN_BOT_FIXTURE], { user: USER_MD, deleted: DELETED.slice(0, 1) }) },
  play: async ({ canvasElement }) => {
    const row = await within(canvasElement).findByText('Docs Keeper')
    await userEvent.click(within(row.closest('[data-deleted-bot]') as HTMLElement).getByRole('button', { name: 'Delete Permanently' }))
    const dialog = within(document.body).getByRole('dialog')
    await expect(within(dialog).getByText(/cannot be undone/)).toBeVisible()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete Permanently' }))
    // The last one gone: the section leaves the page.
    await expect(canvasElement.querySelector('[data-deleted-bots]')).toBeNull()
  },
}

export const DeletedBotsLoadFailed: Story = {
  args: { api: api([MAIN_BOT_FIXTURE], { user: USER_MD, deletedError: 'database is locked' }) },
}

export const DeletedBotsNarrow: Story = {
  args: { api: api([MAIN_BOT_FIXTURE], { user: USER_MD, deleted: DELETED }) },
  render: (args) => <div className="h-[640px] w-[420px] bg-background"><BotsPage {...args} /></div>,
}
