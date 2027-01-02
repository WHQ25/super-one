import { canonicalJson, type MeshDelegation } from '@superone/shared/mesh/roster'
import { loadOrCreateIdentity } from '../server/identity'
import { isPersonalMeshHome } from './homes'
import { listCapabilityGrants, replaceCapabilityGrants, type StoredGrant } from './grants'
import { effectiveCapabilityGrants, effectivePassedOnGrants } from './local-limits'
import { meshHeldPaths, meshSetAsidePaths, pathPassesOn } from './peer-links'
import { signMeshRecord } from './sign'
import { meshStatus } from './store'

/**
 * The signed side of passing a capability on.
 *
 * Every grant is a step its granter signs for the receiver: capability, scope
 * and receiver. What a member is offered is a chain of these from the
 * provider, so it can check that nobody offers a capability it was not given
 * and that scopes only narrow. This device signs its own steps when a grant
 * is written and keeps them with the rows; the chains it was given live with
 * the peer reports (`peer-links.ts`).
 */

type Step = { to: string; capability: string; scope: Record<string, unknown> | null }

/** Signs a step as this device in its active mesh; null when it is in none. */
function stepSigner(nodeHome: string): ((step: Step) => MeshDelegation) | null {
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.meshId) return null
  const meshId = status.meshId
  const identity = loadOrCreateIdentity(nodeHome)
  return (step) => signMeshRecord(identity.privateKeyPem, {
    typ: 'delegation' as const,
    meshId,
    issuer: identity.publicKeyFingerprint,
    issuedAt: Date.now(),
    from: identity.publicKeyFingerprint,
    to: step.to.toLowerCase(),
    capability: step.capability,
    scope: step.scope,
  })
}

/**
 * Write a member's grants, signing each step. A step passed on from another
 * member is refused unless this device holds that capability from it, in a
 * scope that covers the step, by a path the receiver is not already on.
 */
export function writeMeshGrants(nodeHome: string, input: unknown, writerFingerprint?: string): { ok: boolean; reason?: string } {
  // In a personal mesh roles decide, so a stored grant would change nothing.
  if (isPersonalMeshHome(nodeHome)) return { ok: false, reason: 'roles_decide' }
  const body = (input ?? {}) as { memberFingerprint?: unknown; originMember?: unknown; grants?: unknown }
  const origin = typeof body.originMember === 'string' ? body.originMember.toLowerCase() : ''
  if (origin && typeof body.memberFingerprint === 'string' && Array.isArray(body.grants)) {
    const member = body.memberFingerprint.toLowerCase()
    const held = meshHeldPaths(nodeHome).filter((path) => path.origin === origin && !path.path.includes(member))
    for (const grant of body.grants as Array<{ capability?: unknown; scope?: unknown }>) {
      const step = { capability: String(grant?.capability ?? ''), scope: (grant?.scope ?? null) as Record<string, unknown> | null }
      if (!held.some((path) => pathPassesOn(path, step))) return { ok: false, reason: 'not_held' }
    }
  }
  const sign = stepSigner(nodeHome)
  return replaceCapabilityGrants(nodeHome, origin ? { ...body, originMember: origin } : input, writerFingerprint, sign ?? undefined)
}

/** The step stored with a grant when it still says what the grant says; otherwise a fresh one. */
function stepOf(grant: StoredGrant, member: string, self: string, meshId: string, sign: (step: Step) => MeshDelegation): MeshDelegation {
  const scope = grant.scope ?? null
  const stored = grant.delegation
  if (stored
    && stored.meshId === meshId && stored.from === self && stored.to === member
    && stored.capability === grant.capability && canonicalJson(stored.scope ?? null) === canonicalJson(scope)) {
    return stored
  }
  return sign({ to: member, capability: grant.capability, scope })
}

/**
 * The chains this device offers a member: one step for each of its own
 * capabilities it grants, and, for each step it passes on, the chain it holds
 * from the provider with its own step added. Local limits apply to both. A
 * passed-on step whose provider chain is gone, has narrowed below the step,
 * or already runs through the member is not offered.
 */
export function meshOfferChains(nodeHome: string, memberKey: string): MeshDelegation[][] {
  const sign = stepSigner(nodeHome)
  const meshId = meshStatus(nodeHome).meshId
  if (!sign || !meshId) return []
  const member = memberKey.toLowerCase()
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  const step = (grant: StoredGrant) => stepOf(grant, member, self, meshId, sign)
  const chains = effectiveCapabilityGrants(nodeHome, member).map((grant) => [step(grant)])
  const personal = isPersonalMeshHome(nodeHome)
  const held = meshHeldPaths(nodeHome).filter((path) => !path.path.includes(member) && (!personal || path.path.length === 2))
  for (const grant of effectivePassedOnGrants(nodeHome, member)) {
    for (const path of held) {
      if (path.origin === grant.originMember.toLowerCase() && pathPassesOn(path, grant)) chains.push([...path.chain, step(grant)])
    }
  }
  return chains
}

/**
 * This device's steps that pass a member's own capabilities on to others, for
 * that member: it admits whoever connects to it through this device by them
 * (`passed-on-grants.ts`). Local limits apply, and a step this device holds
 * no chain for is left out.
 */
export function meshPassedOnSteps(nodeHome: string, originKey: string): MeshDelegation[] {
  const sign = stepSigner(nodeHome)
  const meshId = meshStatus(nodeHome).meshId
  if (!sign || !meshId) return []
  const origin = originKey.toLowerCase()
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  const held = meshHeldPaths(nodeHome).filter((path) => path.origin === origin)
  const receivers = new Set(listCapabilityGrants(nodeHome)
    .filter((row) => row.originMember?.toLowerCase() === origin && row.memberFingerprint)
    .map((row) => row.memberFingerprint!.toLowerCase()))
  return [...receivers].flatMap((member) => effectivePassedOnGrants(nodeHome, member)
    .filter((grant) => grant.originMember.toLowerCase() === origin && held.some((path) => !path.path.includes(member) && pathPassesOn(path, grant)))
    .map((grant) => stepOf(grant, member, self, meshId, sign)))
}

/** Members whose capabilities this device passes on to `memberKey` while its link to them is closed. */
export function meshAwayOrigins(nodeHome: string, memberKey: string): string[] {
  const reached = new Set(meshHeldPaths(nodeHome).map((path) => path.origin))
  const setAside = new Set(meshSetAsidePaths(nodeHome).map((path) => path.origin))
  const origins = effectivePassedOnGrants(nodeHome, memberKey).map((grant) => grant.originMember.toLowerCase())
  return [...new Set(origins)].filter((origin) => setAside.has(origin) && !reached.has(origin))
}
