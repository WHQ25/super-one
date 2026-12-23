/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { en } from '@superone/shared/i18n/en'
import { SessionHandoffBadge, SessionHandoffDividerView } from './SessionHandoffDivider'

beforeEach(() => {
  Object.assign(window, {
    environment: {
      ...(window.environment ?? {}),
      sessionSource: vi.fn(async () => 'local-desktop'),
      sessionLinkMetadata: vi.fn(async (refs: Array<{ environmentId: string; sessionId: string }>) =>
        refs.map((ref) => ({ status: 'ok' as const, metadata: { ref, harness: 'claude', acpAgentId: null } })),
      ),
    },
  })
})

describe('SessionHandoffDividerView', () => {
  it('renders a static ornamental divider with a direct-link SessionChip and no toggle button', () => {
    render(
      <SessionHandoffDividerView
        projectPath="/repo"
        predecessorId="prev-1"
        predecessorTitle="Long Claude Session"
      />,
    )

    expect(screen.getByRole('separator')).toBeInTheDocument()
    expect(screen.getByText(en.chat.sessionContinuation.handoffDivider)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    const chip = screen.getByRole('link', { name: 'Long Claude Session' })
    expect(chip.getAttribute('href')).toMatch(/^session:\/\/(localhost|local-desktop)\/prev-1$/)
    expect(chip.className).toContain('bg-transparent')
  })

  it('shows loading, error retry, and empty states inline above the divider', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const { rerender } = render(
      <SessionHandoffDividerView predecessorId="prev-1" loading />,
    )
    expect(screen.getByRole('status')).toHaveTextContent(en.chat.sessionContinuation.handoffLoading)

    rerender(
      <SessionHandoffDividerView predecessorId="prev-1" error="boom" onRetry={onRetry} />,
    )
    await user.click(screen.getByRole('button', { name: en.chat.sessionContinuation.handoffRetry }))
    expect(onRetry).toHaveBeenCalledTimes(1)

    rerender(
      <SessionHandoffDividerView predecessorId="prev-1" empty />,
    )
    expect(screen.getByText(en.chat.sessionContinuation.handoffEmpty)).toBeInTheDocument()
  })
})

describe('SessionHandoffBadge', () => {
  it('renders full and compact variants', () => {
    const { rerender } = render(<SessionHandoffBadge />)
    expect(screen.getByTestId('session-handoff-badge')).toHaveTextContent(en.chat.sessionContinuation.handoffBadge)

    rerender(<SessionHandoffBadge compact />)
    expect(screen.getByTestId('session-handoff-badge')).toHaveAttribute('aria-label', en.chat.sessionContinuation.handoffBadge)
    expect(screen.getByTestId('session-handoff-badge')).toHaveTextContent('')
  })
})
