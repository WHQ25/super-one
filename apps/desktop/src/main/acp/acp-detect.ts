import { accessSync, constants } from 'fs'
import { homedir } from 'os'
import { delimiter, join } from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { ensureShellPath } from '../shell-path'
import { buildSafeEnv } from '@superone/runtime/spawn-env'
import { resolveDesktopAntigravityLaunch } from '../harness/antigravity-launch'
import { resolveDesktopGrokLaunch } from '../harness/grok-launch'
import { BUILTIN_ACP_AGENTS, type AcpAgentDefinition } from '@superone/acp/agent-catalog'

const execFileAsync = promisify(execFile)

export interface DetectedAcpAgent {
  id: string
  name: string
  installed: boolean
  commandPreview: string
  installHint?: string
  resolvedPath?: string
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Extra dirs Electron often misses even after shell PATH fix. */
function knownBinDirs(): string[] {
  const home = homedir()
  const dirs = [
    join(home, '.grok', 'bin'),
    join(home, '.antigravity_cli', 'bin'),
    join(home, '.opencode', 'bin'),
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.npm-global', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  if (process.platform === 'darwin') {
    dirs.push('/opt/homebrew/sbin', '/usr/local/sbin')
  }
  return dirs
}

async function ensureSearchPath(): Promise<string> {
  await ensureShellPath()
  const current = process.env.PATH ?? ''
  const parts = current.split(delimiter).filter(Boolean)
  const seen = new Set(parts)
  for (const dir of knownBinDirs()) {
    if (!seen.has(dir)) {
      // Fallback locations must not outrank the user's login-shell PATH.
      parts.push(dir)
      seen.add(dir)
    }
  }
  const merged = parts.join(delimiter)
  process.env.PATH = merged
  return merged
}

function resolveFromKnownDirs(command: string): string | null {
  for (const dir of knownBinDirs()) {
    const candidate = join(dir, command)
    if (isExecutable(candidate)) return candidate
  }
  return null
}

function resolveFromPathEnv(command: string, pathEnv: string): string | null {
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    const candidate = join(dir, command)
    if (isExecutable(candidate)) return candidate
  }
  return null
}

async function whichCommand(command: string, pathEnv: string): Promise<string | null> {
  if (!command) return null
  if (command.includes('/') || command.includes('\\')) {
    return isExecutable(command) ? command : null
  }

  const fromPath = resolveFromPathEnv(command, pathEnv)
  if (fromPath) return fromPath

  const fromKnown = resolveFromKnownDirs(command)
  if (fromKnown) return fromKnown

  // Last resort: shell which/where (slow when missing). Keep timeout short.
  const whichBin = process.platform === 'win32' ? 'where' : 'which'
  try {
    const { stdout } = await execFileAsync(whichBin, [command], {
      timeout: 400,
      env: buildSafeEnv({ PATH: pathEnv }),
    })
    const first = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean)
    if (first && isExecutable(first)) return first
  } catch {
    /* not found */
  }
  return null
}

export async function detectAgent(def: AcpAgentDefinition): Promise<DetectedAcpAgent> {
  if (def.id === 'grok-build') {
    const resolved = resolveDesktopGrokLaunch()
    if (resolved?.command) {
      return {
        id: def.id,
        name: def.name,
        installed: true,
        commandPreview: [resolved.command, ...resolved.args].join(' '),
        installHint: def.installHint,
        resolvedPath: resolved.command,
      }
    }
  }
  if (def.id === 'antigravity') {
    const resolved = resolveDesktopAntigravityLaunch()
    if (resolved?.command) {
      return {
        id: def.id,
        name: def.name,
        installed: true,
        commandPreview: [resolved.command, ...resolved.args].join(' '),
        installHint: def.installHint,
        resolvedPath: resolved.command,
      }
    }
  }
  const pathEnv = await ensureSearchPath()
  const resolvedPath = await whichCommand(def.command, pathEnv)
  return {
    id: def.id,
    name: def.name,
    installed: !!resolvedPath,
    commandPreview: [def.command, ...def.args].join(' '),
    installHint: def.installHint,
    resolvedPath: resolvedPath ?? undefined,
  }
}

export async function detectBuiltinAgents(): Promise<DetectedAcpAgent[]> {
  await ensureSearchPath()
  return Promise.all(BUILTIN_ACP_AGENTS.map((def) => detectAgent(def)))
}
