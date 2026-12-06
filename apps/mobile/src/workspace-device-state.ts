import type { WorktreeInfo } from '@superone/shared/agent-types'
import {
  isBucketUnreachable,
  normalizedRepoOrigin,
  projectFocusMatches,
  type MobileEnvironmentBucket,
  type MobileEnvironmentConnection,
  type MobileEnvironmentKind,
  type MobileEnvironmentProject,
  type ProjectSummary,
} from './multi-device-state'
import type { SessionGitView } from './session-git-status'
import type { NewSessionWorktreeSelection } from './worktree-state'

export type WorkspaceDeviceOptionStatus =
  | 'current'
  | 'selectable'
  | 'needs-upgrade'
  | 'clone-here'
  | 'offline'
  | 'not-a-git-repo'
  | 'no-origin'

export interface WorkspaceDeviceOption {
  environmentId: string
  connectionId: string
  label: string
  kind: MobileEnvironmentKind
  connection: MobileEnvironmentConnection
  activePath: string | null
  isLocalHost: boolean
  unreachable: boolean
  status: WorkspaceDeviceOptionStatus
  needsUpgrade: boolean
  matchedProject: MobileEnvironmentProject | null
  matchedProjectKey: string | null
  originUrl: string | null
  bucket: MobileEnvironmentBucket
}

export interface ComputeWorkspaceDeviceOptionsConfig {
  isGitRepo?: boolean | null
}

export type DirtyDotTone = 'dirty' | 'clean' | 'none'

export interface LocationChipDisplay {
  environmentName: string
  locationLabel: string
  isDetached: boolean
  isWorktree: boolean
  dirtyDotTone: DirtyDotTone
  isNonGit: boolean
}

export interface ComputeLocationChipDisplayInput {
  bucket?: Pick<MobileEnvironmentBucket, 'label' | 'platform' | 'isLocalHost'> | null
  fallbackEnvironmentName?: string
  isGitRepo?: boolean | null
  selection?: NewSessionWorktreeSelection | null
  worktreeInfo?: WorktreeInfo | null
  gitView?: SessionGitView | null
  branch?: string | null
  head?: string | null
  dirtyFiles?: number | null
  worktreeDirtyFiles?: number | null
}

export function defaultLocalEnvironmentLabel(platform?: string | null): string {
  if (platform === 'darwin') return 'This Mac'
  if (platform === 'win32' || platform === 'linux') return 'This PC'
  return 'This Device'
}

export function isWorkspaceDeviceOptionDisabled(status: WorkspaceDeviceOptionStatus): boolean {
  return status === 'offline' || status === 'not-a-git-repo' || status === 'no-origin'
}

export function isDeviceSwitchReadOnly(hasStartedSession: boolean, optionsCount: number): boolean {
  return hasStartedSession || optionsCount <= 1
}

export function resolveBucketForEnvironment(
  buckets: readonly MobileEnvironmentBucket[],
  environmentId: string | null | undefined,
): MobileEnvironmentBucket | undefined {
  if (!environmentId) return buckets.find((bucket) => bucket.isLocalHost) ?? buckets[0]
  return buckets.find((bucket) => bucket.environmentId === environmentId || bucket.connectionId === environmentId)
}

function isEnvironmentProject(
  value: MobileEnvironmentProject | ProjectSummary | null | undefined,
): value is MobileEnvironmentProject {
  return Boolean(value && typeof value === 'object' && 'project' in value && 'key' in value)
}

function isCurrentBucket(
  bucket: Pick<MobileEnvironmentBucket, 'environmentId' | 'connectionId'>,
  currentBucketId: string | null | undefined,
): boolean {
  if (!currentBucketId) return false
  return bucket.environmentId === currentBucketId || bucket.connectionId === currentBucketId
}

export function cloneOriginUrlOf(
  project: Pick<ProjectSummary, 'repoIdentity'> | null | undefined,
): string | null {
  const normalized = normalizedRepoOrigin(project)
  if (!normalized) return null
  const raw = project?.repoIdentity?.startsWith('git:')
    ? project.repoIdentity.slice(4).trim()
    : ''
  return raw || normalized
}

