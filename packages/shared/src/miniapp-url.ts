import { sha256Hex } from './mcp-app-tools'

export const NO_PROJECT_KEY = '00000000-0000-0000-0000-000000000000'

export function miniAppInstanceId(projectId: string | null | undefined, appId: string): string {
  return `${projectId ?? NO_PROJECT_KEY}:${appId}`
}

export function miniAppStoreKey(
  environmentId: string,
  projectId: string | null | undefined,
  appId: string,
): string {
  return `${environmentId}:${projectId ?? NO_PROJECT_KEY}:${appId}`
}

export function encodeMiniAppOrigin(
  environmentId: string,
  projectId: string | null | undefined,
  appId: string,
): string {
  const scopeHash = sha256Hex(`${environmentId}\0${projectId ?? NO_PROJECT_KEY}`).slice(0, 16)
  return `${appId}.${scopeHash}`
}

export function miniAppPartition(environmentId: string, appId: string): string {
  const envHash = sha256Hex(environmentId).slice(0, 12)
  return `persist:miniapp-${appId}-${envHash}`
}

export function buildMiniAppUrlHost(appId: string, projectId: string | null | undefined): string {
  return `${appId}.${projectId ?? NO_PROJECT_KEY}`
}

export function parseMiniAppUrlHost(host: string): { appId: string; projectId: string } {
  const idx = host.indexOf('.')
  if (idx < 0) return { appId: host, projectId: NO_PROJECT_KEY }
  return { appId: host.slice(0, idx), projectId: host.slice(idx + 1) }
}
