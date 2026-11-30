import { describe, expect, it } from 'vitest'
import type { ChatMessage, ContentBlock } from '@superone/shared/agent-types'
import { buildCompactBoundaryMessage } from '@superone/shared/compact-boundary'
import { utf8Length } from '@superone/shared/transcript-window/content-digest'
import { MAX_META_BYTES } from '@superone/shared/transcript-window/fragment-message'
import { applyWindowPatch, applyWindowResult, EMPTY_WINDOW_LOOKUP, materializeWindowMessage, windowCoverage, windowLookup, type TranscriptWindowState } from '@superone/shared/transcript-window/window-store'
import type { TranscriptWindowBudget } from '@superone/shared/environment/transcript-window'
import { transcriptView } from '@superone/shared/transcript-segments'
import { longReplyText, textMessage } from '@superone/shared/transcript-window/window-fixtures'
import { WindowViews } from './window-views'

const budget = { maxBytes: 2 * 1024 * 1024, maxFragments: 2000, targetChars: 100_000 }

function toolPairs(start: number, count: number): ContentBlock[] {
  return Array.from({ length: count }, (_, offset) => {
    const toolUseId = `call_${String(start + offset).padStart(4, '0')}_${'x'.repeat(36)}`
    return [
      { type: 'tool_use' as const, toolName: 'Read', toolUseId, input: '{}', status: 'complete' as const },
      { type: 'tool_result' as const, toolUseId, summary: 'ok' },
    ]
  }).flat()
}

/** Rows a window paints, checked against the same window after a JSON bridge (native → WebView, main → renderer). */
function viewRows(state: TranscriptWindowState) {
  const messages = state.messages.map(materializeWindowMessage)
  const rows = transcriptView(messages).rows
  const shape = (view: typeof rows) => view.map((row) => [row.id, row.message.content.map((block) => block.type === 'text' ? block.text : block.type)])
  expect(shape(transcriptView(JSON.parse(JSON.stringify(messages)) as typeof messages).rows)).toEqual(shape(rows))
  return rows
}

/** Pages a held window back to the start of the transcript, as a client does from its top edge. */
function pageToStart(views: WindowViews, messages: ChatMessage[], state: TranscriptWindowState, request: { folds?: boolean; cutRows?: boolean }, pageBudget: TranscriptWindowBudget): TranscriptWindowState {
  for (let page = 0; state.older && page < 200; page++) {
    const result = views.serve({ sessionId: 's', holder: 'phone', messages, request: { ...request, anchor: state.older, direction: 'before' }, budget: pageBudget })
    state = applyWindowResult(state, result, windowLookup(state), 'older').state
  }
  expect(state.older).toBeNull()
  return state
}

