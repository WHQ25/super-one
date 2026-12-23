/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { NodeViewProps } from '@tiptap/react'
import { en } from '@superone/shared/i18n/en'
import { createDefaultPerSessionState, createDefaultProjectState } from '@/stores/chat-store/defaults'
import { useChatStore } from '@/stores/chat-store'
import { MentionChip } from './MentionChip'

vi.mock('@tiptap/react', () => ({
  NodeViewWrapper: ({ children, ...props }: React.HTMLAttributes<HTMLSpanElement>) => <span {...props}>{children}</span>,
}))

function renderSessionChip(attrs: { value: string; displayName: string; upToMessageId?: string }) {
  return render(
    <MentionChip
      {...({ node: { attrs: { kind: 'session', ...attrs } } } as unknown as NodeViewProps)}
    />,
  )
}

describe('MentionChip session cutoff', () => {
  it('shows the turn number when upToMessageId matches a message in memory', () => {
    const src = {
      ...createDefaultPerSessionState(),
      messages: [
        { id: 'u1', role: 'user' as const, status: 'complete' as const, providerId: 'claude', createdAt: '2026-12-23T00:00:00Z', content: [{ type: 'text' as const, text: 'first' }] },
        { id: 'a1', role: 'assistant' as const, status: 'complete' as const, providerId: 'claude', createdAt: '2026-12-23T00:00:01Z', content: [{ type: 'text' as const, text: 'reply 1' }] },
        { id: 'u2', role: 'user' as const, status: 'complete' as const, providerId: 'claude', createdAt: '2026-12-23T00:00:02Z', content: [{ type: 'text' as const, text: 'second' }] },
        { id: 'a2', role: 'assistant' as const, status: 'complete' as const, providerId: 'claude', createdAt: '2026-12-23T00:00:03Z', content: [{ type: 'text' as const, text: 'reply 2' }] },
      ],
    }
    useChatStore.setState({
      activeProject: '/repo',
      projectSessions: {
        '/repo': {
          ...createDefaultProjectState(),
          _sessions: { 'src-1': src },
        },
      },
    })

    renderSessionChip({ value: 'src-1', displayName: 'Auth Debug', upToMessageId: 'a2' })
    const expected = en.chat.sessionContinuation.mentionUpToTurn.replace('{{turn}}', '2')
    expect(screen.getByText(new RegExp(expected))).toBeInTheDocument()
  })

  it('falls back to up to turn when the source session is not in memory', () => {
    useChatStore.setState({ activeProject: '/repo', projectSessions: {} })
    renderSessionChip({ value: 'missing', displayName: 'Old Chat', upToMessageId: 'm9' })
    expect(screen.getByText(new RegExp(en.chat.sessionContinuation.mentionUpToHere))).toBeInTheDocument()
  })

  it('omits the suffix when no upToMessageId is present', () => {
    useChatStore.setState({ activeProject: '/repo', projectSessions: {} })
    renderSessionChip({ value: 'src-1', displayName: 'Auth Debug' })
    expect(screen.queryByText(new RegExp(en.chat.sessionContinuation.mentionUpToHere))).not.toBeInTheDocument()
    expect(screen.queryByText(/·/)).not.toBeInTheDocument()
  })
})
