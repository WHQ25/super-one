import { onlineTargetMembers, resolveOnlineMeshTarget } from '@superone/runtime/mesh/online-meshes'
import { inAnyMesh } from '@superone/runtime/mesh/store'
import type { HostActionChannelDeps } from '@superone/runtime/session'

/** Client sessions of members whose Host Action consumer is connected to this desktop now. */
const consumers = new Set<string>()

/** A member's connection to this desktop opened or closed. Only a desktop runs a consumer on it. */
export function noteDesktopMeshConsumer(clientSessionId: string, live: boolean): void {
  if (live) consumers.add(clientSessionId)
  else consumers.delete(clientSessionId)
}

export function desktopMeshTargets(domain: {
  nodeHome: string
  identity: { environmentId: string; publicKeyFingerprint: string }
  experimentalMeshEnabled(): boolean
  auth: {
    upsertMeshSession(input: { fingerprint: string; publicKeyPem: string; kind: string }): { clientSessionId: string }
    meshSessionHold(fingerprint: string, home: string): { suspended: boolean; paused: boolean } | null
  }
  /** Whether a consumer of that client session is asking the session host for its actions now. */
  consumerPolling(clientSessionId: string): boolean
}): NonNullable<HostActionChannelDeps['meshTargets']> {
  return {
    sessionHostId: domain.identity.environmentId,
    enabled: () => domain.experimentalMeshEnabled() && inAnyMesh(domain.nodeHome),
    resolve(member) {
      // A member reaches this desktop over a pairing bound to it, or over a mesh channel it opens when asked to.
      return resolveOnlineMeshTarget({
        nodeHome: domain.nodeHome,
        selfKey: domain.identity.publicKeyFingerprint,
        member,
        auth: domain.auth,
        // A member also connects to tell this desktop what it offers: its consumer is here when it asks for its actions.
        connected: (clientSessionId) => consumers.has(clientSessionId) && domain.consumerPolling(clientSessionId),
        // Asked over this desktop's own links: one it dialed with its member key, or its pairing with a node.
        wake: async (...ask) => {
          const { getEnvironmentHost } = await import('../environment/environment-host')
          return getEnvironmentHost().memberLinks.wake(...ask)
        },
      })
    },
    members() {
      return onlineTargetMembers(domain.nodeHome, domain.identity.publicKeyFingerprint)
    },
  }
}
