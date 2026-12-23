/**
 * Managed sandboxes for sandbox bots (docs/features/bots.md §In a sandbox).
 * A sandbox is a node this desktop owns. Its image is built before the bot is
 * recorded; the container is started before the bot is shown, and again on
 * demand when a stopped sandbox's session is opened or when its bot has a
 * routine to run. It is paired like the local lab (a pairing token minted
 * inside it), and stopped after a while with nothing seen from it, and when
 * the app quits.
 */

import { createServer } from 'node:net'
import { join } from 'node:path'
import type { BotSandboxBackendId, BotSandboxView } from '@superone/shared/bot-sandbox'
import { botMachineDir, botSharedDir, ensureBotMachine } from '@superone/runtime/fs/bot-home'
import {
  deleteBotSandboxRow,
  getBotRow,
  getBotSandboxRow,
  insertBotSandboxRow,
  listBotSandboxRows,
  setBotSandboxNode,
  setBotSandboxSchedule,
  touchBotSandbox,
  type BotRow,
  type BotSandboxRow,
} from '../../db/db-bots'
import type { NodeHealth, DirectPairingHost } from '../direct-node-pairing'
import { pairNodeAt, probeNodeHealth } from '../direct-node-pairing'
import { spawnProcess } from './process-runner'
import { defaultSandboxBackends, type SandboxBackend, type SandboxLaunch } from './sandbox-backends'
import { SANDBOX_HOME, sandboxDockerfile, sandboxGuiDockerfile, sandboxImageTag } from './sandbox-image'

/** A sandbox with nothing seen from it for this long is stopped. */
export const SANDBOX_IDLE_MS = 30 * 60_000
const HEALTH_TIMEOUT_MS = 90_000
const HEALTH_POLL_MS = 1_000
const SWEEP_MS = 5 * 60_000
const TOUCH_WRITE_MS = 60_000

export interface SandboxManagerDeps {
  /** In preference order; the first available one runs new sandboxes. */
  backends: SandboxBackend[]
  superoneHome: () => string
  /** The CLI version the image installs: this desktop's. */
  cliVersion: () => string
  host: () => Promise<DirectPairingHost>
  probe: (baseUrl: string) => Promise<NodeHealth>
  freePort: () => Promise<number>
  /** This machine's user, for the files the bot writes in its home. */
  user?: () => { uid: number; gid: number } | null
  /** A bot's sandbox view changed (no id: possibly every sandbox bot's). */
  onChanged: (botId?: string) => void
  /**
   * The bot has work that starts by itself in its sandbox (a routine that is
   * switched on): an idle sandbox is then left running, since stopped it would
   * never run it.
   */
  hasSchedule?: (sandbox: { botId: string; environmentId: string }) => Promise<boolean>
  /** The bot may start turns of its own (it is not paused): only then is its sandbox started for its routines. */
  canRun?: (bot: BotRow) => boolean
  warn?: (message: string) => void
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  healthTimeoutMs?: number
  idleMs?: number
}

type Sandboxed = BotRow & { spec: NonNullable<BotRow['spec']> & { computer: { kind: 'sandbox'; environmentId: string; gui?: boolean } } }

export function isSandboxBot(bot: BotRow): bot is Sandboxed {
  return bot.spec?.computer.kind === 'sandbox'
}

function failed(message: string): Error {
  return Object.assign(new Error(message), { code: 'failed_precondition' })
}

export const BACKEND_MISSING_MESSAGE = 'No sandbox backend on this machine. Install Docker Sandboxes (sbx), Docker or Podman, then try again.'

export class SandboxManager {
  private detected: SandboxBackend | null | undefined
  private detecting: Promise<SandboxBackend | null> | null = null
  private readonly starting = new Map<string, Promise<{ environmentId: string; connectionId: string }>>()
  private readonly errors = new Map<string, string>()
  private readonly running = new Set<string>()
  /** Connection id → sandbox name, for the sandboxes paired since launch or seen running. */
  private readonly byConnection = new Map<string, string>()
  private readonly touchedAt = new Map<string, number>()
  private timer: ReturnType<typeof setInterval> | null = null
  private learned = false
  /** Sandboxes to start for their bot's routines once their backend is up; the user's own Start or Stop takes one out. */
  private readonly scheduled = new Set<string>()
  /** Sandboxes that did not come up on a network of their own in this run. */
  private readonly sharedNetwork = new Set<string>()

