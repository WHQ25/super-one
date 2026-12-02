import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getDbMock, getProjectIdMock } = vi.hoisted(() => ({
  getDbMock: vi.fn(),
  getProjectIdMock: vi.fn(),
}))

vi.mock('./database', () => ({ getDb: getDbMock }))
vi.mock('../recent-folders', () => ({ getProjectId: getProjectIdMock }))
vi.mock('../logger', () => ({
  default: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { createSession, renameSession, saveSessionState, loadSessionState } from './db-sessions'

function createMockDb() {
  const sessions = new Map<string, Record<string, unknown>>()
  const messages = new Map<string, Array<Record<string, unknown>>>()

  return {
    prepare: vi.fn((sql: string) => ({
      run: vi.fn((...args: unknown[]) => {
        if (sql.includes('INSERT INTO sessions')) {
          const [id, projectId, title, createdAt, _lastUserMessageAt, isWorktree, gitBranch, worktreePath] = args as string[]
          const existing = sessions.get(id)
          if (existing) {
            if (!existing.title || existing.title === '') existing.title = title ?? existing.title
            if (gitBranch != null) existing.git_branch = gitBranch
            if (worktreePath != null) existing.worktree_path = worktreePath
          } else {
            sessions.set(id, {
              id, project_id: projectId,
              title, created_at: createdAt,
              is_worktree: isWorktree === '1' || isWorktree === (1 as unknown) ? 1 : 0,
              git_branch: gitBranch ?? null,
              worktree_path: worktreePath ?? null,
              total_cost_usd: 0, context_tokens: 0, provider: 'claude', is_pinned: 0,
            })
          }
        } else if (sql.includes('INSERT INTO chat_messages')) {
          const [msgId, sessionId, sortOrder, role, status, contentJson, createdAt, providerId, metadataJson, checkpointId, resumePointId] = args as string[]
          if (!messages.has(sessionId)) messages.set(sessionId, [])
          const list = messages.get(sessionId)!
          const existing = list.findIndex((m) => m.id === msgId)
          const msg = { id: msgId, session_id: sessionId, sort_order: sortOrder, role, status, content_json: contentJson, created_at: createdAt, provider_id: providerId, metadata_json: metadataJson, checkpoint_id: checkpointId, resume_point_id: resumePointId }
          if (existing >= 0) list[existing] = msg
          else list.push(msg)
        } else if (sql.includes('UPDATE sessions') && sql.includes('SET title = ?') && !sql.includes('total_cost_usd')) {
          const [newTitle, sessionId] = args as string[]
          const session = sessions.get(sessionId)
          if (session) session.title = newTitle
        } else if (sql.includes('UPDATE sessions')) {
          const sessionId = args[args.length - 1] as string
          const session = sessions.get(sessionId)
          if (session) {
            session.total_cost_usd = args[0]
            session.context_tokens = args[1]
            session.provider = args[2]
            if (sql.includes('CASE WHEN title')) {
              const titleArg = args[4] as string | undefined
              if ((!session.title || session.title === '') && titleArg) session.title = titleArg
            }
          }
        }
      }),
      get: vi.fn((...args: unknown[]) => {
        if (sql.includes('FROM sessions')) {
          return sessions.get(args[0] as string) ?? undefined
        }
        return undefined
      }),
      all: vi.fn((...args: unknown[]) => {
        if (sql.includes('FROM chat_messages')) {
          return messages.get(args[0] as string) ?? []
        }
        return []
      }),
    })),
    transaction: vi.fn((fn: () => void) => fn),
  }
}

describe('session restore with worktree path', () => {
  let mockDb: ReturnType<typeof createMockDb>

  beforeEach(() => {
    mockDb = createMockDb()
    getDbMock.mockReturnValue(mockDb)
    getProjectIdMock.mockReturnValue('proj-1')
  })

  it('should persist and restore worktree_path', () => {
    const wtPath = '/Users/me/.worktrees/project/abc1234'
    createSession('/tmp/project', 'session-wt-1', undefined, true, 'main', wtPath)
    saveSessionState('session-wt-1', {
      messages: [{ id: 'msg-1', role: 'user', status: 'complete', content: [{ type: 'text', text: 'hello' }], createdAt: '2026-01-01T00:00:00Z', providerId: 'claude' }],
      totalCostUsd: 0.1, contextTokens: 100,
    })

    const restored = loadSessionState('session-wt-1')

    expect(restored).not.toBeNull()
    expect(restored!.isWorktree).toBe(true)
    expect(restored!.gitBranch).toBe('main')
    expect(restored!.worktreePath).toBe(wtPath)
  })

  it('should return null worktree_path for non-worktree sessions', () => {
    createSession('/tmp/project', 'session-normal')
    saveSessionState('session-normal', {
      messages: [{ id: 'msg-2', role: 'user', status: 'complete', content: [{ type: 'text', text: 'hi' }], createdAt: '2026-01-01T00:00:00Z', providerId: 'claude' }],
      totalCostUsd: 0, contextTokens: 0,
    })

    const restored = loadSessionState('session-normal')

    expect(restored).not.toBeNull()
    expect(restored!.isWorktree).toBe(false)
    expect(restored!.worktreePath).toBeNull()
  })

  it('should preserve worktree_path on duplicate session upsert with null path', () => {
    const wtPath = '/Users/me/.worktrees/project/abc1234'
    createSession('/tmp/project', 'session-dup', undefined, true, 'main', wtPath)
    createSession('/tmp/project', 'session-dup', undefined, true, 'main')

    saveSessionState('session-dup', {
      messages: [{ id: 'msg-3', role: 'user', status: 'complete', content: [{ type: 'text', text: 'test' }], createdAt: '2026-01-01T00:00:00Z', providerId: 'claude' }],
      totalCostUsd: 0, contextTokens: 0,
    })

    const restored = loadSessionState('session-dup')
    expect(restored!.worktreePath).toBe(wtPath)
  })

  it('should update worktree_path on upsert when new value is provided', () => {
    createSession('/tmp/project', 'session-upd', undefined, true, 'main', '/old/path')
    createSession('/tmp/project', 'session-upd', undefined, true, 'main', '/new/path')

    saveSessionState('session-upd', {
      messages: [{ id: 'msg-4', role: 'user', status: 'complete', content: [{ type: 'text', text: 'test' }], createdAt: '2026-01-01T00:00:00Z', providerId: 'claude' }],
      totalCostUsd: 0, contextTokens: 0,
    })

    const restored = loadSessionState('session-upd')
    expect(restored!.worktreePath).toBe('/new/path')
  })

  it('should return null when session does not exist', () => {
    expect(loadSessionState('nonexistent')).toBeNull()
  })

  it('should restore session metadata when session has no messages', () => {
    createSession('/tmp/project', 'session-empty', undefined, true, 'main', '/some/path')
    expect(loadSessionState('session-empty')).toMatchObject({
      messages: [],
      isWorktree: true,
      gitBranch: 'main',
      worktreePath: '/some/path',
      provider: 'claude',
    })
  })

  it('should preserve renamed title when createSession is called again with extracted title', () => {
    createSession('/tmp/project', 'session-rename', 'original auto title')
    renameSession('session-rename', 'My Custom Name')

    createSession('/tmp/project', 'session-rename', 'original auto title')

    const insertCall = mockDb.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes('INSERT INTO sessions') && sql.includes('ON CONFLICT'),
    )
    expect(insertCall).toBeDefined()
    expect(insertCall![0]).toContain('CASE WHEN title IS NULL OR title =')
  })
})

describe('loadSessionState provider authority (provider_id is the source of truth)', () => {
  function mockDbWithSessionRow(row: Record<string, unknown>) {
    return {
      prepare: vi.fn((sql: string) => ({
        run: vi.fn(),
        get: vi.fn(() => (sql.includes('FROM sessions') ? row : undefined)),
        all: vi.fn(() =>
          sql.includes('FROM chat_messages')
            ? [{
                id: 'm1', role: 'assistant', status: 'complete',
                content_json: JSON.stringify({ content: [{ type: 'text', text: 'hi' }] }),
                created_at: '2026-01-01T00:00:00Z', provider_id: 'codex',
                metadata_json: null, checkpoint_id: null, resume_point_id: null,
              }]
            : [],
        ),
      })),
      transaction: vi.fn((fn: () => void) => fn),
    }
  }

  it('restores legacy Codex session as codex when provider column is NULL but provider_id=codex-base', () => {
    getDbMock.mockReturnValue(mockDbWithSessionRow({
      title: 't', total_cost_usd: 0, context_tokens: 0,
      is_worktree: 0, git_branch: null, worktree_path: null,
      provider: null, provider_id: 'codex-base', provider_session_id: 'thread-realtime', api_provider_id: null,
    }))

    const restored = loadSessionState('legacy-codex')
    expect(restored).not.toBeNull()
    expect(restored!.provider).toBe('codex')
    expect(restored!.providerSessionId).toBe('thread-realtime')
  })

  it('falls back to legacy provider column when provider_id is NULL', () => {
    getDbMock.mockReturnValue(mockDbWithSessionRow({
      title: 't', total_cost_usd: 0, context_tokens: 0,
      is_worktree: 0, git_branch: null, worktree_path: null,
      provider: 'codex', provider_id: null, api_provider_id: null,
    }))

    expect(loadSessionState('legacy-codex-2')!.provider).toBe('codex')
  })

  it('provider_id wins over a stale/mismatched legacy provider column', () => {
    getDbMock.mockReturnValue(mockDbWithSessionRow({
      title: 't', total_cost_usd: 0, context_tokens: 0,
      is_worktree: 0, git_branch: null, worktree_path: null,
      provider: 'claude', provider_id: 'codex-base', api_provider_id: null,
    }))

    expect(loadSessionState('mismatch')!.provider).toBe('codex')
  })

  it('defaults to claude only when both provider_id and provider are absent', () => {
    getDbMock.mockReturnValue(mockDbWithSessionRow({
      title: 't', total_cost_usd: 0, context_tokens: 0,
      is_worktree: 0, git_branch: null, worktree_path: null,
      provider: null, provider_id: null, api_provider_id: null,
    }))

    expect(loadSessionState('bare')!.provider).toBe('claude')
  })

  it('restores a legacy acp-base row as acp-grok even if the provider column is claude', () => {
    getDbMock.mockReturnValue(mockDbWithSessionRow({
      title: 't', total_cost_usd: 0, context_tokens: 0,
      is_worktree: 0, git_branch: null, worktree_path: null,
      provider: 'claude', provider_id: 'acp-base', api_provider_id: null, acp_agent_id: null,
    }))

    expect(loadSessionState('acp-mismatch')!.provider).toBe('acp-grok')
  })

  it('falls back to legacy provider=acp when provider_id is NULL', () => {
    getDbMock.mockReturnValue(mockDbWithSessionRow({
      title: 't', total_cost_usd: 0, context_tokens: 0,
      is_worktree: 0, git_branch: null, worktree_path: null,
      provider: 'acp', provider_id: null, api_provider_id: null, acp_agent_id: null,
    }))

    expect(loadSessionState('legacy-acp')!.provider).toBe('acp-grok')
  })

  it('restores acpAgentId from sessions.acp_agent_id', () => {
    getDbMock.mockReturnValue(mockDbWithSessionRow({
      title: 't', total_cost_usd: 0, context_tokens: 0,
      is_worktree: 0, git_branch: null, worktree_path: null,
      provider: 'acp', provider_id: 'acp-base', api_provider_id: null, acp_agent_id: 'opencode',
    }))

    const restored = loadSessionState('acp-agent')
    expect(restored!.provider).toBe('opencode')
    expect(restored!.acpAgentId).toBe('opencode')
  })
})
