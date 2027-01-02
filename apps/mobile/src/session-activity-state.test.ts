import { describe, expect, it } from 'vitest'
import type { SessionActivity } from '@superone/shared/session-activity'
import { completionSeen, countAttentionSessions, mergeSessionActivity, projectFolderMark, projectNeedsInput, sessionActivityIconStatus, spawnChildWorking } from './session-activity-state'

const idle: SessionActivity = { sessionId: 'other', projectPath: '/project', provider: 'codex', status: 'idle', completedMessageId: 'reply-1', pendingCount: 0, pendingReason: { en: null, zh: null } }

describe('unseen session completion', () => {
  it('marks a background run on completion and prioritizes running on the next turn', () => {
    const result = mergeSessionActivity({ ...idle, status: 'streaming' }, idle, 'current', true)
    expect(result.isUnseen).toBe(true)
    expect(sessionActivityIconStatus(result)).toBe('unseen')
    expect(sessionActivityIconStatus({ ...result, status: 'streaming' })).toBe('streaming')
    expect(sessionActivityIconStatus({ ...result, status: 'background' })).toBe('background')
  })
  it('does not mark a completion that the user is viewing', () => {
    expect(mergeSessionActivity({ ...idle, status: 'streaming' }, idle, 'other', true).isUnseen).toBe(false)
  })
  it('does not mark historical sessions on first connect but detects a missed completion on reconnect', () => {
    expect(mergeSessionActivity(undefined, idle, null).isUnseen).toBe(false)
    expect(mergeSessionActivity(idle, { ...idle, completedMessageId: 'reply-2' }, null).isUnseen).toBe(true)
  })
  it('on a cold start, trusts the host receipt to tell an unread completion from history', () => {
    // Nothing read anywhere yet: a run finished while the phone was away.
    expect(mergeSessionActivity(undefined, { ...idle, seenCompletedMessageId: null }, null).isUnseen).toBe(true)
    expect(mergeSessionActivity(undefined, { ...idle, seenCompletedMessageId: 'reply-0' }, null).isUnseen).toBe(true)
    // Read on desktop, or restored history the host counts as read.
    expect(mergeSessionActivity(undefined, { ...idle, seenCompletedMessageId: 'reply-1' }, null).isUnseen).toBe(false)
    // Still running, never finished, or on screen here.
    expect(mergeSessionActivity(undefined, { ...idle, status: 'streaming', seenCompletedMessageId: null }, null).isUnseen).toBe(false)
    expect(mergeSessionActivity(undefined, { ...idle, completedMessageId: null, seenCompletedMessageId: null }, null).isUnseen).toBe(false)
    expect(mergeSessionActivity(undefined, { ...idle, seenCompletedMessageId: null }, 'other').isUnseen).toBe(false)
  })
  it('does not re-mark a read completion on duplicate terminal delivery', () => {
    expect(mergeSessionActivity(idle, idle, null, true).isUnseen).toBe(false)
    expect(mergeSessionActivity({ ...idle, status: 'ended' }, idle, null, true).isUnseen).toBe(false)
  })
  it('marks an unopened background session from the terminal push', () => {
    expect(mergeSessionActivity(undefined, idle, null, true).isUnseen).toBe(true)
  })
  it('clears a completion the host recorded as read elsewhere, and keeps one read before the latest reply', () => {
    const unread = mergeSessionActivity({ ...idle, status: 'streaming' }, idle, 'current', true)
    expect(mergeSessionActivity(unread, { ...idle, seenCompletedMessageId: 'reply-1' }, 'current').isUnseen).toBe(false)
    expect(mergeSessionActivity(unread, { ...idle, completedMessageId: 'reply-2', seenCompletedMessageId: 'reply-1' }, 'current').isUnseen).toBe(true)
    expect(completionSeen({ completedMessageId: 'reply-1', seenCompletedMessageId: 'reply-1' })).toBe(true)
    expect(completionSeen({ completedMessageId: 'reply-1' })).toBe(false)
  })
  it('marks a completion unread when a client clears the receipt', () => {
    const read = { ...idle, seenCompletedMessageId: 'reply-1', isUnseen: false }
    expect(mergeSessionActivity(read, { ...idle, seenCompletedMessageId: null }, null).isUnseen).toBe(true)
    expect(mergeSessionActivity(read, { ...idle, seenCompletedMessageId: null }, 'other').isUnseen).toBe(false)
  })
  it('keeps the local unread flag on a host without seen tracking', () => {
    expect(mergeSessionActivity({ ...idle, status: 'streaming' }, idle, 'current', true).isUnseen).toBe(true)
  })
})

