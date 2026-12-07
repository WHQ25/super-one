import {
  canonicalJson,
  hexToBytes,
  rosterRecordId,
  verifyWith,
  type MeshDelegation,
  type MeshHeldPath,
} from '@superone/shared/mesh/roster'
import { loadOrCreateIdentity } from '../server/identity'
import { meshOfferChains } from './delegations'
import { watchMeshGrants, watchMeshSteps, watchMeshStepWithdrawals } from './grant-watch'
import { applyLocalLimits, limitedCapabilities, readMeshLocalLimits } from './local-limits'
import { grantsStepNow, isDelegationChain, meshHeldPaths, meshSetAsidePaths, verifyPresentedChain } from './peer-links'
import { nodeMeshVerifier, signMeshRecord } from './sign'
import { meshStatus } from './store'

/**
 * The lease a direct connection lives on.
 *
 * A member that holds a capability through other members may call its
 * provider directly, with the signed chain as its authority. The members on
 * the chain do not see those calls, so the chain has to keep saying it
 * stands:
 *
 * - The provider signs a voucher for its own step, stamped with its clock.
 * - Each member on the chain countersigns that voucher for the step it
 *   granted, and only while it still grants it.
 * - The provider serves a chain for `VOUCHER_SERVE_MS` after the stamp of
 *   the voucher presented with it. The consumer presents a newer one before
 *   that runs out.
 * - A member that withdraws a step says so in a signed withdrawal, passed
 *   toward the provider. The provider then serves no voucher it stamped
 *   before the withdrawal reached it; a chain the member countersigns again
 *   afterwards is served as before.
 *
 * Only the provider's clock is read: a voucher is fresh by its own stamp,
 * and a withdrawal counts from when the provider received it.
 *
 * A step is named by what it says (from, to, capability, scope), never by
 * its signature: a step with no stored row is signed anew each time it is
 * read.
 */
export interface MeshStepContent {
  from: string
  to: string
  capability: string
  scope?: Record<string, unknown> | null
}

export interface MeshVoucher {
  typ: 'voucher'
  meshId: string
  /** The provider, which signed it. */
  issuer: string
  /** The provider's own step this voucher is for. */
  step: string
  /** The provider's clock when it signed; later for each voucher it signs. */
  stampedAt: number
  /** When the provider's process started: a voucher from before a restart is not served. */
  start: number
  sig: string
}

export interface MeshCountersign {
  typ: 'countersign'
  meshId: string
  /** The member that granted the step, which signed it. */
  issuer: string
  /** Id of the voucher this is for. */
  voucher: string
  /** The step that member granted. */
  step: string
  sig: string
}

export interface MeshWithdrawal {
  typ: 'withdrawal'
  meshId: string
  /** The member that withdrew, which signed it. */
  issuer: string
  /** The provider of what it passed on. */
  origin: string
  /** The member it passed that on to; null is every member. */
  to: string | null
  issuedAt: number
  sig: string
}

export interface MeshLeaseProof {
  chain: MeshDelegation[]
  voucher: MeshVoucher
  countersigns: MeshCountersign[]
}

/** How long a provider serves a chain after the stamp of its voucher. */
export const VOUCHER_SERVE_MS = 30_000
export { VOUCHER_RENEW_MS } from '@superone/shared/mesh/direct-route'
/** A withdrawal dated further ahead than this is not taken: it would outrank every later one. */
const MAX_AHEAD_MS = 10 * 60_000
const MAX_COUNTERSIGNS = 16

const lower = (value: string) => value.toLowerCase()
const processStart = Date.now()

interface HomeState {
  /** The stamp of the last voucher signed here. */
  lastStamp: number
  /**
   * Withdrawals taken, by issuer, provider and receiver: the newest one's
   * date, and the last stamp signed before one arrived. Kept in this
   * process only, for current members. Nothing is lost with it at a
   * restart: a voucher stamped before the restart is refused for that
   * alone (`start`), so no chain it barred can be presented again.
   */
  withdrawn: Map<string, { issuedAt: number; barred: number }>
  leases: Set<LiveLease>
}

