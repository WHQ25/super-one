import { createHash, randomUUID } from 'node:crypto'
import {
  type BotHomeArtifactRef,
  type BotHomeAttachmentRef,
  type BotHomeCancelInput,
  type BotHomeCancelResult,
  type BotHomeChangeEvent,
  type BotHomeEntry,
  type BotHomeId,
  type BotHomeInteraction,
  type BotHomePostInput,
  type BotHomePostResult,
  type BotHomePrincipal,
  type BotHomeQuoteRef,
  type BotHomeReplyInput,
  type BotHomeReplyResult,
  type BotHomeRequest,
  type BotHomeRequestSource,
  type BotHomeRequestTransfer,
  type BotHomeSendInput,
  type BotHomeSendResult,
  type BotHomeSuggestionRecord,
  type BotInvocationRecord,
  type BotTaskRecord,
  type QualifiedSessionRef,
} from '@superone/shared/bot-home'
import { validateAndResolveSendAttachments } from './bot-home-attachment-store'
import {
  assignBotHomeRequestSession,
  claimBotHomeSuggestionLaunch,
  recordBotHomeRequestSideEffect,
  resolveBotHomeQuote,
  transferBotHomeRequestOwnership,
} from './bot-home-ownership'
import { commitBotHomePost, lookupBotHomePostByKey } from './bot-home-posts'
import {
  mapEntryRow,
  mapInteractionRow,
  mapInvocationRow,
  mapRequestRow,
  mapSuggestionRow,
  mapTaskRow,
} from '../db/db-bot-home'

import { BotHomeStore, homeError, isDirectUserPrincipal } from './bot-home-store'
export { LEGACY_HOME_MIGRATION_VERSION } from './bot-home-store'
export type { BotHomeHostContext, BotHomeServiceDeps, LegacyHomeMessageInput, LegacyHomeMigrationInput } from './bot-home-store'

function hashSendInput(input: BotHomeSendInput, attachments?: BotHomeAttachmentRef[]): string {
  const normalized = JSON.stringify({
    text: input.text,
    attachments: (attachments ?? []).map((a) => ({
      refId: a.refId ?? null,
      contentHash: a.contentHash ?? null,
      name: a.name ?? null,
      mimeType: a.mimeType ?? null,
      size: a.size ?? null,
    })),
    replyToEntryId: input.replyToEntryId ?? null,
    quoteText: input.quoteText ?? null,
    source: input.source ?? 'user',
    newContext: input.newContext === true,
    suggestionId: input.suggestionId ?? null,
    originEntryId: input.originEntryId ?? null,
  })
  return createHash('sha256').update(normalized).digest('hex')
}

function isAutonomousSource(source: BotHomeRequestSource | undefined): boolean {
  return source === 'routine' || source === 'room'
}

export class BotHomeService extends BotHomeStore {
  private readonly settlingInteractions = new Set<string>()

  sendHome(input: BotHomeSendInput, principal: BotHomePrincipal): BotHomeSendResult {
    const { bot } = this.resolveTarget(input)
    this.assertAuthorized(principal, bot.botId, 'write')
    if (bot.deleted) throw homeError('not_found', `Bot ${bot.botId} is deleted.`)
    if (bot.harnessDisabled) {
      throw homeError('failed_precondition', `Bot ${bot.botId} is unavailable because its harness is disabled.`)
    }
    const source: BotHomeRequestSource = input.source ?? 'user'
    if (source === 'task_suggestion') {
      throw homeError('permission_denied', 'Task suggestions must be launched via launchSuggestion.')
    }
    const directUser = isDirectUserPrincipal(principal)
    if (directUser && isAutonomousSource(source)) {
      throw homeError('permission_denied', `Client principal cannot submit autonomous source "${source}".`)
    }
    const trustedDirectUser = directUser && !isAutonomousSource(source)
    if (bot.paused && !trustedDirectUser) {
      throw homeError('failed_precondition', `Bot ${bot.botId} is paused and cannot accept autonomous requests.`)
    }
    const clientMessageId = input.clientMessageId?.trim()
    if (!clientMessageId) throw homeError('invalid_argument', 'clientMessageId is required.')
    const text = typeof input.text === 'string' ? input.text : ''
    if (!text.trim() && !(input.attachments?.length)) {
      throw homeError('invalid_argument', 'Message text or attachments are required.')
    }
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    const resolvedAttachments = validateAndResolveSendAttachments({
      db,
      botId: bot.botId,
      homeId: homeRow.homeId,
      botHomePath: bot.projectPath,
      environmentId: bot.environmentId,
      attachments: input.attachments,
    })
    if (input.replyToEntryId) {
      const targetRow = db.prepare('SELECT entry_id FROM bot_home_entries WHERE entry_id = ? AND home_id = ?')
        .get(input.replyToEntryId, homeRow.homeId)
      if (!targetRow) {
        throw homeError('foreign_reference', `Reply target ${input.replyToEntryId} does not belong to this Home.`)
      }
    }
    if (input.originEntryId) {
      const originRow = db.prepare('SELECT entry_id FROM bot_home_entries WHERE entry_id = ? AND home_id = ?')
        .get(input.originEntryId, homeRow.homeId)
      if (!originRow) {
        throw homeError('foreign_reference', `Origin entry ${input.originEntryId} does not belong to this Home.`)
      }
    }
    if (input.suggestionId) {
      const suggestionRow = db.prepare('SELECT suggestion_id FROM bot_home_suggestions WHERE suggestion_id = ? AND home_id = ?')
        .get(input.suggestionId, homeRow.homeId)
      if (!suggestionRow) {
        throw homeError('foreign_reference', `Suggestion ${input.suggestionId} does not belong to this Home.`)
      }
    }
    const inputHash = hashSendInput(input, resolvedAttachments)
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
      const quoteText = typeof input.quoteText === 'string' && input.quoteText.trim() ? input.quoteText : undefined
      const entryPayload: Record<string, unknown> = {}
      if (resolvedAttachments?.length) entryPayload.attachments = resolvedAttachments
      if (quoteText) entryPayload.quoteText = quoteText
      if (source !== 'user') entryPayload.source = source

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
        ...(quoteText ? { quoteText } : {}),
        ...(source !== 'user' ? { source } : {}),
        taskId,
        invocationId,
        status: 'completed',
        text,
        ...(resolvedAttachments?.length ? { attachments: resolvedAttachments } : {}),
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
        ...(resolvedAttachments?.length ? { attachments: resolvedAttachments } : {}),
        ...(input.replyToEntryId ? { replyToEntryId: input.replyToEntryId } : {}),
        ...(quoteText ? { quoteText } : {}),
        source,
        ...(input.newContext ? { newContext: true } : {}),
        ...(input.suggestionId ? { suggestionId: input.suggestionId } : {}),
        ...(input.originEntryId ? { originEntryId: input.originEntryId } : {}),
        ...(trustedDirectUser ? { trustedDirectUser: true } : {}),
        ownerGeneration: 1,
        invocationId,
        taskId,
        state: 'accepted',
        createdAt: now,
        updatedAt: now,
      }

