import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  getVerifierPresetScript,
  WEBHOOK_VERIFIER_PRESETS,
  type WebhookMethod,
  type WebhookTarget,
  type WebhookVerifierConfig,
  type WebhookVerifierPreset,
} from '@superone/shared/agent-types'
import { isValidWebhookSecretName } from './relay-client'
import { writeWebhookVerifierSource } from './source'
import { DEFAULT_WEBHOOK_TIMEOUT_MS, MAX_WEBHOOK_SCRIPT_CHARS, MAX_WEBHOOK_TIMEOUT_MS } from './types'

const VALID_METHODS = new Set<WebhookMethod>(['POST', 'GET', 'PUT', 'PATCH', 'DELETE'])
const VALID_VERIFIER_PRESETS = new Set<WebhookVerifierPreset>(WEBHOOK_VERIFIER_PRESETS)

export function invalidArg(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_argument' })
}

export function isPathWithinRoot(root: string, target: string): boolean {
  try {
    const resolvedRoot = existsSync(root) ? realpathSync(root) : resolve(root)
    let cur = resolve(target)
    const pending: string[] = []
    while (!existsSync(cur)) {
      const parent = dirname(cur)
      if (parent === cur) return false
      pending.unshift(basename(cur))
      cur = parent
    }
    const resolvedTarget = pending.length > 0 ? join(realpathSync(cur), ...pending) : realpathSync(cur)
    const rel = relative(resolvedRoot, resolvedTarget)
    return !!rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
  } catch {
    return false
  }
}

export function normalizeMethods(raw?: readonly WebhookMethod[]): WebhookMethod[] {
  if (!Array.isArray(raw) || raw.length === 0) return ['POST']
  const out: WebhookMethod[] = []
  for (const item of raw) {
    const upper = String(item).toUpperCase() as WebhookMethod
    if (VALID_METHODS.has(upper) && !out.includes(upper)) out.push(upper)
  }
  return out.length > 0 ? out : ['POST']
}

export function normalizeSecretNames(raw?: readonly string[]): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    const clean = typeof item === 'string' ? item.trim() : ''
    if (clean && !out.includes(clean)) out.push(clean)
  }
  return out
}

export function normalizeTargets(raw?: readonly WebhookTarget[]): WebhookTarget[] {
  if (!Array.isArray(raw)) return []
  const out: WebhookTarget[] = []
  const seenKeys = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const key = typeof item.key === 'string' ? item.key.trim() : ''
    const automationId = typeof item.automationId === 'string' ? item.automationId.trim() : ''
    if (!key || !automationId || seenKeys.has(key)) continue
    seenKeys.add(key)
    const environmentId = typeof item.environmentId === 'string' && item.environmentId.trim() ? item.environmentId.trim() : undefined
    out.push({
      key,
      automationId,
      ...(environmentId ? { environmentId } : {}),
      ...(item.concurrency === 'queue-latest'
        ? { concurrency: 'queue-latest' as const }
        : item.concurrency === 'skip'
          ? { concurrency: 'skip' as const }
          : {}),
    })
  }
  return out
}

export function clampTimeoutMs(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_WEBHOOK_TIMEOUT_MS
  return Math.max(100, Math.min(Math.round(raw), MAX_WEBHOOK_TIMEOUT_MS))
}

export function clampCooldownSeconds(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0
  return Math.max(0, Math.min(Math.round(raw), 86_400))
}