const homes = new Map<string, HomeState>()
const stateOf = (nodeHome: string) => {
  let found = homes.get(nodeHome)
  if (!found) homes.set(nodeHome, found = { lastStamp: 0, withdrawn: new Map(), leases: new Set() })
  return found
}

/** This host's clock for vouchers: never behind a stamp it already signed. */
const clockOf = (nodeHome: string, now: number) => Math.max(now, stateOf(nodeHome).lastStamp)

/** A step as its content: the same for every signature of it. */
export function meshStepId(step: MeshStepContent): string {
  return canonicalJson([lower(step.from), lower(step.to), step.capability, step.scope ?? null])
}

export function meshVoucherId(voucher: MeshVoucher): string {
  return rosterRecordId(nodeMeshVerifier(), voucher)
}

function signedByMember(record: { issuer: string }, members: readonly { key: string; publicKey: string }[]): boolean {
  const member = members.find((row) => row.key === lower(record.issuer))
  const publicKey = member ? hexToBytes(member.publicKey) : null
  return !!publicKey && verifyWith(nodeMeshVerifier(), publicKey, record)
}

const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096
const stamp = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)

function readVoucher(value: unknown): MeshVoucher | null {
  const raw = value as Partial<MeshVoucher> | null
  if (!raw || raw.typ !== 'voucher' || !text(raw.meshId) || !text(raw.issuer) || !text(raw.step) || !text(raw.sig) || !stamp(raw.stampedAt) || !stamp(raw.start)) return null
  return { typ: 'voucher', meshId: raw.meshId, issuer: raw.issuer, step: raw.step, stampedAt: raw.stampedAt, start: raw.start, sig: raw.sig }
}

function readCountersign(value: unknown): MeshCountersign | null {
  const raw = value as Partial<MeshCountersign> | null
  if (!raw || raw.typ !== 'countersign' || !text(raw.meshId) || !text(raw.issuer) || !text(raw.voucher) || !text(raw.step) || !text(raw.sig)) return null
  return { typ: 'countersign', meshId: raw.meshId, issuer: raw.issuer, voucher: raw.voucher, step: raw.step, sig: raw.sig }
}

function readWithdrawal(value: unknown): MeshWithdrawal | null {
  const raw = value as Partial<MeshWithdrawal> | null
  if (!raw || raw.typ !== 'withdrawal' || !text(raw.meshId) || !text(raw.issuer) || !text(raw.origin) || !text(raw.sig) || !stamp(raw.issuedAt)) return null
  if (raw.to !== null && !text(raw.to)) return null
  return { typ: 'withdrawal', meshId: raw.meshId, issuer: raw.issuer, origin: raw.origin, to: raw.to, issuedAt: raw.issuedAt, sig: raw.sig }
}

/** Whether this host grants the step now as it was signed, its own limits applied. */
const grantsStep = grantsStepNow

/**
 * What a chain gives its holder on this host now: what every step left,
 * less what this host withholds from any member the chain runs through.
 * The limits set on a device are not written through the mesh and no chain
 * lifts them, so they are read here each time and not when the chain was
 * signed.
 */
function leaseGrantsOf(nodeHome: string, held: MeshHeldPath): MeshLeaseGrant[] {
  const limits = readMeshLocalLimits(nodeHome)
  const limited = new Set(held.path.slice(1).flatMap((key) => [...limitedCapabilities(limits, key)]))
  return applyLocalLimits([{ capability: held.capability, scope: held.scope }], limited)
    .map((grant) => ({ capability: grant.capability, scope: grant.scope ?? null, path: held.path }))
}

/**
 * The provider's voucher for a step it grants now, or null when it does not
 * grant it (any more). Signed with the provider's member key.
 */
