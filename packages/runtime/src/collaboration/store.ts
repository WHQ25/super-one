import { randomUUID } from 'node:crypto'
import type { SessionCollabLaunchMode } from '@superone/shared/agent-types'
import type { TransactionalSqliteDatabase } from '../sqlite'
import { CollaborationError } from './errors'

/**
 * Grants, messages, and cursors of the `session_collaboration_*` tables. The
 * desktop and node databases share this schema; hosts keep session lifecycle
 * and presentation, this store owns every collaboration row.
 *
 * A grant is keyed by the legacy `credential_hash` column. It once held the hash
 * of a bearer credential the agent had to present; access is now decided from
 * the calling session, so new grants store an opaque random key there and no
 * secret at all. Older rows keep working because the key is only ever compared.
 */

export interface CollaborationGrantRow {
  /** Grant key (`credential_hash` column). */
  grant_id: string
  parent_session_id: string
  child_session_id: string | null
  agent_id: string
  /** Empty until session_collab_start supplies the brief. */
  task: string
  config_json: string
  task_sent: number
  kind: SessionCollabLaunchMode
  started_at: string | null
}

export interface CollaborationMessageRow {
  id: string
  sequence: number
  sender_session_id: string
  recipient_session_id: string
  client_message_id: string | null
  content: string
  created_at: string
}

export interface MailboxBatch {
  grantId: string
  rows: CollaborationMessageRow[]
}

/** The last message of a grant a reader received. */
export interface MailboxAck {
  grantId: string
  lastSequence: number
}

/**
 * Which session continues which (docs/features/session-continuation.md). No
 * foreign keys: a successor outlives the deletion of either session, and the
 * chain only ever resolves ids, never loads them.
 */
