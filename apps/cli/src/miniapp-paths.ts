import { existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SHARED_DTS_FILES = [
  'miniapp-author-api.d.ts',
  'composer-api.d.ts',
  'miniapp-host-api.d.ts',
  'layout-session-api.d.ts',
] as const

export { SHARED_DTS_FILES }

export function resolveCliMiniAppEntryPath(baseDir?: string): string | undefined {
  const here = baseDir ?? dirname(fileURLToPath(import.meta.url))
  const candidates = [
    join(here, 'miniapp-host-entry.mjs'),
    join(here, 'lib', 'miniapp-host-entry.mjs'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

export function resolveCliMiniAppSharedDtsDir(baseDir?: string): string | undefined {
  const here = baseDir ?? dirname(fileURLToPath(import.meta.url))
  const candidates = [
    join(here, 'miniapp-dts'),
    join(here, 'lib', 'miniapp-dts'),
  ]
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'miniapp-host-api.d.ts'))) return candidate
  }
  return undefined
}

export function resolveMiniAppSuperoneHome(nodeHome: string): string {
  const resolved = resolve(nodeHome)
  return basename(resolved) === 'node' ? dirname(resolved) : resolved
}
