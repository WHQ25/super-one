import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CAPABILITY_IDS } from '@superone/shared/environment/capability-catalog'

const VALID_CAPABILITIES = new Set<string>(CAPABILITY_IDS)

function preferencesPath(nodeHome: string): string {
  return join(nodeHome, 'mesh-preferences.json')
}

function normalizeDisabled(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !VALID_CAPABILITIES.has(item) || seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}

export function readMeshDisabledCapabilities(nodeHome: string): string[] {
  const file = preferencesPath(nodeHome)
  if (!existsSync(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { disabledCapabilities?: unknown }
    return normalizeDisabled(parsed?.disabledCapabilities)
  } catch {
    return []
  }
}

export function writeMeshDisabledCapabilities(nodeHome: string, disabled: readonly string[]): string[] {
  const normalized = normalizeDisabled(disabled)
  const file = preferencesPath(nodeHome)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ disabledCapabilities: normalized }, null, 2)}\n`, 'utf8')
  return normalized
}
