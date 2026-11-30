import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))

import { ensureBotsSchema } from '../db-bots'
import { watchBotList } from '../session-list-watch'
import { BotService, MAIN_BOT_SOUL, type BotServiceDeps } from './bot-service'
import { botRuntimeOnHarness, type BotSpec } from '@superone/shared/bot'

let db: Database.Database
let home: string
let enabled: boolean
const live = new Map<string, { isStreaming: () => boolean; getPendingInteractions: () => unknown[]; projectPath?: string }>()
const disposed: string[] = []

const rotations: Array<[string, string]> = []

function service(overrides: Partial<BotServiceDeps> = {}): BotService {
  return new BotService({
    afterRotate: (_botId, from, to) => { rotations.push([from, to]) },
    superoneHome: () => home,
    isEnabled: () => enabled,
    defaultHarness: () => 'codex',
    getSession: (id) => live.get(id) ?? null,
    disposeSession: async (id) => { disposed.push(id) },
    ...overrides,
  })
}

const spec: BotSpec = { version: 1, name: 'CI', description: 'Watches CI.', runtime: { harnessId: 'claude', model: 'opus' }, computer: { kind: 'host' } }

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bots-'))
  enabled = true
  live.clear()
  disposed.length = 0
})

afterEach(() => { rmSync(home, { recursive: true, force: true }) })

