import { grantScopeFor, intersectScopes, scopeEnforceable, type ScopedGrant } from '@superone/shared/environment/capability-scope'
import { chainCapability, type MeshHeldPath } from '@superone/shared/mesh/roster'
import { loadOrCreateIdentity } from '../server/identity'
import { listCapabilityGrants } from './grants'
import { applyLocalLimits, effectivePassedOnGrants, limitedCapabilities, readMeshLocalLimits } from './local-limits'
import { meshHeldPaths, meshSetAsidePaths } from './peer-links'
import { meshStatus } from './store'

/**
 * How a member's call for another environment may leave this host.
 *
 * Each member decides only its own step. The call is admitted by a step this
 * host passes on to the caller with the target as its provider, or by
 * "everything" (`*`) this host grants the caller, which includes what the
 * host holds from others except `access`. Either way the host must hold the
 * capability from the target by a verified chain, and the caller gets what
 * both leave: the step inside the chain's scope. A named grant of the host's
 * own capability admits nothing here. A target outside the roster has no
 * chain, so only "everything" reaches it. The host's local limits apply.
 */
export interface RoutedPath {
  /** Environment the call is sent to: the member that passed the capability to this host, or the target itself. */
  nextHop: string
  /** Links from this host to the provider. */
  hops: number
  /** Roster key of the target; null when it is outside the roster. */
  targetKey: string | null
  /** What the caller may use on the target by this path. */
  grants: ScopedGrant[]
  /** False while the link to the member that passed the capability on is closed: nothing was withdrawn, and nothing goes through. */
  reachable: boolean
  /** The chain this host holds the capability by; absent for a target outside the roster. */
  held?: MeshHeldPath
}

/** The paths a member's call for `environmentId` may take through this host, open links first and then shortest; none when it is not admitted. */
export function routedPaths(nodeHome: string, callerKey: string, environmentId: string): RoutedPath[] {
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.members) return []
  const caller = callerKey.toLowerCase()
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  const limited = limitedCapabilities(readMeshLocalLimits(nodeHome), caller)
  const everything = applyLocalLimits(
    listCapabilityGrants(nodeHome, caller).filter((grant) => grant.capability === '*' && scopeEnforceable('*', grant.scope)),
    limited,
  )
  const target = status.members.find((member) => member.environmentId === environmentId)
  if (!target) {
    return everything.length > 0 ? [{ nextHop: environmentId, hops: 1, targetKey: null, grants: everything, reachable: true }] : []
  }
  if (target.key === self || target.key === caller) return []
  const admitting: ScopedGrant[] = [
    ...effectivePassedOnGrants(nodeHome, caller).filter((grant) => grant.originMember.toLowerCase() === target.key),
    ...everything,
  ]
  const members = new Map(status.members.map((member) => [member.key, member]))
  const paths: RoutedPath[] = []
  const held = [
    ...meshHeldPaths(nodeHome).map((path) => ({ path, reachable: true })),
    ...meshSetAsidePaths(nodeHome).map((path) => ({ path, reachable: false })),
  ]
  for (const { path, reachable } of held) {
    if (path.origin !== target.key || path.path.includes(caller) || !path.path.every((key) => members.has(key))) continue
    const next = members.get(path.path[path.path.length - 2] ?? '')
    if (!next) continue
    const grants = admitting.flatMap((grant) => {
      const capability = chainCapability([path, grant])
      if (!capability) return []
      const scope = intersectScopes(capability, grantScopeFor(path, capability), grantScopeFor(grant, capability))
      return scope === undefined ? [] : [{ capability, scope }]
    })
    if (grants.length > 0) paths.push({ nextHop: next.environmentId, hops: path.path.length - 1, targetKey: target.key, grants, reachable, held: path })
  }
  return paths.sort((left, right) => Number(right.reachable) - Number(left.reachable) || left.hops - right.hops)
}
