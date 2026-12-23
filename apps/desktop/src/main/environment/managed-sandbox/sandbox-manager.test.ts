import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../../db/database', () => ({ getDb: getDbMock }))
vi.mock('../../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))

import type { BotSpec } from '@superone/shared/bot'
import { parseBotSpec } from '@superone/shared/bot'
import { ensureBotsSchema, getBotSandboxRow, insertBotSandboxRow, setBotSandboxSchedule, type BotRow } from '../../db/db-bots'
import { configureBotService, _resetBotServiceForTests, type BotService } from '../../bots/bot-service'
import { botNodeId, setBotNodePort, type BotNodePort } from '../../bots/bot-node'
import type { DirectPairingHost } from '../direct-node-pairing'
import type { SandboxBackend, SandboxLaunch, SandboxRunState } from './sandbox-backends'
import { SandboxManager, setSandboxManager, BACKEND_MISSING_MESSAGE, type SandboxManagerDeps } from './sandbox-manager'

let db: Database.Database
let home: string
let bots: BotService
let clock: number

const spec: BotSpec = {
  version: 1, name: 'Crawler', description: 'Reads sites.', runtime: { harnessId: 'claude' },
  computer: { kind: 'sandbox', environmentId: 'superone-bot-4f2a9c1e', gui: true },
}

function fakeBackend(id: SandboxBackend['id'], installed = true) {
  const power = { up: installed, isolateFails: false, moves: false }
  const calls: string[] = []
  const states = new Map<string, SandboxRunState>()
  const images = new Set<string>()
  const launches: SandboxLaunch[] = []
  const backend: SandboxBackend = {
    id,
    available: async () => power.up,
    imageExists: async (tag) => images.has(tag),
    buildImage: async (tag, dockerfile, opts) => { calls.push(opts?.pull === false ? `build ${tag} --no-pull` : `build ${tag}`); expect(dockerfile).toContain('FROM '); images.add(tag) },
    // A backend that is down answers no inspect: generic backends report that as missing.
    // Like the real backends: an engine that is down cannot say whether a container exists.
    state: async (name) => {
      if (!power.up) throw new Error(`${id} container inspect failed`)
      return states.get(name) ?? 'missing'
    },
    create: async (launch) => { calls.push(`create ${launch.name}`); launches.push(launch); states.set(launch.name, 'running') },
    isolate: async (name) => {
      calls.push(`isolate ${name}`)
      if (power.isolateFails) throw new Error('network connect refused')
      return power.moves ? async () => { calls.push(`unisolate ${name}`) } : null
    },
    start: async (name) => { calls.push(`start ${name}`); states.set(name, 'running') },
    stop: async (name) => { calls.push(`stop ${name}`); states.set(name, 'stopped') },
    remove: async (name) => { calls.push(`remove ${name}`); states.delete(name) },
    exec: async (name, argv) => { calls.push(`exec ${name} ${argv.join(' ')}`); return '{"environmentId":"env-sbx","expiresAt":1,"pairingToken":"tok-1"}\n' },
  }
  return { backend, calls, states, launches, power }
}

function fakeHost() {
  const known: Array<{ connectionId: string; baseUrl?: string; label?: string }> = []
  const forgotten: string[] = []
  const host = {
    connections: { listKnown: () => known as never },
    connect: vi.fn(async () => ({}) as never),
    forget: (id: string) => { forgotten.push(id) },
    pairRemote: vi.fn(async (input: { baseUrl?: string; pairingToken: string; label?: string }) => {
      known.push({ connectionId: 'conn-sbx', baseUrl: input.baseUrl, label: input.label })
      return { connectionId: 'conn-sbx', persisted: true } as never
    }),
  } as unknown as DirectPairingHost & { pairRemote: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> }
  return { host, forgotten }
}

function manager(backends: SandboxBackend[], host: DirectPairingHost, opts: { healthy?: () => boolean; hasSchedule?: SandboxManagerDeps['hasSchedule']; canRun?: SandboxManagerDeps['canRun']; warn?: (message: string) => void } = {}) {
  let port = 49_200
  return new SandboxManager({
    backends,
    superoneHome: () => home,
    cliVersion: () => '0.9.0-alpha.3',
    host: async () => host,
    probe: async () => (opts.healthy?.() ?? true) ? { ok: true, environmentId: 'env-sbx' } : { ok: false, error: 'connection refused' },
    freePort: async () => ++port,
    user: () => ({ uid: 501, gid: 20 }),
    onChanged: vi.fn(),
    now: () => clock,
    sleep: async (ms) => { clock += ms },
    healthTimeoutMs: 5_000,
    idleMs: 30 * 60_000,
    ...(opts.hasSchedule ? { hasSchedule: opts.hasSchedule } : {}),
    ...(opts.canRun ? { canRun: opts.canRun } : {}),
    ...(opts.warn ? { warn: opts.warn } : {}),
  })
}

function nodePort(): BotNodePort & { created: Array<Record<string, unknown>>; written: string[] } {
  const created: Array<Record<string, unknown>> = []
  const written: string[] = []
  return {
    created,
    written,
    paired: async () => true,
    environment: async (environmentId) => {
      if (environmentId !== 'env-sbx') throw new Error(`unknown ${environmentId}`)
      return { connectionId: 'conn-sbx', label: 'Crawler (sandbox)', harnessIds: ['claude'] }
    },
    openHome: async (_c, path) => ({ projectId: 'proj', path: path.replace('~', '/home/superone') }),
    writeFile: async (_c, input) => { written.push(input.relativePath) },
    createSession: async (_c, input) => { created.push(input as unknown as Record<string, unknown>); return { sessionId: `sbx-session-${created.length}` } },
    projectKey: (connectionId, path) => `remote:${connectionId}:${path}`,
  }
}

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-sandbox-'))
  clock = Date.parse('2026-11-29T00:00:00.000Z')
  bots = configureBotService({ superoneHome: () => home, isEnabled: () => true, defaultHarness: () => 'claude', getSession: () => null, disposeSession: async () => {} })
})

