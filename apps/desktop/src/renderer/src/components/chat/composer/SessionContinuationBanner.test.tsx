/** @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import { SessionContinuationBanner } from './SessionContinuationBanner'
import { continuationReclaimed, resetContinuationReclaims } from './continuation-reclaim'

beforeEach(() => {
  resetContinuationReclaims()
  useChatStore.setState({ projectSessions: {}, activeProject: null })
})

describe('handed-off composer', () => {
  it('replaces the composer until Unsettle, and remembers that choice', async () => {
    const project = createDefaultProjectState()
    const session = createDefaultPerSessionState()
    session._continuedIn = 'next-session'
    project._activeSessionId = 'old-session'
    project._sessions['old-session'] = session
    project.sessions = [{
      sessionId: 'next-session',
      title: 'Fix the drawer',
      lastActiveAt: '2026-01-01',
      messageCount: 1,
      provider: 'claude',
    }]
    useChatStore.setState({ activeProject: '/work/app', projectSessions: { '/work/app': project } })

    const setFlags = vi.fn(async () => {})
    Object.assign(window.environment, { setSessionUiFlags: setFlags })

    const { unmount } = render(<SessionContinuationBanner />)
    expect(screen.getByRole('status')).toHaveTextContent('This session is handed off to Fix the drawer.')
    expect(screen.getByRole('link', { name: 'Fix the drawer' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Unsettle' }))

    await waitFor(() => expect(setFlags).toHaveBeenCalledWith('local', 'old-session', { isSettled: false }))
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(continuationReclaimed('old-session')).toBe(true)
    expect(localStorage.getItem('superone.reclaimedContinuations')).toContain('old-session')
    unmount()

    render(<SessionContinuationBanner />)
    expect(screen.queryByRole('status')).toBeNull()
  })
})
