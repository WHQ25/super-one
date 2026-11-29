import { describe, expect, it, vi } from 'vitest'
import type { NotificationIntent } from '@superone/shared/notifications'
import type { NotificationChannelsConfig } from '@superone/shared/notification-channels'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { CallChannel, PhonePushChannel, SmsChannel, WebhookChannel } from './remote-notification-channels'

const intent: NotificationIntent = { id: 'agent:b1:1', kind: 'agent', sessionId: 's1', title: 'CI bot', body: 'The deploy needs your 2FA code.', createdAt: Date.UTC(2026, 10, 28), urgent: true }
const twilio = { accountSid: `AC${'a'.repeat(32)}`, authToken: 'tok', from: '+14155550100', to: '+14155550123' }

function fetchOk() {
  return vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }))
}

describe('WebhookChannel', () => {
  it('posts the format the user chose and is unavailable until set up', async () => {
    let config: NotificationChannelsConfig = {}
    const fetchFn = fetchOk()
    const channel = new WebhookChannel(() => config, fetchFn as unknown as typeof fetch)
    expect(channel.isAvailable()).toBe(false)
    config = { webhook: { format: 'feishu', url: 'https://open.feishu.cn/hook/x' } }
    expect(channel.urgentOnly).toBe(true)
    await channel.deliver(intent)
    const [url, init] = fetchFn.mock.calls[0]!
    expect(url).toBe('https://open.feishu.cn/hook/x')
    expect(JSON.parse(String(init!.body))).toEqual({ msg_type: 'text', content: { text: 'CI bot\nThe deploy needs your 2FA code.' } })
  })

  it('surfaces the service error so a test from settings can show it', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ message: 'invalid_token' }), { status: 403 }))
    const channel = new WebhookChannel(() => ({ webhook: { format: 'slack', url: 'https://hooks.slack.com/x' } }), fetchFn as unknown as typeof fetch)
    await expect(channel.deliver(intent)).rejects.toThrow('The webhook answered 403: invalid_token')
  })
})

describe('Twilio channels', () => {
  it('sends a text with basic auth and the message in the body', async () => {
    const fetchFn = fetchOk()
    await new SmsChannel(() => ({ twilio }), fetchFn as unknown as typeof fetch).deliver(intent)
    const [url, init] = fetchFn.mock.calls[0]!
    expect(url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${twilio.accountSid}/Messages.json`)
    expect((init!.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from(`${twilio.accountSid}:tok`).toString('base64')}`)
    const form = new URLSearchParams(String(init!.body))
    expect(Object.fromEntries(form)).toEqual({ To: twilio.to, From: twilio.from, Body: 'CI bot: The deploy needs your 2FA code.' })
  })

  it('places a call that reads the message, escaping it for TwiML', async () => {
    const fetchFn = fetchOk()
    await new CallChannel(() => ({ twilio }), fetchFn as unknown as typeof fetch).deliver({ ...intent, body: 'Tests <failed> & stopped' })
    const form = new URLSearchParams(String(fetchFn.mock.calls[0]![1]!.body))
    expect(fetchFn.mock.calls[0]![0]).toMatch(/\/Calls\.json$/)
    expect(form.get('Twiml')).toContain('<Say>CI bot: Tests &lt;failed&gt; &amp; stopped</Say>')
  })
})

describe('PhonePushChannel', () => {
  function channel(tickets: Array<{ status: 'ok' } | { status: 'error'; error?: string }>) {
    const send = vi.fn(async () => tickets)
    const forget = vi.fn()
    const push = new PhonePushChannel({
      targets: () => [{ token: 'ExponentPushToken[one]', route: 'p1' }, { token: 'ExponentPushToken[two]', route: null }],
      canSend: () => true,
      send,
      forget,
      body: () => 'Needs you. Open SuperOne to read the message.',
    })
    return { push, send, forget }
  }

  it('pushes the bot name and a generic body to every registered phone, never the message', async () => {
    const { push, send } = channel([{ status: 'ok' }, { status: 'ok' }])
    expect(push.isAvailable()).toBe(true)
    await push.deliver(intent)
    expect(send).toHaveBeenCalledWith([
      { to: 'ExponentPushToken[one]', title: 'CI bot', body: 'Needs you. Open SuperOne to read the message.', data: { sessionId: 's1', route: 'p1' } },
      { to: 'ExponentPushToken[two]', title: 'CI bot', body: 'Needs you. Open SuperOne to read the message.', data: { sessionId: 's1' } },
    ])
    expect(JSON.stringify(send.mock.calls)).not.toContain('2FA')
  })

  it('forgets a token Expo no longer knows and fails only when no phone got it', async () => {
    const partial = channel([{ status: 'error', error: 'DeviceNotRegistered' }, { status: 'ok' }])
    await partial.push.deliver(intent)
    expect(partial.forget).toHaveBeenCalledWith('ExponentPushToken[one]')
    const none = channel([{ status: 'error', error: 'DeviceNotRegistered' }, { status: 'error', error: 'MessageRateExceeded' }])
    await expect(none.push.deliver(intent)).rejects.toThrow('DeviceNotRegistered, MessageRateExceeded')
  })

  it('is unavailable without relay keys or a registered phone', () => {
    const push = new PhonePushChannel({ targets: () => [], canSend: () => true, send: vi.fn(), forget: vi.fn(), body: () => '' })
    expect(push.isAvailable()).toBe(false)
  })
})