  constructor(private readonly deps: SandboxManagerDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** The backend new sandboxes run on, or null when none is installed. Checked once. */
  async backend(): Promise<SandboxBackend | null> {
    if (this.detected !== undefined) return this.detected
    this.detecting ??= (async () => {
      for (const backend of this.deps.backends) {
        if (await backend.available().catch(() => false)) return backend
      }
      return null
    })()
    this.detected = await this.detecting
    return this.detected
  }

  /** A backend answered after the one check at launch found none (Docker Desktop still starting): the next question looks again. */
  private backendAnswered(): void {
    if (this.detected !== null) return
    this.detected = undefined
    this.detecting = null
  }

  private backendFor(row: BotSandboxRow | null): Promise<SandboxBackend | null> {
    const recorded = row ? this.deps.backends.find((backend) => backend.id === row.backend) : undefined
    return recorded ? Promise.resolve(recorded) : this.backend()
  }

  /** What the bot's row and the Bots page show; never waits on a backend. */
  view(bot: BotRow): BotSandboxView | undefined {
    if (!isSandboxBot(bot)) return undefined
    const name = bot.spec.computer.environmentId
    const row = getBotSandboxRow(name)
    const base = {
      ...(row ? { backend: row.backend as BotSandboxBackendId, port: row.port } : {}),
      ...(row?.environmentId ? { environmentId: row.environmentId } : {}),
    }
    if (this.starting.has(name)) return { state: 'starting', ...base }
    const error = this.errors.get(name)
    if (error) return { state: this.detected === null ? 'backend-missing' : 'error', ...base, error }
    if (this.detected === null) return { state: 'backend-missing', ...base }
    if (this.running.has(name)) {
      return { state: 'running', ...base, ...(row?.guiPort && bot.spec.computer.gui ? { guiUrl: `http://127.0.0.1:${row.guiPort}/vnc.html?autoconnect=1&resize=scale` } : {}) }
    }
    return { state: 'stopped', ...base }
  }

  /**
   * Build the image a sandbox bot needs. Called before the bot is recorded:
   * a build that fails leaves no bot. The GUI image is layered on the local
   * base, so that build does not ask a registry for the base.
   */
  async ensureImage(computer: { gui?: boolean }): Promise<void> {
    const backend = await this.backend()
    if (!backend) throw failed(BACKEND_MISSING_MESSAGE)
    if (!(await backend.available())) throw failed(`${backend.id} is not running. Start it, then try again.`)
    this.backendAnswered()
    await this.imageFor(backend, computer.gui === true)
  }

  /** The node environment the bot's sessions run in, starting and pairing the sandbox as needed. */
  ensureRunning(bot: BotRow): Promise<{ environmentId: string; connectionId: string }> {
    if (!isSandboxBot(bot)) return Promise.reject(failed(`${bot.name} does not run in a sandbox.`))
    const name = bot.spec.computer.environmentId
    this.scheduled.delete(name)
    const inFlight = this.starting.get(name)
    if (inFlight) return inFlight
    const started = this.start(bot).then(
      (node) => {
        this.errors.delete(name)
        this.running.add(name)
        // The first sandbox of this run is swept like those found at launch.
        this.sweepOnTimer()
        return node
      },
      (err: unknown) => {
        this.errors.set(name, err instanceof Error ? err.message : String(err))
        throw err
      },
    ).finally(() => {
      this.starting.delete(name)
      this.deps.onChanged(bot.id)
    })
    this.starting.set(name, started)
    this.errors.delete(name)
    this.deps.onChanged(bot.id)
    return started
  }

  private async start(bot: Sandboxed): Promise<{ environmentId: string; connectionId: string }> {
    const { environmentId: name, gui } = bot.spec.computer
    if (!bot.homePath) throw failed(`${bot.name} has no home folder.`)
    let row = getBotSandboxRow(name)
    const backend = await this.backendFor(row)
    if (!backend) throw failed(BACKEND_MISSING_MESSAGE)
    // A backend that is down cannot say whether the sandbox exists: its row and ports stay, and the next start finds it again.
    if (row && !(await backend.available())) throw failed(`${backend.id} is not running. Start it, then try again.`)
    this.backendAnswered()
    const state = row ? await backend.state(name) : 'missing'
    if (state === 'missing') {
      // A sandbox removed outside SuperOne is made again, on fresh ports.
      row = insertBotSandboxRow({ name, botId: bot.id, backend: backend.id, port: await this.deps.freePort(), guiPort: gui ? await this.deps.freePort() : null })
      await backend.create(await this.launch(bot, backend, row))
    }
    const baseUrl = `http://127.0.0.1:${row!.port}`
    const health = state === 'stopped' ? await this.startStopped(backend, name, baseUrl) : await this.waitForHealth(baseUrl)
    const paired = await pairNodeAt(await this.deps.host(), {
      baseUrl,
      label: `${bot.name} (sandbox)`,
      mintToken: async () => {
        const out = await backend.exec(name, ['superone', 'pair-create'])
        const line = out.split('\n').map((item) => item.trim()).find((item) => item.startsWith('{'))
        const token = line ? (JSON.parse(line) as { pairingToken?: string }).pairingToken : undefined
        if (!token) throw new Error('The sandbox did not return a pairing token.')
        return token
      },
    })
    setBotSandboxNode(name, { environmentId: health.environmentId!, connectionId: paired.connectionId })
    this.byConnection.set(paired.connectionId, name)
    touchBotSandbox(name, new Date(this.now()).toISOString())
    return { environmentId: health.environmentId!, connectionId: paired.connectionId }
  }

  /**
   * Start a stopped sandbox. One made before sandboxes had networks of their
   * own is moved onto its own first, while it is down. Starting it matters
   * more than the move: a sandbox that does not come up afterwards is put
   * back on the network it had and started once more, and is left there for
   * the rest of this run.
   */
  private async startStopped(backend: SandboxBackend, name: string, baseUrl: string): Promise<NodeHealth> {
    const stays = (why: unknown) => this.deps.warn?.(`sandbox ${name} stays on the shared network: ${why instanceof Error ? why.message : String(why)}`)
    const undo = this.sharedNetwork.has(name) ? null : await backend.isolate?.(name).catch((err: unknown) => {
      stays(err)
      return null
    }) ?? null
    try {
      await backend.start(name)
      return await this.waitForHealth(baseUrl)
    } catch (err) {
      if (!undo) throw err
      stays(err)
      this.sharedNetwork.add(name)
      await backend.stop(name).catch(() => {})
      await undo()
      await backend.start(name)
      return this.waitForHealth(baseUrl)
    }
  }

  /** The image for this desktop's CLI, built when it is not already local. */
  private async imageFor(backend: SandboxBackend, gui: boolean): Promise<string> {
    const version = this.deps.cliVersion()
    const baseTag = sandboxImageTag(version, false)
    if (!(await backend.imageExists(baseTag))) await backend.buildImage(baseTag, sandboxDockerfile(version))
    if (!gui) return baseTag
    const image = sandboxImageTag(version, true)
    if (!(await backend.imageExists(image))) await backend.buildImage(image, sandboxGuiDockerfile(baseTag), { pull: false })
    return image
  }

  private async launch(bot: Sandboxed, backend: SandboxBackend, row: BotSandboxRow): Promise<SandboxLaunch> {
    const image = await this.imageFor(backend, bot.spec.computer.gui === true)
    const bots = join(SANDBOX_HOME, '.superone', 'bots')
    const user = this.deps.user?.() ?? null
    ensureBotMachine(this.deps.superoneHome(), bot.spec.computer)
    return {
      name: row.name,
      image,
      port: row.port,
      ...(row.guiPort ? { guiPort: row.guiPort } : {}),
      // The node's `~/.superone/bots/<botId>` is the bot's home on this machine (see nodeBotHomePath).
      mounts: [
        { host: bot.homePath!, container: `${bots}/${bot.id}` },
        { host: botSharedDir(this.deps.superoneHome()), container: `${bots}/shared`, readOnly: true },
        { host: botMachineDir(this.deps.superoneHome(), bot.spec.computer), container: `${bots}/machine`, readOnly: true },
      ],
      nodeArgs: ['--label', `${bot.name} (sandbox)`],
      ...(user ? { user } : {}),
    }
  }

  private async waitForHealth(baseUrl: string): Promise<NodeHealth> {
    const deadline = this.now() + (this.deps.healthTimeoutMs ?? HEALTH_TIMEOUT_MS)
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    let last: NodeHealth = { ok: false, error: 'not started' }
    for (;;) {
      last = await this.deps.probe(baseUrl)
      if (last.ok && last.environmentId) return last
      if (this.now() >= deadline) throw failed(`The sandbox's node did not answer at ${baseUrl} (${last.error ?? 'no answer'}).`)
      await sleep(HEALTH_POLL_MS)
    }
  }

  async stop(bot: BotRow): Promise<void> {
    if (!isSandboxBot(bot)) return
    const name = bot.spec.computer.environmentId
    this.scheduled.delete(name)
    await this.starting.get(name)?.catch(() => {})
    const row = getBotSandboxRow(name)
    const backend = await this.backendFor(row)
    if (row && backend && (await backend.state(name).catch(() => 'missing')) === 'running') await backend.stop(name)
    this.running.delete(name)
    this.errors.delete(name)
    this.deps.onChanged(bot.id)
  }

  /**
   * A deleted bot: its sandbox and the pairing with its node go too; its home was this machine's all along.
   * Throws, removing nothing, when the backend cannot be asked to remove the container.
   */
  async remove(bot: BotRow): Promise<void> {
    if (!isSandboxBot(bot)) return
    const name = bot.spec.computer.environmentId
    await this.starting.get(name)?.catch(() => {})
    const row = getBotSandboxRow(name)
    if (row) {
      // Leaving a container behind is worse than refusing: it keeps running with the bot's sign-ins.
      const backend = await this.backendFor(row)
      if (!backend) throw failed(`${row.backend}, which made the sandbox, is not installed, so the sandbox cannot be removed. Install ${row.backend} again, then try again.`)
      if (!(await backend.available())) throw failed(`${backend.id} is not running, so the sandbox cannot be removed. Start it, then try again.`)
      // One removed outside SuperOne is already gone.
      if ((await backend.state(name)) !== 'missing') await backend.remove(name)
    }
    if (row?.connectionId) {
      (await this.deps.host()).forget(row.connectionId)
      this.byConnection.delete(row.connectionId)
    }
    deleteBotSandboxRow(name)
    this.scheduled.delete(name)
    this.running.delete(name)
    this.errors.delete(name)
  }

  /**
   * Something was seen from the node with this connection id. Called for
   * every streamed event, so it only looks at running sandboxes and writes at
   * most once a minute per sandbox.
   */
  touch(connectionId: string | undefined): void {
    if (!connectionId || !this.running.size) return
    const name = this.byConnection.get(connectionId)
    if (!name || !this.running.has(name)) return
    const now = this.now()
    if (now - (this.touchedAt.get(name) ?? 0) < TOUCH_WRITE_MS) return
    this.touchedAt.set(name, now)
    touchBotSandbox(name, new Date(now).toISOString())
  }

  /** Stop the sandboxes nothing was seen from for the idle period. */
  async sweepIdle(): Promise<string[]> {
    const backend = await this.backend()
    const stopped: string[] = []
    for (const row of listBotSandboxRows()) {
      if (!this.running.has(row.name) || this.starting.has(row.name)) continue
      if (this.now() - Date.parse(row.lastUsedAt) < (this.deps.idleMs ?? SANDBOX_IDLE_MS)) continue
      // A check that fails keeps nothing running: the sandbox starts again when the bot is opened.
      if (row.environmentId && await this.deps.hasSchedule?.({ botId: row.botId, environmentId: row.environmentId }).catch(() => false)) continue
      // The question took a while: it may have been stopped or restarted meanwhile.
      if (!this.running.has(row.name) || this.starting.has(row.name)) continue
      const own = this.deps.backends.find((item) => item.id === row.backend) ?? backend
      try {
        if (own && (await own.state(row.name).catch(() => 'missing')) === 'running') await own.stop(row.name)
        this.running.delete(row.name)
        stopped.push(row.name)
        this.deps.onChanged(row.botId)
      } catch (err) {
        this.errors.set(row.name, err instanceof Error ? err.message : String(err))
      }
    }
    return stopped
  }

  /**
   * Learn which sandboxes already run (after a restart), sweep every few
   * minutes, and start the sandboxes whose bots have routines to run in them.
   * Never throws.
   */
  async startIdleTimer(): Promise<void> {
    if (this.learned) return
    this.learned = true
    const backend = await this.backend()
    for (const row of listBotSandboxRows()) {
      const own = this.deps.backends.find((item) => item.id === row.backend) ?? backend
      if (own && (await own.state(row.name).catch(() => 'missing')) === 'running') this.running.add(row.name)
      if (row.connectionId) this.byConnection.set(row.connectionId, row.name)
      if (row.hasSchedule) this.scheduled.add(row.name)
    }
    // Rows were drawn before the backend was known; "backend missing" and "running" show now.
    this.deps.onChanged()
    this.sweepOnTimer()
    await this.startScheduled()
  }

  /**
   * Start, one at a time, the stopped sandboxes whose bots have a routine
   * switched on in them (docs/features/bots.md §In a sandbox): the app was
   * closed, so they were stopped, and stopped they run nothing. Only a sandbox
   * its bot still runs in, of a bot that is not paused, and only one the
   * backend still has: a sandbox that is gone took its routines with it and is
   * not made again unasked. One whose backend is not up yet waits for the
   * next sweep; every other is tried once. Never throws; returns the names it
   * started.
   */
  async startScheduled(): Promise<string[]> {
    const started: string[] = []
    for (const name of [...this.scheduled]) {
      // Started or stopped by the user while an earlier one came up.
      if (!this.scheduled.has(name)) continue
      const row = getBotSandboxRow(name)
      const bot = row?.hasSchedule ? getBotRow(row.botId) : null
      const own = row ? this.deps.backends.find((item) => item.id === row.backend) : undefined
      if (!bot || !isSandboxBot(bot) || bot.spec.computer.environmentId !== name || this.deps.canRun?.(bot) === false || !own || this.running.has(name) || this.starting.has(name)) {
        this.scheduled.delete(name)
        continue
      }
      try {
        if (!(await own.available())) continue
        this.backendAnswered()
        const state = await own.state(name)
        // Taken off the list meanwhile: the user started or stopped it, or the app is quitting.
        if (!this.scheduled.delete(name)) continue
        if (state === 'running') {
          this.running.add(name)
          this.deps.onChanged(bot.id)
          continue
        }
        if (state === 'missing') {
          setBotSandboxSchedule(name, false)
          continue
        }
        await this.ensureRunning(bot)
        started.push(name)
      } catch (err) {
        this.deps.warn?.(`sandbox ${name} was not started for its routines: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return started
  }

  private sweepOnTimer(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      void this.sweepIdle()
      if (this.scheduled.size) void this.startScheduled()
    }, SWEEP_MS)
    this.timer.unref?.()
  }

  /**
   * The app is quitting: every sandbox this desktop runs is stopped, so none
   * keeps memory and CPU with nothing to talk to. Their files stay, and each
   * starts again when its bot is opened. Never throws; returns the names it
   * stopped.
   */
  async stopAll(): Promise<string[]> {
    this.dispose()
    const rows = listBotSandboxRows()
    // No sandbox bot: no backend is probed on the way out.
    if (!rows.length) return []
    const backend = await this.backend().catch(() => null)
    const stopped = await Promise.all(rows.map(async (row) => {
      await this.starting.get(row.name)?.catch(() => {})
      const own = this.deps.backends.find((item) => item.id === row.backend) ?? backend
      try {
        if (!own || (await own.state(row.name)) !== 'running') return null
        await own.stop(row.name)
        this.running.delete(row.name)
        return row.name
      } catch (err) {
        this.deps.warn?.(`sandbox ${row.name} was not stopped: ${err instanceof Error ? err.message : String(err)}`)
        return null
      }
    }))
    return stopped.filter((name): name is string => name !== null)
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    // Nothing more is started for its routines: `stopAll` passes each sandbox once.
    this.scheduled.clear()
  }
}

/** A free port on this machine's loopback for a sandbox to publish on. */
export function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('no port'))))
    })
  })
}

/** The production manager: real backends, health and ports. */
export function createSandboxManager(deps: Pick<SandboxManagerDeps, 'superoneHome' | 'cliVersion' | 'host' | 'onChanged' | 'hasSchedule' | 'canRun' | 'warn'>): SandboxManager {
  return new SandboxManager({
    ...deps,
    backends: defaultSandboxBackends(spawnProcess),
    probe: (baseUrl) => probeNodeHealth(baseUrl),
    freePort: freeLoopbackPort,
    user: () => (typeof process.getuid === 'function' && typeof process.getgid === 'function' ? { uid: process.getuid(), gid: process.getgid() } : null),
  })
}

let current: SandboxManager | null = null

export function setSandboxManager(manager: SandboxManager | null): void {
  current?.dispose()
  current = manager
}

export function getSandboxManager(): SandboxManager | null {
  return current
}
