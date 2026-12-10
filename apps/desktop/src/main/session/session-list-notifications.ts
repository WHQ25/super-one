import type { AgentEvent, SessionListChangeRow } from '@superone/shared/agent-types'
import log from '../logger'
import { watchSessionList } from './session-list-watch'

export type SessionListChange = { upsert: SessionListChangeRow } | { remove: string }

/**
 * Durable list mutations must invalidate both desktop windows and paired phones.
 * A write that names its session sends phones that row (or its removal), so
 * they patch their list instead of re-reading it.
 */
export function bindSessionListNotifications(
  desktopChanged: (projectPath: string) => void,
  remoteEvent: (event: AgentEvent) => void,
  readChange: (projectPath: string, sessionId: string) => SessionListChange,
): () => void {
  return watchSessionList((projectPath, sessionId, options) => {
    if (!options?.remoteOnly) desktopChanged(projectPath)
    let change: SessionListChange | null = null
    // The write already committed: a failed row read costs phones a re-read, not the write.
    if (sessionId) {
      try { change = readChange(projectPath, sessionId) } catch (error) { log.warn('[session-list] change row read failed: %s', error) }
    }
    remoteEvent({ type: 'session_list_changed', projectPath, ...change })
  })
}
