/**
 * Approvals of the retired saved Agent Profiles. Nothing reads or writes the
 * table any more; it stays so existing databases keep their schema.
 */
import type Database from 'better-sqlite3'

export function ensureAgentProfileApprovalSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_profile_approvals (
    profile_id TEXT PRIMARY KEY REFERENCES session_providers(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    approved_at INTEGER NOT NULL
  )`)
}
