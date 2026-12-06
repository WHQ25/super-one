import { describe, expect, it, vi } from 'vitest'
import type { JevRunAction } from '@superone/shared/agent-types'
import type { PageObservation } from './browser-page'
import { FastRun, RunPaused, StaleObservation, type RunDeps, type RunOptions } from './loop'
import { NONE } from './questions'
import { el, probability, page, pick } from './test-fixtures'
import type { DecisionAnswer, DecisionRequest } from '../decision/decide'

const HOME = page([
  el({ node: 1, role: 'link', label: 'Issues', href: 'https://github.com/x/issues' }),
])
const FORM = page([
  el({ node: 10, role: 'textbox', label: 'Add a title', editable: true }),
  el({ node: 11, role: 'button', label: 'Create', submit: true }),
], { url: 'https://github.com/x/issues/new', text: 'New issue' })
const FILLED = page([
  el({ node: 10, role: 'textbox', label: 'Add a title', editable: true, value: 'Hello' }),
  el({ node: 11, role: 'button', label: 'Create', submit: true }),
], { url: 'https://github.com/x/issues/new', text: 'New issue filled' })
const CREATED = page([], { url: 'https://github.com/x/issues/42', text: 'Hello #42' })

type Script = (request: DecisionRequest) => Record<string, DecisionAnswer>

/** Fake browser: a queue of pages to observe, plus an answer script per step. */
function harness(pages: PageObservation[], script: Script) {
  const queue = [...pages]
  let current = queue.shift()!
  const acts: string[] = []
  const guard: boolean[] = []
  const deps: RunDeps<PageObservation> = {
    ask: async (request) => ({ answers: script(request), model: 'jev-test', usage: {}, latencyMs: 1 }),
    resolveTarget: async () => {},
    observe: async () => current,
    isFresh: async () => true,
    click: async (node) => { acts.push(`click:${node}`); current = queue.shift() ?? current },
    pressEnter: async (node) => { acts.push(`enter:${node}`); current = queue.shift() ?? current },
    type: async (node, text) => { acts.push(`type:${node}:${text}`); current = queue.shift() ?? current },
    scroll: async () => { acts.push('scroll'); current = queue.shift() ?? current },
    settle: async () => {},
    waitReady: async () => true,
    checkDone: async () => /\/issues\/\d+$/.test(current.url),
    changed: (before, after) => JSON.stringify(before.marker) !== JSON.stringify(after.marker),
    focusGuard: async (active) => { guard.push(active) },
    trace: () => {},
  }
  /** Advance the page queue from a dep a test adds itself. */
  const next = () => { current = queue.shift() ?? current }
  return { deps, acts, guard, next }
}

function opts(overrides: Partial<RunOptions> = {}): RunOptions {
  return { goal: 'Create an issue titled Hello', presets: [], maxSteps: 30, maxWallMs: 60_000, ...overrides }
}

function actionsOf(request: DecisionRequest): string[] {
  return Object.keys((request.questions.action as { criteria: Record<string, unknown> }).criteria)
}
function clicksOf(request: DecisionRequest): string[] {
  return Object.keys((request.questions.click_target as { criteria: Record<string, unknown> }).criteria)
}
function typesOf(request: DecisionRequest): string[] {
  return Object.keys((request.questions.type_text_target as { criteria: Record<string, unknown> }).criteria)
}