export function stampMeshVoucher(nodeHome: string, step: Omit<MeshStepContent, 'from'>, now = Date.now()): MeshVoucher | null {
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.meshId || !grantsStep(nodeHome, step)) return null
  const identity = loadOrCreateIdentity(nodeHome)
  const state = stateOf(nodeHome)
  state.lastStamp = Math.max(now, state.lastStamp + 1)
  return signMeshRecord(identity.privateKeyPem, {
    typ: 'voucher' as const,
    meshId: status.meshId,
    issuer: identity.publicKeyFingerprint,
    step: meshStepId({ ...step, from: identity.publicKeyFingerprint }),
    stampedAt: state.lastStamp,
    start: processStart,
  })
}

/** This member's signature under a voucher, for a step it grants now. The caller checks that it does. */
export function countersignMeshVoucher(nodeHome: string, voucher: MeshVoucher, step: Omit<MeshStepContent, 'from'>): MeshCountersign {
  const identity = loadOrCreateIdentity(nodeHome)
  return signMeshRecord(identity.privateKeyPem, {
    typ: 'countersign' as const,
    meshId: voucher.meshId,
    issuer: identity.publicKeyFingerprint,
    voucher: meshVoucherId(voucher),
    step: meshStepId({ ...step, from: identity.publicKeyFingerprint }),
  })
}

const withdrawnKey = (issuer: string, origin: string, to: string | null) => `${lower(issuer)}>${lower(origin)}>${to === null ? '*' : lower(to)}`

/** This member's statement that it withdrew what it passed on from a provider, to one member or to every one. */
export function signMeshWithdrawal(nodeHome: string, input: { origin: string; to: string | null }, now = Date.now()): MeshWithdrawal | null {
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.meshId) return null
  const identity = loadOrCreateIdentity(nodeHome)
  const to = input.to === null ? null : lower(input.to)
  const state = stateOf(nodeHome)
  const key = withdrawnKey(identity.publicKeyFingerprint, input.origin, to)
  // Later than the last one for this provider and receiver, so each is taken where the last was.
  const issuedAt = Math.max(now, (state.withdrawn.get(key)?.issuedAt ?? 0) + 1)
  state.withdrawn.set(key, { issuedAt, barred: -1 })
  return signMeshRecord(identity.privateKeyPem, {
    typ: 'withdrawal' as const,
    meshId: status.meshId,
    issuer: identity.publicKeyFingerprint,
    origin: lower(input.origin),
    to,
    issuedAt,
  })
}

function stepWithdrawn(withdrawal: Pick<MeshWithdrawal, 'issuer' | 'to'>, step: MeshStepContent): boolean {
  return lower(step.from) === lower(withdrawal.issuer) && (withdrawal.to === null || lower(step.to) === lower(withdrawal.to))
}

/**
 * Take a withdrawal: it must be signed by a current member of this mesh,
 * name current members, and be newer than the last one that member sent
 * about the same provider and receiver, so one that is sent again does
 * nothing. `fresh` says it was new here, and so is worth passing on toward
 * the provider when that is another member (`provider` false).
 *
 * As the provider it names, this host ends at once every chain it serves
 * that has such a step, and serves none on a voucher it stamped before.
 */
export function acceptMeshWithdrawal(nodeHome: string, value: unknown, now = Date.now()): { withdrawal: MeshWithdrawal; fresh: boolean; provider: boolean } | null {
  const withdrawal = readWithdrawal(value)
  const status = meshStatus(nodeHome)
  if (!withdrawal || !status.inMesh || !status.meshId || !status.members) return null
  if (withdrawal.meshId !== status.meshId || withdrawal.issuedAt > now + MAX_AHEAD_MS || !signedByMember(withdrawal, status.members)) return null
  // Only steps between current members are remembered, so what is kept is bounded by the roster.
  const member = (key: string) => status.members!.some((row) => row.key === lower(key))
  if (!member(withdrawal.origin) || (withdrawal.to !== null && !member(withdrawal.to))) return null
  const state = stateOf(nodeHome)
  const key = withdrawnKey(withdrawal.issuer, withdrawal.origin, withdrawal.to)
  const last = state.withdrawn.get(key)
  const provider = lower(withdrawal.origin) === loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  if ((last?.issuedAt ?? -1) >= withdrawal.issuedAt) return { withdrawal, fresh: false, provider }
  // A step that names a member no longer in the roster is in no chain that verifies: it is forgotten.
  for (const kept of [...state.withdrawn.keys()]) {
    const [issuer, origin, to] = kept.split('>') as [string, string, string]
    if (!member(issuer) || !member(origin) || (to !== '*' && !member(to))) state.withdrawn.delete(kept)
  }
  state.withdrawn.set(key, { issuedAt: withdrawal.issuedAt, barred: Math.max(last?.barred ?? -1, provider ? state.lastStamp : -1) })
  if (provider) {
    for (const lease of [...state.leases]) {
      if (lease.held.chain.some((step) => stepWithdrawn(withdrawal, step))) endLease(lease, 'withdrawn')
    }
  }
  return { withdrawal, fresh: true, provider }
}

