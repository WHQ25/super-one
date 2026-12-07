import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { SCHEMA_GENERATION, SCHEMA_SQL } from './schema'
import { ensureCollaborationGrantUniqueness } from '../collaboration/schema'
import { ensureAutomationsTable } from '../automations/store'
import { BASE_SESSION_PROVIDER_DEFINITIONS } from '@superone/shared/session-provider-definitions'
import {
  CONSUMER_TASK,
  modernizeEndpoints,
  rebaseLegacyPlans,
  type ConsumerId,
  type Platform,
  type ServiceEndpoint,
  type SlotRemap,
} from '@superone/shared/platform-registry'

export type NodeDatabase = Database.Database

export function openNodeDatabase(dbPath: string): NodeDatabase {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  // Survive brief lock overlap when an upgrade restarts the node before the
  // previous process has finished dispose()/db.close() (nohup path).
  db.pragma('busy_timeout = 5000')
  db.pragma('foreign_keys = ON')
  db.exec(SCHEMA_SQL)
  // Additive session UI flags (pin/hide) — compatible with schema generation 1 handshake.
  ensureSessionUiColumns(db)
  // Additive harness catalog — compatible with schema generation 1 handshake.
  ensureHarnessInstallationsTable(db)
  // Node-local AI provider credentials / bindings / custom platforms.
  ensureProviderTables(db)
  // Host Action channel tables + session controller binding columns.
  ensureHostActionSupport(db)
  // Durable per-session turn defaults (settings_json).
  ensureSessionSettingsColumn(db)
  // Credential-scoped collaboration grants + mailbox.
  ensureCollaborationTables(db)
  // Automations table + session automation ownership columns.
  ensureAutomationsSupport(db)
  ensureSessionTagsColumn(db)
  // Project-level workspace folders (Edit Project). Additive, so it stays
  // generation-1 compatible — an older node binary just ignores the column.
  ensureProjectExtraDirsColumn(db)
  // Session-layer provider profiles (collaboration + multi-profile models).
  ensureSessionProvidersSupport(db)
  // Per-client access switch and the client's OS; an older binary ignores both.
  ensureClientSessionColumns(db)
  // Session versions and the read model's committed messages; an older binary ignores them.
  ensureSessionLogSupport(db)
  ensureControlLeaseDelegates(db)
  // The step a mesh grant signs for its receiver; an older binary ignores it.
  ensureCapabilityGrantDelegations(db)
  ensureCapabilityActivityColumns(db)

  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('schema_generation') as
    | { value: string }
    | undefined
  if (!row) {
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('schema_generation', String(SCHEMA_GENERATION))
  } else if (Number(row.value) > SCHEMA_GENERATION) {
    db.close()
    throw new Error(
      `database schema generation ${row.value} is newer than this binary (${SCHEMA_GENERATION}); upgrade the node binary`,
    )
  } else if (Number(row.value) < SCHEMA_GENERATION) {
    // Phase 1: only generation 1 exists; future migrations go here.
    db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(String(SCHEMA_GENERATION), 'schema_generation')
  }

  settleRecentNodeSessionsOnce(db)
  return db
}

/** How many user-visible sessions stay active in each project after the one-shot. */
export const NODE_SETTLED_RECENT_KEEP = 10

/** `meta` marker. Present means the one-shot already kept ten non-child sessions per project. */
export const NODE_SETTLED_RECENT_KEEP_META_KEY = 'settled_recent_keep'

/**
 * One open only: in each project, keep the ten most recently updated
 * non-child sessions and settle every other session. `updated_at` is this
 * store's stand-in for the desktop sidebar's `last_user_message_at`.
 * Hidden rows do not take one of the ten slots. Settling does not clear
 * `is_hidden` or `is_pinned`. A later unsettle is not undone the next time
 * the node opens.
 */
