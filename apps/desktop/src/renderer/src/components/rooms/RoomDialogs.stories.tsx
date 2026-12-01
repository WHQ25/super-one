import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { RoomEditorDialog } from './RoomDialogs'
import { botApiFixture } from '../bots/bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'

const BOTS = [
  botFixture({ id: 'bot-ops', name: 'Ops' }),
  botFixture({ id: 'bot-qa', name: 'QA' }),
  botFixture({ id: 'bot-docs', name: 'Docs Keeper' }),
]

const meta = {
  title: 'Bots/RoomEditorDialog',
  component: RoomEditorDialog,
  args: { api: botApiFixture(BOTS), bots: BOTS, onClose: () => {} },
} satisfies Meta<typeof RoomEditorDialog>

export default meta
type Story = StoryObj<typeof meta>

/** A group needs two bots: with one picked it cannot be saved yet. */
export const NewGroup: Story = {
  args: { draft: { name: 'Release', botIds: ['bot-ops'] } },
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body)
    const save = await dialog.findByRole('button', { name: 'Save' })
    await expect(save).toBeDisabled()
    await userEvent.click(dialog.getByRole('checkbox', { name: /QA/ }))
    await expect(save).toBeEnabled()
  },
}

export const EditGroup: Story = {
  args: { draft: { id: 'room-release', name: 'Release', botIds: ['bot-ops', 'bot-qa'] } },
}

/** The user caps how many times bots reply between two of the user's messages; empty is no limit. */
export const TurnLimit: Story = {
  args: { draft: { id: 'room-release', name: 'Release', botIds: ['bot-ops', 'bot-qa'], turnLimit: 6 } },
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body)
    const save = await dialog.findByRole('button', { name: 'Save' })
    const limit = dialog.getByRole('spinbutton')
    await userEvent.clear(limit)
    await userEvent.type(limit, '0')
    await expect(save).toBeDisabled()
    await userEvent.clear(limit)
    await expect(save).toBeEnabled()
  },
}

/** With a single bot there is nobody to group it with. */
export const TooFewBots: Story = {
  args: { draft: { name: 'Release', botIds: [] }, bots: BOTS.slice(0, 1), api: botApiFixture(BOTS.slice(0, 1)) },
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body)
    await expect(await dialog.findByText(/Create another bot first/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
  },
}
