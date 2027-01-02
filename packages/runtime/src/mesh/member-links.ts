import type { MeshRefreshResult } from '@superone/shared/mesh/devices-view'
import type { MeshRecord } from '@superone/shared/mesh/roster'
import WebSocket from 'ws'
import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { loadOrCreateIdentity } from '../server/identity'
import type { NodeSocket } from '../server/node-socket'
import { createRelayNodeDialer } from '../server/relay-node-link'
import { meshOfferChains, meshPassedOnSteps } from './delegations'
import { watchMeshOffers } from './grant-watch'
import { isPersonalMeshHome } from './homes'
import { connectMeshMember, type MeshMemberConnection, type MeshMemberRefusal } from './member-client'
import type { MemberLink } from './member-router'
import { dropMeshPeerPaths, grantedToMember, meshPeerReport, meshSetAsidePaths, recordMeshPeerReport, setMeshMemberOutbound, type MeshPeerReport } from './peer-links'
import { acceptMeshRouteHints, knownMeshRouteHints, meshRouteAddressesOf, ownMeshRouteHintsIssuedAt, relayRouteId } from './route-hints'
import { meshStatus, readMeshDocument, syncMeshRecords } from './store'

/** Bring this device and a member to the same roster of a personal mesh. */
async function exchangeRosters(nodeHome: string, rpc: (method: string, payload?: unknown) => Promise<unknown>): Promise<void> {
  const reply = await rpc('mesh.sync', { records: readMeshDocument(nodeHome)?.records ?? [] }) as { records?: unknown } | null
  if (Array.isArray(reply?.records)) syncMeshRecords(nodeHome, reply.records as MeshRecord[])
  if (!meshStatus(nodeHome).inMesh) throw unavailable('This device is no longer in the mesh')
}

/**
 * Tell a member what this device offers it and take what it offers back, over
 * a connection this device holds to it: capabilities, grants, and the signed
 * chains each passes to the other. What verifies is recorded as held from
 * that member. Both also hand over the route hints they know, so each
 * learns where to reach members it has no link to.
 *
 * In a personal mesh each side also names its roster. A handshake brings both
 * to the same one, but a role changes while connections are open, and a device
 * that gave one up must not keep it on those: where the rosters differ they are
 * exchanged, and the offers are told again on the merged one.
 */
export async function exchangeMeshOffers(input: {
  nodeHome: string
  memberKey: string
  /** Capabilities this device offers now, as its descriptor lists them. */
  offered: readonly string[]
  rpc(method: string, payload?: unknown): Promise<unknown>
  /** The member's descriptor, read after the exchange: its own row names what it grants this device. */
  descriptor(): Promise<Pick<ExecutionEnvironmentDescriptor, 'members'>>
}): Promise<MeshPeerReport> {
  const key = input.memberKey.toLowerCase()
  const personal = isPersonalMeshHome(input.nodeHome)
  const tell = async () => await input.rpc('mesh.offers', {
    ...(personal ? { rosterHash: meshStatus(input.nodeHome).rosterHash } : {}),
    offered: input.offered,
    granted: grantedToMember(input.nodeHome, key),
    chains: meshOfferChains(input.nodeHome, key),
    routes: knownMeshRouteHints(input.nodeHome),
    passedOn: meshPassedOnSteps(input.nodeHome, key),
  }) as { host?: { rosterHash?: unknown; chains?: unknown; routes?: unknown; away?: unknown; carried?: unknown } } | null
  let reply = await tell()
  if (personal && reply?.host?.rosterHash !== meshStatus(input.nodeHome).rosterHash) {
    await exchangeRosters(input.nodeHome, input.rpc)
    reply = await tell()
  }
  acceptMeshRouteHints(input.nodeHome, key, reply?.host?.routes)
  const row = (await input.descriptor()).members?.find((member) => member.key.toLowerCase() === key)
  return recordMeshPeerReport(input.nodeHome, key, {
    offered: row?.offered ?? [],
    granted: row?.callerGrants ?? [],
    chains: reply?.host?.chains ?? [],
    away: reply?.host?.away,
    carried: reply?.host?.carried,
  })
}

/** A way to a member, as this device would open it. Relay legs come from the transport, never from what a hint says. */
export interface MeshMemberRoute {
  id: string
  relayLegs: number
  open(): NodeSocket
}

