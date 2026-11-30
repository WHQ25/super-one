import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))

import type { BotSpec } from '@superone/shared/bot'
import { ensureBotsSchema, getBotRow, incrementBotNodeUnread } from '../db-bots'
import { setBotNotifier, notifyUserFromNode } from '../mcp/bot-notify-tools'
import { configureBotService, _resetBotServiceForTests, type BotService } from './bot-service'
import { createNodeBotRoutine, ensureBotNodeSession, listNodeBotRoutines, observeNodeBotActivity, setBotNodePort, setNodeBotRoutineEnabled, type BotNodePort } from './bot-node'

let db: Database.Database
let home: string
let bots: BotService
let port: BotNodePort & { files: Map<string, string>; created: Array<Record<string, unknown>> }
let ready: string[]
let connected: boolean

const spec: BotSpec = {
  version: 1, name: 'Builder', description: 'Builds releases.', runtime: { harnessId: 'claude', model: 'opus' },
  computer: { kind: 'remote', environmentId: 'env-node' },
}

function fakePort(): typeof port {
  const files = new Map<string, string>()
  const created: Array<Record<string, unknown>> = []
  let next = 0
  return {
    files,
    created,
    paired: async (environmentId) => environmentId === 'env-node',
    environment: async (environmentId) => {
      if (environmentId !== 'env-node' || !connected) throw Object.assign(new Error('Build box is not connected.'), { code: 'failed_precondition' })
      return { connectionId: 'conn-1', label: 'Build box', harnessIds: ready }
    },
    openHome: async (_connectionId, path) => ({ projectId: 'proj-home', path: path.replace('~', '/home/node') }),
    writeFile: async (_connectionId, input) => { files.set(input.relativePath, input.content) },
    createSession: async (_connectionId, input) => {
      created.push(input as unknown as Record<string, unknown>)
      return { sessionId: `node-session-${++next}` }
    },
    projectKey: (connectionId, path) => `remote:${connectionId}:${path}`,
    callAutomation: (async (_connectionId: string, method: string, input: Record<string, unknown>) => {
      automationCalls.push({ method, input })
      if (method === 'automation.list') return { automations: nodeRoutines }
      const automation = { id: 'routine-1', projectId: 'proj-home', name: String(input.name ?? 'Watch CI'), enabled: input.enabled !== false, botId: 'b', runTarget: 'isolated' }
      return { automation }
    }) as BotNodePort['callAutomation'],
  }
}

let automationCalls: Array<{ method: string; input: Record<string, unknown> }> = []
let nodeRoutines: Array<Record<string, unknown>> = []

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-node-'))
  ready = ['claude', 'codex']
  connected = true
  port = fakePort()
  setBotNodePort(port)
  bots = configureBotService({
    superoneHome: () => home,
    isEnabled: () => true,
    defaultHarness: () => 'claude',
    getSession: () => null,
    disposeSession: async () => {},
  })
})

afterEach(() => {
  setBotNodePort(null)
  setBotNotifier(null)
  _resetBotServiceForTests()
  rmSync(home, { recursive: true, force: true })
})

