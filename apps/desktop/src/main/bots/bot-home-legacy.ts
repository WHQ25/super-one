import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  asBotHomeId,
  type BotHomeChangeEvent,
  type BotHomeEntry,
  type BotHomeEntrySourceRef,
  type BotHomeId,
} from '@superone/shared/bot-home'
import { type BotHomeRow } from '../db/db-bot-home'

import type { LegacyHomeMigrationInput, BotHomeHostContext } from './bot-home-store'

export function importLegacyHome(
  input: LegacyHomeMigrationInput,
  db: Database.Database,
  bot: BotHomeHostContext,
  homeRow: BotHomeRow,
  appendChange: (
    db: Database.Database,
    homeId: BotHomeId,
    botId: string,
    kind: BotHomeChangeEvent['kind'],
    entityId: string,
    payload: Partial<BotHomeChangeEvent>,
    timestamp: string,
  ) => BotHomeChangeEvent,
) {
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
      const change = appendChange(db, homeRow.homeId, bot.botId, 'entry_upsert', entryId, { entry }, msg.createdAt)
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
