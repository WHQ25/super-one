/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AiEditorStage } from './AiEditorStage'
import { EMPTY_AI_DOCUMENT, selectionFromBox, type AiEditDocument } from './image-ai-editor-model'

const described = { ...selectionFromBox('a', 'sign', { x: 100, y: 100, width: 200, height: 100 }), note: 'make it glow' }
const doc: AiEditDocument = { ...EMPTY_AI_DOCUMENT, selections: [described] }

function renderStage(editingId: string | null) {
  const onDraft = vi.fn()
  const onCommit = vi.fn()
  render(
    <AiEditorStage
      src="" alt="" width={1000} height={800} document={doc} selectedId="a" editingId={editingId} tool="select" brushSize={10}
      inset={{ top: 0, bottom: 0, side: 0 }} onSelect={() => {}} onDraft={onDraft} onCommit={onCommit} onLayout={() => {}}
    />,
  )
  const box = document.querySelector<SVGElement>('[data-role="target"]')!
  // Image pixels equal client pixels.
  vi.spyOn(screen.getByTestId('ai-editor-canvas'), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 800))
  const drag = (dx: number) => {
    fireEvent.pointerDown(box, { button: 0, clientX: 150, clientY: 150, pointerId: 1 })
    fireEvent.pointerMove(box, { clientX: 150 + dx, clientY: 150, pointerId: 1 })
    fireEvent.pointerUp(box, { clientX: 150 + dx, clientY: 150, pointerId: 1 })
  }
  return { drag, onDraft, onCommit }
}

describe('dragging a target on the stage', () => {
  beforeEach(() => {
    Element.prototype.setPointerCapture = vi.fn()
    Element.prototype.hasPointerCapture = vi.fn(() => false)
    // The stage fits the picture at 1:1, so a CSS pixel is an image pixel.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800)
  })
  afterEach(() => vi.restoreAllMocks())

  it('keeps the task for a click that barely moves', () => {
    const { drag, onDraft, onCommit } = renderStage('a')
    drag(1)
    expect(onDraft).not.toHaveBeenCalled()
    expect(onCommit).toHaveBeenCalledWith(null)
  })

  it('turns a real drag into a move, dropping the description', () => {
    const { drag, onCommit } = renderStage('a')
    drag(60)
    const [moved] = (onCommit.mock.calls[0]![0] as AiEditDocument).selections
    expect(moved).toMatchObject({ action: 'transform', note: '', target: { x: 160, y: 100 } })
  })

  it('does not move a target whose menu is closed', () => {
    const { drag, onDraft } = renderStage(null)
    drag(60)
    expect(onDraft).not.toHaveBeenCalled()
  })
})
