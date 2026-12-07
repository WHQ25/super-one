/**
 * Local rows of collaboration endpoints whose own project is on another
 * machine. The mailbox keys its endpoints by session rows, and a session row
 * needs a project, so such endpoints share one hidden project per machine.
 */

import { randomUUID } from 'crypto'
import { getDb } from '../db/database'
import { REMOTE_ENDPOINT_PROJECT_PREFIX } from '../db/remote-endpoint-project'

/** Insert the hidden row of `sessionId`, an endpoint on `environmentId`; an existing row is kept. */
export function ensureRemoteEndpointRow(
  sessionId: string,
  machine: { environmentId: string; label: string },
  title?: string | null,
): void {
  const db = getDb()
  const path = `${REMOTE_ENDPOINT_PROJECT_PREFIX}${machine.environmentId}`
  const now = new Date().toISOString()
  db.transaction(() => {
    db.prepare(`
      INSERT INTO projects (id, path, name, added_at, hidden_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(path) DO NOTHING
    `).run(randomUUID(), path, machine.label, now, now)
    const project = db.prepare('SELECT id FROM projects WHERE path = ?').get(path) as { id: string }
    db.prepare(`
      INSERT INTO sessions (id, project_id, title, created_at, last_user_message_at, is_hidden)
      VALUES (?, ?, ?, ?, ?, 1)
      ON CONFLICT(id) DO NOTHING
    `).run(sessionId, project.id, title ?? null, now, now)
  })()
}
