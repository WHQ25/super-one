import { describe, expect, it, vi } from 'vitest'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import {
  deriveActiveEnvironmentBucket,
  resolveEnvironmentCacheScope,
  resolveEnvironmentProjectTarget,
  routeAddProjectCall,
} from './multi-device-action-helpers'
import { resolveWorkspaceDevicePresentation } from './use-mobile-multi-device-actions'

vi.mock('./workspace-bots', () => ({
  openBotHome: vi.fn(),
  readBots: vi.fn(),
}))

const localBucket: MobileEnvironmentBucket = {
  connectionId: 'local',
  environmentId: 'env-local',
  label: 'MacBook Pro',
  kind: 'local',
  connection: 'connected',
  activePath: null,
  isLocalHost: true,
  projectsStatus: 'ready',
  projects: [
    {
      key: '/Users/dev/app',
      environmentId: 'env-local',
      connectionId: 'local',
      isLocalHost: true,
      project: { projectId: 'p1', path: '/Users/dev/app', name: 'app' },
    },
  ],
}

const remoteBucket: MobileEnvironmentBucket = {
  connectionId: 'conn-1',
  environmentId: 'env-remote',
  label: 'Linux Box',
  kind: 'cli-node',
  connection: 'connected',
  activePath: 'lan',
  isLocalHost: false,
  projectsStatus: 'ready',
  projects: [
    {
      key: 'remote:conn-1:/srv/app',
      environmentId: 'env-remote',
      connectionId: 'conn-1',
      isLocalHost: false,
      project: { projectId: 'p2', path: '/srv/app', name: 'app' },
    },
  ],
}

describe('multi-device-action-helpers', () => {
  it('routes add-project calls to the target and keeps the clone parent on the desktop, keyed by connection', () => {
    const buckets = [localBucket, remoteBucket]
    expect(routeAddProjectCall(buckets, 'env-remote', 'git.clone', { remoteUrl: 'u' })).toEqual({ payload: { remoteUrl: 'u' }, environmentId: 'env-remote' })
    expect(routeAddProjectCall(buckets, 'env-remote', 'git.searchGithub', { mode: 'mine' })).toEqual({ payload: { mode: 'mine' } })
    expect(routeAddProjectCall(buckets, 'env-remote', 'git.defaultClonePath', {})).toEqual({ payload: { connectionId: 'conn-1' } })
    expect(routeAddProjectCall(buckets, 'env-remote', 'git.setDefaultClonePath', { path: '/srv' })).toEqual({ payload: { path: '/srv', connectionId: 'conn-1' } })
    expect(routeAddProjectCall(buckets, 'env-local', 'git.setDefaultClonePath', { path: '/x' })).toEqual({ payload: { path: '/x' } })
    expect(routeAddProjectCall(buckets, null, 'fs.listDir', { path: '/' })).toEqual({ payload: { path: '/' } })
  })


  it('resolves local and remote project targets with environment-qualified keys', () => {
    const localTarget = resolveEnvironmentProjectTarget(
      [localBucket, remoteBucket],
      { path: '/Users/dev/app', name: 'app' },
      'env-local',
    )
    expect(localTarget).toEqual({
      project: { path: '/Users/dev/app', name: 'app' },
      environmentId: 'env-local',
      isRemote: false,
    })

    const remoteTarget = resolveEnvironmentProjectTarget(
      [localBucket, remoteBucket],
      { path: '/srv/app', name: 'app' },
      'env-remote',
    )
    expect(remoteTarget).toEqual({
      project: { path: 'remote:conn-1:/srv/app', name: 'app' },
      environmentId: 'env-remote',
      isRemote: true,
    })

    const alreadyKeyed = resolveEnvironmentProjectTarget(
      [localBucket, remoteBucket],
      { path: 'remote:conn-1:/srv/app', name: 'app' },
    )
    expect(alreadyKeyed).toEqual({
      project: { path: 'remote:conn-1:/srv/app', name: 'app' },
      environmentId: 'env-remote',
      isRemote: true,
    })
  })

  it('derives active environment bucket with routed > project key > active id > local precedence', () => {
    const buckets = [localBucket, remoteBucket]
    expect(deriveActiveEnvironmentBucket(buckets, '/Users/dev/app', 'env-local', 'env-remote')?.environmentId)
      .toBe('env-remote')
    expect(deriveActiveEnvironmentBucket(buckets, 'remote:conn-1:/srv/app', 'env-local', null)?.environmentId)
      .toBe('env-remote')
    expect(deriveActiveEnvironmentBucket(buckets, null, 'env-remote', null)?.environmentId)
      .toBe('env-remote')
    expect(deriveActiveEnvironmentBucket(buckets, null, null, null)?.environmentId)
      .toBe('env-local')
  })

  it('maps environment id to connection cache scope', () => {
    const buckets = [localBucket, remoteBucket]
    expect(resolveEnvironmentCacheScope(buckets, 'env-local')).toBe('local')
    expect(resolveEnvironmentCacheScope(buckets, 'env-remote')).toBe('conn-1')
    expect(resolveEnvironmentCacheScope(buckets, 'env-unknown')).toBe('env-unknown')
  })

  it('chooses floating popover on tablet and full-screen route on phone', () => {
    expect(resolveWorkspaceDevicePresentation(true)).toBe('popover')
    expect(resolveWorkspaceDevicePresentation(false)).toBe('screen')
  })
})
