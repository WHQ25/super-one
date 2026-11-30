import { WindowViews } from '@superone/runtime/stream/delivery/window-views'
import { applySuggestedTaskUpdate } from '@superone/shared/suggested-task'
import { describe, expect, it } from 'vitest'
import type { SessionLoadResult } from '@superone/shared/environment'
import type { ContentBlock } from '@superone/shared/agent-types'
import type { TranscriptWindowRequest, TranscriptWindowResult } from '@superone/shared/environment/transcript-window'
import type { FoldRange } from '@superone/shared/transcript-window/folds'
import { foldMessageFragments, selectFoldPage } from '@superone/shared/transcript-window/folds'
import { fragmentMessage } from '@superone/shared/transcript-window/fragment-message'
import { omitHeldRestoreData, omitHeldState } from '@superone/shared/transcript-window/restore-data'
import { selectTranscriptWindow, windowBudget } from '@superone/shared/transcript-window/select-window'
import { applyWindowResult, EMPTY_WINDOW_LOOKUP } from '@superone/shared/transcript-window/window-store'
import { TranscriptWindowSync } from '@superone/shared/transcript-window/window-sync'
import { conversation, processTurn, textMessage, windowSource } from '@superone/shared/transcript-window/window-fixtures'
import {
  DESKTOP_FOLD_BUDGET,
  DESKTOP_WINDOW_BUDGET,
  desktopWindowBudget,
  loadRemoteTranscriptWindow,
  presentDesktopWindowPatch,
  readDesktopSessionWindow,
} from './remote-transcript-window'

const cursor = { sequence: '1', epoch: 'e', version: 1 }

function windowResult(
  messages: ReturnType<typeof conversation>,
  request: TranscriptWindowRequest,
): TranscriptWindowResult {
  const source = windowSource(messages)
  const selected = selectTranscriptWindow(source, request, request.budget ?? DESKTOP_WINDOW_BUDGET)
  return {
    sessionId: request.sessionId,
    schema: 1,
    messages: selected.messages,
    older: selected.older,
    newer: selected.newer,
    total: messages.length,
    state: { status: 'idle' },
    cursor,
  }
}

