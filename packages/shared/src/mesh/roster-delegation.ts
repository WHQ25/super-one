import { scopeEnforceable, scopeNarrows } from '../environment/capability-scope'
import {
  hexToBytes,
  verifyWith,
  type MeshDelegation,
  type MeshVerifier,
  type RosterMember,
} from './roster-encoding'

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
  const visited = new Set<string>()
  const baseMeshId = chain[0]!.meshId.toLowerCase()
  const baseCapability = chain[0]!.capability
  let previous: Record<string, unknown> | null = null
  let started = false
  for (let i = 0; i < chain.length; i += 1) {
    const record = chain[i]!
    const fromKey = record.from.toLowerCase()
    const toKey = record.to.toLowerCase()
    if (record.meshId.toLowerCase() !== baseMeshId) return { ok: false, reason: 'cross_mesh' }
    if (record.capability !== baseCapability) return { ok: false, reason: 'capability_mismatch' }
    if (fromKey === toKey || visited.has(fromKey)) return { ok: false, reason: 'loop' }
    if (i > 0 && chain[i - 1]!.to.toLowerCase() !== fromKey) return { ok: false, reason: 'discontinuous_chain' }
    if (i < chain.length - 1 && visited.has(toKey)) return { ok: false, reason: 'loop' }
    visited.add(fromKey)
    const signer = members.find((member) => member.key === fromKey)
    const raw = signer ? hexToBytes(signer.publicKey) : null
    if (!signer || !raw || record.issuer.toLowerCase() !== signer.key || !verifyWith(verifier, raw, record)) {
      return { ok: false, reason: 'invalid_signature' }
    }
    if (!scopeEnforceable(baseCapability, record.scope)) return { ok: false, reason: 'scope_unregistered' }
    if (started && !scopeNarrows(baseCapability, previous, record.scope)) return { ok: false, reason: 'scope_widened' }
    previous = record.scope ?? null
    started = true
  }
  return { ok: true }
}
