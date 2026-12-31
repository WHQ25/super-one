import type { BotHomeAttachmentInput } from '@superone/shared/bot-home'
import { readHomeAttachmentBytes, resolveBotHomeAttachment } from './bot-home-attachments'
import { addHomePreviews } from './bot-home-preview'
import { importLegacyHome } from './bot-home-legacy'
import type { BotRuntime } from '@superone/shared/bot'
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  botHomeIdFor,
  resolveBotHomeHostCapabilities,
  type BotActiveSessionActivity,
  type BotHomeArtifactRef,
  type BotHomeChangeEvent,
  type BotHomeEntry,
  type BotHomeErrorCode,
  type BotHomeHostCapabilities,
  type BotHomeId,
  type BotHomeInteraction,
  type BotHomeMarkReadInput,
  type BotHomeOpenResult,
  type BotHomePrincipal,
  type BotHomeReadInput,
  type BotHomeReadPage,
  type BotHomeRef,
  type BotHomeRequest,
  type BotHomeStageAttachmentInput,
  type BotHomeSubscribeInput,
  type BotHomeSubscribeResult,
  type BotInvocationKind,
  type BotInvocationRecord,
  type BotTaskAlternative,
  type BotTaskEffect,
  type BotTaskRecord,
  type QualifiedSessionRef,
} from '@superone/shared/bot-home'
import type { BotBehaviorEvent, BotBehaviorEventDeliveryRecord } from '@superone/shared/bot-program'
import { revokeBotHomeAttachment, stageAuthoritativeBotHomeAttachment } from './bot-home-attachment-store'
import {
  ensureBotHomeSchema,
  mapChangeRow,
  mapEntryRow,
  mapEventDeliveryRow,
  mapHomeRow,
  mapInteractionRow,
  mapInvocationRow,
  mapReadPositionRow,
  mapRequestRow,
  mapSuggestionRow,
  mapTaskRow,
  purgeBotHomeRows,
  type BotHomeRow,
} from '../db/db-bot-home'

export interface BotHomeHostContext {
  botId: string
  projectPath: string
  environmentId: string
  environmentKind?: 'local' | 'remote' | 'sandbox'
  runtime?: BotRuntime
  capabilities?: BotHomeHostCapabilities
  paused?: boolean
  harnessDisabled?: boolean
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
  onPostCommitted?: (info: {
    botId: string
    homeId: BotHomeId
    environmentId: string
    entry: BotHomeEntry
  }) => void
  onInteractionAnswered?: (interaction: BotHomeInteraction) => Promise<void> | void
  onLegacyMigrate?: (botId: string, service: BotHomeStore) => boolean | void
  onRemoteCatchUp?: (botId: string) => void
  getActiveActivities?: (botId: string, activeTasks: readonly BotTaskRecord[]) => BotActiveSessionActivity[]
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

export function homeError(code: BotHomeErrorCode, message: string): Error & { code: BotHomeErrorCode } {
  return Object.assign(new Error(message), { code })
}

export function isDirectUserPrincipal(principal: BotHomePrincipal): boolean {
  return principal.kind === 'desktop_window'
    || principal.kind === 'paired_phone'
    || principal.kind === 'controller_desktop'
}

export const LEGACY_HOME_MIGRATION_VERSION = 3

export class BotHomeStore {
  private readonly listeners = new Set<(event: BotHomeChangeEvent) => void>()
  readonly bootId: string

  constructor(protected readonly deps: BotHomeServiceDeps) {
    this.bootId = deps.bootId ?? `boot_${randomUUID()}`
  }

  onChange(listener: (event: BotHomeChangeEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  protected emit(event: BotHomeChangeEvent): void {
    this.deps.onChange?.(event)
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        continue
      }
    }
  }

  protected db(): Database.Database {
    const database = this.deps.db()
    ensureBotHomeSchema(database)
    return database
  }

