import {
  environmentProjectKey,
  findBucketForProjectKey,
  parseEnvironmentProjectKey,
  type MobileEnvironmentBucket,
} from '../multi-device-state'
import type { Project } from '../project-types'

export interface ResolvedProjectTarget {
  project: Project
  environmentId: string | null
  isRemote: boolean
}

export function resolveEnvironmentProjectTarget(
  buckets: readonly MobileEnvironmentBucket[],
  targetProject: Project,
  environmentId?: string | null,
): ResolvedProjectTarget {
  const parsed = parseEnvironmentProjectKey(targetProject.path)
  const bucket = environmentId
    ? buckets.find((item) => item.environmentId === environmentId)
    : findBucketForProjectKey(buckets, targetProject.path)
  if (!bucket) {
    return {
      project: targetProject,
      environmentId: environmentId ?? null,
      isRemote: !parsed.isLocalHost,
    }
  }
  const key = environmentProjectKey(bucket.connectionId, parsed.path, bucket.isLocalHost)
  return {
    project: { ...targetProject, path: key },
    environmentId: bucket.environmentId,
    isRemote: !bucket.isLocalHost,
  }
}

export function deriveActiveEnvironmentBucket(
  buckets: readonly MobileEnvironmentBucket[],
  projectPath: string | null | undefined,
  activeEnvironmentId: string | null,
  routedEnvironmentId: string | null,
): MobileEnvironmentBucket | null {
  if (routedEnvironmentId) {
    const routed = buckets.find((item) => item.environmentId === routedEnvironmentId)
    if (routed) return routed
  }
  if (projectPath) {
    const byKey = findBucketForProjectKey(buckets, projectPath)
    if (byKey) return byKey
  }
  if (activeEnvironmentId) {
    const active = buckets.find((item) => item.environmentId === activeEnvironmentId)
    if (active) return active
  }
  return buckets.find((item) => item.isLocalHost) ?? buckets[0] ?? null
}

export function resolveEnvironmentCacheScope(
  buckets: readonly MobileEnvironmentBucket[],
  environmentId: string,
): string {
  const bucket = buckets.find((item) => item.environmentId === environmentId)
  return bucket?.connectionId ?? environmentId
}

/** Methods the add-project flow asks the paired desktop, whichever environment it adds to. */
const DESKTOP_ADD_PROJECT_METHODS: ReadonlySet<string> = new Set(['git.searchGithub', 'git.defaultClonePath', 'git.setDefaultClonePath'])

/**
 * Where an add-project call goes. Browsing, opening and cloning run on the
 * target environment. GitHub search and the remembered clone parent stay on
 * the desktop, which keys the parent by connection as its own dialog does.
 */
export function routeAddProjectCall(
  buckets: readonly MobileEnvironmentBucket[],
  environmentId: string | null,
  method: string,
  payload: Record<string, unknown>,
): { payload: Record<string, unknown>; environmentId?: string } {
  if (!environmentId) return { payload }
  if (!DESKTOP_ADD_PROJECT_METHODS.has(method)) return { payload, environmentId }
  const bucket = buckets.find((item) => item.environmentId === environmentId)
  return method !== 'git.searchGithub' && bucket && !bucket.isLocalHost
    ? { payload: { ...payload, connectionId: bucket.connectionId } }
    : { payload }
}
