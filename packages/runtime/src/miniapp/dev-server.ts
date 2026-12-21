import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MINIAPP_DEV_SERVER_FILE, type MiniAppDevServerStatus } from '@superone/shared/miniapp-types'
import type { MiniAppDevRegistry } from './dev-registry'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const REACHABLE_TIMEOUT_MS = 1_000

export function devServerSocketOrigin(origin: string): string {
  return origin.replace(/^http:/, 'ws:')
}

export async function readLoopbackDevServerOrigin(
  devRegistry: MiniAppDevRegistry,
  appId: string,
  activeAssetDir: string,
): Promise<string | null> {
  const reg = await devRegistry.lookupByAppId(appId)
  if (!reg || activeAssetDir !== reg.distDir) return null
  let raw: string
  try {
    raw = await readFile(join(reg.sourceDir, MINIAPP_DEV_SERVER_FILE), 'utf-8')
  } catch {
    return null
  }
  try {
    const candidate = (JSON.parse(raw) as { url?: unknown }).url
    if (typeof candidate !== 'string') return null
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(parsed.hostname)) return null
    return parsed.origin
  } catch {
    return null
  }
}

export function portFromOrigin(origin: string): number | undefined {
  try {
    const parsed = new URL(origin)
    if (parsed.port) return Number(parsed.port)
    return parsed.protocol === 'https:' ? 443 : 80
  } catch {
    return undefined
  }
}

export async function probeDevServer(
  devRegistry: MiniAppDevRegistry,
  appId: string,
  activeAssetDir: string,
): Promise<MiniAppDevServerStatus> {
  const origin = await readLoopbackDevServerOrigin(devRegistry, appId, activeAssetDir)
  if (!origin) return { active: false }
  const port = portFromOrigin(origin)
  try {
    await fetch(origin, { method: 'HEAD', signal: AbortSignal.timeout(REACHABLE_TIMEOUT_MS) })
    return { active: true, url: origin, port, reachable: true }
  } catch {
    return { active: false, url: origin, port, reachable: false }
  }
}

export async function fetchFromDevServer(origin: string, requestedPath: string): Promise<Response | null> {
  const normalized = requestedPath.startsWith('/') ? requestedPath : `/${requestedPath}`
  const target = normalized === '/' ? '/index.html' : normalized
  try {
    return await fetch(`${origin}${target}`, { redirect: 'manual' })
  } catch {
    return null
  }
}
