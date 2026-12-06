import { describe, expect, it } from 'vitest'
import type { MobileEnvironmentBucket, MobileEnvironmentProject } from './multi-device-state'
import {
  buildGitClonePayload,
  computeLocationChipDisplay,
  computeWorkspaceDeviceOptions,
  defaultLocalEnvironmentLabel,
  isDeviceSwitchReadOnly,
  isWorkspaceDeviceOptionDisabled,
  resolveBucketForEnvironment,
} from './workspace-device-state'

function makeProject(
  envId: string,
  connId: string,
  path: string,
  name: string,
  repoIdentity?: string | null,
  withGit = false,
): MobileEnvironmentProject {
  const isLocalHost = connId === 'local'
  return {
    key: isLocalHost ? path : `remote:${connId}:${path}`,
    environmentId: envId,
    connectionId: connId,
    isLocalHost,
    project: {
      path,
      name,
      ...(repoIdentity !== undefined ? { repoIdentity } : {}),
      ...(withGit ? { git: { branch: 'main' } } : {}),
    },
  }
}

function makeBucket(overrides: Partial<MobileEnvironmentBucket> & {
  environmentId: string
  connectionId: string
  label: string
}): MobileEnvironmentBucket {
  return {
    kind: overrides.connectionId === 'local' ? 'local' : 'cli-node',
    connection: 'connected',
    activePath: overrides.connectionId === 'local' ? null : 'lan',
    isLocalHost: overrides.connectionId === 'local',
    projectsStatus: 'ready',
    projects: [],
    ...overrides,
  }
}

describe('computeWorkspaceDeviceOptions', () => {
  const originA = 'git:git@github.com:org/super-one.git'
  const originANorm = 'git:https://github.com/org/super-one'

  it('classifies current, selectable, needs-upgrade, clone-here, and offline buckets', () => {
    const localProj = makeProject('env-local', 'local', '/w/super-one', 'super-one', originA, true)
    const remoteProj = makeProject('env-r1', 'conn-r1', '/srv/super-one', 'super-one', originANorm, true)
    const upgradeProj = makeProject('env-r2', 'conn-r2', '/box/super-one', 'super-one', originA, true)

    const buckets: MobileEnvironmentBucket[] = [
      makeBucket({ environmentId: 'env-local', connectionId: 'local', label: 'Mac Studio', projects: [localProj] }),
      makeBucket({ environmentId: 'env-r1', connectionId: 'conn-r1', label: 'Linux Node', projects: [remoteProj] }),
      makeBucket({ environmentId: 'env-r2', connectionId: 'conn-r2', label: 'Old Node', connection: 'needs-upgrade', projects: [upgradeProj] }),
      makeBucket({ environmentId: 'env-r3', connectionId: 'conn-r3', label: 'Fresh Node', projects: [] }),
      makeBucket({ environmentId: 'env-r4', connectionId: 'conn-r4', label: 'Offline Box', connection: 'offline' }),
      makeBucket({
        environmentId: 'env-r5',
        connectionId: 'conn-r5',
        label: 'Unreachable Box',
        connection: 'connected',
        projectsStatus: 'error',
        projectsError: 'Error: environment is not connected',
      }),
    ]

    const options = computeWorkspaceDeviceOptions(buckets, 'env-local', localProj)
    expect(options.map((o) => [o.environmentId, o.status])).toEqual([
      ['env-local', 'current'],
      ['env-r1', 'selectable'],
      ['env-r2', 'needs-upgrade'],
      ['env-r3', 'clone-here'],
      ['env-r4', 'offline'],
      ['env-r5', 'offline'],
    ])

    const selectable = options.find((o) => o.environmentId === 'env-r1')!
    expect(selectable.matchedProject).toEqual(remoteProj)
    expect(selectable.matchedProjectKey).toBe('remote:conn-r1:/srv/super-one')

    const upgrade = options.find((o) => o.environmentId === 'env-r2')!
    expect(upgrade.needsUpgrade).toBe(true)
    expect(upgrade.matchedProject).toEqual(upgradeProj)
    expect(isWorkspaceDeviceOptionDisabled(upgrade.status)).toBe(false)

    const cloneHere = options.find((o) => o.environmentId === 'env-r3')!
    expect(cloneHere.matchedProject).toBeNull()
    expect(cloneHere.originUrl).toBe('git@github.com:org/super-one.git')
    expect(isWorkspaceDeviceOptionDisabled(cloneHere.status)).toBe(false)
  })

  it('marks live peer devices as no-origin when current project is a git repo without origin', () => {
    const localOnlyGit = makeProject('env-local', 'local', '/w/scratch', 'scratch', null, true)
    const buckets: MobileEnvironmentBucket[] = [
      makeBucket({ environmentId: 'env-local', connectionId: 'local', label: 'Mac', projects: [localOnlyGit] }),
      makeBucket({ environmentId: 'env-r1', connectionId: 'conn-r1', label: 'Linux', projects: [] }),
    ]

    const options = computeWorkspaceDeviceOptions(buckets, 'env-local', localOnlyGit)
    expect(options.map((o) => o.status)).toEqual(['current', 'no-origin'])
    expect(isWorkspaceDeviceOptionDisabled('no-origin')).toBe(true)
  })

  it('marks live peer devices as not-a-git-repo when current project is not a git repo', () => {
    const plainDir = makeProject('env-local', 'local', '/w/notes', 'notes', null, false)
    const buckets: MobileEnvironmentBucket[] = [
      makeBucket({ environmentId: 'env-local', connectionId: 'local', label: 'Mac', projects: [plainDir] }),
      makeBucket({ environmentId: 'env-r1', connectionId: 'conn-r1', label: 'Linux', projects: [] }),
    ]

    const options = computeWorkspaceDeviceOptions(buckets, 'env-local', plainDir, { isGitRepo: false })
    expect(options.map((o) => o.status)).toEqual(['current', 'not-a-git-repo'])
    expect(isWorkspaceDeviceOptionDisabled('not-a-git-repo')).toBe(true)
  })
})

