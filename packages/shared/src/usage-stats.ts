/**
 * Daily token and activity statistics, shared by every host that records them:
 * the desktop writes its rows as a turn streams, a node derives them from the
 * messages its read model commits. Both serve the same rows to Settings → Usage.
 */

import type { AgentEvent, ChatMessage, CodexUsageInfo, MessageMetadata, ModelUsageInfo, UsageInfo } from './agent-types'
import { resolveLegacyHarnessId } from './acp-brand'

export type UsageHarnessKind = 'claude' | 'codex' | 'grok' | 'antigravity' | 'cursor' | 'opencode'

export interface UsageDailyRow {
  day: string
  harness: UsageHarnessKind
  model: string
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
}

export interface ActivityDailyRow {
  day: string
  harness: UsageHarnessKind
  sessions_started: number
  user_messages: number
  assistant_messages: number
}

export interface UsageStepDelta {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
}

/** Inclusive `YYYY-MM-DD` bounds in the recording host's local time. */
export interface UsageQueryRange {
  from?: string
  to?: string
}

export interface UsageCountsQueryRange extends UsageQueryRange {
  harness?: UsageHarnessKind
}

export interface UsageCountsResult {
  sessions: number
  messages: number
}

/** `usage.stats` on a node: the rows and counts Settings → Usage shows for that machine. */
export interface UsageStatsResult {
  rows: UsageDailyRow[]
  counts: UsageCountsResult
}

export function activityHarnessKind(provider: string | null | undefined, acpAgentId?: string | null): UsageHarnessKind | null {
  const resolved = resolveLegacyHarnessId(provider, { acpAgentId })
  if (resolved === 'acp-grok') return 'grok'
  if (resolved === 'acp-antigravity') return 'antigravity'
  if (resolved === 'claude' || resolved === 'codex' || resolved === 'cursor' || resolved === 'opencode') return resolved
  return null
}

