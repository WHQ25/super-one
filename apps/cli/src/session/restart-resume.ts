import { join } from 'node:path'
import {
  RESTART_INTENT_FILE,
  RESTART_RESUME_FILE,
  continueRecordedSessions,
  takeRestartIntent,
  takeRestartResume,
  writeRestartResume,
} from '@superone/runtime/session/restart-resume'
import type { SessionRuntime } from '@superone/runtime/session'

type Sessions = Pick<SessionRuntime, 'get' | 'sendWithoutLease' | 'prepareRestart' | 'settleRestartedTurn'>

/**
 * On stop: when an upgrade's restart script announced this stop, record the
 * running sessions, and those with background work, so the next start
 * continues them. Must run before the runtime aborts its turns.
 */
export function recordNodeRestartResumes(nodeHome: string, sessions: Pick<Sessions, 'prepareRestart'>): void {
  try {
    if (!takeRestartIntent(join(nodeHome, RESTART_INTENT_FILE))) return
    writeRestartResume(join(nodeHome, RESTART_RESUME_FILE), sessions.prepareRestart())
  } catch (error) {
    console.warn('[restart-resume] could not record running sessions', error)
  }
}

/** On start: continue, unnoticed, the turns the last intentional restart cut off. */
export async function resumeNodeSessionsAfterRestart(nodeHome: string, sessions: Sessions, retryDelayMs?: number): Promise<void> {
  // A marker left by a restart that never reached this node must not turn a
  // later, unrelated stop into one that resumes.
  takeRestartIntent(join(nodeHome, RESTART_INTENT_FILE))
  const record = takeRestartResume(join(nodeHome, RESTART_RESUME_FILE))
  if (!record) return
  await continueRecordedSessions(record, async ({ sessionId, clientMessageId, message, cutTurn }, accepted) => {
    const session = sessions.get(sessionId)
    if (!session || session.closed || session.status === 'streaming' || session.pendingInteraction) return
    // Cut off before the harness created its own session: a continuation
    // would reach an agent with no memory of the task.
    if (!session.providerResume) return
    if (cutTurn) sessions.settleRestartedTurn(sessionId)
    // A model-only host wake: no bubble. The session's stored model,
    // permission and sandbox settings apply.
    await sessions.sendWithoutLease({
      sessionId,
      text: message,
      requestId: clientMessageId,
      clientMessageId,
      source: 'task-notification',
    }, { onInputAccepted: accepted })
  }, {
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
    onError: (sessionId, attempt, error) => console.warn('[restart-resume] continuation failed', sessionId, attempt, error),
  })
}
