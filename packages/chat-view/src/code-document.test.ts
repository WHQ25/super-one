// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { captureFileSelection } from '@superone/ui/lib/selection/file-selection'
import { CodeDocumentContent, type CodeDocument } from './CodeDocumentView'
import type { TranscriptComments } from './TranscriptCommentLayer'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView = () => {}

const DOC: CodeDocument = { path: '/repo/src/a.ts', text: 'const a = 1\nconst b = 2\nconst c = 3\n', line: 2 }
const roots: Root[] = []

function render(doc: CodeDocument, comments?: TranscriptComments): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(createElement(CodeDocumentContent, { document: doc, scheme: 'dark', comments })))
  return host
}

/** The code text of a row, past its line-number gutter. */
function code(host: HTMLElement, line: number): Node {
  return host.querySelector(`[data-line="${line}"]`)!.lastElementChild!
}

afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.innerHTML = '' })

describe('code document', () => {
  it('lists one row per line, the final newline adding none, and marks the cited one', () => {
    const host = render(DOC)
    expect(host.querySelectorAll('[data-line]')).toHaveLength(3)
    expect(host.querySelector('[data-cited]')?.getAttribute('data-line')).toBe('2')
  })

  it('highlights file names fence tags do not cover, and leaves unknown ones plain', () => {
    const colors = (path: string, text: string) => new Set([...render({ path, text }).querySelectorAll<HTMLElement>('[data-line] > span:last-child span[style]')].map((span) => span.style.color)).size
    expect(colors('/repo/include/a.h', 'int main(void) { return 0; }')).toBeGreaterThan(1)
    expect(colors('/repo/Gemfile', "gem 'rails', '~> 8.0'")).toBeGreaterThan(1)
    expect(colors('C:\\repo\\Dockerfile', 'FROM node:22\nRUN npm ci')).toBeGreaterThan(1)
    expect(colors('/repo/LICENSE', 'MIT License')).toBe(0)
  })

  it('quotes a selection with the file and its lines, not the gutter numbers', () => {
    const host = render(DOC)
    const range = document.createRange()
    range.setStart(code(host, 2), 0)
    range.setEnd(code(host, 3), code(host, 3).childNodes.length)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const captured = captureFileSelection(DOC.path, selection, DOC.text)
    expect(captured?.copyText).toBe('const b = 2\nconst c = 3')
    expect(captured?.quoteText).toBe('/repo/src/a.ts:L2-L3:C0-C11\nconst b = 2\nconst c = 3')
  })

  it('selects code lines when tapping or shift-clicking line numbers in the gutter', () => {
    const host = render(DOC)
    const gutter2 = host.querySelector('[data-gutter-line="2"]') as HTMLElement
    const gutter3 = host.querySelector('[data-gutter-line="3"]') as HTMLElement
    act(() => { gutter2.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })) })
    const sel = document.getSelection()!
    expect(captureFileSelection(DOC.path, sel, DOC.text)?.copyText).toBe('const b = 2')

    act(() => { gutter3.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, shiftKey: true })) })
    expect(captureFileSelection(DOC.path, sel, DOC.text)?.copyText).toBe('const b = 2\nconst c = 3')
  })

  it('renders highlight strokes and pins for saved code comments matching the file', () => {
    const originalGetClientRects = Range.prototype.getClientRects
    const getClientRects = vi.fn(() => [{ left: 20, top: 19, right: 90, bottom: 38, width: 70, height: 19 } as DOMRect] as unknown as DOMRectList)
    Range.prototype.getClientRects = getClientRects
    try {
      const comments: TranscriptComments = {
        comments: [
          {
            id: 'c1',
            messageId: null,
            anchorText: '',
            surface: 'code',
            quote: '/repo/src/a.ts:L2:C0-C11\nconst b = 2',
          },
          {
            id: 'c2',
            messageId: null,
            anchorText: '',
            surface: 'code',
            quote: '/repo/src/other.ts:L1:C0-C5\nother',
          },
        ],
        draft: null,
      }
      const host = render(DOC, comments)
      expect(getClientRects).toHaveBeenCalled()
      const layer = host.querySelector('[data-testid="code-document-comment-layer"]')
      expect(layer).not.toBeNull()
      expect(layer!.querySelectorAll('button')).toHaveLength(1)
    } finally {
      Range.prototype.getClientRects = originalGetClientRects
      vi.restoreAllMocks()
    }
  })
})
