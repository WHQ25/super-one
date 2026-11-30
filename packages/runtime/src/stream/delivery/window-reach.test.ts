import { describe, expect, it } from 'vitest'
import type { ChatMessage, ContentBlock } from '@superone/shared/agent-types'
import { buildCompactBoundaryMessage } from '@superone/shared/compact-boundary'
import type { TranscriptWindowBudget, TranscriptWindowRequest } from '@superone/shared/environment/transcript-window'
import { applyWindowPatch, applyWindowResult, EMPTY_WINDOW_LOOKUP, windowLookup, type TranscriptWindowState } from '@superone/shared/transcript-window/window-store'
import { conversation, textMessage } from '@superone/shared/transcript-window/window-fixtures'
import { WindowViews } from './window-views'

const tailBudget: TranscriptWindowBudget = { maxBytes: 512 * 1024, maxFragments: 160, targetChars: 3000 }
const pageBudget: TranscriptWindowBudget = { maxBytes: 512 * 1024, maxFragments: 160, targetChars: 9000 }
const desktop: Pick<TranscriptWindowRequest, 'folds' | 'cutRows'> = { folds: true, cutRows: true }

/** One step of an agent turn: prose, then a call and its result. The prose keeps calls from folding. */
function steps(start: number, count: number, pad = 20): ContentBlock[] {
  return Array.from({ length: count }, (_, offset) => {
    const i = start + offset
    return [
      { type: 'text' as const, text: `Step ${i}: ${'reasoning words '.repeat(pad)}` },
      { type: 'tool_use' as const, toolName: 'Bash', toolUseId: `t${i}`, input: JSON.stringify({ command: `echo ${i}` }), status: 'complete' as const },
      { type: 'tool_result' as const, toolUseId: `t${i}`, summary: `ok ${i}` },
    ]
  }).flat()
}

/** Calls without prose, which a closed interval folds. */
function calls(start: number, count: number): ContentBlock[] {
  return Array.from({ length: count }, (_, offset) => {
    const toolUseId = `b${start + offset}`
    return [
      { type: 'tool_use' as const, toolName: 'Bash', toolUseId, input: JSON.stringify({ command: `echo ${toolUseId}` }), status: 'complete' as const },
      { type: 'tool_result' as const, toolUseId, summary: 'ok' },
    ]
  }).flat()
}

function streaming(content: ContentBlock[]): ChatMessage {
  return { id: 'a', role: 'assistant', status: 'streaming', createdAt: '', providerId: 'claude', content }
}

function serveTail(views: WindowViews, messages: ChatMessage[], request = desktop): TranscriptWindowState {
  return applyWindowResult(null, views.serve({ sessionId: 's', holder: 'd', messages, request, budget: tailBudget }), EMPTY_WINDOW_LOOKUP).state
}

/** Pages to the start of the transcript, as the client's top edge does. */
function pageToStart(views: WindowViews, messages: ChatMessage[], state: TranscriptWindowState, request = desktop): TranscriptWindowState {
  for (let page = 0; state.older && page < 100; page++) {
    const result = views.serve({ sessionId: 's', holder: 'd', messages, request: { ...request, anchor: state.older, direction: 'before' }, budget: pageBudget })
    state = applyWindowResult(state, result, windowLookup(state), 'older').state
  }
  expect(state.older).toBeNull()
  return state
}

function patch(views: WindowViews, messages: ChatMessage[], state: TranscriptWindowState): TranscriptWindowState {
  for (const { patch } of views.patches('s', messages)) {
    const applied = applyWindowPatch(state, patch, windowLookup(state))
    expect(applied.stale).toBe(false)
    state = applied.state
  }
  return state
}

/** Step numbers a message's held fragments show. */
function stepsHeld(state: TranscriptWindowState, id = 'a'): number[] {
  const seen = new Set<number>()
  for (const fragment of state.messages.find((message) => message.id === id)?.fragments ?? []) {
    const body = fragment.body
    const text = body.kind === 'text' ? body.text : body.kind === 'block' ? JSON.stringify(body.block) : ''
    for (const match of text.matchAll(/Step (\d+):|"t(\d+)"/g)) seen.add(Number(match[1] ?? match[2]))
  }
  return [...seen].sort((x, y) => x - y)
}

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i)

