import type { PermissionMode, SandboxMode } from '@superone/shared/agent-types'
import {
  RESTART_RESUME_MESSAGE,
  continueRecordedSessions,
  takeRestartResume,
  writeRestartResume,
} from '@superone/runtime/session/restart-resume'
import log from '../logger'
import type { SessionManagerImpl } from './session-manager'

type Sessions = Pick<SessionManagerImpl, 'getSession' | 'resumeSession' | 'streamingSessionIds'>

/** Called while quitting to install an update, before sessions are disposed. */
export function recordRestartResumes(sessions: Sessions, filePath: string): void {
  try {
    const ids = sessions.streamingSessionIds()
    writeRestartResume(filePath, ids)
    if (ids.length > 0) log.info('[restart-resume] recorded %d running session(s)', ids.length)
  } catch (err) {
    log.warn('[restart-resume] could not record running sessions: %s', String(err))
  }
}

/** Continue the sessions an update restart interrupted (`@superone/runtime/session/restart-resume`). */
export async function resumeSessionsAfterRestart(deps: {
  sessions: Sessions
  filePath: string
  /** Session prefs for a session that stored none, as a scheduled send resumes it. */
  resumeDefaults: () => { permissionMode: PermissionMode; sandboxMode: SandboxMode | undefined }
  retryDelayMs?: number
}): Promise<void> {
  const record = takeRestartResume(deps.filePath)
  if (!record) return
  log.info('[restart-resume] continuing %d session(s)', record.sessionIds.length)
  await continueRecordedSessions(record, async (sessionId, clientMessageId, accepted) => {
    const session = deps.sessions.getSession(sessionId)
      ?? deps.sessions.resumeSession(sessionId, { ...deps.resumeDefaults(), passive: true })
    // Something else already started a turn here; it is the continuation.
    if (session.isStreaming()) return
    // Cut off before the harness created its own session: a continuation
    // would reach an agent with no memory of the task.
    if (!session.snapshot.providerSessionId) return
    await session.send({ content: RESTART_RESUME_MESSAGE, clientMessageId }, { onInputAccepted: accepted })
  }, {
    ...(deps.retryDelayMs !== undefined ? { retryDelayMs: deps.retryDelayMs } : {}),
    onError: (sessionId, attempt, err) => log.warn('[restart-resume] sid=%s attempt %d failed: %s', sessionId, attempt, String(err)),
  })
}
