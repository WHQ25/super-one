/** @vitest-environment jsdom */

import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TodoListPanel, type TodoListPanelItem } from './TodoListPanel'

function items(activeText: string): TodoListPanelItem[] {
  return [
    { id: '1', text: 'done', status: 'completed' },
    { id: '2', text: activeText, status: 'in_progress' },
    { id: '3', text: 'later', status: 'pending' },
  ]
}

function rect(top: number, height: number): DOMRect {
  return {
    x: 0, y: top, top, left: 0, right: 0, bottom: top + height, width: 0, height,
    toJSON() { return {} },
  } as DOMRect
}

describe('TodoListPanel auto-scroll to active task', () => {
  let scrollIntoView: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('overflow-y-auto') ? rect(0, 100) : rect(240, 20)
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('overflow-y-auto') ? 100 : 20
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function list(container: HTMLElement): HTMLElement {
    const node = container.querySelector('.overflow-y-auto')
    if (!(node instanceof HTMLElement)) throw new Error('todo list scroller missing')
    return node
  }

  it('scrolls the list to the in_progress task without moving the chat', () => {
    const { container } = render(<TodoListPanel items={items('building')} expanded />)
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(list(container).scrollTop).toBe(200)
  })

  it('does not scroll again when only the active task text streams in', () => {
    const { container, rerender } = render(<TodoListPanel items={items('build')} expanded />)
    const scroller = list(container)
    scroller.scrollTop = 3

    rerender(<TodoListPanel items={items('building the')} expanded />)
    rerender(<TodoListPanel items={items('building the thing')} expanded />)

    expect(scroller.scrollTop).toBe(3)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('does not scroll on a new array reference with identical status structure', () => {
    const { container, rerender } = render(<TodoListPanel items={items('x')} expanded />)
    const scroller = list(container)
    scroller.scrollTop = 3

    rerender(<TodoListPanel items={items('x')} expanded />)

    expect(scroller.scrollTop).toBe(3)
  })

  it('scrolls again when the active task advances to the next item', () => {
    const { container, rerender } = render(<TodoListPanel items={items('a')} expanded />)
    const scroller = list(container)
    scroller.scrollTop = 0

    rerender(
      <TodoListPanel
        items={[
          { id: '1', text: 'done', status: 'completed' },
          { id: '2', text: 'a', status: 'completed' },
          { id: '3', text: 'later', status: 'in_progress' },
        ]}
        expanded
      />,
    )

    expect(scroller.scrollTop).toBe(200)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })
})

describe('TodoListPanel failed and skipped states', () => {
  it('counts failed and skipped items as finished and renders distinct styles', () => {
    const { container, getByText } = render(
      <TodoListPanel
        items={[
          { id: '1', text: 'done step', status: 'completed' },
          { id: '2', text: 'failed step', status: 'failed' },
          { id: '3', text: 'skipped step', status: 'skipped' },
          { id: '4', text: 'pending step', status: 'pending' },
        ]}
        expanded
      />,
    )

    expect(getByText('Todos (3/4)')).toBeTruthy()
    expect(container.querySelector('.text-destructive')).toBeTruthy()
    expect(getByText('failed step').className).toContain('text-destructive')
    expect(getByText('skipped step').className).toContain('line-through')
  })
})
