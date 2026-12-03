import type { ChatMessage, RealtimeTimelineSegment } from '@superone/shared/agent-types'
import {
  buildRealtimeConversationTurns,
  isRealtimeDelegationMessage,
  isRealtimeVoiceMessage,
  realtimeSegmentsToMessage,
  segmentKey,
  suppressRealtimeStartupEcho,
} from '@superone/shared/realtime-transcript'
import type { CodexRealtimeSessionViewState } from '@/stores/codex-realtime-view'

// The projection itself is shared with the phone, which shows the same spoken turns
// in a separate voice transcript. Only the store-bound selectors stay here.
export { isRealtimeDelegationMessage, isRealtimeVoiceMessage, realtimeSegmentsToMessage }

export { mergeCodexThreadMessages, type CodexThreadMergeOptions } from '@superone/shared/realtime-thread-messages'

/** Realtime-only transcript in stable provider/local order, including live deltas. */
export function selectRealtimeTranscript(
  realtime: CodexRealtimeSessionViewState,
  includeLive = false,
): RealtimeTimelineSegment[] {
  const byId = new Map<string, RealtimeTimelineSegment>()
  for (const segment of realtime.segments) byId.set(segmentKey(segment), segment)
  for (const item of realtime.liveItems) {
    if ((!includeLive && !item.done) || item.text.length === 0) continue
    // Provider completion can arrive before the renderer's last caption event.
    if (!item.done && byId.has(item.itemId)) continue
    const segment: RealtimeTimelineSegment = {
      id: `live-${item.itemId}`,
      sourceItemId: item.itemId,
      realtimeSessionId: item.realtimeSessionId,
      role: item.role,
      text: item.text,
      provenance: item.role === 'assistant' ? 'realtime-assistant' : 'realtime-user',
      ...(item.localOrder === undefined ? {} : { localOrder: item.localOrder }),
      ...(item.startedAtMs === undefined ? {} : { startedAtMs: item.startedAtMs }),
    }
    byId.set(item.itemId, { ...byId.get(item.itemId), ...segment })
  }
  return [...byId.values()].sort((left, right) => (
    (left.position ?? left.localOrder ?? Number.MAX_SAFE_INTEGER)
      - (right.position ?? right.localOrder ?? Number.MAX_SAFE_INTEGER)
  ))
}

export function realtimeSegmentToMessage(segment: RealtimeTimelineSegment): ChatMessage {
  return realtimeSegmentsToMessage([segment])
}

/** Backward-compatible name for callers that need only the foreground voice line. */
export function mergeCodexRealtimeMessages(
  messages: readonly ChatMessage[],
  realtime: CodexRealtimeSessionViewState,
): ChatMessage[] {
  return suppressRealtimeStartupEcho(messages, selectRealtimeTranscript(realtime))
    .map(realtimeSegmentToMessage)
}

export interface LiveVoiceCaptionLine {
  text: string
  streaming: boolean
}

export interface LiveVoiceCaptions {
  user: LiveVoiceCaptionLine | null
  assistant: LiveVoiceCaptionLine | null
}

export function selectLiveVoiceCaptions(realtime: CodexRealtimeSessionViewState): LiveVoiceCaptions {
  const segments = selectRealtimeTranscript(realtime, true)
  if (segments.length === 0) return { user: null, assistant: null }

  const turns = buildRealtimeConversationTurns(segments)
  const lastTurn = turns[turns.length - 1]
  if (!lastTurn) return { user: null, assistant: null }

  const committed = new Set(realtime.segments.map(segmentKey))
  const liveIds = new Set(
    realtime.liveItems
      .filter((item) => !item.done && !committed.has(item.itemId))
      .map((item) => item.itemId),
  )

  const userText = lastTurn.user?.text.trim() ?? ''
  const user: LiveVoiceCaptionLine | null = lastTurn.user && userText
    ? { text: userText, streaming: liveIds.has(segmentKey(lastTurn.user)) }
    : null

  let assistant: LiveVoiceCaptionLine | null = null
  for (let i = lastTurn.assistant.length - 1; i >= 0; i -= 1) {
    const segment = lastTurn.assistant[i]
    const text = segment.text.trim()
    if (text) {
      assistant = { text, streaming: liveIds.has(segmentKey(segment)) }
      break
    }
  }

  return { user, assistant }
}