describe('loadRemoteTranscriptWindow', () => {
  it('restores voice rows from the negotiated desktop projection and accepts a full legacy reply', async () => {
    const input = { sessionId: 's' }
    let segments = [{ text: 'talk '.repeat(100) }]
    const read = async (request: TranscriptWindowRequest) => {
      const result = windowResult([], request)
      return { ...result, state: { ...result.state, realtimeSegments: segments } }
    }
    const cold = await loadRemoteTranscriptWindow(read, null, input)
    const warm = await loadRemoteTranscriptWindow(async request => {
      expect(request.haveRestore).toBeTruthy()
      const reply = omitHeldRestoreData(await read(request), request.haveRestore)
      expect(reply.state?.realtimeSegments).toBeUndefined()
      return reply
    }, cold.held, input)
    expect(warm.snapshot.state.realtimeSegments).toEqual(segments)
    segments = []
    const changed = await loadRemoteTranscriptWindow(read, warm.held, input)
    expect(changed.snapshot.state.realtimeSegments).toEqual([])
  })

  it('sizes a cold tail for a measured pane and preserves the older history anchor', async () => {
    const messages = conversation(200)
    const requests: TranscriptWindowRequest[] = []
    const read = async (request: TranscriptWindowRequest & { holder: string }) => {
      requests.push(request)
      return windowResult(messages, request)
    }
    const narrow = await loadRemoteTranscriptWindow(read, null, { sessionId: 's', viewport: { width: 350, height: 600 } })
    const full = await loadRemoteTranscriptWindow(read, null, { sessionId: 's' })
    expect(requests[0].budget?.targetChars).toBeLessThan(DESKTOP_WINDOW_BUDGET.targetChars)
    expect(narrow.snapshot.messages.length).toBeLessThan(full.snapshot.messages.length)
    expect(narrow.snapshot.transcriptWindow?.older).toBeTruthy()
    expect(narrow.snapshot.messages.at(-1)?.id).toBe(full.snapshot.messages.at(-1)?.id)
  })

  it('opens on the one screen the pane shows and pages three at a time', async () => {
    const messages = conversation(200)
    const requests: TranscriptWindowRequest[] = []
    const read = async (request: TranscriptWindowRequest & { holder: string }) => {
      requests.push(request)
      return windowResult(messages, request)
    }
    const viewport = { width: 880, height: 660 }
    const screen = (880 / 8) * (660 / 22)
    const opened = await loadRemoteTranscriptWindow(read, null, { sessionId: 's', viewport })
    const older = opened.snapshot.transcriptWindow!.older!
    const paged = await loadRemoteTranscriptWindow(read, opened.held, { sessionId: 's', anchor: older, direction: 'before', viewport })
    expect(requests.map((request) => request.budget?.targetChars)).toEqual([screen, 3 * screen])
    // The page joins the tail, so the chat ends up holding what one read used to carry.
    expect(paged.snapshot.messages.length).toBeGreaterThan(opened.snapshot.messages.length)
    expect(paged.snapshot.messages.at(-1)?.id).toBe(messages.at(-1)?.id)
    // An unmounted pane opens on one wide screen; no pane is wider than the ceiling.
    expect(desktopWindowBudget({}).targetChars).toBe(DESKTOP_WINDOW_BUDGET.targetChars / 3)
    expect(desktopWindowBudget({ anchor: older })).toEqual(DESKTOP_WINDOW_BUDGET)
    expect(desktopWindowBudget({ viewport: { width: 4000, height: 3000 } })).toEqual(DESKTOP_WINDOW_BUDGET)
    expect(desktopWindowBudget({ viewport: { width: 0, height: 600 } })).toEqual(desktopWindowBudget({}))
  })

  it('names the state it holds on the way back and keeps what the host left out', async () => {
    const messages = conversation(40)
    let tasks: Record<string, unknown> = { task: { description: 'Typecheck', summary: 'report '.repeat(200) } }
    let status = 'idle'
    const requests: TranscriptWindowRequest[] = []
    const call = async (request: TranscriptWindowRequest & { holder: string }) => {
      requests.push(request)
      const result = windowResult(messages, request)
      return omitHeldState({ ...result, state: { status, taskProgress: tasks } }, request.haveState)
    }
    const first = await loadRemoteTranscriptWindow(call, null, { sessionId: 's' })
    expect(requests[0].haveState).toBeUndefined()

    status = 'streaming'
    const second = await loadRemoteTranscriptWindow(async (request) => {
      const reply = await call(request)
      expect(reply.reusedState).toEqual(['taskProgress'])
      expect(reply.state).toEqual({ status: 'streaming' })
      return reply
    }, first.held, { sessionId: 's' })
    expect(Object.keys(requests[1].haveState ?? {})).toEqual(['taskProgress'])
    expect(second.snapshot.state).toEqual({ status: 'streaming', taskProgress: tasks })

    tasks = {}
    const third = await loadRemoteTranscriptWindow(call, second.held, { sessionId: 's' })
    expect(third.snapshot.state).toEqual({ status: 'streaming', taskProgress: {} })
    // A history page carries no state and claims none.
    const sent = requests.length
    const fourth = await loadRemoteTranscriptWindow(call, third.held, { sessionId: 's', anchor: third.held.current.older!, direction: 'before' })
    expect(requests.length).toBe(sent + 1)
    expect(requests.at(-1)?.haveState).toBeUndefined()
    expect(fourth.snapshot.messages.length).toBeGreaterThan(0)
  })

  it('sends coverage on the way back to a held session', async () => {
    const messages = conversation(4)
    const requests: TranscriptWindowRequest[] = []
    const call = async (request: TranscriptWindowRequest & { holder: string }) => {
      requests.push(request)
      return windowResult(messages, request)
    }
    const first = await loadRemoteTranscriptWindow(call, null, { sessionId: 's' })
    const second = await loadRemoteTranscriptWindow(call, first.held, { sessionId: 's' })
    expect(requests[0].holder).toBe('desktop:s')
    expect(requests[0].folds).toBe(true)
    expect(requests[0].have).toBeUndefined()
    expect(requests[1].have?.length).toBeGreaterThan(0)
    expect(requests[1].budget).toEqual(desktopWindowBudget({}))
    expect(second.snapshot.messages.map((message) => message.id)).toEqual(first.snapshot.messages.map((message) => message.id))
    expect(second.snapshot.messages[0]?.content[0]).toMatchObject({ type: 'text' })
  })

  it('keeps an already paged prefix when the tail is read again', async () => {
    const messages = conversation(3)
    const full = windowResult(messages, { sessionId: 's' })
    const first = await loadRemoteTranscriptWindow(async () => full, null, { sessionId: 's' })
    const tail: TranscriptWindowResult = {
      ...full,
      messages: full.messages.slice(-1),
      older: { messageId: messages[2].id },
      newer: null,
    }
    const again = await loadRemoteTranscriptWindow(async () => tail, first.held, { sessionId: 's' })
    expect(again.snapshot.messages.map((message) => message.id)).toEqual(['m0', 'm1', 'm2'])
    expect(again.snapshot.transcriptWindow?.older).toBeNull()
  })

  it('joins an adjacent tail and replaces the held range across a gap', async () => {
    const messages = conversation(6)
    const full = windowResult(messages, { sessionId: 's' })
    const held = await loadRemoteTranscriptWindow(async () => ({ ...full, messages: full.messages.slice(0, 2), older: null, newer: null }), null, { sessionId: 's' })
    const adjacent = await loadRemoteTranscriptWindow(async () => ({ ...full, messages: full.messages.slice(2, 3), older: { messageId: 'm2' }, newer: null }), held.held, { sessionId: 's' })
    expect(adjacent.snapshot.messages.map((message) => message.id)).toEqual(['m0', 'm1', 'm2'])
    expect(adjacent.snapshot.transcriptWindow?.older).toBeNull()
    const gapped = await loadRemoteTranscriptWindow(async () => ({ ...full, messages: full.messages.slice(-1), older: { messageId: 'm5' }, newer: null }), held.held, { sessionId: 's' })
    expect(gapped.snapshot.messages.map((message) => message.id)).toEqual(['m5'])
    expect(gapped.snapshot.transcriptWindow?.older).toEqual({ messageId: 'm5' })
  })

  it('replaces a detached window with the live tail', async () => {
    const messages = conversation(3)
    const full = windowResult(messages, { sessionId: 's' })
    const detached: TranscriptWindowResult = {
      ...full,
      messages: full.messages.slice(0, 2),
      newer: { messageId: messages[1].id },
      older: null,
    }
    const held = await loadRemoteTranscriptWindow(async () => detached, null, { sessionId: 's' })
    const tail: TranscriptWindowResult = {
      ...full,
      messages: full.messages.slice(-1),
      older: { messageId: messages[2].id },
      newer: null,
    }
    const replaced = await loadRemoteTranscriptWindow(async () => tail, held.held, { sessionId: 's' })
    expect(replaced.snapshot.messages.map((message) => message.id)).toEqual(['m2'])
  })

  it('pages a long session back to its first message', async () => {
    const messages = conversation(300)
    let held = null as Awaited<ReturnType<typeof loadRemoteTranscriptWindow>>['held'] | null
    const read = () => loadRemoteTranscriptWindow(
      async (request) => windowResult(messages, request),
      held,
      held?.current.older
        ? { sessionId: 's', anchor: held.current.older, direction: 'before' as const }
        : { sessionId: 's' },
    )
    let loaded = await read()
    held = loaded.held
    expect(loaded.snapshot.messages[0]?.id).not.toBe('m0')
    expect(loaded.snapshot.transcriptWindow?.older).not.toBeNull()
    for (let i = 0; i < 20 && loaded.snapshot.transcriptWindow?.older; i++) {
      loaded = await read()
      held = loaded.held
    }
    expect(loaded.snapshot.messages[0]?.id).toBe('m0')
    expect(loaded.snapshot.transcriptWindow?.total).toBe(300)
  })

  it('keeps a loaded fold page when a later read replaces the window', async () => {
    const reply = processTurn('a', 12)
    const range: FoldRange = { start: 0, end: reply.content.length - 2, summary: { segments: 5, toolCalls: 12, files: [], added: 0, removed: 0, contentKey: 'thinking::0' } }
    const folded = foldMessageFragments(fragmentMessage(reply), [range])
    const selected = selectTranscriptWindow({ count: 1, at: () => folded, indexOf: () => 0 }, {}, DESKTOP_WINDOW_BUDGET)
    const result: TranscriptWindowResult = { sessionId: 's', schema: 1, ...selected, total: 1, state: {}, cursor }
    const first = await loadRemoteTranscriptWindow(async () => result, null, { sessionId: 's' })
    const notice = first.snapshot.messages[0]?.content.find((block) => block.type === 'notice' && block.fold)
    const key = notice?.type === 'notice' ? notice.fold?.key : undefined
    expect(key).toBeTruthy()
    const inner = folded.folds.get(key!)!
    const fold = folded.fragments.find((fragment) => fragment.key === key)!
    const revision = fold.body.kind === 'fold' ? fold.body.revision : ''
    const { start, end } = selectFoldPage(inner, undefined, { ...DESKTOP_FOLD_BUDGET, maxFragments: 5 })!
    expect(first.held.applyFoldPage({
      sessionId: 's', messageId: 'a', fold: key!, revision,
      fragments: inner.entries.slice(start, end).map(({ key: fragmentKey, digest, body }) => ({ key: fragmentKey, digest, body })),
      rest: { ...range.summary, toolCalls: 1, fragments: inner.entries.length - end },
    }, undefined)).toBe(true)
    const after = first.held.foldRequest('a', key!)?.after
    expect(after).toBeTruthy()

    let claimed = false
    const again = await loadRemoteTranscriptWindow(async (request) => {
      if (request.have && !claimed) {
        claimed = true
        return { ...result, messages: result.messages.map((message) => ({ ...message, meta: undefined, metaDigest: 'missing', fragments: [] })) }
      }
      return result
    }, first.held, { sessionId: 's' })
    expect(claimed).toBe(true)
    expect(again.held).toBe(first.held)
    expect(again.held.foldRequest('a', key!)).toEqual({ revision, after })
  })
})