export function settleRecentNodeSessionsOnce(db: NodeDatabase): void {
  const applied = db.prepare('SELECT value FROM meta WHERE key = ?').get(NODE_SETTLED_RECENT_KEEP_META_KEY) as
    | { value: string }
    | undefined
  if (applied) return
  const apply = db.transaction(() => {
    db.exec(`
      WITH ranked AS (
        SELECT s.session_id AS id,
               ROW_NUMBER() OVER (
                 PARTITION BY s.project_id
                 ORDER BY s.updated_at DESC, s.session_id DESC
               ) AS rn
        FROM sessions s
        WHERE COALESCE(s.is_hidden, 0) = 0
          AND s.session_id NOT IN (
            SELECT child_session_id FROM session_collaboration_grants
            WHERE child_session_id IS NOT NULL
          )
      )
      UPDATE sessions
      SET is_settled = 1
      WHERE session_id NOT IN (SELECT id FROM ranked WHERE rn <= ${NODE_SETTLED_RECENT_KEEP})
    `)
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(
      NODE_SETTLED_RECENT_KEEP_META_KEY,
      String(NODE_SETTLED_RECENT_KEEP),
    )
  })
  apply()
}

function ensureSessionUiColumns(db: NodeDatabase): void {
  const cols = db.prepare(`PRAGMA table_info(sessions)`).all() as Array<{ name: string }>
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('is_pinned')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0`)
  }
  if (!names.has('is_hidden')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0`)
  }
  if (!names.has('is_settled')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN is_settled INTEGER NOT NULL DEFAULT 0`)
  }
  if (!names.has('cwd')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN cwd TEXT`)
  }
  if (!names.has('is_user_renamed')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN is_user_renamed INTEGER NOT NULL DEFAULT 0`)
  }
}

/** Databases from before session versions: the tables and index come from SCHEMA_SQL. */
function ensureSessionLogSupport(db: NodeDatabase): void {
  const cols = new Set((db.prepare(`PRAGMA table_info(environment_events)`).all() as Array<{ name: string }>).map((c) => c.name))
  if (!cols.has('session_version')) db.exec(`ALTER TABLE environment_events ADD COLUMN session_version INTEGER`)
}

function ensureControlLeaseDelegates(db: NodeDatabase): void {
  const cols = new Set((db.prepare(`PRAGMA table_info(control_leases)`).all() as Array<{ name: string }>).map((c) => c.name))
  if (!cols.has('delegate')) db.exec(`ALTER TABLE control_leases ADD COLUMN delegate TEXT NOT NULL DEFAULT ''`)
  if (!cols.has('yields')) db.exec(`ALTER TABLE control_leases ADD COLUMN yields INTEGER NOT NULL DEFAULT 0`)
}

function ensureCapabilityGrantDelegations(db: NodeDatabase): void {
  const cols = new Set((db.prepare(`PRAGMA table_info(capability_grants)`).all() as Array<{ name: string }>).map((c) => c.name))
  if (!cols.has('delegation_json')) db.exec(`ALTER TABLE capability_grants ADD COLUMN delegation_json TEXT`)
}

function ensureCapabilityActivityColumns(db: NodeDatabase): void {
  const cols = new Set((db.prepare(`PRAGMA table_info(capability_activity)`).all() as Array<{ name: string }>).map((c) => c.name))
  if (!cols.has('verified_chain_json')) db.exec(`ALTER TABLE capability_activity ADD COLUMN verified_chain_json TEXT NOT NULL DEFAULT '[]'`)
}

function ensureClientSessionColumns(db: NodeDatabase): void {
  const cols = new Set((db.prepare(`PRAGMA table_info(client_sessions)`).all() as Array<{ name: string }>).map((c) => c.name))
  if (!cols.has('suspended_at')) db.exec(`ALTER TABLE client_sessions ADD COLUMN suspended_at INTEGER`)
  if (!cols.has('device_platform')) db.exec(`ALTER TABLE client_sessions ADD COLUMN device_platform TEXT`)
}

function ensureProjectExtraDirsColumn(db: NodeDatabase): void {
  const cols = db.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name: string }>
  if (!cols.some((c) => c.name === 'extra_dirs_json')) {
    db.exec(`ALTER TABLE projects ADD COLUMN extra_dirs_json TEXT NOT NULL DEFAULT '[]'`)
  }
}

function ensureHarnessInstallationsTable(db: NodeDatabase): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS harness_installations (
  harness_id TEXT PRIMARY KEY NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'disabled',
  runtime_version TEXT,
  command TEXT,
  config_json TEXT,
  secret_ref TEXT,
  diagnostic_code TEXT,
  diagnostic_message TEXT,
  last_probed_at INTEGER,
  updated_at INTEGER NOT NULL
);
`)
}

