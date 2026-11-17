import { openNodeDatabase } from '../db/database'
import { resolveMeshDbPath } from './db-path'

const MAX_LOG_ENTRIES = 500
const MAX_LOG_CHARS = 256 * 1024

function dbOf(nodeHome: string) {
  return openNodeDatabase(resolveMeshDbPath(nodeHome))
}

export function markSessionSeen(nodeHome: string, sessionId: string, seen: boolean): void {
  const db = dbOf(nodeHome)
  try {
    db.prepare(
      `INSERT INTO session_client_state (session_id, seen, log_json) VALUES (?, ?, '[]')
       ON CONFLICT(session_id) DO UPDATE SET seen = excluded.seen`,
    ).run(sessionId, seen ? 1 : 0)
  } finally {
    db.close()
  }
}

export function readSessionSeen(nodeHome: string, sessionId: string): boolean {
  const db = dbOf(nodeHome)
  try {
    const row = db.prepare(`SELECT seen FROM session_client_state WHERE session_id = ?`).get(sessionId) as { seen: number } | undefined
    return row?.seen === 1
  } finally {
    db.close()
  }
}

export function appendSessionLog(nodeHome: string, sessionId: string, entries: unknown[]): number {
  const db = dbOf(nodeHome)
  try {
    const row = db.prepare(`SELECT log_json FROM session_client_state WHERE session_id = ?`).get(sessionId) as { log_json: string } | undefined
    const prior = row ? JSON.parse(row.log_json) as unknown[] : []
    const combined = [...prior, ...entries].slice(-MAX_LOG_ENTRIES)
    let serialized = JSON.stringify(combined)
    while (serialized.length > MAX_LOG_CHARS && combined.length > 1) {
      combined.shift()
      serialized = JSON.stringify(combined)
    }
    db.prepare(
      `INSERT INTO session_client_state (session_id, seen, log_json) VALUES (?, 0, ?)
       ON CONFLICT(session_id) DO UPDATE SET log_json = excluded.log_json`,
    ).run(sessionId, serialized)
    return entries.length
  } finally {
    db.close()
  }
}

export function readSessionLog(nodeHome: string, sessionId: string): unknown[] {
  const db = dbOf(nodeHome)
  try {
    const row = db.prepare(`SELECT log_json FROM session_client_state WHERE session_id = ?`).get(sessionId) as { log_json: string } | undefined
    return row ? JSON.parse(row.log_json) as unknown[] : []
  } finally {
    db.close()
  }
}
