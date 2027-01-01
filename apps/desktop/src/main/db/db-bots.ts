import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { BOT_ROLES, extractReplyPreviewText, readBotSpec, type BotRole, type BotRuntime, type BotSpec } from '@superone/shared/bot'
import { getDb } from './database'
import { purgeBotHomeRows } from './db-bot-home'

/**
 * Bots on this desktop (docs/features/bots.md). A bot's home is a `projects`
 * row with `owner_bot_id` set, which no project list shows; its sessions carry
 * `bot_id` and `bot_role`. A bot can have several Home sessions. Its
 * visible conversation is stored separately in bot_home_entries.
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
    -- A deleted bot until it is restored or purged. Kept out of \`bots\` so nothing that reads
    -- bots sees it; the definition stays here, not in a file its sandbox could have written.
    CREATE TABLE IF NOT EXISTS deleted_bots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      spec_json TEXT NOT NULL,
      home_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      review_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      deleted_at TEXT NOT NULL
    );
    -- Work sessions detached when their bot was deleted. They are the user's now, but run in
    -- checkouts in the bot's home, so they go with it on a purge, even after a restore in between.
    CREATE TABLE IF NOT EXISTS bot_detached_work_sessions (
      bot_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      PRIMARY KEY (bot_id, session_id)
    );
  `)
  const projectCols = db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>
  if (!projectCols.some((c) => c.name === 'owner_bot_id')) {
    db.exec('ALTER TABLE projects ADD COLUMN owner_bot_id TEXT')
  }
  const sessionCols = db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>
  if (!sessionCols.some((c) => c.name === 'bot_id')) db.exec('ALTER TABLE sessions ADD COLUMN bot_id TEXT')
  if (!sessionCols.some((c) => c.name === 'bot_role')) db.exec('ALTER TABLE sessions ADD COLUMN bot_role TEXT')
  if (!sessionCols.some((c) => c.name === 'bot_unread')) db.exec('ALTER TABLE sessions ADD COLUMN bot_unread INTEGER NOT NULL DEFAULT 0')
  if (!sessionCols.some((c) => c.name === 'bot_control')) db.exec('ALTER TABLE sessions ADD COLUMN bot_control TEXT')
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_bot ON sessions(bot_id, bot_role)')
  // A bot's routines are automations in its home project (docs/features/bots.md §Working unattended).
  const automationCols = db.prepare('PRAGMA table_info(automations)').all() as Array<{ name: string }>
  if (automationCols.length) {
    if (!automationCols.some((c) => c.name === 'bot_id')) db.exec('ALTER TABLE automations ADD COLUMN bot_id TEXT')
    if (!automationCols.some((c) => c.name === 'run_target')) db.exec('ALTER TABLE automations ADD COLUMN run_target TEXT')
    if (!automationCols.some((c) => c.name === 'failure_count')) db.exec('ALTER TABLE automations ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0')
  }
  // A grant whose parent is a bot: the child shows the bot's chip and is held to its environment.
  const grantCols = db.prepare('PRAGMA table_info(session_collaboration_grants)').all() as Array<{ name: string }>
  if (grantCols.length && !grantCols.some((c) => c.name === 'parent_bot_id')) {
    db.exec('ALTER TABLE session_collaboration_grants ADD COLUMN parent_bot_id TEXT')
  }
  // Results of background runs, waiting to ride the next Home Thread turn.
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_digests (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      automation_id TEXT,
      run_session_id TEXT,
      status TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL,
      delivered_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_bot_digests_pending ON bot_digests(bot_id, delivered_at);
  `)
  // Sessions of a bot bound to a paired node: they live in that node's store.
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_node_sessions (
      environment_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      harness_id TEXT NOT NULL,
      home_path TEXT NOT NULL,
      unread INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, session_id)
    );
    CREATE INDEX IF NOT EXISTS idx_bot_node_sessions_bot ON bot_node_sessions(bot_id, role, environment_id);
  `)
  // What a node session is for within its role: the room of a `room` seat; null otherwise.
  const nodeSessionCols = db.prepare('PRAGMA table_info(bot_node_sessions)').all() as Array<{ name: string }>
  if (!nodeSessionCols.some((c) => c.name === 'scope')) db.exec('ALTER TABLE bot_node_sessions ADD COLUMN scope TEXT')
  // A sandbox bot's managed sandbox, by the name its definition gives it, and the node paired in it.
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_sandboxes (
      name TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      backend TEXT NOT NULL,
      port INTEGER NOT NULL,
      gui_port INTEGER,
      environment_id TEXT,
      connection_id TEXT,
      last_used_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      has_schedule INTEGER NOT NULL DEFAULT 0
    );
    -- User turns a Home Thread had at its last review, so the count survives a restart.
    CREATE TABLE IF NOT EXISTS bot_review_baselines (
      session_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      turns INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bot_node_routine_holds (
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      automation_id TEXT NOT NULL,
      PRIMARY KEY (bot_id, automation_id)
    );
    -- What of the user's the user let a bot reach. Kept beside the bot, never in its definition or its export.
    CREATE TABLE IF NOT EXISTS bot_grants (
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, kind, target)
    );
    CREATE TABLE IF NOT EXISTS bot_message_reactions (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      emoji TEXT NOT NULL,
      reactor_kind TEXT NOT NULL DEFAULT 'user',
      reactor_id TEXT NOT NULL DEFAULT 'user',
      reactor_name TEXT,
      message_excerpt TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(session_id, message_id, reactor_kind, reactor_id)
    );
    CREATE INDEX IF NOT EXISTS idx_bot_reactions_session ON bot_message_reactions(session_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_bot_reactions_bot ON bot_message_reactions(bot_id, created_at);
  `)
  // What a grant is called in the Bot Info tab (an app's or a device's name), kept so one whose target is gone can still be taken back.
  if (!hasColumn(db, 'bot_grants', 'label')) db.exec('ALTER TABLE bot_grants ADD COLUMN label TEXT')
  // Sandboxes recorded before the desktop remembered which have routines: each is asked the next time its node connects.
  if (!hasColumn(db, 'bot_sandboxes', 'has_schedule')) db.exec('ALTER TABLE bot_sandboxes ADD COLUMN has_schedule INTEGER NOT NULL DEFAULT 0')
  const reactionCols = db.prepare('PRAGMA table_info(bot_message_reactions)').all() as Array<{ name: string }>
  if (!reactionCols.some((c) => c.name === 'reactor_kind')) {
    db.exec(`
      ALTER TABLE bot_message_reactions RENAME TO bot_message_reactions_old;
      CREATE TABLE bot_message_reactions (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        emoji TEXT NOT NULL,
        reactor_kind TEXT NOT NULL DEFAULT 'user',
        reactor_id TEXT NOT NULL DEFAULT 'user',
        reactor_name TEXT,
        message_excerpt TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(session_id, message_id, reactor_kind, reactor_id)
      );
      INSERT OR IGNORE INTO bot_message_reactions (id, bot_id, session_id, message_id, emoji, reactor_kind, reactor_id, message_excerpt, created_at)
      SELECT id, bot_id, session_id, message_id, emoji, 'user', 'user', message_excerpt, created_at FROM bot_message_reactions_old;
      DROP TABLE bot_message_reactions_old;
      CREATE INDEX IF NOT EXISTS idx_bot_reactions_session ON bot_message_reactions(session_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_bot_reactions_bot ON bot_message_reactions(bot_id, created_at);
    `)
  }
}

export interface BotSandboxRow {
  name: string
  botId: string
  backend: string
  port: number
  guiPort: number | null
  environmentId: string | null
  connectionId: string | null
  lastUsedAt: string
  createdAt: string
  /**
   * The bot has a routine in this sandbox that is switched on, or comes back
   * on when the bot is resumed, as last heard from its node: a stopped sandbox
   * cannot be asked, and is started at launch for it.
   */
  hasSchedule: boolean
}

