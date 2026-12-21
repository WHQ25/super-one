import { encodeMiniAppOrigin, miniAppPartition, parseMiniAppUrlHost } from '@superone/shared/miniapp-url'

export interface RegisteredMiniAppOrigin {
  originHost: string
  environmentId: string
  projectId: string | null
  appId: string
  partition: string
  isDev: boolean
  devServerPort?: number
  loopbackConnectionId?: string
  loopbackTunnelV1?: boolean
}

const registry = new Map<string, RegisteredMiniAppOrigin>()

export function registerMiniAppOrigin(input: {
  environmentId: string
  projectId: string | null
  appId: string
  isDev?: boolean
  devServerPort?: number
  loopbackConnectionId?: string
  loopbackTunnelV1?: boolean
}): RegisteredMiniAppOrigin {
  const originHost = encodeMiniAppOrigin(input.environmentId, input.projectId, input.appId)
  const record: RegisteredMiniAppOrigin = {
    originHost,
    environmentId: input.environmentId,
    projectId: input.projectId,
    appId: input.appId,
    partition: miniAppPartition(input.environmentId, input.appId),
    isDev: input.isDev === true,
    ...(input.devServerPort !== undefined ? { devServerPort: input.devServerPort } : {}),
    ...(input.loopbackConnectionId ? { loopbackConnectionId: input.loopbackConnectionId } : {}),
    ...(input.loopbackTunnelV1 !== undefined ? { loopbackTunnelV1: input.loopbackTunnelV1 } : {}),
  }
  registry.set(originHost, record)
  return record
}

export function resolveMiniAppOrigin(originHost: string): RegisteredMiniAppOrigin | null {
  const direct = registry.get(originHost)
  if (direct) return direct
  try {
    const parsed = parseMiniAppUrlHost(originHost)
    return registry.get(`${parsed.appId}.${parsed.projectId}`) ?? null
  } catch {
    return null
  }
}

export function resolveMiniAppOriginByPartition(partition: string): RegisteredMiniAppOrigin[] {
  const matches: RegisteredMiniAppOrigin[] = []
  for (const record of registry.values()) {
    if (record.partition === partition) matches.push(record)
  }
  return matches
}

export function unregisterMiniAppOrigin(environmentId: string, projectId: string | null, appId: string): void {
  registry.delete(encodeMiniAppOrigin(environmentId, projectId, appId))
}

export function clearMiniAppOriginsForEnvironment(environmentId: string): void {
  for (const [host, record] of registry) {
    if (record.environmentId === environmentId) registry.delete(host)
  }
}

export function resetMiniAppOriginRegistry(): void {
  registry.clear()
}
