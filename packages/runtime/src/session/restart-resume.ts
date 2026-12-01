import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'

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

/** Idempotency key of one session's continuation, stable across delivery retries. */
export function restartResumeMessageId(sessionId: string, at: number): string {
  return `restart-resume:${sessionId}:${at}`
}
