import { grantLimits, grantScopeFor, intersectScopes, scopeNarrows } from '../environment/capability-scope'
import {
  hexToBytes,
  verifyWith,
  type MeshDelegation,
  type MeshVerifier,
  type RosterMember,
} from './roster-encoding'

type Scope = Record<string, unknown> | null

/**
 * The capability a chain passes on: the one its steps name, or `*` when every
 * step is "everything". Null when two steps name different capabilities, or
 * when `access` rides on a `*` step: `access` is passed on only by name.
 */
export function chainCapability(chain: readonly Pick<MeshDelegation, 'capability'>[]): string | null {
  const named = new Set(chain.map((step) => step.capability).filter((capability) => capability !== '*'))
  if (named.size > 1) return null
  const [capability] = [...named]
  if (capability === undefined) return chain.length > 0 ? '*' : null
  if (capability === 'access' && chain.some((step) => step.capability === '*')) return null
  return capability
}

/** What a chain leaves of its capability: the intersection of every step. Undefined when that is nothing. */
export function chainScope(chain: readonly Pick<MeshDelegation, 'capability' | 'scope'>[]): Scope | undefined {
  const capability = chainCapability(chain)
  if (!capability) return undefined
  let current: Scope | undefined = null
  for (const step of chain) {
    if (!grantLimits(step, capability)) return undefined
    current = intersectScopes(capability, current, grantScopeFor(step, capability))
    if (current === undefined) return undefined
  }
  return current
}

export function acceptDelegationChain(
  chain: readonly MeshDelegation[],
  members: readonly RosterMember[],
  verifier: MeshVerifier,
  self?: string,
): { ok: true } | { ok: false; reason: string } {
  if (chain.length === 0) return { ok: false, reason: 'empty' }
  const selfKey = self?.toLowerCase()
  if (selfKey && chain.some((row) => row.from.toLowerCase() === selfKey || row.to.toLowerCase() === selfKey)) {
    return { ok: false, reason: 'loop' }
  }
  const capability = chainCapability(chain)
  if (!capability) return { ok: false, reason: 'capability_mismatch' }
  const visited = new Set<string>()
  const baseMeshId = chain[0]!.meshId.toLowerCase()
  let previous: Scope = null
  for (let i = 0; i < chain.length; i += 1) {
    const record = chain[i]!
    const fromKey = record.from.toLowerCase()
    const toKey = record.to.toLowerCase()
    if (record.meshId.toLowerCase() !== baseMeshId) return { ok: false, reason: 'cross_mesh' }
    if (fromKey === toKey || visited.has(fromKey)) return { ok: false, reason: 'loop' }
    if (i > 0 && chain[i - 1]!.to.toLowerCase() !== fromKey) return { ok: false, reason: 'discontinuous_chain' }
    if (i < chain.length - 1 && visited.has(toKey)) return { ok: false, reason: 'loop' }
    visited.add(fromKey)
    const signer = members.find((member) => member.key === fromKey)
    const raw = signer ? hexToBytes(signer.publicKey) : null
    if (!signer || !raw || record.issuer.toLowerCase() !== signer.key || !verifyWith(verifier, raw, record)) {
      return { ok: false, reason: 'invalid_signature' }
    }
    if (!grantLimits(record, capability)) return { ok: false, reason: 'scope_unregistered' }
    const scope = grantScopeFor(record, capability)
    if (i > 0 && !scopeNarrows(capability, previous, scope)) return { ok: false, reason: 'scope_widened' }
    previous = scope
  }
  return { ok: true }
}

/** A capability a member holds from its provider through a verified chain. */
export interface MeshHeldPath {
  /** The provider: the member that signed the first step. */
  origin: string
  /** The capability the chain passes on; `*` is everything but `access`. */
  capability: string
  /** What every step leaves of it. */
  scope: Scope
  /** Members from the provider to the holder, both included. */
  path: string[]
  chain: MeshDelegation[]
}

/**
 * Check a chain a member offers this device, and read what it gives. The
 * chain must end at this device with a step the offering member signed, stay
 * in this device's mesh among its current members, never pass through this
 * device earlier, and only narrow. A member can therefore offer nothing it
 * was not given.
 */
export function acceptOfferChain(
  chain: readonly MeshDelegation[],
  input: { self: string; granter: string; meshId: string; members: readonly RosterMember[]; verifier: MeshVerifier },
): { ok: true; held: MeshHeldPath } | { ok: false; reason: string } {
  const self = input.self.toLowerCase()
  const last = chain[chain.length - 1]
  if (!last) return { ok: false, reason: 'empty' }
  if (chain[0]!.meshId.toLowerCase() !== input.meshId.toLowerCase()) return { ok: false, reason: 'cross_mesh' }
  if (last.to.toLowerCase() !== self || last.from.toLowerCase() !== input.granter.toLowerCase()) return { ok: false, reason: 'wrong_recipient' }
  if (chain.some((step, index) => step.from.toLowerCase() === self || (index < chain.length - 1 && step.to.toLowerCase() === self))) {
    return { ok: false, reason: 'loop' }
  }
  const verified = acceptDelegationChain(chain, input.members, input.verifier)
  if (!verified.ok) return verified
  const capability = chainCapability(chain)
  const scope = chainScope(chain)
  if (!capability || scope === undefined) return { ok: false, reason: 'scope_empty' }
  const origin = chain[0]!.from.toLowerCase()
  return {
    ok: true,
    held: { origin, capability, scope, path: [origin, ...chain.map((step) => step.to.toLowerCase())], chain: [...chain] },
  }
}

/**
 * Check a chain a member presents to the provider it starts at, and read
 * what it gives that member. The first step must be this device's own, the
 * last must name the member that presents it, and the chain must stay in
 * this device's mesh among its current members, pass through neither of the
 * two in between, and only narrow. Whether the first step is still this
 * device's current grant is the caller's to check: a signature does not say.
 */
export function acceptPresentedChain(
  chain: readonly MeshDelegation[],
  input: { self: string; consumer: string; meshId: string; members: readonly RosterMember[]; verifier: MeshVerifier },
): { ok: true; held: MeshHeldPath } | { ok: false; reason: string } {
  const self = input.self.toLowerCase()
  const consumer = input.consumer.toLowerCase()
  const first = chain[0]
  const last = chain[chain.length - 1]
  if (!first || !last) return { ok: false, reason: 'empty' }
  if (first.meshId.toLowerCase() !== input.meshId.toLowerCase()) return { ok: false, reason: 'cross_mesh' }
  if (first.from.toLowerCase() !== self) return { ok: false, reason: 'wrong_provider' }
  if (last.to.toLowerCase() !== consumer || consumer === self) return { ok: false, reason: 'wrong_recipient' }
  const passesAgain = chain.some((step, index) => {
    const from = step.from.toLowerCase()
    const to = step.to.toLowerCase()
    return to === self || (index > 0 && from === self) || from === consumer || (index < chain.length - 1 && to === consumer)
  })
  if (passesAgain) return { ok: false, reason: 'loop' }
  const verified = acceptDelegationChain(chain, input.members, input.verifier)
  if (!verified.ok) return verified
  const capability = chainCapability(chain)
  const scope = chainScope(chain)
  if (!capability || scope === undefined) return { ok: false, reason: 'scope_empty' }
  return {
    ok: true,
    held: { origin: self, capability, scope, path: [self, ...chain.map((step) => step.to.toLowerCase())], chain: [...chain] },
  }
}

