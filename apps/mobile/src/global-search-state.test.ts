import { describe, expect, it } from 'vitest'
import type { MobileEnvironmentBucket, MobileEnvironmentProject } from './multi-device-state'
import {
  availableScopes,
  buildGlobalSearchGroups,
  computeNameMatchIndices,
  countActiveFilters,
  createLruCache,
  findHighlightSegments,
  MAX_MULTI_PROJECT_FILE_SEARCH,
  meetsContentQueryThreshold,
  normalizeEnvironmentFilter,
  normalizeProjectFilter,
  parseGlobalSearchQuery,
  resolveEffectiveFilters,
  resolveTargetFileProjects,
  resolveTargetSessionEnvs,
  searchMobileBots,
  searchMobileSettingsCatalog,
  splitFilePath,
  stripInlineFlagsFromQuery,
} from './global-search-state'

function makeProject(
  envId: string,
  connId: string,
  path: string,
  name: string,
  opts: { isLocal?: boolean; projectId?: string; missing?: boolean } = {},
): MobileEnvironmentProject {
  const isLocalHost = opts.isLocal ?? connId === 'local'
  return {
    project: { path, name, projectId: opts.projectId ?? `pid-${name}`, ...(opts.missing ? { missing: true } : {}) },
    key: isLocalHost ? path : `remote:${connId}:${path}`,
    environmentId: envId,
    connectionId: connId,
    isLocalHost,
  }
}

function makeBucket(
  envId: string,
  connId: string,
  label: string,
  opts: {
    isLocal?: boolean
    connection?: MobileEnvironmentBucket['connection']
    projects?: MobileEnvironmentProject[]
    projectsStatus?: MobileEnvironmentBucket['projectsStatus']
    projectsError?: string
    capabilities?: Record<string, boolean>
  } = {},
): MobileEnvironmentBucket {
  const isLocalHost = opts.isLocal ?? connId === 'local'
  return {
    connectionId: connId,
    environmentId: envId,
    label,
    kind: isLocalHost ? 'local' : 'cli-node',
    connection: opts.connection ?? 'connected',
    activePath: null,
    isLocalHost,
    projectsStatus: opts.projectsStatus ?? 'ready',
    projects: opts.projects ?? [],
    ...(opts.projectsError ? { projectsError: opts.projectsError } : {}),
    ...(opts.capabilities ? { capabilities: opts.capabilities } : {}),
  }
}

const localApp = makeProject('env-local', 'local', '/work/app', 'app', { isLocal: true })
const localApi = makeProject('env-local', 'local', '/work/api', 'api', { isLocal: true })
const nodeWeb = makeProject('env-node', 'conn-node', '/srv/web', 'web')
const nodeApi = makeProject('env-node', 'conn-node', '/srv/api', 'api')
const offlineRepo = makeProject('env-off', 'conn-off', '/srv/off', 'off')

const buckets: MobileEnvironmentBucket[] = [
  makeBucket('env-local', 'local', 'Mac Studio', { isLocal: true, projects: [localApp, localApi] }),
  makeBucket('env-node', 'conn-node', 'Linux Node', { projects: [nodeWeb, nodeApi], capabilities: { 'session.archive': true } }),
  makeBucket('env-off', 'conn-off', 'Offline Box', { connection: 'offline', projects: [offlineRepo] }),
]

describe('parseGlobalSearchQuery', () => {
  it('parses -e, --env, -p, --project flags with spaces, equals, commas, and quotes', () => {
    const parsed = parseGlobalSearchQuery('auth -e local,"Linux Node" --project=app,api login')
    expect(parsed.textQuery).toBe('auth login')
    expect(parsed.envTokens).toEqual(['local', 'Linux Node'])
    expect(parsed.projectTokens).toEqual(['app', 'api'])
    expect(parsed.hasEnvFlag).toBe(true)
    expect(parsed.hasProjectFlag).toBe(true)
  })

  it('handles trailing bare flags without consuming subsequent flags', () => {
    const parsed = parseGlobalSearchQuery('-e -p app query')
    expect(parsed.envTokens).toEqual([])
    expect(parsed.projectTokens).toEqual(['app'])
    expect(parsed.textQuery).toBe('query')
  })

  it('strips inline flags cleanly by kind', () => {
    expect(stripInlineFlagsFromQuery('auth -e local -p app', 'env')).toBe('auth -p app')
    expect(stripInlineFlagsFromQuery('auth -e local -p app', 'project')).toBe('auth -e local')
    expect(stripInlineFlagsFromQuery('auth -e local -p app', 'all')).toBe('auth')
  })
})

