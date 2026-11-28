import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { BOT_ROLES, readBotSpec, type BotRole, type BotRuntime, type BotSpec } from '@superone/shared/bot'
import { getDb } from './database'

/**
 * Bots on this desktop (docs/features/bots.md). A bot's home is a `projects`
 * row with `owner_bot_id` set, which no project list shows; its sessions carry
 * `bot_id` and `bot_role`. The Home Thread is never a stored pointer: it is the
 * bot's newest `bot_role = 'home'` session.
 *
 * The DDL lives here so the migration and the tests build the same schema.
 */
export function ensureBotsSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      is_main INTEGER NOT NULL DEFAULT 0,
      spec_json TEXT NOT NULL,
      home_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      paused_at TEXT,
      review_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bots_single_main ON bots(is_main) WHERE is_main = 1;
  `)
  const projectCols = db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>
  if (!projectCols.some((c) => c.name === 'owner_bot_id')) {
    db.exec('ALTER TABLE projects ADD COLUMN owner_bot_id TEXT')
  }
  const sessionCols = db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>
  if (!sessionCols.some((c) => c.name === 'bot_id')) db.exec('ALTER TABLE sessions ADD COLUMN bot_id TEXT')
  if (!sessionCols.some((c) => c.name === 'bot_role')) db.exec('ALTER TABLE sessions ADD COLUMN bot_role TEXT')
  if (!sessionCols.some((c) => c.name === 'bot_unread')) db.exec('ALTER TABLE sessions ADD COLUMN bot_unread INTEGER NOT NULL DEFAULT 0')
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_bot ON sessions(bot_id, bot_role, created_at DESC)')
}

/**
 * The one predicate that keeps bots out of project lists: bot homes are not
 * projects the user opened, and bot sessions are listed under their bot.
 * `projectAlias` / `sessionAlias` are the query's table aliases.
 */
export function notBotOwnedSql(aliases: { project?: string; session?: string }): string {
  const parts: string[] = []
  if (aliases.project) parts.push(`${aliases.project}.owner_bot_id IS NULL`)
  if (aliases.session) parts.push(`${aliases.session}.bot_id IS NULL`)
  return parts.join(' AND ')
}

export interface BotRow {
  id: string
  slug: string
  name: string
  isMain: boolean
  spec: BotSpec | null
  homeProjectId: string | null
  homePath: string | null
  pausedAt: string | null
  reviewEnabled: boolean
  createdAt: string
  updatedAt: string
}

interface DbBot {
  id: string
  slug: string
  name: string
  is_main: number
  spec_json: string
  home_project_id: string | null
  home_path: string | null
  paused_at: string | null
  review_enabled: number
  created_at: string
  updated_at: string
}

const SELECT_BOT = `
  SELECT b.*, p.path AS home_path
  FROM bots b
  LEFT JOIN projects p ON p.id = b.home_project_id`

function mapBot(row: DbBot): BotRow {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    isMain: row.is_main === 1,
    spec: readBotSpec(row.spec_json),
    homeProjectId: row.home_project_id,
    homePath: row.home_path,
    pausedAt: row.paused_at,
    reviewEnabled: row.review_enabled !== 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** Main bot first, then by creation. */
export function listBotRows(): BotRow[] {
  return (getDb().prepare(`${SELECT_BOT} ORDER BY b.is_main DESC, b.created_at ASC, b.id ASC`).all() as DbBot[]).map(mapBot)
}

export function getBotRow(id: string): BotRow | null {
  const row = getDb().prepare(`${SELECT_BOT} WHERE b.id = ?`).get(id) as DbBot | undefined
  return row ? mapBot(row) : null
}

export function getMainBotRow(): BotRow | null {
  const row = getDb().prepare(`${SELECT_BOT} WHERE b.is_main = 1`).get() as DbBot | undefined
  return row ? mapBot(row) : null
}

/** The bot whose home this project is. */
export function botIdForProjectPath(path: string): string | null {
  const row = getDb().prepare('SELECT owner_bot_id FROM projects WHERE path = ?').get(path) as { owner_bot_id: string | null } | undefined
  return row?.owner_bot_id ?? null
}

/**
 * Insert a bot and its home project in one transaction. The project keeps the
 * bot's name (`is_user_renamed`), so opening its folder never renames it.
 */
export function insertBotRow(input: { id: string; slug: string; name: string; isMain: boolean; spec: BotSpec; homePath: string }): BotRow {
  const db = getDb()
  const now = new Date().toISOString()
  db.transaction(() => {
    const existing = db.prepare('SELECT id FROM projects WHERE path = ?').get(input.homePath) as { id: string } | undefined
    const projectId = existing?.id ?? randomUUID()
    if (existing) {
      db.prepare('UPDATE projects SET owner_bot_id = ?, name = ?, is_user_renamed = 1, hidden_at = NULL WHERE id = ?').run(input.id, input.name, projectId)
    } else {
      db.prepare('INSERT INTO projects (id, path, name, added_at, is_user_renamed, owner_bot_id) VALUES (?, ?, ?, ?, 1, ?)')
        .run(projectId, input.homePath, input.name, now, input.id)
    }
    db.prepare(`
      INSERT INTO bots (id, slug, name, is_main, spec_json, home_project_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(input.id, input.slug, input.name, input.isMain ? 1 : 0, JSON.stringify(input.spec), projectId, now, now)
  })()
  return getBotRow(input.id)!
}

