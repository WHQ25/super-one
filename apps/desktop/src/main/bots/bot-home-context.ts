import { getDb } from '../db/database'
import { parseMessageContent } from '../session/session-repo'
import type { BotHomeService, LegacyHomeMessageInput } from './bot-home-service'

interface PendingHomeContextItem {
  id: string
  kind: 'message' | 'effect' | 'interaction'
  role?: string
  summary: string
  position?: number
}

function summarizeEntryPayload(payloadJson: string | null): string {
  if (!payloadJson) return ''
  try {
    const payload = JSON.parse(payloadJson) as {
      widgets?: Array<{ title?: string; template?: string }>
      artifacts?: Array<{ name?: string; path?: string; kind?: string }>
    }
    const parts: string[] = []
    if (Array.isArray(payload.widgets)) {
      for (const w of payload.widgets) {
        parts.push(`[widget: ${w.title || w.template || 'card'}]`)
      }
    }
    if (Array.isArray(payload.artifacts)) {
      for (const a of payload.artifacts) {
        parts.push(`[artifact: ${a.name || a.path || a.kind || 'file'}]`)
      }
    }
    return parts.join(' ')
  } catch {
    return ''
  }
}

function summarizeAnswerJson(answerJson: string | null): string {
  if (!answerJson) return ''
  try {
    const parsed = JSON.parse(answerJson) as unknown
    if (typeof parsed === 'string') return parsed.trim().slice(0, 200)
    return JSON.stringify(parsed).slice(0, 200)
  } catch {
    return answerJson.trim().slice(0, 200)
  }
}

export function listPendingContextForSession(input: {
  botId: string
  sessionId: string
  currentInvocationId?: string
  currentEntryId?: string
  currentReplyEntryId?: string
  limit?: number
}): PendingHomeContextItem[] {
  const db = getDb()
  const limit = Math.max(1, Math.min(40, input.limit ?? 40))
  const syncRow = db
    .prepare(
      `
    SELECT MAX(e.position) AS pos, MAX(e.created_at) AS synced_at
    FROM bot_home_entries e
    WHERE e.bot_id = ?
      AND e.status = 'completed'
      AND (
        e.source_session_id = ?
        OR e.invocation_id IN (
          SELECT i.invocation_id FROM bot_home_invocations i
          WHERE i.bot_id = ? AND i.session_id = ? AND i.invocation_id <> ?
        )
      )
  `,
    )
    .get(input.botId, input.sessionId, input.botId, input.sessionId, input.currentInvocationId ?? '') as
    { pos?: number | null; synced_at?: string | null } | undefined
  if (syncRow?.pos == null) return []
  const entryRows = db
    .prepare(
      `
    SELECT e.entry_id, e.position, e.author_kind, e.text, e.payload_json, e.created_at
    FROM bot_home_entries e
    WHERE e.bot_id = ?
      AND e.position > ?
      AND e.status = 'completed'
      AND e.entry_id <> ?
      AND e.entry_id <> ?
      AND COALESCE(e.invocation_id, '') <> ?
      AND NOT EXISTS (
        SELECT 1 FROM bot_home_invocations i
        WHERE i.invocation_id = e.invocation_id
          AND i.session_id = ?
      )
    ORDER BY e.position DESC
    LIMIT ?
  `,
    )
    .all(
      input.botId,
      syncRow.pos,
      input.currentEntryId ?? '',
      input.currentReplyEntryId ?? '',
      input.currentInvocationId ?? '',
      input.sessionId,
      limit,
    ) as Array<{
    entry_id: string
    position: number
    author_kind: string
    text: string
    payload_json: string | null
    created_at: string
  }>

  const entries: Array<PendingHomeContextItem & { sortAt: string }> = []
  for (const row of entryRows.reverse()) {
    const role = row.author_kind === 'user' ? 'user' : row.author_kind === 'system' ? 'system' : 'assistant'
    const text = row.text.trim().slice(0, 600)
    const extra = summarizeEntryPayload(row.payload_json)
    const body = [text, extra].filter(Boolean).join(' ')
    if (!body) continue
    entries.push({
      id: row.entry_id,
      kind: 'message',
      role,
      summary: `${role}: ${body}`,
      position: row.position,
      sortAt: row.created_at,
    })
  }

  if (syncRow.synced_at) {
    const interactionRows = db
      .prepare(
        `
      SELECT question_id, prompt, answer_json, COALESCE(settled_at, created_at) AS done_at
      FROM bot_home_interactions
      WHERE bot_id = ?
        AND state = 'answered'
        AND owner_id <> ?
        AND COALESCE(settled_at, created_at) > ?
      ORDER BY done_at DESC
      LIMIT ?
    `,
      )
      .all(input.botId, input.sessionId, syncRow.synced_at, limit) as Array<{
      question_id: string
      prompt: string
      answer_json: string | null
      done_at: string
    }>
    for (const row of interactionRows.reverse()) {
      const answer = summarizeAnswerJson(row.answer_json)
      entries.push({
        id: row.question_id,
        kind: 'interaction',
        summary: `Q&A: ${row.prompt.trim().slice(0, 200)} -> ${answer || '(answered)'}`,
        sortAt: row.done_at,
      })
    }
  }

  entries.sort((a, b) => a.sortAt.localeCompare(b.sortAt) || (a.position ?? 0) - (b.position ?? 0))
  return entries.slice(-limit).map(({ sortAt: _sortAt, ...item }) => item)
}

