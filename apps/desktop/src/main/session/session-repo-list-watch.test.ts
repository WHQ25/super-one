import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'

const { getDbMock, getProjectIdMock } = vi.hoisted(() => ({
  getDbMock: vi.fn(),
  getProjectIdMock: vi.fn(),
}))

vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../recent-folders', () => ({ getProjectId: getProjectIdMock }))
vi.mock('../logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('../usage-stats-service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../usage-stats-service')>()
  return {
    ...actual,
    recordSessionStarted: vi.fn(),
    recordMessageCounts: vi.fn(),
  }
})

import { forkSessionRecord, insertSessionRecord, saveSessionStateBySid } from './session-repo'
import { watchSessionList } from './session-list-watch'
import { bindSessionListNotifications } from './session-list-notifications'

/**
 * Only two reads decide anything here: whether the session already had a row,
 * and (for a fork) which project the source lives in. Every other statement is
 * a write whose result the code under test never looks at.
 */
type StoredRow = { provider_id: string | null; git_branch: string | null; worktree_path?: string | null; acp_agent_id?: string | null; last_user_message_at?: string | null }

function fakeDb(options: { sessionExists?: boolean; storedRow?: StoredRow; sourceProjectPath?: string } = {}) {
  return {
    prepare: (rawSql: string) => {
      const sql = rawSql.replace(/\s+/g, ' ').trim()
      return {
        get: () => {
          if (sql.includes('AS project_path')) {
            return {
              id: 'source-1',
              project_id: 'project-1',
              project_path: options.sourceProjectPath ?? '/repo',
              provider_id: 'claude-base',
              provider: 'claude',
              provider_session_id: null,
              title: 'Source',
              created_at: '2026-01-01T00:00:00.000Z',
              last_user_message_at: '2026-01-01T00:00:00.000Z',
            }
          }
          if (sql.includes('SELECT created_at, usage_counted_at, provider_id')) {
            if (!options.sessionExists && !options.storedRow) return undefined
            const row = options.storedRow ?? { provider_id: 'claude-base', git_branch: null }
            return {
              created_at: '2026-01-01T00:00:00.000Z',
              usage_counted_at: '2026-01-01T00:00:00.000Z',
              worktree_path: null,
              acp_agent_id: null,
              last_user_message_at: '2026-01-01T00:00:00.000Z',
              ...row,
            }
          }
          return undefined
        },
        all: () => [],
        run: () => ({ changes: 1 }),
      }
    },
    transaction: (fn: () => void) => () => { fn() },
  }
}

function userMessage(): ChatMessage {
  return {
    id: 'msg-1',
    role: 'user',
    status: 'complete',
    content: [{ type: 'text', text: 'hi' }],
    createdAt: '2026-01-01T00:00:00.000Z',
    providerId: 'claude-base',
  }
}

function persist(): void {
  saveSessionStateBySid({
    sid: 'session-1',
    projectPath: '/repo',
    providerId: 'claude-base',
    messages: [userMessage()],
    totalCostUsd: 0,
    contextTokens: 0,
    isWorktree: false,
  })
}

