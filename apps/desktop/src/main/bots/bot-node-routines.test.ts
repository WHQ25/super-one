import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))

import type { AgentRunConfig } from '@superone/shared/agent-types'
import type { BotRuntime, BotSpec } from '@superone/shared/bot'
import { harnessFromConfig, turnOptionsFromConfig } from '@superone/runtime/automations/service'
import { parseAgentConfig } from '@superone/runtime/server/rpc-automations'
import { botNodeRoutineHolds, ensureBotsSchema, getBotRow, getBotSandboxRow, insertBotSandboxRow, setBotSandboxNode } from '../db/db-bots'
import { configureBotService, _resetBotServiceForTests, type BotService } from './bot-service'
import { setBotNodePort, type BotNodePort } from './bot-node'
import { setSandboxManager } from '../environment/managed-sandbox/sandbox-manager'
import { createNodeBotRoutine, listNodeBotRoutines, nodeConnectionSync, nodeRoutineRunConfig, removeNodeBotRoutines, setNodeBotRoutineEnabled, syncNodeBotsOn, updateNodeBotRoutine } from './bot-node-routines'

interface NodeRoutine { id: string; botId: string; name: string; enabled: boolean; runTarget: 'isolated' | 'home'; agentConfig: AgentRunConfig }

let db: Database.Database
let home: string
let bots: BotService
/** What the node holds. */
let node: NodeRoutine[]
let created: Array<Record<string, unknown>>
let connected: boolean
let paired: boolean
/** Calls of this method fail while set: after `failingAfter` of them went through, and `failingTimes` times at most. */
let failing: string | null
let failingAfter: number
let failingTimes: number
/** Runs while the node is being reached, as a connection coming up does. */
let onReach: (() => void) | null
let writes: Array<{ method: string; input: Record<string, unknown> }>
/** The node takes `bot.setPaused`; one that predates it is only told of its routines. */
let nodeTakesPause: boolean
/** What the node was told, in order, and what it holds now. */
let pauseCalls: Array<{ botId: string; paused: boolean }>
let nodePaused: Record<string, boolean>
/** Work sessions of the bot that run on the node when a pause arrives. */
let runningWork: number

const spec: BotSpec = {
  version: 1, name: 'Builder', description: 'Builds releases.', runtime: { harnessId: 'claude', model: 'opus' },
  computer: { kind: 'remote', environmentId: 'env-node' },
}
const schedule = { type: 'recurring' as const, cron: '0 9 * * *' }

function fakePort(): BotNodePort {
  let next = 0
  return {
    paired: async () => paired,
    environment: async () => {
      if (!connected) throw Object.assign(new Error('Build box is not connected.'), { code: 'failed_precondition' })
      const reached = onReach
      onReach = null
      reached?.()
      return { connectionId: 'conn-1', label: 'Build box', harnessIds: ['claude', 'codex', 'opencode', 'acp-grok', 'cursor'], pause: nodeTakesPause }
    },
    setBotPaused: async (_connectionId, botId, paused) => {
      if (failing === 'bot.setPaused' && failingAfter-- <= 0 && failingTimes-- > 0) throw new Error('bot.setPaused failed')
      pauseCalls.push({ botId, paused })
      // As the node does: only the change to paused stops anything.
      const stopped = paused && !nodePaused[botId] ? runningWork : 0
      nodePaused[botId] = paused
      return { stoppedWorkSessions: stopped }
    },
    openHome: async (_connectionId, path) => ({ projectId: 'proj-home', path: path.replace('~', '/home/node') }),
    writeFile: async () => {},
    createSession: async (_connectionId, input) => {
      created.push(input as unknown as Record<string, unknown>)
      return { sessionId: `node-session-${created.length}` }
    },
    projectKey: (connectionId, path) => `remote:${connectionId}:${path}`,
    sessionState: async () => null,
    callAutomation: (async (_connectionId: string, method: string, input: Record<string, unknown>) => {
      if (failing === method && failingAfter-- <= 0 && failingTimes-- > 0) throw new Error(`${method} failed`)
      if (method === 'automation.list') return { automations: node.map((routine) => ({ ...routine })) }
      writes.push({ method, input })
      if (method === 'automation.create') {
        const bot = input.bot as { botId: string; runTarget: 'isolated' | 'home' }
        const routine: NodeRoutine = { id: `routine-${++next}`, botId: bot.botId, name: String(input.name), enabled: true, runTarget: bot.runTarget, agentConfig: parseAgentConfig(input.agentConfig)! }
        node.push(routine)
        return { automation: { ...routine } }
      }
      const index = node.findIndex((routine) => routine.id === input.automationId)
      if (method === 'automation.delete') {
        node.splice(index, 1)
        return { ok: true }
      }
      if (typeof input.enabled === 'boolean') node[index]!.enabled = input.enabled
      // As the node's store does: a new schedule switches the routine on unless the call says otherwise.
      else if (input.schedule !== undefined) node[index]!.enabled = true
      if (typeof input.name === 'string') node[index]!.name = input.name
      const target = (input.bot as { runTarget?: 'isolated' | 'home' } | undefined)?.runTarget
      if (target) node[index]!.runTarget = target
      // As the node stores it: its own reading of what was sent.
      if (input.agentConfig) node[index]!.agentConfig = parseAgentConfig(input.agentConfig)!
      return { automation: { ...node[index]! } }
    }) as BotNodePort['callAutomation'],
  } as BotNodePort
}