function ensureProviderTables(db: NodeDatabase): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS provider_credentials (
  id TEXT PRIMARY KEY NOT NULL,
  platform_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  name TEXT NOT NULL,
  secret TEXT NOT NULL DEFAULT '',
  secret_env TEXT NOT NULL DEFAULT '',
  base_url TEXT NOT NULL DEFAULT '',
  overrides_json TEXT NOT NULL DEFAULT '{}',
  endpoints_json TEXT,
  notes TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS provider_bindings (
  consumer TEXT PRIMARY KEY NOT NULL,
  credential_id TEXT NOT NULL,
  endpoint_id TEXT,
  config_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS provider_custom_platforms (
  id TEXT PRIMARY KEY NOT NULL,
  definition_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
`)

  // The site root a key points at lives on the key, not on each endpoint under it.
  const credCols = db.prepare(`PRAGMA table_info(provider_credentials)`).all() as Array<{ name: string }>
  if (!credCols.some((c) => c.name === 'base_url')) {
    db.exec(`ALTER TABLE provider_credentials ADD COLUMN base_url TEXT NOT NULL DEFAULT ''`)
  }
  migrateProviderEndpointRoutes(db)
}

/**
 * Same conversion the desktop database runs, on the node's own provider tables: endpoints that
 * stored a whole base URL become routes hanging off one site root. A node paired with an upgraded
 * desktop resolves the same addresses only if both sides have been converted.
 *
 * Idempotent — `rebaseLegacyEndpoints` returns undefined once nothing is in the old shape.
 */
function migrateProviderEndpointRoutes(db: NodeDatabase): void {
  const now = new Date().toISOString()
  const remapByPlatform = new Map<string, SlotRemap>()

  const platforms = db
    .prepare(`SELECT id, definition_json FROM provider_custom_platforms`)
    .all() as Array<{ id: string; definition_json: string }>
  const updatePlatform = db.prepare(
    `UPDATE provider_custom_platforms SET definition_json = ?, updated_at = ? WHERE id = ?`,
  )
  for (const row of platforms) {
    let platform: Platform
    try {
      platform = JSON.parse(row.definition_json) as Platform
    } catch {
      continue
    }
    const remap = rebaseLegacyPlans(platform.plans)
    if (!remap) continue
    remapByPlatform.set(row.id, remap)
    updatePlatform.run(JSON.stringify(platform), now, row.id)
  }

  const creds = db
    .prepare(
      `SELECT id, platform_id, base_url, endpoints_json FROM provider_credentials WHERE endpoints_json IS NOT NULL`,
    )
    .all() as Array<{ id: string; platform_id: string; base_url: string; endpoints_json: string | null }>
  const updateCred = db.prepare(
    `UPDATE provider_credentials SET base_url = ?, endpoints_json = ?, updated_at = ? WHERE id = ?`,
  )
  const credRemap = new Map<string, SlotRemap>()
  for (const row of creds) {
    let endpoints: ServiceEndpoint[]
    try {
      const parsed = JSON.parse(row.endpoints_json ?? 'null') as unknown
      if (!Array.isArray(parsed)) continue
      endpoints = parsed as ServiceEndpoint[]
    } catch {
      continue
    }
    const converted = modernizeEndpoints(endpoints, row.base_url)
    if (!converted) continue
    credRemap.set(row.id, converted.remap)
    updateCred.run(converted.siteRoot, JSON.stringify(converted.endpoints), now, row.id)
  }

  const bindings = db
    .prepare(
      `SELECT b.consumer, b.endpoint_id, c.id AS credential_id, c.platform_id
       FROM provider_bindings b JOIN provider_credentials c ON c.id = b.credential_id
       WHERE b.endpoint_id IS NOT NULL`,
    )
    .all() as Array<{ consumer: ConsumerId; endpoint_id: string; credential_id: string; platform_id: string }>
  const updateBinding = db.prepare(`UPDATE provider_bindings SET endpoint_id = ? WHERE consumer = ?`)
  for (const row of bindings) {
    const remap = credRemap.get(row.credential_id) ?? remapByPlatform.get(row.platform_id)
    const next = remap?.[row.endpoint_id]?.[CONSUMER_TASK[row.consumer]]
    if (next && next !== row.endpoint_id) updateBinding.run(next, row.consumer)
  }
}

/**
 * Host Action channel: durable action rows + change log, and session binding columns.
 * Additive — schema generation stays at 1 (same pattern as harness/provider tables).
 */
function ensureHostActionSupport(db: NodeDatabase): void {
  const cols = db.prepare(`PRAGMA table_info(sessions)`).all() as Array<{ name: string }>
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('controller_client_session_id')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN controller_client_session_id TEXT`)
  }
  if (!names.has('host_action_capability_version')) {
    db.exec(
      `ALTER TABLE sessions ADD COLUMN host_action_capability_version INTEGER NOT NULL DEFAULT 0`,
    )
  }
  if (!names.has('host_action_tool_groups_json')) {
    db.exec(
      `ALTER TABLE sessions ADD COLUMN host_action_tool_groups_json TEXT NOT NULL DEFAULT '[]'`,
    )
  }
  if (!names.has('always_allowed_tools_json')) {
    db.exec(
      `ALTER TABLE sessions ADD COLUMN always_allowed_tools_json TEXT NOT NULL DEFAULT '[]'`,
    )
  }

  db.exec(`
CREATE TABLE IF NOT EXISTS host_actions (
  action_id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  turn_id TEXT,
  controller_client_session_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  tool_group TEXT NOT NULL,
  args_json TEXT NOT NULL,
  replay_policy TEXT NOT NULL,
  state TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  deadline INTEGER NOT NULL,
  claim_token_hash TEXT,
  claimed_at INTEGER,
  claim_expires_at INTEGER,
  result_json TEXT,
  error_json TEXT,
  response_payload_hash TEXT,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_host_actions_controller_state
  ON host_actions(controller_client_session_id, state);
CREATE INDEX IF NOT EXISTS idx_host_actions_session
  ON host_actions(session_id);

CREATE TABLE IF NOT EXISTS host_action_changes (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  action_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  controller_client_session_id TEXT NOT NULL,
  state TEXT NOT NULL,
  version INTEGER NOT NULL,
  replay_policy TEXT NOT NULL,
  changed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_host_action_changes_controller_seq
  ON host_action_changes(controller_client_session_id, sequence);

CREATE TABLE IF NOT EXISTS host_action_targets (
  action_id TEXT PRIMARY KEY NOT NULL,
  member TEXT NOT NULL,
  zone_paths_json TEXT NOT NULL DEFAULT '[]',
  confirmation_pending INTEGER NOT NULL DEFAULT 0,
  paused_at INTEGER
);
`)
}

