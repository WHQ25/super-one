import { networkInterfaces } from 'node:os'
import { base64UrlToBytes, canonicalJson, hexToBytes, meshSigningBytes } from '@superone/shared/mesh/roster'
import type { MeshLinkKind } from '@superone/shared/mesh/route-choice'
import { networkAddressScope } from '@superone/shared/private-network-address'
import { loadOrCreateIdentity } from '../server/identity'
import { notifyMeshOffersChanged } from './grant-watch'
import { nodeMeshVerifier, signMeshRecord } from './sign'
import { isPersonalMeshHome, onlineMeshHomes, readPersonalMeshSettings } from './homes'
import { meshStatus } from './store'

/**
 * Where a member can be reached, as the member says itself.
 *
 * A member signs its hints with its member key and hands them, with the
 * ones it knows of other members, to every member it exchanges offers with.
 * So a member learns how to reach one it has no link to yet. They are kept
 * apart from the roster: an address changes far more often than membership,
 * and the roster's hash stays what every version computes. They are held in
 * memory and learned again after a restart.
 *
 * A hint only says where to try. The mesh channel still proves the member
 * at the other end, and relay legs are counted from the transport opened.
 */
export interface MeshRouteAddress {
  kind: Exclude<MeshLinkKind, 'ssh'>
  /** `ws://<address>:<port>` of the member's listener for `lan` and `tailscale`; the relay's URL for `relay`. */
  url: string
}

export interface MeshRouteHints {
  typ: 'routes'
  meshId: string
  /** The member the hints are about, which signed them. */
  issuer: string
  issuedAt: number
  routes: MeshRouteAddress[]
  /** Personal mesh: whether the controllers may use the member. Only told; the member itself decides on every call. */
  worker?: boolean
  sig: string
}

const MAX_ROUTES = 8
/** Which addresses are kept when a device has more than fit: the relay, which nothing else may name, then the address that crosses networks. */
const KIND_ORDER: Record<MeshRouteAddress['kind'], number> = { relay: 0, tailscale: 1, lan: 2 }
/** Interfaces of container and VM bridges: private addresses no other device reaches. */
const BRIDGE_INTERFACE = /^(docker\d*|br-[0-9a-f]+|veth.*|virbr\d*)$/
/** A hint dated further ahead than this is not taken: it would outrank every later one. */
const MAX_AHEAD_MS = 10 * 60_000

/**
 * How often one member's change of addresses is told onward. Telling it
 * makes every member exchange with every other, and any member can sign
 * new hints for itself, so a member that changes them faster is heard at
 * once and told on at this pace.
 */
const HINT_ANNOUNCE_MS = 10_000

/** When each member's change was last told onward, and the changes kept back for the next telling. */
interface Announced {
  at: Map<string, number>
  waiting: Set<string>
  timer: ReturnType<typeof setTimeout> | null
}
const announcedByHome = new Map<string, Announced>()
const announcedOf = (nodeHome: string) => {
  let found = announcedByHome.get(nodeHome)
  if (!found) announcedByHome.set(nodeHome, found = { at: new Map(), waiting: new Set(), timer: null })
  return found
}

const hintsByHome = new Map<string, Map<string, MeshRouteHints>>()
const hintsOf = (nodeHome: string) => {
  let found = hintsByHome.get(nodeHome)
  if (!found) hintsByHome.set(nodeHome, found = new Map())
  return found
}

/** One spelling for a relay's URL, so the same relay named two ways compares equal. */
export function relayRouteId(relayUrl: string): string | null {
  let url: URL
  try { url = new URL(relayUrl) } catch { return null }
  if (!/^(wss?|https?):$/.test(url.protocol) || url.username || url.password) return null
  const secure = url.protocol === 'wss:' || url.protocol === 'https:'
  return `${secure ? 'wss' : 'ws'}://${url.host}${url.pathname.replace(/\/+$/, '')}`
}

