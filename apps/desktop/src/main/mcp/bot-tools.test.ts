import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { AgentEvent, PermissionRequest } from '@superone/shared/agent-types'
import { BOT_DRAFT_FIELD } from '@superone/shared/bot'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))
vi.mock('../session/launch-catalog', () => ({
  harnessDisplayName: (id: string) => id,
  harnessLaunchCatalog: async () => ({ models: [{ id: 'opus', supportedEffortLevels: ['low', 'high'] }, { id: 'sonnet' }] }),
  launchConfirmEditor: (_harnessId: string, draft: unknown) => ({ draft, catalog: { models: [] } }),
}))

const { listEnvironmentsMock, remoteAgentProfilesMock } = vi.hoisted(() => ({
  listEnvironmentsMock: vi.fn(async () => [{ environmentId: 'env-node', connectionId: 'c1', label: 'Build box', connected: false, harnessIds: [] as string[] }]),
  remoteAgentProfilesMock: vi.fn(async () => ({ supported: false as const })),
}))

vi.mock('../session/collaboration-remote', () => ({
  remotePort: async () => ({ listEnvironments: listEnvironmentsMock }),
  remoteAgentProfiles: remoteAgentProfilesMock,
}))

import { ensureBotsSchema } from '../db/db-bots'
import { createRoomRow, ensureBotRoomsSchema } from '../db/db-bot-rooms'
import { _resetBotServiceForTests, configureBotService, type BotService } from '../bots/bot-service'
import { _resetBotConfirmsForTests, resolveBotConfirm } from './bot-confirm'
import { botApplyHandler, botDeleteHandler, botListHandler, leftComputerNote } from './bot-tools'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

let db: Database.Database
let home: string
let bots: BotService
let requests: PermissionRequest[]
let mainHome: string

function deps(sessionId = mainHome): BuiltInSuperoneToolDeps {
  return {
    sessionId,
    sessionHost: {
      getSession: () => ({
        emitHostEvent: (event: AgentEvent) => {
          if (event.type === 'permission_request') requests.push(event.request)
        },
      }),
    },
    notifyDevAppReady: vi.fn(),
    applyAppSettings: vi.fn(),
  } as unknown as BuiltInSuperoneToolDeps
}

function parse(result: { content: Array<{ text: string }> }) {
  return JSON.parse(result.content[0]!.text)
}

async function answer(action: 'accept' | 'decline', content?: Record<string, unknown>) {
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0))
  const request = requests.shift()!
  expect(resolveBotConfirm(request.requestId, action, content)).toBe(true)
  return request
}

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  ensureBotRoomsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-tools-'))
  requests = []
  bots = configureBotService({
    superoneHome: () => home,
    isEnabled: () => true,
    defaultHarness: () => 'claude',
    getSession: () => null,
    disposeSession: async () => {},
  })
  const main = bots.ensureMainBot()!
  mainHome = bots.ensureHomeThread(main.id).sessionId
})

afterEach(() => {
  _resetBotConfirmsForTests()
  _resetBotServiceForTests()
  rmSync(home, { recursive: true, force: true })
})

