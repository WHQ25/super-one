import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BOT_CHANNELS } from '@superone/shared/bot-management'

const dbState = vi.hoisted(() => ({
  reactions: [] as Array<{ id: string; botId: string; sessionId: string; messageId: string; emoji: string; reactorKind: 'user' | 'bot'; reactorId: string; createdAt: string }>,
  failWrite: false,
}))

vi.mock('../db/db-bot-reactions', () => ({
  listSessionBotReactions: (sessionId: string) => dbState.reactions.filter((r) => r.sessionId === sessionId),
  toggleBotMessageReaction: (input: { botId: string; sessionId: string; messageId: string; emoji: string; reactorKind: 'user' | 'bot'; reactorId: string; mode?: 'toggle' | 'set' }) => {
    if (dbState.failWrite) throw new Error('db write failed')
    const idx = dbState.reactions.findIndex(
      (r) => r.sessionId === input.sessionId && r.messageId === input.messageId && r.reactorKind === input.reactorKind && r.reactorId === input.reactorId,
    )
    if (idx >= 0 && dbState.reactions[idx]!.emoji === input.emoji) {
      if (input.mode === 'set') return { added: true, reactions: dbState.reactions }
      dbState.reactions.splice(idx, 1)
      return { added: false, reactions: dbState.reactions }
    }
    if (idx >= 0) dbState.reactions.splice(idx, 1)
    dbState.reactions.push({
      id: `rx-${dbState.reactions.length + 1}`,
      botId: input.botId,
      sessionId: input.sessionId,
      messageId: input.messageId,
      emoji: input.emoji,
      reactorKind: input.reactorKind,
      reactorId: input.reactorId,
      createdAt: new Date().toISOString(),
    })
    return { added: true, reactions: [...dbState.reactions] }
  },
}))

import { registerBotReactionIpc, setBotUserReactionListener, type BotUserReactionChange } from './bot-reaction-ipc'

describe('bot reaction IPC observer hook', () => {
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
  const observed: BotUserReactionChange[] = []
  let reviewEnabled = true

  beforeEach(() => {
    dbState.reactions = []
    dbState.failWrite = false
    handlers.clear()
    observed.length = 0
    reviewEnabled = true
    setBotUserReactionListener(null)
    registerBotReactionIpc(
      { handle: (channel, fn) => { handlers.set(channel, fn as (...args: unknown[]) => Promise<unknown>) } },
      {
        assertEnabled: () => {},
        getBotReviewEnabled: () => reviewEnabled,
        onUserReaction: (change) => { observed.push(change) },
      },
    )
  })

  it('forwards only confirmed local user changes, deduplicates no-op sets, handles removal, ignores reviewEnabled=false, and strips caller authority fields', async () => {
    const toggle = handlers.get(BOT_CHANNELS.toggleReaction)!

    dbState.reactions.push({
      id: 'bot-rx',
      botId: 'bot-1',
      sessionId: 'home-1',
      messageId: 'm-1',
      emoji: '👍',
      reactorKind: 'bot',
      reactorId: 'bot-1',
      createdAt: new Date().toISOString(),
    })

    await toggle({}, {
      botId: 'bot-1',
      sessionId: 'home-1',
      messageId: 'm-1',
      emoji: '👍',
      mode: 'set',
      reactorKind: 'bot',
      reactorId: 'spoof',
      requestId: 'spoof-req',
    })
    expect(observed).toHaveLength(1)
    expect(observed[0]).toMatchObject({ botId: 'bot-1', sessionId: 'home-1', messageId: 'm-1', emoji: '👍', added: true })
    expect('requestId' in observed[0]!).toBe(false)
    expect('reactorKind' in observed[0]!).toBe(false)

    await toggle({}, { botId: 'bot-1', sessionId: 'home-1', messageId: 'm-1', emoji: '👍', mode: 'set' })
    expect(observed).toHaveLength(1)

    await toggle({}, { botId: 'bot-1', sessionId: 'home-1', messageId: 'm-1', emoji: '👎', mode: 'set' })
    expect(observed).toHaveLength(2)
    expect(observed[1]).toMatchObject({ emoji: '👎', previousEmoji: '👍', added: true })

    await toggle({}, { botId: 'bot-1', sessionId: 'home-1', messageId: 'm-1', emoji: '👎', mode: 'toggle' })
    expect(observed).toHaveLength(3)
    expect(observed[2]).toMatchObject({ emoji: '👎', added: false })

    dbState.failWrite = true
    await expect(toggle({}, { botId: 'bot-1', sessionId: 'home-1', messageId: 'm-1', emoji: '🔥' })).rejects.toThrow('db write failed')
    expect(observed).toHaveLength(3)

    dbState.failWrite = false
    reviewEnabled = false
    await toggle({}, { botId: 'bot-1', sessionId: 'home-1', messageId: 'm-2', emoji: '🔥' })
    expect(observed).toHaveLength(3)
  })
})
