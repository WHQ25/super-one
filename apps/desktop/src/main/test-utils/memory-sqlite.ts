import { DatabaseSync } from 'node:sqlite'
import type Database from 'better-sqlite3'

/**
 * An in-memory `node:sqlite` database with the slice of the better-sqlite3 API
 * the desktop stores use (`exec`, `prepare`, `transaction`). Real SQL, so a
 * store's queries are exercised rather than mocked.
 */
export function memorySqlite(schema = ''): Database.Database {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  if (schema) db.exec(schema)
  const transaction = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
    db.exec('BEGIN')
    try {
      const result = fn(...args)
      db.exec('COMMIT')
      return result
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  return Object.assign(db, { transaction }) as unknown as Database.Database
}

/** The `projects` / `sessions` columns bots, sessions and lists read. */
/** The collaboration grant, mailbox and continuation tables, for tests that go through `CollaborationStore`. */
export const COLLABORATION_TABLES_DDL = `
  CREATE TABLE session_collaboration_grants (
    credential_hash TEXT PRIMARY KEY,
    credential_secret TEXT,
    credential_hint TEXT NOT NULL DEFAULT '',
    parent_session_id TEXT NOT NULL,
    child_session_id TEXT,
    agent_id TEXT NOT NULL,
    task TEXT NOT NULL DEFAULT '',
    config_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    task_sent INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'spawn',
    started_at TEXT
  );
  CREATE TABLE session_collaboration_messages (
    id TEXT PRIMARY KEY,
    credential_hash TEXT NOT NULL,
    sender_session_id TEXT NOT NULL,
    recipient_session_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    content TEXT NOT NULL,
    client_message_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE session_collaboration_cursors (
    credential_hash TEXT NOT NULL,
    session_id TEXT NOT NULL,
    last_sequence INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (credential_hash, session_id)
  );
  CREATE TABLE IF NOT EXISTS session_continuations (
    from_session_id TEXT PRIMARY KEY,
    to_session_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`

export const CORE_TABLES_DDL = `
  CREATE TABLE IF NOT EXISTS session_continuations (
    from_session_id TEXT PRIMARY KEY,
    to_session_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    path TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    added_at TEXT NOT NULL,
    extra_dirs_json TEXT NOT NULL DEFAULT '[]',
    is_user_renamed INTEGER NOT NULL DEFAULT 0,
    hidden_at TEXT
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT,
    created_at TEXT NOT NULL,
    last_user_message_at TEXT,
    provider TEXT,
    provider_id TEXT,
    is_hidden INTEGER DEFAULT 0,
    is_settled INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER DEFAULT 0,
    is_worktree INTEGER DEFAULT 0,
    is_automation INTEGER DEFAULT 0,
    automation_id TEXT,
    git_branch TEXT,
    worktree_path TEXT,
    provider_session_id TEXT,
    api_provider_id TEXT,
    acp_agent_id TEXT,
    selected_model TEXT,
    selected_effort TEXT,
    tags_json TEXT,
    remote_controller_json TEXT,
    seen_completed_message_id TEXT
  );
`