describe('session list watchers on the session-repo writes', () => {
  const changed: string[] = []
  const sessionIds: Array<string | undefined> = []
  const remoteOnly: Array<boolean | undefined> = []
  let unwatch = () => {}

  beforeEach(() => {
    changed.length = 0
    sessionIds.length = 0
    remoteOnly.length = 0
    getDbMock.mockReset()
    getProjectIdMock.mockReset()
    getProjectIdMock.mockReturnValue('project-1')
    getDbMock.mockReturnValue(fakeDb())
    unwatch = watchSessionList((projectPath, sessionId, options) => { changed.push(projectPath); sessionIds.push(sessionId); remoteOnly.push(options?.remoteOnly) })
  })
  afterEach(() => { unwatch() })

  it('reports the project when the first persist creates the session row', () => {
    persist()
    expect(changed).toEqual(['/repo'])
    expect(sessionIds).toEqual(['session-1'])
    expect(remoteOnly).toEqual([undefined])
  })

  // The list is ordered by the last user message: a new one moves the row.
  it('reports an existing session that gained a user message, to remote clients only', () => {
    getDbMock.mockReturnValue(fakeDb({ storedRow: { provider_id: 'claude-base', git_branch: null, last_user_message_at: '2025-12-31T00:00:00.000Z' } }))
    persist()
    expect(changed).toEqual(['/repo'])
    expect(sessionIds).toEqual(['session-1'])
    expect(remoteOnly).toEqual([true])
  })

  // Every state change of a streaming turn reaches this write, and a client
  // answers the signal by re-reading the whole list.
  it('stays quiet on later persists of a session that already exists', () => {
    getDbMock.mockReturnValue(fakeDb({ sessionExists: true }))
    persist()
    expect(changed).toEqual([])
  })

  // A phone/node create inserts the row before the runtime exists, so it holds
  // the column defaults until the first persist names the harness and branch.
  it('reports a pre-inserted row once its first persist fills in harness and branch', () => {
    getDbMock.mockReturnValue(fakeDb({ storedRow: { provider_id: null, git_branch: null } }))
    saveSessionStateBySid({
      sid: 'session-1', projectPath: '/repo', providerId: 'codex-base', gitBranch: 'main',
      messages: [userMessage()], totalCostUsd: 0, contextTokens: 0,
    })
    expect(changed).toEqual(['/repo'])
  })

  it('reports a branch change on an existing session', () => {
    getDbMock.mockReturnValue(fakeDb({ storedRow: { provider_id: 'claude-base', git_branch: 'main' } }))
    saveSessionStateBySid({
      sid: 'session-1', projectPath: '/repo', providerId: 'claude-base', gitBranch: 'feature',
      messages: [userMessage()], totalCostUsd: 0, contextTokens: 0,
    })
    expect(changed).toEqual(['/repo'])
  })

  it('invalidates desktop and phone lists when a voice-only session first becomes durable', () => {
    const desktopChanged = vi.fn()
    const remoteEvents: AgentEvent[] = []
    const unbind = bindSessionListNotifications(desktopChanged, event => remoteEvents.push(event), (_path, sessionId) => ({ remove: sessionId }))
    const voice = {
      sid: 'voice-session', projectPath: '/repo', providerId: 'codex-base',
      providerSessionId: 'thread-voice', messages: [], totalCostUsd: 0, contextTokens: 0,
    }
    try {
      saveSessionStateBySid(voice)
      expect(desktopChanged).toHaveBeenCalledTimes(1)
      expect(desktopChanged).toHaveBeenCalledWith('/repo')
      expect(remoteEvents).toEqual([{ type: 'session_list_changed', projectPath: '/repo', remove: 'voice-session' }])
      getDbMock.mockReturnValue(fakeDb({ storedRow: { provider_id: 'codex-base', git_branch: null } }))
      saveSessionStateBySid(voice)
      expect(desktopChanged).toHaveBeenCalledTimes(1)
      expect(remoteEvents).toHaveLength(1)
    } finally { unbind() }
  })

  it('reports a session inserted ahead of its first message', () => {
    insertSessionRecord({ id: 'session-2', projectPath: '/repo', providerId: 'claude-base' })
    expect(changed).toEqual(['/repo'])
    expect(sessionIds).toEqual(['session-2'])
  })

  it('says nothing about a hidden session, which no list shows', () => {
    insertSessionRecord({ id: 'session-3', projectPath: '/repo', providerId: 'claude-base', isHidden: true })
    expect(changed).toEqual([])
  })

  it('reports the source project when a session is forked', () => {
    getDbMock.mockReturnValue(fakeDb({ sourceProjectPath: '/other-repo' }))
    forkSessionRecord({
      sourceId: 'source-1',
      newId: 'fork-1',
      providerSessionId: 'provider-1',
      worktreePath: null,
      gitBranch: null,
      title: 'Fork',
    })
    expect(changed).toEqual(['/other-repo'])
    expect(sessionIds).toEqual(['fork-1'])
  })
})

describe('session list notifications', () => {
  let unbind = () => {}
  afterEach(() => { unbind() })

  it('sends phones the changed row, and a bare invalidation for a bulk write', async () => {
    const { notifySessionList } = await import('./session-list-watch')
    const remoteEvents: AgentEvent[] = []
    unbind = bindSessionListNotifications(vi.fn(), event => remoteEvents.push(event),
      (_path, sessionId) => ({ upsert: { sessionId, title: 'Row' } }))
    notifySessionList('/repo', 'session-1')
    notifySessionList('/repo')
    expect(remoteEvents).toEqual([
      { type: 'session_list_changed', projectPath: '/repo', upsert: { sessionId: 'session-1', title: 'Row' } },
      { type: 'session_list_changed', projectPath: '/repo' },
    ])
  })

  // A desktop window re-reads its whole sidebar on the signal; a send is not worth that.
  it('sends a row moved by a new user message to remote clients only', async () => {
    const { notifySessionList } = await import('./session-list-watch')
    const remoteEvents: AgentEvent[] = []
    const desktopChanged = vi.fn()
    unbind = bindSessionListNotifications(desktopChanged, event => remoteEvents.push(event), (_path, sessionId) => ({ remove: sessionId }))
    notifySessionList('/repo', 'session-1', { remoteOnly: true })
    expect(desktopChanged).not.toHaveBeenCalled()
    expect(remoteEvents).toEqual([{ type: 'session_list_changed', projectPath: '/repo', remove: 'session-1' }])
  })

  // The write already committed; its caller must not see the row read fail.
  it('falls back to a bare invalidation when the row cannot be read', async () => {
    const { notifySessionList } = await import('./session-list-watch')
    const remoteEvents: AgentEvent[] = []
    const desktopChanged = vi.fn()
    unbind = bindSessionListNotifications(desktopChanged, event => remoteEvents.push(event), () => { throw new Error('db closed') })
    expect(() => notifySessionList('/repo', 'session-1')).not.toThrow()
    expect(desktopChanged).toHaveBeenCalledWith('/repo')
    expect(remoteEvents).toEqual([{ type: 'session_list_changed', projectPath: '/repo' }])
  })
})
