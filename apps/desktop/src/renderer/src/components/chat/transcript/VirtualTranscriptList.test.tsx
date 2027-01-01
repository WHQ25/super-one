/** @vitest-environment jsdom */

import { act, render } from '@testing-library/react'
import { createRef, useRef, type RefObject } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { VirtualTranscriptBlock } from './VirtualTranscriptBlock'
import { VirtualTranscriptList, type VirtualTranscriptHandle } from './VirtualTranscriptList'

afterEach(() => vi.restoreAllMocks())

function Host({ count, settled = false, api }: { count: number; settled?: boolean; api?: RefObject<VirtualTranscriptHandle | null> }) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const ownApi = useRef<VirtualTranscriptHandle>(null)
  const apiRef = api ?? ownApi
  const items = Array.from({ length: count }, (_, index) => ({
    id: `m${index}`,
    content: settled
      ? <VirtualTranscriptBlock cacheKey="reply"><p>settled reply</p></VirtualTranscriptBlock>
      : <span data-message-id={`m${index}`}>row {index}</span>,
  }))
  return (
    <div ref={viewportRef}>
      <VirtualTranscriptList items={items} viewportRef={viewportRef} apiRef={apiRef} />
    </div>
  )
}

describe('VirtualTranscriptList scroll anchoring', () => {
  it('turns overflow anchoring off for a short list', () => {
    const { container } = render(<Host count={1} />)
    const viewport = container.firstElementChild as HTMLElement
    const list = container.querySelector('[data-virtual-transcript]') as HTMLElement
    expect(viewport.style.getPropertyValue('overflow-anchor')).toBe('none')
    expect(list.style.getPropertyValue('overflow-anchor')).toBe('none')
  })

  it('shows a block remounted beside the viewport in the same commit', () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 100))
    const { rerender, queryByText } = render(<Host count={1} />)
    // The observer reports a frame later; until then the placeholder would paint empty.
    rerender(<Host count={1} settled />)
    expect(queryByText('settled reply')).not.toBeNull()
  })

  it('keeps the tail row mounted while scrolled to the top of a virtualized list', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 400))
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(640)
    const { container, rerender } = render(<Host count={20} />)
    rerender(<Host count={20} />)
    const viewport = container.firstElementChild as HTMLElement
    act(() => {
      viewport.scrollTop = 0
      viewport.dispatchEvent(new Event('scroll'))
    })
    expect(container.querySelector('[data-virtual-message="m0"]')).not.toBeNull()
    expect(container.querySelector('[data-virtual-message="m12"]')).toBeNull()
    expect(container.querySelector('[data-virtual-message="m19"]')).not.toBeNull()
  })

  it('highlights the row matching highlightedId or sourceId and supports centered jumpTo', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView

    function JumpHost({ highlightedId, highlightPhase }: { highlightedId?: string | null; highlightPhase?: 'a' | 'b' }) {
      const viewportRef = useRef<HTMLDivElement>(null)
      const apiRef = useRef<VirtualTranscriptHandle>(null)
      const items = [
        { id: 'm0', content: <div data-message-id="m0">first</div> },
        { id: 'm1#seg0', sourceId: 'm1', content: <div data-message-id="m1#seg0">second</div> },
      ]
      return (
        <div>
          <button type="button" onClick={() => apiRef.current?.jumpTo('m1', { align: 'center' })}>jump</button>
          <div ref={viewportRef}>
            <VirtualTranscriptList
              items={items}
              viewportRef={viewportRef}
              apiRef={apiRef}
              highlightedId={highlightedId}
              highlightPhase={highlightPhase}
            />
          </div>
        </div>
      )
    }

    const { container, getByText } = render(<JumpHost highlightedId="m1" highlightPhase="a" />)
    const highlighted = container.querySelector('[data-virtual-message="m1#seg0"] [data-message-highlighted="a"]')
    expect(highlighted).not.toBeNull()
    expect(container.querySelector('[data-virtual-message="m0"] [data-message-highlighted]')).toBeNull()

    act(() => { getByText('jump').click() })
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
  })

  it('finds a turn top without searching the rows that do not draw it', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 640, 400))
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(640)
    const api = createRef<VirtualTranscriptHandle>()
    const { container, rerender } = render(<Host count={20} api={api} />)
    rerender(<Host count={20} api={api} />)
    const viewport = container.firstElementChild as HTMLElement
    act(() => {
      viewport.scrollTop = 0
      viewport.dispatchEvent(new Event('scroll'))
    })
    const list = container.querySelector('[data-virtual-transcript]') as HTMLElement
    const search = vi.spyOn(list, 'querySelector')
    // A mounted row answers from its element, an unmounted one from the measured layout.
    expect(api.current!.topOf('m0')).toBe(40)
    expect(container.querySelector('[data-virtual-message="m12"]')).toBeNull()
    expect(api.current!.topOf('m12')).toBeGreaterThan(40)
    expect(api.current!.topOf('missing')).toBeNull()
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('finds a turn top in a short list', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 640, 400))
    const api = createRef<VirtualTranscriptHandle>()
    render(<Host count={3} api={api} />)
    expect(api.current!.topOf('m2')).toBe(40)
    expect(api.current!.topOf('missing')).toBeNull()
  })

  it('measures section height from a given item in short and virtualized lists', () => {
    const shortApi = createRef<VirtualTranscriptHandle>()
    const { container: shortContainer, unmount } = render(<Host count={3} api={shortApi} />)
    const shortList = shortContainer.querySelector('[data-virtual-transcript]') as HTMLElement
    const dividerChild = shortList.children[1] as HTMLElement
    vi.spyOn(shortList, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 10, 640, 300))
    vi.spyOn(dividerChild, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 120, 640, 50))
    expect(shortApi.current!.sectionHeightFrom?.('m1')).toEqual({ fromTop: 190, itemHeight: 50 })
    expect(shortApi.current!.sectionHeightFrom?.('missing')).toBeNull()
    unmount()

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 640, 400))
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(640)
    const virtualApi = createRef<VirtualTranscriptHandle>()
    const { rerender } = render(<Host count={20} api={virtualApi} />)
    rerender(<Host count={20} api={virtualApi} />)
    const section = virtualApi.current!.sectionHeightFrom?.('m18')
    expect(section).toEqual({ fromTop: 800, itemHeight: 400 })
    expect(virtualApi.current!.sectionHeightFrom?.('missing')).toBeNull()
  })
})
