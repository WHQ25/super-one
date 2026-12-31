import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type {
  BotHomeChangeEvent,
  BotHomeEntry,
  BotHomeErrorCode,
  BotHomeId,
  BotHomePrincipal,
  BotHomeQuoteRef,
  BotHomeRequest,
  BotHomeRequestTransfer,
  BotHomeSendResult,
  BotHomeSuggestionRecord,
  BotInvocationRecord,
  BotTaskRecord,
  QualifiedSessionRef,
} from '@superone/shared/bot-home'
import {
  getBotSessionRole,
  mapEntryRow,
  mapInvocationRow,
  mapRequestRow,
  mapSuggestionRow,
  mapTaskRow,
} from '../db/db-bot-home'

function ownershipError(code: BotHomeErrorCode, message: string): Error & { code: BotHomeErrorCode } {
  return Object.assign(new Error(message), { code })
}

export function resolveBotHomeQuote(params: {
  db: Database.Database
  botId: string
  homeId: BotHomeId
  environmentId: string
  replyToEntryId: string
  quoteText?: string
}): BotHomeQuoteRef | null {
  const { db, botId, homeId, environmentId, replyToEntryId, quoteText } = params
  const row = db.prepare('SELECT * FROM bot_home_entries WHERE entry_id = ? AND home_id = ?')
    .get(replyToEntryId, homeId) as Record<string, unknown> | undefined
  if (!row) return null
  const entry = mapEntryRow(row)
  const sessionId = entry.sourceRef?.sessionId ?? entry.assignedSessionId
  const entryEnvId = entry.sourceRef?.environmentId ?? environmentId
  let sessionEligibility: BotHomeQuoteRef['sessionEligibility'] = 'none'
  if (sessionId) {
    const binding = getBotSessionRole(db, sessionId)
    if (binding) {
      if (
        binding.botId === botId
        && binding.role === 'home'
        && (!binding.accessScope || binding.accessScope === environmentId)
        && entryEnvId === environmentId
      ) {
        sessionEligibility = binding.settledAt ? 'settled' : 'eligible'
      } else {
        sessionEligibility = 'unavailable'
      }
    } else if (environmentId === 'local' && entryEnvId === 'local') {
      const hasSessions = Boolean(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get(),
      )
      if (hasSessions) {
        const cols = db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>
        const colNames = new Set(cols.map((c) => c.name))
        if (colNames.has('bot_id') && colNames.has('bot_role') && colNames.has('is_settled')) {
          const sessRow = db.prepare('SELECT bot_id, bot_role, is_settled FROM sessions WHERE id = ?')
            .get(sessionId) as { bot_id?: string | null; bot_role?: string | null; is_settled?: number } | undefined
          if (sessRow && sessRow.bot_id === botId && sessRow.bot_role === 'home') {
            sessionEligibility = Number(sessRow.is_settled) === 1 ? 'settled' : 'eligible'
          } else {
            sessionEligibility = 'unavailable'
          }
        } else {
          sessionEligibility = 'unavailable'
        }
      } else {
        sessionEligibility = 'unavailable'
      }
    } else {
      sessionEligibility = 'unavailable'
    }
  }
  const excerpt = (quoteText?.trim() || entry.text.trim() || '').slice(0, 400) || undefined
  return {
    replyToEntryId: entry.entryId,
    ...(quoteText?.trim() ? { quoteText: quoteText.trim() } : {}),
    authorKind: entry.authorKind,
    ...(sessionId ? { sessionId } : {}),
    sessionEligibility,
    ...(excerpt ? { excerpt } : {}),
  }
}

const ELIGIBLE_LIVE_REQUEST_STATES = new Set(['accepted', 'dispatched'])
const ELIGIBLE_LIVE_INVOCATION_STATES = new Set(['pending', 'running', 'suspended'])

function isLiveRequestState(state: string): boolean {
  return ELIGIBLE_LIVE_REQUEST_STATES.has(state)
}

function isLiveInvocationState(status: string | null): boolean {
  return status === null || ELIGIBLE_LIVE_INVOCATION_STATES.has(status)
}

