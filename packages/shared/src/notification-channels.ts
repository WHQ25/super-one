/**
 * Channels that reach the user away from this machine (docs/features/bots.md
 * §Reaching the user): a push to a paired phone, an IM incoming webhook, and a
 * text message or phone call through Twilio. They carry urgent intents only —
 * a bot's `notify_user` and a bot waiting on an approval.
 *
 * Configuration holds secrets (a webhook URL embeds its token, Twilio needs an
 * auth token), so the desktop keeps it encrypted in the main process and the
 * renderer only ever sees `NotificationChannelsView`. Zero Node imports.
 */

import type { NotificationChannelId, NotificationIntent } from './notifications'

/** Desktop UI only: these channels are not agent tools or node RPC. */
export const NOTIFICATION_CHANNEL_IPC = {
  view: 'notifications:channels-view',
  setWebhook: 'notifications:set-webhook',
  setTwilio: 'notifications:set-twilio',
  test: 'notifications:test-channel',
} as const

/** The payload shapes of the common incoming webhooks; `json` is a plain object for anything else. */
export const WEBHOOK_FORMATS = ['slack', 'discord', 'feishu', 'json'] as const
export type WebhookFormat = typeof WEBHOOK_FORMATS[number]

export interface WebhookChannelConfig {
  format: WebhookFormat
  url: string
}

export interface TwilioChannelConfig {
  accountSid: string
  authToken: string
  /** E.164 numbers: a Twilio number to send from, the user's own to reach. */
  from: string
  to: string
}

export interface NotificationChannelsConfig {
  webhook?: WebhookChannelConfig
  twilio?: TwilioChannelConfig
}

/** What the settings page shows: whether each channel is set up, never its secrets. */
export interface NotificationChannelsView {
  /** Paired phones that registered for pushes. */
  phones: Array<{ id: string; name: string }>
  webhook: { configured: false } | { configured: true; format: WebhookFormat; host: string }
  twilio: { configured: false } | { configured: true; accountSid: string; from: string; to: string }
}

export interface NotificationChannelsAPI {
  view(): Promise<NotificationChannelsView>
  /** Null removes the channel's configuration. */
  setWebhook(config: WebhookChannelConfig | null): Promise<NotificationChannelsView>
  setTwilio(config: TwilioChannelConfig | null): Promise<NotificationChannelsView>
  /** Send a test notification on one channel, ignoring its switch; rejects with the channel's error. */
  test(channel: Exclude<NotificationChannelId, 'desktop'>): Promise<void>
}

const E164 = /^\+[1-9]\d{6,14}$/
const TWILIO_SID = /^AC[0-9a-fA-F]{32}$/

function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_argument' })
}

/** Check a webhook the user entered: HTTPS only, so the token in its URL never travels in clear. */
export function parseWebhookConfig(raw: unknown): WebhookChannelConfig {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const format = data.format
  if (typeof format !== 'string' || !(WEBHOOK_FORMATS as readonly string[]).includes(format)) throw invalid('Choose a webhook format.')
  const url = typeof data.url === 'string' ? data.url.trim() : ''
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw invalid('Enter the webhook URL.')
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw invalid('The webhook URL must start with https:// and hold no user name or password.')
  return { format: format as WebhookFormat, url: parsed.toString() }
}

export function parseTwilioConfig(raw: unknown): TwilioChannelConfig {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const field = (key: string) => (typeof data[key] === 'string' ? (data[key] as string).trim() : '')
  const config = { accountSid: field('accountSid'), authToken: field('authToken'), from: field('from'), to: field('to') }
  if (!TWILIO_SID.test(config.accountSid)) throw invalid('The account SID starts with AC followed by 32 hexadecimal characters.')
  if (!config.authToken) throw invalid('Enter the auth token.')
  if (!E164.test(config.from) || !E164.test(config.to)) throw invalid('Enter both phone numbers in international format, such as +14155550123.')
  return config
}

/** The view of a stored configuration: no URL path or token, the SID masked. */
export function notificationChannelsView(config: NotificationChannelsConfig, phones: NotificationChannelsView['phones']): NotificationChannelsView {
  const webhookHost = (() => {
    try { return config.webhook ? new URL(config.webhook.url).host : '' } catch { return '' }
  })()
  return {
    phones,
    webhook: config.webhook && webhookHost ? { configured: true, format: config.webhook.format, host: webhookHost } : { configured: false },
    twilio: config.twilio
      ? { configured: true, accountSid: `${config.twilio.accountSid.slice(0, 6)}…${config.twilio.accountSid.slice(-4)}`, from: config.twilio.from, to: config.twilio.to }
      : { configured: false },
  }
}

/** One line of text for channels without a title field. */
export function notificationText(intent: Pick<NotificationIntent, 'title' | 'body'>): string {
  return intent.body ? `${intent.title}: ${intent.body}` : intent.title
}

/** The request body each incoming-webhook format expects. */
export function webhookPayload(format: WebhookFormat, intent: Pick<NotificationIntent, 'title' | 'body' | 'kind' | 'sessionId' | 'createdAt'>): Record<string, unknown> {
  switch (format) {
    case 'slack': return { text: `*${intent.title}*\n${intent.body}` }
    case 'discord': return { content: `**${intent.title}**\n${intent.body}`, allowed_mentions: { parse: [] } }
    case 'feishu': return { msg_type: 'text', content: { text: `${intent.title}\n${intent.body}` } }
    case 'json': return { title: intent.title, body: intent.body, kind: intent.kind, sessionId: intent.sessionId, createdAt: new Date(intent.createdAt).toISOString() }
  }
}

function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[ch]!))
}

/** TwiML for a call that reads the notification aloud twice. */
export function callTwiml(intent: Pick<NotificationIntent, 'title' | 'body'>): string {
  const said = escapeXml(notificationText(intent).slice(0, 600))
  return `<Response><Say>${said}</Say><Pause length="1"/><Say>${said}</Say></Response>`
}

/**
 * A push through the relay: the relay, Expo and the phone platform see it in
 * clear, so it names the sender and nothing the bot wrote; the phone opens the
 * session over its encrypted channel to read the message.
 */
export interface PhonePushMessage {
  /** Expo push token of one phone. */
  to: string
  title: string
  body: string
  data: PhonePushData
}

export interface PhonePushData {
  sessionId: string
  /** Echoed from the phone's registration so it knows which desktop pushed. */
  route?: string
}

export const PHONE_PUSH_BATCH_MAX = 10
const EXPO_PUSH_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$/

export function isExpoPushToken(value: unknown): value is string {
  return typeof value === 'string' && EXPO_PUSH_TOKEN.test(value)
}