describe('FastRun', () => {
  it.each([false, true])('discards handed actions when the paused page changed (native=%s)', async (native) => {
    const before = page([el({ node: 1, role: 'button', label: 'Keep', ref: '@e1' })])
    const after = page([el({ node: 1, role: 'button', label: 'Delete', ref: '@e1' })])
    let round = 0
    const { deps, next } = harness([before, after], (request) => ++round === 1
      ? { goal_satisfied: probability(0), still_loading: probability(0), action: pick('needs_input', actionsOf(request)) }
      : { goal_satisfied: probability(1) })
    const act = vi.fn(async () => {})
    deps.act = act
    deps.reobserveOnResume = native
    deps.isFresh = async () => false
    deps.sameActionState = (a, b) => JSON.stringify(a.elements) === JSON.stringify(b.elements)
    const run = new FastRun(opts(), deps)
    const paused = await run.start()
    expect(paused.question?.reason).toBe('capability')
    next()
    const result = await run.resume({ questionId: paused.question!.id, value: { actions: [{ type: 'click', ref: '@e1' }] } })
    expect(act).not.toHaveBeenCalled()
    expect(result.progress.note).toContain('actions discarded')
  })

  it('sends only the last eight completed action labels across pauses, without waits or stale indices', async () => {
    const states: Array<{ completed_actions: string[] }> = []
    const pages = Array.from({ length: 12 }, (_, i) => page([
      el({ node: 1, role: 'button', label: `Step ${i}` }),
    ], { text: `Screen ${i}` }))
    const { deps } = harness(pages, (request) => {
      states.push(request.state as typeof states[number])
      return {
        still_loading: probability(states.length === 1 ? 1 : 0), goal_satisfied: probability(0), next_step_risk: probability(0),
        action: pick('click', actionsOf(request)), click_target: pick('1', clicksOf(request)),
      }
    })
    const run = new FastRun(opts({ maxSteps: 11 }), deps)
    const paused = await run.start()
    expect(states[0].completed_actions).toEqual([])
    expect(states[1].completed_actions).toEqual([])
    expect(states[2].completed_actions).toEqual(['Click Step 0'])
    expect(states.at(-1)?.completed_actions).toEqual(Array.from({ length: 8 }, (_, i) => `Click Step ${i + 1}`))
    deps.ask = async (request) => {
      expect((request.state as typeof states[number]).completed_actions).toEqual(Array.from({ length: 8 }, (_, i) => `Click Step ${i + 2}`))
      return { answers: { goal_satisfied: probability(1) }, model: 'test', usage: {}, latencyMs: 1 }
    }
    await run.resume({ questionId: paused.question!.id, choice: 'continue' })
  })

  it('keeps stale recovery inside the focus guard and converts adapter obstructions to pauses', async () => {
    const { deps, guard } = harness([HOME], () => ({}))
    deps.resolveTarget = async () => { throw new StaleObservation('Target moved') }
    deps.observe = async () => {
      expect(guard.at(-1)).toBe(true)
      return { ...HOME, blocked: { reason: 'no-progress', why: 'Tree unavailable' } }
    }
    expect(await new FastRun(opts(), deps).start()).toMatchObject({
      status: 'paused', question: { reason: 'no-progress', context: { why: 'Tree unavailable' } },
    })
    expect(guard).toEqual([true, false])
  })

  it('runs plain steps, asks before the submit Jev rates irreversible, executes it on resume, and finishes on done_when', async () => {
    const { deps, acts, guard } = harness([HOME, FORM, FILLED, CREATED], (request) => {
      const state = request.state as { page: { url: string }; elements: Array<{ label: string; value?: string }> }
      const base = { still_loading: probability(0.05), goal_satisfied: probability(0.1), next_step_risk: probability(0.05) }
      if (state.page.url.endsWith('jev-ultrafast')) return { ...base, action: pick('click', actionsOf(request)), click_target: pick('1', clicksOf(request)) }
      if (!state.elements[0].value) return { ...base, action: pick('type_text', actionsOf(request)), type_text_target: pick('1', typesOf(request)) }
      // Submitting the issue is the irreversible step: Jev says so itself.
      return { ...base, next_step_risk: probability(0.9), action: pick('click', actionsOf(request)), click_target: pick('2', clicksOf(request)) }
    })
    const run = new FastRun(opts({ presets: [{ key: 'Title', value: 'Hello', field: 'title' }], hasDoneWhen: true }), deps)
    const reported: JevRunAction[] = []
    run.setReporter((action) => reported.push(action))

    const paused = await run.start()
    expect(paused.status).toBe('paused')
    expect(paused.question).toMatchObject({ reason: 'risky', type: 'choice' })
    // The live rows say what the result's rows say, verdict included: the
    // block rebuilt from the result after a reload must not change wording.
    expect(reported).toEqual(paused.progress.completed.map(({ op, target, outcome }) => ({ op, target, outcome })))
    // The risky step first, then the alternatives, then abort.
    expect(paused.question!.options!.map((o) => o.key)).toEqual(['2', 'open:1', 'submit:1', 'abort'])
    expect(paused.progress.completed).toEqual([{ label: 'Click [1] Issues', outcome: 'worked', op: 'click', target: 'Issues' }, { label: 'Type presets.Title → [1] Add a title', outcome: 'worked', op: 'type', target: 'Add a title' }])
    expect(acts).toEqual(['click:1', 'type:10:Hello'])
    // The focus guard is released while paused so the user can use the tab.
    expect(guard).toEqual([true, false])

    const done = await run.resume({ questionId: paused.question!.id, choice: '2' })
    expect(done.status).toBe('done')
    expect(done.why).toBe('done_when satisfied')
    expect(acts).toEqual(['click:1', 'type:10:Hello', 'click:11'])
    expect(done.progress.completed).toEqual([{ label: 'Click [2] Create', outcome: 'worked', op: 'click', target: 'Create' }])
    expect(guard).toEqual([true, false, true, false])
  })

  it('keeps the answer through guard drift when the same node is still there, and discards it once the target is gone', async () => {
    const script: Script = (request) => ({
      still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0.9), action: pick('click', actionsOf(request)), click_target: pick('2', clicksOf(request)),
    })
    // Guard drift only (the form's surroundings changed): same node, same label → still executed.
    const drifted = harness([FORM, FORM], script)
    drifted.deps.isFresh = vi.fn(async () => false)
    const run = new FastRun(opts({ hasDoneWhen: true, maxSteps: 2 }), drifted.deps)
    const paused = await run.start()
    await run.resume({ questionId: paused.question!.id, choice: '2' })
    expect(drifted.acts[0]).toBe('click:11')

    // The button itself was replaced: the answer no longer names anything on the page.
    const replaced = harness([FORM], script)
    replaced.deps.isFresh = vi.fn(async () => false)
    const run2 = new FastRun(opts({ hasDoneWhen: true, maxSteps: 2 }), replaced.deps)
    const paused2 = await run2.start()
    replaced.deps.observe = async () => page([
      el({ node: 10, role: 'textbox', label: 'Add a title', editable: true }),
      el({ node: 12, role: 'button', label: 'Submit new issue', submit: true }),
    ], { url: FORM.url, text: 'New issue v2' })
    const next = await run2.resume({ questionId: paused2.question!.id, choice: '2' })
    expect(replaced.acts).toEqual([])
    expect(next.progress.note).toBe('Page changed while paused; answer discarded')
    expect(next.status).toBe('paused')
  })

  it('aborts on request and refuses a mismatched question id', async () => {
    const { deps } = harness([FORM], (request) => ({ still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0.9), action: pick('click', actionsOf(request)), click_target: pick('2', clicksOf(request)) }))
    const run = new FastRun(opts({ hasDoneWhen: true }), deps)
    const paused = await run.start()
    expect((await run.resume({ questionId: 'q99', choice: '2' })).status).toBe('aborted')

    const run2 = new FastRun(opts({ hasDoneWhen: true }), deps)
    const paused2 = await run2.start()
    expect((await run2.resume({ questionId: paused2.question!.id, abort: true })).status).toBe('aborted')
    expect(paused.runId).not.toBe(paused2.runId)
  })

  it('pauses on budget and continues with a fresh step budget', async () => {
    const scrolled = (n: number) => page(HOME.elements, { text: `scrolled ${n}`, scroll: { y: n * 560, height: 5000, viewport: 800 } })
    const { deps, acts } = harness([HOME, scrolled(1), scrolled(2), scrolled(3), scrolled(4)], (request) => ({
      still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('scroll_down', actionsOf(request)),
    }))
    const run = new FastRun(opts({ maxSteps: 2, hasDoneWhen: true }), deps)
    const paused = await run.start()
    expect(paused).toMatchObject({ status: 'paused', question: { reason: 'budget' }, steps: 2 })
    expect(acts).toEqual(['scroll', 'scroll'])
    const again = await run.resume({ questionId: paused.question!.id, choice: 'continue' })
    expect(again.question?.reason).toBe('budget')
    expect(acts).toHaveLength(4)
  })

  it('still finishes on Jev\'s verdict after an obstruction pause was continued', async () => {
    // "continue" after an obstruction used to set the flag meant for a
    // goal_satisfied pause — a pause that no longer exists — and the run then
    // ignored every later completion verdict: View ▸ Sort By ▸ Date Modified
    // was chosen at step 3 and the loop went on until its step budget ran out.
    let blocked = true
    const { deps } = harness([HOME, CREATED], (request) => {
      const state = request.state as { page: { url: string } }
      if (/\/issues\/\d+$/.test(state.page.url)) return { still_loading: probability(0), goal_satisfied: probability(0.9), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)) }
      return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('click', actionsOf(request)), click_target: pick('1', clicksOf(request)) }
    })
    const click = deps.click
    deps.click = async (node) => {
      if (blocked) throw new RunPaused('no-progress', 'Menu bar commands only work in the active app')
      await click(node)
    }
    deps.checkDone = async () => false
    const run = new FastRun(opts(), deps)
    const paused = await run.start()
    expect(paused).toMatchObject({ status: 'paused', question: { reason: 'no-progress', context: { why: 'Menu bar commands only work in the active app' } } })
    blocked = false
    expect(await run.resume({ questionId: paused.question!.id, choice: 'continue' })).toMatchObject({ status: 'done' })
  })

  it('finishes as done when the caller accepts a no-progress pause', async () => {
    const { deps } = harness([HOME], (request) => ({ still_loading: probability(0), goal_satisfied: probability(0.3), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)), click_target: pick(NONE, clicksOf(request)) }))
    deps.checkDone = async () => false
    // HOME scrolls, so the first none_useful scrolls; the second pauses.
    const run = new FastRun(opts(), deps)
    const paused = await run.start()
    expect(paused.question).toMatchObject({ reason: 'no-progress', options: expect.arrayContaining([expect.objectContaining({ key: 'accept' })]) })
    expect(await run.resume({ questionId: paused.question!.id, choice: 'accept' })).toMatchObject({ status: 'done', why: 'Accepted by the caller' })
  })

  it('pauses with no-progress after three unchanged actions', async () => {
    const { deps } = harness([HOME], (request) => request.questions.click_target
      ? { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('click', actionsOf(request)), click_target: pick('1', clicksOf(request)) }
      : { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('scroll_down', actionsOf(request)) })
    // Every click leaves the same page; the stuck rule drops [1] after the first
    // miss, so the next steps have no click candidate and scroll instead.
    const run = new FastRun(opts({ hasDoneWhen: true }), deps)
    const paused = await run.start()
    expect(paused.status).toBe('paused')
    expect(paused.question?.reason).toBe('no-progress')
    expect(paused.progress.completed[0]).toEqual({ label: 'Click [1] Issues', outcome: 'didnt', op: 'click', target: 'Issues' })
  })

  it('offers every element to Jev, never the NONE sentinel as one, and asks the risk question each step', async () => {
    let seen: DecisionRequest | null = null
    const { deps } = harness([FORM], (request) => {
      seen = request
      return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)) }
    })
    await new FastRun(opts({ hasDoneWhen: true }), deps).start()
    const request = seen as unknown as DecisionRequest
    expect(clicksOf(request).sort()).toEqual(['2', NONE, 'open:1'].sort())
    expect(request.questions.next_step_risk?.type).toBe('boolean')
  })

  it('re-observes when the target vanishes under a decision instead of failing the run', async () => {
    // npm search: the results page replaced the form between observe and click.
    const { deps, acts } = harness([FORM, CREATED], (request) => {
      const state = request.state as { page: { url: string } }
      if (/\/issues\/\d+$/.test(state.page.url)) return { still_loading: probability(0), goal_satisfied: probability(0.95), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)) }
      return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('click', actionsOf(request)), click_target: pick('2', clicksOf(request)) }
    })
    const click = deps.click
    deps.click = async (node) => {
      deps.click = click
      await click(node)
      throw new StaleObservation('Target changed or is covered')
    }
    deps.checkDone = async () => false
    const result = await new FastRun(opts(), deps).start()
    expect(result).toMatchObject({ status: 'done', why: 'goal_satisfied 0.95' })
    expect(acts).toEqual(['click:11'])
    expect(result.progress.completed).toEqual([])
  })

  it('waits for the page to change when Jev says the needed control is absent, with growing patience, then acts', async () => {
    // A click started an in-page navigation; the old page is still showing.
    const caps: number[] = []
    const asked: number[] = []
    const { deps, acts } = harness([HOME, CREATED], (request) => {
      const state = request.state as { page: { url: string } }
      asked.push(1)
      if (/\/issues\/\d+$/.test(state.page.url)) return { still_loading: probability(0), goal_satisfied: probability(0.95), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)) }
      return { still_loading: probability(0.9), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)) }
    })
    let current = HOME
    deps.observe = async () => current
    deps.waitForChange = async (_page, timeoutMs) => {
      caps.push(timeoutMs)
      if (caps.length < 3) return false
      current = CREATED
      return true
    }
    deps.checkDone = async () => false
    const result = await new FastRun(opts(), deps).start()
    expect(result).toMatchObject({ status: 'done', why: 'goal_satisfied 0.95' })
    expect(caps).toEqual([1000, 2000, 4000])
    expect(acts).toEqual([])
    expect(result.progress.completed).toEqual([])
  })

  it('stops waiting after three unchanged waits and falls back to polling observe when the adapter has no event source', async () => {
    const asked: string[] = []
    const { deps } = harness([HOME], (request) => {
      asked.push('ask')
      return { still_loading: probability(0.95), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('click', actionsOf(request)), click_target: pick('1', clicksOf(request)) }
    })
    let clock = 0
    deps.now = () => clock
    const observe = deps.observe
    deps.observe = async () => { clock += 2500; return observe() }
    const result = await new FastRun(opts({ maxSteps: 4 }), deps).start()
    // Three waits polled the same page until each cap, then the fourth ask had to act.
    expect(asked).toHaveLength(4)
    expect(result.progress.completed).toEqual([{ label: 'Click [1] Issues', outcome: 'didnt', op: 'click', target: 'Issues' }])
  })

  it('settles after scrolling so an animated wheel scroll is not reported as no change', async () => {
    const settles: Array<{ node?: number }> = []
    const { deps } = harness([HOME, CREATED], (request) => {
      const state = request.state as { page: { url: string } }
      if (/\/issues\/\d+$/.test(state.page.url)) return { still_loading: probability(0), goal_satisfied: probability(0.95), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)) }
      return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('scroll_down', actionsOf(request)) }
    })
    deps.settle = async (_page, opts) => { settles.push(opts); return { changed: true } }
    deps.checkDone = async () => false
    const result = await new FastRun(opts({ maxSteps: 4 }), deps).start()
    expect(result.status).toBe('done')
    // One settle for the scroll itself, one for the completion re-observation.
    expect(settles).toEqual([{ node: -1 }, { node: -1 }])
    // Without the scroll settle this reads 'Scroll down (no change)'.
    expect(result.progress.completed).toEqual([{ label: 'Scroll down', outcome: 'worked', op: 'scroll', target: 'down' }])
  })

  it('records how long the settle took, apart from the act that contains it', async () => {
    // A 250-node AX tree costs seconds per read and the settle reads once
    // more than the act does; a trace with only `act` could not show which.
    const traces: Array<{ latencyMs?: { act?: number; settle?: number } }> = []
    let now = 0
    const list = page([el({ node: 1, role: 'button', label: 'Open Library' })], { text: 'Macintosh HD' })
    const { deps } = harness([list, CREATED], (request) => {
      const state = request.state as { page: { url: string } }
      if (/\/issues\/\d+$/.test(state.page.url)) return { still_loading: probability(0), goal_satisfied: probability(0.95), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)) }
      return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('click', actionsOf(request)), click_target: pick('1', clicksOf(request)) }
    })
    const click = deps.click
    deps.now = () => now
    deps.click = async (node) => { now += 100; await click(node) }
    deps.settle = async () => { now += 900; return { changed: true } }
    deps.trace = (entry) => { traces.push(entry) }
    const result = await new FastRun(opts(), deps).start()
    expect(result.status).toBe('done')
    expect(traces[0]?.latencyMs).toMatchObject({ act: 1000, settle: 900 })
  })

  it('offers a collapsed control as "Expand" and records it that way once clicked', async () => {
    // GitHub at 748 px: the search box is behind a "Toggle navigation" hamburger.
    const NARROW = page([el({ node: 1, role: 'button', label: 'Toggle navigation', expanded: 'false' })], { text: 'Home' })
    const OPENED = page([el({ node: 1, role: 'button', label: 'Toggle navigation', expanded: 'true' })], { text: 'Home with nav' })
    const seen: Array<{ criteria: string; completed: string[] }> = []
    const { deps } = harness([NARROW, OPENED], (request) => {
      const criteria = request.questions.click_target ? JSON.stringify((request.questions.click_target as { criteria: unknown }).criteria) : ''
      seen.push({ criteria, completed: (request.state as { completed_actions: string[] }).completed_actions })
      return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('click', actionsOf(request)), click_target: pick('1', clicksOf(request)) }
    })
    deps.checkDone = async () => false
    await new FastRun(opts({ maxSteps: 2 }), deps).start()
    expect(seen[0].criteria).toContain('[1] Expand Toggle navigation to reveal controls that are not on the page right now')
    expect(seen[1].completed).toEqual(['Expand Toggle navigation'])
    expect(seen[1].criteria).toContain('"[1] Toggle navigation"')
  })

  it('finishes on Jev\'s verdict only after a fresh observation agrees', async () => {
    const verdicts: number[] = []
    const { deps, acts } = harness([CREATED], (request) => {
      const p = verdicts.shift() ?? 0
      return { still_loading: probability(0), goal_satisfied: probability(p), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)) }
    })
    // Sure once, then not: the run keeps going instead of finishing on a glimpse.
    verdicts.push(0.95, 0.2, 0.95, 0.96)
    deps.checkDone = async () => false
    const run = new FastRun(opts({ maxSteps: 6 }), deps)
    const result = await run.start()
    expect(result).toMatchObject({ status: 'done', why: 'goal_satisfied 0.96', steps: 4 })
    // The doubtful middle read acted normally (a scroll); nothing was clicked on a glimpse.
    expect(acts).toEqual(['scroll'])
  })

  it('presses Enter in a filled field when Jev chooses submit:N, or when the caller answers it after a risky pause', async () => {
    let offered: string[] = []
    const chosen = harness([FILLED, CREATED], (request) => {
      offered = clicksOf(request)
      return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0.1), action: pick('click', actionsOf(request)), click_target: pick('submit:1', clicksOf(request)) }
    })
    const run = new FastRun(opts({ hasDoneWhen: true }), chosen.deps)
    const done = await run.start()
    expect(offered).toContain('submit:1')
    expect(chosen.acts).toEqual(['enter:10'])
    expect(done.status).toBe('done')
    expect(done.progress.completed).toEqual([{ label: 'Press Enter in [1] Add a title', outcome: 'worked', op: 'press', target: 'Add a title' }])

    const risky = harness([FILLED, CREATED], (request) => ({ still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0.9), action: pick('click', actionsOf(request)), click_target: pick('submit:1', clicksOf(request)) }))
    const run2 = new FastRun(opts({ hasDoneWhen: true }), risky.deps)
    const paused = await run2.start()
    expect(paused.question).toMatchObject({ reason: 'risky' })
    expect(paused.question!.options![0]).toMatchObject({ key: 'submit:1', label: 'press Enter in textbox Add a title' })
    expect((await run2.resume({ questionId: paused.question!.id, choice: 'submit:1' })).status).toBe('done')
    expect(risky.acts).toEqual(['enter:10'])
  })

  it('routes append and a named scroll through the optional deps, and asks neither of a browser page', async () => {
    // A desktop page flags scroll areas and text areas; the loop dispatches
    // those through `append` / `scrollArea` and records them as steps. A
    // browser page sets no flags, so its request carries no such heads and
    // the two deps are never needed.
    const DOC = page([
      el({ node: 1, role: 'scrollarea', label: 'List starting at AirDrop', clickable: false, scroll: { up: false, down: true } }),
      el({ node: 2, role: 'scrollarea', label: 'Text starting at First line', clickable: false, scroll: { up: true, down: true } }),
      el({ node: 3, role: 'textbox', label: 'First line', value: 'First line', editable: true, appendable: true }),
    ], { text: 'First line', canScroll: { up: true, down: true } })
    const APPENDED = page([...DOC.elements.slice(0, 2), { ...DOC.elements[2]!, value: 'First line\nSecond line' }], { text: 'First line\nSecond line', canScroll: { up: true, down: true } })
    const heads: string[][] = []
    const { deps, acts, next } = harness([DOC, DOC, APPENDED], (request) => {
      heads.push(Object.keys(request.questions))
      const actions = actionsOf(request)
      if (heads.length === 1) return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('scroll_down', actions), scroll_area: pick('2', Object.keys(request.questions.scroll_area!.criteria!)) }
      if (heads.length === 2) return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('append', actions), append_target: pick('3', Object.keys(request.questions.append_target!.criteria!)), field_for_Line: pick('3', typesOf(request)) }
      return { still_loading: probability(0), goal_satisfied: probability(0.95), next_step_risk: probability(0), action: pick('none_useful', actions) }
    })
    deps.checkDone = async () => false
    deps.scrollArea = async (node, delta) => { acts.push(`scrollArea:${node}:${delta}`); next() }
    deps.append = async (node, text) => { acts.push(`append:${node}:${text}`); next() }
    const run = new FastRun(opts({ goal: 'Add a second line', presets: [{ key: 'Line', value: '\nSecond line' }], maxSteps: 6 }), deps)
    const result = await run.start()
    expect(heads[0]).toEqual(expect.arrayContaining(['scroll_area', 'append_target']))
    expect(actionsOf({ questions: { action: { criteria: Object.fromEntries(['append'].map((k) => [k, ''])) } } } as unknown as DecisionRequest)).toEqual(['append'])
    expect(acts).toEqual(['scrollArea:2:560', 'append:3:\nSecond line'])
    expect(result.status).toBe('done')
    expect(result.progress.completed).toEqual([{ label: 'Scroll down in [2] Text starting at First line', outcome: 'didnt', op: 'scroll', target: 'down' }, { label: 'Append presets.Line → [3] First line', outcome: 'worked', op: 'type', target: 'First line' }])

    const browser = harness([HOME], (request) => {
      heads.push(Object.keys(request.questions))
      expect(actionsOf(request)).not.toContain('append')
      return { still_loading: probability(0), goal_satisfied: probability(0.95), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)) }
    })
    await new FastRun(opts(), browser.deps).start()
    expect(heads.at(-1)).not.toEqual(expect.arrayContaining(['scroll_area']))
    expect(heads.at(-1)).not.toEqual(expect.arrayContaining(['append_target']))
  })

  it('presses Escape and switches roots through the optional deps, and answers a risky Escape pause by pressing it', async () => {
    const SHEET = page([
      el({ node: 1, role: 'button', label: 'Save' }),
      el({ node: 2, role: 'window', label: 'Document', clickable: false, root: '@r1' }),
    ], { text: 'Save sheet', canEscape: true })
    const DOC = page([el({ node: 1, role: 'button', label: 'Show Fonts' })], { text: 'Document', canEscape: true })
    let step = 0
    const { deps, acts, next } = harness([SHEET, SHEET, DOC], (request) => {
      step++
      const actions = actionsOf(request)
      if (step === 1) return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0.9), action: pick('escape', actions) }
      if (step === 2) return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('switch', actions), switch_target: pick('2', Object.keys(request.questions.switch_target!.criteria!)) }
      return { still_loading: probability(0), goal_satisfied: probability(0.95), next_step_risk: probability(0), action: pick('none_useful', actions) }
    })
    deps.checkDone = async () => false
    deps.dismiss = async () => { acts.push('escape') }
    deps.switchRoot = async (rootId) => { acts.push(`switch:${rootId}`); next() }
    const run = new FastRun(opts({ goal: 'Back to the document', maxSteps: 6 }), deps)
    const paused = await run.start()
    expect(paused).toMatchObject({ status: 'paused', question: { reason: 'risky', options: [{ key: 'escape' }, { key: 'abort' }] } })
    expect(acts).toEqual([])
    const result = await run.resume({ questionId: paused.question!.id, choice: 'escape' })
    expect(acts).toEqual(['escape', 'switch:@r1'])
    expect(result.status).toBe('done')
    expect(result.progress.completed).toEqual([{ label: 'Press Escape', outcome: 'didnt', op: 'press', target: 'Escape' }, { label: 'Switch to [2] Document', outcome: 'worked', op: 'press', target: 'Switch to Document' }])

    // A right-click is its own step; the menu it opens is the next page.
    const LIST = page([el({ node: 1, role: 'button', label: 'Select Report.pdf', contextMenu: true })], { text: 'Documents' })
    const MENU = page([el({ node: 1, role: 'menuitem', label: 'Rename' })], { text: 'Rename' })
    let turn = 0
    const menu = harness([LIST, MENU], (request) => {
      turn++
      if (turn === 1) return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('context_menu', actionsOf(request)), context_menu_target: pick('1', Object.keys(request.questions.context_menu_target!.criteria!)) }
      return { still_loading: probability(0), goal_satisfied: probability(0.95), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)) }
    })
    menu.deps.checkDone = async () => false
    menu.deps.contextMenu = async (node) => { menu.acts.push(`context_menu:${node}`); menu.next() }
    const opened = await new FastRun(opts({ goal: 'Rename the report', maxSteps: 4 }), menu.deps).start()
    expect(menu.acts).toEqual(['context_menu:1'])
    expect(opened.progress.completed).toEqual([{ label: 'Right-click [1] Select Report.pdf', outcome: 'worked', op: 'click', target: 'Right-click Select Report.pdf' }])
    expect(opened.status).toBe('done')

    // A drag pauses as risky when Jev says so; the answer names the destination and the run drags.
    const LIST2 = page([
      el({ node: 1, role: 'row', label: 'Report.pdf', value: 'selected', selected: 'true', clickable: false, dragSource: true }),
      el({ node: 2, role: 'button', label: 'Open Projects', dropTarget: true }),
    ], { text: 'Documents' })
    const MOVED = page([el({ node: 2, role: 'button', label: 'Open Projects', dropTarget: true })], { text: 'Documents moved' })
    let round = 0
    const drag = harness([LIST2, LIST2, MOVED], (request) => {
      round++
      if (round === 1) return { still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0.8), action: pick('drag', actionsOf(request)), drag_target_for_Report_pdf: pick('2', Object.keys(request.questions.drag_target_for_Report_pdf!.criteria!)) }
      return { still_loading: probability(0), goal_satisfied: probability(0.95), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request)) }
    })
    drag.deps.checkDone = async () => false
    drag.deps.drag = async (node, target) => { drag.acts.push(`drag:${node}->${target}`); drag.next(); drag.next() }
    const dragRun = new FastRun(opts({ goal: 'Move the report into Projects', maxSteps: 4 }), drag.deps)
    const asked = await dragRun.start()
    expect(asked.question).toMatchObject({ reason: 'risky', options: [expect.objectContaining({ key: '2', label: 'drag Report.pdf onto button Open Projects' }), expect.objectContaining({ key: 'abort' })] })
    const moved = await dragRun.resume({ questionId: asked.question!.id, choice: '2' })
    expect(drag.acts).toEqual(['drag:1->2'])
    expect(moved.progress.completed).toEqual([{ label: 'Drag [1] Report.pdf onto [2] Open Projects', outcome: 'worked', op: 'press', target: 'Drag Report.pdf onto Open Projects' }])
    expect(moved.status).toBe('done')
    // A browser page offers neither.
    let offered: string[] = []
    const browser = harness([HOME], (request) => {
      offered = actionsOf(request)
      return { still_loading: probability(0), goal_satisfied: probability(0.95), next_step_risk: probability(0), action: pick('none_useful', offered) }
    })
    await new FastRun(opts(), browser.deps).start()
    expect(offered).not.toContain('escape')
    expect(offered).not.toContain('switch')
    expect(offered).not.toContain('context_menu')
    expect(offered).not.toContain('drag')
  })

  it('reports progress and a pause-time picture with every pause, and starts the progress afresh on resume', async () => {
    // Three runs that had already reached their goal were aborted because a
    // pause said nothing about what the run had done or how Jev read the page.
    const { deps, acts } = harness([HOME, FORM, FORM], (request) => {
      const goal = request.state && (request.state as { page: { text: string } }).page.text === 'New issue' ? 0.42 : 0.03
      return {
        still_loading: probability(0.08), goal_satisfied: probability(goal), next_step_risk: probability(0.9),
        action: pick('click', actionsOf(request)), click_target: pick(request.questions.click_target ? clicksOf(request)[0]! : NONE, clicksOf(request)),
      }
    })
    deps.checkDone = async () => false
    let captures = 0
    deps.capture = async () => { captures++; return { stateId: 'S9', image: { path: '/tmp/shot.png', width: 800, height: 600 }, coordinateSpace: { width: 800, height: 600 } } }
    const run = new FastRun(opts({ maxSteps: 4 }), deps)
    const first = await run.start()
    // Nothing done yet; a risky step is where a picture helps.
    expect(first.question?.reason).toBe('risky')
    expect(first.progress).toEqual({ completed: [], goal_satisfied: 0.03, still_loading: 0.08 })
    expect(first.snapshot).toMatchObject({ stateId: 'S9', image: { path: '/tmp/shot.png', width: 800, height: 600, relevance: 'useful' }, coordinateSpace: { width: 800, height: 600 } })
    expect(first.question?.context.why).toContain('action: click 0.90')
    expect(first.question?.context.why).toContain('next_step_risk 0.90')
    const second = await run.resume({ questionId: first.question!.id, choice: '1' })
    expect(second.progress.completed).toEqual([{ label: 'Click [1] Issues', outcome: 'worked', op: 'click', target: 'Issues' }])
    expect(second.progress.goal_satisfied).toBe(0.42)
    expect(captures).toBe(2)
    // A failed capture leaves the question standing without a picture.
    deps.capture = async () => { throw new Error('no screen recording') }
    const third = await run.resume({ questionId: second.question!.id, choice: second.question!.options![0]!.key })
    expect(third.status).toBe('paused')
    expect(third.snapshot?.image).toBeUndefined()
    expect(third.snapshot?.stateId).toBeUndefined()
    expect(acts).toEqual(['click:1', 'click:11'])
  })
  it('hands over at a capability pause: actions run through the platform act as a step, presets join the run, a platform without act takes presets only', async () => {
    const CANVAS = page([
      el({ node: 1, role: 'image', label: 'photo.jpg', clickable: false, picture: true, bounds: { x: 0, y: 0, width: 400, height: 300 } }),
      el({ node: 2, role: 'textbox', label: 'Caption', editable: true }),
    ], { text: 'Preview (picture-only: photo.jpg)' })
    const MARKED = page(CANVAS.elements, { text: 'Preview marked' })
    const CAPTIONED = page([CANVAS.elements[0]!, { ...CANVAS.elements[1]!, value: 'Rex' }], { text: 'Preview marked and captioned' })
    let asked = 0
    const { deps, acts, next } = harness([CANVAS, MARKED, CAPTIONED], (request) => {
      asked++
      const state = request.state as { presets?: Array<{ key: string }>; elements: Array<{ value?: string }> }
      const presets = state.presets ?? []
      // First: a point is needed. Once a caption preset exists, type it; then nothing more.
      if (asked === 1) return { still_loading: probability(0), goal_satisfied: probability(0.05), next_step_risk: probability(0.1), action: pick('needs_input', actionsOf(request)), hand_target: pick('1', Object.keys((request.questions.hand_target as { criteria: Record<string, unknown> }).criteria)), input_kind: pick('position', ['position', 'path', 'text', 'value', 'other']) }
      if (presets.some((p) => p.key === 'Caption') && !state.elements[1]?.value) return { still_loading: probability(0), goal_satisfied: probability(0.1), next_step_risk: probability(0), action: pick('type_text', actionsOf(request)), type_text_target: pick('2', typesOf(request)), field_for_Caption: pick('2', typesOf(request), 0.95) }
      return { still_loading: probability(0), goal_satisfied: probability(0.9), next_step_risk: probability(0), action: pick('none_useful', actionsOf(request), 0.95) }
    })
    deps.checkDone = async () => false
    deps.capture = async () => ({ image: { path: '/tmp/shot.png', width: 400, height: 300 } })
    const handed: unknown[][] = []
    deps.act = async (_page, actions) => { handed.push(actions); acts.push(`act:${actions.length}`); next() }
    const run = new FastRun(opts({ goal: 'Mark the dog and caption it' }), deps)
    const paused = await run.start()
    expect(paused.question).toMatchObject({ type: 'value', reason: 'capability', context: { hint: 'position', target: { index: '1', label: 'photo.jpg', bounds: [0, 0, 400, 300] } } })
    expect(paused.snapshot?.image?.relevance).toBe('required')
    expect(paused.question?.schema).toMatchObject({ properties: { actions: expect.any(Object), presets: expect.any(Object) } })
    // Actions and presets in one answer: the click runs now as an approved step, the caption is typed by a later step.
    const resumed = await run.resume({ questionId: paused.question!.id, value: { actions: [{ type: 'click', x: 120, y: 80 }], presets: [{ key: 'Caption', value: 'Rex' }] } })
    expect(handed).toEqual([[{ type: 'click', x: 120, y: 80 }]])
    expect(acts).toEqual(['act:1', 'type:2:Rex'])
    expect(resumed.status).toBe('done')
    expect(resumed.progress.completed).toEqual([
      { label: 'Handed 1 action (click) at [1] photo.jpg', outcome: 'worked', op: 'press', target: 'Handed 1 action (click)' },
      { label: 'Type presets.Caption → [2] Caption', outcome: 'worked', op: 'type', target: 'Caption' },
    ])
    expect(resumed.progress.note).toBe('1 preset(s) taken over: Caption')
    // The hand-over counted as a step of its own: ask, handed, type, and the two asks that confirm completion.
    expect(resumed.steps).toBe(5)

    // An answer with neither is refused; a platform without act says so in the schema and takes presets only.
    asked = 0
    const plain = harness([CANVAS], (request) => ({ still_loading: probability(0), goal_satisfied: probability(0), next_step_risk: probability(0), action: pick('needs_input', actionsOf(request)), hand_target: pick(NONE, Object.keys((request.questions.hand_target as { criteria: Record<string, unknown> }).criteria)), input_kind: pick('text', ['position', 'path', 'text', 'value', 'other']) }))
    plain.deps.checkDone = async () => false
    const second = new FastRun(opts(), plain.deps)
    const pausedPlain = await second.start()
    expect(pausedPlain.question?.schema).toMatchObject({ required: ['presets'] })
    expect((pausedPlain.question?.schema as { properties: Record<string, unknown> }).properties).not.toHaveProperty('actions')
    expect(pausedPlain.question?.context.why).toContain('(This platform takes presets only.)')
    expect((await second.resume({ questionId: pausedPlain.question!.id, value: {} })).why).toBe('A capability answer needs { actions } and/or { presets }')
    const third = new FastRun(opts(), plain.deps)
    const pausedAgain = await third.start()
    expect((await third.resume({ questionId: pausedAgain.question!.id, value: { actions: [{ type: 'click', x: 1, y: 1 }] } })).why).toBe('This platform cannot run handed-over actions; hand over presets instead.')
  })
})
