import { describe, expect, it } from 'vitest'
import type { EnvironmentListItem } from '@superone/shared/environment/client-view'
import {
  applyEnvironmentHarnessOptions,
  applyEnvironmentProjectsError,
  applyEnvironmentProjectsLoading,
  applyEnvironmentProjectsSuccess,
  canLoadBucketProjects,
  applyMutedEnvironments,
  computeRemoteFeedDiff,
  environmentProjectKey,
  findBucketForProjectKey,
  findProjectByKey,
  isBucketUnreachable,
  isRemoteUnreachableError,
  mobileEnvironmentConnectionOf,
  mobileEnvironmentKindOf,
  multiHostChromeVisible,
  normalizeEnvironmentBuckets,
  normalizedRepoOrigin,
  parseEnvironmentProjectKey,
  partitionEnvironmentBuckets,
  projectFocusMatches,
  parseMutedEnvironments,
  reconcileActiveEnvironmentId,
  toEnvironmentProjects,
  type MobileEnvironmentBucket,
} from './multi-device-state'

function envItem(overrides: Partial<EnvironmentListItem> = {}): EnvironmentListItem {
  return {
    connectionId: 'conn-1',
    environmentId: 'env-1',
    label: 'Work Linux',
    kind: 'remote',
    state: 'connected',
    endpointProfiles: [],
    ...overrides,
  }
}

