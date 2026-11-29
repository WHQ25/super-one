import type { TranscriptWindowResult } from '../environment/transcript-window'
import type { SessionRestoreFacts } from '../environment/session-messages'
import { contentDigest, utf8Length } from './content-digest'

/** Voice history and App context are required by the visible UI and the composer, even outside the loaded rows. */
type RestoreData = {
  contexts?: SessionRestoreFacts['mcpAppContexts']
  thread?: SessionRestoreFacts['realtimeThreadMessages']
  segments?: unknown[]
}

const MAX_RESTORE_BYTES = 2 * 1024 * 1024

function restoreData(window: TranscriptWindowResult): RestoreData | null {
  const contexts = window.restore?.mcpAppContexts
  const thread = window.restore?.realtimeThreadMessages
  const segments = window.state?.realtimeSegments
  if (!contexts?.length && !thread?.length && !(Array.isArray(segments) && segments.length)) return null
  return { contexts, thread, ...(Array.isArray(segments) ? { segments } : {}) }
}

/** Change identity when a host restarts, even if two projections happen to serialize alike. */
function revision(window: TranscriptWindowResult, json: string): string {
  return contentDigest(JSON.stringify([window.sessionId, window.cursor.epoch]) + json)
}

export type HeldRestoreData = { revision: string; sessionId: string; epoch: string; data: RestoreData }

/** Keep only bounded, useful projections, independently of cached transcript fragments. */
export function holdRestoreData(window: TranscriptWindowResult): HeldRestoreData | undefined {
  const data = restoreData(window)
  if (!data) return
  const json = JSON.stringify(data)
  if (json.length < 256 || json.length > MAX_RESTORE_BYTES || utf8Length(json) > MAX_RESTORE_BYTES) return
  return { revision: revision(window, json), sessionId: window.sessionId, epoch: window.cursor.epoch, data }
}

/** Apply after the final reader-specific projection on each hop. */
export function omitHeldRestoreData(window: TranscriptWindowResult, have: unknown): TranscriptWindowResult {
  if (typeof have !== 'string' || have.length !== 14) return window
  if (holdRestoreData(window)?.revision !== have) return window
  return {
    ...window, reusedRestore: have,
    ...(window.state ? { state: { ...window.state, realtimeSegments: undefined } } : {}),
    ...(window.restore ? { restore: { ...window.restore, mcpAppContexts: [], realtimeThreadMessages: undefined } } : {}),
  }
}

/** The caller retains the exact immutable baseline advertised by this request until its reply arrives. */
export function restoreHeldData(window: TranscriptWindowResult, held: HeldRestoreData | undefined): TranscriptWindowResult {
  if (!window.reusedRestore) return window
  if (held?.revision !== window.reusedRestore || held.sessionId !== window.sessionId || held.epoch !== window.cursor.epoch) {
    throw new Error('Missing baseline for session restore data')
  }
  const { reusedRestore: _revision, ...full } = window
  const { contexts, thread, segments } = held.data
  return {
    ...full,
    ...(full.state && segments ? { state: { ...full.state, realtimeSegments: segments } } : {}),
    ...(full.restore ? { restore: { ...full.restore, mcpAppContexts: contexts ?? [], ...(thread ? { realtimeThreadMessages: thread } : {}) } } : {}),
  }
}

/** A state key lighter than this costs about as much to claim as to send. */
const MIN_HELD_STATE_BYTES = 256
/** Claims a host reads from one request. */
const MAX_HELD_STATE_KEYS = 64

/**
 * Digests of the heavy top-level keys of a session's `state`, as a reader
 * holds them. A session's task progress and harness facts outweigh its
 * visible rows and rarely change between two reads of an idle session.
 */
export function heldStateDigests(state: Record<string, unknown> | undefined): Record<string, string> | undefined {
  const digests: Record<string, string> = {}
  let count = 0
  for (const [key, value] of Object.entries(state ?? {})) {
    if (value === undefined || count >= MAX_HELD_STATE_KEYS) continue
    const json = JSON.stringify(value)
    if (json.length < MIN_HELD_STATE_BYTES) continue
    digests[key] = contentDigest(json)
    count++
  }
  return count ? digests : undefined
}

/** Leave out the state keys the reader already holds. Apply after the final reader-specific projection on each hop. */
export function omitHeldState(window: TranscriptWindowResult, have: unknown): TranscriptWindowResult {
  if (!window.state || !have || typeof have !== 'object' || Array.isArray(have)) return window
  const claims = Object.entries(have as Record<string, unknown>).slice(0, MAX_HELD_STATE_KEYS)
  const reused = claims.flatMap(([key, digest]) => {
    const value = Object.hasOwn(window.state!, key) ? window.state![key] : undefined
    return value !== undefined && typeof digest === 'string' && contentDigest(JSON.stringify(value)) === digest ? [key] : []
  })
  if (!reused.length) return window
  return { ...window, reusedState: reused, state: Object.fromEntries(Object.entries(window.state).filter(([key]) => !reused.includes(key))) }
}

/** The caller retains the state it claimed in this request until its reply arrives. */
export function restoreHeldState(window: TranscriptWindowResult, held: Record<string, unknown> | undefined): TranscriptWindowResult {
  if (!window.reusedState) return window
  const { reusedState, ...full } = window
  const kept = reusedState.map((key): [string, unknown] => {
    if (!held || !Object.hasOwn(held, key)) throw new Error('Missing baseline for session state')
    return [key, held[key]]
  })
  return { ...full, state: { ...full.state, ...Object.fromEntries(kept) } }
}

/** A small LRU per authenticated reader/environment route, with a fixed ceiling per entry. */
export class WindowRestoreCache {
  private readonly sessions = new Map<string, HeldRestoreData>()

  view(environmentId: string, sessionId: string) {
    const key = JSON.stringify([environmentId, sessionId])
    const held = this.sessions.get(key)
    return {
      revision: held?.revision,
      read: (result: TranscriptWindowResult) => {
        if (result.sessionId !== sessionId) throw new Error('Session restore target changed')
        return restoreHeldData(result, held)
      },
      remember: (result: TranscriptWindowResult) => {
        if (result.state === undefined && !result.restore) return
        const next = result.reusedRestore ? held : holdRestoreData(result)
        this.sessions.delete(key)
        if (next) this.sessions.set(key, next)
        if (this.sessions.size > 4) this.sessions.delete(this.sessions.keys().next().value!)
      },
    }
  }
}
