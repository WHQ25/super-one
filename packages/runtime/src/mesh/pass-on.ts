import {
  acceptDelegationChain,
  canonicalJson,
  type MeshDelegation,
  type MeshVerifier,
  type RosterMember,
} from '@superone/shared/mesh/roster'
import { audioBytesFromPayload, transcribeForMember, UNSERVED_AI_METHODS } from './speech'

export interface PassOnGrant {
  member: string
  origin: string
  capability: string
  scope: Record<string, unknown> | null
  writtenBy: string
}

export interface PassOnActivity {
  member: string
  directCaller: string
  reported: string[]
  capability: string
  method: string
}

type Scope = Record<string, unknown> | null

export interface PassOnPath {
  holder: string
  chain: MeshDelegation[]
  capability: string
  scope: Scope
  path: string[]
  origin: string
  reachable: boolean
}

const NOT_SERVED = new Set<string>(UNSERVED_AI_METHODS)
const FILTERED_METHODS = new Set(['session.list', 'sessionList.page', 'session.events'])

function open(scope: Scope | undefined): boolean {
  return scope == null || Object.keys(scope).length === 0
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value]
}

function same(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right)
}

function lower(value: string): string {
  return value.toLowerCase()
}

export function intersectScopes(parent: Scope | undefined, child: Scope | undefined): Scope | undefined {
  if (open(parent)) return open(child) ? null : { ...child }
  if (open(child)) return { ...parent }
  const out: Record<string, unknown> = {}
  for (const key of new Set([...Object.keys(parent!), ...Object.keys(child!)])) {
    if (!(key in parent!)) {
      out[key] = child![key]
      continue
    }
    if (!(key in child!)) {
      out[key] = parent![key]
      continue
    }
    const allowed = new Set(asList(child![key]).map((item) => canonicalJson(item)))
    const kept = asList(parent![key]).filter((item) => allowed.has(canonicalJson(item)))
    if (kept.length === 0) return undefined
    out[key] = kept.length === 1 ? kept[0] : kept
  }
  return out
}

export function unionScopes(scopes: readonly Scope[]): Scope {
  if (scopes.length === 0 || scopes.some((scope) => open(scope))) return null
  const out: Record<string, unknown> = {}
  for (const key of new Set(scopes.flatMap((scope) => Object.keys(scope!)))) {
    const present = scopes.filter((scope) => scope && key in scope)
    if (present.length !== scopes.length) return null
    const values: unknown[] = []
    for (const scope of present) {
      for (const item of asList(scope![key])) {
        if (!values.some((kept) => same(kept, item))) values.push(item)
      }
    }
    out[key] = values.length === 1 ? values[0] : values
  }
  return out
}

export function scopeCoversCall(grant: Scope | undefined, needed: Scope | undefined): boolean {
  if (needed == null || open(grant)) return true
  for (const [key, value] of Object.entries(grant!)) {
    if (!(key in needed)) return false
    const allowed = new Set(asList(value).map((item) => canonicalJson(item)))
    if (!asList(needed[key]).every((item) => allowed.has(canonicalJson(item)))) return false
  }
  return true
}

export function chainScope(chain: readonly MeshDelegation[]): Scope | undefined {
  let current: Scope = null
  for (const hop of chain) {
    const next = intersectScopes(current, hop.scope ?? null)
    if (next === undefined) return undefined
    current = next
  }
  return current
}

export function delegationAllowed(held: readonly string[], capability: string): boolean {
  if (NOT_SERVED.has(capability)) return false
  if (capability === 'access') return held.includes('access')
  return held.includes(capability) || held.includes('*')
}

export function chainContainsMember(chain: readonly MeshDelegation[], self: string): boolean {
  const id = lower(self)
  return chain.some((row, index) => lower(row.from) === id || (index < chain.length - 1 && lower(row.to) === id))
}

function namesRemoved(chain: readonly MeshDelegation[], gone: ReadonlySet<string>): boolean {
  return chain.some((row) => gone.has(lower(row.from)) || gone.has(lower(row.to)))
}

export function choosePassOnPath(paths: readonly PassOnPath[], capability: string, needed: Scope | undefined): PassOnPath | null {
  const covering = paths.filter((path) => path.capability === capability && path.reachable && scopeCoversCall(path.scope, needed))
  covering.sort((left, right) => left.path.length - right.path.length || left.origin.localeCompare(right.origin))
  return covering[0] ?? null
}

