/**
 * The two sandbox backends behind one interface: Docker Sandboxes (`sbx`, a
 * microVM per sandbox) and a plain container (`docker` or `podman`). Both run
 * the sandbox image with the bot's home mounted read-write, `bots/shared`
 * read-only, the node's port published on loopback only, and nothing else
 * from this machine: no home folder and no Docker socket. A container is not
 * given the SSH agent socket. sbx 0.57 has no flag for that. A container
 * gets a network of its own, named like it, so no other container
 * (another bot's sandbox included) reaches the ports inside it; a microVM
 * shares none to begin with.
 */

import type { BotSandboxBackendId } from '@superone/shared/bot-sandbox'
import { SANDBOX_GUI_PORT, SANDBOX_NODE_PORT } from '@superone/shared/bot-sandbox'
import type { ProcessRunner } from './process-runner'

export interface SandboxMount {
  host: string
  container: string
  readOnly?: boolean
}

export interface SandboxLaunch {
  name: string
  image: string
  /** The node's port on this machine's loopback. */
  port: number
  /** noVNC's port on loopback, for a GUI sandbox. */
  guiPort?: number
  mounts: SandboxMount[]
  /** Extra arguments to the node (`superone start …`). */
  nodeArgs: string[]
  /** Run as this machine's user so files written in the bot's home stay the user's. */
  user?: { uid: number; gid: number }
}

export type SandboxRunState = 'running' | 'stopped' | 'missing'

export interface SandboxBackend {
  id: BotSandboxBackendId
  available(): Promise<boolean>
  imageExists(tag: string): Promise<boolean>
  /**
   * Build `tag` from a Dockerfile given as text. `pull: false` keeps a base
   * that exists only on this machine (the GUI image's base); the default
   * pulls, so a public base is not a stale local copy.
   */
  buildImage(tag: string, dockerfile: string, opts?: { pull?: boolean }): Promise<void>
  state(name: string): Promise<SandboxRunState>
  /** Create and start. */
  create(launch: SandboxLaunch): Promise<void>
  /**
   * Move a stopped sandbox made on the engine's shared network onto its own.
   * Returns how to put it back, or null when nothing was moved. Absent where
   * a sandbox never shares a network.
   */
  isolate?(name: string): Promise<(() => Promise<void>) | null>
  start(name: string): Promise<void>
  stop(name: string): Promise<void>
  remove(name: string): Promise<void>
  /** Run a command as the node's user; returns stdout. */
  exec(name: string, argv: readonly string[]): Promise<string>
}

const BUILD_TIMEOUT_MS = 20 * 60_000

function failure(command: string, result: { code: number; stderr: string; stdout: string }): Error {
  const detail = (result.stderr || result.stdout).trim().split('\n').slice(-3).join(' ').slice(0, 400)
  return new Error(`${command} failed (exit ${result.code})${detail ? `: ${detail}` : ''}`)
}

async function must(run: ProcessRunner, command: string, args: readonly string[], opts?: { input?: string; timeoutMs?: number }): Promise<string> {
  const result = await run(command, args, opts)
  if (result.code !== 0) throw failure(`${command} ${args[0] ?? ''}`.trim(), result)
  return result.stdout
}

function publishArgs(launch: SandboxLaunch, flag: string): string[] {
  return [
    flag, `127.0.0.1:${launch.port}:${SANDBOX_NODE_PORT}`,
    ...(launch.guiPort ? [flag, `127.0.0.1:${launch.guiPort}:${SANDBOX_GUI_PORT}`] : []),
  ]
}

function mountSpec(mount: SandboxMount): string {
  return `${mount.host}:${mount.container}${mount.readOnly ? ':ro' : ''}`
}

const SANDBOX_LABEL = 'superone.bot-sandbox=1'
/** The network modes in which a container sits on the engine's shared bridge with every other one. */
const SHARED_NETWORK_MODES = new Set(['bridge', 'default'])

