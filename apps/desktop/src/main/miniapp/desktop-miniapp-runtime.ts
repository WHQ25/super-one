import { isAbsolute } from 'node:path'
import { isPathAtOrWithinAllowed } from '@superone/runtime/fs'
import type { MiniAppRuntime } from '@superone/runtime/miniapp'
import type { MiniAppMediaKind } from '@superone/shared/miniapp-types'
import { encodeMiniAppOrigin } from '@superone/shared/miniapp-url'

let activeRuntime: MiniAppRuntime | null = null
const allowedMediaByApp = new Map<string, Set<MiniAppMediaKind>>()
const allowedMediaByOrigin = new Map<string, Set<MiniAppMediaKind>>()
const cachedBasePaths = new Map<string, string>()

export function setDesktopMiniAppRuntime(runtime: MiniAppRuntime | null): void {
  activeRuntime = runtime
}

export function getDesktopMiniAppRuntime(): MiniAppRuntime | null {
  return activeRuntime
}

export function requireDesktopMiniAppRuntime(): MiniAppRuntime {
  if (!activeRuntime) {
    throw new Error('Desktop MiniAppRuntime is not initialized yet')
  }
  return activeRuntime
}

export function rememberMiniAppBasePath(appId: string, basePath: string): void {
  if (appId && basePath) cachedBasePaths.set(appId, basePath)
}

export function getCachedMiniAppBasePath(appId: string): string | null {
  return cachedBasePaths.get(appId) ?? null
}

export function setAllowedMedia(appId: string, kinds: MiniAppMediaKind[], originHost?: string): void {
  const next = new Set(kinds)
  if (next.size === 0) {
    allowedMediaByApp.delete(appId)
    if (originHost) allowedMediaByOrigin.delete(originHost)
    return
  }
  allowedMediaByApp.set(appId, next)
  if (originHost) allowedMediaByOrigin.set(originHost, next)
}

export function isMediaAllowed(appId: string, kind: MiniAppMediaKind, originHost?: string): boolean {
  if (originHost) {
    const byOrigin = allowedMediaByOrigin.get(originHost)
    if (byOrigin) return byOrigin.has(kind)
  }
  return allowedMediaByApp.get(appId)?.has(kind) ?? false
}

export function clearAllowedMedia(appId: string, originHost?: string): void {
  allowedMediaByApp.delete(appId)
  if (originHost) allowedMediaByOrigin.delete(originHost)
}

export function localMiniAppOriginHost(projectId: string | null, appId: string): string {
  const envId = activeRuntime?.environmentId ?? 'local'
  return encodeMiniAppOrigin(envId, projectId, appId)
}

export function appExposableRoots(projectDir: string, appId: string): string[] {
  const roots: string[] = []
  if (projectDir) roots.push(projectDir)
  const cached = cachedBasePaths.get(appId)
  if (cached) roots.push(cached)
  if (activeRuntime) {
    roots.push(activeRuntime.service.userAppDir(appId))
    const storage = activeRuntime.stateStore.peekStoragePaths(projectDir || null, appId)
    if (storage) roots.push(storage.workspaceStoragePath, storage.globalStoragePath)
  }
  return [...new Set(roots.filter(Boolean))]
}

export function isPathExposableByApp(projectDir: string, appId: string, targetPath: string): boolean {
  if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) return false
  try {
    return isPathAtOrWithinAllowed(targetPath, appExposableRoots(projectDir, appId))
  } catch {
    return false
  }
}
