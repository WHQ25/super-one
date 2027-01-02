import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CAPABILITY_IDS, capabilitiesInEverything } from '@superone/shared/environment'
import { grantScopeFor, scopeEnforceable } from '@superone/shared/environment/capability-scope'
import { fileCache } from './file-cache'
import { notifyAllMeshGrantsRevoked, notifyMeshGrantsRevoked, notifyMeshOffersChanged } from './grant-watch'
import { listCapabilityGrants, listPassedOnGrants, type StoredGrant } from './grants'
import { deviceHome, isPersonalMeshHome, onlineMeshHomes, readPersonalMeshSettings } from './homes'
import { meshHeldPaths, meshSetAsidePaths } from './peer-links'
import { meshStatus } from './store'

/**
 * Limits set on the device itself. They are never written through the mesh
 * and no grant or role lifts them.
 */
export interface MeshLocalLimits {
  /** Capabilities switched off for every member. */
  disabledCapabilities: string[]
  /** Capabilities blocked for one member, by member key; `access` ends an admin's implicit access. */
  memberBlocks: Record<string, string[]>
}

const VALID_CAPABILITIES = new Set<string>(CAPABILITY_IDS)

function limitsPath(nodeHome: string): string {
  return join(nodeHome, 'mesh-preferences.json')
}

function normalizeCapabilities(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.filter((item): item is string => typeof item === 'string' && VALID_CAPABILITIES.has(item)))]
}

function normalizeBlocks(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string[]> = {}
  for (const [key, value] of Object.entries(raw)) {
    const blocked = normalizeCapabilities(value)
    if (/^[0-9a-f]{16,128}$/i.test(key) && blocked.length > 0) out[key.toLowerCase()] = blocked
  }
  return out
}

/** The limits written in one home; what holds in a mesh is `enforcedMeshLimits`. */
export const readMeshLocalLimits = fileCache(limitsPath, (nodeHome): MeshLocalLimits => {
  try {
    const parsed = JSON.parse(readFileSync(limitsPath(nodeHome), 'utf8')) as { disabledCapabilities?: unknown; memberBlocks?: unknown }
    return {
      disabledCapabilities: normalizeCapabilities(parsed?.disabledCapabilities),
      memberBlocks: normalizeBlocks(parsed?.memberBlocks),
    }
  } catch {
    return { disabledCapabilities: [], memberBlocks: {} }
  }
})

/** The limits that hold in one mesh: those of the device itself count in each of its personal meshes too. */
export function enforcedMeshLimits(home: string): MeshLocalLimits {
  const own = readMeshLocalLimits(home)
  if (!isPersonalMeshHome(home)) return own
  const device = readMeshLocalLimits(deviceHome(home))
  const memberBlocks = { ...device.memberBlocks }
  for (const [key, blocked] of Object.entries(own.memberBlocks)) memberBlocks[key] = [...new Set([...memberBlocks[key] ?? [], ...blocked])]
  return { disabledCapabilities: [...new Set([...device.disabledCapabilities, ...own.disabledCapabilities])], memberBlocks }
}

export function writeMeshLocalLimits(nodeHome: string, patch: Partial<MeshLocalLimits>): MeshLocalLimits {
  const current = readMeshLocalLimits(nodeHome)
  const next: MeshLocalLimits = {
    disabledCapabilities: normalizeCapabilities(patch.disabledCapabilities ?? current.disabledCapabilities),
    memberBlocks: normalizeBlocks(patch.memberBlocks ?? current.memberBlocks),
  }
  const file = limitsPath(nodeHome)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  // A tightened limit ends the live streams it no longer allows.
  const grew = (before: readonly string[], after: readonly string[]) => after.some((cap) => !before.includes(cap))
  for (const home of isPersonalMeshHome(nodeHome) ? [nodeHome] : onlineMeshHomes(nodeHome)) {
    if (grew(current.disabledCapabilities, next.disabledCapabilities)) {
      notifyAllMeshGrantsRevoked(home, 'limited on this device')
    } else {
      for (const [key, blocked] of Object.entries(next.memberBlocks)) {
        if (grew(current.memberBlocks[key] ?? [], blocked)) notifyMeshGrantsRevoked(home, key, 'limited on this device')
      }
    }
    notifyMeshOffersChanged(home)
  }
  return next
}

/** Block or unblock capabilities for one member. */
export function setMeshMemberBlocks(nodeHome: string, memberKey: string, blocked: readonly string[]): MeshLocalLimits {
  const memberBlocks = { ...readMeshLocalLimits(nodeHome).memberBlocks, [memberKey.toLowerCase()]: [...blocked] }
  return writeMeshLocalLimits(nodeHome, { memberBlocks })
}