describe('bot tools', () => {
  it('refuse every session but the main bot\'s Home Thread', async () => {
    const other = bots.create({ spec: { version: 1, name: 'A', description: 'a', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } } })
    const otherHome = bots.ensureHomeThread(other.id).sessionId
    expect(parse(await botListHandler({}, deps(otherHome)))).toMatchObject({ status: 'error', message: expect.stringContaining('main bot') })
    expect(parse(await botListHandler({}, deps('not-a-bot')))).toMatchObject({ status: 'error' })
  })

  it('creates a bot after the card is approved, with the soul and the user\'s edits', async () => {
    const pending = botApplyHandler({
      action: 'create', name: 'CI', description: 'Watches CI.', harnessId: 'claude', model: 'opus', soul: '# CI\nCalm.',
      projects: [{ remote: 'git@github.com:a/b.git', path: '/src/b' }],
    }, deps())
    const request = await answer('accept', { [BOT_DRAFT_FIELD]: JSON.stringify({ name: 'CI', description: 'Watches CI.', model: 'opus', effort: 'high' }) })
    expect(request.requestKind).toBe('bot_confirm')
    expect(request.botConfirm).toMatchObject({ operation: 'create', widenings: ['projects'], bots: [{ soul: '# CI\nCalm.', spec: { runtime: { harnessId: 'claude', model: 'opus' } } }] })
    const result = parse(await pending)
    expect(result).toMatchObject({ status: 'ok', action: 'create', editedByUser: ['effort'] })
    const created = bots.get(result.bot.id)!
    expect(created.spec.runtime).toEqual({ harnessId: 'claude', model: 'opus', effort: 'high' })
    expect(readFileSync(join(created.homePath, 'SOUL.md'), 'utf8')).toBe('# CI\nCalm.\n')
  })

  it('saves no permission mode of the proposed harness after the user switches harness in the card', async () => {
    const propose = (name: string) => botApplyHandler({ action: 'create', name, description: 'Watches CI.', harnessId: 'claude', permissionMode: 'bypassPermissions' }, deps())
    // The card as it is now: every runtime key, null for what it shows as unset.
    const full = propose('Full')
    await answer('accept', { [BOT_DRAFT_FIELD]: JSON.stringify({ name: 'Full', description: 'Watches CI.', harnessId: 'codex', model: null, effort: null, permissionMode: null, sandboxMode: null, options: null }) })
    expect(bots.get(parse(await full).bot.id)!.spec.runtime).toEqual({ harnessId: 'codex' })
    // A card that leaves the keys out (an older client) must not keep the hidden mode either.
    const sparse = propose('Sparse')
    await answer('accept', { [BOT_DRAFT_FIELD]: JSON.stringify({ name: 'Sparse', description: 'Watches CI.', harnessId: 'codex' }) })
    expect(bots.get(parse(await sparse).bot.id)!.spec.runtime).toEqual({ harnessId: 'codex' })
    // On the same harness an absent key still means "as proposed".
    const same = propose('Same')
    await answer('accept', { [BOT_DRAFT_FIELD]: JSON.stringify({ name: 'Same', description: 'Edited.' }) })
    expect(bots.get(parse(await same).bot.id)!.spec.runtime).toEqual({ harnessId: 'claude', permissionMode: 'bypassPermissions' })
  })

  it('rejects a model outside the catalog before asking', async () => {
    const result = parse(await botApplyHandler({ action: 'create', name: 'X', description: 'x', harnessId: 'claude', model: 'gpt' }, deps()))
    expect(result.message).toContain('not in the claude catalog')
    expect(requests).toEqual([])
  })

  it('updates with a field diff, and a decline saves nothing', async () => {
    const row = bots.create({ spec: { version: 1, name: 'A', description: 'a', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } } })
    const declined = botApplyHandler({ action: 'update', id: row.id, permissionMode: 'bypassPermissions' }, deps())
    const request = await answer('decline')
    expect(request.botConfirm).toMatchObject({ operation: 'update', changes: [{ field: 'permissionMode', from: 'auto', to: 'bypassPermissions' }], widenings: ['permissionMode'] })
    expect(parse(await declined)).toMatchObject({ status: 'rejected' })
    expect(bots.get(row.id)!.spec.runtime.permissionMode).toBeUndefined()

    const accepted = botApplyHandler({ action: 'update', id: row.id, description: 'b' }, deps())
    await answer('accept')
    expect(parse(await accepted)).toMatchObject({ status: 'ok', action: 'update' })
    expect(bots.get(row.id)!.description).toBe('b')
    expect(parse(await botApplyHandler({ action: 'update', id: row.id, description: 'b' }, deps()))).toMatchObject({ note: 'Nothing changed.' })
  })

  it('binds a bot to a paired machine as a widening, and refuses an unknown one or the main bot', async () => {
    const row = bots.create({ spec: { version: 1, name: 'A', description: 'a', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } } })
    expect(parse(await botApplyHandler({ action: 'update', id: row.id, environment: 'env-missing' }, deps()))).toMatchObject({ status: 'error', message: expect.stringContaining('Unknown environment env-missing') })
    const main = bots.list().find((bot) => bot.isMain)!
    expect(parse(await botApplyHandler({ action: 'update', id: main.id, environment: 'env-node' }, deps()))).toMatchObject({ message: expect.stringContaining('main bot runs on this machine') })
    expect(parse(await botApplyHandler({ action: 'update', id: main.id, projects: [{ remote: 'git@github.com:a/b.git', path: '/src/b' }] }, deps()))).toMatchObject({ message: expect.stringContaining('all projects on this machine') })
    expect(requests).toEqual([])
    // Known but offline is fine: the connection is checked when its Home Thread starts.
    const pending = botApplyHandler({ action: 'update', id: row.id, environment: 'env-node' }, deps())
    const request = await answer('accept')
    expect(request.botConfirm).toMatchObject({ widenings: ['computer'], changes: [{ field: 'computer', from: 'host', to: 'remote:env-node' }] })
    const moved = parse(await pending)
    expect(moved).toMatchObject({ status: 'ok' })
    // It had no routines here, so nothing was removed to report.
    expect(moved).not.toHaveProperty('note')
    expect(leftComputerNote({ computer: 'host', routines: 2 })).toEqual([expect.stringContaining('its 2 routine(s) on the old one were removed')])
    expect(leftComputerNote({ computer: 'sandbox' })).toEqual([expect.stringContaining('its old sandbox was stopped')])
    expect(bots.get(row.id)!.spec.computer).toEqual({ kind: 'remote', environmentId: 'env-node' })
    const back = botApplyHandler({ action: 'update', id: row.id, environment: 'local' }, deps())
    await answer('accept')
    expect(parse(await back)).toMatchObject({ status: 'ok' })
    expect(bots.get(row.id)!.spec.computer).toEqual({ kind: 'host' })
  })

  it('moves a bot into a sandbox of its own and keeps that sandbox when only the display changes', async () => {
    const row = bots.create({ spec: { version: 1, name: 'A', description: 'a', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } } })
    const pending = botApplyHandler({ action: 'update', id: row.id, environment: 'sandbox' }, deps())
    const request = await answer('accept')
    expect(request.botConfirm).toMatchObject({ widenings: ['computer'] })
    expect(parse(await pending)).toMatchObject({ status: 'ok' })
    const computer = bots.get(row.id)!.spec.computer
    expect(computer).toEqual({ kind: 'sandbox', environmentId: expect.stringMatching(/^superone-bot-[a-z0-9]{12}$/) })
    const withDisplay = botApplyHandler({ action: 'update', id: row.id, environment: 'sandbox-gui' }, deps())
    await answer('accept')
    expect(parse(await withDisplay)).toMatchObject({ status: 'ok' })
    expect(bots.get(row.id)!.spec.computer).toEqual({ ...computer, gui: true })
  })

  it('lists bots and deletes one after approval, never the main bot', async () => {
    const row = bots.create({ spec: { version: 1, name: 'A', description: 'a', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } } })
    expect((await botListHandler({}, deps())).content[0]!.text).toContain('SuperBot')
    expect(parse(await botListHandler({ id: row.id }, deps()))).toMatchObject({ bot: { id: row.id, permissionMode: 'auto' }, available: { permissionModes: expect.arrayContaining(['auto']) } })
    const main = bots.list().find((bot) => bot.isMain)!
    expect(parse(await botDeleteHandler({ ids: [main.id] }, deps())).message).toContain('cannot be deleted')
    const pending = botDeleteHandler({ ids: [row.id] }, deps())
    await answer('accept')
    expect(parse(await pending)).toMatchObject({ status: 'ok', deleted: [{ id: row.id }], data: 'archived' })
    expect(bots.get(row.id)).toBeNull()
  })

  it('names the Bot Groups a deletion ends on its confirm card', async () => {
    const hostSpec = { version: 1 as const, description: 'a', runtime: { harnessId: 'claude' as const }, computer: { kind: 'host' as const } }
    const [a, b, c] = ['A', 'B', 'C'].map((name) => bots.create({ spec: { ...hostSpec, name } }))
    createRoomRow({ name: 'Pair', botIds: [a!.id, b!.id] })
    createRoomRow({ name: 'Trio', botIds: [a!.id, b!.id, c!.id] })

    const pending = botDeleteHandler({ ids: [a!.id] }, deps())
    const request = await answer('decline')
    expect(request.botConfirm).toMatchObject({ operation: 'delete', rooms: ['Pair'] })
    await pending
    // A bot in no room that would end: nothing is said.
    const other = botDeleteHandler({ ids: [c!.id] }, deps())
    expect((await answer('decline')).botConfirm?.rooms).toBeUndefined()
    await other
  })

  it('reports a bot that could not be deleted beside the ones that were', async () => {
    const hostSpec = { version: 1 as const, description: 'a', runtime: { harnessId: 'claude' as const }, computer: { kind: 'host' as const } }
    const kept = bots.create({ spec: { ...hostSpec, name: 'Stuck' } })
    const gone = bots.create({ spec: { ...hostSpec, name: 'Gone' } })
    const remove = bots.delete.bind(bots)
    const spy = vi.spyOn(bots, 'delete').mockImplementation(async (id, options) => {
      if (id === kept.id) throw new Error('Stuck was not deleted: its sandbox could not be removed (docker is not running).')
      return remove(id, options)
    })
    const pending = botDeleteHandler({ ids: [kept.id, gone.id] }, deps())
    await answer('accept')
    const result = await pending
    expect(result.isError).toBeUndefined()
    expect(parse(result)).toMatchObject({
      status: 'partial',
      deleted: [{ id: gone.id, name: 'Gone' }],
      failed: [{ id: kept.id, name: 'Stuck', reason: expect.stringContaining('sandbox could not be removed') }],
      data: 'archived',
    })
    expect(bots.get(kept.id)).not.toBeNull()

    const alone = botDeleteHandler({ ids: [kept.id] }, deps())
    await answer('accept')
    const failed = await alone
    expect(failed.isError).toBe(true)
    expect(parse(failed)).toMatchObject({ status: 'error', deleted: [], failed: [{ id: kept.id }] })
    expect(parse(failed)).not.toHaveProperty('note')
    spy.mockRestore()
  })

  it('validates connected remote node harness and model catalog on apply and list', async () => {
    listEnvironmentsMock.mockResolvedValueOnce([
      { environmentId: 'env-live', connectionId: 'c2', label: 'GPU Node', connected: true, harnessIds: ['codex'] },
    ]).mockResolvedValue([
      { environmentId: 'env-live', connectionId: 'c2', label: 'GPU Node', connected: true, harnessIds: ['codex'] },
    ])
    remoteAgentProfilesMock.mockResolvedValue({
      supported: true,
      profiles: [{
        id: 'codex',
        name: 'Codex',
        harnessId: 'codex',
        defaultConfig: { model: 'gpt-5', effort: 'medium' },
        models: [{ id: 'gpt-5', name: 'GPT-5', supportedReasoningEfforts: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] }],
        efforts: ['low', 'medium', 'high'],
        apiProviders: [],
      }],
    } as never)

    const badHarness = parse(await botApplyHandler({
      action: 'create', name: 'R1', description: 'r', harnessId: 'claude', environment: 'env-live',
    }, deps()))
    expect(badHarness).toMatchObject({ status: 'error', message: expect.stringContaining('not available on GPU Node') })

    const badModel = parse(await botApplyHandler({
      action: 'create', name: 'R1', description: 'r', harnessId: 'codex', model: 'unknown-model', environment: 'env-live',
    }, deps()))
    expect(badModel).toMatchObject({ status: 'error', message: expect.stringContaining('not in the codex catalog') })

    const pending = botApplyHandler({
      action: 'create', name: 'R1', description: 'r', harnessId: 'codex', model: 'gpt-5', environment: 'env-live',
    }, deps())
    const request = await answer('accept')
    expect(request.botConfirm?.editor?.agent?.id).toBe('codex')
    expect(request.botConfirm?.editor?.catalog.models.map((m) => m.id)).toEqual(['gpt-5'])
    expect(request.botConfirm?.environmentLabel).toBe('GPU Node')
    const created = parse(await pending)
    expect(created).toMatchObject({ status: 'ok', action: 'create' })

    const listed = parse(await botListHandler({ id: created.bot.id }, deps()))
    expect(listed.available.models.map((m: { id: string }) => m.id)).toEqual(['gpt-5'])

    listEnvironmentsMock.mockResolvedValue([
      { environmentId: 'env-node', connectionId: 'c1', label: 'Build box', connected: false, harnessIds: [] },
    ])
    remoteAgentProfilesMock.mockResolvedValue({ supported: false })
  })

  it('applies extended user draft edits and validates final spec before saving', async () => {
    const pending = botApplyHandler({
      action: 'create', name: 'DraftBot', description: 'Initial', harnessId: 'claude', model: 'opus', soul: 'Old soul',
    }, deps())
    await answer('accept', {
      [BOT_DRAFT_FIELD]: JSON.stringify({
        name: 'DraftBot Renamed',
        description: 'Updated',
        avatar: { preset: 'catbot', color: '#ec4899' },
        harnessId: 'claude',
        model: 'sonnet',
        computer: { kind: 'remote', environmentId: 'env-node' },
        projects: [{ remote: 'git@github.com:a/b.git', path: '/src/b' }],
        soul: 'New soul',
      }),
    })
    const result = parse(await pending)
    expect(result).toMatchObject({
      status: 'ok',
      action: 'create',
      editedByUser: expect.arrayContaining(['name', 'description', 'avatar', 'model', 'computer', 'projects', 'soul']),
    })
    const saved = bots.get(result.bot.id)!
    expect(saved.spec.computer).toEqual({ kind: 'remote', environmentId: 'env-node' })
    expect(saved.spec.avatar).toEqual({ preset: 'catbot', color: '#ec4899' })
    expect(readFileSync(join(saved.homePath, 'SOUL.md'), 'utf8')).toBe('New soul\n')
  })
})
