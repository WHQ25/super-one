/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { AiSelectionPanel } from './AiSelectionPanel'
import { moveTarget, selectionFromBox, selectionTransform, setSelectionAction, type AiSelection } from './image-ai-editor-model'

const layout = { scale: 1, left: 0, top: 0, width: 800, height: 600 }
const stage = { width: 1000, height: 800, top: 56, bottom: 150 }
/** What the panel last reported, recorded from its callbacks. */
const seen: { selection: AiSelection | null; discarded: boolean } = { selection: null, discarded: false }

function Harness({ initial, onDone }: { initial: AiSelection; onDone?: () => void }) {
  const [selection, setSelection] = useState(initial)
  const record = (next: AiSelection) => {
    seen.selection = next
    setSelection(next)
  }
  return (
    <AiSelectionPanel
      selection={selection} index={0} layout={layout} stage={stage}
      onEdit={record} onChange={record} onRemove={() => { seen.discarded = true }} autoFocusName onDone={onDone}
    />
  )
}

const base = () => selectionFromBox('a', '', { x: 100, y: 100, width: 200, height: 100 })

describe('selected target panel', () => {
  it('asks for a name first and describes the target by default, with Done in the note field', () => {
    const onDone = vi.fn()
    render(<Harness initial={base()} onDone={onDone} />)
    expect(screen.getByTestId('ai-selection-name')).toHaveFocus()
    fireEvent.change(screen.getByTestId('ai-selection-name'), { target: { value: 'neon sign' } })
    fireEvent.change(screen.getByTestId('ai-selection-note'), { target: { value: 'make it glow' } })
    expect(seen.selection).toMatchObject({ name: 'neon sign', note: 'make it glow', action: 'describe' })
    fireEvent.keyDown(screen.getByTestId('ai-selection-note'), { key: 'Enter', isComposing: true })
    expect(onDone).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByTestId('ai-selection-note'), { key: 'Enter' })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('swaps the note for the colour picker, which sets an exact colour and holds Done', () => {
    const onDone = vi.fn()
    render(<Harness initial={{ ...base(), note: 'make it glow' }} onDone={onDone} />)
    fireEvent.click(screen.getByTestId('ai-selection-color'))
    expect(seen.selection).toMatchObject({ action: 'color', note: '' })
    expect(screen.queryByTestId('ai-selection-note')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '#3b82f6' }))
    expect(seen.selection?.color).toBe('#3b82f6')
    fireEvent.change(screen.getByTestId('ai-selection-hex'), { target: { value: '00CCFF' } })
    expect(seen.selection?.color).toBe('#00ccff')
    fireEvent.change(screen.getByTestId('ai-selection-hex'), { target: { value: '#12' } })
    expect(seen.selection?.color).toBe('#00ccff')
    fireEvent.click(screen.getByTestId('ai-selection-confirm'))
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('puts Done in the name field for an extraction and finishes a removal at once', () => {
    const onDone = vi.fn()
    render(<Harness initial={base()} onDone={onDone} />)
    fireEvent.click(screen.getByTestId('ai-selection-extract'))
    expect(seen.selection?.action).toBe('extract')
    expect(screen.queryByTestId('ai-selection-note')).not.toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId('ai-selection-name'), { key: 'Enter' })
    expect(onDone).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('ai-selection-delete'))
    expect(seen.selection?.action).toBe('delete')
    expect(onDone).toHaveBeenCalledTimes(2)
  })

  it('shows a moved target\'s readout, whose reset turns it back into a description, and discards on request', () => {
    render(<Harness initial={moveTarget(setSelectionAction(base(), 'transform'), 40, 20)} />)
    expect(screen.getByTestId('ai-selection-transform')).toHaveTextContent('Moved')
    expect(screen.queryByTestId('ai-selection-note')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reset Position and Size' }))
    expect(seen.selection?.action).toBe('describe')
    expect(selectionTransform(seen.selection!)).toBeNull()
    expect(screen.getByTestId('ai-selection-note')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('ai-selection-discard'))
    expect(seen.discarded).toBe(true)
  })

  it('offers only Done and × right after the box was adjusted', () => {
    const onDone = vi.fn()
    const onCancelAdjust = vi.fn()
    render(
      <AiSelectionPanel
        selection={base()} index={0} layout={layout} stage={stage} adjusted onDone={onDone} onCancelAdjust={onCancelAdjust}
        onEdit={() => {}} onChange={() => {}} onRemove={() => {}} autoFocusName={false}
      />,
    )
    expect(screen.queryByTestId('ai-selection-panel')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('ai-selection-done'))
    fireEvent.click(screen.getByTestId('ai-selection-cancel-adjust'))
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onCancelAdjust).toHaveBeenCalledTimes(1)
  })

  it('shows a picked target as its summary, which opens the menu or discards the target', () => {
    const onOpenMenu = vi.fn()
    const onRemove = vi.fn()
    render(
      <AiSelectionPanel
        selection={moveTarget(base(), 40, 0)} index={0} layout={layout} stage={stage} summary={{ kind: 'move', label: 'Move sign' }}
        onOpenMenu={onOpenMenu} onEdit={() => {}} onChange={() => {}} onRemove={onRemove} autoFocusName={false}
      />,
    )
    expect(screen.queryByTestId('ai-selection-panel')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Move sign' }))
    fireEvent.click(screen.getByTestId('ai-selection-summary-discard'))
    expect(onOpenMenu).toHaveBeenCalledTimes(1)
    expect(onRemove).toHaveBeenCalledTimes(1)
  })
})
