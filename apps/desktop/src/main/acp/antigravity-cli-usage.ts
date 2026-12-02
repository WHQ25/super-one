import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { ClaudeRateLimitWindow, ProviderRateLimits } from '@superone/shared/agent-types'
import { antigravityAccountId, isAntigravityAccountProvider } from '@superone/shared/antigravity-auth'
import { resolveDesktopAntigravityLaunch } from '../harness/antigravity-launch'
import { ensureShellPath } from '../shell-path'
import {
  antigravityAccountStore,
  extractAntigravityAuthUrlsFromStderrChunk,
  isAccountAuthSatisfied,
  prepareAntigravitySpawnContext,
} from './antigravity-profile'
import { parseAntigravityQuotaSummary } from './antigravity-usage'

const CLI_USAGE_TIMEOUT_MS = 15_000
const SUCCESS_CACHE_TTL_MS = 5 * 60_000
const EMPTY_CACHE_TTL_MS = 60_000
export const ANTIGRAVITY_USAGE_CLI_ARGS = ['usage', '--json'] as const

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function sortAntigravityWindows(windows: readonly ClaudeRateLimitWindow[]): ClaudeRateLimitWindow[] {
  return [...windows].sort((a, b) => {
    const aGemini = a.label.startsWith('Gemini') ? 0 : 1
    const bGemini = b.label.startsWith('Gemini') ? 0 : 1
    if (aGemini !== bGemini) return aGemini - bGemini
    const aWeekly = a.label.endsWith('Weekly') ? 1 : 0
    const bWeekly = b.label.endsWith('Weekly') ? 1 : 0
    return aWeekly - bWeekly
  })
}

function parseJsonEnvelope(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim()
  if (!trimmed) return null
  try {
    return asRecord(JSON.parse(trimmed))
  } catch {
    const lines = trimmed.split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]?.trim()
      if (!line || !line.startsWith('{')) continue
      try {
        const parsed = asRecord(JSON.parse(line))
        if (parsed) return parsed
      } catch {
        continue
      }
    }
    return null
  }
}

export function parseAntigravityCliUsageOutput(stdout: string): ClaudeRateLimitWindow[] | null {
  const envelope = parseJsonEnvelope(stdout)
  if (!envelope) return null
  if (typeof envelope.status === 'string' && envelope.status !== 'SUCCESS') return null
  const command = asRecord(envelope.command)
  if (!command || command.name !== 'usage') return null
  const windows = parseAntigravityQuotaSummary(command.data)
  return windows.length > 0 ? sortAntigravityWindows(windows) : null
}

function linkDirectory(linkPath: string, targetPath: string): void {
  const dirType = process.platform === 'win32' ? 'junction' : 'dir'
  try {
    const st = lstatSync(linkPath)
    if (st.isSymbolicLink() && resolve(dirname(linkPath), readlinkSync(linkPath)) === targetPath) return
    if (st.isSymbolicLink()) unlinkSync(linkPath)
    else return
  } catch {
    void 0
  }
  symlinkSync(targetPath, linkPath, dirType)
}

function linkOrCopyFile(linkPath: string, targetPath: string): void {
  if (!existsSync(targetPath)) return
  if (process.platform === 'win32') {
    copyFileSync(targetPath, linkPath)
    return
  }
  try {
    const st = lstatSync(linkPath)
    if (st.isSymbolicLink() && resolve(dirname(linkPath), readlinkSync(linkPath)) === targetPath) return
    if (st.isSymbolicLink()) unlinkSync(linkPath)
    else return
  } catch {
    void 0
  }
  symlinkSync(targetPath, linkPath, 'file')
}

export function ensureAntigravityCliHome(profileDir: string): string {
  const cliHome = join(profileDir, 'cli-home')
  const geminiDir = join(cliHome, '.gemini')
  const acpDir = join(profileDir, 'antigravity-acp')
  mkdirSync(acpDir, { recursive: true, mode: 0o700 })
  mkdirSync(join(geminiDir, 'config'), { recursive: true, mode: 0o700 })
  linkDirectory(join(geminiDir, 'antigravity-cli'), acpDir)
  linkOrCopyFile(join(geminiDir, 'oauth_creds.json'), join(profileDir, 'oauth_creds.json'))
  linkOrCopyFile(join(geminiDir, 'settings.json'), join(profileDir, 'settings.json'))
  return cliHome
}