/** Whether a member withdrew a step of the chain after the voucher was stamped. */
function chainBarred(nodeHome: string, chain: readonly MeshStepContent[], stampedAt: number): boolean {
  const { withdrawn } = stateOf(nodeHome)
  const origin = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  return chain.some((step) => [withdrawnKey(step.from, origin, step.to), withdrawnKey(step.from, origin, null)]
    .some((key) => stampedAt <= (withdrawn.get(key)?.barred ?? -1)))
}

/**
 * What a chain and its voucher give the member that presents them to this
 * host, its provider, and until when. The chain must verify and start at a
 * step this host still grants. The voucher must be this host's own, for
 * that step, from this run of it, stamped neither ahead of its clock nor
 * `serveMs` ago or longer. Every further step must be countersigned under
 * that voucher by the member that granted it, and none may have been
 * withdrawn since the stamp.
 */
export function acceptMeshLease(
  nodeHome: string,
  consumerKey: string,
  proof: unknown,
  options: { now?: number; serveMs?: number } = {},
): { ok: true; held: MeshHeldPath; stampedAt: number; expiresAt: number } | { ok: false; reason: string } {
  const now = clockOf(nodeHome, options.now ?? Date.now())
  const serveMs = options.serveMs ?? VOUCHER_SERVE_MS
  const raw = (proof && typeof proof === 'object' ? proof : {}) as { chain?: unknown; voucher?: unknown; countersigns?: unknown }
  const voucher = readVoucher(raw.voucher)
  const countersigns = Array.isArray(raw.countersigns) && raw.countersigns.length <= MAX_COUNTERSIGNS ? raw.countersigns.map(readCountersign) : null
  if (!voucher || !countersigns || countersigns.some((item) => item === null)) return { ok: false, reason: 'malformed' }
  const verified = verifyPresentedChain(nodeHome, consumerKey, raw.chain)
  if (!verified.ok) return verified
  const { chain } = verified.held
  const status = meshStatus(nodeHome)
  const members = status.members ?? []
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  if (lower(voucher.issuer) !== self || voucher.meshId !== status.meshId || voucher.step !== meshStepId(chain[0]!)) return { ok: false, reason: 'wrong_voucher' }
  if (!signedByMember(voucher, members)) return { ok: false, reason: 'invalid_signature' }
  if (voucher.start !== processStart) return { ok: false, reason: 'restarted' }
  if (voucher.stampedAt > now) return { ok: false, reason: 'future' }
  if (now - voucher.stampedAt >= serveMs) return { ok: false, reason: 'stale' }
  const voucherId = meshVoucherId(voucher)
  for (const step of chain.slice(1)) {
    const signed = (countersigns as MeshCountersign[]).find((item) => lower(item.issuer) === lower(step.from) && item.voucher === voucherId && item.step === meshStepId(step))
    if (!signed) return { ok: false, reason: 'not_countersigned' }
    if (signed.meshId !== status.meshId || !signedByMember(signed, members)) return { ok: false, reason: 'invalid_signature' }
  }
  if (chainBarred(nodeHome, chain, voucher.stampedAt)) return { ok: false, reason: 'withdrawn' }
  if (leaseGrantsOf(nodeHome, verified.held).length === 0) return { ok: false, reason: 'not_granted' }
  return { ok: true, held: verified.held, stampedAt: voucher.stampedAt, expiresAt: voucher.stampedAt + serveMs }
}

