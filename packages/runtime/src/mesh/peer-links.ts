import { CAPABILITY_IDS, capabilitiesInEverything } from '@superone/shared/environment'
import { grantScopeFor, scopeNarrows } from '@superone/shared/environment/capability-scope'
import {
  acceptOfferChain,
  canonicalJson,
  chainCapability,
  hexToBytes,
  meshSigningBytes,
  type MeshDelegation,
  type MeshHeldPath,
} from '@superone/shared/mesh/roster'
import { loadOrCreateIdentity } from '../server/identity'
import { hasMeshGrantWatch, notifyAllMeshStepsRevoked, notifyMeshOffersChanged } from './grant-watch'
import { deviceHome } from './homes'
import { effectiveCapabilityGrants } from './local-limits'
import { meshProviderTag } from './peer-artifact'
import { nodeMeshVerifier, pemFromRawPublicKey, signMeshRecord } from './sign'
import { meshStatus } from './store'

/**
 * How a session host learns what another mesh member offers it.
 *
 * Grants are provider-local (`capability_grants` on host H keyed by member M
 * is what H grants M), so H cannot read what M grants H from its own table.
 * A member connected over a paired channel proves which roster member it is
 * (`mesh.bind`) and then reports what it offers and what it grants this host
 * (`mesh.offers`); the dialing side reads the same from the server's
 * descriptor row and the reply. A report also carries the signed chains of
 * what the member passes to this host, its own capabilities and those it
 * holds from others; only chains that verify are kept. The latest report per
 * member lives here, in memory: every reconnect binds and reports again.
 */

export const MESH_BIND_TTL_MS = 5 * 60_000

export interface MeshBindProof {
  typ: 'bind'
  /** Roster key of the member that signs. */
  member: string
  /** Roster key of the host the proof is for. */
  host: string
  /** Client session the proof binds on that host. */
  client: string
  /** The mesh it binds in; an older version names none and means the managed one. */
  meshId?: string
  issuedAt: number
  sig: string
}

export interface MeshPeerReport {
  /** Capabilities the member offers, after its own switches. */
  offered: string[]
  /** Capabilities the member grants the host it reports to. */
  granted: string[]
  /** What the member passes to this host with a verified chain: its own capabilities and those it holds from others. */
  held: MeshHeldPath[]
  /** Members whose capabilities it passes to this host and cannot reach now: still granted, not withdrawn. */
  away?: string[]
  /** Members it can carry this host's own connection to (`member-tunnel.ts`). */
  carried?: string[]
}

/** Bounds on one report, so a peer cannot make this host verify without limit. */
const MAX_REPORT_CHAINS = 256
const MAX_CHAIN_STEPS = 16

interface PeerLinks {
  memberByClient: Map<string, string>
  clientByMember: Map<string, string>
  outbound: Set<string>
  reports: Map<string, MeshPeerReport>
  /** Paths set aside when a member's link closed, to compare with what it reports once it is back. */
  unreachable: Map<string, MeshHeldPath[]>
}

const linksByHome = new Map<string, PeerLinks>()
const presenceWatches = new Map<string, Set<() => void>>()

function links(nodeHome: string): PeerLinks {
  let found = linksByHome.get(nodeHome)
  if (!found) {
    found = { memberByClient: new Map(), clientByMember: new Map(), outbound: new Set(), reports: new Map(), unreachable: new Map() }
    linksByHome.set(nodeHome, found)
  }
  return found
}

export function watchDeviceMeshPresence(nodeHome: string, changed: () => void): () => void {
  const key = deviceHome(nodeHome)
  const set = presenceWatches.get(key) ?? new Set()
  set.add(changed)
  presenceWatches.set(key, set)
  return () => {
    set.delete(changed)
    if (set.size === 0) presenceWatches.delete(key)
  }
}

