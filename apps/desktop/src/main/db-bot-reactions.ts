import { randomUUID } from 'node:crypto'
import type { BotMessageReaction } from '@superone/shared/bot'
import { getDb } from './database'

interface DbBotMessageReaction {
  id: string
  bot_id: string
  session_id: string
  message_id: string
  emoji: string
  message_excerpt: string | null
  created_at: string
}

function mapReaction(row: DbBotMessageReaction): BotMessageReaction {
  return {
    id: row.id,
    botId: row.bot_id,
    sessionId: row.session_id,
    messageId: row.message_id,
    emoji: row.emoji,
    ...(row.message_excerpt ? { messageExcerpt: row.message_excerpt } : {}),
    createdAt: row.created_at,
  }
}

function normalizeExcerpt(excerpt?: string): string | null {
  const trimmed = excerpt?.replace(/\s+/g, ' ').trim()
  if (!trimmed) return null
  return trimmed.length > 160 ? `${trimmed.slice(0, 159)}…` : trimmed
}

export function listSessionBotReactions(sessionId: string): BotMessageReaction[] {
  const rows = getDb()
    .prepare('SELECT * FROM bot_message_reactions WHERE session_id = ? ORDER BY created_at ASC, id ASC')
    .all(sessionId) as DbBotMessageReaction[]
  return rows.map(mapReaction)
}

export function listRecentBotReactionsForReview(
  botId: string,
  sessionId: string,
  limit = 20,
): BotMessageReaction[] {
  const db = getDb()
  const sessionRows = db
    .prepare('SELECT * FROM bot_message_reactions WHERE bot_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(botId, sessionId, limit) as DbBotMessageReaction[]
  if (sessionRows.length > 0) return sessionRows.reverse().map(mapReaction)
  const botRows = db
    .prepare('SELECT * FROM bot_message_reactions WHERE bot_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(botId, limit) as DbBotMessageReaction[]
  return botRows.reverse().map(mapReaction)
}

export function toggleBotMessageReaction(input: {
  botId: string
  sessionId: string
  messageId: string
  emoji: string
  messageExcerpt?: string
}): { added: boolean; reactions: BotMessageReaction[] } {
  const db = getDb()
  const added = db.transaction(() => {
    const existing = db
      .prepare('SELECT id FROM bot_message_reactions WHERE session_id = ? AND message_id = ? AND emoji = ?')
      .get(input.sessionId, input.messageId, input.emoji) as { id: string } | undefined
    if (existing) {
      db.prepare('DELETE FROM bot_message_reactions WHERE id = ?').run(existing.id)
      return false
    }
    db.prepare('DELETE FROM bot_message_reactions WHERE session_id = ? AND message_id = ?').run(
      input.sessionId,
      input.messageId,
    )
    db.prepare(
      `INSERT INTO bot_message_reactions (id, bot_id, session_id, message_id, emoji, message_excerpt, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      input.botId,
      input.sessionId,
      input.messageId,
      input.emoji,
      normalizeExcerpt(input.messageExcerpt),
      new Date().toISOString(),
    )
    return true
  })()
  return { added, reactions: listSessionBotReactions(input.sessionId) }
}