describe('a bot on a paired node', () => {
  it('starts its Home Thread there with copies of its files and its prompt, then finds it again', async () => {
    const row = bots.create({ spec, soul: 'Ship carefully.' })
    mkdirSync(join(home, 'bots', 'shared'), { recursive: true })
    writeFileSync(join(home, 'bots', 'shared', 'USER.md'), '- Prefer short replies.\n')
    mkdirSync(join(home, 'bots', 'machines', 'remote-env-node'), { recursive: true })
    writeFileSync(join(home, 'bots', 'machines', 'remote-env-node', 'MACHINE.md'), '- Harnesses: claude\n')
    const thread = await bots.openHome(row.id)
    expect(thread).toEqual({ botId: row.id, sessionId: 'node-session-1', projectPath: `remote:conn-1:/home/node/.superone/bots/${row.id}` })
    expect(port.files.get('SOUL.md')).toBe('Ship carefully.\n')
    expect(port.files.get('USER.md')).toBe('- Prefer short replies.\n')
    expect(port.files.get('MACHINE.md')).toBe('- Harnesses: claude\n')
    const created = port.created[0] as { bot: unknown; providerId: string; systemPromptAppend: string; options: Record<string, unknown> }
    expect(created.bot).toEqual({ botId: row.id, role: 'home' })
    expect(created.providerId).toBe('claude-base')
    expect(created.options).toMatchObject({ harnessId: 'claude', model: 'opus', permissionMode: 'auto' })
    expect(created.systemPromptAppend).toContain(`You run on Build box`)
    expect(created.systemPromptAppend).toContain(`/home/node/.superone/bots/${row.id}/memory/`)
    expect(created.systemPromptAppend).toContain('Ship carefully.')
    expect(created.systemPromptAppend).toContain('- Harnesses: claude')
    expect(created.systemPromptAppend).toContain('MACHINE.md')
    expect(created.systemPromptAppend).toContain('bot/<you>/<topic>')
    expect(created.systemPromptAppend).not.toContain('Never force-push')
    expect(created.systemPromptAppend).not.toContain('pull request')
    expect((await bots.openHome(row.id)).sessionId).toBe('node-session-1')
    expect((await bots.newHome(row.id)).sessionId).toBe('node-session-2')
    expect(bots.get(row.id)).toMatchObject({ homeSessionId: 'node-session-2', state: 'idle' })
  })

  it('refuses cleanly when the node is offline or lacks the harness, and keeps local-only paths closed', async () => {
    const row = bots.create({ spec })
    connected = false
    await expect(bots.openHome(row.id)).rejects.toThrow('Build box is not connected.')
    connected = true
    ready = ['codex']
    await expect(bots.openHome(row.id)).rejects.toThrow('claude is not set up on Build box')
    expect(() => bots.ensureHomeThread(row.id)).toThrow('runs on a paired machine')
    expect(port.created).toEqual([])
  })

  it('starts a new Home Thread on the new harness after a harness change', async () => {
    const row = bots.create({ spec })
    expect((await ensureBotNodeSession(row, 'home', { superoneHome: home })).sessionId).toBe('node-session-1')
    const { rotatedHome } = bots.update(row.id, { ...spec, runtime: { harnessId: 'codex' } })
    expect(rotatedHome).toBeUndefined()
    expect((await bots.openHome(row.id)).sessionId).toBe('node-session-2')
  })

  it('keeps the main bot on this machine', () => {
    const main = bots.ensureMainBot()!
    expect(() => bots.update(main.id, { ...main.spec!, computer: { kind: 'remote', environmentId: 'env-node' } })).toThrow('main bot runs on this machine')
  })

  it('takes notify_user from the bot\'s own sessions on its node only', async () => {
    const row = bots.create({ spec })
    const thread = await bots.openHome(row.id)
    const sent: unknown[] = []
    setBotNotifier((input) => { sent.push(input); return 'delivered' })
    const reply = await notifyUserFromNode({ environmentId: 'env-node', connectionId: 'conn-1', sessionId: thread.sessionId, args: { message: 'Approve the release?' } })
    expect(reply.isError).toBeUndefined()
    expect(sent).toEqual([{ botId: row.id, botName: 'Builder', sessionId: thread.sessionId, projectPath: thread.projectPath, message: 'Approve the release?' }])
    expect(bots.get(row.id)?.unread).toBe(1)
    // Opening the Home Thread is the read.
    await bots.openHome(row.id)
    expect(bots.get(row.id)?.unread).toBe(0)

    expect((await notifyUserFromNode({ environmentId: 'env-other', connectionId: 'conn-2', sessionId: thread.sessionId, args: { message: 'x' } })).isError).toBe(true)
    expect((await notifyUserFromNode({ environmentId: 'env-node', connectionId: 'conn-1', sessionId: 'someone-else', args: { message: 'x' } })).isError).toBe(true)
    db.prepare("UPDATE bot_node_sessions SET role = 'work'").run()
    expect((await notifyUserFromNode({ environmentId: 'env-node', connectionId: 'conn-1', sessionId: thread.sessionId, args: { message: 'x' } })).isError).toBe(true)
    expect(sent).toHaveLength(1)
    expect(incrementBotNodeUnread('env-node', 'nobody')).toBe(false)
  })

  it('takes notify_user from a routine run the node started for the bot, by the node\'s record', async () => {
    const row = bots.create({ spec })
    await bots.openHome(row.id)
    const sent: unknown[] = []
    setBotNotifier((input) => { sent.push(input); return 'delivered' })
    const run = (owner: { botId: string; role: string } | null) => notifyUserFromNode({
      environmentId: 'env-node', connectionId: 'conn-1', sessionId: 'node-run', args: { message: 'CI is red.' }, loadNodeOwner: async () => owner,
    })
    expect((await run({ botId: row.id, role: 'run' })).isError).toBeUndefined()
    expect((await run({ botId: row.id, role: 'work' })).isError).toBe(true)
    expect((await run({ botId: 'stranger', role: 'run' })).isError).toBe(true)
    expect((await run(null)).isError).toBe(true)
    expect(sent).toHaveLength(1)
  })

  it('creates its routines on the node with its run prompt, and lists and switches only its own', async () => {
    automationCalls = []
    const row = bots.create({ spec, soul: 'Ship carefully.' })
    const bot = getBotRow(row.id)!
    const schedule = { type: 'recurring' as const, cron: '0 9 * * *' }
    await createNodeBotRoutine(bot, { name: 'Watch CI', prompt: 'Check CI', agentConfig: { type: 'claude' }, schedule, botId: row.id, runTarget: 'home' }, { superoneHome: home, enabled: false })
    const create = automationCalls.find((call) => call.method === 'automation.create')!
    expect(create.input).toMatchObject({ projectId: 'proj-home', name: 'Watch CI', bot: { botId: row.id, runTarget: 'home' } })
    expect(create.input).not.toHaveProperty('botId')
    expect(String((create.input.bot as { promptAppend: string }).promptAppend)).toContain('background run')
    expect(automationCalls.find((call) => call.method === 'automation.update')?.input).toMatchObject({ automationId: 'routine-1', enabled: false })
    nodeRoutines = [{ id: 'routine-1', botId: row.id }, { id: 'other', botId: 'someone-else' }]
    expect((await listNodeBotRoutines(bot)).map((routine) => routine.id)).toEqual(['routine-1'])
    await setNodeBotRoutineEnabled(bot, 'routine-1', true)
    expect(automationCalls.at(-1)).toEqual({ method: 'automation.update', input: { automationId: 'routine-1', projectId: 'proj-home', enabled: true } })
  })

  it('deletes only once its routines are gone from the node; an unpaired node holds nothing back', async () => {
    automationCalls = []
    const row = bots.create({ spec })
    nodeRoutines = [{ id: 'routine-1', botId: row.id }, { id: 'other', botId: 'someone-else' }]

    connected = false
    await expect(bots.delete(row.id)).rejects.toThrow(/was not deleted: its routines on its machine could not be removed \(Build box is not connected/)
    expect(bots.get(row.id)).not.toBeNull()
    expect(bots.listDeleted()).toEqual([])

    connected = true
    await bots.delete(row.id)
    expect(automationCalls.filter((call) => call.method === 'automation.delete').map((call) => call.input.automationId)).toEqual(['routine-1'])
    expect(bots.listDeleted().map((bot) => bot.id)).toEqual([row.id])

    // Restored, it starts a new Home Thread on the node instead of picking the old one up.
    const first = bots.create({ spec: { ...spec, name: 'Again' } })
    nodeRoutines = []
    const before = (await bots.openHome(first.id)).sessionId
    await bots.delete(first.id)
    const after = (await bots.openHome(bots.restore(first.id).id)).sessionId
    expect(after).not.toBe(before)

    // Its machine was unpaired meanwhile: there is nothing to reach, so the next bot deletes anyway.
    const other = bots.create({ spec: { ...spec, name: 'Gone', computer: { kind: 'remote', environmentId: 'env-unpaired' } } })
    automationCalls = []
    await bots.delete(other.id)
    expect(automationCalls).toEqual([])
    expect(bots.get(other.id)).toBeNull()
  })

  it('counts a finished reply in its Home Thread unread until some client reads it', async () => {
    const row = bots.create({ spec })
    const thread = await bots.openHome(row.id)
    const activity = (completedMessageId: string, seenCompletedMessageId?: string) => ({
      sessionId: thread.sessionId, projectPath: thread.projectPath, status: 'idle', provider: 'claude' as const, completedMessageId,
      ...(seenCompletedMessageId ? { seenCompletedMessageId } : {}),
    })
    expect(observeNodeBotActivity('env-node', activity('m1'), true)).toBe(true)
    expect(observeNodeBotActivity('env-node', activity('m2', 'm1'), true)).toBe(true)
    expect(bots.get(row.id)?.unread).toBe(2)
    // Not a new completion, and not this bot's or this node's session.
    expect(observeNodeBotActivity('env-node', activity('m2', 'm1'), false)).toBe(false)
    expect(observeNodeBotActivity('env-other', activity('m3'), true)).toBe(false)
    // Read on any client.
    expect(observeNodeBotActivity('env-node', activity('m2', 'm2'), false)).toBe(true)
    expect(bots.get(row.id)?.unread).toBe(0)
  })
})
