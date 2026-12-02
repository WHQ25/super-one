import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { BotSpec } from '@superone/shared/bot'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('./database', () => ({ getDb: getDbMock }))

import { ensureBotsSchema, insertBotRow } from './db-bots'
import {
  listRecentBotReactionsForReview,
  listSessionBotReactions,
  toggleBotMessageReaction,
} from './db-bot-reactions'

const spec: BotSpec = {
  version: 1,
  name: 'Main',
  description: 'Manages bots.',
  runtime: { harnessId: 'claude' },
  computer: { kind: 'host' },
}

let db: Database.Database

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  insertBotRow({ id: 'b1', slug: 'main', name: 'Main', isMain: true, spec, homePath: '/bots/main' })
})

describe('db-bot-reactions', () => {
  it('toggles reactions on and off and persists them per session', () => {
    const added = toggleBotMessageReaction({
      botId: 'b1',
      sessionId: 's1',
      messageId: 'm1',
      emoji: '👍',
      messageExcerpt: 'Great summary with clear steps.',
    })
    expect(added.added).toBe(true)
    expect(added.reactions).toHaveLength(1)
    expect(added.reactions[0]).toMatchObject({
      botId: 'b1',
      sessionId: 's1',
      messageId: 'm1',
      emoji: '👍',
      messageExcerpt: 'Great summary with clear steps.',
    })

    expect(listSessionBotReactions('s1')).toHaveLength(1)
    expect(listRecentBotReactionsForReview('b1', 's1')).toHaveLength(1)

    const removed = toggleBotMessageReaction({
      botId: 'b1',
      sessionId: 's1',
      messageId: 'm1',
      emoji: '👍',
    })
    expect(removed.added).toBe(false)
    expect(removed.reactions).toEqual([])
    expect(listSessionBotReactions('s1')).toEqual([])
  })

  it('keeps at most one reaction per actor while allowing multiple actors per message', () => {
    toggleBotMessageReaction({
      botId: 'b1',
      sessionId: 's1',
      messageId: 'm1',
      emoji: '👍',
      reactorKind: 'user',
      reactorId: 'user',
      mode: 'set',
    })
    toggleBotMessageReaction({
      botId: 'b1',
      sessionId: 's1',
      messageId: 'm1',
      emoji: '❤️',
      reactorKind: 'bot',
      reactorId: 'b1',
      reactorName: 'Main',
      mode: 'set',
    })
    toggleBotMessageReaction({
      botId: 'b1',
      sessionId: 's1',
      messageId: 'm1',
      emoji: '🎉',
      reactorKind: 'user',
      reactorId: 'user',
      mode: 'set',
    })

    const all = listSessionBotReactions('s1')
    expect(all).toHaveLength(2)
    expect(all.find((r) => r.reactorKind === 'user')?.emoji).toBe('🎉')
    expect(all.find((r) => r.reactorKind === 'bot')?.emoji).toBe('❤️')
  })
})