/**
 * Durable per-session turn defaults (model/effort/permissionMode/sandboxMode/apiProviderId).
 * Additive — schema generation stays at 1.
 */
function ensureSessionSettingsColumn(db: NodeDatabase): void {
  const cols = db.prepare(`PRAGMA table_info(sessions)`).all() as Array<{ name: string }>
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('settings_json')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN settings_json TEXT`)
  }
}

/**
 * Grant-scoped collaboration tables (desktop parity). Additive — schema
 * generation stays at 1.
 */
function ensureCollaborationTables(db: NodeDatabase): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS session_collaboration_grants (
  credential_hash TEXT PRIMARY KEY NOT NULL,
  credential_secret TEXT,
  credential_hint TEXT NOT NULL,
  parent_session_id TEXT NOT NULL,
  child_session_id TEXT,
  agent_id TEXT NOT NULL,
  task TEXT NOT NULL,
  config_json TEXT NOT NULL,
  task_sent INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  started_at TEXT,
  kind TEXT NOT NULL DEFAULT 'spawn'
);
-- kind: 'spawn' (create child) | 'link' (mailbox with existing session)
CREATE INDEX IF NOT EXISTS idx_session_collaboration_parent
  ON session_collaboration_grants(parent_session_id);
CREATE INDEX IF NOT EXISTS idx_session_collaboration_child
  ON session_collaboration_grants(child_session_id);

CREATE TABLE IF NOT EXISTS session_collaboration_messages (
  id TEXT PRIMARY KEY NOT NULL,
  credential_hash TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  sender_session_id TEXT NOT NULL,
  recipient_session_id TEXT NOT NULL,
  client_message_id TEXT,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  UNIQUE(credential_hash, sequence),
  UNIQUE(credential_hash, sender_session_id, client_message_id)
);
CREATE INDEX IF NOT EXISTS idx_session_collaboration_mailbox
  ON session_collaboration_messages(credential_hash, recipient_session_id, sequence);

CREATE TABLE IF NOT EXISTS session_collaboration_cursors (
  credential_hash TEXT NOT NULL,
  session_id TEXT NOT NULL,
  last_sequence INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(credential_hash, session_id)
);
`)
  const grantCols = db.prepare(`PRAGMA table_info(session_collaboration_grants)`).all() as Array<{ name: string }>
  if (!grantCols.some((c) => c.name === 'kind')) {
    db.exec(`ALTER TABLE session_collaboration_grants ADD COLUMN kind TEXT NOT NULL DEFAULT 'spawn'`)
  }
  ensureCollaborationGrantUniqueness(db)
}

