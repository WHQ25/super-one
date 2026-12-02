import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock, connection, nodeRecords, node, machine } = vi.hoisted(() => ({
  getDbMock: vi.fn(),
  connection: { id: null as string | null },
  nodeRecords: new Map<string, unknown>(),
  node: { down: false },
  /** This machine's computer and device layers, as the Bot Info tab's changes reach them. */
  machine: {
    devices: [] as Array<{ id: string; name: string; platformVersion?: string }>,
    revokeComputerUseApp: vi.fn(),
    releaseDeviceFromOwner: vi.fn(async () => {}),
  },
}))
vi.mock('../computer-use/tools', () => ({ revokeComputerUseApp: machine.revokeComputerUseApp }))
vi.mock('../device-agent', () => ({ listGrantableDevices: async () => machine.devices, releaseDeviceFromOwner: machine.releaseDeviceFromOwner }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))
vi.mock('../mcp/artifact-registry', () => ({ currentHostActionConnection: () => connection.id }))
vi.mock('../browser/browser-profile-policy', () => ({ listUserBrowserProfiles: () => [{ id: 'default', name: 'Default', shareWithAgent: true }] }))
vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({
    environmentIdOf: (connectionId: string) => ({ 'conn-sbx': 'env-sbx', 'conn-mac': 'env-mac' })[connectionId] ?? null,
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
import { ensureBotsSchema, getBotRow, insertBotNodeSession, insertBotSandboxRow, setBotSandboxNode, type BotRow } from '../db/db-bots'
import { computerUseRefusal, setComputerUseGrantScopes } from '../computer-use/grant-owner'
import { configureBotService, _resetBotServiceForTests, type BotService } from './bot-service'
import { _resetBotBrowserForTests } from './bot-browser'
import { botAccessView, setBotAccess } from './bot-access'
import { botComputerScopes, botDeviceGrants, changeBotAccess, grantableDevices } from './bot-control'
import { setBotNodePort, type BotNodePort } from './bot-node'

let db: Database.Database
let home: string
let bots: BotService

const spec = (name: string, computer: BotSpec['computer'] = { kind: 'host' }): BotSpec => ({ version: 1, name, description: name, runtime: { harnessId: 'claude' }, computer })
const scopes = botComputerScopes(() => 'com.superone.app')
const notes = { app: 'Notes', bundleId: 'com.apple.Notes' }
const phone = { id: 'ios-sim:4F1C', name: 'iPhone 17 Pro', platformVersion: 'iOS 26.4' }

function boxedBot(): BotRow {
  const bot = bots.create({ spec: spec('Reader', { kind: 'sandbox', environmentId: 'superone-bot-4f2a9c1e' }) })
  insertBotSandboxRow({ name: 'superone-bot-4f2a9c1e', botId: bot.id, backend: 'docker', port: 49_201, guiPort: null })
  setBotSandboxNode('superone-bot-4f2a9c1e', { environmentId: 'env-sbx', connectionId: 'conn-sbx' })
  return bot
}

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-control-'))
  connection.id = null
  nodeRecords.clear()
  node.down = false
  machine.devices = []
  machine.revokeComputerUseApp.mockClear()
  machine.releaseDeviceFromOwner.mockReset().mockResolvedValue(undefined)
  _resetBotBrowserForTests()
  bots = configureBotService({ superoneHome: () => home, isEnabled: () => true, defaultHarness: () => 'claude', getSession: () => null, disposeSession: async () => {} })
  setComputerUseGrantScopes(scopes)
})

afterEach(() => {
  setComputerUseGrantScopes(null)
  setBotNodePort(null)
  _resetBotServiceForTests()
  rmSync(home, { recursive: true, force: true })
})

