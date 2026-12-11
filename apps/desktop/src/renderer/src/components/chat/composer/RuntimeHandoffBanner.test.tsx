/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { RuntimeHandoffBanner } from './RuntimeHandoffBanner'

it('says the previous process still writes and offers Force Quit with its consequence', () => {
  const onForceQuit = vi.fn()
  render(<RuntimeHandoffBanner onForceQuit={onForceQuit} />)
  expect(screen.getByRole('status')).toHaveTextContent('The previous agent process is still writing to this session.')
  const button = screen.getByRole('button', { name: 'Force Quit' })
  expect(button).toHaveAttribute('title', 'Ends that process now. Anything it has not written yet is lost.')
  fireEvent.click(button)
  expect(onForceQuit).toHaveBeenCalledOnce()
})

it('offers Stop while a send waits', () => {
  const onStop = vi.fn()
  render(<RuntimeHandoffBanner onStop={onStop} onForceQuit={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  expect(onStop).toHaveBeenCalledOnce()
})

it('disables Force Quit while it runs, and offers none when the host does not serve it', () => {
  const { unmount } = render(<RuntimeHandoffBanner busy onForceQuit={() => {}} />)
  expect(screen.getByRole('button', { name: 'Force Quit' })).toBeDisabled()
  unmount()

  render(<RuntimeHandoffBanner />)
  expect(screen.queryByRole('button')).toBeNull()
})
