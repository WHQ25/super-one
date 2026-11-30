import type { ChatMessage } from '@superone/shared/agent-types'
import type { TranscriptWindowBudget, TranscriptWindowRequest } from '@superone/shared/environment/transcript-window'
import { applyWindowResult, EMPTY_WINDOW_LOOKUP, materializeWindowMessage, windowLookup, type TranscriptWindowState } from '@superone/shared/transcript-window/window-store'
import { buildCompactBoundaryMessage } from '@superone/shared/compact-boundary'
import { textMessage } from '@superone/shared/transcript-window/window-fixtures'
import { WindowViews } from '@superone/runtime/stream/delivery/window-views'
import type { TranscriptWindowPage } from '../protocol'

/**
 * A phone's cold open of `messages` as the host serves a `cutRows` holder,
 * then each older page native hands the chat view until the window reaches
 * the start. A page lists only the rows it changed, as the phone runtime does.
 */
export function cutWindow(messages: ChatMessage[], budget: TranscriptWindowBudget) {
  const views = new WindowViews()
  const serve = (request: Pick<TranscriptWindowRequest, 'anchor' | 'direction'> = {}) => views.serve({
    sessionId: 's', holder: 'phone', messages, request: { folds: true, cutRows: true, ...request }, budget,
  })
  let state: TranscriptWindowState = applyWindowResult(null, serve(), EMPTY_WINDOW_LOOKUP).state
  const tail = state.messages.map(materializeWindowMessage)
  const pages: TranscriptWindowPage[] = []
  for (let shown = tail; state.older && pages.length < 100;) {
    state = applyWindowResult(state, serve({ anchor: state.older, direction: 'before' }), windowLookup(state), 'older').state
    const rows = state.messages.map(materializeWindowMessage)
    const before = new Map(shown.map((row) => [row.id, JSON.stringify(row)]))
    pages.push({
      messages: rows.filter((row) => before.get(row.id) !== JSON.stringify(row)),
      messageOrder: rows.map((row) => row.id), replace: false, hasMoreHistory: state.older !== null, hasNewerHistory: false,
    })
    shown = rows
  }
  return { tail, pages, cutRows: state.cutRows === true }
}

/** A streaming turn cut by two compactions: `Before`, `Between`, then `after` blocks. */
export function compactedStreamingTurn(after: string[]): ChatMessage[] {
  const event = { type: 'compact_boundary' as const, trigger: 'auto' as const, preTokens: 100 }
  const text = (value: string) => ({ type: 'text' as const, text: value })
  const before = textMessage('turn', 'assistant', 'Before the compaction.', 'streaming')
  const first = buildCompactBoundaryMessage(event, 'c1', '', before)
  const middle: ChatMessage = { ...before, content: [...before.content, text('Between the compactions.')] }
  const second = buildCompactBoundaryMessage({ ...event, preTokens: 120 }, 'c2', '', middle, [first])
  const turn: ChatMessage = { ...middle, content: [...middle.content, ...after.map(text)] }
  return [textMessage('user', 'user', 'Investigate the node'), first, second, turn]
}
