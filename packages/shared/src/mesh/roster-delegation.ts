import {
  canonicalJson,
  hexToBytes,
  verifyWith,
  type MeshDelegation,
  type MeshVerifier,
  type RosterMember,
} from './roster-encoding'

function asScopeItems(value: unknown): string[] | null {
  if (value === '*') return null
  const list = Array.isArray(value) ? value : [value]
  return list.map((item) => canonicalJson(item))
}

export function scopeNarrows(
  parent: Record<string, unknown> | null | undefined,
  child: Record<string, unknown> | null | undefined,
): boolean {
  const restrictions = (scope: Record<string, unknown> | null | undefined) => {
    if (!scope) return null
    const active = Object.entries(scope).filter(([, value]) => value !== undefined && value !== '*')
    return active.length === 0 ? null : Object.fromEntries(active)
  }
  const left = restrictions(parent)
  const right = restrictions(child)
  if (!left) return true
  if (!right) return false
  for (const [key, value] of Object.entries(left)) {
    if (!(key in right)) return false
    const allowedItems = asScopeItems(value)
    if (!allowedItems) continue
    const childItems = asScopeItems(right[key])
    if (!childItems) return false
    const allowed = new Set(allowedItems)
    if (!childItems.every((item) => allowed.has(item))) return false
  }
  return true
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
    if (started && !scopeNarrows(previous, record.scope)) return { ok: false, reason: 'scope_widened' }
    previous = record.scope ?? null
    started = true
  }
  return { ok: true }
}
