/** @vitest-environment jsdom */

import { useState } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { GroupedModelEffortSelector } from './GroupedModelEffortSelector'

const EFFORTS = [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }]
const PERSISTENT = { value: 'persistent', label: 'Persistent', description: 'Allow more time for long tasks' }

function Selector({ advertised = true, initial = 'low', codexUltraTrack = false }: {
  advertised?: boolean
  initial?: string
  codexUltraTrack?: boolean
}) {
  const [effort, setEffort] = useState(initial)
  return (
    <GroupedModelEffortSelector
      models={[{ id: 'astra', name: 'Astra' }]}
      selectedModelId="astra"
      onSelectModel={vi.fn()}
      effortOptions={codexUltraTrack ? [...EFFORTS, { value: 'max', label: 'Max' }, { value: 'ultra', label: 'Ultra' }] : EFFORTS}
      persistentEffort={advertised ? PERSISTENT : undefined}
      codexUltraTrack={codexUltraTrack}
      defaultRegularEffort="high"
      selectedEffort={effort}
      onSelectEffort={setEffort}
    />
  )
}

describe('Persistent effort control', () => {
  it('keeps Persistent out of the ordinary steps and restores the previous effort after reopening', async () => {
    const user = userEvent.setup()
    render(<Selector />)
    const trigger = screen.getByRole('button', { name: /Astra/ })
    await user.click(trigger)

    const slider = screen.getByRole('slider', { name: 'Effort' })
    expect(slider).toHaveAttribute('max', '1')
    expect(slider).toHaveAttribute('aria-valuetext', 'Low')

    const persistent = screen.getByRole('menuitemcheckbox', { name: 'Persistent' })
    expect(persistent).toHaveClass('size-7', 'hover:size-8', 'hover:-end-0.5')
    expect(persistent.parentElement).not.toHaveClass('group/persistent')
    act(() => persistent.focus())
    await user.keyboard('{Enter}')
    expect(persistent).toHaveAttribute('aria-checked', 'true')
    expect(persistent).toHaveClass('size-7', 'hover:size-8', 'hover:-end-0.5', 'group-hover/persistent:size-8', 'group-hover/persistent:-end-0.5')
    expect(persistent.parentElement).toHaveClass('group/persistent')
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
    expect(within(trigger).getByText('Persistent')).toHaveClass('codex-persistent-text')
    expect(within(screen.getByRole('menu')).getByText('Persistent')).toHaveClass('codex-persistent-text')

    await user.keyboard('{Escape}')
    await user.click(trigger)
    const menu = screen.getByRole('menu')
    await user.click(within(menu).getByRole('menuitem', { name: 'Low' }))
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', 'Low')
    expect(trigger).toHaveTextContent('Low')
  })

  it('uses the model’s regular default when opening an already Persistent session', async () => {
    const user = userEvent.setup()
    render(<Selector initial="persistent" />)
    await user.click(screen.getByRole('button', { name: /Astra/ }))
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Persistent' }))
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', 'High')
  })

  it('shows the regular slider alone when Persistent is unavailable', async () => {
    const user = userEvent.setup()
    render(<Selector advertised={false} />)
    await user.click(screen.getByRole('button', { name: /Astra/ }))
    expect(screen.getByRole('slider')).toBeInTheDocument()
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Persistent' })).not.toBeInTheDocument()
  })

  it('animates Ultra while keeping Max available on the same slider', async () => {
    const user = userEvent.setup()
    render(<Selector initial="ultra" codexUltraTrack />)
    await user.click(screen.getByRole('button', { name: /Astra/ }))
    const menu = screen.getByRole('menu')
    const slider = within(menu).getByRole('slider', { name: 'Effort' })

    expect(slider).toHaveAttribute('aria-valuetext', 'Ultra')
    expect(menu.querySelector('.effort-track-marquee')).toBeInTheDocument()
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'Persistent' })).toHaveAttribute('aria-checked', 'false')

    fireEvent.change(slider, { target: { value: '2' } })
    expect(slider).toHaveAttribute('aria-valuetext', 'Max')
    expect(menu.querySelector('.effort-track-marquee')).not.toBeInTheDocument()
  })

  it('omits the native range input when only one regular effort pairs with Persistent', async () => {
    const user = userEvent.setup()
    const onSelectEffort = vi.fn()
    render(
      <GroupedModelEffortSelector
        models={[{ id: 'single', name: 'Single' }]}
        selectedModelId="single"
        onSelectModel={vi.fn()}
        effortOptions={[{ value: 'high', label: 'High' }]}
        persistentEffort={PERSISTENT}
        defaultRegularEffort="high"
        selectedEffort="high"
        onSelectEffort={onSelectEffort}
      />,
    )
    await user.click(screen.getByRole('button', { name: /Single/ }))
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Persistent' }))
    expect(onSelectEffort).toHaveBeenCalledWith('persistent')
  })
})
