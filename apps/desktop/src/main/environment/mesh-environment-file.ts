import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MeshEnvironmentStore, SavedMeshEnvironment } from './mesh-agent-environments'
import { meshEnvironmentId } from './mesh-environment-id'

function isSaved(value: unknown): value is SavedMeshEnvironment {
  const row = value as Partial<SavedMeshEnvironment> | null
  const record = row?.record
  return typeof row?.meshId === 'string' && typeof row.via === 'string' && typeof record?.nodePublicKeyFingerprint === 'string'
    && record.connectionId === meshEnvironmentId(record.nodePublicKeyFingerprint)
    && typeof record.environmentId === 'string' && typeof record.label === 'string' && Array.isArray(record.endpointProfiles)
}

/** `mesh-environments.json`. A file that cannot be read or written only costs the list after a restart. */
export function meshEnvironmentFile(dataDir: string, warn: (line: string) => void): MeshEnvironmentStore {
  const path = join(dataDir, 'mesh-environments.json')
  return {
    load() {
      try {
        const { environments } = JSON.parse(readFileSync(path, 'utf8')) as { environments?: unknown }
        return Array.isArray(environments) ? environments.filter(isSaved) : []
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warn(`[mesh] saved environments not read: ${String(error)}`)
        return []
      }
    },
    save(environments) {
      try {
        writeFileSync(path, JSON.stringify({ version: 1, environments }, null, 2), 'utf8')
      } catch (error) {
        warn(`[mesh] environments not saved: ${String(error)}`)
      }
    },
  }
}