/**
 * A chain a connection presented, served until `expiresAt`.
 *
 * A lease belongs to the connection it was presented on (`owner`: the
 * client object a host creates for each connection it accepts), and gives
 * nothing to another connection of the same member. It ends when its voucher runs
 * out, when a member on the chain withdraws, when this host's own first step
 * is gone, when a member on the chain leaves the mesh, and with the
 * connection.
 */
interface LiveLease {
  nodeHome: string
  owner: object
  id: string
  held: MeshHeldPath
  stampedAt: number
  expiresAt: number
  timer: ReturnType<typeof setTimeout> | null
  stop: Array<() => void>
}

const leasesByOwner = new WeakMap<object, Map<string, LiveLease>>()
const endWatches = new WeakMap<object, (reason: string) => void>()

/**
 * Stop serving a lease and tell its connection. `later` tells it after the
 * caller is done: a lease found ended while a call or a stream's event is
 * being judged must not close streams under that judgement.
 */
function endLease(lease: LiveLease, reason: string, later = false): void {
  const owned = leasesByOwner.get(lease.owner)
  if (owned?.get(lease.id) !== lease) return
  owned.delete(lease.id)
  stateOf(lease.nodeHome).leases.delete(lease)
  if (lease.timer) clearTimeout(lease.timer)
  for (const stop of lease.stop) stop()
  const tell = () => endWatches.get(lease.owner)?.(reason)
  if (later) queueMicrotask(tell)
  else tell()
}

/** Told when a lease of this connection ends, with the reason. The returned function detaches it. */
export function watchMeshLeases(owner: object, ended: (reason: string) => void): () => void {
  endWatches.set(owner, ended)
  return () => { if (endWatches.get(owner) === ended) endWatches.delete(owner) }
}

/**
 * Take the chain and vouchers a member presents on a connection (`owner`),
 * and serve the chain on that connection until its voucher runs out.
 * Presenting the same chain with a newer voucher renews it.
 */
export function presentMeshLease(
  nodeHome: string,
  owner: object,
  consumerKey: string,
  proof: unknown,
  options: { now?: number; serveMs?: number } = {},
): { ok: true; capability: string; scope: Record<string, unknown> | null; expiresAt: number } | { ok: false; reason: string } {
  const accepted = acceptMeshLease(nodeHome, consumerKey, proof, options)
  if (!accepted.ok) return accepted
  const { held } = accepted
  const id = canonicalJson(held.chain.map(meshStepId))
  let owned = leasesByOwner.get(owner)
  if (!owned) leasesByOwner.set(owner, owned = new Map())
  let lease = owned.get(id)
  if (!lease) {
    const created: LiveLease = { nodeHome, owner, id, held, stampedAt: accepted.stampedAt, expiresAt: accepted.expiresAt, timer: null, stop: [] }
    created.stop.push(
      // This host's own first step: gone when the grant under it is taken away or narrowed.
      watchMeshGrants(nodeHome, lower(held.chain[0]!.to), () => endLease(created, 'grant revoked')),
      // A member on the chain left the mesh, or everything this member reaches here ended.
      watchMeshSteps(nodeHome, lower(consumerKey), (origin, reason) => {
        if (origin === null || held.path.includes(origin)) endLease(created, reason)
      }),
    )
    owned.set(id, created)
    stateOf(nodeHome).leases.add(created)
    lease = created
  } else if (accepted.stampedAt > lease.stampedAt) {
    lease.held = held
    lease.stampedAt = accepted.stampedAt
    lease.expiresAt = accepted.expiresAt
  }
  const live = lease
  if (live.timer) clearTimeout(live.timer)
  live.timer = setTimeout(() => endLease(live, 'lease expired'), Math.max(0, live.expiresAt - clockOf(nodeHome, options.now ?? Date.now())))
  live.timer.unref?.()
  return { ok: true, capability: live.held.capability, scope: live.held.scope, expiresAt: live.expiresAt }
}