/** Only the first message, or with cut rows the first partial turn, may miss its head; older pages continue from it. */
function expectReachable(state: TranscriptWindowState): void {
  const partial = state.messages.filter((message) => message.omittedBefore > 0)
  expect(partial.length).toBeLessThanOrEqual(1)
  if (partial[0]) expect(state.older?.messageId).toBe(partial[0].id)
}

describe('transcript window reach', () => {
  it('keeps a paged streaming turn whole while it grows', () => {
    const user = textMessage('u', 'user', 'go')
    let turn = streaming(steps(0, 60))
    const views = new WindowViews()
    let state = pageToStart(views, [user, turn], serveTail(views, [user, turn]))
    for (let k = 0; k < 5; k++) {
      turn = { ...turn, content: [...turn.content, ...steps(60 + k * 5, 5)] }
      state = patch(views, [user, turn], state)
    }
    expect(stepsHeld(state)).toEqual(range(0, 85))
  })

  it('pages back every step of a streaming turn a compaction cut, and keeps them as it grows', () => {
    const user = textMessage('u', 'user', 'go')
    const opened = streaming(steps(0, 10))
    const cut = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'c1', '', opened)
    let turn: ChatMessage = { ...opened, content: [...opened.content, ...steps(10, 60)] }
    const views = new WindowViews()
    let state = serveTail(views, [user, cut, turn])
    expect(state.messages.map((message) => message.id)).toEqual(['c1', 'a'])
    expectReachable(state)
    state = pageToStart(views, [user, cut, turn], state)
    expect(state.messages.map((message) => message.id)).toEqual(['u', 'c1', 'a'])
    expect(stepsHeld(state)).toEqual(range(0, 70))
    turn = { ...turn, content: [...turn.content, ...steps(70, 2)] }
    state = patch(views, [user, cut, turn], state)
    expect(stepsHeld(state)).toEqual(range(0, 72))
  })

  it('keeps every held step when a compaction arrives on a reply the client holds whole', () => {
    const user = textMessage('u', 'user', 'go')
    let turn = streaming(steps(0, 10))
    const views = new WindowViews()
    let state = pageToStart(views, [user, turn], serveTail(views, [user, turn]))
    const cut = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'c1', '', turn)
    for (let k = 0; k < 40; k++) {
      turn = { ...turn, content: [...turn.content, ...steps(10 + k, 1)] }
      state = patch(views, [user, cut, turn], state)
    }
    expect(state.messages.map((message) => message.id)).toEqual(['u', 'c1', 'a'])
    expect(stepsHeld(state)).toEqual(range(0, 50))
  })

  it('starts a partial window at the fold a compaction closed over its first fragment', () => {
    const user = textMessage('u', 'user', 'go')
    let turn = streaming(calls(0, 200))
    const views = new WindowViews()
    let state = serveTail(views, [user, turn])
    const held = state.messages.find((message) => message.id === 'a')!
    expect(held.omittedBefore).toBeGreaterThan(0)
    const cut = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'c1', '', turn)
    // More than one live budget of calls follows the cut, so dropping to the newest fragments would lose the fold.
    turn = { ...turn, content: [...turn.content, ...calls(200, 20)] }
    state = patch(views, [user, cut, turn], state)
    const patched = state.messages.find((message) => message.id === 'a')!
    // The held calls now sit behind the fold; the window starts there.
    expect(patched.fragments[0].body.kind).toBe('fold')
    expect(patched.fragments.length).toBe(41)
    expectReachable(state)
  })

  it('moves the window start to a reply that arrives with only its newest fragments', () => {
    const history = conversation(4)
    const views = new WindowViews()
    const legacy = { folds: true }
    let state = pageToStart(views, history, serveTail(views, history, legacy), legacy)
    // More fragments than a phone's live budget, though well under its bytes.
    const messages = [...history, streaming(steps(0, 40))]
    state = patch(views, messages, state)
    expect(state.messages.map((message) => message.id)).toEqual(['a'])
    expectReachable(state)
    state = pageToStart(views, messages, state, legacy)
    expect(state.messages.map((message) => message.id)).toEqual([...history.map((message) => message.id), 'a'])
    expect(stepsHeld(state)).toEqual(range(0, 40))
  })

  it('lets a desktop take a new reply whole when it fits the live bytes, keeping the history above it', () => {
    const history = conversation(4)
    const views = new WindowViews()
    let state = pageToStart(views, history, serveTail(views, history))
    state = patch(views, [...history, streaming(steps(0, 40))], state)
    expect(state.messages.map((message) => message.id)).toEqual([...history.map((message) => message.id), 'a'])
    expect(state.older).toBeNull()
    expect(stepsHeld(state)).toEqual(range(0, 40))
  })

  it('moves the window start to a held reply whose growth re-enters it', () => {
    const history = conversation(4)
    let turn = streaming(steps(0, 5))
    const views = new WindowViews()
    let state = pageToStart(views, [...history, turn], serveTail(views, [...history, turn]))
    // About 90 KB arrives between two frames, past the live budget of one message.
    turn = { ...turn, content: [...turn.content, ...steps(5, 20, 300)] }
    state = patch(views, [...history, turn], state)
    expect(state.messages.map((message) => message.id)).toEqual(['a'])
    expectReachable(state)
    expect(stepsHeld(pageToStart(views, [...history, turn], state))).toEqual(range(0, 25))
  })

  it('serves a client without cut rows a contiguous turn it pages with the first-message anchor', () => {
    const user = textMessage('u', 'user', 'go')
    const opened = streaming(steps(0, 10))
    const cut = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'c1', '', opened)
    const turn: ChatMessage = { ...opened, content: [...opened.content, ...steps(10, 60)] }
    const views = new WindowViews()
    const legacy = { folds: true }
    let state = serveTail(views, [user, cut, turn], legacy)
    expect(state.cutRows).toBeUndefined()
    expect(state.messages.map((message) => message.id)).toEqual(['a'])
    expect(state.older?.messageId).toBe('a')
    state = pageToStart(views, [user, cut, turn], state, legacy)
    expect(state.messages.map((message) => message.id)).toEqual(['u', 'c1', 'a'])
    expect(stepsHeld(state)).toEqual(range(0, 70))
  })

  it('opens a compacted streaming turn with the rows a live patch gave a client that watched it', () => {
    const user = textMessage('u', 'user', 'go')
    let turn = streaming(steps(0, 10))
    const watching = new WindowViews()
    let watched = serveTail(watching, [user, turn])
    const cut = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'c1', '', turn)
    turn = { ...turn, content: [...turn.content, ...steps(10, 40, 300)] }
    watched = patch(watching, [user, cut, turn], watched)
    const opened = serveTail(new WindowViews(), [user, cut, turn])
    expect(watched.messages.map((message) => message.id)).toEqual(['c1', 'a'])
    expect(opened.messages.map((message) => message.id)).toEqual(['c1', 'a'])
    expectReachable(watched)
    expectReachable(opened)
  })

  it('names the unchanged fragments of a held reply by one manifest in each patch', () => {
    const history = conversation(4)
    for (const request of [desktop, { folds: true }]) {
      const views = new WindowViews()
      let turn = streaming(steps(0, 300))
      let state = pageToStart(views, [...history, turn], serveTail(views, [...history, turn], request), request)
      turn = { ...turn, content: [...turn.content, { type: 'text', text: 'The next step.' }] }
      const [{ patch }] = views.patches('s', [...history, turn])
      const reply = patch.messages.find((message) => message.id === 'a')!
      if (request.cutRows) {
        expect(reply.reusePrefix?.[0]).toBe(900)
        expect(JSON.stringify(patch).length).toBeLessThan(1024)
      } else {
        expect(reply.reusePrefix).toBeUndefined()
      }
      const applied = applyWindowPatch(state, patch, windowLookup(state))
      expect(applied.stale).toBe(false)
      state = applied.state
      expect(state.messages.find((message) => message.id === 'a')?.fragments.length).toBe(901)
      expect(JSON.stringify(state.messages.at(-1)?.fragments.at(-1)?.body)).toContain('The next step.')
    }
  })

  it('reads a patch whose manifest the client does not hold as stale', () => {
    const views = new WindowViews()
    let turn = streaming(steps(0, 20))
    let state = pageToStart(views, [turn], serveTail(views, [turn]))
    // The client's copy diverged from what the host recorded.
    const [held] = state.messages
    state = { ...state, messages: [{ ...held, fragments: [{ ...held.fragments[0], digest: 'other' }, ...held.fragments.slice(1)] }] }
    turn = { ...turn, content: [...turn.content, { type: 'text', text: 'next' }] }
    const [{ patch }] = views.patches('s', [turn])
    expect(patch.messages[0].reusePrefix).toBeDefined()
    expect(applyWindowPatch(state, patch, windowLookup(state)).stale).toBe(true)
  })
})
