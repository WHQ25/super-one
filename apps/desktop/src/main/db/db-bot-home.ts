import type Database from 'better-sqlite3'
import {
  asBotHomeId,
  type BotHomeAppViewRef,
  type BotHomeAttachmentRef,
  type BotHomeChangeEvent,
  type BotHomeEntry,
  type BotHomeId,
  type BotHomeInteraction,
  type BotHomeReadPosition,
  type BotHomeRequest,
  type BotHomeRequestSource,
  type BotHomeRequestTransfer,
  type BotHomeSuggestionRecord,
  type BotInvocationRecord,
  type BotTaskRecord,
} from '@superone/shared/bot-home'
import type {
  BotBehaviorDryRunTraceEntry,
  BotBehaviorEvent,
  BotBehaviorEventDeliveryRecord,
  BotBehaviorRunLog,
  BotPipelineEventType,
  BotSessionRoleBinding,
} from '@superone/shared/bot-program'

export const BOT_HOME_TABLES = [
  'bot_homes',
  'bot_home_requests',
  'bot_home_entries',
  'bot_home_tasks',
  'bot_home_invocations',
  'bot_home_interactions',
  'bot_home_changes',
  'bot_home_read_positions',
  'bot_home_suggestions',
  'bot_home_attachments',
  'bot_event_deliveries',
  'bot_learning_records',
  'bot_learning_cursors',
  'bot_session_roles',
  'bot_kv',
  'bot_behavior_logs',
] as const

function ensureColumn(db: Database.Database, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }
}