export function filterRowsByScope<T extends { harness?: string; harnessId?: string }>(rows: readonly T[], scope: Scope | undefined): T[] {
  if (open(scope) || !scope || !('harness' in scope)) return [...rows]
  const allowed = new Set(asList(scope.harness).map((item) => canonicalJson(item)))
  return rows.filter((row) => allowed.has(canonicalJson(row.harness ?? row.harnessId ?? 'claude')))
}

export interface PassOnCall {
  on: string
  caller: string
  capability: string
  method: string
  payload?: Record<string, unknown>
  needed?: Scope
  reported?: string[]
}

export interface PassOnFabricOptions {
  verifier: MeshVerifier
  roster: readonly RosterMember[]
  sessionHost?: (sessionId: string) => string | null
  sessions?: () => Array<{ id: string; title?: string; harness?: string; harnessId?: string }>
  events?: () => Array<{ id: string; harness?: string; harnessId?: string }>
  transcribe?: (audio: Uint8Array) => Promise<string> | string
  callRemote?: (input: { target: string; call: PassOnCall }) => Promise<{ ok: true; result: Record<string, unknown> } | { ok: false; reason: string }>
  onMarkSeen?: (input: { host: string; payload: Record<string, unknown>; directCaller: string; reported: string[] }) => void
}

interface Via {
  path: string[]
  scope: Scope
}

interface DetailState {
  open: boolean
  cursor: number
}

function grantCovers(row: PassOnGrant, capability: string): boolean {
  if (row.capability === capability) return true
  return row.capability === '*' && capability !== 'access'
}

function filterResult(method: string, result: Record<string, unknown>, scope: Scope): Record<string, unknown> {
  if (!FILTERED_METHODS.has(method)) return result
  if (Array.isArray(result.sessions)) {
    return { ...result, sessions: filterRowsByScope(result.sessions as Array<{ harness?: string }>, scope) }
  }
  if (Array.isArray(result.events)) {
    return { ...result, events: filterRowsByScope(result.events as Array<{ harness?: string }>, scope) }
  }
  return result
}

