import type { SessionRef } from '@superone/shared/environment/refs'
/**
 * "Some project's session list just changed" — the one signal remote clients
 * re-read their list on.
 *
 * Its own module rather than a corner of `db-sessions`: the writes that change a
 * session list are split across `db-sessions` (rename/pin/hide/delete) and
 * `session/session-repo` (insert/upsert/fork), and `db-sessions` already imports
 * from `session-repo`. Anything shared has to sit below both of them.
 *
 * Registered at the writes rather than at the callers: the same mutations are
 * reached from IPC, the session manager, automations and remote commands, and a
 * notification hung off each of those would be missed by whichever call site is
 * added next.
 */
/**
 * `sessionId` names the one session a write changed; a bulk write leaves it
 * out. `remoteOnly` is a change only remote clients need to hear.
 */
export type SessionListWatcher = (projectPath: string, sessionId?: string, options?: SessionListNotifyOptions) => void

export interface SessionListNotifyOptions {
  remoteOnly?: boolean
}

const sessionListWatchers = new Set<SessionListWatcher>()

export function watchSessionList(watcher: SessionListWatcher): () => void {
  sessionListWatchers.add(watcher)
  return () => { sessionListWatchers.delete(watcher) }
}

/** No-op for a project that could not be resolved — there is nothing to name. */
export function notifySessionList(projectPath: string | null | undefined, sessionId?: string, options?: SessionListNotifyOptions): void {
  if (!projectPath) return
  for (const watcher of sessionListWatchers) watcher(projectPath, sessionId, options)
}

/**
 * "The host's project list changed" — a project was registered, removed or
 * renamed. Same reasoning as the session list: registration is reached from
 * IPC, remote `add_project`, clone and collaboration spawns, so the signal hangs
 * off the recents store rather than any one of them.
 */
const projectListWatchers = new Set<() => void>()

export function watchProjectList(watcher: () => void): () => void {
  projectListWatchers.add(watcher)
  return () => { projectListWatchers.delete(watcher) }
}

export function notifyProjectList(): void {
  for (const watcher of projectListWatchers) watcher()
}

/**
 * "These sessions no longer exist" — the signal everything that holds
 * per-session state outside the database reclaims on (the sync zone under
 * userData, its transfer jobs). Same reasoning as the list watcher: three
 * entry points delete sessions (one IPC, "delete older", `session_cleanup`),
 * and a cleanup hung off one of them was missed by the other two.
 */
export type SessionDeleteWatcher = (sessionIds: string[]) => void

const sessionDeleteWatchers = new Set<SessionDeleteWatcher>()

export function watchSessionDeletes(watcher: SessionDeleteWatcher): () => void {
  sessionDeleteWatchers.add(watcher)
  return () => { sessionDeleteWatchers.delete(watcher) }
}

export function notifySessionsDeleted(sessionIds: string[]): void {
  if (sessionIds.length === 0) return
  for (const watcher of sessionDeleteWatchers) watcher(sessionIds)
}

export type SessionSettleWatcher = (sessionId: string) => void

const sessionSettleWatchers = new Set<SessionSettleWatcher>()

export function watchSessionSettles(watcher: SessionSettleWatcher): () => void {
  sessionSettleWatchers.add(watcher)
  return () => { sessionSettleWatchers.delete(watcher) }
}

export function notifySessionSettled(sessionId: string): void {
  for (const watcher of sessionSettleWatchers) watcher(sessionId)
}

/** Runtime close, including remote sessions, independently of durable row deletion. */
const sessionCloseWatchers = new Set<(ref: SessionRef) => void>()

export function watchSessionCloses(watcher: (ref: SessionRef) => void): () => void {
  sessionCloseWatchers.add(watcher)
  return () => { sessionCloseWatchers.delete(watcher) }
}

export function notifySessionClosed(ref: SessionRef): void {
  for (const watcher of sessionCloseWatchers) watcher(ref)
}

/**
 * "A bot's row changed" — its definition, its Home Thread, its unread count or
 * its state. Unread is written where the read receipt is (`db-sessions`), so the
 * signal sits here with the other list signals.
 */
const botListWatchers = new Set<() => void>()

export function watchBotList(watcher: () => void): () => void {
  botListWatchers.add(watcher)
  return () => { botListWatchers.delete(watcher) }
}

export function notifyBotList(): void {
  for (const watcher of botListWatchers) watcher()
}
