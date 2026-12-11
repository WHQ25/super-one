/**
 * The node's Settings → Usage statistics. The read model recomputes a
 * session's rows from its messages each time it commits them
 * (`deriveSessionUsage`, the same per-turn rules the desktop records live), and
 * each row only rises: a rewrite or a replay after restart stores the same
 * values again. A rewind that drops messages does not lower a row, but later
 * turns on the same day refill it before it rises again, so that day can
 * undercount. Deleting a session keeps its rows, as the desktop's daily totals do.
 */

import type { ChatMessage } from '@superone/shared/agent-types'
import {
  activityHarnessKind,
  deriveSessionUsage,
  mergeUsageRows,
  type UsageCountsQueryRange,
  type UsageDailyRow,
  type UsageStatsResult,
} from '@superone/shared/usage-stats'
import type { SqliteDatabase } from '../sqlite'

export const USAGE_STATS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_usage_daily (
  session_id TEXT NOT NULL,
  day TEXT NOT NULL,
  harness TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, day, harness, model)
);
CREATE INDEX IF NOT EXISTS idx_session_usage_daily_day ON session_usage_daily(day);
CREATE TABLE IF NOT EXISTS session_activity_daily (
  session_id TEXT NOT NULL,
  day TEXT NOT NULL,
  harness TEXT NOT NULL,
  sessions_started INTEGER NOT NULL DEFAULT 0,
  user_messages INTEGER NOT NULL DEFAULT 0,
  assistant_messages INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, day, harness)
);
CREATE INDEX IF NOT EXISTS idx_session_activity_daily_day ON session_activity_daily(day);
`

/** Sessions committed before the statistics existed are counted once, on the first query. */
const BACKFILL_META_KEY = 'usage_stats_backfill'
const BACKFILL_VERSION = '1'

interface SessionUsageSource {
  harnessId: string
  createdAt: number
}

function sessionAcpAgentId(db: SqliteDatabase, sessionId: string): string | null {
  const row = db.prepare('SELECT agent_id FROM acp_session_agents WHERE session_id = ?').get(sessionId) as
    | { agent_id: string }
    | undefined
  return row?.agent_id ?? null
}

/** Stores the session's rows; call it in the transaction that commits its messages. */
export function recordSessionUsage(
  db: SqliteDatabase,
  sessionId: string,
  session: SessionUsageSource,
  messages: readonly ChatMessage[],
): void {
  const harness = activityHarnessKind(session.harnessId, sessionAcpAgentId(db, sessionId))
  if (!harness) return
  const { usage, activity } = deriveSessionUsage(messages, harness, session.createdAt)
  const writeUsage = db.prepare(`
    INSERT INTO session_usage_daily (session_id, day, harness, model, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id, day, harness, model) DO UPDATE SET
      input_tokens = MAX(input_tokens, excluded.input_tokens),
      output_tokens = MAX(output_tokens, excluded.output_tokens),
      cache_read_tokens = MAX(cache_read_tokens, excluded.cache_read_tokens),
      cache_creation_tokens = MAX(cache_creation_tokens, excluded.cache_creation_tokens)
  `)
  for (const row of usage) {
    writeUsage.run(sessionId, row.day, row.harness, row.model,
      row.input_tokens, row.output_tokens, row.cache_read_tokens, row.cache_creation_tokens)
  }
  const writeActivity = db.prepare(`
    INSERT INTO session_activity_daily (session_id, day, harness, sessions_started, user_messages, assistant_messages)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id, day, harness) DO UPDATE SET
      sessions_started = MAX(sessions_started, excluded.sessions_started),
      user_messages = MAX(user_messages, excluded.user_messages),
      assistant_messages = MAX(assistant_messages, excluded.assistant_messages)
  `)
  for (const row of activity) {
    writeActivity.run(sessionId, row.day, row.harness, row.sessions_started, row.user_messages, row.assistant_messages)
  }
}

function backfillSessionUsage(db: SqliteDatabase): void {
  const done = db.prepare('SELECT value FROM meta WHERE key = ?').get(BACKFILL_META_KEY) as { value: string } | undefined
  if (done?.value === BACKFILL_VERSION) return
  const run = () => {
    const sessions = db.prepare('SELECT session_id, harness_id, created_at FROM sessions').all() as
      Array<{ session_id: string; harness_id: string; created_at: number }>
    const readMessages = db.prepare('SELECT message_json FROM session_messages WHERE session_id = ? ORDER BY sort_order ASC')
    for (const session of sessions) {
      const messages = (readMessages.all(session.session_id) as Array<{ message_json: string }>)
        .map((row) => JSON.parse(row.message_json) as ChatMessage)
      recordSessionUsage(db, session.session_id, { harnessId: session.harness_id, createdAt: session.created_at }, messages)
    }
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(BACKFILL_META_KEY, BACKFILL_VERSION)
  }
  if (db.transaction) db.transaction(run)()
  else run()
}

function rangeWhere(range: UsageCountsQueryRange, withHarness: boolean): { sql: string; params: string[] } {
  const where: string[] = []
  const params: string[] = []
  if (range.from) {
    where.push('day >= ?')
    params.push(range.from)
  }
  if (range.to) {
    where.push('day <= ?')
    params.push(range.to)
  }
  if (withHarness && range.harness) {
    where.push('harness = ?')
    params.push(range.harness)
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params }
}

/** Every harness's token rows in the range; the session and message counts only for `range.harness` when set. */
export function queryUsageStats(db: SqliteDatabase, range: UsageCountsQueryRange = {}): UsageStatsResult {
  backfillSessionUsage(db)
  const tokens = rangeWhere(range, false)
  const rows = db.prepare(`
    SELECT day, harness, model,
      SUM(input_tokens) AS input_tokens,
      SUM(output_tokens) AS output_tokens,
      SUM(cache_read_tokens) AS cache_read_tokens,
      SUM(cache_creation_tokens) AS cache_creation_tokens
    FROM session_usage_daily
    ${tokens.sql}
    GROUP BY day, harness, model
    ORDER BY day DESC, harness, model
  `).all(...tokens.params) as UsageDailyRow[]
  const activity = rangeWhere(range, true)
  const counts = db.prepare(`
    SELECT
      COALESCE(SUM(sessions_started), 0) AS sessions,
      COALESCE(SUM(user_messages + assistant_messages), 0) AS messages
    FROM session_activity_daily
    ${activity.sql}
  `).get(...activity.params) as { sessions: number; messages: number } | undefined
  return {
    rows: mergeUsageRows(rows),
    counts: { sessions: counts?.sessions ?? 0, messages: counts?.messages ?? 0 },
  }
}
