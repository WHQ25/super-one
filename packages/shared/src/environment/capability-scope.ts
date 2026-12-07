import { CAPABILITY_BY_ID, capabilitiesInEverything, type CapabilityId } from './capability-catalog'

/**
 * Grant scopes, read against the capability registry.
 *
 * A scope narrows a grant along the dimensions its capability registers
 * (`harness` for `agent`, `deviceKind` for `device`). Absent, empty, or `*` in
 * a dimension means everything. A scope with a key no capability of the grant
 * registers, or a value that is not a string or a list of strings, cannot be
 * enforced: such a grant admits nothing, a chain that carries it is refused,
 * and it is refused when written.
 */
export type GrantScope = Record<string, unknown> | null | undefined

export interface ScopedGrant {
  capability: string
  scope?: Record<string, unknown> | null
}

/** Allowed values per narrowed dimension; a dimension that is not narrowed is absent. */
type Limits = Map<string, Set<string>>

/** Dimensions a grant of `capability` may be narrowed along; `*` takes those of everything it covers. */
export function scopeDimensions(capability: string): readonly string[] {
  if (capability === '*') return capabilitiesInEverything().flatMap((id) => CAPABILITY_BY_ID.get(id)?.scopes ?? [])
  return CAPABILITY_BY_ID.get(capability as CapabilityId)?.scopes ?? []
}

function allowedValues(value: unknown): Set<string> | 'all' | null {
  if (value === undefined || value === '*') return 'all'
  const items = Array.isArray(value) ? value : [value]
  if (!items.every((item) => typeof item === 'string')) return null
  return items.includes('*') ? 'all' : new Set(items as string[])
}

function readLimits(capability: string, scope: GrantScope): Limits | null {
  const limits: Limits = new Map()
  if (scope == null) return limits
  const dimensions = scopeDimensions(capability)
  for (const [key, value] of Object.entries(scope)) {
    if (value === undefined) continue
    if (!dimensions.includes(key)) return null
    const allowed = allowedValues(value)
    if (!allowed) return null
    if (allowed !== 'all') limits.set(key, allowed)
  }
  return limits
}

function toScope(limits: Limits): Record<string, unknown> | null {
  if (limits.size === 0) return null
  const out: Record<string, unknown> = {}
  for (const [key, values] of limits) {
    const list = [...values].sort()
    out[key] = list.length === 1 ? list[0] : list
  }
  return out
}

/** Whether every key of the scope is a registered dimension of the capability with a readable value. */
export function scopeEnforceable(capability: string, scope: GrantScope): boolean {
  return readLimits(capability, scope) !== null
}

/**
 * How a grant narrows `capability`: allowed values per narrowed dimension,
 * empty when it is not narrowed, null when the grant's scope cannot be
 * enforced. A `*` grant narrows each capability along that capability's own
 * dimensions.
 */
export function grantLimits(grant: ScopedGrant, capability: string): Limits | null {
  const limits = readLimits(grant.capability, grant.scope)
  if (!limits || grant.capability === capability) return limits
  const dimensions = scopeDimensions(capability)
  return new Map([...limits].filter(([key]) => dimensions.includes(key)))
}

/** A grant's scope as it applies to one capability; the scope unchanged when it cannot be enforced. */
export function grantScopeFor(grant: ScopedGrant, capability: string): Record<string, unknown> | null {
  const limits = grantLimits(grant, capability)
  return limits ? toScope(limits) : grant.scope ?? null
}

/** Whether `child` allows nothing `parent` does not. An unenforceable scope narrows nothing. */
export function scopeNarrows(capability: string, parent: GrantScope, child: GrantScope): boolean {
  const outer = readLimits(capability, parent)
  const inner = readLimits(capability, child)
  if (!outer || !inner) return false
  for (const [key, allowed] of outer) {
    const values = inner.get(key)
    if (!values || ![...values].every((value) => allowed.has(value))) return false
  }
  return true
}

/** What both scopes allow; undefined when that is nothing or either cannot be enforced. */
export function intersectScopes(capability: string, left: GrantScope, right: GrantScope): Record<string, unknown> | null | undefined {
  const a = readLimits(capability, left)
  const b = readLimits(capability, right)
  if (!a || !b) return undefined
  const out: Limits = new Map(a)
  for (const [key, values] of b) {
    const current = out.get(key)
    const kept = current ? new Set([...current].filter((value) => values.has(value))) : values
    if (kept.size === 0) return undefined
    out.set(key, kept)
  }
  return [...out.values()].some((values) => values.size === 0) ? undefined : toScope(out)
}

/** What any of the scopes allows; scopes that cannot be enforced add nothing. Undefined when none is left. */
export function unionScopes(capability: string, scopes: readonly GrantScope[]): Record<string, unknown> | null | undefined {
  const readable = scopes.map((scope) => readLimits(capability, scope)).filter((limits): limits is Limits => limits !== null)
  if (readable.length === 0) return undefined
  const out: Limits = new Map()
  for (const key of scopeDimensions(capability)) {
    if (readable.some((limits) => !limits.has(key))) continue
    out.set(key, new Set(readable.flatMap((limits) => [...limits.get(key)!])))
  }
  return toScope(out)
}

function limitsCover(limits: Limits | null, needed: GrantScope): boolean {
  if (!limits) return false
  if (needed == null) return true
  for (const [key, allowed] of limits) {
    const wanted = allowedValues(needed[key])
    if (!wanted || wanted === 'all' || ![...wanted].every((value) => allowed.has(value))) return false
  }
  return true
}

/**
 * Whether a scope admits a call that needs `needed` (one value, or several,
 * per dimension). A call that names no need is admitted by any enforceable
 * scope; a narrowed dimension the call does not name refuses it.
 */
export function scopeCoversCall(capability: string, scope: GrantScope, needed: GrantScope): boolean {
  return limitsCover(readLimits(capability, scope), needed)
}

/** `scopeCoversCall` for a grant row, which may be `*`, checked for one capability. */
export function grantCoversCall(grant: ScopedGrant, capability: string, needed: GrantScope): boolean {
  return limitsCover(grantLimits(grant, capability), needed)
}
