/**
 * The two sandbox backends behind one interface: Docker Sandboxes (`sbx`, a
 * microVM per sandbox) and a plain container (`docker` or `podman`). Both run
 * the sandbox image with the bot's home mounted read-write, `bots/shared`
 * read-only, the node's port published on loopback only, and nothing else
 * from this machine: no home folder, no SSH agent, no Docker socket.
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
  /** Build `tag` from a Dockerfile given as text. */
  buildImage(tag: string, dockerfile: string): Promise<void>
  state(name: string): Promise<SandboxRunState>
  /** Create and start. */
  create(launch: SandboxLaunch): Promise<void>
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

/** `docker` or `podman`: the same CLI for what is used here. */
export function containerBackend(cli: 'docker' | 'podman', run: ProcessRunner): SandboxBackend {
  return {
    id: cli,
    async available() {
      return (await run(cli, ['version', '--format', '{{.Server.Version}}'], { timeoutMs: 10_000 })).code === 0
    },
    async imageExists(tag) {
      return (await run(cli, ['image', 'inspect', tag], { timeoutMs: 15_000 })).code === 0
    },
    async buildImage(tag, dockerfile) {
      await must(run, cli, ['build', '--pull', '-t', tag, '-'], { input: dockerfile, timeoutMs: BUILD_TIMEOUT_MS })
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
      await must(run, cli, [
        'run', '--detach', '--name', launch.name, '--hostname', launch.name,
        '--label', 'superone.bot-sandbox=1', '--restart', 'no',
        '--security-opt', 'no-new-privileges',
        ...user,
        ...publishArgs(launch, '--publish'),
        ...launch.mounts.flatMap((mount) => ['--volume', mountSpec(mount)]),
        launch.image,
        ...launch.nodeArgs,
      ], { timeoutMs: 120_000 })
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
    },
    async exec(name, argv) {
      return must(run, cli, ['exec', name, ...argv], { timeoutMs: 60_000 })
    },
  }
}

/**
 * Docker Sandboxes. The flags follow the `sbx` CLI documentation and are not
 * measured yet (spike S5): a sandbox from an OCI image as its template, ports
 * and mounts as for a container, SSH agent forwarding off. Images are built
 * with `docker`, which `sbx` installs alongside.
 */
export function sbxBackend(run: ProcessRunner, images: SandboxBackend = containerBackend('docker', run)): SandboxBackend {
  return {
    id: 'sbx',
    async available() {
      return (await run('sbx', ['version'], { timeoutMs: 10_000 })).code === 0
    },
    imageExists: (tag) => images.imageExists(tag),
    buildImage: (tag, dockerfile) => images.buildImage(tag, dockerfile),
    async state(name) {
      const result = await run('sbx', ['inspect', '--format', '{{.State}}', name], { timeoutMs: 15_000 })
      if (result.code !== 0) return 'missing'
      return result.stdout.trim().toLowerCase() === 'running' ? 'running' : 'stopped'
    },
    async create(launch) {
      await must(run, 'sbx', [
        'create', '--name', launch.name, '--template', launch.image, '--no-ssh-agent',
        ...publishArgs(launch, '--publish'),
        ...launch.mounts.flatMap((mount) => ['--mount', mountSpec(mount)]),
        '--', ...launch.nodeArgs,
      ], { timeoutMs: 180_000 })
      await must(run, 'sbx', ['start', launch.name], { timeoutMs: 120_000 })
    },
    async start(name) {
      await must(run, 'sbx', ['start', name], { timeoutMs: 120_000 })
    },
    async stop(name) {
      await must(run, 'sbx', ['stop', name], { timeoutMs: 60_000 })
    },
    async remove(name) {
      const result = await run('sbx', ['rm', '--force', name], { timeoutMs: 60_000 })
      if (result.code !== 0 && !/not found|no such/i.test(result.stderr)) throw failure('sbx rm', result)
    },
    async exec(name, argv) {
      return must(run, 'sbx', ['exec', name, '--', ...argv], { timeoutMs: 60_000 })
    },
  }
}

/** In preference order: a microVM where `sbx` is installed, then Docker, then Podman. */
export function defaultSandboxBackends(run: ProcessRunner): SandboxBackend[] {
  const docker = containerBackend('docker', run)
  return [sbxBackend(run, docker), docker, containerBackend('podman', run)]
}