/**
 * An address in the one form it is signed, stored and dialed in, or null.
 * A listener is an address literal in a private or Tailscale range of the
 * kind it claims: never a name to resolve, a public host, or this device's
 * loopback. A relay is named by URL; whether it is dialed is the dialing
 * member's choice, which keeps to relays it already knows.
 */
export function readMeshRouteAddress(value: unknown): MeshRouteAddress | null {
  if (!value || typeof value !== 'object') return null
  const { kind, url: text } = value as { kind?: unknown; url?: unknown }
  if (typeof text !== 'string' || text.length > 512) return null
  if (kind === 'relay') {
    const id = relayRouteId(text)
    return id ? { kind, url: id } : null
  }
  if (kind !== 'lan' && kind !== 'tailscale') return null
  let url: URL
  try { url = new URL(text) } catch { return null }
  if (url.protocol !== 'ws:' || !url.port || url.username || url.password || url.search || url.hash) return null
  if (url.pathname !== '/' && url.pathname !== '') return null
  const scope = networkAddressScope(url.hostname.replace(/^\[|\]$/g, ''))
  if (kind === 'lan' ? scope !== 'private' : scope !== 'tailscale') return null
  return { kind, url: `ws://${url.host}` }
}

/** Hints as they verify: every address already in its one form, so what is stored and handed on is exactly what was signed. */
function readHints(value: unknown): MeshRouteHints | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<MeshRouteHints>
  if (raw.typ !== 'routes' || typeof raw.meshId !== 'string' || typeof raw.issuer !== 'string' || typeof raw.sig !== 'string') return null
  if (typeof raw.issuedAt !== 'number' || !Number.isSafeInteger(raw.issuedAt)) return null
  if (!Array.isArray(raw.routes) || raw.routes.length > MAX_ROUTES) return null
  const routes: MeshRouteAddress[] = []
  for (const item of raw.routes) {
    const route = readMeshRouteAddress(item)
    if (!route || canonicalJson(route) !== canonicalJson(item)) return null
    routes.push(route)
  }
  if (raw.worker !== undefined && typeof raw.worker !== 'boolean') return null
  return { typ: 'routes', meshId: raw.meshId, issuer: raw.issuer, issuedAt: raw.issuedAt, routes, ...(raw.worker === undefined ? {} : { worker: raw.worker }), sig: raw.sig }
}

/** Whether two hints of one member say the same, their dates apart. */
function sameHints(left: Pick<MeshRouteHints, 'routes' | 'worker'>, right: Pick<MeshRouteHints, 'routes' | 'worker'>): boolean {
  return left.worker === right.worker && canonicalJson(left.routes) === canonicalJson(right.routes)
}

/**
 * Take the hints a member handed over: each must be signed by the current
 * member of this mesh it is about, and newer than what is known. A newer
 * hint is always kept. It is told onward only when it names other
 * addresses than the one before, and for one member no more often than
 * every `HINT_ANNOUNCE_MS`: a change that comes sooner is told when that
 * time is up. Returns how many are told onward now.
 */
