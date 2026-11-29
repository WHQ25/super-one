import {
  notificationChannelsView,
  parseTwilioConfig,
  parseWebhookConfig,
  type NotificationChannelsAPI,
  type NotificationChannelsConfig,
  type NotificationChannelsView,
} from '@superone/shared/notification-channels'

export interface NotificationChannelsFixture {
  config?: NotificationChannelsConfig
  phones?: NotificationChannelsView['phones']
  /** `test` rejects with this message. */
  testError?: string
  /** `view` rejects with this message. */
  loadError?: string
}

/** An in-memory `window.app.notificationChannels` for stories and tests: no IPC, nothing is sent. */
export function notificationChannelsFixture(options: NotificationChannelsFixture = {}): NotificationChannelsAPI & { tested: string[] } {
  let config: NotificationChannelsConfig = { ...options.config }
  const phones = options.phones ?? []
  const tested: string[] = []
  const view = () => notificationChannelsView(config, phones)
  return {
    tested,
    view: async () => {
      if (options.loadError) throw new Error(options.loadError)
      return view()
    },
    setWebhook: async (next) => {
      const { webhook: _old, ...rest } = config
      config = next ? { ...rest, webhook: parseWebhookConfig(next) } : rest
      return view()
    },
    setTwilio: async (next) => {
      const { twilio: old, ...rest } = config
      config = next
        ? { ...rest, twilio: parseTwilioConfig({ ...next, accountSid: next.accountSid || old?.accountSid, authToken: next.authToken || old?.authToken }) }
        : rest
      return view()
    },
    test: async (channel) => {
      tested.push(channel)
      if (options.testError) throw new Error(options.testError)
    },
  }
}

export const TWILIO_FIXTURE = { accountSid: `AC${'0123456789abcdef'.repeat(2)}`, authToken: 'token', from: '+14155550100', to: '+14155550123' }
