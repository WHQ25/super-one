/**
 * Where the remote channels' configuration lives: one file in the app's data
 * folder, its content encrypted with the OS key store (`crypto/secret-store`),
 * because a webhook URL embeds its token and Twilio needs an auth token. The
 * renderer only ever gets `notificationChannelsView` of it.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  parseTwilioConfig,
  parseWebhookConfig,
  type NotificationChannelsConfig,
  type TwilioChannelConfig,
  type WebhookChannelConfig,
} from '@superone/shared/notification-channels'
import log from '../logger'

export interface SecretCodec {
  encrypt(plain: string): string
  decrypt(stored: string): string
}

export class NotificationChannelStore {
  private cached: NotificationChannelsConfig | null = null

  constructor(private readonly path: string, private readonly codec: SecretCodec) {}

  read(): NotificationChannelsConfig {
    if (this.cached) return this.cached
    this.cached = this.load()
    return this.cached
  }

  setWebhook(config: WebhookChannelConfig | null): NotificationChannelsConfig {
    const { webhook: _old, ...rest } = this.read()
    return this.write(config ? { ...rest, webhook: parseWebhookConfig(config) } : rest)
  }

  /** A blank account SID or auth token keeps the stored one, so the settings form never has to show them. */
  setTwilio(config: TwilioChannelConfig | null): NotificationChannelsConfig {
    const { twilio: old, ...rest } = this.read()
    if (!config) return this.write(rest)
    const accountSid = config.accountSid?.trim() || old?.accountSid || ''
    const authToken = config.authToken?.trim() || old?.authToken || ''
    return this.write({ ...rest, twilio: parseTwilioConfig({ ...config, accountSid, authToken }) })
  }

  private load(): NotificationChannelsConfig {
    if (!existsSync(this.path)) return {}
    try {
      const stored = JSON.parse(readFileSync(this.path, 'utf8')) as { version?: number; data?: string }
      if (stored.version !== 1 || typeof stored.data !== 'string') return {}
      const plain = this.codec.decrypt(stored.data)
      if (!plain) return {}
      const raw = JSON.parse(plain) as Record<string, unknown>
      const config: NotificationChannelsConfig = {}
      // Each channel is checked on its own: one broken entry does not lose the other.
      try { if (raw.webhook) config.webhook = parseWebhookConfig(raw.webhook) } catch { /* dropped */ }
      try { if (raw.twilio) config.twilio = parseTwilioConfig(raw.twilio) } catch { /* dropped */ }
      return config
    } catch (err) {
      log.warn('[notifications] channel settings unreadable: %s', err instanceof Error ? err.message : String(err))
      return {}
    }
  }

  private write(config: NotificationChannelsConfig): NotificationChannelsConfig {
    if (!config.webhook && !config.twilio) {
      rmSync(this.path, { force: true })
    } else {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(this.path, JSON.stringify({ version: 1, data: this.codec.encrypt(JSON.stringify(config)) }), { encoding: 'utf8', mode: 0o600 })
    }
    this.cached = config
    return config
  }
}
