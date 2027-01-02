import type { MeshMemberConnection } from '@superone/runtime/mesh/member-client'
import { meshPeerReport } from '@superone/runtime/mesh/peer-links'
import { meshStatus } from '@superone/runtime/mesh/store'
import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { matchesMember, meshDescriptor } from './mesh-environment-client'

export interface MeshAgentRoute {
  connection: MeshMemberConnection
  descriptor: ExecutionEnvironmentDescriptor
  label: string
  /** Name of the member that passes it on; absent over a direct link. */
  sharedBy?: string
  kind: 'desktop' | 'node'
  /** The member in between carries this desktop's own connection to the provider; without it, it sends each call on. */
  tunnel?: { nodeHome: string; member: { key: string; publicKey: string; environmentId: string } }
  /** `access` reaches this device by the same link, so the provider's settings can be read and changed. */
  manageable: boolean
}

const DESCRIPTOR_RETRY_MS = 1_000

/** The member still passes the environment on but got no answer from it, as while its own link is redialing. */
function isOutOfReach(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  return code === 'unavailable' || code === 'deadline_exceeded'
}

type Member = { key: string; environmentId: string }
/**
 * Why an environment has no route. `away`: no link reaches it now, and as far as this desktop knows it is still
 * passed on. `stopped`: the links ended, which says nothing about it. Without a reason it was withdrawn.
 */
export type MeshRouteGap = 'away' | 'stopped'
type Publish = (key: string, route: MeshAgentRoute | null, gap?: MeshRouteGap) => void

export interface MeshAgentRoutes {
  /** A link and its last descriptor; null withdraws the link. */
  link(connection: MeshMemberConnection, descriptor: ExecutionEnvironmentDescriptor | null): void
  /** Withdraw environments kept while away whose members left the mesh or are reached another way now. */
  recheck(): void
  /** The links ended: with the mesh, its setting, or this desktop. */
  stop(): void
}

/**
 * One live execution environment per provider, even when several desktops share it.
 * `restored` names those kept from an earlier run, by key, and the member each was reached through.
 */