export const SESSION_CONTINUATION_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_continuations (
  from_session_id TEXT PRIMARY KEY NOT NULL,
  to_session_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
`

/** Bounds a corrupt (cyclic) chain; real chains are a handful of hops. */
const MAX_CONTINUATION_HOPS = 64

const GRANT_COLUMNS = `credential_hash AS grant_id, parent_session_id, child_session_id,
  agent_id, task, config_json, task_sent, COALESCE(kind, 'spawn') AS kind, started_at`

const MESSAGE_COLUMNS = `id, sequence, sender_session_id, recipient_session_id, client_message_id, content, created_at`

function nowIso(): string {
  return new Date().toISOString()
}

export interface CollaborationStoreOptions {
  /** A session's unread mail changed: a message was addressed to it, it read some, or its channels moved. */
  onMailboxChanged?(sessionId: string): void
}

export class CollaborationStore {
  constructor(private readonly db: TransactionalSqliteDatabase, private readonly options: CollaborationStoreOptions = {}) {}

  private mailboxChanged(...sessionIds: string[]): void {
    for (const sessionId of sessionIds) this.options.onMailboxChanged?.(sessionId)
  }

  transaction<R>(fn: () => R): R {
    return this.db.transaction(fn)()
  }

  // --- grants --------------------------------------------------------------

  grantById(grantId: string): CollaborationGrantRow | null {
    return (this.db.prepare(`SELECT ${GRANT_COLUMNS} FROM session_collaboration_grants WHERE credential_hash = ?`)
      .get(grantId) as CollaborationGrantRow | undefined) ?? null
  }

  /**
   * The grant an approved launch created. launchIds are agent-chosen and may
   * repeat across requests, so the latest approval wins.
   */
  grantForLaunch(parentSessionId: string, launchId: string): CollaborationGrantRow | null {
    return (this.db.prepare(`
      SELECT ${GRANT_COLUMNS} FROM session_collaboration_grants
      WHERE parent_session_id = ? AND json_extract(config_json, '$.launchId') = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `).get(parentSessionId, launchId) as CollaborationGrantRow | undefined) ?? null
  }

  /** The newest grant of `parentSessionId` whose config has `key`; started or not. */
  latestParentGrantWith(parentSessionId: string, key: string): CollaborationGrantRow | null {
    return (this.db.prepare(`
      SELECT ${GRANT_COLUMNS} FROM session_collaboration_grants
      WHERE parent_session_id = ? AND json_extract(config_json, '$.' || ?) IS NOT NULL
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `).get(parentSessionId, key) as CollaborationGrantRow | undefined) ?? null
  }

  /** True when `sessionId` is a spawn child (nested collaboration is unsupported). */
  isSpawnChild(sessionId: string): boolean {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM session_collaboration_grants
      WHERE child_session_id = ? AND COALESCE(kind, 'spawn') = 'spawn' LIMIT 1
    `).get(sessionId))
  }

  spawnGrantForChild(childSessionId: string): CollaborationGrantRow | null {
    return (this.db.prepare(`
      SELECT ${GRANT_COLUMNS} FROM session_collaboration_grants
      WHERE child_session_id = ? AND COALESCE(kind, 'spawn') = 'spawn'
    `).get(childSessionId) as CollaborationGrantRow | undefined) ?? null
  }

  startedSpawnGrants(): CollaborationGrantRow[] {
    return this.db.prepare(`
      SELECT ${GRANT_COLUMNS} FROM session_collaboration_grants
      WHERE child_session_id IS NOT NULL AND COALESCE(kind, 'spawn') = 'spawn'
    `).all() as CollaborationGrantRow[]
  }

  /** Started handoff grants; the session each created is `config_json.handoffSessionId`. */
  startedHandoffGrants(): CollaborationGrantRow[] {
    return this.db.prepare(`
      SELECT ${GRANT_COLUMNS} FROM session_collaboration_grants
      WHERE kind = 'handoff' AND started_at IS NOT NULL
    `).all() as CollaborationGrantRow[]
  }

  /**
   * Open mailbox channels of `sessionId`: spawn grants with a bound child and
   * started link grants, oldest first. Handoff grants are never channels.
   */
  channelsFor(sessionId: string): CollaborationGrantRow[] {
    return this.db.prepare(`
      SELECT ${GRANT_COLUMNS} FROM session_collaboration_grants
      WHERE (parent_session_id = ? OR child_session_id = ?)
        AND child_session_id IS NOT NULL
        AND (COALESCE(kind, 'spawn') = 'spawn' OR (kind = 'link' AND started_at IS NOT NULL))
      ORDER BY created_at, rowid
    `).all(sessionId, sessionId) as CollaborationGrantRow[]
  }

  /** Ids of every message sent through `grantId`, in either direction. */
  messageIdsOf(grantId: string): string[] {
    return (this.db.prepare('SELECT id FROM session_collaboration_messages WHERE credential_hash = ?')
      .all(grantId) as Array<{ id: string }>).map((row) => row.id)
  }

  /** The grant of the spawn child `sessionId` was before its parent detached it; null otherwise. */
  detachedGrantFor(sessionId: string): CollaborationGrantRow | null {
    return (this.db.prepare(`
      SELECT ${GRANT_COLUMNS} FROM session_collaboration_grants
      WHERE kind = 'handoff' AND json_extract(config_json, '$.detachedAt') IS NOT NULL
        AND json_extract(config_json, '$.handoffSessionId') = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `).get(sessionId) as CollaborationGrantRow | undefined) ?? null
  }

  /**
   * Turn a spawn grant into the shape of a handoff: `childSessionId` becomes an
   * independent top-level session, outside every spawn hierarchy query, with
   * no mailbox. Messages and cursors stay with the grant.
   */
  detachSpawnGrant(grantId: string, childSessionId: string, config: object): void {
    const changes = this.db.prepare(`
      UPDATE session_collaboration_grants SET kind = 'handoff', child_session_id = NULL, config_json = ?
      WHERE credential_hash = ? AND child_session_id = ? AND COALESCE(kind, 'spawn') = 'spawn'
    `).run(JSON.stringify({ ...config, handoffSessionId: childSessionId }), grantId, childSessionId).changes
    if (changes !== 1) throw new CollaborationError(`${childSessionId} is no longer a spawn child`, 'failed_precondition')
  }

  /** Sequence of the newest message of `grantId`; 0 when it has none. */
  lastSequenceOf(grantId: string): number {
    return this.nextSequence(grantId) - 1
  }

  /** True when one of the two sessions was created by a handoff from the other. */
  isHandoffPair(a: string, b: string): boolean {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM session_collaboration_grants
      WHERE kind = 'handoff' AND (
        (parent_session_id = ? AND json_extract(config_json, '$.handoffSessionId') = ?)
        OR (parent_session_id = ? AND json_extract(config_json, '$.handoffSessionId') = ?)
      ) LIMIT 1
    `).get(a, b, b, a))
  }

  findLinkGrant(initiatorSessionId: string, peerSessionId: string): CollaborationGrantRow | null {
    return (this.db.prepare(`
      SELECT ${GRANT_COLUMNS} FROM session_collaboration_grants
      WHERE parent_session_id = ? AND child_session_id = ? AND kind = 'link'
    `).get(initiatorSessionId, peerSessionId) as CollaborationGrantRow | undefined) ?? null
  }

  /**
   * Persist an approved launch. Link grants bind the peer at once; spawn and
   * handoff grants bind their session on start. The brief arrives on start.
   */
  createGrant(input: {
    kind: SessionCollabLaunchMode
    parentSessionId: string
    childSessionId?: string | null
    agentId: string
    config: { launchId: string } & Record<string, unknown>
  }): string {
    const grantId = randomUUID()
    try {
      this.db.prepare(`
        INSERT INTO session_collaboration_grants
          (credential_hash, credential_secret, credential_hint, parent_session_id, child_session_id,
           agent_id, task, config_json, created_at, kind)
        VALUES (?, NULL, '', ?, ?, ?, '', ?, ?, ?)
      `).run(
        grantId,
        input.parentSessionId,
        input.childSessionId ?? null,
        input.agentId,
        JSON.stringify(input.config),
        nowIso(),
        input.kind,
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (input.childSessionId && /UNIQUE|unique/i.test(message)) {
        // Only a concurrent approval of the same initiator→peer link gets here;
        // a sequential one reuses the grant in recordApprovedLaunch.
        throw new CollaborationError(
          `Session ${input.parentSessionId} already has a link to ${input.childSessionId}; request it again to reuse it.`,
          'failed_precondition',
        )
      }
      throw error
    }
    return grantId
  }

  updateConfig(grantId: string, config: object): void {
    this.db.prepare('UPDATE session_collaboration_grants SET config_json = ? WHERE credential_hash = ?')
      .run(JSON.stringify(config), grantId)
  }

  /** Record the brief of a grant whose task has not been delivered yet. */
  setTask(grantId: string, task: string): void {
    this.db.prepare('UPDATE session_collaboration_grants SET task = ? WHERE credential_hash = ? AND task_sent = 0')
      .run(task, grantId)
  }

  markTaskSent(grantId: string): void {
    this.db.prepare('UPDATE session_collaboration_grants SET task_sent = 1 WHERE credential_hash = ?')
      .run(grantId)
  }

  /** Link start. Returns false when the grant had already been started. */
  markStarted(grantId: string): boolean {
    return this.db.prepare(`
      UPDATE session_collaboration_grants SET started_at = ? WHERE credential_hash = ? AND started_at IS NULL
    `).run(nowIso(), grantId).changes === 1
  }

  /**
   * Record the session a spawn/handoff start created. Throws when a concurrent
   * start already consumed the grant.
   *
   * A handoff session is deliberately *not* written to child_session_id: that
   * column holds channel endpoints (spawn children, link peers), and a handoff
   * sibling is neither. The created id lives in config_json instead.
   */
  bindStartedSession(grant: CollaborationGrantRow, sessionId: string, config: object): void {
    const changes = grant.kind === 'handoff'
      ? this.db.prepare(`
          UPDATE session_collaboration_grants SET config_json = ?, started_at = ?
          WHERE credential_hash = ? AND started_at IS NULL
        `).run(JSON.stringify({ ...config, handoffSessionId: sessionId }), nowIso(), grant.grant_id).changes
      : this.db.prepare(`
          UPDATE session_collaboration_grants SET child_session_id = ?, started_at = ?
          WHERE credential_hash = ? AND child_session_id IS NULL
        `).run(sessionId, nowIso(), grant.grant_id).changes
    if (changes !== 1) throw new CollaborationError('This launch was already started', 'failed_precondition')
  }

  // --- continuation --------------------------------------------------------

  /** The session `sessionId` was continued in; null when it was not. */
  successorOf(sessionId: string): string | null {
    const row = this.db.prepare('SELECT to_session_id FROM session_continuations WHERE from_session_id = ?')
      .get(sessionId) as { to_session_id: string } | undefined
    return row?.to_session_id ?? null
  }

  /** The session `sessionId` continues; null when it continues none. */
  predecessorOf(sessionId: string): string | null {
    const row = this.db.prepare('SELECT from_session_id FROM session_continuations WHERE to_session_id = ?')
      .get(sessionId) as { from_session_id: string } | undefined
    return row?.from_session_id ?? null
  }

  /** The newest session in `sessionId`'s continuation chain (itself when never continued). */
  currentSessionFor(sessionId: string): string {
    let current = sessionId
    for (let hop = 0; hop < MAX_CONTINUATION_HOPS; hop++) {
      const next = this.successorOf(current)
      if (!next) return current
      current = next
    }
    return current
  }

  /**
   * Record that `to` continues `from`, and move `from`'s mailbox channels
   * (spawn grants with a bound child, started link grants) with their
   * messages and read cursors to `to`. Handoff and not-yet-started grants
   * stay: their launch ids live in `from`'s transcript.
   *
   * Messages move on both sides so idempotency keys and report history follow
   * the session, and deleting `from` no longer cascades them away. Returns the
   * moved grants as they are now.
   */
  continueSession(from: string, to: string): CollaborationGrantRow[] {
    return this.transaction(() => {
      const successor = this.successorOf(from)
      if (successor) {
        throw new CollaborationError(`Session ${from} was already continued in ${successor}`, 'failed_precondition')
      }
      this.db.prepare('INSERT INTO session_continuations (from_session_id, to_session_id, created_at) VALUES (?, ?, ?)')
        .run(from, to, nowIso())
      const grantIds = this.channelsFor(from).map((grant) => grant.grant_id)
      for (const grantId of grantIds) {
        for (const column of ['parent_session_id', 'child_session_id'] as const) {
          this.db.prepare(`UPDATE session_collaboration_grants SET ${column} = ? WHERE credential_hash = ? AND ${column} = ?`)
            .run(to, grantId, from)
        }
        for (const column of ['sender_session_id', 'recipient_session_id'] as const) {
          this.db.prepare(`UPDATE session_collaboration_messages SET ${column} = ? WHERE credential_hash = ? AND ${column} = ?`)
            .run(to, grantId, from)
        }
        this.db.prepare('UPDATE session_collaboration_cursors SET session_id = ? WHERE credential_hash = ? AND session_id = ?')
          .run(to, grantId, from)
      }
      if (grantIds.length > 0) this.mailboxChanged(from, to)
      return grantIds.map((grantId) => this.grantById(grantId)!)
    })
  }

  // --- mailbox -------------------------------------------------------------

  private nextSequence(grantId: string): number {
    const row = this.db.prepare(`
      SELECT COALESCE(MAX(sequence), 0) + 1 AS next_sequence
      FROM session_collaboration_messages WHERE credential_hash = ?
    `).get(grantId) as { next_sequence: number }
    return row.next_sequence
  }

  private insertMessage(grantId: string, input: {
    senderSessionId: string
    recipientSessionId: string
    clientMessageId: string | null
    content: string
  }): CollaborationMessageRow {
    const row: CollaborationMessageRow = {
      id: randomUUID(),
      sequence: this.nextSequence(grantId),
      sender_session_id: input.senderSessionId,
      recipient_session_id: input.recipientSessionId,
      client_message_id: input.clientMessageId,
      content: input.content,
      created_at: nowIso(),
    }
    this.db.prepare(`
      INSERT INTO session_collaboration_messages
        (id, credential_hash, sequence, sender_session_id, recipient_session_id, client_message_id, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.id, grantId, row.sequence, row.sender_session_id,
      row.recipient_session_id, row.client_message_id, row.content, row.created_at,
    )
    this.mailboxChanged(row.recipient_session_id)
    return row
  }

  /** Append one message; a repeated `clientMessageId` returns the stored row. */
  appendMessage(input: {
    grantId: string
    senderSessionId: string
    recipientSessionId: string
    clientMessageId?: string
    content: string
  }): { row: CollaborationMessageRow; reused: boolean } {
    return this.transaction(() => {
      if (input.clientMessageId) {
        const existing = this.db.prepare(`
          SELECT ${MESSAGE_COLUMNS} FROM session_collaboration_messages
          WHERE credential_hash = ? AND sender_session_id = ? AND client_message_id = ?
        `).get(input.grantId, input.senderSessionId, input.clientMessageId) as CollaborationMessageRow | undefined
        if (existing) return { row: existing, reused: true }
      }
      const row = this.insertMessage(input.grantId, { ...input, clientMessageId: input.clientMessageId ?? null })
      return { row, reused: false }
    })
  }

  /** When `sessionId` last sent and last received a mailbox message (ISO), across all its channels. */
  lastMessageTimes(sessionId: string): { sentAt: string | null; receivedAt: string | null } {
    return this.db.prepare(`
      SELECT
        (SELECT MAX(created_at) FROM session_collaboration_messages WHERE sender_session_id = ?) AS sentAt,
        (SELECT MAX(created_at) FROM session_collaboration_messages WHERE recipient_session_id = ?) AS receivedAt
    `).get(sessionId, sessionId) as { sentAt: string | null; receivedAt: string | null }
  }

  /** Queue a link grant's opening body for the peer exactly once, then mark the task sent. */
  appendLinkOpening(grant: CollaborationGrantRow, recipientSessionId: string, content: string): void {
    this.transaction(() => {
      try {
        this.insertMessage(grant.grant_id, {
          senderSessionId: grant.parent_session_id,
          recipientSessionId,
          clientMessageId: `link-opening:${grant.grant_id}`,
          content,
        })
      } catch {
        // Unique client_message_id on retry — already delivered.
      }
      this.markTaskSent(grant.grant_id)
    })
  }

  /**
   * Up to `limit` unread messages addressed to `sessionId` across grants,
   * without marking them read: one per grant in turn, grants with the oldest
   * unread message first, so successive reads reach every grant even when
   * there are more grants than `limit`. Each batch is a prefix of its grant's
   * unread messages. Selection reads only the mailbox index; bodies load for
   * the selected messages alone.
   */
  peekMailbox(sessionId: string, grantIds: string[], limit: number): MailboxBatch[] {
    const unread = this.db.prepare(`
      SELECT rowid AS rid FROM session_collaboration_messages
      WHERE credential_hash = ? AND recipient_session_id = ? AND sequence > ?
      ORDER BY sequence LIMIT ?
    `)
    const createdAt = this.db.prepare('SELECT created_at FROM session_collaboration_messages WHERE rowid = ?')
    const queues = grantIds.flatMap((grantId) => {
      const cursor = this.db.prepare(`
        SELECT last_sequence FROM session_collaboration_cursors WHERE credential_hash = ? AND session_id = ?
      `).get(grantId, sessionId) as { last_sequence: number } | undefined
      const rids = (unread.all(grantId, sessionId, cursor?.last_sequence ?? 0, limit) as Array<{ rid: number }>)
        .map((row) => row.rid)
      if (rids.length === 0) return []
      const oldest = (createdAt.get(rids[0]) as { created_at: string }).created_at
      return [{ grantId, rids, oldest, taken: 0 }]
    }).sort((a, b) => a.oldest.localeCompare(b.oldest))
    let budget = limit
    while (budget > 0) {
      let took = false
      for (const queue of queues) {
        if (budget === 0) break
        if (queue.taken === queue.rids.length) continue
        queue.taken++
        budget--
        took = true
      }
      if (!took) break
    }
    const load = this.db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM session_collaboration_messages WHERE rowid = ?`)
    return queues
      .filter((queue) => queue.taken > 0)
      .map(({ grantId, rids, taken }) => ({
        grantId,
        rows: rids.slice(0, taken).map((rid) => load.get(rid) as CollaborationMessageRow),
      }))
  }

  /**
   * Mark messages read up to each grant's `lastSequence`. A cursor never
   * moves back, so acknowledgements may arrive in any order.
   */
  ackMailbox(sessionId: string, acks: readonly MailboxAck[]): void {
    this.transaction(() => {
      for (const { grantId, lastSequence } of acks) {
        this.db.prepare(`
          INSERT INTO session_collaboration_cursors (credential_hash, session_id, last_sequence)
          VALUES (?, ?, ?)
          ON CONFLICT(credential_hash, session_id) DO UPDATE SET last_sequence = MAX(last_sequence, excluded.last_sequence)
        `).run(grantId, sessionId, lastSequence)
        this.db.prepare(`
          UPDATE session_collaboration_messages SET delivered_at = COALESCE(delivered_at, ?)
          WHERE credential_hash = ? AND recipient_session_id = ? AND sequence <= ?
        `).run(nowIso(), grantId, sessionId, lastSequence)
      }
    })
    if (acks.length > 0) this.mailboxChanged(sessionId)
  }

  /**
   * Every message addressed to `sessionId` that its agent has not retrieved,
   * oldest first. A human view: it never moves a cursor.
   */
  unreadMessages(sessionId: string): CollaborationMessageRow[] {
    return this.db.prepare(`
      SELECT ${MESSAGE_COLUMNS.split(', ').map((column) => `m.${column}`).join(', ')}
      FROM session_collaboration_messages m
      LEFT JOIN session_collaboration_cursors c
        ON c.credential_hash = m.credential_hash AND c.session_id = m.recipient_session_id
      WHERE m.recipient_session_id = ? AND m.sequence > COALESCE(c.last_sequence, 0)
      ORDER BY m.created_at, m.rowid
    `).all(sessionId) as CollaborationMessageRow[]
  }
}
