import type { MeshMemberConnection } from '@superone/runtime/mesh/member-client'
import { meshPeerReport } from '@superone/runtime/mesh/peer-links'
import { meshStatus } from '@superone/runtime/mesh/store'
import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { matchesMember, meshDescriptor } from './mesh-environment-client'

export interface MeshAgentRoute {
  connection: MeshMemberConnection
  descriptor: ExecutionEnvironmentDescriptor
  label: string
  kind: 'desktop' | 'node'
}

type Member = { key: string; environmentId: string }
type Publish = (key: string, route: MeshAgentRoute | null) => void

/** One live execution environment per provider, even when several desktops share it. */
export function meshAgentRoutes(nodeHome: string, skip: (member: Member) => boolean, publish: Publish) {
  const links = new Map<MeshMemberConnection, Map<string, MeshAgentRoute>>()
  const selected = new Map<string, MeshAgentRoute>()

  function reconcile(key: string) {
    let best: MeshAgentRoute | undefined
    for (const [connection, routes] of links) {
      const route = routes.get(key)
      if (!route || connection.closed || skip({ key, environmentId: route.descriptor.environmentId })) continue
      best ??= route
      if (connection.memberKey === key) {
        best = route
        break
      }
    }
    if (selected.get(key) === best) return
    if (best) selected.set(key, best)
    else selected.delete(key)
    publish(key, best ?? null)
  }

  return (connection: MeshMemberConnection, descriptor: ExecutionEnvironmentDescriptor | null) => {
    const previous = links.get(connection)
    const key = connection.memberKey
    const report = descriptor && matchesMember(connection, descriptor) ? meshPeerReport(nodeHome, key) : null
    const members = report ? meshStatus(nodeHome).members : undefined
    const peer = members?.find(row => row.key === key && row.environmentId === connection.environmentId)
    if (!report || !descriptor || !peer ||
      (peer.kind !== 'desktop' && peer.kind !== 'node') || skip(peer)) {
      links.delete(connection)
      previous?.forEach((_, origin) => reconcile(origin))
      return
    }

    // Only verified chains ending at this device count. The router supports streams
    // and control through one intermediary. The intermediary need not share its own Agent.
    const routes = new Map<string, MeshAgentRoute>()
    links.set(connection, routes)
    const agents = report.held.filter(path => path.capability === 'agent' || path.capability === '*')
    if (report.granted.includes('agent') && report.offered.includes('agent') &&
      agents.some(path => path.origin === key && path.chain.length === 1)) {
      routes.set(key, { connection, descriptor: meshDescriptor(descriptor), label: peer.name, kind: peer.kind })
      reconcile(key)
    }
    const shared = new Set(agents.filter(path => path.chain.length === 2).map(path => path.origin))
    for (const target of members ?? []) {
      if (!shared.has(target.key) || (target.kind !== 'desktop' && target.kind !== 'node') || skip(target)) continue
      const prior = previous?.get(target.key)
      if (prior) routes.set(target.key, prior)
      const kind = target.kind
      void connection.rpc<ExecutionEnvironmentDescriptor>('environment.descriptor', {}, target.environmentId)
        .then(result => {
          if (links.get(connection) !== routes) return
          if (result?.environmentId !== target.environmentId || result.nodePublicKeyFingerprint !== target.key || skip(target)) {
            routes.delete(target.key)
          } else routes.set(target.key, {
            connection, descriptor: meshDescriptor(result, true), label: `${target.name} ← ${peer.name}`, kind,
          })
          reconcile(target.key)
        }, () => {
          if (links.get(connection) !== routes) return
          routes.delete(target.key)
          reconcile(target.key)
        })
    }
    previous?.forEach((_, origin) => reconcile(origin))
  }
}
