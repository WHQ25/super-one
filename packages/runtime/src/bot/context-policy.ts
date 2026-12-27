import type { BotHomeEntry, BotTaskAlternative, BotTaskRecord } from '@superone/shared/bot-home'

const DEFAULT_CACHE_TTL_MS = 5 * 60_000
const ORDINAL_PATTERNS: Array<{ re: RegExp; index: number }> = [
  { re: /\b(?:first|1st)\b|第一/i, index: 0 },
  { re: /\b(?:second|2nd)\b|第二/i, index: 1 },
  { re: /\b(?:third|3rd)\b|第三/i, index: 2 },
  { re: /\b(?:fourth|4th)\b|第四/i, index: 3 },
  { re: /\b(?:last|latest)\b|最后/i, index: -1 },
]

export function estimateCacheState(
  lastActivityAt: string | null | undefined,
  nowMs = Date.now(),
  ttlMs = DEFAULT_CACHE_TTL_MS,
): { state: 'warm' | 'cold' | 'unknown'; expiresAt: string | null } {
  if (!lastActivityAt) return { state: 'unknown', expiresAt: null }
  const parsed = Date.parse(lastActivityAt)
  if (!Number.isFinite(parsed)) return { state: 'unknown', expiresAt: null }
  const expiresMs = parsed + ttlMs
  return {
    state: nowMs < expiresMs ? 'warm' : 'cold',
    expiresAt: new Date(expiresMs).toISOString(),
  }
}

export function computeContextUsage(
  tokens: number | null | undefined,
  windowSize: number | null | undefined,
): { tokens: number; window: number | null; ratio: number | null } {
  const safeTokens = typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0 ? tokens : 0
  if (typeof windowSize !== 'number' || !Number.isFinite(windowSize) || windowSize <= 0) {
    return { tokens: safeTokens, window: null, ratio: null }
  }
  return {
    tokens: safeTokens,
    window: windowSize,
    ratio: Math.min(1, safeTokens / windowSize),
  }
}

export function readBoundedArchive(
  entries: readonly BotHomeEntry[],
  options?: { query?: string; limit?: number; maxChars?: number },
): Array<{ entryId: string; position: number; authorKind: string; text: string; taskId?: string }> {
  const limit = Math.max(1, Math.min(50, options?.limit ?? 12))
  const maxChars = Math.max(80, Math.min(8000, options?.maxChars ?? 1600))
  const queryTerms = (options?.query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 1)
  const filtered = queryTerms.length
    ? entries.filter((entry) => {
        const lower = entry.text.toLowerCase()
        return queryTerms.some((term) => lower.includes(term))
      })
    : [...entries]
  const selected = filtered.slice(-limit)
  const out: Array<{ entryId: string; position: number; authorKind: string; text: string; taskId?: string }> = []
  let used = 0
  for (const entry of selected) {
    const remaining = maxChars - used
    if (remaining <= 0) break
    const text = entry.text.length > remaining ? `${entry.text.slice(0, Math.max(0, remaining - 1))}…` : entry.text
    used += text.length
    out.push({
      entryId: entry.entryId,
      position: entry.position,
      authorKind: entry.authorKind,
      text,
      ...(entry.taskId ? { taskId: entry.taskId } : {}),
    })
  }
  return out
}

export function recallTaskAlternative(
  tasks: readonly BotTaskRecord[],
  text: string,
): { task: BotTaskRecord; alternative: BotTaskAlternative } | null {
  const tasksWithAlts = tasks.filter((task) => task.alternatives.length > 0)
  if (!tasksWithAlts.length) return null
  const lower = text.toLowerCase()
  for (const task of tasksWithAlts) {
    for (const alt of task.alternatives) {
      if (alt.label && lower.includes(alt.label.toLowerCase())) {
        return { task, alternative: alt }
      }
    }
  }
  for (const pattern of ORDINAL_PATTERNS) {
    if (!pattern.re.test(text)) continue
    for (const task of tasksWithAlts) {
      const idx = pattern.index === -1 ? task.alternatives.length - 1 : pattern.index
      const candidate = task.alternatives[idx]
      if (candidate) return { task, alternative: candidate }
    }
  }
  return null
}
