/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolvePagePoint, runPageScriptOp, snapshotPage, untilActionable, type PageScriptExecutor } from './browser-automation-ops'
import { clickScript, resolvePointScript, typeScript } from './browser-automation-scripts'

// jsdom has no layout: give rendered elements a box, and hidden ones none.
const BOX = { x: 10, y: 10, left: 10, top: 10, width: 100, height: 20, right: 110, bottom: 30 }
const originalRect = Element.prototype.getBoundingClientRect
const originalFromPoint = document.elementFromPoint
let fromPoint: (() => Element | null) | null = null

function hidden(el: Element | null): boolean {
  for (let n = el; n; n = n.parentElement) {
    if (n.hasAttribute('hidden') || (n as HTMLElement).style?.display === 'none') return true
  }
  return false
}

const exec: PageScriptExecutor = async (script) => (0, eval)(script)

// Vitest's jsdom global is not a jsdom Window, so events cannot name it as their `view`.
const NativeMouseEvent = globalThis.MouseEvent
class ViewlessMouseEvent extends NativeMouseEvent {
  constructor(type: string, init: MouseEventInit = {}) {
    const { view: _view, ...rest } = init
    super(type, rest)
  }
}

type Row = { ref: string; role: string; name: string; state: string; selector: string | null; change?: string }

async function elements(extra: Record<string, unknown> = {}): Promise<{ elements: Row[]; removed?: string[]; unchanged?: number; diff?: string }> {
  return (await snapshotPage(exec, { include: ['elements'], ...extra })) as never
}

beforeEach(() => {
  ;(globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c) }
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const box = hidden(this) ? { ...BOX, width: 0, height: 0, right: 10, bottom: 10 } : BOX
    return { ...box, toJSON: () => box } as DOMRect
  }
  document.elementFromPoint = () => (fromPoint ? fromPoint() : null)
  globalThis.MouseEvent = ViewlessMouseEvent
  Object.defineProperty(window, '__soneRefs', { value: undefined, configurable: true, writable: true })
  document.body.innerHTML = ''
  fromPoint = null
})

afterEach(() => {
  Element.prototype.getBoundingClientRect = originalRect
  document.elementFromPoint = originalFromPoint
  globalThis.MouseEvent = NativeMouseEvent
})

describe('snapshot rows', () => {
  it('names controls by their labels and reports state the name does not show', async () => {
    document.body.innerHTML = `
      <label>Email <input id="email" value="a@b.c" required></label>
      <span id="lbl">Remember me</span><input type="checkbox" aria-labelledby="lbl" checked>
      <button disabled data-testid="save">Save</button>
      <nav aria-label="Main"><a href="/x">Docs</a></nav>`
    const rows = (await elements()).elements
    const byName = (name: string) => rows.find((r) => r.name === name)
    expect(byName('Email')).toMatchObject({ role: 'textbox', selector: '#email', state: 'required value="a@b.c"' })
    expect(byName('Remember me')).toMatchObject({ role: 'checkbox', state: 'checked', selector: null })
    expect(byName('Save')).toMatchObject({ role: 'button', state: 'disabled', selector: 'button[data-testid="save"]' })
    expect(byName('Docs')).toMatchObject({ role: 'link' })
    for (const row of rows) expect(row.ref).toMatch(/^@e\d+$/)
  })

  it('keeps an element\'s ref across snapshots and re-renders of its neighbours', async () => {
    document.body.innerHTML = '<div id="list"><button>One</button></div>'
    const first = (await elements()).elements[0]!.ref
    document.getElementById('list')!.insertAdjacentHTML('afterbegin', '<button>Zero</button>')
    const again = (await elements()).elements.find((r) => r.name === 'One')!
    expect(again.ref).toBe(first)
  })

  it('lists controls inside an open shadow root and acts on them by ref', async () => {
    const host = document.createElement('x-card')
    document.body.append(host)
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<button>Inside</button>'
    let clicked = 0
    root.querySelector('button')!.addEventListener('click', () => clicked++)
    const row = (await elements()).elements.find((r) => r.name === 'Inside')!
    expect(row).toBeDefined()
    expect(await runPageScriptOp(exec, 'click', { selector: row.ref })).toMatchObject({ ok: true, ref: row.ref })
    expect(clicked).toBe(1)
  })
})

