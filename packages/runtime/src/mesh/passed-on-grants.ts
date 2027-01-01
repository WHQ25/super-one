import { grantScopeFor, intersectScopes, scopeEnforceable, type ScopedGrant } from '@superone/shared/environment/capability-scope'
import { canonicalJson, chainCapability, hexToBytes, meshSigningBytes, type MeshDelegation } from '@superone/shared/mesh/roster'
import { loadOrCreateIdentity } from '../server/identity'
import { notifyMeshGrantsRevoked, watchMeshGrants } from './grant-watch'
import { applyLocalLimits, effectiveCapabilityGrants, limitedCapabilities, readMeshLocalLimits } from './local-limits'
import { isDelegation } from './peer-links'
import { nodeMeshVerifier } from './sign'
import { meshStatus } from './store'

/**
 * Members that use this host through another member, over a connection of
 * their own (`member-tunnel.ts`).
 *
 * A member this host grants something may pass it on. It then reports the
 * steps it signed for the receivers with every `mesh.offers` exchange, and
 * this host admits a receiver to what both leave: the step, inside what this
 * host grants the member that signed it now. The steps live in memory and
 * only while that member's paired connection is open, so taking a step back,
 * narrowing this host's grant, or losing that member ends them at once.
 */

const MAX_STEPS = 1024

interface Passed { steps: MeshDelegation[]; stop(): void }

const passedByHome = new Map<string, Map<string, Passed>>()
/** Members being told now; two members that pass on to each other must not tell each other forever. */
const telling = new Set<string>()

function verified(nodeHome: string, granter: string, raw: unknown): MeshDelegation[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const status = meshStatus(nodeHome)
  const members = new Map((status.inMesh ? status.members ?? [] : []).map((member) => [member.key, member]))
  const publicKey = hexToBytes(members.get(granter)?.publicKey ?? '')
  if (!status.meshId || !publicKey) return []
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  const verifier = nodeMeshVerifier()
  return raw.slice(0, MAX_STEPS).filter((step): step is MeshDelegation => {
    if (!isDelegation(step) || step.meshId !== status.meshId || step.from !== granter || step.issuer !== granter) return false
    if (step.to === self || step.to === granter || !members.has(step.to)) return false
    return scopeEnforceable(step.capability, step.scope)
      && verifier.verify(publicKey, meshSigningBytes(step), Buffer.from(step.sig, 'base64url'))
  })
}

const stepKey = (step: MeshDelegation) => canonicalJson([step.to, step.capability, step.scope ?? null])

function tell(nodeHome: string, members: Iterable<string>, reason?: string): void {
  for (const member of members) {
    const key = `${nodeHome}\0${member}`
    if (telling.has(key)) continue
    telling.add(key)
    try {
      notifyMeshGrantsRevoked(nodeHome, member, reason)
    } finally {
      telling.delete(key)
    }
  }
}

/** Replace the steps `granter` passes on of this host's capabilities. Whoever loses one is cut off and may connect again on the rest. */
export function recordPassedOnSteps(nodeHome: string, granter: string, raw: unknown): void {
  const key = granter.toLowerCase()
  const passed = passedByHome.get(nodeHome) ?? new Map<string, Passed>()
  passedByHome.set(nodeHome, passed)
  const previous = passed.get(key)
  const steps = verified(nodeHome, key, raw)
  previous?.stop()
  if (steps.length === 0) passed.delete(key)
  else {
    passed.set(key, {
      steps,
      // What this host grants the member changed, and with it what the member's receivers may use.
      stop: watchMeshGrants(nodeHome, key, (reason) => tell(nodeHome, new Set(steps.map((step) => step.to)), reason)),
    })
  }
  const kept = new Set(steps.map(stepKey))
  tell(nodeHome, new Set((previous?.steps ?? []).filter((step) => !kept.has(stepKey(step))).map((step) => step.to)))
}

/** What a member may use on this host through the members that pass it on, after this host's local limits. */
function passedOnGrants(nodeHome: string, memberKey: string): ScopedGrant[] {
  const member = memberKey.toLowerCase()
  const grants: ScopedGrant[] = []
  for (const [granter, { steps }] of passedByHome.get(nodeHome) ?? []) {
    const mine = steps.filter((step) => step.to === member)
    if (mine.length === 0) continue
    for (const held of effectiveCapabilityGrants(nodeHome, granter)) {
      for (const step of mine) {
        const capability = chainCapability([held, step])
        if (!capability) continue
        const scope = intersectScopes(capability, grantScopeFor(held, capability), grantScopeFor(step, capability))
        if (scope !== undefined) grants.push({ capability, scope })
      }
    }
  }
  return applyLocalLimits(grants.map((grant) => ({ ...grant, scope: grant.scope ?? null })), limitedCapabilities(readMeshLocalLimits(nodeHome), member))
}

/** Everything that admits a member's call on this host: what it is granted here, and what is passed on to it. */
export function admittedCapabilityGrants(nodeHome: string, memberKey: string): Array<{ capability: string; scope?: Record<string, unknown> | null }> {
  return [...effectiveCapabilityGrants(nodeHome, memberKey), ...passedOnGrants(nodeHome, memberKey)]
}

/** Test seam: forget every step. */
export function resetPassedOnStepsForTests(): void {
  for (const passed of passedByHome.values()) for (const { stop } of passed.values()) stop()
  passedByHome.clear()
}
