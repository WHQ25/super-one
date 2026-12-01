import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import type { BotAccessView } from '@superone/shared/bot-management'
import { BotAccessPanel } from './BotAccessPanel'
import { botApiFixture } from './bot-api-fixture'
import { botFixture, sandboxBotFixture } from '../sidebar/bot-fixtures'

const meta = {
  title: 'Settings/Bots/BotAccessPanel',
  component: BotAccessPanel,
  render: (args) => <div className="@container max-w-2xl rounded-lg border border-border/60 bg-muted/25"><BotAccessPanel {...args} /></div>,
} satisfies Meta<typeof BotAccessPanel>

export default meta
type Story = StoryObj<typeof meta>

const bot = botFixture()
const boxed = sandboxBotFixture({ state: 'stopped', backend: 'docker' })
const profiles = [{ id: 'default', name: 'Default' }, { id: 'a1b2c3d4', name: 'Work' }, { id: 'e5f6a7b8', name: 'A profile with a rather long name for the bank and tax sites' }]
const nothing: BotAccessView = { browserProfiles: profiles, userChrome: false, userChromeAvailable: true }

/** A new bot: a profile of its own and no way into the user's Chrome. Allowing Chrome is one switch. */
export const NothingGranted: Story = {
  args: { bot, api: botApiFixture([bot], { access: nothing }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const chrome = await canvas.findByRole('switch', { name: 'My Chrome' })
    await expect(chrome).not.toBeChecked()
    await userEvent.click(chrome)
    await expect(await canvas.findByRole('switch', { name: 'My Chrome' })).toBeChecked()
  },
}

export const GivenTheUsersProfileAndChrome: Story = {
  args: { bot, api: botApiFixture([bot], { access: { ...nothing, browserProfileId: 'a1b2c3d4', userChrome: true } }) },
}

/** A bot in a sandbox that was given one of the user's profiles: the panel warns, and Chrome cannot be allowed. */
export const SandboxBotWithTheUsersProfile: Story = {
  args: { bot: boxed, api: botApiFixture([boxed], { access: { ...nothing, browserProfileId: 'e5f6a7b8', userChromeAvailable: false } }) },
}

/** Several profiles switched off: only the default one can be given. */
export const OneProfileOnly: Story = {
  args: { bot, api: botApiFixture([bot], { access: { browserProfiles: [{ id: 'default', name: 'Default' }], userChrome: false, userChromeAvailable: true } }) },
}

export const Loading: Story = {
  args: { bot, api: { ...botApiFixture([bot]), access: () => new Promise(() => {}) } },
}

export const LoadFailed: Story = {
  args: { bot, api: botApiFixture([bot], { accessError: 'ipc closed' }) },
}

export const Narrow: Story = {
  args: { bot: boxed, api: botApiFixture([boxed], { access: { ...nothing, browserProfileId: 'e5f6a7b8', userChromeAvailable: false } }) },
  parameters: { viewport: { defaultViewport: 'mobile1' } },
}
