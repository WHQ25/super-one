import type { SqliteDatabase } from '../sqlite'
import type { AgentEvent } from '@superone/shared/agent-types'
import { isNodeRestartInterruption } from '@superone/shared/session-interruption'

export const COLLABORATION_WAKE_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS collaboration_wakes (
  session_id TEXT NOT NULL,
  notification_id TEXT NOT NULL,
  content TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, notification_id)
);
CREATE INDEX IF NOT EXISTS idx_collaboration_wakes_pending
  ON collaboration_wakes(state, next_attempt_at);
CREATE TABLE IF NOT EXISTS collaboration_wake_recipients (
  session_id TEXT PRIMARY KEY NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0
);
`

export const COLLABORATION_WAKE_MAX_ATTEMPTS = 3
const RETRY_DELAYS_MS = [10_000, 30_000]

/**
 * An urgent wake may enter its recipient's running turn: the host steers it in,
 * or stops the turn and delivers it as the next one.
 */
export interface CollaborationWakeAdmission { urgent: true }

/** Readiness changed during preparation; retry only on a later readiness event. */
export class CollaborationWakeDeferredError extends Error {}

interface WakeRow {
  session_id: string
  notification_id: string
  content: string
  attempts: number
  next_attempt_at: number
}

/**
 * Durable collaboration wake inbox. Enqueue is the producer's acknowledgement;
 * harness admission is a separate, bounded consumer operation. Provider errors
 * after admission never cause the producer to enqueue the notification again.
 * Rows are retained after admission for deduplication and failure inspection.
 */
export class CollaborationWakeQueue {
  private readonly delivering = new Set<string>()
  private readonly paused = new Set<string>()
  /** Wakes still owed one attempt into a running turn. In memory: after a restart no turn runs. */
  private readonly urgent = new Set<string>()
  /** Recipients whose turn an urgent admission may stop: that stop is not a human pause. */
  private readonly preempting = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private closed = false
  private scheduled = false

  constructor(
    private readonly db: SqliteDatabase & { exec(sql: string): unknown },
    private readonly deps: {
      admit(sessionId: string, content: string, notificationId: string, onAdmitted: () => void, beforeInput: () => void, admission?: CollaborationWakeAdmission): Promise<unknown>
      /** `urgent`: the wake may enter a running turn, so only a busy turn itself must not hold it back. */
      canAdmit?(sessionId: string, opts: { urgent: boolean }): boolean
      warn(message: string): void
      now?: () => number
    },
  ) {
    // Also supports isolated host fixtures; production migrations use this DDL.
    db.exec(COLLABORATION_WAKE_TABLE_DDL)
    // A process crash may leave dispatch outcome unknown. Keep the payload,
    // but never replay potentially executed work automatically.
    db.prepare(`INSERT INTO collaboration_wake_recipients (session_id, paused)
      SELECT DISTINCT session_id, 1 FROM collaboration_wakes WHERE state = 'dispatching'
      ON CONFLICT (session_id) DO UPDATE SET paused = 1`).run()
    db.prepare(`UPDATE collaboration_wakes SET state = 'uncertain',
      last_error = 'Notification admission interrupted before acknowledgement; automatic replay paused'
      WHERE state = 'dispatching'`).run()
    // Preparation cannot submit input. A crash here retains the counted
    // attempt, but may safely resume without permanently pausing the recipient.
    db.prepare("UPDATE collaboration_wakes SET state = 'queued' WHERE state = 'preparing'").run()
    for (const row of db.prepare('SELECT session_id FROM collaboration_wake_recipients WHERE paused = 1').all() as Array<{ session_id: string }>) {
      this.paused.add(row.session_id)
    }
  }

  enqueue(sessionId: string, notificationId: string, content: string, opts?: { urgent?: boolean }): void {
    if (this.closed) throw new Error('Collaboration notification queue is closed')
    if (!sessionId || !notificationId || !content.trim()) throw new Error('Invalid collaboration notification')
    const inserted = this.db.prepare(`
      INSERT INTO collaboration_wakes (session_id, notification_id, content, created_at)
      VALUES (?, ?, ?, ?) ON CONFLICT (session_id, notification_id) DO NOTHING
    `).run(sessionId, notificationId, content, this.now())
    if (opts?.urgent && inserted.changes > 0) this.urgent.add(wakeKey(sessionId, notificationId))
    this.start()
  }

  /** Resume queued admission attempts, retaining their budget across restarts. */
  start(): void {
    if (this.closed || this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      if (!this.closed) this.flush()
    })
  }

  private now(): number { return (this.deps.now ?? Date.now)() }

  /** Runtime errors and human stops pause consumption, without rejecting new mail. */
  observe(sessionId: string, event: AgentEvent): void {
    if (this.closed) return
    if (event.type === 'message_interrupted' && (isNodeRestartInterruption(event.reason) || this.preempting.has(sessionId))) return
    if (event.type === 'message_error' || event.type === 'message_interrupted') {
      this.pause(sessionId)
    } else if (event.type === 'content_delta' || event.type === 'message_complete') {
      // Provider output, rather than an optimistic local message_start, proves
      // the session can run again.
      this.resume(sessionId)
    }
  }

  /**
   * Consume `sessionId`'s mail again after a stop or an error paused it: the
   * session produced output, or the host that stopped it lets it run again.
   * This never refreshes exhausted attempt budgets.
   */
  resume(sessionId: string): void {
    if (this.closed || !this.paused.has(sessionId)) return
    this.db.prepare('UPDATE collaboration_wake_recipients SET paused = 0 WHERE session_id = ?').run(sessionId)
    this.paused.delete(sessionId)
    this.start()
  }

  /**
   * Withdraw `sessionId`'s wakes named in `ids` or starting with one of
   * `prefixes`, before their input reaches the harness. A wake still being
   * prepared is withdrawn too: its admission stops before input and is never
   * retried. Rows stay for deduplication.
   */
  cancelQueued(sessionId: string, match: { ids?: readonly string[]; prefixes?: readonly string[] }): void {
    this.db.prepare(`UPDATE collaboration_wakes SET state = 'cancelled'
      WHERE session_id = ? AND state IN ('queued', 'preparing') AND (
        notification_id IN (SELECT value FROM json_each(?))
        OR EXISTS (SELECT 1 FROM json_each(?) p WHERE substr(notification_id, 1, length(p.value)) = p.value)
      )`).run(sessionId, JSON.stringify(match.ids ?? []), JSON.stringify(match.prefixes ?? []))
  }

  private isCancelled(row: WakeRow): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM collaboration_wakes
      WHERE session_id = ? AND notification_id = ? AND state = 'cancelled'`).get(row.session_id, row.notification_id))
  }

  /** True while a wake for `sessionId` is being prepared or handed to its harness. */
  hasInFlight(sessionId: string): boolean {
    if (this.delivering.has(sessionId)) return true
    return Boolean(this.db.prepare(`SELECT 1 FROM collaboration_wakes
      WHERE session_id = ? AND state IN ('preparing', 'dispatching') LIMIT 1`).get(sessionId))
  }

  /**
   * Hand `from`'s wakes to `to`, the session that continues it. Settled rows
   * move too, so deduplication by notification id keeps holding for the new
   * recipient. `to` starts paused: its own first output (see {@link observe})
   * releases the moved wakes, so none runs ahead of the turn the user starts.
   * Throws while a wake for `from` is in flight.
   */
  migrate(from: string, to: string): void {
    if (this.hasInFlight(from)) throw new Error(`A collaboration wake for ${from} is being delivered`)
    this.db.prepare('UPDATE collaboration_wakes SET session_id = ? WHERE session_id = ?').run(to, from)
    this.db.prepare('DELETE FROM collaboration_wake_recipients WHERE session_id = ?').run(from)
    this.paused.delete(from)
    this.pause(to)
  }

  private pause(sessionId: string): void {
    if (this.paused.has(sessionId)) return
    this.db.prepare(`INSERT INTO collaboration_wake_recipients (session_id, paused)
      VALUES (?, 1) ON CONFLICT (session_id) DO UPDATE SET paused = 1`).run(sessionId)
    this.paused.add(sessionId)
  }

  private flush(): void {
    if (this.closed) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const rows = this.db.prepare(`
      SELECT session_id, notification_id, content, attempts, next_attempt_at
      FROM collaboration_wakes w WHERE state = 'queued' AND NOT EXISTS (
        SELECT 1 FROM collaboration_wake_recipients r WHERE r.session_id = w.session_id AND r.paused = 1
      ) ORDER BY created_at, rowid
    `).all() as WakeRow[]
    let nextAttemptAt = Infinity
    for (const row of rows) {
      if (this.delivering.has(row.session_id) || this.paused.has(row.session_id)) continue
      if (this.deps.canAdmit?.(row.session_id, { urgent: this.urgent.has(wakeKey(row.session_id, row.notification_id)) }) === false) continue
      if (row.attempts >= COLLABORATION_WAKE_MAX_ATTEMPTS) {
        this.db.prepare(`UPDATE collaboration_wakes SET state = 'failed'
          WHERE session_id = ? AND notification_id = ?`).run(row.session_id, row.notification_id)
        this.pause(row.session_id)
        continue
      }
      if (row.next_attempt_at > this.now()) {
        nextAttemptAt = Math.min(nextAttemptAt, row.next_attempt_at)
        continue
      }
      this.delivering.add(row.session_id)
      // Persist the attempt before dispatch, so a crash cannot reset the budget.
      this.db.prepare(`UPDATE collaboration_wakes SET state = 'preparing', attempts = attempts + 1
        WHERE session_id = ? AND notification_id = ?`).run(row.session_id, row.notification_id)
      void this.admit(row)
    }
    if (Number.isFinite(nextAttemptAt)) {
      this.timer = setTimeout(() => { this.timer = null; this.flush() }, Math.max(1, nextAttemptAt - this.now()))
      this.timer.unref?.()
    }
  }

  private async admit(row: WakeRow): Promise<void> {
    let admitted = false
    let deferred = false
    // One attempt into a running turn; a wake that misses it waits for the turn to end.
    const urgent = this.urgent.delete(wakeKey(row.session_id, row.notification_id))
    if (urgent) this.preempting.add(row.session_id)
    const confirm = () => {
      if (admitted) return
      // This callback runs immediately before the actual prompt handoff.
      // Only a failure to persist its final receipt leaves an ambiguous row.
      this.db.prepare(`UPDATE collaboration_wakes SET state = 'dispatching'
        WHERE session_id = ? AND notification_id = ?`).run(row.session_id, row.notification_id)
      admitted = true
      // The receipt must survive graceful shutdown too. Write inside the
      // backend acceptance callback, before promise continuations or disposal.
      try {
        this.db.prepare(`UPDATE collaboration_wakes SET state = 'admitted', last_error = NULL
          WHERE session_id = ? AND notification_id = ?`).run(row.session_id, row.notification_id)
      } catch (error) {
        // Input already reached the backend. Retain the dispatching row for
        // uncertain-outcome recovery, and never resend on a receipt-write error.
        this.paused.add(row.session_id)
        this.deps.warn(`[collaboration-wake] accepted input receipt failed sid=${row.session_id}: ${String(error)}`)
      }
    }
    try {
      const beforeInput = () => {
        if (this.closed || this.paused.has(row.session_id)) throw new CollaborationWakeDeferredError('Notification recipient is paused or shutting down')
        if (this.isCancelled(row)) throw new CollaborationWakeDeferredError('Notification was withdrawn')
      }
      if (urgent) await this.deps.admit(row.session_id, row.content, row.notification_id, confirm, beforeInput, { urgent: true })
      else await this.deps.admit(row.session_id, row.content, row.notification_id, confirm, beforeInput)
      // Remote admission already has a durable, idempotent node receipt.
      confirm()
    } catch (error) {
      if (!admitted) {
        const message = error instanceof Error ? error.message : String(error)
        deferred = this.closed || error instanceof CollaborationWakeDeferredError
        const attempts = row.attempts + (deferred ? 0 : 1)
        // A withdrawn wake stays withdrawn.
        this.db.prepare(`UPDATE collaboration_wakes SET state = ?, attempts = ?, next_attempt_at = ?, last_error = ?
          WHERE session_id = ? AND notification_id = ? AND state <> 'cancelled'`).run(
          attempts >= COLLABORATION_WAKE_MAX_ATTEMPTS ? 'failed' : 'queued', attempts,
          deferred ? 0 : this.now() + (RETRY_DELAYS_MS[attempts - 1] ?? 0), message, row.session_id, row.notification_id,
        )
        if (attempts >= COLLABORATION_WAKE_MAX_ATTEMPTS) {
          this.pause(row.session_id)
        }
        if (!deferred) this.deps.warn(`[collaboration-wake] admission failed sid=${row.session_id} attempt=${attempts}/${COLLABORATION_WAKE_MAX_ATTEMPTS}: ${message}`)
      }
    } finally {
      this.preempting.delete(row.session_id)
      this.delivering.delete(row.session_id)
      // A withdrawn wake must not hold back the recipient's other wakes.
      if (!this.closed && (!deferred || this.isCancelled(row))) this.start()
    }
  }

  /** Leave durable work and attempt counts intact when the host shuts down. */
  dispose(): void {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}

function wakeKey(sessionId: string, notificationId: string): string {
  return `${sessionId}\u0000${notificationId}`
}