type DbSandbox = { name: string; bot_id: string; backend: string; port: number; gui_port: number | null; environment_id: string | null; connection_id: string | null; last_used_at: string; created_at: string; has_schedule: number }

function mapSandbox(row: DbSandbox): BotSandboxRow {
  return {
    name: row.name, botId: row.bot_id, backend: row.backend, port: row.port, guiPort: row.gui_port,
    environmentId: row.environment_id, connectionId: row.connection_id, lastUsedAt: row.last_used_at, createdAt: row.created_at,
    hasSchedule: row.has_schedule === 1,
  }
}

export function getBotSandboxRow(name: string): BotSandboxRow | null {
  const row = getDb().prepare('SELECT * FROM bot_sandboxes WHERE name = ?').get(name) as DbSandbox | undefined
  return row ? mapSandbox(row) : null
}

export function listBotSandboxRows(): BotSandboxRow[] {
  return (getDb().prepare('SELECT * FROM bot_sandboxes ORDER BY created_at ASC').all() as DbSandbox[]).map(mapSandbox)
}

export function insertBotSandboxRow(input: { name: string; botId: string; backend: string; port: number; guiPort: number | null }): BotSandboxRow {
  const now = new Date().toISOString()
  getDb().prepare(`
    INSERT INTO bot_sandboxes (name, bot_id, backend, port, gui_port, last_used_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET bot_id = excluded.bot_id, backend = excluded.backend, port = excluded.port, gui_port = excluded.gui_port,
      environment_id = NULL, connection_id = NULL, last_used_at = excluded.last_used_at, has_schedule = 0
  `).run(input.name, input.botId, input.backend, input.port, input.guiPort, now, now)
  return getBotSandboxRow(input.name)!
}

export function setBotSandboxNode(name: string, node: { environmentId: string; connectionId: string }): void {
  getDb().prepare('UPDATE bot_sandboxes SET environment_id = ?, connection_id = ? WHERE name = ?').run(node.environmentId, node.connectionId, name)
}

export function touchBotSandbox(name: string, at = new Date().toISOString()): void {
  getDb().prepare('UPDATE bot_sandboxes SET last_used_at = ? WHERE name = ?').run(at, name)
}

export function setBotSandboxSchedule(name: string, hasSchedule: boolean): void {
  getDb().prepare('UPDATE bot_sandboxes SET has_schedule = ? WHERE name = ?').run(hasSchedule ? 1 : 0, name)
}

export function deleteBotSandboxRow(name: string): void {
  getDb().prepare('DELETE FROM bot_sandboxes WHERE name = ?').run(name)
}

/**
 * The one predicate that keeps bots out of project lists: bot homes are not
 * projects the user opened, and bot sessions are listed under their bot.
 * `projectAlias` / `sessionAlias` are the query's table aliases.
 */
export function notBotOwnedSql(aliases: { project?: string; session?: string }): string {
  const parts: string[] = []
  if (aliases.project) parts.push(`${aliases.project}.owner_bot_id IS NULL`)
  if (aliases.session) parts.push(`(${aliases.session}.bot_id IS NULL OR ${aliases.session}.bot_role = 'work')`)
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

export function setBotSlug(id: string, slug: string): void {
  getDb().prepare('UPDATE bots SET slug = ? WHERE id = ?').run(slug, id)
}

export function setBotPaused(id: string, pausedAt: string | null): void {
  getDb().prepare('UPDATE bots SET paused_at = ? WHERE id = ?').run(pausedAt, id)
}

/** Other modules add these to the schema (`automations`, the rooms' `sessions.bot_room_id`); a narrow schema has neither. */
function hasColumn(db: Database.Database, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column)
}

/** Tables keyed to a bot's row (`REFERENCES bots(id) ON DELETE CASCADE`); its sandbox row is the sandbox manager's to remove. */
const BOT_OWNED_TABLES = ['bot_digests', 'bot_node_sessions', 'bot_node_routine_holds', 'bot_message_reactions', 'bot_review_baselines', 'bot_room_members', 'bot_grants'] as const

export interface ArchivedBotSessions {
  /** Every session that was the bot's, to close the live ones. */
  sessionIds: string[]
  /** Projects other than the bot's home that list one of its former work sessions. */
  keptProjectPaths: string[]
  /** Bot Groups the bot was a member of: each is one member short now. */
  roomIds: string[]
}

/**
 * Delete a bot: its row moves to `deleted_bots` with its definition, so it can
 * be restored or purged later, and its routines are removed. Its home project
 * stays the bot's (no project list shows it) and the sessions in it are left
 * as they are: they belong to a bot that is not there, so nothing lists or
 * drives them. Work sessions are filed under the user's projects and become
 * sessions of their own; their ids are kept (`bot_detached_work_sessions`),
 * since they run in checkouts in the home and go with it on a purge.
 */