  protected assertAuthorized(principal: BotHomePrincipal, botId: string, op: 'read' | 'write' | 'reply' | 'cancel'): void {
    if (!principal?.principalId?.trim()) {
      throw homeError('permission_denied', 'Authenticated caller principal is required.')
    }
    if (this.deps.authorize && !this.deps.authorize(principal, botId, op)) {
      throw homeError('permission_denied', `Principal ${principal.principalId} is not allowed to ${op} bot ${botId}.`)
    }
  }

  protected resolveTarget(input: { botId?: string; homeId?: BotHomeId }): { bot: BotHomeHostContext; homeId: BotHomeId } {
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

  protected appendChange(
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
      ...(payload.suggestion ? { suggestion: payload.suggestion } : {}),
      timestamp,
    }
  }

  private capabilitiesOf(bot: BotHomeHostContext): BotHomeHostCapabilities {
    if (bot.capabilities) return bot.capabilities
    const environmentKind = bot.environmentKind ?? (bot.environmentId === 'local' ? 'local' : 'remote')
    return resolveBotHomeHostCapabilities({
      environmentKind,
      remoteSupportsExplicitHome: environmentKind === 'local',
    })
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
    const activeActivities = this.deps.getActiveActivities?.(bot.botId, activeTasks)
    return {
      home: this.homeRefOf(bot, row.homeId),
      ...(bot.runtime ? { runtime: bot.runtime } : {}),
      capabilities: this.capabilitiesOf(bot),
      activeRevision: row.activeRevision,
      lastWorkingRevision: row.lastWorkingRevision,
      latestChangeSeq: latestSeqRow.seq,
      unreadCount: unreadRow.count,
      readPosition,
      previewText: previewRow?.text ? previewRow.text.slice(0, 140) : null,
      pendingInteractions,
      activeTasks,
      ...(activeActivities ? { activeActivities } : {}),
      legacySessionId: bot.legacySessionId ?? null,
    }
  }

  readAttachment(input: BotHomeAttachmentInput, principal: BotHomePrincipal) {
    const { bot, homeId } = this.resolveTarget({ botId: input.botId })
    this.assertAuthorized(principal, bot.botId, 'read')
    const entry = this.getHomeEntry(input.messageId)
    const attachment = entry?.homeId === homeId && entry.authorKind === 'user'
      ? entry.attachments?.find((a) => (a.id ?? a.refId) === input.attachmentId)
      : undefined
    if (!attachment || bot.deleted) throw homeError('not_found', 'Attachment unavailable.')
    const source = resolveBotHomeAttachment({
      db: this.db(), botId: bot.botId, botHomePath: bot.projectPath, targetEnvironmentId: bot.environmentId, attachment,
    })
    if (!source.ok) throw homeError('not_found', source.reason)
    try {
      return { id: input.attachmentId, name: source.name, mimeType: source.mimeType, base64: readHomeAttachmentBytes(source).toString('base64') }
    } catch {
      throw homeError('not_found', 'Attachment unavailable.')
    }
  }

  readHome(input: BotHomeReadInput, principal: BotHomePrincipal, includePreviews = false): BotHomeReadPage {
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
    const entries = pageRows.map((raw) => {
      const entry = mapEntryRow(raw)
      return includePreviews ? addHomePreviews(db, bot, entry) : entry
    })
    const nextBeforePosition = hasMore && entries.length > 0 ? entries[0]!.position : null
    const tasks = (db.prepare('SELECT * FROM bot_home_tasks WHERE home_id = ? ORDER BY updated_at DESC LIMIT 50')
      .all(row.homeId) as Array<Record<string, unknown>>).map(mapTaskRow)
    const pendingInteractions = (db.prepare(`
      SELECT * FROM bot_home_interactions WHERE home_id = ? AND state = 'pending' ORDER BY created_at ASC
    `).all(row.homeId) as Array<Record<string, unknown>>).map(mapInteractionRow)
    const cardEntries = entries.filter((entry) => entry.widgets?.some((widget) => widget.suggestionId))
    const suggestions = cardEntries.length ? (db.prepare(`
      SELECT * FROM bot_home_suggestions WHERE home_id = ? AND entry_id IN (${cardEntries.map(() => '?').join(',')})
      ORDER BY created_at DESC
    `).all(row.homeId, ...cardEntries.map((entry) => entry.entryId)) as Array<Record<string, unknown>>).map(mapSuggestionRow) : []
    const activeTasks = tasks.filter((task) => task.status === 'open' || task.status === 'running' || task.status === 'waiting')
    const activeActivities = this.deps.getActiveActivities?.(bot.botId, activeTasks)
    return {
      home: this.homeRefOf(bot, row.homeId),
      ...(bot.runtime ? { runtime: bot.runtime } : {}),
      capabilities: this.capabilitiesOf(bot),
      entries,
      hasMore,
      nextBeforePosition,
      snapshotChangeSeq: snapshotRow.seq,
      tasks,
      pendingInteractions,
      ...(suggestions.length ? { suggestions } : {}),
      ...(activeActivities ? { activeActivities } : {}),
    }
  }