afterEach(() => {
  setSandboxManager(null)
  setBotNodePort(null)
  _resetBotServiceForTests()
  rmSync(home, { recursive: true, force: true })
})

describe('a sandbox in the definition', () => {
  it('is named like a container and may ask for a display', () => {
    expect(parseBotSpec(spec)).toMatchObject({ ok: true, value: { computer: { kind: 'sandbox', environmentId: 'superone-bot-4f2a9c1e', gui: true } } })
    expect(parseBotSpec({ ...spec, computer: { kind: 'sandbox', environmentId: 'my sandbox; rm -rf /' } })).toMatchObject({ ok: false })
  })
})

describe('SandboxManager', () => {
  it('builds, creates, waits for and pairs the sandbox on the first start, mounting only the bot\'s home and the shared folder', async () => {
    const sbx = fakeBackend('sbx', false)
    const docker = fakeBackend('docker')
    const { host } = fakeHost()
    const sandboxes = manager([sbx.backend, docker.backend], host)
    const row = bots.create({ spec })
    let healthy = 0
    const slow = manager([sbx.backend, docker.backend], host, { healthy: () => ++healthy > 2 })
    expect(await slow.ensureRunning(row)).toEqual({ environmentId: 'env-sbx', connectionId: 'conn-sbx' })
    expect(docker.calls).toEqual([
      'build superone-bot-sandbox:0.9.0-alpha.3',
      'build superone-bot-sandbox-gui:0.9.0-alpha.3 --no-pull',
      'create superone-bot-4f2a9c1e',
      'exec superone-bot-4f2a9c1e superone pair-create',
    ])
    const launch = docker.launches[0]!
    expect(launch).toMatchObject({ image: 'superone-bot-sandbox-gui:0.9.0-alpha.3', port: 49_201, guiPort: 49_202, user: { uid: 501, gid: 20 }, nodeArgs: ['--label', 'Crawler (sandbox)'] })
    expect(launch.mounts).toEqual([
      { host: row.homePath, container: `/home/superone/.superone/bots/${row.id}` },
      { host: join(home, 'bots', 'shared'), container: '/home/superone/.superone/bots/shared', readOnly: true },
      { host: join(home, 'bots', 'machines', 'sandbox-superone-bot-4f2a9c1e'), container: '/home/superone/.superone/bots/machine', readOnly: true },
    ])
    expect(host.pairRemote).toHaveBeenCalledWith({ baseUrl: 'http://127.0.0.1:49201', pairingToken: 'tok-1', label: 'Crawler (sandbox)' })
    expect(getBotSandboxRow('superone-bot-4f2a9c1e')).toMatchObject({ backend: 'docker', environmentId: 'env-sbx', connectionId: 'conn-sbx' })
    expect(slow.view(row)).toEqual({ state: 'running', backend: 'docker', port: 49_201, environmentId: 'env-sbx', guiUrl: 'http://127.0.0.1:49202/vnc.html?autoconnect=1&resize=scale' })

    // Later starts reuse the sandbox and its pairing.
    docker.calls.length = 0
    docker.states.set('superone-bot-4f2a9c1e', 'stopped')
    await sandboxes.ensureRunning(row)
    expect(docker.calls).toEqual(['isolate superone-bot-4f2a9c1e', 'start superone-bot-4f2a9c1e'])
    expect(host.pairRemote).toHaveBeenCalledTimes(1)
    expect(host.connect).toHaveBeenCalledWith('conn-sbx')
  })

  it('reports a missing backend and an unhealthy node without leaving a half state', async () => {
    const { host } = fakeHost()
    const row = bots.create({ spec })
    const none = manager([fakeBackend('sbx', false).backend, fakeBackend('docker', false).backend], host)
    await expect(none.ensureRunning(row)).rejects.toThrow(BACKEND_MISSING_MESSAGE)
    expect(none.view(row)).toMatchObject({ state: 'backend-missing' })

    const docker = fakeBackend('docker')
    const dead = manager([docker.backend], host, { healthy: () => false })
    await expect(dead.ensureRunning(row)).rejects.toThrow('did not answer at http://127.0.0.1:49201')
    expect(dead.view(row)).toMatchObject({ state: 'error', backend: 'docker', error: expect.stringContaining('did not answer') })
  })

  it('builds the image before a bot is recorded, and does not pull the local GUI base', async () => {
    const docker = fakeBackend('docker')
    const sandboxes = manager([docker.backend], fakeHost().host)
    await sandboxes.ensureImage({ gui: true })
    expect(docker.calls).toEqual([
      'build superone-bot-sandbox:0.9.0-alpha.3',
      'build superone-bot-sandbox-gui:0.9.0-alpha.3 --no-pull',
    ])
    expect(bots.list().some((bot) => bot.name === 'Crawler')).toBe(false)
  })

  it('does not record a bot when its sandbox image cannot be built', async () => {
    const docker = fakeBackend('docker')
    docker.backend.buildImage = async () => { throw new Error('docker build failed (exit 1)') }
    setSandboxManager(manager([docker.backend], fakeHost().host))
    await expect(bots.createReady({ spec, skipGreeting: true })).rejects.toThrow('docker build failed')
    expect(bots.list().some((bot) => bot.name === 'Crawler')).toBe(false)
  })

  it('removes a bot whose sandbox does not come up', async () => {
    const docker = fakeBackend('docker')
    setSandboxManager(manager([docker.backend], fakeHost().host, { healthy: () => false }))
    await expect(bots.createReady({ spec, skipGreeting: true })).rejects.toThrow('did not answer')
    expect(bots.list().some((bot) => bot.name === 'Crawler')).toBe(false)
    expect(getBotSandboxRow('superone-bot-4f2a9c1e')).toBeNull()
  })

  it('starts once for concurrent callers and stops after the idle period with nothing seen', async () => {
    const docker = fakeBackend('docker')
    const { host } = fakeHost()
    const sandboxes = manager([docker.backend], host)
    const row = bots.create({ spec })
    const [a, b] = await Promise.all([sandboxes.ensureRunning(row), sandboxes.ensureRunning(row)])
    expect(a).toEqual(b)
    expect(docker.calls.filter((call) => call.startsWith('create'))).toHaveLength(1)
    clock += 20 * 60_000
    sandboxes.touch('conn-sbx')
    clock += 20 * 60_000
    expect(await sandboxes.sweepIdle()).toEqual([])
    clock += 11 * 60_000
    expect(await sandboxes.sweepIdle()).toEqual(['superone-bot-4f2a9c1e'])
    expect(docker.states.get('superone-bot-4f2a9c1e')).toBe('stopped')
    expect(sandboxes.view(row)).toMatchObject({ state: 'stopped' })
  })

  it('sweeps a sandbox first started in this run, with no timer set at launch', async () => {
    const docker = fakeBackend('docker')
    const sandboxes = manager([docker.backend], fakeHost().host)
    const row = bots.create({ spec })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await sandboxes.ensureRunning(row)
      clock += 31 * 60_000
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(docker.states.get('superone-bot-4f2a9c1e')).toBe('stopped')
      expect(sandboxes.view(row)).toMatchObject({ state: 'stopped' })
    } finally {
      vi.useRealTimers()
      sandboxes.dispose()
    }
  })

  it('leaves an idle sandbox running while its bot has a routine switched on', async () => {
    const docker = fakeBackend('docker')
    const scheduled = { value: true as boolean | Error }
    const hasSchedule = vi.fn(async () => {
      if (scheduled.value instanceof Error) throw scheduled.value
      return scheduled.value
    })
    const sandboxes = manager([docker.backend], fakeHost().host, { hasSchedule })
    const row = bots.create({ spec })
    await sandboxes.ensureRunning(row)
    // Not asked before it is idle.
    expect(await sandboxes.sweepIdle()).toEqual([])
    expect(hasSchedule).not.toHaveBeenCalled()
    clock += 31 * 60_000
    expect(await sandboxes.sweepIdle()).toEqual([])
    expect(hasSchedule).toHaveBeenCalledWith({ botId: row.id, environmentId: 'env-sbx' })
    expect(docker.states.get('superone-bot-4f2a9c1e')).toBe('running')
    // A node that cannot be asked keeps nothing running.
    scheduled.value = new Error('node offline')
    expect(await sandboxes.sweepIdle()).toEqual(['superone-bot-4f2a9c1e'])
    sandboxes.dispose()
  })

  it('moves a stopped sandbox onto its own network before starting it, and starts it even when that fails', async () => {
    const docker = fakeBackend('docker')
    const warn = vi.fn()
    const sandboxes = manager([docker.backend], fakeHost().host, { warn })
    const row = bots.create({ spec })
    await sandboxes.ensureRunning(row)
    // Made with its network: nothing to move on the first start.
    expect(docker.calls.some((call) => call.startsWith('isolate'))).toBe(false)
    await sandboxes.stop(row)
    await sandboxes.ensureRunning(row)
    const moved = docker.calls.lastIndexOf('isolate superone-bot-4f2a9c1e')
    expect(docker.calls.slice(moved - 1, moved + 2)).toEqual(['stop superone-bot-4f2a9c1e', 'isolate superone-bot-4f2a9c1e', 'start superone-bot-4f2a9c1e'])
    expect(warn).not.toHaveBeenCalled()

    await sandboxes.stop(row)
    docker.power.isolateFails = true
    await sandboxes.ensureRunning(row)
    expect(sandboxes.view(row)).toMatchObject({ state: 'running' })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('stays on the shared network: network connect refused'))
    sandboxes.dispose()
  })

  it('puts a sandbox back on the network it had when it does not come up on its own, and stops trying in this run', async () => {
    const docker = fakeBackend('docker')
    const warn = vi.fn()
    // The node answers except right after the move.
    let answers = true
    const sandboxes = manager([docker.backend], fakeHost().host, { warn, healthy: () => answers })
    const row = bots.create({ spec })
    await sandboxes.ensureRunning(row)
    await sandboxes.stop(row)
    docker.power.moves = true
    docker.calls.length = 0
    answers = false
    const undone = docker.backend.isolate!
    docker.backend.isolate = async (name) => {
      const undo = await undone(name)
      return undo && (async () => { await undo(); answers = true })
    }
    await sandboxes.ensureRunning(row)
    expect(docker.calls.filter((call) => !call.startsWith('exec'))).toEqual([
      'isolate superone-bot-4f2a9c1e', 'start superone-bot-4f2a9c1e',
      'stop superone-bot-4f2a9c1e', 'unisolate superone-bot-4f2a9c1e', 'start superone-bot-4f2a9c1e',
    ])
    expect(sandboxes.view(row)).toMatchObject({ state: 'running' })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('stays on the shared network: The sandbox\'s node did not answer'))
    // The next start of this run leaves it where it works.
    await sandboxes.stop(row)
    docker.calls.length = 0
    await sandboxes.ensureRunning(row)
    expect(docker.calls.filter((call) => !call.startsWith('exec'))).toEqual(['start superone-bot-4f2a9c1e'])
    sandboxes.dispose()
  })

  it('stops every running sandbox when the app quits, and never throws', async () => {
    const docker = fakeBackend('docker')
    const warn = vi.fn()
    const sandboxes = manager([docker.backend], fakeHost().host, { warn })
    expect(await sandboxes.stopAll()).toEqual([])
    const first = bots.create({ spec })
    const second = bots.create({ spec: { ...spec, name: 'Reader', computer: { kind: 'sandbox', environmentId: 'superone-bot-0000aaaa' } } })
    const third = bots.create({ spec: { ...spec, name: 'Idle', computer: { kind: 'sandbox', environmentId: 'superone-bot-1111bbbb' } } })
    for (const row of [first, second, third]) await sandboxes.ensureRunning(row)
    await sandboxes.stop(third)
    const stop = docker.backend.stop
    docker.backend.stop = async (name) => {
      if (name === 'superone-bot-0000aaaa') throw new Error('daemon busy')
      return stop(name)
    }
    expect(await sandboxes.stopAll()).toEqual(['superone-bot-4f2a9c1e'])
    expect(docker.states.get('superone-bot-4f2a9c1e')).toBe('stopped')
    expect(sandboxes.view(first)).toMatchObject({ state: 'stopped' })
    expect(warn).toHaveBeenCalledWith('sandbox superone-bot-0000aaaa was not stopped: daemon busy')
    // Its record stays: the next launch finds it and the bot opens as before.
    expect(getBotSandboxRow('superone-bot-4f2a9c1e')).toBeTruthy()
  })

  it('keeps the sandbox and its ports when its backend is down, and finds it again afterwards', async () => {
    const docker = fakeBackend('docker')
    const { host } = fakeHost()
    const sandboxes = manager([docker.backend], host)
    const row = bots.create({ spec })
    await sandboxes.ensureRunning(row)
    const port = sandboxes.view(row)!.port
    await sandboxes.stop(row)

    docker.power.up = false
    await expect(sandboxes.ensureRunning(row)).rejects.toThrow('docker is not running')
    expect(sandboxes.view(row)!.port).toBe(port)

    docker.power.up = true
    await sandboxes.ensureRunning(row)
    expect(sandboxes.view(row)).toMatchObject({ state: 'running', port })
    expect(docker.calls.filter((call) => call.startsWith('create'))).toHaveLength(1)
    expect(docker.calls.filter((call) => call.startsWith('start'))).toEqual(['start superone-bot-4f2a9c1e'])
  })

  it('counts an idle sandbox as stopped, not broken, when its backend went down', async () => {
    const docker = fakeBackend('docker')
    const { host } = fakeHost()
    const sandboxes = manager([docker.backend], host)
    const row = bots.create({ spec })
    await sandboxes.ensureRunning(row)
    docker.power.up = false
    clock += 31 * 60_000
    expect(await sandboxes.sweepIdle()).toEqual(['superone-bot-4f2a9c1e'])
    expect(sandboxes.view(row)).toMatchObject({ state: 'stopped' })
    expect(sandboxes.view(row)!.error).toBeUndefined()
  })

  it('removes the sandbox and forgets its pairing when the bot is deleted', async () => {
    const docker = fakeBackend('docker')
    const { host, forgotten } = fakeHost()
    const sandboxes = manager([docker.backend], host)
    setSandboxManager(sandboxes)
    const row = bots.create({ spec })
    await sandboxes.ensureRunning(row)
    await bots.delete(row.id)
    expect(docker.calls).toContain('remove superone-bot-4f2a9c1e')
    expect(forgotten).toEqual(['conn-sbx'])
    expect(getBotSandboxRow('superone-bot-4f2a9c1e')).toBeNull()
  })

  it('refuses to delete the bot while its sandbox cannot be removed, and deletes it once it can', async () => {
    const docker = fakeBackend('docker')
    const { host } = fakeHost()
    const sandboxes = manager([docker.backend], host)
    setSandboxManager(sandboxes)
    const row = bots.create({ spec })
    await sandboxes.ensureRunning(row)

    docker.power.up = false
    await expect(bots.delete(row.id)).rejects.toThrow(/was not deleted: its sandbox could not be removed \(docker is not running/)
    expect(bots.get(row.id)).not.toBeNull()
    expect(bots.listDeleted()).toEqual([])
    expect(getBotSandboxRow('superone-bot-4f2a9c1e')).not.toBeNull()

    docker.power.up = true
    await bots.delete(row.id)
    expect(docker.calls).toContain('remove superone-bot-4f2a9c1e')
    expect(bots.listDeleted().map((bot) => bot.id)).toEqual([row.id])
  })

  it('deletes a bot whose sandbox was already removed outside SuperOne', async () => {
    const docker = fakeBackend('docker')
    const { host } = fakeHost()
    const sandboxes = manager([docker.backend], host)
    setSandboxManager(sandboxes)
    const row = bots.create({ spec })
    await sandboxes.ensureRunning(row)
    docker.states.delete('superone-bot-4f2a9c1e')
    await bots.delete(row.id)
    expect(docker.calls).not.toContain('remove superone-bot-4f2a9c1e')
    expect(getBotSandboxRow('superone-bot-4f2a9c1e')).toBeNull()
    expect(bots.get(row.id)).toBeNull()
  })
})

