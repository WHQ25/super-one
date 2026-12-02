import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock, connection, nodeRecords, node, policy } = vi.hoisted(() => ({
  getDbMock: vi.fn(),
  connection: { id: null as string | null },
  nodeRecords: new Map<string, unknown>(),
  node: { down: false },
  policy: {
    resolveProfileForAgent: vi.fn((requested?: string | null) => ({ id: requested || 'default', name: 'Default', shareWithAgent: true })),
    listAgentBrowserProfiles: vi.fn(() => [{ id: 'default', name: 'Default', isDefault: true }]),
    /** The user's profiles: `Work` is one the user does not share with agents at large. */
    listUserBrowserProfiles: vi.fn(() => [{ id: 'default', name: 'Default', shareWithAgent: true }, { id: 'a1b2c3d4', name: 'Work', shareWithAgent: false }]),
  },
}))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))
vi.mock('../mcp/artifact-registry', () => ({ currentHostActionConnection: () => connection.id }))
vi.mock('../browser/browser-profile-policy', () => policy)
vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({
    environmentIdOf: (connectionId: string) => ({ 'conn-sbx': 'env-sbx', 'conn-mac': 'env-mac', 'conn-other': 'env-other' })[connectionId] ?? null,
    getGateway: (environmentId: string) => ({
      sessions: {
        get: vi.fn(async ({ sessionId }: { sessionId: string }) => {
          if (node.down) throw new Error('rpc timed out')
          return nodeRecords.get(`${environmentId}:${sessionId}`) ?? null
        }),
      },
    }),
  }),
}))

import type { BotSpec } from '@superone/shared/bot'
import { botGrants, ensureBotsSchema, getBotRow, insertBotNodeSession, insertBotSandboxRow, setBotGrant, setBotSandboxNode } from '../db/db-bots'
import { configureBotService, _resetBotServiceForTests, type BotService } from './bot-service'
import { _resetBotBrowserForTests, browserCaller, browserSessionPolicy, listBrowserProfiles, mayUseUserChrome, resolveBrowserProfile } from './bot-browser'
import { botAccessView, setBotAccess } from './bot-access'
import { nodeBotSession, setBotNodePort, type BotNodePort } from './bot-node'

let db: Database.Database
let home: string
let bots: BotService
let enabled: boolean

const spec = (name: string, computer: BotSpec['computer'] = { kind: 'host' }): BotSpec => ({ version: 1, name, description: name, runtime: { harnessId: 'claude' }, computer })

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-browser-'))
  enabled = true
  connection.id = null
  nodeRecords.clear()
  node.down = false
  policy.resolveProfileForAgent.mockClear()
  _resetBotBrowserForTests()
  bots = configureBotService({ superoneHome: () => home, isEnabled: () => enabled, defaultHarness: () => 'claude', getSession: () => null, disposeSession: async () => {} })
})

afterEach(() => {
  setBotNodePort(null)
  _resetBotServiceForTests()
  rmSync(home, { recursive: true, force: true })
})

