import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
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
const nothing = { browserProfiles: profiles }
const away = { userChromeAvailable: false, computerAvailable: false, deviceAsks: false, runsElsewhere: true }
const apps = [{ bundleId: 'com.apple.Notes', app: 'Notes' }, { bundleId: 'com.figma.Desktop', app: 'Figma' }, { bundleId: 'com.example.a-rather-long-application-name', app: 'An app with a rather long name that has to be cut' }]
const devices = [
  { deviceId: 'ios-sim:4F1C', name: 'iPhone 17 Pro (iOS 26.4)' },
  { deviceId: 'ios-sim:9A2E', name: 'iPad Pro 13-inch (M5) (iOS 26.4)' },
  { deviceId: 'android:emulator-5554', name: 'Pixel 9 (Android 16)' },
]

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
  args: { bot: boxed, api: botApiFixture([boxed], { access: { ...nothing, ...away, browserProfileId: 'e5f6a7b8' } }) },
}

/**
 * A bot on another computer or in a sandbox has two more switches, both off
 * until the user turns them on: reading the user's other machines' sessions,
 * and using this desktop's speech and image generation.
 */
export const BotElsewhereGrants: Story = {
  args: { bot: boxed, api: botApiFixture([boxed], { access: { ...nothing, ...away } }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const records = await canvas.findByRole('switch', { name: 'My Session Records' })
    await expect(records).not.toBeChecked()
    await expect(canvas.getByRole('switch', { name: 'Speech and Image Generation' })).not.toBeChecked()
    await userEvent.click(records)
    await expect(await canvas.findByRole('switch', { name: 'My Session Records' })).toBeChecked()
  },
}

/** Both given: the bot reads the user's other machines and generates with the user's providers. */
export const BotElsewhereGivenBoth: Story = {
  args: { bot: boxed, api: botApiFixture([boxed], { access: { ...nothing, ...away, sessionRecords: true, mediaGeneration: true, devices: devices.slice(0, 1) } }) },
}

/** Apps the user always allowed for this bot from its chat, and devices it was given. Each is taken back with its button. */
export const AppsAndDevicesGiven: Story = {
  args: { bot, api: botApiFixture([bot], { access: { ...nothing, computerApps: apps, devices: devices.slice(0, 2) }, devices }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'Remove Figma' }))
    await expect(canvas.queryByRole('button', { name: 'Remove Figma' })).toBeNull()
  },
}

/** Adding a device: the machine's devices are listed when asked for, without the ones the bot already has. */
export const AddingADevice: Story = {
  args: { bot, api: botApiFixture([bot], { access: { ...nothing, devices: devices.slice(0, 1) }, devices }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'Add Device' }))
    await userEvent.click(await canvas.findByRole('button', { name: 'Pixel 9 (Android 16)' }))
    await expect(await canvas.findByRole('button', { name: 'Remove Pixel 9 (Android 16)' })).toBeVisible()
  },
}

/** No simulator, emulator or phone on this machine right now. */
export const NoDeviceToAdd: Story = {
  args: { bot, api: botApiFixture([bot], { access: nothing, devices: [] }) },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Add Device' }))
  },
}

/** A bot in a sandbox: no app on this computer, and only the devices the user adds here. */
export const SandboxBotWithADevice: Story = {
  args: { bot: boxed, api: botApiFixture([boxed], { access: { ...nothing, ...away, devices: devices.slice(2) }, devices }) },
}

/** Several profiles switched off: only the default one can be given. */
export const OneProfileOnly: Story = {
  args: { bot, api: botApiFixture([bot], { access: { browserProfiles: [{ id: 'default', name: 'Default' }] } }) },
}

export const Loading: Story = {
  args: { bot, api: { ...botApiFixture([bot]), access: () => new Promise(() => {}) } },
}

export const LoadFailed: Story = {
  args: { bot, api: botApiFixture([bot], { accessError: 'ipc closed' }) },
}

export const Narrow: Story = {
  args: { bot, api: botApiFixture([bot], { access: { ...nothing, browserProfileId: 'e5f6a7b8', computerApps: apps, devices }, devices }) },
  parameters: { viewport: { defaultViewport: 'mobile1' } },
}