export function formatPendingContext(items: readonly PendingHomeContextItem[]): string {
  if (items.length === 0) return ''
  return [
    '<superone-bot-home-context>',
    'Selected Bot Home entries referenced for this request:',
    ...items.map((item) => `- ${item.summary}`),
    '</superone-bot-home-context>',
  ].join('\n')
}

export function buildSelectedHomeContext(input: {
  botId: string
  contextIds?: readonly string[]
  quoteText?: string
  replyToEntryId?: string
}): string {
  const ids = [...new Set([...(input.contextIds ?? []), ...(input.replyToEntryId ? [input.replyToEntryId] : [])])]
    .filter((id) => typeof id === 'string' && id.trim().length > 0)
  if (ids.length === 0 && !input.quoteText?.trim()) return ''
  const db = getDb()
  const lines: string[] = []
  if (ids.length > 0) {
    const placeholders = ids.map(() => '?').join(', ')
    const rows = db.prepare(`
      SELECT entry_id, author_kind, text, payload_json
      FROM bot_home_entries
      WHERE bot_id = ? AND entry_id IN (${placeholders})
      ORDER BY position ASC
    `).all(input.botId, ...ids) as Array<{
      entry_id: string
      author_kind: string
      text: string
      payload_json: string | null
    }>
    for (const row of rows) {
      const role = row.author_kind === 'user' ? 'user' : row.author_kind === 'system' ? 'system' : 'bot'
      const text = row.text.trim().slice(0, 800)
      const extra = summarizeEntryPayload(row.payload_json)
      const body = [text, extra].filter(Boolean).join(' ')
      if (body) lines.push(`- [${row.entry_id}] ${role}: ${body}`)
    }
  }
  if (input.quoteText?.trim()) {
    lines.push(`- Quoted excerpt${input.replyToEntryId ? ` (${input.replyToEntryId})` : ''}: "${input.quoteText.trim().slice(0, 600)}"`)
  }
  if (lines.length === 0) return ''
  return [
    '<superone-bot-home-context>',
    'Referenced Bot Home context for this request (do not assume unrelated Home sessions):',
    ...lines,
    '</superone-bot-home-context>',
  ].join('\n')
}