export function assignBotHomeRequestSession(
  db: Database.Database,
  requestId: string,
  sessionRef: QualifiedSessionRef,
): BotHomeRequest | null {
  const now = new Date().toISOString()
  return db.transaction(() => {
    const reqRow = db.prepare(`
      SELECT r.*, i.status AS inv_status
      FROM bot_home_requests r
      LEFT JOIN bot_home_invocations i ON i.invocation_id = r.invocation_id
      WHERE r.request_id = ?
    `).get(requestId) as Record<string, unknown> | undefined
    if (!reqRow) return null
    const current = mapRequestRow(reqRow)
    const invStatus = typeof reqRow.inv_status === 'string' ? reqRow.inv_status : null
    if (!isLiveRequestState(current.state) || !isLiveInvocationState(invStatus)) {
      throw ownershipError(
        'handoff_rejected',
        `Request ${requestId} is terminal (${!isLiveInvocationState(invStatus) ? invStatus : current.state}) and cannot be assigned.`,
      )
    }
    if (current.assignedSessionRef) {
      if (
        current.assignedSessionRef.environmentId === sessionRef.environmentId
        && current.assignedSessionRef.sessionId === sessionRef.sessionId
      ) {
        return current
      }
      throw ownershipError(
        'handoff_rejected',
        `Request ${requestId} is already assigned to ${current.assignedSessionRef.environmentId}:${current.assignedSessionRef.sessionId}.`,
      )
    }
    const upd = db.prepare(`
      UPDATE bot_home_requests
      SET assigned_env_id = ?, assigned_session_id = ?, updated_at = ?
      WHERE request_id = ? AND assigned_session_id IS NULL AND state IN ('accepted', 'dispatched')
    `).run(sessionRef.environmentId, sessionRef.sessionId, now, requestId)
    if (upd.changes !== 1) {
      throw ownershipError('handoff_rejected', `Request ${requestId} was concurrently assigned or settled.`)
    }
    db.prepare(`
      UPDATE bot_home_entries
      SET assigned_session_id = ?, updated_at = ?
      WHERE request_id = ? AND author_kind = 'user'
    `).run(sessionRef.sessionId, now, requestId)
    if (reqRow.invocation_id) {
      db.prepare(`
        UPDATE bot_home_invocations
        SET session_env_id = ?, session_id = ?, updated_at = ?
        WHERE invocation_id = ? AND status IN ('pending', 'running', 'suspended')
      `).run(sessionRef.environmentId, sessionRef.sessionId, now, String(reqRow.invocation_id))
    }
    const updated = db.prepare('SELECT * FROM bot_home_requests WHERE request_id = ?').get(requestId) as Record<string, unknown>
    return mapRequestRow(updated)
  })()
}

export function recordBotHomeRequestSideEffect(
  db: Database.Database,
  requestId: string,
  expectedOwner?: { environmentId: string; sessionId: string; expectedGeneration?: number },
): boolean {
  const now = new Date().toISOString()
  return db.transaction(() => {
    const reqRow = db.prepare(`
      SELECT r.state, r.assigned_env_id, r.assigned_session_id, r.owner_generation, i.status AS inv_status
      FROM bot_home_requests r
      LEFT JOIN bot_home_invocations i ON i.invocation_id = r.invocation_id
      WHERE r.request_id = ?
    `).get(requestId) as {
      state: string
      assigned_env_id: string | null
      assigned_session_id: string | null
      owner_generation: number | null
      inv_status: string | null
    } | undefined
    if (!reqRow) {
      throw ownershipError('not_found', `Request ${requestId} not found.`)
    }
    if (!isLiveRequestState(reqRow.state) || !isLiveInvocationState(reqRow.inv_status)) {
      throw ownershipError('handoff_rejected', `Request ${requestId} is no longer active (${reqRow.state}).`)
    }
    if (expectedOwner) {
      if (
        reqRow.assigned_session_id !== expectedOwner.sessionId
        || reqRow.assigned_env_id !== expectedOwner.environmentId
      ) {
        throw ownershipError(
          'handoff_rejected',
          `Session ${expectedOwner.environmentId}:${expectedOwner.sessionId} does not own request ${requestId}.`,
        )
      }
      if (
        expectedOwner.expectedGeneration !== undefined
        && Number(reqRow.owner_generation ?? 1) !== expectedOwner.expectedGeneration
      ) {
        throw ownershipError(
          'handoff_rejected',
          `Session ${expectedOwner.environmentId}:${expectedOwner.sessionId} holds stale ownership generation for request ${requestId}.`,
        )
      }
    }
    const res = db.prepare(`
      UPDATE bot_home_requests
      SET side_effect_recorded = 1, updated_at = ?
      WHERE request_id = ? AND state IN ('accepted', 'dispatched')
    `).run(now, requestId)
    if (res.changes !== 1) {
      throw ownershipError('failed_precondition', `Failed to persist side-effect fence for request ${requestId}.`)
    }
    return true
  })()
}