describe('sessionActivityIconStatus', () => {
  it('shows automation only below running, background, and unseen, as desktop does', () => {
    expect(sessionActivityIconStatus({ status: 'idle', isAutomation: true })).toBe('automation')
    expect(sessionActivityIconStatus({ status: 'idle', isAutomation: true, isUnseen: true })).toBe('unseen')
    expect(sessionActivityIconStatus({ status: 'streaming', isAutomation: true })).toBe('streaming')
    expect(sessionActivityIconStatus({ status: 'idle' })).toBe('idle')
  })
})

describe('projectNeedsInput', () => {
  it('is true only when a session in that project has pending user input', () => {
    const pending = { ...idle, sessionId: 'ask', projectPath: '/repo', pendingCount: 1 }
    expect(projectNeedsInput({ ask: pending }, '/repo')).toBe(true)
    expect(projectNeedsInput({ ask: pending }, '/other')).toBe(false)
    expect(projectNeedsInput({ other: { ...idle, isUnseen: true } }, '/project')).toBe(false)
    expect(projectNeedsInput({ other: { ...idle, status: 'streaming' } }, '/project')).toBe(false)
    expect(projectNeedsInput({ other: { ...idle, realtimeActive: true } }, '/project')).toBe(false)
    expect(projectNeedsInput({ other: idle }, '/project')).toBe(false)
  })
})

describe('projectFolderMark', () => {
  it('returns green for running turns and red for pending or unread root sessions', () => {
    expect(projectFolderMark({ run: { ...idle, sessionId: 'run', status: 'streaming' } }, ['/project'])).toBe('running')
    expect(projectFolderMark({ call: { ...idle, sessionId: 'call', realtimeActive: true } }, ['/project'])).toBe('running')
    expect(projectFolderMark({ ask: { ...idle, sessionId: 'ask', pendingCount: 1 } }, ['/project'])).toBe('attention')
    expect(projectFolderMark({ unread: { ...idle, sessionId: 'unread', isUnseen: true } }, ['/project'])).toBe('attention')
  })

  it('prefers red over green and ignores unseen spawn children', () => {
    expect(projectFolderMark({
      run: { ...idle, sessionId: 'run', status: 'streaming' },
      unread: { ...idle, sessionId: 'unread', isUnseen: true },
    }, ['/project'])).toBe('attention')
    expect(projectFolderMark({
      child: { ...idle, sessionId: 'child', parentSessionId: 'parent', isUnseen: true },
    }, ['/project'])).toBeNull()
    expect(projectFolderMark(
      { child: { ...idle, sessionId: 'child', isUnseen: true } },
      ['/project'],
      [{ sessionId: 'child', parentSessionId: 'parent' }],
    )).toBeNull()
  })

  it('reads cached unseen rows and respects live read overrides', () => {
    expect(projectFolderMark({}, ['/project'], [{ sessionId: 's1', isUnseen: true }])).toBe('attention')
    expect(projectFolderMark(
      { s1: { ...idle, sessionId: 's1', isUnseen: false } },
      ['/project'],
      [{ sessionId: 's1', isUnseen: true }],
    )).toBeNull()
  })
})

describe('countAttentionSessions', () => {
  it('counts pending and unseen, not a running turn the user is not needed for', () => {
    expect(countAttentionSessions({
      ask: { ...idle, sessionId: 'ask', pendingCount: 1 },
      unread: { ...idle, sessionId: 'unread', isUnseen: true },
      running: { ...idle, sessionId: 'running', status: 'streaming' },
    })).toBe(2)
  })
})

describe('spawnChildWorking', () => {
  const child = { ...idle, sessionId: 'child', parentSessionId: 'parent' }

  it('is true while a spawn child is streaming, waiting, or on a voice call', () => {
    expect(spawnChildWorking({ child: { ...child, status: 'streaming' } }, 'parent')).toBe(true)
    expect(spawnChildWorking({ child: { ...child, status: 'background' } }, 'parent')).toBe(true)
    expect(spawnChildWorking({ child: { ...child, pendingCount: 1 } }, 'parent')).toBe(true)
    expect(spawnChildWorking({ child: { ...child, realtimeActive: true } }, 'parent')).toBe(true)
  })

  it('ignores an idle child and a running session that is not this parent\'s child', () => {
    expect(spawnChildWorking({ child }, 'parent')).toBe(false)
    expect(spawnChildWorking({ child: { ...child, status: 'streaming', parentSessionId: 'other' } }, 'parent')).toBe(false)
    expect(spawnChildWorking({ child: { ...idle, sessionId: 'root', status: 'streaming' } }, 'parent')).toBe(false)
  })
})
