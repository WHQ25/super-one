import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { nodeIdentityPaths } from '../server/node-paths'
import { writeSecretFile } from '../server/secret-file'
import { fileCache } from './file-cache'

/**
 * Where a device keeps the meshes it is in.
 *
 * A mesh's state (roster, roster key, grants, limits, activity, what its
 * members report) is kept under one directory shaped like a node home, its
 * mesh home. A managed mesh uses the node home itself and is one at a time.
 * Each personal mesh has a mesh home of its own, and all of them are online
 * together. Everything that takes a `nodeHome` and reads mesh state takes a
 * mesh home, so what a device may do in one mesh is never read in another.
 * The device's identity stays one: `loadOrCreateIdentity` answers for the
 * device whichever home it is given.
 */

const MESH_ID = /^[0-9a-f]{64}$/
const MESHES = join('secrets', 'meshes')

const PERSONAL_HOME = /^(.+)[\\/]secrets[\\/]meshes[\\/][0-9a-f]{64}$/

/** The node home a mesh home belongs to; a node home is its own. */
export function deviceHome(home: string): string {
  return PERSONAL_HOME.exec(home)?.[1] ?? home
}

export function isPersonalMeshHome(home: string): boolean {
  return PERSONAL_HOME.test(home)
}

export function personalMeshHome(nodeHome: string, meshId: string): string {
  const id = meshId.toLowerCase()
  if (!MESH_ID.test(id)) throw new Error('invalid mesh id')
  return join(deviceHome(nodeHome), MESHES, id)
}

/** What this device decides for itself in a personal mesh. It is never signed and no other device changes it. */
export interface PersonalMeshSettings {
  /** Whether the controllers of the mesh may use this device. */
  worker: boolean
  /** Left: kept to come back to, and neither serves nor dials. */
  left: boolean
  /** Written since the role alone decides who uses this device (`settlePersonalMeshWorker`). */
  settled: boolean
}

const settingsPath = (home: string) => join(home, 'mesh-settings.json')

export const readPersonalMeshSettings = fileCache(settingsPath, (home): PersonalMeshSettings => {
  try {
    const raw = JSON.parse(readFileSync(settingsPath(home), 'utf8')) as Partial<PersonalMeshSettings>
    return { worker: raw.worker === true, left: raw.left === true, settled: raw.settled === true }
  } catch {
    // Without readable settings this device lets nobody use it.
    return { worker: false, left: false, settled: false }
  }
})

export function writePersonalMeshSettings(home: string, patch: Partial<Omit<PersonalMeshSettings, 'settled'>>): PersonalMeshSettings {
  const next = { ...readPersonalMeshSettings(home), ...patch, settled: true }
  writeSecretFile(settingsPath(home), `${JSON.stringify(next)}\n`)
  return next
}

/** Every personal mesh kept on this device, left ones included, in a stable order. */
export function personalMeshHomes(nodeHome: string): string[] {
  const root = join(deviceHome(nodeHome), MESHES)
  if (!existsSync(root)) return []
  return readdirSync(root).filter((name) => MESH_ID.test(name)).sort()
    .map((name) => join(root, name))
    .filter((home) => existsSync(nodeIdentityPaths(home).meshRoster))
}

/**
 * The homes of every mesh this device is in now: the managed mesh's slot,
 * which may be empty, then each personal mesh.
 */
export function onlineMeshHomes(nodeHome: string): string[] {
  return [deviceHome(nodeHome), ...personalMeshHomes(nodeHome).filter((home) => !readPersonalMeshSettings(home).left)]
}

/** The home of a personal mesh kept on this device, a left one included; null for any other id. */
export function keptPersonalMeshHome(nodeHome: string, meshId: string): string | null {
  if (!MESH_ID.test(meshId.toLowerCase())) return null
  const home = personalMeshHome(nodeHome, meshId)
  return existsSync(nodeIdentityPaths(home).meshRoster) ? home : null
}
