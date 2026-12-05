import { spawn, type ChildProcess } from 'node:child_process'
import { PassThrough, Readable, Writable } from 'node:stream'
import { ndJsonStream, type Stream } from '@agentclientprotocol/sdk'
import { buildSafeEnv, sanitizeEnv } from '@superone/runtime/spawn-env'

let killEscalateMs = 1500

/** Test hook: shorten SIGTERM→SIGKILL grace so unit tests do not sleep 1.5s. */
export function setAcpKillEscalateMsForTests(ms: number | null): void {
  killEscalateMs = ms == null ? 1500 : ms
}

export interface AcpLaunch {
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  agentId?: string
}

export interface AcpProcessHandle {
  child: ChildProcess
  stream: Stream
  /** SIGTERM, then SIGKILL if still alive after a short grace period. */
  kill: () => Promise<void>
  closed: Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string }>
}

export interface AcpProcessLogger {
  debug: (message: string, ...args: unknown[]) => void
  warn: (message: string, ...args: unknown[]) => void
}

export interface SpawnAcpProcessOptions {
  /** Environment `launch.env` is merged over; defaults to `process.env`. */
  baseEnv?: NodeJS.ProcessEnv
  /** Return true to drop a stdout line before NDJSON parsing (agent log noise). */
  onStdoutLine?: (line: string) => boolean
  onStderrData?: (chunk: string) => void
  onExit?: () => void
  log?: AcpProcessLogger
}

function signalProcess(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  try {
    child.kill(signal)
  } catch {
    /* already gone */
  }
}

async function stopProcess(child: ChildProcess, closed: Promise<unknown>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  signalProcess(child, 'SIGTERM')
  const stopped = await Promise.race([
    closed.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), killEscalateMs)),
  ])
  if (stopped) return
  signalProcess(child, 'SIGKILL')
  await closed.catch(() => undefined)
}

/**
 * Env for ACP agent spawns. Uses `buildSafeEnv` so SuperOne MCP HTTP loopback
 * stays in NO_PROXY when a system HTTP proxy is active.
 */
export function buildAcpProcessEnv(extra?: Record<string, string>): Record<string, string> {
  return buildSafeEnv(extra)
}

function createFilteredStdout(
  stdout: NodeJS.ReadableStream,
  onStdoutLine: (line: string) => boolean,
): NodeJS.ReadableStream {
  const pass = new PassThrough()
  let remainder = ''
  stdout.on('data', (chunk: Buffer | string) => {
    remainder += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    let nl = remainder.indexOf('\n')
    while (nl >= 0) {
      const line = remainder.slice(0, nl)
      remainder = remainder.slice(nl + 1)
      if (!onStdoutLine(line)) {
        pass.write(`${line}\n`)
      }
      nl = remainder.indexOf('\n')
    }
  })
  stdout.once('end', () => {
    if (remainder.length > 0 && !onStdoutLine(remainder)) {
      pass.write(remainder)
    }
    pass.end()
  })
  stdout.once('error', (err) => pass.destroy(err))
  return pass
}

/** Spawn an ACP agent process with NDJSON stdio (electron-free). */
export function spawnAcpProcess(launch: AcpLaunch, options?: SpawnAcpProcessOptions): AcpProcessHandle {
  const child = spawn(launch.command, launch.args ?? [], {
    cwd: launch.cwd || process.cwd(),
    // sanitizeEnv merges loopback into NO_PROXY, like buildAcpProcessEnv.
    env: sanitizeEnv(options?.baseEnv ?? process.env, launch.env),
    stdio: ['pipe', 'pipe', 'pipe'],
    // .cmd / .bat shims need a shell on Windows; real executables must not get one.
    shell: process.platform === 'win32' && !/\.(exe|par)$/i.test(launch.command),
    windowsHide: true,
  })

  const stdin = child.stdin
  const stdout = child.stdout
  if (!stdin || !stdout) {
    options?.onExit?.()
    void stopProcess(child, Promise.resolve())
    throw new Error(`Failed to open stdio for ACP agent: ${launch.command}`)
  }

  const stderrChunks: string[] = []
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    stderrChunks.push(chunk)
    options?.onStderrData?.(chunk)
    options?.log?.debug('[acp-process] stderr:', chunk.slice(0, 500))
  })

  const effectiveStdout = options?.onStdoutLine
    ? createFilteredStdout(stdout, options.onStdoutLine)
    : stdout

  const output = Writable.toWeb(stdin) as WritableStream<Uint8Array>
  const input = Readable.toWeb(effectiveStdout as Readable) as ReadableStream<Uint8Array>
  const stream = ndJsonStream(output, input)

  const closed = new Promise<{
    code: number | null
    signal: NodeJS.Signals | null
    stderr: string
  }>((resolve) => {
    child.once('exit', (code, signal) => {
      options?.onExit?.()
      resolve({ code, signal, stderr: stderrChunks.join('') })
    })
  })

  // An unhandled spawn 'error' (ENOENT, EACCES) would throw from the emitter.
  child.once('error', (err) => {
    options?.log?.warn('[acp-process] spawn error:', err)
  })

  let killPromise: Promise<void> | null = null
  return {
    child,
    stream,
    kill: () => {
      killPromise ??= stopProcess(child, closed)
      return killPromise
    },
    closed,
  }
}