describe('resolveEffectiveFilters', () => {
  it('merges inline flags with filter sheet selections', () => {
    const eff = resolveEffectiveFilters('bug -e "Linux Node" -p web', ['env-local'], 'default', buckets)
    expect(eff.textQuery).toBe('bug')
    expect(eff.environmentFilter).toEqual(['env-local', 'env-node'])
    expect(eff.projectFilter).toEqual([nodeWeb.key])
    expect(eff.filterUnmatched).toBe(false)
  })

  it('marks filterUnmatched when flag tokens match no known environment or project', () => {
    const effEnv = resolveEffectiveFilters('bug -e nonexistent', 'all', 'default', buckets)
    expect(effEnv.envUnmatched).toBe(true)
    expect(effEnv.filterUnmatched).toBe(true)

    const effProj = resolveEffectiveFilters('bug -p unknown-repo', 'all', 'default', buckets)
    expect(effProj.projectUnmatched).toBe(true)
    expect(effProj.filterUnmatched).toBe(true)
  })

  it('scopes -p matching to active environments', () => {
    const eff = resolveEffectiveFilters('route -e "Linux Node" -p api', 'all', 'default', buckets)
    expect(eff.projectFilter).toEqual([nodeApi.key])
  })
})

describe('resolveTargetSessionEnvs and resolveTargetFileProjects', () => {
  it('excludes offline and unreachable environments', () => {
    const unreachable = makeBucket('env-drop', 'conn-drop', 'Dropped', {
      connection: 'connected',
      projectsStatus: 'error',
      projectsError: 'Error: environment is not connected',
    })
    const targets = resolveTargetSessionEnvs([...buckets, unreachable], 'all', 'default', localApp.key)
    expect(targets.map((t) => t.bucket.environmentId)).toEqual(['env-local', 'env-node'])
  })

  it('resolves project-specific session targets per environment', () => {
    const targets = resolveTargetSessionEnvs(buckets, 'all', [localApp.key, nodeWeb.key], localApp.key)
    expect(targets).toEqual([
      { bucket: buckets[0], hostPaths: ['/work/app'] },
      { bucket: buckets[1], hostPaths: ['/srv/web'] },
    ])
  })

  it('defaults file search to current project when env filter is all, and caps at 6 when scoped', () => {
    const defaultFiles = resolveTargetFileProjects(buckets, 'all', 'default', localApi.key)
    expect(defaultFiles.map((p) => p.key)).toEqual([localApi.key])

    const manyProjects = Array.from({ length: 9 }, (_, i) =>
      makeProject('env-local', 'local', `/work/p${i}`, `p${i}`, { isLocal: true }),
    )
    const manyBuckets = [makeBucket('env-local', 'local', 'Mac', { isLocal: true, projects: manyProjects })]
    const scopedFiles = resolveTargetFileProjects(manyBuckets, ['env-local'], 'default', manyProjects[5]!.key)
    expect(scopedFiles).toHaveLength(MAX_MULTI_PROJECT_FILE_SEARCH)
    expect(scopedFiles[0]!.key).toBe(manyProjects[5]!.key)
  })

  it('returns empty targets when filterUnmatched is true', () => {
    expect(resolveTargetSessionEnvs(buckets, 'all', 'default', localApp.key, true)).toEqual([])
    expect(resolveTargetFileProjects(buckets, 'all', 'default', localApp.key, true)).toEqual([])
  })
})

