import { describe, expect, it, vi } from 'vitest'
import type { RelayClient } from '@superone/relay-client'
import type { MobileEnvironmentBucket, MobileEnvironmentProject } from '../multi-device-state'
import {
  decodeArchiveHitsPayload,
  parseSessionArchiveHits,
  searchFilesAcrossProjects,
  searchSessionContentAcrossEnvs,
  searchSessionTitlesAcrossEnvs,
} from './global-search-data'

function makeProject(envId: string, connId: string, path: string, name: string, projectId: string, isLocalHost: boolean): MobileEnvironmentProject {
  return {
    project: { path, name, projectId },
    key: isLocalHost ? path : `remote:${connId}:${path}`,
    environmentId: envId,
    connectionId: connId,
    isLocalHost,
  }
}

const localProj = makeProject('env-local', 'local', '/work/app', 'app', 'proj-local', true)
const remoteProj = makeProject('env-remote', 'conn-1', '/srv/api', 'api', 'proj-remote', false)
const remoteProj2 = makeProject('env-remote', 'conn-1', '/srv/web', 'web', 'proj-remote-2', false)

const localBucket: MobileEnvironmentBucket = {
  connectionId: 'local',
  environmentId: 'env-local',
  label: 'MacBook',
  kind: 'local',
  connection: 'connected',
  activePath: null,
  isLocalHost: true,
  projectsStatus: 'ready',
  projects: [localProj],
}

const remoteBucket: MobileEnvironmentBucket = {
  connectionId: 'conn-1',
  environmentId: 'env-remote',
  label: 'Build Server',
  kind: 'cli-node',
  connection: 'connected',
  activePath: 'relay',
  isLocalHost: false,
  projectsStatus: 'ready',
  projects: [remoteProj, remoteProj2],
  capabilities: { 'session.archive': true },
}

const offlineBucket: MobileEnvironmentBucket = {
  connectionId: 'conn-off',
  environmentId: 'env-off',
  label: 'Offline Box',
  kind: 'cli-node',
  connection: 'offline',
  activePath: null,
  isLocalHost: false,
  projectsStatus: 'idle',
  projects: [],
  capabilities: { 'session.archive': true },
}

function makeClient(
  rpcImpl: (method: string, payload?: unknown, options?: Record<string, unknown>) => Promise<unknown>,
): RelayClient {
  return {
    environmentId: 'env-local',
    rpc: vi.fn(rpcImpl),
    resolveProject: vi.fn(async (key: string) => ({ environmentId: 'env-local', projectId: `resolved:${key}` })),
  } as unknown as RelayClient
}

describe('decodeArchiveHitsPayload and parseSessionArchiveHits', () => {
  it('decodes TOON object-list, TOON tabular, and JSON payloads', () => {
    const toonList = [
      'environmentId: env-remote',
      'allProjects: true',
      'query: deploy',
      'count: 2',
      'hits[2]:',
      '  - sessionId: s1',
      '    title: "Deploy, prod"',
      '    harness: codex',
      '    projectId: proj-remote',
      '    messageId: m1',
      '    role: assistant',
      '    createdAt: "2026-12-01T12:00:00.000Z"',
      '    snippet: "Deploy succeeded, cluster ready"',
      '    tags[1]: ops',
      '  - sessionId: s2',
      '    title: Web build',
      '    harness: claude',
      '    projectId: proj-remote-2',
      '    messageId: m2',
      '    role: user',
      '    createdAt: "2026-12-01T11:00:00.000Z"',
      '    snippet: Run deploy script',
      '    tags: []',
    ].join('\n')

    const parsed = parseSessionArchiveHits({ content: [{ type: 'text', text: toonList }] }, remoteBucket)
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toMatchObject({
      sessionId: 's1',
      title: 'Deploy, prod',
      folderPath: 'remote:conn-1:/srv/api',
      folderName: 'api',
      environmentId: 'env-remote',
      messageId: 'm1',
      role: 'assistant',
    })

    const filtered = parseSessionArchiveHits({ content: [{ type: 'text', text: toonList }] }, remoteBucket, ['/srv/web'])
    expect(filtered.map((h) => h.sessionId)).toEqual(['s2'])

    const tabular = 'hits[1]{sessionId,title,projectId,messageId,role,snippet}:\n  s3,"Tab, row",proj-remote,m3,user,"Found it"'
    expect(decodeArchiveHitsPayload(tabular)).toEqual([
      { sessionId: 's3', title: 'Tab, row', projectId: 'proj-remote', messageId: 'm3', role: 'user', snippet: 'Found it' },
    ])

    const json = JSON.stringify({ hits: [{ sessionId: 's4', title: 'Json', projectId: 'proj-remote', messageId: 'm4', role: 'user', snippet: 'hello' }] })
    expect(parseSessionArchiveHits({ content: [{ type: 'text', text: json }] }, remoteBucket)).toHaveLength(1)
  })
})