export function localDay(iso: string | number | Date): string {
  const date = iso instanceof Date ? iso : new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function isZeroDelta(delta: UsageStepDelta): boolean {
  return delta.inputTokens === 0
    && delta.outputTokens === 0
    && delta.cacheReadTokens === 0
    && delta.cacheCreationTokens === 0
}

export function normalizeUsageModel(harness: UsageHarnessKind, model: string): string {
  return harness === 'claude' ? model.replace(/\[1m\]$/i, '') : model
}

export function modelUsageInfoToDelta(u: ModelUsageInfo): UsageStepDelta {
  return {
    inputTokens: u.inputTokens ?? 0,
    outputTokens: u.outputTokens ?? 0,
    cacheReadTokens: u.cacheReadInputTokens ?? 0,
    cacheCreationTokens: u.cacheCreationInputTokens ?? 0,
  }
}

export function subtractDelta(curr: UsageStepDelta, prev: UsageStepDelta): UsageStepDelta {
  return {
    inputTokens: Math.max(0, curr.inputTokens - prev.inputTokens),
    outputTokens: Math.max(0, curr.outputTokens - prev.outputTokens),
    cacheReadTokens: Math.max(0, curr.cacheReadTokens - prev.cacheReadTokens),
    cacheCreationTokens: Math.max(0, curr.cacheCreationTokens - prev.cacheCreationTokens),
  }
}

export function codexUsageStepDelta(usage: CodexUsageInfo): UsageStepDelta {
  return {
    inputTokens: Math.max(0, (usage.lastInputTokens ?? 0) - (usage.lastCachedInputTokens ?? 0)),
    outputTokens: usage.lastOutputTokens ?? 0,
    cacheReadTokens: usage.lastCachedInputTokens ?? 0,
    cacheCreationTokens: usage.lastCacheWriteInputTokens ?? 0,
  }
}

export function codexUsageTotalDelta(usage: CodexUsageInfo): UsageStepDelta {
  return {
    inputTokens: Math.max(0, (usage.totalInputTokens ?? 0) - (usage.totalCachedInputTokens ?? 0)),
    outputTokens: usage.totalOutputTokens ?? 0,
    cacheReadTokens: usage.totalCachedInputTokens ?? 0,
    cacheCreationTokens: usage.totalCacheWriteInputTokens ?? 0,
  }
}

export function usageInfoToStepDelta(usage: UsageInfo): UsageStepDelta {
  return {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cacheReadTokens: usage.cacheReadInputTokens ?? 0,
    cacheCreationTokens: usage.cacheCreationInputTokens ?? 0,
  }
}

/** Sums rows that differ only in a model alias (`opus[1m]` and `opus`), newest day first. */
export function mergeUsageRows(rows: readonly UsageDailyRow[]): UsageDailyRow[] {
  const byModel = new Map<string, UsageDailyRow>()
  for (const row of rows) {
    const model = normalizeUsageModel(row.harness, row.model)
    const key = JSON.stringify([row.day, row.harness, model])
    const existing = byModel.get(key)
    if (existing) {
      existing.input_tokens += row.input_tokens
      existing.output_tokens += row.output_tokens
      existing.cache_read_tokens += row.cache_read_tokens
      existing.cache_creation_tokens += row.cache_creation_tokens
    } else {
      byModel.set(key, { ...row, model })
    }
  }
  return Array.from(byModel.values())
}

type MessageUsageEvent = Extract<AgentEvent, { type: 'message_usage' }>

/**
 * A message's metadata after a `message_usage` event: the turn's usage so far
 * (with cache reads), the model that served it, and the footer tokens. Every
 * reducer that keeps messages applies it, so a node's committed messages hold
 * what the desktop persists and both derive the same statistics from them.
 * Null when the event carries no turn usage (a context-only update).
 */
export function messageUsageMetadata(metadata: MessageMetadata | undefined, event: MessageUsageEvent): MessageMetadata | null {
  const cacheReadTokens = event.cacheReadTokens ?? 0
  if (event.inputTokens <= 0 && event.outputTokens <= 0 && cacheReadTokens <= 0) return null
  return {
    ...metadata,
    ...(event.model ? { model: event.model } : {}),
    usage: {
      inputTokens: event.inputTokens,
      outputTokens: event.outputTokens,
      cacheReadInputTokens: cacheReadTokens,
      cacheCreationInputTokens: 0,
    },
    // Footer tokens for history restore (Grok reports usage mid and late in a turn).
    ...(event.inputTokens > 0 || event.outputTokens > 0
      ? { consumedTokens: { input: event.inputTokens, output: event.outputTokens } }
      : {}),
  }
}

export interface SessionUsage {
  usage: UsageDailyRow[]
  activity: ActivityDailyRow[]
}

type UsageMessage = Pick<ChatMessage, 'role' | 'status' | 'createdAt' | 'metadata'>

/**
 * A session's token and activity rows, from its messages as the chat reducer
 * leaves them. Each message adds what the desktop records live for the same
 * turn: Claude's per-model totals are cumulative over the session, so a
 * message adds its rise over the previous one; Codex adds its turn usage, or
 * the rise of its thread totals where only those were stored (node turns);
 * the other harnesses add the message's own usage. A pure function of the
 * messages, so a host can recompute it whenever the session changes.
 */
export function deriveSessionUsage(
  messages: readonly UsageMessage[],
  harness: UsageHarnessKind,
  sessionCreatedAt: string | number | Date,
): SessionUsage {
  const usage = new Map<string, UsageDailyRow>()
  const activity = new Map<string, ActivityDailyRow>()
  const activityOn = (day: string): ActivityDailyRow => {
    let row = activity.get(day)
    if (!row) {
      row = { day, harness, sessions_started: 0, user_messages: 0, assistant_messages: 0 }
      activity.set(day, row)
    }
    return row
  }
  const add = (day: string, model: string, delta: UsageStepDelta) => {
    if (isZeroDelta(delta)) return
    const normalized = normalizeUsageModel(harness, model)
    const key = JSON.stringify([day, normalized])
    const row = usage.get(key) ?? {
      day, harness, model: normalized, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0,
    }
    row.input_tokens += delta.inputTokens
    row.output_tokens += delta.outputTokens
    row.cache_read_tokens += delta.cacheReadTokens
    row.cache_creation_tokens += delta.cacheCreationTokens
    usage.set(key, row)
  }

  const startDay = localDay(sessionCreatedAt)
  if (startDay) activityOn(startDay).sessions_started = 1

  const claudeSnapshot = new Map<string, UsageStepDelta>()
  // Without turn usage, a Codex message holds its thread's running totals: the
  // turn is the rise since the previous message, or all of it when the
  // thread is new or its counter restarted (a new app-server process).
  const codexThreadTotals = new Map<string, UsageStepDelta>()
  const codexThreadDelta = (threadId: string | null, usage: CodexUsageInfo): UsageStepDelta => {
    const total = codexUsageTotalDelta(usage)
    if (isZeroDelta(total)) return codexUsageStepDelta(usage)
    const key = threadId ?? ''
    const prev = codexThreadTotals.get(key)
    codexThreadTotals.set(key, total)
    const restarted = prev && (total.inputTokens < prev.inputTokens || total.outputTokens < prev.outputTokens
      || total.cacheReadTokens < prev.cacheReadTokens || total.cacheCreationTokens < prev.cacheCreationTokens)
    return prev && !restarted ? subtractDelta(total, prev) : total
  }
  for (const message of messages) {
    const day = localDay(message.createdAt)
    if (!day) continue
    if (message.role === 'user') activityOn(day).user_messages++
    else if (message.role === 'assistant' && message.status === 'complete') activityOn(day).assistant_messages++

    const metadata = message.role === 'assistant' ? message.metadata : undefined
    if (!metadata) continue
    if (harness === 'claude') {
      for (const [model, info] of Object.entries(metadata.modelUsage ?? {})) {
        const curr = modelUsageInfoToDelta(info)
        const prev = claudeSnapshot.get(model)
        claudeSnapshot.set(model, curr)
        add(day, model, prev ? subtractDelta(curr, prev) : curr)
      }
    } else if (harness === 'codex') {
      const codex = metadata.codex
      const delta = codex?.turnUsage
        ? usageInfoToStepDelta(codex.turnUsage)
        : codex?.usage ? codexThreadDelta(codex.threadId, codex.usage) : null
      if (delta) add(day, codex?.model || metadata.model || 'codex', delta)
    } else if (metadata.usage) {
      add(day, metadata.model || harness, usageInfoToStepDelta(metadata.usage))
    } else if (metadata.consumedTokens) {
      // Older node messages kept only the turn's footer tokens: no cache reads or model.
      const { input, output } = metadata.consumedTokens
      add(day, metadata.model || harness, { inputTokens: input, outputTokens: output, cacheReadTokens: 0, cacheCreationTokens: 0 })
    }
  }
  return { usage: Array.from(usage.values()), activity: Array.from(activity.values()) }
}
