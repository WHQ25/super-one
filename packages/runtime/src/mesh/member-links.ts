import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { loadOrCreateIdentity } from '../server/identity'
import type { NodeSocket } from '../server/node-socket'
import { createRelayNodeDialer } from '../server/relay-node-link'
import { meshOfferChains } from './delegations'
import { watchMeshOffers } from './grant-watch'
import { connectMeshMember, type MeshMemberConnection, type MeshMemberRefusal } from './member-client'
import type { MemberLink } from './member-router'
import { dropMeshPeerPaths, grantedToMember, meshPeerReport, meshSetAsidePaths, recordMeshPeerReport, type MeshPeerReport } from './peer-links'
import { meshStatus } from './store'

/**
 * Tell a member what this device offers it and take what it offers back, over
 * a connection this device holds to it: capabilities, grants, and the signed
 * chains each passes to the other. What verifies is recorded as held from
 * that member.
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
  const reply = await input.rpc('mesh.offers', {
    offered: input.offered,
    granted: grantedToMember(input.nodeHome, key),
    chains: meshOfferChains(input.nodeHome, key),
  }) as { host?: { chains?: unknown } } | null
  const row = (await input.descriptor()).members?.find((member) => member.key.toLowerCase() === key)
  return recordMeshPeerReport(input.nodeHome, key, {
    offered: row?.offered ?? [],
    granted: row?.callerGrants ?? [],
    chains: reply?.host?.chains ?? [],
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
    let url: URL
    try { url = new URL(route.url) } catch { return [] }
    if (!/^(wss?|https?):$/.test(url.protocol) || seen.has(route.url)) return []
    seen.add(route.url)
    return [{ id: `relay:${route.url}`, relayLegs: 1, open: () => dialRelay({ relayUrl: route.url, roomId: member.key }) }]
  })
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

export interface MeshMemberLinksOptions {
  nodeHome: string
  /** The mesh setting; off closes every link. */
  enabled(): boolean
  /** Capabilities this device offers now, as its descriptor lists them. */
  offered(): string[]
  /** The ways to a member; defaults to the relay rooms its roster entry names. */
  routesOf?: (member: RosterMember) => MeshMemberRoute[]
  log?: { info(message: string): void; warn(message: string): void }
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
  stop(): void
}

interface MemberState {
  key: string
  environmentId: string
  connection: MeshMemberConnection | null
  link: MemberLink | null
  dialing: Promise<void> | null
  /** Roster hash at which the member's listener answered that this device was removed; nothing is tried until it changes. */
  refusedAt: string | null
  failures: number
  retryAt: number
  /** What this device last told the member it offers it; a member that passes nothing back is told again only when this changes. */
  announced: string | null
  announcedAt: number
  measured: Map<string, number>
}

const RETRY_BASE_MS = 1_000
const RETRY_MAX_MS = 60_000
const REANNOUNCE_MS = 10 * 60_000
const unavailable = (message: string) => Object.assign(new Error(message), { code: 'unavailable' })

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
 */
