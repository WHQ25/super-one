import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CAPABILITY_IDS, capabilitiesInEverything } from '@superone/shared/environment'
import { grantScopeFor, scopeEnforceable } from '@superone/shared/environment/capability-scope'
import { notifyAllMeshGrantsRevoked, notifyMeshGrantsRevoked, notifyMeshOffersChanged } from './grant-watch'
import { listCapabilityGrants, listPassedOnGrants, type StoredGrant } from './grants'
import { meshStatus } from './store'

/**
 * Limits set on the device itself. They are never written through the mesh
 * and no grant or role lifts them. Contract: docs/proposals/device-mesh.md §8.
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

/** Cache a value derived from a file until its mtime changes; grant checks run on every call. */
function fileCache<T>(read: (file: string) => T): (file: string) => T {
  const cache = new Map<string, { mtimeMs: number; value: T }>()
  return (file) => {
    let mtimeMs = -1
    try {
      mtimeMs = statSync(file).mtimeMs
    } catch {
      // missing file: cache under mtime -1
    }
    const hit = cache.get(file)
    if (hit && hit.mtimeMs === mtimeMs) return hit.value
    const value = read(file)
    cache.set(file, { mtimeMs, value })
    return value
  }
}

const cachedLimits = fileCache((file): MeshLocalLimits => {
  if (!existsSync(file)) return { disabledCapabilities: [], memberBlocks: {} }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { disabledCapabilities?: unknown; memberBlocks?: unknown }
    return {
      disabledCapabilities: normalizeCapabilities(parsed?.disabledCapabilities),
      memberBlocks: normalizeBlocks(parsed?.memberBlocks),
    }
  } catch {
    return { disabledCapabilities: [], memberBlocks: {} }
  }
})

export function readMeshLocalLimits(nodeHome: string): MeshLocalLimits {
  return cachedLimits(limitsPath(nodeHome))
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
  if (grew(current.disabledCapabilities, next.disabledCapabilities)) {
    notifyAllMeshGrantsRevoked(nodeHome, 'limited on this device')
  } else {
    for (const [key, blocked] of Object.entries(next.memberBlocks)) {
      if (grew(current.memberBlocks[key] ?? [], blocked)) notifyMeshGrantsRevoked(nodeHome, key, 'limited on this device')
    }
  }
  notifyMeshOffersChanged(nodeHome)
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

/** Capabilities this device withholds from one member: switched off for all, or blocked for it. */
export function limitedCapabilities(limits: MeshLocalLimits, memberKey: string): Set<string> {
  return new Set([...limits.disabledCapabilities, ...(limits.memberBlocks[memberKey.toLowerCase()] ?? [])])
}

const cachedRoles = fileCache((_file: string) => new Map<string, boolean>())

function holdsAdminRole(nodeHome: string, memberKey: string): boolean {
  const roles = cachedRoles(join(nodeHome, 'secrets', 'mesh-roster.json'))
  let role = roles.get(memberKey)
  if (role === undefined) {
    const member = meshStatus(nodeHome).members?.find((row) => row.key === memberKey)
    role = member?.owner === true || member?.admin === true
    roles.set(memberKey, role)
  }
  return role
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
  const stored = listCapabilityGrants(nodeHome, key).filter((grant) => scopeEnforceable(grant.capability, grant.scope))
  const implicit: StoredGrant[] = !stored.some((grant) => grant.capability === 'access') && holdsAdminRole(nodeHome, key)
    ? [{ capability: 'access', scope: null }]
    : []
  return applyLocalLimits([...stored, ...implicit], limitedCapabilities(readMeshLocalLimits(nodeHome), key))
}

/**
 * What a member may use through this device of the capabilities it holds
 * from other members: the stored steps, minus the same local limits. A role
 * adds nothing here; `access` is passed on only by name.
 */
export function effectivePassedOnGrants(nodeHome: string, memberKey: string): Array<StoredGrant & { originMember: string }> {
  const key = memberKey.toLowerCase()
  const stored = listPassedOnGrants(nodeHome, key).filter((grant) => scopeEnforceable(grant.capability, grant.scope))
  return applyLocalLimits(stored, limitedCapabilities(readMeshLocalLimits(nodeHome), key))
}
