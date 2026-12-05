// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { WindowCloseDialogView } from './WindowCloseDialog'

describe('WindowCloseDialogView', () => {
  it('renders close-action prompt without remember checkbox and places quit on the left and cancel/close on the right', () => {
    const onRespond = vi.fn()
    render(
      <WindowCloseDialogView
        request={{ requestId: 'req-1', kind: 'close-action' }}
        onRespond={onRespond}
      />,
    )

    expect(screen.queryByRole('checkbox')).toBeNull()
    const buttons = screen.getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Quit Completely',
      'Cancel',
      'Close Window',
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Close Window' }))
    expect(onRespond).toHaveBeenCalledWith({
      requestId: 'req-1',
      action: 'minimize-to-tray',
    })
  })

  it('renders quit-confirm with running work warning and responds with quit', () => {
    const onRespond = vi.fn()
    render(
      <WindowCloseDialogView
        request={{ requestId: 'req-2', kind: 'quit-confirm', hasRunningWork: true }}
        onRespond={onRespond}
      />,
    )

    expect(screen.getAllByText('Running sessions and background tasks will be stopped.').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Quit' }))

    expect(onRespond).toHaveBeenCalledWith({
      requestId: 'req-2',
      action: 'quit',
    })
  })
})