export function createMeshMemberLinks(options: MeshMemberLinksOptions): MeshMemberLinks {
  const { nodeHome } = options
  const routesOf = options.routesOf ?? ((member: RosterMember) => relayRoutesOf(member))
  const states = new Map<string, MemberState>()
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
        refusedAt: null, failures: 0, retryAt: 0, announced: null, announcedAt: 0, measured: new Map(),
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
    connection?.close()
  }
  const holdsFrom = (key: string) => (meshPeerReport(nodeHome, key)?.held.length ?? 0) > 0
    || meshSetAsidePaths(nodeHome).some((path) => path.path[path.path.length - 2] === key)
  // What this device offers a member, without the signatures: a step with no stored row is signed anew each time it is read.
  const offersTo = (key: string) => JSON.stringify([
    options.offered(),
    grantedToMember(nodeHome, key),
    meshOfferChains(nodeHome, key).map((chain) => chain.map((step) => [step.from, step.to, step.capability, step.scope ?? null])),
  ])

  const exchange = async (state: MemberState, connection: MeshMemberConnection) => {
    const offers = offersTo(state.key)
    await exchangeMeshOffers({
      nodeHome,
      memberKey: state.key,
      offered: options.offered(),
      rpc: (method, payload) => connection.rpc(method, payload),
      descriptor: () => connection.rpc<Pick<ExecutionEnvironmentDescriptor, 'members'>>('environment.descriptor'),
    })
    state.announced = offers
    state.announcedAt = Date.now()
  }

  const failed = (state: MemberState, err: unknown) => {
    // Only a removal is final for this roster. A listener that does not know this device yet was just
    // handed its roster, and a suspension lifts without a roster record: those are tried again.
    const refused = (err as { refused?: MeshMemberRefusal } | null)?.refused
    if (refused === 'removed') state.refusedAt = meshStatus(nodeHome).rosterHash ?? ''
    state.failures += 1
    state.retryAt = Date.now() + Math.min(RETRY_BASE_MS * 2 ** (state.failures - 1), RETRY_MAX_MS)
    // Nothing this member passed can be reached without a link to it.
    dropMeshPeerPaths(nodeHome, state.key)
    options.log?.warn(`[mesh-link] ${state.key.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`)
  }

  const dial = (state: MemberState, member: RosterMember): Promise<void> => state.dialing ??= (async () => {
    try {
      let last: unknown = unavailable('the member names no way to reach it')
      for (const route of orderMemberRoutes(routesOf(member), state.measured)) {
        let connection: MeshMemberConnection
        try {
          connection = await connectMeshMember({
            nodeHome, member, open: route.open, relayLegs: route.relayLegs,
            ...(options.connectTimeoutMs ? { connectTimeoutMs: options.connectTimeoutMs } : {}),
          })
        } catch (err) {
          last = err
          state.measured.delete(route.id)
          // A member that does not take this device says so on every route.
          if ((err as { refused?: unknown } | null)?.refused) break
          continue
        }
        state.measured.set(route.id, connection.connectMs)
        if (stopped) return connection.close()
        try {
          await exchange(state, connection)
        } catch (err) {
          connection.close()
          last = err
          continue
        }
        state.failures = 0
        state.retryAt = 0
        state.refusedAt = null
        if (!holdsFrom(state.key)) {
          // Told; nothing is held from it, so there is nothing to call over this connection.
          connection.close()
          return
        }
        state.connection = connection
        state.link = {
          environmentId: member.environmentId,
          relayLegs: connection.relayLegs,
          client: {
            rpc: (method, payload, environmentId, commandKey, reported) => connection.rpc(method, payload, environmentId, commandKey, reported),
            subscribeDetail: () => Promise.reject(unavailable('Streams are not served over a link this device dialed')),
            unsubscribeDetail: async () => {},
          },
          follow: () => Promise.reject(unavailable('Streams are not served over a link this device dialed')),
        }
        connection.onOffersChanged(() => {
          void exchange(state, connection).then(() => { if (!holdsFrom(state.key)) drop(state) }).catch(() => drop(state))
        })
        connection.onClose((code) => {
          if (state.connection !== connection) return
          state.connection = null
          state.link = null
          if (stopped) return
          if (code === 4003) {
            // The grant this device held there changed: ask again now, so a withdrawal is told onward as one.
            state.retryAt = 0
            void sync()
            return
          }
          failed(state, unavailable(`link closed (${code})`))
          schedule(state.retryAt - Date.now())
        })
        options.log?.info(`[mesh-link] ${state.key.slice(0, 8)}: linked over ${route.id} (${connection.connectMs} ms)`)
        return
      }
      failed(state, last)
    } finally {
      state.dialing = null
    }
  })()

  const pass = async () => {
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
      if (member.kind === 'phone' || routesOf(member).length === 0) return
      const state = stateOf(member)
      if (state.connection && !state.connection.closed) return
      if (state.refusedAt !== null && state.refusedAt === (status.rosterHash ?? '')) return
      if (now < state.retryAt) return
      const wanted = holdsFrom(member.key)
        || state.announced !== offersTo(member.key)
        || now - state.announcedAt >= REANNOUNCE_MS
      if (wanted) await dial(state, member)
    }))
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
  const schedule = (delayMs: number) => {
    if (stopped || soon) return
    soon = setTimeout(() => { soon = null; void sync() }, Math.max(delayMs, 0))
    soon.unref?.()
  }
  // What this device offers changed (a grant, a limit, a capability it holds and passes on), or a member told it something new.
  const stopWatch = watchMeshOffers(nodeHome, (except) => {
    for (const state of states.values()) {
      if (!state.connection || state.connection.closed || state.key === except) continue
      const connection = state.connection
      void exchange(state, connection).catch(() => drop(state))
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
    stop() {
      stopped = true
      stopWatch()
      clearInterval(timer)
      if (soon) clearTimeout(soon)
      for (const state of states.values()) drop(state)
      states.clear()
    },
  }
}