export function ensureBotHomeSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_homes (
      home_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL UNIQUE,
      environment_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      active_revision TEXT,
      last_working_revision TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_home_requests (
      request_id TEXT PRIMARY KEY,
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      client_message_id TEXT NOT NULL,
      input_hash TEXT NOT NULL,
      text TEXT NOT NULL,
      attachments_json TEXT,
      reply_to_entry_id TEXT,
      invocation_id TEXT,
      task_id TEXT,
      state TEXT NOT NULL DEFAULT 'accepted',
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(home_id, principal_id, client_message_id)
    );
    CREATE INDEX IF NOT EXISTS idx_bot_home_requests_home_state
      ON bot_home_requests(home_id, state, created_at);

    CREATE TABLE IF NOT EXISTS bot_home_entries (
      entry_id TEXT PRIMARY KEY,
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      change_seq INTEGER NOT NULL DEFAULT 0,
      author_kind TEXT NOT NULL,
      author_id TEXT NOT NULL,
      request_id TEXT,
      reply_to_entry_id TEXT,
      task_id TEXT,
      invocation_id TEXT,
      writer_token TEXT,
      status TEXT NOT NULL DEFAULT 'completed',
      text TEXT NOT NULL,
      payload_json TEXT,
      source_env_id TEXT,
      source_session_id TEXT,
      source_message_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(home_id, position)
    );
    CREATE INDEX IF NOT EXISTS idx_bot_home_entries_home_pos
      ON bot_home_entries(home_id, position DESC);
    CREATE INDEX IF NOT EXISTS idx_bot_home_entries_task
      ON bot_home_entries(home_id, task_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_home_entries_source
      ON bot_home_entries(home_id, source_env_id, source_session_id, source_message_id)
      WHERE source_env_id IS NOT NULL AND source_session_id IS NOT NULL AND source_message_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS bot_home_tasks (
      task_id TEXT PRIMARY KEY,
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      origin_request_id TEXT NOT NULL,
      goal TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      state_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_home_tasks_home_status
      ON bot_home_tasks(home_id, status, updated_at DESC);

    CREATE TABLE IF NOT EXISTS bot_home_invocations (
      invocation_id TEXT PRIMARY KEY,
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      parent_invocation_id TEXT,
      kind TEXT NOT NULL,
      run_id TEXT,
      session_env_id TEXT,
      session_id TEXT,
      program_revision TEXT,
      writer_token TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      payload_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_home_invocations_home_status
      ON bot_home_invocations(home_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_bot_home_invocations_task
      ON bot_home_invocations(task_id, created_at);

    CREATE TABLE IF NOT EXISTS bot_home_interactions (
      question_id TEXT PRIMARY KEY,
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      task_id TEXT,
      owner_kind TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      owner_revision INTEGER NOT NULL DEFAULT 1,
      reply_target TEXT NOT NULL,
      prompt TEXT NOT NULL,
      options_json TEXT,
      state TEXT NOT NULL DEFAULT 'pending',
      answered_by TEXT,
      answer_json TEXT,
      created_at TEXT NOT NULL,
      settled_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_bot_home_interactions_home_state
      ON bot_home_interactions(home_id, state, created_at);

    CREATE TABLE IF NOT EXISTS bot_home_changes (
      change_seq INTEGER PRIMARY KEY AUTOINCREMENT,
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_home_changes_home_seq
      ON bot_home_changes(home_id, change_seq);

    CREATE TABLE IF NOT EXISTS bot_home_read_positions (
      home_id TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      last_position INTEGER NOT NULL DEFAULT 0,
      last_change_seq INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(home_id, principal_id)
    );

    CREATE TABLE IF NOT EXISTS bot_home_suggestions (
      suggestion_id TEXT PRIMARY KEY,
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      source_env_id TEXT NOT NULL,
      source_session_id TEXT,
      title TEXT NOT NULL,
      tldr TEXT NOT NULL,
      prompt TEXT NOT NULL,
      cwd TEXT,
      state TEXT NOT NULL DEFAULT 'pending',
      launched_request_id TEXT,
      launched_session_id TEXT,
      launched_by TEXT,
      created_at TEXT NOT NULL,
      launched_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_bot_home_suggestions_home
      ON bot_home_suggestions(home_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS bot_home_attachments (
      ref_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      home_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      staging_key TEXT,
      content_hash TEXT NOT NULL,
      staged_path TEXT NOT NULL,
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size INTEGER NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ready',
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_home_attachments_staging_key
      ON bot_home_attachments(bot_id, principal_id, staging_key)
      WHERE staging_key IS NOT NULL AND revoked_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_bot_home_attachments_hash
      ON bot_home_attachments(bot_id, environment_id, content_hash);

    CREATE TABLE IF NOT EXISTS bot_event_deliveries (
      event_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      home_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      session_id TEXT,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_event_deliveries_bot_status
      ON bot_event_deliveries(bot_id, status, created_at ASC);

    CREATE TABLE IF NOT EXISTS bot_learning_records (
      record_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      home_id TEXT NOT NULL,
      task_id TEXT,
      request_id TEXT,
      kind TEXT NOT NULL,
      revision_id TEXT,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_learning_records_bot_time
      ON bot_learning_records(bot_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS bot_learning_cursors (
      bot_id TEXT PRIMARY KEY,
      last_change_seq INTEGER NOT NULL DEFAULT 0,
      last_record_id TEXT,
      last_success_at TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      disabled_rules_json TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_session_roles (
      session_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      role TEXT NOT NULL,
      parent_run_id TEXT,
      return_destination TEXT,
      runtime_config_id TEXT,
      runtime_revision TEXT,
      harness_id TEXT,
      provider_id TEXT,
      model_id TEXT,
      access_scope TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_session_roles_bot_role
      ON bot_session_roles(bot_id, role, created_at DESC);

    CREATE TABLE IF NOT EXISTS bot_kv (
      bot_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, key)
    );

    CREATE TABLE IF NOT EXISTS bot_behavior_logs (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      behavior_id TEXT NOT NULL,
      behavior_file TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      action TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      trace_json TEXT,
      revision_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_behavior_logs_bot_created
      ON bot_behavior_logs(bot_id, created_at DESC);
  `)
  ensureColumn(db, 'bot_home_requests', 'source', "TEXT NOT NULL DEFAULT 'user'")
  ensureColumn(db, 'bot_home_requests', 'new_context', 'INTEGER NOT NULL DEFAULT 0')
  ensureColumn(db, 'bot_home_requests', 'quote_text', 'TEXT')
  ensureColumn(db, 'bot_home_requests', 'suggestion_id', 'TEXT')
  ensureColumn(db, 'bot_home_requests', 'origin_entry_id', 'TEXT')
  ensureColumn(db, 'bot_home_requests', 'assigned_env_id', 'TEXT')
  ensureColumn(db, 'bot_home_requests', 'assigned_session_id', 'TEXT')
  ensureColumn(db, 'bot_home_requests', 'transfer_history_json', 'TEXT')
  ensureColumn(db, 'bot_home_requests', 'side_effect_recorded', 'INTEGER NOT NULL DEFAULT 0')
  ensureColumn(db, 'bot_home_requests', 'trusted_direct_user', 'INTEGER NOT NULL DEFAULT 0')
  ensureColumn(db, 'bot_home_requests', 'owner_generation', 'INTEGER NOT NULL DEFAULT 1')
  ensureColumn(db, 'bot_home_entries', 'post_key', 'TEXT')
  ensureColumn(db, 'bot_home_entries', 'post_payload_hash', 'TEXT')
  ensureColumn(db, 'bot_home_entries', 'assigned_session_id', 'TEXT')
  ensureColumn(db, 'bot_home_invocations', 'dispatch_phase', "TEXT NOT NULL DEFAULT 'pending'")
  ensureColumn(db, 'bot_home_invocations', 'boot_id', 'TEXT')
  ensureColumn(db, 'bot_home_invocations', 'pending_remote_stop', 'INTEGER NOT NULL DEFAULT 0')
  ensureColumn(db, 'bot_learning_cursors', 'last_record_rowid', 'INTEGER NOT NULL DEFAULT 0')
  ensureColumn(db, 'bot_homes', 'legacy_migrated', 'INTEGER NOT NULL DEFAULT 0')
  ensureColumn(db, 'bot_home_interactions', 'payload_json', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'fork_source_session_id', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'supervising_parent_session_id', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'predecessor_session_id', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'settled_at', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'settlement_reason', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'successor_session_id', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'ready_to_settle_at', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'last_user_activity_at', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'last_background_activity_at', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'title', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'first_user_text', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'recent_user_texts_json', 'TEXT')
  ensureColumn(db, 'bot_session_roles', 'summary', 'TEXT')
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_home_entries_post_key
      ON bot_home_entries(home_id, post_key)
      WHERE post_key IS NOT NULL;
  `)
}

export function purgeBotHomeRows(db: Database.Database, botId: string): void {
  const existingTables = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
      (row) => row.name,
    ),
  )
  const homeRow = existingTables.has('bot_homes')
    ? (db.prepare('SELECT home_id FROM bot_homes WHERE bot_id = ?').get(botId) as { home_id: string } | undefined)
    : undefined
  if (homeRow && existingTables.has('bot_home_read_positions')) {
    db.prepare('DELETE FROM bot_home_read_positions WHERE home_id = ?').run(homeRow.home_id)
  }
  for (const table of [
    'bot_home_changes',
    'bot_home_interactions',
    'bot_home_invocations',
    'bot_home_tasks',
    'bot_home_entries',
    'bot_home_requests',
    'bot_home_suggestions',
    'bot_home_attachments',
    'bot_event_deliveries',
    'bot_learning_records',
    'bot_learning_cursors',
    'bot_session_roles',
    'bot_kv',
    'bot_behavior_logs',
    'bot_homes',
  ]) {
    if (existingTables.has(table)) {
      db.prepare(`DELETE FROM ${table} WHERE bot_id = ?`).run(botId)
    }
  }
}

export interface BotHomeRow {
  homeId: BotHomeId
  botId: string
  environmentId: string
  status: 'active' | 'paused' | 'deleted'
  activeRevision: string | null
  lastWorkingRevision: string | null
  createdAt: string
  updatedAt: string
}

export function saveBotSessionRole(db: Database.Database, binding: BotSessionRoleBinding): void {
  ensureBotHomeSchema(db)
  db.prepare(`
    INSERT INTO bot_session_roles (
      session_id, bot_id, role, parent_run_id, return_destination,
      runtime_config_id, runtime_revision, harness_id, provider_id, model_id, access_scope,
      fork_source_session_id, supervising_parent_session_id, predecessor_session_id,
      settled_at, settlement_reason, successor_session_id,
      last_user_activity_at, last_background_activity_at,
      title, first_user_text, recent_user_texts_json, summary, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      bot_id = excluded.bot_id,
      role = excluded.role,
      parent_run_id = COALESCE(excluded.parent_run_id, bot_session_roles.parent_run_id),
      return_destination = COALESCE(excluded.return_destination, bot_session_roles.return_destination),
      runtime_config_id = COALESCE(excluded.runtime_config_id, bot_session_roles.runtime_config_id),
      runtime_revision = COALESCE(excluded.runtime_revision, bot_session_roles.runtime_revision),
      harness_id = COALESCE(excluded.harness_id, bot_session_roles.harness_id),
      provider_id = COALESCE(excluded.provider_id, bot_session_roles.provider_id),
      model_id = COALESCE(excluded.model_id, bot_session_roles.model_id),
      access_scope = COALESCE(excluded.access_scope, bot_session_roles.access_scope),
      fork_source_session_id = COALESCE(excluded.fork_source_session_id, bot_session_roles.fork_source_session_id),
      supervising_parent_session_id = COALESCE(excluded.supervising_parent_session_id, bot_session_roles.supervising_parent_session_id),
      predecessor_session_id = COALESCE(excluded.predecessor_session_id, bot_session_roles.predecessor_session_id),
      settled_at = COALESCE(excluded.settled_at, bot_session_roles.settled_at),
      settlement_reason = COALESCE(excluded.settlement_reason, bot_session_roles.settlement_reason),
      successor_session_id = COALESCE(excluded.successor_session_id, bot_session_roles.successor_session_id),
      last_user_activity_at = COALESCE(excluded.last_user_activity_at, bot_session_roles.last_user_activity_at),
      last_background_activity_at = COALESCE(excluded.last_background_activity_at, bot_session_roles.last_background_activity_at),
      title = COALESCE(excluded.title, bot_session_roles.title),
      first_user_text = COALESCE(excluded.first_user_text, bot_session_roles.first_user_text),
      recent_user_texts_json = COALESCE(excluded.recent_user_texts_json, bot_session_roles.recent_user_texts_json),
      summary = COALESCE(excluded.summary, bot_session_roles.summary)
  `).run(
    binding.sessionId,
    binding.botId,
    binding.role,
    binding.parentRunId ?? null,
    binding.returnDestination ?? null,
    binding.runtimeConfigId ?? null,
    binding.runtimeRevision ?? null,
    binding.harnessId ?? null,
    binding.providerId ?? null,
    binding.modelId ?? null,
    binding.accessScope ?? null,
    binding.forkSourceSessionId ?? null,
    binding.supervisingParentSessionId ?? null,
    binding.predecessorSessionId ?? null,
    binding.settledAt ?? null,
    binding.settlementReason ?? null,
    binding.successorSessionId ?? null,
    binding.lastUserActivityAt ?? null,
    binding.lastBackgroundActivityAt ?? null,
    binding.title ?? null,
    binding.firstUserText ?? null,
    binding.recentUserTexts ? JSON.stringify(binding.recentUserTexts) : null,
    binding.summary ?? null,
    binding.createdAt,
  )
}

function mapSessionRoleRow(row: Record<string, unknown>): BotSessionRoleBinding {
  const recentUserTexts = parseJson<string[] | undefined>(row.recent_user_texts_json, undefined)
  return {
    sessionId: String(row.session_id),
    botId: String(row.bot_id),
    role: row.role as BotSessionRoleBinding['role'],
    ...(row.parent_run_id ? { parentRunId: String(row.parent_run_id) } : {}),
    ...(row.return_destination ? { returnDestination: String(row.return_destination) } : {}),
    ...(row.runtime_config_id ? { runtimeConfigId: String(row.runtime_config_id) } : {}),
    ...(row.runtime_revision ? { runtimeRevision: String(row.runtime_revision) } : {}),
    ...(row.harness_id ? { harnessId: row.harness_id as BotSessionRoleBinding['harnessId'] } : {}),
    ...(row.provider_id ? { providerId: String(row.provider_id) } : {}),
    ...(row.model_id ? { modelId: String(row.model_id) } : {}),
    ...(row.access_scope ? { accessScope: String(row.access_scope) } : {}),
    ...(row.fork_source_session_id ? { forkSourceSessionId: String(row.fork_source_session_id) } : {}),
    ...(row.supervising_parent_session_id ? { supervisingParentSessionId: String(row.supervising_parent_session_id) } : {}),
    ...(row.predecessor_session_id ? { predecessorSessionId: String(row.predecessor_session_id) } : {}),
    ...(row.settled_at !== undefined ? { settledAt: row.settled_at ? String(row.settled_at) : null } : {}),
    ...(row.settlement_reason ? { settlementReason: String(row.settlement_reason) } : {}),
    ...(row.successor_session_id ? { successorSessionId: String(row.successor_session_id) } : {}),
    ...(row.ready_to_settle_at ? { readyToSettleAt: String(row.ready_to_settle_at) } : {}),
    ...(row.last_user_activity_at !== undefined
      ? { lastUserActivityAt: row.last_user_activity_at ? String(row.last_user_activity_at) : null }
      : {}),
    ...(row.last_background_activity_at !== undefined
      ? { lastBackgroundActivityAt: row.last_background_activity_at ? String(row.last_background_activity_at) : null }
      : {}),
    ...(row.title ? { title: String(row.title) } : {}),
    ...(row.first_user_text ? { firstUserText: String(row.first_user_text) } : {}),
    ...(recentUserTexts?.length ? { recentUserTexts } : {}),
    ...(row.summary ? { summary: String(row.summary) } : {}),
    createdAt: String(row.created_at),
  }
}

export function getBotSessionRole(db: Database.Database, sessionId: string): BotSessionRoleBinding | null {
  ensureBotHomeSchema(db)
  const row = db.prepare(`
    SELECT * FROM bot_session_roles WHERE session_id = ?
  `).get(sessionId) as Record<string, unknown> | undefined
  return row ? mapSessionRoleRow(row) : null
}

export function listBotSessionRoles(db: Database.Database, botId: string, role?: BotSessionRoleBinding['role']): BotSessionRoleBinding[] {
  ensureBotHomeSchema(db)
  const rows = (role
    ? db.prepare(`
        SELECT * FROM bot_session_roles
        WHERE bot_id = ? AND role = ?
        ORDER BY COALESCE(last_user_activity_at, created_at) DESC, created_at DESC
      `).all(botId, role)
    : db.prepare(`
        SELECT * FROM bot_session_roles
        WHERE bot_id = ?
        ORDER BY COALESCE(last_user_activity_at, created_at) DESC, created_at DESC
      `).all(botId)) as Array<Record<string, unknown>>
  return rows.map(mapSessionRoleRow)
}

export function markBotSessionRoleSettled(
  db: Database.Database,
  sessionId: string,
  input: { reason: string; successorSessionId?: string; summary?: string; settledAt?: string },
): void {
  ensureBotHomeSchema(db)
  const settledAt = input.settledAt ?? new Date().toISOString()
  db.prepare(`
    UPDATE bot_session_roles
    SET settled_at = COALESCE(settled_at, ?), ready_to_settle_at = NULL,
        settlement_reason = COALESCE(settlement_reason, ?),
        successor_session_id = COALESCE(?, successor_session_id),
        summary = COALESCE(?, summary)
    WHERE session_id = ?
  `).run(settledAt, input.reason, input.successorSessionId ?? null, input.summary ?? null, sessionId)
}

export function recordBotSessionUserActivity(
  db: Database.Database,
  sessionId: string,
  input: { text?: string; timestamp?: string; title?: string },
): void {
  ensureBotHomeSchema(db)
  const row = db.prepare('SELECT first_user_text, recent_user_texts_json, title FROM bot_session_roles WHERE session_id = ?')
    .get(sessionId) as { first_user_text?: string | null; recent_user_texts_json?: string | null; title?: string | null } | undefined
  if (!row) return
  const now = input.timestamp ?? new Date().toISOString()
  const cleaned = input.text?.trim() ?? ''
  const nextFirst = row.first_user_text || (cleaned ? cleaned.slice(0, 300) : null)
  const prevRecent = parseJson<string[]>(row.recent_user_texts_json, [])
  const nextRecent = cleaned ? [...prevRecent, cleaned.slice(0, 240)].slice(-6) : prevRecent
  const nextTitle = input.title?.trim() || row.title || (cleaned ? cleaned.slice(0, 80) : null)
  db.prepare(`
    UPDATE bot_session_roles
    SET last_user_activity_at = ?, ready_to_settle_at = NULL,
        first_user_text = ?,
        recent_user_texts_json = ?,
        title = COALESCE(?, title)
    WHERE session_id = ?
  `).run(now, nextFirst, JSON.stringify(nextRecent), nextTitle, sessionId)
}

export function recordBotSessionBackgroundActivity(db: Database.Database, sessionId: string, timestamp?: string): void {
  ensureBotHomeSchema(db)
  db.prepare('UPDATE bot_session_roles SET last_background_activity_at = ?, ready_to_settle_at = NULL WHERE session_id = ?')
    .run(timestamp ?? new Date().toISOString(), sessionId)
}

export function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function mapHomeRow(row: Record<string, unknown>): BotHomeRow {
  return {
    homeId: asBotHomeId(String(row.home_id)),
    botId: String(row.bot_id),
    environmentId: String(row.environment_id),
    status: row.status as BotHomeRow['status'],
    activeRevision: row.active_revision ? String(row.active_revision) : null,
    lastWorkingRevision: row.last_working_revision ? String(row.last_working_revision) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

export function mapEntryRow(row: Record<string, unknown>): BotHomeEntry {
  const extra = parseJson<{
    progress?: string
    attachments?: BotHomeAttachmentRef[]
    quoteText?: string
    source?: BotHomeRequestSource
    widgets?: BotHomeEntry['widgets']
    artifacts?: BotHomeEntry['artifacts']
    appView?: BotHomeAppViewRef
    sourceRole?: string
  }>(row.payload_json, {})
  return {
    entryId: String(row.entry_id),
    homeId: asBotHomeId(String(row.home_id)),
    botId: String(row.bot_id),
    position: Number(row.position),
    revision: Number(row.revision),
    changeSeq: Number(row.change_seq),
    authorKind: row.author_kind as BotHomeEntry['authorKind'],
    authorId: String(row.author_id),
    requestId: row.request_id ? String(row.request_id) : null,
    ...(row.reply_to_entry_id ? { replyToEntryId: String(row.reply_to_entry_id) } : {}),
    ...(extra.quoteText ? { quoteText: extra.quoteText } : {}),
    ...(extra.source ? { source: extra.source } : {}),
    ...(row.post_key ? { postKey: String(row.post_key) } : {}),
    ...(row.assigned_session_id ? { assignedSessionId: String(row.assigned_session_id) } : {}),
    ...(row.task_id ? { taskId: String(row.task_id) } : {}),
    ...(row.invocation_id ? { invocationId: String(row.invocation_id) } : {}),
    ...(row.writer_token ? { writerToken: String(row.writer_token) } : {}),
    status: row.status as BotHomeEntry['status'],
    text: String(row.text),
    ...(extra.progress ? { progress: extra.progress } : {}),
    ...(extra.attachments?.length ? { attachments: extra.attachments } : {}),
    ...(extra.widgets?.length ? { widgets: extra.widgets } : {}),
    ...(extra.artifacts?.length ? { artifacts: extra.artifacts } : {}),
    ...(extra.appView ? { appView: extra.appView } : {}),
    ...(row.source_env_id && row.source_session_id && row.source_message_id
      ? {
          sourceRef: {
            environmentId: String(row.source_env_id),
            sessionId: String(row.source_session_id),
            messageId: String(row.source_message_id),
            ...(extra.sourceRole ? { role: extra.sourceRole } : {}),
          },
        }
      : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

export function mapRequestRow(row: Record<string, unknown>): BotHomeRequest {
  const attachments = parseJson<BotHomeRequest['attachments']>(row.attachments_json, undefined)
  const transferHistory = parseJson<BotHomeRequestTransfer[] | undefined>(row.transfer_history_json, undefined)
  return {
    requestId: String(row.request_id),
    homeId: asBotHomeId(String(row.home_id)),
    botId: String(row.bot_id),
    principalId: String(row.principal_id),
    clientMessageId: String(row.client_message_id),
    inputHash: String(row.input_hash),
    text: String(row.text),
    ...(attachments?.length ? { attachments } : {}),
    ...(row.reply_to_entry_id ? { replyToEntryId: String(row.reply_to_entry_id) } : {}),
    ...(row.quote_text ? { quoteText: String(row.quote_text) } : {}),
    ...(row.source ? { source: row.source as BotHomeRequest['source'] } : {}),
    ...(Number(row.new_context) === 1 ? { newContext: true } : {}),
    ...(row.suggestion_id ? { suggestionId: String(row.suggestion_id) } : {}),
    ...(row.origin_entry_id ? { originEntryId: String(row.origin_entry_id) } : {}),
    ...(row.assigned_env_id && row.assigned_session_id
      ? {
          assignedSessionRef: {
            environmentId: String(row.assigned_env_id),
            sessionId: String(row.assigned_session_id),
          },
        }
      : {}),
    ...(row.owner_generation !== undefined && row.owner_generation !== null
      ? { ownerGeneration: Number(row.owner_generation) }
      : {}),
    ...(transferHistory?.length ? { transferHistory } : {}),
    ...(Number(row.side_effect_recorded) === 1 ? { sideEffectRecorded: true } : {}),
    ...(Number(row.trusted_direct_user) === 1 ? { trustedDirectUser: true } : {}),
    ...(row.invocation_id ? { invocationId: String(row.invocation_id) } : {}),
    ...(row.task_id ? { taskId: String(row.task_id) } : {}),
    state: row.state as BotHomeRequest['state'],
    ...(row.error ? { error: String(row.error) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

export function mapTaskRow(row: Record<string, unknown>): BotTaskRecord {
  const state = parseJson<Partial<BotTaskRecord>>(row.state_json, {})
  return {
    taskId: String(row.task_id),
    homeId: asBotHomeId(String(row.home_id)),
    botId: String(row.bot_id),
    originRequestId: String(row.origin_request_id),
    goal: String(row.goal),
    status: row.status as BotTaskRecord['status'],
    ...(state.dispatch ? { dispatch: state.dispatch } : {}),
    messageEntryIds: state.messageEntryIds ?? [],
    constraints: state.constraints ?? [],
    alternatives: state.alternatives ?? [],
    decisions: state.decisions ?? [],
    effects: state.effects ?? [],
    dependencies: state.dependencies ?? [],
    openQuestions: state.openQuestions ?? [],
    artifactRefs: state.artifactRefs ?? [],
    sessionRefs: state.sessionRefs ?? [],
    ...(state.speakerSessionRef ? { speakerSessionRef: state.speakerSessionRef } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

export function mapInvocationRow(row: Record<string, unknown>): BotInvocationRecord {
  const payload = parseJson<{ result?: unknown; error?: string; projectPath?: string }>(row.payload_json, {})
  return {
    invocationId: String(row.invocation_id),
    homeId: asBotHomeId(String(row.home_id)),
    botId: String(row.bot_id),
    taskId: String(row.task_id),
    ...(row.parent_invocation_id ? { parentInvocationId: String(row.parent_invocation_id) } : {}),
    kind: row.kind as BotInvocationRecord['kind'],
    ...(row.run_id ? { runId: String(row.run_id) } : {}),
    ...(row.session_env_id && row.session_id
      ? {
          sessionRef: {
            environmentId: String(row.session_env_id),
            sessionId: String(row.session_id),
            ...(payload.projectPath ? { projectPath: payload.projectPath } : {}),
          },
        }
      : {}),
    ...(row.program_revision ? { programRevision: String(row.program_revision) } : {}),
    ...(row.writer_token ? { writerToken: String(row.writer_token) } : {}),
    status: row.status as BotInvocationRecord['status'],
    ...(row.dispatch_phase ? { dispatchPhase: row.dispatch_phase as BotInvocationRecord['dispatchPhase'] } : {}),
    ...(row.boot_id ? { bootId: String(row.boot_id) } : {}),
    ...(payload.result !== undefined ? { result: payload.result } : {}),
    ...(payload.error ? { error: payload.error } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

export function mapInteractionRow(row: Record<string, unknown>): BotHomeInteraction {
  const options = parseJson<string[] | undefined>(row.options_json, undefined)
  const meta = parseJson<{
    interactionKind?: BotHomeInteraction['interactionKind']
    toolName?: string
    questions?: BotHomeInteraction['questions']
  } | undefined>(row.payload_json, undefined)
  const answer = row.answer_json !== null && row.answer_json !== undefined
    ? parseJson<unknown>(row.answer_json, undefined)
    : undefined
  return {
    questionId: String(row.question_id),
    homeId: asBotHomeId(String(row.home_id)),
    botId: String(row.bot_id),
    ...(row.task_id ? { taskId: String(row.task_id) } : {}),
    ownerKind: row.owner_kind as BotHomeInteraction['ownerKind'],
    ownerId: String(row.owner_id),
    ownerRevision: Number(row.owner_revision),
    replyTarget: String(row.reply_target),
    ...(meta?.interactionKind ? { interactionKind: meta.interactionKind } : {}),
    ...(meta?.toolName ? { toolName: meta.toolName } : {}),
    prompt: String(row.prompt),
    ...(options?.length ? { options } : {}),
    ...(meta?.questions?.length ? { questions: meta.questions } : {}),
    state: row.state as BotHomeInteraction['state'],
    ...(row.answered_by ? { answeredBy: String(row.answered_by) } : {}),
    ...(answer !== undefined ? { answer } : {}),
    createdAt: String(row.created_at),
    ...(row.settled_at ? { settledAt: String(row.settled_at) } : {}),
  }
}

export function mapSuggestionRow(row: Record<string, unknown>): BotHomeSuggestionRecord {
  return {
    suggestionId: String(row.suggestion_id),
    homeId: asBotHomeId(String(row.home_id)),
    botId: String(row.bot_id),
    entryId: String(row.entry_id),
    sourceEnvironmentId: String(row.source_env_id),
    ...(row.source_session_id ? { sourceSessionId: String(row.source_session_id) } : {}),
    title: String(row.title),
    tldr: String(row.tldr),
    prompt: String(row.prompt),
    ...(row.cwd ? { cwd: String(row.cwd) } : {}),
    state: row.state === 'launched' ? 'launched' : 'pending',
    ...(row.launched_request_id ? { launchedRequestId: String(row.launched_request_id) } : {}),
    ...(row.launched_session_id ? { launchedSessionId: String(row.launched_session_id) } : {}),
    ...(row.launched_by ? { launchedBy: String(row.launched_by) } : {}),
    createdAt: String(row.created_at),
    ...(row.launched_at ? { launchedAt: String(row.launched_at) } : {}),
  }
}

export function mapEventDeliveryRow(row: Record<string, unknown>): BotBehaviorEventDeliveryRecord {
  return {
    eventId: String(row.event_id),
    botId: String(row.bot_id),
    homeId: asBotHomeId(String(row.home_id)),
    eventType: String(row.event_type) as BotPipelineEventType,
    ...(row.session_id ? { sessionId: String(row.session_id) } : {}),
    payload: parseJson<BotBehaviorEvent>(row.payload_json, {} as BotBehaviorEvent),
    status: row.status as BotBehaviorEventDeliveryRecord['status'],
    attempts: Number(row.attempts ?? 0),
    ...(row.last_error ? { lastError: String(row.last_error) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

export function mapChangeRow(row: Record<string, unknown>): BotHomeChangeEvent {
  const payload = parseJson<Partial<BotHomeChangeEvent>>(row.payload_json, {})
  return {
    changeSeq: Number(row.change_seq),
    homeId: asBotHomeId(String(row.home_id)),
    botId: String(row.bot_id),
    kind: row.kind as BotHomeChangeEvent['kind'],
    ...(payload.entry ? { entry: payload.entry } : {}),
    ...(payload.task ? { task: payload.task } : {}),
    ...(payload.interaction ? { interaction: payload.interaction } : {}),
    ...(payload.readPosition ? { readPosition: payload.readPosition } : {}),
    ...(payload.suggestion ? { suggestion: payload.suggestion } : {}),
    timestamp: String(row.created_at),
  }
}

export function mapReadPositionRow(row: Record<string, unknown>): BotHomeReadPosition {
  return {
    homeId: asBotHomeId(String(row.home_id)),
    principalId: String(row.principal_id),
    lastPosition: Number(row.last_position),
    lastChangeSeq: Number(row.last_change_seq),
    updatedAt: String(row.updated_at),
  }
}

export function getBotKv(db: Database.Database, botId: string, key: string): unknown {
  ensureBotHomeSchema(db)
  const row = db.prepare('SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = ?').get(botId, key) as { value_json: string } | undefined
  if (!row) return undefined
  return parseJson(row.value_json, undefined)
}

export function setBotKv(db: Database.Database, botId: string, key: string, value: unknown): void {
  ensureBotHomeSchema(db)
  if (value === undefined) {
    deleteBotKv(db, botId, key)
    return
  }
  const now = new Date().toISOString()
  db.prepare(`
    INSERT INTO bot_kv (bot_id, key, value_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(bot_id, key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at
  `).run(botId, key, JSON.stringify(value), now)
}

export function deleteBotKv(db: Database.Database, botId: string, key: string): void {
  ensureBotHomeSchema(db)
  db.prepare('DELETE FROM bot_kv WHERE bot_id = ? AND key = ?').run(botId, key)
}

export function listBotKv(db: Database.Database, botId: string, prefix?: string): Record<string, unknown> {
  ensureBotHomeSchema(db)
  const rows = (prefix
    ? db.prepare('SELECT key, value_json FROM bot_kv WHERE bot_id = ? AND key LIKE ? ORDER BY key ASC').all(botId, `${prefix}%`)
    : db.prepare('SELECT key, value_json FROM bot_kv WHERE bot_id = ? ORDER BY key ASC').all(botId)) as Array<{ key: string; value_json: string }>
  const out: Record<string, unknown> = {}
  for (const row of rows) {
    out[row.key] = parseJson(row.value_json, undefined)
  }
  return out
}

export function appendBotBehaviorLog(db: Database.Database, entry: BotBehaviorRunLog): void {
  ensureBotHomeSchema(db)
  db.prepare(`
    INSERT INTO bot_behavior_logs (
      id, bot_id, event_type, behavior_id, behavior_file, mode, status, action,
      duration_ms, error, trace_json, revision_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.id,
    entry.botId,
    entry.eventType,
    entry.behaviorId,
    entry.behaviorFile,
    '',
    entry.status,
    entry.action ?? null,
    entry.durationMs,
    entry.error ? (entry.error.match(/^Behavior timed out after [0-9]+ms$/)?.[0] ?? 'Bot script failed') : null,
    entry.trace ? JSON.stringify(entry.trace.map(({ kind }) => ({ kind, target: kind.split('.').pop() }))) : null,
    entry.revisionId ?? null,
    entry.createdAt,
  )
}

export function listBotBehaviorLogs(db: Database.Database, botId: string, options?: { behaviorFile?: string; limit?: number }): BotBehaviorRunLog[] {
  ensureBotHomeSchema(db)
  const limit = options?.limit && options.limit > 0 ? options.limit : 200
  const rows = (options?.behaviorFile
    ? db.prepare(`
        SELECT * FROM bot_behavior_logs
        WHERE bot_id = ? AND behavior_file = ?
        ORDER BY rowid DESC LIMIT ?
      `).all(botId, options.behaviorFile, limit)
    : db.prepare(`
        SELECT * FROM bot_behavior_logs
        WHERE bot_id = ?
        ORDER BY rowid DESC LIMIT ?
      `).all(botId, limit)) as Array<Record<string, unknown>>
  return rows.map((row) => ({
    id: String(row.id),
    botId: String(row.bot_id),
    eventType: String(row.event_type) as BotPipelineEventType,
    behaviorId: String(row.behavior_id),
    behaviorFile: String(row.behavior_file),
    status: String(row.status) as BotBehaviorRunLog['status'],
    ...(row.action ? { action: String(row.action) } : {}),
    durationMs: Number(row.duration_ms ?? 0),
    ...(row.error ? { error: String(row.error) } : {}),
    ...(row.trace_json ? { trace: parseJson<BotBehaviorDryRunTraceEntry[]>(row.trace_json, []) } : {}),
    ...(row.revision_id ? { revisionId: String(row.revision_id) } : {}),
    createdAt: String(row.created_at),
  }))
}

export function clearBotBehaviorLogs(db: Database.Database, botId: string, behaviorFile?: string): void {
  ensureBotHomeSchema(db)
  if (behaviorFile) {
    db.prepare('DELETE FROM bot_behavior_logs WHERE bot_id = ? AND behavior_file = ?').run(botId, behaviorFile)
  } else {
    db.prepare('DELETE FROM bot_behavior_logs WHERE bot_id = ?').run(botId)
  }
}