export function archiveBotRow(id: string): ArchivedBotSessions {
  const db = getDb()
  return db.transaction(() => {
    const sessions = db.prepare('SELECT id, bot_role FROM sessions WHERE bot_id = ?').all(id) as Array<{ id: string; bot_role: string | null }>
    const workIds = sessions.filter((row) => row.bot_role === 'work').map((row) => row.id)
    const keptProjectPaths = (db.prepare(`
      SELECT DISTINCT p.path FROM sessions s JOIN projects p ON p.id = s.project_id
      WHERE s.bot_id = ? AND s.bot_role = 'work' AND p.owner_bot_id IS NULL
    `).all(id) as Array<{ path: string }>).map((row) => row.path)
    const detach = db.prepare('INSERT OR IGNORE INTO bot_detached_work_sessions (bot_id, session_id) VALUES (?, ?)')
    for (const sessionId of workIds) detach.run(id, sessionId)
    db.prepare("UPDATE sessions SET bot_id = NULL, bot_role = NULL, bot_control = NULL WHERE bot_id = ? AND bot_role = 'work'").run(id)
    db.prepare('UPDATE sessions SET bot_unread = 0 WHERE bot_id = ?').run(id)
    if (hasColumn(db, 'automations', 'bot_id')) db.prepare('DELETE FROM automations WHERE bot_id = ?').run(id)
    db.prepare(`
      INSERT OR REPLACE INTO deleted_bots (id, name, spec_json, home_project_id, review_enabled, created_at, deleted_at)
      SELECT id, name, spec_json, home_project_id, review_enabled, created_at, ? FROM bots WHERE id = ?
    `).run(new Date().toISOString(), id)
    const roomIds = hasColumn(db, 'bot_room_members', 'bot_id')
      ? (db.prepare('SELECT room_id FROM bot_room_members WHERE bot_id = ?').all(id) as Array<{ room_id: string }>).map((row) => row.room_id)
      : []
    // What hangs on the bot's row goes with it whether or not foreign keys cascade: a restored
    // bot starts without its node threads, its seats in Bot Groups or its pending digests.
    for (const table of BOT_OWNED_TABLES) {
      if (hasColumn(db, table, 'bot_id')) db.prepare(`DELETE FROM ${table} WHERE bot_id = ?`).run(id)
    }
    db.prepare('DELETE FROM bots WHERE id = ?').run(id)
    return { sessionIds: sessions.map((row) => row.id), keptProjectPaths, roomIds }
  })()
}

export interface DeletedBotRow {
  id: string
  name: string
  spec: BotSpec | null
  homePath: string | null
  createdAt: string
  deletedAt: string
}

interface DbDeletedBot {
  id: string
  name: string
  spec_json: string
  home_path: string | null
  created_at: string
  deleted_at: string
}

const SELECT_DELETED_BOT = `
  SELECT d.*, p.path AS home_path
  FROM deleted_bots d
  LEFT JOIN projects p ON p.id = d.home_project_id`

function mapDeletedBot(row: DbDeletedBot): DeletedBotRow {
  return {
    id: row.id,
    name: row.name,
    spec: readBotSpec(row.spec_json),
    homePath: row.home_path,
    createdAt: row.created_at,
    deletedAt: row.deleted_at,
  }
}

/** Newest deletion first. */
export function listDeletedBotRows(): DeletedBotRow[] {
  return (getDb().prepare(`${SELECT_DELETED_BOT} ORDER BY d.deleted_at DESC, d.id ASC`).all() as DbDeletedBot[]).map(mapDeletedBot)
}

export function getDeletedBotRow(id: string): DeletedBotRow | null {
  const row = getDb().prepare(`${SELECT_DELETED_BOT} WHERE d.id = ?`).get(id) as DbDeletedBot | undefined
  return row ? mapDeletedBot(row) : null
}

/**
 * Bring a deleted bot back under the id it had, with the definition kept at
 * deletion (renamed when its name was taken meanwhile) and a slug no other bot
 * has. Null when it is not a deleted bot.
 */
export function restoreBotRow(id: string, input: { slug: string; spec: BotSpec }): BotRow | null {
  const db = getDb()
  const now = new Date().toISOString()
  const restored = db.transaction(() => {
    const row = db.prepare('SELECT home_project_id, review_enabled, created_at FROM deleted_bots WHERE id = ?').get(id) as
      | { home_project_id: string | null; review_enabled: number; created_at: string }
      | undefined
    if (!row) return false
    db.prepare(`
      INSERT INTO bots (id, slug, name, is_main, spec_json, home_project_id, review_enabled, created_at, updated_at)
      VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)
    `).run(id, input.slug, input.spec.name, JSON.stringify(input.spec), row.home_project_id, row.review_enabled, row.created_at, now)
    db.prepare('UPDATE projects SET name = ?, hidden_at = NULL WHERE owner_bot_id = ?').run(input.spec.name, id)
    db.prepare('DELETE FROM deleted_bots WHERE id = ?').run(id)
    return true
  })()
  return restored ? getBotRow(id) : null
}

/** Every session that ran in a deleted bot's home: the bot's own, those filed in its home project, and its detached work sessions. */
function deletedBotSessions(id: string): Array<{ id: string; path: string | null; owner_bot_id: string | null }> {
  // Numbered `?1` is a named parameter in better-sqlite3. One positional value
  // then binds past it and throws "Too many parameter values were provided".
  // node:sqlite, which the other store tests use, binds `?1` positionally.
  return getDb().prepare(`
    SELECT s.id, p.path, p.owner_bot_id FROM sessions s LEFT JOIN projects p ON p.id = s.project_id
    WHERE s.bot_id = ? OR p.owner_bot_id = ?
      OR s.id IN (SELECT session_id FROM bot_detached_work_sessions WHERE bot_id = ?)
  `).all(id, id, id) as Array<{ id: string; path: string | null; owner_bot_id: string | null }>
}

export function deletedBotSessionIds(id: string): string[] {
  return deletedBotSessions(id).map((session) => session.id)
}

export interface PurgedBotSessions {
  /** Session rows removed with the bot's data. */
  deletedSessionIds: string[]
  /** Projects other than the bot's home that listed one of them. */
  projectPaths: string[]
}

/**
 * Forget a deleted bot for good: every session that ran in its home goes
 * (those of the bot, those filed in its home project, and the work sessions
 * that were detached when it was deleted), with the home project and the row.
 */
