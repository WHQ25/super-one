import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { findMeshMembers, meshStatus } from '@superone/runtime/mesh/store'
import { watchDeviceMeshOffers } from '@superone/runtime/mesh/grant-watch'
import { exchangeMeshOffers } from '@superone/runtime/mesh/member-links'
import { onlineMeshHomes } from '@superone/runtime/mesh/homes'
import { dropMeshPeerPaths, signMeshBind } from '@superone/runtime/mesh/peer-links'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import log from '../logger'
import { meshActiveDomain } from './mesh-domain-ref'

/** A paired connection to an environment that may be a member of this desktop's mesh. */
export interface MeshPeerLink {
  /** Roster key of the environment, from its descriptor. */
  nodeKey: string
  /** This desktop's client session on that environment. */
  clientSessionId: string
  /** `meshId`: the mesh the call is made in, once this desktop is bound in it. */
  rpc(method: string, payload?: unknown, environmentId?: string, meshId?: string): Promise<unknown>
  refreshDescriptor(meshId?: string): Promise<ExecutionEnvironmentDescriptor>
}

/**
 * Bind this desktop to its member key on a paired environment of the same
 * mesh, and exchange with it what each side offers the other: capabilities,
 * grants, and the signed chains of what each passes to the other, its own
 * and those it holds from further members. A connection to an environment
 * outside the mesh, or one that does not serve `mesh.bind`, is left alone.
 * An environment in several of this desktop's meshes is told in each, one
 * after another. Returns whether the environment is a bound mesh peer.
 */
export function syncMeshPeer(link: MeshPeerLink): Promise<boolean> {
  const key = link.nodeKey.toLowerCase()
  // One round at a time, so what an earlier one read never replaces a later one's.
  const round = (rounds.get(key) ?? Promise.resolve()).catch(() => {}).then(() => syncMeshes(link))
  const settled = round.then(() => {}, () => {})
  rounds.set(key, settled)
  void settled.then(() => { if (rounds.get(key) === settled) rounds.delete(key) })
  return round
}

const rounds = new Map<string, Promise<void>>()

async function syncMeshes(link: MeshPeerLink): Promise<boolean> {
  const domain = meshActiveDomain()
  if (!domain) return false
  const hostKey = link.nodeKey.toLowerCase()
  const homes = findMeshMembers(domain.nodeHome, (member) => member.key === hostKey).map(({ home }) => home)
  // One mesh the node has left, or cannot be bound in, keeps none of the others from it.
  const failures: unknown[] = []
  for (const home of homes) {
    await syncInMesh(link, home, hostKey).catch((err: unknown) => {
      failures.push(err)
      log.warn('[mesh] sync with %s in one mesh failed: %s', hostKey.slice(0, 8), err instanceof Error ? err.message : String(err))
    })
  }
  if (failures.length > 0 && failures.length === homes.length) throw failures[0]
  return homes.length > 0 && !!domain.offered
}

async function syncInMesh(link: MeshPeerLink, home: string, hostKey: string): Promise<void> {
  const domain = meshActiveDomain()
  if (!domain?.offered) return
  const identity = loadOrCreateIdentity(domain.nodeHome)
  const { meshId } = meshStatus(home)
  const proof = signMeshBind(identity.privateKeyPem, {
    member: identity.publicKeyFingerprint,
    host: hostKey,
    client: link.clientSessionId,
    meshId,
  })
  await link.rpc('mesh.bind', { proof })
  await exchangeMeshOffers({
    nodeHome: home,
    memberKey: hostKey,
    offered: domain.offered(),
    rpc: (method, payload) => link.rpc(method, payload, undefined, meshId),
    // Read after binding: the descriptor's own row then names what it grants this member.
    descriptor: () => link.refreshDescriptor(meshId),
  })
}

/** The connection to a member closed: what it passed to this desktop cannot be reached until it connects again. */
export function meshPeerDisconnected(nodeKey: string): void {
  const domain = meshActiveDomain()
  if (domain) for (const home of onlineMeshHomes(domain.nodeHome)) dropMeshPeerPaths(home, nodeKey)
}

let localWatch: { nodeHome: string; stop: () => void } | null = null
let pendingResync: { timer: ReturnType<typeof setTimeout>; except: string | undefined } | null = null

/**
 * Exchange again with connected members when what this desktop offers
 * changes: a grant, a local limit, a capability it holds from a member
 * that it passes on to others, or device tooling its probes found. Changes within a moment become one exchange.
 * `resync` is given the member to leave out, when one member's own report
 * was the only cause.
 */
export function watchLocalMeshOffers(resync: (exceptNodeKey?: string) => void): void {
  const domain = meshActiveDomain()
  if (!domain) return
  if (localWatch?.nodeHome === domain.nodeHome) return
  localWatch?.stop()
  const stop = watchDeviceMeshOffers(domain.nodeHome, (except) => {
    if (pendingResync) {
      if (pendingResync.except !== except) pendingResync.except = undefined
      return
    }
    const timer = setTimeout(() => {
      const left = pendingResync?.except
      pendingResync = null
      resync(left)
    }, 50)
    timer.unref?.()
    pendingResync = { timer, except }
  })
  localWatch = { nodeHome: domain.nodeHome, stop }
}

/** Test seam: forget the local watch. */
export function resetMeshPeerSyncForTests(): void {
  localWatch?.stop()
  localWatch = null
  if (pendingResync) clearTimeout(pendingResync.timer)
  pendingResync = null
}
