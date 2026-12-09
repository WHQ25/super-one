/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { AiSelectionPanel } from './AiSelectionPanel'
import { moveTarget, selectionFromBox, selectionTransform, type AiSelection } from './image-ai-editor-model'

const layout = { scale: 1, left: 0, top: 0, width: 800, height: 600 }
const stage = { width: 1000, height: 800, top: 56, bottom: 150 }
/** What the panel last reported, recorded from its callbacks. */
const seen: { selection: AiSelection | null; discarded: boolean } = { selection: null, discarded: false }

function Harness({ initial }: { initial: AiSelection }) {
  const [selection, setSelection] = useState(initial)
  const record = (next: AiSelection) => {
    seen.selection = next
    setSelection(next)
  }
  return (
    <AiSelectionPanel
      selection={selection} index={0} layout={layout} stage={stage}
      onEdit={record} onChange={record} onRemove={() => { seen.discarded = true }} autoFocusName
    />
  )
}

const base = () => selectionFromBox('a', '', { x: 100, y: 100, width: 200, height: 100 })

describe('selected target panel', () => {
  it('asks for a name first and records the name and the note', () => {
    render(<Harness initial={base()} />)
    expect(screen.getByTestId('ai-selection-name')).toHaveFocus()
    fireEvent.change(screen.getByTestId('ai-selection-name'), { target: { value: 'neon sign' } })
    fireEvent.change(screen.getByTestId('ai-selection-note'), { target: { value: 'make it glow' } })
    expect(seen.selection).toMatchObject({ name: 'neon sign', note: 'make it glow', action: 'edit' })
  })

  it('sets an exact colour from a swatch or a typed value, and clears it', () => {
    render(<Harness initial={base()} />)
    fireEvent.click(screen.getByTestId('ai-selection-color'))
    fireEvent.click(screen.getByRole('button', { name: '#3b82f6' }))
    expect(seen.selection?.color).toBe('#3b82f6')
    fireEvent.change(screen.getByTestId('ai-selection-hex'), { target: { value: '00CCFF' } })
    expect(seen.selection?.color).toBe('#00ccff')
    fireEvent.change(screen.getByTestId('ai-selection-hex'), { target: { value: '#12' } })
    expect(seen.selection?.color).toBe('#00ccff')
    fireEvent.click(screen.getByRole('button', { name: 'Clear Color' }))
    expect(seen.selection?.color).toBeUndefined()
  })

  it('drops the move and the colour when the target is removed or extracted, and toggles back', () => {
    render(<Harness initial={{ ...moveTarget(base(), 40, 0), color: '#ef4444' }} />)
    expect(screen.getByTestId('ai-selection-transform')).toHaveTextContent('Moved')
    fireEvent.click(screen.getByTestId('ai-selection-delete'))
    expect(seen.selection).toMatchObject({ action: 'delete', color: undefined })
    expect(selectionTransform(seen.selection!)).toBeNull()
    expect(screen.queryByTestId('ai-selection-note')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('ai-selection-extract'))
    expect(seen.selection?.action).toBe('extract')
    fireEvent.click(screen.getByTestId('ai-selection-extract'))
    expect(seen.selection?.action).toBe('edit')
    expect(screen.getByTestId('ai-selection-note')).toBeInTheDocument()
  })

  it('puts a moved target back and discards the target on request', () => {
    render(<Harness initial={moveTarget(base(), 40, 20)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reset Position and Size' }))
    expect(selectionTransform(seen.selection!)).toBeNull()
    expect(screen.queryByTestId('ai-selection-transform')).not.toBeInTheDocument()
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
})