type RosterMember = NonNullable<ReturnType<typeof meshStatus>['members']>[number]

/** The ways to a member its roster entry names: a slot in its mesh room on each relay it lists. The room is its key. */
export function relayRoutesOf(member: Pick<RosterMember, 'key' | 'routes'>, dialRelay = (input: { relayUrl: string; roomId: string }) => createRelayNodeDialer(input)('')): MeshMemberRoute[] {
  const seen = new Set<string>()
  return (member.routes ?? []).flatMap((route) => {
    const relay = relayRouteId(route.url)
    if (!relay || seen.has(relay)) return []
    seen.add(relay)
    return [{ id: `relay:${relay}`, relayLegs: 1, open: () => dialRelay({ relayUrl: route.url, roomId: member.key }) }]
  })
}

/**
 * Every way to a member this device may open: the listener addresses the
 * member names in its route hints, then its mesh room on each relay its
 * roster entry or its hints name. A relay only a hint names is used when
 * this device already knows that relay, from a roster entry or as its own,
 * so a hint never makes it connect to a host it had no reason to.
 */
export function memberRoutesOf(
  nodeHome: string,
  member: RosterMember,
  members: readonly RosterMember[],
  openListener = (url: string): NodeSocket => new WebSocket(`${url}/ws`),
): MeshMemberRoute[] {
  const relayOf = (route: { kind: string; url: string }) => route.kind === 'relay'
  const known = new Set([
    ...members.flatMap((row) => row.routes ?? []).map((route) => relayRouteId(route.url)).filter((url): url is string => url !== null),
    ...meshRouteAddressesOf(nodeHome, loadOrCreateIdentity(nodeHome).publicKeyFingerprint).filter(relayOf).map((route) => route.url),
  ])
  const hinted = meshRouteAddressesOf(nodeHome, member.key)
  const relays = relayRoutesOf({
    key: member.key,
    routes: [...(member.routes ?? []), ...hinted.filter((route) => relayOf(route) && known.has(route.url))],
  })
  const fallbackRelays = relays.length === 0 && hinted.length === 0 && member.kind === 'desktop'
    ? relayRoutesOf({ key: member.key, routes: [...known].map((url) => ({ url })) })
    : []
  return [
    ...hinted.filter((route) => !relayOf(route)).map((route) => ({ id: `${route.kind}:${route.url}`, relayLegs: 0, open: () => openListener(route.url) })),
    ...relays,
    ...fallbackRelays,
  ]
}

/** Fewest relay legs first, then the route that answered fastest last time; untried routes keep their listed order. */
export function orderMemberRoutes(routes: readonly MeshMemberRoute[], measured: ReadonlyMap<string, number>): MeshMemberRoute[] {
  return routes
    .map((route, index) => ({ route, index }))
    .sort((left, right) => left.route.relayLegs - right.route.relayLegs
      || (measured.get(left.route.id) ?? Number.MAX_SAFE_INTEGER) - (measured.get(right.route.id) ?? Number.MAX_SAFE_INTEGER)
      || left.index - right.index)
    .map(({ route }) => route)
}

const RETRY_BASE_MS = 1_000
const RETRY_MAX_MS = 60_000
/** A link that stayed up this long has settled: a close after that starts a new run, and one before it counts on. */
const LINK_SETTLED_MS = 30_000
const REANNOUNCE_MS = 10 * 60_000
/** How long a listener address is given to answer. A member on another network names addresses that never will, and the relay must not wait for them. */
const LISTENER_CONNECT_TIMEOUT_MS = 3_000
const PROBE_BASE_MS = 30_000
const PROBE_MAX_MS = 10 * 60_000
/** How long a replaced connection is kept for the calls already on it: the deadline of a call over a link. */
const RETIRE_MS = 60_000
const unavailable = (message: string) => Object.assign(new Error(message), { code: 'unavailable' })
const refusedBy = (err: unknown) => (err as { refused?: MeshMemberRefusal } | null)?.refused

/**
 * Open a mesh channel to a member over the first of these routes that
 * answers, in order. Its listener addresses, which come first, are tried
 * together and briefly; its relay rooms one after another. A member that
 * does not take this device says so on every route, so that ends the try.
 */