/** `docker` or `podman`: the same CLI for what is used here. */
export function containerBackend(cli: 'docker' | 'podman', run: ProcessRunner): SandboxBackend {
  /** The sandbox's own network: user-defined bridges do not route to each other. */
  const ensureNetwork = async (name: string): Promise<void> => {
    if ((await run(cli, ['network', 'inspect', name], { timeoutMs: 15_000 })).code === 0) return
    await must(run, cli, ['network', 'create', '--label', SANDBOX_LABEL, name], { timeoutMs: 30_000 })
  }
  return {
    id: cli,
    async available() {
      return (await run(cli, ['version', '--format', '{{.Server.Version}}'], { timeoutMs: 10_000 })).code === 0
    },
    async imageExists(tag) {
      return (await run(cli, ['image', 'inspect', tag], { timeoutMs: 15_000 })).code === 0
    },
    async buildImage(tag, dockerfile, opts) {
      const pull = opts?.pull === false ? [] : ['--pull']
      await must(run, cli, ['build', ...pull, '-t', tag, '-'], { input: dockerfile, timeoutMs: BUILD_TIMEOUT_MS })
    },
    async state(name) {
      const result = await run(cli, ['container', 'inspect', '--format', '{{.State.Running}}', name], { timeoutMs: 15_000 })
      if (result.code !== 0) {
        // Only "no such container" means it is gone; a daemon that does not answer says nothing about it.
        if (/no such (container|object)/i.test(result.stderr)) return 'missing'
        throw failure(`${cli} container inspect`, result)
      }
      return result.stdout.trim() === 'true' ? 'running' : 'stopped'
    },
    async create(launch) {
      // Podman maps this machine's user into the container itself; Docker is told the uid.
      const user = cli === 'podman' ? ['--userns=keep-id'] : launch.user ? ['--user', `${launch.user.uid}:${launch.user.gid}`] : []
      await ensureNetwork(launch.name)
      await must(run, cli, [
        'run', '--detach', '--name', launch.name, '--hostname', launch.name,
        '--network', launch.name,
        '--label', SANDBOX_LABEL, '--restart', 'no',
        '--security-opt', 'no-new-privileges',
        ...user,
        ...publishArgs(launch, '--publish'),
        ...launch.mounts.flatMap((mount) => ['--volume', mountSpec(mount)]),
        launch.image,
        ...launch.nodeArgs,
      ], { timeoutMs: 120_000 })
    },
    async isolate(name) {
      const inspected = await run(cli, ['container', 'inspect', '--format', '{{.HostConfig.NetworkMode}} {{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}', name], { timeoutMs: 15_000 })
      if (inspected.code !== 0) return null
      const [mode = '', ...networks] = inspected.stdout.trim().split(/\s+/)
      const joined = networks.includes(name)
      const shared = networks.filter((network) => network !== name)
      if (joined && !shared.length) return null
      if (!joined) {
        // A mode with a namespace of its own (rootless Podman) shares nothing and cannot be connected anyway.
        if (!SHARED_NETWORK_MODES.has(mode)) return null
        await ensureNetwork(name)
        // Joined before the shared one is left, so a failure here leaves the sandbox as it was.
        await must(run, cli, ['network', 'connect', name, name], { timeoutMs: 30_000 })
      }
      for (const other of shared) await must(run, cli, ['network', 'disconnect', other, name], { timeoutMs: 30_000 })
      return async () => {
        for (const other of shared) await must(run, cli, ['network', 'connect', other, name], { timeoutMs: 30_000 })
        if (!joined) await must(run, cli, ['network', 'disconnect', name, name], { timeoutMs: 30_000 })
      }
    },
    async start(name) {
      await must(run, cli, ['start', name], { timeoutMs: 60_000 })
    },
    async stop(name) {
      await must(run, cli, ['stop', '--time', '10', name], { timeoutMs: 60_000 })
    },
    async remove(name) {
      const result = await run(cli, ['rm', '--force', name], { timeoutMs: 60_000 })
      if (result.code !== 0 && !/no such container/i.test(result.stderr)) throw failure(`${cli} rm`, result)
      // Its network goes with it; one that was never made, or is still in use, is nothing to report.
      await run(cli, ['network', 'rm', name], { timeoutMs: 30_000 })
    },
    async exec(name, argv) {
      return must(run, cli, ['exec', name, ...argv], { timeoutMs: 60_000 })
    },
  }
}

