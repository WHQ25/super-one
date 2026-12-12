// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { captureFileSelection } from '@superone/ui/lib/selection/file-selection'
import { CodeDocumentContent, type CodeDocument } from './CodeDocumentView'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView = () => {}

const DOC: CodeDocument = { path: '/repo/src/a.ts', text: 'const a = 1\nconst b = 2\nconst c = 3\n', line: 2 }
const roots: Root[] = []

function render(doc: CodeDocument): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(createElement(CodeDocumentContent, { document: doc, scheme: 'dark' })))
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
})