describe('readDesktopSessionWindow', () => {
  it('falls back to session.load when the host does not serve the window', async () => {
    const legacy: SessionLoadResult = {
      sessionId: 's',
      state: {},
      messages: [textMessage('a', 'user', 'hi')],
      before: null,
      cursor,
    }
    const loaded = await readDesktopSessionWindow({
      held: null,
      input: { sessionId: 's' },
      window: async () => {
        throw Object.assign(new Error('unknown method: session.transcriptWindow'), { code: 'not_found' })
      },
      load: async () => legacy,
    })
    expect(loaded.via).toBe('load')
    expect(loaded.held).toBeNull()
    expect(loaded.snapshot).toBe(legacy)
  })

  it('leaves other window failures to the caller', async () => {
    await expect(readDesktopSessionWindow({
      held: null,
      input: { sessionId: 's' },
      window: async () => { throw new Error('offline') },
      load: async () => { throw new Error('load should not run') },
    })).rejects.toThrow('offline')
  })
})

describe('presentDesktopWindowPatch', () => {
  it('gives the chat the painted rows and keeps fragment bodies in main', () => {
    const secret = 'tool body that stays on the host'
    const result = windowResult([textMessage('a', 'assistant', secret)], { sessionId: 's' })
    const sync = new TranscriptWindowSync(applyWindowResult(null, result, EMPTY_WINDOW_LOOKUP).state)
    const held = sync.current.messages[0]!
    const presented = presentDesktopWindowPatch(sync, {
      type: 'transcript_window', holder: 'desktop:s',
      patch: {
        total: result.total,
        messages: [{
          id: held.id, index: held.index, metaDigest: held.metaDigest,
          omittedBefore: held.omittedBefore, omittedAfter: held.omittedAfter,
          fragments: held.fragments.map((fragment) => ({ key: fragment.key, digest: fragment.digest })),
        }],
      },
    })
    expect(presented?.rows?.map((message) => message.id)).toEqual(['a'])
    expect(presented?.rows?.[0]?.content[0]).toMatchObject({ text: secret })
    expect(presented?.patch.messages).toEqual([])
    expect(presented?.edges).toEqual({ older: null, newer: null, total: 1 })
  })

  it('sends only the row a patch changed', () => {
    const result = windowResult([textMessage('a', 'assistant', 'kept'), textMessage('b', 'assistant', 'live')], { sessionId: 's' })
    const sync = new TranscriptWindowSync(applyWindowResult(null, result, EMPTY_WINDOW_LOOKUP).state)
    const live = sync.current.messages[1]!
    const presented = presentDesktopWindowPatch(sync, {
      type: 'transcript_window', holder: 'desktop:s',
      patch: {
        total: result.total,
        order: ['a', 'b'],
        messages: [{
          id: live.id, index: live.index, metaDigest: live.metaDigest,
          omittedBefore: live.omittedBefore, omittedAfter: live.omittedAfter,
          fragments: live.fragments.map((fragment) => ({ key: fragment.key, digest: fragment.digest })),
        }],
      },
    })
    expect(presented?.rows?.map((message) => message.id)).toEqual(['b'])
    expect(presented?.patch).toEqual({ messages: [], total: result.total, order: ['a', 'b'] })
    expect(presentDesktopWindowPatch(sync, {
      type: 'transcript_window', holder: 'desktop:s',
      patch: { total: 1, messages: [{ id: 'missing', index: 9, metaDigest: 'nope', omittedBefore: 0, omittedAfter: 0, fragments: [] }] },
    })).toBeNull()
  })
})

