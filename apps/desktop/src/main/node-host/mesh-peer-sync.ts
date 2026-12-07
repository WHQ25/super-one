import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { meshStatus } from '@superone/runtime/mesh'
import { meshOfferChains } from '@superone/runtime/mesh/delegations'
import { watchMeshOffers } from '@superone/runtime/mesh/grant-watch'
import { dropMeshPeerPaths, grantedToMember, recordMeshPeerReport, signMeshBind } from '@superone/runtime/mesh/peer-links'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { meshActiveDomain } from './mesh-domain-ref'

/** A paired connection to an environment that may be a member of this desktop's mesh. */
export interface MeshPeerLink {
  /** Roster key of the environment, from its descriptor. */
  nodeKey: string
  /** This desktop's client session on that environment. */
  clientSessionId: string
  rpc(method: string, payload?: unknown): Promise<unknown>
  refreshDescriptor(): Promise<ExecutionEnvironmentDescriptor>
}

/**
 * Bind this desktop to its member key on a paired environment of the same
 * mesh, and exchange with it what each side offers the other: capabilities,
 * grants, and the signed chains of what each passes to the other, its own
 * and those it holds from further members. A connection to an environment
 * outside the mesh, or one that does not serve `mesh.bind`, is left alone.
 * Returns whether the environment is a bound mesh peer.
 */
export async function syncMeshPeer(link: MeshPeerLink): Promise<boolean> {
  const domain = meshActiveDomain()
  if (!domain?.offered) return false
  const hostKey = link.nodeKey.toLowerCase()
  if (!meshStatus(domain.nodeHome).members?.some((member) => member.key === hostKey)) return false
  const identity = loadOrCreateIdentity(domain.nodeHome)
  const proof = signMeshBind(identity.privateKeyPem, {
    member: identity.publicKeyFingerprint,
    host: hostKey,
    client: link.clientSessionId,
  })
  await link.rpc('mesh.bind', { proof })
  const reply = await link.rpc('mesh.offers', {
    offered: domain.offered(),
    granted: grantedToMember(domain.nodeHome, hostKey),
    chains: meshOfferChains(domain.nodeHome, hostKey),
  }) as { host?: { chains?: unknown } } | null
  // Read after binding: the descriptor's own row then names what it grants this member.
  const descriptor = await link.refreshDescriptor()
  const row = descriptor.members?.find((member) => member.key.toLowerCase() === hostKey)
  recordMeshPeerReport(domain.nodeHome, hostKey, {
    offered: row?.offered ?? [],
    granted: row?.callerGrants ?? [],
    chains: reply?.host?.chains ?? [],
  })
  return true
}

/** The connection to a member closed: what it passed to this desktop cannot be reached until it connects again. */
export function meshPeerDisconnected(nodeKey: string): void {
  const domain = meshActiveDomain()
  if (domain) dropMeshPeerPaths(domain.nodeHome, nodeKey)
}

let stopLocalWatch: (() => void) | null = null
let pendingResync: { timer: ReturnType<typeof setTimeout>; except: string | undefined } | null = null

/**
 * Exchange again with connected members when what this desktop offers
 * changes: a grant, a local limit, or a capability it holds from a member
 * that it passes on to others. Changes within a moment become one exchange.
 * `resync` is given the member to leave out, when one member's own report
 * was the only cause.
 */
export function watchLocalMeshOffers(resync: (exceptNodeKey?: string) => void): void {
  const domain = meshActiveDomain()
  if (stopLocalWatch || !domain) return
  stopLocalWatch = watchMeshOffers(domain.nodeHome, (except) => {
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
}

/** Test seam: forget the local watch. */
export function resetMeshPeerSyncForTests(): void {
  stopLocalWatch?.()
  stopLocalWatch = null
  if (pendingResync) clearTimeout(pendingResync.timer)
  pendingResync = null
}