describe('the apps on this computer a bot may operate', () => {
  it('gives a bot\'s session on this machine a list of its own, which starts empty, and anyone else the user\'s', () => {
    const scout = bots.create({ spec: spec('Scout') })
    const other = bots.create({ spec: spec('Other') })
    const session = bots.ensureHomeThread(scout.id).sessionId
    expect(scopes.owner('users-own-session')).toBeNull()

    const owner = scopes.owner(session)!
    expect(owner).toMatchObject({ id: scout.id, name: 'Scout' })
    expect(owner.apps()).toEqual([])

    // The user's "always allow" in the bot's chat is the bot's alone.
    owner.allow(notes)
    expect(scopes.owner(session)!.apps()).toEqual([notes])
    expect(scopes.owner(bots.ensureHomeThread(other.id).sessionId)!.apps()).toEqual([])
    expect(botAccessView(scout).computerApps).toEqual([notes])
    expect(botAccessView(other).computerApps).toEqual([])

    // No bot is let into the app that holds these settings.
    expect(owner.never?.('com.superone.app')).toContain('Scout cannot operate SuperOne itself')
    expect(owner.never?.('com.apple.Notes')).toBeNull()
  })

  it('is taken back in the Bot Info tab, and is not given from there', () => {
    const scout = bots.create({ spec: spec('Scout') })
    const owner = scopes.owner(bots.ensureHomeThread(scout.id).sessionId)!
    owner.allow(notes)
    expect(() => setBotAccess(scout, { kind: 'computer-app', bundleId: 'com.apple.Safari', allowed: true } as never)).toThrow('allowed from the bot\'s request in its chat')
    setBotAccess(scout, { kind: 'computer-app', bundleId: 'com.apple.Notes', allowed: false })
    expect(owner.apps()).toEqual([])
  })

  it('refuses a bot in a sandbox or on another computer, and leaves the user\'s own session there alone', async () => {
    const boxed = boxedBot()
    const ops = bots.create({ spec: spec('Ops', { kind: 'remote', environmentId: 'env-mac' }) })
    insertBotNodeSession({ environmentId: 'env-mac', sessionId: 'home-1', botId: ops.id, role: 'home', harnessId: 'claude', homePath: '/h' })

    connection.id = 'conn-sbx'
    expect(await computerUseRefusal('any-session-in-the-sandbox')).toBe('Reader runs on another computer and cannot operate this one. A bot operates apps only on the machine it runs on.')
    connection.id = 'conn-mac'
    expect(await computerUseRefusal('home-1')).toContain('Ops runs on another computer')
    expect(await computerUseRefusal('users-remote-session')).toBeNull()

    // A node that cannot be asked: the call is refused, not passed as the user's.
    nodeRecords.set('env-mac:run-1', { botOwner: { botId: ops.id, role: 'run' } })
    node.down = true
    expect(await computerUseRefusal('run-1')).toContain('Could not ask the node whose session this is')

    // Whatever was recorded while such a bot ran here gives it nothing, and its view says so.
    expect(botAccessView(boxed)).toMatchObject({ computerApps: [], computerAvailable: false })
    connection.id = null
    expect(await computerUseRefusal('users-own-session')).toBeNull()
  })

  it('loses its apps when it leaves this machine, and keeps its devices', async () => {
    const scout = bots.create({ spec: spec('Scout') })
    const session = bots.ensureHomeThread(scout.id).sessionId
    scopes.owner(session)!.allow(notes)
    ;(await botDeviceGrants(session))!.grant(phone)
    setBotNodePort({ paired: async () => false } as unknown as BotNodePort)
    await bots.applyUpdate(scout.id, spec('Scout', { kind: 'remote', environmentId: 'env-mac' }))
    // A session it left on this machine no longer operates it.
    expect(await computerUseRefusal(session)).toContain('Scout runs on another computer')
    await bots.applyUpdate(scout.id, spec('Scout'))
    expect(botAccessView(getBotRow(scout.id)!)).toMatchObject({ computerApps: [], devices: [{ deviceId: phone.id, name: 'iPhone 17 Pro (iOS 26.4)' }] })
  })
})