export function normalizeVerifier(raw: unknown): WebhookVerifierConfig {
  if (raw === undefined) return { preset: 'none' }
  if (!raw || typeof raw !== 'object') throw invalidArg('Invalid webhook verifier.')
  const obj = raw as Record<string, unknown>
  const preset = obj.preset as WebhookVerifierPreset
  if (!VALID_VERIFIER_PRESETS.has(preset)) throw invalidArg('Invalid webhook verifier preset.')
  const secretName = typeof obj.secretName === 'string' && obj.secretName.trim() ? obj.secretName.trim() : undefined
  const headerName = typeof obj.headerName === 'string' && obj.headerName.trim() ? obj.headerName.trim() : undefined
  const prefix = typeof obj.prefix === 'string' ? obj.prefix : undefined
  const encoding = obj.encoding === 'base64' ? 'base64' : obj.encoding === 'hex' ? 'hex' : undefined
  const toleranceSeconds = typeof obj.toleranceSeconds === 'number' && Number.isFinite(obj.toleranceSeconds)
    ? Math.max(10, Math.min(3600, Math.round(obj.toleranceSeconds)))
    : undefined
  return {
    preset,
    ...(secretName ? { secretName } : {}),
    ...(headerName ? { headerName } : {}),
    ...(prefix !== undefined && prefix !== '' ? { prefix } : {}),
    ...(encoding ? { encoding } : {}),
    ...(toleranceSeconds !== undefined ? { toleranceSeconds } : {}),
  }
}

export function safeParseVerifier(raw: string): WebhookVerifierConfig {
  try {
    return normalizeVerifier(JSON.parse(raw))
  } catch {
    return { preset: 'none' }
  }
}

export function assertMethods(raw: readonly WebhookMethod[]): WebhookMethod[] {
  if (!Array.isArray(raw) || raw.length === 0) throw invalidArg('methods must be a non-empty array.')
  const out: WebhookMethod[] = []
  for (const item of raw) {
    const upper = String(item).toUpperCase() as WebhookMethod
    if (!VALID_METHODS.has(upper)) throw invalidArg(`Unsupported HTTP method: ${String(item)}`)
    if (!out.includes(upper)) out.push(upper)
  }
  return out
}

export function assertSecretNames(raw: readonly string[]): string[] {
  const names = normalizeSecretNames(raw)
  for (const name of names) {
    if (!isValidWebhookSecretName(name)) throw invalidArg(`Invalid secret name: ${name}`)
  }
  return names
}

export function assertTargets(raw: readonly WebhookTarget[]): WebhookTarget[] {
  if (!Array.isArray(raw)) throw invalidArg('targets must be an array.')
  const out: WebhookTarget[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') throw invalidArg('Each target must be an object with key and automationId.')
    const key = typeof item.key === 'string' ? item.key.trim() : ''
    const automationId = typeof item.automationId === 'string' ? item.automationId.trim() : ''
    if (!key || !automationId) throw invalidArg('Each target requires non-empty key and automationId.')
    if (seen.has(key)) throw invalidArg(`Duplicate target key: ${key}`)
    seen.add(key)
    if (item.concurrency !== undefined && item.concurrency !== 'skip' && item.concurrency !== 'queue-latest') {
      throw invalidArg(`Invalid target concurrency for ${key}.`)
    }
    const environmentId = typeof item.environmentId === 'string' && item.environmentId.trim() ? item.environmentId.trim() : undefined
    out.push({
      key,
      automationId,
      ...(environmentId ? { environmentId } : {}),
      ...(item.concurrency === 'skip' || item.concurrency === 'queue-latest' ? { concurrency: item.concurrency } : {}),
    })
  }
  return out
}

export function assertScript(script: string | undefined, name: string): asserts script is string {
  if (!script?.trim()) throw invalidArg(`Webhook ${name} is empty or missing.`)
  if (script.length > MAX_WEBHOOK_SCRIPT_CHARS) {
    throw invalidArg(`Webhook ${name} exceeds ${MAX_WEBHOOK_SCRIPT_CHARS} characters.`)
  }
}

export function deployVerifier(
  directory: string,
  config: WebhookVerifierConfig,
  file: string | undefined,
  previous?: WebhookVerifierConfig,
  edited?: string,
): string | null {
  if (config.preset === 'none') return null
  const generated = getVerifierPresetScript(config)
  const source = edited ?? (config.preset === 'custom' ? file : generated)
  assertScript(source, 'verifier')
  if (source !== file) {
    if (edited === undefined && file !== undefined && (!previous || previous.preset === 'custom'
      || file !== getVerifierPresetScript(previous))) {
      throw invalidArg('Existing verifier has custom edits. Use the custom preset or explicitly save the replacement in the editor.')
    }
    writeWebhookVerifierSource(directory, source, true)
  }
  return source
}
