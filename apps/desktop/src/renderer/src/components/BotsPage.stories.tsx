import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { botApiFixture as api } from './bots/bot-api-fixture'
import { BotsPage } from './BotsPage'
import { botFixture, MAIN_BOT_FIXTURE } from './sidebar/bot-fixtures'

const meta = {
  title: 'Settings/BotsPage',
  component: BotsPage,
  args: { onOpenHome: fn() },
  render: (args) => <div className="h-[640px] bg-background"><BotsPage {...args} /></div>,
} satisfies Meta<typeof BotsPage>

export default meta
type Story = StoryObj<typeof meta>

export const MainBotOnly: Story = { args: { api: api([MAIN_BOT_FIXTURE]) } }

export const Several: Story = {
  args: {
    api: api([
      MAIN_BOT_FIXTURE,
      botFixture({ unread: 4, state: 'working' }),
      botFixture({ id: 'bot-docs', name: 'Docs Keeper', avatar: { emoji: '📚' }, state: 'paused', reviewEnabled: false }),
    ]),
  },
}

export const DeleteConfirm: Story = {
  args: { api: api([MAIN_BOT_FIXTURE, botFixture()]) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByText('CI Watcher'))
    await userEvent.click(canvas.getByRole('button', { name: 'Delete' }))
    const body = within(canvasElement.ownerDocument.body)
    await expect(await body.findByText('Delete CI Watcher?')).toBeVisible()
  },
}

export const Empty: Story = { args: { api: api([]) } }