describe('computeLocationChipDisplay', () => {
  const bucket = { label: 'Linux Dev', platform: 'linux', isLocalHost: false }

  it('renders non-git state', () => {
    expect(computeLocationChipDisplay({ bucket, isGitRepo: false })).toEqual({
      environmentName: 'Linux Dev',
      locationLabel: 'Not a Git repo',
      isDetached: false,
      isWorktree: false,
      dirtyDotTone: 'none',
      isNonGit: true,
    })
  })

  it('renders local branch and dirty dot', () => {
    expect(computeLocationChipDisplay({ bucket, branch: 'main', dirtyFiles: 3 })).toEqual({
      environmentName: 'Linux Dev',
      locationLabel: 'main',
      isDetached: false,
      isWorktree: false,
      dirtyDotTone: 'dirty',
      isNonGit: false,
    })
  })

  it('renders detached local checkout', () => {
    expect(computeLocationChipDisplay({ bucket, head: 'abcdef123456', dirtyFiles: 0 })).toEqual({
      environmentName: 'Linux Dev',
      locationLabel: 'abcdef1',
      isDetached: true,
      isWorktree: false,
      dirtyDotTone: 'none',
      isNonGit: false,
    })
  })

  it('renders existing worktree with clean dot and detached worktree', () => {
    expect(computeLocationChipDisplay({
      bucket,
      selection: { kind: 'existing', path: '/wt/feat', branch: 'feat/sync' },
      worktreeDirtyFiles: 0,
    })).toEqual({
      environmentName: 'Linux Dev',
      locationLabel: 'feat/sync',
      isDetached: false,
      isWorktree: true,
      dirtyDotTone: 'clean',
      isNonGit: false,
    })

    expect(computeLocationChipDisplay({
      bucket,
      selection: { kind: 'existing', path: '/wt/det' },
      worktreeInfo: {
        isWorktree: true,
        currentBranch: '',
        entries: [{ path: '/wt/det', branch: '', head: '9876543210', isMain: false, isCurrent: false }],
      },
      worktreeDirtyFiles: 2,
    })).toEqual({
      environmentName: 'Linux Dev',
      locationLabel: '9876543',
      isDetached: true,
      isWorktree: true,
      dirtyDotTone: 'dirty',
      isNonGit: false,
    })
  })

  it('renders pending worktree create selections', () => {
    expect(computeLocationChipDisplay({
      bucket,
      selection: { kind: 'create', baseBranch: 'main', mode: 'detach', branchName: '', carryLocalChanges: false },
    })).toEqual({
      environmentName: 'Linux Dev',
      locationLabel: 'main',
      isDetached: true,
      isWorktree: true,
      dirtyDotTone: 'none',
      isNonGit: false,
    })

    expect(computeLocationChipDisplay({
      bucket,
      selection: { kind: 'create', baseBranch: 'main', mode: 'branch', branchName: 'feat/mobile', carryLocalChanges: true },
    })).toEqual({
      environmentName: 'Linux Dev',
      locationLabel: 'feat/mobile',
      isDetached: false,
      isWorktree: true,
      dirtyDotTone: 'none',
      isNonGit: false,
    })
  })

  it('renders running SessionGitView and falls back to platform label', () => {
    expect(computeLocationChipDisplay({
      bucket: { label: '', platform: 'darwin', isLocalHost: true },
      gitView: { kind: 'worktreeBranch', branch: 'fix/header' },
      worktreeDirtyFiles: 1,
    })).toEqual({
      environmentName: 'This Mac',
      locationLabel: 'fix/header',
      isDetached: false,
      isWorktree: true,
      dirtyDotTone: 'dirty',
      isNonGit: false,
    })
  })
})

describe('helpers', () => {
  it('computes readOnly correctly', () => {
    expect(isDeviceSwitchReadOnly(true, 3)).toBe(true)
    expect(isDeviceSwitchReadOnly(false, 1)).toBe(true)
    expect(isDeviceSwitchReadOnly(false, 0)).toBe(true)
    expect(isDeviceSwitchReadOnly(false, 2)).toBe(false)
  })

  it('resolves default local labels and bucket lookup', () => {
    expect(defaultLocalEnvironmentLabel('darwin')).toBe('This Mac')
    expect(defaultLocalEnvironmentLabel('win32')).toBe('This PC')
    expect(defaultLocalEnvironmentLabel(undefined)).toBe('This Device')

    const buckets = [
      makeBucket({ environmentId: 'e1', connectionId: 'local', label: 'Local' }),
      makeBucket({ environmentId: 'e2', connectionId: 'c2', label: 'Remote' }),
    ]
    expect(resolveBucketForEnvironment(buckets, 'e2')?.label).toBe('Remote')
    expect(resolveBucketForEnvironment(buckets, 'c2')?.label).toBe('Remote')
    expect(resolveBucketForEnvironment(buckets, null)?.label).toBe('Local')
  })

  it('builds git.clone payload', () => {
    expect(buildGitClonePayload('https://github.com/org/repo.git', 'repo')).toEqual({
      remoteUrl: 'https://github.com/org/repo.git',
      directoryName: 'repo',
      ifExists: 'reuse-or-rename',
    })
    expect(buildGitClonePayload('https://github.com/org/repo.git')).toEqual({
      remoteUrl: 'https://github.com/org/repo.git',
      ifExists: 'reuse-or-rename',
    })
  })
})