export interface MeshLeaseGrant {
  capability: string
  scope: Record<string, unknown> | null
  /** Members from this host to the one that presented the chain, both included. */
  path: string[]
}

/** What these leases give now. A lease whose time or first step is gone, or that this host's limits leave nothing of, ends here. */
function liveGrants(leases: Iterable<LiveLease>, now: number): MeshLeaseGrant[] {
  const grants: MeshLeaseGrant[] = []
  for (const lease of [...leases]) {
    if (clockOf(lease.nodeHome, now) >= lease.expiresAt) endLease(lease, 'lease expired', true)
    else if (!grantsStep(lease.nodeHome, lease.held.chain[0]!)) endLease(lease, 'grant revoked', true)
    else {
      const given = leaseGrantsOf(lease.nodeHome, lease.held)
      if (given.length === 0) endLease(lease, 'limited on this device', true)
      else grants.push(...given)
    }
  }
  return grants
}

/** What the chains presented on a connection give it now. */
export function meshLeaseGrants(owner: object, now = Date.now()): MeshLeaseGrant[] {
  return liveGrants(leasesByOwner.get(owner)?.values() ?? [], now)
}

/**
 * What the chains a member presented give it now, on whichever of its
 * connections it presented them. For a tool this host runs for a member:
 * the call arrives over a connection this host opened to the member's
 * session host, so there is no connection of the member to read a lease of.
 * A call the member sends on a connection is judged by `meshLeaseGrants`.
 */
export function meshMemberLeaseGrants(nodeHome: string, memberKey: string, now = Date.now()): MeshLeaseGrant[] {
  const member = lower(memberKey)
  return liveGrants([...stateOf(nodeHome).leases].filter((lease) => lower(lease.held.path[lease.held.path.length - 1]!) === member), now)
}

/** The connection closed: its leases go with it, and nobody is told. */
export function dropMeshLeases(owner: object): void {
  endWatches.delete(owner)
  for (const lease of [...leasesByOwner.get(owner)?.values() ?? []]) endLease(lease, 'closed')
}

/** This host's link to another member, as it has one: its own channel to it, or a pairing bound to it. */
export interface MeshUpstreamLink {
  rpc(method: string, payload?: unknown): Promise<unknown>
  /** Relay legs of the transport the link runs over, when the host knows. */
  relayLegs?: number
}

/** Finds the link to a member; null, or a rejection, when there is none now. */
export type MeshUpstream = (member: { key: string; environmentId: string }) => MeshUpstreamLink | null | Promise<MeshUpstreamLink | null>

async function linkTo(nodeHome: string, upstream: MeshUpstream | undefined, memberKey: string): Promise<MeshUpstreamLink | null> {
  const member = meshStatus(nodeHome).members?.find((row) => row.key === lower(memberKey))
  if (!member || !upstream) return null
  try {
    return await upstream({ key: member.key, environmentId: member.environmentId })
  } catch {
    return null
  }
}

/**
 * Whether the chain is one this host offers the member now: what it holds,
 * with its own step as it grants it today. `paths` asks the same of chains
 * it holds some other way, such as through a member whose link is closed.
 */
function offersChain(nodeHome: string, memberKey: string, chain: readonly MeshDelegation[], paths?: readonly MeshHeldPath[]): boolean {
  const wanted = chain.map(meshStepId)
  return meshOfferChains(nodeHome, memberKey, paths)
    .some((offered) => offered.length === wanted.length && offered.every((step, index) => meshStepId(step) === wanted[index]))
}

/** Why a chain is not vouched for: its step is gone, or it stands but runs through a member whose link is closed. */
function notOffered(nodeHome: string, memberKey: string, chain: readonly MeshDelegation[]): 'not_granted' | 'unavailable' {
  return offersChain(nodeHome, memberKey, chain, meshSetAsidePaths(nodeHome)) ? 'unavailable' : 'not_granted'
}

export interface MeshVouched {
  voucher: MeshVoucher
  countersigns: MeshCountersign[]
  /**
   * Relay legs a call would cross going from member to member along the
   * chain, from this host to the provider, as far as each host knows its
   * own link. Each member adds its own; nothing is authorized by it.
   */
  relayLegs: number
}

