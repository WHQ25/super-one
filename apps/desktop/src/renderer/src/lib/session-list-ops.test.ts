/** @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const listSessions = vi.fn()
const listProjects = vi.fn()

vi.stubGlobal('window', {
  environment: {
    listSessions,
    listProjects,
  },
})

const { listSessionsPage, listAllSessions, sessionsPageHasMore, connectionIdForProjectKey } =
  await import('./session-list-ops')

describe('session-list-ops', () => {
  beforeEach(() => {
    listSessions.mockReset()
    listProjects.mockReset()
  })

  it('connectionIdForProjectKey maps remote keys and local paths', () => {
    expect(connectionIdForProjectKey('/tmp/a')).toBe('local')
    expect(connectionIdForProjectKey('remote:conn-1:/work')).toBe('conn-1')
  })

  it('sessionsPageHasMore uses full-page convention', () => {
    expect(sessionsPageHasMore(new Array(30).fill({ sessionId: 'x' }), 30)).toBe(true)
    expect(sessionsPageHasMore(new Array(29).fill({ sessionId: 'x' }), 30)).toBe(false)
  })

  it('listSessionsPage for local uses environment.listSessions', async () => {
    listSessions.mockResolvedValueOnce([
      {
        sessionId: 's1',
        title: 'Hello',
        lastActiveAt: '2026-01-01T00:00:00.000Z',
        provider: 'claude',
        messageCount: 2,
      },
    ])
    const page = await listSessionsPage('/tmp/proj', { limit: 30, offset: 0 })
    expect(listSessions).toHaveBeenCalledWith('local', '/tmp/proj', { limit: 30, offset: 0 })
    expect(page).toHaveLength(1)
    expect(page[0]?.sessionId).toBe('s1')
    expect(page[0]?.title).toBe('Hello')
  })

  it('ignores preferred projectId for local (path is authoritative)', async () => {
    listSessions.mockResolvedValueOnce([])
    await listSessionsPage('/tmp/proj-b', {
      limit: 30,
      offset: 0,
      projectId: 'stale-uuid-from-project-a',
    })
    expect(listSessions).toHaveBeenCalledWith('local', '/tmp/proj-b', { limit: 30, offset: 0 })
  })

  it('preserves acpAgentId and providerSessionId from environment rows', async () => {
    const { mapEnvironmentSessionRow } = await import('./session-list-ops')
    const mapped = mapEnvironmentSessionRow({
      sessionId: 's1',
      title: 'ACP',
      lastActiveAt: '2026-01-01T00:00:00.000Z',
      provider: 'acp-grok',
      messageCount: 1,
      acpAgentId: 'cursor',
      providerSessionId: 'prov-123',
    })
    expect(mapped.acpAgentId).toBe('cursor')
    expect(mapped.providerSessionId).toBe('prov-123')
  })

  it('preserves tags and botSource from environment rows', async () => {
    const { mapEnvironmentSessionRow } = await import('./session-list-ops')
    const mapped = mapEnvironmentSessionRow({
      sessionId: 's1',
      title: 'Tagged',
      lastActiveAt: '2026-01-01T00:00:00.000Z',
      messageCount: 1,
      tags: ['ui', 'sidebar'],
      botSource: { botId: 'b1', name: 'CI Bot', avatar: { preset: 'visor', color: '#6366f1' } },
    })
    expect(mapped.tags).toEqual(['ui', 'sidebar'])
    expect(mapped.botSource).toEqual({ botId: 'b1', name: 'CI Bot', avatar: { preset: 'visor', color: '#6366f1' } })
  })

  it('mapEnvironmentSessionRecord normalizes getSession records and returns null for empty input', async () => {
    const { mapEnvironmentSessionRecord } = await import('./session-list-ops')
    expect(mapEnvironmentSessionRecord(null, 's1')).toBeNull()
    const mapped = mapEnvironmentSessionRecord(
      {
        sessionId: 'work-1',
        title: 'Fix CI',
        updatedAt: Date.parse('2026-02-01T12:00:00.000Z'),
        harnessId: 'claude',
        providerResume: 'claude-session:sdk-from-node',
        acpAgentId: null,
        isAutomation: true,
        automationId: 'auto-1',
        worktreePath: '/work/wt',
        isWorktree: true,
        gitBranch: 'fix/ci',
        tags: ['ci'],
        botSource: { botId: 'b1', name: 'CI Bot', avatar: { preset: 'orb', color: '#10b981' } },
        botControl: 'bot',
      },
      'work-1',
    )
    expect(mapped).toMatchObject({
      sessionId: 'work-1',
      title: 'Fix CI',
      lastActiveAt: '2026-02-01T12:00:00.000Z',
      provider: 'claude',
      providerSessionId: 'sdk-from-node',
      isAutomation: true,
      automationId: 'auto-1',
      worktreePath: '/work/wt',
      isWorktree: true,
      gitBranch: 'fix/ci',
      tags: ['ci'],
      botSource: { botId: 'b1', name: 'CI Bot', avatar: { preset: 'orb', color: '#10b981' } },
      botControl: 'bot',
    })
  })

  it('listSessionsPage for remote resolves projectId then lists', async () => {
    listProjects.mockResolvedValueOnce([
      { projectId: 'pid-1', path: '/work/app', name: 'app' },
    ])
    listSessions.mockResolvedValueOnce([
      {
        sessionId: 'rs1',
        title: 'Remote',
        lastActiveAt: '2026-01-01T00:00:00.000Z',
        provider: 'claude',
        messageCount: 0,
      },
    ])
    const page = await listSessionsPage('remote:conn-9:/work/app', {
      limit: 10,
      offset: 0,
    })
    expect(listProjects).toHaveBeenCalledWith('conn-9')
    expect(listSessions).toHaveBeenCalledWith('conn-9', 'pid-1', { limit: 10, offset: 0 })
    expect(page[0]?.sessionId).toBe('rs1')
  })

  it('listAllSessions pages with limit/offset until short page', async () => {
    listSessions
      .mockResolvedValueOnce(
        Array.from({ length: 2 }, (_, i) => ({
          sessionId: `p${i}`,
          title: `P${i}`,
          lastActiveAt: '2026-01-01T00:00:00.000Z',
          messageCount: 0,
        })),
      )
      .mockResolvedValueOnce([
        {
          sessionId: 'last',
          title: 'Last',
          lastActiveAt: '2026-01-01T00:00:00.000Z',
          messageCount: 0,
        },
      ])
    const all = await listAllSessions('/tmp/p', { pageSize: 2 })
    expect(listSessions).toHaveBeenNthCalledWith(1, 'local', '/tmp/p', { limit: 2, offset: 0 })
    expect(listSessions).toHaveBeenNthCalledWith(2, 'local', '/tmp/p', { limit: 2, offset: 2 })
    expect(all.map((s) => s.sessionId)).toEqual(['p0', 'p1', 'last'])
  })
})