function extractChatMessageText(rawContent: string): string {
  let structured = false
  try {
    const parsed = parseMessageContent(rawContent)
    if (Array.isArray(parsed.content)) {
      structured = true
      const parts: string[] = []
      for (const block of parsed.content) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          parts.push(block.text)
        }
      }
      if (parts.length > 0) return parts.join('\n')
      if (parsed.attachments?.length) {
        return parsed.attachments.map((a) => `[Attachment: ${a.name || a.originalPath || 'image'}]`).join('\n')
      }
      return ''
    }
  } catch {
    /* Try the next legacy payload representation. */
  }
  if (structured) return ''
  try {
    const parsed = JSON.parse(rawContent) as { text?: unknown; content?: unknown } | string
    if (typeof parsed === 'string') return parsed
    if (typeof parsed?.text === 'string') return parsed.text
    if (typeof parsed?.content === 'string') return parsed.content
    return ''
  } catch {
    /* Try the next legacy payload representation. */
  }
  return rawContent
}

export function migrateLegacyBotHome(botId: string, homeService: Pick<BotHomeService, 'migrateLegacyHomeSessions'>): void {
  const db = getDb()
  const hasSessions = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get()
  const hasMessages = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chat_messages'").get()
  if (!hasSessions || !hasMessages) return
  const hasRoleTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_session_roles'").get(),
  )
  const hasReqTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_home_requests'").get(),
  )
  const roleBySession = new Map<string, string>()
  if (hasRoleTable) {
    const roleRows = db.prepare('SELECT session_id, created_at FROM bot_session_roles WHERE bot_id = ?').all(botId) as Array<{
      session_id: string
      created_at: string
    }>
    for (const r of roleRows) roleBySession.set(r.session_id, r.created_at)
  }
  const firstReqAt = hasReqTable
    ? ((
        db.prepare('SELECT MIN(created_at) AS min_at FROM bot_home_requests WHERE bot_id = ?').get(botId) as
          { min_at?: string | null } | undefined
      )?.min_at ?? null)
    : null
  const knownClientIds = new Set<string>()
  if (hasReqTable) {
    const reqRows = db.prepare('SELECT client_message_id FROM bot_home_requests WHERE bot_id = ?').all(botId) as Array<{
      client_message_id: string
    }>
    for (const r of reqRows) knownClientIds.add(r.client_message_id)
  }
  const sessions = db
    .prepare(
      `
    SELECT id FROM sessions
    WHERE bot_id = ? AND bot_role = 'home'
    ORDER BY created_at ASC
  `,
    )
    .all(botId) as Array<{ id: string }>
  if (!sessions.length) return
  const messages: LegacyHomeMessageInput[] = []
  const msgStmt = db.prepare(`
    SELECT id, role, content_json, created_at FROM chat_messages
    WHERE session_id = ?
    ORDER BY sort_order ASC, created_at ASC
  `)
  for (const session of sessions) {
    const roleCreatedAt = roleBySession.get(session.id) ?? null
    const takeoverAt = roleCreatedAt && firstReqAt ? (roleCreatedAt < firstReqAt ? roleCreatedAt : firstReqAt) : roleCreatedAt
    const rows = msgStmt.all(session.id) as Array<{ id: string; role: string; content_json: string; created_at: string }>
    for (const row of rows) {
      if (knownClientIds.has(row.id)) continue
      if (takeoverAt && row.created_at && row.created_at >= takeoverAt) continue
      const text = extractChatMessageText(row.content_json)
      if (!text.trim()) continue
      const role = row.role === 'user' ? 'user' : row.role === 'system' ? 'system' : 'assistant'
      messages.push({
        environmentId: 'local',
        sessionId: session.id,
        messageId: row.id,
        role,
        text,
        createdAt: row.created_at || new Date().toISOString(),
        isPredecessorExcerpt: text.includes('<superone-continuation-excerpt>'),
      })
    }
  }
  if (messages.length > 0) {
    homeService.migrateLegacyHomeSessions({ botId, messages })
  }
}