describe('the devices a bot may take', () => {
  it('lets a bot on this machine ask, and keeps its "always" to that bot', async () => {
    const scout = bots.create({ spec: spec('Scout') })
    const other = bots.create({ spec: spec('Other') })
    const grants = (await botDeviceGrants(bots.ensureHomeThread(scout.id).sessionId))!
    expect(await botDeviceGrants('users-own-session')).toBeNull()
    expect(grants.owner).toMatchObject({ id: scout.id, name: 'Scout' })
    // It can ask in its chat, so nothing refuses a device it was not given.
    expect(grants.owner?.ungranted).toBeUndefined()
    expect(grants.isGranted(phone.id)).toBe(false)

    grants.grant(phone)
    expect(grants.isGranted(phone.id)).toBe(true)
    expect((await botDeviceGrants(bots.ensureHomeThread(other.id).sessionId))!.isGranted(phone.id)).toBe(false)
    expect(botAccessView(scout)).toMatchObject({ devices: [{ deviceId: phone.id, name: 'iPhone 17 Pro (iOS 26.4)' }], deviceAsks: true })
  })

  it('holds a bot in a sandbox to the devices the user added beforehand', async () => {
    const boxed = boxedBot()
    connection.id = 'conn-sbx'
    const grants = (await botDeviceGrants('a-run-session-the-desktop-never-saw'))!
    expect(grants.isGranted(phone.id)).toBe(false)
    expect(grants.owner?.ungranted?.(phone)).toContain('the user adds the device under Access in Reader\'s Bot Info tab')
    expect(botAccessView(boxed)).toMatchObject({ devices: [], deviceAsks: false })

    // Added by the user from the devices on this machine; one that is not there is refused.
    const onThisMachine = [{ deviceId: phone.id, name: 'iPhone 17 Pro (iOS 26.4)' }]
    expect(() => setBotAccess(boxed, { kind: 'device', deviceId: 'ios-sim:GONE', allowed: true }, onThisMachine)).toThrow('That device is not on this machine now.')
    setBotAccess(boxed, { kind: 'device', deviceId: phone.id, allowed: true }, onThisMachine)
    expect(grants.isGranted(phone.id)).toBe(true)
    expect(botAccessView(boxed).devices).toEqual(onThisMachine)

    // Taken back, it is gone from the next check on, whether or not the device is still attached.
    setBotAccess(boxed, { kind: 'device', deviceId: phone.id, allowed: false })
    expect(grants.isGranted(phone.id)).toBe(false)
  })

  it('refuses the call when the node cannot say whose session it is', async () => {
    const ops = bots.create({ spec: spec('Ops', { kind: 'remote', environmentId: 'env-mac' }) })
    nodeRecords.set('env-mac:run-1', { botOwner: { botId: ops.id, role: 'run' } })
    connection.id = 'conn-mac'
    node.down = true
    await expect(botDeviceGrants('run-1')).rejects.toThrow('Could not ask the node whose session this is')
    node.down = false
    expect((await botDeviceGrants('run-1'))!.owner?.name).toBe('Ops')
    // The user's own session on that machine goes by the user's grants.
    expect(await botDeviceGrants('users-remote-session')).toBeNull()
  })
})

describe('a change the user makes in the Bot Info tab', () => {
  it('takes an app back from the bot\'s list and from its live sessions', async () => {
    const scout = bots.create({ spec: spec('Scout') })
    scopes.owner(bots.ensureHomeThread(scout.id).sessionId)!.allow(notes)
    await changeBotAccess(scout, { kind: 'computer-app', bundleId: 'com.apple.Notes', allowed: false })
    expect(botAccessView(scout).computerApps).toEqual([])
    expect(machine.revokeComputerUseApp).toHaveBeenCalledWith(scout.id, 'com.apple.Notes')
  })

  it('gives a device that is on this machine, named with its system, and refuses one that is not', async () => {
    const boxed = boxedBot()
    machine.devices = [phone, { id: 'android:emulator-5554', name: 'Pixel 9' }]
    expect(await grantableDevices()).toEqual([{ deviceId: phone.id, name: 'iPhone 17 Pro (iOS 26.4)' }, { deviceId: 'android:emulator-5554', name: 'Pixel 9' }])
    await expect(changeBotAccess(boxed, { kind: 'device', deviceId: 'ios-sim:GONE', allowed: true })).rejects.toThrow('That device is not on this machine now.')
    await changeBotAccess(boxed, { kind: 'device', deviceId: phone.id, allowed: true })
    expect(botAccessView(boxed).devices).toEqual([{ deviceId: phone.id, name: 'iPhone 17 Pro (iOS 26.4)' }])
    // Giving one releases nothing.
    expect(machine.releaseDeviceFromOwner).not.toHaveBeenCalled()
  })

  it('takes a device back even when it is no longer attached, and has the session that holds it let go', async () => {
    const boxed = boxedBot()
    machine.devices = [phone]
    await changeBotAccess(boxed, { kind: 'device', deviceId: phone.id, allowed: true })
    machine.devices = []
    // A release that fails does not keep the grant.
    machine.releaseDeviceFromOwner.mockRejectedValueOnce(new Error('simctl is gone'))
    await changeBotAccess(boxed, { kind: 'device', deviceId: phone.id, allowed: false })
    expect(botAccessView(boxed).devices).toEqual([])
    expect(machine.releaseDeviceFromOwner).toHaveBeenCalledWith(boxed.id, phone.id)
  })
})
