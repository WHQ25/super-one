import { useMemo, useState } from 'react'
import type { ChatMessage } from '@superone/shared/agent-types'
import { extractTurnOutline, type TurnOutlineEntry } from '@superone/shared/turn-outline'
import type { TranscriptSegment } from '@superone/shared/transcript-segments'

function sameOutline(previous: readonly TurnOutlineEntry[], next: readonly TurnOutlineEntry[]): boolean {
  return next.length === previous.length && next.every((entry, index) => {
    const old = previous[index]
    return entry.id === old.id && entry.index === old.index && entry.text === old.text && entry.reply === old.reply
      && entry.messageId === old.messageId && entry.messageIndex === old.messageIndex && entry.createdAt === old.createdAt
      && entry.anchorId === old.anchorId && entry.offset === old.offset
  })
}

/** Reveal new segments live, without rebuilding the rail on unchanged text deltas. */
export function useTurnOutline(messages: readonly ChatMessage[], segments: readonly TranscriptSegment[], indexed?: TurnOutlineEntry[]): TurnOutlineEntry[] {
  const next = useMemo(() => indexed ?? extractTurnOutline(messages, segments), [messages, segments, indexed])
  const [stable, setStable] = useState(next)
  const same = useMemo(() => stable === next || sameOutline(stable, next), [stable, next])
  if (!same) setStable(next)
  return same ? stable : next
}