describe('compaction boundary cursor', () => {
  it('serves a boundary larger than the meta ceiling as a cursor that still splits the turn', () => {
    const before = 'Before the compaction point.'
    const assistant: ChatMessage = {
      id: 'turn', role: 'assistant', status: 'complete', createdAt: '', providerId: 'claude',
      content: [{ type: 'text', text: before }, ...toolPairs(0, 200)],
    }
    const marker = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'compact', '', assistant)
    assistant.content = [...assistant.content, { type: 'text', text: 'After it continues.' }, ...toolPairs(200, 40)]
    const { content: _content, ...fullMeta } = marker
    expect(utf8Length(JSON.stringify(fullMeta))).toBeGreaterThan(MAX_META_BYTES)

    const served = new WindowViews().serve({
      sessionId: 's', holder: 'phone', messages: [marker, assistant], request: { folds: true }, budget,
    })
    const compact = served.messages.find((row) => row.id === 'compact')
    expect(compact?.meta?.metadata?.transcriptBoundary).toMatchObject({
      cursor: true, messageId: 'turn', at: 'text::1', offset: 0, content: {}, items: {},
    })
    expect(utf8Length(JSON.stringify(compact?.meta))).toBeLessThanOrEqual(MAX_META_BYTES)
    expect(marker.metadata?.transcriptBoundary?.cursor).toBeUndefined()
    expect(Object.keys(marker.metadata?.transcriptBoundary?.content ?? {}).length).toBeGreaterThan(300)

    const held = applyWindowResult(null, served, EMPTY_WINDOW_LOOKUP).state
    const rows = viewRows(held)
    expect(rows.map((row) => row.id)).toEqual(['turn', 'compact', 'turn:after:compact'])
    expect(rows[0].first).toBe(true)
    expect(rows.map((row) => row.message.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('')))
      .toEqual([before, '__compact__:auto:100::', 'After it continues.'])
  })

  it('moves the cursor when the turn grows after the compact row was already served', () => {
    const assistant = textMessage('turn', 'assistant', 'Before')
    const marker = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'compact', '', assistant)
    const views = new WindowViews()
    const served = views.serve({
      sessionId: 's', holder: 'phone', messages: [marker, assistant], request: { folds: true }, budget,
    })
    expect(served.messages.find((row) => row.id === 'compact')?.meta?.metadata?.transcriptBoundary).toMatchObject({ cursor: true })
    expect(served.messages.find((row) => row.id === 'compact')?.meta?.metadata?.transcriptBoundary?.at).toBeUndefined()

    const grown = { ...assistant, content: [...assistant.content, { type: 'text' as const, text: 'After it continues.' }] }
    const patches = views.patches('s', [marker, grown])
    expect(patches).toHaveLength(1)
    const patched = patches[0].patch.messages.find((row) => row.id === 'compact')
    expect(patched?.meta?.metadata?.transcriptBoundary).toMatchObject({ cursor: true, at: 'text::1', offset: 0 })

    const opened = applyWindowResult(null, served, EMPTY_WINDOW_LOOKUP).state
    const next = applyWindowPatch(opened, patches[0].patch).state
    const rows = viewRows(next)
    expect(rows.map((row) => row.id)).toEqual(['turn', 'compact', 'turn:after:compact'])
    expect(rows.map((row) => row.message.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('')))
      .toEqual(['Before', '__compact__:auto:100::', 'After it continues.'])
  })

  it('pages a streaming turn back in with its compaction markers in place', () => {
    const user = textMessage('user', 'user', '排查远程节点')
    const before = textMessage('turn', 'assistant', 'Before the compaction.', 'streaming')
    const first = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'c1', '', before)
    const middle = { ...before, content: [...before.content, { type: 'text' as const, text: 'Between the compactions.' }] }
    const second = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 120 }, 'c2', '', middle, [first])
    const assistant = { ...middle, content: [...middle.content, { type: 'text' as const, text: `After both. ${longReplyText(80 * 1024)}` }] }
    const messages = [user, first, second, assistant]
    const views = new WindowViews()
    const budget = { maxBytes: 64 * 1024, maxFragments: 24, targetChars: 6000 }
    const served = views.serve({
      sessionId: 's', holder: 'phone', messages: [user, before], request: { folds: true, cutRows: true }, budget,
    })
    let held = applyWindowResult(null, served, EMPTY_WINDOW_LOOKUP).state
    const patches = views.patches('s', messages)
    expect(patches).toHaveLength(1)
    held = applyWindowPatch(held, patches[0].patch).state
    // The reply re-entered with its newest fragments: only its compaction rows stay ahead of it.
    expect(held.messages.map((row) => row.id)).toEqual(['c1', 'c2', 'turn'])
    expect(held.messages[2].omittedBefore).toBeGreaterThan(0)
    expect(held.older).toMatchObject({ messageId: 'turn' })
    // Both cuts are above the slice, so neither marker draws at its top.
    expect(viewRows(held).map((row) => row.id)).toEqual(['turn'])

    held = pageToStart(views, messages, held, { folds: true, cutRows: true }, budget)
    const rows = viewRows(held)
    expect(rows.map((row) => row.id)).toEqual(['user', 'turn', 'c1', 'turn:after:c1', 'c2', 'turn:after:c2'])
    expect(rows.find((row) => row.id === 'turn:after:c2')?.message.status).toBe('streaming')
    expect(rows.find((row) => row.id === 'turn')?.message.status).toBe('complete')
    const textOf = (id: string): string => rows.find((row) => row.id === id)?.message.content
      .flatMap((block) => block.type === 'text' ? [block.text] : []).join('') ?? ''
    expect(textOf('turn')).toBe('Before the compaction.')
    expect(textOf('turn:after:c1')).toBe('Between the compactions.')
    expect(textOf('c1')).toContain('__compact__')
    expect(textOf('c2')).toContain('__compact__')
    expect(textOf('turn:after:c2')).toBe(`After both. ${longReplyText(80 * 1024)}`)
  })

  it('paints a cold open with both cuts above the slice the same after a JSON bridge, page by page', () => {
    const event = { type: 'compact_boundary' as const, trigger: 'auto' as const, preTokens: 100 }
    const before = textMessage('turn', 'assistant', 'Before the compaction.', 'streaming')
    const first = buildCompactBoundaryMessage(event, 'c1', '', before)
    const middle: ChatMessage = { ...before, content: [...before.content, { type: 'text', text: 'Between the compactions.' }] }
    const second = buildCompactBoundaryMessage({ ...event, preTokens: 120 }, 'c2', '', middle, [first])
    const turn: ChatMessage = { ...middle, content: [...middle.content, { type: 'text', text: longReplyText(40 * 1024) }] }
    const messages = [textMessage('user', 'user', 'go'), first, second, turn]
    const views = new WindowViews()
    const small = { maxBytes: 48 * 1024, maxFragments: 24, targetChars: 2500 }
    const serve = (request: { anchor?: TranscriptWindowState['older'] & {}; direction?: 'before' } = {}) =>
      views.serve({ sessionId: 's', holder: 'phone', messages, request: { folds: true, cutRows: true, ...request }, budget: small })
    let held = applyWindowResult(null, serve(), EMPTY_WINDOW_LOOKUP).state
    expect(held.messages.map((row) => row.id)).toEqual(['c1', 'c2', 'turn'])
    expect(viewRows(held).map((row) => row.id)).toEqual(['turn'])
    for (let page = 0; held.older && page < 50; page++) {
      held = applyWindowResult(held, serve({ anchor: held.older, direction: 'before' }), windowLookup(held), 'older').state
      viewRows(held)
    }
    expect(viewRows(held).map((row) => row.id)).toEqual(['user', 'turn', 'c1', 'turn:after:c1', 'c2', 'turn:after:c2'])
  })

  it('places a cut inside the block a slice starts in the same after a JSON bridge', () => {
    const head = longReplyText(40 * 1024)
    const opened = textMessage('turn', 'assistant', head, 'streaming')
    const cut = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'c1', '', opened)
    const turn: ChatMessage = { ...opened, content: [{ type: 'text', text: `${head}After the compaction.` }] }
    const served = new WindowViews().serve({
      sessionId: 's', holder: 'phone', messages: [textMessage('user', 'user', 'go'), cut, turn],
      request: { folds: true, cutRows: true }, budget: { maxBytes: 64 * 1024, maxFragments: 24, targetChars: 3000 },
    })
    const rows = viewRows(applyWindowResult(null, served, EMPTY_WINDOW_LOOKUP).state)
    expect(rows.map((row) => row.id)).toEqual(['turn', 'c1', 'turn:after:c1'])
    const text = (id: string) => rows.find((row) => row.id === id)?.message.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('') ?? ''
    expect(head.endsWith(text('turn'))).toBe(true)
    expect(text('turn:after:c1')).toBe('After the compaction.')
  })

  it('continues above the held compaction rows once a page completes the cut turn', () => {
    const event = { type: 'compact_boundary' as const, trigger: 'auto' as const, preTokens: 100 }
    const text = (value: string) => ({ type: 'text' as const, text: value })
    const before = textMessage('turn', 'assistant', 'Before the compaction.', 'streaming')
    const first = buildCompactBoundaryMessage(event, 'c1', '', before)
    const middle: ChatMessage = { ...before, content: [...before.content, text('Between the compactions.')] }
    const second = buildCompactBoundaryMessage({ ...event, preTokens: 120 }, 'c2', '', middle, [first])
    const turn: ChatMessage = { ...middle, content: [...middle.content, ...Array.from({ length: 6 }, (_, i) => text(`After both, step ${i}.`))] }
    const messages = [textMessage('user', 'user', 'go'), first, second, turn]
    const views = new WindowViews()
    const small = { maxBytes: 64 * 1024, maxFragments: 24, targetChars: 20 }
    const serve = (request: { anchor?: TranscriptWindowState['older'] & {}; direction?: 'before' } = {}) =>
      views.serve({ sessionId: 's', holder: 'phone', messages, request: { folds: true, cutRows: true, ...request }, budget: small })
    let held = applyWindowResult(null, serve(), EMPTY_WINDOW_LOOKUP).state
    expect(held.messages.map((row) => row.id)).toEqual(['c1', 'c2', 'turn'])
    const pages: string[][] = []
    while (held.older && pages.length < 20) {
      const page = serve({ anchor: held.older, direction: 'before' })
      pages.push(page.messages.map((row) => row.id))
      held = applyWindowResult(held, page, windowLookup(held), 'older').state
    }
    // Every page grows the turn until it is whole; the next one reads above c1, not c2 and c1 again.
    expect(pages.slice(0, -1).every((ids) => ids.join() === 'turn')).toBe(true)
    expect(pages.at(-1)).toEqual(['user'])
    expect(held.older).toBeNull()
    expect(viewRows(held).map((row) => row.id))
      .toEqual(['user', 'turn', 'c1', 'turn:after:c1', 'c2', 'turn:after:c2'])
  })

  it('draws a marker whose cut is on screen when a streaming turn opens', () => {
    const opened = textMessage('turn', 'assistant', longReplyText(40 * 1024), 'streaming')
    const cut = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'c1', '', opened)
    const assistant: ChatMessage = { ...opened, content: [...opened.content, { type: 'text', text: 'After the compaction.' }] }
    const served = new WindowViews().serve({
      sessionId: 's', holder: 'desktop', messages: [textMessage('user', 'user', 'go'), cut, assistant],
      request: { folds: true, cutRows: true }, budget: { maxBytes: 64 * 1024, maxFragments: 24, targetChars: 3000 },
    })
    expect(served.messages.map((row) => row.id)).toEqual(['c1', 'turn'])
    expect(served.older).toMatchObject({ messageId: 'turn' })
    const rows = viewRows(applyWindowResult(null, served, EMPTY_WINDOW_LOOKUP).state)
    expect(rows.map((row) => row.id)).toEqual(['turn', 'c1', 'turn:after:c1'])
  })

  it('folds the process before each compaction and streams only the open suffix', () => {
    const user = textMessage('user', 'user', 'go')
    const bashPairs = (start: number) => Array.from({ length: 4 }, (_, offset) => {
      const toolUseId = `bash_${start + offset}`
      return [
        { type: 'tool_use' as const, toolName: 'Bash', toolUseId, input: JSON.stringify({ command: `echo ${toolUseId}` }), status: 'complete' as const },
        { type: 'tool_result' as const, toolUseId, summary: 'ok' },
      ]
    }).flat()
    const firstTools = bashPairs(0)
    const opened: ChatMessage = {
      id: 'turn', role: 'assistant', status: 'streaming', createdAt: '', providerId: 'claude', content: firstTools,
    }
    const first = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'c1', '', opened)
    const secondTools = bashPairs(4)
    const middle: ChatMessage = { ...opened, content: [...firstTools, ...secondTools] }
    const second = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 120 }, 'c2', '', middle, [first])
    const assistant: ChatMessage = { ...middle, content: [...middle.content, { type: 'text', text: `After both. ${longReplyText(80 * 1024)}` }] }
    const messages = [user, first, second, assistant]
    const views = new WindowViews()
    const budget = { maxBytes: 64 * 1024, maxFragments: 24, targetChars: 6000 }
    const served = views.serve({
      sessionId: 's', holder: 'phone', messages: [user, opened], request: { folds: true, cutRows: true }, budget,
    })
    const held = applyWindowResult(null, served, EMPTY_WINDOW_LOOKUP).state
    const patches = views.patches('s', messages)
    expect(patches).toHaveLength(1)
    const next = pageToStart(views, messages, applyWindowPatch(held, patches[0].patch).state, { folds: true, cutRows: true }, budget)
    const rows = viewRows(next)
    expect(rows.map((row) => row.id)).toEqual(['user', 'turn', 'c1', 'turn:after:c1', 'c2', 'turn:after:c2'])
    const fold = (id: string) => rows.find((row) => row.id === id)?.message.content.find((block) => block.type === 'notice' && block.kind === 'fold')
    expect(fold('turn')).toMatchObject({ type: 'notice', kind: 'fold' })
    expect(fold('turn:after:c1')).toMatchObject({ type: 'notice', kind: 'fold' })
    const tail = rows.find((row) => row.id === 'turn:after:c2')
    expect(tail?.message.status).toBe('streaming')
    expect(tail?.message.content.some((block) => block.type === 'notice' && block.kind === 'fold')).toBe(false)
    expect(tail?.message.content.some((block) => block.type === 'text' && block.text.length > 1000)).toBe(true)
    expect(tail?.message.content.some((block) => block.type === 'tool_use')).toBe(false)
  })

  it('keeps compaction rows on a cold open when the streaming reply fills the fragment budget', () => {
    const user = textMessage('user', 'user', 'go')
    const bashPairs = (start: number) => Array.from({ length: 4 }, (_, offset) => {
      const toolUseId = `bash_${start + offset}`
      return [
        { type: 'tool_use' as const, toolName: 'Bash', toolUseId, input: JSON.stringify({ command: `echo ${toolUseId}` }), status: 'complete' as const },
        { type: 'tool_result' as const, toolUseId, summary: 'ok' },
      ]
    }).flat()
    const opened: ChatMessage = {
      id: 'turn', role: 'assistant', status: 'streaming', createdAt: '', providerId: 'claude', content: bashPairs(0),
    }
    const first = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'c1', '', opened)
    const middle: ChatMessage = { ...opened, content: [...opened.content, ...bashPairs(4)] }
    const second = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 120 }, 'c2', '', middle, [first])
    const assistant: ChatMessage = { ...middle, content: [...middle.content, { type: 'text', text: `After both. ${longReplyText(80 * 1024)}` }] }
    const messages = [user, first, second, assistant]
    const views = new WindowViews()
    const budget = { maxBytes: 128 * 1024, maxFragments: 2, targetChars: 100 }
    const read = (have?: ReturnType<typeof windowCoverage>) => views.serve({
      sessionId: 's', holder: 'phone', messages, request: { folds: true, cutRows: true, have }, budget,
    })
    const served = read()
    const cached = applyWindowResult(null, served, EMPTY_WINDOW_LOOKUP).state
    const reopened = read(windowCoverage(cached.messages, true))
    expect(reopened.messages.every((row) => !row.meta && row.fragments.every((f) => !f.body && f.append === undefined))).toBe(true)
    expect(applyWindowResult(null, reopened, windowLookup(cached)).state).toEqual(cached)
    expect(served.messages.map((row) => row.id)).toEqual(['c1', 'c2', 'turn'])
    expect(served.messages.find((row) => row.id === 'c1')?.meta?.metadata?.transcriptBoundary).toMatchObject({ cursor: true })
    const rows = viewRows(pageToStart(views, messages, cached, { folds: true, cutRows: true }, budget))
    expect(rows.map((row) => row.id)).toEqual(['user', 'turn', 'c1', 'turn:after:c1', 'c2', 'turn:after:c2'])
    const fold = (id: string) => rows.find((row) => row.id === id)?.message.content.find((block) => block.type === 'notice' && block.kind === 'fold')
    expect(fold('turn')).toMatchObject({ type: 'notice', kind: 'fold' })
    expect(fold('turn:after:c1')).toMatchObject({ type: 'notice', kind: 'fold' })
    expect(rows.find((row) => row.id === 'turn:after:c2')?.message.status).toBe('streaming')
  })

})
