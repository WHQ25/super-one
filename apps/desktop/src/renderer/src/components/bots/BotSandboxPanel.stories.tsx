import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import type { BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { BotSandboxPanel } from './BotSandboxPanel'
import { botApiFixture } from './bot-api-fixture'
import { sandboxBotFixture } from '../sidebar/bot-fixtures'

/** The panel re-reads the bot from the fixture after start / stop, as the Bots page does on `bots:changed`. */
function Live({ bot, api, openUrl }: { bot: BotSummary; api: BotManagementAPI; openUrl?: (url: string) => void }) {
  const [current, setCurrent] = useState(bot)
  useEffect(() => api.onChanged(() => { void api.list().then((bots) => setCurrent(bots.find((item) => item.id === bot.id) ?? bot)) }), [api, bot])
  return <BotSandboxPanel bot={current} api={api} openUrl={openUrl} />
}

const meta = {
  title: 'Settings/Bots/BotSandboxPanel',
  component: BotSandboxPanel,
  render: (args) => <div className="max-w-2xl bg-background"><Live {...args} /></div>,
} satisfies Meta<typeof BotSandboxPanel>

export default meta
type Story = StoryObj<typeof meta>

const stopped = sandboxBotFixture({ state: 'stopped', backend: 'docker' })

export const Stopped: Story = {
  args: { bot: stopped, api: botApiFixture([stopped]) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /Start/ }))
    await expect(await canvas.findByText('Running')).toBeVisible()
  },
}

const starting = sandboxBotFixture({ state: 'starting', backend: 'sbx' })
export const Starting: Story = { args: { bot: starting, api: botApiFixture([starting]) } }

const running = sandboxBotFixture({ state: 'running', backend: 'docker', port: 49_213, environmentId: 'env-sandbox' })
export const Running: Story = {
  args: { bot: running, api: botApiFixture([running]) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /Stop/ }))
    await expect(await canvas.findByText('Stopped')).toBeVisible()
  },
}

const withDisplay = sandboxBotFixture({ state: 'running', backend: 'podman', port: 49_213, guiUrl: 'http://127.0.0.1:49214/vnc.html?autoconnect=1&resize=scale' }, true)
export const RunningWithDisplay: Story = {
  args: { bot: withDisplay, api: botApiFixture([withDisplay]), openUrl: fn() },
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: /Open Display/ }))
    await expect(args.openUrl).toHaveBeenCalledWith(withDisplay.sandbox!.guiUrl)
  },
}

const failed = sandboxBotFixture({ state: 'error', backend: 'docker', error: 'docker run failed (exit 125): Bind for 127.0.0.1:49213 failed: port is already allocated' })
export const Failed: Story = { args: { bot: failed, api: botApiFixture([failed]) } }

/** Starting fails again: the page shows the new error and a toast. */
export const StartFails: Story = {
  args: { bot: stopped, api: botApiFixture([stopped], { sandboxError: 'The sandbox\'s node did not answer at http://127.0.0.1:49213 (fetch failed).' }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /Start/ }))
    await expect(await canvas.findByText(/did not answer/)).toBeVisible()
  },
}

const missing = sandboxBotFixture({ state: 'backend-missing' })
export const BackendMissing: Story = {
  args: { bot: missing, api: botApiFixture([missing]) },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('button', { name: /Start/ })).toBeDisabled()
  },
}

export const Narrow: Story = {
  args: { bot: withDisplay, api: botApiFixture([withDisplay]), openUrl: fn() },
  render: (args) => <div className="w-72 bg-background"><Live {...args} /></div>,
}
