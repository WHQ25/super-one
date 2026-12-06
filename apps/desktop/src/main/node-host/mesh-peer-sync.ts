import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { meshStatus } from '@superone/runtime/mesh'
import { grantedToMember, recordMeshPeerReport, signMeshBind } from '@superone/runtime/mesh/peer-links'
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
 * mesh, record what that environment offers and grants this desktop, and
 * report what this desktop offers and grants it. A connection to an
 * environment outside the mesh, or one that does not serve `mesh.bind`, is
 * left alone. Returns whether the environment is a bound mesh peer.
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
  // Read after binding: the descriptor's own row then names what it grants this member.
  const descriptor = await link.refreshDescriptor()
  const row = descriptor.members?.find((member) => member.key.toLowerCase() === hostKey)
  recordMeshPeerReport(domain.nodeHome, hostKey, { offered: row?.offered ?? [], granted: row?.callerGrants ?? [] })
  await link.rpc('mesh.offers', { offered: domain.offered(), granted: grantedToMember(domain.nodeHome, hostKey) })
  return true
}
