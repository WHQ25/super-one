import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { COLLABORATION_TABLES_DDL, CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock, held } = vi.hoisted(() => ({ getDbMock: vi.fn(), held: new Set<string>() }))
vi.mock('../database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../bots/bot-service', () => ({ getBotService: () => ({ holdsTurns: (sessionId: string) => held.has(sessionId) }) }))

import { collaborationWakeQueue, stopCollaborationWakes } from './collaboration-wakes'
import type { SessionManager } from './types'

let db: Database.Database
const admitted: Array<{ sessionId: string; content: string }> = []

function host(): SessionManager {
  const session = (sessionId: string) => ({
    activityStatus: () => 'idle',
    isStreaming: () => false,
    getPendingInteractions: () => [],
    snapshot: {},
    cwd: '/tmp',
    admitTaskNotification: async (content: string, options: { onInputAccepted?: () => void }) => {
      admitted.push({ sessionId, content })
      options.onInputAccepted?.()
    },
  })
  return { getSession: (id: string) => session(id), resumeSession: (id: string) => session(id), onAny: () => () => {} } as unknown as SessionManager
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  db = memorySqlite(`${CORE_TABLES_DDL}\n${COLLABORATION_TABLES_DDL}`)
  getDbMock.mockReturnValue(db)
  admitted.length = 0
  held.clear()
})

afterEach(() => { stopCollaborationWakes() })

describe('wakes for a bot that may not run', () => {
  it('wait while the bot is paused and are delivered when it is resumed', async () => {
    const queue = collaborationWakeQueue(host())
    held.add('home-thread')
    queue.enqueue('home-thread', 'child-finished', 'Your work session finished.')
    queue.enqueue('other-session', 'note', 'Someone else is told at once.')
    queue.start()
    await settle()
    // The paused bot takes no turn; nothing of its queue is lost and nobody else waits for it.
    expect(admitted).toEqual([{ sessionId: 'other-session', content: 'Someone else is told at once.' }])

    held.delete('home-thread')
    queue.start()
    await settle()
    expect(admitted.at(-1)).toEqual({ sessionId: 'home-thread', content: 'Your work session finished.' })
    expect(admitted).toHaveLength(2)
  })
})