describe('snapshot diff', () => {
  it('returns only added and changed rows, plus refs that left', async () => {
    document.body.innerHTML = '<button id="a">A</button><button id="b">B</button><button id="c">C</button>'
    const before = (await elements()).elements
    const ref = (name: string) => before.find((r) => r.name === name)!.ref
    document.getElementById('b')!.setAttribute('disabled', '')
    document.getElementById('c')!.remove()
    document.body.insertAdjacentHTML('beforeend', '<button id="d">D</button>')
    const diff = await elements({ diff: true })
    expect(diff.elements.map((r) => [r.change, r.name])).toEqual(expect.arrayContaining([['changed', 'B'], ['added', 'D']]))
    expect(diff.elements).toHaveLength(2)
    expect(diff.removed).toEqual([ref('C')])
    expect(diff.unchanged).toBe(1)
  })

  it('falls back to a full list when the page has no earlier snapshot', async () => {
    document.body.innerHTML = '<button>A</button>'
    const res = await elements({ diff: true })
    expect(res.elements).toHaveLength(1)
    expect(res.diff).toMatch(/^full/)
  })
})

describe('refs as selectors', () => {
  it('reports a stale ref without waiting for it', async () => {
    document.body.innerHTML = '<button>Gone</button>'
    const ref = (await elements()).elements[0]!.ref
    document.body.innerHTML = ''
    const started = Date.now()
    const res = await runPageScriptOp(exec, 'click', { selector: ref }) as { ok: boolean; error: string }
    expect(res.ok).toBe(false)
    expect(res.error).toContain('stale')
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('types into a field named by ref', async () => {
    document.body.innerHTML = '<label>Query <input></label>'
    const ref = (await elements()).elements[0]!.ref
    await runPageScriptOp(exec, 'type', { selector: ref, text: 'hello' })
    expect(document.querySelector('input')!.value).toBe('hello')
  })
})

describe('actionability', () => {
  it('waits for a target that renders later', async () => {
    setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<button id="late">Late</button>'), 80)
    expect(await runPageScriptOp(exec, 'click', { selector: '#late' })).toMatchObject({ ok: true, name: 'Late' })
  })

  it('waits for a disabled button to become enabled before clicking it', async () => {
    document.body.innerHTML = '<button id="go" disabled>Go</button>'
    let clicked = 0
    document.getElementById('go')!.addEventListener('click', () => clicked++)
    setTimeout(() => document.getElementById('go')!.removeAttribute('disabled'), 80)
    expect(await runPageScriptOp(exec, 'click', { selector: '#go' })).toMatchObject({ ok: true })
    expect(clicked).toBe(1)
  })

  it('gives up with the reason once the wait runs out', async () => {
    document.body.innerHTML = '<button id="go" disabled>Go</button>'
    const res = await untilActionable(exec, clickScript({ selector: '#go' }), 150) as { ok: boolean; error: string }
    expect(res).toEqual({ ok: false, error: 'button#go is disabled (waited 150ms)' })
  })

  it('does not type into a hidden field', async () => {
    document.body.innerHTML = '<input id="trap" style="display:none">'
    const res = await untilActionable(exec, typeScript({ selector: '#trap', text: 'x' }), 100) as { error: string }
    expect(res.error).toContain('not visible')
    expect((document.getElementById('trap') as HTMLInputElement).value).toBe('')
  })

  it('resolves a pointer target only once no overlay covers it', async () => {
    document.body.innerHTML = '<button id="buy">Buy</button><div class="backdrop"></div>'
    const button = document.getElementById('buy')!
    const backdrop = document.querySelector('.backdrop')!
    fromPoint = () => backdrop
    setTimeout(() => { fromPoint = () => button }, 80)
    const point = await resolvePagePoint(exec, { selector: '#buy', actionKind: 'click' })
    expect(point).toMatchObject({ ok: true, x: 60, y: 20, name: 'Buy' })
  })

  it('names the element covering the target when it never clears', async () => {
    document.body.innerHTML = '<button id="buy">Buy</button><div class="modal backdrop"></div>'
    fromPoint = () => document.querySelector('.modal')
    const res = await untilActionable(exec, resolvePointScript({ selector: '#buy' }), 100) as { error: string }
    expect(res.error).toBe('button#buy is covered by div.modal.backdrop (waited 100ms)')
  })
})
