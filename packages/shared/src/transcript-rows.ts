import type { ChatMessage } from './agent-types'
import {
  isRedundantTurnSummaryMarker,
  parseCompactMarker,
  parseTurnMetaMarker,
  type TurnMetaMarker,
} from './transcript-markers'
import { botFoldedMessageIds } from './bot'

/** Per transcript array: the replies quiet bot heartbeats folded into their row. */
const foldedCache = new WeakMap<readonly ChatMessage[], Set<string>>()

function foldedReplies(all: readonly ChatMessage[]): Set<string> {
  let folded = foldedCache.get(all)
  if (!folded) {
    folded = botFoldedMessageIds(all)
    foldedCache.set(all, folded)
  }
  return folded
}

export type TranscriptRow =
  | { kind: 'turn'; message: ChatMessage }
  | { kind: 'compact'; message: ChatMessage; marker: NonNullable<ReturnType<typeof parseCompactMarker>> }
  | { kind: 'turn-meta'; message: ChatMessage; meta: TurnMetaMarker }
  /** A summary marker whose text the turn footer already shows. */
  | { kind: 'hidden'; message: ChatMessage }

/**
 * What a transcript row actually is.
 *
 * Compaction and turn-meta markers are persisted as ordinary assistant messages
 * carrying an encoded marker in their first text block. Rendering one as a turn
 * prints the raw `__compact__:` / `__turn_meta__:` string into the transcript,
 * which is what the phone used to do.
 *
 * `all` is the full transcript rather than the mounted range: the redundancy
 * check asks whether some assistant turn already carries the same summary, and
 * that turn can sit outside the mounted range entirely.
 */
export function transcriptRow(message: ChatMessage, all: readonly ChatMessage[]): TranscriptRow {
  const marker = parseCompactMarker(message)
  if (marker) return { kind: 'compact', message, marker }
  const meta = parseTurnMetaMarker(message)
  if (meta) {
    return isRedundantTurnSummaryMarker(meta, all)
      ? { kind: 'hidden', message }
      : { kind: 'turn-meta', message, meta }
  }
  // A quiet heartbeat's reply is shown by its row, folded.
  if (message.role === 'assistant' && foldedReplies(all).has(message.id)) return { kind: 'hidden', message }
  return { kind: 'turn', message }
}
