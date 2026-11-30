import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { BotRow } from './BotRow'
import { botFixture, MAIN_BOT_FIXTURE, sandboxBotFixture } from './bot-fixtures'

const meta = {
  title: 'Sidebar/BotRow',
  component: BotRow,
  args: { bot: botFixture(), isActive: false, onOpen: fn() },
  render: (args) => (
    <div className="w-72 bg-sidebar p-2 text-sidebar-foreground">
      <BotRow {...args} />
    </div>
  ),
} satisfies Meta<typeof BotRow>

export default meta
type Story = StoryObj<typeof meta>

export const Idle: Story = {
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: /CI Watcher/ }))
    await expect(args.onOpen).toHaveBeenCalledWith(args.bot)
  },
}
export const Working: Story = { args: { bot: botFixture({ state: 'working' }) } }
export const WaitingForYou: Story = { args: { bot: botFixture({ state: 'waiting', unread: 1 }) } }
export const UnreadOne: Story = {
  args: {
    bot: botFixture({
      unread: 1,
      lastReplyPreview: 'Hi! I am CI Watcher. I checked main and all 4 workflows are green.',
    }),
  },
}
export const UnreadTwelve: Story = { args: { bot: botFixture({ unread: 12 }) } }
export const UnreadOverflow: Story = {
  args: { bot: botFixture({ unread: 150 }) },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('99+')).toBeVisible()
  },
}
export const Paused: Story = { args: { bot: botFixture({ state: 'paused' }) } }
/** Its harness is switched off in Settings → Harnesses: dimmed, with the reason on the icon. */
export const HarnessDisabled: Story = {
  args: { bot: botFixture({ harnessDisabled: true }) },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByTestId('bot-harness-disabled')).toHaveAccessibleName('Harness Disabled')
  },
}
/** Opening a bot on a node or in a sandbox can take a while; the row says so. */
export const Opening: Story = {
  args: { bot: botFixture(), opening: true },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('button')).toHaveAttribute('aria-busy', 'true')
  },
}
export const SandboxStarting: Story = {
  args: { bot: sandboxBotFixture({ state: 'starting', backend: 'docker' }) },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByLabelText('Starting its sandbox')).toBeVisible()
  },
}
export const SandboxError: Story = {
  args: { bot: sandboxBotFixture({ state: 'error', backend: 'docker', error: 'docker run failed (exit 125): port is already allocated' }) },
}
export const SandboxBackendMissing: Story = { args: { bot: sandboxBotFixture({ state: 'backend-missing' }) } }
export const MainBot: Story = { args: { bot: MAIN_BOT_FIXTURE, isActive: true } }
export const Opening: Story = { args: { opening: true } }
export const LongName: Story = {
  args: { bot: botFixture({ name: 'Release notes and changelog curator for the mobile and desktop apps', unread: 3, state: 'working' }) },
}
export const Narrow: Story = {
  args: { bot: botFixture({ name: 'Nightly dependency upgrader', unread: 7, state: 'waiting' }) },
  render: (args) => (
    <div className="w-44 bg-sidebar p-1 text-sidebar-foreground">
      <BotRow {...args} />
    </div>
  ),
}
