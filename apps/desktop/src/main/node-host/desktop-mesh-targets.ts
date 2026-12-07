import { meshTargetMembers, resolveMeshTarget } from '@superone/runtime/mesh/peer-links'
import { meshStatus } from '@superone/runtime/mesh'
import type { HostActionChannelDeps } from '@superone/runtime/session'

export function desktopMeshTargets(domain: {
  nodeHome: string
  identity: { environmentId: string; publicKeyFingerprint: string }
  experimentalMeshEnabled(): boolean
  auth: {
    upsertMeshSession(input: { fingerprint: string; publicKeyPem: string; kind: string }): { clientSessionId: string }
    meshSessionHold(fingerprint: string): { suspended: boolean; paused: boolean } | null
  }
}): NonNullable<HostActionChannelDeps['meshTargets']> {
  return {
    sessionHostId: domain.identity.environmentId,
    enabled: () => domain.experimentalMeshEnabled() && meshStatus(domain.nodeHome).inMesh === true,
    resolve(member) {
      // A desktop opens no link of its own to a member, so one that is not bound here cannot be asked to connect.
      return resolveMeshTarget({
        nodeHome: domain.nodeHome,
        selfKey: domain.identity.publicKeyFingerprint,
        member,
        auth: domain.auth,
        connected: () => false,
      })
    },
    members() {
      return meshTargetMembers(domain.nodeHome, domain.identity.publicKeyFingerprint)
    },
  }
}
