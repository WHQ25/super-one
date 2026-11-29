import { describe, expect, it } from 'vitest'
import { callTwiml, isExpoPushToken, notificationChannelsView, parseTwilioConfig, parseWebhookConfig, webhookPayload } from './notification-channels'
import { DEFAULT_NOTIFICATION_SETTINGS, isNotificationChannelEnabled } from './notifications'

const intent = { title: 'CI bot', body: 'Deploy blocked', kind: 'agent' as const, sessionId: 's1', createdAt: Date.UTC(2026, 10, 28) }
const twilio = { accountSid: `AC${'c'.repeat(32)}`, authToken: 't', from: '+14155550100', to: '+14155550123' }

describe('notification channels', () => {
  it('builds each webhook format', () => {
    expect(webhookPayload('slack', intent)).toEqual({ text: '*CI bot*\nDeploy blocked' })
    expect(webhookPayload('discord', intent)).toEqual({ content: '**CI bot**\nDeploy blocked', allowed_mentions: { parse: [] } })
    expect(webhookPayload('json', intent)).toEqual({ title: 'CI bot', body: 'Deploy blocked', kind: 'agent', sessionId: 's1', createdAt: '2026-11-28T00:00:00.000Z' })
  })

  it('checks what the user enters', () => {
    expect(() => parseWebhookConfig({ format: 'slack', url: 'http://hooks.slack.com/x' })).toThrow('https://')
    expect(() => parseWebhookConfig({ format: 'teams', url: 'https://x.test' })).toThrow('format')
    expect(parseTwilioConfig({ ...twilio, from: ' +14155550100 ' }).from).toBe('+14155550100')
    expect(() => parseTwilioConfig({ ...twilio, to: '4155550123' })).toThrow('international')
    expect(() => parseTwilioConfig({ ...twilio, accountSid: 'SK123' })).toThrow('AC')
  })

  it('shows whether a channel is set up but never its secrets', () => {
    const view = notificationChannelsView({ webhook: { format: 'slack', url: 'https://hooks.slack.com/services/T/B/secret' }, twilio }, [])
    expect(JSON.stringify(view)).not.toContain('secret')
    expect(JSON.stringify(view)).not.toContain('"t"')
    expect(view.webhook).toEqual({ configured: true, format: 'slack', host: 'hooks.slack.com' })
    expect(view.twilio).toMatchObject({ configured: true, accountSid: 'ACcccc…cccc' })
  })

  it('escapes the spoken message and recognizes Expo tokens', () => {
    expect(callTwiml({ title: 'A&B', body: '<x>' })).toContain('<Say>A&amp;B: &lt;x&gt;</Say>')
    expect(isExpoPushToken('ExponentPushToken[abcdefgh12]')).toBe(true)
    expect(isExpoPushToken('https://evil.test')).toBe(false)
  })

  it('keeps the call off until the user switches it on', () => {
    expect(isNotificationChannelEnabled(DEFAULT_NOTIFICATION_SETTINGS, 'call')).toBe(false)
    expect(isNotificationChannelEnabled(DEFAULT_NOTIFICATION_SETTINGS, 'sms')).toBe(true)
    expect(isNotificationChannelEnabled({ ...DEFAULT_NOTIFICATION_SETTINGS, channels: { call: true } }, 'call')).toBe(true)
  })
})
