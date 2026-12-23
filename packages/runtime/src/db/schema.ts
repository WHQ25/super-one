/** SQLite schema generation 1 — Phase 1 vertical slice. */
import { SESSION_CONTINUATION_TABLE_DDL } from '../collaboration/store'
import { COLLABORATION_WAKE_TABLE_DDL } from '../collaboration/wake-queue'
import { USAGE_STATS_TABLE_DDL } from '../session/usage-stats'

export const SCHEMA_SQL = `
${COLLABORATION_WAKE_TABLE_DDL}
${SESSION_CONTINUATION_TABLE_DDL}
${USAGE_STATS_TABLE_DDL}
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pairing_tokens (
  token_id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  issuer TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS client_sessions (
  client_session_id TEXT PRIMARY KEY NOT NULL,
  device_public_key_pem TEXT NOT NULL,
  device_public_key_fingerprint TEXT NOT NULL,
  label TEXT,
  scopes_json TEXT NOT NULL,
  refresh_family_id TEXT NOT NULL,
  refresh_hash TEXT NOT NULL,
  refresh_expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_client_sessions_refresh_hash
  ON client_sessions(refresh_hash);

CREATE TABLE IF NOT EXISTS refresh_reuse_log (
  refresh_hash TEXT PRIMARY KEY NOT NULL,
  client_session_id TEXT NOT NULL,
  seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ws_tickets (
  ticket_id TEXT PRIMARY KEY NOT NULL,
  ticket_hash TEXT NOT NULL UNIQUE,
  client_session_id TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  proof_thumbprint TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (client_session_id) REFERENCES client_sessions(client_session_id)
);

CREATE TABLE IF NOT EXISTS idempotency_receipts (
  client_identity TEXT NOT NULL,
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_payload_hash TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (client_identity, operation, idempotency_key)
);

CREATE TABLE IF NOT EXISTS environment_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  timestamp INTEGER NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_version INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  causation_request_id TEXT,
  environment_id TEXT NOT NULL,
  session_version INTEGER
);
CREATE INDEX IF NOT EXISTS idx_environment_events_aggregate
  ON environment_events(aggregate_type, aggregate_id, sequence);

CREATE TABLE IF NOT EXISTS session_read_models (
  session_id TEXT PRIMARY KEY NOT NULL,
  applied_version INTEGER NOT NULL,
  state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS acp_agent_models (
  agent_id TEXT PRIMARY KEY NOT NULL,
  models_json TEXT NOT NULL,
  config_id TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS acp_session_agents (
  session_id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_messages (
  session_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  message_json TEXT NOT NULL,
  PRIMARY KEY (session_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_session_messages_order ON session_messages(session_id, sort_order);

CREATE TABLE IF NOT EXISTS terminals (
  terminal_id TEXT PRIMARY KEY NOT NULL,
  cwd TEXT NOT NULL,
  title TEXT,
  cols INTEGER NOT NULL,
  rows INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  exited_at INTEGER,
  exit_code INTEGER
);

-- "Always allow in this project" rules for terminal_tabs run / attach, keyed by
-- the project path on this host (docs/features/terminal-agent-tools.md §5).
CREATE TABLE IF NOT EXISTS terminal_command_rules (
  project_key TEXT NOT NULL,
  pattern TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(project_key, pattern)
);

CREATE TABLE IF NOT EXISTS projects (
  project_id TEXT PRIMARY KEY NOT NULL,
  path TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  repo_identity TEXT,
  opened_at INTEGER,
  last_active_at INTEGER,
  extra_dirs_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  harness_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  title TEXT,
  status TEXT NOT NULL,
  transcript_json TEXT NOT NULL,
  pending_interaction_json TEXT,
  provider_resume TEXT,
  cwd TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  is_pinned INTEGER NOT NULL DEFAULT 0,
  is_hidden INTEGER NOT NULL DEFAULT 0,
  is_settled INTEGER NOT NULL DEFAULT 0,
  is_user_renamed INTEGER NOT NULL DEFAULT 0,
  controller_client_session_id TEXT,
  host_action_capability_version INTEGER NOT NULL DEFAULT 0,
  host_action_tool_groups_json TEXT NOT NULL DEFAULT '[]',
  always_allowed_tools_json TEXT NOT NULL DEFAULT '[]',
  -- Durable per-session turn defaults (permissionMode/sandboxMode/model/effort/apiProviderId)
  settings_json TEXT,
  -- Automation ownership markers (filterable in session.list metadata)
  is_automation INTEGER NOT NULL DEFAULT 0,
  automation_id TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS scheduled_sends (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
  send_at INTEGER NOT NULL,
  armed INTEGER NOT NULL,
  source TEXT NOT NULL,
  message TEXT,
  attachments TEXT,
  delivery_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scheduled_sends_due ON scheduled_sends(armed, send_at);

-- Host Action channel (durable poll/claim/respond). Also ensured at open time.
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

CREATE TABLE IF NOT EXISTS host_action_targets (
  action_id TEXT PRIMARY KEY NOT NULL,
  member TEXT NOT NULL,
  zone_paths_json TEXT NOT NULL DEFAULT '[]',
  confirmation_pending INTEGER NOT NULL DEFAULT 0,
  paused_at INTEGER
);

CREATE TABLE IF NOT EXISTS control_leases (
  resource_key TEXT PRIMARY KEY NOT NULL,
  lease_id TEXT NOT NULL,
  resource_json TEXT NOT NULL,
  holder_client_id TEXT NOT NULL,
  generation TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  epoch TEXT NOT NULL,
  delegate TEXT NOT NULL DEFAULT '',
  yields INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS collaboration_messages (
  message_id TEXT PRIMARY KEY NOT NULL,
  environment_id TEXT NOT NULL,
  from_session_id TEXT NOT NULL,
  to_session_id TEXT,
  mailbox TEXT NOT NULL,
  body_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Credential-scoped collaboration grants + mailbox (desktop parity).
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
CREATE INDEX IF NOT EXISTS idx_session_collaboration_parent
  ON session_collaboration_grants(parent_session_id);
CREATE INDEX IF NOT EXISTS idx_session_collaboration_child
  ON session_collaboration_grants(child_session_id);

CREATE TABLE IF NOT EXISTS session_continuations (
  from_session_id TEXT PRIMARY KEY NOT NULL,
  to_session_id TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL
);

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

-- Phase 3: Harness installation catalog (intent + readiness; secrets by ref only).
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

-- Project-scoped automations (scheduler + runNow spawn sessions on the node).
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  agent_config_json TEXT NOT NULL,
  schedule_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_run_status TEXT,
  last_run_session_id TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automations_project ON automations(project_id);
CREATE INDEX IF NOT EXISTS idx_automations_next_run ON automations(enabled, next_run_at);

-- Session-layer provider profiles (desktop session_providers parity).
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

-- Mesh membership sessions: one row per mesh-key fingerprint. No pairing token,
-- refresh credential, access token, or websocket ticket.
CREATE TABLE IF NOT EXISTS mesh_client_sessions (
  client_session_id TEXT PRIMARY KEY NOT NULL,
  member_fingerprint TEXT NOT NULL UNIQUE,
  public_key_pem TEXT NOT NULL,
  kind TEXT NOT NULL,
  suspended INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS capability_grants (
  member_fingerprint TEXT NOT NULL,
  origin_member TEXT NOT NULL,
  capability_id TEXT NOT NULL,
  scope_json TEXT,
  written_by TEXT NOT NULL,
  delegation_json TEXT,
  PRIMARY KEY (member_fingerprint, origin_member, capability_id)
);

CREATE TABLE IF NOT EXISTS capability_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  capability_id TEXT NOT NULL,
  direct_caller TEXT NOT NULL,
  reported_chain_json TEXT NOT NULL,
  origin_member TEXT NOT NULL,
  outcome TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mesh_roster (
  mesh_id TEXT PRIMARY KEY NOT NULL,
  records_json TEXT NOT NULL,
  roster_hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS session_artifact_peers (
  session_id TEXT NOT NULL,
  client_session_id TEXT NOT NULL,
  producer_fingerprint TEXT NOT NULL,
  provider_tag TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, producer_fingerprint)
);

CREATE TABLE IF NOT EXISTS peer_artifacts (
  session_id TEXT NOT NULL,
  producer_fingerprint TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  woken INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, producer_fingerprint, relative_path)
);

CREATE TABLE IF NOT EXISTS session_client_state (
  session_id TEXT PRIMARY KEY NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0,
  log_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS session_produced_paths (
  session_id TEXT NOT NULL,
  path TEXT NOT NULL,
  member_fingerprint TEXT NOT NULL,
  PRIMARY KEY (session_id, path)
);
`

export const SCHEMA_GENERATION = 1
