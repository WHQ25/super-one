import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  ProjectFilterValue,
} from './types'

const MAX_MULTI_PROJECT_FILE_SEARCH = 6
const MAX_CACHE_ENTRIES = 64

export interface SessionSearchTarget {
  env: GlobalSearchEnvironmentOption
  hostPaths: string[] | undefined
}

export function splitFilePath(relPath: string): { name: string; parentDir: string } {
  const idx = relPath.lastIndexOf('/')
  if (idx === -1) return { name: relPath, parentDir: '' }
  return { name: relPath.slice(idx + 1), parentDir: relPath.slice(0, idx) }
}

export function computeNameMatchIndices(relPath: string, fullIndices: number[]): number[] {
  const idx = relPath.lastIndexOf('/')
  if (idx === -1) return fullIndices
  const offset = idx + 1
  return fullIndices.filter((i) => i >= offset).map((i) => i - offset)
}

export function meetsContentQueryThreshold(query: string): boolean {
  if (!query) return false
  if (/[^\x00-\x7f]/.test(query)) return true
  return query.length >= 2
}

export function writeLru<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
}

export function resolveTargetSessionEnvs(
  environments: readonly GlobalSearchEnvironmentOption[],
  environmentId: EnvironmentFilterValue,
  projectPath: ProjectFilterValue,
  currentProject: GlobalSearchProjectOption | null,
  filterUnmatched = false,
): SessionSearchTarget[] {
  if (filterUnmatched) return []
  const connected = environments.filter((env) => env.connected)
  const allowedEnvIds = environmentId === 'all' ? null : new Set(environmentId)
  const scopedEnvs = allowedEnvIds
    ? connected.filter((env) => allowedEnvIds.has(env.connectionId))
    : connected

  if (Array.isArray(projectPath)) {
    const byConn = new Map<string, string[]>()
    for (const key of projectPath) {
      const remote = parseRemoteProjectKey(key)
      const connId = remote?.connectionId ?? 'local'
      if (allowedEnvIds && !allowedEnvIds.has(connId)) continue
      const hostPath = remote?.path ?? key
      const existing = byConn.get(connId)
      if (existing) {
        if (!existing.includes(hostPath)) existing.push(hostPath)
      } else {
        byConn.set(connId, [hostPath])
      }
    }
    const targets: SessionSearchTarget[] = []
    for (const env of scopedEnvs) {
      const hostPaths = byConn.get(env.connectionId)
      if (hostPaths && hostPaths.length > 0) {
        targets.push({ env, hostPaths })
      }
    }
    return targets
  }
  if (projectPath === 'current') {
    if (!currentProject) return []
    const matched = scopedEnvs.find((env) => env.connectionId === currentProject.connectionId)
    return matched ? [{ env: matched, hostPaths: [currentProject.hostPath] }] : []
  }
  return scopedEnvs.map((env) => ({ env, hostPaths: undefined }))
}

export function resolveTargetFileProjects(
  environments: readonly GlobalSearchEnvironmentOption[],
  projects: readonly GlobalSearchProjectOption[],
  environmentId: EnvironmentFilterValue,
  projectPath: ProjectFilterValue,
  currentProject: GlobalSearchProjectOption | null,
  filterUnmatched = false,
): GlobalSearchProjectOption[] {
  if (filterUnmatched) return []
  const connectedIds = new Set(environments.filter((e) => e.connected).map((e) => e.connectionId))
  const allowedEnvIds = environmentId === 'all' ? null : new Set(environmentId)
  const activeProjects = projects.filter(
    (p) => !p.missing && connectedIds.has(p.connectionId) && (!allowedEnvIds || allowedEnvIds.has(p.connectionId)),
  )

  if (Array.isArray(projectPath)) {
    const selectedKeys = new Set(projectPath)
    return activeProjects.filter((p) => selectedKeys.has(p.pathKey))
  }
  if (projectPath === 'current') {
    if (!currentProject || !connectedIds.has(currentProject.connectionId)) return []
    if (allowedEnvIds && !allowedEnvIds.has(currentProject.connectionId)) return []
    return [currentProject]
  }
  if (projectPath === 'default') {
    if (environmentId === 'all') {
      if (currentProject && connectedIds.has(currentProject.connectionId)) return [currentProject]
      return activeProjects.slice(0, 1)
    }
    if (currentProject && activeProjects.some((p) => p.pathKey === currentProject.pathKey)) {
      return [currentProject, ...activeProjects.filter((p) => p.pathKey !== currentProject.pathKey)].slice(0, MAX_MULTI_PROJECT_FILE_SEARCH)
    }
    return activeProjects.slice(0, MAX_MULTI_PROJECT_FILE_SEARCH)
  }

  if (currentProject && activeProjects.some((p) => p.pathKey === currentProject.pathKey)) {
    return [currentProject, ...activeProjects.filter((p) => p.pathKey !== currentProject.pathKey)].slice(0, MAX_MULTI_PROJECT_FILE_SEARCH)
  }
  return activeProjects.slice(0, MAX_MULTI_PROJECT_FILE_SEARCH)
}
