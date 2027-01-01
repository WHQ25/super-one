import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type {
  BotHomeChangeEvent,
  BotHomeEntry,
  BotHomeErrorCode,
  BotHomeId,
  BotHomePostInput,
  BotHomePostResult,
  BotHomeSuggestionRecord,
  BotHomeWidgetPayload,
} from '@superone/shared/bot-home'
import { mapEntryRow, mapSuggestionRow } from '../db/db-bot-home'

function postError(code: BotHomeErrorCode, message: string): Error & { code: BotHomeErrorCode } {
  return Object.assign(new Error(message), { code })
}

function hashPostPayload(input: {
  readyToSettle?: boolean
  requestId: string | null
  replyToEntryId?: string
  authorKind: 'bot' | 'system'
  text: string
  widgets: Array<Omit<BotHomeWidgetPayload, 'id'>>
  artifacts?: BotHomePostInput['artifacts']
  appView?: BotHomePostInput['appView']
}): string {
  const normalized = JSON.stringify({
    requestId: input.requestId,
    replyToEntryId: input.replyToEntryId ?? null,
    authorKind: input.authorKind,
    ...(input.readyToSettle ? { readyToSettle: true } : {}),
    text: input.text,
    widgets: input.widgets,
    artifacts: input.artifacts ?? [],
    appView: input.appView ?? null,
  })
  return createHash('sha256').update(normalized).digest('hex')
}

function extractTaskSuggestionPayload(
  widgets: readonly BotHomeWidgetPayload[],
  homeId: BotHomeId,
  postKey?: string,
): { suggestionId: string; title: string; tldr: string; prompt: string; cwd?: string } | null {
  const widget = widgets[0]
  if (!widget || widget.template !== '@native/ui/task-suggestion') return null
  const data = widget.data && typeof widget.data === 'object' && !Array.isArray(widget.data)
    ? (widget.data as Record<string, unknown>)
    : null
  const title = typeof data?.title === 'string' ? data.title.trim() : ''
  const tldr = typeof data?.tldr === 'string' ? data.tldr.trim() : ''
  const prompt = typeof data?.prompt === 'string' ? data.prompt.trim() : ''
  const cwd = typeof data?.cwd === 'string' && data.cwd.trim() ? data.cwd.trim() : undefined
  if (!title || !tldr || !prompt) {
    throw postError('invalid_argument', '@native/ui/task-suggestion requires title, tldr, and prompt.')
  }
  const suggestionId = postKey
    ? `sug_${createHash('sha256').update(`${homeId}\0${postKey}`).digest('hex').slice(0, 24)}`
    : `sug_${randomUUID()}`
  return { suggestionId, title, tldr, prompt, ...(cwd ? { cwd } : {}) }
}

export function lookupBotHomePostByKey(
  db: Database.Database,
  homeId: BotHomeId,
  postKey: string,
): { entry: BotHomeEntry; requestId: string | null; payloadHash: string | null } | null {
  const row = db.prepare('SELECT * FROM bot_home_entries WHERE home_id = ? AND post_key = ?')
    .get(homeId, postKey) as Record<string, unknown> | undefined
  if (!row) return null
  return {
    entry: mapEntryRow(row),
    requestId: row.request_id ? String(row.request_id) : null,
    payloadHash: row.post_payload_hash ? String(row.post_payload_hash) : null,
  }
}