export function setMeshMemberOutbound(nodeHome: string, memberKey: string, connected: boolean): void {
  const state = links(nodeHome)
  const key = lower(memberKey)
  const had = state.outbound.has(key)
  if (had === connected) return
  if (connected) state.outbound.add(key)
  else state.outbound.delete(key)
  for (const changed of [...presenceWatches.get(deviceHome(nodeHome)) ?? []]) {
    try {
      changed()
    } catch {
      continue
    }
  }
}

const lower = (value: string) => value.toLowerCase()

const KNOWN_CAPABILITIES: ReadonlySet<string> = new Set(CAPABILITY_IDS)

/** Known capability ids from a peer's report, deduplicated; anything else is dropped. */
function capabilityList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((item): item is string => typeof item === 'string' && KNOWN_CAPABILITIES.has(item)))]
}

export function signMeshBind(privateKeyPem: string, input: { member: string; host: string; client: string; meshId?: string; issuedAt?: number }): MeshBindProof {
  return signMeshRecord(privateKeyPem, {
    typ: 'bind' as const,
    member: lower(input.member),
    host: lower(input.host),
    client: input.client,
    ...(input.meshId ? { meshId: lower(input.meshId) } : {}),
    issuedAt: input.issuedAt ?? Date.now(),
  })
}

/**
 * Check a bind proof on the host it names: fresh, for this client session,
 * signed by the identity key of a member of this host's mesh other than the
 * host itself. Returns that member's key.
 */
export function verifyMeshBind(nodeHome: string, raw: unknown, clientSessionId: string, now = Date.now()): string {
  const proof = raw as Partial<MeshBindProof> | null
  if (!proof || proof.typ !== 'bind' || typeof proof.member !== 'string' || typeof proof.host !== 'string') {
    throw new Error('malformed bind proof')
  }
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  if (lower(proof.host) !== self) throw new Error('bind proof names another host')
  if (proof.meshId !== undefined && proof.meshId !== meshStatus(nodeHome).meshId) throw new Error('bind proof names another mesh')
  if (proof.client !== clientSessionId) throw new Error('bind proof names another client session')
  if (typeof proof.issuedAt !== 'number' || !Number.isFinite(proof.issuedAt) || Math.abs(now - proof.issuedAt) > MESH_BIND_TTL_MS) {
    throw new Error('bind proof expired')
  }
  const key = lower(proof.member)
  if (key === self) throw new Error('bind proof names this host')
  const member = meshStatus(nodeHome).members?.find((row) => row.key === key)
  if (!member) throw new Error('bind proof names no member of this mesh')
  const publicKey = hexToBytes(member.publicKey)
  const sig = Buffer.from(String(proof.sig ?? ''), 'base64url')
  if (!publicKey || !nodeMeshVerifier().verify(publicKey, meshSigningBytes(proof), sig)) {
    throw new Error('bind proof signature failed')
  }
  return key
}

export function bindMeshClient(nodeHome: string, clientSessionId: string, memberKey: string): void {
  const state = links(nodeHome)
  const key = lower(memberKey)
  const previous = state.clientByMember.get(key)
  if (previous && previous !== clientSessionId) state.memberByClient.delete(previous)
  state.memberByClient.set(clientSessionId, key)
  state.clientByMember.set(key, clientSessionId)
}

/** The client session a member last bound on this host. */
export function boundMeshClient(nodeHome: string, memberKey: string): string | null {
  return links(nodeHome).clientByMember.get(lower(memberKey)) ?? null
}

export function isDelegation(value: unknown): value is MeshDelegation {
  const step = value as Partial<MeshDelegation> | null
  return !!step && typeof step === 'object' && step.typ === 'delegation'
    && typeof step.from === 'string' && typeof step.to === 'string' && typeof step.capability === 'string'
    && typeof step.meshId === 'string' && typeof step.issuer === 'string' && typeof step.sig === 'string'
}

/**
 * The chains `granter` says it offers a member, this host by default, that
 * verify here. A chain does not expire, so what another member holds counts
 * only as just answered by the granter (`mesh.chainsFor`), never by its holder.
 */
