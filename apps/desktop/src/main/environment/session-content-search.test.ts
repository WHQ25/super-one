import { describe, expect, it } from 'vitest'
import { encode as toonEncode } from '@toon-format/toon'
import { parseRemoteSessionContentHits } from './session-content-search'

describe('parseRemoteSessionContentHits', () => {
  const projects = [
    { projectId: 'p1', path: '/srv/api', name: 'api' },
    { projectId: 'p2', path: '/srv/web', name: 'web' },
  ]

  it('decodes TOON session_search output and maps remote project keys', () => {
    const encoded = toonEncode({
      environmentId: 'node-1',
      allProjects: true,
      query: 'deploy',
      count: 2,
      hits: [
        {
          sessionId: 's1',
          title: 'Deploy pipeline',
          harness: 'codex',
          acpAgentId: null,
          projectId: 'p1',
          messageId: 'm1',
          role: 'assistant',
          createdAt: '2026-12-01T12:00:00.000Z',
          snippet: 'Deploy succeeded on production cluster',
          tags: [],
        },
        {
          sessionId: 's2',
          title: 'Frontend build',
          harness: 'claude',
          acpAgentId: null,
          projectId: 'p2',
          messageId: 'm2',
          role: 'user',
          createdAt: '2026-12-01T11:00:00.000Z',
          snippet: 'Run deploy script for web',
          tags: [],
        },
      ],
    })

    const hits = parseRemoteSessionContentHits(
      { content: [{ type: 'text', text: encoded }] },
      'conn-1',
      projects,
    )
    expect(hits).toHaveLength(2)
    expect(hits[0]).toMatchObject({
      sessionId: 's1',
      folderPath: 'remote:conn-1:/srv/api',
      folderName: 'api',
      provider: 'codex',
      role: 'assistant',
    })

    const filtered = parseRemoteSessionContentHits(
      { content: [{ type: 'text', text: encoded }] },
      'conn-1',
      projects,
      ['/srv/web'],
    )
    expect(filtered.map((h) => h.sessionId)).toEqual(['s2'])
  })

  it('returns empty list on archive errors or invalid payloads', () => {
    expect(parseRemoteSessionContentHits({ content: [{ type: 'text', text: 'err' }], isError: true }, 'c1', projects)).toEqual([])
    expect(parseRemoteSessionContentHits(null, 'c1', projects)).toEqual([])
  })
})