export function purgeDeletedBotRow(id: string): PurgedBotSessions {
  const db = getDb()
  return db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM deleted_bots WHERE id = ?').get(id)) return { deletedSessionIds: [], projectPaths: [] }
    const sessions = deletedBotSessions(id)
    const remove = db.prepare('DELETE FROM sessions WHERE id = ?')
    for (const session of sessions) remove.run(session.id)
    db.prepare('DELETE FROM projects WHERE owner_bot_id = ?').run(id)
    db.prepare('DELETE FROM bot_detached_work_sessions WHERE bot_id = ?').run(id)
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_secrets'").get()) {
      db.prepare('DELETE FROM bot_secrets WHERE bot_id = ?').run(id)
    }
    purgeBotHomeRows(db, id)
    db.prepare('DELETE FROM deleted_bots WHERE id = ?').run(id)
    return {
      deletedSessionIds: sessions.map((session) => session.id),
      projectPaths: [...new Set(sessions.filter((session) => session.path && !session.owner_bot_id).map((session) => session.path!))],
    }
  })()
}

// ─── Self-learning reviews ───

/** User turns the thread had at its last review; null for a thread never counted. */
export function botReviewBaseline(sessionId: string): number | null {
  const row = getDb().prepare('SELECT turns FROM bot_review_baselines WHERE session_id = ?').get(sessionId) as { turns: number } | undefined
  return row ? row.turns : null
}

export function setBotReviewBaseline(sessionId: string, botId: string, turns: number): void {
  getDb().prepare(`
    INSERT INTO bot_review_baselines (session_id, bot_id, turns, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET turns = excluded.turns, updated_at = excluded.updated_at
  `).run(sessionId, botId, turns, new Date().toISOString())
}

/** The bot moved off this machine: its routines here would never run again. Returns how many were removed. */
export function deleteBotRoutineRows(botId: string): number {
  const db = getDb()
  return hasColumn(db, 'automations', 'bot_id') ? db.prepare('DELETE FROM automations WHERE bot_id = ?').run(botId).changes : 0
}

// ─── Grants: what of the user's the user let a bot reach (`bots/bot-access.ts`) ───

/** The targets the bot was granted for `kind`. */
export function botGrants(botId: string, kind: string): string[] {
  const rows = getDb().prepare('SELECT target FROM bot_grants WHERE bot_id = ? AND kind = ? ORDER BY created_at ASC, target ASC').all(botId, kind) as Array<{ target: string }>
  return rows.map((row) => row.target)
}

/** The bot's grants of `kind` with what each is called, oldest first. */
export function botGrantRows(botId: string, kind: string): Array<{ target: string; label: string }> {
  const rows = getDb().prepare('SELECT target, label FROM bot_grants WHERE bot_id = ? AND kind = ? ORDER BY created_at ASC, target ASC').all(botId, kind) as Array<{ target: string; label: string | null }>
  return rows.map((row) => ({ target: row.target, label: row.label || row.target }))
}

export function setBotGrant(botId: string, kind: string, target: string, granted: boolean, label?: string): void {
  if (granted) getDb().prepare('INSERT OR IGNORE INTO bot_grants (bot_id, kind, target, label, created_at) VALUES (?, ?, ?, ?, ?)').run(botId, kind, target, label ?? null, new Date().toISOString())
  else getDb().prepare('DELETE FROM bot_grants WHERE bot_id = ? AND kind = ? AND target = ?').run(botId, kind, target)
}

export function clearBotGrants(botId: string, kind: string): void {
  getDb().prepare('DELETE FROM bot_grants WHERE bot_id = ? AND kind = ?').run(botId, kind)
}

// ─── Node routine holds: routines on the bot's node this desktop switched off for a pause, to switch back on ───

export function botNodeRoutineHolds(botId: string): string[] {
  const rows = getDb().prepare('SELECT automation_id FROM bot_node_routine_holds WHERE bot_id = ?').all(botId) as Array<{ automation_id: string }>
  return rows.map((row) => row.automation_id)
}

export function holdBotNodeRoutine(botId: string, automationId: string): void {
  getDb().prepare('INSERT OR IGNORE INTO bot_node_routine_holds (bot_id, automation_id) VALUES (?, ?)').run(botId, automationId)
}

/** Without `automationId`, every hold of the bot: its routines there are gone. */
export function releaseBotNodeRoutine(botId: string, automationId?: string): void {
  if (automationId === undefined) getDb().prepare('DELETE FROM bot_node_routine_holds WHERE bot_id = ?').run(botId)
  else getDb().prepare('DELETE FROM bot_node_routine_holds WHERE bot_id = ? AND automation_id = ?').run(botId, automationId)
}

// ─── Sessions ───

export interface BotSessionRef {
  botId: string
  role: BotRole
}

export interface BotSessionDebugRow {
  sessionId: string
  projectPath: string
  title: string
  providerId: string
  role: string
  updatedAt: string
}

