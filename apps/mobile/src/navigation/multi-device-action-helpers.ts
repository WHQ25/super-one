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