export async function dialMeshMember(input: {
  nodeHome: string
  member: RosterMember
  routes: readonly MeshMemberRoute[]
  connectTimeoutMs?: number
  /** Told of each route tried: how long it took to connect, or null when it did not answer. A refusal is an answer and is not told. */
  tried?: (route: MeshMemberRoute, connectMs: number | null) => void
}): Promise<{ connection: MeshMemberConnection; route: MeshMemberRoute }> {
  const connect = async (route: MeshMemberRoute) => {
    try {
      const connection = await connectMeshMember({
        nodeHome: input.nodeHome, member: input.member, open: route.open, relayLegs: route.relayLegs,
        ...(route.relayLegs === 0
          ? { connectTimeoutMs: Math.min(LISTENER_CONNECT_TIMEOUT_MS, input.connectTimeoutMs ?? LISTENER_CONNECT_TIMEOUT_MS) }
          : input.connectTimeoutMs ? { connectTimeoutMs: input.connectTimeoutMs } : {}),
      })
      input.tried?.(route, connection.connectMs)
      return { connection, route }
    } catch (err) {
      if (!refusedBy(err)) input.tried?.(route, null)
      throw err
    }
  }
  let last: unknown = unavailable('the member names no way to reach it')
  const listeners = input.routes.filter((route) => route.relayLegs === 0).map(connect)
  if (listeners.length > 0) {
    const settled = await new Promise<Awaited<ReturnType<typeof connect>> | null>((resolve) => {
      let left = listeners.length
      for (const attempt of listeners) {
        attempt.then(resolve, (err) => {
          if (!refusedBy(last)) last = err
          if ((left -= 1) === 0) resolve(null)
        })
      }
    })
    if (settled) {
      for (const attempt of listeners) void attempt.then((other) => { if (other !== settled) other.connection.close() }, () => {})
      return settled
    }
  }
  for (const route of input.routes) {
    if (route.relayLegs === 0 || refusedBy(last)) continue
    try { return await connect(route) } catch (err) { last = err }
  }
  throw last
}

export interface MeshMemberLinksOptions {
  nodeHome: string
  /** The mesh setting; off closes every link. */
  enabled(): boolean
  /** Capabilities this device offers now, as its descriptor lists them. */
  offered(): string[]
  /** The ways to a member; defaults to `memberRoutesOf`. */
  routesOf?: (member: RosterMember, members: readonly RosterMember[]) => MeshMemberRoute[]
  /** Opens a socket to a member's listener at an address its hints name. */
  openListener?: (url: string) => NodeSocket
  /**
   * Whether this device reaches the member another way it keeps itself (a
   * desktop's pairing with a node). Such a member is told and called over
   * that connection, and never dialed here.
   */
  linked?(member: { key: string; environmentId: string }, home: string): boolean
  log?: { info(message: string): void; warn(message: string): void }
  /** The active link and its last descriptor after an offer exchange. Null withdraws that link. */
  onLink?(connection: MeshMemberConnection, descriptor: ExecutionEnvironmentDescriptor | null): void
  /** How often members without a link are looked at again. */
  intervalMs?: number
  connectTimeoutMs?: number
}

export interface MeshMemberLinks {
  /** The live link to a member's environment. Throws `unavailable` when there is none; it never waits for a dial. */
  link(environmentId: string): MemberLink
  /** Whether the environment belongs to another member of this device's mesh. */
  knows(environmentId: string): boolean
  /** Look at every member now: dial, exchange, close what is no longer wanted. */
  sync(): Promise<void>
  /** Recheck routes and offers without discarding live links or changing grants. */
  refresh(memberKey?: string): Promise<MeshRefreshResult[]>
  stop(): void
}

interface MemberState {
  key: string
  environmentId: string
  connection: MeshMemberConnection | null
  link: MemberLink | null
  dialing: Promise<void> | null
  removal: { hash: string; attempts: number; retryAt: number } | null
  lastRefresh: number
  outcome: MeshRefreshResult['status']
  failures: number
  retryAt: number
  /** What this device last told the member it offers it; a member that passes nothing back is told again only when this changes. */
  announced: string | null
  announcedAt: number
  measured: Map<string, number>
  /** Listener addresses that did not answer, and when each is tried again. */
  probes: Map<string, { failures: number; retryAt: number }>
  /** The exchange running with the member now, and whether something changed while it ran. */
  exchanging: { connection: MeshMemberConnection; again: boolean; done: Promise<void> } | null
  /** Closes in a row by which the member said this device's grant there changed. */
  revokedCloses: number
}