export function computeWorkspaceDeviceOptions(
  buckets: readonly MobileEnvironmentBucket[],
  currentBucketId: string | null | undefined,
  currentProject: MobileEnvironmentProject | ProjectSummary | null | undefined,
  config?: ComputeWorkspaceDeviceOptionsConfig,
): WorkspaceDeviceOption[] {
  const projectSummary: ProjectSummary | null = currentProject
    ? (isEnvironmentProject(currentProject) ? currentProject.project : currentProject)
    : null
  const normalizedOrigin = normalizedRepoOrigin(projectSummary)
  const originUrl = cloneOriginUrlOf(projectSummary)
  const inferredGitRepo = Boolean(normalizedOrigin || projectSummary?.git)
  const isGitRepo = config?.isGitRepo === false
    ? false
    : config?.isGitRepo === true
      ? true
      : inferredGitRepo

  const focusTarget: Pick<MobileEnvironmentProject, 'key' | 'environmentId' | 'project'> | null = currentProject
    ? isEnvironmentProject(currentProject)
      ? currentProject
      : {
          key: projectSummary?.path ?? '',
          environmentId: currentBucketId ?? '',
          project: projectSummary!,
        }
    : null

  const matches = focusTarget && normalizedOrigin ? projectFocusMatches(buckets, focusTarget) : []

  return buckets.map((bucket) => {
    const unreachable = isBucketUnreachable(bucket)
    const isOffline = bucket.connection === 'offline' || unreachable
    const needsUpgrade = bucket.connection === 'needs-upgrade' && !unreachable
    const current = isCurrentBucket(bucket, currentBucketId)
    const matched = normalizedOrigin
      ? (matches.find((item) => item.environmentId === bucket.environmentId) ?? null)
      : current && focusTarget
        ? (bucket.projects.find((item) => item.project.path === focusTarget.project.path) ?? null)
        : null

    let status: WorkspaceDeviceOptionStatus
    if (current) {
      status = 'current'
    } else if (isOffline) {
      status = 'offline'
    } else if (matched) {
      status = needsUpgrade ? 'needs-upgrade' : 'selectable'
    } else if (originUrl) {
      status = 'clone-here'
    } else if (isGitRepo) {
      status = 'no-origin'
    } else {
      status = 'not-a-git-repo'
    }

    return {
      environmentId: bucket.environmentId,
      connectionId: bucket.connectionId,
      label: bucket.label,
      kind: bucket.kind,
      connection: bucket.connection,
      activePath: bucket.activePath,
      isLocalHost: bucket.isLocalHost,
      unreachable,
      status,
      needsUpgrade,
      matchedProject: matched,
      matchedProjectKey: matched?.key ?? null,
      originUrl,
      bucket,
    }
  })
}

