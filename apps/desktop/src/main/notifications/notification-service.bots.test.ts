import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import { DEFAULT_NOTIFICATION_SETTINGS, type NotificationIntent, type NotificationSettings } from '@superone/shared/notifications'
import { BOT_NOTIFY_ALLOWANCE, BOT_NOTIFY_WINDOW_MS, NotificationService } from './notification-service'

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

function setup(opts: { focused?: boolean; mobileOnline?: boolean; settings?: NotificationSettings } = {}) {
  let now = 1_000
  const delivered: NotificationIntent[] = []
  const settings = opts.settings ?? structuredClone(DEFAULT_NOTIFICATION_SETTINGS)
  const service = new NotificationService({
    readSettings: () => settings,
    isAppFocused: () => opts.focused ?? true,
    hasMobileOnline: () => opts.mobileOnline ?? true,
    describeSession: () => ({ title: 'Session' }),
    t: (key) => key,
    now: () => now,
    botForSession: (sessionId) => (sessionId === 'bot-home' ? { botId: 'b1', name: 'CI Watcher' } : null),
  })
  service.registerChannel({ id: 'desktop', isAvailable: () => true, deliver: (intent) => { delivered.push(intent) }, withdraw: vi.fn() })
  return { service, delivered, settings, advance: (ms: number) => { now += ms } }
}

const event = (type: 'status_change' | 'permission_request', sessionId: string): AgentEvent => type === 'status_change'
  ? { type, status: 'idle', sessionId } as AgentEvent
  : { type, sessionId, request: { requestId: `req-${sessionId}`, toolName: 'Bash', input: {}, allowAlwaysAllow: false } } as AgentEvent

describe('bots in the notification service', () => {
  it('reaches the user from notify_user even while the app is focused and a phone is connected', () => {
    const { service, delivered } = setup()
    expect(service.notifyAgent({ botId: 'b1', botName: 'CI Watcher', sessionId: 'bot-home', message: 'Sign in again?' })).toBe('delivered')
    expect(delivered).toEqual([expect.objectContaining({ kind: 'agent', title: 'CI Watcher', body: 'Sign in again?', sessionId: 'bot-home', urgent: true })])
  })

  it('limits a looping bot to its allowance per window', () => {
    const { service, delivered, advance } = setup()
    for (let i = 0; i < BOT_NOTIFY_ALLOWANCE; i++) expect(service.notifyAgent({ botId: 'b1', botName: 'CI', sessionId: 'bot-home', message: `m${i}` })).toBe('delivered')
    expect(service.notifyAgent({ botId: 'b1', botName: 'CI', sessionId: 'bot-home', message: 'again' })).toBe('limited')
    advance(BOT_NOTIFY_WINDOW_MS + 1)
    expect(service.notifyAgent({ botId: 'b1', botName: 'CI', sessionId: 'bot-home', message: 'later' })).toBe('delivered')
    expect(delivered).toHaveLength(BOT_NOTIFY_ALLOWANCE + 1)
  })

  it('follows the agent kind and the channel switches', () => {
    const off = setup()
    off.settings.kinds.agent = false
    expect(off.service.notifyAgent({ botId: 'b1', botName: 'CI', sessionId: 'bot-home', message: 'x' })).toBe('disabled')
    const muted = setup()
    muted.settings.channels = { desktop: false }
    muted.service.notifyAgent({ botId: 'b1', botName: 'CI', sessionId: 'bot-home', message: 'x' })
    expect(muted.delivered).toEqual([])
  })

  it('rings for a bot that waits on an approval, and never for a finished bot turn', () => {
    const { service, delivered } = setup({ focused: true })
    service.handleEvent({ type: 'status_change', status: 'streaming', sessionId: 'bot-home' } as AgentEvent)
    service.handleEvent(event('status_change', 'bot-home'))
    expect(delivered).toEqual([])
    service.handleEvent(event('permission_request', 'bot-home'))
    expect(delivered).toEqual([expect.objectContaining({ kind: 'permission', title: 'CI Watcher', urgent: true })])
    service.handleEvent(event('permission_request', 'plain'))
    expect(delivered).toHaveLength(1)
  })

  it('sends only urgent intents on the channels away from this machine, call off until switched on', () => {
    const { service, delivered, settings } = setup({ focused: false, mobileOnline: false })
    const remote: Record<string, NotificationIntent[]> = { webhook: [], call: [] }
    for (const id of ['webhook', 'call']) {
      service.registerChannel({ id, urgentOnly: true, isAvailable: () => true, deliver: (intent) => { remote[id]!.push(intent) }, withdraw: vi.fn() })
    }
    service.handleEvent(event('permission_request', 'plain'))
    expect(delivered).toHaveLength(1)
    expect(remote.webhook).toEqual([])
    service.notifyAgent({ botId: 'b1', botName: 'CI', sessionId: 'bot-home', message: 'x' })
    expect(remote.webhook).toHaveLength(1)
    expect(remote.call).toEqual([])
    settings.channels = { call: true }
    service.notifyAgent({ botId: 'b1', botName: 'CI', sessionId: 'bot-home', message: 'y' })
    expect(remote.call).toHaveLength(1)
  })

  it('tests one channel regardless of its switch and reports its failure', async () => {
    const { service, settings } = setup()
    settings.channels = { sms: false }
    const deliver = vi.fn(async () => { throw new Error('Twilio answered 401') })
    service.registerChannel({ id: 'sms', urgentOnly: true, isAvailable: () => true, deliver, withdraw: vi.fn() })
    service.registerChannel({ id: 'webhook', urgentOnly: true, isAvailable: () => false, deliver: vi.fn(), withdraw: vi.fn() })
    const test = { id: 't', kind: 'agent', sessionId: '', title: 'SuperOne', body: 'test', createdAt: 0, urgent: true } as NotificationIntent
    await expect(service.testChannel('sms', test)).rejects.toThrow('Twilio answered 401')
    expect(deliver).toHaveBeenCalledWith(test)
    await expect(service.testChannel('webhook', test)).rejects.toThrow('not set up')
  })
})
