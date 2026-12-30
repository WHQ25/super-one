// @vitest-environment jsdom
import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReviewScope, ReviewSessionData } from '@superone/shared/review-types'
import { ReviewPanel } from './ReviewPanel'

vi.mock('./ReviewToolbar', () => ({
  ReviewToolbar: ({ onScopeChange, onSelectTurn }: {
    onScopeChange: (scope: ReviewScope) => void; onSelectTurn: (index: number) => void
  }) => (
    <>
      <button onClick={() => onScopeChange('turn')}>turn</button>
      <button onClick={() => onSelectTurn(1)}>first</button>
      <button onClick={() => onScopeChange('workspace')}>workspace</button>
    </>
  ),
}))

function review(index: number): ReviewSessionData {
  return {
    cwd: '/repo', sessionId: 'session', sessionFiles: [], sessionAdditions: 0, sessionDeletions: 0,
    sessionSource: 'git-snapshot', hasConcurrentTurns: false,
    turns: [1, 2].map(turnIndex => ({
      turnIndex, userMessageId: 'prompt', assistantMessageId: null, promptPreview: 'changes', cwd: '/repo',
      source: 'git-snapshot', concurrent: false, createdAt: 1000, totalAdditions: 0, totalDeletions: 0,
      files: turnIndex === index ? [{
        path: 'file-' + turnIndex + '.mp4', status: 'added', additions: 0, deletions: 0, patch: '', isBinary: true,
      }] : [],
    })),
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('fetches only the active scope and ignores an older turn response arriving late', async () => {
  const latest = Promise.withResolvers<ReviewSessionData>()
  const getReviewSession = vi.fn().mockReturnValueOnce(latest.promise).mockResolvedValue(review(1))
  const getReviewWorkspace = vi.fn().mockResolvedValue({
    root: '/repo', isRepo: true, files: [], totalAdditions: 0, totalDeletions: 0,
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('app', { getReviewSession, getReviewWorkspace })
  const view = render(<ReviewPanel sessionId="session" projectPath="/repo" />)
  await waitFor(() => expect(getReviewWorkspace).toHaveBeenCalledWith('/repo', expect.objectContaining({ summaryOnly: true })))
  expect(getReviewSession).not.toHaveBeenCalled()
  fireEvent.click(view.getByText('turn'))
  await waitFor(() => expect(getReviewSession).toHaveBeenCalledTimes(1))
  fireEvent.click(view.getByText('first'))
  await waitFor(() => expect(view.container.textContent).toContain('file-1.mp4'))
  expect(getReviewSession).toHaveBeenLastCalledWith('session', '/repo', undefined, { scope: 'turn', turnIndex: 1 })
  await act(async () => latest.resolve(review(2)))
  expect(view.container.textContent).toContain('file-1.mp4')
  expect(getReviewWorkspace).toHaveBeenCalledTimes(1)
})
