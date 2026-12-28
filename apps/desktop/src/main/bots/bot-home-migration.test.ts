import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotHomePrincipal } from '@superone/shared/bot-home'
import { ensureBotHomeSchema } from '../db/db-bot-home'
import { BotHomeService, type BotHomeHostContext, type LegacyHomeMessageInput } from './bot-home-service'

const desktopPrincipal: BotHomePrincipal = {
  principalId: 'desktop:owner',
  kind: 'desktop_window',
  connectionId: 'window:1',
  windowId: '1',
}

const phonePrincipal: BotHomePrincipal = {
  principalId: 'phone:fp-1',
  kind: 'paired_phone',
  connectionId: 'phone:dev-1',
  deviceId: 'dev-1',
}

describe('Bot Home upgrade and lifecycle verification (M9)', () => {
  const temps: string[] = []
  const dbs: Database.Database[] = []

  afterEach(() => {
    for (const db of dbs.splice(0)) {
      try { db.close() } catch { continue }
    }
    for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  function openBaselineDb() {
    const dir = mkdtempSync(join(tmpdir(), 'superone-m9-'))
    temps.push(dir)
    const dbPath = join(dir, 'superone.db')
    const db = new Database(dbPath)
    dbs.push(db)
    db.exec(`
      CREATE TABLE bots (id TEXT PRIMARY KEY, name TEXT NOT NULL, home_path TEXT NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, bot_id TEXT, bot_role TEXT, title TEXT);
      CREATE TABLE chat_messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL);
    `)
    db.prepare('INSERT INTO bots (id, name, home_path) VALUES (?, ?, ?)').run('bot-empty', 'Empty Bot', join(dir, 'empty'))
    db.prepare('INSERT INTO bots (id, name, home_path) VALUES (?, ?, ?)').run('bot-hist', 'History Bot', join(dir, 'hist'))
    db.prepare('INSERT INTO bots (id, name, home_path) VALUES (?, ?, ?)').run('bot-node', 'Node Bot', join(dir, 'node'))
    db.prepare('INSERT INTO sessions (id, bot_id, bot_role, title) VALUES (?, ?, ?, ?)').run('s-old-1', 'bot-hist', 'home', 'Old Home 1')
    db.prepare('INSERT INTO sessions (id, bot_id, bot_role, title) VALUES (?, ?, ?, ?)').run('s-old-2', 'bot-hist', 'home', 'Old Home 2')
    db.prepare('INSERT INTO chat_messages (id, session_id, role, content) VALUES (?, ?, ?, ?)').run('m1', 's-old-1', 'user', 'Design v1')
    db.prepare('INSERT INTO chat_messages (id, session_id, role, content) VALUES (?, ?, ?, ?)').run('m2', 's-old-1', 'assistant', 'Here is design v1')
    return { dir, dbPath, db }
  }

  it('upgrades empty, multi-session, and node-bound bots idempotently, deduplicates excerpts, preserves baseline tables and settles pending interactions once', async () => {
    const { dir, dbPath, db } = openBaselineDb()
    ensureBotHomeSchema(db)

    const bots = new Map<string, BotHomeHostContext>([
      ['bot-empty', { botId: 'bot-empty', projectPath: join(dir, 'empty'), environmentId: 'local' }],
      ['bot-hist', { botId: 'bot-hist', projectPath: join(dir, 'hist'), environmentId: 'local', legacySessionId: 's-old-2' }],
      ['bot-node', { botId: 'bot-node', projectPath: join(dir, 'node'), environmentId: 'node-1', legacySessionId: 's-node-1' }],
    ])
    const service = new BotHomeService({
      db: () => db,
      resolveBot: (id) => bots.get(id) ?? null,
    })

    const emptyOpen = service.openHome('bot-empty', desktopPrincipal)
    expect(emptyOpen.unreadCount).toBe(0)
    expect(service.readHome({ botId: 'bot-empty' }, phonePrincipal).entries).toHaveLength(0)

    const legacyMessages: LegacyHomeMessageInput[] = [
      { environmentId: 'local', sessionId: 's-old-1', messageId: 'm1', role: 'user', text: 'Design v1', createdAt: '2026-12-20T00:00:00Z' },
      { environmentId: 'local', sessionId: 's-old-1', messageId: 'm2', role: 'assistant', text: 'Here is design v1', createdAt: '2026-12-20T00:00:05Z', artifacts: [{ artifactId: 'a1', kind: 'file', label: 'design-v1.html', path: '/tmp/design-v1.html' }] },
      { environmentId: 'local', sessionId: 's-old-2', messageId: 'm-excerpt', role: 'system', text: 'Earlier summary', createdAt: '2026-12-21T00:00:00Z', isPredecessorExcerpt: true },
      { environmentId: 'local', sessionId: 's-old-2', messageId: 'm3', role: 'user', text: 'Continue with mobile chart', createdAt: '2026-12-21T00:00:10Z' },
    ]

    const partial = service.migrateLegacyHomeSessions({
      botId: 'bot-hist',
      messages: legacyMessages.slice(0, 2),
      pendingInteractions: [{ questionId: 'q-legacy-1', sessionId: 's-old-2', prompt: 'Approve production deploy?', options: ['Approve', 'Deny'], createdAt: '2026-12-21T00:00:12Z' }],
      readPosition: { principalId: desktopPrincipal.principalId, lastPosition: 2 },
    })
    expect(partial.importedEntries).toBe(2)
    expect(partial.importedInteractions).toBe(1)

    const resumed = service.migrateLegacyHomeSessions({
      botId: 'bot-hist',
      messages: legacyMessages,
      pendingInteractions: [{ questionId: 'q-legacy-1', sessionId: 's-old-2', prompt: 'Approve production deploy?', options: ['Approve', 'Deny'], createdAt: '2026-12-21T00:00:12Z' }],
      readPosition: { principalId: desktopPrincipal.principalId, lastPosition: 2 },
    })
    expect(resumed.importedEntries).toBe(1)
    expect(resumed.skippedEntries).toBe(3)
    expect(resumed.importedInteractions).toBe(0)

    const rerun = service.migrateLegacyHomeSessions({
      botId: 'bot-hist',
      messages: legacyMessages,
    })
    expect(rerun.importedEntries).toBe(0)

    const desktopView = service.readHome({ botId: 'bot-hist' }, desktopPrincipal)
    const phoneView = service.readHome({ botId: 'bot-hist' }, phonePrincipal)
    expect(desktopView.entries.map((e) => e.text)).toEqual(['Design v1', 'Here is design v1', 'Continue with mobile chart'])
    expect(phoneView.entries.map((e) => e.entryId)).toEqual(desktopView.entries.map((e) => e.entryId))
    expect(desktopView.entries[1]?.artifacts?.[0]?.label).toBe('design-v1.html')
    expect(desktopView.pendingInteractions).toHaveLength(1)

    const settled = await service.replyInteraction({ botId: 'bot-hist', questionId: 'q-legacy-1', answer: 'Approve' }, phonePrincipal)
    expect(settled.settled).toBe(true)
    await expect(
      service.replyInteraction({ botId: 'bot-hist', questionId: 'q-legacy-1', answer: 'Deny' }, desktopPrincipal),
    ).rejects.toThrow(/already/)

    bots.set('bot-node', { botId: 'bot-node', projectPath: join(dir, 'node'), environmentId: 'node-2', legacySessionId: 's-node-1' })
    const movedOpen = service.openHome('bot-node', desktopPrincipal)
    expect(movedOpen.home.environmentId).toBe('node-2')

    db.close()
    const baselineCheck = new Database(dbPath)
    dbs.push(baselineCheck)
    const baselineBots = baselineCheck.prepare('SELECT id FROM bots ORDER BY id').all() as Array<{ id: string }>
    const baselineMsgs = baselineCheck.prepare('SELECT id FROM chat_messages ORDER BY id').all() as Array<{ id: string }>
    expect(baselineBots.map((b) => b.id)).toEqual(['bot-empty', 'bot-hist', 'bot-node'])
    expect(baselineMsgs.map((m) => m.id)).toEqual(['m1', 'm2'])

    ensureBotHomeSchema(baselineCheck)
    const afterUpgrade = new BotHomeService({
      db: () => baselineCheck,
      resolveBot: (id) => bots.get(id) ?? null,
    })
    expect(afterUpgrade.readHome({ botId: 'bot-hist' }, desktopPrincipal).entries).toHaveLength(3)
  })
})