describe('DESKTOP_FOLD_BUDGET', () => {
  it('reads about one page of tool rows, not the whole window', () => {
    const tools = 80
    const content: ContentBlock[] = Array.from({ length: tools }, (_, i) => {
      const toolUseId = `t${i}`
      return [
        { type: 'tool_use' as const, toolName: 'Read', toolUseId, status: 'complete' as const, input: '{}' },
        { type: 'tool_result' as const, toolUseId, summary: 'ok' },
      ]
    }).flat()
    const message = { id: 'a', role: 'assistant' as const, status: 'complete' as const, createdAt: '', providerId: 'claude', content }
    const folded = foldMessageFragments(fragmentMessage(message), [{
      start: 0, end: content.length - 1,
      summary: { segments: tools, toolCalls: tools, files: [], added: 0, removed: 0, contentKey: 'tool:t0' },
    }])
    const inner = folded.folds.values().next().value!
    const page = selectFoldPage(inner, undefined, DESKTOP_FOLD_BUDGET)!
    const calls = inner.entries.slice(page.start, page.end).filter((fragment) => fragment.body.kind === 'block' && fragment.body.block.type === 'tool_use').length
    expect(DESKTOP_WINDOW_BUDGET).toEqual({ maxBytes: 512 * 1024, maxFragments: 160, targetChars: 18_000 })
    expect(DESKTOP_FOLD_BUDGET.maxFragments).toBeLessThanOrEqual(DESKTOP_WINDOW_BUDGET.maxFragments)
    expect(calls).toBeGreaterThanOrEqual(20)
    expect(calls).toBeLessThanOrEqual(30)
    expect(page.end).toBeLessThan(inner.entries.length)
  })
})