/**
 * This device's own links to the other members of its mesh.
 *
 * It dials a member it holds a capability from and keeps that link: calls
 * for that member, and for providers further along a chain, leave over it.
 * A member it only offers something to is dialed to be told, and the
 * connection is closed again; that member then dials back, since each
 * member calls over a link it opened itself. A held capability is reachable
 * only while this device's own link to the member that passes it is up.
 *
 * A link closed because this device's grant there changed (4003) is dialed
 * again at once, so what was withdrawn is learned and told onward instead of
 * read as a dropped link.
 *
 * Routes are tried fewest relay legs first. A member's listener addresses
 * are tried together and briefly, and one that does not answer is left alone
 * for a while. A link over a relay moves to a listener address once one
 * answers: the new connection takes over before the old one is closed, so
 * nothing held over the link is lost on the way.
 */
export function createMeshMemberLinks(options: MeshMemberLinksOptions): MeshMemberLinks {
  const { nodeHome } = options
  const routesOf = options.routesOf
    ?? ((member: RosterMember, members: readonly RosterMember[]) => memberRoutesOf(nodeHome, member, members, options.openListener))
  const states = new Map<string, MemberState>()
  const descriptors = new WeakMap<MeshMemberConnection, ExecutionEnvironmentDescriptor>()
  const publishLink = (connection: MeshMemberConnection) => {
    const descriptor = descriptors.get(connection)
    if (descriptor && !stopped && !connection.closed) options.onLink?.(connection, descriptor)
  }
  let stopped = false
  let running: Promise<void> | null = null
  let again = false

  const self = () => loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  const roster = () => {
    if (stopped || !options.enabled()) return null
    const status = meshStatus(nodeHome)
    return status.inMesh && status.members ? status : null
  }
  const stateOf = (member: RosterMember): MemberState => {
    let state = states.get(member.key)
    if (!state) {
      state = {
        key: member.key, environmentId: member.environmentId, connection: null, link: null, dialing: null,
        removal: null, lastRefresh: -Infinity, outcome: 'failed', failures: 0, retryAt: 0, announced: null, announcedAt: 0, measured: new Map(), probes: new Map(),
        exchanging: null, revokedCloses: 0,
      }
      states.set(member.key, state)
    }
    state.environmentId = member.environmentId
    return state
  }
  const drop = (state: MemberState) => {
    const connection = state.connection
    state.connection = null
    state.link = null
    if (connection) {
      setMeshMemberOutbound(nodeHome, state.key, false)
      options.onLink?.(connection, null)
    }
    connection?.close()
  }
  const holdsFrom = (key: string) => (meshPeerReport(nodeHome, key)?.held.length ?? 0) > 0
    || (meshPeerReport(nodeHome, key)?.away?.length ?? 0) > 0
    || meshSetAsidePaths(nodeHome).some((path) => path.path[path.path.length - 2] === key)
  const keepLink = (key: string) => {
    if (holdsFrom(key)) return true
    if (!isPersonalMeshHome(nodeHome)) return false
    const members = roster()?.members
    if (!members) return false
    const me = self()
    return members.some((row) => row.key === me && row.controller === true)
      && members.some((row) => row.key === key && row.controller === true)
  }
  const offersTo = (key: string) => JSON.stringify([
    isPersonalMeshHome(nodeHome) ? meshStatus(nodeHome).rosterHash ?? '' : '',
    ownMeshRouteHintsIssuedAt(nodeHome),
    options.offered(),
    grantedToMember(nodeHome, key),
    meshOfferChains(nodeHome, key).map((chain) => chain.map((step) => [step.from, step.to, step.capability, step.scope ?? null])),
  ])

  /**
   * Tell a member what this device offers it and take what it offers back.
   * One exchange runs with a member at a time: whatever changes while it
   * runs is told by one more after it, however many changes there were.
   */
  const exchange = (state: MemberState, connection: MeshMemberConnection): Promise<void> => {
    const running = state.exchanging
    if (running && running.connection === connection) {
      running.again = true
      return running.done
    }
    const run = { connection, again: false, done: Promise.resolve() }
    run.done = (async () => {
      try {
        do {
          run.again = false
          await exchangeOnce(state, connection)
        } while (run.again && !stopped && !connection.closed)
      } finally {
        if (state.exchanging === run) state.exchanging = null
      }
    })()
    state.exchanging = run
    return run.done
  }
  const exchangeOnce = async (state: MemberState, connection: MeshMemberConnection) => {
    const offers = offersTo(state.key)
    await exchangeMeshOffers({
      nodeHome,
      memberKey: state.key,
      offered: options.offered(),
      rpc: (method, payload) => connection.rpc(method, payload),
      descriptor: async () => {
        const descriptor = await connection.rpc<ExecutionEnvironmentDescriptor>('environment.descriptor')
        if (options.onLink) descriptors.set(connection, descriptor)
        return descriptor
      },
    })
    if (state.connection === connection) publishLink(connection)
    state.outcome = keepLink(state.key) ? 'connected' : 'noGrants'
    state.announced = offers
    state.announcedAt = Date.now()
  }

  const failed = (state: MemberState, err: unknown) => {
    const refusal = refusedBy(err)
    state.outcome = refusal ? 'refused' : 'failed'
    // After readmission the listener may still have our previous removal. Give it
    // three chances to catch up, then stay quiet until a roster change or user retry.
    if (refusal === 'removed') {
      const status = meshStatus(nodeHome)
      const hash = status.rosterHash ?? ''
      const attempts = (state.removal?.hash === hash ? state.removal.attempts : 0) + 1
      const epoch = status.members?.find(member => member.key === self())?.epoch ?? 0
      const delay = epoch > 1 && attempts <= 3 ? 60_000 * 2 ** (attempts - 1) : Infinity
      state.removal = { hash, attempts, retryAt: Date.now() + delay }
      if (Number.isFinite(delay)) schedule(delay)
    } else {
      state.removal = null
    }
    state.failures += 1
    state.retryAt = Date.now() + Math.min(RETRY_BASE_MS * 2 ** (state.failures - 1), RETRY_MAX_MS)
    // Nothing this member passed can be reached without a link to it, unless it is reached another way.
    if (!options.linked?.(state, nodeHome)) dropMeshPeerPaths(nodeHome, state.key)
    options.log?.warn(`[mesh-link] ${state.key.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`)
  }

  const missed = (state: MemberState, route: MeshMemberRoute) => {
    state.measured.delete(route.id)
    if (route.relayLegs > 0) return
    const failures = (state.probes.get(route.id)?.failures ?? 0) + 1
    state.probes.set(route.id, { failures, retryAt: Date.now() + Math.min(PROBE_BASE_MS * 2 ** (failures - 1), PROBE_MAX_MS) })
  }
  /** The first of these routes that answers; what each took, or that it did not answer, is kept for the next choice. */
  const open = (state: MemberState, member: RosterMember, routes: readonly MeshMemberRoute[]) => dialMeshMember({
    nodeHome, member, routes,
    ...(options.connectTimeoutMs ? { connectTimeoutMs: options.connectTimeoutMs } : {}),
    tried: (route, connectMs) => {
      if (connectMs === null) return missed(state, route)
      state.measured.set(route.id, connectMs)
      state.probes.delete(route.id)
    },
  })

  /** A connection another took over from: new calls leave over the new one, and this one is closed once those it carries have had their time. */
  const retiring = new Map<MeshMemberConnection, ReturnType<typeof setTimeout>>()
  const retire = (connection: MeshMemberConnection) => {
    const timer = setTimeout(() => { retiring.delete(connection); connection.close() }, RETIRE_MS)
    timer.unref?.()
    retiring.set(connection, timer)
    connection.onClose(() => { clearTimeout(timer); retiring.delete(connection) })
  }

  /** Make a connection the link to its member. One it replaces stays open for the calls already on it, so the link is never down in between. */
  const adopt = (state: MemberState, member: RosterMember, connection: MeshMemberConnection, route: MeshMemberRoute) => {
    const replaced = state.connection
    state.connection = connection
    setMeshMemberOutbound(nodeHome, state.key, true)
    state.link = {
      environmentId: member.environmentId,
      relayLegs: connection.relayLegs,
      client: {
        rpc: (...call) => connection.rpc(...call),
        subscribeDetail: () => Promise.reject(unavailable('Streams are not served over a link this device dialed')),
        unsubscribeDetail: async () => {},
      },
      follow: () => Promise.reject(unavailable('Streams are not served over a link this device dialed')),
    }
    if (replaced) options.onLink?.(replaced, null)
    publishLink(connection)
    const lost = () => { if (state.connection === connection) drop(state) }
    const adoptedAt = Date.now()
    connection.onOffersChanged(() => {
      if (state.connection !== connection) return
      void exchange(state, connection).then(() => { if (!keepLink(state.key)) lost() }).catch(lost)
    })
    connection.onClose((code) => {
      if (state.connection !== connection) return
      state.connection = null
      state.link = null
      setMeshMemberOutbound(nodeHome, state.key, false)
      options.onLink?.(connection, null)
      if (stopped) return
      // A link that stayed up ends a run of closes. One that was taken and closed again does not: a dial that is
      // answered clears nothing, so a member that keeps closing its link is dialed later each time.
      const settled = Date.now() - adoptedAt >= LINK_SETTLED_MS
      if (settled) state.failures = 0
      if (code !== 4003 || settled) state.revokedCloses = 0
      if (code === 4003 && (state.revokedCloses += 1) === 1 && state.failures === 0) {
        // The grant this device held there changed: ask again now, so a withdrawal is told onward as one.
        state.retryAt = 0
        void sync()
        return
      }
      failed(state, unavailable(`link closed (${code})`))
      schedule(state.retryAt - Date.now())
    })
    if (replaced) retire(replaced)
    options.log?.info(`[mesh-link] ${state.key.slice(0, 8)}: linked over ${route.id} (${connection.connectMs} ms)`)
  }

  /**
   * Open a link to a member over the first route that answers and exchanges.
   * With a link already up (`routes` are then the better ones), failing
   * leaves that link as it is.
   */
  const dial = (state: MemberState, member: RosterMember, routes: readonly MeshMemberRoute[]): Promise<void> => state.dialing ??= (async () => {
    const upgrading = state.connection !== null
    try {
      let left = [...routes]
      for (;;) {
        let found: Awaited<ReturnType<typeof dialMeshMember>>
        try {
          found = await open(state, member, left)
        } catch (err) {
          if (!upgrading) failed(state, err)
          return
        }
        const { connection, route } = found
        if (stopped) return connection.close()
        try {
          await exchange(state, connection)
        } catch (err) {
          connection.close()
          missed(state, route)
          left = left.filter((item) => item !== route)
          if (left.length > 0) continue
          if (!upgrading) failed(state, err)
          return
        }
        if (stopped || connection.closed) return connection.close()
        state.retryAt = 0
        state.removal = null
        if (!keepLink(state.key)) {
          state.failures = 0
          drop(state)
          publishLink(connection)
          options.onLink?.(connection, null)
          connection.close()
          return
        }
        adopt(state, member, connection, route)
        return
      }
    } finally {
      state.dialing = null
    }
  })()

  let pendingRefresh = new Set<string>()
  const pass = async () => {
    const requested = pendingRefresh
    pendingRefresh = new Set()
    const status = roster()
    if (!status) {
      for (const state of states.values()) drop(state)
      states.clear()
      return
    }
    const me = self()
    const members = new Map(status.members!.filter((member) => member.key !== me).map((member) => [member.key, member]))
    for (const [key, state] of [...states]) {
      if (members.has(key)) continue
      drop(state)
      states.delete(key)
    }
    const now = Date.now()
    await Promise.all([...members.values()].map(async (member) => {
      if (member.kind === 'phone') return
      const manual = requested.has(member.key)
      if (requested.size && !manual) return
      const state = stateOf(member)
      if (options.linked?.(member, nodeHome)) {
        state.outcome = 'managed'
        // Reached another way: a link dialed before that is closed, and what is held over the other way stays.
        if (state.connection) drop(state)
        return
      }
      const every = orderMemberRoutes(routesOf(member, status.members!), state.measured)
      // A listener address that did not answer is left alone until its turn comes again.
      const due = manual ? every : every.filter((route) => route.relayLegs > 0 || now >= (state.probes.get(route.id)?.retryAt ?? 0))
      if (state.connection && !state.connection.closed) {
        if (!keepLink(state.key)) {
          drop(state)
          return
        }
        if (manual || meshSetAsidePaths(nodeHome).some((path) => path.path[path.path.length - 2] === state.key)) {
          const connection = state.connection
          await exchange(state, connection).catch(() => {
            state.outcome = 'failed'
            if (state.connection === connection) drop(state)
          })
          if (!state.connection || state.connection.closed) return
          if (!keepLink(state.key)) {
            drop(state)
            return
          }
        }
        const legs = state.connection.relayLegs
        const better = due.filter((route) => route.relayLegs < legs)
        if (better.length > 0) await dial(state, member, better)
        return
      }
      const routes = due.length > 0 ? due : every
      if (routes.length === 0) {
        state.outcome = 'noRoute'
        return
      }
      if (!manual && state.removal?.hash === (status.rosterHash ?? '') && now < state.removal.retryAt) return
      if (!manual && now < state.retryAt) return schedule(state.retryAt - now)
      const wanted = manual || state.removal !== null || keepLink(member.key)
        || state.announced !== offersTo(member.key)
        || now - state.announcedAt >= REANNOUNCE_MS
      if (wanted) await dial(state, member, routes)
    }))
    // An exchange above may have supplied the first route to another requested
    // member. Resolve it before reporting "no route", without redialing failures.
    if (requested.size && !stopped) {
      const current = roster()?.members ?? []
      await Promise.all(current.map(async member => {
        const state = states.get(member.key)
        if (!requested.has(member.key) || state?.outcome !== 'noRoute' || options.linked?.(member, nodeHome)) return
        const routes = orderMemberRoutes(routesOf(member, current), state.measured)
        if (routes.length) await dial(state, member, routes)
      }))
    }
  }

  const sync = (): Promise<void> => {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      try {
        do {
          again = false
          await pass()
        } while (again && !stopped)
      } catch (err) {
        options.log?.warn(`[mesh-link] ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        running = null
      }
    })()
    return running
  }

  let soon: ReturnType<typeof setTimeout> | null = null
  let soonAt = 0
  /** Look at the members again after a wait; of several waits asked for, the shortest is kept. */
  const schedule = (delayMs: number) => {
    if (stopped) return
    const at = Date.now() + Math.max(delayMs, 0)
    if (soon && soonAt <= at) return
    if (soon) clearTimeout(soon)
    soonAt = at
    soon = setTimeout(() => { soon = null; void sync() }, Math.max(delayMs, 0))
    soon.unref?.()
  }
  const stopWatch = watchMeshOffers(nodeHome, (except) => {
    for (const state of states.values()) {
      if (!state.connection || state.connection.closed || state.key === except) continue
      const connection = state.connection
      void exchange(state, connection)
        .then(() => { if (state.connection === connection && !keepLink(state.key)) drop(state) })
        .catch(() => drop(state))
    }
    schedule(50)
  })
  const timer = setInterval(() => { void sync() }, options.intervalMs ?? 30_000)
  timer.unref?.()
  schedule(0)

  return {
    link(environmentId) {
      for (const state of states.values()) {
        if (state.environmentId !== environmentId) continue
        if (state.link && state.connection && !state.connection.closed) return state.link
        schedule(0)
        break
      }
      throw unavailable('This device is not connected to that member')
    },
    knows(environmentId) {
      const status = roster()
      if (!status) return false
      const me = self()
      return status.members!.some((member) => member.environmentId === environmentId && member.key !== me)
    },
    sync,
    async refresh(memberKey) {
      const members = roster()?.members
      if (!members) return []
      const me = self()
      const targets = members.filter(member =>
        member.kind !== 'phone' && member.key !== me && (memberKey === undefined || memberKey === member.key))
      const now = Date.now()
      for (const member of targets) {
        const state = stateOf(member)
        if (now - state.lastRefresh < 2_000) continue
        state.lastRefresh = now
        pendingRefresh.add(member.key)
      }
      if (pendingRefresh.size) await sync()
      else if (running) await running
      return targets.map(({ key, name }) => ({ key, name, status: states.get(key)?.outcome ?? 'failed' }))
    },
    stop() {
      stopped = true
      stopWatch()
      clearInterval(timer)
      if (soon) clearTimeout(soon)
      for (const [connection, timer] of [...retiring]) {
        clearTimeout(timer)
        connection.close()
      }
      for (const state of states.values()) drop(state)
      states.clear()
    },
  }
}
