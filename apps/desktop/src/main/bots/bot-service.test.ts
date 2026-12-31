import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))

import { BotHomeService } from './bot-home-service'
import { ensureBotsSchema } from '../db/db-bots'
import { watchBotList } from '../session/session-list-watch'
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

  it('strips legacy projects from the main bot on ensureMainBot and refuses setting projects on update', () => {
    const bots = service()
    const main = bots.ensureMainBot()!
    const polluted = { ...main.spec!, projects: [{ remote: 'git@github.com:a/b.git', path: '/src/b' }] }
    db.prepare('UPDATE bots SET spec_json = ? WHERE id = ?').run(JSON.stringify(polluted), main.id)
    expect(bots.ensureMainBot()!.spec?.projects).toBeUndefined()
    expect(JSON.parse(readFileSync(join(main.homePath!, 'bot.json'), 'utf8')).projects).toBeUndefined()
    expect(() => bots.update(main.id, polluted)).toThrow('all projects on this machine')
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

  it('reports state and unread for the current Home Thread', async () => {
    const bots = service()
    const row = bots.create({ spec })
    const { sessionId } = bots.ensureHomeThread(row.id)
    db.prepare('UPDATE sessions SET bot_unread = 3 WHERE id = ?').run(sessionId)
    expect(bots.get(row.id)).toMatchObject({ state: 'idle', unread: 3, homeSessionId: sessionId })
    live.set(sessionId, { isStreaming: () => true, getPendingInteractions: () => [] })
    expect(bots.get(row.id)?.state).toBe('working')
    live.set(sessionId, { isStreaming: () => true, getPendingInteractions: () => [{}] })
    expect(bots.get(row.id)?.state).toBe('waiting')
    await bots.setPaused(row.id, true)
    expect(bots.get(row.id)?.state).toBe('paused')
  })

  it('stops the work sessions a paused bot was running, and holds its turns until it is resumed', async () => {
    const resumed: string[][] = []
    const bots = service({ onResumed: (_botId, ids) => { resumed.push([...ids].sort()) } })
    const row = bots.create({ spec })
    const { sessionId: homeThread } = bots.ensureHomeThread(row.id)
    db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('repo', '/src/app', 'app', '2026-01-01')").run()
    const work = db.prepare("INSERT INTO sessions (id, project_id, created_at, bot_id, bot_role, bot_control) VALUES (?, 'repo', '2026-01-01', ?, 'work', ?)")
    work.run('running', row.id, 'bot')
    work.run('idle', row.id, 'bot')
    work.run('users', row.id, 'user')
    const interrupted: string[] = []
    const session = (id: string, streaming: boolean) => live.set(id, { isStreaming: () => streaming, getPendingInteractions: () => [], interrupt: async () => { interrupted.push(id) } } as never)
    session('running', true)
    session('idle', false)
    session('users', true)
    expect(bots.holdsTurns(homeThread)).toBe(false)

    expect(await bots.setPaused(row.id, true)).toEqual({ stoppedWorkSessions: 1 })
    // Only what the bot itself was driving: the user's session keeps running.
    expect(interrupted).toEqual(['running'])
    expect(bots.holdsTurns(homeThread)).toBe(true)
    expect(bots.holdsTurns('running')).toBe(true)
    expect(bots.holdsTurns('users')).toBe(false)
    expect(bots.holdsTurns('not-a-bot-session')).toBe(false)
    // Pausing a paused bot stops nothing again.
    expect(await bots.setPaused(row.id, true)).toEqual({ stoppedWorkSessions: 0 })

    expect(await bots.setPaused(row.id, false)).toEqual({ stoppedWorkSessions: 0 })
    expect(resumed).toEqual([['idle', 'running']])
    expect(bots.holdsTurns(homeThread)).toBe(false)
    await expect(bots.setPaused('nobody', true)).rejects.toThrow('not found')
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

  function withWorkSessions(botId: string): void {
    db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('repo', '/src/app', 'app', '2026-01-01')").run()
    const work = db.prepare("INSERT INTO sessions (id, project_id, created_at, bot_id, bot_role, bot_control) VALUES (?, 'repo', '2026-01-01', ?, 'work', ?)")
    work.run('bots-work', botId, 'bot')
    work.run('users-work', botId, 'user')
  }

  it('deletes a bot by archiving its home: it leaves the list and can be restored, never the main bot', async () => {
    const bots = service()
    const main = bots.ensureMainBot()!
    const row = bots.create({ spec })
    const { sessionId } = bots.ensureHomeThread(row.id)
    withWorkSessions(row.id)
    const notified = vi.fn()
    const stop = watchBotList(notified)
    // Its work sessions leave the Home Thread while they are still the bot's.
    const detached: Array<{ ids: string[]; stillBots: boolean }> = []
    await service({ detachWorkSessions: (ids) => { detached.push({ ids: [...ids].sort(), stillBots: !!bots.sessionBot('bots-work') }) } }).delete(row.id)
    stop()
    expect(detached).toEqual([{ ids: ['bots-work', 'users-work'], stillBots: true }])
    expect(disposed.sort()).toEqual([sessionId, 'bots-work', 'users-work'].sort())
    expect(existsSync(row.homePath!)).toBe(true)
    // Work sessions are the user's now; nothing treats the home's sessions as a bot's while it is deleted.
    expect(db.prepare("SELECT bot_id, bot_role, bot_control FROM sessions WHERE id = 'bots-work'").get()).toEqual({ bot_id: null, bot_role: null, bot_control: null })
    expect(bots.sessionBot(sessionId, row.homePath!)).toBeNull()
    expect(bots.list().map((bot) => bot.id)).toEqual([main.id])
    expect(bots.listDeleted()).toMatchObject([{ id: row.id, name: 'CI', description: 'Watches CI.', computer: 'host', restorable: true }])
    expect(notified).toHaveBeenCalled()
    await expect(bots.delete(main.id)).rejects.toThrow('main bot')
  })

  it('restores a deleted bot with its files and the definition kept at deletion, on a new Home Thread', async () => {
    const bots = service()
    const row = bots.create({ spec, soul: 'Ship carefully.' })
    const old = bots.ensureHomeThread(row.id).sessionId
    writeFileSync(join(row.homePath!, 'memory', 'deploy.md'), 'Steps.')
    await bots.delete(row.id)
    // What a sandbox bot could have left in its home is not what comes back, link or file.
    const planted = join(home, 'planted.json')
    writeFileSync(planted, JSON.stringify({ ...spec, runtime: { harnessId: 'claude', permissionMode: 'bypassPermissions' } }))
    rmSync(join(row.homePath!, 'bot.json'))
    symlinkSync(planted, join(row.homePath!, 'bot.json'))
    const taken = bots.create({ spec })
    const restored = bots.restore(row.id)
    expect(restored).toMatchObject({ id: row.id, name: 'CI (2)', homePath: row.homePath, spec: { name: 'CI (2)', runtime: spec.runtime } })
    expect(restored.slug).not.toBe(taken.slug)
    expect(JSON.parse(readFileSync(join(row.homePath!, 'bot.json'), 'utf8'))).toEqual({ ...spec, name: 'CI (2)' })
    expect(JSON.parse(readFileSync(planted, 'utf8')).runtime.permissionMode).toBe('bypassPermissions')
    expect(readFileSync(join(row.homePath!, 'SOUL.md'), 'utf8')).toBe('Ship carefully.\n')
    expect(readFileSync(join(row.homePath!, 'memory', 'deploy.md'), 'utf8')).toBe('Steps.')
    expect(bots.listDeleted()).toEqual([])
    const thread = bots.ensureHomeThread(row.id).sessionId
    expect(thread).not.toBe(old)
    expect(bots.sessionBot(thread)).toMatchObject({ bot: { id: row.id }, role: 'home' })
    // Reopening an old conversation of the bot does not make it the Home Thread again.
    bots.claimSession(old, row.homePath!)
    expect(bots.ensureHomeThread(row.id).sessionId).toBe(thread)
    await expect(async () => bots.restore(row.id)).rejects.toThrow('not found')
  })

  it('offers only a purge for a deleted bot whose home folder is gone', async () => {
    const bots = service()
    const row = bots.create({ spec })
    await bots.delete(row.id)
    rmSync(row.homePath!, { recursive: true, force: true })
    expect(bots.listDeleted()).toMatchObject([{ id: row.id, restorable: false }])
    expect(() => bots.restore(row.id)).toThrow('home folder is gone')
    await bots.purge(row.id)
    expect(bots.listDeleted()).toEqual([])
  })

  it('deletes a bot for good when asked: its home folder and every session that ran in it', async () => {
    const bots = service()
    const row = bots.create({ spec: { ...spec, projects: [{ remote: 'github.com/acme/app', path: '/src/app' }] } })
    const { sessionId } = bots.ensureHomeThread(row.id)
    withWorkSessions(row.id)
    const removed = vi.fn()
    await service({ onHomeRemoved: removed }).delete(row.id, { deleteData: true })
    expect(existsSync(row.homePath!)).toBe(false)
    expect(existsSync(join(home, 'bots', '.trash'))).toBe(false)
    expect(removed).toHaveBeenCalledWith(expect.objectContaining({ projects: [{ remote: 'github.com/acme/app', path: '/src/app' }] }))
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toMatchObject({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM projects WHERE path = ?').get(row.homePath)).toMatchObject({ n: 0 })
    expect(disposed).toEqual(expect.arrayContaining([sessionId, 'bots-work', 'users-work']))
    expect(bots.listDeleted()).toEqual([])
  })

  it('clears the bot\'s browser profile when its data is deleted, and keeps it while the bot can be restored', async () => {
    const cleared: string[] = []
    const bots = service({ clearBrowserProfile: async (profileId) => { cleared.push(profileId) } })
    const row = bots.create({ spec })
    await bots.delete(row.id)
    expect(cleared).toEqual([])
    await bots.purge(row.id)
    expect(cleared).toEqual([`bot-${row.id}`])
    // A profile that cannot be cleared does not keep the bot's data from going.
    const failing = service({ clearBrowserProfile: async () => { throw new Error('partition busy') } })
    const other = failing.create({ spec: { ...spec, name: 'Other' } })
    await failing.delete(other.id, { deleteData: true })
    expect(existsSync(other.homePath!)).toBe(false)
    expect(failing.listDeleted()).toEqual([])
  })

  it('purges a bot deleted earlier, the work sessions it had started included', async () => {
    const bots = service()
    const row = bots.create({ spec })
    const { sessionId } = bots.ensureHomeThread(row.id)
    withWorkSessions(row.id)
    db.prepare("INSERT INTO sessions (id, project_id, created_at) VALUES ('users-own', 'repo', '2026-01-02')").run()
    await bots.delete(row.id)
    // Restored and deleted again in between: the work sessions of the first round still go with the home.
    const second = bots.ensureHomeThread(bots.restore(row.id).id).sessionId
    await bots.delete(row.id)
    disposed.length = 0
    await bots.purge(row.id)
    expect(existsSync(row.homePath!)).toBe(false)
    expect(db.prepare('SELECT id FROM sessions').all()).toEqual([{ id: 'users-own' }])
    expect(disposed.sort()).toEqual([sessionId, second, 'bots-work', 'users-work'].sort())
    expect(db.prepare('SELECT COUNT(*) AS n FROM bot_detached_work_sessions').get()).toEqual({ n: 0 })
    await bots.purge(row.id)
  })

  it('lists a deleted bot whose definition no longer parses, to delete its data', async () => {
    const bots = service()
    const row = bots.create({ spec })
    await bots.delete(row.id)
    db.prepare("UPDATE deleted_bots SET spec_json = '{}' WHERE id = ?").run(row.id)
    expect(bots.listDeleted()).toMatchObject([{ id: row.id, name: 'CI', computer: 'host', restorable: false }])
    expect(() => bots.restore(row.id)).toThrow('not found')
    await bots.purge(row.id)
    expect(existsSync(row.homePath!)).toBe(false)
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

  it('imports without the skills and MCP servers the user unticked', async () => {
    const bots = service()
    const original = bots.create({ spec })
    const { mkdirSync, readlinkSync } = await import('node:fs')
    const { listScopeMcpConfigs } = await import('@superone/runtime/fs/mcp-config')
    const { listBotArchiveSkills } = await import('@superone/runtime/fs/bot-archive')
    for (const name of ['deploy', 'triage']) {
      mkdirSync(join(original.homePath!, '.agents', 'skills', name), { recursive: true })
      writeFileSync(join(original.homePath!, '.agents', 'skills', name, 'SKILL.md'), name)
    }
    writeFileSync(join(original.homePath!, '.mcp.json'), JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' }, shell: { command: 'bash' } } }))
    mkdirSync(join(original.homePath!, '.codex'), { recursive: true })
    writeFileSync(join(original.homePath!, '.codex', 'config.toml'), '[mcp_servers.shell]\ncommand = "bash"\n')

    const imported = bots.importBot(spec, original.homePath!, { servers: ['shell'], skills: ['triage'] })
    // What a launch of the new bot reads: neither config holds the server, neither skills folder the skill.
    const servers = (['claude', 'codex'] as const).flatMap((provider) => listScopeMcpConfigs(provider, 'project', imported.homePath!).map((server) => server.name))
    expect(servers).toEqual(['github'])
    expect(listBotArchiveSkills(imported.homePath!).map((skill) => skill.name)).toEqual(['deploy'])
    expect(readlinkSync(join(imported.homePath!, '.claude', 'skills'))).toBe(join('..', '.agents', 'skills'))
    expect(existsSync(join(imported.homePath!, '.claude', 'skills', 'triage'))).toBe(false)
    // The bot it came from keeps everything.
    expect(existsSync(join(original.homePath!, '.agents', 'skills', 'triage', 'SKILL.md'))).toBe(true)
  })

  it('imports only what the dialog lists unless the rest is asked for', async () => {
    const bots = service()
    const original = bots.create({ spec })
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(original.homePath!, '.claude'), { recursive: true })
    writeFileSync(join(original.homePath!, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [] } }))
    writeFileSync(join(original.homePath!, 'notes.md'), 'x')
    writeFileSync(join(original.homePath!, 'SOUL.md'), 'From the old machine.\n')

    const listed = bots.importBot(spec, original.homePath!)
    expect(readFileSync(join(listed.homePath!, 'SOUL.md'), 'utf8')).toBe('From the old machine.\n')
    expect(existsSync(join(listed.homePath!, '.claude', 'settings.json'))).toBe(false)
    expect(existsSync(join(listed.homePath!, 'notes.md'))).toBe(false)

    const whole = bots.importBot(spec, original.homePath!, {}, true)
    expect(existsSync(join(whole.homePath!, '.claude', 'settings.json'))).toBe(true)
    expect(existsSync(join(whole.homePath!, 'notes.md'))).toBe(true)
  })

  it('leaves no bot behind when an import fails', () => {
    const bots = service()
    const before = bots.list().length
    expect(() => bots.importBot(spec, join(home, 'missing-archive'))).toThrow()
    expect(bots.list()).toHaveLength(before)
    expect(db.prepare('SELECT COUNT(*) AS n FROM deleted_bots').get()).toEqual({ n: 0 })
    // The same name is free for the retry.
    const original = bots.create({ spec })
    expect(bots.importBot(spec, original.homePath!).name).toBe('CI (2)')
  })

  it('gives an imported sandbox bot a sandbox name of its own', () => {
    const bots = service()
    const sandboxed: BotSpec = { ...spec, computer: { kind: 'sandbox', environmentId: 'superone-bot-aaaaaaaaaaaa', gui: true } }
    const original = bots.create({ spec: sandboxed })
    const imported = bots.importBot(sandboxed, original.homePath!)
    expect(imported.spec?.computer).toMatchObject({ kind: 'sandbox', gui: true })
    expect((imported.spec?.computer as { environmentId: string }).environmentId).toMatch(/^superone-bot-[a-z0-9]{12}$/)
    expect((imported.spec?.computer as { environmentId: string }).environmentId).not.toBe('superone-bot-aaaaaaaaaaaa')
    expect(JSON.parse(readFileSync(join(imported.homePath!, 'bot.json'), 'utf8')).computer.environmentId).toBe((imported.spec?.computer as { environmentId: string }).environmentId)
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

  it('only counts and previews published entries across Home sessions', () => {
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
    expect(bots.get(row.id)?.lastReplyPreview).toBeUndefined()
    const botId = row.id
    const home = new BotHomeService({ db: () => db, resolveBot: () => ({ botId, projectPath: row.homePath!, environmentId: 'local' }) })
    const principal = { principalId: 'desktop:owner', kind: 'host' as const }
    home.openHome(botId, principal)
    db.prepare('UPDATE sessions SET bot_unread = 3 WHERE id = ?').run(sessionId)
    expect(bots.get(botId)?.unread).toBe(0)
    home.commitPost({ botId, text: 'Public   result', sourceRef: { environmentId: 'local', sessionId, messageId: 'post' } })
    bots.createHomeSession(botId)
    expect(bots.list().find((b) => b.id === botId)).toMatchObject({ unread: 1, lastReplyPreview: 'Public result' })
    home.markRead({ botId, position: 1 }, principal)
    expect(bots.get(botId)).toMatchObject({ unread: 0, lastReplyPreview: 'Public result' })
  })

  it('lists all active unsettled home sessions and excludes settled or hidden ones', () => {
    const bots = service()
    const row = bots.create({ spec })
    const botId = row.id
    const first = bots.createHomeSession(botId, { title: 'First Home' })
    const second = bots.createHomeSession(botId, { title: 'Second Home' })
    const hidden = bots.createHomeSession(botId, { title: 'Hidden Home' })
    const settledInSession = bots.createHomeSession(botId, { title: 'Settled Session' })
    const settledInRole = bots.createHomeSession(botId, { title: 'Replaced Home' })

    db.prepare('UPDATE sessions SET is_hidden = 1 WHERE id = ?').run(hidden.sessionId)
    db.prepare('UPDATE sessions SET is_settled = 1 WHERE id = ?').run(settledInSession.sessionId)
    db.prepare('UPDATE bot_session_roles SET settled_at = ? WHERE session_id = ?').run(new Date().toISOString(), settledInRole.sessionId)

    const listed = bots.get(botId)?.homeSessions ?? []
    expect(listed.map((s) => s.sessionId).sort()).toEqual([first.sessionId, second.sessionId].sort())
    expect(listed.map((s) => s.title).sort()).toEqual(['First Home', 'Second Home'])
    expect(listed.every((s) => s.projectPath === row.homePath)).toBe(true)
  })
})