describe('a bot\'s own browser profile', () => {
  it('gives a bot\'s session on this machine the bot\'s profile, and anyone else the user\'s', async () => {
    const bot = bots.create({ spec: spec('Crawler') })
    const { sessionId } = bots.ensureHomeThread(bot.id)
    expect(await resolveBrowserProfile(sessionId)).toEqual({ id: `bot-${bot.id}`, name: 'Crawler', shareWithAgent: true })
    expect(await listBrowserProfiles(sessionId)).toEqual([{ id: `bot-${bot.id}`, name: 'Crawler', isDefault: true }])
    // Its own, named by id or by name, is fine; one of the user's is refused, not quietly swapped.
    expect((await resolveBrowserProfile(sessionId, 'crawler')).id).toBe(`bot-${bot.id}`)
    expect((await resolveBrowserProfile(sessionId, `bot-${bot.id}`)).id).toBe(`bot-${bot.id}`)
    await expect(resolveBrowserProfile(sessionId, 'Default')).rejects.toThrow('Crawler browses in a profile of its own; "Default" is not available to it')
    expect(policy.resolveProfileForAgent).not.toHaveBeenCalled()
    // It is held to that profile on every call, and kept out of the user's Chrome: nothing of the user's is a bot's by default.
    expect(await browserSessionPolicy(sessionId)).toEqual({ profileId: `bot-${bot.id}`, userChrome: false })
    expect(await mayUseUserChrome(sessionId)).toBe(false)
    expect(await browserSessionPolicy('users-own-session')).toBeNull()
    expect(await mayUseUserChrome('users-own-session')).toBe(true)

    expect(await browserCaller('users-own-session')).toBeNull()
    expect(await resolveBrowserProfile('users-own-session', 'Work')).toMatchObject({ id: 'Work' })
    expect(await listBrowserProfiles('users-own-session')).toEqual([{ id: 'default', name: 'Default', isDefault: true }])

    // With bots switched off nothing is a bot's session.
    enabled = false
    expect(await browserCaller(sessionId)).toBeNull()
  })

  it('starts the main bot with nothing of the user\'s either', async () => {
    const main = bots.ensureMainBot()
    const { sessionId } = bots.ensureHomeThread(main.id)
    expect(await browserSessionPolicy(sessionId)).toEqual({ profileId: `bot-${main.id}`, userChrome: false })
    expect(botAccessView(main)).toEqual({
      browserProfiles: [{ id: 'default', name: 'Default' }, { id: 'a1b2c3d4', name: 'Work' }],
      userChrome: false,
      userChromeAvailable: true,
      computerApps: [],
      computerAvailable: true,
      devices: [],
      deviceAsks: true,
      runsElsewhere: false,
      sessionRecords: false,
      mediaGeneration: false,
    })
  })

  it('browses in the profile of the user\'s that the user gave it, and in no other', async () => {
    const bot = bots.create({ spec: spec('Crawler') })
    const { sessionId } = bots.ensureHomeThread(bot.id)
    // One the user keeps from agents at large can still be given to this one bot.
    setBotAccess(bot, { kind: 'browser-profile', profileId: 'a1b2c3d4' })
    expect(botAccessView(bot).browserProfileId).toBe('a1b2c3d4')
    expect(await resolveBrowserProfile(sessionId)).toEqual({ id: 'a1b2c3d4', name: 'Work', shareWithAgent: true })
    expect(await listBrowserProfiles(sessionId)).toEqual([{ id: 'a1b2c3d4', name: 'Work', isDefault: true }])
    expect((await browserSessionPolicy(sessionId))?.profileId).toBe('a1b2c3d4')
    expect((await resolveBrowserProfile(sessionId, 'work')).id).toBe('a1b2c3d4')
    await expect(resolveBrowserProfile(sessionId, 'Default')).rejects.toThrow('Crawler browses in the profile "Work" the user gave it; "Default" is not available to it')
    // Its own is no longer its profile either.
    await expect(resolveBrowserProfile(sessionId, `bot-${bot.id}`)).rejects.toThrow('not available to it')

    // Another bot is given nothing by that.
    const other = bots.create({ spec: spec('Reader') })
    expect((await browserSessionPolicy(bots.ensureHomeThread(other.id).sessionId))?.profileId).toBe(`bot-${other.id}`)

    // Taken back: its own again, from the next call.
    setBotAccess(bot, { kind: 'browser-profile', profileId: null })
    expect((await browserSessionPolicy(sessionId))?.profileId).toBe(`bot-${bot.id}`)
    expect(botAccessView(bot).browserProfileId).toBeUndefined()
  })

  it('falls back to its own profile when the one it was given is gone', async () => {
    const bot = bots.create({ spec: spec('Crawler') })
    const { sessionId } = bots.ensureHomeThread(bot.id)
    setBotAccess(bot, { kind: 'browser-profile', profileId: 'a1b2c3d4' })
    // The user deleted that profile, or switched several profiles off.
    policy.listUserBrowserProfiles.mockReturnValueOnce([{ id: 'default', name: 'Default', shareWithAgent: true }])
    expect((await browserSessionPolicy(sessionId))?.profileId).toBe(`bot-${bot.id}`)
    policy.listUserBrowserProfiles.mockReturnValue([{ id: 'default', name: 'Default', shareWithAgent: true }])
    expect(botAccessView(bot)).toMatchObject({ browserProfiles: [{ id: 'default', name: 'Default' }] })
    expect(botAccessView(bot).browserProfileId).toBeUndefined()
    policy.listUserBrowserProfiles.mockReturnValue([{ id: 'default', name: 'Default', shareWithAgent: true }, { id: 'a1b2c3d4', name: 'Work', shareWithAgent: false }])
  })

  it('refuses a profile that is not the user\'s, another bot\'s included', () => {
    const bot = bots.create({ spec: spec('Crawler') })
    const other = bots.create({ spec: spec('Reader') })
    expect(() => setBotAccess(bot, { kind: 'browser-profile', profileId: `bot-${other.id}` })).toThrow('not one of yours')
    expect(() => setBotAccess(bot, { kind: 'browser-profile', profileId: 'ffffffff' })).toThrow('not one of yours')
    expect(() => setBotAccess(bot, { kind: 'everything' } as never)).toThrow('Unknown access change')
    expect(botGrants(bot.id, 'browser-profile')).toEqual([])
  })

  it('lets a bot on this machine into the user\'s Chrome only once the user allowed it, and takes it back at once', async () => {
    const bot = bots.create({ spec: spec('Crawler') })
    const { sessionId } = bots.ensureHomeThread(bot.id)
    setBotAccess(bot, { kind: 'user-chrome', allowed: true })
    expect(await mayUseUserChrome(sessionId)).toBe(true)
    expect(botAccessView(bot)).toMatchObject({ userChrome: true, userChromeAvailable: true })
    setBotAccess(bot, { kind: 'user-chrome', allowed: false })
    expect(await mayUseUserChrome(sessionId)).toBe(false)
  })

  it('never lets a bot on another computer or in a sandbox into the user\'s Chrome, whatever was recorded', async () => {
    const boxed = bots.create({ spec: spec('Reader', { kind: 'sandbox', environmentId: 'superone-bot-4f2a9c1e' }) })
    insertBotSandboxRow({ name: 'superone-bot-4f2a9c1e', botId: boxed.id, backend: 'docker', port: 49_201, guiPort: null })
    setBotSandboxNode('superone-bot-4f2a9c1e', { environmentId: 'env-sbx', connectionId: 'conn-sbx' })
    expect(() => setBotAccess(boxed, { kind: 'user-chrome', allowed: true })).toThrow('only a bot on this machine can use your Chrome')
    // A row that is there anyway (the bot ran here once) gives it nothing.
    setBotGrant(boxed.id, 'user-chrome', '', true)
    expect(botAccessView(boxed)).toMatchObject({ userChrome: false, userChromeAvailable: false })
    connection.id = 'conn-sbx'
    expect(await mayUseUserChrome('any-session-in-the-sandbox')).toBe(false)
    // It can still be given a profile of the user's, which the panel warns about.
    setBotAccess(boxed, { kind: 'browser-profile', profileId: 'default' })
    expect(await browserSessionPolicy('any-session-in-the-sandbox')).toEqual({ profileId: 'default', userChrome: false })
  })

  it('takes the Chrome grant away when the bot leaves this machine, so it does not return with a later move', async () => {
    const bot = bots.create({ spec: spec('Crawler') })
    setBotAccess(bot, { kind: 'user-chrome', allowed: true })
    setBotAccess(bot, { kind: 'browser-profile', profileId: 'a1b2c3d4' })
    // The machine it moves to and back from was unpaired since: nothing is left to reach there.
    setBotNodePort({ paired: async () => false } as unknown as BotNodePort)
    await bots.applyUpdate(bot.id, spec('Crawler', { kind: 'remote', environmentId: 'env-mac' }))
    expect(botGrants(bot.id, 'user-chrome')).toEqual([])
    // The profile was given to the bot, wherever it runs.
    expect(botGrants(bot.id, 'browser-profile')).toEqual(['a1b2c3d4'])
    await bots.applyUpdate(bot.id, spec('Crawler'))
    expect(botAccessView(getBotRow(bot.id)!)).toMatchObject({ userChrome: false, userChromeAvailable: true, browserProfileId: 'a1b2c3d4' })
  })

  it('gives a deleted and restored bot, and an imported copy, nothing of the user\'s', async () => {
    const bot = bots.create({ spec: spec('Crawler') })
    setBotAccess(bot, { kind: 'user-chrome', allowed: true })
    setBotAccess(bot, { kind: 'browser-profile', profileId: 'a1b2c3d4' })
    const copy = bots.importBot(spec('Crawler'), bot.homePath!)
    expect(botAccessView(copy)).toMatchObject({ userChrome: false })
    expect(botAccessView(copy).browserProfileId).toBeUndefined()

    await bots.delete(bot.id)
    const restored = bots.restore(bot.id)
    expect(botAccessView(restored)).toMatchObject({ userChrome: false })
    expect(botAccessView(restored).browserProfileId).toBeUndefined()
  })

  it('knows every session in a sandbox as its bot\'s, the routine runs its scheduler starts included', async () => {
    const bot = bots.create({ spec: spec('Reader', { kind: 'sandbox', environmentId: 'superone-bot-4f2a9c1e' }) })
    insertBotSandboxRow({ name: 'superone-bot-4f2a9c1e', botId: bot.id, backend: 'docker', port: 49_201, guiPort: null })
    setBotSandboxNode('superone-bot-4f2a9c1e', { environmentId: 'env-sbx', connectionId: 'conn-sbx' })
    connection.id = 'conn-sbx'
    expect(await browserCaller('a-run-session-the-desktop-never-saw')).toMatchObject({ bot: { id: bot.id }, node: true })
    expect((await resolveBrowserProfile('a-run-session-the-desktop-never-saw')).id).toBe(`bot-${bot.id}`)
    // In a sandbox to keep it from the user's things: not the user's Chrome either.
    expect(await browserSessionPolicy('a-run-session-the-desktop-never-saw')).toEqual({ profileId: `bot-${bot.id}`, userChrome: false })
    expect(await mayUseUserChrome('a-run-session-the-desktop-never-saw')).toBe(false)
  })

  it('finds a bot\'s session on a paired machine, and believes a node about a routine run only for a bot bound to it', async () => {
    const bot = bots.create({ spec: spec('Ops', { kind: 'remote', environmentId: 'env-mac' }) })
    insertBotNodeSession({ environmentId: 'env-mac', sessionId: 'home-1', botId: bot.id, role: 'home', harnessId: 'claude', homePath: '/h' })
    connection.id = 'conn-mac'
    expect(await browserCaller('home-1')).toMatchObject({ bot: { id: bot.id }, node: true })
    // The user's own session on that machine keeps the user's profiles.
    expect(await browserCaller('users-remote-session')).toBeNull()
    expect(await mayUseUserChrome('users-remote-session')).toBe(true)

    // A node that does not answer leaves the question open: the call fails, and the next one asks again.
    nodeRecords.set('env-mac:run-1', { botOwner: { botId: bot.id, role: 'run' } })
    node.down = true
    await expect(browserCaller('run-1')).rejects.toThrow('Could not ask the node whose session this is (rpc timed out)')
    await expect(resolveBrowserProfile('run-1')).rejects.toThrow('Could not ask the node')
    node.down = false
    expect(await browserCaller('run-1')).toMatchObject({ bot: { id: bot.id }, node: true })
    // Once it has answered it is not asked again.
    node.down = true
    expect(await browserCaller('run-1')).toMatchObject({ bot: { id: bot.id }, node: true })
    expect(await browserCaller('users-remote-session')).toBeNull()
    node.down = false
    // Another node naming this bot is not believed: nothing there is the bot's.
    connection.id = 'conn-other'
    nodeRecords.set('env-other:run-9', { botOwner: { botId: bot.id, role: 'run' } })
    expect(await browserCaller('run-9')).toBeNull()
    // A connection that is no environment's is nobody's.
    connection.id = 'conn-gone'
    expect(await browserCaller('home-1')).toBeNull()
  })

  it('tells a node session\'s role, the room of a seat, and whether the bot still lives on that node', async () => {
    const bot = bots.create({ spec: spec('Ops', { kind: 'remote', environmentId: 'env-mac' }) })
    insertBotNodeSession({ environmentId: 'env-mac', sessionId: 'seat-1', botId: bot.id, role: 'room', harnessId: 'claude', homePath: '/h', scope: 'room-7' })
    insertBotNodeSession({ environmentId: 'env-other', sessionId: 'old-home', botId: bot.id, role: 'home', harnessId: 'claude', homePath: '/h' })
    nodeRecords.set('env-mac:work-1', { botOwner: { botId: bot.id, role: 'work' } })
    nodeRecords.set('env-mac:fork-1', { title: 'a review fork: the node names no owner' })

    expect(await nodeBotSession('env-mac', 'seat-1')).toMatchObject({ bot: { id: bot.id }, role: 'room', roomId: 'room-7', bound: true })
    expect(await nodeBotSession('env-mac', 'work-1')).toMatchObject({ bot: { id: bot.id }, role: 'work', roomId: null, bound: true })
    expect(await nodeBotSession('env-mac', 'fork-1')).toBeNull()
    // A session it left on a node it moved from is still the bot's (its browser stays the bot's), but no longer lives there.
    expect(await nodeBotSession('env-other', 'old-home')).toMatchObject({ bot: { id: bot.id }, role: 'home', bound: false })
    connection.id = 'conn-other'
    expect(await browserCaller('old-home')).toMatchObject({ bot: { id: bot.id }, node: true })
  })

  it('knows a sandbox bot\'s sessions by the node paired in its sandbox, not by the sandbox\'s name', async () => {
    const bot = bots.create({ spec: spec('Reader', { kind: 'sandbox', environmentId: 'superone-bot-4f2a9c1e' }) })
    insertBotSandboxRow({ name: 'superone-bot-4f2a9c1e', botId: bot.id, backend: 'docker', port: 49_201, guiPort: null })
    setBotSandboxNode('superone-bot-4f2a9c1e', { environmentId: 'env-sbx', connectionId: 'conn-sbx' })
    insertBotNodeSession({ environmentId: 'env-sbx', sessionId: 'seat-1', botId: bot.id, role: 'room', harnessId: 'claude', homePath: '/h', scope: 'room-7' })
    nodeRecords.set('env-sbx:run-1', { botOwner: { botId: bot.id, role: 'run' } })
    nodeRecords.set('env-sbx:work-1', { botOwner: { botId: bot.id, role: 'work' } })

    // A seat this desktop started and a routine run the sandbox's scheduler started both live there.
    expect(await nodeBotSession('env-sbx', 'seat-1')).toMatchObject({ bot: { id: bot.id }, role: 'room', roomId: 'room-7', bound: true })
    expect(await nodeBotSession('env-sbx', 'run-1')).toMatchObject({ bot: { id: bot.id }, role: 'run', roomId: null, bound: true })
    expect(await nodeBotSession('env-sbx', 'work-1')).toMatchObject({ role: 'work', bound: true })
    // The sandbox's name is not a node: nothing is found under it.
    await expect(nodeBotSession('superone-bot-4f2a9c1e', 'run-1')).resolves.toBeNull()
  })
})