export function readMeshDisabledCapabilities(nodeHome: string): string[] {
  return readMeshLocalLimits(nodeHome).disabledCapabilities
}

export function writeMeshDisabledCapabilities(nodeHome: string, disabled: readonly string[]): string[] {
  return writeMeshLocalLimits(nodeHome, { disabledCapabilities: [...disabled] }).disabledCapabilities
}

/** Capabilities this device withholds from one member of a mesh: switched off for all, or blocked for it. */
export function limitedCapabilities(home: string, memberKey: string): Set<string> {
  const limits = enforcedMeshLimits(home)
  return new Set([...limits.disabledCapabilities, ...(limits.memberBlocks[memberKey.toLowerCase()] ?? [])])
}

function roleOf(nodeHome: string, memberKey: string): { admin: boolean; controller: boolean } {
  const member = meshStatus(nodeHome).members?.find((row) => row.key === memberKey)
  return { admin: member?.owner === true || member?.admin === true, controller: member?.controller === true }
}

/**
 * In a personal mesh a role stands in for stored grants: a controller uses
 * the whole of a device that is a worker, settings included.
 */
function personalGrants(home: string, memberKey: string): StoredGrant[] {
  const { worker, left } = readPersonalMeshSettings(home)
  if (!worker || left || !roleOf(home, memberKey).controller) return []
  return [{ capability: '*', scope: null }, { capability: 'access', scope: null }]
}

/**
 * In a personal mesh a device carries every controller to the workers it is
 * connected to itself. It passes on only what it holds from them directly, so
 * a chain has one device in between and their number stays within the members'.
 */
function personalPassedOn(home: string, memberKey: string): Array<StoredGrant & { originMember: string }> {
  if (readPersonalMeshSettings(home).left || !roleOf(home, memberKey).controller) return []
  const direct = [...meshHeldPaths(home), ...meshSetAsidePaths(home)].filter((path) => path.path.length === 2 && path.origin !== memberKey)
  const steps = new Map(direct.map((path) => [`${path.origin}|${path.capability}`, { originMember: path.origin, capability: path.capability, scope: path.scope ?? null }]))
  return [...steps.values()]
}

/** Apply local limits to grants; "everything" is spelled out when a limit removes part of it. */
export function applyLocalLimits<T extends Pick<StoredGrant, 'capability' | 'scope'>>(grants: readonly T[], limited: ReadonlySet<string>): T[] {
  if (limited.size === 0) return [...grants]
  return grants.flatMap((grant) => {
    if (limited.has(grant.capability)) return []
    if (grant.capability !== '*') return [grant]
    return capabilitiesInEverything().filter((id) => !limited.has(id)).map((capability) => ({ ...grant, capability, scope: grantScopeFor(grant, capability) }))
  })
}

/**
 * What a member may use on this device: its grants, plus `access` when the
 * active roster makes it the owner or an admin, minus the local limits. A
 * stored grant whose scope this device cannot enforce admits nothing.
 */
export function effectiveCapabilityGrants(nodeHome: string, memberKey: string): StoredGrant[] {
  const key = memberKey.toLowerCase()
  const personal = isPersonalMeshHome(nodeHome)
  const stored = personal
    ? personalGrants(nodeHome, key)
    : listCapabilityGrants(nodeHome, key).filter((grant) => scopeEnforceable(grant.capability, grant.scope))
  const implicit: StoredGrant[] = !personal && !stored.some((grant) => grant.capability === 'access') && roleOf(nodeHome, key).admin
    ? [{ capability: 'access', scope: null }]
    : []
  return applyLocalLimits([...stored, ...implicit], limitedCapabilities(nodeHome, key))
}

/**
 * What a member may use through this device of the capabilities it holds
 * from other members: the stored steps, minus the same local limits. A role
 * adds nothing here; `access` is passed on only by name.
 */
export function effectivePassedOnGrants(nodeHome: string, memberKey: string): Array<StoredGrant & { originMember: string }> {
  const key = memberKey.toLowerCase()
  const stored = isPersonalMeshHome(nodeHome) ? personalPassedOn(nodeHome, key) : listPassedOnGrants(nodeHome, key).filter((grant) => scopeEnforceable(grant.capability, grant.scope))
  return applyLocalLimits(stored, limitedCapabilities(nodeHome, key))
}