export function createPassOnFabric(options: PassOnFabricOptions) {
  const grants: PassOnGrant[] = []
  const offers: PassOnPath[] = []
  const activity: PassOnActivity[] = []
  const removed = new Set<string>()
  const providers = new Set<string>()
  const details = new Map<string, DetailState>()
  const sends: Array<{ on: string; payload: Record<string, unknown>; caller: string }> = []

  function provides(member: string, capability: string): boolean {
    return providers.has(`${lower(member)}|${capability}`)
  }

  function heldBy(member: string): string[] {
    const id = lower(member)
    const caps = new Set<string>()
    for (const row of providers) {
      const split = row.indexOf('|')
      if (row.slice(0, split) === id) caps.add(row.slice(split + 1))
    }
    for (const grant of grants) {
      if (grant.member === id) caps.add(grant.capability)
    }
    return [...caps]
  }

  function offersFor(holder: string): PassOnPath[] {
    return offers.filter((offer) => offer.holder === lower(holder))
  }

  async function localResult(on: string, call: PassOnCall, scope: Scope): Promise<Record<string, unknown>> {
    const payload = call.payload ?? {}
    if (call.method === 'client.markSeen' || call.method === 'client.markUnseen' || call.method === 'client.appendLog') {
      options.onMarkSeen?.({ host: on, payload, directCaller: call.caller, reported: call.reported ?? [] })
      return { ok: true, host: on }
    }
    if (call.method === 'speech.transcribe') {
      const audio = audioBytesFromPayload(payload)
      const transcribed = await transcribeForMember({
        audio: audio ?? new Uint8Array(),
        granted: true,
        transcribe: options.transcribe,
      })
      if (!transcribed.ok) return { error: transcribed.message, code: transcribed.code }
      return { text: transcribed.text }
    }
    if (call.method === 'session.send') {
      sends.push({ on, payload, caller: call.caller })
      return { ok: true }
    }
    if (call.method === 'session.list' || call.method === 'sessionList.page') {
      return filterResult(call.method, { sessions: options.sessions?.() ?? [] }, scope)
    }
    if (call.method === 'session.events') {
      return filterResult(call.method, { events: options.events?.() ?? [] }, scope)
    }
    if (options.callRemote) {
      const remote = await options.callRemote({ target: on, call })
      if (!remote.ok) return { error: remote.reason, code: remote.reason }
      return remote.result
    }
    return { ok: true }
  }

  async function dispatch(call: PassOnCall, via?: Via): Promise<{ ok: true; result: Record<string, unknown>; path: string[] } | { ok: false; reason: string }> {
    const caller = lower(call.caller)
    const on = lower(call.on)
    const reported = (call.reported ?? []).map(lower)
    if (removed.has(caller) || removed.has(on) || reported.some((member) => removed.has(member))) {
      return { ok: false, reason: 'removed_member' }
    }
    if (NOT_SERVED.has(call.capability) || NOT_SERVED.has(call.method)) return { ok: false, reason: 'not_served' }
    if (call.capability === 'access' && !grants.some((row) => row.member === caller && row.capability === 'access')) {
      return { ok: false, reason: 'access_not_passed' }
    }
    const grant = grants.find((row) => row.member === caller && grantCovers(row, call.capability) && scopeCoversCall(row.scope, call.needed))
    if (!grant || (call.capability === 'access' && grant.capability !== 'access')) {
      return { ok: false, reason: call.capability === 'access' ? 'access_not_passed' : 'not_granted' }
    }
    const chosen = via ? null : (offersFor(on).length > 0 ? choosePassOnPath(offersFor(on), call.capability, call.needed) : null)
    if (!via && offersFor(on).some((offer) => offer.capability === call.capability) && !chosen) {
      return { ok: false, reason: 'not_granted' }
    }
    const active: Via | undefined = via ?? (chosen ? { path: chosen.path, scope: chosen.scope } : undefined)
    if (active && namesRemoved(chosen?.chain ?? [], removed) && !via) return { ok: false, reason: 'removed_member' }
    if (active && active.path.some((member) => removed.has(member))) return { ok: false, reason: 'removed_member' }
    const scope = active?.scope ?? grant.scope
    if (!scopeCoversCall(scope, call.needed)) return { ok: false, reason: 'not_granted' }

    const seen = call.method === 'client.markSeen' || call.method === 'client.markUnseen' || call.method === 'client.appendLog'
    const host = seen ? options.sessionHost?.(String(call.payload?.sessionId ?? '')) ?? null : null
    const atProvider = provides(on, call.capability) && (!active || active.path[0] === on)
    if (seen && host && lower(host) !== on) {
      const next = active ? active.path[active.path.indexOf(on) - 1] : null
      if (!next) return { ok: false, reason: 'not_granted' }
      return dispatch({ ...call, on: next, caller: on, reported: [...reported, caller] }, active)
    }
    if (atProvider || (!active && provides(on, call.capability))) {
      activity.push({ member: on, directCaller: caller, reported: [...reported], capability: call.capability, method: call.method })
      const result = await localResult(on, { ...call, caller, reported }, scope)
      if (typeof result.error === 'string') return { ok: false, reason: String(result.code ?? result.error) }
      return { ok: true, result: filterResult(call.method, result, scope), path: active?.path ?? [on] }
    }
    if (!active) {
      if (grant.origin === on && !provides(on, call.capability)) return { ok: false, reason: 'no_provider' }
      return { ok: false, reason: 'not_granted' }
    }
    const next = active.path[active.path.indexOf(on) - 1]
    if (!next) {
      if (grant.origin === on && !provides(on, call.capability)) return { ok: false, reason: 'no_provider' }
      return { ok: false, reason: 'not_granted' }
    }
    const forwarded = await dispatch({ ...call, on: next, caller: on, reported: [...reported, caller] }, active)
    if (!forwarded.ok) return forwarded
    return { ok: true, result: filterResult(call.method, forwarded.result, scope), path: active.path }
  }

  return {
    provide(member: string, capability: string) {
      providers.add(`${lower(member)}|${capability}`)
    },
    grant(row: PassOnGrant) {
      grants.push({
        member: lower(row.member),
        origin: lower(row.origin),
        capability: row.capability,
        scope: row.scope,
        writtenBy: lower(row.writtenBy),
      })
    },
    revoke(row: { member: string; capability: string; origin?: string }) {
      const member = lower(row.member)
      const origin = row.origin ? lower(row.origin) : null
      for (let index = grants.length - 1; index >= 0; index -= 1) {
        const grant = grants[index]!
        const sameCapability = row.capability === '*' ? true : grant.capability === row.capability
        if (grant.member === member && sameCapability && (origin === null || grant.origin === origin)) grants.splice(index, 1)
      }
      for (let index = offers.length - 1; index >= 0; index -= 1) {
        const offer = offers[index]!
        const capMatches = row.capability === '*' ? offer.capability !== 'access' : offer.capability === row.capability
        const cut = capMatches && offer.chain.some((hop) => lower(hop.to) === member && (origin === null || lower(hop.from) === origin))
        const behind = capMatches && offer.path.indexOf(member) > (origin ? offer.path.indexOf(origin) : -1)
        if (cut || behind) offers.splice(index, 1)
      }
    },
    removeMember(member: string) {
      removed.add(lower(member))
      for (let index = offers.length - 1; index >= 0; index -= 1) {
        if (namesRemoved(offers[index]!.chain, removed)) offers.splice(index, 1)
      }
    },
    acceptOffer(holder: string, chain: readonly MeshDelegation[], reachable = true): { ok: true; scope: Scope } | { ok: false; reason: string } {
      const self = lower(holder)
      if (chain.length === 0) return { ok: false, reason: 'empty' }
      const capability = chain[0]!.capability
      if (NOT_SERVED.has(capability)) return { ok: false, reason: 'not_served' }
      if (chainContainsMember(chain, self)) return { ok: false, reason: 'loop' }
      if (lower(chain[chain.length - 1]!.to) !== self) return { ok: false, reason: 'wrong_recipient' }
      if (namesRemoved(chain, removed)) return { ok: false, reason: 'removed_member' }
      if (!chain.every((hop) => hop.capability === capability && delegationAllowed(heldBy(hop.from), capability))) {
        return { ok: false, reason: capability === 'access' ? 'access_not_passed' : 'not_granted' }
      }
      const origin = lower(chain[0]!.from)
      if (!provides(origin, capability)) return { ok: false, reason: 'no_provider' }
      const verified = acceptDelegationChain(chain, options.roster, options.verifier)
      if (!verified.ok) return verified
      const scope = chainScope(chain)
      if (scope === undefined) return { ok: false, reason: 'scope_empty' }
      offers.push({
        holder: self,
        chain: [...chain],
        capability,
        scope,
        path: [origin, ...chain.map((hop) => lower(hop.to))],
        origin,
        reachable,
      })
      return { ok: true, scope }
    },
    offers(holder: string): PassOnPath[] {
      return offersFor(holder).map((offer) => ({ ...offer, chain: [...offer.chain], path: [...offer.path] }))
    },
    onwardScope(holder: string, capability: string): Scope {
      return unionScopes(offersFor(holder).filter((offer) => offer.capability === capability).map((offer) => offer.scope))
    },
    call(call: PassOnCall) {
      return dispatch(call)
    },
    activityFor(member: string): PassOnActivity[] {
      const id = lower(member)
      return activity.filter((row) => row.member === id).map((row) => ({ ...row, reported: [...row.reported] }))
    },
    noteWindow(member: string, sessionId: string, cursor: number) {
      const key = `${lower(member)}|${sessionId}`
      const current = details.get(key) ?? { open: false, cursor: 0 }
      details.set(key, { ...current, cursor })
    },
    openDetail(member: string, sessionId: string) {
      const key = `${lower(member)}|${sessionId}`
      const current = details.get(key) ?? { open: false, cursor: 0 }
      details.set(key, { ...current, open: true })
    },
    reconnect(_member: string) {},
    window(member: string, sessionId: string): { cursor: number } | null {
      const state = details.get(`${lower(member)}|${sessionId}`)
      return state ? { cursor: state.cursor } : null
    },
    detail(member: string, sessionId: string): { open: boolean } | null {
      const state = details.get(`${lower(member)}|${sessionId}`)
      return state ? { open: state.open } : null
    },
    sends() {
      return sends.map((row) => ({ ...row, payload: { ...row.payload } }))
    },
  }
}