      db.prepare(`
        INSERT INTO bot_home_requests (
          request_id, home_id, bot_id, principal_id, client_message_id, input_hash,
          text, attachments_json, reply_to_entry_id, quote_text, source, new_context,
          suggestion_id, origin_entry_id, trusted_direct_user, owner_generation, invocation_id, task_id, state, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
      `).run(
        requestId,
        homeRow.homeId,
        bot.botId,
        principal.principalId,
        clientMessageId,
        inputHash,
        text,
        resolvedAttachments?.length ? JSON.stringify(resolvedAttachments) : null,
        input.replyToEntryId ?? null,
        quoteText ?? null,
        source,
        input.newContext ? 1 : 0,
        input.suggestionId ?? null,
        input.originEntryId ?? null,
        trustedDirectUser ? 1 : 0,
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
          request_id, reply_to_entry_id, task_id, invocation_id, status, text, payload_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        Object.keys(entryPayload).length ? JSON.stringify(entryPayload) : null,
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

  lookupPostByKey(
    botId: string,
    postKey: string,
  ): { entry: BotHomeEntry; requestId: string | null; payloadHash: string | null } | null {
    const trimmed = postKey.trim()
    if (!trimmed) return null
    const { homeId } = this.resolveTarget({ botId })
    return lookupBotHomePostByKey(this.db(), homeId, trimmed)
  }

  commitPost(input: BotHomePostInput & { suppressPostedEvent?: boolean }): BotHomePostResult {
    const { bot } = this.resolveTarget({ botId: input.botId, homeId: input.homeId })
    if (bot.deleted) throw homeError('not_found', `Bot ${bot.botId} is deleted.`)
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    const { result, changes } = commitBotHomePost({
      db,
      botId: bot.botId,
      homeId: homeRow.homeId,
      environmentId: bot.environmentId,
      input,
      appendChange: (txDb, hid, bid, kind, entityId, payload, ts) =>
        this.appendChange(txDb, hid, bid, kind, entityId, payload, ts),
    })
    for (const change of changes) this.emit(change)
    if (!result.deduplicated && !input.suppressPostedEvent) {
      this.deps.onPostCommitted?.({
        botId: bot.botId,
        homeId: homeRow.homeId,
        environmentId: bot.environmentId,
        entry: result.entry,
      })
    }
    return result
  }

  resolveQuote(botId: string, replyToEntryId: string, quoteText?: string): BotHomeQuoteRef | null {
    const { bot, homeId } = this.resolveTarget({ botId })
    return resolveBotHomeQuote({
      db: this.db(),
      botId: bot.botId,
      homeId,
      environmentId: bot.environmentId,
      replyToEntryId,
      quoteText,
    })
  }

  assignRequestSession(requestId: string, sessionRef: QualifiedSessionRef): BotHomeRequest | null {
    return assignBotHomeRequestSession(this.db(), requestId, sessionRef)
  }

  recordRequestSideEffect(
    requestId: string,
    expectedOwner?: { environmentId: string; sessionId: string; expectedGeneration?: number },
  ): boolean {
    return recordBotHomeRequestSideEffect(this.db(), requestId, expectedOwner)
  }

  transferRequestOwnership(input: {
    botId: string
    requestId: string
    fromSessionId: string
    fromEnvironmentId?: string
    toSessionRef: QualifiedSessionRef
    reason: string
    actorSessionId?: string
  }): { request: BotHomeRequest; transfer: BotHomeRequestTransfer } {
    const { bot, homeId } = this.resolveTarget({ botId: input.botId })
    return transferBotHomeRequestOwnership({
      db: this.db(),
      homeId,
      environmentId: bot.environmentId,
      requestId: input.requestId,
      fromSessionId: input.fromSessionId,
      fromEnvironmentId: input.fromEnvironmentId,
      toSessionRef: input.toSessionRef,
      reason: input.reason,
      actorSessionId: input.actorSessionId,
      bootId: this.bootId,
    })
  }

  getSuggestion(botId: string, suggestionId: string): BotHomeSuggestionRecord | null {
    const { homeId } = this.resolveTarget({ botId })
    const row = this.db().prepare('SELECT * FROM bot_home_suggestions WHERE suggestion_id = ? AND home_id = ?')
      .get(suggestionId, homeId) as Record<string, unknown> | undefined
    return row ? mapSuggestionRow(row) : null
  }

  claimSuggestionLaunch(input: {
    botId?: string
    homeId?: BotHomeId
    suggestionId: string
    clientMessageId?: string
  }, principal: BotHomePrincipal): {
    deduplicated: boolean
    suggestion: BotHomeSuggestionRecord
    sendResult?: BotHomeSendResult
  } {
    const { bot } = this.resolveTarget(input)
    this.assertAuthorized(principal, bot.botId, 'write')
    if (bot.deleted) throw homeError('not_found', `Bot ${bot.botId} is deleted.`)
    if (bot.harnessDisabled) {
      throw homeError('failed_precondition', `Bot ${bot.botId} is unavailable because its harness is disabled.`)
    }
    if (!isDirectUserPrincipal(principal)) {
      throw homeError('permission_denied', 'Only authenticated user principals may launch task suggestions.')
    }
    const db = this.db()
    const homeRow = this.ensureHomeRow(bot)
    const { events, ...outcome } = claimBotHomeSuggestionLaunch({
      db,
      botId: bot.botId,
      homeId: homeRow.homeId,
      suggestionId: input.suggestionId,
      clientMessageId: input.clientMessageId,
      principal,
      appendChange: (txDb, hid, bid, kind, entityId, payload, ts) =>
        this.appendChange(txDb, hid, bid, kind, entityId, payload, ts),
    })
    for (const event of events) this.emit(event)
    return outcome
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
            : input.sessionId
              ? []
              : db.prepare(`SELECT * FROM bot_home_invocations WHERE home_id = ? AND status IN ('pending', 'running', 'suspended')`)
                  .all(homeRow.homeId)) as Array<Record<string, unknown>>

      if (input.invocationId || input.taskId || input.runId) {
        const children = db.prepare(`
          SELECT * FROM bot_home_invocations WHERE home_id = ? AND parent_invocation_id = ?
            AND kind = 'session' AND status IN ('pending', 'running', 'suspended')
        `)
        const seen = new Set(targetInvocations.map(row => row.invocation_id))
        for (const parent of targetInvocations) {
          for (const child of children.all(homeRow.homeId, parent.invocation_id) as Array<Record<string, unknown>>) {
            if (seen.has(child.invocation_id)) continue
            seen.add(child.invocation_id)
            targetInvocations.push(child)
          }
        }
      }
      const seenSessionKeys = new Set<string>()
      const addSessionRef = (ref: QualifiedSessionRef | undefined | null) => {
        if (!ref) return
        const key = `${ref.environmentId}:${ref.sessionId}`
        if (seenSessionKeys.has(key)) return
        seenSessionKeys.add(key)
        cancelledSessionRefs.push(ref)
      }
      if (input.sessionId && !input.sessionId.startsWith('task:')) {
        addSessionRef({ environmentId: bot.environmentId, sessionId: input.sessionId })
      }
      const taskIdSet = new Set<string>(input.taskId ? [input.taskId] : [])
      for (const row of targetInvocations) {
        const inv = mapInvocationRow(row)
        cancelledInvocationIds.push(inv.invocationId)
        if (inv.runId) cancelledRunIds.push(inv.runId)
        // Dispatch branches are interrupted by their own signal. An assigned
        // session may still be running a different task ahead of this one.
        if (inv.kind !== 'session') addSessionRef(inv.sessionRef)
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
          if (!parsedTask.dispatch) for (const ref of parsedTask.sessionRefs) addSessionRef(ref)
          const task = { ...parsedTask, status: 'cancelled' as const, updatedAt: now }
          db.prepare(`UPDATE bot_home_tasks SET status = 'cancelled', updated_at = ? WHERE task_id = ?`).run(now, taskId)
          const invocation = targetInvocations.find(row => row.task_id === taskId)
          if (invocation) this.queueTaskFinished(task, String(invocation.invocation_id), 'cancelled')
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
}
