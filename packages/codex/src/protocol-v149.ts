import type { AgentErrorInfo, CodexConfigRequirements, CodexMcpResourceReadResult, CodexServerDiagnostics, ImageGenerationItem } from '@superone/shared/agent-types'
import type { CodexAppServerHandle } from './app-server-client'

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function readCodexAgentMessageDelivery(value: unknown): 'async' | undefined {
  return value === 'async' ? 'async' : undefined
}

export function readCodexImageGenerationFailure(
  value: unknown,
): ImageGenerationItem['failure'] | undefined {
  const failure = asRecord(value)
  if (!failure || failure.type !== 'usageLimitExceeded') return undefined
  const limitId = readString(failure.limitId)
  if (!limitId) return undefined
  return {
    type: 'usageLimitExceeded',
    limitId,
    resetsAt: readNumber(failure.resetsAt),
  }
}

export const CODEX_AUTO_RESUME_MAX_WAIT_MS = 5 * 60 * 60 * 1000

export interface CodexRateLimitSnapshotWindow {
  usedPercent: number
  windowDurationMins: number | null
  resetsAt: number | null
}

export interface CodexRateLimitSnapshot {
  primary: CodexRateLimitSnapshotWindow | null
  secondary: CodexRateLimitSnapshotWindow | null
  rateLimitReachedType: string | null
}

function readRateLimitWindow(value: unknown): CodexRateLimitSnapshotWindow | null {
  const rec = asRecord(value)
  const usedPercent = readNumber(rec?.usedPercent)
  if (usedPercent === null) return null
  return {
    usedPercent,
    windowDurationMins: readNumber(rec?.windowDurationMins),
    resetsAt: readNumber(rec?.resetsAt),
  }
}

export function readCodexRateLimitSnapshot(value: unknown): CodexRateLimitSnapshot | null {
  const rec = asRecord(value)
  const snapshot = asRecord(rec?.rateLimits) ?? rec
  if (!snapshot) return null
  const primary = readRateLimitWindow(snapshot.primary)
  const secondary = readRateLimitWindow(snapshot.secondary)
  const rateLimitReachedType = readString(snapshot.rateLimitReachedType)
  if (!primary && !secondary && !rateLimitReachedType) return null
  return { primary, secondary, rateLimitReachedType }
}

export function mergeCodexRateLimitSnapshot(
  previous: CodexRateLimitSnapshot | null,
  incoming: CodexRateLimitSnapshot | null,
): CodexRateLimitSnapshot | null {
  if (!incoming) return previous
  if (!previous) return incoming
  return {
    primary: incoming.primary ?? previous.primary,
    secondary: incoming.secondary ?? previous.secondary,
    rateLimitReachedType: incoming.rateLimitReachedType ?? previous.rateLimitReachedType,
  }
}

export function resolveCodexAutoResumeResetAt(
  snapshot: CodexRateLimitSnapshot | null,
  nowMs = Date.now(),
): number | undefined {
  if (!snapshot) return undefined
  const exhausted = [snapshot.primary, snapshot.secondary].filter(
    (window): window is CodexRateLimitSnapshotWindow => window !== null && window.usedPercent >= 100,
  )
  if (exhausted.length === 0) return undefined
  const resets = exhausted.map((window) => window.resetsAt)
  if (resets.some((reset) => reset === null)) return undefined
  const resetAt = Math.max(...(resets as number[]))
  const waitMs = resetAt * 1000 - nowMs
  if (waitMs <= 0 || waitMs > CODEX_AUTO_RESUME_MAX_WAIT_MS) return undefined
  return resetAt
}

export async function fetchCodexRateLimitSnapshot(
  client: Pick<CodexAppServerHandle, 'request'>,
  timeoutMs = 2_000,
): Promise<CodexRateLimitSnapshot | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const response = await Promise.race([
      client.request('account/rateLimits/read'),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
      }),
    ])
    return readCodexRateLimitSnapshot(response)
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function readCodexErrorOverrides(value: unknown): Omit<Partial<AgentErrorInfo>, 'raw'> {
  const rec = asRecord(value)
  const error = asRecord(rec?.error) ?? rec
  const info = error?.codexErrorInfo ?? error?.codex_error_info
  if (typeof info === 'string') return { code: info }
  const variant = asRecord(info)
  if (!variant) return {}
  const normalizedCode = readString(variant.code)
  if (normalizedCode) {
    const httpStatus = readNumber(variant.httpStatus)
    return { code: normalizedCode, ...(httpStatus === null ? {} : { httpStatus }) }
  }
  const [code, payload] = Object.entries(variant)[0] ?? []
  if (!code) return {}
  const httpStatus = readNumber(asRecord(payload)?.httpStatusCode)
  return { code, ...(httpStatus === null ? {} : { httpStatus }) }
}

export async function readCodexServerDiagnostics(
  client: Pick<CodexAppServerHandle, 'request'>,
): Promise<CodexServerDiagnostics> {
  const result = await client.request('server/diagnostics')
  const process = asRecord(result.process)
  const gauges = Array.isArray(result.gauges) ? result.gauges.flatMap((value) => {
    const gauge = asRecord(value)
    const name = readString(gauge?.name)
    const numeric = readNumber(gauge?.value)
    return name && numeric !== null ? [{ name, value: numeric }] : []
  }) : []
  return {
    process: {
      id: readNumber(process?.id) ?? 0,
      residentMemoryBytes: readNumber(process?.residentMemoryBytes),
      physicalFootprintBytes: readNumber(process?.physicalFootprintBytes),
    },
    gauges,
  }
}

export async function readCodexConfigRequirements(
  client: Pick<CodexAppServerHandle, 'request'>,
): Promise<CodexConfigRequirements | null> {
  const result = await client.request('configRequirements/read', {})
  return asRecord(result.requirements) as CodexConfigRequirements | null
}

export async function readCodexMcpResource(
  client: Pick<CodexAppServerHandle, 'request'>,
  input: { server: string; uri: string; threadId?: string | null; originCallId?: string | null; connectorId?: string | null },
): Promise<CodexMcpResourceReadResult> {
  const result = await client.request('mcpServer/resource/read', {
    server: input.server,
    uri: input.uri,
    ...(input.threadId ? { threadId: input.threadId } : {}),
    ...(input.originCallId ? { originCallId: input.originCallId } : {}),
    ...(input.connectorId ? { connectorId: input.connectorId } : {}),
  })
  return {
    server: input.server,
    uri: input.uri,
    contents: Array.isArray(result.contents) ? result.contents : [],
    originCallId: readString(result.originCallId),
  }
}
