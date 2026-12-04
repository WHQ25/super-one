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
): SessionSearchTarget[] {
  const connected = environments.filter((env) => env.connected)
  if (projectPath !== 'default' && projectPath !== 'all' && projectPath !== 'current') {
    const remote = parseRemoteProjectKey(projectPath)
    const connId = remote?.connectionId ?? 'local'
    const matched = connected.find((env) => env.connectionId === connId)
    return matched ? [{ env: matched, hostPaths: [remote?.path ?? projectPath] }] : []
  }
  if (projectPath === 'current') {
    if (!currentProject) return []
    const matched = connected.find((env) => env.connectionId === currentProject.connectionId)
    return matched ? [{ env: matched, hostPaths: [currentProject.hostPath] }] : []
  }
  const scopedEnvs = environmentId === 'all'
    ? connected
    : connected.filter((env) => env.connectionId === environmentId)
  return scopedEnvs.map((env) => ({ env, hostPaths: undefined }))
}

export function resolveTargetFileProjects(
  environments: readonly GlobalSearchEnvironmentOption[],
  projects: readonly GlobalSearchProjectOption[],
  environmentId: EnvironmentFilterValue,
  projectPath: ProjectFilterValue,
  currentProject: GlobalSearchProjectOption | null,
): GlobalSearchProjectOption[] {
  const connectedIds = new Set(environments.filter((e) => e.connected).map((e) => e.connectionId))
  const activeProjects = projects.filter((p) => !p.missing && connectedIds.has(p.connectionId))

  if (projectPath !== 'default' && projectPath !== 'all' && projectPath !== 'current') {
    const exact = activeProjects.find((p) => p.pathKey === projectPath)
    return exact ? [exact] : []
  }
  if (projectPath === 'current') {
    return currentProject && connectedIds.has(currentProject.connectionId) ? [currentProject] : []
  }
  if (projectPath === 'default') {
    if (environmentId === 'all') {
      if (currentProject && connectedIds.has(currentProject.connectionId)) return [currentProject]
      return activeProjects.slice(0, 1)
    }
    const envProjects = activeProjects.filter((p) => p.connectionId === environmentId)
    if (currentProject && currentProject.connectionId === environmentId) {
      return [currentProject, ...envProjects.filter((p) => p.pathKey !== currentProject.pathKey)].slice(0, MAX_MULTI_PROJECT_FILE_SEARCH)
    }
    return envProjects.slice(0, MAX_MULTI_PROJECT_FILE_SEARCH)
  }

  const pool = environmentId === 'all'
    ? activeProjects
    : activeProjects.filter((p) => p.connectionId === environmentId)
  if (currentProject && pool.some((p) => p.pathKey === currentProject.pathKey)) {
    return [currentProject, ...pool.filter((p) => p.pathKey !== currentProject.pathKey)].slice(0, MAX_MULTI_PROJECT_FILE_SEARCH)
  }
  return pool.slice(0, MAX_MULTI_PROJECT_FILE_SEARCH)
}