describe('BotService', () => {
  it('seeds the main bot once, only when enabled, with a soul', () => {
    enabled = false
    expect(service().ensureMainBot()).toBeNull()
    enabled = true
    const main = service().ensureMainBot()!
    expect(service().ensureMainBot()!.id).toBe(main.id)
    expect(main).toMatchObject({ isMain: true, spec: { runtime: { harnessId: 'codex' } } })
    expect(readFileSync(join(main.homePath!, 'SOUL.md'), 'utf8')).toBe(`${MAIN_BOT_SOUL.trim()}\n`)
    expect(JSON.parse(readFileSync(join(main.homePath!, 'bot.json'), 'utf8')).name).toBe('SuperBot')
  })

  it('gives every bot a slug of its own, and repairs slugs that older bots share', () => {
    const bots = service()
    const slugs = ['测试', '文档', 'Docs', 'docs!'].map((name) => bots.create({ spec: { ...spec, name } }).slug)
    expect(slugs).toEqual(['bot', 'bot-2', 'docs', 'docs-2'])
    db.prepare("UPDATE bots SET slug = 'bot' WHERE slug = 'bot-2'").run()
    bots.ensureMainBot()
    expect(bots.list().filter((bot) => !bot.isMain).map((bot) => bot.slug).sort()).toEqual(['bot', 'bot-2', 'docs', 'docs-2'])
  })

  it('disables a bot whose harness is switched off, until it is enabled or the bot moves to another harness', async () => {
    const off = new Set<string>(['claude'])
    const sent: string[] = []
    const bots = service({ isHarnessDisabled: (id) => off.has(id), sendToSession: async (_id, content) => { sent.push(content) } })
    const main = bots.ensureMainBot()!
    const row = bots.create({ spec: { ...spec, runtime: { harnessId: 'claude', permissionMode: 'default' } } })
    expect(bots.get(row.id)).toMatchObject({ harnessDisabled: true })
    expect(bots.canRun(row)).toBe(false)
    await expect(bots.forwardToBot(row.id, 'hello')).rejects.toThrow('its harness (claude) is switched off')
    // A bot on a node or in a sandbox runs on that computer's harness.
    expect(bots.harnessDisabled({ ...row, spec: { ...row.spec!, computer: { kind: 'remote', environmentId: 'env' } } })).toBe(false)

    // A main bot in use is not moved to another harness behind the user's back.
    bots.update(main.id, { ...main.spec!, runtime: { harnessId: 'codex', permissionMode: 'default' } })
    off.add('codex')
    expect(bots.ensureMainBot()).toMatchObject({ id: main.id, spec: { runtime: { harnessId: 'codex', permissionMode: 'default' } } })
    expect(bots.get(main.id)).toMatchObject({ harnessDisabled: true })

    off.delete('claude')
    expect(bots.get(row.id)!.harnessDisabled).toBeUndefined()
    await bots.forwardToBot(row.id, 'hello')
    expect(sent).toEqual(['hello'])
    off.add('claude')
    const moved = bots.update(row.id, { ...row.spec!, runtime: botRuntimeOnHarness(row.spec!.runtime, { harnessId: 'acp-grok', acpAgentId: 'grok' }) }).row
    expect(bots.canRun(moved)).toBe(true)
    expect(moved.spec!.runtime).toEqual({ harnessId: 'acp-grok', acpAgentId: 'grok', permissionMode: 'default' })
  })

  it('moves a main bot seeded on a disabled harness and never opened to the default harness', () => {
    const off = new Set<string>(['claude'])
    let fallback: 'claude' | 'codex' = 'claude'
    const greeted: string[] = []
    const bots = service({ isHarnessDisabled: (id) => off.has(id), defaultHarness: () => fallback, onCreated: (row) => { greeted.push(row.spec!.runtime.harnessId) } })
    expect(bots.ensureMainBot()).toMatchObject({ spec: { runtime: { harnessId: 'claude' } } })
    fallback = 'codex'
    expect(bots.ensureMainBot()).toMatchObject({ spec: { runtime: { harnessId: 'codex' } } })
    expect(greeted).toEqual(['claude', 'codex'])
  })

  it('creates the Home Thread on demand with the bot runtime and finds it again', () => {
    const bots = service()
    const row = bots.create({ spec })
    const thread = bots.ensureHomeThread(row.id)
    expect(thread.projectPath).toBe(row.homePath)
    expect(bots.ensureHomeThread(row.id).sessionId).toBe(thread.sessionId)
    expect(db.prepare('SELECT provider_id, selected_model, bot_role FROM sessions WHERE id = ?').get(thread.sessionId))
      .toEqual({ provider_id: 'claude-base', selected_model: 'opus', bot_role: 'home' })
    rotations.length = 0
    const rotated = bots.rotateHome(row.id)
    expect(rotated.sessionId).not.toBe(thread.sessionId)
    // The old thread's work sessions, messages and read positions follow the new one.
    expect(rotations).toEqual([[thread.sessionId, rotated.sessionId]])
    expect(bots.ensureHomeThread(row.id).sessionId).toBe(rotated.sessionId)
  })

  it('reports state and unread for the current Home Thread', () => {
    const bots = service()
    const row = bots.create({ spec })
    const { sessionId } = bots.ensureHomeThread(row.id)
    db.prepare('UPDATE sessions SET bot_unread = 3 WHERE id = ?').run(sessionId)
    expect(bots.get(row.id)).toMatchObject({ state: 'idle', unread: 3, homeSessionId: sessionId })
    live.set(sessionId, { isStreaming: () => true, getPendingInteractions: () => [] })
    expect(bots.get(row.id)?.state).toBe('working')
    live.set(sessionId, { isStreaming: () => true, getPendingInteractions: () => [{}] })
    expect(bots.get(row.id)?.state).toBe('waiting')
    bots.setPaused(row.id, true)
    expect(bots.get(row.id)?.state).toBe('paused')
  })

  it('rotates the Home Thread when the harness changes, and only then', () => {
    const bots = service()
    const row = bots.create({ spec })
    const first = bots.ensureHomeThread(row.id).sessionId
    expect(bots.update(row.id, { ...spec, name: 'CI 2' }).rotatedHome).toBeUndefined()
    const { rotatedHome } = bots.update(row.id, { ...spec, name: 'CI 2', runtime: { harnessId: 'codex' } })
    expect(rotatedHome?.sessionId).toBeDefined()
    expect(rotatedHome?.sessionId).not.toBe(first)
    expect(JSON.parse(readFileSync(join(row.homePath!, 'bot.json'), 'utf8')).runtime.harnessId).toBe('codex')
  })

  it('claims a session the user started in a bot home as its next Home Thread', () => {
    const bots = service()
    const row = bots.create({ spec })
    live.set('draft', { isStreaming: () => false, getPendingInteractions: () => [], projectPath: row.homePath! })
    expect(bots.sessionBot('draft')).toMatchObject({ bot: { id: row.id }, role: 'home' })
    db.prepare('INSERT INTO sessions (id, project_id, created_at) VALUES (?, ?, ?)').run('draft', row.homeProjectId, '2999-01-01T00:00:00.000Z')
    bots.claimSession('draft', row.homePath!)
    expect(bots.ensureHomeThread(row.id).sessionId).toBe('draft')
  })

  it('deletes a bot like a project: its sessions and home are kept as an archived project, never the main bot', async () => {
    const bots = service()
    const main = bots.ensureMainBot()!
    const row = bots.create({ spec })
    const { sessionId } = bots.ensureHomeThread(row.id)
    db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('repo', '/src/app', 'app', '2026-01-01')").run()
    db.prepare("INSERT INTO sessions (id, project_id, created_at, bot_id, bot_role, bot_control) VALUES ('work', 'repo', '2026-01-01', ?, 'work', 'bot')").run(row.id)
    const notified = vi.fn()
    const stop = watchBotList(notified)
    // Its work sessions leave the Home Thread while they are still the bot's.
    const detached: Array<{ ids: string[]; stillBots: boolean }> = []
    await service({ detachWorkSessions: (ids) => { detached.push({ ids, stillBots: !!bots.sessionBot('work') }) } }).delete(row.id)
    stop()
    expect(detached).toEqual([{ ids: ['work'], stillBots: true }])
    expect(disposed.sort()).toEqual([sessionId, 'work'].sort())
    expect(existsSync(row.homePath!)).toBe(true)
    expect(db.prepare('SELECT id, bot_id, bot_role, bot_control FROM sessions ORDER BY id').all().map((r) => ({ ...(r as object) })))
      .toEqual([{ id: sessionId, bot_id: null, bot_role: null, bot_control: null }, { id: 'work', bot_id: null, bot_role: null, bot_control: null }].sort((a, b) => a.id.localeCompare(b.id)))
    const homeProject = db.prepare('SELECT owner_bot_id, hidden_at FROM projects WHERE path = ?').get(row.homePath) as { owner_bot_id: string | null; hidden_at: string | null }
    expect(homeProject.owner_bot_id).toBeNull()
    expect(homeProject.hidden_at).toBeTruthy()
    expect(bots.sessionBot(sessionId, row.homePath!)).toBeNull()
    expect(bots.list().map((bot) => bot.id)).toEqual([main.id])
    expect(notified).toHaveBeenCalled()
    await expect(bots.delete(main.id)).rejects.toThrow('main bot')
  })

  it('deletes a bot\'s data too when asked, every session of it', async () => {
    const bots = service()
    const row = bots.create({ spec })
    const { sessionId } = bots.ensureHomeThread(row.id)
    db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('repo', '/src/app', 'app', '2026-01-01')").run()
    const work = db.prepare("INSERT INTO sessions (id, project_id, created_at, bot_id, bot_role, bot_control) VALUES (?, 'repo', '2026-01-01', ?, 'work', ?)")
    work.run('bots-work', row.id, 'bot')
    work.run('users-work', row.id, 'user')
    const trashed = vi.fn()
    await service({ onHomeTrashed: trashed }).delete(row.id, { deleteData: true })
    expect(existsSync(row.homePath!)).toBe(false)
    expect(trashed).toHaveBeenCalledWith(expect.objectContaining({ id: row.id }))
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toMatchObject({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM projects WHERE path = ?').get(row.homePath)).toMatchObject({ n: 0 })
    expect(disposed.sort()).toEqual([sessionId, 'bots-work', 'users-work'].sort())
  })

  it('imports a moved bot with its files, under a free name', async () => {
    const bots = service()
    const original = bots.create({ spec, soul: 'From the old machine.' })
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(join(original.homePath!, 'memory'), { recursive: true })
    writeFileSync(join(original.homePath!, 'memory', 'deploy.md'), 'x')
    const imported = bots.importBot(spec, original.homePath!)
    expect(imported.name).toBe('CI (2)')
    expect(imported.id).not.toBe(original.id)
    expect(readFileSync(join(imported.homePath!, 'SOUL.md'), 'utf8')).toBe('From the old machine.\n')
    expect(readFileSync(join(imported.homePath!, 'memory', 'deploy.md'), 'utf8')).toBe('x')
    expect(JSON.parse(readFileSync(join(imported.homePath!, 'bot.json'), 'utf8')).name).toBe('CI (2)')
  })

  it('invokes onCreated for new bots and skips it for imported bots', () => {
    const created: string[] = []
    const bots = new BotService({
      onCreated: (row) => { created.push(row.id) },
      superoneHome: () => home,
      isEnabled: () => true,
      defaultHarness: () => 'codex',
      getSession: (id) => live.get(id) ?? null,
      disposeSession: async (id) => { disposed.push(id) },
    })
    const row = bots.create({ spec })
    expect(created).toEqual([row.id])
    const imported = bots.importBot(spec, row.homePath!)
    expect(created).toEqual([row.id])
    expect(imported.id).not.toBe(row.id)
  })

  it('includes latest assistant reply preview from live or saved messages', () => {
    db.exec('CREATE TABLE chat_messages (id TEXT, session_id TEXT, sort_order INTEGER, role TEXT, status TEXT, content_json TEXT, provider_id TEXT)')
    const bots = service()
    const row = bots.create({ spec })
    const { sessionId } = bots.ensureHomeThread(row.id)
    db.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'm1',
      sessionId,
      0,
      'assistant',
      'complete',
      JSON.stringify([{ type: 'text', text: 'Hi!   I am CI Watcher.\nReady to help.' }]),
      'claude',
    )
    expect(bots.get(row.id)?.lastReplyPreview).toBe('Hi! I am CI Watcher. Ready to help.')
  })
})
