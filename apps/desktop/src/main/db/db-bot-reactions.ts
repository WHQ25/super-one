import { randomUUID } from 'node:crypto'
import type { BotMessageReaction, BotReactionActorKind } from '@superone/shared/bot'
import { getDb } from './database'

interface DbBotMessageReaction {
  id: string
  bot_id: string
  session_id: string
  message_id: string
  emoji: string
  reactor_kind: BotReactionActorKind | null
  reactor_id: string | null
  reactor_name: string | null
  message_excerpt: string | null
  created_at: string
}

let reactionsChangedListener: ((sessionId: string) => void) | null = null

export function setReactionsChangedListener(listener: ((sessionId: string) => void) | null): void {
  reactionsChangedListener = listener
}

function mapReaction(row: DbBotMessageReaction): BotMessageReaction {
  const reactorKind: BotReactionActorKind = row.reactor_kind === 'bot' ? 'bot' : 'user'
  const reactorId = row.reactor_id || (reactorKind === 'user' ? 'user' : row.bot_id)
  return {
    id: row.id,
    botId: row.bot_id,
    sessionId: row.session_id,
    messageId: row.message_id,
    emoji: row.emoji,
    reactorKind,
    reactorId,
    ...(row.reactor_name ? { reactorName: row.reactor_name } : {}),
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
    .prepare(
      `SELECT * FROM bot_message_reactions
       WHERE bot_id = ? AND session_id = ? AND reactor_kind = 'user'
       ORDER BY created_at DESC LIMIT ?`,
    )
    .all(botId, sessionId, limit) as DbBotMessageReaction[]
  return sessionRows.reverse().map(mapReaction)
}

export function pendingReviewReactions(botId: string, limit = 50): BotMessageReaction[] {
  const rows = getDb().prepare(`
    SELECT r.* FROM bot_message_reactions r
    WHERE r.bot_id = ? AND r.reactor_kind = 'user' AND NOT EXISTS (
      SELECT 1 FROM bot_learning_records l WHERE l.record_id = 'reaction:' || r.id AND l.bot_id = r.bot_id
    ) ORDER BY r.created_at, r.id LIMIT ?
  `).all(botId, limit) as DbBotMessageReaction[]
  return rows.map(mapReaction)
}

export function toggleBotMessageReaction(input: {
  botId: string
  sessionId: string
  messageId: string
  emoji: string
  reactorKind?: BotReactionActorKind
  reactorId?: string
  reactorName?: string
  messageExcerpt?: string
  mode?: 'toggle' | 'set'
}): { added: boolean; reactions: BotMessageReaction[] } {
  const reactorKind: BotReactionActorKind = input.reactorKind === 'bot' ? 'bot' : 'user'
  const reactorId = input.reactorId?.trim() || (reactorKind === 'user' ? 'user' : input.botId)
  const reactorName = input.reactorName?.trim() || null
  const mode = input.mode ?? 'toggle'
  const db = getDb()
  const added = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT id, emoji FROM bot_message_reactions
         WHERE session_id = ? AND message_id = ? AND reactor_kind = ? AND reactor_id = ?`,
      )
      .get(input.sessionId, input.messageId, reactorKind, reactorId) as { id: string; emoji: string } | undefined
    if (existing && existing.emoji === input.emoji) {
      if (mode === 'set') return true
      db.prepare('DELETE FROM bot_message_reactions WHERE id = ?').run(existing.id)
      return false
    }
    if (existing) {
      db.prepare('DELETE FROM bot_message_reactions WHERE id = ?').run(existing.id)
    }
    db.prepare(
      `INSERT INTO bot_message_reactions
       (id, bot_id, session_id, message_id, emoji, reactor_kind, reactor_id, reactor_name, message_excerpt, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      input.botId,
      input.sessionId,
      input.messageId,
      input.emoji,
      reactorKind,
      reactorId,
      reactorName,
      normalizeExcerpt(input.messageExcerpt),
      new Date().toISOString(),
    )
    return true
  })()
  const reactions = listSessionBotReactions(input.sessionId)
  reactionsChangedListener?.(input.sessionId)
  return { added, reactions }
}