export function transferBotHomeRequestOwnership(params: {
  db: Database.Database
  homeId: BotHomeId
  environmentId: string
  requestId: string
  fromSessionId: string
  fromEnvironmentId?: string
  toSessionRef: QualifiedSessionRef
  reason: string
  actorSessionId?: string
  bootId?: string
}): { request: BotHomeRequest; transfer: BotHomeRequestTransfer } {
  const { db, homeId, environmentId, requestId, fromSessionId, fromEnvironmentId, toSessionRef, reason, actorSessionId, bootId } = params
  const now = new Date().toISOString()
  return db.transaction(() => {
    const reqRow = db.prepare(`
      SELECT r.*, i.status AS inv_status
      FROM bot_home_requests r
      LEFT JOIN bot_home_invocations i ON i.invocation_id = r.invocation_id
      WHERE r.request_id = ? AND r.home_id = ?
    `).get(requestId, homeId) as Record<string, unknown> | undefined
    if (!reqRow) throw ownershipError('foreign_reference', `Request ${requestId} does not belong to this Home.`)
    const current = mapRequestRow(reqRow)
    const invStatus = typeof reqRow.inv_status === 'string' ? reqRow.inv_status : null
    if (!isLiveRequestState(current.state) || !isLiveInvocationState(invStatus)) {
      throw ownershipError(
        'handoff_rejected',
        `Request ${requestId} is already ${!isLiveInvocationState(invStatus) ? invStatus : current.state}.`,
      )
    }
    const expectedFromEnv = fromEnvironmentId ?? environmentId
    if (
      !current.assignedSessionRef
      || current.assignedSessionRef.sessionId !== fromSessionId
      || current.assignedSessionRef.environmentId !== expectedFromEnv
    ) {
      throw ownershipError('handoff_rejected', `Session ${expectedFromEnv}:${fromSessionId} does not own request ${requestId}.`)
    }
    if (toSessionRef.environmentId !== environmentId) {
      throw ownershipError('foreign_reference', `Target environment ${toSessionRef.environmentId} does not match Bot Home environment ${environmentId}.`)
    }
    if ((current.transferHistory?.length ?? 0) >= 1) {
      throw ownershipError('already_transferred', `Request ${requestId} has already been transferred once.`)
    }
    if (current.sideEffectRecorded) {
      throw ownershipError('side_effect_recorded', `Request ${requestId} already recorded side effects and cannot be transferred.`)
    }
    const existingBotPost = db.prepare(`
      SELECT 1 FROM bot_home_entries WHERE request_id = ? AND home_id = ? AND author_kind = 'bot' LIMIT 1
    `).get(requestId, homeId)
    if (existingBotPost) {
      throw ownershipError('side_effect_recorded', `Request ${requestId} already posted to Home and cannot be transferred.`)
    }
    if (toSessionRef.sessionId === fromSessionId && toSessionRef.environmentId === expectedFromEnv) {
      throw ownershipError('invalid_argument', 'Cannot transfer request to the same session.')
    }
    const transfer: BotHomeRequestTransfer = {
      fromSessionId,
      toSessionId: toSessionRef.sessionId,
      fromEnvironmentId: current.assignedSessionRef.environmentId,
      toEnvironmentId: toSessionRef.environmentId,
      reason: reason.trim() || 'handoff',
      transferredAt: now,
      ...(actorSessionId ? { actorSessionId } : {}),
    }
    const history = [...(current.transferHistory ?? []), transfer]
    const nextGeneration = (current.ownerGeneration ?? 1) + 1
    const upd = db.prepare(`
      UPDATE bot_home_requests
      SET assigned_env_id = ?, assigned_session_id = ?, owner_generation = ?, transfer_history_json = ?, updated_at = ?
      WHERE request_id = ? AND home_id = ? AND assigned_env_id = ? AND assigned_session_id = ? AND side_effect_recorded = 0
        AND state IN ('accepted', 'dispatched')
    `).run(
      toSessionRef.environmentId,
      toSessionRef.sessionId,
      nextGeneration,
      JSON.stringify(history),
      now,
      requestId,
      homeId,
      expectedFromEnv,
      fromSessionId,
    )
    if (upd.changes !== 1) {
      throw ownershipError('handoff_rejected', `Request ${requestId} ownership changed during transfer.`)
    }
    db.prepare(`
      UPDATE bot_home_entries
      SET assigned_session_id = ?, updated_at = ?
      WHERE request_id = ? AND author_kind = 'user'
    `).run(toSessionRef.sessionId, now, requestId)
    if (current.invocationId) {
      const invUpd = db.prepare(`
        UPDATE bot_home_invocations
        SET status = 'running', dispatch_phase = 'claimed', session_env_id = ?, session_id = ?, writer_token = NULL, boot_id = COALESCE(?, boot_id), updated_at = ?
        WHERE invocation_id = ? AND status IN ('pending', 'running', 'suspended')
      `).run(toSessionRef.environmentId, toSessionRef.sessionId, bootId ?? null, now, current.invocationId)
      if (invUpd.changes !== 1) {
        throw ownershipError('handoff_rejected', `Invocation ${current.invocationId} is no longer active for transfer.`)
      }
    }
    const updated = db.prepare('SELECT * FROM bot_home_requests WHERE request_id = ?').get(requestId) as Record<string, unknown>
    return { request: mapRequestRow(updated), transfer }
  })()
}