describe('multi-device-state', () => {
  it('derives environment kind matching desktop rules', () => {
    expect(mobileEnvironmentKindOf({ kind: 'local' })).toBe('local')
    expect(mobileEnvironmentKindOf({ kind: 'remote', installationProfile: 'local-electron' })).toBe('remote-desktop')
    expect(mobileEnvironmentKindOf({ kind: 'remote', installationProfile: 'systemd-user' })).toBe('cli-node')
    expect(mobileEnvironmentKindOf({ kind: 'remote' })).toBe('cli-node')
  })

  it('derives connection status where offline wins over needs-upgrade', () => {
    expect(mobileEnvironmentConnectionOf({ state: 'connected', desired: false })).toBe('offline')
    expect(mobileEnvironmentConnectionOf({ state: 'disconnected', nodeUpgrade: { currentVersion: '0.1', requiredVersion: '0.2' } as never })).toBe('offline')
    expect(mobileEnvironmentConnectionOf({ state: 'offline' })).toBe('offline')
    expect(mobileEnvironmentConnectionOf({ state: 'blocked' })).toBe('offline')
    expect(mobileEnvironmentConnectionOf({ state: 'connected', nodeUpgrade: { currentVersion: '0.1', requiredVersion: '0.2' } as never })).toBe('needs-upgrade')
    expect(mobileEnvironmentConnectionOf({ state: 'synchronizing' })).toBe('connected')
    expect(mobileEnvironmentConnectionOf({ state: 'connecting' })).toBe('connecting')
    expect(mobileEnvironmentConnectionOf({ state: 'available' })).toBe('connecting')
  })

  it('detects unreachable socket errors', () => {
    expect(isRemoteUnreachableError('not connected')).toBe(true)
    expect(isRemoteUnreachableError('Error: environment is not connected')).toBe(true)
    expect(isRemoteUnreachableError('permission denied')).toBe(false)
    expect(isBucketUnreachable({ connection: 'connected', projectsStatus: 'error', projectsError: 'not connected' })).toBe(true)
    expect(isBucketUnreachable({ connection: 'offline', projectsStatus: 'error', projectsError: 'not connected' })).toBe(false)
  })

  it('normalizes buckets in the host order, deduplicates, and extracts capabilities', () => {
    const items: EnvironmentListItem[] = [
      envItem({
        connectionId: 'conn-remote',
        environmentId: 'env-remote',
        label: 'Build Box',
        kind: 'remote',
        state: 'connected',
        activePath: 'lan',
        platform: { os: 'linux', arch: 'x64' },
        capabilities: {
          methods: ['session.searchTitle', 'session.archive', 'workspace.search', 'git.clone'],
          harnessIds: ['claude'],
          coldSessionResume: true,
          turnReattach: false,
          hostActionV1: false,
        },
      }),
      envItem({
        connectionId: 'local',
        environmentId: 'env-local',
        label: 'MacBook Pro',
        kind: 'local',
        state: 'connected',
        installationProfile: 'local-electron',
        platform: { os: 'darwin', arch: 'arm64' },
      }),
      envItem({
        connectionId: 'conn-remote-dup',
        environmentId: 'env-remote',
        label: 'Duplicate',
      }),
    ]

    const buckets = normalizeEnvironmentBuckets(items, 'env-local', 'This Mac')
    expect(buckets).toHaveLength(2)
    expect(buckets[1]!.environmentId).toBe('env-local')
    expect(buckets[1]!.isLocalHost).toBe(true)
    expect(buckets[1]!.kind).toBe('local')
    expect(buckets[1]!.activePath).toBeNull()
    expect(buckets[0]!.environmentId).toBe('env-remote')
    expect(buckets[0]!.isLocalHost).toBe(false)
    expect(buckets[0]!.kind).toBe('cli-node')
    expect(buckets[0]!.activePath).toBe('lan')
    expect(buckets[0]!.platform).toBe('linux')
    expect(buckets[0]!.capabilities?.['session.archive']).toBe(true)
    expect(buckets[0]!.capabilities?.['git.clone']).toBe(true)
  })

  it("lists a node's advertised harnesses and leaves the desktop's to its own list", () => {
    const caps = (harnessIds: string[]) => ({ methods: [], harnessIds, coldSessionResume: false, turnReattach: false, hostActionV1: false }) as never
    const [local, node, legacy, undescribed] = normalizeEnvironmentBuckets([
      envItem({ connectionId: 'local', environmentId: 'env-local', kind: 'local', capabilities: caps(['claude']) }),
      envItem({ environmentId: 'env-node', capabilities: caps(['dsh', 'codex']) }),
      envItem({ connectionId: 'conn-2', environmentId: 'env-legacy', capabilities: caps(['acp']) }),
      envItem({ connectionId: 'conn-3', environmentId: 'env-new' }),
    ], 'env-local', 'This Mac')
    expect(local!.harnessOptions).toBeUndefined()
    expect(node!.harnessOptions?.map((option) => option.key)).toEqual(['codex', 'dsh'])
    expect(legacy!.harnessOptions?.map((option) => option.provider)).toEqual(['acp-grok'])
    expect(undescribed!.harnessOptions).toBeUndefined()
  })

  it('takes fresh harnesses without touching projects, and keeps unchanged buckets', () => {
    const codex = { key: 'codex', provider: 'codex', acpAgentId: null, label: 'Codex' } as const
    const claude = { key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude Code' } as const
    const node = { ...normalizeEnvironmentBuckets([envItem()], null, 'Mac')[0]!, projectsStatus: 'ready' as const, harnessOptions: [codex] }
    const buckets = [node]
    expect(applyEnvironmentHarnessOptions(buckets, [{ ...node, projects: [], harnessOptions: [codex] }])).toBe(buckets)
    const [next] = applyEnvironmentHarnessOptions(buckets, [{ ...node, projectsStatus: 'idle', harnessOptions: [claude, codex] }])
    expect(next!.harnessOptions).toEqual([claude, codex])
    expect(next!.projectsStatus).toBe('ready')
  })

  it('synthesizes a fallback local bucket when environment list is empty', () => {
    const buckets = normalizeEnvironmentBuckets([], 'env-local', 'My Desktop')
    expect(buckets).toHaveLength(1)
    expect(buckets[0]!.label).toBe('My Desktop')
    expect(buckets[0]!.isLocalHost).toBe(true)
    expect(multiHostChromeVisible(buckets)).toBe(false)
  })

  it('computes multiHostChromeVisible and partitions live vs offline buckets', () => {
    const local: MobileEnvironmentBucket = {
      connectionId: 'local',
      environmentId: 'env-local',
      label: 'Mac',
      kind: 'local',
      connection: 'connected',
      activePath: null,
      isLocalHost: true,
      projectsStatus: 'ready',
      projects: [],
    }
    const onlineRemote: MobileEnvironmentBucket = {
      connectionId: 'c1',
      environmentId: 'env-1',
      label: 'Linux',
      kind: 'cli-node',
      connection: 'connected',
      activePath: 'relay',
      isLocalHost: false,
      projectsStatus: 'ready',
      projects: [],
    }
    const unreachableRemote: MobileEnvironmentBucket = {
      connectionId: 'c2',
      environmentId: 'env-2',
      label: 'Server',
      kind: 'cli-node',
      connection: 'connected',
      activePath: 'relay',
      isLocalHost: false,
      projectsStatus: 'error',
      projectsError: 'Error: not connected',
      projects: [],
    }
    const offlineRemote: MobileEnvironmentBucket = {
      connectionId: 'c3',
      environmentId: 'env-3',
      label: 'Desk',
      kind: 'remote-desktop',
      connection: 'offline',
      activePath: null,
      isLocalHost: false,
      projectsStatus: 'idle',
      projects: [],
    }

    expect(multiHostChromeVisible([local])).toBe(false)
    expect(multiHostChromeVisible([local, offlineRemote])).toBe(true)
    expect(multiHostChromeVisible([onlineRemote])).toBe(true)

    const { live, offline } = partitionEnvironmentBuckets([onlineRemote, offlineRemote, local, unreachableRemote])
    expect(live.map((b) => b.environmentId)).toEqual(['env-1', 'env-local'])
    expect(offline.map((b) => b.environmentId)).toEqual(['env-3', 'env-2'])
  })

  it('builds and parses local and remote project keys', () => {
    expect(environmentProjectKey('local', '/repo/app', true)).toBe('/repo/app')
    expect(environmentProjectKey('conn-1', '/srv/app', false)).toBe('remote:conn-1:/srv/app')
    expect(parseEnvironmentProjectKey('/repo/app')).toEqual({ connectionId: 'local', path: '/repo/app', isLocalHost: true })
    expect(parseEnvironmentProjectKey('remote:conn-1:/srv/app')).toEqual({ connectionId: 'conn-1', path: '/srv/app', isLocalHost: false })
  })

  it('matches project focus across devices by normalized git origin and falls back to exact path', () => {
    const localBucket: MobileEnvironmentBucket = {
      connectionId: 'local',
      environmentId: 'env-local',
      label: 'Mac',
      kind: 'local',
      connection: 'connected',
      activePath: null,
      isLocalHost: true,
      projectsStatus: 'ready',
      projects: [],
    }
    const remoteBucket: MobileEnvironmentBucket = {
      connectionId: 'c1',
      environmentId: 'env-remote',
      label: 'Linux',
      kind: 'cli-node',
      connection: 'connected',
      activePath: 'lan',
      isLocalHost: false,
      projectsStatus: 'ready',
      projects: [],
    }

    localBucket.projects = toEnvironmentProjects(localBucket, [
      { projectId: 'p1', path: '/Users/me/super-one', name: 'super-one', repoIdentity: 'git:git@github.com:Org/Super-One.git' },
      { projectId: 'p2', path: '/Users/me/notes', name: 'notes', repoIdentity: null },
    ])
    remoteBucket.projects = toEnvironmentProjects(remoteBucket, [
      { projectId: 'p3', path: '/home/dev/super-one', name: 'super-one', repoIdentity: 'git:https://github.com/org/super-one' },
      { projectId: 'p4', path: '/home/dev/notes', name: 'notes', repoIdentity: null },
    ])

    const buckets = [remoteBucket, localBucket]
    expect(normalizedRepoOrigin(localBucket.projects[0]!.project)).toBe('github.com/org/super-one')

    const repoMatches = projectFocusMatches(buckets, 'remote:c1:/home/dev/super-one')
    expect(repoMatches.map((m) => m.key)).toEqual(['remote:c1:/home/dev/super-one', '/Users/me/super-one'])

    const nonGitMatches = projectFocusMatches(buckets, '/Users/me/notes')
    expect(nonGitMatches.map((m) => m.key)).toEqual(['/Users/me/notes'])

    expect(findProjectByKey(buckets, 'remote:c1:/home/dev/super-one')?.environmentId).toBe('env-remote')
    expect(findBucketForProjectKey(buckets, 'remote:c1:/home/dev/unknown')?.environmentId).toBe('env-remote')
    expect(findBucketForProjectKey(buckets, '/Users/me/unknown')?.environmentId).toBe('env-local')
  })

  it('updates bucket project load states, active environment reconciliation, and remote feed diff', () => {
    const initial = normalizeEnvironmentBuckets([
      envItem({ connectionId: 'local', environmentId: 'env-local', kind: 'local', label: 'Mac' }),
      envItem({ connectionId: 'c1', environmentId: 'env-1', kind: 'remote', state: 'connected', label: 'Node 1' }),
      envItem({ connectionId: 'c2', environmentId: 'env-2', kind: 'remote', state: 'offline', label: 'Node 2' }),
    ], 'env-local')

    expect(canLoadBucketProjects(initial[1]!)).toBe(true)
    expect(canLoadBucketProjects(initial[2]!)).toBe(false)

    const loading = applyEnvironmentProjectsLoading(initial, 'env-1')
    expect(loading[1]!.projectsStatus).toBe('loading')

    const ready = applyEnvironmentProjectsSuccess(loading, 'env-1', [
      { projectId: 'p1', path: '/srv/a', name: 'a' },
    ])
    expect(ready[1]!.projectsStatus).toBe('ready')
    expect(ready[1]!.projects[0]!.key).toBe('remote:c1:/srv/a')

    const errored = applyEnvironmentProjectsError(ready, 'env-1', 'timeout')
    expect(errored[1]!.projectsStatus).toBe('error')
    expect(errored[1]!.projectsError).toBe('timeout')

    expect(reconcileActiveEnvironmentId(ready, 'env-1', 'env-local')).toBe('env-1')
    expect(reconcileActiveEnvironmentId(ready, 'env-gone', 'env-local')).toBe('env-local')
    expect(reconcileActiveEnvironmentId(ready, null, null)).toBe('env-local')

    const diff = computeRemoteFeedDiff(new Set(['env-old']), ready)
    expect(diff).toEqual({ toFollow: ['env-1'], toStop: ['env-old'] })

    // A host switched off on this phone reads as offline everywhere downstream.
    const muted = applyMutedEnvironments(ready, new Set(['env-1', 'env-local']))
    expect(muted[1]).toMatchObject({ muted: true, connection: 'offline' })
    expect(muted.find((bucket) => bucket.isLocalHost)?.muted).toBeUndefined()
    expect(canLoadBucketProjects(muted[1]!)).toBe(false)
    expect(partitionEnvironmentBuckets(muted).offline.map((bucket) => bucket.environmentId)).toContain('env-1')
    expect(computeRemoteFeedDiff(new Set(['env-1']), muted)).toEqual({ toFollow: [], toStop: ['env-1'] })
    expect(reconcileActiveEnvironmentId(muted, 'env-1', null)).toBe('env-local')
    expect(applyMutedEnvironments(ready, new Set())).toBe(ready)
  })

  it('reads the stored muted set defensively', () => {
    expect([...parseMutedEnvironments('["env-1","",3]')]).toEqual(['env-1'])
    expect(parseMutedEnvironments('{oops').size).toBe(0)
    expect(parseMutedEnvironments(null).size).toBe(0)
  })
})