describe('query helpers, highlights, LRU, catalog, and grouping', () => {
  it('checks content query threshold for ASCII and non-ASCII queries', () => {
    expect(meetsContentQueryThreshold('')).toBe(false)
    expect(meetsContentQueryThreshold('a')).toBe(false)
    expect(meetsContentQueryThreshold('ab')).toBe(true)
    expect(meetsContentQueryThreshold('中')).toBe(true)
  })

  it('splits file paths and remaps filename highlight indices', () => {
    expect(splitFilePath('src/ui/search.tsx')).toEqual({ name: 'search.tsx', parentDir: 'src/ui' })
    expect(splitFilePath('README.md')).toEqual({ name: 'README.md', parentDir: '' })
    expect(computeNameMatchIndices('src/ui/search.tsx', [0, 7, 8, 9])).toEqual([0, 1, 2])
  })

  it('computes highlight segments from query or explicit indices', () => {
    expect(findHighlightSegments('Fix search inset', 'search')).toEqual([
      { text: 'Fix ', matched: false },
      { text: 'search', matched: true },
      { text: ' inset', matched: false },
    ])
    expect(findHighlightSegments('index.ts', '', [0, 1, 6, 7])).toEqual([
      { text: 'in', matched: true },
      { text: 'dex.', matched: false },
      { text: 'ts', matched: true },
    ])
  })

  it('evicts oldest entries past capacity and clears cleanly in LRU cache', () => {
    const cache = createLruCache<number>(2)
    cache.set('a', 1)
    cache.set('b', 2)
    expect(cache.get('a')).toBe(1)
    cache.set('c', 3)
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('a')).toBe(1)
    expect(cache.size).toBe(2)
    cache.clear()
    expect(cache.size).toBe(0)
  })

  it('matches settings and bots and orders result groups identically to desktop', () => {
    const settings = searchMobileSettingsCatalog('theme', (s) => s)
    expect(settings[0]?.settingId).toBe('appearance')

    const bots = searchMobileBots('helper', [{ id: 'b1', name: 'Code Helper', description: 'Reviews PRs' }])
    expect(bots).toHaveLength(1)

    const groups = buildGlobalSearchGroups({
      scope: 'all',
      botsEnabled: true,
      sessionTitles: [{ kind: 'session-title', key: 'st1', sessionId: 's1', title: 'T', folderPath: '/p', folderName: 'p', environmentId: 'e1', connectionId: 'local', environmentLabel: 'Mac', row: { sessionId: 's1', title: 'T' } }],
      sessionContents: [{ kind: 'session-content', key: 'sc1', sessionId: 's1', title: 'T', folderPath: '/p', folderName: 'p', environmentId: 'e1', connectionId: 'local', environmentLabel: 'Mac', messageId: 'm1', role: 'user', snippet: 'hi', createdAt: '', row: { sessionId: 's1', title: 'T' } }],
      files: [{ kind: 'file', key: 'f1', path: 'a.ts', name: 'a.ts', parentDir: '', isDirectory: false, matchIndices: [], projectKey: '/p', projectPath: '/p', projectName: 'p', environmentId: 'e1', connectionId: 'local', environmentLabel: 'Mac' }],
      bots,
      settings,
    })
    expect(groups.map((g) => g.id)).toEqual(['sessions', 'session-content', 'files', 'bots', 'settings'])
    expect(availableScopes(false)).toEqual(['all', 'sessions', 'files', 'settings'])
    expect(availableScopes(true)).toEqual(['all', 'sessions', 'files', 'settings', 'bots'])
  })

  it('normalizes filters and counts active filters accurately', () => {
    expect(normalizeEnvironmentFilter('all')).toBe('all')
    expect(normalizeEnvironmentFilter(['e1', 'e1', 'all'])).toEqual(['e1'])
    expect(normalizeProjectFilter('current')).toBe('current')
    expect(normalizeProjectFilter(['/a', '/a'])).toEqual(['/a'])
    expect(countActiveFilters(['e1', 'e2'], ['/a'], '/a')).toEqual({ envCount: 2, projectCount: 1, total: 3 })
    expect(countActiveFilters('all', 'current', '/a')).toEqual({ envCount: 0, projectCount: 1, total: 1 })
  })
})