export function verifiedPaths(
  nodeHome: string,
  granter: string,
  raw: unknown,
  self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint,
): MeshHeldPath[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.meshId || !status.members) return []
  const verifier = nodeMeshVerifier()
  const held: MeshHeldPath[] = []
  for (const chain of raw.slice(0, MAX_REPORT_CHAINS)) {
    if (!Array.isArray(chain) || chain.length > MAX_CHAIN_STEPS || !chain.every(isDelegation)) continue
    const accepted = acceptOfferChain(chain, { self, granter, meshId: status.meshId, members: status.members, verifier })
    if (accepted.ok) held.push(accepted.held)
  }
  return held
}

function pathKey(path: MeshHeldPath): string {
  return canonicalJson([path.path, path.capability, path.scope])
}

/** Whether a held path lets its holder pass on `step`: the same capability, or one `*` covers, inside the path's scope. */
export function pathPassesOn(path: Pick<MeshHeldPath, 'capability' | 'scope'>, step: { capability: string; scope?: Record<string, unknown> | null }): boolean {
  const capability = chainCapability([path, step])
  if (!capability) return false
  return scopeNarrows(capability, grantScopeFor(path, capability), grantScopeFor(step, capability))
}

/** Every capability this host holds from another member, by any member that passes it. */
export function meshHeldPaths(nodeHome: string): MeshHeldPath[] {
  return [...links(nodeHome).reports.values()].flatMap((report) => report.held)
}

/** What this host held through members whose link is closed now: still granted as far as it knows, not reachable. */
export function meshSetAsidePaths(nodeHome: string): MeshHeldPath[] {
  return [...links(nodeHome).unreachable.values()].flat()
}

/**
 * Replace what one member passes to this host, and tell this host's peers
 * when that changed. A report that leaves a path out, or narrows it, ends
 * what every member reaches through this host from that provider. A closed
 * link (`reachable` false) ends nothing: calls
 * through it fail as unavailable, and the paths are compared again when the
 * member reports.
 */
function setHeldPaths(nodeHome: string, memberKey: string, report: MeshPeerReport, reachable = true): void {
  const state = links(nodeHome)
  const shown = state.reports.get(memberKey)?.held ?? []
  const previous = [...shown, ...(state.unreachable.get(memberKey) ?? [])]
  state.reports.set(memberKey, report)
  if (reachable) state.unreachable.delete(memberKey)
  else state.unreachable.set(memberKey, previous)
  const before = shown.map(pathKey).sort()
  const after = report.held.map(pathKey).sort()
  if (reachable) {
    const current = meshHeldPaths(nodeHome)
    const cut = new Set(previous
      .filter((path) => !current.some((kept) => kept.origin === path.origin && pathPassesOn(kept, path)))
      .map((path) => path.origin))
    // Whoever reaches that provider through this host, by a step or by "everything", is cut off from it.
    for (const origin of cut) notifyAllMeshStepsRevoked(nodeHome, origin)
  }
  if (before.length !== after.length || before.some((key, index) => key !== after[index])) notifyMeshOffersChanged(nodeHome, memberKey)
}

const memberKeys = (list: unknown[]) => list.filter((item): item is string => typeof item === 'string').slice(0, MAX_REPORT_CHAINS).map(lower)

export function recordMeshPeerReport(nodeHome: string, memberKey: string, raw: unknown): MeshPeerReport {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { offered?: unknown; granted?: unknown; chains?: unknown; away?: unknown; carried?: unknown }
  const key = lower(memberKey)
  const report = { offered: capabilityList(body.offered), granted: capabilityList(body.granted), held: verifiedPaths(nodeHome, key, body.chains),
    ...(Array.isArray(body.away) ? { away: memberKeys(body.away) } : {}),
    ...(Array.isArray(body.carried) ? { carried: memberKeys(body.carried) } : {}) }
  setHeldPaths(nodeHome, key, report)
  return report
}

