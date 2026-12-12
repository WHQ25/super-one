// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { captureTranscriptSelection, useSelectionActions, type SelectionAction } from './selection-actions'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const requestNative = vi.hoisted(() => vi.fn())
vi.mock('./bridge', () => ({ requestNative }))

function transcript(): HTMLElement {
  const root = document.createElement('main')
  root.innerHTML = `
    <article data-message-id="a1"><div class="chat-md"><p id="reply">Use <strong>retry</strong> once.</p></div></article>
    <p id="outside">not the transcript</p>`
  document.body.append(root)
  return root
}

function select(node: Node, start: number, end: Node = node, endOffset = end.textContent!.length): Selection {
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(end, endOffset)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

afterEach(() => { document.body.innerHTML = ''; requestNative.mockClear() })

describe('transcript selection', () => {
  it('quotes a reply as Markdown and anchors it to its row', () => {
    const root = transcript()
    const reply = document.getElementById('reply')!
    const captured = captureTranscriptSelection(select(reply.firstChild!, 0, reply.lastChild!), root)
    expect(captured).toEqual({ copyText: 'Use **retry** once.', quoteText: 'Use **retry** once.', anchor: { messageId: 'a1', anchorText: 'Use retry once.' } })
  })

  it('ignores a selection outside the transcript or a collapsed one', () => {
    const root = transcript()
    const outside = document.createElement('p')
    outside.textContent = 'elsewhere'
    document.body.append(outside)
    expect(captureTranscriptSelection(select(outside.firstChild!, 0), root)).toBeNull()
    expect(captureTranscriptSelection(select(outside.firstChild!, 2, outside.firstChild!, 2), root)).toBeNull()
  })

  it('runs a menu item on the selection it remembered after the shell collapsed it', () => {
    const root = transcript()
    let run: (action: SelectionAction) => void = () => {}
    function Probe() {
      run = useSelectionActions((selection) => captureTranscriptSelection(selection, root))
      return null
    }
    const host = document.createElement('div')
    document.body.append(host)
    act(() => { createRoot(host).render(createElement(Probe)) })
    const reply = document.getElementById('reply')!
    select(reply.firstChild!, 0, reply.lastChild!)
    act(() => { document.dispatchEvent(new Event('selectionchange')) })
    document.getSelection()!.removeAllRanges()
    act(() => { run('addComment') })
    expect(requestNative).toHaveBeenCalledWith('startComment', { quote: 'Use **retry** once.', anchor: { messageId: 'a1', anchorText: 'Use retry once.' } })
    // Used once: a second tap with nothing selected does nothing.
    act(() => { run('copy') })
    expect(requestNative).toHaveBeenCalledTimes(1)
  })
})
