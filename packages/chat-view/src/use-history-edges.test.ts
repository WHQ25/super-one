import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'
import { historyEdgeKey, olderEdgeIndex } from './use-history-edges'

function row(id: string, omittedBefore?: number): ChatMessage {
  return {
    id, role: 'assistant', status: 'streaming', createdAt: '', providerId: 'claude', content: [{ type: 'text', text: id }],
    ...(omittedBefore === undefined ? {} : { metadata: { window: { omittedBefore, omittedAfter: 0 } } }),
  }
}

function olderKey(messages: ChatMessage[], start = 0): string | null {
  const index = olderEdgeIndex(messages, start)
  return historyEdgeKey(messages[index], index, 'older')
}

describe('older history edge', () => {
  it('follows the partial turn behind the compaction rows that cut it', () => {
    const opened = [row('c1'), row('c2'), row('turn', 12)]
    expect(olderEdgeIndex(opened, 0)).toBe(2)
    // A page that only grows the turn keeps the rows ahead of it and still moves the edge.
    const grown = [row('c1'), row('c2'), row('turn', 4)]
    expect(olderKey(grown)).not.toBe(olderKey(opened))
    // Once the turn is whole, the window start takes over again.
    const whole = [row('user'), row('c1'), row('c2'), row('turn', 0)]
    expect(olderEdgeIndex(whole, 0)).toBe(0)
    expect(olderKey(whole)).not.toBe(olderKey(grown))
  })

  it('keys a mounted window that starts past the loaded rows on its first row', () => {
    expect(olderEdgeIndex([row('c1'), row('turn', 3), row('next')], 2)).toBe(2)
    expect(olderEdgeIndex([row('a'), row('b')], 0)).toBe(0)
  })
})