/**
 * The link to a member closed: what it passed to this host cannot be reached
 * until it reports again, so it is no longer offered onward.
 */
export function dropMeshPeerPaths(nodeHome: string, memberKey: string): void {
  const key = lower(memberKey)
  const report = links(nodeHome).reports.get(key)
  if (report && report.held.length > 0) setHeldPaths(nodeHome, key, { ...report, held: [] }, false)
}

/**
 * A client session closed: drop what its member passed to this host, unless
 * the member has bound a newer session. Returns the member it dropped.
 */
export function unbindMeshClient(nodeHome: string, clientSessionId: string): string | null {
  const state = links(nodeHome)
  const member = state.memberByClient.get(clientSessionId)
  if (!member) return null
  state.memberByClient.delete(clientSessionId)
  if (state.clientByMember.get(member) !== clientSessionId) return null
  state.clientByMember.delete(member)
  dropMeshPeerPaths(nodeHome, member)
  return member
}

/** Whether a member is connected now: over its own connection to this host, or one this host holds something over. */
export function meshMemberConnected(nodeHome: string, memberKey: string): boolean {
  const key = lower(memberKey)
  return hasMeshGrantWatch(nodeHome, key)
    || boundMeshClient(nodeHome, key) !== null
    || links(nodeHome).outbound.has(key)
    || (meshPeerReport(nodeHome, key)?.held.length ?? 0) > 0
}

export function meshPeerReport(nodeHome: string, memberKey: string): MeshPeerReport | null {
  return links(nodeHome).reports.get(lower(memberKey)) ?? null
}

/** What this host grants a member, expanded, for that member's report. */
export function grantedToMember(nodeHome: string, memberKey: string): string[] {
  const everything = capabilitiesInEverything()
  const caps = effectiveCapabilityGrants(nodeHome, memberKey).flatMap((grant) =>
    grant.capability === '*' ? everything : [grant.capability])
  return [...new Set(caps)]
}

export interface MeshTargetMemberView {
  id: string
  key: string
  offers: string[]
  grantsCaller: string[]
}

/**
 * The chains this host holds a member's capability through other members
 * by, whole: the request for an action sent along a chain names no tool,
 * so a narrowed chain is none for a tool.
 */
export function meshChainsFrom(nodeHome: string, providerKey: string): MeshHeldPath[] {
  const provider = lower(providerKey)
  return meshHeldPaths(nodeHome).filter((path) =>
    path.origin === provider && path.chain.length >= 2 && Object.keys(path.scope ?? {}).length === 0)
}

/** The chain among `meshChainsFrom` that gives a capability, by name or by everything. */
export function meshChainFor(nodeHome: string, providerKey: string, capability: string): MeshHeldPath | null {
  return meshChainsFrom(nodeHome, providerKey)
    .find((path) => path.capability === capability || (path.capability === '*' && capability !== 'access')) ?? null
}

/**
 * Every other member as the session host sees it: what it offers and what it
 * grants this host. That is its latest report, and what this host holds of
 * it through other members: a chain names a capability the provider gave
 * out, so it counts as offered and as granted. A member that has not
 * reported and is held through no chain offers nothing.
 */
export function meshTargetMembers(nodeHome: string, selfKey: string): MeshTargetMemberView[] {
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.members) return []
  return status.members
    .filter((member) => member.key !== lower(selfKey))
    .map((member) => ({
      id: member.environmentId,
      key: member.key,
      ...meshTargetCapabilities(nodeHome, member.key),
    }))
}

/** What another member offers as this host sees it, as {@link meshTargetMembers} counts it. */
export function meshMemberOffers(nodeHome: string, memberKey: string): string[] {
  return meshTargetCapabilities(nodeHome, memberKey).offers
}