describe('remote suggested-task state', () => {
  it('keeps a launched card settled across a live patch and session reopen', async () => {
    const taskId = '0b9f3c1e-2a4d-4e5f-8a6b-7c8d9e0f1a2b'
    let messages = [textMessage('suggestion', 'assistant', '')]
    messages[0].content = [
      { type: 'tool_use', toolName: 'mcp__superone__session_suggest_task', toolUseId: 'suggest', input: JSON.stringify({ title: 'Fix issue', tldr: 'Follow up', prompt: 'Fix it' }), status: 'complete' },
      { type: 'tool_result', toolUseId: 'suggest', summary: JSON.stringify({ taskId, status: 'pending' }) },
    ]
    const views = new WindowViews()
    const call = async (request: TranscriptWindowRequest & { holder: string }): Promise<TranscriptWindowResult> => ({
      ...views.serve({ sessionId: 's', holder: request.holder, messages, request, budget: DESKTOP_WINDOW_BUDGET }),
      sessionId: 's', schema: 1, state: {}, cursor,
    })
    const first = await loadRemoteTranscriptWindow(call, null, { sessionId: 's' })
    messages = applySuggestedTaskUpdate(messages, taskId, { status: 'launched', sessionId: 'child' })
    const patch = views.patches('s', messages)
    expect(patch).toHaveLength(1)
    const event = presentDesktopWindowPatch(first.held, { type: 'transcript_window', patch: patch[0].patch })
    expect(event?.rows?.[0].content[0]).toMatchObject({ suggestedTask: { status: 'launched', sessionId: 'child' } })
    const reopened = await loadRemoteTranscriptWindow(call, first.held, { sessionId: 's' })
    expect(reopened.snapshot.messages[0].content[0]).toMatchObject({ suggestedTask: { status: 'launched', sessionId: 'child' } })
  })
})