  subscribeHome(input: BotHomeSubscribeInput, principal: BotHomePrincipal, includePreviews = false): BotHomeSubscribeResult {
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
    const events = rows.map((raw) => {
      const event = mapChangeRow(raw)
      if (includePreviews && event.entry) event.entry = addHomePreviews(db, bot, event.entry)
      return event
    })
    const lastReturnedSeq = events.at(-1)?.changeSeq ?? afterSeq
    const activeTasks = this.deps.getActiveActivities
      ? (db.prepare(`
          SELECT * FROM bot_home_tasks WHERE home_id = ? AND status IN ('open', 'running', 'waiting') ORDER BY updated_at DESC
        `).all(row.homeId) as Array<Record<string, unknown>>).map(mapTaskRow)
      : []
    const activeActivities = this.deps.getActiveActivities?.(bot.botId, activeTasks)
    return {
      homeId: row.homeId,
      events,
      latestChangeSeq: bounds.maxSeq,
      hasMore: events.length === limit && lastReturnedSeq < bounds.maxSeq,
      resyncRequired: false,
      ...(activeActivities ? { activeActivities } : {}),
    }
  }

  stageAttachment(input: BotHomeStageAttachmentInput, principal: BotHomePrincipal) {
    const { bot } = this.resolveTarget(input)
    this.assertAuthorized(principal, bot.botId, 'write')
    if (bot.deleted) throw homeError('not_found', `Bot ${bot.botId} is deleted.`)
    if (bot.harnessDisabled) {
      throw homeError('failed_precondition', `Bot ${bot.botId} is unavailable because its harness is disabled.`)
    }
    if (!isDirectUserPrincipal(principal) && bot.paused) {
      throw homeError('failed_precondition', `Bot ${bot.botId} is paused.`)
    }
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    return stageAuthoritativeBotHomeAttachment({
      db,
      botId: bot.botId,
      homeId: homeRow.homeId,
      botHomePath: bot.projectPath,
      environmentId: bot.environmentId,
      principal,
      input,
    })
  }

  revokeAttachment(botId: string, refId: string): boolean {
    const { bot } = this.resolveTarget({ botId })
    return revokeBotHomeAttachment(this.db(), bot.botId, refId)
  }

