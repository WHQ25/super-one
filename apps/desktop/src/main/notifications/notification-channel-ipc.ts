/**
 * The settings page's channel controls (docs/features/bots.md §Reaching the
 * user): set up the webhook and Twilio, see which phones registered for
 * pushes, and send a test on one channel. Secrets go in and never come back.
 */

import type { IpcMain } from 'electron'
import {
  NOTIFICATION_CHANNEL_IPC,
  notificationChannelsView,
  type NotificationChannelsView,
  type TwilioChannelConfig,
  type WebhookChannelConfig,
} from '@superone/shared/notification-channels'
import type { NotificationIntent } from '@superone/shared/notifications'
import type { NotificationChannelStore } from './notification-channel-store'

const TESTABLE = new Set(['phone', 'webhook', 'sms', 'call'])

export interface NotificationChannelIpcDeps {
  store: NotificationChannelStore
  phones(): Array<{ id: string; name: string }>
  test(channelId: string, intent: NotificationIntent): Promise<void>
  /** Localized title and body of the test notification. */
  testText(): { title: string; body: string }
}

export function registerNotificationChannelIpc(ipc: Pick<IpcMain, 'handle'>, deps: NotificationChannelIpcDeps): void {
  const view = (): NotificationChannelsView => notificationChannelsView(deps.store.read(), deps.phones())
  ipc.handle(NOTIFICATION_CHANNEL_IPC.view, () => view())
  ipc.handle(NOTIFICATION_CHANNEL_IPC.setWebhook, (_event, config: WebhookChannelConfig | null) => {
    deps.store.setWebhook(config ?? null)
    return view()
  })
  ipc.handle(NOTIFICATION_CHANNEL_IPC.setTwilio, (_event, config: TwilioChannelConfig | null) => {
    deps.store.setTwilio(config ?? null)
    return view()
  })
  ipc.handle(NOTIFICATION_CHANNEL_IPC.test, async (_event, channel: string) => {
    if (typeof channel !== 'string' || !TESTABLE.has(channel)) throw new Error('Unknown notification channel.')
    const now = Date.now()
    await deps.test(channel, { id: `test:${channel}:${now}`, kind: 'agent', sessionId: '', ...deps.testText(), createdAt: now, urgent: true })
  })
}