describe('remote window reach after a tail read', () => {
  const viewport = { width: 900, height: 900 }
  const steps = (count: number): ContentBlock[] => Array.from({ length: count }, (_, i) => [
    { type: 'text' as const, text: `Step ${i}: ${'reasoning words '.repeat(20)}` },
    { type: 'tool_use' as const, toolName: 'Bash', toolUseId: `t${i}`, input: JSON.stringify({ command: `echo ${i}` }), status: 'complete' as const },
    { type: 'tool_result' as const, toolUseId: `t${i}`, summary: `ok ${i}` },
  ]).flat()
  const reply = (count: number) => ({ id: 'a', role: 'assistant' as const, status: 'streaming' as const, createdAt: '', providerId: 'claude', content: steps(count) })

  /** A host as production wires it: the shared window views, budgets clamped as the RPC clamps them. */
  function host(read: () => ReturnType<typeof conversation>) {
    const views = new WindowViews()
    const requests: TranscriptWindowRequest[] = []
    const call = async (request: TranscriptWindowRequest & { holder: string }): Promise<TranscriptWindowResult> => {
      requests.push(request)
      const selected = views.serve({ sessionId: 's', holder: request.holder, messages: read(), request, budget: windowBudget(request) })
      return { sessionId: 's', schema: 1, compactRows: true, cursor, ...selected }
    }
    return { views, call, requests }
  }

  async function pageToStart(call: ReturnType<typeof host>['call'], held: TranscriptWindowSync) {
    for (let page = 0; held.current.older && page < 60; page++) {
      held = (await loadRemoteTranscriptWindow(call, held, { sessionId: 's', viewport, anchor: held.current.older, direction: 'before' })).held
    }
    expect(held.current.older).toBeNull()
    return held
  }

  const ids = (held: TranscriptWindowSync) => held.current.messages.map((message) => message.id)
  const fragmentsOf = (held: TranscriptWindowSync, id = 'a') => held.current.messages.find((message) => message.id === id)?.fragments.length

  it('keeps a long streaming reply and the history above it when the chat is opened again', async () => {
    let transcript = [...conversation(6), reply(3)]
    const { views, call, requests } = host(() => transcript)
    let held = await pageToStart(call, (await loadRemoteTranscriptWindow(call, null, { sessionId: 's', viewport })).held)
    for (let k = 4; k <= 80; k++) {
      transcript = [...transcript.slice(0, -1), reply(k)]
      for (const { patch } of views.patches('s', transcript)) expect(held.applyPatch(patch)).toBe(true)
    }
    expect(fragmentsOf(held)).toBe(240)
    held = (await loadRemoteTranscriptWindow(call, held, { sessionId: 's', viewport })).held
    expect(ids(held)).toEqual([...conversation(6).map((message) => message.id), 'a'])
    expect(fragmentsOf(held)).toBe(240)
    expect(held.current.older).toBeNull()
    expect(requests.at(-1)).toMatchObject({ cutRows: true, keepHeld: true })
    // The host now holds what main does: the next frame patches the whole reply.
    transcript = [...transcript.slice(0, -1), reply(81)]
    for (const { patch } of views.patches('s', transcript)) expect(held.applyPatch(patch)).toBe(true)
    expect(fragmentsOf(held)).toBe(243)
  })

  it('keeps a settled long reply whole when the chat is opened again', async () => {
    const transcript = [...conversation(6), textMessage('a', 'assistant', Array.from({ length: 200 }, (_, i) => `Paragraph ${i}: ${'final answer words '.repeat(12)}`).join('\n\n'))]
    const { call } = host(() => transcript)
    let held = await pageToStart(call, (await loadRemoteTranscriptWindow(call, null, { sessionId: 's', viewport })).held)
    const whole = fragmentsOf(held)
    held = (await loadRemoteTranscriptWindow(call, held, { sessionId: 's', viewport })).held
    expect(fragmentsOf(held)).toBe(whole)
    expect(held.current.older).toBeNull()
  })

  it('pages back the head of a reply that arrived while main was not patched', async () => {
    let transcript = conversation(6)
    const { call } = host(() => transcript)
    let held = await pageToStart(call, (await loadRemoteTranscriptWindow(call, null, { sessionId: 's', viewport })).held)
    transcript = [...transcript, reply(80)]
    held = (await loadRemoteTranscriptWindow(call, held, { sessionId: 's', viewport })).held
    expect(ids(held)).toEqual(['a'])
    expect(held.current.older?.messageId).toBe('a')
    held = await pageToStart(call, held)
    expect(ids(held)).toEqual([...conversation(6).map((message) => message.id), 'a'])
    expect(fragmentsOf(held)).toBe(240)
  })

  /** Pages back to the start and returns every fragment the pages carried. */
  async function pageRecorded(call: ReturnType<typeof host>['call'], held: TranscriptWindowSync) {
    const results: TranscriptWindowResult[] = []
    const recording = async (request: TranscriptWindowRequest & { holder: string }) => {
      const result = await call(request)
      results.push(result)
      return result
    }
    held = await pageToStart(recording, held)
    return { held, results, fragments: results.flatMap((result) => result.messages.flatMap((message) => message.fragments)) }
  }

  it('names a long reply by one manifest when the chat is opened again', async () => {
    for (const status of ['streaming', 'complete'] as const) {
      const transcript = [...conversation(6), { ...reply(300), status }]
      const { call } = host(() => transcript)
      let held = await pageToStart(call, (await loadRemoteTranscriptWindow(call, null, { sessionId: 's', viewport })).held)
      const results: TranscriptWindowResult[] = []
      held = (await loadRemoteTranscriptWindow(async (request) => {
        const result = await call(request)
        results.push(result)
        return result
      }, held, { sessionId: 's', viewport })).held
      expect(fragmentsOf(held)).toBe(900)
      expect(held.current.older).toBeNull()
      const [read] = results
      expect(read.messages.find((message) => message.id === 'a')?.reusePrefix?.[0]).toBe(899)
      expect(read.messages.flatMap((message) => message.fragments).every((fragment) => !fragment.body)).toBe(true)
      expect(JSON.stringify(read.messages).length).toBeLessThan(2 * 1024)
    }
  })

  it('pages back the fragments main held of a reply that outgrew them while it was not patched', async () => {
    let transcript = [...conversation(6), reply(100)]
    const { call } = host(() => transcript)
    let held = await pageToStart(call, (await loadRemoteTranscriptWindow(call, null, { sessionId: 's', viewport })).held)
    transcript = [...transcript.slice(0, -1), reply(400)]
    held = (await loadRemoteTranscriptWindow(call, held, { sessionId: 's', viewport })).held
    const tail = fragmentsOf(held)!
    const paged = await pageRecorded(call, held)
    expect(fragmentsOf(paged.held)).toBe(1200)
    // Only the steps main never held come with bodies; the 300 it held come back as references.
    expect(paged.fragments.filter((fragment) => fragment.body).length).toBe(1200 - 300 - tail)
  })

  it('pages a reply longer than coverage names back in from the bodies main let go of', async () => {
    const transcript = [...conversation(6), reply(1400)]
    const { call, requests } = host(() => transcript)
    let held = await pageToStart(call, (await loadRemoteTranscriptWindow(call, null, { sessionId: 's', viewport })).held)
    expect(fragmentsOf(held)).toBe(4200)
    held = (await loadRemoteTranscriptWindow(call, held, { sessionId: 's', viewport })).held
    expect(ids(held)).toEqual(['a'])
    expect(held.current.older?.messageId).toBe('a')
    const sent = requests.length
    const paged = await pageRecorded(call, held)
    expect(fragmentsOf(paged.held)).toBe(4200)
    expect(ids(paged.held)).toEqual([...conversation(6).map((message) => message.id), 'a'])
    // Every older page named the bodies main had dropped; none came back.
    expect(requests.slice(sent).every((request) => request.have?.length)).toBe(true)
    expect(paged.fragments.every((fragment) => !fragment.body)).toBe(true)
  })

  it('pages from where main holds the window, not from an edge a patch has moved', async () => {
    const transcript = [...conversation(6), reply(80)]
    const { call, requests } = host(() => transcript)
    const held = (await loadRemoteTranscriptWindow(call, null, { sessionId: 's', viewport })).held
    const edge = held.current.older!
    await loadRemoteTranscriptWindow(call, held, { sessionId: 's', viewport, anchor: { messageId: 'm0' }, direction: 'before' })
    expect(requests.at(-1)?.anchor).toEqual(edge)
  })

  it('leaves the window as it is when a patch moves its start while a page is read', async () => {
    let transcript = [...conversation(6), reply(80)]
    const { views, call } = host(() => transcript)
    const held = (await loadRemoteTranscriptWindow(call, null, { sessionId: 's', viewport })).held
    const racing = async (request: TranscriptWindowRequest & { holder: string }) => {
      const result = await call(request)
      // A reply larger than one patch arrives before the page result does.
      transcript = [...transcript, { ...reply(1), id: 'b', content: [{ type: 'text' as const, text: 'x'.repeat(200 * 1024) }] }]
      for (const { patch } of views.patches('s', transcript)) held.applyPatch(patch)
      return result
    }
    const before = held.current
    const paged = await loadRemoteTranscriptWindow(racing, held, { sessionId: 's', viewport, anchor: held.current.older!, direction: 'before' })
    expect(before).not.toBe(held.current)
    expect(paged.snapshot.transcriptWindow?.older).toEqual(held.current.older)
    expect(held.current.messages.filter((message) => message.omittedBefore > 0).length).toBeLessThanOrEqual(1)
  })

  it('joins a page when a patch during the read leaves the window start in place', async () => {
    let transcript = [...conversation(6), reply(80)]
    const { views, call } = host(() => transcript)
    const held = (await loadRemoteTranscriptWindow(call, null, { sessionId: 's', viewport })).held
    const start = held.current.older!
    const racing = async (request: TranscriptWindowRequest & { holder: string }) => {
      const result = await call(request)
      transcript = [...transcript, { ...reply(1), id: 'b', content: [{ type: 'text' as const, text: 'New' }] }]
      for (const { patch } of views.patches('s', transcript)) expect(held.applyPatch(patch)).toBe(true)
      return result
    }
    const paged = await loadRemoteTranscriptWindow(racing, held, { sessionId: 's', viewport, anchor: start, direction: 'before' })
    expect(held.current.messages.at(-1)?.id).toBe('b')
    expect(paged.snapshot.transcriptWindow?.older).not.toEqual(start)
  })

  it('pages history a patch dropped back in from the bodies main let go of', async () => {
    let transcript = conversation(6)
    const { views, call } = host(() => transcript)
    const held = await pageToStart(call, (await loadRemoteTranscriptWindow(call, null, { sessionId: 's', viewport })).held)
    transcript = [...transcript, { ...reply(1), content: [{ type: 'text' as const, text: Array.from({ length: 400 }, (_, i) => `Line ${i}: ${'words '.repeat(40)}`).join('\n\n') }] }]
    for (const { patch } of views.patches('s', transcript)) {
      const presented = presentDesktopWindowPatch(held, { type: 'transcript_window', holder: 'desktop:s', patch })
      expect(presented).not.toBeNull()
    }
    expect(ids(held)).toEqual(['a'])
    const paged = await pageRecorded(call, held)
    expect(ids(paged.held)).toEqual([...conversation(6).map((message) => message.id), 'a'])
    // The history main had painted comes back as references, not bodies.
    const history = new Set(conversation(6).map((message) => message.id))
    const resent = paged.results.flatMap((result) => result.messages.filter((message) => history.has(message.id)))
    expect(resent.length).toBeGreaterThan(0)
    expect(resent.flatMap((message) => message.fragments).every((fragment) => !fragment.body)).toBe(true)
    expect(resent.every((message) => !message.meta)).toBe(true)
  })
})