/**
 * Docker Sandboxes, measured against `sbx` 0.57.
 *
 * `sbx version` succeeding is not enough: until `sbx login`, every sandbox
 * call (including `sbx ls`) exits with "not signed in to Docker". That install
 * is not available, so Docker or Podman runs the sandbox instead.
 *
 * A sandbox is created with `run --detach` (there is no `sbx start`; a stopped
 * one is started the same way, by name). The image is `--template` with
 * `--pull never`, because it exists only on this machine. Workspaces are
 * positional `PATH:TARGET[:ro]` — `--mount` is only for a kit's declared
 * host-mount, and omitting the path mounts the current directory. The agent
 * is `shell` and is not attached (`--detach`). `--skills off` and
 * `--static-mcp none` keep this machine's skills and MCP servers out.
 * 0.57 has no flag to turn SSH agent forwarding off. State is `inspect
 * --format json` (`status`), not a Go template.
 *
 * Images are built with `docker`, which `sbx` installs alongside. Whether
 * that image's entrypoint (`superone start`) is the microVM's main process
 * was not run here: this machine's `sbx` is not signed in.
 */
const SBX_AGENT = 'shell'

function sbxArgs(args: readonly string[]): string[] {
  return ['--no-input', ...args]
}

/** `PATH:TARGET[:ro]`, the workspace form `sbx run` documents. */
function sbxWorkspace(mount: SandboxMount): string {
  return `${mount.host}:${mount.container}${mount.readOnly ? ':ro' : ''}`
}

function sbxReportedStatus(stdout: string): string | null {
  const start = stdout.indexOf('{')
  if (start < 0) return null
  try {
    const parsed = JSON.parse(stdout.slice(start)) as { status?: unknown; state?: unknown; sandbox?: { status?: unknown; state?: unknown } }
    const value = parsed.status ?? parsed.state ?? parsed.sandbox?.status ?? parsed.sandbox?.state
    return typeof value === 'string' ? value.toLowerCase() : null
  } catch {
    return null
  }
}

export function sbxBackend(run: ProcessRunner, images: SandboxBackend = containerBackend('docker', run)): SandboxBackend {
  return {
    id: 'sbx',
    async available() {
      return (await run('sbx', sbxArgs(['ls', '--format', 'json']), { timeoutMs: 15_000 })).code === 0
    },
    imageExists: (tag) => images.imageExists(tag),
    buildImage: (tag, dockerfile, opts) => images.buildImage(tag, dockerfile, opts),
    async state(name) {
      const result = await run('sbx', sbxArgs(['inspect', '--format', 'json', name]), { timeoutMs: 15_000 })
      if (result.code !== 0) {
        if (/not found|no such|does not exist/i.test(`${result.stderr}\n${result.stdout}`)) return 'missing'
        throw failure('sbx inspect', result)
      }
      const status = sbxReportedStatus(result.stdout)
      if (!status) throw new Error(`sbx inspect returned no status for ${name}`)
      return status === 'running' || status === 'starting' || status === 'creating' ? 'running' : 'stopped'
    },
    async create(launch) {
      await must(run, 'sbx', sbxArgs([
        'run', '--detach', '--name', launch.name,
        '--template', launch.image, '--pull', 'never',
        '--skills', 'off', '--static-mcp', 'none', '--no-progress',
        ...publishArgs(launch, '--publish'),
        SBX_AGENT,
        ...launch.mounts.map(sbxWorkspace),
        ...(launch.nodeArgs.length ? ['--', ...launch.nodeArgs] : []),
      ]), { timeoutMs: 180_000 })
    },
    async start(name) {
      await must(run, 'sbx', sbxArgs(['run', '--detach', '--name', name]), { timeoutMs: 120_000 })
    },
    async stop(name) {
      await must(run, 'sbx', sbxArgs(['stop', name]), { timeoutMs: 60_000 })
    },
    async remove(name) {
      const result = await run('sbx', sbxArgs(['rm', '--force', name]), { timeoutMs: 60_000 })
      if (result.code !== 0 && !/not found|no such/i.test(result.stderr)) throw failure('sbx rm', result)
    },
    async exec(name, argv) {
      return must(run, 'sbx', sbxArgs(['exec', name, ...argv]), { timeoutMs: 60_000 })
    },
  }
}

/**
 * In preference order: a microVM when `sbx ls` succeeds, then Docker, then
 * Podman. An `sbx` that is installed but not signed in is skipped.
 */
export function defaultSandboxBackends(run: ProcessRunner): SandboxBackend[] {
  const docker = containerBackend('docker', run)
  return [sbxBackend(run, docker), docker, containerBackend('podman', run)]
}