/**
 * Answer a member that asks for the voucher of a chain it holds through
 * this host. The provider stamps one for its own step. A member in between
 * asks the member it holds the chain from, and adds its signature for the
 * step it granted. Either does so only while that step is what it grants
 * the member now, its own limits applied; a member in between also only
 * while it still holds the rest of the chain.
 */
export async function vouchMeshChain(
  nodeHome: string,
  callerKey: string,
  raw: unknown,
  upstream?: MeshUpstream,
): Promise<({ ok: true } & MeshVouched) | { ok: false; reason: string }> {
  if (!isDelegationChain(raw)) return { ok: false, reason: 'malformed' }
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.meshId || !status.members) return { ok: false, reason: 'no_mesh' }
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  const last = raw[raw.length - 1]!
  if (lower(last.from) !== self || lower(last.to) !== lower(callerKey)) return { ok: false, reason: 'wrong_step' }
  if (!offersChain(nodeHome, callerKey, raw)) return { ok: false, reason: notOffered(nodeHome, callerKey, raw) }
  if (raw.length === 1) {
    const voucher = stampMeshVoucher(nodeHome, last)
    return voucher ? { ok: true, voucher, countersigns: [], relayLegs: 0 } : { ok: false, reason: 'not_granted' }
  }
  const first = raw[0]!
  const link = await linkTo(nodeHome, upstream, raw[raw.length - 2]!.from)
  if (!link) return { ok: false, reason: 'unavailable' }
  let reply: { voucher?: unknown; countersigns?: unknown; relayLegs?: unknown }
  try {
    reply = (await link.rpc('mesh.vouch', { chain: raw.slice(0, -1) }) ?? {}) as typeof reply
  } catch (error) {
    // A granter that no longer grants its step says so; anything else is a link that did not answer.
    const reason = (error as { details?: { reason?: unknown } } | null)?.details?.reason
    return { ok: false, reason: typeof reason === 'string' && reason !== 'malformed' ? reason : 'unavailable' }
  }
  const voucher = readVoucher(reply.voucher)
  const countersigns = Array.isArray(reply.countersigns) && reply.countersigns.length < MAX_COUNTERSIGNS ? reply.countersigns.map(readCountersign) : null
  // This host signs under a voucher only when it is the provider's own, for the first step of this chain.
  if (!voucher || !countersigns || countersigns.some((item) => item === null)
    || lower(voucher.issuer) !== lower(first.from) || voucher.meshId !== status.meshId || voucher.step !== meshStepId(first)
    || !signedByMember(voucher, status.members)) {
    return { ok: false, reason: 'bad_voucher' }
  }
  // The step may have been taken away while the granter was asked.
  if (!offersChain(nodeHome, callerKey, raw)) return { ok: false, reason: notOffered(nodeHome, callerKey, raw) }
  const behind = typeof reply.relayLegs === 'number' && Number.isSafeInteger(reply.relayLegs) && reply.relayLegs >= 0 ? reply.relayLegs : 0
  return {
    ok: true,
    voucher,
    countersigns: [...(countersigns as MeshCountersign[]), countersignMeshVoucher(nodeHome, voucher, last)],
    relayLegs: behind + (link.relayLegs ?? 0),
  }
}

/** The members this host holds a provider's capabilities through, link open or not. */
function grantersToward(nodeHome: string, origin: string): string[] {
  const provider = lower(origin)
  return [...new Set([...meshHeldPaths(nodeHome), ...meshSetAsidePaths(nodeHome)]
    .filter((path) => path.origin === provider)
    .map((path) => path.path[path.path.length - 2]!))]
}

/**
 * Send a withdrawal on toward the provider it names: to every member this
 * host holds that provider's capabilities through, but the one it came
 * from. Nothing waits for it and a link that is down loses it: the chain
 * then ends when its voucher runs out.
 */
