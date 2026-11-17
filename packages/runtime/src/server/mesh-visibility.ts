import { existsSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { EnvironmentEventEnvelope } from '@superone/shared/environment'

export interface MeshClientView {
  mesh?: boolean
  meshHarnessAllow?: string[] | null
}

export function meshHarnessFilterActive(client: MeshClientView): boolean {
  return client.mesh === true && Array.isArray(client.meshHarnessAllow)
}

export function meshSessionVisible(client: MeshClientView, harnessId: string | null | undefined): boolean {
  if (!meshHarnessFilterActive(client)) return true
  return typeof harnessId === 'string' && client.meshHarnessAllow!.includes(harnessId)
}

export function meshRows<T extends { harnessId?: string | null }>(client: MeshClientView, rows: readonly T[]): T[] {
  if (!meshHarnessFilterActive(client)) return rows as T[]
  return rows.filter((row) => meshSessionVisible(client, row.harnessId))
}

export function meshEventVisible(
  client: MeshClientView,
  event: Pick<EnvironmentEventEnvelope, 'aggregateType' | 'aggregateId' | 'payload'>,
  harnessOf: (sessionId: string) => string | null | undefined,
): boolean {
  if (!meshHarnessFilterActive(client)) return true
  if (event.aggregateType !== 'session' && event.aggregateType !== 'interaction') return true
  const payload = event.payload
  const payloadSessionId = payload && typeof payload === 'object' && typeof (payload as { sessionId?: unknown }).sessionId === 'string'
    ? (payload as { sessionId: string }).sessionId
    : undefined
  const sessionId = event.aggregateType === 'session' ? event.aggregateId : (payloadSessionId ?? event.aggregateId)
  const recorded = harnessOf(sessionId)
  const declared = payload && typeof payload === 'object' && typeof (payload as { harnessId?: unknown }).harnessId === 'string'
    ? (payload as { harnessId: string }).harnessId
    : undefined
  return meshSessionVisible(client, recorded ?? declared)
}

function realpathNearest(rawPath: string): string {
  const abs = resolve(rawPath)
  const missing: string[] = []
  let cur = abs
  while (!existsSync(cur)) {
    const parent = dirname(cur)
    if (parent === cur) return abs
    missing.unshift(relative(parent, cur))
    cur = parent
  }
  try {
    const real = realpathSync(cur)
    return missing.length > 0 ? join(real, ...missing) : real
  } catch {
    return abs
  }
}

function normalizeForPlatform(p: string): string {
  return process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p
}

export function meshProjectPathRefused(targetPath: string, nodeHome: string): boolean {
  const home = normalizeForPlatform(realpathNearest(nodeHome))
  const target = normalizeForPlatform(realpathNearest(targetPath))
  return pathContains(home, target) || pathContains(target, home)
}

export function meshFilePathRefused(targetPath: string, nodeHome: string): boolean {
  const home = normalizeForPlatform(realpathNearest(nodeHome))
  const target = normalizeForPlatform(realpathNearest(targetPath))
  return pathContains(home, target)
}

function pathContains(parent: string, child: string): boolean {
  if (parent === child) return true
  const rel = relative(parent, child)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
