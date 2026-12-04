/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SystemNoticeRow } from '@superone/chat-view/presenters/SystemNoticeRow'
import { findLastAssistantMessageId } from '@superone/chat-view/presenters/ChatMessageIndicators'
import type { ChatMessage } from '@superone/shared/agent-types'
import i18n from 'i18next'

describe('provider system notices', () => {
  it('translates host-generated storage warnings when the viewing client uses Chinese', async () => {
    await i18n.changeLanguage('zh')
    try {
      render(<SystemNoticeRow meta={{ source: 'Claude Code', kind: 'storage', level: 'warning', code: 'EDQUOT', details: { lost: ['transcript'] } }} text="Stored English fallback" />)
      const trigger = screen.getByRole('button', { name: '存储警告' })
      expect(screen.getByRole('note')).toHaveAttribute('data-system-notice', 'warning')
      fireEvent.click(trigger)
      expect(screen.getByRole('dialog')).toHaveTextContent('磁盘配额已用完')
      expect(screen.getByRole('dialog')).toHaveTextContent('会话记录')
      expect(screen.queryByText('Stored English fallback')).toBeNull()
    } finally { await i18n.changeLanguage('en') }
  })

  it('shows warning text literally and makes affected-session diagnostics expandable', () => {
    const { container } = render(<SystemNoticeRow meta={{ source: 'Claude Code', level: 'warning', code: 'ENOSPC', details: { transcriptSessionIds: ['old-session'] } }} text={'<b>not markup</b> [not a link](https://example.com)'} />)
    expect(screen.getByRole('note')).toHaveAttribute('data-system-notice', 'warning')
    const trigger = screen.getByRole('button', { name: 'Claude Code Warning' })
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('<b>not markup</b>')
    expect(dialog.querySelector('b, a')).toBeNull()
    expect(container.querySelector('b, a')).toBeNull()
    const detailsToggle = screen.getByRole('button', { name: 'Details' })
    expect(detailsToggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(/old-session/)).toBeNull()
    fireEvent.click(detailsToggle)
    expect(detailsToggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText(/old-session/)).toBeInTheDocument()
  })

  it('leaves the actual streaming reply as the last assistant when a notice arrives', () => {
    const reply = { id: 'reply', role: 'assistant', status: 'streaming', content: [] } as unknown as ChatMessage
    const notice = { ...reply, id: 'notice', providerId: 'system', status: 'complete', metadata: { systemNotice: { source: 'Claude Code', level: 'warning' } } } as ChatMessage
    expect(findLastAssistantMessageId([reply, notice])).toBe('reply')
  })
})
