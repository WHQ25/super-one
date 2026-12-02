import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { ChatMessage } from '@superone/shared/agent-types'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))

import { ensureBotsSchema, homeThreadUnread, insertBotRow, markBotSession } from '../db/db-bots'
import { botRunSummary as runSummary } from '@superone/shared/bot'
import { postRunResult, takeDigestContext } from './bot-results'
import type { BotService } from './bot-service'

let db: Database.Database

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
})

const reply = (text: string): ChatMessage => ({ id: text, role: 'assistant', status: 'complete', content: [{ type: 'text', text }], createdAt: '', providerId: 'claude' })

describe('bot results', () => {
  it('summarizes the run\'s last reply', () => {
    expect(runSummary([reply('first'), reply('All green.\n\nNothing to do.')])).toBe('All green. Nothing to do.')
    expect(runSummary([])).toBe('The run ended without a reply.')
    expect(runSummary([reply('x'.repeat(50))], 10)).toBe(`${'x'.repeat(9)}…`)
  })

  it('posts a card to the Home Thread, counts it unread, and hands its digest to the next turn once', () => {
    const bot = insertBotRow({ id: 'b1', slug: 'ci', name: 'CI', isMain: false, homePath: '/bots/b1', spec: { version: 1, name: 'CI', description: 'ci', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } } })
    db.prepare('INSERT INTO sessions (id, project_id, created_at) VALUES (?, ?, ?)').run('home', bot.homeProjectId, '2026-01-01')
    markBotSession('home', { botId: 'b1', role: 'home' })
    const appended: ChatMessage[] = []
    const session = { appendTranscriptMessage: (message: ChatMessage) => appended.push(message) }
    postRunResult(
      { sessions: { getSession: () => session, resumeSession: () => session } as never, bots: { ensureHomeThread: () => ({ sessionId: 'home' }) } as unknown as BotService },
      { bot, automationId: 'r1', name: 'Nightly', status: 'completed', runSessionId: 'run-1', summary: 'All green.' },
    )
    expect(appended[0]).toMatchObject({ providerId: 'system', metadata: { botNotice: { kind: 'result', name: 'Nightly', runSessionId: 'run-1' } } })
    expect(homeThreadUnread().get('b1')?.unread).toBe(1)
    expect(takeDigestContext('b1')).toContain('- [completed] (session run-1): Nightly: All green.')
    expect(takeDigestContext('b1')).toBeUndefined()
  })
})
