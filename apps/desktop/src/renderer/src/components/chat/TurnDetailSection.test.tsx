/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TurnDetailSection, TurnDetailStateProvider } from '@superone/chat-view/TurnDetailSection'

const runs = [
  { key: 'a', collapsible: true, content: <p>tools-1</p> },
  { key: 'b', collapsible: false, content: <p>markdown</p> },
  { key: 'c', collapsible: true, content: <p>tools-2</p> },
  { key: 'd', collapsible: false, content: <p>answer</p> },
]

function finishCollapse() {
  for (const region of screen.getAllByTestId('turn-detail-region')) {
    fireEvent.transitionEnd(region, { propertyName: 'grid-template-rows' })
  }
}

describe('turn detail disclosure', () => {
  it('keeps one toggle per cut row and restores a remounted row', () => {
    const view = (showContinuation: boolean, scope = 'session') => (
      <TurnDetailStateProvider scope={scope}>
        <TurnDetailSection turnId="turn" runs={[runs[0]]} />
        <p>Compacted</p>
        {showContinuation && <TurnDetailSection turnId="turn:after:compact" runs={[runs[2], runs[3]]} />}
      </TurnDetailStateProvider>
    )
    const { rerender } = render(view(true))
    const [before, after] = screen.getAllByRole('button')
    fireEvent.click(after)
    expect(screen.getByText('tools-2')).toBeVisible()
    expect(screen.queryByText('tools-1')).toBeNull()
    expect(before).toHaveAttribute('aria-expanded', 'false')
    rerender(view(false))
    rerender(view(true))
    expect(screen.getByText('tools-2')).toBeVisible()
    fireEvent.click(screen.getAllByRole('button')[0])
    expect(screen.getByText('tools-1')).toBeVisible()
    fireEvent.click(screen.getAllByRole('button')[1])
    finishCollapse()
    expect(screen.getByText('tools-1')).toBeVisible()
    expect(screen.queryByText('tools-2')).toBeNull()
    expect(screen.getByText('answer')).toBeVisible()
    rerender(view(true, 'other-session'))
    screen.getAllByRole('button').forEach(button => expect(button).toHaveAttribute('aria-expanded', 'false'))
    finishCollapse()
    expect(screen.queryByText('tools-1')).toBeNull()
  })

  it('keeps collapsing runs mounted until their height transition ends', async () => {
    render(<TurnDetailSection runs={runs} />)
    const button = screen.getByRole('button')
    fireEvent.click(button)
    await waitFor(() => screen.getAllByTestId('turn-detail-region').forEach(region =>
      expect(region).toHaveAttribute('data-expanded', 'true')))
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    screen.getAllByTestId('turn-detail-region').forEach(region => expect(region).toHaveAttribute('data-expanded', 'false'))
    expect(screen.getByText('tools-1')).toBeInTheDocument()
    finishCollapse()
    expect(screen.queryByText('tools-1')).toBeNull()
    expect(screen.getByText('markdown')).toBeVisible()
  })

  it('keeps pinned runs visible while every collapsible run stays unmounted', () => {
    render(<TurnDetailSection runs={runs} />)
    expect(screen.getByText('markdown')).toBeInTheDocument()
    expect(screen.getByText('answer')).toBeInTheDocument()
    expect(screen.queryByText('tools-1')).not.toBeInTheDocument()
    expect(screen.queryByText('tools-2')).not.toBeInTheDocument()
  })

  it('shows one indicator, at the top of the turn', () => {
    const { container } = render(<TurnDetailSection runs={runs} />)
    expect(container.querySelectorAll('.turn-detail-section')).toHaveLength(1)
    const children = [...container.firstElementChild!.parentElement!.children]
    expect(children[0]).toHaveClass('turn-detail-section')
  })

  it('keeps the indicator on top when the turn opens with pinned prose', () => {
    const { container } = render(
      <TurnDetailSection
        runs={[
          { key: 'intro', collapsible: false, content: <p>intro</p> },
          { key: 'a', collapsible: true, content: <p>tools</p> },
          { key: 'b', collapsible: false, content: <p>answer</p> },
        ]}
      />,
    )
    const children = [...container.firstElementChild!.parentElement!.children]
    expect(children[0]).toHaveClass('turn-detail-section')
    expect(children[1]).toHaveTextContent('intro')
  })

  it('hands the content\'s outer margins to the animating wrapper', async () => {
    const user = userEvent.setup()
    render(
      <TurnDetailSection
        runs={[
          { key: 'a', collapsible: true, content: <p style={{ marginTop: '12px', marginBottom: '8px' }}>tools</p> },
          { key: 'b', collapsible: false, content: <p>answer</p> },
        ]}
      />,
    )
    await user.click(screen.getByRole('button'))

    // The wrapper animates height, so it is a formatting context and would otherwise trap
    // these margins — they have to live on the wrapper to still collapse with neighbours.
    const region = await screen.findByTestId('turn-detail-region')
    await waitFor(() => expect(region).toHaveAttribute('data-expanded', 'true'))
    expect(region.style.marginTop).toBe('12px')
    expect(region.style.marginBottom).toBe('8px')

    const content = screen.getByText('tools')
    expect(content.style.marginTop).toBe('0px')
    expect(content.style.marginBottom).toBe('0px')
  })

  it('restores the turn order when expanded', async () => {
    const user = userEvent.setup()
    const { container } = render(<TurnDetailSection runs={runs} />)
    await user.click(screen.getByRole('button'))
    await waitFor(() => expect(screen.getByText('tools-1')).toBeInTheDocument())
    const text = [...container.querySelectorAll('p')].map((p) => p.textContent)
    expect(text).toEqual(['tools-1', 'markdown', 'tools-2', 'answer'])
  })

  it('shows a live working duration only while collapsed', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-09T00:01:03.000Z'))
    const { unmount } = render(
      <TurnDetailSection runs={runs} workingSince="2026-03-09T00:00:00.000Z" />,
    )

    expect(screen.getByRole('button', { name: /Working for 1m 3s/ })).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByRole('button', { name: /Working for 1m 4s/ })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('button', { name: /Detail/ })).toBeInTheDocument()
    expect(screen.queryByText(/Working for/)).toBeNull()

    unmount()
    vi.useRealTimers()
  })
})