export function acceptMeshRouteHints(nodeHome: string, from: string, value: unknown, now = Date.now()): number {
  if (!Array.isArray(value)) return 0
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.meshId || !status.members) return 0
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  const known = hintsOf(nodeHome)
  const announced = announcedOf(nodeHome)
  const verifier = nodeMeshVerifier()
  let taken = 0
  for (const item of value.slice(0, 512)) {
    const hints = readHints(item)
    if (!hints || hints.meshId !== status.meshId) continue
    // What this device says of itself comes only from itself.
    if (hints.issuer === self || hints.issuedAt > now + MAX_AHEAD_MS) continue
    const member = status.members.find((row) => row.key === hints.issuer)
    const publicKey = member ? hexToBytes(member.publicKey) : null
    const signature = base64UrlToBytes(hints.sig)
    if (!publicKey || !signature) continue
    const current = known.get(hints.issuer)
    if (current && current.issuedAt >= hints.issuedAt) continue
    if (!verifier.verify(publicKey, meshSigningBytes(hints), signature)) continue
    known.set(hints.issuer, hints)
    // The same under a newer date is nothing to tell anyone.
    if (current && sameHints(current, hints)) continue
    const last = announced.at.get(hints.issuer)
    if (last !== undefined && now - last < HINT_ANNOUNCE_MS) {
      announced.waiting.add(hints.issuer)
      continue
    }
    announced.at.set(hints.issuer, now)
    taken += 1
  }
  // New ways to reach a member: links look again, and the hints go on to every member but the one they came from.
  if (taken > 0) notifyMeshOffersChanged(nodeHome, from.toLowerCase())
  if (announced.waiting.size > 0 && !announced.timer) {
    const due = Math.min(...[...announced.waiting].map((issuer) => (announced.at.get(issuer) ?? 0) + HINT_ANNOUNCE_MS))
    announced.timer = setTimeout(() => {
      announced.timer = null
      const at = Date.now()
      for (const issuer of announced.waiting) announced.at.set(issuer, at)
      announced.waiting.clear()
      notifyMeshOffersChanged(nodeHome)
    }, Math.max(due - now, 0))
    announced.timer.unref?.()
  }
  // What is kept is bounded by the roster.
  if (announced.at.size > status.members.length) {
    for (const issuer of [...announced.at.keys()]) if (!status.members.some((row) => row.key === issuer)) announced.at.delete(issuer)
  }
  return taken
}

/**
 * Sign and keep this device's own hints. The addresses are put in one
 * order, so the same set read in another order is not signed and announced
 * again. Returns whether they changed.
 */
export function publishMeshRouteHints(nodeHome: string, routes: readonly MeshRouteAddress[]): boolean {
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.meshId) return false
  const identity = loadOrCreateIdentity(nodeHome)
  const read = new Map<string, MeshRouteAddress>()
  for (const item of routes) {
    const route = readMeshRouteAddress(item)
    if (route) read.set(route.url, route)
  }
  const own = [...read.values()]
    .sort((left, right) => KIND_ORDER[left.kind] - KIND_ORDER[right.kind] || (left.url < right.url ? -1 : 1))
    .slice(0, MAX_ROUTES)
  const known = hintsOf(nodeHome)
  const current = known.get(identity.publicKeyFingerprint)
  const said = { routes: own, ...(isPersonalMeshHome(nodeHome) ? { worker: readPersonalMeshSettings(nodeHome).worker } : {}) }
  if (current ? current.meshId === status.meshId && sameHints(current, said) : own.length === 0 && said.worker === undefined) return false
  known.set(identity.publicKeyFingerprint, signMeshRecord(identity.privateKeyPem, {
    typ: 'routes' as const,
    meshId: status.meshId,
    issuer: identity.publicKeyFingerprint,
    issuedAt: Math.max(Date.now(), (current?.issuedAt ?? 0) + 1),
    ...said,
  }))
  notifyMeshOffersChanged(nodeHome)
  return true
}

/** Every hint this device holds for current members of its mesh, its own included, to hand to another member. */
export function knownMeshRouteHints(nodeHome: string): MeshRouteHints[] {
  const status = meshStatus(nodeHome)
  const members = new Set(status.members?.map((member) => member.key) ?? [])
  const known = hintsOf(nodeHome)
  for (const [key, hints] of [...known]) if (!members.has(key) || hints.meshId !== status.meshId) known.delete(key)
  return [...known.values()]
}

/**
 * This device's side of an exchange with a member: take the hints it handed
 * over and return the ones it is handed. A phone opens no link to another
 * member's listener from these, so it is handed none.
 */