/**
 * Automations table + session is_automation / automation_id columns.
 * Additive — schema generation stays at 1.
 */
function ensureSessionTagsColumn(db: NodeDatabase): void {
  const cols = db.prepare(`PRAGMA table_info(sessions)`).all() as Array<{ name: string }>
  if (!cols.some((c) => c.name === 'tags_json')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'`)
  }
}

function ensureAutomationsSupport(db: NodeDatabase): void {
  const cols = db.prepare(`PRAGMA table_info(sessions)`).all() as Array<{ name: string }>
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('is_automation')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN is_automation INTEGER NOT NULL DEFAULT 0`)
  }
  if (!names.has('automation_id')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN automation_id TEXT`)
  }

  // The store owns the table and its later columns (bot routines).
  ensureAutomationsTable(db)
}

/**
 * Session-layer provider profiles (desktop session_providers parity).
 * Seeds base rows (claude-base, codex-base, …). Additive — schema gen stays 1.
 */
function ensureSessionProvidersSupport(db: NodeDatabase): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS session_providers (
  id TEXT PRIMARY KEY NOT NULL,
  harness_id TEXT NOT NULL,
  name TEXT NOT NULL,
  is_base INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_providers_harness ON session_providers(harness_id);
DELETE FROM session_providers WHERE id = 'acp-base' AND EXISTS (SELECT 1 FROM session_providers WHERE id = 'acp-grok');
UPDATE session_providers SET id = 'acp-grok', name = 'Grok (Base)' WHERE id = 'acp-base';
UPDATE sessions
SET provider_id = CASE
  WHEN EXISTS (
    SELECT 1 FROM acp_session_agents a
    WHERE a.session_id = sessions.session_id AND LOWER(a.agent_id) LIKE '%antigravity%'
  ) THEN 'acp-antigravity'
  ELSE 'acp-grok'
END
WHERE provider_id = 'acp-base';
UPDATE session_collaboration_grants
SET agent_id = CASE
  WHEN LOWER(agent_id) LIKE '%antigravity%' THEN 'acp-antigravity'
  ELSE 'acp-grok'
END
WHERE agent_id = 'acp-base' OR agent_id LIKE 'acp-base:%';
`)
  const now = new Date().toISOString()
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO session_providers
      (id, harness_id, name, is_base, config_json, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?, ?)
  `)
  for (const seed of BASE_SESSION_PROVIDER_DEFINITIONS) {
    stmt.run(seed.id, seed.harnessId, seed.name, JSON.stringify(seed.config), now, now)
  }
}

export function getMeta(db: NodeDatabase, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value ?? null
}

export function setMeta(db: NodeDatabase, key: string, value: string): void {
  db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value)
}
