import { CAPABILITY_IDS, capabilitiesInEverything } from '@superone/shared/environment'
import { grantScopeFor, scopeNarrows } from '@superone/shared/environment/capability-scope'
import {
  acceptOfferChain,
  acceptPresentedChain,
  canonicalJson,
  chainCapability,
  hexToBytes,
  meshSigningBytes,
  type MeshDelegation,
  type MeshHeldPath,
} from '@superone/shared/mesh/roster'
import { loadOrCreateIdentity } from '../server/identity'
import { notifyAllMeshStepsRevoked, notifyMeshOffersChanged } from './grant-watch'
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
}

/** Bounds on one report, so a peer cannot make this host verify without limit. */
const MAX_REPORT_CHAINS = 256
const MAX_CHAIN_STEPS = 16

interface PeerLinks {
  memberByClient: Map<string, string>
  clientByMember: Map<string, string>
  reports: Map<string, MeshPeerReport>
  /** Paths set aside when a member's link closed, to compare with what it reports once it is back. */
  unreachable: Map<string, MeshHeldPath[]>
}

const linksByHome = new Map<string, PeerLinks>()

function links(nodeHome: string): PeerLinks {
  let found = linksByHome.get(nodeHome)
  if (!found) {
    found = { memberByClient: new Map(), clientByMember: new Map(), reports: new Map(), unreachable: new Map() }
    linksByHome.set(nodeHome, found)
  }
  return found
}

const lower = (value: string) => value.toLowerCase()

const KNOWN_CAPABILITIES: ReadonlySet<string> = new Set(CAPABILITY_IDS)

/** Known capability ids from a peer's report, deduplicated; anything else is dropped. */
function capabilityList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((item): item is string => typeof item === 'string' && KNOWN_CAPABILITIES.has(item)))]
}

