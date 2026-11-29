import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { NotificationChannelStore } from './notification-channel-store'

// A reversible stand-in for the OS key store.
const codec = { encrypt: (plain: string) => `enc:${Buffer.from(plain).toString('base64')}`, decrypt: (stored: string) => Buffer.from(stored.slice(4), 'base64').toString() }
const twilio = { accountSid: `AC${'b'.repeat(32)}`, authToken: 'secret-token', from: '+14155550100', to: '+14155550123' }

let dir: string
let path: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'channels-'))
  path = join(dir, 'notification-channels.json')
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('NotificationChannelStore', () => {
  it('keeps secrets out of the file in clear and reads them back', () => {
    new NotificationChannelStore(path, codec).setWebhook({ format: 'slack', url: 'https://hooks.slack.com/services/T/B/xyz' })
    new NotificationChannelStore(path, codec).setTwilio(twilio)
    const raw = readFileSync(path, 'utf8')
    expect(raw).not.toContain('xyz')
    expect(raw).not.toContain('secret-token')
    expect(new NotificationChannelStore(path, codec).read()).toEqual({ webhook: { format: 'slack', url: 'https://hooks.slack.com/services/T/B/xyz' }, twilio })
  })

  it('keeps the stored SID and token when the form leaves them blank, and removes the file when nothing is left', () => {
    const store = new NotificationChannelStore(path, codec)
    store.setTwilio(twilio)
    store.setTwilio({ ...twilio, accountSid: '', authToken: '', to: '+14155550999' })
    expect(store.read().twilio).toEqual({ ...twilio, to: '+14155550999' })
    store.setTwilio(null)
    expect(existsSync(path)).toBe(false)
  })

  it('refuses a webhook that is not HTTPS and reads an unreadable file as empty', () => {
    const store = new NotificationChannelStore(path, codec)
    expect(() => store.setWebhook({ format: 'json', url: 'http://example.com/hook' })).toThrow('https://')
    writeFileSync(path, '{not json')
    expect(new NotificationChannelStore(path, codec).read()).toEqual({})
  })
})
