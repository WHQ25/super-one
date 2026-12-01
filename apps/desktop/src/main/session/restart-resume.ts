import {
  RESTART_RESUME_MESSAGE,
  restartResumeMessageId,
  takeRestartResume,
  writeRestartResume,
} from '@superone/runtime/session/restart-resume'
import log from '../logger'
import type { SessionManagerImpl } from './session-manager'

type Sessions = Pick<SessionManagerImpl, 'getSession' | 'resumeSession' | 'streamingSessionIds'>

/** Attempts per session: the first send can race a harness still warming up after launch. */
const ATTEMPTS = 3
const RETRY_DELAY_MS = 10_000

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
export async function resumeSessionsAfterRestart(
  sessions: Sessions,
  filePath: string,
  retryDelayMs = RETRY_DELAY_MS,
): Promise<void> {
  const record = takeRestartResume(filePath)
  if (!record) return
  log.info('[restart-resume] continuing %d session(s)', record.sessionIds.length)
  await Promise.allSettled(record.sessionIds.map(async (sessionId) => {
    const clientMessageId = restartResumeMessageId(sessionId, record.at)
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        const session = sessions.getSession(sessionId) ?? sessions.resumeSession(sessionId, { passive: true })
        // Something else already started a turn here; it is the continuation.
        if (session.isStreaming()) return
        await session.send({ content: RESTART_RESUME_MESSAGE, clientMessageId })
        return
      } catch (err) {
        log.warn('[restart-resume] sid=%s attempt %d failed: %s', sessionId, attempt, String(err))
        if (attempt < ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
      }
    }
  }))
}