/** Write a confirmed definition; false when the row changed since `expectedUpdatedAt`. */
export function updateBotRow(id: string, input: { name: string; spec: BotSpec; expectedUpdatedAt?: string }): boolean {
  const db = getDb()
  const now = new Date().toISOString()
  const result = db.transaction(() => {
    const changed = db.prepare(`
      UPDATE bots SET name = ?, spec_json = ?, updated_at = ?
      WHERE id = ?${input.expectedUpdatedAt ? ' AND updated_at = ?' : ''}
    `).run(input.name, JSON.stringify(input.spec), now, id, ...(input.expectedUpdatedAt ? [input.expectedUpdatedAt] : []))
    if (changed.changes === 0) return false
    db.prepare('UPDATE projects SET name = ? WHERE owner_bot_id = ?').run(input.name, id)
    return true
  })()
  return result
}

export function setBotPaused(id: string, pausedAt: string | null): void {
  getDb().prepare('UPDATE bots SET paused_at = ? WHERE id = ?').run(pausedAt, id)
}

export function setBotReviewEnabled(id: string, enabled: boolean): void {
  getDb().prepare('UPDATE bots SET review_enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id)
}

/** Remove the bot, its home project and every session in it (cascade). Returns the removed session ids. */
export function deleteBotRow(id: string): string[] {
  const db = getDb()
  return db.transaction(() => {
    const sessions = (db.prepare('SELECT id FROM sessions WHERE bot_id = ?').all(id) as Array<{ id: string }>).map((row) => row.id)
    db.prepare('DELETE FROM sessions WHERE bot_id = ?').run(id)
    db.prepare('DELETE FROM projects WHERE owner_bot_id = ?').run(id)
    db.prepare('DELETE FROM bots WHERE id = ?').run(id)
    return sessions
  })()
}

// ─── Sessions ───

export interface BotSessionRef {
  botId: string
  role: BotRole
}

function parseRole(value: string | null): BotRole | null {
  return value && (BOT_ROLES as readonly string[]).includes(value) ? value as BotRole : null
}

export function botForSession(sessionId: string): BotSessionRef | null {
  const row = getDb().prepare('SELECT bot_id, bot_role FROM sessions WHERE id = ?').get(sessionId) as { bot_id: string | null; bot_role: string | null } | undefined
  const role = parseRole(row?.bot_role ?? null)
  return row?.bot_id && role ? { botId: row.bot_id, role } : null
}

export function markBotSession(sessionId: string, ref: BotSessionRef): void {
  getDb().prepare('UPDATE sessions SET bot_id = ?, bot_role = ? WHERE id = ?').run(ref.botId, ref.role, sessionId)
}

/** A new bot session opens on the bot's model, effort, account and ACP agent. */
export function seedBotSessionLaunch(sessionId: string, runtime: BotRuntime): void {
  getDb().prepare(`
    UPDATE sessions SET selected_model = ?, selected_effort = ?, api_provider_id = ?, acp_agent_id = ?
    WHERE id = ?
  `).run(runtime.model ?? null, runtime.effort ?? null, runtime.apiProviderId ?? null, runtime.acpAgentId ?? null, sessionId)
}

/** The bot's newest session in `role` (the Home Thread for `home`). */
export function newestBotSessionId(botId: string, role: BotRole): string | null {
  const row = getDb().prepare(`
    SELECT id FROM sessions WHERE bot_id = ? AND bot_role = ?
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(botId, role) as { id: string } | undefined
  return row?.id ?? null
}

/** Unread counts of every bot's current Home Thread. */
export function homeThreadUnread(): Map<string, { sessionId: string; unread: number }> {
  const rows = getDb().prepare(`
    SELECT s.bot_id, s.id, s.bot_unread FROM sessions s
    WHERE s.bot_role = 'home' AND s.bot_id IS NOT NULL
      AND s.id = (
        SELECT s2.id FROM sessions s2 WHERE s2.bot_id = s.bot_id AND s2.bot_role = 'home'
        ORDER BY s2.created_at DESC, s2.rowid DESC LIMIT 1
      )
  `).all() as Array<{ bot_id: string; id: string; bot_unread: number | null }>
  return new Map(rows.map((row) => [row.bot_id, { sessionId: row.id, unread: Number(row.bot_unread ?? 0) }]))
}

/** One more message the user has not seen in this Home Thread; false when the session is not one. */
export function incrementBotUnread(sessionId: string, by = 1): boolean {
  const result = getDb().prepare("UPDATE sessions SET bot_unread = COALESCE(bot_unread, 0) + ? WHERE id = ? AND bot_role = 'home'").run(by, sessionId)
  return result.changes > 0
}

/** Cleared where the read receipt is written, so desktop and phone clear it the same way. */
export function resetBotUnread(sessionId: string): boolean {
  const result = getDb().prepare('UPDATE sessions SET bot_unread = 0 WHERE id = ? AND COALESCE(bot_unread, 0) <> 0').run(sessionId)
  return result.changes > 0
}
