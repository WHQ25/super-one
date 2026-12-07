import type { ProjectSnapshot } from '@superone/shared/environment/events'
import type { MobileEnvironmentBucket, MobileEnvironmentProject } from '../multi-device-state'

const REPO = 'git:https://github.com/super-one/super-one.git'

function checkout(environmentId: string, connectionId: string, path: string, name: string, repoIdentity?: string): MobileEnvironmentProject {
  const isLocalHost = connectionId === 'local'
  return {
    key: isLocalHost ? path : `remote:${connectionId}:${path}`,
    environmentId, connectionId, isLocalHost,
    project: { path, name, ...(repoIdentity ? { repoIdentity } : {}) },
  }
}

/**
 * A mesh of four hosts: this desktop, a node holding the same repo (switches
 * straight to its checkout), a node without it (Clone Here), and a node already
 * switched off on this phone.
 */
export const previewMultiHostBuckets: MobileEnvironmentBucket[] = [
  {
    connectionId: 'local', environmentId: 'env-local', label: 'Preview desktop', kind: 'local',
    connection: 'connected', activePath: null, isLocalHost: true, platform: 'darwin', projectsStatus: 'ready',
    projects: [checkout('env-local', 'local', '/workspace/super-one', 'super-one', REPO)],
  },
  {
    connectionId: 'node-build', environmentId: 'env-build', label: 'Build server', kind: 'cli-node',
    connection: 'connected', activePath: 'lan', isLocalHost: false, projectsStatus: 'ready',
    // Long enough to overflow its share, so the device list scrolls in the preview.
    projects: [
      checkout('env-build', 'node-build', '/srv/super-one', 'super-one', REPO),
      ...Array.from({ length: 14 }, (_, index) => checkout('env-build', 'node-build', `/srv/service-${index + 1}`, `service-${index + 1}`)),
    ],
  },
  {
    connectionId: 'node-gpu', environmentId: 'env-gpu', label: 'GPU box', kind: 'cli-node',
    connection: 'connected', activePath: 'relay', isLocalHost: false, projectsStatus: 'ready',
    projects: [checkout('env-gpu', 'node-gpu', '/home/ml/trainer', 'trainer')],
  },
  {
    connectionId: 'node-lab', environmentId: 'env-lab', label: 'Lab laptop', kind: 'remote-desktop',
    connection: 'connected', activePath: 'lan', isLocalHost: false, projectsStatus: 'ready',
    projects: [checkout('env-lab', 'node-lab', '/Users/lab/super-one', 'super-one', REPO)],
  },
]

export const previewInitiallyMutedHosts: ReadonlySet<string> = new Set(['env-lab'])

/** What each remote host answers `project.list` with, so its rows load in the preview. */
export const previewRemoteProjects: Record<string, ProjectSnapshot[]> = Object.fromEntries(
  previewMultiHostBuckets.filter((bucket) => !bucket.isLocalHost).map((bucket) => [bucket.environmentId,
    bucket.projects.map(({ project }) => ({ projectId: `${bucket.environmentId}:${project.path}`, path: project.path, name: project.name, repoIdentity: project.repoIdentity ?? null }))]),
)