export function claimBotHomeSuggestionLaunch(params: {
  db: Database.Database
  botId: string
  homeId: BotHomeId
  suggestionId: string
  clientMessageId?: string
  principal: BotHomePrincipal
  appendChange: (
    db: Database.Database,
    homeId: BotHomeId,
    botId: string,
    kind: BotHomeChangeEvent['kind'],
    entityId: string,
    payload: Omit<BotHomeChangeEvent, 'changeSeq' | 'homeId' | 'botId' | 'kind' | 'timestamp'>,
    timestamp: string,
  ) => BotHomeChangeEvent
}): {
  deduplicated: boolean
  suggestion: BotHomeSuggestionRecord
  sendResult?: BotHomeSendResult
  events: BotHomeChangeEvent[]
} {
  const { db, botId, homeId, suggestionId, principal, appendChange } = params
  const events: BotHomeChangeEvent[] = []
  const outcome = db.transaction(() => {
    const row = db.prepare('SELECT * FROM bot_home_suggestions WHERE suggestion_id = ? AND home_id = ?')
      .get(suggestionId, homeId) as Record<string, unknown> | undefined
    if (!row) {
      throw ownershipError('foreign_reference', `Suggestion ${suggestionId} does not belong to this Home.`)
    }
    const existing = mapSuggestionRow(row)
    if (existing.state === 'launched') {
      const existingReqRow = existing.launchedRequestId
        ? (db.prepare('SELECT * FROM bot_home_requests WHERE request_id = ?').get(existing.launchedRequestId) as Record<string, unknown> | undefined)
        : undefined
      if (existingReqRow) {
        const req = mapRequestRow(existingReqRow)
        const entryRow = db.prepare('SELECT * FROM bot_home_entries WHERE request_id = ? AND author_kind = ?')
          .get(req.requestId, 'user') as Record<string, unknown> | undefined
        const taskRow = req.taskId
          ? (db.prepare('SELECT * FROM bot_home_tasks WHERE task_id = ?').get(req.taskId) as Record<string, unknown> | undefined)
          : undefined
        const invRow = req.invocationId
          ? (db.prepare('SELECT * FROM bot_home_invocations WHERE invocation_id = ?').get(req.invocationId) as Record<string, unknown> | undefined)
          : undefined
        if (entryRow && taskRow && invRow) {
          return {
            deduplicated: true,
            suggestion: existing,
            sendResult: {
              accepted: true,
              deduplicated: true,
              request: req,
              entry: mapEntryRow(entryRow),
              task: mapTaskRow(taskRow),
              invocation: mapInvocationRow(invRow),
            },
          }
        }
      }
      return { deduplicated: true, suggestion: existing }
    }

    const now = new Date().toISOString()
    const requestId = `req_${randomUUID()}`
    const upd = db.prepare(`
      UPDATE bot_home_suggestions
      SET state = 'launched', launched_request_id = ?, launched_by = ?, launched_at = ?
      WHERE suggestion_id = ? AND home_id = ? AND state = 'pending'
    `).run(requestId, principal.principalId, now, existing.suggestionId, homeId)

    if (upd.changes !== 1) {
      const latest = mapSuggestionRow(
        db.prepare('SELECT * FROM bot_home_suggestions WHERE suggestion_id = ?').get(existing.suggestionId) as Record<string, unknown>,
      )
      return { deduplicated: true, suggestion: latest }
    }

    const clientMessageId = params.clientMessageId?.trim() || `suggestion:${existing.suggestionId}`
    const text = existing.prompt
    const inputHash = createHash('sha256').update(JSON.stringify({
      text,
      attachments: [],
      replyToEntryId: existing.entryId,
      quoteText: null,
      source: 'task_suggestion',
      newContext: false,
      suggestionId: existing.suggestionId,
      originEntryId: existing.entryId,
    })).digest('hex')

    const entryId = `entry_${randomUUID()}`
    const taskId = `task_${randomUUID()}`
    const invocationId = `inv_${randomUUID()}`
    const maxPosRow = db.prepare('SELECT COALESCE(MAX(position), 0) AS pos FROM bot_home_entries WHERE home_id = ?')
      .get(homeId) as { pos: number }
    const position = maxPosRow.pos + 1
    const entryPayload: Record<string, unknown> = { source: 'task_suggestion' }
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
      homeId,
      botId,
      originRequestId: requestId,
      goal: text.trim().slice(0, 240) || existing.title,
      status: 'open',
      ...taskState,
      createdAt: now,
      updatedAt: now,
    }
    const entry: BotHomeEntry = {
      entryId,
      homeId,
      botId,
      position,
      revision: 1,
      changeSeq: 0,
      authorKind: 'user',
      authorId: principal.principalId,
      requestId,
      replyToEntryId: existing.entryId,
      source: 'task_suggestion',
      taskId,
      invocationId,
      status: 'completed',
      text,
      createdAt: now,
      updatedAt: now,
    }
    const invocation: BotInvocationRecord = {
      invocationId,
      homeId,
      botId,
      taskId,
      kind: 'router',
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    }
    const request: BotHomeRequest = {
      requestId,
      homeId,
      botId,
      principalId: principal.principalId,
      clientMessageId,
      inputHash,
      text,
      replyToEntryId: existing.entryId,
      source: 'task_suggestion',
      suggestionId: existing.suggestionId,
      originEntryId: existing.entryId,
      trustedDirectUser: true,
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
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, 'task_suggestion', 0, ?, ?, 1, 1, ?, ?, 'accepted', ?, ?)
    `).run(
      requestId,
      homeId,
      botId,
      principal.principalId,
      clientMessageId,
      inputHash,
      text,
      existing.entryId,
      existing.suggestionId,
      existing.entryId,
      invocationId,
      taskId,
      now,
      now,
    )
    db.prepare(`
      INSERT INTO bot_home_tasks (task_id, home_id, bot_id, origin_request_id, goal, status, state_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(taskId, homeId, botId, requestId, task.goal, task.status, JSON.stringify(taskState), now, now)
    db.prepare(`
      INSERT INTO bot_home_invocations (
        invocation_id, home_id, bot_id, task_id, kind, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'router', 'pending', ?, ?)
    `).run(invocationId, homeId, botId, taskId, now, now)
    db.prepare(`
      INSERT INTO bot_home_entries (
        entry_id, home_id, bot_id, position, revision, change_seq, author_kind, author_id,
        request_id, reply_to_entry_id, task_id, invocation_id, status, text, payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 1, 0, 'user', ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?)
    `).run(
      entryId,
      homeId,
      botId,
      position,
      principal.principalId,
      requestId,
      existing.entryId,
      taskId,
      invocationId,
      text,
      JSON.stringify(entryPayload),
      now,
      now,
    )

    const entryChange = appendChange(db, homeId, botId, 'entry_upsert', entryId, { entry }, now)
    db.prepare('UPDATE bot_home_entries SET change_seq = ? WHERE entry_id = ?').run(entryChange.changeSeq, entryId)
    entry.changeSeq = entryChange.changeSeq
    events.push(entryChange)

    events.push(appendChange(db, homeId, botId, 'task_upsert', taskId, { task }, now))

    const latest = mapSuggestionRow(
      db.prepare('SELECT * FROM bot_home_suggestions WHERE suggestion_id = ?').get(existing.suggestionId) as Record<string, unknown>,
    )
    events.push(appendChange(db, homeId, botId, 'suggestion_upsert', latest.suggestionId, { suggestion: latest }, now))

    return {
      deduplicated: false,
      suggestion: latest,
      sendResult: {
        accepted: true,
        deduplicated: false,
        request,
        entry,
        task,
        invocation,
      },
    }
  })()

  return { ...outcome, events }
}
