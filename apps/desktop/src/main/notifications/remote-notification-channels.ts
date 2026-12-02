/**
 * Channels that reach the user away from this machine (docs/features/bots.md
 * §Reaching the user). Each carries urgent intents only and has nothing to
 * withdraw: a push, a chat message or a text cannot be taken back.
 */

import {
  callTwiml,
  notificationText,
  PHONE_PUSH_BATCH_MAX,
  webhookPayload,
  type NotificationChannelsConfig,
  type PhonePushMessage,
  type TwilioChannelConfig,
} from '@superone/shared/notification-channels'
import type { NotificationIntent } from '@superone/shared/notifications'
import log from '../logger'
import type { NotificationChannel } from './notification-channel'
import type { RelayPushTicket } from '../remote/relay-push'

const TIMEOUT_MS = 15_000

async function post(fetchFn: typeof fetch, url: string, init: RequestInit, label: string): Promise<void> {
  const res = await fetchFn(url, { ...init, method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (res.ok) return
  const detail = await res.text().catch(() => '')
  let message = detail
  try { message = (JSON.parse(detail) as { message?: string }).message ?? detail } catch { /* plain text */ }
  throw new Error(`${label} answered ${res.status}${message ? `: ${message.slice(0, 200)}` : ''}`)
}

abstract class RemoteChannel implements NotificationChannel {
  abstract readonly id: string
  readonly urgentOnly = true
  abstract isAvailable(): boolean
  abstract deliver(intent: NotificationIntent): Promise<void>
  withdraw(): void {}
}

export class WebhookChannel extends RemoteChannel {
  readonly id = 'webhook'
  constructor(private readonly config: () => NotificationChannelsConfig, private readonly fetchFn: typeof fetch = fetch) { super() }

  isAvailable(): boolean {
    return Boolean(this.config().webhook)
  }

  async deliver(intent: NotificationIntent): Promise<void> {
    const webhook = this.config().webhook
    if (!webhook) return
    await post(this.fetchFn, webhook.url, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(webhookPayload(webhook.format, intent)),
    }, 'The webhook')
  }
}

function twilioRequest(twilio: TwilioChannelConfig, resource: 'Messages' | 'Calls', form: Record<string, string>): [string, RequestInit] {
  return [`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilio.accountSid)}/${resource}.json`, {
    headers: {
      authorization: `Basic ${Buffer.from(`${twilio.accountSid}:${twilio.authToken}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: twilio.to, From: twilio.from, ...form }).toString(),
  }]
}

/** A text message through Twilio. */
export class SmsChannel extends RemoteChannel {
  readonly id = 'sms'
  constructor(private readonly config: () => NotificationChannelsConfig, private readonly fetchFn: typeof fetch = fetch) { super() }

  isAvailable(): boolean {
    return Boolean(this.config().twilio)
  }

  async deliver(intent: NotificationIntent): Promise<void> {
    const twilio = this.config().twilio
    if (!twilio) return
    const [url, init] = twilioRequest(twilio, 'Messages', { Body: notificationText(intent).slice(0, 1_000) })
    await post(this.fetchFn, url, init, 'Twilio')
  }
}

/** A phone call through Twilio that reads the notification aloud. */
export class CallChannel extends RemoteChannel {
  readonly id = 'call'
  constructor(private readonly config: () => NotificationChannelsConfig, private readonly fetchFn: typeof fetch = fetch) { super() }

  isAvailable(): boolean {
    return Boolean(this.config().twilio)
  }

  async deliver(intent: NotificationIntent): Promise<void> {
    const twilio = this.config().twilio
    if (!twilio) return
    const [url, init] = twilioRequest(twilio, 'Calls', { Twiml: callTwiml(intent) })
    await post(this.fetchFn, url, init, 'Twilio')
  }
}

export interface PhonePushTarget {
  token: string
  route: string | null
}

export interface PhonePushDeps {
  /** Phones that registered a push token and are still let in. */
  targets(): PhonePushTarget[]
  /** False until this desktop has pairing keys and a relay URL. */
  canSend(): boolean
  send(messages: PhonePushMessage[]): Promise<RelayPushTicket[]>
  /** Expo reported the token gone; stop pushing to it. */
  forget(token: string): void
  /** The push's text. It passes the relay, Expo and the phone platform in clear, so it carries none of the message. */
  body(intent: NotificationIntent): string
}

/** A push to every paired phone that registered, through the relay and Expo. */
export class PhonePushChannel extends RemoteChannel {
  readonly id = 'phone'
  constructor(private readonly deps: PhonePushDeps) { super() }

  isAvailable(): boolean {
    return this.deps.canSend() && this.deps.targets().length > 0
  }

  async deliver(intent: NotificationIntent): Promise<void> {
    const targets = this.deps.targets().slice(0, PHONE_PUSH_BATCH_MAX)
    if (!targets.length) return
    const messages = targets.map((target): PhonePushMessage => ({
      to: target.token,
      title: intent.title.slice(0, 120),
      body: this.deps.body(intent).slice(0, 240),
      data: { sessionId: intent.sessionId, ...(target.route ? { route: target.route } : {}) },
    }))
    const tickets = await this.deps.send(messages)
    const failures: string[] = []
    tickets.forEach((ticket, index) => {
      if (ticket.status === 'ok') return
      if (ticket.error === 'DeviceNotRegistered') this.deps.forget(targets[index]!.token)
      failures.push(ticket.error ?? ticket.message ?? 'rejected')
    })
    if (failures.length === targets.length) throw new Error(`The push was not delivered: ${failures.join(', ')}`)
    if (failures.length) log.warn('[notifications] %d of %d pushes failed: %s', failures.length, targets.length, failures.join(', '))
  }
}