export function passMeshWithdrawal(nodeHome: string, withdrawal: MeshWithdrawal, upstream: MeshUpstream, except?: string): void {
  for (const granter of grantersToward(nodeHome, withdrawal.origin)) {
    if (except && granter === lower(except)) continue
    void linkTo(nodeHome, upstream, granter)
      .then((link) => link?.rpc('mesh.withdraw', { withdrawal }))
      .catch(() => {})
  }
}

/** How often what one member withdrew is sent on once the first went, and how many go each time. */
const FORWARD_EVERY_MS = 250
const FORWARD_AT_ONCE = 4
type Forward = { withdrawal: MeshWithdrawal; upstream: MeshUpstream; except: string | undefined }
const forwarding = new Map<string, { timer: ReturnType<typeof setTimeout>; waiting: Map<string, Forward> }>()

/**
 * Send on a withdrawal another member signed. It was taken here already;
 * only the sending on is paced, by the member that signed it, since each
 * one a member signs is new and goes to every member toward the provider.
 * The first goes at once. While more keep coming they go a few at a time,
 * the newest for each step, and none is dropped: a withdrawal that follows
 * a new grant is not the one before it.
 */
export function forwardMeshWithdrawal(nodeHome: string, withdrawal: MeshWithdrawal, upstream: MeshUpstream, except?: string): void {
  const id = `${nodeHome}\0${lower(withdrawal.issuer)}`
  const open = forwarding.get(id)
  if (open) {
    const key = withdrawnKey(withdrawal.issuer, withdrawal.origin, withdrawal.to)
    const waiting = open.waiting.get(key)
    if (!waiting || waiting.withdrawal.issuedAt < withdrawal.issuedAt) open.waiting.set(key, { withdrawal, upstream, except })
    return
  }
  passMeshWithdrawal(nodeHome, withdrawal, upstream, except)
  const waiting = new Map<string, Forward>()
  const later = () => {
    const timer = setTimeout(() => {
      const next = [...waiting].slice(0, FORWARD_AT_ONCE)
      if (next.length === 0) {
        forwarding.delete(id)
        return
      }
      for (const [key, item] of next) {
        waiting.delete(key)
        passMeshWithdrawal(nodeHome, item.withdrawal, item.upstream, item.except)
      }
      forwarding.set(id, { timer: later(), waiting })
    }, FORWARD_EVERY_MS)
    timer.unref?.()
    return timer
  }
  forwarding.set(id, { timer: later(), waiting })
}

/**
 * Tell the providers whenever this host stops passing something on: a step
 * removed or narrowed, a limit set here, a chain it no longer holds. Each
 * is a signed withdrawal sent toward the provider, so a member that calls
 * the provider itself is cut off at once and not when its voucher runs out.
 */
export function keepMeshWithdrawals(opts: { nodeHome: string; enabled(): boolean; upstream: MeshUpstream }): () => void {
  const { nodeHome } = opts
  return watchMeshStepWithdrawals(nodeHome, (to, origin) => {
    try {
      if (!opts.enabled()) return
      const origins = origin === null
        ? [...new Set([...meshHeldPaths(nodeHome), ...meshSetAsidePaths(nodeHome)].map((path) => path.origin))]
        : [lower(origin)]
      for (const provider of origins) {
        if (grantersToward(nodeHome, provider).length === 0) continue
        const withdrawal = signMeshWithdrawal(nodeHome, { origin: provider, to })
        if (withdrawal) passMeshWithdrawal(nodeHome, withdrawal, opts.upstream)
      }
    } catch {
      // unreadable mesh state: nothing was passed on from it
    }
  })
}

/** Test seam: how many withdrawals this host remembers. */
export function meshWithdrawalsKeptForTests(nodeHome: string): number {
  return stateOf(nodeHome).withdrawn.size
}

/** Test seam: forget every stamp, withdrawal and lease. */
export function resetMeshVouchersForTests(): void {
  for (const state of homes.values()) {
    for (const lease of [...state.leases]) {
      endWatches.delete(lease.owner)
      endLease(lease, 'reset')
    }
  }
  homes.clear()
  for (const open of forwarding.values()) clearTimeout(open.timer)
  forwarding.clear()
}