  enqueueBehaviorEvent(
    event: BotBehaviorEvent,
    status: BotBehaviorEventDeliveryRecord['status'] = 'pending',
  ): { record: BotBehaviorEventDeliveryRecord; inserted: boolean } {
    const db = this.db()
    const now = new Date().toISOString()
    const res = db.prepare(`
      INSERT OR IGNORE INTO bot_event_deliveries (
        event_id, bot_id, home_id, event_type, session_id, payload_json, status, attempts, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      event.eventId,
      event.botId,
      event.homeId,
      event.type,
      event.sessionId ?? null,
      JSON.stringify(event),
      status,
      now,
      now,
    )
    const row = db.prepare('SELECT * FROM bot_event_deliveries WHERE event_id = ?').get(event.eventId) as Record<string, unknown>
    return { record: mapEventDeliveryRow(row), inserted: res.changes === 1 }
  }

  listPendingBehaviorEvents(
    botId: string,
    statuses: BotBehaviorEventDeliveryRecord['status'][] = ['pending'],
  ): BotBehaviorEventDeliveryRecord[] {
    const db = this.db()
    const placeholders = statuses.map(() => '?').join(', ')
    const rows = db.prepare(`
      SELECT * FROM bot_event_deliveries
      WHERE bot_id = ? AND status IN (${placeholders})
      ORDER BY rowid ASC
    `).all(botId, ...statuses) as Array<Record<string, unknown>>
    return rows.map(mapEventDeliveryRow)
  }

  releaseBufferedBehaviorEvents(botId: string, fromStatus: 'buffered_paused' | 'buffered_archived'): number {
    const db = this.db()
    const res = db.prepare(`
      UPDATE bot_event_deliveries
      SET status = 'pending', updated_at = ?
      WHERE bot_id = ? AND status = ?
    `).run(new Date().toISOString(), botId, fromStatus)
    return res.changes
  }

  markBehaviorEventStatus(
    eventId: string,
    status: BotBehaviorEventDeliveryRecord['status'],
    error?: string,
  ): void {
    const db = this.db()
    db.prepare(`
      UPDATE bot_event_deliveries
      SET status = ?, attempts = attempts + 1, last_error = ?, updated_at = ?
      WHERE event_id = ?
    `).run(status, error ?? null, new Date().toISOString(), eventId)
  }

  getBehaviorEventStatus(eventId: string): BotBehaviorEventDeliveryRecord['status'] | null {
    const row = this.db().prepare('SELECT status FROM bot_event_deliveries WHERE event_id = ?').get(eventId) as { status: BotBehaviorEventDeliveryRecord['status'] } | undefined
    return row?.status ?? null
  }

  listBotsWithPendingBehaviorEvents(): string[] {
    const rows = this.db().prepare(`
      SELECT DISTINCT bot_id FROM bot_event_deliveries WHERE status = 'pending'
    `).all() as Array<{ bot_id: string }>
    return rows.map((r) => r.bot_id)
  }

  discardBehaviorEvents(botId: string): number {
    const db = this.db()
    const res = db.prepare('DELETE FROM bot_event_deliveries WHERE bot_id = ?').run(botId)
    return res.changes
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
      if (existing.kind === 'router' || existing.kind === 'session') {
        const nextTaskStatus = status === 'completed' ? 'completed' : status === 'cancelled' ? 'cancelled' : 'failed'
        const updated = db.prepare(`
          UPDATE bot_home_tasks SET status = ?, updated_at = ?
          WHERE task_id = ? AND status IN ('open', 'running', 'waiting')
            AND (? = 'router' OR origin_request_id IN (SELECT request_id FROM bot_home_requests WHERE invocation_id = ?))
        `).run(nextTaskStatus, now, existing.taskId, existing.kind, invocationId)
        if (updated.changes === 1) {
          const taskRow = db.prepare('SELECT * FROM bot_home_tasks WHERE task_id = ?').get(existing.taskId) as Record<string, unknown> | undefined
          if (taskRow) {
            const task = mapTaskRow(taskRow)
            this.queueTaskFinished(task, existing.invocationId, status)
            taskChange = this.appendChange(db, existing.homeId, existing.botId, 'task_upsert', existing.taskId, { task }, now)
          }
        }
      }
    })()
    if (taskChange) this.emit(taskChange)
    return transitioned
  }

  protected queueTaskFinished(task: BotTaskRecord, invocationId: string, status: 'completed' | 'failed' | 'cancelled'): void {
    if (!task.dispatch) return
    this.enqueueBehaviorEvent({
      type: 'task_finished', eventId: 'evt_finished_' + task.taskId, occurredAt: task.updatedAt,
      homeId: task.homeId, botId: task.botId, environmentId: 'local',
      taskId: task.taskId, requestId: task.originRequestId, invocationId, status,
      batchId: task.dispatch.batchId, tag: task.dispatch.tag, parentInvocationId: task.dispatch.parentInvocationId,
      correlationId: task.dispatch.batchId,
    })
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
        dispatch: next.dispatch,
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
    return importLegacyHome(input, db, bot, homeRow, this.appendChange.bind(this))
  }
}
