import type { PermissionMode, SandboxMode } from '@superone/shared/agent-types'
import {
  RESTART_RESUME_MESSAGE,
  continueRecordedSessions,
  takeRestartResume,
  writeRestartResume,
  type RestartResumeRecord,
} from '@superone/runtime/session/restart-resume'
import { settleRestartedTurn } from '../db-sessions'
import log from '../logger'
import type { SessionManagerImpl } from './session-manager'

type Sessions = Pick<SessionManagerImpl, 'getSession' | 'resumeSession' | 'streamingSessionIds'>

/** Called while quitting to install an update, before sessions are disposed. */
export function recordRestartResumes(sessions: Pick<Sessions, 'streamingSessionIds'>, filePath: string): void {
  try {
    const ids = sessions.streamingSessionIds()
    writeRestartResume(filePath, ids)
    if (ids.length > 0) log.info('[restart-resume] recorded %d running session(s)', ids.length)
  } catch (err) {
    log.warn('[restart-resume] could not record running sessions: %s', String(err))
  }
}

/**
 * First step after an update restart, before anything loads a session: take
 * the record and settle the turns the restart cut off, so no window, phone or
 * controller ever reads them as interrupted.
 */
export function settleAfterRestart(filePath: string): RestartResumeRecord | null {
  const record = takeRestartResume(filePath)
  for (const sessionId of record?.sessionIds ?? []) {
    try {
      settleRestartedTurn(sessionId)
    } catch (err) {
      log.warn('[restart-resume] could not settle sid=%s: %s', sessionId, String(err))
    }
  }
  return record
}

/**
 * Continue the settled turns unnoticed (`@superone/runtime/session/restart-resume`):
 * each gets a model-only host wake on its provider session, with no bubble.
 */
export async function continueAfterRestart(record: RestartResumeRecord, deps: {
  sessions: Pick<Sessions, 'getSession' | 'resumeSession'>
  /** Session prefs for a session that stored none, as a scheduled send resumes it. */
  resumeDefaults: () => { permissionMode: PermissionMode; sandboxMode: SandboxMode | undefined }
  retryDelayMs?: number
}): Promise<void> {
  log.info('[restart-resume] continuing %d session(s)', record.sessionIds.length)
  await continueRecordedSessions(record, async (sessionId, clientMessageId, accepted) => {
    const session = deps.sessions.getSession(sessionId)
      ?? deps.sessions.resumeSession(sessionId, { ...deps.resumeDefaults(), passive: true })
    // Something else already started a turn here; it is the continuation.
    if (session.isStreaming()) return
    // Cut off before the harness created its own session: a continuation
    // would reach an agent with no memory of the task.
    if (!session.snapshot.providerSessionId) return
    await session.send(
      { content: RESTART_RESUME_MESSAGE, clientMessageId, source: 'task-notification' },
      { onInputAccepted: accepted },
    )
  }, {
    ...(deps.retryDelayMs !== undefined ? { retryDelayMs: deps.retryDelayMs } : {}),
    onError: (sessionId, attempt, err) => log.warn('[restart-resume] sid=%s attempt %d failed: %s', sessionId, attempt, String(err)),
  })
}
