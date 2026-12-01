import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'

/**
 * Sessions to continue after an intentional restart (an app update or a node
 * upgrade). A harness turn cannot survive its process (`turnReattach` is false
 * everywhere), so the host records which sessions were mid-turn just before it
 * goes down and, on the next start, sends each one a continuation message on
 * its stored provider session (`coldSessionResume`).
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
  sessionIds: string[]
}

/** Write the record atomically; an empty list writes nothing. */
export function writeRestartResume(filePath: string, sessionIds: readonly string[], now = Date.now()): void {
  const ids = [...new Set(sessionIds)]
  if (ids.length === 0) return
  const record: RestartResumeRecord = { at: now, sessionIds: ids }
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
    const sessionIds = parsed.sessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    return sessionIds.length > 0 ? { at: parsed.at, sessionIds } : null
  } catch {
    return null
  }
}

/**
 * The continuation, shown in the transcript as a user message so the reason
 * the agent picked up again is visible. English like the other host nudges:
 * the agent answers in the conversation's own language.
 */
export const RESTART_RESUME_MESSAGE =
  'SuperOne restarted to apply an update and interrupted your previous turn. Continue where you left off.'

/**
 * Send each recorded session its continuation through `send`, which skips a
 * session by returning without sending (gone, already running again, or never
 * reached its harness's own session). A send that fails before the harness
 * took the input (`accepted`) is retried with the same message id: the first
 * one can race a harness that is still starting after launch. Once accepted,
 * the turn is under way and a later failure is that turn's, not a reason to
 * start another.
 */
export async function continueRecordedSessions(
  record: RestartResumeRecord,
  send: (sessionId: string, clientMessageId: string, accepted: () => void) => Promise<unknown>,
  opts: { attempts?: number; retryDelayMs?: number; onError?: (sessionId: string, attempt: number, error: unknown) => void } = {},
): Promise<void> {
  const attempts = opts.attempts ?? 3
  const retryDelayMs = opts.retryDelayMs ?? 10_000
  await Promise.allSettled(record.sessionIds.map(async (sessionId) => {
    const clientMessageId = `restart-resume:${sessionId}:${record.at}`
    let accepted = false
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await send(sessionId, clientMessageId, () => { accepted = true })
        return
      } catch (error) {
        opts.onError?.(sessionId, attempt, error)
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
