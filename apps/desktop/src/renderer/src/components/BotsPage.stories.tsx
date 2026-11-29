import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { botApiFixture as api } from './bots/bot-api-fixture'
import { BotsPage } from './BotsPage'
import { MAIN_BOT_FIXTURE } from './sidebar/bot-fixtures'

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
