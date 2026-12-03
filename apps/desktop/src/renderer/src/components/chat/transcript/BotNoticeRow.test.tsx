/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BotNoticeRow } from '@superone/chat-view/presenters/BotNoticeRow'

describe('BotNoticeRow', () => {
  it('names every changed note and marks how it changed', () => {
    render(<BotNoticeRow meta={{ kind: 'learned', botId: 'b', notes: [{ path: 'browser/github.com/login.md', change: 'added' }, { path: 'USER.md', change: 'updated' }, { path: 'MACHINE.md', change: 'updated' }, { path: 'old.md', change: 'deprecated' }] }} />)
    const row = screen.getByRole('note')
    expect(row).toHaveTextContent('login')
    expect(row).toHaveTextContent('USER.md')
    expect(row).toHaveTextContent('MACHINE.md')
    expect(screen.getByText('MACHINE.md')).toHaveClass('font-medium')
    expect(screen.getByText('old')).toHaveClass('line-through')
  })

  it('shows reload mode and failed servers in tools notices', () => {
    render(
      <BotNoticeRow
        meta={{
          kind: 'tools',
          botId: 'b',
          added: ['server:github'],
          removed: [],
          reloadedMode: 'live',
          failed: [{ name: 'sentry', error: 'spawn ENOENT' }],
        }}
      />,
    )
    const row = screen.getByRole('note')
    expect(row).toHaveTextContent('live')
    expect(row).toHaveTextContent('github')
    expect(row).toHaveTextContent('sentry: spawn ENOENT')
  })

  it('renders an active voice call inside a non-clickable user bubble with icon and duration', () => {
    const onOpenVoiceSession = vi.fn()
    const startedAt = new Date(Date.now() - 12_000).toISOString()
    const { container } = render(
      <BotNoticeRow
        meta={{
          kind: 'voice',
          botId: 'b',
          voiceSessionId: 'vs-live',
          status: 'active',
          startedAt,
        }}
        activeVoiceSessionId="vs-live"
        onOpenVoiceSession={onOpenVoiceSession}
      />,
    )
    const row = screen.getByRole('note')
    expect(row).toHaveAttribute('data-voice-status', 'active')
    expect(row.querySelector('[data-bot-chat-message="user"]')).not.toBeNull()
    const bubble = row.querySelector('[data-bot-user-bubble]')
    expect(bubble).not.toBeNull()
    expect(bubble).toHaveTextContent('In Call')
    expect(bubble).toHaveTextContent(/\d{2}:\d{2}/)
    expect(container.querySelector('[data-voice-live-icon]')).not.toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(onOpenVoiceSession).not.toHaveBeenCalled()
  })

  it('degrades stale active voice notices to a completed user bubble without live icon', () => {
    const { container } = render(
      <BotNoticeRow
        meta={{
          kind: 'voice',
          botId: 'b',
          voiceSessionId: 'vs-stale',
          status: 'active',
          startedAt: new Date(Date.now() - 30_000).toISOString(),
        }}
        activeVoiceSessionId={null}
      />,
    )
    const row = screen.getByRole('note')
    expect(row).toHaveAttribute('data-voice-status', 'completed')
    expect(row.querySelector('[data-bot-user-bubble]')).toHaveTextContent('Voice Call')
    expect(container.querySelector('[data-voice-live-icon]')).toBeNull()
    expect(row).not.toHaveTextContent('No spoken transcript recorded.')
  })

  it('renders a completed voice call inside a clickable user bubble with only icon and duration', () => {
    const onOpenVoiceSession = vi.fn()
    render(
      <BotNoticeRow
        meta={{
          kind: 'voice',
          botId: 'b',
          voiceSessionId: 'vs-done',
          status: 'completed',
          startedAt: '2026-02-01T10:00:00.000Z',
          endedAt: '2026-02-01T10:01:25.000Z',
          durationMs: 85_000,
          turns: 3,
          summary: 'Reviewed staging deploy and triggered tests.',
        }}
        activeVoiceSessionId={null}
        onOpenVoiceSession={onOpenVoiceSession}
      />,
    )
    const row = screen.getByRole('note')
    expect(row).toHaveAttribute('data-voice-status', 'completed')
    const bubble = row.querySelector('[data-bot-user-bubble]')
    expect(bubble).not.toBeNull()
    expect(bubble).toHaveTextContent('Voice Call')
    expect(bubble).toHaveTextContent('01:25')
    expect(row).not.toHaveTextContent('3 turns')
    expect(row).not.toHaveTextContent('Reviewed staging deploy and triggered tests.')
    fireEvent.click(screen.getByRole('button', { name: /Voice Call.*01:25/ }))
    expect(onOpenVoiceSession).toHaveBeenCalledWith('vs-done')
  })
})