export function commitBotHomePost(params: {
  db: Database.Database
  botId: string
  homeId: BotHomeId
  environmentId: string
  input: BotHomePostInput
  appendChange: (
    db: Database.Database,
    homeId: BotHomeId,
    botId: string,
    kind: BotHomeChangeEvent['kind'],
    entityId: string,
    payload: Omit<BotHomeChangeEvent, 'changeSeq' | 'homeId' | 'botId' | 'kind' | 'timestamp'>,
    timestamp: string,
  ) => BotHomeChangeEvent
}): { result: BotHomePostResult; changes: BotHomeChangeEvent[]; suggestion?: BotHomeSuggestionRecord } {
  const { db, botId, homeId, environmentId, input, appendChange } = params
  const text = typeof input.text === 'string' ? input.text : ''
  const rawWidgets: Array<Omit<BotHomeWidgetPayload, 'id'> & { id?: string }> = []
  if (input.widget) rawWidgets.push(input.widget)
  if (input.widgets?.length) rawWidgets.push(...input.widgets)

  if (rawWidgets.length > 1) {
    throw postError('invalid_argument', 'A Home post may include at most one rich widget item.')
  }
  const appView = input.appView
  if (rawWidgets.length > 0 && appView) {
    throw postError('invalid_argument', 'A Home post may include either a widget or an appView, not both.')
  }
  const authorKind = input.authorKind ?? 'bot'
  const authorId = input.authorId ?? botId
  const postKey = input.postKey?.trim() || undefined

  const widgets: BotHomeWidgetPayload[] = rawWidgets.map((w) => ({
    ...w,
    id: w.id?.trim() || `widget_${randomUUID()}`,
  }))
  const suggestionSpec = extractTaskSuggestionPayload(widgets, homeId, postKey)
  if (suggestionSpec && widgets[0]) {
    widgets[0] = {
      ...widgets[0],
      suggestionId: suggestionSpec.suggestionId,
      data: {
        title: suggestionSpec.title,
        tldr: suggestionSpec.tldr,
        prompt: suggestionSpec.prompt,
        ...(suggestionSpec.cwd ? { cwd: suggestionSpec.cwd } : {}),
        suggestionId: suggestionSpec.suggestionId,
        botId,
      },
    }
  }
  const artifacts = input.artifacts?.length ? input.artifacts : undefined
  if (!text.trim() && widgets.length === 0 && !artifacts?.length && !appView) {
    throw postError('invalid_argument', 'A Home post requires non-empty text, widget, artifact, or appView.')
  }

  const payloadHash = input.payloadHash?.trim() || hashPostPayload({
    readyToSettle: input.readyToSettle,
    requestId: input.requestId ?? null,
    replyToEntryId: input.replyToEntryId,
    authorKind,
    text,
    widgets: widgets.map(({ id: _id, ...rest }) => rest),
    artifacts,
    appView,
  })

  const changes: BotHomeChangeEvent[] = []
  let committedSuggestion: BotHomeSuggestionRecord | undefined
  const result = db.transaction((): BotHomePostResult => {
    if (postKey) {
      const existingRow = db.prepare('SELECT * FROM bot_home_entries WHERE home_id = ? AND post_key = ?')
        .get(homeId, postKey) as Record<string, unknown> | undefined
      if (existingRow) {
        const existingRequestId = existingRow.request_id ? String(existingRow.request_id) : null
        const existingHash = existingRow.post_payload_hash ? String(existingRow.post_payload_hash) : null
        if (existingRequestId !== (input.requestId ?? null) || (existingHash && existingHash !== payloadHash)) {
          throw postError('conflict', `postKey ${postKey} was already used for a different request or payload.`)
        }
        const entry = mapEntryRow(existingRow)
        const existingSugId = entry.widgets?.[0]?.suggestionId
        if (existingSugId) {
          const sugRow = db.prepare('SELECT * FROM bot_home_suggestions WHERE suggestion_id = ? AND home_id = ?')
            .get(existingSugId, homeId) as Record<string, unknown> | undefined
          if (sugRow) committedSuggestion = mapSuggestionRow(sugRow)
        }
        return { entry, deduplicated: true }
      }
    }

    if (input.replyToEntryId) {
      const replyRow = db.prepare('SELECT entry_id FROM bot_home_entries WHERE entry_id = ? AND home_id = ?')
        .get(input.replyToEntryId, homeId)
      if (!replyRow) {
        throw postError('foreign_reference', `Reply target ${input.replyToEntryId} does not belong to this Home.`)
      }
    }

    const sessionActorId = input.expectedSessionId ?? input.sourceRef?.sessionId
    const sessionActorEnvId = input.expectedEnvironmentId ?? input.sourceRef?.environmentId

    if (input.requestId) {
      const reqRow = db.prepare(`
        SELECT r.home_id, r.state, r.assigned_env_id, r.assigned_session_id, i.status AS inv_status
        FROM bot_home_requests r
        LEFT JOIN bot_home_invocations i ON i.invocation_id = r.invocation_id
        WHERE r.request_id = ?
      `).get(input.requestId) as {
        home_id: string
        state: string
        assigned_env_id: string | null
        assigned_session_id: string | null
        inv_status: string | null
      } | undefined
      if (!reqRow || reqRow.home_id !== homeId) {
        throw postError('foreign_reference', `Request ${input.requestId} does not belong to this Home.`)
      }
      const isLiveRequest = reqRow.state === 'accepted' || reqRow.state === 'dispatched'
      const isLiveInvocation = reqRow.inv_status === null
        || reqRow.inv_status === 'pending'
        || reqRow.inv_status === 'running'
        || reqRow.inv_status === 'suspended'
      if (!isLiveRequest || !isLiveInvocation) {
        throw postError(
          'handoff_rejected',
          `Request ${input.requestId} is terminal (${!isLiveInvocation ? reqRow.inv_status : reqRow.state}) and cannot accept new posts.`,
        )
      }
      if (sessionActorId) {
        if (reqRow.assigned_session_id && reqRow.assigned_session_id !== sessionActorId) {
          throw postError('handoff_rejected', `Session ${sessionActorId} no longer owns request ${input.requestId}.`)
        }
        const expectedEnv = sessionActorEnvId ?? environmentId
        if (reqRow.assigned_env_id && reqRow.assigned_env_id !== expectedEnv) {
          throw postError('handoff_rejected', `Environment ${expectedEnv} does not own request ${input.requestId}.`)
        }
      } else if (authorKind !== 'system' && reqRow.assigned_session_id) {
        throw postError('handoff_rejected', `Direct Behavior post cannot write to request ${input.requestId} after session assignment.`)
      }
    } else if (sessionActorEnvId && sessionActorEnvId !== environmentId) {
      throw postError('foreign_reference', `Environment ${sessionActorEnvId} does not match Bot Home environment ${environmentId}.`)
    }

    const now = new Date().toISOString()
    if (input.expectedSessionId && authorKind === 'bot' && environmentId === 'local') {
      db.prepare(`
        UPDATE bot_session_roles SET ready_to_settle_at = ?
        WHERE bot_id = ? AND session_id = ? AND role = 'home' AND settled_at IS NULL
      `).run(input.readyToSettle === true ? now : null, botId, input.expectedSessionId)
    }
    const entryId = `entry_${randomUUID()}`
    const maxPosRow = db.prepare('SELECT COALESCE(MAX(position), 0) AS pos FROM bot_home_entries WHERE home_id = ?')
      .get(homeId) as { pos: number }
    const position = maxPosRow.pos + 1
    const payload: Record<string, unknown> = {}
    if (widgets.length) payload.widgets = widgets
    if (artifacts?.length) payload.artifacts = artifacts
    if (appView) payload.appView = appView
    if (input.sourceRef?.role) payload.sourceRole = input.sourceRef.role

    const entry: BotHomeEntry = {
      entryId,
      homeId,
      botId,
      position,
      revision: 1,
      changeSeq: 0,
      authorKind,
      authorId,
      requestId: input.requestId ?? null,
      ...(input.replyToEntryId ? { replyToEntryId: input.replyToEntryId } : {}),
      ...(postKey ? { postKey } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.invocationId ? { invocationId: input.invocationId } : {}),
      status: 'completed',
      text,
      ...(widgets.length ? { widgets } : {}),
      ...(artifacts?.length ? { artifacts } : {}),
      ...(appView ? { appView } : {}),
      ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
      createdAt: now,
      updatedAt: now,
    }

    db.prepare(`
      INSERT INTO bot_home_entries (
        entry_id, home_id, bot_id, position, revision, change_seq, author_kind, author_id,
        request_id, reply_to_entry_id, post_key, post_payload_hash, task_id, invocation_id, status, text, payload_json,
        source_env_id, source_session_id, source_message_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entryId,
      homeId,
      botId,
      position,
      authorKind,
      authorId,
      entry.requestId,
      entry.replyToEntryId ?? null,
      postKey ?? null,
      payloadHash,
      entry.taskId ?? null,
      entry.invocationId ?? null,
      text,
      Object.keys(payload).length ? JSON.stringify(payload) : null,
      input.sourceRef?.environmentId ?? null,
      input.sourceRef?.sessionId ?? null,
      input.sourceRef?.messageId ?? null,
      now,
      now,
    )
    if (input.requestId && authorKind !== 'system') {
      db.prepare('UPDATE bot_home_requests SET side_effect_recorded = 1, updated_at = ? WHERE request_id = ?')
        .run(now, input.requestId)
    }
    const entryChange = appendChange(db, homeId, botId, 'entry_upsert', entryId, { entry }, now)
    db.prepare('UPDATE bot_home_entries SET change_seq = ? WHERE entry_id = ?').run(entryChange.changeSeq, entryId)
    entry.changeSeq = entryChange.changeSeq
    changes.push(entryChange)

    if (suggestionSpec) {
      db.prepare(`
        INSERT INTO bot_home_suggestions (
          suggestion_id, home_id, bot_id, entry_id, source_env_id, source_session_id,
          title, tldr, prompt, cwd, state, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `).run(
        suggestionSpec.suggestionId,
        homeId,
        botId,
        entryId,
        input.sourceRef?.environmentId ?? environmentId,
        input.sourceRef?.sessionId ?? null,
        suggestionSpec.title,
        suggestionSpec.tldr,
        suggestionSpec.prompt,
        suggestionSpec.cwd ?? null,
        now,
      )
      const savedSug = mapSuggestionRow(
        db.prepare('SELECT * FROM bot_home_suggestions WHERE suggestion_id = ? AND home_id = ?')
          .get(suggestionSpec.suggestionId, homeId) as Record<string, unknown>,
      )
      committedSuggestion = savedSug
      const sugChange = appendChange(db, homeId, botId, 'suggestion_upsert', savedSug.suggestionId, { suggestion: savedSug }, now)
      changes.push(sugChange)
    }

    return { entry, deduplicated: false }
  })()

  return { result, changes, ...(committedSuggestion ? { suggestion: committedSuggestion } : {}) }
}