/** A roster member's advertised capabilities and the subset this host may use. */
export function meshTargetCapabilities(nodeHome: string, memberKey: string): Pick<MeshTargetMemberView, 'offers' | 'grantsCaller'> {
  const report = meshPeerReport(nodeHome, memberKey)
  const everything = capabilitiesInEverything()
  const chained = meshChainsFrom(nodeHome, memberKey).flatMap((path) => path.capability === '*' ? everything : [path.capability])
  const offers = [...new Set([...report?.offered ?? [], ...chained])]
  const grantsCaller = [...new Set([...report?.granted ?? [], ...chained])].filter((capability) => offers.includes(capability))
  return { offers, grantsCaller }
}

export interface MeshTargetResolution {
  clientSessionId: string
  providerDirectory: string
  tag: string
  fingerprint: string
  wake?: (capability: string, actionId: string) => Promise<{ renew: boolean } | void>
}

/**
 * A member as the target of a session's tool call: its client session on
 * this host. A member bound over its pairing is connected. Any other is
 * addressed by the session its member key gets on a mesh channel, and is
 * asked to connect (`wake`) unless a consumer of that session is connected
 * already. A member this host holds something of through other members is
 * asked before every action, connected or not: it grants this host nothing
 * itself, and runs only the action it was asked for. A host with no way to
 * ask answers that at once.
 */
export function resolveMeshTarget(input: {
  nodeHome: string
  selfKey: string
  /** Environment id or key of the member. */
  member: string
  auth: {
    meshSessionHold(fingerprint: string, home: string): { suspended: boolean; paused: boolean } | null
    upsertMeshSession(input: { fingerprint: string; publicKeyPem: string; kind: string }): { clientSessionId: string }
  }
  /** Whether a Host Action consumer of that client session is connected now. */
  connected(clientSessionId: string): boolean
  /**
   * Asks a member to run its consumer here for a capability: to connect when
   * `connected` is false, and to run the action `actionId` when this host
   * holds the capability only through other members. `renew`: the member
   * keeps that action only a while, and is asked again while it waits.
   */
  wake?(member: { key: string; environmentId: string }, capability: string, ask: { connected: boolean; actionId: string }): Promise<{ renew: boolean } | void>
}): MeshTargetResolution | null {
  const row = meshStatus(input.nodeHome).members?.find(
    (item) => (item.environmentId === input.member || item.key === input.member) && item.key !== lower(input.selfKey),
  )
  if (!row) return null
  const hold = input.auth.meshSessionHold(row.key, input.nodeHome)
  if (hold?.suspended || hold?.paused) return null
  const tag = meshProviderTag(row.key)
  const target = { providerDirectory: `download/${tag}`, tag, fingerprint: row.key }
  const ask = input.wake
  const member = { key: row.key, environmentId: row.environmentId }
  const chained = meshChainsFrom(input.nodeHome, row.key).length > 0
  const bound = boundMeshClient(input.nodeHome, row.key)
  // A pairing is connected; a member held through others is still asked for each action.
  if (bound) {
    return {
      ...target,
      clientSessionId: bound,
      ...(chained && ask ? { wake: (capability: string, actionId: string) => ask(member, capability, { connected: true, actionId }) } : {}),
    }
  }
  let clientSessionId: string
  try {
    clientSessionId = input.auth.upsertMeshSession({
      fingerprint: row.key,
      publicKeyPem: pemFromRawPublicKey(Buffer.from(row.publicKey, 'hex')),
      kind: row.kind,
    }).clientSessionId
  } catch {
    return null
  }
  const connected = input.connected(clientSessionId)
  if (connected && !chained) return { ...target, clientSessionId }
  return {
    ...target,
    clientSessionId,
    wake: ask
      ? (capability, actionId) => ask(member, capability, { connected, actionId })
      : () => Promise.reject(new Error('this host cannot ask a member that is not connected to it')),
  }
}

/** Test seam: forget every bind and report. */
export function resetMeshPeerLinksForTests(): void {
  linksByHome.clear()
}
