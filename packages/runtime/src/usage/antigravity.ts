/**
 * Antigravity (Google) subscription quota: the response parsers, and the
 * `usage --json` read of the CLI's own login. The desktop runs it per managed
 * account; a node runs it for its CLI login. Readings are cached per account.
 */

import { spawn } from 'node:child_process'
import type { ClaudeRateLimitWindow, ProviderRateLimits } from '@superone/shared/agent-types'

export const ANTIGRAVITY_DAILY_ENDPOINT = 'https://daily-cloudcode-pa.googleapis.com'
export const ANTIGRAVITY_PROD_ENDPOINT = 'https://cloudcode-pa.googleapis.com'

interface QuotaBucket {
  bucketId?: string
  id?: string
  window?: string
  displayName?: string
  name?: string
  disabled?: boolean
  remainingFraction?: number
  remaining_fraction?: number
  resetTime?: string
  reset_time?: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function firstString(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return ''
}

function epochSeconds(iso: unknown): number | null {
  if (typeof iso !== 'string' || !iso.trim()) return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null
}

function toWindow(
  id: string,
  label: string,
  quota: Record<string, unknown>,
  windowDurationMins?: number,
): ClaudeRateLimitWindow | null {
  const remaining =
    typeof quota.remainingFraction === 'number'
      ? quota.remainingFraction
      : quota.remaining_fraction
  if (typeof remaining !== 'number' || !Number.isFinite(remaining)) return null
  const clamped = Math.max(0, Math.min(1, remaining))
  return {
    id,
    label,
    usedPercent: (1 - clamped) * 100,
    resetsAt: epochSeconds(quota.resetTime ?? quota.reset_time),
    ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
  }
}

export function parseAntigravityQuotaSummary(raw: unknown): ClaudeRateLimitWindow[] {
  const root = asRecord(raw)
  if (!root) return []
  const windows = new Map<string, ClaudeRateLimitWindow>()
  const rawGroups = Array.isArray(root.groups) ? root.groups : []
  const groups = [
    ...rawGroups,
    ...(Array.isArray(root.buckets) ? [{ buckets: root.buckets }] : []),
  ]

  for (const groupItem of groups) {
    const group = asRecord(groupItem)
    if (!group || !Array.isArray(group.buckets)) continue
    const groupName = firstString(group, 'displayName', 'name')
    for (const bucketItem of group.buckets) {
      const bucket = asRecord(bucketItem) as (QuotaBucket & Record<string, unknown>) | null
      if (!bucket || bucket.disabled) continue
      const bucketId = firstString(bucket, 'bucketId', 'id')
      if (!bucketId) continue
      const family = bucketId.startsWith('gemini-argon-')
        ? groupName || 'Gemini Argon'
        : bucketId.startsWith('gemini') || /gemini/i.test(groupName)
          ? 'Gemini'
          : bucketId.startsWith('3p-') || /claude|gpt/i.test(groupName)
            ? 'Claude & GPT'
            : groupName || bucketId
      const displayName = firstString(bucket, 'displayName', 'name')
      const weekly =
        bucket.window === 'weekly' ||
        bucketId.endsWith('-weekly') ||
        /weekly/i.test(displayName)
      const session =
        bucket.window === '5h' ||
        bucketId.endsWith('-5h') ||
        /5h|5-hour|5 hours|five hour/i.test(displayName)
      const suffix = weekly ? 'Weekly' : session ? '5 Hours' : displayName || 'Quota'
      const duration = weekly ? 7 * 24 * 60 : session ? 5 * 60 : undefined
      const canonicalId =
        family === 'Gemini' && (weekly || session)
          ? `gemini-${weekly ? 'weekly' : '5h'}`
          : family === 'Claude & GPT' && (weekly || session)
            ? `3p-${weekly ? 'weekly' : '5h'}`
            : bucketId
      const win = toWindow(canonicalId, `${family} · ${suffix}`, bucket, duration)
      if (!win) continue
      const prev = windows.get(canonicalId)
      if (!prev || win.usedPercent > prev.usedPercent) {
        windows.set(canonicalId, win)
      }
    }
  }
  return [...windows.values()]
}

export function parseAntigravityModelQuotas(raw: unknown): ClaudeRateLimitWindow[] {
  const root = asRecord(raw)
  const models = asRecord(root?.models)
  if (!models) return []
  const windows = new Map<string, ClaudeRateLimitWindow>()
  for (const [modelId, modelValue] of Object.entries(models)) {
    const model = asRecord(modelValue)
    if (!model) continue
    const provider = typeof model.modelProvider === 'string' ? model.modelProvider : ''
    const family =
      provider === 'MODEL_PROVIDER_GOOGLE' || modelId.startsWith('gemini-')
        ? 'Gemini'
        : provider === 'MODEL_PROVIDER_ANTHROPIC' ||
            provider === 'MODEL_PROVIDER_OPENAI' ||
            modelId.startsWith('claude-') ||
            modelId.startsWith('gpt-')
          ? 'Claude & GPT'
          : null
    if (!family) continue
    const prefix = family === 'Gemini' ? 'gemini' : '3p'
    const entries: Array<[string, string, Record<string, unknown> | null, number]> = [
      [`${prefix}-5h`, `${family} · 5 Hours`, asRecord(model.quotaInfo), 5 * 60],
      [`${prefix}-weekly`, `${family} · Weekly`, asRecord(model.weeklyQuotaInfo), 7 * 24 * 60],
    ]
    for (const [id, label, quota, duration] of entries) {
      if (!quota) continue
      const win = toWindow(id, label, quota, duration)
      if (!win) continue
      const prev = windows.get(id)
      if (!prev || win.usedPercent > prev.usedPercent) {
        windows.set(id, win)
      }
    }
  }
  return [...windows.values()]
}

function formatTierCandidate(tier: unknown): string | null {
  if (typeof tier === 'string' && tier.trim()) {
    return formatTierCandidate({ id: tier.trim() })
  }
  const rec = asRecord(tier)
  if (!rec) return null
  const id = typeof rec.id === 'string' ? rec.id.trim().toLowerCase() : ''
  const name = typeof rec.name === 'string' ? rec.name.trim() : ''
  const combined = `${id} ${name}`
  if (/ultra/i.test(combined)) return 'AI Ultra'
  if (/\bpro\b/i.test(combined)) return 'AI Pro'
  if (/enterprise/i.test(combined)) return 'Enterprise'
  if (/standard/i.test(combined)) return 'Standard'
  if (/free|legacy/i.test(combined)) return 'Free'
  if (name && !/^antigravity$/i.test(name)) return name
  if (id) return id.replace(/-tier$/i, '')
  return null
}

export function parseAntigravityPlanType(raw: unknown): {
  planType: string | null
  projectId: string | null
  usesGcpTos?: boolean
} {
  const root = asRecord(raw)
  if (!root) return { planType: null, projectId: null }
  const paidTier = asRecord(root.paidTier)
  const currentTier = asRecord(root.currentTier)
  const planType =
    formatTierCandidate(root.paidTier) ??
    formatTierCandidate(root.currentTier) ??
    formatTierCandidate(root.userTier) ??
    formatTierCandidate(root.tier)
  const rawProject = root.cloudaicompanionProject
  const projectId =
    typeof rawProject === 'string' && rawProject.trim()
      ? rawProject.trim()
      : typeof asRecord(rawProject)?.id === 'string'
        ? (asRecord(rawProject)!.id as string).trim()
        : null
  const usesGcpTos =
    typeof paidTier?.usesGcpTos === 'boolean'
      ? paidTier.usesGcpTos
      : typeof currentTier?.usesGcpTos === 'boolean'
        ? currentTier.usesGcpTos
        : undefined
  return {
    planType,
    projectId,
    ...(usesGcpTos !== undefined ? { usesGcpTos } : {}),
  }
}

export function resolveAntigravityQuotaEndpoints(usesGcpTos?: boolean): readonly string[] {
  return usesGcpTos
    ? [ANTIGRAVITY_PROD_ENDPOINT, ANTIGRAVITY_DAILY_ENDPOINT]
    : [ANTIGRAVITY_DAILY_ENDPOINT, ANTIGRAVITY_PROD_ENDPOINT]
}

export function parseAntigravityUserEmail(raw: unknown): string | null {
  const root = asRecord(raw)
  if (!root) return null
  const email = typeof root.email === 'string' ? root.email.trim() : ''
  return email || null
}

const CLI_USAGE_TIMEOUT_MS = 15_000
const SUCCESS_CACHE_TTL_MS = 5 * 60_000
const EMPTY_CACHE_TTL_MS = 60_000
export const ANTIGRAVITY_USAGE_CLI_ARGS = ['usage', '--json'] as const

/** The CLI asking for a sign-in instead of answering; the read gives up. */
export function isAntigravityAuthPrompt(chunk: string): boolean {
  return /Authentication required|Enter the authorization code|https:\/\/accounts\.google\.com\/o\/oauth2\//i.test(chunk)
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

export interface AntigravityUsageCliRun {
  command: string
  cwd: string
  env: NodeJS.ProcessEnv
  timeoutMs: number
  /** A host with a stricter sign-in detector passes it; the default matches the CLI's prompts. */
  isAuthPrompt?: (chunk: string) => boolean
}

function defaultRunAntigravityUsageCli(opts: AntigravityUsageCliRun): Promise<string | null> {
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
      if ((opts.isAuthPrompt ?? isAntigravityAuthPrompt)(chunk)) {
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

/** How to run the CLI for one account; resolved only when the cache misses. */
export interface AntigravityUsageLaunch {
  command: string
  cwd: string
  env: NodeJS.ProcessEnv
  isAuthPrompt?: (chunk: string) => boolean
  cleanup?: () => void
}

export interface AntigravityCliUsageRequest {
  /** One cache slot per account. */
  cacheKey: string
  force?: boolean
  /** Shown on the meter; Antigravity's output carries no identity. */
  account?: { label?: string | null; email?: string | null }
  launch: () => Promise<AntigravityUsageLaunch | null>
  now?: () => number
  runCli?: (opts: AntigravityUsageCliRun) => Promise<string | null>
}

interface CachedReading {
  at: number
  value: ProviderRateLimits | null
}

/** One cache slot for the CLI's own login on a host without managed accounts. */
export const ANTIGRAVITY_CLI_LOGIN_CACHE_KEY = 'cli-login'

const cachedReadings = new Map<string, CachedReading>()
const inFlightReadings = new Map<string, Promise<ProviderRateLimits | null>>()

export function clearAntigravityUsageCache(): void {
  cachedReadings.clear()
  inFlightReadings.clear()
}

export async function readAntigravityCliUsage(request: AntigravityCliUsageRequest): Promise<ProviderRateLimits | null> {
  const now = request.now ?? Date.now
  const { cacheKey } = request
  if (!request.force) {
    const cached = cachedReadings.get(cacheKey)
    if (cached) {
      const ttl = cached.value ? SUCCESS_CACHE_TTL_MS : EMPTY_CACHE_TTL_MS
      if (now() - cached.at < ttl) return cached.value
    }
  }

  const existing = inFlightReadings.get(cacheKey)
  if (existing) return existing

  const task = (async (): Promise<ProviderRateLimits | null> => {
    const launch = await request.launch()
    if (!launch) {
      return null
    }
    try {
      const stdout = await (request.runCli ?? defaultRunAntigravityUsageCli)({
        command: launch.command,
        cwd: launch.cwd,
        env: launch.env,
        timeoutMs: CLI_USAGE_TIMEOUT_MS,
        ...(launch.isAuthPrompt ? { isAuthPrompt: launch.isAuthPrompt } : {}),
      })
      const windows = stdout ? parseAntigravityCliUsageOutput(stdout) : null
      const email = request.account?.email || null
      const accountLabel = email || request.account?.label || null
      const value: ProviderRateLimits | null = windows
        ? {
            title: 'Antigravity',
            ...(accountLabel ? { account: accountLabel } : {}),
            ...(email ? { email } : {}),
            planType: null,
            windows,
            extraUsage: null,
            fetchedAt: now(),
          }
        : null
      return value
    } finally {
      launch.cleanup?.()
    }
  })()

  inFlightReadings.set(cacheKey, task)
  try {
    const value = await task
    if (inFlightReadings.get(cacheKey) === task) cachedReadings.set(cacheKey, { at: now(), value })
    return value
  } finally {
    if (inFlightReadings.get(cacheKey) === task) {
      inFlightReadings.delete(cacheKey)
    }
  }
}
