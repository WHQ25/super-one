import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { MeshRecord } from '@superone/shared/mesh/roster'
import { openNodeDatabase } from '../db/database'
import { nodeIdentityPaths } from '../server/node-paths'
import { existingMeshDbPaths } from './db-path'

let legacyRevokeHook: ((nodeHome: string, ids: readonly string[]) => void) | null = null

export function onLegacyIdsRemembered(hook: ((nodeHome: string, ids: readonly string[]) => void) | null): void {
  legacyRevokeHook = hook
}

export function legacyRefusalPath(nodeHome: string): string {
  return `${nodeIdentityPaths(nodeHome).secretsDir}/legacy-refusals.json`
}

export function legacyIdsInRecords(records: readonly MeshRecord[]): string[] {
  const ids = new Set<string>()
  for (const record of records) {
    if (record.typ !== 'entry' || !record.legacy) continue
    for (const id of record.legacy) {
      if (id) ids.add(id)
    }
  }
  return [...ids]
}

export function legacyKeyRefused(nodeHome: string, keyId: string): boolean {
  const file = legacyRefusalPath(nodeHome)
  if (!existsSync(file)) return false
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { identifiers?: unknown }
    return Array.isArray(parsed.identifiers) && parsed.identifiers.includes(keyId)
  } catch {
    return false
  }
}

export function rememberLegacyIds(nodeHome: string, ids: readonly string[]): void {
  const existingIds = (() => {
    const file = legacyRefusalPath(nodeHome)
    if (!existsSync(file)) return [] as string[]
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { identifiers?: unknown }
      return Array.isArray(parsed.identifiers) ? parsed.identifiers.filter((item): item is string => typeof item === 'string') : []
    } catch {
      return [] as string[]
    }
  })()
  const merged = [...new Set([...existingIds, ...ids])]
  const file = legacyRefusalPath(nodeHome)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, `${JSON.stringify({ identifiers: merged }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  if (merged.length === 0) return
  const now = Date.now()
  for (const dbPath of existingMeshDbPaths(nodeHome)) {
    if (!existsSync(dbPath)) continue
    const db = openNodeDatabase(dbPath)
    try {
      const revoke = db.prepare(
        `UPDATE client_sessions SET revoked_at = ?
         WHERE revoked_at IS NULL AND (client_session_id = ? OR device_public_key_fingerprint = ?)`,
      )
      for (const id of merged) revoke.run(now, id, id)
    } finally {
      db.close()
    }
  }
  try {
    legacyRevokeHook?.(nodeHome, merged)
  } catch {}
}
