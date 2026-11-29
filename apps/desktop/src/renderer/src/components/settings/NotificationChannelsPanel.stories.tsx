import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { DEFAULT_NOTIFICATION_SETTINGS, type NotificationSettings } from '@superone/shared/notifications'
import { NotificationChannelsPanel } from './NotificationChannelsPanel'
import { notificationChannelsFixture, TWILIO_FIXTURE } from './notification-channels-fixture'

function Harness({ api, initial = DEFAULT_NOTIFICATION_SETTINGS, width = 'max-w-xl' }: { api: Parameters<typeof NotificationChannelsPanel>[0]['api']; initial?: NotificationSettings; width?: string }) {
  const [settings, setSettings] = useState(initial)
  return (
    <div className={`${width} bg-background p-3`}>
      <NotificationChannelsPanel api={api} settings={settings} onToggle={(channel, next) => setSettings((current) => ({ ...current, channels: { ...current.channels, [channel]: next } }))} />
    </div>
  )
}

const meta = {
  title: 'Settings/Notifications/NotificationChannelsPanel',
  component: Harness,
} satisfies Meta<typeof Harness>

export default meta
type Story = StoryObj<typeof meta>

/** Nothing set up: only the desktop banner can deliver; tests are disabled. */
export const Empty: Story = {
  args: { api: notificationChannelsFixture() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole('button', { name: 'Send a test on Chat webhook' })).toBeDisabled()
  },
}

export const Configured: Story = {
  args: {
    api: notificationChannelsFixture({
      config: { webhook: { format: 'slack', url: 'https://hooks.slack.com/services/T/B/x' }, twilio: TWILIO_FIXTURE },
      phones: [{ id: 'p1', name: 'Work iPhone' }],
    }),
    initial: { ...DEFAULT_NOTIFICATION_SETTINGS, channels: { call: true } },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'Send a test on Phone push' }))
  },
}

/** The webhook form: pick a format, paste the URL, save. */
export const SetUpWebhook: Story = {
  args: { api: notificationChannelsFixture() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const setUp = await canvas.findAllByRole('button', { name: 'Set Up' })
    await userEvent.click(setUp[0]!)
    await userEvent.click(canvas.getByRole('radio', { name: 'Feishu' }))
    await userEvent.type(canvas.getByLabelText('Incoming webhook URL'), 'https://open.feishu.cn/open-apis/bot/v2/hook/x')
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }))
    await expect(await canvas.findByText(/Feishu · open\.feishu\.cn/)).toBeVisible()
  },
}

export const WebhookRejected: Story = {
  args: { api: notificationChannelsFixture() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click((await canvas.findAllByRole('button', { name: 'Set Up' }))[0]!)
    await userEvent.type(canvas.getByLabelText('Incoming webhook URL'), 'http://example.com/hook')
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }))
    await expect(await canvas.findByRole('alert')).toHaveTextContent('https://')
  },
}

/** A test send that the service refused shows its error under the channel. */
export const TestFailed: Story = {
  args: { api: notificationChannelsFixture({ config: { twilio: TWILIO_FIXTURE }, testError: 'Twilio answered 401: Authenticate' }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'Send a test on Text message' }))
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Twilio answered 401')
  },
}

/** Channels switched off by the user; the call is off by default anyway. */
export const SwitchedOff: Story = {
  args: {
    api: notificationChannelsFixture({ config: { twilio: TWILIO_FIXTURE }, phones: [{ id: 'p1', name: 'Pixel' }] }),
    initial: { ...DEFAULT_NOTIFICATION_SETTINGS, channels: { phone: false, sms: false } },
  },
}

export const LoadError: Story = {
  args: { api: notificationChannelsFixture({ loadError: 'Secure storage is unavailable.' }) },
}

export const Narrow: Story = {
  args: { ...Configured.args, width: 'w-72' },
}
