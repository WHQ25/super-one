import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'

const { owner, incrementBotUnread } = vi.hoisted(() => ({ owner: { value: null as unknown }, incrementBotUnread: vi.fn(() => true) }))
vi.mock('../bots/bot-service', () => ({
  BOTS_DISABLED_MESSAGE: 'off',
  getBotService: () => ({ isEnabled: () => true, sessionBot: () => owner.value, ensureHomeThread: () => ({ botId: 'b1', sessionId: 'home', projectPath: '/bots/b1' }) }),
}))
vi.mock('../db/db-bots', () => ({ incrementBotUnread }))

import { notifyUserHandler, setBotNotifier } from './bot-notify-tools'

const appended: ChatMessage[] = []
const deps = (sessionId: string) => ({
  sessionId,
  sessionHost: { getSession: () => ({ appendTranscriptMessage: (message: ChatMessage) => appended.push(message) }) },
}) as never

beforeEach(() => { appended.length = 0; incrementBotUnread.mockClear() })

describe('notify_user', () => {
  it('routes through the notifier, keeps the message in the Home Thread and counts it unread', async () => {
    owner.value = { bot: { id: 'b1', name: 'CI' }, role: 'run' }
    const notifier = vi.fn(() => 'delivered' as const)
    setBotNotifier(notifier)
    const result = await notifyUserHandler({ message: ' Need a login ' }, deps('run-1'))
    expect(JSON.parse(result.content[0]!.text)).toEqual({ status: 'ok', delivered: true })
    expect(notifier).toHaveBeenCalledWith({ botId: 'b1', botName: 'CI', sessionId: 'home', projectPath: '/bots/b1', message: 'Need a login' })
    expect(appended[0]?.metadata?.botNotice).toEqual({ kind: 'notify', botId: 'b1', message: 'Need a login', delivered: true })
    expect(incrementBotUnread).toHaveBeenCalledWith('home')
  })

  it('is refused outside a bot\'s own sessions', async () => {
    owner.value = { bot: { id: 'b1', name: 'CI' }, role: 'work' }
    expect((await notifyUserHandler({ message: 'x' }, deps('w'))).isError).toBe(true)
    owner.value = null
    expect((await notifyUserHandler({ message: 'x' }, deps('s'))).isError).toBe(true)
  })

  it('tells the bot when the user muted it or it asked too often', async () => {
    owner.value = { bot: { id: 'b1', name: 'CI' }, role: 'home' }
    setBotNotifier(() => 'limited')
    expect(JSON.parse((await notifyUserHandler({ message: 'x' }, deps('home'))).content[0]!.text)).toMatchObject({ delivered: false, note: expect.stringContaining('Wait for the user') })
  })
})