function defaultRunAntigravityUsageCli(opts: {
  command: string
  cwd: string
  env: NodeJS.ProcessEnv
  timeoutMs: number
}): Promise<string | null> {
  return new Promise((resolvePromise) => {
    let settled = false
    let abortedForAuth = false
    let stdout = ''
    const finish = (value: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(value)
    }

    const child = spawn(opts.command, [...ANTIGRAVITY_USAGE_CLI_ARGS], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const killChild = () => {
      try {
        child.kill('SIGTERM')
      } catch {
        void 0
      }
    }

    const timer = setTimeout(() => {
      killChild()
      finish(null)
    }, opts.timeoutMs)

    const inspectAuthPrompt = (chunk: string) => {
      if (abortedForAuth) return
      if (
        extractAntigravityAuthUrlsFromStderrChunk(chunk).length > 0 ||
        /Authentication required|Enter the authorization code|https:\/\/accounts\.google\.com\/o\/oauth2\//i.test(chunk)
      ) {
        abortedForAuth = true
        killChild()
        finish(null)
      }
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
      inspectAuthPrompt(chunk)
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      inspectAuthPrompt(chunk)
    })
    child.on('error', () => finish(null))
    child.on('close', (code) => {
      if (abortedForAuth || code !== 0) {
        finish(null)
        return
      }
      finish(stdout)
    })
  })
}

export interface AntigravityUsageReadDeps {
  customHome?: string
  now?: () => number
  ensurePath?: () => Promise<void>
  resolveLaunch?: () => { command: string } | null
  runCli?: (opts: {
    command: string
    cwd: string
    env: NodeJS.ProcessEnv
    timeoutMs: number
  }) => Promise<string | null>
}

interface CachedReading {
  at: number
  value: ProviderRateLimits | null
}

const cachedReadings = new Map<string, CachedReading>()
const inFlightReadings = new Map<string, Promise<ProviderRateLimits | null>>()

export function clearAntigravityUsageCache(): void {
  cachedReadings.clear()
}

function resolveRequestedAccountId(apiProviderId?: string | null): { valid: boolean; accountId: string | null } {
  if (!apiProviderId) return { valid: true, accountId: null }
  if (!isAntigravityAccountProvider(apiProviderId)) return { valid: false, accountId: null }
  try {
    return { valid: true, accountId: antigravityAccountId(apiProviderId) }
  } catch {
    return { valid: false, accountId: null }
  }
}

export async function readAntigravityRateLimits(
  force = false,
  apiProviderId?: string | null,
  deps: AntigravityUsageReadDeps = {},
): Promise<ProviderRateLimits | null> {
  const { valid, accountId } = resolveRequestedAccountId(apiProviderId)
  if (!valid) return null

  const customHome = deps.customHome
  const account = antigravityAccountStore(customHome).get(accountId)
  if (account.authMethod !== 'oauth-personal' && account.authMethod !== 'oauth-business') {
    return null
  }
  if (account.profileDir !== null && !isAccountAuthSatisfied(account, customHome)) {
    return null
  }

  const now = deps.now ?? Date.now
  const cacheKey = `${customHome ?? ''}::${account.id}`
  if (!force) {
    const cached = cachedReadings.get(cacheKey)
    if (cached) {
      const ttl = cached.value ? SUCCESS_CACHE_TTL_MS : EMPTY_CACHE_TTL_MS
      if (now() - cached.at < ttl) return cached.value
    }
  }

  const existing = inFlightReadings.get(cacheKey)
  if (existing) return existing

  const task = (async (): Promise<ProviderRateLimits | null> => {
    await (deps.ensurePath ?? ensureShellPath)()
    const launch = (deps.resolveLaunch ?? resolveDesktopAntigravityLaunch)()
    if (!launch) {
      cachedReadings.set(cacheKey, { at: now(), value: null })
      return null
    }

    const spawnCtx = prepareAntigravitySpawnContext({
      accountId: account.id,
      customHome,
    })
    try {
      const env: NodeJS.ProcessEnv = { ...spawnCtx.baseEnv, ...spawnCtx.extraEnv }
      if (account.profileDir) {
        const cliHome = ensureAntigravityCliHome(account.profileDir)
        env.HOME = cliHome
        if (process.platform === 'win32') env.USERPROFILE = cliHome
      }
      const stdout = await (deps.runCli ?? defaultRunAntigravityUsageCli)({
        command: launch.command,
        cwd: account.profileDir ?? homedir(),
        env,
        timeoutMs: CLI_USAGE_TIMEOUT_MS,
      })
      const windows = stdout ? parseAntigravityCliUsageOutput(stdout) : null
      const accountLabel = account.email || account.label
      const value: ProviderRateLimits | null = windows
        ? {
            title: 'Antigravity',
            ...(accountLabel ? { account: accountLabel } : {}),
            ...(account.email ? { email: account.email } : {}),
            planType: null,
            windows,
            extraUsage: null,
            fetchedAt: now(),
          }
        : null
      cachedReadings.set(cacheKey, { at: now(), value })
      return value
    } finally {
      spawnCtx.cleanup()
    }
  })()

  inFlightReadings.set(cacheKey, task)
  try {
    return await task
  } finally {
    if (inFlightReadings.get(cacheKey) === task) {
      inFlightReadings.delete(cacheKey)
    }
  }
}
