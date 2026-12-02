/** @vitest-environment jsdom */
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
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
})