export function listBotDebugSessions(botId: string): BotSessionDebugRow[] {
  const db = getDb()
  const rows = db.prepare(`
    SELECT s.id, s.project_path, s.title, s.provider_id, s.bot_role, s.updated_at, s.created_at
    FROM sessions s
    WHERE s.bot_id = ?
    ORDER BY s.updated_at DESC, s.created_at DESC
  `).all(botId) as Array<{
    id: string
    project_path: string
    title: string | null
    provider_id: string | null
    bot_role: string | null
    updated_at: string | null
    created_at: string | null
  }>
  const byId = new Map<string, BotSessionDebugRow>()
  for (const row of rows) {
    byId.set(row.id, {
      sessionId: row.id,
      projectPath: row.project_path,
      title: row.title || row.id,
      providerId: row.provider_id ?? 'claude-base',
      role: row.bot_role ?? 'home',
      updatedAt: row.updated_at ?? row.created_at ?? '',
    })
  }
  try {
    const roleRows = db.prepare(`
      SELECT r.session_id, r.role, r.harness_id, r.created_at, s.project_path, s.title, s.provider_id, s.updated_at
      FROM bot_session_roles r
      LEFT JOIN sessions s ON s.id = r.session_id
      WHERE r.bot_id = ?
      ORDER BY r.created_at DESC
    `).all(botId) as Array<{
      session_id: string
      role: string
      harness_id: string
      created_at: string
      project_path: string | null
      title: string | null
      provider_id: string | null
      updated_at: string | null
    }>
    for (const row of roleRows) {
      if (!row.project_path) continue
      const existing = byId.get(row.session_id)
      if (existing) {
        if (!existing.role) existing.role = row.role
        continue
      }
      byId.set(row.session_id, {
        sessionId: row.session_id,
        projectPath: row.project_path,
        title: row.title || row.session_id,
        providerId: row.provider_id ?? row.harness_id,
        role: row.role,
        updatedAt: row.updated_at ?? row.created_at,
      })
    }
  } catch {
    return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
  return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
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
  getDb().prepare('UPDATE sessions SET bot_id = ?, bot_role = ?, bot_control = ? WHERE id = ?')
    .run(ref.botId, ref.role, ref.role === 'work' ? 'bot' : null, sessionId)
}

export function getBotSessionControl(sessionId: string): 'bot' | 'user' | null {
  const row = getDb().prepare('SELECT bot_id, bot_role, bot_control FROM sessions WHERE id = ?')
    .get(sessionId) as { bot_id: string | null; bot_role: string | null; bot_control: string | null } | undefined
  if (!row?.bot_id || row.bot_role !== 'work') return null
  return row.bot_control === 'user' ? 'user' : 'bot'
}

export function isBotControlledSession(sessionId: string): boolean {
  const row = getDb().prepare('SELECT bot_id, bot_role, bot_control FROM sessions WHERE id = ?')
    .get(sessionId) as { bot_id: string | null; bot_role: string | null; bot_control: string | null } | undefined
  if (!row?.bot_id) return false
  if (row.bot_role === 'work') return row.bot_control !== 'user'
  return row.bot_role === 'run' || row.bot_role === 'room' || row.bot_role === 'voice'
}

export function setBotSessionControl(sessionId: string, control: 'bot' | 'user'): void {
  getDb().prepare("UPDATE sessions SET bot_control = ? WHERE id = ? AND bot_role = 'work'").run(control, sessionId)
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

// ─── Work sessions ───

/** Mark the grants a bot's session just made for these launches as the bot's. */
export function markGrantsBotParent(parentSessionId: string, launchIds: readonly string[], botId: string): void {
  if (!launchIds.length) return
  getDb().prepare(`
    UPDATE session_collaboration_grants SET parent_bot_id = ?
    WHERE parent_session_id = ? AND json_extract(config_json, '$.launchId') IN (${launchIds.map(() => '?').join(',')})
  `).run(botId, parentSessionId, ...launchIds)
}

export function grantBotParent(grantId: string): string | null {
  const row = getDb().prepare('SELECT parent_bot_id FROM session_collaboration_grants WHERE credential_hash = ?').get(grantId) as { parent_bot_id: string | null } | undefined
  return row?.parent_bot_id ?? null
}

export interface BotListedSession {
  sessionId: string
  title: string
  createdAt: string
  settled: boolean
  role?: 'home' | 'work'
  isPinned?: boolean
  projectPath?: string
  /** Home session that started this work session, when a spawn grant records one. */
  parentSessionId?: string
  childCount?: number
}

type DbListedBotSession = {
  id: string
  title: string | null
  created_at: string
  is_settled: number
  is_pinned?: number
  bot_role?: string | null
  project_path: string | null
  parent_session_id?: string | null
  child_count?: number
}

function mapListedBotSession(row: DbListedBotSession): BotListedSession {
  const role = row.bot_role === 'home' || row.bot_role === 'work' ? row.bot_role : undefined
  return {
    sessionId: row.id,
    title: row.title || 'Untitled',
    createdAt: row.created_at,
    settled: row.is_settled === 1,
    ...(role ? { role } : {}),
    isPinned: row.is_pinned === 1,
    ...(row.project_path ? { projectPath: row.project_path } : {}),
    ...(row.parent_session_id ? { parentSessionId: row.parent_session_id } : {}),
    ...(typeof row.child_count === 'number' && row.child_count > 0 ? { childCount: row.child_count } : {}),
  }
}

export function listBotHomeSessions(botId: string): BotListedSession[] {
  const db = getDb()
  const fallback = () => {
    const rows = db.prepare(`
      SELECT s.id, s.title, s.created_at, COALESCE(s.is_settled, 0) AS is_settled,
             COALESCE(s.is_pinned, 0) AS is_pinned, p.path AS project_path
      FROM sessions s
      LEFT JOIN projects p ON p.id = s.project_id
      WHERE s.bot_id = ? AND s.bot_role = 'home' AND COALESCE(s.is_hidden, 0) = 0
      ORDER BY COALESCE(s.last_user_message_at, s.created_at) DESC, s.rowid DESC
    `).all(botId) as DbListedBotSession[]
    return rows.map(mapListedBotSession)
  }
  const hasRoleTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_session_roles'").get())
  if (!hasRoleTable) return fallback()
  try {
    const rows = db.prepare(`
      SELECT s.id, COALESCE(NULLIF(TRIM(s.title), ''), NULLIF(TRIM(r.title), '')) AS title,
             s.created_at,
             CASE WHEN COALESCE(s.is_settled, 0) = 1 OR r.settled_at IS NOT NULL THEN 1 ELSE 0 END AS is_settled,
             COALESCE(s.is_pinned, 0) AS is_pinned,
             p.path AS project_path
      FROM sessions s
      LEFT JOIN projects p ON p.id = s.project_id
      LEFT JOIN bot_session_roles r ON r.session_id = s.id
      WHERE ((s.bot_id = ? AND s.bot_role = 'home') OR (r.bot_id = ? AND r.role = 'home'))
        AND COALESCE(s.is_hidden, 0) = 0
      ORDER BY COALESCE(r.last_user_activity_at, s.last_user_message_at, s.created_at) DESC, s.rowid DESC
    `).all(botId, botId) as DbListedBotSession[]
    return rows.map(mapListedBotSession)
  } catch {
    return fallback()
  }
}

/** The bot's recent work sessions, newest first, for its sidebar row. */
export function listBotWorkSessions(botId: string, limit = 8): BotListedSession[] {
  const db = getDb()
  const hasGrants = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_collaboration_grants'").get())
  const parentSelect = hasGrants
    ? `(
        SELECT g.parent_session_id
        FROM session_collaboration_grants g
        WHERE g.child_session_id = s.id AND COALESCE(g.kind, 'spawn') = 'spawn'
        ORDER BY g.rowid DESC
        LIMIT 1
      )`
    : 'NULL'
  const rows = db.prepare(`
    SELECT s.id, s.title, s.created_at, COALESCE(s.is_settled, 0) AS is_settled,
      COALESCE(s.is_pinned, 0) AS is_pinned, p.path AS project_path,
      ${parentSelect} AS parent_session_id
    FROM sessions s
    LEFT JOIN projects p ON p.id = s.project_id
    WHERE s.bot_id = ? AND s.bot_role = 'work' AND COALESCE(s.is_hidden, 0) = 0
    ORDER BY COALESCE(s.last_user_message_at, s.created_at) DESC LIMIT ?
  `).all(botId, limit) as DbListedBotSession[]
  return rows.map(mapListedBotSession)
}

export interface BotListedSessionPage {
  sessions: BotListedSession[]
  total: number
  hasMore: boolean
}

function queryBotSessionPage(
  db: ReturnType<typeof getDb>,
  countSql: string,
  countParams: unknown[],
  rowsSql: string,
  rowsParams: unknown[],
  limit: number,
  offset: number,
): BotListedSessionPage {
  const total = (db.prepare(countSql).get(...countParams) as { count: number }).count
  const rows = db.prepare(rowsSql).all(...rowsParams, limit, offset) as DbListedBotSession[]
  return {
    sessions: rows.map(mapListedBotSession),
    total,
    hasMore: offset + rows.length < total,
  }
}

export function listBotSessionsPage(query: {
  botId: string
  role?: 'home' | 'work' | 'all'
  settled: boolean
  limit: number
  offset: number
  parentSessionId?: string
}): BotListedSessionPage {
  const db = getDb()
  const limit = Math.max(1, Math.min(200, Math.floor(query.limit)))
  const offset = Math.max(0, Math.floor(query.offset))
  const settledFlag = query.settled ? 1 : 0
  const hasGrants = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_collaboration_grants'").get())
  const latestParentSql = (alias: string) => hasGrants
    ? `(SELECT g.parent_session_id FROM session_collaboration_grants g WHERE g.child_session_id = ${alias}.id AND COALESCE(g.kind, 'spawn') = 'spawn' ORDER BY g.rowid DESC LIMIT 1)`
    : 'NULL'

  if (query.parentSessionId) {
    if (!hasGrants) return { sessions: [], total: 0, hasMore: false }
    const fromWhere = `
      FROM sessions s
      WHERE s.bot_id = ? AND s.bot_role = 'work'
        AND COALESCE(s.is_hidden, 0) = 0
        AND COALESCE(s.is_settled, 0) = ?
        AND ${latestParentSql('s')} = ?`
    const params = [query.botId, settledFlag, query.parentSessionId]
    return queryBotSessionPage(
      db,
      `SELECT COUNT(*) AS count ${fromWhere}`,
      params,
      `SELECT s.id, s.title, s.created_at, COALESCE(s.is_settled, 0) AS is_settled,
              COALESCE(s.is_pinned, 0) AS is_pinned, 'work' AS bot_role, p.path AS project_path,
              ${latestParentSql('s')} AS parent_session_id
       ${fromWhere.replace('FROM sessions s', 'FROM sessions s LEFT JOIN projects p ON p.id = s.project_id')}
       ORDER BY COALESCE(s.last_user_message_at, s.created_at) DESC, s.rowid DESC
       LIMIT ? OFFSET ?`,
      params,
      limit,
      offset,
    )
  }

  const role = query.role ?? 'all'
  const hasRoleTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_session_roles'").get())
  const roleJoin = hasRoleTable ? 'LEFT JOIN bot_session_roles r ON r.session_id = s.id' : ''
  const isHomeExpr = hasRoleTable
    ? "((s.bot_id = ? AND s.bot_role = 'home') OR (r.bot_id = ? AND r.role = 'home'))"
    : "(s.bot_id = ? AND s.bot_role = 'home')"
  const isHomeParams = hasRoleTable ? [query.botId, query.botId] : [query.botId]
  const settledExpr = hasRoleTable
    ? 'CASE WHEN COALESCE(s.is_settled, 0) = 1 OR r.settled_at IS NOT NULL THEN 1 ELSE 0 END'
    : 'COALESCE(s.is_settled, 0)'
  const titleExpr = hasRoleTable
    ? "COALESCE(NULLIF(TRIM(s.title), ''), NULLIF(TRIM(r.title), ''))"
    : 's.title'
  const orderExpr = hasRoleTable
    ? 'COALESCE(r.last_user_activity_at, s.last_user_message_at, s.created_at) DESC, s.rowid DESC'
    : 'COALESCE(s.last_user_message_at, s.created_at) DESC, s.rowid DESC'

  if (role === 'all') {
    const isWorkExpr = "(s.bot_id = ? AND s.bot_role = 'work')"
    if (query.settled) {
      const whereSql = `
        WHERE (${isHomeExpr} OR ${isWorkExpr})
          AND COALESCE(s.is_hidden, 0) = 0
          AND (${settledExpr}) = 1`
      const params = [...isHomeParams, query.botId]
      return queryBotSessionPage(
        db,
        `SELECT COUNT(*) AS count FROM sessions s ${roleJoin} ${whereSql}`,
        params,
        `SELECT s.id, ${titleExpr} AS title, s.created_at, 1 AS is_settled,
                COALESCE(s.is_pinned, 0) AS is_pinned,
                CASE WHEN ${isHomeExpr} THEN 'home' ELSE 'work' END AS bot_role,
                p.path AS project_path,
                ${latestParentSql('s')} AS parent_session_id
         FROM sessions s
         LEFT JOIN projects p ON p.id = s.project_id
         ${roleJoin}
         ${whereSql}
         ORDER BY ${orderExpr}
         LIMIT ? OFFSET ?`,
        [...isHomeParams, ...params],
        limit,
        offset,
      )
    }

    const activeParentExistsSql = hasGrants
      ? `EXISTS (
          SELECT 1 FROM sessions hp
          ${hasRoleTable ? 'LEFT JOIN bot_session_roles hr ON hr.session_id = hp.id' : ''}
          WHERE hp.id = ${latestParentSql('s')}
            AND (${hasRoleTable ? "((hp.bot_id = ? AND hp.bot_role = 'home') OR (hr.bot_id = ? AND hr.role = 'home'))" : "(hp.bot_id = ? AND hp.bot_role = 'home')"})
            AND COALESCE(hp.is_hidden, 0) = 0
            AND (${hasRoleTable ? 'CASE WHEN COALESCE(hp.is_settled, 0) = 1 OR hr.settled_at IS NOT NULL THEN 1 ELSE 0 END' : 'COALESCE(hp.is_settled, 0)'}) = 0
        )`
      : '0'
    const orphanWorkExpr = `(${isWorkExpr} AND NOT ${activeParentExistsSql})`
    const whereSql = `
      WHERE (${isHomeExpr} OR ${orphanWorkExpr})
        AND COALESCE(s.is_hidden, 0) = 0
        AND (${settledExpr}) = 0`
    const params = hasGrants ? [...isHomeParams, query.botId, ...isHomeParams] : [...isHomeParams, query.botId]
    const childCountExpr = hasGrants
      ? `(SELECT COUNT(*) FROM sessions c
          WHERE c.bot_id = ? AND c.bot_role = 'work'
            AND COALESCE(c.is_hidden, 0) = 0
            AND COALESCE(c.is_settled, 0) = 0
            AND ${latestParentSql('c')} = s.id)`
      : '0'
    const rowParams = hasGrants ? [query.botId, ...isHomeParams, ...params] : [...isHomeParams, ...params]
    return queryBotSessionPage(
      db,
      `SELECT COUNT(*) AS count FROM sessions s ${roleJoin} ${whereSql}`,
      params,
      `SELECT s.id, ${titleExpr} AS title, s.created_at, 0 AS is_settled,
              COALESCE(s.is_pinned, 0) AS is_pinned,
              CASE WHEN ${isHomeExpr} THEN 'home' ELSE 'work' END AS bot_role,
              p.path AS project_path,
              ${latestParentSql('s')} AS parent_session_id,
              ${childCountExpr} AS child_count
       FROM sessions s
       LEFT JOIN projects p ON p.id = s.project_id
       ${roleJoin}
       ${whereSql}
       ORDER BY ${orderExpr}
       LIMIT ? OFFSET ?`,
      rowParams,
      limit,
      offset,
    )
  }

  if (role === 'home') {
    const whereSql = `
      WHERE ${isHomeExpr}
        AND COALESCE(s.is_hidden, 0) = 0
        AND (${settledExpr}) = ?`
    const params = [...isHomeParams, settledFlag]
    return queryBotSessionPage(
      db,
      `SELECT COUNT(*) AS count FROM sessions s ${roleJoin} ${whereSql}`,
      params,
      `SELECT s.id, ${titleExpr} AS title, s.created_at, ${settledFlag} AS is_settled,
              COALESCE(s.is_pinned, 0) AS is_pinned, p.path AS project_path
       FROM sessions s
       LEFT JOIN projects p ON p.id = s.project_id
       ${roleJoin}
       ${whereSql}
       ORDER BY ${orderExpr}
       LIMIT ? OFFSET ?`,
      params,
      limit,
      offset,
    )
  }

  return queryBotSessionPage(
    db,
    `SELECT COUNT(*) AS count
     FROM sessions s
     WHERE s.bot_id = ? AND s.bot_role = 'work'
       AND COALESCE(s.is_hidden, 0) = 0
       AND COALESCE(s.is_settled, 0) = ?`,
    [query.botId, settledFlag],
    `SELECT s.id, s.title, s.created_at, COALESCE(s.is_settled, 0) AS is_settled,
            COALESCE(s.is_pinned, 0) AS is_pinned, p.path AS project_path,
            ${latestParentSql('s')} AS parent_session_id
     FROM sessions s
     LEFT JOIN projects p ON p.id = s.project_id
     WHERE s.bot_id = ? AND s.bot_role = 'work'
       AND COALESCE(s.is_hidden, 0) = 0
       AND COALESCE(s.is_settled, 0) = ?
     ORDER BY COALESCE(s.last_user_message_at, s.created_at) DESC, s.rowid DESC
     LIMIT ? OFFSET ?`,
    [query.botId, settledFlag],
    limit,
    offset,
  )
}

/** Every work session of the bot, hidden and settled ones included. */
export function botWorkSessionIds(botId: string): string[] {
  return (getDb().prepare("SELECT id FROM sessions WHERE bot_id = ? AND bot_role = 'work'").all(botId) as Array<{ id: string }>).map((row) => row.id)
}

export function listBotWorkSessionsToReattach(): Array<{ sessionId: string; worktreePath: string; homePath: string }> {
  return getDb().prepare(`
    SELECT s.id AS sessionId, s.worktree_path AS worktreePath, hp.path AS homePath
    FROM sessions s
    JOIN bots b ON b.id = s.bot_id
    JOIN projects hp ON hp.id = b.home_project_id
    WHERE s.bot_role = 'work'
      AND s.project_id = b.home_project_id
      AND s.worktree_path IS NOT NULL
  `).all() as Array<{ sessionId: string; worktreePath: string; homePath: string }>
}

export function moveSessionToProject(sessionId: string, projectId: string): void {
  getDb().prepare('UPDATE sessions SET project_id = ? WHERE id = ?').run(projectId, sessionId)
}

// ─── Digests ───

export interface BotDigest {
  id: string
  botId: string
  automationId: string | null
  runSessionId: string | null
  status: string
  summary: string
  createdAt: string
}

export function insertBotDigest(input: Omit<BotDigest, 'id' | 'createdAt'>): BotDigest {
  const digest: BotDigest = { ...input, id: randomUUID(), createdAt: new Date().toISOString() }
  getDb().prepare(`
    INSERT INTO bot_digests (id, bot_id, automation_id, run_session_id, status, summary, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(digest.id, digest.botId, digest.automationId, digest.runSessionId, digest.status, digest.summary, digest.createdAt)
  return digest
}

/** Pending digests, oldest first, marked delivered in the same transaction. */
export function takeBotDigests(botId: string): BotDigest[] {
  const db = getDb()
  return db.transaction(() => {
    const rows = db.prepare(`
      SELECT id, bot_id, automation_id, run_session_id, status, summary, created_at FROM bot_digests
      WHERE bot_id = ? AND delivered_at IS NULL ORDER BY created_at ASC, rowid ASC
    `).all(botId) as Array<{ id: string; bot_id: string; automation_id: string | null; run_session_id: string | null; status: string; summary: string; created_at: string }>
    if (rows.length) {
      const now = new Date().toISOString()
      const mark = db.prepare('UPDATE bot_digests SET delivered_at = ? WHERE id = ?')
      for (const row of rows) mark.run(now, row.id)
    }
    return rows.map((row) => ({ id: row.id, botId: row.bot_id, automationId: row.automation_id, runSessionId: row.run_session_id, status: row.status, summary: row.summary, createdAt: row.created_at }))
  })()
}

/** One fewer unread message: a folded quiet heartbeat does not count. */
export function decrementBotUnread(sessionId: string): boolean {
  const result = getDb().prepare('UPDATE sessions SET bot_unread = bot_unread - 1 WHERE id = ? AND COALESCE(bot_unread, 0) > 0').run(sessionId)
  return result.changes > 0
}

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

export interface BotHomeSummary {
  preview?: string
  unread: number
}

/** Sidebar and contact search share the public conversation across all Home sessions. */
export function botHomeSummaries(botId?: string): Map<string, BotHomeSummary> {
  const db = getDb()
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_homes'").get()) return new Map()
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_home_entries'").get()) return new Map()
  const rows = db.prepare(`
    SELECT h.bot_id,
      (SELECT e.text FROM bot_home_entries e WHERE e.home_id = h.home_id
       AND e.author_kind = 'bot' AND e.status = 'completed'
       ORDER BY e.position DESC LIMIT 1) AS preview,
      (SELECT COUNT(*) FROM bot_home_entries e WHERE e.home_id = h.home_id
       AND e.author_kind <> 'user' AND e.position > MAX(
         COALESCE((SELECT MAX(r.last_position) FROM bot_home_read_positions r WHERE r.home_id = h.home_id), 0),
         COALESCE((SELECT MAX(u.position) FROM bot_home_entries u WHERE u.home_id = h.home_id AND u.author_kind = 'user'), 0)
       )) AS unread
    FROM bot_homes h ${botId ? 'WHERE h.bot_id = ?' : ''}
  `).all(...(botId ? [botId] : [])) as Array<{ bot_id: string; preview: string | null; unread: number }>
  return new Map(rows.map((row) => [row.bot_id, {
    preview: extractReplyPreviewText([{ type: 'text', text: row.preview }]),
    unread: row.unread,
  }]))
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

export function resetBotHomeUnread(botId: string): boolean {
  const result = getDb().prepare("UPDATE sessions SET bot_unread = 0 WHERE bot_id = ? AND bot_role = 'home' AND COALESCE(bot_unread, 0) <> 0").run(botId)
  return result.changes > 0
}

// ─── Sessions on a paired node ───

export interface BotNodeSessionRow {
  environmentId: string
  sessionId: string
  botId: string
  role: BotRole
  /** The harness it was created on; a harness change starts a new one. */
  harnessId: string
  /** The bot's home on the node, as the node reports it. */
  homePath: string
  /** The room of a `room` seat; null otherwise. */
  scope: string | null
  unread: number
  createdAt: string
}

type DbNodeSession = { environment_id: string; session_id: string; bot_id: string; role: string; harness_id: string; home_path: string; scope: string | null; unread: number; created_at: string }

function mapNodeSession(row: DbNodeSession): BotNodeSessionRow | null {
  const role = parseRole(row.role)
  return role ? {
    environmentId: row.environment_id, sessionId: row.session_id, botId: row.bot_id, role, harnessId: row.harness_id,
    homePath: row.home_path, scope: row.scope ?? null, unread: Number(row.unread ?? 0), createdAt: row.created_at,
  } : null
}

export function insertBotNodeSession(input: { environmentId: string; sessionId: string; botId: string; role: BotRole; harnessId: string; homePath: string; scope?: string | null }): BotNodeSessionRow {
  const createdAt = new Date().toISOString()
  const scope = input.scope ?? null
  getDb().prepare(`
    INSERT OR IGNORE INTO bot_node_sessions (environment_id, session_id, bot_id, role, harness_id, home_path, scope, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(input.environmentId, input.sessionId, input.botId, input.role, input.harnessId, input.homePath, scope, createdAt)
  return { ...input, scope, unread: 0, createdAt }
}

/**
 * The bot's newest session in `role` (and `scope`, a room for a seat) on
 * `environmentId` and `harnessId` (its Home Thread there for `home`).
 */
export function newestBotNodeSession(botId: string, role: BotRole, environmentId: string, harnessId: string, scope: string | null = null): BotNodeSessionRow | null {
  const row = getDb().prepare(`
    SELECT * FROM bot_node_sessions WHERE bot_id = ? AND role = ? AND environment_id = ? AND harness_id = ? AND scope IS ?
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(botId, role, environmentId, harnessId, scope) as DbNodeSession | undefined
  return row ? mapNodeSession(row) : null
}

/** One of this bot's node sessions by id, wherever it runs. */
export function botNodeSessionById(botId: string, sessionId: string): BotNodeSessionRow | null {
  const row = getDb().prepare('SELECT * FROM bot_node_sessions WHERE bot_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT 1').get(botId, sessionId) as DbNodeSession | undefined
  return row ? mapNodeSession(row) : null
}

/** Forget a room's seats on nodes; returns them so their sessions can be removed there. */
export function deleteRoomNodeSessions(roomId: string): BotNodeSessionRow[] {
  const db = getDb()
  return db.transaction(() => {
    const rows = (db.prepare("SELECT * FROM bot_node_sessions WHERE role = 'room' AND scope = ?").all(roomId) as DbNodeSession[])
      .map(mapNodeSession).filter((row): row is BotNodeSessionRow => row !== null)
    db.prepare("DELETE FROM bot_node_sessions WHERE role = 'room' AND scope = ?").run(roomId)
    return rows
  })()
}

/** The bot a session on a node belongs to; null for any session this desktop did not start for a bot. */
export function botForNodeSession(environmentId: string, sessionId: string): BotNodeSessionRow | null {
  const row = getDb().prepare('SELECT * FROM bot_node_sessions WHERE environment_id = ? AND session_id = ?').get(environmentId, sessionId) as DbNodeSession | undefined
  return row ? mapNodeSession(row) : null
}

export function incrementBotNodeUnread(environmentId: string, sessionId: string): boolean {
  return getDb().prepare('UPDATE bot_node_sessions SET unread = unread + 1 WHERE environment_id = ? AND session_id = ?').run(environmentId, sessionId).changes > 0
}

export function resetBotNodeUnread(environmentId: string, sessionId: string): boolean {
  return getDb().prepare('UPDATE bot_node_sessions SET unread = 0 WHERE environment_id = ? AND session_id = ? AND unread <> 0').run(environmentId, sessionId).changes > 0
}