function routine(botId: string, patch: Partial<NodeRoutine> = {}): NodeRoutine {
  const made: NodeRoutine = { id: `seed-${node.length + 1}`, botId, name: 'Watch CI', enabled: true, runTarget: 'isolated', agentConfig: nodeRoutineRunConfig(spec.runtime)!, ...patch }
  node.push(made)
  return made
}

const on = () => Object.fromEntries(node.map((item) => [item.id, item.enabled]))

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-node-routines-'))
  node = []
  created = []
  writes = []
  connected = true
  paired = true
  failing = null
  failingAfter = 0
  failingTimes = Number.POSITIVE_INFINITY
  onReach = null
  nodeTakesPause = false
  pauseCalls = []
  nodePaused = {}
  runningWork = 0
  setBotNodePort(fakePort())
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
  setSandboxManager(null)
  _resetBotServiceForTests()
  rmSync(home, { recursive: true, force: true })
})

describe('the run settings of a routine on a node', () => {
  const cases: Array<{ runtime: BotRuntime; harness: string; mode: string; sandbox?: string; preset?: string }> = [
    { runtime: { harnessId: 'claude' }, harness: 'claude', mode: 'auto' },
    { runtime: { harnessId: 'claude', permissionMode: 'default', sandboxMode: 'on' }, harness: 'claude', mode: 'default', sandbox: 'on' },
    // Codex on a node reads the preset only.
    { runtime: { harnessId: 'codex' }, harness: 'codex', mode: 'auto', preset: 'auto-review' },
    { runtime: { harnessId: 'codex', permissionMode: 'default' }, harness: 'codex', mode: 'default', preset: 'default' },
    { runtime: { harnessId: 'codex', permissionMode: 'bypassPermissions' }, harness: 'codex', mode: 'bypassPermissions', preset: 'full-access' },
    { runtime: { harnessId: 'opencode' }, harness: 'opencode', mode: 'default' },
    { runtime: { harnessId: 'acp-grok', acpAgentId: 'grok-build' }, harness: 'acp', mode: 'auto' },
  ]
  it.each(cases)('are the bot\'s as the node reads them: $runtime', async ({ runtime, harness, mode, sandbox, preset }) => {
    const config = nodeRoutineRunConfig({ ...runtime, model: 'm-1', effort: 'high' })!
    // The node's own reading of a run config, which runs with every permission when none is named.
    const read = turnOptionsFromConfig(config)
    expect(harnessFromConfig(config)).toBe(harness)
    expect(read).toMatchObject({ model: 'm-1', effort: 'high', permissionMode: mode, apiProviderId: null })
    if (sandbox) expect(read.sandboxMode).toBe(sandbox)
    expect(read.permissionPreset).toBe(preset)

    // The same as its sessions there start with.
    const row = bots.create({ spec: { ...spec, runtime: { ...runtime, model: 'm-1', effort: 'high' } } })
    await bots.openHome(row.id)
    const options = (created[0] as { options: Record<string, unknown> }).options
    expect(read.model).toBe(options.model)
    expect(read.effort).toBe(options.effort)
    if (options.permissionMode !== undefined) expect(read.permissionMode).toBe(options.permissionMode)
    expect(options.permissionPreset).toBe(preset)
  })

  it('has none for a harness the node cannot start a run on', () => {
    expect(nodeRoutineRunConfig({ harnessId: 'cursor' })).toBeNull()
  })

  it('keeps a routine\'s own model on the bot\'s harness, and follows the bot otherwise', () => {
    const runtime: BotRuntime = { harnessId: 'claude', model: 'sonnet' }
    expect(nodeRoutineRunConfig(runtime, { type: 'claude', model: 'haiku' })).toMatchObject({ model: 'haiku' })
    expect(nodeRoutineRunConfig(runtime, { type: 'codex', model: 'gpt' })).toMatchObject({ type: 'claude', model: 'sonnet' })
    // It was on the bot's model before the edit, so it was never its own.
    expect(nodeRoutineRunConfig(runtime, { type: 'claude', model: 'opus' }, { harnessId: 'claude', model: 'opus' })).toMatchObject({ model: 'sonnet' })
    // What the routine was allowed never outlives the bot's own mode, and a desktop provider id means nothing there.
    const widened = nodeRoutineRunConfig(runtime, { type: 'claude', permissionMode: 'bypassPermissions', apiProviderId: 'desktop-provider' })!
    expect(widened).toMatchObject({ permissionMode: 'auto' })
    expect(widened).not.toHaveProperty('apiProviderId')
  })
})

