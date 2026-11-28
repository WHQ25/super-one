import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import type { BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { BotsPage } from './BotsPage'
import { botFixture, MAIN_BOT_FIXTURE } from './sidebar/bot-fixtures'

/** An in-memory `window.app.bots`: no IPC, no files. */
function api(initial: BotSummary[]): BotManagementAPI {
  let bots = [...initial]
  const listeners = new Set<() => void>()
  const changed = () => listeners.forEach((listener) => listener())
  return {
    list: async () => bots,
    openHome: async (botId) => ({ botId, sessionId: `home-${botId}`, projectPath: `/bots/${botId}` }),
    rotateHome: async (botId) => ({ botId, sessionId: `home-${botId}-2`, projectPath: `/bots/${botId}` }),
    update: async ({ id, spec }) => {
      bots = bots.map((bot) => bot.id === id ? { ...bot, name: spec.name, description: spec.description, avatar: spec.avatar, spec } : bot)
      changed()
      return bots.find((bot) => bot.id === id)!
    },
    delete: async (botId) => { bots = bots.filter((bot) => bot.id !== botId); changed() },
    setPaused: async (botId, paused) => { bots = bots.map((bot) => bot.id === botId ? { ...bot, state: paused ? 'paused' : 'idle' } : bot); changed() },
    setReviewEnabled: async (botId, enabled) => { bots = bots.map((bot) => bot.id === botId ? { ...bot, reviewEnabled: enabled } : bot); changed() },
    onChanged: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
  }
}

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