export function exchangeMeshRouteHints(nodeHome: string, memberKey: string, value: unknown): MeshRouteHints[] {
  const key = memberKey.toLowerCase()
  acceptMeshRouteHints(nodeHome, key, value)
  const kind = meshStatus(nodeHome).members?.find((member) => member.key === key)?.kind
  return kind === 'phone' ? [] : knownMeshRouteHints(nodeHome)
}

/** The addresses a member says it can be reached at; none when it has said nothing. */
export function meshRouteAddressesOf(nodeHome: string, memberKey: string): MeshRouteAddress[] {
  return hintsOf(nodeHome).get(memberKey.toLowerCase())?.routes ?? []
}

/** Whether a member of a personal mesh says the controllers may use it; undefined when it has said nothing since this device started. */
export function meshMemberIsWorker(home: string, memberKey: string): boolean | undefined {
  return hintsOf(home).get(memberKey.toLowerCase())?.worker
}

/** Say this device's role again, at the addresses it named last. */
export function republishMeshRouteHints(home: string): void {
  publishMeshRouteHints(home, meshRouteAddressesOf(home, loadOrCreateIdentity(home).publicKeyFingerprint))
}

/** When this device last signed its own hints; 0 when it has published none. */
export function ownMeshRouteHintsIssuedAt(nodeHome: string): number {
  return hintsOf(nodeHome).get(loadOrCreateIdentity(nodeHome).publicKeyFingerprint)?.issuedAt ?? 0
}

/**
 * This host's listener as other members could reach it: one address for
 * each private or Tailscale address of the interfaces it is bound to,
 * container and VM bridges left out. A listener bound to loopback names
 * none.
 */
export function listenerMeshRoutes(bindHost: string, port: number, interfaces = networkInterfaces()): MeshRouteAddress[] {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return []
  const every = bindHost === '0.0.0.0' || bindHost === '::' || bindHost === ''
  const addresses = every
    ? Object.entries(interfaces)
      .flatMap(([name, rows]) => BRIDGE_INTERFACE.test(name) ? [] : rows ?? [])
      // A listener on every IPv4 address answers on no IPv6 one.
      .filter((row) => !row.internal && (bindHost !== '0.0.0.0' || row.family === 'IPv4'))
      .map((row) => row.address)
    : [bindHost]
  return addresses.flatMap((address) => {
    const scope = networkAddressScope(address)
    if (scope !== 'private' && scope !== 'tailscale') return []
    const route = readMeshRouteAddress({ kind: scope === 'private' ? 'lan' : 'tailscale', url: `ws://${address.includes(':') ? `[${address}]` : address}:${port}` })
    return route ? [route] : []
  })
}

/**
 * Keep this device's own hints, in every mesh it is in, in step with where it listens: read now and
 * on every interval, since an interface comes and goes without telling.
 * Stopping, or the mesh setting going off, publishes that it names none.
 */
export function keepMeshRouteHints(opts: {
  nodeHome: string
  enabled: () => boolean
  routes: () => MeshRouteAddress[]
  intervalMs?: number
}): { refresh(): void; stop(): void } {
  const publish = (read: () => MeshRouteAddress[]) => {
    let routes: MeshRouteAddress[] = []
    try {
      if (opts.enabled()) routes = read()
    } catch {
      return
    }
    for (const home of onlineMeshHomes(opts.nodeHome)) {
      try {
        publishMeshRouteHints(home, routes)
      } catch {
        // unreadable mesh state: nothing to publish to
      }
    }
  }
  const refresh = () => publish(opts.routes)
  refresh()
  const timer = setInterval(refresh, opts.intervalMs ?? 30_000)
  timer.unref?.()
  return {
    refresh,
    stop() {
      clearInterval(timer)
      publish(() => [])
    },
  }
}

/** Test seam: forget every hint. */
export function resetMeshRouteHintsForTests(): void {
  hintsByHome.clear()
  for (const announced of announcedByHome.values()) if (announced.timer) clearTimeout(announced.timer)
  announcedByHome.clear()
}