describe('multi-device search data fan-out', () => {
  it('fans out session title searches across connected environments and skips offline ones', async () => {
    const client = makeClient(async (method, _payload, options) => {
      if (method === 'sessionList.search') {
        return { sessions: [{ sessionId: 'loc-1', title: 'Local auth', projectPath: '/work/app', projectName: 'app' }] }
      }
      if (method === 'session.searchTitle' && options?.environmentId === 'env-remote') {
        return [{ sessionId: 'rem-1', title: 'Remote auth', projectPath: '/srv/api', projectName: 'api' }]
      }
      return []
    })

    const res = await searchSessionTitlesAcrossEnvs(
      client,
      [
        { bucket: localBucket, hostPaths: undefined },
        { bucket: remoteBucket, hostPaths: undefined },
        { bucket: offlineBucket, hostPaths: undefined },
      ],
      'auth',
    )
    expect(res.items.map((item) => [item.environmentId, item.sessionId])).toEqual([
      ['env-local', 'loc-1'],
      ['env-remote', 'rem-1'],
    ])
    expect(client.rpc).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), { environmentId: 'env-off' })
    expect(client.rpc).toHaveBeenCalledWith('sessionList.search', expect.objectContaining({ matchTags: true }), expect.anything())
    expect(client.rpc).toHaveBeenCalledWith('session.searchTitle', expect.objectContaining({ matchTags: true }), { environmentId: 'env-remote' })
  })

  it('gates session content search on session.archive capability and swallows not_found errors', async () => {
    const client = makeClient(async (method, payload, options) => {
      if (method === 'session.archive' && options?.environmentId === 'env-remote') {
        expect(payload).toEqual({
          tool: 'session_search',
          args: { query: 'deploy', projectId: 'proj-remote', limit: 12 },
        })
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              hits: [{ sessionId: 's1', title: 'Release', projectId: 'proj-remote', messageId: 'm9', role: 'assistant', snippet: 'deploy complete', createdAt: '2026-12-01T12:00:00Z' }],
            }),
          }],
        }
      }
      throw Object.assign(new Error('not_found'), { code: 'not_found' })
    })

    const hits = await searchSessionContentAcrossEnvs(
      client,
      [
        { bucket: localBucket, hostPaths: undefined },
        { bucket: remoteBucket, hostPaths: ['/srv/api'] },
        { bucket: offlineBucket, hostPaths: undefined },
      ],
      'deploy',
    )
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ sessionId: 's1', messageId: 'm9', environmentId: 'env-remote' })
    expect(client.rpc).toHaveBeenCalledTimes(1)
  })

  it('searches local files via files.search and remote files/folders via workspace.listFiles with fuzzy ranking', async () => {
    const client = makeClient(async (method, payload, options) => {
      if (method === 'files.search' && options?.environmentId === 'env-local') {
        expect(payload).toEqual({ projectId: 'proj-local', query: 'router', limit: 15 })
        return { results: [{ path: 'app/router.tsx', isDirectory: false, score: 250, matchIndices: [4, 5, 6, 7, 8, 9] }] }
      }
      if (method === 'workspace.listFiles' && options?.environmentId === 'env-remote') {
        expect(payload).toEqual({ projectId: 'proj-remote', maxFiles: 2000 })
        return {
          files: [
            { path: 'README.md', isDirectory: false },
            { path: 'src/router', isDirectory: true },
            { path: 'src/router/index.ts', isDirectory: false },
            { path: 'src/router.ts', isDirectory: false },
          ],
        }
      }
      return []
    })

    const files = await searchFilesAcrossProjects(
      client,
      [localBucket, remoteBucket],
      [localProj, remoteProj],
      'router',
    )
    expect(files.map((f) => [f.environmentId, f.path, f.isDirectory])).toEqual([
      ['env-local', 'app/router.tsx', false],
      ['env-remote', 'src/router', true],
      ['env-remote', 'src/router.ts', false],
      ['env-remote', 'src/router/index.ts', false],
    ])
    expect(files[0]).toMatchObject({ name: 'router.tsx', parentDir: 'app', matchIndices: [0, 1, 2, 3, 4, 5] })
    expect(files[1]).toMatchObject({ name: 'router', parentDir: 'src', isDirectory: true, matchIndices: [0, 1, 2, 3, 4, 5] })
    expect(client.rpc).not.toHaveBeenCalledWith('workspace.search', expect.anything(), expect.anything())
  })

  it('falls back to workspace.search when workspace.listFiles is unserved on a remote host', async () => {
    const client = makeClient(async (method, payload, options) => {
      if (method === 'workspace.listFiles' && options?.environmentId === 'env-remote') {
        throw Object.assign(new Error('unknown method: workspace.listFiles'), { code: 'not_found' })
      }
      if (method === 'workspace.search' && options?.environmentId === 'env-remote') {
        expect(payload).toEqual({ projectId: 'proj-remote', query: 'router' })
        return [
          { path: 'src/router.ts', line: 12, preview: 'export function router()' },
          { path: 'src/router.ts', line: 45, preview: 'router.use()' },
        ]
      }
      return []
    })

    const files = await searchFilesAcrossProjects(client, [remoteBucket], [remoteProj], 'router')
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({ name: 'router.ts', parentDir: 'src', environmentId: 'env-remote', line: 12 })
  })
})