export function meshAgentRoutes(nodeHome: string, skip: (member: Member) => boolean, publish: Publish, restored?: ReadonlyMap<string, string>): MeshAgentRoutes {
  const links = new Map<MeshMemberConnection, Map<string, MeshAgentRoute>>()
  const selected = new Map<string, MeshAgentRoute>()
  /** What each open link's member says it passes on, reachable from it or not. */
  const passedOn = new Map<MeshMemberConnection, Set<string>>()
  /** The member each environment was last reached through; the environment's own key for a direct link. */
  const carriers = new Map<string, string>(restored)
  /** Those last reached over a connection of their own, which redials by itself. */
  const redialing = new Set<string>()

  function stillPassedOn(key: string): boolean {
    const carrier = carriers.get(key)
    const members = meshStatus(nodeHome).members
    const target = members?.find(row => row.key === key)
    const via = members?.find(row => row.key === carrier)
    if (!target || !via || skip(target) || skip(via)) return false
    for (const [connection, origins] of passedOn) {
      if (connection.memberKey === carrier && !connection.closed) return origins.has(key)
    }
    return true
  }

  function reconcile(key: string) {
    let best: MeshAgentRoute | undefined
    for (const [connection, routes] of links) {
      const route = routes.get(key)
      if (!route || connection.closed || skip({ key, environmentId: route.descriptor.environmentId })) continue
      if (!best || (route.tunnel && !best.tunnel)) best = route
      if (connection.memberKey === key) {
        best = route
        break
      }
    }
    if (best) {
      if (selected.get(key) === best) return
      selected.set(key, best)
      carriers.set(key, best.connection.memberKey)
      if (best.tunnel) redialing.add(key)
      else redialing.delete(key)
      publish(key, best)
      return
    }
    const had = selected.delete(key)
    if (!had && !carriers.has(key)) return
    const away = stillPassedOn(key)
    if (!away) {
      carriers.delete(key)
      redialing.delete(key)
    }
    publish(key, null, away ? 'away' : undefined)
  }

  const recheck = () => { for (const key of [...carriers.keys()]) reconcile(key) }

  function link(connection: MeshMemberConnection, descriptor: ExecutionEnvironmentDescriptor | null): void {
    const previous = links.get(connection)
    const key = connection.memberKey
    const report = descriptor && matchesMember(connection, descriptor) ? meshPeerReport(nodeHome, key) : null
    const members = report ? meshStatus(nodeHome).members : undefined
    const peer = members?.find(row => row.key === key && row.environmentId === connection.environmentId)
    if (!report || !descriptor || !peer ||
      (peer.kind !== 'desktop' && peer.kind !== 'node') || skip(peer)) {
      links.delete(connection)
      passedOn.delete(connection)
      previous?.forEach((_, origin) => reconcile(origin))
      recheck()
      return
    }

    // Only verified chains ending at this device count. The router supports streams
    // and control through one intermediary. The intermediary need not share its own Agent.
    const routes = new Map<string, MeshAgentRoute>()
    links.set(connection, routes)
    const agents = report.held.filter(path => path.capability === 'agent' || path.capability === '*')
    if (report.granted.includes('agent') && report.offered.includes('agent') &&
      agents.some(path => path.origin === key && path.chain.length === 1)) {
      routes.set(key, { connection, descriptor: meshDescriptor(descriptor), label: peer.name, kind: peer.kind, manageable: report.granted.includes('access') })
      reconcile(key)
    }
    // `*` never carries `access`; a chain passes it on only by name.
    const managed = new Set(report.held.filter(path => path.capability === 'access' && path.chain.length === 2).map(path => path.origin))
    const shared = new Set(agents.filter(path => path.chain.length === 2).map(path => path.origin))
    passedOn.set(connection, new Set([...routes.keys(), ...shared, ...report.away ?? []]))
    for (const target of members ?? []) {
      if (!shared.has(target.key) || (target.kind !== 'desktop' && target.kind !== 'node') || skip(target)) continue
      const prior = previous?.get(target.key)
      if (prior) routes.set(target.key, prior)
      const kind = target.kind
      const ask = (): void => void connection.rpc<ExecutionEnvironmentDescriptor>('environment.descriptor', {}, target.environmentId)
        .then(result => {
          if (links.get(connection) !== routes) return
          if (result?.environmentId !== target.environmentId || result.nodePublicKeyFingerprint !== target.key || skip(target)) {
            routes.delete(target.key)
          } else routes.set(target.key, {
            connection, descriptor: meshDescriptor(result, true), label: target.name, sharedBy: peer.name, kind,
            ...(report.carried?.includes(target.key) ? { tunnel: { nodeHome, member: { key: target.key, publicKey: target.publicKey, environmentId: target.environmentId } } } : {}),
            manageable: managed.has(target.key),
          })
          reconcile(target.key)
        }, (err: unknown) => {
          if (links.get(connection) !== routes) return
          routes.delete(target.key)
          reconcile(target.key)
          // A connection of its own redials. This report was made while the member carried none, so an answer now would replace it.
          if (!isOutOfReach(err) || redialing.has(target.key)) return
          // The member may be back in touch with it without having anything new to report.
          setTimeout(() => { if (links.get(connection) === routes && !connection.closed) ask() }, DESCRIPTOR_RETRY_MS).unref?.()
        })
      ask()
    }
    previous?.forEach((_, origin) => reconcile(origin))
    recheck()
  }

  recheck()
  return {
    link,
    recheck,
    stop() {
      links.clear()
      passedOn.clear()
      for (const key of new Set([...selected.keys(), ...carriers.keys()])) publish(key, null, 'stopped')
      selected.clear()
      carriers.clear()
      redialing.clear()
    },
  }
}
