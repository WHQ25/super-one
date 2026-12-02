import { EventEmitter } from 'node:events'
import type { CollaborationMailboxMessage } from '@superone/shared/collaboration-mailbox'
import { CollaborationStore, listUnreadMailbox } from '@superone/runtime/collaboration'
import { getDb } from '../db/database'

const events = new EventEmitter()

/** getDb() is resolved per call: tests and app startup swap the database handle. */
export function collaborationStore(): CollaborationStore {
  return new CollaborationStore(getDb())
}

/** The collaboration parent that spawned `sessionId`; null for any other session. */
export function spawnParentOf(sessionId: string): string | null {
  return collaborationStore().spawnGrantForChild(sessionId)?.parent_session_id ?? null
}

export function onCollaborationMailboxChanged(listener: (sessionId: string | null) => void): () => void {
  events.on('changed', listener)
  return () => { events.off('changed', listener) }
}

/** `null`: any session's mailbox may have changed. */
export function notifyCollaborationMailboxChanged(sessionId: string | null): void {
  events.emit('changed', sessionId)
}

/** Viewing the mailbox never advances the agent's retrieval cursor. */
export function listUnreadCollaborationMessages(sessionId: string): CollaborationMailboxMessage[] {
  const title = getDb().prepare('SELECT title FROM sessions WHERE id = ?')
  return listUnreadMailbox(collaborationStore(), sessionId, (id) => (title.get(id) as { title: string | null } | undefined)?.title ?? null)
}