export function signMeshBind(privateKeyPem: string, input: { member: string; host: string; client: string; issuedAt?: number }): MeshBindProof {
  return signMeshRecord(privateKeyPem, {
    typ: 'bind' as const,
    member: lower(input.member),
    host: lower(input.host),
    client: input.client,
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

function isDelegation(value: unknown): value is MeshDelegation {
  const step = value as Partial<MeshDelegation> | null
  return !!step && typeof step === 'object' && step.typ === 'delegation'
    && typeof step.from === 'string' && typeof step.to === 'string' && typeof step.capability === 'string'
    && typeof step.meshId === 'string' && typeof step.issuer === 'string' && typeof step.sig === 'string'
}

/** Whether a value has the shape of a chain: a short, non-empty list of signed steps. Nothing is verified. */
export function isDelegationChain(raw: unknown): raw is MeshDelegation[] {
  return Array.isArray(raw) && raw.length > 0 && raw.length <= MAX_CHAIN_STEPS && raw.every(isDelegation)
}

/** The chains of a report that verify on this host, as what the member passes to it. */
function verifiedPaths(nodeHome: string, granter: string, raw: unknown): MeshHeldPath[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.meshId || !status.members) return []
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  const verifier = nodeMeshVerifier()
  const held: MeshHeldPath[] = []
  for (const chain of raw.slice(0, MAX_REPORT_CHAINS)) {
    if (!Array.isArray(chain) || chain.length > MAX_CHAIN_STEPS || !chain.every(isDelegation)) continue
    const accepted = acceptOfferChain(chain, { self, granter, meshId: status.meshId, members: status.members, verifier })
    if (accepted.ok) held.push(accepted.held)
  }
  return held
}

/**
 * What a chain a member presents to this host, its provider, gives that
 * member now. The chain must verify, end at the member, and start with a
 * step this host still grants as it was signed: a step it has since
 * withdrawn, narrowed or cut by a limit of its own gives nothing.
 */
export function verifyPresentedChain(nodeHome: string, consumerKey: string, raw: unknown): { ok: true; held: MeshHeldPath } | { ok: false; reason: string } {
  if (!isDelegationChain(raw)) return { ok: false, reason: 'malformed' }
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.meshId || !status.members) return { ok: false, reason: 'no_mesh' }
  const chain = raw
  const accepted = acceptPresentedChain(chain, {
    self: loadOrCreateIdentity(nodeHome).publicKeyFingerprint,
    consumer: consumerKey,
    meshId: status.meshId,
    members: status.members,
    verifier: nodeMeshVerifier(),
  })
  if (!accepted.ok) return accepted
  return grantsStepNow(nodeHome, chain[0]!) ? accepted : { ok: false, reason: 'not_granted' }
}

/**
 * Whether a step is one this host grants its receiver now, its own limits
 * applied: the capability and scope it signs for that member today
 * (`meshOfferChains`). A step a current grant merely covers is not one: a
 * step signed for more than is granted now would still give what it says.
 */
export function grantsStepNow(nodeHome: string, step: { to: string; capability: string; scope?: Record<string, unknown> | null }): boolean {
  const wanted = canonicalJson([step.capability, step.scope ?? null])
  return effectiveCapabilityGrants(nodeHome, lower(step.to)).some((grant) => canonicalJson([grant.capability, grant.scope ?? null]) === wanted)
}

function pathKey(path: MeshHeldPath): string {
  return canonicalJson([path.path, path.capability, path.scope])
}

/** Whether a held path lets its holder pass on `step`: the same capability, or one `*` covers, inside the path's scope. */
export function pathPassesOn(path: { capability: string; scope?: Record<string, unknown> | null }, step: { capability: string; scope?: Record<string, unknown> | null }): boolean {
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

export function recordMeshPeerReport(nodeHome: string, memberKey: string, raw: unknown): MeshPeerReport {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { offered?: unknown; granted?: unknown; chains?: unknown }
  const key = lower(memberKey)
  const report = { offered: capabilityList(body.offered), granted: capabilityList(body.granted), held: verifiedPaths(nodeHome, key, body.chains) }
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

/** A client session closed: drop what its member passed to this host, unless the member has bound a newer session. */
export function unbindMeshClient(nodeHome: string, clientSessionId: string): void {
  const state = links(nodeHome)
  const member = state.memberByClient.get(clientSessionId)
  if (!member) return
  state.memberByClient.delete(clientSessionId)
  if (state.clientByMember.get(member) !== clientSessionId) return
  state.clientByMember.delete(member)
  dropMeshPeerPaths(nodeHome, member)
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
 * by, whole: a tool run for another member is not held to part of a
 * capability, so a narrowed chain is none for a tool.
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
  const everything = capabilitiesInEverything()
  return status.members
    .filter((member) => member.key !== lower(selfKey))
    .map((member) => {
      const report = meshPeerReport(nodeHome, member.key)
      const chained = meshChainsFrom(nodeHome, member.key).flatMap((path) => path.capability === '*' ? everything : [path.capability])
      const offers = [...new Set([...report?.offered ?? [], ...chained])]
      return {
        id: member.environmentId,
        key: member.key,
        offers,
        grantsCaller: [...new Set([...report?.granted ?? [], ...chained])].filter((capability) => offers.includes(capability)),
      }
    })
}

export interface MeshTargetResolution {
  clientSessionId: string
  providerDirectory: string
  tag: string
  fingerprint: string
  wake?: (capability: string) => Promise<void>
}

/**
 * A member as the target of a session's tool call: its client session on
 * this host. A member bound over its pairing is connected. Any other is
 * addressed by the session its member key gets on a mesh channel, and is
 * asked to connect (`wake`) unless a consumer of that session is connected
 * already. A member this host holds something of through other members is
 * asked before every action, connected or not: it runs a tool only while
 * the chain stands, and the host shows it that it does. A host with no way
 * to ask answers that at once.
 */
export function resolveMeshTarget(input: {
  nodeHome: string
  selfKey: string
  /** Environment id or key of the member. */
  member: string
  auth: {
    meshSessionHold(fingerprint: string): { suspended: boolean; paused: boolean } | null
    upsertMeshSession(input: { fingerprint: string; publicKeyPem: string; kind: string }): { clientSessionId: string }
  }
  /** Whether a Host Action consumer of that client session is connected now. */
  connected(clientSessionId: string): boolean
  /**
   * Asks a member to run its consumer here for a capability: to connect when
   * `connected` is false, and to take the chain this host holds the
   * capability by when it holds it through other members.
   */
  wake?(member: { key: string; environmentId: string }, capability: string, connected: boolean): Promise<void>
}): MeshTargetResolution | null {
  const row = meshStatus(input.nodeHome).members?.find(
    (item) => (item.environmentId === input.member || item.key === input.member) && item.key !== lower(input.selfKey),
  )
  if (!row) return null
  const hold = input.auth.meshSessionHold(row.key)
  if (hold?.suspended || hold?.paused) return null
  const tag = meshProviderTag(row.key)
  const target = { providerDirectory: `download/${tag}`, tag, fingerprint: row.key }
  const ask = input.wake
  const member = { key: row.key, environmentId: row.environmentId }
  const chained = meshChainsFrom(input.nodeHome, row.key).length > 0
  const bound = boundMeshClient(input.nodeHome, row.key)
  // A pairing is connected; a chain is still shown to the member, on a link this host opens to it.
  if (bound) return { ...target, clientSessionId: bound, ...(chained && ask ? { wake: (capability: string) => ask(member, capability, true) } : {}) }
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
      ? (capability) => ask(member, capability, connected)
      : () => Promise.reject(new Error('this host cannot ask a member that is not connected to it')),
  }
}

/** Test seam: forget every bind and report. */
export function resetMeshPeerLinksForTests(): void {
  linksByHome.clear()
}
