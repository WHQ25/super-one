import type { BotRuntime } from '@superone/shared/bot'
import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  asBotHomeId,
  botHomeIdFor,
  type BotHomeArtifactRef,
  type BotHomeCancelInput,
  type BotHomeCancelResult,
  type BotHomeChangeEvent,
  type BotHomeEntry,
  type BotHomeEntrySourceRef,
  type BotHomeErrorCode,
  type BotHomeId,
  type BotHomeInteraction,
  type BotHomeMarkReadInput,
  type BotHomeOpenResult,
  type BotHomePrincipal,
  type BotHomeReadInput,
  type BotHomeReadPage,
  type BotHomeRef,
  type BotHomeReplyInput,
  type BotHomeReplyResult,
  type BotHomeRequest,
  type BotHomeSendInput,
  type BotHomeSendResult,
  type BotHomeSubscribeInput,
  type BotHomeSubscribeResult,
  type BotInvocationKind,
  type BotInvocationRecord,
  type BotTaskAlternative,
  type BotTaskEffect,
  type BotTaskRecord,
  type QualifiedSessionRef,
} from '@superone/shared/bot-home'
import {
  ensureBotHomeSchema,
  mapChangeRow,
  mapEntryRow,
  mapHomeRow,
  mapInteractionRow,
  mapInvocationRow,
  mapReadPositionRow,
  mapRequestRow,
  mapTaskRow,
  purgeBotHomeRows,
  type BotHomeRow,
} from '../db/db-bot-home'

export interface BotHomeHostContext {
  botId: string
  projectPath: string
  environmentId: string
  runtime?: BotRuntime
  paused?: boolean
  deleted?: boolean
  legacySessionId?: string | null
}

export interface BotHomeServiceDeps {
  db: () => Database.Database
  resolveBot: (botId: string) => BotHomeHostContext | null
  authorize?: (principal: BotHomePrincipal, botId: string, op: 'read' | 'write' | 'reply' | 'cancel') => boolean
  verifySessionControl?: (input: {
    principal: BotHomePrincipal
    interaction: BotHomeInteraction
    leaseId?: string
    generation?: number
  }) => Promise<() => void> | (() => void)
  onChange?: (event: BotHomeChangeEvent) => void
  onInteractionAnswered?: (interaction: BotHomeInteraction) => Promise<void> | void
  onLegacyMigrate?: (botId: string, service: BotHomeService) => boolean | void
  onRemoteCatchUp?: (botId: string) => void
  bootId?: string
  onCancelWork?: (input: {
    botId: string
    homeId: BotHomeId
    invocationIds: string[]
    runIds: string[]
    taskIds: string[]
    sessionRefs: QualifiedSessionRef[]
  }) => Promise<void> | void
  maxRetainedChanges?: number
}

export interface LegacyHomeMessageInput {
  environmentId: string
  sessionId: string
  messageId: string
  role: 'user' | 'assistant' | 'system'
  text: string
  createdAt: string
  isPredecessorExcerpt?: boolean
  artifacts?: BotHomeArtifactRef[]
}

export interface LegacyHomeMigrationInput {
  botId: string
  messages: LegacyHomeMessageInput[]
  pendingInteractions?: Array<{
    questionId: string
    sessionId: string
    prompt: string
    options?: string[]
    createdAt: string
  }>
  readPosition?: { principalId: string; lastPosition: number }
}

function homeError(code: BotHomeErrorCode, message: string): Error & { code: BotHomeErrorCode } {
  return Object.assign(new Error(message), { code })
}

function hashSendInput(input: BotHomeSendInput): string {
  const normalized = JSON.stringify({
    text: input.text,
    attachments: input.attachments ?? [],
    replyToEntryId: input.replyToEntryId ?? null,
    source: input.source ?? 'user',
    newContext: input.newContext === true,
  })
  return createHash('sha256').update(normalized).digest('hex')
}

export const LEGACY_HOME_MIGRATION_VERSION = 3

export class BotHomeService {
  private readonly listeners = new Set<(event: BotHomeChangeEvent) => void>()
  private readonly settlingInteractions = new Set<string>()
  readonly bootId: string

  constructor(private readonly deps: BotHomeServiceDeps) {
    this.bootId = deps.bootId ?? `boot_${randomUUID()}`
  }

  onChange(listener: (event: BotHomeChangeEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(event: BotHomeChangeEvent): void {
    this.deps.onChange?.(event)
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        continue
      }
    }
  }

  private db(): Database.Database {
    const database = this.deps.db()
    ensureBotHomeSchema(database)
    return database
  }

  private assertAuthorized(principal: BotHomePrincipal, botId: string, op: 'read' | 'write' | 'reply' | 'cancel'): void {
    if (!principal?.principalId?.trim()) {
      throw homeError('permission_denied', 'Authenticated caller principal is required.')
    }
    if (this.deps.authorize && !this.deps.authorize(principal, botId, op)) {
      throw homeError('permission_denied', `Principal ${principal.principalId} is not allowed to ${op} bot ${botId}.`)
    }
  }

  private resolveTarget(input: { botId?: string; homeId?: BotHomeId }): { bot: BotHomeHostContext; homeId: BotHomeId } {
    const db = this.db()
    let botId = input.botId?.trim() ?? ''
    if (!botId && input.homeId) {
      const row = db.prepare('SELECT bot_id FROM bot_homes WHERE home_id = ?').get(input.homeId) as { bot_id: string } | undefined
      if (row) botId = row.bot_id
      else if (input.homeId.startsWith('bot-home:')) botId = input.homeId.slice('bot-home:'.length)
    }
    if (!botId) throw homeError('invalid_argument', 'botId or homeId is required.')
    const bot = this.deps.resolveBot(botId)
    if (!bot) throw homeError('not_found', `Bot not found: ${botId}`)
    const homeId = input.homeId ?? botHomeIdFor(bot.botId)
    if (homeId !== botHomeIdFor(bot.botId)) {
      const existing = db.prepare('SELECT home_id FROM bot_homes WHERE bot_id = ?').get(bot.botId) as { home_id: string } | undefined
      if (!existing || existing.home_id !== homeId) {
        throw homeError('not_found', `Home ${homeId} does not belong to bot ${bot.botId}.`)
      }
    }
    return { bot, homeId }
  }

