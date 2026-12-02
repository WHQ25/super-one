/** @vitest-environment jsdom */

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SessionCollabToolBlockPresenter } from '@superone/chat-view/presenters/SessionCollabToolBlock'

const CHILD = { sessionId: 'c0ffee00-0000-4000-8000-000000000001', title: 'DiffBot - Reviewer' }

function renderDetach(result: unknown, opts: { isStreaming?: boolean; isError?: boolean } = {}) {
  return render(
    <SessionCollabToolBlockPresenter
      toolName="session_collab_detach"
      params={{ sessionId: CHILD.sessionId }}
      result={JSON.stringify(result)}
      isStreaming={opts.isStreaming ?? false}
      isError={opts.isError ?? false}
      renderMarkdown={(content) => <div>{content}</div>}
    />,
  )
}

describe('session_collab_detach row', () => {
  it('names the detached child and lets the user expand mail it handed over', () => {
    renderDetach({
      status: 'detached',
      ...CHILD,
      messages: [{ messageId: 'm1', sequence: 1, fromSessionId: CHILD.sessionId, content: 'final report', createdAt: '' }],
    })
    expect(screen.getByText('Session Detached')).toBeInTheDocument()
    expect(screen.getAllByText(CHILD.title).length).toBeGreaterThan(0)
    expect(screen.getByText('1 messages')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Session Detached'))
    expect(screen.getByText('final report')).toBeInTheDocument()
  })

  it('shows the streaming label before the result arrives', () => {
    renderDetach(null, { isStreaming: true })
    expect(screen.getByText(/Detaching session/)).toBeInTheDocument()
  })

  it('does not read as a success when the host refused the detach', () => {
    renderDetach({ status: 'error', message: 'not a spawn child of yours' }, { isError: true })
    expect(screen.queryByText('Session Detached')).toBeNull()
  })
})
