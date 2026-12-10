/** @vitest-environment jsdom */
import { act, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ImagePromptField, type PromptChip } from './ImagePromptField'
import { promptToken } from './prompt-tokens'

const chips: Record<string, PromptChip> = {
  a: { type: 'mark', kind: 'move', label: 'Move Sign', content: 'Move target 1 to the left.', active: false, onActivate: vi.fn() },
  mask: { type: 'mark', kind: 'mask', label: 'Masked Area', content: 'Change the masked area.', active: true, onActivate: vi.fn() },
  ref: { type: 'reference', image: { id: 'ref', name: 'cat.png', mimeType: 'image/png', base64: 'AAAA' }, onReplace: vi.fn() },
}

function renderField(value: string, onChange = vi.fn(), onSubmit = vi.fn()) {
  const props = { onChange, onSubmit, chip: (id: string) => chips[id], placeholder: 'Describe the edit' }
  const view = render(<ImagePromptField value={value} {...props} />)
  return { ...view, onChange, onSubmit, rerender: (next: string) => view.rerender(<ImagePromptField value={next} {...props} />) }
}

it('shows each mark as an inline chip between the words and picks the mark on click', async () => {
  renderField(`make ${promptToken('a')} glow`)
  const chip = await screen.findByRole('button', { name: 'Move Sign' })
  expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveTextContent('make Move Sign glow')
  act(() => chip.click())
  expect((chips.a as Extract<PromptChip, { type: 'mark' }>).onActivate).toHaveBeenCalled()
})

it('shows a reference as an inline picture chip with its name', async () => {
  renderField(`a dog like ${promptToken('ref')} `)
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveTextContent('cat.png'))
})

it('takes chips added from outside without reporting them as typing', async () => {
  const { rerender, onChange } = renderField('make it night')
  rerender(`make it night ${promptToken('mask')} `)
  expect(await screen.findByRole('button', { name: 'Masked Area' })).toHaveAttribute('aria-pressed', 'true')
  expect(onChange).not.toHaveBeenCalled()
})

it('submits on Enter', async () => {
  const { onSubmit } = renderField('make it night')
  const field = screen.getByRole('textbox', { name: 'Prompt' })
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
})