export function computeLocationChipDisplay(input: ComputeLocationChipDisplayInput): LocationChipDisplay {
  const environmentName = input.bucket?.label?.trim()
    || input.fallbackEnvironmentName?.trim()
    || defaultLocalEnvironmentLabel(input.bucket?.platform)

  if (input.isGitRepo === false) {
    return {
      environmentName,
      locationLabel: 'Not a Git repo',
      isDetached: false,
      isWorktree: false,
      dirtyDotTone: 'none',
      isNonGit: true,
    }
  }

  if (input.gitView) {
    switch (input.gitView.kind) {
      case 'branch':
        return {
          environmentName,
          locationLabel: input.gitView.branch,
          isDetached: false,
          isWorktree: false,
          dirtyDotTone: input.gitView.dirtyFiles > 0 ? 'dirty' : 'none',
          isNonGit: false,
        }
      case 'detached':
        return {
          environmentName,
          locationLabel: input.gitView.head || 'Detached',
          isDetached: true,
          isWorktree: false,
          dirtyDotTone: 'none',
          isNonGit: false,
        }
      case 'worktreeBranch':
        return {
          environmentName,
          locationLabel: input.gitView.branch,
          isDetached: false,
          isWorktree: true,
          dirtyDotTone: input.worktreeDirtyFiles != null
            ? (input.worktreeDirtyFiles > 0 ? 'dirty' : 'clean')
            : 'none',
          isNonGit: false,
        }
      case 'worktreeDetached':
        return {
          environmentName,
          locationLabel: input.gitView.head || 'Detached',
          isDetached: true,
          isWorktree: true,
          dirtyDotTone: input.worktreeDirtyFiles != null
            ? (input.worktreeDirtyFiles > 0 ? 'dirty' : 'clean')
            : 'none',
          isNonGit: false,
        }
      case 'worktreeMissing':
        return {
          environmentName,
          locationLabel: 'Local Checkout',
          isDetached: false,
          isWorktree: false,
          dirtyDotTone: 'none',
          isNonGit: false,
        }
    }
  }

  const selection = input.selection
  if (selection?.kind === 'create') {
    if (selection.mode === 'detach') {
      return {
        environmentName,
        locationLabel: selection.baseBranch.trim() || 'Detached',
        isDetached: true,
        isWorktree: true,
        dirtyDotTone: 'none',
        isNonGit: false,
      }
    }
    if (selection.mode === 'attach') {
      return {
        environmentName,
        locationLabel: selection.baseBranch.trim() || 'Worktree',
        isDetached: false,
        isWorktree: true,
        dirtyDotTone: 'none',
        isNonGit: false,
      }
    }
    return {
      environmentName,
      locationLabel: selection.branchName.trim() || selection.baseBranch.trim() || 'Worktree',
      isDetached: false,
      isWorktree: true,
      dirtyDotTone: 'none',
      isNonGit: false,
    }
  }

  if (selection?.kind === 'existing') {
    const entry = input.worktreeInfo?.entries.find((candidate) => candidate.path === selection.path)
    const branch = selection.branch?.trim() || entry?.branch?.trim() || ''
    const shortHead = entry?.head ? entry.head.slice(0, 7) : ''
    const isDetached = !branch
    const dirtyCount = input.worktreeDirtyFiles ?? input.dirtyFiles
    const dirtyDotTone: DirtyDotTone = dirtyCount == null
      ? 'none'
      : dirtyCount > 0
        ? 'dirty'
        : 'clean'
    return {
      environmentName,
      locationLabel: isDetached ? (shortHead || 'Detached') : branch,
      isDetached,
      isWorktree: true,
      dirtyDotTone,
      isNonGit: false,
    }
  }

  const trimmedBranch = input.branch?.trim() || ''
  const trimmedHead = input.head?.trim() || ''
  const dirtyDotTone: DirtyDotTone = input.dirtyFiles && input.dirtyFiles > 0 ? 'dirty' : 'none'
  if (trimmedBranch) {
    return {
      environmentName,
      locationLabel: trimmedBranch,
      isDetached: false,
      isWorktree: false,
      dirtyDotTone,
      isNonGit: false,
    }
  }
  if (trimmedHead) {
    return {
      environmentName,
      locationLabel: trimmedHead.slice(0, 7),
      isDetached: true,
      isWorktree: false,
      dirtyDotTone,
      isNonGit: false,
    }
  }
  return {
    environmentName,
    locationLabel: 'Local Checkout',
    isDetached: false,
    isWorktree: false,
    dirtyDotTone,
    isNonGit: false,
  }
}

export function buildGitClonePayload(
  remoteUrl: string,
  directoryName?: string | null,
  parentPath?: string | null,
): { remoteUrl: string; parentPath?: string; directoryName?: string; ifExists: 'reuse-or-rename' } {
  const dir = directoryName?.trim()
  const parent = parentPath?.trim()
  return {
    remoteUrl,
    ...(parent ? { parentPath: parent } : {}),
    ...(dir ? { directoryName: dir } : {}),
    ifExists: 'reuse-or-rename',
  }
}
