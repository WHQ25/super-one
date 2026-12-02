import type {
  CodexUsageInfo,
  HarnessId,
  HarnessSessionRank,
  ModelUsageInfo,
  UsageInfo,
} from '@superone/shared/agent-types'
import { isAcpProtocolHarness, resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import { getDb } from './db/database'
export {
  backfillFromHistory,
  getBackfillStatus,
  type BackfillSummary,
} from './usage-stats-backfill'

export type HarnessKind = 'claude' | 'codex' | 'grok' | 'antigravity' | 'cursor' | 'opencode'

export function activityHarnessKind(provider: string | null | undefined, acpAgentId?: string | null): HarnessKind | null {
  const resolved = resolveLegacyHarnessId(provider, { acpAgentId })
  if (resolved === 'acp-grok') return 'grok'
  if (resolved === 'acp-antigravity') return 'antigravity'
  if (resolved === 'claude' || resolved === 'codex' || resolved === 'cursor' || resolved === 'opencode') return resolved
  return null
}

export interface UsageDailyRow {
  day: string
  harness: HarnessKind
  model: string
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
}

export interface UsageStepDelta {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
}

export interface ActivityDailyRow {
  day: string
  harness: HarnessKind
  sessions_started: number
  user_messages: number
  assistant_messages: number
}

export interface UsageQueryRange {
  from?: string
  to?: string
}

export interface UsageQueryResult {
  rows: UsageDailyRow[]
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

function normalizeUsageModel(harness: HarnessKind, model: string): string {
  return harness === 'claude' ? model.replace(/\[1m\]$/i, '') : model
}

export function upsertUsage(
  day: string,
  harness: HarnessKind,
  model: string,
  delta: UsageStepDelta,
): void {
  if (!day || isZeroDelta(delta)) return
  getDb().prepare(`
    INSERT INTO usage_daily (day, harness, model, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day, harness, model) DO UPDATE SET
      input_tokens = input_tokens + excluded.input_tokens,
      output_tokens = output_tokens + excluded.output_tokens,
      cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
      cache_creation_tokens = cache_creation_tokens + excluded.cache_creation_tokens
  `).run(
    day,
    harness,
    normalizeUsageModel(harness, model),
    delta.inputTokens,
    delta.outputTokens,
    delta.cacheReadTokens,
    delta.cacheCreationTokens,
  )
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

export function recordClaudeStepDeltas(
  perModelDelta: Record<string, UsageStepDelta>,
  createdAt: string | number | Date,
): void {
  const day = localDay(createdAt)
  if (!day) return
  for (const [model, delta] of Object.entries(perModelDelta)) {
    upsertUsage(day, 'claude', model, delta)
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

export function recordCodexFromUsage(
  usage: CodexUsageInfo | null | undefined,
  model: string | undefined,
  createdAt: string | number | Date,
): void {
  if (!usage) return
  const day = localDay(createdAt)
  if (!day) return
  upsertUsage(day, 'codex', model || 'codex', codexUsageStepDelta(usage))
}

export function recordCodexFromTurnUsage(
  turnUsage: UsageInfo | null | undefined,
  fallbackUsage: CodexUsageInfo | null | undefined,
  model: string | undefined,
  createdAt: string | number | Date,
): void {
  const delta = turnUsage
    ? usageInfoToStepDelta(turnUsage)
    : fallbackUsage ? codexUsageStepDelta(fallbackUsage) : null
  if (!delta) return
  const day = localDay(createdAt)
  if (!day) return
  upsertUsage(day, 'codex', model || 'codex', delta)
}

export function recordGrokFromUsage(
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number },
  model: string | null | undefined,
  createdAt: string | number | Date,
): void {
  const day = localDay(createdAt)
  if (!day) return
  upsertUsage(day, 'grok', model || 'grok', {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens ?? 0,
    cacheCreationTokens: 0,
  })
}

export function recordAntigravityFromUsage(
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number },
  model: string | null | undefined,
  createdAt: string | number | Date,
): void {
  const day = localDay(createdAt)
  if (!day) return
  upsertUsage(day, 'antigravity', model || 'antigravity', {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens ?? 0,
    cacheCreationTokens: 0,
  })
}

export function upsertActivity(
  day: string,
  harness: HarnessKind,
  delta: { sessionsStarted?: number; userMessages?: number; assistantMessages?: number },
): void {
  if (!day) return
  const s = delta.sessionsStarted ?? 0
  const u = delta.userMessages ?? 0
  const a = delta.assistantMessages ?? 0
  if (s === 0 && u === 0 && a === 0) return
  getDb().prepare(`
    INSERT INTO activity_daily (day, harness, sessions_started, user_messages, assistant_messages)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(day, harness) DO UPDATE SET
      sessions_started = sessions_started + excluded.sessions_started,
      user_messages = user_messages + excluded.user_messages,
      assistant_messages = assistant_messages + excluded.assistant_messages
  `).run(day, harness, s, u, a)
}

export function recordSessionStarted(harness: HarnessKind, createdAt: string | number | Date): void {
  upsertActivity(localDay(createdAt), harness, { sessionsStarted: 1 })
}

export function recordMessageCounts(
  harness: HarnessKind,
  createdAt: string | number | Date,
  delta: { userMessages?: number; assistantMessages?: number },
): void {
  upsertActivity(localDay(createdAt), harness, delta)
}

export interface UsageCountsQueryRange extends UsageQueryRange {
  harness?: HarnessKind
}

export interface UsageCountsResult {
  sessions: number
  messages: number
}

export function queryCounts(range: UsageCountsQueryRange = {}): UsageCountsResult {
  const where: string[] = []
  const params: (string | number)[] = []
  if (range.from) {
    where.push('day >= ?')
    params.push(range.from)
  }
  if (range.to) {
    where.push('day <= ?')
    params.push(range.to)
  }
  if (range.harness) {
    where.push('harness = ?')
    params.push(range.harness)
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const row = getDb().prepare(`
    SELECT
      COALESCE(SUM(sessions_started), 0) AS sessions,
      COALESCE(SUM(user_messages + assistant_messages), 0) AS messages
    FROM activity_daily
    ${whereSql}
  `).get(...params) as { sessions: number; messages: number } | undefined
  return {
    sessions: row?.sessions ?? 0,
    messages: row?.messages ?? 0,
  }
}

export function queryUsage(range: UsageQueryRange = {}): UsageQueryResult {
  const where: string[] = []
  const params: (string | number)[] = []
  if (range.from) {
    where.push('day >= ?')
    params.push(range.from)
  }
  if (range.to) {
    where.push('day <= ?')
    params.push(range.to)
  }
  const sql = `
    SELECT day, harness, model, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens
    FROM usage_daily
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY day DESC, harness, model
  `
  const rows = getDb().prepare(sql).all(...params) as UsageDailyRow[]
  // Normalize existing records too, without rebuilding historical usage.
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
  return { rows: Array.from(byModel.values()) }
}

function normalizeSessionProvider(raw: string | null | undefined, acpAgentId?: string | null): HarnessId {
  return resolveLegacyHarnessId(raw, { acpAgentId }) ?? 'claude'
}

export function harnessSessionRankKey(provider: HarnessId, acpAgentId?: string | null): string {
  return resolveLegacyHarnessId(provider, { acpAgentId }) ?? provider
}

/**
 * Count non-hidden, non-automation **parent** sessions created in the last
 * `days` days, grouped by top-level harness (claude/codex/opencode) or per ACP
 * agent. Agent-collaboration child sessions (rows in
 * `session_collaboration_grants` as `child_session_id`) are excluded so
 * fan-out work does not inflate harness ranking.
 */
export function queryHarnessSessionRanks(days = 7): HarnessSessionRank[] {
  const windowDays = Number.isFinite(days) ? Math.max(1, Math.floor(days)) : 7
  const from = new Date()
  from.setHours(0, 0, 0, 0)
  from.setDate(from.getDate() - (windowDays - 1))
  const fromIso = from.toISOString()

  const rows = getDb().prepare(`
    SELECT
      COALESCE(NULLIF(TRIM(s.provider), ''), 'claude') AS provider,
      s.acp_agent_id AS acp_agent_id,
      COUNT(*) AS session_count
    FROM sessions s
    LEFT JOIN session_collaboration_grants g
      ON g.child_session_id = s.id
      AND COALESCE(g.kind, 'spawn') = 'spawn'
    WHERE s.created_at >= ?
      AND COALESCE(s.is_hidden, 0) = 0
      AND COALESCE(s.is_automation, 0) = 0
      AND g.child_session_id IS NULL
    GROUP BY 1, 2
  `).all(fromIso) as Array<{ provider: string; acp_agent_id: string | null; session_count: number }>

  const byKey = new Map<string, HarnessSessionRank>()
  for (const row of rows) {
    const provider = normalizeSessionProvider(row.provider, row.acp_agent_id)
    const acpAgentId = isAcpProtocolHarness(provider) ? (row.acp_agent_id?.trim() || null) : null
    const key = harnessSessionRankKey(provider, acpAgentId)
    const existing = byKey.get(key)
    const sessionCount = Number(row.session_count) || 0
    if (existing) {
      existing.sessionCount += sessionCount
    } else {
      byKey.set(key, { key, provider, acpAgentId, sessionCount })
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    if (b.sessionCount !== a.sessionCount) return b.sessionCount - a.sessionCount
    return a.key.localeCompare(b.key)
  })
}