  ensureHomeRow(bot: BotHomeHostContext): BotHomeRow {
    const db = this.db()
    const existing = db.prepare('SELECT * FROM bot_homes WHERE bot_id = ?').get(bot.botId) as Record<string, unknown> | undefined
    if (existing) {
      const mapped = mapHomeRow(existing)
      if (mapped.environmentId !== bot.environmentId) {
        const now = new Date().toISOString()
        db.prepare('UPDATE bot_homes SET environment_id = ?, updated_at = ? WHERE home_id = ?')
          .run(bot.environmentId, now, mapped.homeId)
        return { ...mapped, environmentId: bot.environmentId, updatedAt: now }
      }
      return mapped
    }
    const now = new Date().toISOString()
    const homeId = botHomeIdFor(bot.botId)
    const status: BotHomeRow['status'] = bot.deleted ? 'deleted' : bot.paused ? 'paused' : 'active'
    db.prepare(`
      INSERT INTO bot_homes (home_id, bot_id, environment_id, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(homeId, bot.botId, bot.environmentId, status, now, now)
    return {
      homeId,
      botId: bot.botId,
      environmentId: bot.environmentId,
      status,
      activeRevision: null,
      lastWorkingRevision: null,
      createdAt: now,
      updatedAt: now,
    }
  }

  private homeRefOf(bot: BotHomeHostContext, homeId: BotHomeId): BotHomeRef {
    return {
      kind: 'bot_home',
      botId: bot.botId,
      homeId,
      environmentId: bot.environmentId,
      projectPath: bot.projectPath,
    }
  }

  private appendChange(
    db: Database.Database,
    homeId: BotHomeId,
    botId: string,
    kind: BotHomeChangeEvent['kind'],
    entityId: string,
    payload: Partial<BotHomeChangeEvent>,
    timestamp: string,
  ): BotHomeChangeEvent {
    const info = db.prepare(`
      INSERT INTO bot_home_changes (home_id, bot_id, kind, entity_id, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(homeId, botId, kind, entityId, JSON.stringify(payload), timestamp)
    const changeSeq = Number(info.lastInsertRowid)
    const maxRetained = this.deps.maxRetainedChanges
    if (maxRetained && maxRetained > 0) {
      db.prepare(`
        DELETE FROM bot_home_changes
        WHERE home_id = ? AND change_seq <= (
          SELECT change_seq FROM bot_home_changes
          WHERE home_id = ?
          ORDER BY change_seq DESC
          LIMIT 1 OFFSET ?
        )
      `).run(homeId, homeId, maxRetained)
    }
    return {
      changeSeq,
      homeId,
      botId,
      kind,
      ...(payload.entry ? { entry: { ...payload.entry, changeSeq } } : {}),
      ...(payload.task ? { task: payload.task } : {}),
      ...(payload.interaction ? { interaction: payload.interaction } : {}),
      ...(payload.readPosition ? { readPosition: payload.readPosition } : {}),
      timestamp,
    }
  }

  openHome(botId: string, principal: BotHomePrincipal): BotHomeOpenResult {
    this.assertAuthorized(principal, botId, 'read')
    const { bot } = this.resolveTarget({ botId })
    if (bot.deleted) throw homeError('not_found', `Bot ${botId} is deleted.`)
    const db = this.db()
    const row = this.ensureHomeRow(bot)
    if (this.deps.onLegacyMigrate) {
      const migratedRow = db.prepare('SELECT legacy_migrated FROM bot_homes WHERE home_id = ?').get(row.homeId) as { legacy_migrated?: number } | undefined
      if (Number(migratedRow?.legacy_migrated ?? 0) < LEGACY_HOME_MIGRATION_VERSION) {
        try {
          const ok = this.deps.onLegacyMigrate(bot.botId, this)
          if (ok !== false) {
            db.prepare('UPDATE bot_homes SET legacy_migrated = ? WHERE home_id = ?').run(LEGACY_HOME_MIGRATION_VERSION, row.homeId)
          }
        } catch (err) {
          console.warn('[bot-home] legacy migrate failed', err)
        }
      }
    }
    if (bot.environmentId !== 'local') {
      this.deps.onRemoteCatchUp?.(bot.botId)
    }
    const latestSeqRow = db.prepare('SELECT COALESCE(MAX(change_seq), 0) AS seq FROM bot_home_changes WHERE home_id = ?')
      .get(row.homeId) as { seq: number }
    const readRow = db.prepare('SELECT last_position FROM bot_home_read_positions WHERE home_id = ? AND principal_id = ?')
      .get(row.homeId, principal.principalId) as { last_position: number } | undefined
    const readPosition = readRow?.last_position ?? 0
    const unreadRow = db.prepare(`
      SELECT COUNT(*) AS count FROM bot_home_entries
      WHERE home_id = ? AND position > ? AND author_kind != 'user'
    `).get(row.homeId, readPosition) as { count: number }
    const previewRow = db.prepare(`
      SELECT text FROM bot_home_entries
      WHERE home_id = ? AND length(trim(text)) > 0
      ORDER BY position DESC LIMIT 1
    `).get(row.homeId) as { text: string } | undefined
    const pendingInteractions = (db.prepare(`
      SELECT * FROM bot_home_interactions WHERE home_id = ? AND state = 'pending' ORDER BY created_at ASC
    `).all(row.homeId) as Array<Record<string, unknown>>).map(mapInteractionRow)
    const activeTasks = (db.prepare(`
      SELECT * FROM bot_home_tasks WHERE home_id = ? AND status IN ('open', 'running', 'waiting') ORDER BY updated_at DESC
    `).all(row.homeId) as Array<Record<string, unknown>>).map(mapTaskRow)
    return {
      home: this.homeRefOf(bot, row.homeId),
      ...(bot.runtime ? { runtime: bot.runtime } : {}),
      activeRevision: row.activeRevision,
      lastWorkingRevision: row.lastWorkingRevision,
      latestChangeSeq: latestSeqRow.seq,
      unreadCount: unreadRow.count,
      readPosition,
      previewText: previewRow?.text ? previewRow.text.slice(0, 140) : null,
      pendingInteractions,
      activeTasks,
      legacySessionId: bot.legacySessionId ?? null,
    }
  }

  readHome(input: BotHomeReadInput, principal: BotHomePrincipal): BotHomeReadPage {
    const { bot } = this.resolveTarget(input)
    this.assertAuthorized(principal, bot.botId, 'read')
    const db = this.db()
    const row = this.ensureHomeRow(bot)
    const limit = Math.max(1, Math.min(200, input.limit ?? 50))
    const snapshotRow = db.prepare('SELECT COALESCE(MAX(change_seq), 0) AS seq FROM bot_home_changes WHERE home_id = ?')
      .get(row.homeId) as { seq: number }
    const rows = (input.beforePosition !== undefined
      ? db.prepare(`
          SELECT * FROM bot_home_entries
          WHERE home_id = ? AND position < ?
          ORDER BY position DESC LIMIT ?
        `).all(row.homeId, input.beforePosition, limit + 1)
      : db.prepare(`
          SELECT * FROM bot_home_entries
          WHERE home_id = ?
          ORDER BY position DESC LIMIT ?
        `).all(row.homeId, limit + 1)) as Array<Record<string, unknown>>
    const hasMore = rows.length > limit
    const pageRows = rows.slice(0, limit).reverse()
    const entries = pageRows.map(mapEntryRow)
    const nextBeforePosition = hasMore && entries.length > 0 ? entries[0]!.position : null
    const tasks = (db.prepare('SELECT * FROM bot_home_tasks WHERE home_id = ? ORDER BY updated_at DESC LIMIT 50')
      .all(row.homeId) as Array<Record<string, unknown>>).map(mapTaskRow)
    const pendingInteractions = (db.prepare(`
      SELECT * FROM bot_home_interactions WHERE home_id = ? AND state = 'pending' ORDER BY created_at ASC
    `).all(row.homeId) as Array<Record<string, unknown>>).map(mapInteractionRow)
    return {
      home: this.homeRefOf(bot, row.homeId),
      ...(bot.runtime ? { runtime: bot.runtime } : {}),
      entries,
      hasMore,
      nextBeforePosition,
      snapshotChangeSeq: snapshotRow.seq,
      tasks,
      pendingInteractions,
    }
  }

  subscribeHome(input: BotHomeSubscribeInput, principal: BotHomePrincipal): BotHomeSubscribeResult {
    const { bot } = this.resolveTarget(input)
    this.assertAuthorized(principal, bot.botId, 'read')
    const db = this.db()
    const row = this.ensureHomeRow(bot)
    const afterSeq = Math.max(0, Math.floor(input.afterChangeSeq))
    const limit = Math.max(1, Math.min(500, input.limit ?? 200))
    const bounds = db.prepare(`
      SELECT MIN(change_seq) AS minSeq, COALESCE(MAX(change_seq), 0) AS maxSeq
      FROM bot_home_changes
      WHERE home_id = ?
    `).get(row.homeId) as { minSeq: number | null; maxSeq: number }
    if (afterSeq > 0 && bounds.minSeq !== null && afterSeq < bounds.minSeq - 1) {
      return {
        homeId: row.homeId,
        events: [
          {
            changeSeq: bounds.maxSeq,
            homeId: row.homeId,
            botId: bot.botId,
            kind: 'resync_required',
            timestamp: new Date().toISOString(),
          },
        ],
        latestChangeSeq: bounds.maxSeq,
        resyncRequired: true,
      }
    }
    const rows = db.prepare(`
      SELECT * FROM bot_home_changes
      WHERE home_id = ? AND change_seq > ?
      ORDER BY change_seq ASC LIMIT ?
    `).all(row.homeId, afterSeq, limit) as Array<Record<string, unknown>>
    const events = rows.map(mapChangeRow)
    const lastReturnedSeq = events.at(-1)?.changeSeq ?? afterSeq
    return {
      homeId: row.homeId,
      events,
      latestChangeSeq: bounds.maxSeq,
      hasMore: events.length === limit && lastReturnedSeq < bounds.maxSeq,
      resyncRequired: false,
    }
  }

  sendHome(input: BotHomeSendInput, principal: BotHomePrincipal): BotHomeSendResult {
    const { bot } = this.resolveTarget(input)
    this.assertAuthorized(principal, bot.botId, 'write')
    if (bot.deleted) throw homeError('not_found', `Bot ${bot.botId} is deleted.`)
    if (bot.paused) throw homeError('failed_precondition', `Bot ${bot.botId} is paused.`)
    const clientMessageId = input.clientMessageId?.trim()
    if (!clientMessageId) throw homeError('invalid_argument', 'clientMessageId is required.')
    const text = typeof input.text === 'string' ? input.text : ''
    if (!text.trim() && !(input.attachments?.length)) {
      throw homeError('invalid_argument', 'Message text or attachments are required.')
    }
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    const inputHash = hashSendInput(input)
    const eventsToEmit: BotHomeChangeEvent[] = []
    const result = db.transaction((): BotHomeSendResult => {
      const existingReqRow = db.prepare(`
        SELECT * FROM bot_home_requests
        WHERE home_id = ? AND principal_id = ? AND client_message_id = ?
      `).get(homeRow.homeId, principal.principalId, clientMessageId) as Record<string, unknown> | undefined
      if (existingReqRow) {
        const existingReq = mapRequestRow(existingReqRow)
        if (existingReq.inputHash !== inputHash) {
          throw homeError('conflict', `clientMessageId ${clientMessageId} already used with different input.`)
        }
        const entryRow = db.prepare('SELECT * FROM bot_home_entries WHERE request_id = ? AND author_kind = ?')
          .get(existingReq.requestId, 'user') as Record<string, unknown>
        const taskRow = db.prepare('SELECT * FROM bot_home_tasks WHERE task_id = ?')
          .get(existingReq.taskId) as Record<string, unknown>
        const invRow = db.prepare('SELECT * FROM bot_home_invocations WHERE invocation_id = ?')
          .get(existingReq.invocationId) as Record<string, unknown>
        return {
          accepted: true,
          deduplicated: true,
          request: existingReq,
          entry: mapEntryRow(entryRow),
          task: mapTaskRow(taskRow),
          invocation: mapInvocationRow(invRow),
        }
      }

      const now = new Date().toISOString()
      const requestId = `req_${randomUUID()}`
      const entryId = `entry_${randomUUID()}`
      const taskId = `task_${randomUUID()}`
      const invocationId = `inv_${randomUUID()}`
      const maxPosRow = db.prepare('SELECT COALESCE(MAX(position), 0) AS pos FROM bot_home_entries WHERE home_id = ?')
        .get(homeRow.homeId) as { pos: number }
      const position = maxPosRow.pos + 1

      const taskState: Omit<BotTaskRecord, 'taskId' | 'homeId' | 'botId' | 'originRequestId' | 'goal' | 'status' | 'createdAt' | 'updatedAt'> = {
        messageEntryIds: [entryId],
        constraints: [],
        alternatives: [],
        decisions: [],
        effects: [],
        dependencies: [],
        openQuestions: [],
        artifactRefs: [],
        sessionRefs: [],
      }
      const task: BotTaskRecord = {
        taskId,
        homeId: homeRow.homeId,
        botId: bot.botId,
        originRequestId: requestId,
        goal: text.trim().slice(0, 240) || 'Attachment request',
        status: 'open',
        ...taskState,
        createdAt: now,
        updatedAt: now,
      }
      const entry: BotHomeEntry = {
        entryId,
        homeId: homeRow.homeId,
        botId: bot.botId,
        position,
        revision: 1,
        changeSeq: 0,
        authorKind: 'user',
        authorId: principal.principalId,
        requestId,
        ...(input.replyToEntryId ? { replyToEntryId: input.replyToEntryId } : {}),
        taskId,
        invocationId,
        status: 'completed',
        text,
        createdAt: now,
        updatedAt: now,
      }
      const invocation: BotInvocationRecord = {
        invocationId,
        homeId: homeRow.homeId,
        botId: bot.botId,
        taskId,
        kind: 'router',
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      }
      const request: BotHomeRequest = {
        requestId,
        homeId: homeRow.homeId,
        botId: bot.botId,
        principalId: principal.principalId,
        clientMessageId,
        inputHash,
        text,
        ...(input.attachments?.length ? { attachments: input.attachments } : {}),
        ...(input.replyToEntryId ? { replyToEntryId: input.replyToEntryId } : {}),
        source: input.source ?? 'user',
        ...(input.newContext ? { newContext: true } : {}),
        invocationId,
        taskId,
        state: 'accepted',
        createdAt: now,
        updatedAt: now,
      }

      db.prepare(`
        INSERT INTO bot_home_requests (
          request_id, home_id, bot_id, principal_id, client_message_id, input_hash,
          text, attachments_json, reply_to_entry_id, source, new_context, invocation_id, task_id, state, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        requestId,
        homeRow.homeId,
        bot.botId,
        principal.principalId,
        clientMessageId,
        inputHash,
        text,
        input.attachments?.length ? JSON.stringify(input.attachments) : null,
        input.replyToEntryId ?? null,
        input.source ?? 'user',
        input.newContext ? 1 : 0,
        invocationId,
        taskId,
        'accepted',
        now,
        now,
      )
      db.prepare(`
        INSERT INTO bot_home_tasks (task_id, home_id, bot_id, origin_request_id, goal, status, state_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(taskId, homeRow.homeId, bot.botId, requestId, task.goal, task.status, JSON.stringify(taskState), now, now)
      db.prepare(`
        INSERT INTO bot_home_invocations (
          invocation_id, home_id, bot_id, task_id, kind, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(invocationId, homeRow.homeId, bot.botId, taskId, 'router', 'pending', now, now)
      db.prepare(`
        INSERT INTO bot_home_entries (
          entry_id, home_id, bot_id, position, revision, change_seq, author_kind, author_id,
          request_id, reply_to_entry_id, task_id, invocation_id, status, text, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        entryId,
        homeRow.homeId,
        bot.botId,
        position,
        1,
        0,
        'user',
        principal.principalId,
        requestId,
        input.replyToEntryId ?? null,
        taskId,
        invocationId,
        'completed',
        text,
        now,
        now,
      )

      const entryChange = this.appendChange(db, homeRow.homeId, bot.botId, 'entry_upsert', entryId, { entry }, now)
      db.prepare('UPDATE bot_home_entries SET change_seq = ? WHERE entry_id = ?').run(entryChange.changeSeq, entryId)
      entry.changeSeq = entryChange.changeSeq
      eventsToEmit.push(entryChange)

      const taskChange = this.appendChange(db, homeRow.homeId, bot.botId, 'task_upsert', taskId, { task }, now)
      eventsToEmit.push(taskChange)

      return {
        accepted: true,
        deduplicated: false,
        request,
        entry,
        task,
        invocation,
      }
    })()

    for (const event of eventsToEmit) this.emit(event)
    return result
  }

  getRequest(requestId: string): BotHomeRequest | null {
    const row = this.db().prepare('SELECT * FROM bot_home_requests WHERE request_id = ?').get(requestId) as Record<string, unknown> | undefined
    return row ? mapRequestRow(row) : null
  }

  getUserEntryForRequest(requestId: string): BotHomeEntry | null {
    const row = this.db().prepare('SELECT * FROM bot_home_entries WHERE request_id = ? AND author_kind = ?').get(requestId, 'user') as Record<string, unknown> | undefined
    return row ? mapEntryRow(row) : null
  }

  claimPendingDispatch(invocationId: string, programRevision?: string): BotInvocationRecord | null {
    const db = this.db()
    const now = new Date().toISOString()
    return db.transaction(() => {
      const updated = db.prepare(`
        UPDATE bot_home_invocations
        SET status = 'running',
            dispatch_phase = 'claimed',
            boot_id = ?,
            program_revision = COALESCE(?, program_revision),
            updated_at = ?
        WHERE invocation_id = ? AND status = 'pending'
      `).run(this.bootId, programRevision ?? null, now, invocationId)
      if (updated.changes !== 1) return null
      db.prepare(`
        UPDATE bot_home_requests
        SET state = 'dispatched', updated_at = ?
        WHERE invocation_id = ? AND state = 'accepted'
      `).run(now, invocationId)
      const row = db.prepare('SELECT * FROM bot_home_invocations WHERE invocation_id = ?').get(invocationId) as Record<string, unknown>
      const inv = mapInvocationRow(row)
      db.prepare(`UPDATE bot_home_tasks SET status = 'running', updated_at = ? WHERE task_id = ? AND status = 'open'`)
        .run(now, inv.taskId)
      return inv
    })()
  }

  attachInvocationRunId(invocationId: string, runId: string): void {
    const now = new Date().toISOString()
    this.db().prepare('UPDATE bot_home_invocations SET run_id = ?, updated_at = ? WHERE invocation_id = ?')
      .run(runId, now, invocationId)
  }

  markInvocationHandoffAccepted(invocationId: string, sessionRef?: QualifiedSessionRef): void {
    const now = new Date().toISOString()
    this.db().prepare(`
      UPDATE bot_home_invocations
      SET dispatch_phase = 'handoff_accepted',
          session_env_id = COALESCE(?, session_env_id),
          session_id = COALESCE(?, session_id),
          updated_at = ?
      WHERE invocation_id = ? AND status = 'running'
    `).run(sessionRef?.environmentId ?? null, sessionRef?.sessionId ?? null, now, invocationId)
  }

  markInvocationEffectUncertain(invocationId: string): void {
    const now = new Date().toISOString()
    this.db().prepare(`
      UPDATE bot_home_invocations
      SET dispatch_phase = 'effect_uncertain', updated_at = ?
      WHERE invocation_id = ? AND status = 'running'
    `).run(now, invocationId)
  }

  reconcilePendingDispatches(botId?: string): Array<{ request: BotHomeRequest; invocation: BotInvocationRecord; task: BotTaskRecord }> {
    const db = this.db()
    const now = new Date().toISOString()
    db.transaction(() => {
      if (botId) {
        db.prepare(`
          UPDATE bot_home_invocations
          SET status = 'pending', dispatch_phase = 'pending', boot_id = NULL, updated_at = ?
          WHERE bot_id = ? AND status = 'running' AND dispatch_phase = 'claimed' AND (boot_id IS NULL OR boot_id != ?)
        `).run(now, botId, this.bootId)
        db.prepare(`
          UPDATE bot_home_requests
          SET state = 'accepted', updated_at = ?
          WHERE bot_id = ? AND state = 'dispatched' AND invocation_id IN (
            SELECT invocation_id FROM bot_home_invocations WHERE bot_id = ? AND status = 'pending'
          )
        `).run(now, botId, botId)
      } else {
        db.prepare(`
          UPDATE bot_home_invocations
          SET status = 'pending', dispatch_phase = 'pending', boot_id = NULL, updated_at = ?
          WHERE status = 'running' AND dispatch_phase = 'claimed' AND (boot_id IS NULL OR boot_id != ?)
        `).run(now, this.bootId)
        db.prepare(`
          UPDATE bot_home_requests
          SET state = 'accepted', updated_at = ?
          WHERE state = 'dispatched' AND invocation_id IN (
            SELECT invocation_id FROM bot_home_invocations WHERE status = 'pending'
          )
        `).run(now)
      }
    })()

    const rows = (botId
      ? db.prepare(`
          SELECT * FROM bot_home_invocations
          WHERE bot_id = ? AND status = 'pending'
          ORDER BY created_at ASC
        `).all(botId)
      : db.prepare(`
          SELECT * FROM bot_home_invocations
          WHERE status = 'pending'
          ORDER BY created_at ASC
        `).all()) as Array<Record<string, unknown>>
    const pending: Array<{ request: BotHomeRequest; invocation: BotInvocationRecord; task: BotTaskRecord }> = []
    for (const row of rows) {
      const invocation = mapInvocationRow(row)
      const reqRow = db.prepare('SELECT * FROM bot_home_requests WHERE invocation_id = ?').get(invocation.invocationId) as Record<string, unknown> | undefined
      const taskRow = db.prepare('SELECT * FROM bot_home_tasks WHERE task_id = ?').get(invocation.taskId) as Record<string, unknown> | undefined
      if (reqRow && taskRow) {
        pending.push({
          request: mapRequestRow(reqRow),
          invocation,
          task: mapTaskRow(taskRow),
        })
      }
    }
    return pending
  }

  listUncertainDispatches(botId?: string): Array<{ request: BotHomeRequest; invocation: BotInvocationRecord }> {
    const db = this.db()
    const rows = (botId
      ? db.prepare(`
          SELECT * FROM bot_home_invocations
          WHERE bot_id = ? AND status = 'running'
            AND (dispatch_phase = 'effect_uncertain' OR (dispatch_phase = 'handoff_accepted' AND (boot_id IS NULL OR boot_id != ?)))
          ORDER BY created_at ASC
        `).all(botId, this.bootId)
      : db.prepare(`
          SELECT * FROM bot_home_invocations
          WHERE status = 'running'
            AND (dispatch_phase = 'effect_uncertain' OR (dispatch_phase = 'handoff_accepted' AND (boot_id IS NULL OR boot_id != ?)))
          ORDER BY created_at ASC
        `).all(this.bootId)) as Array<Record<string, unknown>>
    const out: Array<{ request: BotHomeRequest; invocation: BotInvocationRecord }> = []
    for (const row of rows) {
      const invocation = mapInvocationRow(row)
      const reqRow = db.prepare('SELECT * FROM bot_home_requests WHERE invocation_id = ?').get(invocation.invocationId) as Record<string, unknown> | undefined
      if (reqRow) out.push({ request: mapRequestRow(reqRow), invocation })
    }
    return out
  }

  createChildInvocation(input: {
    botId: string
    homeId: BotHomeId
    taskId: string
    parentInvocationId?: string
    kind: BotInvocationKind
    runId?: string
    sessionRef?: QualifiedSessionRef
    programRevision?: string
  }): BotInvocationRecord {
    const db = this.db()
    const now = new Date().toISOString()
    const invocationId = `inv_${randomUUID()}`
    db.prepare(`
      INSERT INTO bot_home_invocations (
        invocation_id, home_id, bot_id, task_id, parent_invocation_id, kind,
        run_id, session_env_id, session_id, program_revision, status, payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)
    `).run(
      invocationId,
      input.homeId,
      input.botId,
      input.taskId,
      input.parentInvocationId ?? null,
      input.kind,
      input.runId ?? null,
      input.sessionRef?.environmentId ?? null,
      input.sessionRef?.sessionId ?? null,
      input.programRevision ?? null,
      input.sessionRef?.projectPath ? JSON.stringify({ projectPath: input.sessionRef.projectPath }) : null,
      now,
      now,
    )
    return {
      invocationId,
      homeId: input.homeId,
      botId: input.botId,
      taskId: input.taskId,
      ...(input.parentInvocationId ? { parentInvocationId: input.parentInvocationId } : {}),
      kind: input.kind,
      ...(input.runId ? { runId: input.runId } : {}),
      ...(input.sessionRef ? { sessionRef: input.sessionRef } : {}),
      ...(input.programRevision ? { programRevision: input.programRevision } : {}),
      status: 'running',
      createdAt: now,
      updatedAt: now,
    }
  }

  markPendingRemoteStop(invocationId: string, pending: boolean): void {
    const db = this.db()
    db.prepare('UPDATE bot_home_invocations SET pending_remote_stop = ?, updated_at = ? WHERE invocation_id = ?')
      .run(pending ? 1 : 0, new Date().toISOString(), invocationId)
  }

  listPendingRemoteStops(botId?: string): Array<{ botId: string; invocationId: string; runId?: string }> {
    const db = this.db()
    const rows = (botId
      ? db.prepare('SELECT bot_id, invocation_id, run_id FROM bot_home_invocations WHERE bot_id = ? AND pending_remote_stop = 1')
          .all(botId)
      : db.prepare('SELECT bot_id, invocation_id, run_id FROM bot_home_invocations WHERE pending_remote_stop = 1')
          .all()) as Array<{ bot_id: string; invocation_id: string; run_id: string | null }>
    return rows.map((r) => ({
      botId: r.bot_id,
      invocationId: r.invocation_id,
      ...(r.run_id ? { runId: r.run_id } : {}),
    }))
  }

  getInvocationStatus(invocationId: string): string | null {
    const db = this.db()
    const row = db.prepare('SELECT status FROM bot_home_invocations WHERE invocation_id = ?').get(invocationId) as { status?: string } | undefined
    return row?.status ?? null
  }

  completeInvocation(invocationId: string, status: 'completed' | 'failed' | 'cancelled', detail?: { result?: unknown; error?: string; sessionRef?: QualifiedSessionRef }): boolean {
    const db = this.db()
    const now = new Date().toISOString()
    let taskChange: BotHomeChangeEvent | null = null
    let transitioned = false
    db.transaction(() => {
      const existingRow = db.prepare('SELECT * FROM bot_home_invocations WHERE invocation_id = ?').get(invocationId) as Record<string, unknown> | undefined
      if (!existingRow) return
      const existing = mapInvocationRow(existingRow)
      if (existing.status === 'completed' || existing.status === 'failed' || existing.status === 'cancelled') return
      transitioned = true
      const payload = {
        ...(detail?.sessionRef?.projectPath ? { projectPath: detail.sessionRef.projectPath } : {}),
        ...(detail?.result !== undefined ? { result: detail.result } : {}),
        ...(detail?.error ? { error: detail.error } : {}),
      }
      db.prepare(`
        UPDATE bot_home_invocations
        SET status = ?,
            dispatch_phase = 'settled',
            session_env_id = COALESCE(?, session_env_id),
            session_id = COALESCE(?, session_id),
            payload_json = ?,
            updated_at = ?
        WHERE invocation_id = ?
      `).run(
        status,
        detail?.sessionRef?.environmentId ?? null,
        detail?.sessionRef?.sessionId ?? null,
        Object.keys(payload).length ? JSON.stringify(payload) : null,
        now,
        invocationId,
      )
      db.prepare(`
        UPDATE bot_home_requests
        SET state = ?, error = COALESCE(?, error), updated_at = ?
        WHERE invocation_id = ? AND state IN ('accepted', 'dispatched')
      `).run(status, detail?.error ?? null, now, invocationId)
      if (existing.kind === 'router') {
        const nextTaskStatus = status === 'completed' ? 'completed' : status === 'cancelled' ? 'cancelled' : 'failed'
        const updated = db.prepare(`
          UPDATE bot_home_tasks SET status = ?, updated_at = ?
          WHERE task_id = ? AND status IN ('open', 'running', 'waiting')
        `).run(nextTaskStatus, now, existing.taskId)
        if (updated.changes === 1) {
          const taskRow = db.prepare('SELECT * FROM bot_home_tasks WHERE task_id = ?').get(existing.taskId) as Record<string, unknown> | undefined
          if (taskRow) {
            taskChange = this.appendChange(db, existing.homeId, existing.botId, 'task_upsert', existing.taskId, { task: mapTaskRow(taskRow) }, now)
          }
        }
      }
    })()
    if (taskChange) this.emit(taskChange)
    return transitioned
  }

  beginReply(input: {
    botId: string
    homeId?: BotHomeId
    requestId?: string | null
    replyToEntryId?: string
    taskId?: string
    invocationId?: string
    authorKind?: 'bot' | 'system'
    authorId?: string
    initialText?: string
    progress?: string
  }): { entry: BotHomeEntry; writerToken: string } {
    const { bot } = this.resolveTarget({ botId: input.botId, homeId: input.homeId })
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    const now = new Date().toISOString()
    const entryId = `entry_${randomUUID()}`
    const writerToken = `writer_${randomUUID()}`
    let change!: BotHomeChangeEvent
    const entry = db.transaction((): BotHomeEntry => {
      const maxPosRow = db.prepare('SELECT COALESCE(MAX(position), 0) AS pos FROM bot_home_entries WHERE home_id = ?')
        .get(homeRow.homeId) as { pos: number }
      const position = maxPosRow.pos + 1
      const payload = input.progress ? { progress: input.progress } : undefined
      const created: BotHomeEntry = {
        entryId,
        homeId: homeRow.homeId,
        botId: bot.botId,
        position,
        revision: 1,
        changeSeq: 0,
        authorKind: input.authorKind ?? 'bot',
        authorId: input.authorId ?? bot.botId,
        requestId: input.requestId ?? null,
        ...(input.replyToEntryId ? { replyToEntryId: input.replyToEntryId } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.invocationId ? { invocationId: input.invocationId } : {}),
        writerToken,
        status: 'streaming',
        text: input.initialText ?? '',
        ...(input.progress ? { progress: input.progress } : {}),
        createdAt: now,
        updatedAt: now,
      }
      db.prepare(`
        INSERT INTO bot_home_entries (
          entry_id, home_id, bot_id, position, revision, change_seq, author_kind, author_id,
          request_id, reply_to_entry_id, task_id, invocation_id, writer_token, status, text, payload_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        entryId,
        homeRow.homeId,
        bot.botId,
        position,
        1,
        0,
        created.authorKind,
        created.authorId,
        created.requestId,
        created.replyToEntryId ?? null,
        created.taskId ?? null,
        created.invocationId ?? null,
        writerToken,
        'streaming',
        created.text,
        payload ? JSON.stringify(payload) : null,
        now,
        now,
      )
      if (input.invocationId) {
        db.prepare('UPDATE bot_home_invocations SET writer_token = ?, updated_at = ? WHERE invocation_id = ?')
          .run(writerToken, now, input.invocationId)
      }
      change = this.appendChange(db, homeRow.homeId, bot.botId, 'entry_upsert', entryId, { entry: created }, now)
      db.prepare('UPDATE bot_home_entries SET change_seq = ? WHERE entry_id = ?').run(change.changeSeq, entryId)
      created.changeSeq = change.changeSeq
      return created
    })()
    this.emit(change)
    return { entry, writerToken }
  }

  updateReply(input: {
    entryId: string
    writerToken: string
    text?: string
    appendDelta?: string
    progress?: string | null
    widgets?: BotHomeEntry['widgets']
    artifacts?: BotHomeArtifactRef[]
  }): BotHomeEntry | null {
    const db = this.db()
    const now = new Date().toISOString()
    let change: BotHomeChangeEvent | null = null
    const updated = db.transaction((): BotHomeEntry | null => {
      const row = db.prepare('SELECT * FROM bot_home_entries WHERE entry_id = ?').get(input.entryId) as Record<string, unknown> | undefined
      if (!row) return null
      const current = mapEntryRow(row)
      if (current.status !== 'streaming' || current.writerToken !== input.writerToken) return null
      const nextText = input.text !== undefined
        ? input.text
        : input.appendDelta !== undefined
          ? `${current.text}${input.appendDelta}`
          : current.text
      const nextProgress = input.progress === null ? undefined : (input.progress ?? current.progress)
      const nextWidgets = input.widgets ?? current.widgets
      const nextArtifacts = input.artifacts ?? current.artifacts
      const nextRevision = current.revision + 1
      const payload: Record<string, unknown> = {}
      if (nextProgress) payload.progress = nextProgress
      if (nextWidgets?.length) payload.widgets = nextWidgets
      if (nextArtifacts?.length) payload.artifacts = nextArtifacts
      const next: BotHomeEntry = {
        ...current,
        revision: nextRevision,
        text: nextText,
        ...(nextProgress ? { progress: nextProgress } : {}),
        ...(nextWidgets?.length ? { widgets: nextWidgets } : {}),
        ...(nextArtifacts?.length ? { artifacts: nextArtifacts } : {}),
        updatedAt: now,
      }
      if (!nextProgress) delete next.progress
      const res = db.prepare(`
        UPDATE bot_home_entries
        SET revision = ?, text = ?, payload_json = ?, updated_at = ?
        WHERE entry_id = ? AND writer_token = ? AND status = 'streaming'
      `).run(
        nextRevision,
        nextText,
        Object.keys(payload).length ? JSON.stringify(payload) : null,
        now,
        input.entryId,
        input.writerToken,
      )
      if (res.changes !== 1) return null
      change = this.appendChange(db, current.homeId, current.botId, 'entry_upsert', current.entryId, { entry: next }, now)
      db.prepare('UPDATE bot_home_entries SET change_seq = ? WHERE entry_id = ?').run(change.changeSeq, current.entryId)
      next.changeSeq = change.changeSeq
      return next
    })()
    if (change) this.emit(change)
    return updated
  }

  finishReply(input: {
    entryId: string
    writerToken: string
    status: 'completed' | 'failed' | 'cancelled'
    text?: string
    widgets?: BotHomeEntry['widgets']
    artifacts?: BotHomeArtifactRef[]
  }): BotHomeEntry | null {
    const db = this.db()
    const now = new Date().toISOString()
    let change: BotHomeChangeEvent | null = null
    const finished = db.transaction((): BotHomeEntry | null => {
      const row = db.prepare('SELECT * FROM bot_home_entries WHERE entry_id = ?').get(input.entryId) as Record<string, unknown> | undefined
      if (!row) return null
      const current = mapEntryRow(row)
      if (current.status !== 'streaming' || current.writerToken !== input.writerToken) return null
      const nextText = input.text !== undefined ? input.text : current.text
      const nextWidgets = input.widgets ?? current.widgets
      const nextArtifacts = input.artifacts ?? current.artifacts
      const nextRevision = current.revision + 1
      const payload: Record<string, unknown> = {}
      if (nextWidgets?.length) payload.widgets = nextWidgets
      if (nextArtifacts?.length) payload.artifacts = nextArtifacts
      const next: BotHomeEntry = {
        ...current,
        revision: nextRevision,
        status: input.status,
        text: nextText,
        ...(nextWidgets?.length ? { widgets: nextWidgets } : {}),
        ...(nextArtifacts?.length ? { artifacts: nextArtifacts } : {}),
        updatedAt: now,
      }
      delete next.progress
      delete next.writerToken
      const res = db.prepare(`
        UPDATE bot_home_entries
        SET revision = ?, status = ?, text = ?, payload_json = ?, writer_token = NULL, updated_at = ?
        WHERE entry_id = ? AND writer_token = ? AND status = 'streaming'
      `).run(
        nextRevision,
        input.status,
        nextText,
        Object.keys(payload).length ? JSON.stringify(payload) : null,
        now,
        input.entryId,
        input.writerToken,
      )
      if (res.changes !== 1) return null
      change = this.appendChange(db, current.homeId, current.botId, 'entry_upsert', current.entryId, { entry: next }, now)
      db.prepare('UPDATE bot_home_entries SET change_seq = ? WHERE entry_id = ?').run(change.changeSeq, current.entryId)
      next.changeSeq = change.changeSeq
      return next
    })()
    if (change) this.emit(change)
    return finished
  }

  reassignReplyWriter(entryId: string): string | null {
    const db = this.db()
    const now = new Date().toISOString()
    const nextToken = `writer_${randomUUID()}`
    const res = db.prepare(`
      UPDATE bot_home_entries
      SET writer_token = ?, revision = revision + 1, updated_at = ?
      WHERE entry_id = ? AND status = 'streaming'
    `).run(nextToken, now, entryId)
    return res.changes === 1 ? nextToken : null
  }

  updateTask(
    taskId: string,
    mutate: (task: BotTaskRecord) => Partial<Pick<BotTaskRecord, 'goal' | 'status' | 'constraints' | 'alternatives' | 'decisions' | 'effects' | 'dependencies' | 'openQuestions' | 'artifactRefs' | 'sessionRefs' | 'speakerSessionRef' | 'messageEntryIds'>>,
  ): BotTaskRecord | null {
    const db = this.db()
    const now = new Date().toISOString()
    let change: BotHomeChangeEvent | null = null
    const updated = db.transaction((): BotTaskRecord | null => {
      const row = db.prepare('SELECT * FROM bot_home_tasks WHERE task_id = ?').get(taskId) as Record<string, unknown> | undefined
      if (!row) return null
      const current = mapTaskRow(row)
      const patch = mutate(current)
      const next: BotTaskRecord = {
        ...current,
        ...patch,
        updatedAt: now,
      }
      const state = {
        messageEntryIds: next.messageEntryIds,
        constraints: next.constraints,
        alternatives: next.alternatives,
        decisions: next.decisions,
        effects: next.effects,
        dependencies: next.dependencies,
        openQuestions: next.openQuestions,
        artifactRefs: next.artifactRefs,
        sessionRefs: next.sessionRefs,
        ...(next.speakerSessionRef ? { speakerSessionRef: next.speakerSessionRef } : {}),
      }
      db.prepare('UPDATE bot_home_tasks SET goal = ?, status = ?, state_json = ?, updated_at = ? WHERE task_id = ?')
        .run(next.goal, next.status, JSON.stringify(state), now, taskId)
      change = this.appendChange(db, next.homeId, next.botId, 'task_upsert', taskId, { task: next }, now)
      return next
    })()
    if (change) this.emit(change)
    return updated
  }

  recordTaskAlternative(taskId: string, alternative: BotTaskAlternative): BotTaskRecord | null {
    return this.updateTask(taskId, (task) => ({
      alternatives: [...task.alternatives.filter((item) => item.id !== alternative.id), alternative],
    }))
  }

  recordTaskEffect(taskId: string, effect: BotTaskEffect): BotTaskRecord | null {
    return this.updateTask(taskId, (task) => ({
      effects: [...task.effects.filter((item) => item.effectId !== effect.effectId), effect],
    }))
  }

  linkTaskSession(taskId: string, sessionRef: QualifiedSessionRef, asSpeaker = false): BotTaskRecord | null {
    return this.updateTask(taskId, (task) => {
      const exists = task.sessionRefs.some(
        (ref) => ref.environmentId === sessionRef.environmentId && ref.sessionId === sessionRef.sessionId,
      )
      return {
        sessionRefs: exists ? task.sessionRefs : [...task.sessionRefs, sessionRef],
        ...(asSpeaker ? { speakerSessionRef: sessionRef } : {}),
      }
    })
  }

  raiseInteraction(input: {
    botId: string
    homeId?: BotHomeId
    questionId?: string
    taskId?: string
    ownerKind: BotHomeInteraction['ownerKind']
    ownerId: string
    ownerRevision: number
    replyTarget: string
    interactionKind?: BotHomeInteraction['interactionKind']
    toolName?: string
    prompt: string
    options?: string[]
    questions?: BotHomeInteraction['questions']
  }): BotHomeInteraction {
    const { bot } = this.resolveTarget({ botId: input.botId, homeId: input.homeId })
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    const now = new Date().toISOString()
    const questionId = input.questionId ?? `q_${randomUUID()}`
    const metaPayload = {
      ...(input.interactionKind ? { interactionKind: input.interactionKind } : {}),
      ...(input.toolName ? { toolName: input.toolName } : {}),
      ...(input.questions?.length ? { questions: input.questions } : {}),
    }
    let change!: BotHomeChangeEvent
    const interaction = db.transaction((): BotHomeInteraction => {
      const record: BotHomeInteraction = {
        questionId,
        homeId: homeRow.homeId,
        botId: bot.botId,
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ownerKind: input.ownerKind,
        ownerId: input.ownerId,
        ownerRevision: input.ownerRevision,
        replyTarget: input.replyTarget,
        ...(input.interactionKind ? { interactionKind: input.interactionKind } : {}),
        ...(input.toolName ? { toolName: input.toolName } : {}),
        prompt: input.prompt,
        ...(input.options?.length ? { options: input.options } : {}),
        ...(input.questions?.length ? { questions: input.questions } : {}),
        state: 'pending',
        createdAt: now,
      }
      db.prepare(`
        INSERT OR REPLACE INTO bot_home_interactions (
          question_id, home_id, bot_id, task_id, owner_kind, owner_id, owner_revision,
          reply_target, prompt, options_json, payload_json, state, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `).run(
        questionId,
        homeRow.homeId,
        bot.botId,
        input.taskId ?? null,
        input.ownerKind,
        input.ownerId,
        input.ownerRevision,
        input.replyTarget,
        input.prompt,
        input.options?.length ? JSON.stringify(input.options) : null,
        Object.keys(metaPayload).length ? JSON.stringify(metaPayload) : null,
        now,
      )
      if (input.taskId) {
        db.prepare(`UPDATE bot_home_tasks SET status = 'waiting', updated_at = ? WHERE task_id = ? AND status IN ('open', 'running')`)
          .run(now, input.taskId)
      }
      change = this.appendChange(db, homeRow.homeId, bot.botId, 'interaction_upsert', questionId, { interaction: record }, now)
      return record
    })()
    this.emit(change)
    return interaction
  }

  async replyInteraction(input: BotHomeReplyInput, principal: BotHomePrincipal): Promise<BotHomeReplyResult> {
    const { bot } = this.resolveTarget(input)
    this.assertAuthorized(principal, bot.botId, 'reply')
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    const existingRow = db.prepare(`
      SELECT * FROM bot_home_interactions WHERE question_id = ? AND home_id = ?
    `).get(input.questionId, homeRow.homeId) as Record<string, unknown> | undefined
    if (!existingRow) {
      throw homeError('not_found', `Interaction not found: ${input.questionId}`)
    }
    const existing = mapInteractionRow(existingRow)
    if (existing.state !== 'pending') {
      throw homeError('already_settled', `Interaction ${input.questionId} is already ${existing.state}.`)
    }
    if (input.expectedRevision !== undefined && input.expectedRevision !== existing.ownerRevision) {
      throw homeError('revision_mismatch', `Expected revision ${input.expectedRevision} does not match ${existing.ownerRevision}.`)
    }

    let recheckControl: (() => void) | undefined
    if (existing.ownerKind === 'session' && this.deps.verifySessionControl) {
      recheckControl = await this.deps.verifySessionControl({
        principal,
        interaction: existing,
        leaseId: input.leaseId,
        generation: input.generation,
      })
    }

    if (this.settlingInteractions.has(existing.questionId)) {
      throw homeError('already_settled', `Interaction ${input.questionId} is already being settled.`)
    }
    this.settlingInteractions.add(existing.questionId)
    try {

      const now = new Date().toISOString()
      const candidate: BotHomeInteraction = {
        ...existing,
        state: 'answered',
        answeredBy: principal.principalId,
        answer: input.answer,
        settledAt: now,
      }

      if (this.deps.onInteractionAnswered) {
        recheckControl?.()
        try {
          await this.deps.onInteractionAnswered(candidate)
        } catch (err) {
          const code = (err as { code?: string })?.code
          if (code === 'stale_interaction') {
            let staleChange: BotHomeChangeEvent | null = null
            db.transaction(() => {
              const expiredAt = new Date().toISOString()
              const upd = db.prepare(`
                UPDATE bot_home_interactions
                SET state = 'expired', settled_at = ?
                WHERE question_id = ? AND home_id = ? AND state = 'pending'
              `).run(expiredAt, existing.questionId, homeRow.homeId)
              if (upd.changes === 1) {
                const expired: BotHomeInteraction = { ...existing, state: 'expired', settledAt: expiredAt }
                staleChange = this.appendChange(db, homeRow.homeId, bot.botId, 'interaction_upsert', expired.questionId, { interaction: expired }, expiredAt)
              }
            })()
            if (staleChange) this.emit(staleChange)
          }
          throw err
        }
      }

      let change!: BotHomeChangeEvent
      const settled = db.transaction((): BotHomeInteraction => {
        recheckControl?.()
        const settledAt = new Date().toISOString()
        const update = db.prepare(`
          UPDATE bot_home_interactions
          SET state = 'answered', answered_by = ?, answer_json = ?, settled_at = ?
          WHERE question_id = ? AND home_id = ? AND state = 'pending' AND owner_revision = ?
        `).run(
          principal.principalId,
          JSON.stringify(input.answer ?? null),
          settledAt,
          existing.questionId,
          homeRow.homeId,
          existing.ownerRevision,
        )
        if (update.changes !== 1) {
          const latestRow = db.prepare('SELECT * FROM bot_home_interactions WHERE question_id = ?')
            .get(existing.questionId) as Record<string, unknown> | undefined
          if (latestRow && latestRow.state !== 'pending') {
            throw homeError('already_settled', `Interaction ${existing.questionId} is already ${String(latestRow.state)}.`)
          }
          throw homeError('revision_mismatch', `Interaction ${existing.questionId} revision changed before settlement.`)
        }
        const next: BotHomeInteraction = { ...candidate, settledAt }
        change = this.appendChange(db, homeRow.homeId, bot.botId, 'interaction_upsert', next.questionId, { interaction: next }, settledAt)
        return next
      })()

      this.emit(change)
      return { settled: true, interaction: settled }
    } finally {
      this.settlingInteractions.delete(existing.questionId)
    }
  }

  async cancelWork(input: BotHomeCancelInput, principal: BotHomePrincipal): Promise<BotHomeCancelResult> {
    const { bot } = this.resolveTarget(input)
    this.assertAuthorized(principal, bot.botId, 'cancel')
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    const now = new Date().toISOString()
    const eventsToEmit: BotHomeChangeEvent[] = []
    const cancelledInvocationIds: string[] = []
    const cancelledRunIds: string[] = []
    const cancelledTaskIds: string[] = []
    const cancelledInteractionIds: string[] = []
    const cancelledSessionRefs: QualifiedSessionRef[] = []

    db.transaction(() => {
      const targetInvocations = (input.invocationId
        ? db.prepare(`SELECT * FROM bot_home_invocations WHERE home_id = ? AND invocation_id = ? AND status IN ('pending', 'running', 'suspended')`)
            .all(homeRow.homeId, input.invocationId)
        : input.runId
          ? db.prepare(`SELECT * FROM bot_home_invocations WHERE home_id = ? AND run_id = ? AND status IN ('pending', 'running', 'suspended')`)
              .all(homeRow.homeId, input.runId)
          : input.taskId
            ? db.prepare(`SELECT * FROM bot_home_invocations WHERE home_id = ? AND task_id = ? AND status IN ('pending', 'running', 'suspended')`)
                .all(homeRow.homeId, input.taskId)
            : db.prepare(`SELECT * FROM bot_home_invocations WHERE home_id = ? AND status IN ('pending', 'running', 'suspended')`)
                .all(homeRow.homeId)) as Array<Record<string, unknown>>

      const seenSessionKeys = new Set<string>()
      const addSessionRef = (ref: QualifiedSessionRef | undefined | null) => {
        if (!ref) return
        const key = `${ref.environmentId}:${ref.sessionId}`
        if (seenSessionKeys.has(key)) return
        seenSessionKeys.add(key)
        cancelledSessionRefs.push(ref)
      }
      const taskIdSet = new Set<string>(input.taskId ? [input.taskId] : [])
      for (const row of targetInvocations) {
        const inv = mapInvocationRow(row)
        cancelledInvocationIds.push(inv.invocationId)
        if (inv.runId) cancelledRunIds.push(inv.runId)
        addSessionRef(inv.sessionRef)
        taskIdSet.add(inv.taskId)
        db.prepare(`UPDATE bot_home_invocations SET status = 'cancelled', dispatch_phase = 'settled', writer_token = NULL, updated_at = ? WHERE invocation_id = ?`)
          .run(now, inv.invocationId)
        db.prepare(`UPDATE bot_home_requests SET state = 'cancelled', updated_at = ? WHERE invocation_id = ? AND state IN ('accepted', 'dispatched')`)
          .run(now, inv.invocationId)

        const streamingEntries = db.prepare(`
          SELECT * FROM bot_home_entries WHERE home_id = ? AND invocation_id = ? AND status = 'streaming'
        `).all(homeRow.homeId, inv.invocationId) as Array<Record<string, unknown>>
        for (const entryRow of streamingEntries) {
          const entry = mapEntryRow(entryRow)
          const nextEntry: BotHomeEntry = {
            ...entry,
            revision: entry.revision + 1,
            status: 'cancelled',
            updatedAt: now,
          }
          delete nextEntry.writerToken
          delete nextEntry.progress
          db.prepare(`
            UPDATE bot_home_entries
            SET revision = ?, status = 'cancelled', writer_token = NULL, updated_at = ?
            WHERE entry_id = ?
          `).run(nextEntry.revision, now, entry.entryId)
          const change = this.appendChange(db, homeRow.homeId, bot.botId, 'entry_upsert', entry.entryId, { entry: nextEntry }, now)
          db.prepare('UPDATE bot_home_entries SET change_seq = ? WHERE entry_id = ?').run(change.changeSeq, entry.entryId)
          eventsToEmit.push(change)
        }
      }

      for (const taskId of taskIdSet) {
        const taskRow = db.prepare(`SELECT * FROM bot_home_tasks WHERE home_id = ? AND task_id = ? AND status IN ('open', 'running', 'waiting')`)
          .get(homeRow.homeId, taskId) as Record<string, unknown> | undefined
        if (taskRow) {
          cancelledTaskIds.push(taskId)
          const parsedTask = mapTaskRow(taskRow)
          for (const ref of parsedTask.sessionRefs) addSessionRef(ref)
          const task = { ...parsedTask, status: 'cancelled' as const, updatedAt: now }
          db.prepare(`UPDATE bot_home_tasks SET status = 'cancelled', updated_at = ? WHERE task_id = ?`).run(now, taskId)
          eventsToEmit.push(this.appendChange(db, homeRow.homeId, bot.botId, 'task_upsert', taskId, { task }, now))
        }

        const pendingInteractions = db.prepare(`
          SELECT * FROM bot_home_interactions WHERE home_id = ? AND task_id = ? AND state = 'pending'
        `).all(homeRow.homeId, taskId) as Array<Record<string, unknown>>
        for (const intRow of pendingInteractions) {
          const interaction = { ...mapInteractionRow(intRow), state: 'cancelled' as const, settledAt: now }
          cancelledInteractionIds.push(interaction.questionId)
          db.prepare(`UPDATE bot_home_interactions SET state = 'cancelled', settled_at = ? WHERE question_id = ?`)
            .run(now, interaction.questionId)
          eventsToEmit.push(
            this.appendChange(db, homeRow.homeId, bot.botId, 'interaction_upsert', interaction.questionId, { interaction }, now),
          )
        }
      }
    })()

    if (this.deps.onCancelWork && (cancelledInvocationIds.length || cancelledRunIds.length || cancelledTaskIds.length || cancelledSessionRefs.length)) {
      await this.deps.onCancelWork({
        botId: bot.botId,
        homeId: homeRow.homeId,
        invocationIds: cancelledInvocationIds,
        runIds: cancelledRunIds,
        taskIds: cancelledTaskIds,
        sessionRefs: cancelledSessionRefs,
      })
    }
    for (const event of eventsToEmit) this.emit(event)
    return { cancelledInvocationIds, cancelledTaskIds, cancelledInteractionIds }
  }

  markRead(input: BotHomeMarkReadInput, principal: BotHomePrincipal): void {
    const { bot } = this.resolveTarget(input)
    this.assertAuthorized(principal, bot.botId, 'read')
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    const now = new Date().toISOString()
    const position = Math.max(0, Math.floor(input.position))
    const changeSeq = Math.max(0, Math.floor(input.changeSeq ?? 0))
    let change!: BotHomeChangeEvent
    db.transaction(() => {
      db.prepare(`
        INSERT INTO bot_home_read_positions (home_id, principal_id, last_position, last_change_seq, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(home_id, principal_id) DO UPDATE SET
          last_position = MAX(bot_home_read_positions.last_position, excluded.last_position),
          last_change_seq = MAX(bot_home_read_positions.last_change_seq, excluded.last_change_seq),
          updated_at = excluded.updated_at
      `).run(homeRow.homeId, principal.principalId, position, changeSeq, now)
      const row = db.prepare('SELECT * FROM bot_home_read_positions WHERE home_id = ? AND principal_id = ?')
        .get(homeRow.homeId, principal.principalId) as Record<string, unknown>
      const readPosition = mapReadPositionRow(row)
      change = this.appendChange(db, homeRow.homeId, bot.botId, 'read_position', principal.principalId, { readPosition }, now)
    })()
    this.emit(change)
  }

  setHomeRevisions(botId: string, activeRevision: string | null, lastWorkingRevision?: string | null): void {
    const { bot } = this.resolveTarget({ botId })
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    const now = new Date().toISOString()
    db.prepare(`
      UPDATE bot_homes
      SET active_revision = ?,
          last_working_revision = COALESCE(?, last_working_revision),
          updated_at = ?
      WHERE home_id = ?
    `).run(activeRevision, lastWorkingRevision === undefined ? null : lastWorkingRevision, now, homeRow.homeId)
  }

  setHomeStatus(botId: string, status: BotHomeRow['status']): void {
    const db = this.db()
    const now = new Date().toISOString()
    db.prepare('UPDATE bot_homes SET status = ?, updated_at = ? WHERE bot_id = ?').run(status, now, botId)
  }

  purgeHome(botId: string): void {
    purgeBotHomeRows(this.db(), botId)
  }

  getHomeEntry(entryId: string): BotHomeEntry | null {
    const row = this.db().prepare('SELECT * FROM bot_home_entries WHERE entry_id = ?').get(entryId) as Record<string, unknown> | undefined
    return row ? mapEntryRow(row) : null
  }

  getTask(taskId: string): BotTaskRecord | null {
    const row = this.db().prepare('SELECT * FROM bot_home_tasks WHERE task_id = ?').get(taskId) as Record<string, unknown> | undefined
    return row ? mapTaskRow(row) : null
  }

  listTasks(botId: string, limit = 50): BotTaskRecord[] {
    const rows = this.db().prepare(`
      SELECT * FROM bot_home_tasks WHERE bot_id = ? ORDER BY updated_at DESC LIMIT ?
    `).all(botId, limit) as Array<Record<string, unknown>>
    return rows.map(mapTaskRow)
  }

  migrateLegacyHomeSessions(input: LegacyHomeMigrationInput): { importedEntries: number; skippedEntries: number; importedInteractions: number; homeId: BotHomeId } {
    const { bot } = this.resolveTarget({ botId: input.botId })
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    let importedEntries = 0
    let skippedEntries = 0
    let importedInteractions = 0

    db.transaction(() => {
      const sorted = [...input.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      const maxPosRow = db.prepare('SELECT COALESCE(MAX(position), 0) AS pos FROM bot_home_entries WHERE home_id = ?')
        .get(homeRow.homeId) as { pos: number }
      let nextPos = maxPosRow.pos

      for (const msg of sorted) {
        if (msg.isPredecessorExcerpt) {
          skippedEntries++
          continue
        }
        const exists = db.prepare(`
          SELECT 1 FROM bot_home_entries
          WHERE home_id = ? AND source_env_id = ? AND source_session_id = ? AND source_message_id = ?
        `).get(homeRow.homeId, msg.environmentId, msg.sessionId, msg.messageId)
        if (exists) {
          skippedEntries++
          continue
        }
        nextPos += 1
        const entryId = `entry_${randomUUID()}`
        const authorKind = msg.role === 'user' ? 'user' : msg.role === 'system' ? 'system' : 'bot'
        const authorId = authorKind === 'user' ? 'legacy-user' : bot.botId
        const sourceRef: BotHomeEntrySourceRef = {
          environmentId: msg.environmentId,
          sessionId: msg.sessionId,
          messageId: msg.messageId,
          role: msg.role,
        }
        const payload = {
          ...(msg.artifacts?.length ? { artifacts: msg.artifacts } : {}),
          sourceRole: msg.role,
        }
        const entry: BotHomeEntry = {
          entryId,
          homeId: homeRow.homeId,
          botId: bot.botId,
          position: nextPos,
          revision: 1,
          changeSeq: 0,
          authorKind,
          authorId,
          requestId: null,
          status: 'completed',
          text: msg.text,
          ...(msg.artifacts?.length ? { artifacts: msg.artifacts } : {}),
          sourceRef,
          createdAt: msg.createdAt,
          updatedAt: msg.createdAt,
        }
        db.prepare(`
          INSERT INTO bot_home_entries (
            entry_id, home_id, bot_id, position, revision, change_seq, author_kind, author_id,
            status, text, payload_json, source_env_id, source_session_id, source_message_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 1, 0, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?)
        `).run(
          entryId,
          homeRow.homeId,
          bot.botId,
          nextPos,
          authorKind,
          authorId,
          msg.text,
          JSON.stringify(payload),
          msg.environmentId,
          msg.sessionId,
          msg.messageId,
          msg.createdAt,
          msg.createdAt,
        )
        const change = this.appendChange(db, homeRow.homeId, bot.botId, 'entry_upsert', entryId, { entry }, msg.createdAt)
        db.prepare('UPDATE bot_home_entries SET change_seq = ? WHERE entry_id = ?').run(change.changeSeq, entryId)
        importedEntries++
      }

      for (const pending of input.pendingInteractions ?? []) {
        const exists = db.prepare('SELECT 1 FROM bot_home_interactions WHERE question_id = ?').get(pending.questionId)
        if (exists) continue
        db.prepare(`
          INSERT INTO bot_home_interactions (
            question_id, home_id, bot_id, owner_kind, owner_id, owner_revision,
            reply_target, prompt, options_json, state, created_at
          ) VALUES (?, ?, ?, 'session', ?, 1, ?, ?, ?, 'pending', ?)
        `).run(
          pending.questionId,
          homeRow.homeId,
          bot.botId,
          pending.sessionId,
          pending.sessionId,
          pending.prompt,
          pending.options?.length ? JSON.stringify(pending.options) : null,
          pending.createdAt,
        )
        importedInteractions++
      }

      if (input.readPosition) {
        const now = new Date().toISOString()
        db.prepare(`
          INSERT INTO bot_home_read_positions (home_id, principal_id, last_position, last_change_seq, updated_at)
          VALUES (?, ?, ?, 0, ?)
          ON CONFLICT(home_id, principal_id) DO UPDATE SET
            last_position = MAX(bot_home_read_positions.last_position, excluded.last_position),
            updated_at = excluded.updated_at
        `).run(homeRow.homeId, input.readPosition.principalId, input.readPosition.lastPosition, now)
      }
    })()

    return {
      importedEntries,
      skippedEntries,
      importedInteractions,
      homeId: asBotHomeId(homeRow.homeId),
    }
  }
}
