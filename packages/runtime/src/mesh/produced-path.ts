import { openNodeDatabase } from '../db/database'
import { resolveMeshDbPath } from './db-path'

export function pathIsLocalToMember(input: {
  sessionId: string
  path: string
  memberFingerprint: string | undefined
  producedBy: (sessionId: string, path: string) => string | null
}): boolean {
  if (!input.memberFingerprint) return false
  return input.producedBy(input.sessionId, input.path) === input.memberFingerprint
}

export function recordProducedPath(nodeHome: string, sessionId: string, path: string, memberFingerprint: string): void {
  const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
  try {
    db.prepare(
      `INSERT INTO session_produced_paths (session_id, path, member_fingerprint) VALUES (?, ?, ?)
       ON CONFLICT(session_id, path) DO UPDATE SET member_fingerprint = excluded.member_fingerprint`,
    ).run(sessionId, path, memberFingerprint)
  } finally {
    db.close()
  }
}

export function producerOfPath(nodeHome: string, sessionId: string, path: string): string | null {
  const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
  try {
    const row = db.prepare(
      `SELECT member_fingerprint FROM session_produced_paths WHERE session_id = ? AND path = ?`,
    ).get(sessionId, path) as { member_fingerprint: string } | undefined
    return row?.member_fingerprint ?? null
  } finally {
    db.close()
  }
}
