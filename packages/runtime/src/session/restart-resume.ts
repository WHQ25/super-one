import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { RESTART_RESUME_ID_PREFIX } from '@superone/shared/host-wake'

/**
 * Sessions to continue after an intentional restart (an app update or a node
 * upgrade). A harness turn cannot survive its process (`turnReattach` is false
 * everywhere), so the host records which sessions were mid-turn just before it
 * goes down and, on the next start, continues each one on its stored provider
 * session (`coldSessionResume`). Background work a finished turn left running
 * (background commands, monitors, subagents) dies with the process too, so
 * those sessions are recorded as well and told to start again what they need.
 *
 * The continuation is meant to go unnoticed: the reply the restart cut off is
 * settled as complete rather than interrupted, and the continuation is a
 * model-only host wake (`isModelOnlyHostWake`) with no bubble, so the
 * transcript reads as if the agent had kept working.
 *
 * Only an intentional restart writes the record: after a crash nothing is
 * resumed, so a turn that crashes the host cannot restart itself in a loop.
 */
export const RESTART_RESUME_FILE = 'restart-resume.json'

/**
 * A record older than this is dropped unread. An update relaunches within
 * minutes; a host started long after it went down should not surprise its user
 * by picking up work from a previous day.
 */
export const RESTART_RESUME_MAX_AGE_MS = 60 * 60_000

export interface RestartResumeRecord {
  /** Epoch ms the record was written; part of each continuation's idempotency key. */
  at: number
  /** Sessions whose turn the restart cut off. */
  sessionIds: string[]
  /** Sessions between turns whose background work the restart stopped. Absent from older hosts' records. */
  backgroundSessionIds?: string[]
}

export type RestartResumeSessions = Pick<RestartResumeRecord, 'sessionIds' | 'backgroundSessionIds'>

/** Write the record atomically; no sessions writes nothing. */
export function writeRestartResume(filePath: string, sessions: RestartResumeSessions, now = Date.now()): void {
  const ids = [...new Set(sessions.sessionIds)]
  const background = [...new Set(sessions.backgroundSessionIds ?? [])].filter((id) => !ids.includes(id))
  if (ids.length === 0 && background.length === 0) return
  const record: RestartResumeRecord = { at: now, sessionIds: ids, ...(background.length > 0 ? { backgroundSessionIds: background } : {}) }
  const tmp = `${filePath}.tmp`
  writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 })
  renameSync(tmp, filePath)
}

/**
 * Read and delete the record, so each restart resumes at most once. Returns
 * null when there is none, it is malformed, or it is stale.
 */
export function takeRestartResume(filePath: string, now = Date.now(), maxAgeMs = RESTART_RESUME_MAX_AGE_MS): RestartResumeRecord | null {
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
  rmSync(filePath, { force: true })
  try {
    const parsed = JSON.parse(raw) as Partial<RestartResumeRecord>
    if (typeof parsed.at !== 'number' || !Array.isArray(parsed.sessionIds)) return null
    if (now - parsed.at > maxAgeMs || parsed.at > now + 60_000) return null
    const sessionIds = validIds(parsed.sessionIds)
    const background = validIds(parsed.backgroundSessionIds).filter((id) => !sessionIds.includes(id))
    if (sessionIds.length === 0 && background.length === 0) return null
    return { at: parsed.at, sessionIds, ...(background.length > 0 ? { backgroundSessionIds: background } : {}) }
  } catch {
    return null
  }
}

function validIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id.length > 0) : []
}

/**
 * The messages of the turn a restart cut off that read as unfinished: from
 * the turn's last user message on, whatever still says `streaming` or
 * `interrupted`. Wherever the cut fell (mid-text, mid-tool, before the first
 * token), that is every marker it left.
 */
export function restartedTurnMessageIds(messages: ReadonlyArray<{ id: string; role: string; status?: string }>): string[] {
  let start = messages.length - 1
  while (start > 0 && messages[start]!.role !== 'user') start--
  return messages.slice(Math.max(start, 0))
    .filter((message) => message.status === 'streaming' || message.status === 'interrupted')
    .map((message) => message.id)
}

/**
 * The continuation the agent receives. Model-only, so it may speak to the
 * agent plainly; English like the other host wakes, since the agent answers
 * in the conversation's own language.
 */
export const RESTART_RESUME_MESSAGE =
  'SuperOne restarted to apply an update, which cut off your previous turn. The user sent nothing new: '
  + 'continue the task exactly where you left off, without mentioning the restart.'

/** The continuation for a session whose turn had ended but whose background work the restart stopped. */
export const RESTART_BACKGROUND_RESUME_MESSAGE =
  'SuperOne restarted to apply an update, which stopped the background work your last turn left running '
  + '(background commands, monitors, subagents). The user sent nothing new: start again whatever the task still needs '
  + 'and continue, without mentioning the restart.'

/** One recorded session to continue. */
export interface RestartWake {
  sessionId: string
  /** Same across retries, so a send that did land is not repeated. */
  clientMessageId: string
  /** The model-only continuation to send. */
  message: string
  /** The restart cut off a turn, whose messages must read as settled; false for stopped background work. */
  cutTurn: boolean
}

/**
 * Continue each recorded session through `send`, which skips a session by
 * returning without sending (gone, already running again, or never reached its
 * harness's own session). A send that fails before the harness took the input
 * (`accepted`) is retried with the same message id: the first one can race a
 * harness that is still starting after launch. Once accepted, the turn is
 * under way and a later failure is that turn's, not a reason to start another.
 */
export async function continueRecordedSessions(
  record: RestartResumeRecord,
  send: (wake: RestartWake, accepted: () => void) => Promise<unknown>,
  opts: { attempts?: number; retryDelayMs?: number; onError?: (sessionId: string, attempt: number, error: unknown) => void } = {},
): Promise<void> {
  const attempts = opts.attempts ?? 3
  const retryDelayMs = opts.retryDelayMs ?? 10_000
  const wake = (sessionId: string, cutTurn: boolean): RestartWake => ({
    sessionId,
    clientMessageId: `${RESTART_RESUME_ID_PREFIX}${sessionId}:${record.at}`,
    message: cutTurn ? RESTART_RESUME_MESSAGE : RESTART_BACKGROUND_RESUME_MESSAGE,
    cutTurn,
  })
  const wakes = [
    ...record.sessionIds.map((sessionId) => wake(sessionId, true)),
    ...(record.backgroundSessionIds ?? []).map((sessionId) => wake(sessionId, false)),
  ]
  await Promise.allSettled(wakes.map(async (item) => {
    let accepted = false
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await send(item, () => { accepted = true })
        return
      } catch (error) {
        opts.onError?.(item.sessionId, attempt, error)
        if (accepted) return
        if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
      }
    }
  }))
}

/**
 * Marker an upgrade's restart script leaves in the node home before it stops
 * the node: the stop it is about to receive is intentional, so the node
 * records its running sessions (see {@link RESTART_RESUME_FILE}). Any other
 * stop finds no fresh marker and records nothing.
 */
export const RESTART_INTENT_FILE = 'restart-intent'
const RESTART_INTENT_MAX_AGE_MS = 10 * 60_000

/** Whether a fresh restart marker is present; the marker is removed either way. */
export function takeRestartIntent(filePath: string, now = Date.now()): boolean {
  let modifiedAt: number
  try {
    modifiedAt = statSync(filePath).mtimeMs
  } catch {
    return false
  }
  rmSync(filePath, { force: true })
  return now - modifiedAt <= RESTART_INTENT_MAX_AGE_MS
}