describe('sandboxes with routines, when the app starts', () => {
  const NAME = 'superone-bot-4f2a9c1e'
  const OTHER = 'superone-bot-0000aaaa'
  const other: BotSpec = { ...spec, name: 'Reader', computer: { kind: 'sandbox', environmentId: OTHER } }

  /** The sandbox ran, its node said whether the bot has a routine on, and the app was closed. */
  async function ranBefore(docker: ReturnType<typeof fakeBackend>, row: BotRow, name: string, hasSchedule: boolean) {
    const before = manager([docker.backend], fakeHost().host)
    await before.ensureRunning(row)
    setBotSandboxSchedule(name, hasSchedule)
    await before.stopAll()
    docker.calls.length = 0
  }
  const starts = (docker: ReturnType<typeof fakeBackend>) => docker.calls.filter((call) => call.startsWith('start') || call.startsWith('create'))

  it('starts the stopped sandbox of a bot with a routine switched on, and no other', async () => {
    const docker = fakeBackend('docker')
    const row = bots.create({ spec })
    const plain = bots.create({ spec: other })
    await ranBefore(docker, row, NAME, true)
    await ranBefore(docker, plain, OTHER, false)
    const sandboxes = manager([docker.backend], fakeHost().host)
    await sandboxes.startIdleTimer()
    expect(starts(docker)).toEqual([`start ${NAME}`])
    expect(sandboxes.view(row)).toMatchObject({ state: 'running' })
    expect(sandboxes.view(plain)).toMatchObject({ state: 'stopped' })
    // Asked once: nothing is left for the sweep to try again.
    expect(await sandboxes.startScheduled()).toEqual([])
    sandboxes.dispose()
  })

  it('leaves the sandbox of a paused bot stopped', async () => {
    const docker = fakeBackend('docker')
    const row = bots.create({ spec })
    await ranBefore(docker, row, NAME, true)
    const canRun = vi.fn(() => false)
    const sandboxes = manager([docker.backend], fakeHost().host, { canRun })
    await sandboxes.startIdleTimer()
    expect(canRun).toHaveBeenCalledWith(expect.objectContaining({ id: row.id }))
    expect(starts(docker)).toEqual([])
    // What its node said is kept for the launch after the resume.
    expect(getBotSandboxRow(NAME)!.hasSchedule).toBe(true)
    sandboxes.dispose()
  })

  it('starts neither a sandbox its bot left nor the one the bot runs in now', async () => {
    const docker = fakeBackend('docker')
    const row = bots.create({ spec })
    insertBotSandboxRow({ name: 'superone-bot-9999cccc', botId: row.id, backend: 'docker', port: 49_500, guiPort: null })
    setBotSandboxSchedule('superone-bot-9999cccc', true)
    docker.states.set('superone-bot-9999cccc', 'stopped')
    const sandboxes = manager([docker.backend], fakeHost().host)
    await sandboxes.startIdleTimer()
    expect(starts(docker)).toEqual([])
    sandboxes.dispose()
  })

  it('does not make a sandbox again that is gone: its routines went with it', async () => {
    const docker = fakeBackend('docker')
    const row = bots.create({ spec })
    await ranBefore(docker, row, NAME, true)
    docker.states.delete(NAME)
    const sandboxes = manager([docker.backend], fakeHost().host)
    await sandboxes.startIdleTimer()
    expect(starts(docker)).toEqual([])
    expect(getBotSandboxRow(NAME)!.hasSchedule).toBe(false)
    sandboxes.dispose()
  })

  it('forgets the routines of a sandbox that is made again when its bot is opened', async () => {
    const docker = fakeBackend('docker')
    const row = bots.create({ spec })
    await ranBefore(docker, row, NAME, true)
    docker.states.delete(NAME)
    const sandboxes = manager([docker.backend], fakeHost().host)
    await sandboxes.ensureRunning(row)
    expect(starts(docker)).toEqual([`create ${NAME}`])
    expect(getBotSandboxRow(NAME)!.hasSchedule).toBe(false)
    sandboxes.dispose()
  })

  it('waits for a backend that is not up yet, and starts the sandbox on a later sweep', async () => {
    const docker = fakeBackend('docker')
    const row = bots.create({ spec })
    await ranBefore(docker, row, NAME, true)
    docker.power.up = false
    const warn = vi.fn()
    const sandboxes = manager([docker.backend], fakeHost().host, { warn })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await sandboxes.startIdleTimer()
      expect(starts(docker)).toEqual([])
      expect(getBotSandboxRow(NAME)!.hasSchedule).toBe(true)
      // Not a failure of the bot's: nothing is reported against it.
      expect(sandboxes.view(row)).not.toMatchObject({ state: 'error' })
      expect(warn).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(starts(docker)).toEqual([])

      docker.power.up = true
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await vi.waitFor(() => expect(sandboxes.view(row)).toMatchObject({ state: 'running' }))
      expect(starts(docker)).toEqual([`start ${NAME}`])
    } finally {
      vi.useRealTimers()
      sandboxes.dispose()
    }
  })

  it('leaves alone a sandbox the user stopped while it waited for its backend', async () => {
    const docker = fakeBackend('docker')
    const row = bots.create({ spec })
    await ranBefore(docker, row, NAME, true)
    docker.power.up = false
    const sandboxes = manager([docker.backend], fakeHost().host)
    await sandboxes.startIdleTimer()
    await sandboxes.stop(row)
    docker.power.up = true
    expect(await sandboxes.startScheduled()).toEqual([])
    expect(starts(docker)).toEqual([])
    sandboxes.dispose()
  })

  it('starts no further sandbox once the app is quitting', async () => {
    const docker = fakeBackend('docker')
    const row = bots.create({ spec })
    const second = bots.create({ spec: other })
    await ranBefore(docker, row, NAME, true)
    await ranBefore(docker, second, OTHER, true)
    const sandboxes = manager([docker.backend], fakeHost().host)
    // The quit arrives while the first sandbox is coming up.
    const start = docker.backend.start
    let quit: Promise<string[]> | undefined
    docker.backend.start = async (name) => {
      await start(name)
      quit ??= sandboxes.stopAll()
    }
    await sandboxes.startIdleTimer()
    await quit
    expect(starts(docker)).toEqual([`start ${NAME}`])
    expect(docker.states.get(NAME)).toBe('stopped')
    expect(docker.states.get(OTHER)).toBe('stopped')
    sandboxes.dispose()
  })

  it('counts a sandbox as running that came up while it waited for its backend', async () => {
    const docker = fakeBackend('docker')
    const row = bots.create({ spec })
    await ranBefore(docker, row, NAME, true)
    docker.power.up = false
    const sandboxes = manager([docker.backend], fakeHost().host)
    await sandboxes.startIdleTimer()
    docker.power.up = true
    docker.states.set(NAME, 'running')
    expect(await sandboxes.startScheduled()).toEqual([])
    expect(starts(docker)).toEqual([])
    expect(sandboxes.view(row)).toMatchObject({ state: 'running' })
    sandboxes.dispose()
  })

  it('reports a sandbox that does not come up, and tries it once', async () => {
    const docker = fakeBackend('docker')
    const row = bots.create({ spec })
    await ranBefore(docker, row, NAME, true)
    const warn = vi.fn()
    const sandboxes = manager([docker.backend], fakeHost().host, { healthy: () => false, warn })
    await sandboxes.startIdleTimer()
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^sandbox ${NAME} was not started for its routines: `)))
    expect(sandboxes.view(row)).toMatchObject({ state: 'error' })
    docker.calls.length = 0
    expect(await sandboxes.startScheduled()).toEqual([])
    expect(starts(docker)).toEqual([])
    sandboxes.dispose()
  })
})

describe('a sandbox bot\'s Home Thread', () => {
  it('starts the sandbox, then opens the thread on its node with the real files, the index and the sandbox rules', async () => {
    const docker = fakeBackend('docker')
    const { host } = fakeHost()
    setSandboxManager(manager([docker.backend], host))
    const port = nodePort()
    setBotNodePort(port)
    const row = bots.create({ spec, soul: 'Read carefully.' })
    mkdirSync(join(row.homePath!, 'memory'), { recursive: true })
    writeFileSync(join(row.homePath!, 'memory', 'crawl.md'), '---\ntype: Playbook\ndescription: How to crawl politely\n---\nWait between requests.\n')
    expect(botNodeId(row)).toBe('superone-bot-4f2a9c1e')
    const thread = await bots.openHome(row.id)
    expect(thread).toEqual({ botId: row.id, sessionId: 'sbx-session-1', projectPath: `remote:conn-sbx:/home/superone/.superone/bots/${row.id}` })
    expect(botNodeId(row)).toBe('env-sbx')
    // The home is mounted: nothing is copied into it.
    expect(port.written).toEqual([])
    const prompt = (port.created[0] as { systemPromptAppend: string }).systemPromptAppend
    expect(prompt).toContain('You run in a sandbox of your own.')
    expect(prompt).toContain('/home/superone/.superone/bots/shared/USER.md and /home/superone/.superone/bots/machine/MACHINE.md are read-only')
    expect(prompt).toContain('git clone it into')
    expect(prompt).toContain('How to crawl politely')
    expect(prompt).toContain('Read carefully.')
    expect(bots.get(row.id)?.sandbox).toMatchObject({ state: 'running', backend: 'docker' })
  })
})