describe('a node bot\'s routines', () => {
  it('are created with the bot\'s settings and its run prompt, whatever the caller asked for', async () => {
    const row = bots.create({ spec })
    const made = await createNodeBotRoutine(row.id, { name: 'Watch CI', prompt: 'Check CI', agentConfig: { type: 'codex', permissionMode: 'bypassPermissions' }, schedule, botId: row.id, runTarget: 'isolated' }, { superoneHome: home, enabled: true })
    expect(made.enabled).toBe(true)
    const create = writes.find((call) => call.method === 'automation.create')!.input
    expect(create).toMatchObject({ projectId: 'proj-home', name: 'Watch CI', agentConfig: { type: 'claude', model: 'opus', permissionMode: 'auto' }, bot: { botId: row.id, runTarget: 'isolated' } })
    expect(create).not.toHaveProperty('botId')
    expect(String((create.bot as { promptAppend: string }).promptAppend)).toContain('background run')
  })

  it('refuse a run of their own on a harness the node has no run config for, and allow a Home Thread routine', async () => {
    const row = bots.create({ spec: { ...spec, runtime: { harnessId: 'cursor' } } })
    const data = { name: 'Watch CI', prompt: 'Check CI', agentConfig: { type: 'claude' as const }, schedule, botId: row.id }
    await expect(createNodeBotRoutine(row.id, { ...data, runTarget: 'isolated' }, { superoneHome: home, enabled: true })).rejects.toThrow(/runs on cursor.*Use a Home Thread routine/)
    expect(node).toEqual([])
    await createNodeBotRoutine(row.id, { ...data, runTarget: 'home' }, { superoneHome: home, enabled: true })
    expect(node).toHaveLength(1)

    // One left there from before is switched off, and cannot be switched back on.
    const old = routine(row.id, { agentConfig: { type: 'claude' } })
    await syncNodeBotsOn('env-node')
    expect(on()).toEqual({ 'routine-1': true, [old.id]: false })
    await expect(setNodeBotRoutineEnabled(row.id, old.id, true)).rejects.toThrow(/runs on cursor/)
  })

  it('stop for a pause and come back as they were on the resume', async () => {
    const row = bots.create({ spec })
    const a = routine(row.id)
    const off = routine(row.id, { enabled: false })
    const other = routine('someone-else')

    await bots.setPaused(row.id, true)
    expect(on()).toEqual({ [a.id]: false, [off.id]: false, [other.id]: true })
    expect(getBotRow(row.id)!.pausedAt).toBeTruthy()
    // The panel still shows the user's own choice.
    expect((await listNodeBotRoutines(getBotRow(row.id)!)).map((item) => [item.id, item.enabled])).toEqual([[a.id, true], [off.id, false]])

    // A switch made while paused waits for the resume, and never starts the routine.
    await setNodeBotRoutineEnabled(row.id, off.id, true)
    await setNodeBotRoutineEnabled(row.id, a.id, false)
    expect(on()).toMatchObject({ [a.id]: false, [off.id]: false })

    await bots.setPaused(row.id, false)
    expect(on()).toEqual({ [a.id]: false, [off.id]: true, [other.id]: true })
    expect(botNodeRoutineHolds(row.id)).toEqual([])
  })

  it('stay off after a resume when the node switched them off itself', async () => {
    const row = bots.create({ spec })
    const a = routine(row.id)
    // Not held: it ran its one time, or failed ten times, and the node disabled it.
    const spent = routine(row.id, { enabled: false })
    await bots.setPaused(row.id, true)
    await bots.setPaused(row.id, false)
    expect(on()).toEqual({ [a.id]: true, [spent.id]: false })
  })

  it('are created switched off while the bot is paused, and never left enabled by a failure', async () => {
    const row = bots.create({ spec })
    await bots.setPaused(row.id, true)
    const data = { name: 'Watch CI', prompt: 'Check CI', agentConfig: { type: 'claude' as const }, schedule, botId: row.id, runTarget: 'isolated' as const }
    const made = await createNodeBotRoutine(row.id, data, { superoneHome: home, enabled: true })
    expect(made.enabled).toBe(true)
    expect(on()).toEqual({ [made.id]: false })
    expect(botNodeRoutineHolds(row.id)).toEqual([made.id])

    failing = 'automation.update'
    await expect(createNodeBotRoutine(row.id, data, { superoneHome: home, enabled: true })).rejects.toThrow('automation.update failed')
    expect(node.map((item) => item.id)).toEqual([made.id])
    expect(botNodeRoutineHolds(row.id)).toEqual([made.id])
  })

  it('take a change of name, schedule and run target, and keep the bot\'s own permission mode whatever was asked', async () => {
    const row = bots.create({ spec })
    const a = routine(row.id)
    const hourly = { type: 'recurring' as const, cron: '0 * * * *' }
    const changed = await updateNodeBotRoutine(row.id, a.id, { name: 'Check CI', prompt: 'Look at CI', schedule: hourly, runTarget: 'home', agentConfig: { type: 'claude', model: 'sonnet', permissionMode: 'bypassPermissions' } })
    expect(changed).toMatchObject({ id: a.id, name: 'Check CI', runTarget: 'home', enabled: true })
    expect(writes).toHaveLength(1)
    expect(writes[0]).toEqual({ method: 'automation.update', input: {
      automationId: a.id, projectId: 'proj-home', name: 'Check CI', prompt: 'Look at CI', schedule: hourly, bot: { runTarget: 'home' }, enabled: true,
      // The routine's own model; the permission mode is the bot's, not the one asked for.
      agentConfig: { type: 'claude', model: 'sonnet', permissionMode: 'auto' },
    } })
    // Nothing that stays as it is gets written: not `enabled`, not the run target it already has.
    await updateNodeBotRoutine(row.id, a.id, { name: 'Check CI again', runTarget: 'home' })
    expect(writes[1]!.input).toEqual({ automationId: a.id, projectId: 'proj-home', name: 'Check CI again' })
  })

  it('are not switched on by a change made while the bot is paused', async () => {
    const row = bots.create({ spec })
    const a = routine(row.id)
    const off = routine(row.id, { enabled: false })
    await bots.setPaused(row.id, true)
    writes = []

    // A change that says nothing of on or off leaves the routine held as it was, a new schedule included.
    expect((await updateNodeBotRoutine(row.id, a.id, { name: 'Renamed', schedule: { type: 'recurring', cron: '0 * * * *' } })).enabled).toBe(true)
    // One that switches a routine on is kept for the resume.
    expect((await updateNodeBotRoutine(row.id, off.id, { enabled: true, name: 'Now wanted' })).enabled).toBe(true)
    expect(on()).toEqual({ [a.id]: false, [off.id]: false })
    expect(writes.some((call) => call.input.enabled === true)).toBe(false)
    expect(botNodeRoutineHolds(row.id).sort()).toEqual([a.id, off.id].sort())

    await bots.setPaused(row.id, false)
    expect(on()).toEqual({ [a.id]: true, [off.id]: true })

    // Nor is one the user switched off brought back by a new schedule once the bot runs again.
    await updateNodeBotRoutine(row.id, a.id, { enabled: false })
    await updateNodeBotRoutine(row.id, a.id, { schedule: { type: 'recurring', cron: '30 * * * *' } })
    expect(on()).toEqual({ [a.id]: false, [off.id]: true })
  })

  it('refuse a change to a routine that is gone or another bot\'s, and leave the hold as it was when the node refuses', async () => {
    const row = bots.create({ spec })
    const off = routine(row.id, { enabled: false })
    const other = routine('someone-else')
    await expect(updateNodeBotRoutine(row.id, other.id, { name: 'Mine now' })).rejects.toThrow(`Not a routine of Builder: ${other.id}`)
    await expect(updateNodeBotRoutine(row.id, 'gone', { enabled: false })).rejects.toThrow('Not a routine of Builder: gone')
    expect(writes).toEqual([])

    await bots.setPaused(row.id, true)
    failing = 'automation.update'
    await expect(updateNodeBotRoutine(row.id, off.id, { enabled: true, name: 'Now wanted' })).rejects.toThrow('automation.update failed')
    // The change did not happen, so the routine is not switched on at the resume either.
    expect(botNodeRoutineHolds(row.id)).toEqual([])
    failing = null

    connected = false
    await expect(updateNodeBotRoutine(row.id, off.id, { name: 'x' })).rejects.toThrow('Build box is not connected.')
    await expect(removeNodeBotRoutines(row.id, [off.id])).rejects.toThrow('Build box is not connected.')
    expect(node.map((item) => item.id)).toEqual([off.id, other.id])
  })

  it('are removed by id: a hold goes with its routine, and nothing of another bot\'s is touched', async () => {
    const row = bots.create({ spec })
    const a = routine(row.id)
    const b = routine(row.id)
    const other = routine('someone-else')
    await bots.setPaused(row.id, true)
    expect(botNodeRoutineHolds(row.id).sort()).toEqual([a.id, b.id].sort())

    const removed = await removeNodeBotRoutines(row.id, [a.id, other.id, 'gone'])
    expect(removed.deleted.map((item) => item.id)).toEqual([a.id])
    expect(removed.missing).toEqual([other.id, 'gone'])
    expect(removed.failed).toEqual([])
    expect(node.map((item) => item.id)).toEqual([b.id, other.id])
    expect(botNodeRoutineHolds(row.id)).toEqual([b.id])

    // One the node will not delete is reported and keeps its hold.
    failing = 'automation.delete'
    const refused = await removeNodeBotRoutines(row.id, [b.id])
    expect(refused).toMatchObject({ deleted: [], failed: [{ id: b.id, name: 'Watch CI', error: 'automation.delete failed' }] })
    expect(botNodeRoutineHolds(row.id)).toEqual([b.id])
  })

  it('refuse a pause the node cannot hear of, unless the machine was unpaired', async () => {
    const row = bots.create({ spec })
    const a = routine(row.id)
    connected = false
    await expect(bots.setPaused(row.id, true)).rejects.toThrow(/Builder was not paused: its routines on its machine could not be reached \(Build box is not connected\.\)\. Connect that machine and try again, or unpair it/)
    expect(getBotRow(row.id)!.pausedAt).toBeNull()

    // A pause that fails halfway puts back what it had switched off: the bot is not paused.
    connected = true
    const b = routine(row.id)
    failing = 'automation.update'
    failingAfter = 1
    failingTimes = 1
    await expect(bots.setPaused(row.id, true)).rejects.toThrow(/was not paused/)
    expect(getBotRow(row.id)!.pausedAt).toBeNull()
    expect(on()).toEqual({ [a.id]: true, [b.id]: true })
    expect(botNodeRoutineHolds(row.id)).toEqual([])

    // When the node does not take the undo either, its next connect finishes it.
    failingAfter = 1
    failingTimes = Number.POSITIVE_INFINITY
    await expect(bots.setPaused(row.id, true)).rejects.toThrow(/was not paused/)
    expect(on()).toEqual({ [a.id]: false, [b.id]: true })
    failing = null
    await syncNodeBotsOn('env-node')
    expect(on()).toEqual({ [a.id]: true, [b.id]: true })
    expect(botNodeRoutineHolds(row.id)).toEqual([])
    node.splice(node.indexOf(b), 1)

    await bots.setPaused(row.id, true)
    expect(on()).toEqual({ [a.id]: false })
    await expect(bots.setPaused(row.id, false)).resolves.toEqual({ stoppedWorkSessions: 0 })
    expect(on()).toEqual({ [a.id]: true })

    paired = false
    connected = false
    await bots.setPaused(row.id, true)
    expect(getBotRow(row.id)!.pausedAt).toBeTruthy()
  })

  it('are switched off before the node is told of the pause, which stops the work sessions running there', async () => {
    nodeTakesPause = true
    runningWork = 2
    const row = bots.create({ spec })
    const a = routine(row.id)
    const order: string[] = []
    const update = writes.push.bind(writes)
    writes.push = (...items) => { order.push('routines'); return update(...items) }
    const told = pauseCalls.push.bind(pauseCalls)
    pauseCalls.push = (...items) => { order.push('pause'); return told(...items) }

    await expect(bots.setPaused(row.id, true)).resolves.toEqual({ stoppedWorkSessions: 2 })
    expect(order).toEqual(['routines', 'pause'])
    expect(on()).toEqual({ [a.id]: false })
    expect(nodePaused).toEqual({ [row.id]: true })
    expect(getBotRow(row.id)!.pausedAt).toBeTruthy()

    await expect(bots.setPaused(row.id, false)).resolves.toEqual({ stoppedWorkSessions: 0 })
    expect(nodePaused).toEqual({ [row.id]: false })
    expect(on()).toEqual({ [a.id]: true })
  })

  it('refuse a pause the node does not take, and leave the node as this desktop records the bot', async () => {
    nodeTakesPause = true
    const row = bots.create({ spec })
    const a = routine(row.id)
    failing = 'bot.setPaused'
    failingTimes = 1
    await expect(bots.setPaused(row.id, true)).rejects.toThrow(/Builder was not paused/)
    expect(getBotRow(row.id)!.pausedAt).toBeNull()
    // The routines are back on, and the node was told the bot runs.
    expect(on()).toEqual({ [a.id]: true })
    expect(botNodeRoutineHolds(row.id)).toEqual([])
    expect(pauseCalls).toEqual([{ botId: row.id, paused: false }])
  })

  it('tell the node again which bots are paused each time it connects', async () => {
    nodeTakesPause = true
    runningWork = 1
    const row = bots.create({ spec })
    const other = bots.create({ spec: { ...spec, name: 'Tester' } })
    await bots.setPaused(row.id, true)
    // The node lost what it knew (reinstalled), and wrongly holds the other bot.
    nodePaused = { [other.id]: true }
    pauseCalls = []
    await syncNodeBotsOn('env-node')
    expect(nodePaused).toEqual({ [row.id]: true, [other.id]: false })
    expect(pauseCalls).toHaveLength(2)
    // A paused bot that moves to a machine already connected: no connect will tell it, so the move does.
    await bots.setPaused(other.id, true)
    pauseCalls = []
    await bots.applyUpdate(other.id, { ...spec, name: 'Tester', computer: { kind: 'remote', environmentId: 'env-other' } })
    expect(pauseCalls).toEqual([{ botId: other.id, paused: true }])
    // A node that predates the pause is told of the routines alone.
    nodeTakesPause = false
    pauseCalls = []
    await syncNodeBotsOn('env-node')
    await bots.setPaused(row.id, false)
    expect(pauseCalls).toEqual([])
  })

  it('keep a pause or an edit when the node connects in the middle of it', async () => {
    const row = bots.create({ spec })
    const a = routine(row.id)
    let synced: Promise<void> | null = null
    // Starting a sandbox to tell it of the pause is itself a connection coming up.
    onReach = () => { synced = syncNodeBotsOn('env-node') }
    await bots.setPaused(row.id, true)
    await synced
    expect(on()).toEqual({ [a.id]: false })
    expect(botNodeRoutineHolds(row.id)).toEqual([a.id])

    onReach = () => { synced = syncNodeBotsOn('env-node') }
    await bots.applyUpdate(row.id, { ...spec, runtime: { ...spec.runtime, permissionMode: 'default' } })
    await synced
    expect(a.agentConfig).toMatchObject({ permissionMode: 'default' })
    expect(on()).toEqual({ [a.id]: false })
  })

  it('get an edit of the bot\'s run settings before it is saved', async () => {
    const row = bots.create({ spec })
    const a = routine(row.id)
    const own = routine(row.id, { agentConfig: { type: 'claude', model: 'haiku', permissionMode: 'auto' } })

    await bots.applyUpdate(row.id, { ...spec, runtime: { ...spec.runtime, permissionMode: 'default', model: 'sonnet' } })
    expect(a.agentConfig).toMatchObject({ model: 'sonnet', permissionMode: 'default' })
    expect(own.agentConfig).toMatchObject({ model: 'haiku', permissionMode: 'default' })

    // Halfway through, the routines already written go back to the settings that stay saved.
    const wider = { ...spec, runtime: { ...spec.runtime, permissionMode: 'bypassPermissions' as const, model: 'opus-next' } }
    failing = 'automation.update'
    failingAfter = 1
    failingTimes = 1
    await expect(bots.applyUpdate(row.id, wider)).rejects.toThrow(/Builder was not saved/)
    failing = null
    expect(a.agentConfig).toMatchObject({ model: 'sonnet', permissionMode: 'default' })
    expect(own.agentConfig).toMatchObject({ model: 'haiku', permissionMode: 'default' })

    // Away, the node cannot hear of any of it, the model included: nothing is saved.
    connected = false
    await expect(bots.applyUpdate(row.id, wider)).rejects.toThrow(/Builder was not saved: its routines on its machine could not be reached/)
    await expect(bots.applyUpdate(row.id, { ...spec, runtime: { ...spec.runtime, permissionMode: 'default', model: 'opus-next' } })).rejects.toThrow(/was not saved/)
    expect(getBotRow(row.id)!.spec!.runtime).toMatchObject({ permissionMode: 'default', model: 'sonnet' })
    // What a routine does not read is saved all the same.
    await bots.applyUpdate(row.id, { ...getBotRow(row.id)!.spec!, description: 'Edited.' })
    expect(getBotRow(row.id)!.spec!.description).toBe('Edited.')

    // An unpaired machine holds nothing back.
    paired = false
    await bots.applyUpdate(row.id, wider)
    expect(getBotRow(row.id)!.spec!.runtime.permissionMode).toBe('bypassPermissions')
  })

  it('are brought in line when the node connects: old ones get the bot\'s permission mode', async () => {
    const row = bots.create({ spec })
    const old = routine(row.id, { agentConfig: { type: 'claude' } })
    expect(turnOptionsFromConfig(old.agentConfig).permissionMode).toBe('bypassPermissions')
    await syncNodeBotsOn('env-node')
    expect(turnOptionsFromConfig(old.agentConfig)).toMatchObject({ permissionMode: 'auto', model: 'opus' })
    writes = []
    await syncNodeBotsOn('env-node')
    expect(writes).toEqual([])
  })

  it('are removed from the computer the bot leaves, and that computer must be reachable', async () => {
    const row = bots.create({ spec })
    routine(row.id)
    routine('someone-else')
    await bots.setPaused(row.id, true)
    const local = { ...spec, computer: { kind: 'host' as const } }

    connected = false
    await expect(bots.applyUpdate(row.id, local)).rejects.toThrow(/was not saved: its routines on its machine could not be reached/)
    expect(getBotRow(row.id)!.spec!.computer.kind).toBe('remote')

    connected = true
    const moved = await bots.applyUpdate(row.id, local)
    expect(moved.left).toEqual({ computer: 'remote', routines: 1 })
    expect(node.map((item) => item.botId)).toEqual(['someone-else'])
    expect(botNodeRoutineHolds(row.id)).toEqual([])
    expect(getBotRow(row.id)!.spec!.computer.kind).toBe('host')
  })

  it('stored on this machine are removed when the bot moves off it', async () => {
    db.exec('CREATE TABLE automations (id TEXT PRIMARY KEY, bot_id TEXT)')
    const row = bots.create({ spec: { ...spec, computer: { kind: 'host' } } })
    db.prepare('INSERT INTO automations (id, bot_id) VALUES (?, ?), (?, ?), (?, ?)').run('a', row.id, 'b', row.id, 'c', 'someone-else')
    const moved = await bots.applyUpdate(row.id, spec)
    expect(moved.left).toEqual({ computer: 'host', routines: 2 })
    expect(db.prepare('SELECT id FROM automations').all()).toEqual([{ id: 'c' }])
  })

  it('stop with the sandbox the bot leaves, which is stopped first', async () => {
    const remove = vi.fn(async () => {})
    setSandboxManager({ stop: remove, dispose: () => {} } as unknown as Parameters<typeof setSandboxManager>[0])
    const boxed = { ...spec, computer: { kind: 'sandbox' as const, environmentId: 'superone-bot-abcd' } }
    const row = bots.create({ spec: boxed })

    // The same sandbox with a display added is no move.
    expect((await bots.applyUpdate(row.id, { ...boxed, computer: { ...boxed.computer, gui: true }, description: 'Edited.' })).left).toBeUndefined()
    expect(remove).not.toHaveBeenCalled()

    remove.mockRejectedValueOnce(new Error('docker is not running. Start it, then try again.'))
    await expect(bots.applyUpdate(row.id, spec)).rejects.toThrow(/Builder was not saved: its sandbox could not be stopped \(docker is not running/)
    expect(getBotRow(row.id)!.spec!.computer.kind).toBe('sandbox')

    expect((await bots.applyUpdate(row.id, spec)).left).toEqual({ computer: 'sandbox' })
    expect(remove).toHaveBeenCalledTimes(2)
    expect(getBotRow(row.id)!.spec!.computer).toEqual(spec.computer)
  })
})

describe('what a sandbox is started for when the app starts', () => {
  const NAME = 'superone-bot-abcd'
  const boxed: BotSpec = { ...spec, computer: { kind: 'sandbox', environmentId: NAME } }
  const data = (botId: string) => ({ name: 'Watch CI', prompt: 'Check CI', agentConfig: { type: 'claude' as const }, schedule, botId, runTarget: 'isolated' as const })
  const noted = () => getBotSandboxRow(NAME)!.hasSchedule

  /** A sandbox bot whose sandbox runs, paired as `env-node`. */
  function sandboxBot() {
    setSandboxManager({
      ensureRunning: async () => ({ environmentId: 'env-node', connectionId: 'conn-1' }),
      view: () => ({ state: 'running' }),
      stop: async () => {},
      dispose: () => {},
    } as unknown as Parameters<typeof setSandboxManager>[0])
    const row = bots.create({ spec: boxed })
    insertBotSandboxRow({ name: NAME, botId: row.id, backend: 'docker', port: 49_201, guiPort: null })
    setBotSandboxNode(NAME, { environmentId: 'env-node', connectionId: 'conn-1' })
    return row
  }

  it('is remembered with the sandbox from each change of the bot\'s routines', async () => {
    const row = sandboxBot()
    expect(noted()).toBe(false)
    await createNodeBotRoutine(row.id, data(row.id), { superoneHome: home, enabled: false })
    expect(noted()).toBe(false)
    const made = await createNodeBotRoutine(row.id, data(row.id), { superoneHome: home, enabled: true })
    expect(noted()).toBe(true)
    await setNodeBotRoutineEnabled(row.id, made.id, false)
    expect(noted()).toBe(false)
    await setNodeBotRoutineEnabled(row.id, made.id, true)
    expect(noted()).toBe(true)
    // A change that leaves it on keeps the reason; removing the last routine that is on takes it away.
    await updateNodeBotRoutine(row.id, made.id, { name: 'Watch CI closely' })
    expect(noted()).toBe(true)
    await removeNodeBotRoutines(row.id, [made.id])
    expect(noted()).toBe(false)
  })

  it('stays remembered through a pause, whose routines come back on at the resume', async () => {
    const row = sandboxBot()
    const a = routine(row.id)
    await bots.setPaused(row.id, true)
    expect(on()).toEqual({ [a.id]: false })
    expect(noted()).toBe(true)
    // Switched off by the user during the pause: nothing is left to come back.
    await setNodeBotRoutineEnabled(row.id, a.id, false)
    expect(noted()).toBe(false)
    await setNodeBotRoutineEnabled(row.id, a.id, true)
    expect(noted()).toBe(true)
    // A routine made during the pause waits for the resume too.
    await setNodeBotRoutineEnabled(row.id, a.id, false)
    await createNodeBotRoutine(row.id, data(row.id), { superoneHome: home, enabled: true })
    expect(noted()).toBe(true)
    await bots.setPaused(row.id, false)
    expect(noted()).toBe(true)
  })

  it('follows what the node says each time it connects, and keeps what it knew when the node cannot be asked', async () => {
    const row = sandboxBot()
    const a = routine(row.id)
    await syncNodeBotsOn('env-node')
    expect(noted()).toBe(true)
    // It ran its one time and the node switched it off.
    a.enabled = false
    failing = 'automation.list'
    await syncNodeBotsOn('env-node')
    expect(noted()).toBe(true)
    failing = null
    await syncNodeBotsOn('env-node')
    expect(noted()).toBe(false)
    // A list read for the panel may be older than a change made meanwhile: it adds a routine, and never takes the last one away.
    await listNodeBotRoutines(getBotRow(row.id)!)
    expect(noted()).toBe(false)
    a.enabled = true
    await listNodeBotRoutines(getBotRow(row.id)!)
    expect(noted()).toBe(true)
    a.enabled = false
    await listNodeBotRoutines(getBotRow(row.id)!)
    expect(noted()).toBe(true)
  })

  it('is nothing a paired machine keeps', async () => {
    const row = bots.create({ spec })
    await createNodeBotRoutine(row.id, data(row.id), { superoneHome: home, enabled: true })
    expect(db.prepare('SELECT COUNT(*) AS n FROM bot_sandboxes').get()).toEqual({ n: 0 })
  })
})

describe('nodeConnectionSync', () => {
  it('syncs once each time a connection comes up', () => {
    const synced: string[] = []
    const observe = nodeConnectionSync(async (environmentId) => { synced.push(environmentId) })
    const snapshot = (state: string) => ({ connectionId: 'conn-1', environmentId: 'env-node', state })
    observe(snapshot('connecting'))
    observe(snapshot('connected'))
    observe(snapshot('connected'))
    expect(synced).toEqual(['env-node'])
    observe(snapshot('reconnecting'))
    observe(snapshot('connected'))
    expect(synced).toEqual(['env-node', 'env-node'])
  })
})
